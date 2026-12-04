import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export const outerTaskReturns = sqliteTable(
  "outer_task_returns",
  {
    taskId: text("task_id").notNull(),
    sourceTaskId: text("source_task_id").notNull(),
    sourceEntryId: text("source_entry_id").notNull(),
    entryId: text("entry_id").notNull(),
    admittedAt: text("admitted_at").notNull(),
    valueJson: text("value_json").notNull(),
    sequence: integer("sequence").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.taskId, table.sourceTaskId, table.sourceEntryId],
    }),
    index("outer_task_returns_source").on(table.sourceTaskId, table.admittedAt),
    index("outer_task_returns_source_recipient_sequence_idx").on(
      table.sourceTaskId,
      table.taskId,
      table.sequence,
      table.admittedAt,
      table.entryId,
    ),
  ],
)

export const taskReturnCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "task.return-projection",
    owner: "@outer/distro/task",
    tables: [outerTaskReturns],
  })
