import type { TaskBudgets } from "@outer/gate/contracts/task-execution"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq, sql } from "drizzle-orm"
import { Clock, Data, Effect, type Types } from "effect"
import { outerResourceDebits } from "#outer/database/resource-debit-schema"
import { executionAttempts } from "#outer/execution-core/schema"

export class TaskBudgetError extends Data.TaggedError("TaskBudgetError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export function remainingTaskBudgets(
  task: Pick<TaskRecord, "taskId" | "budgets">,
) {
  return Effect.gen(function* () {
    const remaining: Types.Mutable<TaskBudgets> = { ...task.budgets }
    if (
      remaining.tokens === undefined &&
      remaining.turns === undefined &&
      remaining.time === undefined
    )
      return remaining
    const { db } = yield* SqliteGatewayDatabase
    if (remaining.tokens !== undefined || remaining.turns !== undefined) {
      const usage = yield* db
        .select({
          tokens: sql<number>`coalesce(sum(${outerResourceDebits.tokens}), 0)`,
          turns: sql<number>`coalesce(sum(${outerResourceDebits.iterations}), 0)`,
        })
        .from(outerResourceDebits)
        .where(eq(outerResourceDebits.taskId, task.taskId))
        .get()
      if (remaining.tokens !== undefined)
        remaining.tokens = Math.max(0, remaining.tokens - (usage?.tokens ?? 0))
      if (remaining.turns !== undefined)
        remaining.turns = Math.max(0, remaining.turns - (usage?.turns ?? 0))
    }
    if (remaining.time !== undefined) {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const elapsed = yield* db
        .select({
          seconds: sql<number>`coalesce(sum(max(0, (julianday(coalesce(${executionAttempts.endedAt}, ${at})) - julianday(${executionAttempts.startedAt})) * 86400)), 0)`,
        })
        .from(executionAttempts)
        .where(eq(executionAttempts.taskId, task.taskId))
        .get()
      remaining.time = Math.max(0, remaining.time - (elapsed?.seconds ?? 0))
    }
    return remaining
  }).pipe(
    Effect.mapError(
      (cause) =>
        new TaskBudgetError({
          message: "The Task's remaining budget could not be read.",
          cause,
        }),
    ),
  )
}

export function inheritTaskBudgets(input: {
  readonly requested: TaskBudgets | undefined
  readonly creator: Pick<TaskRecord, "taskId" | "budgets">
}) {
  return Effect.gen(function* () {
    const remaining = yield* remainingTaskBudgets(input.creator)
    const budgets: Types.Mutable<TaskBudgets> = { ...input.requested }
    for (const name of ["tokens", "turns", "time"] as const) {
      const limit = remaining[name]
      if (limit === undefined) continue
      const asked = budgets[name]
      if (asked !== undefined && asked > limit)
        return yield* new TaskBudgetError({
          message: `budgets_widened: ${name} (${asked}) exceeds creator ${input.creator.taskId}'s remaining budget (${Math.floor(limit)}).`,
        })
      budgets[name] = Math.floor(asked ?? limit)
    }
    return Object.keys(budgets).length === 0 ? undefined : budgets
  })
}
