import { Effect, Option } from "effect"
import { UNPLACED_PLACE } from "#outer/execution-core/plan"
import {
  ExecutionCoreTasks,
  type AttemptRow,
  type EndedBy,
} from "#outer/execution-core/ports"
import {
  clearInstanceAttempt,
  endAttempt,
  liveAttemptsOf,
} from "#outer/execution-core/rows"
import { dropTaskBranches } from "#outer/folders/branches/ended"
import { retireCopies } from "#outer/folders/copy-on-edit/copies"

export function endUnplacedOfClosedTask(input: {
  readonly taskId: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const ended: Array<AttemptRow> = []
    for (const live of yield* liveAttemptsOf([input.taskId])) {
      if (live.placeId !== UNPLACED_PLACE) continue
      const row = yield* endAttempt({
        attemptId: live.attemptId,
        taskId: input.taskId,
        outcome: "canceled",
        at: input.at,
        resultRef: null,
      })
      if (Option.isSome(row)) ended.push(row.value)
    }
    return ended
  })
}

export type EndedTasks = {
  readonly taskIds: ReadonlyArray<string>
  readonly attempts: ReadonlyArray<AttemptRow>
}

export function endTasksWithin(input: {
  readonly taskIds: ReadonlyArray<string>
  readonly writes: ReadonlyArray<string>
  readonly outcome: "stopped" | "canceled"
  readonly stopJobs?: boolean
  readonly reason: string
  readonly by: EndedBy
  readonly at: string
}) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    const live = yield* liveAttemptsOf(input.taskIds)
    const attempts: Array<AttemptRow> = []
    for (const taskId of input.writes) {
      const ending = live.find((attempt) => attempt.taskId === taskId)
      const row =
        ending === undefined
          ? Option.none<AttemptRow>()
          : yield* endAttempt({
              attemptId: ending.attemptId,
              outcome: input.outcome,
              at: input.at,
              resultRef: null,
            })
      if (Option.isSome(row)) {
        yield* clearInstanceAttempt(row.value.attemptId, input.at)
        attempts.push(row.value)
      }
      if (input.outcome === "canceled")
        yield* retireCopies({
          where: { kind: "task", taskId },
          at: input.at,
        }).pipe(Effect.andThen(dropTaskBranches(taskId)))
      yield* tasks.ended({
        taskId,
        attempt: Option.getOrNull(row),
        outcome: input.outcome,
        reason: input.reason,
        stopJobs: input.stopJobs === true,
        by: input.by,
        at: input.at,
      })
    }
    const done: EndedTasks = { taskIds: input.writes, attempts }
    return done
  })
}
