import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { int, sqliteTable, text } from "drizzle-orm/sqlite-core"

const gatewayStateSnapshots = sqliteTable("gateway_state_snapshots", {
  id: text("id").primaryKey(),
  version: int("version").notNull(),
  savedAt: text("saved_at").notNull(),
  data: text("data").notNull(),
})

export const sqliteGatewaySchema = {
  gatewayStateSnapshots,
}

export const gatewayStateCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "gateway-adapter.state-store",
    owner: "@outer/gate-adapters/sqlite",
    tables: [gatewayStateSnapshots],
  })
