import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { GatewayRecordSchema, type GatewayRecord } from "@outer/gate"
import {
  type PricingAmountDimension,
  PricingRateRow,
  type PricingRateRow as PricingRateRowType,
  type PricingTokenClass,
  type ResourceMeterBilling as ResourceMeterBillingType,
  ResourceMeterCostRollup,
  type ResourceMeterDebitRate as ResourceMeterDebitRateType,
  type ResourceMeterDebit as ResourceMeterDebitType,
  type ResourceMeterModelMatch as ResourceMeterModelMatchType,
  type ResourceMeterPricedDebit as ResourceMeterPricedDebitType,
  type ResourceMeterUnpricedDebit as ResourceMeterUnpricedDebitType,
} from "@outer/services/resource-accounting"
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import {
  outerResourcePricingRates,
  type OuterResourcePricingRateInsert,
  type OuterResourcePricingRateRow,
} from "#outer/database/resource-pricing-schema"

export { outerResourcePricingRates }

type PricingDb = SqliteGatewayDatabaseService["db"]

const decodePricingRateRow = Schema.decodeUnknownEffect(PricingRateRow)
const decodeCostRollup = Schema.decodeUnknownEffect(ResourceMeterCostRollup)

const detailedPricingDimensions = [
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "freshTokens",
  "reusedTokens",
  "cacheWriteTokens",
  "engineTokens",
] as const satisfies ReadonlyArray<PricingAmountDimension>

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

function whereAll(conditions: ReadonlyArray<SQL | undefined>) {
  const filtered = conditions.filter(
    (condition): condition is SQL => condition !== undefined,
  )
  if (filtered.length === 0) return undefined
  if (filtered.length === 1) return filtered[0]
  return and(...filtered)
}

function recordField(value: unknown): GatewayRecord | undefined {
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
  )
}

function stringField(record: GatewayRecord | undefined, field: string) {
  const value = record?.[field]
  const decoded = Schema.decodeUnknownOption(Schema.String)(value)
  return Option.isSome(decoded) ? decoded.value.trim() || undefined : undefined
}

type DebitPricingIdentity = {
  readonly billing: ResourceMeterBillingType
  readonly priceProviderId: string | undefined
  readonly servedModelId: string | undefined
  readonly routeModelId: string | undefined
  readonly routePriceProviderId: string | undefined
  readonly routePriceModelId: string | undefined
}

function debitPricingIdentity(
  debit: ResourceMeterDebitType,
): DebitPricingIdentity {
  const metadata = recordField(debit.metadata)
  return {
    billing:
      stringField(metadata, "billing") === "subscription"
        ? "subscription"
        : "metered",
    priceProviderId: stringField(metadata, "priceProviderId"),
    servedModelId: stringField(metadata, "servedModelId"),
    routeModelId: stringField(metadata, "modelId"),
    routePriceProviderId: stringField(metadata, "routePriceProviderId"),
    routePriceModelId: stringField(metadata, "routePriceModelId"),
  }
}

type PricingCandidate = {
  readonly providerId: string
  readonly modelId: string
  readonly modelMatch: ResourceMeterModelMatchType | undefined
}

const trailingDate = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u

function pricingCandidates(
  named: DebitPricingIdentity,
  providerId: string,
): ReadonlyArray<PricingCandidate> {
  const candidates: Array<PricingCandidate> = []
  const served = named.servedModelId
  if (served !== undefined) {
    candidates.push({ providerId, modelId: served, modelMatch: undefined })
    const undated = served.replace(trailingDate, "")
    if (undated !== served && undated !== "")
      candidates.push({
        providerId,
        modelId: undated,
        modelMatch: "served_without_date",
      })
  }
  const route = {
    providerId: named.routePriceProviderId ?? providerId,
    modelId: named.routePriceModelId ?? named.routeModelId,
  }
  const routeModelId = route.modelId
  if (
    routeModelId !== undefined &&
    !candidates.some(
      (candidate) =>
        candidate.providerId === route.providerId &&
        candidate.modelId === routeModelId,
    )
  )
    candidates.push({
      providerId: route.providerId,
      modelId: routeModelId,
      modelMatch: "route_model",
    })
  return candidates
}

function derivedRateDimension(
  dimension: PricingAmountDimension,
): PricingAmountDimension | undefined {
  return dimension === "reusedTokens" || dimension === "cacheWriteTokens"
    ? "inputTokens"
    : undefined
}

/**
 * Fresh, cache-read and cache-write tokens decompose `inputTokens` rather than
 * adding to it, so a debit that carries both the sum and its split must be
 * priced on one or the other. The split wins when it is exact, because each
 * cache class can carry its own rate; anything else keeps the sum.
 */
function inputSupersededByCacheSplit(amount: ResourceMeterDebitType["amount"]) {
  if (amount.inputTokens === undefined) return false
  if (
    amount.freshTokens === undefined &&
    amount.reusedTokens === undefined &&
    amount.cacheWriteTokens === undefined
  ) {
    return false
  }
  return (
    (amount.freshTokens ?? 0) +
      (amount.reusedTokens ?? 0) +
      (amount.cacheWriteTokens ?? 0) ===
    amount.inputTokens
  )
}

/**
 * `reasoningTokens` are a slice of `outputTokens`, not a further charge on top
 * of them — a provider that bills thinking bills it as output. Pricing both
 * would charge the same tokens twice, so the output total wins whenever it
 * covers the reasoning slice. A debit that reports reasoning without any output
 * total keeps its reasoning dimension and prices on that.
 */
function reasoningSupersededByOutput(amount: ResourceMeterDebitType["amount"]) {
  if (amount.reasoningTokens === undefined) return false
  if (amount.outputTokens === undefined) return false
  return amount.reasoningTokens <= amount.outputTokens
}

function pricedDimensions(
  amount: ResourceMeterDebitType["amount"],
): ReadonlyArray<{
  readonly amountDimension: PricingAmountDimension
  readonly amount: number
}> {
  const supersededInput = inputSupersededByCacheSplit(amount)
  const supersededReasoning = reasoningSupersededByOutput(amount)
  const detailed = detailedPricingDimensions.flatMap((amountDimension) => {
    if (supersededInput && amountDimension === "inputTokens") return []
    if (supersededReasoning && amountDimension === "reasoningTokens") return []
    const value = amount[amountDimension] ?? 0
    return value > 0 ? [{ amountDimension, amount: value }] : []
  })
  if (detailed.length > 0) return detailed
  const tokens = amount.tokens ?? 0
  return tokens > 0 ? [{ amountDimension: "tokens", amount: tokens }] : []
}

function pricingRateToInsert(
  rate: PricingRateRowType,
): OuterResourcePricingRateInsert {
  return {
    rateId: rate.rateId,
    rateVersion: rate.rateVersion,
    providerId: rate.providerId,
    modelId: rate.modelId,
    amountDimension: rate.amountDimension,
    tokenClass: rate.tokenClass,
    unit: rate.unit,
    currency: rate.currency,
    unitPriceMicros: rate.unitPriceMicros,
    effectiveFrom: rate.effectiveFrom,
    effectiveUntil: rate.effectiveUntil ?? null,
    source: rate.source,
    sourceRef: rate.sourceRef ?? null,
    pricingBasis: rate.pricingBasis,
    minimumInputTokens: rate.minimumInputTokens ?? null,
    createdAt: rate.createdAt,
  }
}

function normalizedRate(rate: PricingRateRowType) {
  return {
    ...rate,
    effectiveUntil: rate.effectiveUntil ?? undefined,
  }
}

function sameRate(left: PricingRateRowType, right: PricingRateRowType) {
  return (
    JSON.stringify(normalizedRate(left)) ===
    JSON.stringify(normalizedRate(right))
  )
}

function rateCostMicros(input: {
  readonly amount: number
  readonly rate: PricingRateRowType
}) {
  return Math.floor(
    (input.amount * input.rate.unitPriceMicros) / 1_000_000 + 0.5,
  )
}

const RATE_MODEL_BATCH_SIZE = 200

function rateBucketKey(
  providerId: string,
  modelId: string,
  amountDimension: PricingAmountDimension,
) {
  return `${providerId}\u0000${modelId}\u0000${amountDimension}`
}

function comparePricingRates(
  left: PricingRateRowType,
  right: PricingRateRowType,
) {
  return (
    (right.minimumInputTokens ?? 0) - (left.minimumInputTokens ?? 0) ||
    right.effectiveFrom.localeCompare(left.effectiveFrom) ||
    right.createdAt.localeCompare(left.createdAt) ||
    left.rateId.localeCompare(right.rateId)
  )
}

function validateEffectiveWindow(rate: PricingRateRowType) {
  if (rate.tokenClass !== tokenClassByDimension[rate.amountDimension]) {
    return Effect.fail(
      new Error(
        `Pricing rate ${rate.rateId} tokenClass ${rate.tokenClass} does not match ${rate.amountDimension}.`,
      ),
    )
  }
  if (
    rate.effectiveUntil !== undefined &&
    rate.effectiveUntil <= rate.effectiveFrom
  ) {
    return Effect.fail(
      new Error(
        `Pricing rate ${rate.rateId} effectiveUntil must be after effectiveFrom.`,
      ),
    )
  }
  return Effect.void
}

/**
 * Finds a rate on the same line whose window genuinely collides with this one.
 *
 * Two rates collide only when neither strictly precedes the other. An earlier
 * rate with no `effectiveUntil` does **not** collide with a later one: "no end"
 * means "in force until something supersedes it", and lookup already prefers
 * the latest window that had started when a debit occurred. Without that,
 * rows being immutable would make an open-ended price unchangeable forever,
 * and a price could never be corrected — which is the whole point of dating it.
 */
function overlapWhere(rate: PricingRateRowType) {
  return whereAll([
    eq(outerResourcePricingRates.providerId, rate.providerId),
    eq(outerResourcePricingRates.modelId, rate.modelId),
    eq(outerResourcePricingRates.amountDimension, rate.amountDimension),
    eq(outerResourcePricingRates.tokenClass, rate.tokenClass),
    rate.minimumInputTokens === undefined
      ? isNull(outerResourcePricingRates.minimumInputTokens)
      : eq(
          outerResourcePricingRates.minimumInputTokens,
          rate.minimumInputTokens,
        ),
    ne(outerResourcePricingRates.rateId, rate.rateId),
    or(
      // Two windows starting at the same instant are simply ambiguous.
      eq(outerResourcePricingRates.effectiveFrom, rate.effectiveFrom),
      // An earlier bounded window that has not closed by the time this starts.
      and(
        lt(outerResourcePricingRates.effectiveFrom, rate.effectiveFrom),
        isNotNull(outerResourcePricingRates.effectiveUntil),
        gt(outerResourcePricingRates.effectiveUntil, rate.effectiveFrom),
      ),
      // This window is the earlier one and has not closed by the time that starts.
      rate.effectiveUntil
        ? and(
            gt(outerResourcePricingRates.effectiveFrom, rate.effectiveFrom),
            lt(outerResourcePricingRates.effectiveFrom, rate.effectiveUntil),
          )
        : undefined,
    ),
  ])
}

/** Every persisted rate on the same provider/model/dimension/class line. */
function rateLineWhere(rate: PricingRateRowType) {
  return whereAll([
    eq(outerResourcePricingRates.providerId, rate.providerId),
    eq(outerResourcePricingRates.modelId, rate.modelId),
    eq(outerResourcePricingRates.amountDimension, rate.amountDimension),
    eq(outerResourcePricingRates.tokenClass, rate.tokenClass),
    rate.minimumInputTokens === undefined
      ? isNull(outerResourcePricingRates.minimumInputTokens)
      : eq(
          outerResourcePricingRates.minimumInputTokens,
          rate.minimumInputTokens,
        ),
    ne(outerResourcePricingRates.rateId, rate.rateId),
  ])
}

/**
 * Keeps a rate line's versions ordered the same way its windows are.
 *
 * A version is only meaningful if it says which revision of a price this is, so
 * two rates on one line may not share a version, and the later window must be
 * the later version. Without this, "version 2" could name an older price than
 * "version 1" and reporting the version per debit would tell nobody anything.
 */
function validateRateLineVersion(input: {
  readonly db: PricingDb
  readonly rate: PricingRateRowType
}) {
  return Effect.gen(function* () {
    const siblings = yield* input.db
      .select({
        rateId: outerResourcePricingRates.rateId,
        rateVersion: outerResourcePricingRates.rateVersion,
        effectiveFrom: outerResourcePricingRates.effectiveFrom,
      })
      .from(outerResourcePricingRates)
      .where(rateLineWhere(input.rate))
      .all()
    for (const sibling of siblings) {
      if (sibling.rateVersion === input.rate.rateVersion) {
        return yield* Effect.fail(
          new Error(
            `Pricing rate ${input.rate.rateId} reuses version ${input.rate.rateVersion} already held by ${sibling.rateId}.`,
          ),
        )
      }
      const versionsFollowWindows =
        input.rate.effectiveFrom > sibling.effectiveFrom
          ? input.rate.rateVersion > sibling.rateVersion
          : input.rate.rateVersion < sibling.rateVersion
      if (!versionsFollowWindows) {
        return yield* Effect.fail(
          new Error(
            `Pricing rate ${input.rate.rateId} version ${input.rate.rateVersion} does not follow the effective order of ${sibling.rateId} version ${sibling.rateVersion}.`,
          ),
        )
      }
    }
    return yield* Effect.void
  })
}

const pricingTablesChecked = new WeakSet<PricingDb>()

/** Verifies the pricing-rate table and its version column exist before costing. */
export function assertResourcePricingTables(db: PricingDb) {
  return Effect.gen(function* () {
    if (pricingTablesChecked.has(db)) return yield* Effect.void
    const rows = yield* db.all<{ name: string }>(sql`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name = ${"outer_resource_pricing_rates"}
    `)
    if (rows.length === 0) {
      return yield* Effect.fail(
        new Error(
          "Resource pricing table is missing; declare the current product schema before costing ResourceMeterService rollups.",
        ),
      )
    }
    const columns = yield* db.all<{ name: string }>(
      sql`PRAGMA table_info(${sql.raw("outer_resource_pricing_rates")})`,
    )
    const requiredColumns = [
      "rate_version",
      "source_ref",
      "pricing_basis",
      "minimum_input_tokens",
    ]
    const missingColumns = requiredColumns.filter(
      (name) => !columns.some((column) => column.name === name),
    )
    if (missingColumns.length > 0) {
      return yield* Effect.fail(
        new Error(
          `Resource pricing table is missing columns ${missingColumns.join(", ")}; declare the current product schema before costing ResourceMeterService rollups.`,
        ),
      )
    }
    pricingTablesChecked.add(db)
    return yield* Effect.void
  })
}

/** Decodes one persisted pricing-rate row from the substrate table. */
function pricingRateFromRow(row: OuterResourcePricingRateRow) {
  const rate = {
    rateId: row.rateId,
    rateVersion: row.rateVersion,
    providerId: row.providerId,
    modelId: row.modelId,
    amountDimension: row.amountDimension,
    tokenClass: row.tokenClass,
    unit: row.unit,
    currency: row.currency,
    unitPriceMicros: row.unitPriceMicros,
    effectiveFrom: row.effectiveFrom,
    source: row.source,
    pricingBasis: row.pricingBasis,
    createdAt: row.createdAt,
  }
  if (row.effectiveUntil)
    Object.assign(rate, { effectiveUntil: row.effectiveUntil })
  if (row.sourceRef) Object.assign(rate, { sourceRef: row.sourceRef })
  if (row.minimumInputTokens !== null) {
    Object.assign(rate, { minimumInputTokens: row.minimumInputTokens })
  }
  return decodePricingRateRow(rate)
}

/** Seeds immutable pricing rows, rejecting changed rateIds and overlapping windows. */
export function seedResourcePricingRates(input: {
  readonly db: PricingDb
  readonly rates: ReadonlyArray<PricingRateRowType>
}) {
  return Effect.gen(function* () {
    yield* assertResourcePricingTables(input.db)
    const rates = yield* Schema.decodeUnknownEffect(
      Schema.Array(PricingRateRow),
    )(input.rates)
    for (const rate of rates) {
      yield* validateEffectiveWindow(rate)
      const existing = yield* input.db
        .select()
        .from(outerResourcePricingRates)
        .where(eq(outerResourcePricingRates.rateId, rate.rateId))
        .get()
      if (existing) {
        const existingRate = yield* pricingRateFromRow(existing)
        if (!sameRate(existingRate, rate)) {
          return yield* Effect.fail(
            new Error(
              `Pricing rate ${rate.rateId} already exists with different immutable fields.`,
            ),
          )
        }
        continue
      }
      const overlapping = yield* input.db
        .select({ rateId: outerResourcePricingRates.rateId })
        .from(outerResourcePricingRates)
        .where(overlapWhere(rate))
        .limit(1)
        .get()
      if (overlapping) {
        return yield* Effect.fail(
          new Error(
            `Pricing rate ${rate.rateId} overlaps existing rate ${overlapping.rateId}.`,
          ),
        )
      }
      yield* validateRateLineVersion({ db: input.db, rate })
      yield* input.db
        .insert(outerResourcePricingRates)
        .values(pricingRateToInsert(rate))
    }
    return yield* Effect.void
  })
}

type PricingRateIndex = ReadonlyMap<string, ReadonlyArray<PricingRateRowType>>

function loadPricingRateIndex(input: {
  readonly db: PricingDb
  readonly modelsByProvider: ReadonlyMap<string, ReadonlySet<string>>
}) {
  return Effect.gen(function* () {
    const buckets = new Map<string, Array<PricingRateRowType>>()
    for (const [providerId, modelSet] of input.modelsByProvider) {
      const models = [...modelSet]
      for (let at = 0; at < models.length; at += RATE_MODEL_BATCH_SIZE) {
        const rows = yield* input.db
          .select()
          .from(outerResourcePricingRates)
          .where(
            and(
              eq(outerResourcePricingRates.providerId, providerId),
              inArray(
                outerResourcePricingRates.modelId,
                models.slice(at, at + RATE_MODEL_BATCH_SIZE),
              ),
            ),
          )
          .all()
        for (const row of rows) {
          const rate = yield* pricingRateFromRow(row)
          const key = rateBucketKey(
            rate.providerId,
            rate.modelId,
            rate.amountDimension,
          )
          const bucket = buckets.get(key)
          if (bucket === undefined) buckets.set(key, [rate])
          else bucket.push(rate)
        }
      }
    }
    for (const bucket of buckets.values()) bucket.sort(comparePricingRates)
    return buckets satisfies PricingRateIndex
  })
}

function firstActiveRate(
  rates: ReadonlyArray<PricingRateRowType> | undefined,
  occurredAt: string,
  inputTokens: number,
): PricingRateRowType | null {
  if (rates === undefined) return null
  for (const rate of rates) {
    if (rate.effectiveFrom > occurredAt) continue
    if (rate.effectiveUntil !== undefined && rate.effectiveUntil <= occurredAt)
      continue
    if (
      rate.minimumInputTokens !== undefined &&
      rate.minimumInputTokens > inputTokens
    )
      continue
    return rate
  }
  return null
}

function findEffectivePricingRateFromIndex(input: {
  readonly index: PricingRateIndex
  readonly providerId: string
  readonly modelId: string
  readonly amountDimension: PricingAmountDimension
  readonly occurredAt: string
  readonly inputTokens: number
}): PricingRateRowType | null {
  const exact = firstActiveRate(
    input.index.get(
      rateBucketKey(input.providerId, input.modelId, input.amountDimension),
    ),
    input.occurredAt,
    input.inputTokens,
  )
  if (exact !== null) return exact
  if (input.amountDimension !== "tokens") {
    const combined = firstActiveRate(
      input.index.get(rateBucketKey(input.providerId, input.modelId, "tokens")),
      input.occurredAt,
      input.inputTokens,
    )
    if (combined !== null) return combined
  }
  if (input.modelId !== "*") {
    const providerWide = firstActiveRate(
      input.index.get(
        rateBucketKey(input.providerId, "*", input.amountDimension),
      ),
      input.occurredAt,
      input.inputTokens,
    )
    if (providerWide !== null) return providerWide
  }
  if (input.providerId !== "*" || input.modelId !== "*") {
    return firstActiveRate(
      input.index.get(rateBucketKey("*", "*", input.amountDimension)),
      input.occurredAt,
      input.inputTokens,
    )
  }
  return null
}

type DebitRates = ReadonlyArray<ResourceMeterDebitRateType>

function debitRatesFor(input: {
  readonly index: PricingRateIndex
  readonly debit: ResourceMeterDebitType
  readonly dimensions: ReturnType<typeof pricedDimensions>
  readonly candidate: PricingCandidate
}) {
  const rates: Array<ResourceMeterDebitRateType> = []
  for (const dimension of input.dimensions) {
    const lookup = {
      index: input.index,
      providerId: input.candidate.providerId,
      modelId: input.candidate.modelId,
      occurredAt: input.debit.occurredAt,
      inputTokens: input.debit.amount.inputTokens ?? 0,
    }
    const own = findEffectivePricingRateFromIndex({
      ...lookup,
      amountDimension: dimension.amountDimension,
    })
    const derivedFrom = own
      ? undefined
      : derivedRateDimension(dimension.amountDimension)
    const rate =
      own ??
      (derivedFrom === undefined
        ? null
        : findEffectivePricingRateFromIndex({
            ...lookup,
            amountDimension: derivedFrom,
          }))
    if (!rate)
      return { priced: false, dimension: dimension.amountDimension } as const
    const debitRate = {
      rateId: rate.rateId,
      rateVersion: rate.rateVersion,
      effectiveFrom: rate.effectiveFrom,
      providerId: rate.providerId,
      modelId: rate.modelId,
      amountDimension: dimension.amountDimension,
      tokenClass: rate.tokenClass,
      source: rate.source,
      pricingBasis: rate.pricingBasis,
      unitPriceMicros: rate.unitPriceMicros,
      amount: dimension.amount,
      usdMicros: rateCostMicros({ amount: dimension.amount, rate }),
    }
    if (rate.sourceRef) Object.assign(debitRate, { sourceRef: rate.sourceRef })
    if (rate.minimumInputTokens !== undefined) {
      Object.assign(debitRate, {
        minimumInputTokens: rate.minimumInputTokens,
      })
    }
    if (derivedFrom !== undefined) Object.assign(debitRate, { derivedFrom })
    if (input.candidate.modelMatch !== undefined)
      Object.assign(debitRate, { modelMatch: input.candidate.modelMatch })
    rates.push(debitRate)
  }
  return { priced: true, rates } as const
}

export function costResourceMeterDebits(input: {
  readonly db: PricingDb
  readonly debits: ReadonlyArray<ResourceMeterDebitType>
}) {
  return Effect.gen(function* () {
    yield* assertResourcePricingTables(input.db)
    let usdMicros = 0
    let subscriptionUsdMicros = 0
    const pricedDebitIds: string[] = []
    const unpricedDebitIds: string[] = []
    const rateIds: string[] = []
    const seenPriced = new Set<string>()
    const seenUnpriced = new Set<string>()
    const seenRateIds = new Set<string>()
    const pricedDebits: ResourceMeterPricedDebitType[] = []
    const unpricedDebits: ResourceMeterUnpricedDebitType[] = []

    const prepared = input.debits.flatMap((debit) => {
      const dimensions = pricedDimensions(debit.amount)
      if (dimensions.length === 0) return []
      const named = debitPricingIdentity(debit)
      const providerId = named.priceProviderId
      const candidates =
        providerId === undefined ? [] : pricingCandidates(named, providerId)
      return [{ debit, dimensions, named, providerId, candidates }]
    })

    const modelsByProvider = new Map<string, Set<string>>()
    const addModel = (providerId: string, modelId: string) => {
      let models = modelsByProvider.get(providerId)
      if (models === undefined) {
        models = new Set<string>()
        modelsByProvider.set(providerId, models)
      }
      models.add(modelId)
    }
    for (const entry of prepared) {
      for (const candidate of entry.candidates) {
        addModel(candidate.providerId, candidate.modelId)
        addModel(candidate.providerId, "*")
        addModel("*", "*")
      }
    }
    const index =
      modelsByProvider.size === 0
        ? new Map<string, ReadonlyArray<PricingRateRowType>>()
        : yield* loadPricingRateIndex({ db: input.db, modelsByProvider })

    const recordUnpriced = (entry: ResourceMeterUnpricedDebitType) => {
      if (seenUnpriced.has(entry.debitId)) return
      seenUnpriced.add(entry.debitId)
      unpricedDebitIds.push(entry.debitId)
      unpricedDebits.push(entry)
    }

    for (const {
      debit,
      dimensions,
      named,
      providerId,
      candidates,
    } of prepared) {
      const routeModel =
        named.routeModelId === undefined
          ? {}
          : { routeModelId: named.routeModelId }
      if (providerId === undefined) {
        recordUnpriced({
          debitId: debit.debitId,
          reason: "model_identity_missing",
          billing: named.billing,
          ...routeModel,
        })
        continue
      }
      let priced:
        | { readonly candidate: PricingCandidate; readonly rates: DebitRates }
        | undefined
      let missedDimension: PricingAmountDimension | undefined
      for (const candidate of candidates) {
        const attempt = debitRatesFor({
          index,
          debit,
          dimensions,
          candidate,
        })
        if (attempt.priced) {
          priced = { candidate, rates: attempt.rates }
          break
        }
        missedDimension ??= attempt.dimension
      }
      if (priced === undefined) {
        const unpriced: ResourceMeterUnpricedDebitType = {
          debitId: debit.debitId,
          reason:
            named.servedModelId === undefined
              ? "served_model_missing"
              : "no_effective_rate",
          billing: named.billing,
          providerId,
          ...routeModel,
        }
        if (named.servedModelId !== undefined) {
          Object.assign(unpriced, { modelId: named.servedModelId })
          if (missedDimension !== undefined)
            Object.assign(unpriced, { amountDimension: missedDimension })
        }
        recordUnpriced(unpriced)
        continue
      }
      if (seenPriced.has(debit.debitId)) continue
      seenPriced.add(debit.debitId)
      const debitUsdMicros = priced.rates.reduce(
        (total, rate) => total + rate.usdMicros,
        0,
      )
      usdMicros += debitUsdMicros
      if (named.billing === "subscription")
        subscriptionUsdMicros += debitUsdMicros
      pricedDebitIds.push(debit.debitId)
      const entry: ResourceMeterPricedDebitType = {
        debitId: debit.debitId,
        usdMicros: debitUsdMicros,
        billing: named.billing,
        providerId: priced.candidate.providerId,
        modelId: priced.candidate.modelId,
        ...routeModel,
        rates: priced.rates,
      }
      if (priced.candidate.modelMatch !== undefined)
        Object.assign(entry, { modelMatch: priced.candidate.modelMatch })
      if (named.servedModelId !== undefined)
        Object.assign(entry, { servedModelId: named.servedModelId })
      pricedDebits.push(entry)
      for (const rate of priced.rates) {
        if (!seenRateIds.has(rate.rateId)) {
          seenRateIds.add(rate.rateId)
          rateIds.push(rate.rateId)
        }
      }
    }

    return yield* decodeCostRollup({
      currency: "USD",
      usdMicros,
      apiUsdMicros: usdMicros - subscriptionUsdMicros,
      subscriptionUsdMicros,
      pricedDebitIds,
      unpricedDebitIds,
      rateIds,
      pricedDebits,
      unpricedDebits,
    })
  })
}
