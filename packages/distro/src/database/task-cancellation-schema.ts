import { index, sqliteTable, text } from "drizzle-orm/sqlite-core"

/** Durable retry queue for Task cancellation propagation. */
export const outerTaskCancellationIntents = sqliteTable(
  "outer_task_cancellation_intents",
  {
    commandKey: text("command_key").primaryKey(),
    taskId: text("task_id").notNull(),
    reason: text("reason").notNull(),
    evidenceRefsJson: text("evidence_refs_json").notNull(),
    requestedAt: text("requested_at").notNull(),
  },
  (table) => [
    index("outer_task_cancellation_intents_task_idx").on(
      table.taskId,
      table.requestedAt,
    ),
  ],
)
