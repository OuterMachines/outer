import { Schema } from "effect"

/** Raw values owned by SDK transport and host boundaries before domain decoding. */
export const SdkBoundaryValueSchema = Schema.Unknown
export type SdkBoundaryValue = Schema.Schema.Type<typeof SdkBoundaryValueSchema>

/** A decoded object boundary whose individual fields remain protocol-owned. */
export const SdkBoundaryRecordSchema = Schema.Record(
  Schema.String,
  SdkBoundaryValueSchema,
)
export type SdkBoundaryRecord = Schema.Schema.Type<
  typeof SdkBoundaryRecordSchema
>

export type SdkMutableBoundaryRecord = {
  -readonly [Key in keyof SdkBoundaryRecord]: SdkBoundaryRecord[Key]
}

export const SdkStringRecordSchema = Schema.Record(Schema.String, Schema.String)
export type SdkStringRecord = Schema.Schema.Type<typeof SdkStringRecordSchema>
export type SdkMutableStringRecord = {
  -readonly [Key in keyof SdkStringRecord]: SdkStringRecord[Key]
}
