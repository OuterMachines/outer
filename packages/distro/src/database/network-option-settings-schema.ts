import { sql } from "drizzle-orm"
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerNetworkOptionSettings = sqliteTable(
  "outer_network_option_settings",
  {
    pluginId: text("plugin_id").primaryKey(),
    on: integer("on"),
    settingsJson: text("settings_json").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "outer_network_option_settings_on_check",
      sql`${table.on} IS NULL OR ${table.on} IN (0, 1)`,
    ),
  ],
)

export const networkOptionSettingsTables = {
  outerNetworkOptionSettings,
} as const
