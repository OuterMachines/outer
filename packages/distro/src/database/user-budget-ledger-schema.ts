import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerUserBudgetLedger = sqliteTable(
  "outer_user_budget_ledger",
  {
    entryId: text("entry_id").primaryKey(),
    personId: text("person_id").notNull(),
    taskId: text("task_id").notNull(),
    attemptId: text("attempt_id"),
    meter: text("meter").notNull(),
    operation: text("operation").notNull(),
    amount: integer("amount").notNull(),
    attemptedAmount: integer("attempted_amount").notNull(),
    limit: integer("limit").notNull(),
    subjectJson: text("subject_json").notNull(),
    recordJson: text("record_json").notNull(),
    source: text("source"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_outer_user_budget_ledger_person_meter_created").on(
      table.personId,
      table.meter,
      table.createdAt,
      table.amount,
    ),
    index("idx_outer_user_budget_ledger_task_created").on(
      table.taskId,
      table.meter,
      table.createdAt,
      table.amount,
    ),
  ],
)
