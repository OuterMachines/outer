import { sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerComputerPluginSetups = sqliteTable(
  "outer_computer_plugin_setups",
  {
    pluginId: text("plugin_id").primaryKey(),
    entryJson: text("entry_json").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
)

export const computerPluginSetupTables = {
  outerComputerPluginSetups,
} as const
