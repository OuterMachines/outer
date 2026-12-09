import { Effect } from "effect"
import { endTasksWithin, type EndedTasks } from "#outer/execution-core/end"
import { executionCoreFaultAt } from "#outer/execution-core/fault-probe"
import {
  attemptEndedRefusal,
  ExecutionCoreCommit,
  ExecutionCoreTasks,
  ExecutionCoreTaskError,
} from "#outer/execution-core/ports"
import { commitReleasing } from "#outer/execution-core/release"
import { liveAttemptsOf, nowIso } from "#outer/execution-core/rows"
import { interruptInBackground } from "#outer/execution-core/run"
import { completeTaskDatabaseTool } from "#outer/execution-core/tool-result"

function completeStoppedTool(taskId: string) {
  return completeTaskDatabaseTool(taskId).pipe(
    Effect.mapError(
      (cause) =>
        new ExecutionCoreTaskError({
          message:
            "The database tool's result could not commit with the stopped Task.",
          cause,
        }),
    ),
  )
}

type Ended = EndedTasks

type StopInput = {
  readonly taskId: string
  readonly reason: string
  readonly key: string
  readonly alone?: boolean
  readonly attemptId?: string
}

function gathered(input: StopInput, taskIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const live = yield* liveAttemptsOf(taskIds)
    const subject =
      live.find((attempt) => attempt.taskId === input.taskId) ?? live[0]
    if (subject !== undefined)
      yield* executionCoreFaultAt("stop.gathered", {
        taskId: input.taskId,
        attemptId: subject.attemptId,
      })
  })
}

function namedLive(input: StopInput) {
  return Effect.gen(function* () {
    const [mine] = yield* liveAttemptsOf([input.taskId])
    if (input.attemptId !== undefined && mine?.attemptId !== input.attemptId)
      return yield* Effect.fail(
        attemptEndedRefusal({
          taskId: input.taskId,
          attemptId: input.attemptId,
        }),
      )
    return mine
  })
}

export function stop(input: StopInput) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    const store = yield* ExecutionCoreCommit
    const reachedFrom = () =>
      input.alone === true
        ? Effect.succeed([input.taskId])
        : tasks.subtree(input.taskId).pipe(
            Effect.flatMap((subtree) =>
              Effect.filter(
                subtree.map((task) => task.taskId),
                (taskId) =>
                  Effect.map(
                    tasks.heldElsewhere(taskId),
                    (elsewhere) => !elsewhere,
                  ),
              ),
            ),
            Effect.map((taskIds) => [...taskIds, input.taskId]),
          )
    const gatheredTaskIds = yield* reachedFrom()
    yield* gathered(input, gatheredTaskIds)
    const commit = (at: string) =>
      store.commit(
        [input.taskId],
        Effect.gen(function* () {
          const taskIds = yield* reachedFrom()
          const live = yield* liveAttemptsOf(taskIds)
          const writes = taskIds.filter(
            (taskId) =>
              taskId === input.taskId ||
              live.some((attempt) => attempt.taskId === taskId),
          )
          const mine = yield* namedLive(input)
          if (input.alone === true && mine === undefined) {
            const nothing: Ended = { taskIds: [], attempts: [] }
            yield* completeStoppedTool(input.taskId)
            return nothing
          }
          const ended = yield* endTasksWithin({
            taskIds,
            writes,
            outcome: "stopped",
            reason: input.reason,
            by: { taskId: input.taskId, key: input.key },
            at,
          })
          yield* completeStoppedTool(input.taskId)
          return ended
        }),
      )
    const ended = yield* commit(yield* nowIso)
    yield* interruptInBackground(ended.attempts)
    return ended
  })
}

export function cancel(input: StopInput) {
  return Effect.gen(function* () {
    yield* gathered(input, [input.taskId])
    const done = yield* commitReleasing({
      taskIds: [input.taskId],
      sources: (ended: Ended) => ended.taskIds,
      body: (at) =>
        Effect.gen(function* () {
          const mine = yield* namedLive(input)
          if (input.alone === true && mine === undefined) {
            const nothing: Ended = { taskIds: [], attempts: [] }
            yield* completeStoppedTool(input.taskId)
            return nothing
          }
          const ended = yield* endTasksWithin({
            taskIds: [input.taskId],
            writes: [input.taskId],
            outcome: "canceled",
            reason: input.reason,
            by: { taskId: input.taskId, key: input.key },
            at,
          })
          yield* completeStoppedTool(input.taskId)
          return ended
        }),
      committed: (ended) => interruptInBackground(ended.attempts),
    })
    const ended: Ended = {
      taskIds: [...done.released.canceled, ...done.value.taskIds],
      attempts: [...done.released.ended, ...done.value.attempts],
    }
    return ended
  })
}
