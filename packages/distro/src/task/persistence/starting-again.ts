import { and, eq, sql } from "drizzle-orm"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"

const latestAttempt = (
  column: typeof executionAttempts.outcome | typeof executionAttempts.attemptId,
) =>
  sql<
    string | null
  >`(select ${column} from ${executionAttempts} where ${executionAttempts.taskId} = ${taskRows.taskId} order by ${executionAttempts.number} desc limit 1)`

export const latestAttemptOutcome = latestAttempt(executionAttempts.outcome)
export const latestAttemptId = latestAttempt(executionAttempts.attemptId)

export const isStartingAgain = and(
  eq(taskRows.status, "running"),
  eq(latestAttemptOutcome, "crashed"),
)
