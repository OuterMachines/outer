import { TaskGraphMaterialization } from "#outer/roots/authority-admission"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type TaskGoalRef,
  TaskGoalRevisionSchema,
} from "@outer/gate/contracts/root-goal"
import { Data, Effect, Option, Schema } from "effect"
import type { JournalReads } from "#outer/journal/journal-reads"
import { readTaskGoal } from "#outer/task/persistence/task-goals"

export class TaskGoalProjectionError extends Data.TaggedError(
  "TaskGoalProjectionError",
)<{
  readonly message: string
}> {}

export const makeTaskGoalProjection =
  (database: typeof SqliteGatewayDatabase.Service) =>
  (ref: TaskGoalRef, reads?: JournalReads) =>
    Effect.gen(function* () {
      const held = yield* readTaskGoal({ database, ref, reads }).pipe(
        Effect.mapError(
          (cause) =>
            new TaskGoalProjectionError({
              message: `The Task's goal could not be read from its stream: ${cause.message}`,
            }),
        ),
      )
      if (Option.isSome(held)) {
        return { goal: held.value, goalContent: held.value.goal }
      }
      const transaction = yield* SqliteTransactionContext
      const staged = yield* Effect.serviceOption(TaskGraphMaterialization)
      if (
        Option.isSome(transaction) &&
        transaction.value.database === database.db &&
        !transaction.value.readOnly &&
        Option.isSome(staged) &&
        staged.value.rootId === ref.rootId &&
        staged.value.taskIds.includes(ref.taskId)
      ) {
        const prepared = staged.value.taskGoals.find(
          (goal) =>
            goal.ref.rootId === ref.rootId &&
            goal.ref.taskId === ref.taskId &&
            goal.ref.revisionId === ref.revisionId &&
            goal.rootGoalRef?.rootId === ref.rootId &&
            goal.rootGoalRef.revisionId === staged.value.rootGoalRevisionId,
        )
        if (prepared) {
          const goal = yield* Schema.decodeUnknownEffect(
            TaskGoalRevisionSchema,
            { onExcessProperty: "error" },
          )(prepared)
          return { goal, goalContent: goal.goal }
        }
      }
      return yield* Effect.fail(
        new TaskGoalProjectionError({
          message: "The exact Task goal revision is not on its stream.",
        }),
      )
    })
