import { ToolCallDispositionSchema } from "@outer/gate/contracts/evidence"
import {
  ModelRequestSchema,
  ModelResponseSchema,
  ModelToolCallSchema,
} from "@outer/gate/contracts/model"
import { Schema } from "effect"

export const HARNESS_PROCESSOR_EVENT_SCHEMA_VERSION =
  "outer.harness-processor-event.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const Sha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const HarnessProcessorEventBoundaryValueSchema = Schema.Unknown
type HarnessProcessorEventBoundaryValue = Schema.Schema.Type<
  typeof HarnessProcessorEventBoundaryValueSchema
>

const HarnessProcessorEventIdentityFields = {
  eventId: NonEmptyStringSchema,
  sequence: NonNegativeIntegerSchema,
  occurredAt: NonEmptyStringSchema,
} as const

export const HarnessProcessorModelTurnEventSchema = Schema.Struct({
  ...HarnessProcessorEventIdentityFields,
  kind: Schema.Literal("model_turn"),
  turnIndex: NonNegativeIntegerSchema,
  summary: NonEmptyStringSchema,
  request: Schema.toType(ModelRequestSchema),
  response: Schema.toType(ModelResponseSchema),
})

export const HarnessProcessorToolFrameEventSchema = Schema.Struct({
  ...HarnessProcessorEventIdentityFields,
  kind: Schema.Literal("tool_frame"),
  turnIndex: NonNegativeIntegerSchema,
  callIndex: NonNegativeIntegerSchema,
  toolCallId: Schema.optional(NonEmptyStringSchema),
  summary: NonEmptyStringSchema,
  toolCall: Schema.toType(ModelToolCallSchema),
  result: Schema.Struct({
    summary: NonEmptyStringSchema,
    body: Schema.optional(Schema.String),
    disposition: ToolCallDispositionSchema,
    output: Schema.optional(Schema.Unknown),
  }),
  effects: Schema.Literals(["read_only", "mutating"]),
  consequenceClass: Schema.Literals(["inconsequential", "consequential"]),
  transport: Schema.Literals(["direct", "mcp"]),
})

export const HarnessProcessorProgressEventSchema = Schema.Struct({
  ...HarnessProcessorEventIdentityFields,
  kind: Schema.Literal("progress"),
  phase: NonEmptyStringSchema,
  summary: NonEmptyStringSchema,
  detail: Schema.optional(UnknownRecordSchema),
})

export const HarnessProcessorEventSchema = Schema.Union([
  HarnessProcessorModelTurnEventSchema,
  HarnessProcessorToolFrameEventSchema,
  HarnessProcessorProgressEventSchema,
])

export const HarnessProcessorEventBatchSchema = Schema.Struct({
  schemaVersion: Schema.Literal(HARNESS_PROCESSOR_EVENT_SCHEMA_VERSION),
  cellPrincipalFingerprint: Sha256ContentAddressSchema,
  attemptId: NonEmptyStringSchema,
  sessionId: NonEmptyStringSchema,
  events: Schema.Array(HarnessProcessorEventSchema),
})

export type HarnessProcessorEvent = Schema.Schema.Type<
  typeof HarnessProcessorEventSchema
>
export type HarnessProcessorEventBatch = Schema.Schema.Type<
  typeof HarnessProcessorEventBatchSchema
>

const decodeBatch = Schema.decodeUnknownEffect(
  HarnessProcessorEventBatchSchema,
  {
    onExcessProperty: "error",
  },
)

export function decodeHarnessProcessorEventBatch(
  input: HarnessProcessorEventBoundaryValue,
) {
  return decodeBatch(input)
}
