import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerLearnedMcpTools = sqliteTable(
  "outer_learned_mcp_tools",
  {
    serverKey: text("server_key").notNull(),
    target: text("target").notNull(),
    toolsJson: text("tools_json").notNull(),
  },
  (table) => [primaryKey({ columns: [table.serverKey, table.target] })],
)

export const outerLearnedMcpEvents = sqliteTable("outer_learned_mcp_events", {
  serverKey: text("server_key").primaryKey(),
  eventsJson: text("events_json").notNull(),
  learnedAt: text("learned_at").notNull(),
})
