import { decodeUnknownSyncWithVersionGuard } from "@outer/utils/schema-version"
import { Schema } from "effect"

export const RESOURCE_ACCOUNTING_SCHEMA_VERSION =
  "resource-accounting.v1" as const

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeNumber = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(0),
)
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

export const ResourceMeterSubjectKind = Schema.Literals(["attempt", "runtime"])
export type ResourceMeterSubjectKind = Schema.Schema.Type<
  typeof ResourceMeterSubjectKind
>

/**
 * Who a debit was incurred for.
 *
 * `rootId`, `taskId` and `attemptId` are the root Task/Task attribution the Usage
 * surface groups by. All three are optional and independently so: a debit from a
 * path that has no Task — a runtime or an ungoverned session — carries none of
 * them, and absence is the honest answer rather than an empty string or a zero.
 * A writer that knows only two of the three records only those two.
 */
export const ResourceMeterSubject = Schema.Struct({
  kind: ResourceMeterSubjectKind,
  personId: NonEmptyString,
  spaceId: Schema.optional(NonEmptyString),
  threadId: Schema.optional(NonEmptyString),
  sessionId: Schema.optional(Schema.Never),
  runId: Schema.optional(NonEmptyString),
  rootId: Schema.optional(NonEmptyString),
  taskId: Schema.optional(NonEmptyString),
  attemptId: Schema.optional(NonEmptyString),
  orchestrationRunId: Schema.optional(NonEmptyString),
  computerId: Schema.optional(NonEmptyString),
  metadata: Schema.optional(UnknownRecord),
})
export type ResourceMeterSubject = Schema.Schema.Type<
  typeof ResourceMeterSubject
>

export const ResourceMeterAmount = Schema.Struct({
  tokens: Schema.optional(NonNegativeNumber),
  inputTokens: Schema.optional(NonNegativeNumber),
  outputTokens: Schema.optional(NonNegativeNumber),
  reasoningTokens: Schema.optional(NonNegativeNumber),
  freshTokens: Schema.optional(NonNegativeNumber),
  reusedTokens: Schema.optional(NonNegativeNumber),
  cacheWriteTokens: Schema.optional(NonNegativeNumber),
  engineTokens: Schema.optional(NonNegativeNumber),
  wallClockMs: Schema.optional(NonNegativeNumber),
  childRuns: Schema.optional(NonNegativeNumber),
  iterations: Schema.optional(NonNegativeNumber),
})
export type ResourceMeterAmount = Schema.Schema.Type<typeof ResourceMeterAmount>

export const PricingAmountDimension = Schema.Literals([
  "tokens",
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "freshTokens",
  "reusedTokens",
  "cacheWriteTokens",
  "engineTokens",
])
export type PricingAmountDimension = Schema.Schema.Type<
  typeof PricingAmountDimension
>

export const PricingTokenClass = Schema.Literals([
  "total",
  "input",
  "output",
  "reasoning",
  "fresh",
  "reused",
  "cache_write",
  "engine",
])
export type PricingTokenClass = Schema.Schema.Type<typeof PricingTokenClass>

export const PricingRateSource = Schema.Literals([
  "shipped_config",
  "admin_override",
  "provider_import",
])
export type PricingRateSource = Schema.Schema.Type<typeof PricingRateSource>

export const PricingRateBasis = Schema.Literal("provider_list")
export type PricingRateBasis = Schema.Schema.Type<typeof PricingRateBasis>

export const PRICE_TABLE_SCHEMA_VERSION = "outer.price-table.v1" as const

const PriceTableRates = Schema.Struct({
  input: Schema.optional(NonNegativeNumber),
  output: Schema.optional(NonNegativeNumber),
  cacheRead: Schema.optional(NonNegativeNumber),
  cacheWrite: Schema.optional(NonNegativeNumber),
})

export const PriceTableModel = Schema.Struct({
  ...PriceTableRates.fields,
  tiers: Schema.optional(
    Schema.Array(
      Schema.Struct({
        ...PriceTableRates.fields,
        inputTokensAbove: NonNegativeInteger,
      }),
    ),
  ),
})
export type PriceTableModel = Schema.Schema.Type<typeof PriceTableModel>

export const PriceTableDocument = Schema.Struct({
  schemaVersion: Schema.Literal(PRICE_TABLE_SCHEMA_VERSION),
  source: NonEmptyString,
  providers: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, PriceTableModel),
  ),
})
export type PriceTableDocument = Schema.Schema.Type<typeof PriceTableDocument>

export const PriceTableContribution = Schema.Struct({
  type: Schema.Literal("price_table"),
  tableId: NonEmptyString,
  displayName: Schema.optional(NonEmptyString),
  path: NonEmptyString,
})
export type PriceTableContribution = Schema.Schema.Type<
  typeof PriceTableContribution
>

/**
 * One immutable price for one provider/model/dimension over one time window.
 *
 * `rateId` is the rate's identity and `rateVersion` its ordinal within its own
 * rate line — the `providerId/modelId/amountDimension/tokenClass` tuple. A price
 * change appends a new row with the next version rather than editing this one,
 * so a spend figure can always name both which rate priced it and which revision
 * of that rate was in force.
 */
export const PricingRateRow = Schema.Struct({
  rateId: NonEmptyString,
  rateVersion: PositiveInteger,
  providerId: NonEmptyString,
  modelId: NonEmptyString,
  amountDimension: PricingAmountDimension,
  tokenClass: PricingTokenClass,
  unit: Schema.Literal("per_1m_tokens"),
  currency: Schema.Literal("USD"),
  unitPriceMicros: NonNegativeInteger,
  effectiveFrom: NonEmptyString,
  effectiveUntil: Schema.optional(NonEmptyString),
  source: PricingRateSource,
  sourceRef: Schema.optional(NonEmptyString),
  pricingBasis: PricingRateBasis,
  minimumInputTokens: Schema.optional(NonNegativeInteger),
  createdAt: NonEmptyString,
})
export type PricingRateRow = Schema.Schema.Type<typeof PricingRateRow>

export const ResourceMeterDebitEvidence = Schema.Struct({
  kind: NonEmptyString,
  ref: NonEmptyString,
  metadata: Schema.optional(UnknownRecord),
})
export type ResourceMeterDebitEvidence = Schema.Schema.Type<
  typeof ResourceMeterDebitEvidence
>

export const ResourceMeterDebit = Schema.Struct({
  schemaVersion: Schema.Literal(RESOURCE_ACCOUNTING_SCHEMA_VERSION),
  debitId: NonEmptyString,
  subject: ResourceMeterSubject,
  amount: ResourceMeterAmount,
  occurredAt: NonEmptyString,
  source: NonEmptyString,
  evidence: Schema.optional(ResourceMeterDebitEvidence),
  metadata: Schema.optional(UnknownRecord),
})
export type ResourceMeterDebit = Schema.Schema.Type<typeof ResourceMeterDebit>

/**
 * The filter a rollup is read through.
 *
 * Every member is optional and every member narrows, so an existing caller that
 * names none of the root Task/Task dimensions reads exactly what it read before.
 */
export const ResourceMeterRollupScope = Schema.Struct({
  personId: Schema.optional(NonEmptyString),
  spaceId: Schema.optional(NonEmptyString),
  threadId: Schema.optional(NonEmptyString),
  sessionId: Schema.optional(Schema.Never),
  runId: Schema.optional(NonEmptyString),
  rootId: Schema.optional(NonEmptyString),
  taskId: Schema.optional(NonEmptyString),
  attemptId: Schema.optional(NonEmptyString),
  orchestrationRunId: Schema.optional(NonEmptyString),
  computerId: Schema.optional(NonEmptyString),
  occurredAtFrom: Schema.optional(NonEmptyString),
  occurredAtBefore: Schema.optional(NonEmptyString),
})
export type ResourceMeterRollupScope = Schema.Schema.Type<
  typeof ResourceMeterRollupScope
>

export const ResourceMeterTotals = Schema.Struct({
  debits: NonNegativeNumber,
  tokens: NonNegativeNumber,
  inputTokens: NonNegativeNumber,
  outputTokens: NonNegativeNumber,
  reasoningTokens: NonNegativeNumber,
  freshTokens: NonNegativeNumber,
  reusedTokens: NonNegativeNumber,
  cacheWriteTokens: NonNegativeNumber,
  engineTokens: NonNegativeNumber,
  wallClockMs: NonNegativeNumber,
  childRuns: NonNegativeNumber,
  iterations: NonNegativeNumber,
})
export type ResourceMeterTotals = Schema.Schema.Type<typeof ResourceMeterTotals>

export const ResourceMeterModelMatch = Schema.Literals([
  "served_without_date",
  "route_model",
])
export type ResourceMeterModelMatch = Schema.Schema.Type<
  typeof ResourceMeterModelMatch
>

/** One dimension of one debit, and the exact rate revision that priced it. */
export const ResourceMeterDebitRate = Schema.Struct({
  rateId: NonEmptyString,
  rateVersion: PositiveInteger,
  effectiveFrom: NonEmptyString,
  providerId: NonEmptyString,
  modelId: NonEmptyString,
  amountDimension: PricingAmountDimension,
  tokenClass: PricingTokenClass,
  source: PricingRateSource,
  sourceRef: Schema.optional(NonEmptyString),
  pricingBasis: PricingRateBasis,
  minimumInputTokens: Schema.optional(NonNegativeInteger),
  derivedFrom: Schema.optional(PricingAmountDimension),
  modelMatch: Schema.optional(ResourceMeterModelMatch),
  unitPriceMicros: NonNegativeInteger,
  amount: NonNegativeNumber,
  usdMicros: NonNegativeInteger,
})
export type ResourceMeterDebitRate = Schema.Schema.Type<
  typeof ResourceMeterDebitRate
>

export const ResourceMeterBilling = Schema.Literals(["metered", "subscription"])
export type ResourceMeterBilling = Schema.Schema.Type<
  typeof ResourceMeterBilling
>

/** A priced debit, decomposed into the rates that produced its cost. */
export const ResourceMeterPricedDebit = Schema.Struct({
  debitId: NonEmptyString,
  usdMicros: NonNegativeInteger,
  billing: ResourceMeterBilling,
  providerId: NonEmptyString,
  modelId: NonEmptyString,
  modelMatch: Schema.optional(ResourceMeterModelMatch),
  servedModelId: Schema.optional(NonEmptyString),
  routeModelId: Schema.optional(NonEmptyString),
  rates: Schema.Array(ResourceMeterDebitRate),
})
export type ResourceMeterPricedDebit = Schema.Schema.Type<
  typeof ResourceMeterPricedDebit
>

export const ResourceMeterUnpricedReason = Schema.Literals([
  "model_identity_missing",
  "served_model_missing",
  "no_effective_rate",
])
export type ResourceMeterUnpricedReason = Schema.Schema.Type<
  typeof ResourceMeterUnpricedReason
>

/**
 * A debit that has no cost because no rate applied to it.
 *
 * Carried through the rollup untouched rather than totalled as zero, so a
 * surface can say "this spend is incomplete" instead of understating it.
 */
export const ResourceMeterUnpricedDebit = Schema.Struct({
  debitId: NonEmptyString,
  reason: ResourceMeterUnpricedReason,
  billing: ResourceMeterBilling,
  providerId: Schema.optional(NonEmptyString),
  modelId: Schema.optional(NonEmptyString),
  routeModelId: Schema.optional(NonEmptyString),
  amountDimension: Schema.optional(PricingAmountDimension),
})
export type ResourceMeterUnpricedDebit = Schema.Schema.Type<
  typeof ResourceMeterUnpricedDebit
>

export const ResourceMeterCostRollup = Schema.Struct({
  currency: Schema.Literal("USD"),
  usdMicros: NonNegativeInteger,
  apiUsdMicros: NonNegativeInteger,
  subscriptionUsdMicros: NonNegativeInteger,
  pricedDebitIds: Schema.Array(NonEmptyString),
  unpricedDebitIds: Schema.Array(NonEmptyString),
  rateIds: Schema.Array(NonEmptyString),
  pricedDebits: Schema.Array(ResourceMeterPricedDebit),
  unpricedDebits: Schema.Array(ResourceMeterUnpricedDebit),
})
export type ResourceMeterCostRollup = Schema.Schema.Type<
  typeof ResourceMeterCostRollup
>

/**
 * One immutable rate revision as applied across a grouped Usage row.
 *
 * A Model row may span several dimensions and effective windows, so it reports
 * a complete set rather than pretending that one version/date priced the whole
 * row. `amount`, `usdMicros` and `debits` are the totals attributed to this
 * exact revision inside the group.
 */
export const ResourceUsageAppliedRate = Schema.Struct({
  rateId: NonEmptyString,
  rateVersion: PositiveInteger,
  effectiveFrom: NonEmptyString,
  providerId: NonEmptyString,
  modelId: NonEmptyString,
  amountDimension: PricingAmountDimension,
  tokenClass: PricingTokenClass,
  source: PricingRateSource,
  sourceRef: Schema.optional(NonEmptyString),
  pricingBasis: PricingRateBasis,
  minimumInputTokens: Schema.optional(NonNegativeInteger),
  derivedFrom: Schema.optional(PricingAmountDimension),
  modelMatch: Schema.optional(ResourceMeterModelMatch),
  unitPriceMicros: NonNegativeInteger,
  amount: NonNegativeNumber,
  usdMicros: NonNegativeInteger,
  debits: NonNegativeInteger,
})
export type ResourceUsageAppliedRate = Schema.Schema.Type<
  typeof ResourceUsageAppliedRate
>

/** Whether a current-schema debit belongs to Task or explicitly has no Task. */
export const ResourceMeterAttributionState = Schema.Literals([
  "task",
  "no_task",
])
export type ResourceMeterAttributionState = Schema.Schema.Type<
  typeof ResourceMeterAttributionState
>

/** One debit's root Task/Task attribution, with absent meaning absent. */
export const ResourceMeterDebitAttribution = Schema.Struct({
  debitId: NonEmptyString,
  state: ResourceMeterAttributionState,
  rootId: Schema.optional(NonEmptyString),
  taskId: Schema.optional(NonEmptyString),
  attemptId: Schema.optional(NonEmptyString),
})
export type ResourceMeterDebitAttribution = Schema.Schema.Type<
  typeof ResourceMeterDebitAttribution
>

/**
 * The window's attribution, counted by state and itemised per debit.
 *
 * The counts are window totals and are never sliced by a page limit, so a
 * surface can always say how much of a window it cannot attribute even when the
 * per-debit list is truncated.
 */
export const ResourceMeterAttributionRollup = Schema.Struct({
  taskDebits: NonNegativeInteger,
  noTaskDebits: NonNegativeInteger,
  debits: Schema.Array(ResourceMeterDebitAttribution),
})
export type ResourceMeterAttributionRollup = Schema.Schema.Type<
  typeof ResourceMeterAttributionRollup
>

/**
 * Which dimension a usage projection groups its rows by.
 *
 * One projection serves five facets. The Task, root Tasks, Models, Spaces and Debits
 * surfaces are the same summary, the same buckets and the same rows read with a
 * different key — five endpoints for five groupings would be five places for
 * the same total to disagree with itself.
 */
export const ResourceUsageGroupKey = Schema.Literals([
  "task",
  "root",
  "model",
  "space",
  "debit",
])
export type ResourceUsageGroupKey = Schema.Schema.Type<
  typeof ResourceUsageGroupKey
>

export const ResourceUsageBucketSize = Schema.Literals(["hour", "day"])
export type ResourceUsageBucketSize = Schema.Schema.Type<
  typeof ResourceUsageBucketSize
>

/** The token breakdown, by kind, that both plots and every row share. */
export const ResourceUsageTokens = Schema.Struct({
  tokens: NonNegativeNumber,
  inputTokens: NonNegativeNumber,
  outputTokens: NonNegativeNumber,
  reasoningTokens: NonNegativeNumber,
  freshTokens: NonNegativeNumber,
  reusedTokens: NonNegativeNumber,
  cacheWriteTokens: NonNegativeNumber,
  engineTokens: NonNegativeNumber,
})
export type ResourceUsageTokens = Schema.Schema.Type<typeof ResourceUsageTokens>

/**
 * Spend, with the priced/unpriced split preserved — restated identically at
 * every level of the projection.
 *
 * `debits` is always `pricedDebits + unpricedDebits + nonMonetaryDebits`, so a
 * reader can prove that nothing was quietly dropped on the way to a total.
 * `unpricedDebits` is the count this exists for: a row, a bucket and the summary
 * each say how many of their debits carry no price, and none of them is ever
 * totalled as if those debits cost zero.
 *
 * `nonMonetaryDebits` are debits with no priceable dimension at all — wall-clock
 * or iteration meters. They are neither priced nor unpriced: no rate was ever
 * going to apply to them, which is a different fact from a missing rate.
 */
export const ResourceUsageSpend = Schema.Struct({
  currency: Schema.Literal("USD"),
  usdMicros: NonNegativeInteger,
  apiUsdMicros: NonNegativeInteger,
  subscriptionUsdMicros: NonNegativeInteger,
  debits: NonNegativeInteger,
  pricedDebits: NonNegativeInteger,
  unpricedDebits: NonNegativeInteger,
  nonMonetaryDebits: NonNegativeInteger,
})
export type ResourceUsageSpend = Schema.Schema.Type<typeof ResourceUsageSpend>

/**
 * How a set of tool calls ended.
 *
 * `failed` is a first-class number and never a subset a reader has to derive.
 * The Usage surface exists to make failures findable, and a shape that reported
 * only a total would hide them behind it.
 *
 * `completed + failed` is not required to equal `requested`: a call that was
 * issued and has neither finished nor failed is still outstanding, and folding
 * that into either column would invent an outcome it does not have.
 */
export const ResourceUsageToolCalls = Schema.Struct({
  requested: NonNegativeInteger,
  completed: NonNegativeInteger,
  failed: NonNegativeInteger,
  syncKernel: NonNegativeInteger,
  batchedRuntime: NonNegativeInteger,
})
export type ResourceUsageToolCalls = Schema.Schema.Type<
  typeof ResourceUsageToolCalls
>

/** One contiguous half-open slice `[startAt, endAt)` of the series window. */
export const ResourceUsageBucket = Schema.Struct({
  startAt: NonEmptyString,
  endAt: NonEmptyString,
  tokens: ResourceUsageTokens,
  spend: ResourceUsageSpend,
})
export type ResourceUsageBucket = Schema.Schema.Type<typeof ResourceUsageBucket>

/**
 * One grouped row of the projection.
 *
 * `rowId` is the row's identity within its grouping and is what the cursor
 * names; it exists even for the remainder rows, which have no `groupId` because
 * the debits behind them carry no value for the group key. A remainder row on
 * the `task` or `root` key reports `attribution`, so "this spend belongs to no
 * Task" stays distinct from "this spend predates Task attribution" instead of
 * both collapsing into one anonymous bucket.
 *
 * `wallClockMs` is the ledger's own duration. `durationMs`,
 * `toolCallsCompleted` and `toolCallsFailed` are not in the ledger at all: they
 * live on the invocation records and are joined onto the row by invocation id.
 *
 * All three are absent when none of the row's invocations resolved a record,
 * and present — possibly zero — as soon as one did. The distinction is the
 * whole point: an absent `toolCallsFailed` means "not known", a zero means
 * "looked, and none failed", and collapsing the two would let a window whose
 * invocation records were pruned read as a clean run.
 */
export const ResourceUsageGroupRow = Schema.Struct({
  groupKey: ResourceUsageGroupKey,
  rowId: NonEmptyString,
  groupId: Schema.optional(NonEmptyString),
  label: Schema.optional(NonEmptyString),
  attribution: Schema.optional(ResourceMeterAttributionState),
  debitId: Schema.optional(NonEmptyString),
  subjectKind: Schema.optional(NonEmptyString),
  source: Schema.optional(NonEmptyString),
  amount: Schema.optional(ResourceMeterAmount),
  occurredAt: Schema.optional(NonEmptyString),
  taskId: Schema.optional(NonEmptyString),
  taskTitle: Schema.optional(NonEmptyString),
  taskStatus: Schema.optional(NonEmptyString),
  attemptId: Schema.optional(NonEmptyString),
  rootId: Schema.optional(NonEmptyString),
  rootTitle: Schema.optional(NonEmptyString),
  rootStatus: Schema.optional(NonEmptyString),
  spaceId: Schema.optional(NonEmptyString),
  providerId: Schema.optional(NonEmptyString),
  modelId: Schema.optional(NonEmptyString),
  routeModelIds: Schema.Array(NonEmptyString),
  rates: Schema.Array(ResourceUsageAppliedRate),
  unpricedReasons: Schema.Array(ResourceMeterUnpricedReason),
  tokens: ResourceUsageTokens,
  spend: ResourceUsageSpend,
  tasks: NonNegativeInteger,
  taskTrees: NonNegativeInteger,
  attempts: NonNegativeInteger,
  toolCallsCompleted: Schema.optional(NonNegativeInteger),
  toolCallsFailed: Schema.optional(NonNegativeInteger),
  wallClockMs: NonNegativeNumber,
  durationMs: Schema.optional(NonNegativeNumber),
  firstActivityAt: NonEmptyString,
  lastActivityAt: NonEmptyString,
  cursor: NonEmptyString,
})
export type ResourceUsageGroupRow = Schema.Schema.Type<
  typeof ResourceUsageGroupRow
>

/** The window's headline facts, on the same split every other level uses. */
export const ResourceUsageSummary = Schema.Struct({
  tokens: ResourceUsageTokens,
  spend: ResourceUsageSpend,
  tasks: NonNegativeInteger,
  taskTrees: NonNegativeInteger,
  attempts: NonNegativeInteger,
  spaces: NonNegativeInteger,
  models: NonNegativeInteger,
  // `toolCalls` is what the window's invocations requested; `toolCallsCompleted`
  // and `toolCallsFailed` are how those requests ended. The failure count stands
  // beside the total rather than under it, for the same reason it does on a row.
  // All three are absent together when no invocation record was resolvable.
  toolCalls: Schema.optional(NonNegativeInteger),
  toolCallsCompleted: Schema.optional(NonNegativeInteger),
  toolCallsFailed: Schema.optional(NonNegativeInteger),
  wallClockMs: NonNegativeNumber,
  firstActivityAt: Schema.optional(NonEmptyString),
  lastActivityAt: Schema.optional(NonEmptyString),
})
export type ResourceUsageSummary = Schema.Schema.Type<
  typeof ResourceUsageSummary
>

/**
 * The half-open instant range the buckets tile, and how many of them do it.
 *
 * `from` and `before` are the requested window aligned outward to whole buckets,
 * so every instant the caller asked about falls in exactly one bucket and the
 * series has no gap and no overlap. `timeZone` names the IANA calendar used for
 * day boundaries when the caller supplied one. `requestedFrom`/
 * `requestedBefore` record what was actually asked for when alignment moved it.
 */
export const ResourceUsageWindow = Schema.Struct({
  from: NonEmptyString,
  before: NonEmptyString,
  bucket: ResourceUsageBucketSize,
  buckets: NonNegativeInteger,
  timeZone: Schema.optional(NonEmptyString),
  requestedFrom: Schema.optional(NonEmptyString),
  requestedBefore: Schema.optional(NonEmptyString),
})
export type ResourceUsageWindow = Schema.Schema.Type<typeof ResourceUsageWindow>

export const ResourceUsagePage = Schema.Struct({
  limit: PositiveInteger,
  totalRows: NonNegativeInteger,
  returnedRows: NonNegativeInteger,
  nextCursor: Schema.optional(NonEmptyString),
})
export type ResourceUsagePage = Schema.Schema.Type<typeof ResourceUsagePage>

/**
 * One invocation of the drill-down beneath a grouped row.
 *
 * Two halves joined on `attemptId`. Tokens, spend, `wallClockMs` and the
 * activity instants are the ledger's; `toolCalls`, `durationMs`, `status` and
 * `label` are the invocation record's. Either half can be missing — a debit may
 * name an invocation whose record has been pruned — and what is missing is
 * absent rather than zeroed, so a drill-down never reports a run with no tool
 * failures when what it actually has is no record.
 *
 * `durationMs` is the invocation's own wall time as the record measured it,
 * which is a different fact from `wallClockMs`, the duration the ledger was
 * debited for. Both are reported; neither is derived from the other.
 */
export const ResourceUsageAttemptRow = Schema.Struct({
  attemptId: NonEmptyString,
  taskId: Schema.optional(NonEmptyString),
  rootId: Schema.optional(NonEmptyString),
  spaceId: Schema.optional(NonEmptyString),
  providerId: Schema.optional(NonEmptyString),
  modelId: Schema.optional(NonEmptyString),
  label: Schema.optional(NonEmptyString),
  status: Schema.optional(NonEmptyString),
  tokens: ResourceUsageTokens,
  spend: ResourceUsageSpend,
  toolCalls: Schema.optional(ResourceUsageToolCalls),
  wallClockMs: NonNegativeNumber,
  durationMs: Schema.optional(NonNegativeNumber),
  startedAt: Schema.optional(NonEmptyString),
  completedAt: Schema.optional(NonEmptyString),
  firstActivityAt: NonEmptyString,
  lastActivityAt: NonEmptyString,
})
export type ResourceUsageAttemptRow = Schema.Schema.Type<
  typeof ResourceUsageAttemptRow
>

/**
 * How much of the drill-down was returned, and how much of it could be joined.
 *
 * `joined` is what makes a zero readable: it says how many of the returned
 * invocations resolved a record, so `toolCallsFailed: 0` on a row above can be
 * read as a measurement rather than as an absence nobody labelled.
 */
export const ResourceUsageAttemptPage = Schema.Struct({
  limit: PositiveInteger,
  totalAttempts: NonNegativeInteger,
  returnedAttempts: NonNegativeInteger,
  joinedAttempts: NonNegativeInteger,
})
export type ResourceUsageAttemptPage = Schema.Schema.Type<
  typeof ResourceUsageAttemptPage
>

/**
 * Summary, buckets and grouped rows joined once, so no caller ever has to join
 * raw debit ids to Task records itself.
 *
 * `window` is absent only when the request bounded nothing and the ledger held
 * nothing — there is then no window to tile, and inventing one would be a claim
 * about a range nobody named.
 *
 * `attempts` is the drill-down and is built only when the request asks for
 * it: the grid reads rows, and a reader opens one row at a time. It arrives with
 * `attemptPage` or not at all, so a caller can never mistake a truncated list
 * for the whole one.
 */
export const ResourceUsageProjection = Schema.Struct({
  groupKey: ResourceUsageGroupKey,
  window: Schema.optional(ResourceUsageWindow),
  summary: ResourceUsageSummary,
  timeSeries: Schema.Array(ResourceUsageBucket),
  rows: Schema.Array(ResourceUsageGroupRow),
  page: ResourceUsagePage,
  attempts: Schema.optional(Schema.Array(ResourceUsageAttemptRow)),
  attemptPage: Schema.optional(ResourceUsageAttemptPage),
})
export type ResourceUsageProjection = Schema.Schema.Type<
  typeof ResourceUsageProjection
>

/**
 * What a caller asks the rollup to project.
 *
 * Optional on the rollup input in its entirety: a consumer that only needs
 * totals — the budget guard, for instance — asks for no projection and pays for
 * none, and reads exactly what it read before this existed.
 */
export const ResourceUsageProjectionRequest = Schema.Struct({
  groupKey: Schema.optional(ResourceUsageGroupKey),
  bucket: Schema.optional(ResourceUsageBucketSize),
  // Day buckets are calendar days in this zone. Absent preserves the UTC
  // boundary used by non-UI callers and older clients.
  timeZone: Schema.optional(NonEmptyString),
  rowLimit: Schema.optional(PositiveInteger),
  cursor: Schema.optional(NonEmptyString),
  occurredAtFrom: Schema.optional(NonEmptyString),
  occurredAtBefore: Schema.optional(NonEmptyString),
  // The drill-down is opt-in. A grid asks for rows; only an opened row asks for
  // the invocations behind it, and a caller that never opens one pays nothing
  // for a list it is not going to read.
  attempts: Schema.optional(Schema.Boolean),
  attemptLimit: Schema.optional(PositiveInteger),
})
export type ResourceUsageProjectionRequest = Schema.Schema.Type<
  typeof ResourceUsageProjectionRequest
>

export const ResourceMeterRollup = Schema.Struct({
  schemaVersion: Schema.Literal(RESOURCE_ACCOUNTING_SCHEMA_VERSION),
  scope: ResourceMeterRollupScope,
  totals: ResourceMeterTotals,
  debitIds: Schema.Array(NonEmptyString),
  cost: ResourceMeterCostRollup,
  attribution: ResourceMeterAttributionRollup,
  projection: Schema.optional(ResourceUsageProjection),
})
export type ResourceMeterRollup = Schema.Schema.Type<typeof ResourceMeterRollup>

export const ResourceMeterError = Schema.Struct({
  code: NonEmptyString,
  message: Schema.String,
  details: Schema.optional(UnknownRecord),
})
export type ResourceMeterError = Schema.Schema.Type<typeof ResourceMeterError>

export const decodeResourceMeterDebit = decodeUnknownSyncWithVersionGuard({
  schemaName: "ResourceMeterDebit",
  supportedVersion: RESOURCE_ACCOUNTING_SCHEMA_VERSION,
  schema: ResourceMeterDebit,
})

export const decodeResourceMeterRollup = decodeUnknownSyncWithVersionGuard({
  schemaName: "ResourceMeterRollup",
  supportedVersion: RESOURCE_ACCOUNTING_SCHEMA_VERSION,
  schema: ResourceMeterRollup,
})
