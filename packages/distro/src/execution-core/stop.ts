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
  readonly stopJobs?: boolean
  readonly attemptId?: string | undefined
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
        ? Effect.succeed([{ taskId: input.taskId, adoptedCommand: false }])
        : tasks.subtree(input.taskId).pipe(
            Effect.flatMap((subtree) =>
              Effect.filter(subtree, ({ taskId }) =>
                Effect.map(
                  tasks.heldElsewhere(taskId),
                  (elsewhere) => !elsewhere,
                ),
              ),
            ),
            Effect.map((tasks) => [
              ...tasks,
              { taskId: input.taskId, adoptedCommand: false },
            ]),
          )
    let leases = (yield* reachedFrom()).map((task) => task.taskId)
    yield* gathered(input, leases)
    const commit = (at: string, leased: ReadonlyArray<string>) =>
      store.commit(
        leased,
        Effect.gen(function* () {
          const targets = yield* reachedFrom()
          const taskIds = targets.map((task) => task.taskId)
          const covered = new Set(leased)
          if (taskIds.some((id) => !covered.has(id)))
            return { retryWith: taskIds }
          const live = yield* liveAttemptsOf(taskIds)
          const writes = targets
            .filter(
              ({ taskId, adoptedCommand }) =>
                taskId === input.taskId ||
                adoptedCommand ||
                live.some((attempt) => attempt.taskId === taskId),
            )
            .map((task) => task.taskId)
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
            stopJobs: input.stopJobs === true,
            reason: input.reason,
            by: { taskId: input.taskId, key: input.key },
            at,
          })
          yield* completeStoppedTool(input.taskId)
          return ended
        }),
      )
    for (;;) {
      const ended = yield* commit(yield* nowIso, leases)
      if ("retryWith" in ended) {
        leases = ended.retryWith
        continue
      }
      yield* interruptInBackground(ended.attempts)
      return ended
    }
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
