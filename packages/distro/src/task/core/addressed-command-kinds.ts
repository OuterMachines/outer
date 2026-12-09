import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  ADDRESSED_COMMAND_KIND_SCHEMAS,
  CONVERSATION_REACT_COMMAND,
  REQUEST_ANSWER_COMMAND,
  REQUEST_TASK_ANSWER_COMMAND,
  TASK_COMMAND_RELAY,
} from "@outer/gate/contracts/journal-command-kinds"
import { Effect, Option, PubSub, Schema, Semaphore } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"

type AddressedSignal = "addressed" | "applied" | "waiting"

type ClaimFailing = {
  readonly since: number
  readonly holder: string | undefined
  readonly unreached: boolean
}

const claimFailures = new WeakMap<object, Map<string, ClaimFailing>>()

export const noteClaimFailing = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
  failing: ClaimFailing | undefined,
) =>
  Effect.sync(() => {
    const noted =
      claimFailures.get(database.db) ?? new Map<string, ClaimFailing>()
    claimFailures.set(database.db, noted)
    if (failing === undefined) noted.delete(taskId)
    else
      noted.set(taskId, {
        ...failing,
        since: noted.get(taskId)?.since ?? failing.since,
      })
  })

export const claimFailingOf = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) => claimFailures.get(database.db)?.get(taskId)

const refusedEnds = new WeakMap<object, Map<string, string>>()

export const noteRefusedEnd = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
  message: string | undefined,
) =>
  Effect.sync(() => {
    const noted = refusedEnds.get(database.db) ?? new Map<string, string>()
    refusedEnds.set(database.db, noted)
    if (message === undefined) noted.delete(taskId)
    else noted.set(taskId, message)
  })

export const refusedEndOf = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) => refusedEnds.get(database.db)?.get(taskId)

const declaredEndsWaiting = new WeakMap<object, Map<string, number>>()

export const noteDeclaredEndWaits = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
  until: number | undefined,
) =>
  Effect.sync(() => {
    const noted =
      declaredEndsWaiting.get(database.db) ?? new Map<string, number>()
    declaredEndsWaiting.set(database.db, noted)
    if (until === undefined) noted.delete(taskId)
    else noted.set(taskId, until)
  })

export const declaredEndWaitsUntil = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) => declaredEndsWaiting.get(database.db)?.get(taskId)

const addressedHubs = new WeakMap<
  object,
  Map<AddressedSignal, PubSub.PubSub<string>>
>()

export const addressedCommandsHub = (
  database: SqliteGatewayDatabaseService,
  signal: AddressedSignal = "addressed",
) =>
  Effect.gen(function* () {
    const held =
      addressedHubs.get(database.db) ??
      new Map<AddressedSignal, PubSub.PubSub<string>>()
    addressedHubs.set(database.db, held)
    const known = held.get(signal)
    if (known !== undefined) return known
    const made = yield* PubSub.unbounded<string>()
    const raced = held.get(signal)
    if (raced !== undefined) return raced
    held.set(signal, made)
    return made
  })

export const signalAddressed = (
  database: SqliteGatewayDatabaseService,
  signal: AddressedSignal,
  taskId: string,
) =>
  Effect.suspend(() => {
    const hub = addressedHubs.get(database.db)?.get(signal)
    return hub === undefined
      ? Effect.void
      : PubSub.publish(hub, taskId).pipe(Effect.asVoid)
  })

const announceAddressed = (
  database: SqliteGatewayDatabaseService,
  signal: AddressedSignal,
  taskId: string,
) =>
  afterSqliteTransactionCommit(
    signalAddressed(database, signal, taskId),
    database,
    `task-command-${signal}:${taskId}`,
  )

const common = {
  version: 1,
  group: "conversation",
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  fold: () => Effect.void,
  resetFold: () => Effect.void,
} as const

export const AddressedSenderSchema = Schema.Literals([
  "person",
  "channel",
  "runtime",
])
export type AddressedSender = Schema.Schema.Type<typeof AddressedSenderSchema>

export const AddressedStopSawSchema = Schema.Struct({
  attemptId: Schema.NullOr(Schema.NonEmptyString),
  turns: Schema.Array(Schema.NonEmptyString),
  turnPlace: Schema.NullOr(
    Schema.Struct({
      revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      chain: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
    }),
  ),
  logHead: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type AddressedStopSaw = Schema.Schema.Type<typeof AddressedStopSawSchema>

export const TaskCommandAddressedSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  kind: Schema.NonEmptyString,
  sentBy: AddressedSenderSchema,
  saw: Schema.optional(AddressedStopSawSchema),
  payload: Schema.JsonObject,
})

export const TaskCommandAppliedSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  addressedEntryId: Schema.NonEmptyString,
  kind: Schema.NonEmptyString,
  result: Schema.JsonObject,
})

export const validAddressed = (input: {
  readonly kind: string
  readonly payload: Schema.Schema.Type<typeof Schema.JsonObject>
}) =>
  Effect.gen(function* () {
    const schemas = addressedSchemasOf(input.kind)
    if (schemas === undefined) return
    yield* Schema.decodeUnknownEffect(Schema.toEncoded(schemas.payload))(
      input.payload,
    )
  })

export const validApplied = (input: {
  readonly kind: string
  readonly result: Schema.Schema.Type<typeof Schema.JsonObject>
}) =>
  Effect.gen(function* () {
    const schemas = addressedSchemasOf(input.kind)
    if (schemas === undefined) return
    yield* Schema.decodeUnknownEffect(Schema.toEncoded(schemas.result))(
      input.result,
    )
  })

const addressedSchemasOf = (kind: string) =>
  Object.entries(ADDRESSED_COMMAND_KIND_SCHEMAS).find(
    ([name]) => name === kind,
  )?.[1]

export const taskCommandAddressedKind = defineJournalKind({
  ...common,
  fold: ({ entry, database }) =>
    announceAddressed(database, "addressed", entry.subject),
  kind: "task.command.addressed",
  consumer:
    "A command about a Task is written on that Task's stream under its asker's command id by the computer it was asked on, which need not hold the Task; whoever holds the Task applies it once.",
  continuity: {
    reader: "command-target",
    why: "The computer that holds the Task applies the command from this signed entry, whichever computer it was asked on and whether that computer is awake.",
  },
  schema: TaskCommandAddressedSchema,
  validate: ({ entry }) =>
    entry.stream !== null
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A command addressed to a Task is written on that Task's stream.",
          ),
        ),
  summary: ({ value }) => `Asked ${value.kind}.`,
})

export const taskCommandAppliedKind = defineJournalKind({
  ...common,
  fold: ({ entry, database }) =>
    announceAddressed(database, "applied", entry.subject),
  kind: "task.command.applied",
  consumer:
    "The Task's holder records that it applied a command addressed to the Task, with what it decided, so the command is applied once and the computer it was asked on answers from it.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that holds the Task next knows the command was applied and does not apply it again.",
  },
  schema: TaskCommandAppliedSchema,
  validate: ({ entry }) =>
    entry.stream !== null
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A command's application is written on its Task's stream.",
          ),
        ),
  summary: ({ value }) => `Applied ${value.commandId}.`,
})

export const addressedSource = (input: {
  readonly sourceEntry: { readonly kind: string; readonly subject: string }
  readonly target: { readonly subject: string }
}) =>
  input.sourceEntry.kind === taskCommandAddressedKind.kind &&
  input.sourceEntry.subject === input.target.subject

export function refusedResultOf(
  kind: string,
  message: string,
): Schema.Schema.Type<typeof Schema.JsonObject> {
  if (kind === TASK_COMMAND_RELAY)
    return { kind: "refused", code: "refused", message }
  if (kind === CONVERSATION_REACT_COMMAND)
    return { kind: "refused", code: "message_not_found", message }
  if (kind === REQUEST_ANSWER_COMMAND || kind === REQUEST_TASK_ANSWER_COMMAND)
    return { kind: "refused", code: "answer_refused", message }
  return { kind: "refused", message }
}

const relayedKind = Schema.decodeUnknownOption(
  Schema.Struct({
    person: Schema.Struct({ contextIdentityId: Schema.String }),
    command: Schema.Struct({ kind: Schema.String }),
  }),
)

const STOPS_THE_TASK: ReadonlySet<string> = new Set([
  "task.stop",
  "task.cancel",
  "task.settle",
])

export const STOPPED_BEFORE_TAKEN =
  "You stopped this Task before this was taken, so it was not sent."

const relayedTurnCommand = Schema.decodeUnknownOption(
  Schema.Struct({
    command: Schema.Struct({
      kind: Schema.Literal("task.turn"),
      commandId: Schema.String,
    }),
  }),
)

export const relayedTurnCommandId = (input: {
  readonly kind: string
  readonly payload: unknown
}) =>
  input.kind === TASK_COMMAND_RELAY
    ? Option.getOrUndefined(
        Option.map(
          relayedTurnCommand(input.payload),
          (payload) => payload.command.commandId,
        ),
      )
    : undefined

export const isRelayedTurn = (input: {
  readonly kind: string
  readonly payload: unknown
}) =>
  input.kind === TASK_COMMAND_RELAY &&
  Option.exists(
    relayedKind(input.payload),
    (payload) => payload.command.kind === "task.turn",
  )

export const relayedPersonOf = (input: {
  readonly kind: string
  readonly payload: unknown
}) =>
  input.kind === TASK_COMMAND_RELAY
    ? Option.getOrUndefined(
        Option.map(
          relayedKind(input.payload),
          (payload) => payload.person.contextIdentityId,
        ),
      )
    : undefined

export const isPersonsOwnTurn = (input: {
  readonly kind: string
  readonly sentBy: AddressedSender
  readonly payload: unknown
}) =>
  (input.sentBy === "person" || input.sentBy === "channel") &&
  isRelayedTurn(input)

export const stopsTheTask = (input: {
  readonly kind: string
  readonly payload: unknown
}) =>
  input.kind === TASK_COMMAND_RELAY &&
  Option.exists(relayedKind(input.payload), (payload) =>
    STOPS_THE_TASK.has(payload.command.kind),
  )

export const isPersonsStop = (input: {
  readonly kind: string
  readonly sentBy: AddressedSender
  readonly payload: unknown
}) => input.sentBy === "person" && stopsTheTask(input)

const addressedLocks = new WeakMap<
  object,
  Map<string, { readonly semaphore: Semaphore.Semaphore; users: number }>
>()

export const withAddressedTaskLock = <A, E, R>(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.suspend(() => {
    const held =
      addressedLocks.get(database.db) ??
      new Map<
        string,
        { readonly semaphore: Semaphore.Semaphore; users: number }
      >()
    addressedLocks.set(database.db, held)
    const lock = held.get(taskId) ?? {
      semaphore: Semaphore.makeUnsafe(1),
      users: 0,
    }
    held.set(taskId, lock)
    lock.users += 1
    return Semaphore.withPermit(lock.semaphore, effect).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          lock.users -= 1
          if (lock.users === 0) held.delete(taskId)
        }),
      ),
    )
  })
