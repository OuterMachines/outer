import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export const outerTaskResourceLedger = sqliteTable(
  "outer_task_resource_ledger",
  {
    entryId: text("entry_id").primaryKey(),
    debitId: text("debit_id").notNull().unique(),
    taskId: text("task_id").notNull(),
    dimension: text("dimension").notNull(),
    authorityKey: text("authority_key").notNull(),
    resourceRootKey: text("resource_root_key").notNull(),
    meter: text("meter").notNull(),
    operation: text("operation").notNull(),
    amount: integer("amount").notNull(),
    limit: integer("limit"),
    usedAfter: integer("used_after").notNull(),
    subjectJson: text("subject_json").notNull(),
    reservationRef: text("reservation_ref"),
    recordJson: text("record_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("outer_task_resource_ledger_task_created_idx").on(
      table.taskId,
      table.createdAt,
      table.entryId,
    ),
    index("outer_task_resource_ledger_reservation_idx").on(
      table.reservationRef,
    ),
  ],
)

export const outerTaskResourceTotals = sqliteTable(
  "outer_task_resource_totals",
  {
    taskId: text("task_id").notNull(),
    authorityKey: text("authority_key").notNull(),
    used: integer("used").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.authorityKey] })],
)
