import { Effect, Option } from "effect"
import { isActiveAttemptStatus } from "#outer/task/invocation/scheduler-internal/attempt-input"
import type { TaskQueryService } from "#outer/task/queries/service"

export const forgetEndedTurns = (
  queries: Pick<TaskQueryService["Service"], "getTask">,
  turns: Map<string, string>,
) =>
  Effect.forEach(
    [...turns],
    ([taskId, attemptId]) =>
      queries.getTask(taskId).pipe(
        Effect.map(
          Option.exists(
            (task) =>
              task.settlement?.lifecycle !== "terminal" &&
              task.attempts.some(
                (attempt) =>
                  attempt.attemptId === attemptId &&
                  isActiveAttemptStatus(attempt.status),
              ),
          ),
        ),
        Effect.orElseSucceed(() => true),
        Effect.map((runs) => {
          if (!runs && turns.get(taskId) === attemptId) turns.delete(taskId)
        }),
      ),
    { discard: true },
  )
