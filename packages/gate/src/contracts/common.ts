import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

/** Schema-owned representation for values that have not crossed a concrete Gate decoder yet. */
export type GatewayUnknownValue = Schema.Schema.Type<typeof Schema.Unknown>

export const GatewayRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type GatewayDecodedRecord = Schema.Schema.Type<typeof GatewayRecordSchema>
export type GatewayRecord = {
  -readonly [Key in keyof GatewayDecodedRecord]: GatewayDecodedRecord[Key]
}

export type GatewayServiceEffect<
  A,
  E = GatewayUnknownValue,
  R = never,
> = Effect.Effect<A, E, R>

export type GatewayJsonValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<GatewayJsonValue>
  | { readonly [key: string]: GatewayJsonValue }

export const GatewayJsonValueSchema: Schema.Codec<GatewayJsonValue> =
  Schema.suspend(() =>
    Schema.Union([
      Schema.Null,
      Schema.Boolean,
      Schema.Number,
      Schema.String,
      Schema.Array(GatewayJsonValueSchema),
      Schema.Record(Schema.String, GatewayJsonValueSchema),
    ]),
  ).annotate({ identifier: "GatewayJsonValue" })

export const GatewayJsonObjectSchema = Schema.Record(
  Schema.String,
  GatewayJsonValueSchema,
).annotate({ identifier: "GatewayJsonObject" })
export type GatewayJsonObject = Schema.Schema.Type<
  typeof GatewayJsonObjectSchema
>

export const GatewayStringArraySchema = Schema.mutable(
  Schema.Array(Schema.String),
)

export const GatewayNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)

/** Shared consequence vocabulary for callable contracts without routing cycles. */
export const GatewayCallableConsequenceSchema = Schema.Literals([
  "inconsequential",
  "consequential",
])
export type GatewayCallableConsequence = Schema.Schema.Type<
  typeof GatewayCallableConsequenceSchema
>

export const GatewayContentAddressSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    /^sha256:[a-f0-9]{64}$/.test(value)
      ? undefined
      : "Expected a sha256 content address",
  ),
)

export const GatewaySecretRefStringSchema = Schema.String.check(
  Schema.isPattern(
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}\/[A-Za-z0-9._:-]{1,160}$/,
  ),
)

export const GatewaySecretRefSchema = Schema.Struct({
  secretRef: GatewaySecretRefStringSchema,
})
export type GatewaySecretRef = Schema.Schema.Type<typeof GatewaySecretRefSchema>

export const GatewayOptionalRecordSchema = Schema.optional(
  Schema.NullOr(GatewayRecordSchema),
)

export const GatewayPageRequestSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(500),
    ),
  ),
  cursor: Schema.optional(Schema.String),
})

export const GatewayIdInputSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
})
