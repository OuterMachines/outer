import { currentComputerMember } from "@outer/gate/contracts/context-identity"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { fleetOwnerMemberView } from "@outer/gate/contracts/fleet-owner-public-authority"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Clock, Effect, Option } from "effect"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import {
  outerDeletedSpaceReaders,
  outerUserSpaces,
} from "#outer/database/space-ownership-schema"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import { Journal } from "#outer/journal/journal"
import { spaceGoneKind } from "#outer/spaces/space-deleted-stream"
import { spaceStanders } from "#outer/spaces/space-standing"

export const SPACE_DELETED_SENTENCE = "This Space was deleted by its owner."

export function spaceDeletedForReaders(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly readers: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    if (input.readers.length === 0) return false
    const held = yield* input.database.db
      .select({ id: outerUserSpaces.id })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, input.spaceId))
      .get()
    if (held !== undefined) return false
    const readers = (yield* input.database.db
      .select({ id: outerDeletedSpaceReaders.contextIdentityId })
      .from(outerDeletedSpaceReaders)
      .where(eq(outerDeletedSpaceReaders.spaceId, input.spaceId))
      .all()).map((row) => row.id)
    if (readers.length === 0) return false
    if (readers.some((reader) => input.readers.includes(reader))) return true
    const local = yield* input.database.db
      .select({ person: outerLocalAuthContextBindings.contextIdentityId })
      .from(outerLocalAuthContextBindings)
      .where(
        and(
          inArray(outerLocalAuthContextBindings.contextIdentityId, readers),
          eq(outerLocalAuthContextBindings.status, "active"),
        ),
      )
      .all()
    const people = new Set(local.map((row) => row.person))
    return readers.every((reader) => people.has(reader))
  })
}

export const ownerComputerSaidIt = (input: {
  readonly ownerId: string
  readonly spaceId: string
  readonly answeringComputerId: string
}) =>
  Effect.gen(function* () {
    const authority = yield* Effect.serviceOption(FleetOwnerPublicAuthority)
    const verifier = yield* Effect.serviceOption(FleetEd25519Verifier)
    if (Option.isNone(authority) || Option.isNone(verifier)) return false
    const { identity } = yield* authority.value.resolve({
      owner: { kind: "context_identity", contextIdentityId: input.ownerId },
      spaceId: input.spaceId,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    if (identity === null) return false
    const view = yield* fleetOwnerMemberView(identity).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier.value),
    )
    return currentComputerMember(view, input.answeringComputerId) !== undefined
  })

export function heardSpaceDeletedByOwner(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly answeringComputerId: string
}) {
  return Effect.gen(function* () {
    const database = input.database
    const journal = yield* Effect.serviceOption(Journal)
    if (Option.isNone(journal)) return
    const space = yield* database.db
      .select({
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, input.spaceId))
      .get()
    if (space === undefined || space.ownerKind !== "context_identity") return
    const standers = (yield* spaceStanders(database, input.spaceId))
      .map((stander) => stander.contextIdentityId)
      .filter((person) => person !== space.ownerId)
    if (standers.length === 0) return
    const bound = yield* database.db
      .select({ person: outerLocalAuthContextBindings.contextIdentityId })
      .from(outerLocalAuthContextBindings)
      .where(
        and(
          inArray(outerLocalAuthContextBindings.contextIdentityId, [
            space.ownerId,
            ...standers,
          ]),
          eq(outerLocalAuthContextBindings.status, "active"),
        ),
      )
      .all()
    const people = new Set(bound.map((row) => row.person))
    if (people.has(space.ownerId)) return
    if (people.size === 0) return
    const said = yield* ownerComputerSaidIt({
      ownerId: space.ownerId,
      spaceId: input.spaceId,
      answeringComputerId: input.answeringComputerId,
    })
    if (!said) {
      yield* Effect.logInfo(
        "A paired computer said a Space was deleted, but it is not one of the Space owner's computers, so nothing here changes.",
        { spaceId: input.spaceId, computerId: input.answeringComputerId },
      )
      return
    }
    const heardAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    for (const person of people) {
      const encoded = yield* spaceGoneKind.encode({
        spaceId: input.spaceId,
        ownerComputer: input.answeringComputerId,
        heardAt,
      })
      yield* journal.value
        .commit({
          owner: { kind: "context_identity", contextIdentityId: person },
          kind: spaceGoneKind.kind,
          subject: input.spaceId,
          idempotencyKey: `space-gone:${input.spaceId}`,
          input: encoded,
          author: { kind: "runtime", personId: person },
          decide: Effect.succeed([
            {
              kind: spaceGoneKind,
              value: encoded,
              changes: [],
              causes: [],
              content: [],
            },
          ]),
        })
        .pipe(Effect.catchTag("JournalCommandConflict", () => Effect.void))
    }
    yield* Effect.logInfo(
      "One of the Space owner's computers said its owner deleted the Space, so this computer erases its copy and tells its person's other computers.",
      { spaceId: input.spaceId, computerId: input.answeringComputerId },
    )
  })
}
