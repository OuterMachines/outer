import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerResourcePricingRates = sqliteTable(
  "outer_resource_pricing_rates",
  {
    rateId: text("rate_id").primaryKey(),
    rateVersion: integer("rate_version").notNull().default(1),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    amountDimension: text("amount_dimension").notNull(),
    tokenClass: text("token_class").notNull(),
    unit: text("unit").notNull(),
    currency: text("currency").notNull(),
    unitPriceMicros: integer("unit_price_micros").notNull(),
    effectiveFrom: text("effective_from").notNull(),
    effectiveUntil: text("effective_until"),
    source: text("source").notNull(),
    sourceRef: text("source_ref"),
    pricingBasis: text("pricing_basis").notNull().default("provider_list"),
    minimumInputTokens: integer("minimum_input_tokens"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_outer_resource_pricing_rates_lookup").on(
      table.providerId,
      table.modelId,
      table.amountDimension,
      table.effectiveFrom,
    ),
    index("idx_outer_resource_pricing_rates_effective").on(
      table.amountDimension,
      table.effectiveFrom,
      table.effectiveUntil,
    ),
  ],
)

export const outerResourcePriceTables = sqliteTable(
  "outer_resource_price_tables",
  {
    tableKey: text("table_key").primaryKey(),
    importedAt: text("imported_at").notNull(),
  },
)

export type OuterResourcePricingRateRow =
  typeof outerResourcePricingRates.$inferSelect
export type OuterResourcePricingRateInsert =
  typeof outerResourcePricingRates.$inferInsert
