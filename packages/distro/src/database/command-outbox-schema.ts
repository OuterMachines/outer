import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerCommandOutbox = sqliteTable(
  "outer_command_outbox",
  {
    commandId: text("command_id").primaryKey(),
    kind: text("kind").notNull(),
    sourceEntryId: text("source_entry_id").notNull(),
    sourceTaskId: text("source_task_id"),
    target: text("target").notNull(),
    payloadJson: text("payload_json").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: text("next_attempt_at").notNull(),
    firstAttemptAt: text("first_attempt_at"),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("outer_command_outbox_due").on(table.nextAttemptAt, table.commandId),
    index("outer_command_outbox_kind_target_idx").on(table.kind, table.target),
  ],
)

export const commandOutboxCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "task.command-outbox",
    owner: "@outer/distro/task",
    tables: [outerCommandOutbox],
  })
