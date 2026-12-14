import { Option, Schema } from "effect"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

export const LLM_REFUSAL_CODES = [
  "llm_unavailable",
  "llm_executor_not_allowed",
  "llm_read_restricted",
  "llm_executor_unreachable",
  "llm_harness_refused",
  "llm_budget_exceeded",
  "llm_schema_mismatch",
  "llm_failed",
  "llm_canceled",
] as const
export const LlmRefusalCodeSchema = Schema.Literals(LLM_REFUSAL_CODES)
export type LlmRefusalCode = Schema.Schema.Type<typeof LlmRefusalCodeSchema>

const alias = Schema.optionalKey(
  Schema.NonEmptyString.check(Schema.isMaxLength(256), Schema.isTrimmed()),
)
const LlmExecutorFields = {
  modelAlias: alias,
  accountAlias: alias,
  harness: Schema.optional(NonEmptyStringSchema),
  model: Schema.optional(NonEmptyStringSchema),
  thinking: Schema.optional(NonEmptyStringSchema),
  speed: Schema.optional(NonEmptyStringSchema),
  maxTokens: Schema.optional(PositiveIntegerSchema),
}

export const LlmJsonSchemaSchema = Schema.Record(Schema.String, Schema.Json)

export const LlmProgramRequestSchema = Schema.Struct({
  prompt: NonEmptyStringSchema,
  input: Schema.optional(Schema.Json),
  schema: Schema.optional(LlmJsonSchemaSchema),
  ...LlmExecutorFields,
})
export type LlmProgramRequest = Schema.Schema.Type<
  typeof LlmProgramRequestSchema
>

export const LlmAdmitRequestSchema = Schema.Struct({
  ...LlmExecutorFields,
  executionId: Schema.optionalKey(NonEmptyStringSchema),
})
export type LlmAdmitRequest = Schema.Schema.Type<typeof LlmAdmitRequestSchema>

export const LlmEgressRouteSchema = Schema.Struct({
  accessProviderId: NonEmptyStringSchema,
  routeId: NonEmptyStringSchema,
})
export type LlmEgressRoute = Schema.Schema.Type<typeof LlmEgressRouteSchema>

export const LlmEgressSchema = Schema.Struct({
  kind: Schema.Literals(["harness_route", "model_graph"]),
  route: LlmEgressRouteSchema,
})
export type LlmEgress = Schema.Schema.Type<typeof LlmEgressSchema>

export const LlmAdmissionSchema = Schema.Struct({
  harness: NonEmptyStringSchema,
  model: NonEmptyStringSchema,
  thinking: Schema.NullOr(NonEmptyStringSchema),
  speed: Schema.NullOr(NonEmptyStringSchema),
  maxTokens: Schema.optional(PositiveIntegerSchema),
  via: Schema.Literals(["attempt", "harness"]),
  egress: Schema.NullOr(LlmEgressSchema),
})
export type LlmAdmission = Schema.Schema.Type<typeof LlmAdmissionSchema>

export const decodeLlmProgramRequest = Schema.decodeUnknownSync(
  LlmProgramRequestSchema,
  { onExcessProperty: "error" },
)

export function llmRefusalMessage(code: LlmRefusalCode, message: string) {
  return `${code}: ${message}`
}

const LLM_REFUSAL_PREFIX = /^(llm_[a-z_]+): /u

export function llmRefusalCodeOf(message: string): LlmRefusalCode | undefined {
  return Option.getOrUndefined(
    Option.flatMap(
      Option.fromNullishOr(LLM_REFUSAL_PREFIX.exec(message)?.[1]),
      Schema.decodeUnknownOption(LlmRefusalCodeSchema),
    ),
  )
}
