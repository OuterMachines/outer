import { Schema } from "effect"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const FIRST_CLASS_FIELD_KEYS = new Set([
  "runId",
  "sessionId",
  "threadId",
  "spaceId",
  "evidenceRefs",
])

export const TELEMETRY_SINK_RECORD_SCHEMA_VERSION =
  "telemetry-sink-record.v1" as const

export const TelemetrySinkLevelSchema = Schema.Literals([
  "debug",
  "info",
  "warn",
  "error",
])
export type TelemetrySinkLevel = Schema.Schema.Type<
  typeof TelemetrySinkLevelSchema
>

export const TelemetrySinkEventSchema = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((value) =>
      /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(value)
        ? undefined
        : "Telemetry sink event names must be stable identifiers.",
    ),
  ),
)
export type TelemetrySinkEvent = Schema.Schema.Type<
  typeof TelemetrySinkEventSchema
>

export function isFirstClassTelemetryFieldKey(key: string): boolean {
  return FIRST_CLASS_FIELD_KEYS.has(key.trim())
}

export const TelemetrySinkFieldKeySchema = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((value) =>
      !isFirstClassTelemetryFieldKey(value)
        ? undefined
        : "Telemetry sink identities must be first-class record fields.",
    ),
  ),
)
export type TelemetrySinkFieldKey = Schema.Schema.Type<
  typeof TelemetrySinkFieldKeySchema
>

const TelemetrySinkUncheckedFieldsSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
const TelemetrySinkFilteredFieldsSchema = Schema.Record(
  TelemetrySinkFieldKeySchema,
  Schema.Unknown,
)
export const TelemetrySinkFieldsSchema =
  TelemetrySinkUncheckedFieldsSchema.check(
    Schema.makeFilter((fields) => {
      for (const key of Object.keys(fields)) {
        if (isFirstClassTelemetryFieldKey(key)) {
          return "Telemetry sink identities must be first-class record fields."
        }
      }
      return undefined
    }),
  ).pipe(Schema.decodeTo(TelemetrySinkFilteredFieldsSchema))
export type TelemetrySinkFields = Schema.Schema.Type<
  typeof TelemetrySinkFieldsSchema
>

export const TelemetrySinkRecordInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TELEMETRY_SINK_RECORD_SCHEMA_VERSION),
  event: TelemetrySinkEventSchema,
  level: TelemetrySinkLevelSchema,
  occurredAt: Schema.optional(NonEmptyTrimmedString),
  runId: Schema.optional(NonEmptyTrimmedString),
  threadId: Schema.optional(NonEmptyTrimmedString),
  sessionId: Schema.optional(Schema.Never),
  spaceId: Schema.optional(NonEmptyTrimmedString),
  evidenceRefs: Schema.optional(Schema.Array(NonEmptyTrimmedString)),
  fields: Schema.optional(TelemetrySinkFieldsSchema),
})
export type TelemetrySinkRecordInput = Schema.Schema.Type<
  typeof TelemetrySinkRecordInputSchema
>

export const TelemetrySinkFlushInputSchema = Schema.Struct({
  reason: Schema.optional(NonEmptyTrimmedString),
})
export type TelemetrySinkFlushInput = Schema.Schema.Type<
  typeof TelemetrySinkFlushInputSchema
>
