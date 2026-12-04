import { Context as EffectContext, Schema } from "effect"
import type { GatewayServiceEffect } from "./common.js"

const DictationTranscriptionOptionalPersonIdSchema = Schema.optional(
  Schema.String,
)

export const DictationSelectionModeSchema = Schema.Literals([
  "auto",
  "none",
  "selected",
])

export const DictationStateRequestSchema = Schema.Struct({
  personId: DictationTranscriptionOptionalPersonIdSchema,
})

export const DictationStateInputSchema = Schema.Struct({
  personId: DictationTranscriptionOptionalPersonIdSchema,
  service: Schema.optional(Schema.NullOr(Schema.String)),
  selectionMode: Schema.optional(DictationSelectionModeSchema),
})

export const DictationStateResultSchema = Schema.Struct({
  service: Schema.NullOr(Schema.String),
  selectionMode: DictationSelectionModeSchema,
  updatedAt: Schema.String,
})
const DictationTranscriptionOptionalDictationServiceIdSchema = Schema.optional(
  Schema.String,
)
const DictationTranscriptionOptionalProviderIdSchema = Schema.optional(
  Schema.String,
)
const DictationTranscriptionOptionalSpaceSlugSchema = Schema.optional(
  Schema.String,
)
const DictationTranscriptionOptionalTranscriptionServiceIdSchema =
  Schema.optional(Schema.String)

export const TranscriptionRequestInputSchema = Schema.Struct({
  personId: DictationTranscriptionOptionalPersonIdSchema,
  spaceSlug: DictationTranscriptionOptionalSpaceSlugSchema,
  providerId: DictationTranscriptionOptionalProviderIdSchema,
  transcriptionServiceId:
    DictationTranscriptionOptionalTranscriptionServiceIdSchema,
  dictationServiceId: DictationTranscriptionOptionalDictationServiceIdSchema,
  service: Schema.optional(Schema.NullOr(Schema.String)),
  mime: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  dataBase64: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  backend: Schema.optional(Schema.String),
  durationSeconds: Schema.optional(Schema.Number),
  filename: Schema.optional(Schema.String),
  byteLength: Schema.optional(Schema.Number),
  inferSelectedDictationService: Schema.optional(Schema.Boolean),
})

export const TranscriptionResultSchema = Schema.Struct({
  text: Schema.String,
  model: Schema.String,
  backend: Schema.String,
  durationSeconds: Schema.Number,
  transcriptionServiceId:
    DictationTranscriptionOptionalTranscriptionServiceIdSchema,
})

export type DictationStateRequest = Schema.Schema.Type<
  typeof DictationStateRequestSchema
>
export type DictationStateInput = Schema.Schema.Type<
  typeof DictationStateInputSchema
>
export type DictationStateResult = Schema.Schema.Type<
  typeof DictationStateResultSchema
>
export type TranscriptionRequestInput = Schema.Schema.Type<
  typeof TranscriptionRequestInputSchema
>
export type TranscriptionResult = Schema.Schema.Type<
  typeof TranscriptionResultSchema
>

export type DictationServiceApi = {
  readonly getState: (
    input?: DictationStateRequest,
  ) => GatewayServiceEffect<DictationStateResult>
  readonly updateState: (
    input: DictationStateInput,
  ) => GatewayServiceEffect<DictationStateResult>
}

export type TranscriptionServiceApi = {
  readonly transcribe: (
    input: TranscriptionRequestInput,
  ) => GatewayServiceEffect<TranscriptionResult>
}

export class DictationService extends EffectContext.Service<
  DictationService,
  DictationServiceApi
>()("@outer/gate/DictationService") {}

export class TranscriptionService extends EffectContext.Service<
  TranscriptionService,
  TranscriptionServiceApi
>()("@outer/gate/TranscriptionService") {}

export const DictationRecordingFormatSchema = Schema.Literals([
  "browser_default",
  "pcm_wav_24khz",
])
export const DictationServiceModelSchema = Schema.Struct({
  modelId: Schema.String,
  displayName: Schema.String,
})

export const DictationServiceRecordSchema = Schema.Struct({
  dictationServiceId: Schema.String,
  pluginId: Schema.String,
  pluginDisplayName: Schema.String,
  displayName: Schema.String,
  description: Schema.optional(Schema.String),
  transcriptionServiceId: Schema.optional(Schema.String),
  recordingFormat: Schema.optional(DictationRecordingFormatSchema),
  models: Schema.optional(Schema.Array(DictationServiceModelSchema)),
  defaultModel: Schema.optional(Schema.String),
  status: Schema.Literals(["available", "unavailable", "pending"]),
  available: Schema.optional(Schema.Boolean),
  reason: Schema.optional(Schema.String),
})
export type DictationServiceRecord = Schema.Schema.Type<
  typeof DictationServiceRecordSchema
>

export const DictationSelectionSchema = Schema.Struct({
  selectedDictationServiceId: Schema.NullOr(Schema.String),
  selectionMode: DictationSelectionModeSchema,
  services: Schema.Array(DictationServiceRecordSchema),
  fallback: Schema.optional(Schema.String).annotate({
    description:
      "Why dictation uses another service than the one chosen for this Space: the chosen one is unavailable here. Absent when it uses the chosen one.",
  }),
})

export const DictationServiceSelectionInputSchema = Schema.Struct({
  dictationServiceId: Schema.NullOr(Schema.String),
})

export const TRANSCRIPTION_MCP_METHOD = "outer/transcription"

export const McpTranscriptionRequestSchema = Schema.Struct({
  callId: Schema.NonEmptyString,
  path: Schema.NonEmptyString,
  place: Schema.optional(Schema.NonEmptyString),
  mimeType: Schema.NonEmptyString,
}).annotate({
  identifier: "McpTranscriptionRequest",
  description:
    "A plugin MCP server's request, while it answers one tool call, to transcribe one audio file with the calling Task's Space's dictation service. The Gateway reads the file at path in the Task's folder in the named place, or in the Task's place in use when none is named, never following a link. The call id names the call in flight, so the Gateway reads and transcribes as that call's Task and its person; the request never names a service, a Space or a person.",
})
export type McpTranscriptionRequest = Schema.Schema.Type<
  typeof McpTranscriptionRequestSchema
>
