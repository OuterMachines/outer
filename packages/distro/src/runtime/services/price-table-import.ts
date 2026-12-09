import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type {
  PriceTableDocument,
  PriceTableModel,
  PricingAmountDimension,
  PricingRateRow,
  PricingTokenClass,
} from "@outer/services/resource-accounting"
import { asc, gt } from "drizzle-orm"
import { Effect } from "effect"
import {
  assertResourcePricingTables,
  outerResourcePricingRates,
  seedResourcePricingRates,
} from "#outer/runtime/services/resource-costing"

type PricingDb = SqliteGatewayDatabaseService["db"]

const INSERT_BATCH = 400
const HELD_RATES_PAGE = 2000

const tokenClassByDimension = {
  tokens: "total",
  inputTokens: "input",
  outputTokens: "output",
  reasoningTokens: "reasoning",
  freshTokens: "fresh",
  reusedTokens: "reused",
  cacheWriteTokens: "cache_write",
  engineTokens: "engine",
} satisfies Record<PricingAmountDimension, PricingTokenClass>

type RateSpec = {
  readonly providerId: string
  readonly modelId: string
  readonly amountDimension: PricingAmountDimension
  readonly unitPriceMicros: number
  readonly minimumInputTokens?: number
}

type HeldRate = {
  readonly rateVersion: number
  readonly unitPriceMicros: number
  readonly effectiveFrom: string
  readonly effectiveUntil: string | null
  readonly source: string
}

type HeldRateRow = HeldRate & {
  readonly rateId: string
  readonly providerId: string
  readonly modelId: string
  readonly amountDimension: string
  readonly minimumInputTokens: number | null
}

function usdPerMillionToMicros(usd: number) {
  return Math.round(usd * 1_000_000)
}

function lineKey(spec: RateSpec) {
  return [
    spec.providerId,
    spec.modelId,
    spec.amountDimension,
    spec.minimumInputTokens ?? "base",
  ].join("\0")
}

function ratesForCost(input: {
  readonly providerId: string
  readonly modelId: string
  readonly minimumInputTokens?: number
  readonly cost: Omit<PriceTableModel, "tiers">
}): ReadonlyArray<RateSpec> {
  const dimensions = [
    ["inputTokens", input.cost.input],
    ["freshTokens", input.cost.input],
    ["reusedTokens", input.cost.cacheRead],
    ["cacheWriteTokens", input.cost.cacheWrite],
    ["outputTokens", input.cost.output],
  ] as const
  return dimensions.flatMap(([amountDimension, price]) =>
    price === undefined
      ? []
      : [
          {
            providerId: input.providerId,
            modelId: input.modelId,
            amountDimension,
            unitPriceMicros: usdPerMillionToMicros(price),
            ...(input.minimumInputTokens === undefined
              ? {}
              : { minimumInputTokens: input.minimumInputTokens }),
          },
        ],
  )
}

function priceTableSpecs(table: PriceTableDocument): ReadonlyArray<RateSpec> {
  return Object.entries(table.providers).flatMap(([providerId, models]) =>
    Object.entries(models).flatMap(([modelId, model]) => [
      ...ratesForCost({ providerId, modelId, cost: model }),
      ...(model.tiers ?? []).flatMap((tier) =>
        ratesForCost({
          providerId,
          modelId,
          minimumInputTokens: tier.inputTokensAbove + 1,
          cost: tier,
        }),
      ),
    ]),
  )
}

function heldRatesAfter(db: PricingDb, after: string | null) {
  return db
    .select({
      rateId: outerResourcePricingRates.rateId,
      providerId: outerResourcePricingRates.providerId,
      modelId: outerResourcePricingRates.modelId,
      amountDimension: outerResourcePricingRates.amountDimension,
      minimumInputTokens: outerResourcePricingRates.minimumInputTokens,
      rateVersion: outerResourcePricingRates.rateVersion,
      unitPriceMicros: outerResourcePricingRates.unitPriceMicros,
      effectiveFrom: outerResourcePricingRates.effectiveFrom,
      effectiveUntil: outerResourcePricingRates.effectiveUntil,
      source: outerResourcePricingRates.source,
    })
    .from(outerResourcePricingRates)
    .where(
      after === null ? undefined : gt(outerResourcePricingRates.rateId, after),
    )
    .orderBy(asc(outerResourcePricingRates.rateId))
    .limit(HELD_RATES_PAGE)
}

function heldRates(db: PricingDb) {
  return Effect.gen(function* () {
    const held = new Map<string, Array<HeldRate>>()
    let after: string | null = null
    for (;;) {
      const page: ReadonlyArray<HeldRateRow> = yield* heldRatesAfter(db, after)
      for (const row of page) {
        const key = [
          row.providerId,
          row.modelId,
          row.amountDimension,
          row.minimumInputTokens ?? "base",
        ].join("\0")
        const line = held.get(key) ?? []
        line.push(row)
        held.set(key, line)
      }
      const last = page.at(-1)
      if (last === undefined || page.length < HELD_RATES_PAGE) return held
      after = last.rateId
      yield* Effect.yieldNow
    }
  })
}

export function importPriceTable(input: {
  readonly db: PricingDb
  readonly table: PriceTableDocument
  readonly tableId: string
  readonly pluginKey: string
  readonly observedAt: string
}) {
  return Effect.gen(function* () {
    yield* assertResourcePricingTables(input.db)
    const held = yield* heldRates(input.db)
    const sourceRef = `price-table:${input.pluginKey}:${input.tableId}`
    const rate = (spec: RateSpec, rateVersion: number): PricingRateRow => ({
      rateId: `provider-import:${input.tableId}:${spec.providerId}:${spec.modelId}:${spec.amountDimension}:${spec.minimumInputTokens ?? "base"}:v${rateVersion}`,
      rateVersion,
      providerId: spec.providerId,
      modelId: spec.modelId,
      amountDimension: spec.amountDimension,
      tokenClass: tokenClassByDimension[spec.amountDimension],
      unit: "per_1m_tokens",
      currency: "USD",
      unitPriceMicros: spec.unitPriceMicros,
      effectiveFrom: input.observedAt,
      source: "provider_import",
      sourceRef,
      pricingBasis: "provider_list",
      ...(spec.minimumInputTokens === undefined
        ? {}
        : { minimumInputTokens: spec.minimumInputTokens }),
      createdAt: input.observedAt,
    })
    const first: Array<PricingRateRow> = []
    const next: Array<PricingRateRow> = []
    let deferred = 0
    const specs = priceTableSpecs(input.table)
    for (const spec of specs) {
      const line = held.get(lineKey(spec))
      if (line === undefined) {
        first.push(rate(spec, 1))
        continue
      }
      const current = line
        .filter(
          (entry) =>
            entry.effectiveFrom <= input.observedAt &&
            (entry.effectiveUntil === null ||
              entry.effectiveUntil > input.observedAt),
        )
        .sort((left, right) =>
          left.effectiveFrom === right.effectiveFrom
            ? right.rateVersion - left.rateVersion
            : left.effectiveFrom < right.effectiveFrom
              ? 1
              : -1,
        )[0]
      if (current?.unitPriceMicros === spec.unitPriceMicros) continue
      if (
        current?.source === "admin_override" ||
        (current !== undefined && current.effectiveUntil !== null) ||
        line.some((entry) => entry.effectiveFrom > input.observedAt)
      ) {
        deferred += 1
        continue
      }
      next.push(
        rate(
          spec,
          line.reduce(
            (version, entry) => Math.max(version, entry.rateVersion),
            0,
          ) + 1,
        ),
      )
    }
    for (let start = 0; start < first.length; start += INSERT_BATCH) {
      yield* input.db.insert(outerResourcePricingRates).values(
        first.slice(start, start + INSERT_BATCH).map((entry) => ({
          ...entry,
          effectiveUntil: null,
          sourceRef,
          minimumInputTokens: entry.minimumInputTokens ?? null,
        })),
      )
      yield* Effect.yieldNow
    }
    if (next.length > 0)
      yield* seedResourcePricingRates({ db: input.db, rates: next })
    return {
      imported: first.length + next.length,
      examined: specs.length,
      deferred,
    }
  })
}
