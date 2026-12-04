import {
  TaskAskCommandSchema,
  TaskAskResultSchema,
  type TaskAskCommand,
  type TaskAskResult,
} from "@outer/gate/contracts/journal-command-kinds"
import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Clock, Duration, Effect, Option, PubSub, Schema, Stream } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { openFleetChanges } from "#outer/fleet/fleet-changes"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  journalRefusal,
  journalSpaceScope,
  type JournalEntry,
} from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { defineJournalKind } from "#outer/journal/registry"
import { readJournalEntries } from "#outer/journal/seated-stream"
import { taskSeatRoute } from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { decideAsk } from "#outer/task/core/task-ask"
import type { AskHeldElsewhere } from "#outer/task/core/task-ask-error"

const TASK_ASK_RECORDED = "task.ask.recorded"
const TASK_ASK_DECIDED = "task.ask.decided"

const TaskAskRecordedSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  personId: Schema.NonEmptyString,
  command: Schema.JsonObject,
})

const TaskAskDecidedSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  result: TaskAskResultSchema,
})

const byOwnersComputer = (entry: JournalEntry) => {
  const owner = entry.admittedBy.owner
  return (
    owner.kind === "context_identity" &&
    entry.author.kind === "runtime" &&
    entry.author.for.kind === "context_identity" &&
    entry.author.for.contextIdentityId === owner.contextIdentityId &&
    entry.scope.kind === "space" &&
    entry.changes.length === 0 &&
    entry.content.length === 0 &&
    entry.seat === null
  )
}

type RecordedAsk = {
  readonly payload: TaskAskCommand
  readonly askingComputerId: string
}

const recordedHubs = new WeakMap<object, PubSub.PubSub<RecordedAsk>>()
const decidedHubs = new WeakMap<object, PubSub.PubSub<string>>()

function hubOf<A>(
  hubs: WeakMap<object, PubSub.PubSub<A>>,
  database: SqliteGatewayDatabaseService,
) {
  return Effect.gen(function* () {
    const held = hubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<A>()
    const raced = hubs.get(database.db)
    if (raced !== undefined) return raced
    hubs.set(database.db, hub)
    return hub
  })
}

export const taskAskRecordedKind = defineJournalKind({
  kind: TASK_ASK_RECORDED,
  version: 1,
  group: "task_settings",
  scope: "space",
  disclosure: "private",
  consumer:
    "What a Task asks of its root Task's computer, a question, an approval, a password request, a related Task or a child, when the computer holding the asking Task cannot sign for the person it acts for: the computer holding the root reads it, checks the asking Task, its seat and its Attempt, and admits it once, as the person's own ask would be.",
  continuity: {
    reader: "space-computers",
    why: "The computer holding the root Task admits what a Task of a Space member asked on another of the owner's computers while that computer is asleep.",
  },
  schema: TaskAskRecordedSchema,
  subject: (value) => Effect.succeed(value.commandId),
  validate: ({ entry, value }) =>
    byOwnersComputer(entry) &&
    entry.scope.kind === "space" &&
    entry.scope.space.spaceId === value.spaceId &&
    entry.admittedBy.owner.kind === "context_identity" &&
    entry.admittedBy.owner.contextIdentityId !== value.personId
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "domain_refused",
            "A recorded ask is written by a computer of the Space's owner for a Task acting for someone else, in that Space's own scope.",
          ),
        ),
  summary: () => "A Task asked its root Task's computer for something.",
  fold: ({ entry, value, database }) =>
    afterSqliteTransactionCommit(
      Schema.decodeUnknownEffect(TaskAskCommandSchema)(value.command).pipe(
        Effect.flatMap((payload) =>
          hubOf(recordedHubs, database).pipe(
            Effect.flatMap((hub) =>
              PubSub.publish(hub, {
                payload,
                askingComputerId: entry.admittedBy.computer.computerId,
              }),
            ),
          ),
        ),
        Effect.ignore,
      ),
      database,
      `task-ask-recorded:${value.commandId}`,
    ),
  resetFold: () => Effect.void,
})

export const taskAskDecidedKind = defineJournalKind({
  kind: TASK_ASK_DECIDED,
  version: 1,
  group: "task_settings",
  scope: "space",
  disclosure: "private",
  consumer:
    "The root Task's computer's answer to a recorded ask: the Tasks it admitted and the ones the asking Task waits on, or why it refused; the asking computer reads it and goes on.",
  continuity: {
    reader: "space-computers",
    why: "The computer holding the asking Task learns what its root's computer admitted while that computer is asleep.",
  },
  schema: TaskAskDecidedSchema,
  subject: (value) => Effect.succeed(value.commandId),
  validate: ({ entry }) =>
    byOwnersComputer(entry)
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "domain_refused",
            "An ask's decision is written by a computer of the Space's owner in that Space's own scope.",
          ),
        ),
  summary: ({ value }) =>
    value.result.kind === "admitted"
      ? `Admitted ${value.result.created.length} Task${value.result.created.length === 1 ? "" : "s"} for a recorded ask.`
      : `Refused a recorded ask: ${value.result.message}`,
  fold: ({ value, database }) =>
    afterSqliteTransactionCommit(
      hubOf(decidedHubs, database).pipe(
        Effect.flatMap((hub) => PubSub.publish(hub, value.commandId)),
        Effect.asVoid,
      ),
      database,
      `task-ask-decided:${value.commandId}`,
    ),
  resetFold: () => Effect.void,
})

function spaceOwner(database: SqliteGatewayDatabaseService, spaceId: string) {
  return readSpaceIdentity(database, spaceId).pipe(
    Effect.map((space) =>
      space?.ownerKind === "context_identity"
        ? Option.some({
            kind: "context_identity" as const,
            contextIdentityId: space.ownerId,
          })
        : Option.none(),
    ),
  )
}

export function signsForPerson(ask: Pick<AskHeldElsewhere, "person">) {
  return Effect.gen(function* () {
    const local = yield* Effect.serviceOption(LocalComputerIdentity)
    const facts = yield* Effect.serviceOption(FleetFactRepository)
    if (Option.isNone(local) || Option.isNone(facts)) return true
    const computer = yield* local.value.current()
    return Option.isSome(
      yield* facts.value
        .resolveCurrentCertifiedComputerAuthor({
          context: ask.person,
          computer,
        })
        .pipe(Effect.option),
    )
  })
}

function commitOwnerEntry(input: {
  readonly spaceId: string
  readonly kind: typeof taskAskRecordedKind | typeof taskAskDecidedKind
  readonly subject: string
  readonly value: FleetFactJsonValue
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const owner = yield* spaceOwner(database, input.spaceId)
    if (Option.isNone(owner))
      return yield* Effect.fail(
        journalRefusal(
          "domain_refused",
          "Only a Space a person owns takes a recorded ask.",
        ),
      )
    return yield* (yield* Journal).commit({
      owner: owner.value,
      spaceId: input.spaceId,
      kind: input.kind.kind,
      subject: input.subject,
      idempotencyKey: input.subject,
      input: input.value,
      author: { kind: "runtime", personId: owner.value.contextIdentityId },
      decide: Effect.succeed([
        {
          kind: input.kind,
          value: input.value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}

export function recordTaskAsk(payload: TaskAskCommand) {
  return Effect.gen(function* () {
    const value = yield* taskAskRecordedKind.encode({
      commandId: payload.commandId,
      spaceId: payload.spaceId,
      personId: payload.person.contextIdentityId,
      command: yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.JsonObject),
      )(
        JSON.stringify(
          yield* Schema.encodeEffect(TaskAskCommandSchema)(payload),
        ),
      ),
    })
    yield* commitOwnerEntry({
      spaceId: payload.spaceId,
      kind: taskAskRecordedKind,
      subject: payload.commandId,
      value,
    })
  })
}

export function readAskDecision(input: {
  readonly spaceId: string
  readonly commandId: string
}) {
  return Effect.gen(function* () {
    const entries = yield* readJournalEntries({
      database: yield* SqliteGatewayDatabase,
      scope: journalSpaceScope(input.spaceId),
      groups: ["task_settings"],
      subject: input.commandId,
    })
    const decided = entries.find((entry) => entry.kind === TASK_ASK_DECIDED)
    if (decided === undefined) return Option.none<TaskAskResult>()
    const value = yield* Schema.decodeUnknownEffect(TaskAskDecidedSchema)(
      decided.value,
    )
    return Option.some(value.result)
  })
}

export function openAskDecisions(database: SqliteGatewayDatabaseService) {
  return hubOf(decidedHubs, database)
}

const ASK_DECISION_WAIT_MS = 120_000
const ASK_DECISION_FAILURE_RETRY = Duration.seconds(1)

function decideRecorded(recorded: RecordedAsk) {
  return Effect.scoped(
    Effect.gen(function* () {
      const { payload } = recorded
      const database = yield* SqliteGatewayDatabase
      const decisions = yield* PubSub.subscribe(
        yield* openAskDecisions(database),
      )
      const fleet = yield* PubSub.subscribe(yield* openFleetChanges(database))
      const decidedElsewhere = PubSub.take(decisions).pipe(
        Effect.repeat({
          until: (commandId) => commandId === payload.commandId,
        }),
      )
      const changed = Effect.raceFirst(
        decidedElsewhere,
        PubSub.take(fleet),
      ).pipe(Effect.asVoid)
      const deadline = (yield* Clock.currentTimeMillis) + ASK_DECISION_WAIT_MS
      while ((yield* Clock.currentTimeMillis) < deadline) {
        if (
          Option.isSome(
            yield* readAskDecision({
              spaceId: payload.spaceId,
              commandId: payload.commandId,
            }),
          )
        )
          return
        const root = yield* taskSeatRoute({
          taskId: payload.rootId,
          spaceId: payload.spaceId,
        })
        const left = Duration.millis(
          Math.max(0, deadline - (yield* Clock.currentTimeMillis)),
        )
        if (root.kind === "remote") {
          yield* changed.pipe(Effect.timeoutOption(left))
          continue
        }
        const decided = yield* decideAsk({
          payload,
          sourceComputerId: recorded.askingComputerId,
        }).pipe(Effect.option)
        if (Option.isSome(decided)) {
          const result = yield* Schema.decodeUnknownEffect(TaskAskResultSchema)(
            decided.value.result,
          )
          const value = yield* taskAskDecidedKind.encode({
            commandId: payload.commandId,
            result,
          })
          yield* commitOwnerEntry({
            spaceId: payload.spaceId,
            kind: taskAskDecidedKind,
            subject: payload.commandId,
            value,
          })
          return
        }
        yield* Effect.sleep(Duration.min(ASK_DECISION_FAILURE_RETRY, left))
      }
    }),
  ).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "A Task's recorded ask could not be admitted on its root Task's computer.",
        { commandId: recorded.payload.commandId, cause },
      ),
    ),
  )
}

export const startRecordedAskDecisions = Effect.gen(function* () {
  const hub = yield* hubOf(recordedHubs, yield* SqliteGatewayDatabase)
  yield* Stream.fromPubSub(hub).pipe(
    Stream.runForEach((recorded) =>
      decideRecorded(recorded).pipe(Effect.forkDetach, Effect.asVoid),
    ),
    Effect.forkScoped,
  )
})
