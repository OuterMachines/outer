import type {
  ResourceMeterAmount,
  ResourceMeterBilling,
  ResourceMeterCostRollup,
  ResourceMeterDebitRate,
  ResourceMeterUnpricedReason,
  ResourceUsageAppliedRate,
  ResourceUsageBucket,
  ResourceUsageBucketSize,
  ResourceUsageGroupKey,
  ResourceUsageGroupRow,
  ResourceUsageAttemptRow,
  ResourceUsageProjection,
  ResourceUsageProjectionRequest,
  ResourceUsageSpend,
  ResourceUsageSummary,
  ResourceUsageTokens,
  ResourceUsageToolCalls,
} from "@outer/services/resource-accounting"
import { DateTime, Option, Schema } from "effect"
import type { OuterResourceDebitRow } from "../../task/resources/resource-debits.js"

/**
 * Builds the Usage dashboard's three joined projections from one read of the
 * ledger.
 *
 * Summary, buckets and grouped rows are the same debits counted three ways, so
 * they are computed together from a single row set rather than by three passes
 * that could disagree. Nothing here queries: the caller supplies the rows, the
 * cost rollup that priced them and whatever Task/root Task metadata it could resolve
 * in one bounded lookup, which is what keeps a 147-row window from issuing 147
 * joins.
 */

const USAGE_PROJECTION_DEFAULT_ROW_LIMIT = 50
const USAGE_PROJECTION_MAX_ROW_LIMIT = 500

/**
 * The drill-down is one opened row's invocations, not the window's.
 *
 * It is bounded separately from the grouped rows because it answers a different
 * question at a different depth: a hundred invocations is a long list for a
 * person reading one Task, and the same number of grouped rows is a short page.
 */
const USAGE_PROJECTION_DEFAULT_ATTEMPT_LIMIT = 100
const USAGE_PROJECTION_MAX_ATTEMPT_LIMIT = 500

/**
 * The widest window that may be bucketed by hour.
 *
 * Buckets must tile their window exactly, so an hourly series over a year would
 * be 8,760 objects in one response. Eight days is a fortnight of headroom over
 * the widest window that picks hours by itself, and asking for more is refused
 * rather than silently downgraded to days — a caller that asked for hours and
 * got days would plot the wrong thing without being told.
 */
const MAX_HOUR_BUCKET_WINDOW_MS = 8 * 24 * 60 * 60 * 1000
const AUTO_HOUR_BUCKET_WINDOW_MS = 48 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/**
 * The series must tile its window exactly, so the window's width is the
 * response's width. Ten years of daily buckets is far past any window a person
 * reads and is the point at which an arbitrary `from`/`before` pair stops being
 * a question and starts being a way to make the gateway build a large array.
 */
const MAX_BUCKET_COUNT = 3_700

const TOKEN_DIMENSIONS = [
  "tokens",
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "freshTokens",
  "reusedTokens",
  "cacheWriteTokens",
  "engineTokens",
] as const satisfies ReadonlyArray<keyof ResourceUsageTokens>

const AMOUNT_DIMENSIONS = [
  ...TOKEN_DIMENSIONS,
  "wallClockMs",
  "childRuns",
  "iterations",
] as const satisfies ReadonlyArray<keyof ResourceMeterAmount>

export type UsageProjectionModelIdentity = {
  readonly providerId: string
  readonly modelId: string
}

export type UsageProjectionTaskMetadata = {
  readonly rootId?: string
  readonly taskTitle?: string
  readonly taskStatus?: string
  readonly rootTitle?: string
  readonly rootStatus?: string
}

export type UsageProjectionRootMetadata = {
  readonly rootTitle?: string
  readonly rootStatus?: string
}

/**
 * The facts an invocation record holds that the ledger does not.
 *
 * Tool counts and the invocation's own duration are written by the run path onto
 * the Task's Invocation projection, never onto a debit. Joining them here is the only
 * way a Task row can report them without the reader issuing a second request per
 * row.
 */
export type UsageProjectionAttemptMetrics = {
  readonly taskId?: string
  readonly label?: string
  readonly status?: string
  readonly toolCalls: ResourceUsageToolCalls
  readonly durationMs?: number
  readonly startedAt?: string
  readonly completedAt?: string
}

type UsageProjectionInput = {
  readonly rows: ReadonlyArray<OuterResourceDebitRow>
  readonly cost: ResourceMeterCostRollup
  readonly identities: ReadonlyMap<string, UsageProjectionModelIdentity>
  readonly task: ReadonlyMap<string, UsageProjectionTaskMetadata>
  readonly taskTrees: ReadonlyMap<string, UsageProjectionRootMetadata>
  readonly attemptMetrics: ReadonlyMap<string, UsageProjectionAttemptMetrics>
  readonly request: ResourceUsageProjectionRequest
}

export class UsageProjectionRequestError extends Error {}

type MutableTokens = { -readonly [K in keyof ResourceUsageTokens]: number }

type MutableSpend = {
  usdMicros: number
  apiUsdMicros: number
  subscriptionUsdMicros: number
  debits: number
  pricedDebits: number
  unpricedDebits: number
  nonMonetaryDebits: number
}

type DebitPrice = {
  readonly usdMicros: number
  readonly billing: ResourceMeterBilling
  readonly routeModelId?: string
  readonly state: "priced" | "unpriced" | "non_monetary"
  readonly rates: ReadonlyArray<ResourceMeterDebitRate>
  readonly unpricedReasons: ReadonlyArray<ResourceMeterUnpricedReason>
}

type MutableAppliedRate = {
  -readonly [K in keyof ResourceUsageAppliedRate]: ResourceUsageAppliedRate[K]
}

type GroupAccumulator = {
  readonly rowId: string
  readonly groupKey: ResourceUsageGroupKey
  groupId?: string
  label?: string
  attribution?: "task" | "no_task"
  debitId?: string
  subjectKind?: string
  source?: string
  amount?: ResourceMeterAmount
  occurredAt?: string
  taskId?: string
  taskTitle?: string
  taskStatus?: string
  attemptId?: string
  rootId?: string
  rootTitle?: string
  rootStatus?: string
  spaceId?: string
  providerId?: string
  modelId?: string
  readonly routeModelIds: Set<string>
  readonly rates: Map<string, MutableAppliedRate>
  readonly unpricedReasons: Set<ResourceMeterUnpricedReason>
  readonly tokens: MutableTokens
  readonly spend: MutableSpend
  readonly tasks: Set<string>
  readonly taskTrees: Set<string>
  readonly attempts: Set<string>
  wallClockMs: number
  firstActivityMs: number
  lastActivityMs: number
}

/**
 * One invocation's ledger side, before the invocation record is joined onto it.
 *
 * Identity is taken from the first debit that carries it and never overwritten:
 * a later debit on the same invocation that resolves no model must not erase the
 * model an earlier one was priced against.
 */
type AttemptAccumulator = {
  readonly attemptId: string
  taskId?: string
  rootId?: string
  spaceId?: string
  providerId?: string
  modelId?: string
  readonly tokens: MutableTokens
  readonly spend: MutableSpend
  wallClockMs: number
  firstActivityMs: number
  lastActivityMs: number
}

type CursorPosition = {
  readonly usdMicros: number
  readonly lastActivityMs: number
  readonly rowId: string
}

function zeroTokens(): MutableTokens {
  return {
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    freshTokens: 0,
    reusedTokens: 0,
    cacheWriteTokens: 0,
    engineTokens: 0,
  }
}

function zeroSpend(): MutableSpend {
  return {
    usdMicros: 0,
    apiUsdMicros: 0,
    subscriptionUsdMicros: 0,
    debits: 0,
    pricedDebits: 0,
    unpricedDebits: 0,
    nonMonetaryDebits: 0,
  }
}

function sealSpend(spend: MutableSpend): ResourceUsageSpend {
  return { currency: "USD", ...spend }
}

function addTokens(target: MutableTokens, row: OuterResourceDebitRow) {
  for (const dimension of TOKEN_DIMENSIONS) {
    target[dimension] += row[dimension] ?? 0
  }
}

function addSpend(target: MutableSpend, price: DebitPrice) {
  target.debits += 1
  target.usdMicros += price.usdMicros
  if (price.billing === "subscription")
    target.subscriptionUsdMicros += price.usdMicros
  else target.apiUsdMicros += price.usdMicros
  if (price.state === "priced") target.pricedDebits += 1
  else if (price.state === "unpriced") target.unpricedDebits += 1
  else target.nonMonetaryDebits += 1
}

function debitAmount(row: OuterResourceDebitRow): ResourceMeterAmount {
  const amount: Record<string, number> = {}
  for (const dimension of AMOUNT_DIMENSIONS) {
    const value = row[dimension]
    if (value !== null) amount[dimension] = value
  }
  return amount
}

function appliedRateKey(rate: ResourceMeterDebitRate): string {
  return [
    rate.rateId,
    rate.rateVersion,
    rate.amountDimension,
    rate.tokenClass,
    rate.modelMatch ?? "",
  ].join("\u0000")
}

function addPricing(target: GroupAccumulator, price: DebitPrice) {
  if (price.routeModelId) target.routeModelIds.add(price.routeModelId)
  for (const reason of price.unpricedReasons) {
    target.unpricedReasons.add(reason)
  }
  for (const rate of price.rates) {
    const key = appliedRateKey(rate)
    const held = target.rates.get(key)
    if (held) {
      held.amount += rate.amount
      held.usdMicros += rate.usdMicros
      held.debits += 1
      continue
    }
    target.rates.set(key, { ...rate, debits: 1 })
  }
}

function sealAppliedRates(
  rates: ReadonlyMap<string, MutableAppliedRate>,
): ReadonlyArray<ResourceUsageAppliedRate> {
  return [...rates.values()].sort((left, right) => {
    const effective = left.effectiveFrom.localeCompare(right.effectiveFrom)
    if (effective !== 0) return effective
    const identity = left.rateId.localeCompare(right.rateId)
    if (identity !== 0) return identity
    if (left.rateVersion !== right.rateVersion) {
      return left.rateVersion - right.rateVersion
    }
    return left.amountDimension.localeCompare(right.amountDimension)
  })
}

type JoinedAttemptMetrics = {
  readonly joined: number
  readonly toolCalls: ResourceUsageToolCalls
  readonly durationMs: number
}

/**
 * Folds the invocation records behind a set of invocation ids into one set of
 * tool and duration facts.
 *
 * The fold is over the set, not over the debits: one invocation writes many
 * debits, and adding its tool counts once per debit would multiply every failure
 * by however many times the ledger was touched.
 *
 * `joined` is what separates a zero from an absence at every level above. A fold
 * that resolved no record reports nothing at all; a fold that resolved one
 * reports the counts it read even when all of them are zero.
 */
function joinAttemptMetrics(input: {
  readonly attemptIds: Iterable<string>
  readonly metrics: ReadonlyMap<string, UsageProjectionAttemptMetrics>
}): JoinedAttemptMetrics {
  let joined = 0
  let durationMs = 0
  const toolCalls = {
    requested: 0,
    completed: 0,
    failed: 0,
    syncKernel: 0,
    batchedRuntime: 0,
  }
  for (const attemptId of input.attemptIds) {
    const record = input.metrics.get(attemptId)
    if (!record) continue
    joined += 1
    toolCalls.requested += record.toolCalls.requested
    toolCalls.completed += record.toolCalls.completed
    toolCalls.failed += record.toolCalls.failed
    toolCalls.syncKernel += record.toolCalls.syncKernel
    toolCalls.batchedRuntime += record.toolCalls.batchedRuntime
    durationMs += record.durationMs ?? 0
  }
  return { joined, toolCalls, durationMs }
}

/**
 * Classifies every debit in the window as priced, unpriced or non-monetary.
 *
 * The three are different facts and stay different all the way to the summary. A
 * debit the costing engine could not price is not a zero-cost debit, and a
 * wall-clock meter that no rate was ever going to apply to is not an unpriced
 * one either.
 */
function debitPrices(
  cost: ResourceMeterCostRollup,
): ReadonlyMap<string, DebitPrice> {
  const prices = new Map<string, DebitPrice>()
  for (const priced of cost.pricedDebits) {
    prices.set(priced.debitId, {
      usdMicros: priced.usdMicros,
      billing: priced.billing,
      ...(priced.routeModelId ? { routeModelId: priced.routeModelId } : {}),
      state: "priced",
      rates: priced.rates,
      unpricedReasons: [],
    })
  }
  for (const unpriced of cost.unpricedDebits) {
    if (prices.has(unpriced.debitId)) continue
    prices.set(unpriced.debitId, {
      usdMicros: 0,
      billing: unpriced.billing,
      ...(unpriced.routeModelId ? { routeModelId: unpriced.routeModelId } : {}),
      state: "unpriced",
      rates: [],
      unpricedReasons: [unpriced.reason],
    })
  }
  return prices
}

function parseInstant(value: string): number | undefined {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function bucketStepMs(bucket: ResourceUsageBucketSize) {
  return bucket === "hour" ? HOUR_MS : DAY_MS
}

function usageTimeZone(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (Option.isSome(DateTime.zoneMakeNamed(value))) return value
  throw new UsageProjectionRequestError(
    "Usage timeZone must be a valid IANA timezone.",
  )
}

function floorToBucket(
  instantMs: number,
  bucket: ResourceUsageBucketSize,
  timeZone: string | undefined,
) {
  if (bucket === "day" && timeZone !== undefined) {
    return DateTime.toEpochMillis(
      DateTime.startOf(
        DateTime.makeZonedUnsafe(instantMs, { timeZone }),
        "day",
      ),
    )
  }
  const step = bucketStepMs(bucket)
  return Math.floor(instantMs / step) * step
}

function nextBucketStart(
  startMs: number,
  bucket: ResourceUsageBucketSize,
  timeZone: string | undefined,
) {
  if (bucket === "day" && timeZone !== undefined) {
    return DateTime.toEpochMillis(
      DateTime.add(DateTime.makeZonedUnsafe(startMs, { timeZone }), {
        days: 1,
      }),
    )
  }
  return startMs + bucketStepMs(bucket)
}

function ceilToBucket(
  instantMs: number,
  bucket: ResourceUsageBucketSize,
  timeZone: string | undefined,
) {
  const floored = floorToBucket(instantMs, bucket, timeZone)
  return floored === instantMs
    ? instantMs
    : nextBucketStart(floored, bucket, timeZone)
}

/**
 * The exact instants that delimit a series.
 *
 * An IANA calendar day is not always 24 hours. Walking zoned midnights keeps
 * spring-forward and fall-back usage attached to the local date the reader
 * recognizes instead of forcing it through fixed UTC-sized slots.
 */
function bucketBoundaries(input: {
  readonly bucket: ResourceUsageBucketSize
  readonly before: number
  readonly from: number
  readonly timeZone?: string
}): ReadonlyArray<number> {
  const alignedFrom = floorToBucket(input.from, input.bucket, input.timeZone)
  const alignedBefore = Math.max(
    ceilToBucket(input.before, input.bucket, input.timeZone),
    alignedFrom,
  )
  const boundaries = [alignedFrom]
  let cursor = alignedFrom
  while (cursor < alignedBefore) {
    if (boundaries.length - 1 >= MAX_BUCKET_COUNT) {
      throw new UsageProjectionRequestError(
        `Usage windows wider than ${MAX_BUCKET_COUNT} ${input.bucket} buckets cannot be plotted; narrow the window.`,
      )
    }
    const next = nextBucketStart(cursor, input.bucket, input.timeZone)
    if (next <= cursor || next > alignedBefore) {
      throw new UsageProjectionRequestError(
        `Usage ${input.bucket} buckets could not tile the requested window.`,
      )
    }
    boundaries.push(next)
    cursor = next
  }
  return boundaries
}

function bucketIndexAt(
  boundaries: ReadonlyArray<number>,
  instantMs: number,
): number | undefined {
  let low = 0
  let high = boundaries.length - 2
  while (low <= high) {
    const index = Math.floor((low + high) / 2)
    const start = boundaries[index]
    const end = boundaries[index + 1]
    if (start === undefined || end === undefined) return undefined
    if (instantMs < start) {
      high = index - 1
    } else if (instantMs >= end) {
      low = index + 1
    } else {
      return index
    }
  }
  return undefined
}

/**
 * Resolves the instants the series must cover.
 *
 * A bounded request names its own window. An unbounded one takes the extent of
 * the debits it actually found — the alternative is inventing a range nobody
 * asked about, and a plot whose x-domain is a guess is worse than no plot.
 */
function seriesBounds(input: {
  readonly rows: ReadonlyArray<OuterResourceDebitRow>
  readonly requestedFromMs?: number
  readonly requestedBeforeMs?: number
}) {
  let dataFrom: number | undefined
  let dataBefore: number | undefined
  for (const row of input.rows) {
    const occurredAt = parseInstant(row.occurredAt)
    if (occurredAt === undefined) continue
    if (dataFrom === undefined || occurredAt < dataFrom) dataFrom = occurredAt
    if (dataBefore === undefined || occurredAt + 1 > dataBefore) {
      dataBefore = occurredAt + 1
    }
  }
  const from = input.requestedFromMs ?? dataFrom
  const before = input.requestedBeforeMs ?? dataBefore ?? from
  if (from === undefined || before === undefined) return undefined
  return { from, before }
}

function resolveBucketSize(input: {
  readonly requested?: ResourceUsageBucketSize
  readonly windowMs: number
}): ResourceUsageBucketSize {
  if (input.requested === undefined) {
    return input.windowMs <= AUTO_HOUR_BUCKET_WINDOW_MS ? "hour" : "day"
  }
  if (
    input.requested === "hour" &&
    input.windowMs > MAX_HOUR_BUCKET_WINDOW_MS
  ) {
    throw new UsageProjectionRequestError(
      "Usage hour buckets require a window of eight days or less.",
    )
  }
  return input.requested
}

function encodeUsageRowCursor(input: {
  readonly groupKey: ResourceUsageGroupKey
  readonly position: CursorPosition
}) {
  const payload = JSON.stringify({
    k: input.groupKey,
    u: input.position.usdMicros,
    l: input.position.lastActivityMs,
    r: input.position.rowId,
  })
  return Buffer.from(payload, "utf8").toString("base64url")
}

/**
 * Reads a page cursor back, refusing one minted for a different grouping.
 *
 * The cursor is a position in a sort order, and the sort order differs per
 * group key. Carrying a Task cursor into the Models facet would silently skip
 * an arbitrary prefix of a different list, so the key is part of the cursor and
 * a mismatch is an error rather than a best effort.
 */
function decodeUsageRowCursor(input: {
  readonly cursor: string
  readonly groupKey: ResourceUsageGroupKey
}): CursorPosition {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"))
  } catch {
    throw new UsageProjectionRequestError("Usage cursor is not readable.")
  }
  const record = Schema.decodeUnknownOption(
    Schema.Struct({
      k: Schema.String,
      u: Schema.Number,
      l: Schema.Number,
      r: Schema.String,
    }),
  )(parsed)
  if (Option.isNone(record) || record.value.r.length === 0) {
    throw new UsageProjectionRequestError("Usage cursor is not readable.")
  }
  if (record.value.k !== input.groupKey) {
    throw new UsageProjectionRequestError(
      "Usage cursor was issued for a different grouping.",
    )
  }
  return {
    usdMicros: record.value.u,
    lastActivityMs: record.value.l,
    rowId: record.value.r,
  }
}

/**
 * The one total order rows and cursors are both read in.
 *
 * Spend descending is what the facets rank by; last activity and then the row's
 * own id break every remaining tie. `rowId` is unique within a grouping, so the
 * order is total — which is the whole reason a cursor can be a position rather
 * than an offset, and why a page boundary lands in the same place on every
 * request over the same window.
 */
function compareCursorPositions(input: {
  readonly groupKey: ResourceUsageGroupKey
  readonly left: CursorPosition
  readonly right: CursorPosition
}) {
  const { groupKey, left, right } = input
  if (groupKey !== "debit" && left.usdMicros !== right.usdMicros) {
    return right.usdMicros - left.usdMicros
  }
  if (left.lastActivityMs !== right.lastActivityMs) {
    return right.lastActivityMs - left.lastActivityMs
  }
  return left.rowId < right.rowId ? -1 : left.rowId > right.rowId ? 1 : 0
}

function groupValue(input: {
  readonly row: OuterResourceDebitRow
  readonly groupKey: ResourceUsageGroupKey
  readonly identity?: UsageProjectionModelIdentity
}): string | undefined {
  switch (input.groupKey) {
    case "task":
      return input.row.taskId ?? undefined
    case "root":
      return input.row.rootId ?? undefined
    case "space":
      return input.row.spaceId ?? undefined
    case "model":
      return input.identity
        ? `${input.identity.providerId}/${input.identity.modelId}`
        : undefined
    case "debit":
      return input.row.debitId
  }
  return undefined
}

/**
 * Names the row a debit with no value for the group key belongs to.
 *
 * Task and root Task remainder rows represent debits whose current writer explicitly
 * recorded that no Task owned the debit.
 */
function remainderRow(input: {
  readonly row: OuterResourceDebitRow
  readonly groupKey: ResourceUsageGroupKey
}) {
  if (input.groupKey === "model") return { rowId: "model:unidentified" }
  if (input.groupKey === "space") return { rowId: "space:unassigned" }
  if (input.groupKey === "debit") {
    return { rowId: `debit:${input.row.debitId}` }
  }
  const attribution = "no_task" as const
  return { rowId: `${input.groupKey}:unattributed:${attribution}`, attribution }
}

function accumulator(input: {
  readonly rowId: string
  readonly groupKey: ResourceUsageGroupKey
  readonly occurredAtMs: number
}): GroupAccumulator {
  return {
    rowId: input.rowId,
    groupKey: input.groupKey,
    routeModelIds: new Set<string>(),
    rates: new Map<string, MutableAppliedRate>(),
    unpricedReasons: new Set<ResourceMeterUnpricedReason>(),
    tokens: zeroTokens(),
    spend: zeroSpend(),
    tasks: new Set<string>(),
    taskTrees: new Set<string>(),
    attempts: new Set<string>(),
    wallClockMs: 0,
    firstActivityMs: input.occurredAtMs,
    lastActivityMs: input.occurredAtMs,
  }
}

function optionalField(key: string, value: string | undefined) {
  return value ? { [key]: value } : {}
}

function sealRow(input: {
  readonly group: GroupAccumulator
  readonly attemptMetrics: ReadonlyMap<string, UsageProjectionAttemptMetrics>
}): ResourceUsageGroupRow {
  const group = input.group
  const lastActivityAt = new Date(group.lastActivityMs).toISOString()
  // Joined over the row's distinct invocations, so a row that resolved no
  // record omits the three fields rather than reporting an unearned zero.
  const joined = joinAttemptMetrics({
    attemptIds: group.attempts,
    metrics: input.attemptMetrics,
  })
  let row: ResourceUsageGroupRow = {
    groupKey: group.groupKey,
    rowId: group.rowId,
    ...optionalField("groupId", group.groupId),
    ...optionalField("label", group.label),
    ...optionalField("debitId", group.debitId),
    ...optionalField("subjectKind", group.subjectKind),
    ...optionalField("source", group.source),
    ...optionalField("occurredAt", group.occurredAt),
    ...optionalField("taskId", group.taskId),
    ...optionalField("taskTitle", group.taskTitle),
    ...optionalField("taskStatus", group.taskStatus),
    ...optionalField("attemptId", group.attemptId),
    ...optionalField("rootId", group.rootId),
    ...optionalField("rootTitle", group.rootTitle),
    ...optionalField("rootStatus", group.rootStatus),
    ...optionalField("spaceId", group.spaceId),
    ...optionalField("providerId", group.providerId),
    ...optionalField("modelId", group.modelId),
    routeModelIds: [...group.routeModelIds].sort(),
    rates: sealAppliedRates(group.rates),
    unpricedReasons: [...group.unpricedReasons].sort(),
    tokens: { ...group.tokens },
    spend: sealSpend(group.spend),
    tasks: group.tasks.size,
    taskTrees: group.taskTrees.size,
    attempts: group.attempts.size,
    wallClockMs: group.wallClockMs,
    firstActivityAt: new Date(group.firstActivityMs).toISOString(),
    lastActivityAt,
    cursor: encodeUsageRowCursor({
      groupKey: group.groupKey,
      position: {
        usdMicros: group.spend.usdMicros,
        lastActivityMs: group.lastActivityMs,
        rowId: group.rowId,
      },
    }),
  }
  if (group.attribution) row = { ...row, attribution: group.attribution }
  if (group.amount) row = { ...row, amount: group.amount }
  if (joined.joined > 0) {
    row = {
      ...row,
      toolCallsCompleted: joined.toolCalls.completed,
      toolCallsFailed: joined.toolCalls.failed,
      durationMs: joined.durationMs,
    }
  }
  return row
}

/**
 * Joins one invocation's record onto its ledger side.
 *
 * `toolCalls` and `durationMs` are present only when a record was found, which
 * is what lets a reader treat `failed: 0` as "none failed" instead of "nobody
 * knows". The ledger half is always present, because the invocation is in this
 * list precisely because the ledger named it.
 */
function sealAttemptRow(input: {
  readonly accumulator: AttemptAccumulator
  readonly record?: UsageProjectionAttemptMetrics
}): ResourceUsageAttemptRow {
  const { accumulator, record } = input
  let row: ResourceUsageAttemptRow = {
    attemptId: accumulator.attemptId,
    ...optionalField("taskId", accumulator.taskId ?? record?.taskId),
    ...optionalField("rootId", accumulator.rootId),
    ...optionalField("spaceId", accumulator.spaceId),
    ...optionalField("providerId", accumulator.providerId),
    ...optionalField("modelId", accumulator.modelId),
    ...optionalField("label", record?.label),
    ...optionalField("status", record?.status),
    tokens: { ...accumulator.tokens },
    spend: sealSpend(accumulator.spend),
    wallClockMs: accumulator.wallClockMs,
    ...optionalField("startedAt", record?.startedAt),
    ...optionalField("completedAt", record?.completedAt),
    firstActivityAt: new Date(accumulator.firstActivityMs).toISOString(),
    lastActivityAt: new Date(accumulator.lastActivityMs).toISOString(),
  }
  if (record) row = { ...row, toolCalls: { ...record.toolCalls } }
  if (record?.durationMs !== undefined) {
    row = { ...row, durationMs: record.durationMs }
  }
  return row
}

function applyGroupIdentity(input: {
  readonly group: GroupAccumulator
  readonly row: OuterResourceDebitRow
  readonly groupId: string | undefined
  readonly identity?: UsageProjectionModelIdentity
  readonly task: ReadonlyMap<string, UsageProjectionTaskMetadata>
  readonly taskTrees: ReadonlyMap<string, UsageProjectionRootMetadata>
}) {
  const { group, groupId, row } = input
  if (groupId === undefined) return
  group.groupId = groupId
  switch (group.groupKey) {
    case "task": {
      const metadata = input.task.get(groupId)
      group.taskId = groupId
      group.taskTitle = metadata?.taskTitle
      group.taskStatus = metadata?.taskStatus
      group.rootId = metadata?.rootId ?? row.rootId ?? undefined
      group.rootTitle = metadata?.rootTitle
      group.rootStatus = metadata?.rootStatus
      group.label = metadata?.taskTitle
      return
    }
    case "root": {
      const metadata = input.taskTrees.get(groupId)
      group.rootId = groupId
      group.rootTitle = metadata?.rootTitle
      group.rootStatus = metadata?.rootStatus
      group.label = metadata?.rootTitle
      return
    }
    case "space": {
      group.spaceId = groupId
      group.label = groupId
      return
    }
    case "model": {
      group.providerId = input.identity?.providerId
      group.modelId = input.identity?.modelId
      group.label = input.identity?.modelId
      return
    }
    case "debit": {
      group.debitId = row.debitId
      group.label = row.debitId
      group.subjectKind = row.subjectKind
      group.source = row.source
      group.amount = debitAmount(row)
      group.occurredAt = row.occurredAt
      group.taskId = row.taskId ?? undefined
      group.attemptId = row.attemptId ?? undefined
      group.rootId = row.rootId ?? undefined
      group.spaceId = row.spaceId ?? undefined
      group.providerId = input.identity?.providerId
      group.modelId = input.identity?.modelId
      group.attribution = row.taskId ? "task" : "no_task"
      return
    }
  }
}

/** Builds the summary, the time series and one page of grouped rows together. */
export function buildUsageProjection(
  input: UsageProjectionInput,
): ResourceUsageProjection {
  const groupKey = input.request.groupKey ?? "task"
  const limit = Math.min(
    input.request.rowLimit ?? USAGE_PROJECTION_DEFAULT_ROW_LIMIT,
    USAGE_PROJECTION_MAX_ROW_LIMIT,
  )
  const cursor = input.request.cursor
    ? decodeUsageRowCursor({ cursor: input.request.cursor, groupKey })
    : undefined
  const wantsAttempts = input.request.attempts === true
  const attemptLimit = Math.min(
    input.request.attemptLimit ?? USAGE_PROJECTION_DEFAULT_ATTEMPT_LIMIT,
    USAGE_PROJECTION_MAX_ATTEMPT_LIMIT,
  )
  const prices = debitPrices(input.cost)

  const requestedFromMs = input.request.occurredAtFrom
    ? parseInstant(input.request.occurredAtFrom)
    : undefined
  const requestedBeforeMs = input.request.occurredAtBefore
    ? parseInstant(input.request.occurredAtBefore)
    : undefined
  const bounds = seriesBounds({
    rows: input.rows,
    requestedFromMs,
    requestedBeforeMs,
  })
  const bucket = resolveBucketSize({
    ...(input.request.bucket ? { requested: input.request.bucket } : {}),
    windowMs: bounds ? Math.max(bounds.before - bounds.from, 0) : 0,
  })
  const timeZone = usageTimeZone(input.request.timeZone)
  const boundaries = bounds
    ? bucketBoundaries({
        bucket,
        before: bounds.before,
        from: bounds.from,
        ...(bucket === "day" && timeZone !== undefined ? { timeZone } : {}),
      })
    : undefined
  const alignedFrom = boundaries?.[0]
  const alignedBefore = boundaries?.at(-1)
  const bucketCount = Math.max(0, (boundaries?.length ?? 1) - 1)

  const buckets = Array.from({ length: bucketCount }, () => ({
    tokens: zeroTokens(),
    spend: zeroSpend(),
  }))

  const summaryTokens = zeroTokens()
  const summarySpend = zeroSpend()
  const summaryTasks = new Set<string>()
  const summaryRoots = new Set<string>()
  const summaryAttempts = new Set<string>()
  const summarySpaces = new Set<string>()
  const summaryModels = new Set<string>()
  let summaryWallClockMs = 0
  let summaryFirstMs: number | undefined
  let summaryLastMs: number | undefined

  const groups = new Map<string, GroupAccumulator>()
  const attemptGroups = new Map<string, AttemptAccumulator>()

  for (const row of input.rows) {
    const occurredAtMs = parseInstant(row.occurredAt)
    if (occurredAtMs === undefined) continue
    const price = prices.get(row.debitId) ?? {
      usdMicros: 0,
      billing: "metered" as const,
      state: "non_monetary" as const,
      rates: [],
      unpricedReasons: [],
    }
    const identity = input.identities.get(row.debitId)

    addTokens(summaryTokens, row)
    addSpend(summarySpend, price)
    summaryWallClockMs += row.wallClockMs ?? 0
    if (row.taskId) summaryTasks.add(row.taskId)
    if (row.rootId) summaryRoots.add(row.rootId)
    if (row.attemptId) summaryAttempts.add(row.attemptId)
    if (row.spaceId) summarySpaces.add(row.spaceId)
    if (identity) {
      summaryModels.add(`${identity.providerId}/${identity.modelId}`)
    }
    if (summaryFirstMs === undefined || occurredAtMs < summaryFirstMs) {
      summaryFirstMs = occurredAtMs
    }
    if (summaryLastMs === undefined || occurredAtMs > summaryLastMs) {
      summaryLastMs = occurredAtMs
    }

    if (boundaries !== undefined && bucketCount > 0) {
      const index = bucketIndexAt(boundaries, occurredAtMs)
      const slot =
        index !== undefined && index < bucketCount ? buckets[index] : undefined
      if (slot) {
        addTokens(slot.tokens, row)
        addSpend(slot.spend, price)
      }
    }

    const groupId = groupValue({
      row,
      groupKey,
      ...(identity ? { identity } : {}),
    })
    const remainder =
      groupId === undefined ? remainderRow({ row, groupKey }) : undefined
    const rowId = remainder
      ? remainder.rowId
      : groupKey === "debit"
        ? String(groupId)
        : `${groupKey}:${groupId}`
    let group = groups.get(rowId)
    if (!group) {
      group = accumulator({ rowId, groupKey, occurredAtMs })
      if (remainder?.attribution) group.attribution = remainder.attribution
      applyGroupIdentity({
        group,
        row,
        groupId,
        ...(identity ? { identity } : {}),
        task: input.task,
        taskTrees: input.taskTrees,
      })
      groups.set(rowId, group)
    }
    addTokens(group.tokens, row)
    addSpend(group.spend, price)
    addPricing(group, price)
    group.wallClockMs += row.wallClockMs ?? 0
    if (row.taskId) group.tasks.add(row.taskId)
    if (row.rootId) group.taskTrees.add(row.rootId)
    if (row.attemptId) group.attempts.add(row.attemptId)
    if (occurredAtMs < group.firstActivityMs)
      group.firstActivityMs = occurredAtMs
    if (occurredAtMs > group.lastActivityMs) group.lastActivityMs = occurredAtMs

    if (!wantsAttempts || !row.attemptId) continue
    let attempt = attemptGroups.get(row.attemptId)
    if (!attempt) {
      attempt = {
        attemptId: row.attemptId,
        tokens: zeroTokens(),
        spend: zeroSpend(),
        wallClockMs: 0,
        firstActivityMs: occurredAtMs,
        lastActivityMs: occurredAtMs,
      }
      attemptGroups.set(row.attemptId, attempt)
    }
    addTokens(attempt.tokens, row)
    addSpend(attempt.spend, price)
    attempt.wallClockMs += row.wallClockMs ?? 0
    attempt.taskId ??= row.taskId ?? undefined
    attempt.rootId ??= row.rootId ?? undefined
    attempt.spaceId ??= row.spaceId ?? undefined
    attempt.providerId ??= identity?.providerId
    attempt.modelId ??= identity?.modelId
    if (occurredAtMs < attempt.firstActivityMs) {
      attempt.firstActivityMs = occurredAtMs
    }
    if (occurredAtMs > attempt.lastActivityMs) {
      attempt.lastActivityMs = occurredAtMs
    }
  }

  const timeSeries: ReadonlyArray<ResourceUsageBucket> =
    boundaries === undefined
      ? []
      : buckets.map((slot, index) => {
          const start = boundaries[index]
          const end = boundaries[index + 1]
          if (start === undefined || end === undefined) {
            throw new UsageProjectionRequestError(
              "Usage bucket boundaries are incomplete.",
            )
          }
          return {
            startAt: new Date(start).toISOString(),
            endAt: new Date(end).toISOString(),
            tokens: { ...slot.tokens },
            spend: sealSpend(slot.spend),
          }
        })

  const sorted = [...groups.values()]
    .map((group) => sealRow({ group, attemptMetrics: input.attemptMetrics }))
    .map((row) => ({
      row,
      position: {
        usdMicros: row.spend.usdMicros,
        lastActivityMs: Date.parse(row.lastActivityAt),
        rowId: row.rowId,
      },
    }))
    .sort((left, right) =>
      compareCursorPositions({
        groupKey,
        left: left.position,
        right: right.position,
      }),
    )
  const remaining = cursor
    ? sorted.filter(
        (entry) =>
          compareCursorPositions({
            groupKey,
            left: entry.position,
            right: cursor,
          }) > 0,
      )
    : sorted
  const page = remaining.slice(0, limit)
  const last = page.at(-1)

  const summaryToolCalls = joinAttemptMetrics({
    attemptIds: summaryAttempts,
    metrics: input.attemptMetrics,
  })

  let summary: ResourceUsageSummary = {
    tokens: { ...summaryTokens },
    spend: sealSpend(summarySpend),
    tasks: summaryTasks.size,
    taskTrees: summaryRoots.size,
    attempts: summaryAttempts.size,
    spaces: summarySpaces.size,
    models: summaryModels.size,
    // The window's own fold, not a sum of the rows': an invocation can land in
    // more than one row on the model key, and summing rows there would count its
    // tool calls once per model it used.
    wallClockMs: summaryWallClockMs,
  }
  if (summaryToolCalls.joined > 0) {
    summary = {
      ...summary,
      toolCalls: summaryToolCalls.toolCalls.requested,
      toolCallsCompleted: summaryToolCalls.toolCalls.completed,
      toolCallsFailed: summaryToolCalls.toolCalls.failed,
    }
  }
  if (summaryFirstMs !== undefined) {
    summary = {
      ...summary,
      firstActivityAt: new Date(summaryFirstMs).toISOString(),
    }
  }
  if (summaryLastMs !== undefined) {
    summary = {
      ...summary,
      lastActivityAt: new Date(summaryLastMs).toISOString(),
    }
  }

  const pageResult: ResourceUsageProjection["page"] = {
    limit,
    totalRows: sorted.length,
    returnedRows: page.length,
  }
  const nextCursor =
    last && remaining.length > page.length ? last.row.cursor : undefined
  const pageWithCursor = nextCursor ? { ...pageResult, nextCursor } : pageResult
  let projection: ResourceUsageProjection = {
    groupKey,
    summary,
    timeSeries,
    rows: page.map((entry) => entry.row),
    page: pageWithCursor,
  }
  if (alignedFrom !== undefined && alignedBefore !== undefined) {
    let window: NonNullable<ResourceUsageProjection["window"]> = {
      from: new Date(alignedFrom).toISOString(),
      before: new Date(alignedBefore).toISOString(),
      bucket,
      buckets: bucketCount,
    }
    if (bucket === "day" && timeZone !== undefined) {
      window = { ...window, timeZone }
    }
    if (requestedFromMs !== undefined && requestedFromMs !== alignedFrom) {
      window = {
        ...window,
        requestedFrom: new Date(requestedFromMs).toISOString(),
      }
    }
    if (
      requestedBeforeMs !== undefined &&
      requestedBeforeMs !== alignedBefore
    ) {
      window = {
        ...window,
        requestedBefore: new Date(requestedBeforeMs).toISOString(),
      }
    }
    projection = { ...projection, window }
  }
  if (wantsAttempts) {
    projection = {
      ...projection,
      ...attemptDrillDown({
        accumulators: attemptGroups,
        metrics: input.attemptMetrics,
        limit: attemptLimit,
      }),
    }
  }
  return projection
}

/**
 * The opened row's invocations, ranked and bounded.
 *
 * Ordered by spend and then by last activity, on the same reading as the grouped
 * rows: the expensive and the recent are what a person opening a row is looking
 * for. The invocation id breaks the last tie so the list is a total order and
 * two reads of one window return it in the same sequence.
 */
function attemptDrillDown(input: {
  readonly accumulators: ReadonlyMap<string, AttemptAccumulator>
  readonly metrics: ReadonlyMap<string, UsageProjectionAttemptMetrics>
  readonly limit: number
}) {
  const all = [...input.accumulators.values()]
    .map((accumulator) => {
      const record = input.metrics.get(accumulator.attemptId)
      return sealAttemptRow({
        accumulator,
        ...(record ? { record } : {}),
      })
    })
    .sort((left, right) => {
      if (left.spend.usdMicros !== right.spend.usdMicros) {
        return right.spend.usdMicros - left.spend.usdMicros
      }
      const leftLast = Date.parse(left.lastActivityAt)
      const rightLast = Date.parse(right.lastActivityAt)
      if (leftLast !== rightLast) return rightLast - leftLast
      return left.attemptId < right.attemptId
        ? -1
        : left.attemptId > right.attemptId
          ? 1
          : 0
    })
  const attempts = all.slice(0, input.limit)
  return {
    attempts,
    attemptPage: {
      limit: input.limit,
      totalAttempts: all.length,
      returnedAttempts: attempts.length,
      joinedAttempts: attempts.filter((row) => row.toolCalls !== undefined)
        .length,
    },
  }
}
