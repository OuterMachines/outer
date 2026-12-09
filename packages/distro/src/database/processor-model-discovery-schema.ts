import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerProcessorModelDiscoveries = sqliteTable(
  "outer_processor_model_discoveries",
  {
    personId: text("person_id").notNull(),
    processorId: text("processor_id").notNull(),
    accounts: text("accounts").notNull(),
    resultJson: text("result_json").notNull(),
    checkedAtMillis: integer("checked_at_millis").notNull(),
  },
  (table) => [primaryKey({ columns: [table.personId, table.processorId] })],
)

export const processorModelDiscoveryTables = {
  outerProcessorModelDiscoveries,
} as const
