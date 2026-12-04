import { ProcessorModelContentSchema } from "@outer/processor"
import { Schema } from "effect"

import type { SandboxRunInput, SandboxRunOutput } from "../../types/index.js"

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const StringArraySchema = Schema.mutable(Schema.Array(Schema.String))
const UnknownArraySchema = Schema.mutable(Schema.Array(Schema.Unknown))

export const RunnerHookModelDescriptorSchema = Schema.Struct({
  provider: Schema.String,
  modelId: Schema.String,
  contextWindow: Schema.optional(Schema.Number),
})
export type RunnerHookModelDescriptor = Schema.Schema.Type<
  typeof RunnerHookModelDescriptorSchema
>

export const RunnerToolExecuteBeforeHookEventSchema = Schema.Struct({
  toolName: Schema.String,
  toolCallId: Schema.optional(Schema.String),
  source: Schema.Literals(["service", "processor"]),
  params: UnknownRecordSchema,
})
export type RunnerToolExecuteBeforeHookEvent = Schema.Schema.Type<
  typeof RunnerToolExecuteBeforeHookEventSchema
>

export const RunnerToolExecuteBeforeHookResultSchema = Schema.Struct({
  params: Schema.optional(UnknownRecordSchema),
  block: Schema.optional(Schema.Boolean),
  blockReason: Schema.optional(Schema.String),
})
export type RunnerToolExecuteBeforeHookResult = Schema.Schema.Type<
  typeof RunnerToolExecuteBeforeHookResultSchema
>

export const RunnerToolExecuteAfterHookEventSchema = Schema.Struct({
  toolName: Schema.String,
  toolCallId: Schema.optional(Schema.String),
  source: Schema.Literals(["service", "processor"]),
  params: UnknownRecordSchema,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Number),
})
export type RunnerToolExecuteAfterHookEvent = Schema.Schema.Type<
  typeof RunnerToolExecuteAfterHookEventSchema
>

export const RunnerPermissionRequestBeforeHookEventSchema = Schema.Struct({
  requestId: Schema.String,
  toolName: Schema.String,
  permission: Schema.String,
  patterns: StringArraySchema,
  scope: Schema.String,
  timeoutMs: Schema.Number,
  metadata: UnknownRecordSchema,
  params: Schema.optional(Schema.Unknown),
})
export type RunnerPermissionRequestBeforeHookEvent = Schema.Schema.Type<
  typeof RunnerPermissionRequestBeforeHookEventSchema
>

export const RunnerPermissionRequestBeforeHookResultSchema = Schema.Struct({
  decision: Schema.optional(Schema.Literals(["allow", "deny"])),
  message: Schema.optional(Schema.String),
})
export type RunnerPermissionRequestBeforeHookResult = Schema.Schema.Type<
  typeof RunnerPermissionRequestBeforeHookResultSchema
>

export const RunnerServiceExecuteBeforeHookEventSchema = Schema.Struct({
  serviceId: Schema.String,
  operation: Schema.String,
  input: UnknownRecordSchema,
})
export type RunnerServiceExecuteBeforeHookEvent = Schema.Schema.Type<
  typeof RunnerServiceExecuteBeforeHookEventSchema
>

export const RunnerServiceExecuteBeforeHookResultSchema = Schema.Struct({
  input: Schema.optional(UnknownRecordSchema),
  block: Schema.optional(Schema.Boolean),
  blockReason: Schema.optional(Schema.String),
})
export type RunnerServiceExecuteBeforeHookResult = Schema.Schema.Type<
  typeof RunnerServiceExecuteBeforeHookResultSchema
>

export const RunnerServiceExecuteAfterHookEventSchema = Schema.Struct({
  serviceId: Schema.String,
  operation: Schema.String,
  input: UnknownRecordSchema,
  output: Schema.optional(UnknownRecordSchema),
  error: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Number),
})
export type RunnerServiceExecuteAfterHookEvent = Schema.Schema.Type<
  typeof RunnerServiceExecuteAfterHookEventSchema
>

export const RunnerMessageRecordSchema = Schema.Struct({
  role: Schema.Literals(["system", "user", "assistant", "toolResult"]),
  text: Schema.String,
  content: Schema.optional(Schema.Array(ProcessorModelContentSchema)),
  metadata: Schema.optional(UnknownRecordSchema),
})
export type RunnerMessageRecord = Schema.Schema.Type<
  typeof RunnerMessageRecordSchema
>

export const RunnerMessageWriteBeforeHookEventSchema = Schema.Struct({
  message: RunnerMessageRecordSchema,
})
export type RunnerMessageWriteBeforeHookEvent = Schema.Schema.Type<
  typeof RunnerMessageWriteBeforeHookEventSchema
>

export const RunnerMessageWriteBeforeHookResultSchema = Schema.Struct({
  message: Schema.optional(RunnerMessageRecordSchema),
  block: Schema.optional(Schema.Boolean),
  blockReason: Schema.optional(Schema.String),
})
export type RunnerMessageWriteBeforeHookResult = Schema.Schema.Type<
  typeof RunnerMessageWriteBeforeHookResultSchema
>

export const RunnerRunOutputPatchSchema = Schema.Struct({
  status: Schema.optional(Schema.Literals(["success", "error", "retry"])),
  result: Schema.optional(Schema.NullOr(Schema.String)),
  newProcessorSessionId: Schema.optional(Schema.String),
  generatedTitle: Schema.optional(Schema.String),
  scratchWorkspaceRoot: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.Literal("external_mount_granted")),
  error: Schema.optional(Schema.String),
  compaction: Schema.optional(Schema.Unknown),
})
export type RunnerRunOutputPatch = Partial<SandboxRunOutput> & {
  readonly compaction?: unknown
}

export interface RunnerRunFinalizeBeforeHookEvent {
  output: SandboxRunOutput
}

export const RunnerRunFinalizeBeforeHookResultSchema = Schema.Struct({
  output: Schema.optional(RunnerRunOutputPatchSchema),
})
export interface RunnerRunFinalizeBeforeHookResult {
  output?: Partial<SandboxRunOutput>
}

export const RunnerAdditionalContextResultSchema = Schema.Struct({
  block: Schema.optional(Schema.Boolean),
  blockReason: Schema.optional(Schema.String),
  additionalContext: Schema.optional(Schema.String),
  additionalContexts: Schema.optional(StringArraySchema),
})
export type RunnerAdditionalContextResult = Schema.Schema.Type<
  typeof RunnerAdditionalContextResultSchema
>

export const RunnerRunStopBeforeHookEventSchema = Schema.Struct({
  reason: Schema.Literals(["completed", "closed", "error"]),
  threadId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.Never),
  processorSessionId: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  lastAssistantMessage: Schema.optional(Schema.String),
})
export type RunnerRunStopBeforeHookEvent = Schema.Schema.Type<
  typeof RunnerRunStopBeforeHookEventSchema
>
export const RunnerRunStopBeforeHookResultSchema =
  RunnerAdditionalContextResultSchema
export type RunnerRunStopBeforeHookResult = RunnerAdditionalContextResult

export const RunnerSessionStartBeforeHookEventSchema = Schema.Struct({
  source: Schema.Literals(["startup", "resume"]),
  threadId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.Never),
  processorSessionId: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  workspaceDir: Schema.String,
  model: RunnerHookModelDescriptorSchema,
})
export type RunnerSessionStartBeforeHookEvent = Schema.Schema.Type<
  typeof RunnerSessionStartBeforeHookEventSchema
>
export const RunnerSessionStartBeforeHookResultSchema =
  RunnerAdditionalContextResultSchema
export type RunnerSessionStartBeforeHookResult = RunnerAdditionalContextResult

export const RunnerPromptSubmitBeforeHookEventSchema = Schema.Struct({
  prompt: Schema.String,
  promptParts: Schema.optional(UnknownArraySchema),
  transcriptPromptParts: Schema.optional(UnknownArraySchema),
  threadId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.Never),
  processorSessionId: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  workspaceDir: Schema.String,
  model: RunnerHookModelDescriptorSchema,
})
export interface RunnerPromptSubmitBeforeHookEvent extends Omit<
  Schema.Schema.Type<typeof RunnerPromptSubmitBeforeHookEventSchema>,
  "promptParts" | "transcriptPromptParts"
> {
  promptParts?: SandboxRunInput["promptParts"]
  transcriptPromptParts?: SandboxRunInput["transcriptPromptParts"]
}

export const RunnerPromptSubmitBeforeHookResultSchema = Schema.Struct({
  block: Schema.optional(Schema.Boolean),
  blockReason: Schema.optional(Schema.String),
  additionalContext: Schema.optional(Schema.String),
  additionalContexts: Schema.optional(StringArraySchema),
  prompt: Schema.optional(Schema.String),
})
export type RunnerPromptSubmitBeforeHookResult = Schema.Schema.Type<
  typeof RunnerPromptSubmitBeforeHookResultSchema
>
