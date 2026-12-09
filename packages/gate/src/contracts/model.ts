import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { assertSupportedSchemaVersion } from "@outer/gate/contracts/schema-version"
import { Effect, Schema } from "effect"

export const MODEL_SCHEMA_VERSION = "model.v2" as const

const ModelNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const ModelOuterResourceRefSegmentSchema = ModelNonEmptyStringSchema
const ModelToolCallIdSchema = ModelOuterResourceRefSegmentSchema
const ModelRouteRefSchema = ModelOuterResourceRefSegmentSchema
const ModelAccessProviderRefSchema = ModelOuterResourceRefSegmentSchema
const ModelTurnEventIdSchema = ModelOuterResourceRefSegmentSchema
const ModelFiniteNumberSchema = Schema.Number.check(Schema.isFinite())
const ModelNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const ModelPositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)

export type ModelJsonValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<ModelJsonValue>
  | { readonly [key: string]: ModelJsonValue }

export type ModelJsonObject = {
  readonly [key: string]: ModelJsonValue
}

export const ModelJsonValueSchema = Schema.suspend(
  (): Schema.Codec<ModelJsonValue> =>
    Schema.Union([
      Schema.Null,
      Schema.Boolean,
      ModelFiniteNumberSchema,
      Schema.String,
      Schema.Array(ModelJsonValueSchema),
      Schema.Record(Schema.String, ModelJsonValueSchema),
    ]),
)

export const ModelJsonObjectSchema = Schema.Record(
  Schema.String,
  ModelJsonValueSchema,
)

const ModelMetadataSchema = ModelJsonObjectSchema
const ModelModelIdSchema = ModelOuterResourceRefSegmentSchema
const ModelOptionalProviderIdSchema = Schema.optional(
  ModelOuterResourceRefSegmentSchema,
)

export const ModelProviderModelRefSchema = Schema.Struct({
  providerId: ModelOptionalProviderIdSchema,
  modelId: ModelModelIdSchema,
  capabilityClass: Schema.optional(
    Schema.Literals(["small", "reasoning", "vision", "embedding"]),
  ),
})
export const ModelRefSchema = ModelProviderModelRefSchema
export type ModelRef = Schema.Schema.Type<typeof ModelRefSchema>

export const ModelConcreteModelRefSchema = Schema.Struct({
  providerId: ModelOptionalProviderIdSchema,
  modelId: ModelModelIdSchema,
  capabilityClass: Schema.optional(
    Schema.Literals(["small", "reasoning", "vision", "embedding"]),
  ),
})
export type ModelConcreteModelRef = Schema.Schema.Type<
  typeof ModelConcreteModelRefSchema
>

export const ModelRequestModelSchema = ModelConcreteModelRefSchema
export type ModelRequestModel = Schema.Schema.Type<
  typeof ModelRequestModelSchema
>
const ModelOptionalSpaceSlugSchema = Schema.optional(ModelNonEmptyStringSchema)
const ModelOptionalTaskIdSchema = Schema.optional(ModelNonEmptyStringSchema)

export const ModelRouteRequestSchema = Schema.Struct({
  modelRouteRef: Schema.optional(ModelRouteRefSchema),
  accessProviderRef: Schema.optional(ModelAccessProviderRefSchema),
  capabilityClass: Schema.optional(
    Schema.Literals(["small", "reasoning", "vision", "embedding"]),
  ),
  taskId: ModelOptionalTaskIdSchema,
  spaceSlug: ModelOptionalSpaceSlugSchema,
})
export type ModelRouteRequest = Schema.Schema.Type<
  typeof ModelRouteRequestSchema
>

export const ModelCacheHintSchema = Schema.Struct({
  kind: Schema.Literals(["auto", "none", "ephemeral", "persistent"]),
  key: Schema.optional(ModelNonEmptyStringSchema),
  ttlSeconds: Schema.optional(ModelPositiveIntegerSchema),
  metadata: Schema.optional(ModelMetadataSchema),
})
export type ModelCacheHint = Schema.Schema.Type<typeof ModelCacheHintSchema>

export const ModelToolDefinitionSchema = Schema.Struct({
  name: ModelNonEmptyStringSchema,
  description: Schema.optional(ModelNonEmptyStringSchema),
  inputSchema: ModelJsonObjectSchema,
  outputSchema: Schema.optional(ModelJsonObjectSchema),
  cache: Schema.optional(ModelCacheHintSchema),
  metadata: Schema.optional(ModelMetadataSchema),
})
export type ModelToolDefinition = Schema.Schema.Type<
  typeof ModelToolDefinitionSchema
>

export const ModelSystemPartSchema = Schema.Struct({
  kind: Schema.Literal("text"),
  text: Schema.String,
  cache: Schema.optional(ModelCacheHintSchema),
  metadata: Schema.optional(ModelMetadataSchema),
})
export type ModelSystemPart = Schema.Schema.Type<typeof ModelSystemPartSchema>

export const ModelAssistantTextPhaseSchema = Schema.Literals([
  "commentary",
  "final_answer",
])
export type ModelAssistantTextPhase = Schema.Schema.Type<
  typeof ModelAssistantTextPhaseSchema
>

export const ModelTextContentPartSchema = Schema.Struct({
  kind: Schema.Literal("text"),
  text: Schema.String,
  phase: Schema.optional(ModelAssistantTextPhaseSchema),
  cache: Schema.optional(ModelCacheHintSchema),
  metadata: Schema.optional(ModelMetadataSchema),
})

export const ModelImageContentPartSchema = Schema.Struct({
  kind: Schema.Literal("image"),
  mediaType: ModelNonEmptyStringSchema,
  data: ModelNonEmptyStringSchema,
  metadata: Schema.optional(ModelMetadataSchema),
})

export const ModelToolCallContentPartSchema = Schema.Struct({
  kind: Schema.Literal("tool_call"),
  toolCallId: ModelToolCallIdSchema,
  name: ModelNonEmptyStringSchema,
  arguments: ModelJsonObjectSchema,
})

export const ModelToolResultContentPartSchema = Schema.Struct({
  kind: Schema.Literal("tool_result"),
  toolCallId: ModelToolCallIdSchema,
  name: Schema.optional(ModelNonEmptyStringSchema),
  result: ModelJsonValueSchema,
  isError: Schema.optional(Schema.Boolean),
})

export const ModelContentPartSchema = Schema.Union([
  ModelTextContentPartSchema,
  ModelImageContentPartSchema,
  ModelToolCallContentPartSchema,
  ModelToolResultContentPartSchema,
])
export type ModelContentPart = Schema.Schema.Type<typeof ModelContentPartSchema>

export const ModelMessageSchema = Schema.Struct({
  role: Schema.Literals(["user", "assistant", "tool"]),
  content: Schema.Array(ModelContentPartSchema).check(Schema.isMinLength(1)),
  name: Schema.optional(ModelNonEmptyStringSchema),
  metadata: Schema.optional(ModelMetadataSchema),
})
export type ModelMessage = Schema.Schema.Type<typeof ModelMessageSchema>

export const ModelReasoningEffortSchema = Schema.Literals([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
])
export type ModelReasoningEffort = Schema.Schema.Type<
  typeof ModelReasoningEffortSchema
>

export const ModelGenerationParamsSchema = Schema.Struct({
  maxOutputTokens: Schema.optional(ModelPositiveIntegerSchema),
  temperature: Schema.optional(
    ModelFiniteNumberSchema.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(2),
    ),
  ),
  topP: Schema.optional(
    ModelFiniteNumberSchema.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(1),
    ),
  ),
  seed: Schema.optional(ModelNonNegativeIntegerSchema),
  stopSequences: Schema.optional(Schema.Array(ModelNonEmptyStringSchema)),
  reasoningEffort: Schema.optional(ModelReasoningEffortSchema),
})
export type ModelGenerationParams = Schema.Schema.Type<
  typeof ModelGenerationParamsSchema
>

export const ModelStructuredOutputStrategySchema = Schema.Literals([
  "auto",
  "native",
  "forced_tool",
])
export type ModelStructuredOutputStrategy = Schema.Schema.Type<
  typeof ModelStructuredOutputStrategySchema
>

export const ModelToolChoiceSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("auto"),
  }),
  Schema.Struct({
    type: Schema.Literal("none"),
  }),
  Schema.Struct({
    type: Schema.Literal("required"),
  }),
  Schema.Struct({
    type: Schema.Literal("tool"),
    name: ModelNonEmptyStringSchema,
  }),
])
export type ModelToolChoice = Schema.Schema.Type<typeof ModelToolChoiceSchema>

export const ModelResponseFormatSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("text"),
  }),
  Schema.Struct({
    type: Schema.Literal("json"),
    name: Schema.optional(ModelNonEmptyStringSchema),
    schema: ModelJsonObjectSchema,
    strategy: Schema.optional(ModelStructuredOutputStrategySchema),
  }),
  Schema.Struct({
    type: Schema.Literal("tool"),
    tool: ModelToolDefinitionSchema,
  }),
])
export type ModelResponseFormat = Schema.Schema.Type<
  typeof ModelResponseFormatSchema
>

export const ModelCachePolicySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["auto", "none", "ephemeral", "persistent"]),
    ttlSeconds: Schema.optional(ModelPositiveIntegerSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("granular"),
    read: Schema.Boolean,
    write: Schema.Boolean,
    key: Schema.optional(ModelNonEmptyStringSchema),
    ttlSeconds: Schema.optional(ModelPositiveIntegerSchema),
    metadata: Schema.optional(ModelMetadataSchema),
  }),
])
export type ModelCachePolicy = Schema.Schema.Type<typeof ModelCachePolicySchema>

export const ModelProviderOptionsSchema = Schema.Record(
  ModelNonEmptyStringSchema,
  ModelJsonObjectSchema,
)
export type ModelProviderOptions = Schema.Schema.Type<
  typeof ModelProviderOptionsSchema
>

export const ModelRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(MODEL_SCHEMA_VERSION),
  id: Schema.optional(ModelNonEmptyStringSchema),
  model: ModelRequestModelSchema,
  system: Schema.Array(ModelSystemPartSchema),
  messages: Schema.Array(ModelMessageSchema).check(Schema.isMinLength(1)),
  tools: Schema.Array(ModelToolDefinitionSchema),
  toolChoice: Schema.optional(ModelToolChoiceSchema),
  responseFormat: Schema.optional(ModelResponseFormatSchema),
  generation: Schema.optional(ModelGenerationParamsSchema),
  providerOptions: Schema.optional(ModelProviderOptionsSchema),
  cache: Schema.optional(ModelCachePolicySchema),
  metadata: Schema.optional(ModelMetadataSchema),
}).check(
  Schema.makeFilter((request) => {
    const forbiddenPath = findForbiddenModelRequestStatePath(request)
    return forbiddenPath
      ? `ModelRequest must be stateless single-shot data; forbidden state at ${forbiddenPath}`
      : undefined
  }),
)
export type ModelRequest = Schema.Schema.Type<typeof ModelRequestSchema>

export type ModelSystemPartInput =
  | string
  | ModelSystemPart
  | ReadonlyArray<string | ModelSystemPart>

export type ModelContentPartInput = string | ModelContentPart

export type ModelToolDefinitionInput = ModelToolDefinition

export type ModelToolChoiceInput =
  | ModelToolChoice
  | ModelToolDefinition
  | string

export type ModelRequestInput = Omit<
  ModelRequest,
  "schemaVersion" | "system" | "messages" | "tools" | "toolChoice"
> & {
  readonly schemaVersion?: typeof MODEL_SCHEMA_VERSION
  readonly system?: ModelSystemPartInput
  readonly prompt?: ModelContentPartInput | ReadonlyArray<ModelContentPartInput>
  readonly messages?: ReadonlyArray<ModelMessage>
  readonly tools?: ReadonlyArray<ModelToolDefinitionInput>
  readonly toolChoice?: ModelToolChoiceInput
}

export const ModelToolCallSchema = Schema.Struct({
  toolCallId: ModelToolCallIdSchema,
  name: ModelNonEmptyStringSchema,
  arguments: ModelJsonObjectSchema,
})
export type ModelToolCall = Schema.Schema.Type<typeof ModelToolCallSchema>

export const ModelStopReasonSchema = Schema.Literals([
  "stop",
  "length",
  "tool_calls",
  "content_filter",
  "error",
])
export type ModelStopReason = Schema.Schema.Type<typeof ModelStopReasonSchema>

export const ModelUsageSchema = Schema.Struct({
  inputTokens: ModelNonNegativeIntegerSchema,
  outputTokens: ModelNonNegativeIntegerSchema,
  totalTokens: ModelNonNegativeIntegerSchema,
  cacheReadTokens: Schema.optional(ModelNonNegativeIntegerSchema),
  cacheWriteTokens: Schema.optional(ModelNonNegativeIntegerSchema),
  reasoningTokens: Schema.optional(ModelNonNegativeIntegerSchema),
})
export type ModelUsage = Schema.Schema.Type<typeof ModelUsageSchema>

export const ModelResponseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(MODEL_SCHEMA_VERSION),
  content: Schema.Array(ModelContentPartSchema),
  toolCalls: Schema.Array(ModelToolCallSchema),
  stopReason: ModelStopReasonSchema,
  usage: ModelUsageSchema,
  providerMetadata: Schema.optional(ModelMetadataSchema),
})
export type ModelResponse = Schema.Schema.Type<typeof ModelResponseSchema>
export type TurnResult = ModelResponse

export const ModelProtocolErrorKindSchema = Schema.Literals([
  "authentication",
  "invalid-request",
  "unsupported-capability",
  "tool-binding",
  "transport",
  "provider-response",
  "invalid-provider-output",
])
export type ModelProtocolErrorKind = Schema.Schema.Type<
  typeof ModelProtocolErrorKindSchema
>
const ModelOptionalModelIdSchema = Schema.optional(ModelNonEmptyStringSchema)
const ModelVariant2ProviderIdSchema = Schema.optional(ModelNonEmptyStringSchema)

export const ModelProtocolErrorSchema = Schema.Struct({
  _tag: Schema.Literal("ModelProtocolError"),
  kind: ModelProtocolErrorKindSchema,
  message: ModelNonEmptyStringSchema,
  retryable: Schema.Boolean,
  providerId: ModelVariant2ProviderIdSchema,
  modelId: ModelOptionalModelIdSchema,
  metadata: Schema.optional(ModelMetadataSchema),
})
export type ModelProtocolError = Schema.Schema.Type<
  typeof ModelProtocolErrorSchema
>

export const ModelTurnEventSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(MODEL_SCHEMA_VERSION),
    eventId: ModelTurnEventIdSchema,
    kind: Schema.Literal("content_delta"),
    delta: ModelContentPartSchema,
    contentIndex: Schema.optional(ModelNonNegativeIntegerSchema),
    providerMetadata: Schema.optional(ModelMetadataSchema),
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(MODEL_SCHEMA_VERSION),
    eventId: ModelTurnEventIdSchema,
    kind: Schema.Literal("tool_call_delta"),
    toolCallId: ModelToolCallIdSchema,
    name: Schema.optional(ModelNonEmptyStringSchema),
    argumentsDelta: Schema.optional(ModelJsonObjectSchema),
    providerMetadata: Schema.optional(ModelMetadataSchema),
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(MODEL_SCHEMA_VERSION),
    eventId: ModelTurnEventIdSchema,
    kind: Schema.Literal("usage"),
    usage: ModelUsageSchema,
    providerMetadata: Schema.optional(ModelMetadataSchema),
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(MODEL_SCHEMA_VERSION),
    eventId: ModelTurnEventIdSchema,
    kind: Schema.Literal("completed"),
    response: ModelResponseSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(MODEL_SCHEMA_VERSION),
    eventId: ModelTurnEventIdSchema,
    kind: Schema.Literal("error"),
    error: ModelProtocolErrorSchema,
  }),
])
export type ModelTurnEvent = Schema.Schema.Type<typeof ModelTurnEventSchema>

export const ModelProviderCapabilitiesSchema = Schema.Struct({
  tools: Schema.optional(Schema.Boolean),
  imageInputs: Schema.optional(Schema.Boolean),
  streaming: Schema.optional(Schema.Boolean),
  structuredOutput: Schema.optional(
    Schema.Array(Schema.Literals(["native", "forced_tool"])),
  ),
})
export type ModelProviderCapabilities = Schema.Schema.Type<
  typeof ModelProviderCapabilitiesSchema
>

const decodeModelRequestStrict = Schema.decodeUnknownSync(ModelRequestSchema)
const decodeModelResponseStrict = Schema.decodeUnknownSync(ModelResponseSchema)
const decodeModelTurnEventStrict =
  Schema.decodeUnknownSync(ModelTurnEventSchema)

const decodeModelProtocolError = Schema.decodeUnknownSync(
  ModelProtocolErrorSchema,
)

export const decodeModelRequest = strictVersionedDecoder({
  schemaName: "ModelRequest",
  supportedVersion: MODEL_SCHEMA_VERSION,
  decode: decodeModelRequestStrict,
})

export const decodeModelResponse = strictVersionedDecoder({
  schemaName: "ModelResponse",
  supportedVersion: MODEL_SCHEMA_VERSION,
  decode: decodeModelResponseStrict,
})

export const decodeModelTurnEvent = strictVersionedDecoder({
  schemaName: "ModelTurnEvent",
  supportedVersion: MODEL_SCHEMA_VERSION,
  decode: decodeModelTurnEventStrict,
})

export const decodeModelProviderCapabilities = Schema.decodeUnknownSync(
  ModelProviderCapabilitiesSchema,
)

export function makeModelRequest(input: ModelRequestInput): ModelRequest {
  const { system, prompt, messages, tools, toolChoice, ...rest } = input
  return decodeModelRequest({
    schemaVersion: MODEL_SCHEMA_VERSION,
    ...rest,
    system: normalizeModelSystem(system),
    messages: normalizeModelMessages({ messages, prompt }),
    tools: normalizeModelTools(tools),
    ...(toolChoice ? { toolChoice: normalizeModelToolChoice(toolChoice) } : {}),
  })
}

export function modelRequestInput(request: ModelRequest): ModelRequestInput {
  const { schemaVersion: _schemaVersion, ...input } = request
  return input
}

export function updateModelRequest(
  request: ModelRequest,
  patch: Partial<ModelRequestInput>,
): ModelRequest {
  return makeModelRequest({
    ...modelRequestInput(request),
    ...patch,
  })
}

export function modelProtocolError(input: {
  readonly kind: ModelProtocolErrorKind
  readonly message: string
  readonly retryable?: boolean
  readonly providerId?: string
  readonly modelId?: string
  readonly metadata?: ModelJsonObject
}): ModelProtocolError {
  return decodeModelProtocolError({
    _tag: "ModelProtocolError",
    kind: input.kind,
    message: input.message,
    retryable: input.retryable ?? false,
    // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
    ...(input.providerId ? { providerId: input.providerId } : {}),
    // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
    ...(input.modelId ? { modelId: input.modelId } : {}),
    // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
    ...(input.metadata ? { metadata: input.metadata } : {}),
  })
}

export function validateModelRequestForProvider(input: {
  readonly request: ModelRequest
  readonly capabilities: ModelProviderCapabilities
}): Effect.Effect<void, ModelProtocolError> {
  const toolCount = input.request.tools.length
  if (toolCount > 0 && input.capabilities.tools !== true) {
    return Effect.fail(
      unsupportedCapabilityError({
        request: input.request,
        reason: "Provider does not support tool definitions.",
      }),
    )
  }

  if (
    requestContainsImage(input.request) &&
    input.capabilities.imageInputs !== true
  ) {
    return Effect.fail(
      unsupportedCapabilityError({
        request: input.request,
        reason: "Provider does not support image input parts.",
      }),
    )
  }

  return selectStructuredOutputStrategy(input).pipe(Effect.asVoid)
}

export function selectStructuredOutputStrategy(input: {
  readonly request: ModelRequest
  readonly capabilities: ModelProviderCapabilities
}): Effect.Effect<
  Exclude<ModelStructuredOutputStrategy, "auto"> | "none",
  ModelProtocolError
> {
  const responseFormat = input.request.responseFormat
  if (!responseFormat || responseFormat.type === "text") {
    return Effect.succeed("none")
  }
  if (responseFormat.type === "tool") {
    return input.capabilities.structuredOutput?.includes("forced_tool")
      ? Effect.succeed("forced_tool")
      : Effect.fail(
          unsupportedCapabilityError({
            request: input.request,
            reason: "Provider does not support forced-tool structured output.",
          }),
        )
  }

  const supported = new Set(input.capabilities.structuredOutput ?? [])
  const requested = responseFormat.strategy ?? "auto"
  if (requested === "native") {
    return supported.has("native")
      ? Effect.succeed("native")
      : Effect.fail(
          unsupportedCapabilityError({
            request: input.request,
            reason: "Provider does not support native structured output.",
          }),
        )
  }
  if (requested === "forced_tool") {
    return supported.has("forced_tool")
      ? Effect.succeed("forced_tool")
      : Effect.fail(
          unsupportedCapabilityError({
            request: input.request,
            reason: "Provider does not support forced-tool structured output.",
          }),
        )
  }
  if (supported.has("native")) return Effect.succeed("native")
  if (supported.has("forced_tool")) return Effect.succeed("forced_tool")
  return Effect.fail(
    unsupportedCapabilityError({
      request: input.request,
      reason:
        "Provider supports neither native nor forced-tool structured output.",
    }),
  )
}

function strictVersionedDecoder<A>(input: {
  readonly schemaName: string
  readonly supportedVersion: typeof MODEL_SCHEMA_VERSION
  readonly decode: StrictDecode<A>
}) {
  return (value: GatewayUnknownValue): A => {
    assertSupportedSchemaVersion({
      schemaName: input.schemaName,
      supportedVersion: input.supportedVersion,
      value,
    })
    return input.decode(value, { onExcessProperty: "error" })
  }
}

type StrictDecode<A> = (
  value: GatewayUnknownValue,
  options: { readonly onExcessProperty: "error" },
) => A

function requestContainsImage(request: ModelRequest) {
  return request.messages.some((message) =>
    message.content.some((part) => part.kind === "image"),
  )
}

function unsupportedCapabilityError(input: {
  readonly request: ModelRequest
  readonly reason: string
}) {
  return modelProtocolError({
    kind: "unsupported-capability",
    message: input.reason,
    providerId: input.request.model.providerId,
    modelId: input.request.model.modelId,
    metadata: {
      capabilityFailure: input.reason,
    },
  })
}

function normalizeModelSystem(
  input: ModelSystemPartInput | undefined,
): ReadonlyArray<ModelSystemPart> {
  if (input === undefined) return []
  const parts = Array.isArray(input) ? input : [input]
  return parts.map((part) =>
    typeof part === "string" ? { kind: "text", text: part } : part,
  )
}

function normalizeModelContentPart(input: ModelContentPartInput) {
  return typeof input === "string"
    ? { kind: "text" as const, text: input }
    : input
}

function normalizeModelMessages(input: {
  readonly messages?: ReadonlyArray<ModelMessage>
  readonly prompt?: ModelContentPartInput | ReadonlyArray<ModelContentPartInput>
}): ReadonlyArray<ModelMessage> {
  const messages = [...(input.messages ?? [])]
  if (input.prompt !== undefined) {
    const promptParts = Array.isArray(input.prompt)
      ? input.prompt
      : [input.prompt]
    messages.push({
      role: "user",
      content: promptParts.map(normalizeModelContentPart),
    })
  }
  return messages
}

function normalizeModelTools(
  input: ReadonlyArray<ModelToolDefinitionInput> | undefined,
): ReadonlyArray<ModelToolDefinition> {
  return [...(input ?? [])]
}

function normalizeModelToolChoice(
  input: ModelToolChoiceInput,
): ModelToolChoice {
  if (typeof input === "string") {
    if (input === "auto" || input === "none" || input === "required") {
      return { type: input }
    }
    return { type: "tool", name: input }
  }
  if ("inputSchema" in input) return { type: "tool", name: input.name }
  return input
}

function forbiddenModelRequestStateKey(key: string) {
  return forbiddenModelRequestStateKeys.has(key.toLowerCase())
}

const forbiddenModelRequestStateKeysSet = [
  "agentSessionId",
  "sessionId",
  "runId",
  "conversationId",
  "threadId",
  "previousResponseId",
  "responseId",
  "providerConversationId",
  "attachmentId",
  "attach",
] as const

const forbiddenModelRequestStateKeys = new Set<string>(
  forbiddenModelRequestStateKeysSet.map((key) => key.toLowerCase()),
)

export function findForbiddenModelRequestStatePath(
  value: GatewayUnknownValue,
  path = "$",
): string | undefined {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const nested = findForbiddenModelRequestStatePath(
        item,
        `${path}[${index}]`,
      )
      if (nested) return nested
    }
    return undefined
  }
  if (value === null || typeof value !== "object") return undefined
  for (const [key, item] of Object.entries(value)) {
    const keyPath = `${path}.${key}`
    if (forbiddenModelRequestStateKey(key)) return keyPath
    const nested = findForbiddenModelRequestStatePath(item, keyPath)
    if (nested) return nested
  }
  return undefined
}

export const ModelVoiceSchema = Schema.Struct({
  voiceId: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  label: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  description: Schema.optional(
    Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  ),
}).annotate({
  identifier: "ModelVoice",
  description:
    "A voice a live-call model speaks in: the id its harness sends the provider, the name a person reads, and how it sounds.",
})
export type ModelVoice = typeof ModelVoiceSchema.Type

export const ModelVoicesSchema = Schema.Array(ModelVoiceSchema)
  .check(Schema.isMinLength(1), Schema.isMaxLength(64))
  .check(
    Schema.makeFilter((voices) =>
      new Set(voices.map((voice) => voice.voiceId)).size === voices.length
        ? undefined
        : "A model lists each voice once.",
    ),
  )
  .annotate({
    identifier: "ModelVoices",
    description:
      "The voices a live-call model offers, its own default first. An agent chooses one as its speakingVoice; a call on a model that does not offer that voice speaks in the first.",
  })
