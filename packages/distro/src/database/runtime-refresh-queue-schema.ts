import { index, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerRuntimeRefreshQueue = sqliteTable(
  "outer_runtime_refresh_queue",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull(),
    reason: text("reason").notNull(),
    spaceId: text("space_id"),
    pluginIdsJson: text("plugin_ids_json"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("outer_runtime_refresh_queue_user_created_idx").on(
      table.personId,
      table.createdAt,
    ),
    index("outer_runtime_refresh_queue_user_reason_idx").on(
      table.personId,
      table.reason,
    ),
  ],
)
