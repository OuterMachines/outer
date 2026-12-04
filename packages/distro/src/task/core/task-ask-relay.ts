import { durableIdentityDigest } from "#outer/crypto/hash"
import {
  TASK_ASK_COMMAND,
  TaskAskCommandSchema,
  TaskAskResultSchema,
  TASK_ASK_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Context, Effect, Option, PubSub, Queue, Schema, Stream } from "effect"
import { loadOutboxCommand } from "#outer/journal/command-outbox"
import {
  queuePersonCommand,
  readPersonCommandDecision,
} from "#outer/journal/person-command"
import {
  type AskHeldElsewhere,
  AskRefused,
} from "#outer/task/core/task-ask-error"
import { requestRecordOf } from "#outer/task/persistence/request-task-projection"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  openAskDecisions,
  readAskDecision,
  recordTaskAsk,
  signsForPerson,
} from "#outer/task/core/task-ask-stream"

export function taskAskCommandId(input: {
  readonly rootId: string
  readonly askingTaskId: string
  readonly key: string
}) {
  return durableIdentityDigest("outer.task-ask.v1", [
    canonicalJson(input),
  ]).pipe(Effect.map((digest) => `task-ask:sha256:${digest}`))
}

export const jsonObject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.JsonObject),
)

type TaskAskAdmission = {
  readonly key: string
  readonly created: ReadonlyArray<{ readonly taskId: string }>
}

const TaskAskAdmitted = Context.Reference<
  (admitted: TaskAskAdmission) => Effect.Effect<void>
>("@outer/distro/TaskAskAdmitted", {
  defaultValue: () => () => Effect.void,
})

const queuedAskHubs = new WeakMap<object, PubSub.PubSub<string>>()

export function openTaskAsksQueued(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = queuedAskHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<string>()
    const raced = queuedAskHubs.get(database.db)
    if (raced !== undefined) return raced
    queuedAskHubs.set(database.db, hub)
    return hub
  })
}

function taskAskQueued(
  database: SqliteGatewayDatabaseService,
  commandId: string,
) {
  return Effect.suspend(() => {
    const hub = queuedAskHubs.get(database.db)
    return hub === undefined
      ? Effect.void
      : PubSub.publish(hub, commandId).pipe(Effect.asVoid)
  })
}

function queueTaskAsk(ask: AskHeldElsewhere) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const commandId = yield* taskAskCommandId({
      rootId: ask.rootId,
      askingTaskId: ask.askingTaskId,
      key: ask.ask.key,
    })
    const decided = yield* readPersonCommandDecision({
      person: ask.person,
      commandId,
    })
    if (
      Option.isSome(decided) ||
      (yield* loadOutboxCommand(database, commandId)) !== null
    )
      return commandId
    yield* queuePersonCommand({
      person: ask.person,
      kind: TASK_ASK_COMMAND,
      commandId,
      target: ask.askingTaskId,
      payload: yield* jsonObject(
        JSON.stringify(
          yield* Schema.encodeEffect(TaskAskCommandSchema)({
            schemaVersion: TASK_ASK_SCHEMA_VERSION,
            commandId,
            rootId: ask.rootId,
            spaceId: ask.spaceId,
            person: ask.person,
            askingTaskId: ask.askingTaskId,
            attemptId: ask.attemptId,
            anchorTurnId: ask.anchorTurnId,
            ask: ask.ask,
          }),
        ),
      ),
    })
    return commandId
  })
}

function arrived(input: {
  readonly ask: AskHeldElsewhere
  readonly taskIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const queries = yield* TaskQueryService
    for (const taskId of input.taskIds) {
      const task = yield* queries.getTask(taskId)
      if (Option.isNone(task)) return false
      if (
        input.ask.ask.kind === "request" &&
        (yield* requestRecordOf({ database, task: task.value })) === null
      )
        return false
    }
    return true
  })
}

function recordedAskPayload(ask: AskHeldElsewhere, commandId: string) {
  return Schema.decodeUnknownEffect(TaskAskCommandSchema)({
    schemaVersion: TASK_ASK_SCHEMA_VERSION,
    commandId,
    rootId: ask.rootId,
    spaceId: ask.spaceId,
    person: ask.person,
    askingTaskId: ask.askingTaskId,
    attemptId: ask.attemptId,
    anchorTurnId: ask.anchorTurnId,
    ask: ask.ask,
  })
}

function relayRecordedAsk(ask: AskHeldElsewhere) {
  return Effect.scoped(
    Effect.gen(function* () {
      const tasks = yield* OuterTaskRepository
      const admitted = yield* TaskAskAdmitted
      const commandId = yield* taskAskCommandId({
        rootId: ask.rootId,
        askingTaskId: ask.askingTaskId,
        key: ask.ask.key,
      })
      const changed = yield* Queue.sliding<void>(1)
      yield* tasks.committed.pipe(
        Stream.runForEach(() => Queue.offer(changed, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* Stream.fromPubSub(
        yield* openAskDecisions(yield* SqliteGatewayDatabase),
      ).pipe(
        Stream.runForEach(() => Queue.offer(changed, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* recordTaskAsk(yield* recordedAskPayload(ask, commandId))
      let told = false
      while (true) {
        const decided = yield* readAskDecision({
          spaceId: ask.spaceId,
          commandId,
        })
        if (Option.isSome(decided)) {
          const result = decided.value
          if (result.kind === "refused")
            return yield* new AskRefused({ message: result.message })
          if (!told) {
            told = true
            yield* admitted({ key: ask.ask.key, created: result.created })
          }
          if (
            yield* arrived({
              ask,
              taskIds: result.created.map((created) => created.taskId),
            })
          )
            return { created: result.created }
        }
        yield* Queue.take(changed).pipe(Effect.timeoutOption("1 second"))
      }
    }),
  )
}

export function relayTaskAsk(ask: AskHeldElsewhere) {
  return Effect.gen(function* () {
    if (!(yield* signsForPerson(ask))) return yield* relayRecordedAsk(ask)
    return yield* relayPersonAsk(ask)
  })
}

function relayPersonAsk(ask: AskHeldElsewhere) {
  return Effect.scoped(
    Effect.gen(function* () {
      const tasks = yield* OuterTaskRepository
      const admitted = yield* TaskAskAdmitted
      const commandId = yield* queueTaskAsk(ask)
      const changed = yield* Queue.sliding<void>(1)
      yield* tasks.committed.pipe(
        Stream.runForEach(() => Queue.offer(changed, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* taskAskQueued(yield* SqliteGatewayDatabase, commandId)
      let told = false
      while (true) {
        const decided = yield* readPersonCommandDecision({
          person: ask.person,
          commandId,
        })
        if (Option.isSome(decided)) {
          const result = yield* Schema.decodeUnknownEffect(TaskAskResultSchema)(
            decided.value,
          )
          if (result.kind === "refused")
            return yield* new AskRefused({ message: result.message })
          if (!told) {
            told = true
            yield* admitted({ key: ask.ask.key, created: result.created })
          }
          if (
            yield* arrived({
              ask,
              taskIds: result.created.map((created) => created.taskId),
            })
          )
            return { created: result.created }
        }
        yield* Queue.take(changed)
      }
    }),
  )
}
