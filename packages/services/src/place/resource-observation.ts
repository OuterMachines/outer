import { Schema } from "effect"

const NonNegative = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(0),
)
const Count = NonNegative.check(Schema.isInt())

export const PlaceResourceSampleSchema = Schema.Struct({
  processId: Schema.NullOr(Count.check(Schema.isGreaterThan(0))),
  rssBytes: Count,
  cpuTimeMs: NonNegative,
  processCount: Schema.NullOr(Count),
  openFileCount: Schema.NullOr(Count),
  sampledAt: Schema.NonEmptyString,
})

export const PlaceSampleRequestSchema = Schema.Struct({
  type: Schema.Literal("resourceSampleRequest"),
  requestId: Schema.NonEmptyString,
})

export const PlaceSampleResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("sample"),
    sample: PlaceResourceSampleSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("unavailable"),
    message: Schema.NonEmptyString,
  }),
])

export const PlaceSampleResponseSchema = Schema.Struct({
  type: Schema.Literal("resourceSampleResponse"),
  requestId: Schema.NonEmptyString,
  result: PlaceSampleResultSchema,
})
