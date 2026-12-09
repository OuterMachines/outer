import { Resource } from "@outer/constellation"
import { SpaceListResultSchema } from "@outer/gate/contracts/spaces"
import {
  ResourceUsageProjection,
  type ResourceUsageTokens,
} from "@outer/services/resource-accounting"
import { Context, DateTime, Effect, Layer, Schema, Scope } from "effect"
import type { ClientGatewayFetch } from "#internal/gateway-request"

export const UsagePeriodSchema = Schema.Literals(["week", "month", "all"])
export type UsagePeriod = typeof UsagePeriodSchema.Type

export const UsageReportInputSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    scope: Schema.Literal("space"),
    space: Schema.NonEmptyString,
    period: UsagePeriodSchema,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    scope: Schema.Literal("all"),
    period: UsagePeriodSchema,
  }),
])
export type UsageReportInput = typeof UsageReportInputSchema.Type

const UsageCountSchema = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))

export const UsageTokensSchema = Schema.Struct({
  input: UsageCountSchema,
  output: UsageCountSchema,
  cacheWrite: UsageCountSchema,
  cacheRead: UsageCountSchema,
})
export type UsageTokens = typeof UsageTokensSchema.Type

export const UsageReportRowSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.String,
  models: Schema.Array(Schema.NonEmptyString),
  tokens: UsageTokensSchema,
  costUsdMicros: UsageCountSchema,
  lastActivityAt: Schema.NonEmptyString,
})
export type UsageReportRow = typeof UsageReportRowSchema.Type

export const UsageReportSchema = Schema.Struct({
  tokens: UsageTokensSchema,
  models: Schema.Array(Schema.NonEmptyString),
  costUsdMicros: UsageCountSchema,
  subscriptionUsdMicros: UsageCountSchema,
  unpricedCalls: UsageCountSchema,
  rows: Schema.Array(UsageReportRowSchema),
  rowsLeftOut: UsageCountSchema,
})
export type UsageReport = typeof UsageReportSchema.Type

export const UsageUnavailableSchema = Schema.TaggedStruct("UsageUnavailable", {
  redacted: Schema.Literal(true),
})
export const usageUnavailable = () =>
  ({ _tag: "UsageUnavailable", redacted: true }) as const

export const UsageResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("success"), report: UsageReportSchema }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: UsageUnavailableSchema,
  }),
])
export type UsageResult = typeof UsageResultSchema.Type

export class OuterClientUsage extends Context.Service<
  OuterClientUsage,
  {
    readonly read: (
      input: UsageReportInput,
    ) => Effect.Effect<UsageReport, typeof UsageUnavailableSchema.Type>
  }
>()("@outer/client/OuterClientUsage") {}

export const makeUsageLayer = (
  invoke: (input: UsageReportInput) => Promise<UsageResult>,
) =>
  Layer.succeed(OuterClientUsage, {
    read: (input) =>
      Effect.tryPromise(() => invoke(input)).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(UsageResultSchema)),
        Effect.mapError(usageUnavailable),
        Effect.flatMap((result) =>
          result.kind === "success"
            ? Effect.succeed(result.report)
            : Effect.fail(result.failure),
        ),
      ),
  })

export const UsageReportResource = Resource.define({
  id: "settings.usage",
  input: UsageReportInputSchema,
  value: UsageReportSchema,
  failure: UsageUnavailableSchema,
  requires: [OuterClientUsage] as const,
  key: {
    codec: Schema.String,
    select: (input) =>
      input.scope === "space"
        ? `space:${input.space}:${input.period}`
        : `all:${input.period}`,
  },
  mode: "request",
  refreshOn: "none",
  acquire: ({
    input,
  }: {
    readonly input: UsageReportInput
    readonly key: string
  }): Effect.Effect<
    UsageReport,
    typeof UsageUnavailableSchema.Type,
    OuterClientUsage | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* Scope.Scope
      return yield* (yield* OuterClientUsage).read(input)
    }),
})

const usagePath = "/gateway/v1/internal/users/me/usage"
const spacesPath = "/gateway/v1/internal/spaces"
const USAGE_ROW_LIMIT = 500
const PERIOD_DAYS = { week: 7, month: 30 } as const

const tokensOf = (tokens: ResourceUsageTokens): UsageTokens => ({
  input: Math.max(
    0,
    tokens.inputTokens - tokens.reusedTokens - tokens.cacheWriteTokens,
  ),
  output: tokens.outputTokens,
  cacheWrite: tokens.cacheWriteTokens,
  cacheRead: tokens.reusedTokens,
})

const MODEL_FAMILIES = ["opus", "sonnet", "haiku", "fable"] as const

const modelName = (modelId: string) => {
  const lower = modelId.toLowerCase()
  const family = MODEL_FAMILIES.find((name) => lower.includes(name))
  return family === undefined
    ? modelId
    : `${family.charAt(0).toUpperCase()}${family.slice(1)}`
}

const modelNames = (modelIds: ReadonlyArray<string>) => [
  ...new Set(modelIds.map(modelName)),
]

export const UsageResponseSchema = Schema.Struct({
  projection: ResourceUsageProjection,
})

export const usageReportQuery = (
  command: UsageReportInput,
  now: DateTime.Utc,
): string => {
  const query = new URLSearchParams({
    groupBy: command.scope === "space" ? "task" : "space",
    rowLimit: String(USAGE_ROW_LIMIT),
    limit: "1",
  })
  if (command.scope === "space") query.set("spaceSlug", command.space)
  if (command.period !== "all")
    query.set(
      "from",
      DateTime.formatIso(
        DateTime.subtract(now, { days: PERIOD_DAYS[command.period] }),
      ),
    )
  return query.toString()
}

export const projectUsageReport = (
  command: UsageReportInput,
  usage: typeof UsageResponseSchema.Type,
  spaceNames: ReadonlyMap<string, string>,
): UsageReport => {
  const { summary, rows, page } = usage.projection
  return {
    tokens: tokensOf(summary.tokens),
    models: modelNames(rows.flatMap((row) => row.routeModelIds)),
    costUsdMicros: summary.spend.usdMicros,
    subscriptionUsdMicros: summary.spend.subscriptionUsdMicros,
    unpricedCalls: summary.spend.unpricedDebits,
    rows: rows.map((row) => ({
      id: row.rowId,
      name:
        command.scope === "space"
          ? (row.taskTitle ??
            (row.groupId === undefined ? "Not in a task" : "Untitled"))
          : row.spaceId === undefined
            ? "Not in a Space"
            : (spaceNames.get(row.spaceId) ?? "A removed Space"),
      models: modelNames(row.routeModelIds),
      tokens: tokensOf(row.tokens),
      costUsdMicros: row.spend.usdMicros,
      lastActivityAt: row.lastActivityAt,
    })),
    rowsLeftOut: Math.max(0, page.totalRows - page.returnedRows),
  }
}

export const makeUsageGatewayCommand = (input: {
  readonly request: ClientGatewayFetch
}) => {
  const call = <A>(path: string, schema: Schema.Decoder<A>) =>
    Effect.tryPromise((signal) =>
      input.request({ method: "GET", path, signal }),
    ).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response.body)
          : Effect.fail(usageUnavailable()),
      ),
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Struct({ ok: Schema.Literal(true), data: schema }),
        ),
      ),
      Effect.map((envelope) => envelope.data),
    )
  return (value: UsageReportInput): Effect.Effect<UsageResult> =>
    Effect.gen(function* () {
      const command = yield* Schema.decodeUnknownEffect(
        UsageReportInputSchema,
        { onExcessProperty: "error" },
      )(value)
      const query = usageReportQuery(command, yield* DateTime.now)
      const { usage, spaces } = yield* Effect.all(
        {
          usage: call(`${usagePath}?${query}`, UsageResponseSchema),
          spaces:
            command.scope === "all"
              ? call(spacesPath, SpaceListResultSchema)
              : Effect.succeed({ spaces: [] }),
        },
        { concurrency: "unbounded" },
      )
      const spaceNames = new Map(
        spaces.spaces.map((space) => [
          space.id,
          space.displayName || space.slug,
        ]),
      )
      const report = projectUsageReport(command, usage, spaceNames)
      return { kind: "success" as const, report }
    }).pipe(
      Effect.catch(() =>
        Effect.succeed({
          kind: "failed" as const,
          failure: usageUnavailable(),
        }),
      ),
    )
}
