import { Schema } from "effect"

const Name = Schema.NonEmptyString.check(Schema.isMaxLength(128))

const ObservedSpanSchema = Schema.Struct({
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.NullOr(Schema.String),
  name: Schema.String,
  startMs: Schema.Number,
  endMs: Schema.Number,
  durationMs: Schema.Number,
  failed: Schema.Boolean,
  attributes: Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
  ),
})
export type ObservedSpan = typeof ObservedSpanSchema.Type

export const SpanQuerySchema = Schema.Struct({
  sinceMs: Schema.optional(Schema.Number),
  untilMs: Schema.optional(Schema.Number),
  lastMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600_000 })),
  ),
  names: Schema.optional(Schema.Array(Name).check(Schema.isMaxLength(32))),
  traceId: Schema.optional(Name),
  correlationId: Schema.optional(Name).annotate({
    description:
      "Keeps only the spans in the traces of the Gateway requests sent with this correlation id, as api.invoke's correlationId names a request, so the work one request started is counted apart from background work.",
  }),
  failed: Schema.optional(Schema.Boolean),
  statement: Schema.optional(Name).annotate({
    description:
      "Keeps only the statement spans whose statement.digest is this, as a span's attributes and the answer's statements name it.",
  }),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2000 })),
  ),
  path: Schema.optional(Schema.NonEmptyString),
})
export type SpanQuery = typeof SpanQuerySchema.Type

const BoundarySchema = Schema.Union([
  Schema.Struct({ at: Schema.Literals(["command", "model_arrival"]) }),
  Schema.Struct({
    span: Name,
    edge: Schema.Literals(["start", "end"]),
    pick: Schema.optional(Schema.Literals(["first", "last"])),
  }),
])
export type Boundary = typeof BoundarySchema.Type

const StretchSchema = Schema.Struct({
  name: Name,
  from: BoundarySchema,
  to: BoundarySchema,
})
export type Stretch = typeof StretchSchema.Type

export const LatencySeriesFields = {
  series: Schema.optional(Name),
  stretches: Schema.optional(
    Schema.Array(StretchSchema).check(Schema.isMaxLength(16)),
  ),
  countSpans: Schema.optional(Schema.Array(Name).check(Schema.isMaxLength(16))),
}

export const TimingSchema = Schema.Struct({
  series: Name,
  settleMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 15_000 })),
  ),
})
