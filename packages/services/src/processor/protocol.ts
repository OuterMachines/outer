import { InstructionDeliveryArtifactSchema } from "@outer/gate/contracts/instruction-artifacts"
import {
  decodeProcessorAttemptInput,
  decodeProcessorAttemptOutput,
  ATTEMPT_SCHEMA_VERSION,
  type ProcessorAttemptInput,
  ProcessorAttemptInputSchema,
  type ProcessorAttemptOutput,
  ProcessorAttemptOutputSchema,
} from "@outer/gate/contracts/invocation"
import { ModelJsonObjectSchema } from "@outer/gate/contracts/model"
import { PlaceHostedToolsSchema } from "@outer/gate/contracts/place"
import {
  RunnerCapabilityMaterializationSchema,
  RunnerDirectoriesSchema,
} from "@outer/invocation-runtime-protocol"
import { Schema } from "effect"
import { ProcessorModelDiscoveryResultSchema } from "#services/processor/models"

import { ToolDispatchResult as ToolDispatchResultSchema } from "../execution-surface/runtime.js"
import { Protocol } from "../protocol/index.js"
import { PublishedCallableSchema } from "../tool/protocol.js"

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const ProcessorChatTypeSchema = Schema.Literals(["direct", "group", "channel"])

const ProcessorWorkspaceClaimSchema = Schema.Null

export const RuntimeInventoryRevisionSchema = Schema.Struct({
  pluginRuntimeSourceRevision: NonNegativeInteger,
})
export type RuntimeInventoryRevision = Schema.Schema.Type<
  typeof RuntimeInventoryRevisionSchema
>

export const ProcessorIdSchema = NonEmptyTrimmedString.check(
  Schema.makeFilter((value) =>
    /\s/.test(value)
      ? "Expected an processor id without whitespace"
      : undefined,
  ),
)
export type ProcessorId = Schema.Schema.Type<typeof ProcessorIdSchema>

export const ProcessorQueuedRunSchema = Schema.Struct({
  runId: NonEmptyTrimmedString,
  threadId: NonEmptyTrimmedString,
  sessionId: Schema.optional(Schema.Never),
})
export type ProcessorQueuedRun = Schema.Schema.Type<
  typeof ProcessorQueuedRunSchema
>

export const ProcessorTurnInputSchema = Schema.Struct({
  personId: NonEmptyTrimmedString,
  runtimeInventoryRevision: RuntimeInventoryRevisionSchema,
  space: Schema.Unknown,
  queued: ProcessorQueuedRunSchema,
  prompt: Schema.String,
  payload: Schema.Unknown,
  source: NonEmptyTrimmedString,
  fallbackReason: Schema.String,
  executionSurfaceId: Schema.optional(NonEmptyTrimmedString),
  processorExecution: Schema.optional(Schema.Unknown),
  processorSessionId: Schema.optional(NonEmptyTrimmedString),
  parentSessionId: Schema.optional(Schema.Never),
  subprocessorSessionId: Schema.optional(Schema.Never),
  maxTurns: Schema.optional(
    Schema.NullOr(
      Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
    ),
  ),
  workspaceIsolation: Schema.optional(ProcessorWorkspaceClaimSchema),
  threadPrompt: Schema.optional(Schema.Unknown),
  sessionPrompt: Schema.optional(Schema.Never),
  activeProcessorToolConfiguration: Schema.optional(Schema.Unknown),
  runtimePlan: Schema.optional(Schema.Unknown),
  runnerInput: Schema.optional(
    Schema.suspend(() => ProcessorMaterializedRunnerInputSchema),
  ),
})
export type ProcessorTurnInput = Schema.Schema.Type<
  typeof ProcessorTurnInputSchema
>

export const ProcessorMaterializedProjectionSchema = Schema.Literals([
  "native_materialized_input",
  "dynamic_tool_surface",
  "mcp_tool_surface",
  "unsupported",
])
export type ProcessorMaterializedProjection = Schema.Schema.Type<
  typeof ProcessorMaterializedProjectionSchema
>

export const ProcessorProtocolCapabilitiesSchema = Schema.Struct({
  materializedRunnerInput: Schema.Boolean,
  callableTools: Schema.Boolean,
  runScopedSkills: Schema.Boolean,
  runScopedFilesystem: Schema.Boolean,
  resumableSessions: Schema.Boolean,
  boundSessionFingerprinting: Schema.Boolean,
  cancellation: Schema.Boolean,
  structuredToolResults: Schema.Boolean,
  liveCall: Schema.optional(Schema.Boolean),
  ownCodeMode: Schema.optional(Schema.Boolean),
  codeModeTool: Schema.optional(Schema.NonEmptyString),
  codeModeRun: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Programs in the harness's own code mode reach no shell of the harness, so Outer offers its run tool inside them.",
    }),
  ),
  defersTools: Schema.optional(Schema.Boolean),
  promptCacheSeconds: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0)).annotate({
      description:
        "How long the harness's model provider keeps the prompt cache the harness writes, in seconds. Outer compacts a long idle conversation just before this runs out; absent is five minutes.",
    }),
  ),
  compactionStopsWithItsPlace: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "The harness commits a compaction in one write at its end, so ending its place mid-compaction leaves its saved session either as it was or fully compacted. Outer then ends a background compaction's place when a turn arrives, instead of asking the harness to stop compacting, and compacts after that turn's answer.",
    }),
  ),
  placeHosted: Schema.optional(PlaceHostedToolsSchema),
  projection: ProcessorMaterializedProjectionSchema,
})
export type ProcessorProtocolCapabilities = Schema.Schema.Type<
  typeof ProcessorProtocolCapabilitiesSchema
>

const decodeProcessorProtocolCapabilities = Schema.decodeUnknownSync(
  ProcessorProtocolCapabilitiesSchema,
)

export const ProcessorNativeMaterializedCapabilities =
  decodeProcessorProtocolCapabilities({
    materializedRunnerInput: true,
    callableTools: true,
    runScopedSkills: true,
    runScopedFilesystem: true,
    resumableSessions: true,
    boundSessionFingerprinting: true,
    cancellation: true,
    structuredToolResults: true,
    projection: "native_materialized_input",
  })

export const ProcessorDynamicToolSurfaceCapabilities =
  decodeProcessorProtocolCapabilities({
    materializedRunnerInput: true,
    callableTools: true,
    runScopedSkills: false,
    runScopedFilesystem: false,
    resumableSessions: true,
    boundSessionFingerprinting: true,
    cancellation: true,
    structuredToolResults: true,
    projection: "dynamic_tool_surface",
  })

export const ProcessorMcpToolSurfaceCapabilities =
  decodeProcessorProtocolCapabilities({
    materializedRunnerInput: true,
    callableTools: true,
    runScopedSkills: true,
    runScopedFilesystem: true,
    resumableSessions: true,
    boundSessionFingerprinting: true,
    cancellation: true,
    structuredToolResults: true,
    projection: "mcp_tool_surface",
  })

export const ProcessorUnsupportedMaterializedCapabilities =
  decodeProcessorProtocolCapabilities({
    materializedRunnerInput: false,
    callableTools: false,
    runScopedSkills: false,
    runScopedFilesystem: false,
    resumableSessions: false,
    boundSessionFingerprinting: false,
    cancellation: true,
    structuredToolResults: false,
    projection: "unsupported",
  })

export const ProcessorActiveToolConfigurationSchema = Schema.Struct({
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
})

export const ProcessorCallableMaterializationSchema = Schema.Struct({
  allowedToolIds: Schema.optional(Schema.Array(NonEmptyTrimmedString)),
  mcpToolDefinitions: Schema.optional(
    RunnerCapabilityMaterializationSchema.fields.mcpToolDefinitions,
  ),
  mcpResourceDefinitions: Schema.optional(
    RunnerCapabilityMaterializationSchema.fields.mcpResourceDefinitions,
  ),
  mcpPromptDefinitions: Schema.optional(
    RunnerCapabilityMaterializationSchema.fields.mcpPromptDefinitions,
  ),
})
export type ProcessorCallableMaterialization = Schema.Schema.Type<
  typeof ProcessorCallableMaterializationSchema
>

export const ProcessorMaterializedRunnerInputSchema = Schema.Struct({
  runtimeInventoryRevision: RuntimeInventoryRevisionSchema,
  runId: Schema.optional(Schema.String),
  threadId: Schema.optional(NonEmptyTrimmedString),
  parentThreadId: Schema.optional(Schema.Never),
  sessionId: Schema.optional(Schema.Never),
  parentSessionId: Schema.optional(Schema.Never),
  subprocessorSessionId: Schema.optional(Schema.Never),
  spaceSlug: Schema.optional(Schema.String),
  chatJid: Schema.optional(Schema.String),
  chatType: Schema.optional(ProcessorChatTypeSchema),
  prompt: Schema.optional(Schema.String),
  promptParts: Schema.optional(Schema.Array(Schema.Unknown)),
  threadPrompt: Schema.optional(Schema.Unknown),
  sessionPrompt: Schema.optional(Schema.Never),
  instructionDeliveryArtifact: Schema.optional(
    InstructionDeliveryArtifactSchema,
  ),
  runScopedSkills: Schema.optional(
    RunnerCapabilityMaterializationSchema.fields.runScopedSkills,
  ),
  publishedCallables: Schema.optional(Schema.Array(PublishedCallableSchema)),
  mcpToolDefinitions:
    ProcessorCallableMaterializationSchema.fields.mcpToolDefinitions,
  mcpResourceDefinitions:
    ProcessorCallableMaterializationSchema.fields.mcpResourceDefinitions,
  mcpPromptDefinitions:
    ProcessorCallableMaterializationSchema.fields.mcpPromptDefinitions,
  allowedToolIds: ProcessorCallableMaterializationSchema.fields.allowedToolIds,
  activeProcessorToolConfiguration: Schema.optional(
    ProcessorActiveToolConfigurationSchema,
  ),
  modelProviderMetadata: Schema.optional(Schema.Array(Schema.Unknown)),
  workspaceIsolation: Schema.optional(ProcessorWorkspaceClaimSchema),
  runtimeTarget: Schema.optional(Schema.Unknown),
  runnerDirectories: Schema.optional(RunnerDirectoriesSchema),
})
export type ProcessorMaterializedRunnerInput = Schema.Schema.Type<
  typeof ProcessorMaterializedRunnerInputSchema
>

export const ProcessorToolInvocationRequestSchema = Schema.Struct({
  callable: PublishedCallableSchema,
  arguments: ModelJsonObjectSchema,
  sourceSpace: Schema.optional(NonEmptyTrimmedString),
  runId: Schema.optional(Schema.String),
  taskId: Schema.optional(Schema.String),
  attemptId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.Never),
  chatJid: Schema.optional(Schema.String),
  toolCallId: Schema.optional(Schema.String),
  parentToolCallId: Schema.optional(Schema.String),
  metadata: Schema.optional(UnknownRecord),
})
export type ProcessorToolInvocationRequest = Schema.Schema.Type<
  typeof ProcessorToolInvocationRequestSchema
>

export const ProcessorToolInvocationResultSchema = ToolDispatchResultSchema
export type ProcessorToolInvocationResult = Schema.Schema.Type<
  typeof ProcessorToolInvocationResultSchema
>

export const ProcessorAttachInputSchema = Schema.Struct({
  personId: NonEmptyTrimmedString,
  space: Schema.Unknown,
  threadId: NonEmptyTrimmedString,
  sessionId: Schema.optional(Schema.Never),
  source: NonEmptyTrimmedString,
  processorExecution: Schema.optional(Schema.Unknown),
  runtimePlan: Schema.optional(Schema.Unknown),
})
export type ProcessorAttachInput = Schema.Schema.Type<
  typeof ProcessorAttachInputSchema
>

export const ProcessorAttachmentSchema = Schema.Struct({
  attachmentId: NonEmptyTrimmedString,
  processorId: ProcessorIdSchema,
  protocol: Schema.Struct({
    id: Schema.Literal("outer.processor"),
    version: Schema.Literal("1.0.0"),
    range: Schema.optional(Schema.Literal("^1.0.0")),
  }),
  personId: NonEmptyTrimmedString,
  threadId: NonEmptyTrimmedString,
  sessionId: Schema.optional(Schema.Never),
  spaceSlug: NonEmptyTrimmedString,
  attachedAt: NonEmptyTrimmedString,
  processorExecution: Schema.optional(Schema.Unknown),
  runtimePlan: Schema.optional(Schema.Unknown),
  processorState: Schema.optional(UnknownRecord),
})
export type ProcessorAttachment = Schema.Schema.Type<
  typeof ProcessorAttachmentSchema
>

export const ProcessorTurnNotificationSchema = Schema.Struct({
  notificationId: NonEmptyTrimmedString,
  kind: NonEmptyTrimmedString,
  payload: Schema.optional(UnknownRecord),
})
export type ProcessorTurnNotification = Schema.Schema.Type<
  typeof ProcessorTurnNotificationSchema
>

export const ProcessorTurnInitiatorSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("kernel"),
    runId: NonEmptyTrimmedString,
    source: NonEmptyTrimmedString,
  }),
  Schema.Struct({
    type: Schema.Literal("substitute"),
    notification: ProcessorTurnNotificationSchema,
  }),
])
export type ProcessorTurnInitiator = Schema.Schema.Type<
  typeof ProcessorTurnInitiatorSchema
>

export const ProcessorStreamEventSchema = Schema.Struct({
  type: Schema.Literal("runner.stream"),
  runId: NonEmptyTrimmedString,
  threadId: NonEmptyTrimmedString,
  sessionId: Schema.optional(Schema.Never),
  spaceSlug: NonEmptyTrimmedString,
  event: Schema.Unknown,
})
export type ProcessorStreamEvent = Schema.Schema.Type<
  typeof ProcessorStreamEventSchema
>

export const ProcessorRespondInputSchema = Schema.Struct({
  attachment: ProcessorAttachmentSchema,
  turn: ProcessorTurnInputSchema,
  initiator: ProcessorTurnInitiatorSchema,
})
export type ProcessorRespondInput = Schema.Schema.Type<
  typeof ProcessorRespondInputSchema
>

export const ProcessorCancelInputSchema = Schema.Struct({
  attachment: ProcessorAttachmentSchema,
  runId: NonEmptyTrimmedString,
  personId: NonEmptyTrimmedString,
  source: NonEmptyTrimmedString,
  reason: NonEmptyTrimmedString,
})
export type ProcessorCancelInput = Schema.Schema.Type<
  typeof ProcessorCancelInputSchema
>

export const ProcessorDetachInputSchema = Schema.Struct({
  attachment: ProcessorAttachmentSchema,
  reason: NonEmptyTrimmedString,
})
export type ProcessorDetachInput = Schema.Schema.Type<
  typeof ProcessorDetachInputSchema
>

export const ProcessorRunResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal("processor-run-result.v2"),
  status: Schema.Literals(["ok", "error"]),
  output: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  metadata: Schema.optional(UnknownRecord),
})
export type ProcessorRunResult = Schema.Schema.Type<
  typeof ProcessorRunResultSchema
>

export {
  ProcessorAttemptInputSchema,
  ProcessorAttemptOutputSchema,
  decodeProcessorAttemptInput,
  decodeProcessorAttemptOutput,
  ATTEMPT_SCHEMA_VERSION,
  type ProcessorAttemptInput,
  type ProcessorAttemptOutput,
}

export const ProcessorProtocol = Protocol.make({
  id: "outer.processor",
  version: "1.0.0",
  summary: "Attaches, drives, cancels, and detaches a plugin-owned processor.",
  operations: {
    discoverModels: {
      summary:
        "Discover selectable native models for the selected account and admitted runtime, route by route: the models of the routes that answered, and each route that did not with its reason.",
      request: Schema.Void,
      response: ProcessorModelDiscoveryResultSchema,
    },
    invoke: {
      summary:
        "Run one Task-rooted delegated processor invocation through the outer.processor face.",
      request: ProcessorAttemptInputSchema,
      response: ProcessorAttemptOutputSchema,
    },
    attach: {
      summary: "Attach processor continuity for a root Task thread.",
      request: ProcessorAttachInputSchema,
      response: ProcessorAttachmentSchema,
    },
    respond: {
      summary:
        "Drive one Processor turn to streamed events and a settled result.",
      request: ProcessorRespondInputSchema,
      response: ProcessorRunResultSchema,
    },
    cancel: {
      summary: "Abort an in-flight run owned by the processor.",
      request: ProcessorCancelInputSchema,
      response: Schema.Void,
    },
    detach: {
      summary: "Release session continuity held by the processor.",
      request: ProcessorDetachInputSchema,
      response: Schema.Void,
    },
  },
  authority: [
    { kind: "provider_right", protocol: "outer.processor" },
    { kind: "model_spend" },
  ],
})
