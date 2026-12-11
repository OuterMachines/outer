import { Schema } from "effect"

const MAX_REORDER_WINDOW_MS = 1_000
const MAX_JITTER_MS = 5_000

export const ChaosScheduleSchema = Schema.Literals(["random", "pct"])
export type ChaosSchedule = typeof ChaosScheduleSchema.Type

const RateSchema = Schema.Number.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(1),
)

export const LinkChaosConfigSchema = Schema.Struct({
  enabled: Schema.Boolean,
  seed: Schema.optional(Schema.Int),
  schedule: Schema.optional(ChaosScheduleSchema),
  pctDepth: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })),
  ),
  dropRate: Schema.optional(RateSchema),
  unauthorizedRate: Schema.optional(RateSchema),
  freezeRate: Schema.optional(RateSchema),
  jitterMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_JITTER_MS })),
  ),
  reorderWindowMs: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: MAX_REORDER_WINDOW_MS }),
    ),
  ),
  maxFaults: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
})
export type LinkChaosConfig = typeof LinkChaosConfigSchema.Type

export const ModelChaosErrorStatusSchema = Schema.Literals([429, 500, 502, 503])
export type ModelChaosErrorStatus = typeof ModelChaosErrorStatusSchema.Type

export const ModelChaosConfigSchema = Schema.Struct({
  enabled: Schema.Boolean,
  seed: Schema.optional(Schema.Int),
  schedule: Schema.optional(ChaosScheduleSchema),
  pctDepth: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })),
  ),
  errorRate: Schema.optional(RateSchema),
  errorStatuses: Schema.optional(
    Schema.Array(ModelChaosErrorStatusSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(8),
    ),
  ),
  abortStreamRate: Schema.optional(RateSchema),
  jitterMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_JITTER_MS })),
  ),
  reorderWindowMs: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: MAX_REORDER_WINDOW_MS }),
    ),
  ),
  maxFaults: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
})
export type ModelChaosConfig = typeof ModelChaosConfigSchema.Type

export type ChaosFaultEvent = {
  readonly seq: number
  readonly seed: number
  readonly boundary: "link" | "model"
  readonly action: string
  readonly target?: string | undefined
  readonly status?: number | undefined
  readonly delayMs?: number | undefined
}
