import type { TaskPlaceChoice } from "@outer/gate/contracts/place"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  TASK_ASK_COMMAND,
  TASK_ASK_AGENT_COMMAND,
  TASK_ASK_AGENT_GATEWAY_COMMAND,
} from "@outer/gate/contracts/journal-command-kinds"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Context, Data, Effect, Layer, Option } from "effect"
import { queuedOutboxCommands } from "#outer/journal/command-outbox"
import { taskSeatRoute } from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import { attemptEnding } from "#outer/task/persistence/task-stream"
import { TaskQueryService } from "#outer/task/queries/service"

class ComputerAskError extends Data.TaggedError("ComputerAskError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

function runningAttempts(task: Pick<TaskView, "attempts">) {
  return task.attempts.filter((attempt) => attemptEnding(attempt) === null)
}

export function hasLiveAttempt(task: Pick<TaskView, "attempts">) {
  return runningAttempts(task).length > 0
}

const makeComputerAsk = Effect.gen(function* () {
  const pairings = yield* OuterComputerPairingRepository
  const tasks = yield* TaskQueryService
  const context = yield* Effect.context<
    SqliteGatewayDatabase | LocalComputerIdentity
  >()
  const elsewhere = (taskId: string) =>
    Effect.gen(function* () {
      const task = yield* tasks.getTaskRecord(taskId)
      if (Option.isNone(task)) return Option.none<string>()
      const route = yield* taskSeatRoute({
        taskId,
        spaceId: task.value.identity.spaceId,
      })
      return route.kind === "remote"
        ? Option.some(route.computer.computerId)
        : Option.none<string>()
    }).pipe(Effect.provide(context))
  const ask = (input: {
    readonly taskId: string
    readonly place: TaskPlaceChoice
  }) =>
    Effect.gen(function* () {
      const target = input.place.host?.computerId
      if (target === undefined)
        return yield* new ComputerAskError({
          message: "Only a place on another computer is asked of it.",
        })
      const computer = yield* pairedComputerName(pairings, target)
      return {
        kind: "refused" as const,
        computerId: target,
        message: `Task ${input.taskId} runs on the computer that holds it, so the ${input.place.placeId} place on ${computer} is used only once this computer reaches ${computer} through its lead.`,
      }
    })
  const askWaitsOn = (
    task: Pick<TaskView, "taskId" | "rootRef" | "spaceRef">,
  ) =>
    Effect.gen(function* () {
      const database = yield* SqliteGatewayDatabase
      const queued = yield* Effect.forEach(
        [
          TASK_ASK_COMMAND,
          TASK_ASK_AGENT_COMMAND,
          TASK_ASK_AGENT_GATEWAY_COMMAND,
        ],
        (kind) => queuedOutboxCommands(database, { kind, target: task.taskId }),
      )
      if (queued.every((batch) => batch.length === 0))
        return Option.none<string>()
      const route = yield* taskSeatRoute({
        taskId: task.rootRef.taskId,
        spaceId: task.spaceRef.spaceId,
      })
      return route.kind === "remote"
        ? Option.some(route.computer.computerId)
        : Option.none<string>()
    }).pipe(Effect.provide(context))
  return { ask, askWaitsOn, elsewhere }
})

export class ComputerAsk extends Context.Service<
  ComputerAsk,
  Effect.Success<typeof makeComputerAsk>
>()("@outer/distro/ComputerAsk") {}

export const computerAskLayer = Layer.effect(ComputerAsk, makeComputerAsk)
