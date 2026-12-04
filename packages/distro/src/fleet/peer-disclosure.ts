import { decodeJournalEntryHeader } from "#outer/journal/entry"
import {
  ContextIdentitySchema,
  currentComputerMember,
} from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import {
  FleetEd25519Verifier,
  type FleetFactEnvelope,
} from "@outer/gate/contracts/fleet-fact"
import { webCryptoFleetEd25519Verifier } from "@outer/gate/gateway-registry-crypto"
import { journalDisclosureRestriction } from "@outer/gate/contracts/journal"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { ExternalTaskSchema } from "@outer/gate/contracts/task-external"
import { TaskExecutorSchema } from "@outer/gate/contracts/task-execution"
import { eq, inArray } from "drizzle-orm"
import { Clock, Effect, Schema } from "effect"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { outerCollectiveContexts } from "#outer/database/collective-context-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { outerContextIdentities } from "#outer/database/context-identity-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  exportJournalContent,
  journalEntryContentDigests,
} from "#outer/journal/content"
import {
  journalPersistence,
  journalSpaceScope,
  type JournalEntry,
  type JournalPersistenceError,
} from "#outer/journal/entry"
import { personReadsSpaces } from "#outer/journal/read"
import { JournalKinds } from "#outer/journal/registry"
import { taskRequestedKind } from "#outer/task/persistence/task-stream"
import { conversationKinds } from "#outer/conversation/conversation-kinds"

const conversationKindNames = new Set<string>(
  conversationKinds.map((kind) => kind.kind),
)

const decodeRequestParties = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      external: Schema.optional(ExternalTaskSchema),
      executor: Schema.optional(TaskExecutorSchema),
    }),
  ),
)

export function requestParties(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.gen(function* () {
    const row = yield* database.db
      .select()
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
      .pipe(
        Effect.mapError(journalPersistence("The request Task is unreadable.")),
      )
    if (row === undefined) return null
    const request = yield* decodeRequestParties(row.definitionJson).pipe(
      Effect.mapError(journalPersistence("The request Task is invalid.")),
    )
    if (request.external?.kind !== "request") return null
    return [
      request.external.author.contextIdentityId,
      ...(request.executor?.kind === "person"
        ? [request.executor.person.contextIdentityId]
        : []),
      ...(request.external.reviewer === undefined
        ? []
        : [request.external.reviewer.person.contextIdentityId]),
    ]
  })
}

export function contentPartiesOf(database: SqliteGatewayDatabaseService) {
  const known = new Map<string, ReadonlyArray<string> | null>()
  const partiesOf = (
    taskId: string,
  ): Effect.Effect<ReadonlyArray<string> | null, JournalPersistenceError> => {
    const held = known.get(taskId)
    return held !== undefined || known.has(taskId)
      ? Effect.succeed(held ?? null)
      : requestParties(database, taskId).pipe(
          Effect.tap((parties) =>
            Effect.sync(() => known.set(taskId, parties)),
          ),
        )
  }
  return (
    entry: Pick<JournalEntry, "kind" | "subject">,
  ): Effect.Effect<ReadonlyArray<string> | null, JournalPersistenceError> =>
    entry.kind === taskRequestedKind.kind
      ? partiesOf(entry.subject).pipe(Effect.map((parties) => parties ?? []))
      : conversationKindNames.has(entry.kind)
        ? partiesOf(entry.subject)
        : Effect.succeed(null)
}

const keptCollectives = tableReadFamily<ReadonlyArray<string>>(256)

export function computerPeople(
  database: SqliteGatewayDatabaseService,
  owners: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const collectives = new Set(
      owners.length === 0
        ? []
        : yield* keptCollectives(database)
            .read(
              owners.join("\u0000"),
              "",
              database.db
                .select({ id: outerCollectiveContexts.collectiveContextId })
                .from(outerCollectiveContexts)
                .where(
                  inArray(outerCollectiveContexts.collectiveContextId, [
                    ...owners,
                  ]),
                )
                .all()
                .pipe(Effect.map((rows) => rows.map((row) => row.id))),
            )
            .pipe(
              Effect.mapError(
                journalPersistence(
                  "The computer's collectives are unreadable.",
                ),
              ),
            ),
    )
    return owners.filter((owner) => !collectives.has(owner))
  })
}

export function partiesExclude(
  parties: ReadonlyArray<string>,
  people: ReadonlyArray<string>,
) {
  return (
    parties.length > 0 &&
    people.length > 0 &&
    !people.some((person) => parties.includes(person))
  )
}

export function holdsAskingTaskSeat(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly facts: Effect.Success<typeof FleetFactRepository>
  readonly requestTaskId: string
  readonly computerId: string
}) {
  return Effect.gen(function* () {
    const row = yield* input.database.db
      .select({
        definitionJson: taskRows.definitionJson,
        spaceId: taskRows.spaceId,
      })
      .from(taskRows)
      .where(eq(taskRows.taskId, input.requestTaskId))
      .get()
      .pipe(
        Effect.mapError(journalPersistence("The request Task is unreadable.")),
      )
    if (row === undefined) return false
    const { external } = yield* decodeRequestParties(row.definitionJson).pipe(
      Effect.orElseSucceed(() => ({ external: undefined })),
    )
    if (external?.kind !== "request") return false
    return yield* resolveCurrentTaskFleetSeatDecision(input.facts, {
      taskId: external.askingTaskId,
      scope: journalSpaceScope(row.spaceId),
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      inspectLifecycle: true,
    }).pipe(
      Effect.map(
        (seat) => seat.seat.holderComputer.computerId === input.computerId,
      ),
      Effect.orElseSucceed(() => false),
    )
  })
}

export function peerJournalContent(input: {
  readonly recipient: ComputerIdentityRef
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const facts = yield* FleetFactRepository
    const kinds = yield* JournalKinds
    const people = [
      ...new Set(
        yield* computerPeople(
          database,
          yield* facts.listCertifiedOwners({ computer: input.recipient }),
        ),
      ),
    ]
    const partiesOfEntry = contentPartiesOf(database)
    const partyComputers = new Map<string, boolean>()
    const recipientIsComputerOf = (person: string) =>
      Effect.gen(function* () {
        const known = partyComputers.get(person)
        if (known !== undefined) return known
        const held = yield* database.db
          .select({ identityJson: outerContextIdentities.identityJson })
          .from(outerContextIdentities)
          .where(eq(outerContextIdentities.contextIdentityId, person))
          .get()
          .pipe(
            Effect.mapError(
              journalPersistence("A party's identity is unreadable."),
            ),
          )
        const computer =
          held === undefined
            ? false
            : yield* Schema.decodeUnknownEffect(
                Schema.fromJsonString(ContextIdentitySchema),
              )(held.identityJson).pipe(
                Effect.flatMap(contextMemberView),
                Effect.map(
                  (view) =>
                    currentComputerMember(view, input.recipient.computerId) !==
                    undefined,
                ),
                Effect.provideService(
                  FleetEd25519Verifier,
                  webCryptoFleetEd25519Verifier,
                ),
                Effect.orElseSucceed(() => false),
              )
        partyComputers.set(person, computer)
        return computer
      })
    const recipientIsAParty = (parties: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (people.some((person) => parties.includes(person))) return true
        for (const party of parties)
          if (yield* recipientIsComputerOf(party)) return true
        return false
      })
    const askers = new Map<string, boolean>()
    const recipientHoldsAsker = (requestTaskId: string) =>
      Effect.gen(function* () {
        const known = askers.get(requestTaskId)
        if (known !== undefined) return known
        const holds = yield* holdsAskingTaskSeat({
          database,
          facts,
          requestTaskId,
          computerId: input.recipient.computerId,
        })
        askers.set(requestTaskId, holds)
        return holds
      })
    const decided = new Map<string, boolean>()
    const reads = (restriction: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (restriction.length === 0) return true
        const key = restriction.join("\u0000")
        const prior = decided.get(key)
        if (prior !== undefined) return prior
        let entitled = people.length > 0
        for (const person of people)
          if (
            entitled &&
            !(yield* personReadsSpaces(database, {
              contextIdentityId: person,
              spaceIds: restriction,
            }))
          )
            entitled = false
        decided.set(key, entitled)
        return entitled
      })
    return (envelope: FleetFactEnvelope, wanted?: ReadonlySet<string>) =>
      Effect.gen(function* () {
        const decoded = yield* decodeJournalEntryHeader(envelope).pipe(
          Effect.option,
        )
        if (decoded._tag === "None") return []
        const entry = decoded.value
        const digests = journalEntryContentDigests(entry).filter(
          (digest) => wanted === undefined || wanted.has(digest),
        )
        if (digests.length === 0) return []
        const valueDigests = digests.filter(
          (digest) => digest === entry.valueRef,
        )
        if (
          kinds.find(
            envelope.payload.recordFamily,
            envelope.payload.recordSchemaVersion,
          ) === undefined
        )
          return yield* exportJournalContent({
            database,
            digests: valueDigests,
          })
        if (!(yield* reads(journalDisclosureRestriction(entry.disclosure))))
          return yield* exportJournalContent({
            database,
            digests: valueDigests,
          })
        const parties = yield* partiesOfEntry(entry)
        if (
          parties !== null &&
          !(yield* recipientIsAParty(parties)) &&
          !(yield* recipientHoldsAsker(entry.subject))
        )
          return yield* exportJournalContent({
            database,
            digests: valueDigests,
          })
        return yield* exportJournalContent({ database, digests })
      })
  })
}
