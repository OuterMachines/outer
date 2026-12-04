import type { FleetMemberRefusalStatement } from "@outer/gate/contracts/fleet-fact-sync"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Cause, Clock, Effect, Option, Schema } from "effect"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  heardSpaceDeletedByOwner,
  ownerComputerSaidIt,
} from "#outer/spaces/space-gone"
import { spaceStanders } from "#outer/spaces/space-standing"

type MemberAccessRevokedMark = {
  readonly ownerId: string
  readonly computerId: string
  readonly since: string
  readonly statement?: FleetMemberRefusalStatement
  readonly carriedUntil?: number
}

type MemberRefusalChange =
  | { readonly kind: "marked"; readonly mark: MemberAccessRevokedMark }
  | {
      readonly kind: "cleared"
      readonly ownerId: string
      readonly computerId: string
    }

const marksOn = new WeakMap<object, Map<string, MemberAccessRevokedMark>>()
const changeListeners = new WeakMap<
  object,
  (change: MemberRefusalChange) => Effect.Effect<void>
>()

export const listenToMemberRefusals = (
  database: SqliteGatewayDatabaseService,
  listener: (change: MemberRefusalChange) => Effect.Effect<void>,
) =>
  Effect.sync(() => {
    changeListeners.set(database.db, listener)
  })

const told = (
  database: SqliteGatewayDatabaseService,
  change: MemberRefusalChange,
) => changeListeners.get(database.db)?.(change) ?? Effect.void

const unexpired = (
  marks: Map<string, MemberAccessRevokedMark>,
  ownerId: string,
) => {
  const mark = marks.get(ownerId)
  if (mark?.carriedUntil !== undefined && mark.carriedUntil <= Date.now()) {
    marks.delete(ownerId)
    return undefined
  }
  return mark
}
const removalsHeard = new WeakMap<object, Set<string>>()

const marksOf = (database: SqliteGatewayDatabaseService) => {
  const held = marksOn.get(database.db)
  if (held !== undefined) return held
  const made = new Map<string, MemberAccessRevokedMark>()
  marksOn.set(database.db, made)
  return made
}

export const memberSpacesOfOthers = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const spaces = yield* database.db
      .select({
        spaceId: outerUserSpaces.id,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.ownerPrincipalKind, "context_identity"))
      .all()
    if (spaces.length === 0) return []
    const local = new Set(
      (yield* database.db
        .select({ person: outerLocalAuthContextBindings.contextIdentityId })
        .from(outerLocalAuthContextBindings)
        .where(
          and(
            inArray(
              outerLocalAuthContextBindings.contextIdentityId,
              spaces.map((space) => space.ownerId),
            ),
            eq(outerLocalAuthContextBindings.status, "active"),
          ),
        )
        .all()).map((row) => row.person),
    )
    const held: Array<{ readonly spaceId: string; readonly ownerId: string }> =
      []
    for (const space of spaces) {
      if (local.has(space.ownerId)) continue
      const standers = (yield* spaceStanders(database, space.spaceId)).filter(
        (stander) => stander.contextIdentityId !== space.ownerId,
      )
      if (standers.length > 0) held.push(space)
    }
    return held
  })

export function anyMemberAccessRevoked(database: SqliteGatewayDatabaseService) {
  const marks = marksOn.get(database.db)
  if (marks === undefined) return false
  for (const ownerId of marks.keys()) unexpired(marks, ownerId)
  return marks.size > 0
}

export function memberAccessRevokedOf(
  database: SqliteGatewayDatabaseService,
  ownerId: string,
) {
  return unexpired(marksOf(database), ownerId)
}

export function memberAccessRevokedMarks(
  database: SqliteGatewayDatabaseService,
) {
  const marks = marksOf(database)
  for (const ownerId of marks.keys()) unexpired(marks, ownerId)
  return [...marks.values()]
}

export function heardFromPairedComputer(
  database: SqliteGatewayDatabaseService,
  computerId: string,
) {
  const marks = marksOn.get(database.db)
  if (marks === undefined || marks.size === 0) return false
  let cleared = false
  for (const [ownerId, mark] of marks)
    if (mark.computerId === computerId) {
      marks.delete(ownerId)
      cleared = true
      if (mark.carriedUntil === undefined)
        Effect.runFork(told(database, { kind: "cleared", ownerId, computerId }))
    }
  return cleared
}

export const markCarriedRefusal = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly statement: FleetMemberRefusalStatement
}) =>
  Effect.gen(function* () {
    const marks = marksOf(input.database)
    const { body } = input.statement
    const held = unexpired(marks, body.ownerId)
    if (held !== undefined && held.carriedUntil === undefined) return false
    if (
      held?.statement !== undefined &&
      held.statement.body.signedAt >= body.signedAt
    )
      return false
    const mark: MemberAccessRevokedMark = {
      ownerId: body.ownerId,
      computerId: body.author.computer.computerId,
      since: held?.since ?? body.signedAt,
      statement: input.statement,
      carriedUntil: Date.parse(body.expiresAt),
    }
    marks.set(body.ownerId, mark)
    if (held === undefined)
      yield* Effect.logInfo(
        "Another of this person's computers passed on a Space owner's computer's signed word that the owner turned off this person's access, so this computer shows that person's Tasks in the owner's Spaces as waiting on it.",
        { ownerId: body.ownerId, computerId: mark.computerId },
      )
    return true
  })

export const clearCarriedRefusal = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly ownerId: string
  readonly computerId: string
}) =>
  Effect.sync(() => {
    const marks = marksOf(input.database)
    const held = marks.get(input.ownerId)
    if (
      held === undefined ||
      held.carriedUntil === undefined ||
      held.computerId !== input.computerId
    )
      return false
    marks.delete(input.ownerId)
    return true
  })

const markRevoked = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly answeringComputerId: string
  readonly statements: ReadonlyArray<FleetMemberRefusalStatement>
}) =>
  Effect.gen(function* () {
    const marks = marksOf(input.database)
    const since = new Date(yield* Clock.currentTimeMillis).toISOString()
    const owners = new Map(
      (yield* memberSpacesOfOthers(input.database)).map(
        (space) => [space.ownerId, space.spaceId] as const,
      ),
    )
    for (const [ownerId, spaceId] of owners) {
      const held = marks.get(ownerId)
      const statement = input.statements.find(
        (each) =>
          each.body.ownerId === ownerId &&
          each.body.author.computer.computerId === input.answeringComputerId,
      )
      if (
        held?.computerId === input.answeringComputerId &&
        held.carriedUntil === undefined
      ) {
        if (
          statement !== undefined &&
          (held.statement === undefined ||
            held.statement.body.signedAt < statement.body.signedAt)
        ) {
          const renewed = { ...held, statement }
          marks.set(ownerId, renewed)
          yield* told(input.database, { kind: "marked", mark: renewed })
        }
        continue
      }
      const said = yield* ownerComputerSaidIt({
        ownerId,
        spaceId,
        answeringComputerId: input.answeringComputerId,
      })
      if (!said) continue
      const mark: MemberAccessRevokedMark =
        statement === undefined
          ? { ownerId, computerId: input.answeringComputerId, since }
          : { ownerId, computerId: input.answeringComputerId, since, statement }
      marks.set(ownerId, mark)
      yield* told(input.database, { kind: "marked", mark })
      yield* Effect.logInfo(
        "One of a Space owner's computers said its owner revoked this person's access, so this computer shows that person's Tasks in the owner's Spaces as waiting on it.",
        { ownerId, computerId: input.answeringComputerId },
      )
    }
  })

const eraseRemoved = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly answeringComputerId: string
}) =>
  Effect.gen(function* () {
    const heard = removalsHeard.get(input.database.db) ?? new Set<string>()
    removalsHeard.set(input.database.db, heard)
    if (heard.has(input.answeringComputerId)) return
    for (const space of yield* memberSpacesOfOthers(input.database))
      yield* heardSpaceDeletedByOwner({
        database: input.database,
        spaceId: space.spaceId,
        answeringComputerId: input.answeringComputerId,
      })
    heard.add(input.answeringComputerId)
  })

export function heardMemberRefused(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly answeringComputerId: string
  readonly code: "member_access_revoked" | "member_removed"
  readonly statements?: ReadonlyArray<FleetMemberRefusalStatement>
}) {
  return (
    input.code === "member_removed"
      ? eraseRemoved(input)
      : markRevoked({ ...input, statements: input.statements ?? [] })
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "What a Space owner's computer said of this person's access could not be taken here yet; the next pull tries again.",
        { computerId: input.answeringComputerId, cause: Cause.pretty(cause) },
      ),
    ),
  )
}

const decodeReceivedStatements = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      statements: Schema.optionalKey(Schema.Array(Schema.Json)),
    }),
  ),
)

const receivedStatements = new WeakMap<
  FleetMemberRefusalStatement,
  Schema.Json
>()

export const keepStatementAsReceived = (
  statement: FleetMemberRefusalStatement,
  received: Schema.Json,
) => {
  receivedStatements.set(statement, received)
}

export const statementAsReceived = (statement: FleetMemberRefusalStatement) =>
  Option.fromNullishOr(receivedStatements.get(statement))

export const keepStatementsAsReceived = (
  statements: ReadonlyArray<FleetMemberRefusalStatement>,
  text: string,
) => {
  const received = Option.getOrUndefined(
    decodeReceivedStatements(text),
  )?.statements
  statements.forEach((statement, index) => {
    if (received?.[index] !== undefined)
      keepStatementAsReceived(statement, received[index])
  })
}
