import { TaskGraphMaterialization } from "#outer/roots/authority-admission"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type TaskGoalRef,
  type TaskGoalRevision,
  TaskGoalRevisionSchema,
} from "@outer/gate/contracts/root-goal"
import { Data, Effect, Option, Schema } from "effect"
import type { JournalReads } from "#outer/journal/journal-reads"
import { readTaskGoal } from "#outer/task/persistence/task-goals"
import { makeWeighedCache } from "#outer/util/weighed-cache"

export class TaskGoalProjectionError extends Data.TaggedError(
  "TaskGoalProjectionError",
)<{
  readonly message: string
}> {}

type ProjectedGoal = {
  readonly goal: TaskGoalRevision
  readonly goalContent: TaskGoalRevision["goal"]
}

const GOALS_KEPT = 16_384
const GOAL_BYTES_KEPT = 8 * 1024 * 1024
const GOAL_OVERHEAD_BYTES = 256

const keptGoals = makeWeighedCache<string, ProjectedGoal>({
  entries: GOALS_KEPT,
  bytes: GOAL_BYTES_KEPT,
  weigh: ({ goalContent }) =>
    GOAL_OVERHEAD_BYTES +
    2 * (goalContent.statement.length + (goalContent.details?.length ?? 0)),
})

function goalKey(
  database: typeof SqliteGatewayDatabase.Service,
  ref: TaskGoalRef,
) {
  return `${database.path}\u0000${ref.rootId}\u0000${ref.taskId}\u0000${ref.revisionId}`
}

export const makeTaskGoalProjection =
  (database: typeof SqliteGatewayDatabase.Service) =>
  (ref: TaskGoalRef, reads?: JournalReads) =>
    Effect.gen(function* () {
      const key = goalKey(database, ref)
      const kept = keptGoals.get(key)
      if (kept !== undefined) return kept
      const held = yield* readTaskGoal({ database, ref, reads }).pipe(
        Effect.mapError(
          (cause) =>
            new TaskGoalProjectionError({
              message: `The Task's goal could not be read from its stream: ${cause.message}`,
            }),
        ),
      )
      if (Option.isSome(held)) {
        const projected = { goal: held.value, goalContent: held.value.goal }
        keptGoals.set(key, projected)
        return projected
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
