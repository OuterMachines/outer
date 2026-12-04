import { decodeRequest } from "#outer/gateway/http/request-decode"
import { spaceIdOrMain } from "#outer/spaces/designations"
import {
  ResourceMeterAttributionRollup,
  ResourceMeterCostRollup,
  ResourceMeterRollupScope,
  ResourceMeterService,
  ResourceMeterTotals,
  ResourceUsageProjection,
  type ResourceUsageProjectionRequest,
} from "@outer/services/resource-accounting"
import { Effect, Option, Schema } from "effect"
import { badRequest, ok, unauthorized } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"

const USAGE_EXPORT_SCHEMA_VERSION = "user-usage-export.v1" as const
const DEFAULT_USAGE_EXPORT_LIMIT = 250
const MAX_USAGE_EXPORT_LIMIT = 1_000

const UsageExportNonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const UsageExportNonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const UsageExportPositiveInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

const UsageExportPeriod = Schema.Struct({
  kind: Schema.Literals(["all", "day", "month", "range"]),
  occurredAtFrom: Schema.optional(UsageExportNonEmptyString),
  occurredAtBefore: Schema.optional(UsageExportNonEmptyString),
})

const UsageExportPagination = Schema.Struct({
  limit: UsageExportPositiveInteger,
  totalDebitIds: UsageExportNonNegativeInteger,
  returnedDebitIds: UsageExportNonNegativeInteger,
  debitIdsTruncated: Schema.Boolean,
  totalPricedDebitIds: UsageExportNonNegativeInteger,
  returnedPricedDebitIds: UsageExportNonNegativeInteger,
  pricedDebitIdsTruncated: Schema.Boolean,
  totalUnpricedDebitIds: UsageExportNonNegativeInteger,
  returnedUnpricedDebitIds: UsageExportNonNegativeInteger,
  unpricedDebitIdsTruncated: Schema.Boolean,
  totalAttributedDebits: UsageExportNonNegativeInteger,
  returnedAttributedDebits: UsageExportNonNegativeInteger,
  attributedDebitsTruncated: Schema.Boolean,
})

export const UserUsageExportResponse = Schema.Struct({
  schemaVersion: Schema.Literal(USAGE_EXPORT_SCHEMA_VERSION),
  personId: UsageExportNonEmptyString,
  period: UsageExportPeriod,
  scope: ResourceMeterRollupScope,
  totals: ResourceMeterTotals,
  cost: ResourceMeterCostRollup,
  attribution: ResourceMeterAttributionRollup,
  debitIds: Schema.Array(UsageExportNonEmptyString),
  pagination: UsageExportPagination,
  // Optional so that a rollup implementation which does not project — a stub,
  // or a future meter that only totals — still decodes here. The production
  // meter always projects, because the dashboard is one request.
  projection: Schema.optional(ResourceUsageProjection),
})
export type UserUsageExportResponse = Schema.Schema.Type<
  typeof UserUsageExportResponse
>

const decodeUserUsageExportResponse = Schema.decodeUnknownEffect(
  UserUsageExportResponse,
)

function optionalQueryString(url: URL, key: string): string | undefined {
  const value = url.searchParams.get(key)?.trim()
  return value ? value : undefined
}

function parseLimit(url: URL): number {
  const raw = optionalQueryString(url, "limit")
  if (!raw) return DEFAULT_USAGE_EXPORT_LIMIT
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return DEFAULT_USAGE_EXPORT_LIMIT
  }
  return Math.min(parsed, MAX_USAGE_EXPORT_LIMIT)
}

function addUtcDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString()
}

function addUtcMonths(month: string, months: number): string {
  const [year, monthNumber] = month.split("-").map(Number)
  const date = new Date(
    Date.UTC(year ?? 1970, (monthNumber ?? 1) - 1 + months, 1),
  )
  return date.toISOString()
}

function usagePeriod(url: URL):
  | {
      readonly kind: "all" | "day" | "month" | "range"
      readonly occurredAtFrom?: string
      readonly occurredAtBefore?: string
    }
  | { readonly error: string } {
  const explicitFrom = optionalQueryString(url, "from")
  const explicitBefore = optionalQueryString(url, "before")
  if (explicitFrom || explicitBefore) {
    const period: Schema.Schema.Type<typeof UsageExportPeriod> = {
      kind: "range",
    }
    if (explicitFrom) Object.assign(period, { occurredAtFrom: explicitFrom })
    if (explicitBefore)
      Object.assign(period, { occurredAtBefore: explicitBefore })
    return period
  }

  const period = optionalQueryString(url, "period") ?? "all"
  if (period === "all") return { kind: "all" }
  if (period === "day") {
    const day =
      optionalQueryString(url, "day") ?? optionalQueryString(url, "date")
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return { error: "Usage day must be formatted as YYYY-MM-DD." }
    }
    return {
      kind: "day",
      occurredAtFrom: `${day}T00:00:00.000Z`,
      occurredAtBefore: addUtcDays(day, 1),
    }
  }
  if (period === "month") {
    const month =
      optionalQueryString(url, "month") ?? optionalQueryString(url, "date")
    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return { error: "Usage month must be formatted as YYYY-MM." }
    }
    return {
      kind: "month",
      occurredAtFrom: `${month}-01T00:00:00.000Z`,
      occurredAtBefore: addUtcMonths(month, 1),
    }
  }
  return { error: "Usage period must be one of all, day, or month." }
}

function scopedQuery(context: GatewayRouteContext) {
  const period = usagePeriod(context.url)
  if ("error" in period) return period
  const scope: Schema.Schema.Type<typeof ResourceMeterRollupScope> = {
    personId: context.auth?.personId,
  }
  for (const key of [
    "spaceId",
    "threadId",
    "runId",
    "rootId",
    "taskId",
    "attemptId",
    "orchestrationRunId",
    "computerId",
  ] as const) {
    const value = optionalQueryString(context.url, key)
    if (value) Object.assign(scope, { [key]: value })
  }
  if (period.occurredAtFrom)
    Object.assign(scope, { occurredAtFrom: period.occurredAtFrom })
  if (period.occurredAtBefore)
    Object.assign(scope, { occurredAtBefore: period.occurredAtBefore })
  return { period, scope }
}

const USAGE_GROUP_KEYS = ["task", "root", "model", "space", "debit"] as const
const USAGE_BUCKET_SIZES = ["hour", "day"] as const

function isIanaTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value })
    return true
  } catch {
    return false
  }
}

/**
 * The only spellings of a boolean this endpoint accepts.
 *
 * A query string has no booleans, so an unrecognised value has to mean
 * something. Refusing it is the only reading that cannot be wrong: silently
 * treating `?attempts=no` as true, or as false, both answer a question the
 * caller did not ask.
 */
const USAGE_TRUE_VALUES = new Set(["1", "true", "yes"])
const USAGE_TRUTH_VALUES = new Set([...USAGE_TRUE_VALUES, "0", "false", "no"])

/**
 * Reads the projection controls off the query string.
 *
 * `groupBy` is the whole reason there is one endpoint and not four: the Task,
 * root Tasks, Models and Spaces facets are this parameter and nothing else.
 */
function usageProjectionRequest(
  url: URL,
): ResourceUsageProjectionRequest | { readonly error: string } {
  const groupBy = optionalQueryString(url, "groupBy")
  const groupKey = Schema.decodeUnknownOption(
    Schema.Literals(USAGE_GROUP_KEYS),
  )(groupBy ?? "task")
  if (Option.isNone(groupKey)) {
    return {
      error: `Usage groupBy must be one of ${USAGE_GROUP_KEYS.join(", ")}.`,
    }
  }
  const bucket = optionalQueryString(url, "bucket")
  const bucketValue = Schema.decodeUnknownOption(
    Schema.Literals(USAGE_BUCKET_SIZES),
  )(bucket)
  if (bucket !== undefined && Option.isNone(bucketValue)) {
    return {
      error: `Usage bucket must be one of ${USAGE_BUCKET_SIZES.join(", ")}.`,
    }
  }
  const timeZone = optionalQueryString(url, "timeZone")
  if (timeZone !== undefined && !isIanaTimeZone(timeZone)) {
    return { error: "Usage timeZone must be a valid IANA timezone." }
  }
  const rawRowLimit = optionalQueryString(url, "rowLimit")
  const rowLimit = rawRowLimit === undefined ? undefined : Number(rawRowLimit)
  if (
    rowLimit !== undefined &&
    (!Number.isSafeInteger(rowLimit) || rowLimit <= 0)
  ) {
    return { error: "Usage rowLimit must be a positive integer." }
  }
  const cursor = optionalQueryString(url, "cursor")
  const rawAttemptLimit = optionalQueryString(url, "attemptLimit")
  const attemptLimit =
    rawAttemptLimit === undefined ? undefined : Number(rawAttemptLimit)
  if (
    attemptLimit !== undefined &&
    (!Number.isSafeInteger(attemptLimit) || attemptLimit <= 0)
  ) {
    return { error: "Usage attemptLimit must be a positive integer." }
  }
  const attempts = optionalQueryString(url, "attempts")
  if (attempts !== undefined && !USAGE_TRUTH_VALUES.has(attempts)) {
    return {
      error: `Usage attempts must be one of ${[...USAGE_TRUTH_VALUES].join(", ")}.`,
    }
  }
  const projection: ResourceUsageProjectionRequest = {
    groupKey: groupKey.value,
  }
  if (Option.isSome(bucketValue))
    Object.assign(projection, { bucket: bucketValue.value })
  if (timeZone) Object.assign(projection, { timeZone })
  if (rowLimit !== undefined) Object.assign(projection, { rowLimit })
  if (cursor) Object.assign(projection, { cursor })
  if (attempts !== undefined)
    Object.assign(projection, {
      attempts: USAGE_TRUE_VALUES.has(attempts),
    })
  if (attemptLimit !== undefined) Object.assign(projection, { attemptLimit })
  return projection
}

function limitedIds(ids: ReadonlyArray<string>, limit: number) {
  return {
    ids: ids.slice(0, limit),
    total: ids.length,
    returned: Math.min(ids.length, limit),
    truncated: ids.length > limit,
  }
}

function readUserUsage(context: GatewayRouteInput) {
  const { options, request } = context
  return Effect.gen(function* () {
    if (!context.auth) {
      return unauthorized(request, options, "Missing bearer token")
    }

    const query = scopedQuery(context)
    if ("error" in query) return badRequest(request, options, query.error)
    const namedSpace = optionalQueryString(context.url, "spaceSlug")
    if (namedSpace) {
      const spaceId = yield* spaceIdOrMain(
        context.auth.personId,
        namedSpace,
      ).pipe(Effect.option)
      if (Option.isNone(spaceId))
        return badRequest(request, options, `No Space ${namedSpace} here.`)
      Object.assign(query.scope, { spaceId: spaceId.value })
    }
    const projectionRequest = usageProjectionRequest(context.url)
    if ("error" in projectionRequest) {
      return badRequest(request, options, projectionRequest.error)
    }
    const limit = parseLimit(context.url)
    const scope = yield* decodeRequest(ResourceMeterRollupScope)(query.scope)
    const meter = yield* ResourceMeterService
    // An unreadable cursor or an unbucketable window is the caller's mistake,
    // not a broken ledger, so it answers 400 rather than surfacing as a failed
    // rollup.
    const projected = yield* meter
      .rollup({ scope, projection: projectionRequest })
      .pipe(
        Effect.catchIf(
          (error) => error.code === "resource_meter_projection_request_invalid",
          (error) =>
            Effect.succeed({ projectionRequestError: error.message } as const),
        ),
      )
    if ("projectionRequestError" in projected) {
      return badRequest(request, options, projected.projectionRequestError)
    }
    const rollup = projected
    const debitIds = limitedIds(rollup.debitIds, limit)
    const pricedDebitIds = limitedIds(rollup.cost.pricedDebitIds, limit)
    const unpricedDebitIds = limitedIds(rollup.cost.unpricedDebitIds, limit)
    const attributedDebits = limitedIds(
      rollup.attribution.debits.map((debit) => debit.debitId),
      limit,
    )
    const response = yield* decodeUserUsageExportResponse({
      schemaVersion: USAGE_EXPORT_SCHEMA_VERSION,
      personId: context.auth.personId,
      period: query.period,
      scope,
      totals: rollup.totals,
      cost: {
        ...rollup.cost,
        pricedDebitIds: pricedDebitIds.ids,
        unpricedDebitIds: unpricedDebitIds.ids,
        // Sliced by the same limit as the id lists they attribute, so the
        // pagination counts describe both and a reader never sees a rate for a
        // debit whose id was truncated away.
        pricedDebits: rollup.cost.pricedDebits.slice(0, limit),
        unpricedDebits: rollup.cost.unpricedDebits.slice(0, limit),
      },
      attribution: {
        // The three state counts describe the whole window and are never
        // sliced: a reader must always be able to see how many debits it cannot
        // attribute, even when the per-debit list is truncated.
        ...rollup.attribution,
        debits: rollup.attribution.debits.slice(0, limit),
      },
      debitIds: debitIds.ids,
      // The projection is already paginated on its own cursor and is
      // deliberately not sliced by `limit`, which counts debit ids: cutting the
      // summary or the buckets to a page of ids would make the totals describe
      // a page rather than the window.
      ...(rollup.projection ? { projection: rollup.projection } : {}),
      pagination: {
        limit,
        totalDebitIds: debitIds.total,
        returnedDebitIds: debitIds.returned,
        debitIdsTruncated: debitIds.truncated,
        totalPricedDebitIds: pricedDebitIds.total,
        returnedPricedDebitIds: pricedDebitIds.returned,
        pricedDebitIdsTruncated: pricedDebitIds.truncated,
        totalUnpricedDebitIds: unpricedDebitIds.total,
        returnedUnpricedDebitIds: unpricedDebitIds.returned,
        unpricedDebitIdsTruncated: unpricedDebitIds.truncated,
        totalAttributedDebits: attributedDebits.total,
        returnedAttributedDebits: attributedDebits.returned,
        attributedDebitsTruncated: attributedDebits.truncated,
      },
    })
    return ok(request, options, response)
  })
}

export const userUsageOperations = {
  "users.me.usage.get": readUserUsage,
  "apps.usage.get": readUserUsage,
} satisfies GatewayOperationHandlers
