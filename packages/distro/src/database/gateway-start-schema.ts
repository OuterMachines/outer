import { sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerGatewayStarts = sqliteTable("outer_gateway_starts", {
  startedAt: text("started_at").primaryKey(),
  readyAt: text("ready_at"),
  pluginsActiveAt: text("plugins_active_at"),
})

export const gatewayStartTables = { outerGatewayStarts } as const
