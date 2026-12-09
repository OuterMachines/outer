import { sql } from "drizzle-orm"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"

export const latestAttemptOutcome = sql<
  string | null
>`(select ${executionAttempts.outcome} from ${executionAttempts} where ${executionAttempts.taskId} = ${taskRows.taskId} order by ${executionAttempts.number} desc limit 1)`
