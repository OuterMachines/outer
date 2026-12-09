import { Option, Schema } from "effect"

const assistantTextPhaseSchema = Schema.Literals([
  "commentary",
  "final_answer",
]).annotate({ identifier: "AssistantTextPhase" })

const assistantTextSignatureSchema = Schema.Struct({
  phase: assistantTextPhaseSchema,
}).annotate({ identifier: "AssistantTextSignature" })

const assistantTextProviderMetadataSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
).annotate({ identifier: "AssistantTextProviderMetadata" })

const assistantTextPartMetadataSourceSchema = Schema.Struct({
  providerMetadata: Schema.optional(Schema.Unknown),
  textSignature: Schema.optional(Schema.String),
}).annotate({ identifier: "AssistantTextPartMetadataSource" })

const decodeAssistantTextPhaseOption = Schema.decodeUnknownOption(
  assistantTextPhaseSchema,
)
const decodeAssistantTextSignatureOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(assistantTextSignatureSchema),
)
const decodeAssistantTextProviderMetadataOption = Schema.decodeUnknownOption(
  assistantTextProviderMetadataSchema,
)

type AssistantTextPhase = Schema.Schema.Type<typeof assistantTextPhaseSchema>
type AssistantTextProviderMetadata = Schema.Schema.Type<
  typeof assistantTextProviderMetadataSchema
>
type AssistantTextPartMetadataSource = Schema.Schema.Type<
  typeof assistantTextPartMetadataSourceSchema
>

export function decodeAssistantTextProviderMetadata(
  value: AssistantTextPartMetadataSource["providerMetadata"],
): AssistantTextProviderMetadata | undefined {
  const decoded = decodeAssistantTextProviderMetadataOption(value)
  if (Option.isNone(decoded)) return undefined
  return Object.keys(decoded.value).length > 0 ? decoded.value : undefined
}

function resolveAssistantTextPhase(
  metadata: AssistantTextProviderMetadata | undefined,
): AssistantTextPhase | undefined {
  const decodedPhase = decodeAssistantTextPhaseOption(metadata?.phase)
  if (Option.isSome(decodedPhase)) return decodedPhase.value

  const decodedSignature = decodeAssistantTextSignatureOption(
    metadata?.textSignature,
  )
  return Option.isSome(decodedSignature)
    ? decodedSignature.value.phase
    : undefined
}

export function resolveAssistantTextRole(
  metadata: AssistantTextProviderMetadata | undefined,
): "step" | undefined {
  return resolveAssistantTextPhase(metadata) === "commentary"
    ? "step"
    : undefined
}

export function mergeAssistantTextProviderMetadata(
  existing: AssistantTextProviderMetadata | undefined,
  next: AssistantTextProviderMetadata | undefined,
): AssistantTextProviderMetadata | undefined {
  if (!next) return existing
  return {
    ...existing,
    ...next,
  }
}
