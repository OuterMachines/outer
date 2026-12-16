import type { ProgramToolContract } from "#services/execution-surface/program-paths"
export {
  programToolPath,
  type ProgramToolContract,
} from "#services/execution-surface/program-paths"
import type {
  ProcessorToolDefinition,
  ProcessorToolDescriptor,
} from "@outer/processor"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect"
import {
  ToolProgramExecutionAccessAddress,
  type ToolProgramExecutionOwner as ToolProgramExecutionOwnerData,
  ToolProgramHostResolutionCommand,
  type ToolProgramHostResolutionCommand as ToolProgramHostResolutionCommandData,
  ToolProgramHostResolutionConsumption,
  type ToolProgramHostResolutionConsumption as ToolProgramHostResolutionConsumptionData,
  type ToolProgramLifecycleObserverApi,
  type ToolProgramLifecycleLookup,
  ToolProgramModelPauseResponse,
  ToolProgramPublicDiagnostic,
  type ToolProgramPublicDiagnostic as ToolProgramPublicDiagnosticData,
  type ToolProgramRuntimeLease,
  toolProgramPlainDataSchema,
  type TaskValueRequest,
  type TaskValueResult,
  type ProgramReplayRequest,
  type ProgramReplayResult,
} from "#services/execution-surface/tool-program-contracts"
import type { LlmProgramRequest } from "#services/model/llm"

const TOOL_EXECUTION_CATALOG_CURSOR_SCHEMA_VERSION =
  "tool-execution-catalog-cursor.v1" as const

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const PositiveInteger = Schema.Int.check(Schema.isGreaterThan(0))
const NonNegativeNumber = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(0),
)
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const decodeUnknownRecordOption = Schema.decodeUnknownOption(UnknownRecord)
type ExecutionSurfaceRuntimeValue = Schema.Schema.Type<typeof Schema.Unknown>
type ExecutionSurfaceRuntimeRecord = Record<
  string,
  ExecutionSurfaceRuntimeValue
>

function optionalProperties<TProperties extends object>(
  include: boolean,
  properties: TProperties,
): Partial<TProperties> {
  return include ? properties : {}
}

export const ToolExecutionSchemaQuality = Schema.Literals([
  "declared",
  "derived",
  "opaque",
])
export type ToolExecutionSchemaQuality = Schema.Schema.Type<
  typeof ToolExecutionSchemaQuality
>

export const ToolExecutionJsonSchema = UnknownRecord
export type ToolExecutionJsonSchema = Schema.Schema.Type<
  typeof ToolExecutionJsonSchema
>

export const ToolExecutionSource = Schema.Literals([
  "service",
  "tool",
  "processor",
  "mcp",
])
export type ToolExecutionSource = Schema.Schema.Type<typeof ToolExecutionSource>

export const ToolExecutionDescriptor = Schema.Struct({
  callableAddress: Schema.optional(NonEmptyTrimmedString),
  path: NonEmptyTrimmedString,
  callablePath: NonEmptyTrimmedString,
  name: NonEmptyTrimmedString,
  displayName: Schema.optional(NonEmptyTrimmedString),
  description: Schema.String,
  namespace: Schema.String,
  source: ToolExecutionSource,
  pluginId: Schema.optional(NonEmptyTrimmedString),
  serviceId: Schema.optional(NonEmptyTrimmedString),
  toolPackageId: Schema.optional(NonEmptyTrimmedString),
  toolPackageDisplayName: Schema.optional(NonEmptyTrimmedString),
  toolName: Schema.optional(NonEmptyTrimmedString),
  inputSchema: ToolExecutionJsonSchema,
  outputSchema: ToolExecutionJsonSchema,
  inputSchemaQuality: ToolExecutionSchemaQuality,
  outputSchemaQuality: ToolExecutionSchemaQuality,
  inputTypeScript: Schema.String,
  outputTypeScript: Schema.String,
  typeScriptDefinitions: Schema.String,
  examples: Schema.Array(Schema.String),
  effects: Schema.Literals(["read_only", "mutating", "unknown"]),
  approvalHints: Schema.Array(UnknownRecord),
  listed: Schema.Boolean,
})
export type ToolExecutionDescriptor = Schema.Schema.Type<
  typeof ToolExecutionDescriptor
>

export const ToolProgramSource = NonEmptyTrimmedString
export type ToolProgramSource = Schema.Schema.Type<typeof ToolProgramSource>

export const ToolExecutionDiagnostic = Schema.Struct({
  severity: Schema.Literals(["info", "warning", "error"]),
  message: Schema.String,
  source: Schema.optional(NonEmptyTrimmedString),
  line: Schema.optional(Schema.Int),
  column: Schema.optional(Schema.Int),
  code: Schema.optional(NonEmptyTrimmedString),
  details: Schema.optional(UnknownRecord),
})
export type ToolExecutionDiagnostic = Schema.Schema.Type<
  typeof ToolExecutionDiagnostic
>

export const ToolExecutionMediaArtifact = Schema.Struct({
  id: NonEmptyTrimmedString,
  kind: Schema.Literals(["image", "audio", "video", "file", "data"]),
  mimeType: Schema.optional(NonEmptyTrimmedString),
  name: Schema.optional(NonEmptyTrimmedString),
  uri: Schema.optional(NonEmptyTrimmedString),
  sizeBytes: Schema.optional(NonNegativeNumber),
  metadata: Schema.optional(UnknownRecord),
})
export type ToolExecutionMediaArtifact = Schema.Schema.Type<
  typeof ToolExecutionMediaArtifact
>

export const ToolExecutionStatus = Schema.Literals([
  "pending",
  "running",
  "paused",
  "completed",
  "error",
])
export type ToolExecutionStatus = Schema.Schema.Type<typeof ToolExecutionStatus>

export const ToolExecutionError = Schema.Struct({
  code: NonEmptyTrimmedString,
  message: Schema.String,
  status: Schema.optional(NonEmptyTrimmedString),
  details: Schema.optional(UnknownRecord),
  retryable: Schema.optional(Schema.Boolean),
})
export type ToolExecutionError = Schema.Schema.Type<typeof ToolExecutionError>

export const ToolExecutionValue = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    data: Schema.Unknown,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    error: ToolExecutionError,
  }),
])
export type ToolExecutionValue = Schema.Schema.Type<typeof ToolExecutionValue>

export const ToolExecutionPermissionManifest = Schema.Struct({
  requestedToolPath: Schema.optional(NonEmptyTrimmedString),
  observedToolPath: Schema.optional(NonEmptyTrimmedString),
  sideEffect: Schema.optional(
    Schema.Literals(["read_only", "mutating", "unknown"]),
  ),
  filesystemScopes: Schema.Array(UnknownRecord),
  networkScopes: Schema.Array(UnknownRecord),
  runtimeScopes: Schema.Array(UnknownRecord),
  approvalRequirements: Schema.Array(UnknownRecord),
  permissionDecisionId: Schema.optional(NonEmptyTrimmedString),
  metadata: Schema.optional(UnknownRecord),
})
export type ToolExecutionPermissionManifest = Schema.Schema.Type<
  typeof ToolExecutionPermissionManifest
>

export const ToolExecutionTrace = Schema.Struct({
  toolCallId: NonEmptyTrimmedString,
  dispatchId: Schema.optional(NonEmptyTrimmedString),
  parentToolCallId: Schema.optional(NonEmptyTrimmedString),
  path: NonEmptyTrimmedString,
  descriptor: Schema.optional(ToolExecutionDescriptor),
  displayName: Schema.optional(NonEmptyTrimmedString),
  sourceSurfaceId: Schema.optional(NonEmptyTrimmedString),
  selectedPlace: Schema.optional(UnknownRecord),
  input: UnknownRecord,
  status: ToolExecutionStatus,
  result: Schema.optional(ToolExecutionValue),
  decodedOutput: Schema.optional(Schema.Unknown),
  error: Schema.optional(ToolExecutionError),
  permissionManifest: ToolExecutionPermissionManifest,
  startedAt: NonEmptyTrimmedString,
  updatedAt: NonEmptyTrimmedString,
  completedAt: Schema.optional(NonEmptyTrimmedString),
  durationMs: Schema.optional(NonNegativeNumber),
  logs: Schema.Array(Schema.String),
  media: Schema.Array(ToolExecutionMediaArtifact),
  diagnostics: Schema.Array(ToolExecutionDiagnostic),
  metadata: Schema.optional(UnknownRecord),
})
export type ToolExecutionTrace = Schema.Schema.Type<typeof ToolExecutionTrace>

export const ToolProgramPermissionManifest = Schema.Struct({
  requestedToolPaths: Schema.Array(NonEmptyTrimmedString),
  observedToolPaths: Schema.Array(NonEmptyTrimmedString),
  sideEffects: Schema.Array(
    Schema.Literals(["read_only", "mutating", "unknown"]),
  ),
  filesystemScopes: Schema.Array(UnknownRecord),
  networkScopes: Schema.Array(UnknownRecord),
  runtimeScopes: Schema.Array(UnknownRecord),
  approvalRequirements: Schema.Array(UnknownRecord),
  toolExecutionPermissionManifests: Schema.Array(
    ToolExecutionPermissionManifest,
  ),
  resumabilityRequirements: Schema.Array(UnknownRecord),
})
export type ToolProgramPermissionManifest = Schema.Schema.Type<
  typeof ToolProgramPermissionManifest
>

export const ToolProgramManifest = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  surfaceId: NonEmptyTrimmedString,
  tools: Schema.Array(ToolExecutionDescriptor),
  permissionManifest: ToolProgramPermissionManifest,
  metadata: Schema.optional(UnknownRecord),
})
export type ToolProgramManifest = Schema.Schema.Type<typeof ToolProgramManifest>

export const ToolProgramInput = Schema.Struct({
  source: ToolProgramSource,
  arguments: Schema.optional(UnknownRecord),
  yieldTimeMs: Schema.optional(NonNegativeNumber),
  parentToolCallId: Schema.optional(NonEmptyTrimmedString),
})
export type ToolProgramInput = Schema.Schema.Type<typeof ToolProgramInput>

export const ToolProgramExecutionStatus = Schema.Literals([
  "pending",
  "running",
  "paused",
  "completed",
  "failed",
  "terminated",
  "lost",
  "expired",
])
export type ToolProgramExecutionStatus = Schema.Schema.Type<
  typeof ToolProgramExecutionStatus
>

export const ToolProgramHostPauseReason = Schema.Literals([
  "host_approval_required",
  "host_auth_required",
])
export type ToolProgramHostPauseReason = Schema.Schema.Type<
  typeof ToolProgramHostPauseReason
>

export const ToolProgramModelPauseReason = Schema.Literals([
  "model_continuation",
  "elicitation",
  "tool_dispatch",
  "unknown",
])
export type ToolProgramModelPauseReason = Schema.Schema.Type<
  typeof ToolProgramModelPauseReason
>

export const ToolProgramPauseReason = Schema.Union([
  ToolProgramHostPauseReason,
  ToolProgramModelPauseReason,
])
export type ToolProgramPauseReason = Schema.Schema.Type<
  typeof ToolProgramPauseReason
>

export const ToolProgramPauseAuthority = Schema.Literals(["model", "host"])
export type ToolProgramPauseAuthority = Schema.Schema.Type<
  typeof ToolProgramPauseAuthority
>

export const ToolProgramResumeResponse = ToolProgramModelPauseResponse
export type ToolProgramResumeResponse = Schema.Schema.Type<
  typeof ToolProgramResumeResponse
>

const ToolProgramPauseRequestBase = Schema.Struct({
  pauseId: Schema.optional(NonEmptyTrimmedString),
  message: NonEmptyTrimmedString,
  toolCallId: Schema.optional(NonEmptyTrimmedString),
  toolPath: Schema.optional(NonEmptyTrimmedString),
  resumeSchema: Schema.optional(ToolExecutionJsonSchema),
  payload: Schema.optional(toolProgramPlainDataSchema("pause_payload")),
  metadata: Schema.optional(UnknownRecord),
})

export const ToolProgramPauseRequest = Schema.Union([
  Schema.Struct({
    ...ToolProgramPauseRequestBase.fields,
    reason: ToolProgramHostPauseReason,
    authority: Schema.Literal("host"),
  }),
  Schema.Struct({
    ...ToolProgramPauseRequestBase.fields,
    reason: ToolProgramModelPauseReason,
    authority: Schema.Literal("model"),
  }),
])
export type ToolProgramPauseRequest = Schema.Schema.Type<
  typeof ToolProgramPauseRequest
>

export const ToolProgramPauseState = Schema.Struct({
  executionId: NonEmptyTrimmedString,
  pauseId: NonEmptyTrimmedString,
  reason: ToolProgramPauseReason,
  authority: ToolProgramPauseAuthority,
  message: NonEmptyTrimmedString,
  request: ToolProgramPauseRequest,
  toolExecution: Schema.optional(ToolExecutionTrace),
  createdAt: NonEmptyTrimmedString,
  updatedAt: NonEmptyTrimmedString,
  resumabilityRequirements: Schema.Array(UnknownRecord),
  metadata: Schema.optional(UnknownRecord),
})
export type ToolProgramPauseState = Schema.Schema.Type<
  typeof ToolProgramPauseState
>

export const ToolProgramTrace = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  executionId: NonEmptyTrimmedString,
  surfaceId: NonEmptyTrimmedString,
  parentToolCallId: Schema.optional(NonEmptyTrimmedString),
  source: ToolProgramSource,
  status: ToolProgramExecutionStatus,
  diagnostics: Schema.Array(ToolExecutionDiagnostic),
  publicDiagnostics: Schema.Array(ToolProgramPublicDiagnostic),
  toolExecutions: Schema.Array(ToolExecutionTrace),
  permissionManifest: ToolProgramPermissionManifest,
  logs: Schema.Array(Schema.String),
  media: Schema.Array(ToolExecutionMediaArtifact),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(ToolProgramPublicDiagnostic),
  pause: Schema.optional(ToolProgramPauseState),
  startedAt: NonEmptyTrimmedString,
  updatedAt: NonEmptyTrimmedString,
  completedAt: Schema.optional(NonEmptyTrimmedString),
  metadata: Schema.optional(UnknownRecord),
})
export type ToolProgramTrace = Schema.Schema.Type<typeof ToolProgramTrace>

export const ToolProgramActiveToolExecution = Schema.Struct({
  path: NonEmptyTrimmedString,
  name: Schema.optional(NonEmptyTrimmedString),
  toolCallId: Schema.optional(NonEmptyTrimmedString),
})
export type ToolProgramActiveToolExecution = Schema.Schema.Type<
  typeof ToolProgramActiveToolExecution
>

export const ToolProgramLifecycleResult = Schema.Struct({
  executionId: NonEmptyTrimmedString,
  status: ToolProgramExecutionStatus,
  waitingOnTool: Schema.optional(ToolProgramActiveToolExecution),
  waitingOnTools: Schema.optional(Schema.Array(ToolProgramActiveToolExecution)),
  waitingOutside: Schema.optional(Schema.Array(NonEmptyTrimmedString)),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(ToolProgramPublicDiagnostic),
  diagnostics: Schema.Array(ToolExecutionDiagnostic),
  publicDiagnostics: Schema.Array(ToolProgramPublicDiagnostic),
  logs: Schema.Array(Schema.String),
  media: Schema.Array(ToolExecutionMediaArtifact),
  permissionManifest: ToolProgramPermissionManifest,
  pause: Schema.optional(ToolProgramPauseState),
  trace: ToolProgramTrace,
})
export type ToolProgramLifecycleResult = Schema.Schema.Type<
  typeof ToolProgramLifecycleResult
>

export const ToolProgramRunRequest = ToolProgramInput
export type ToolProgramRunRequest = ToolProgramInput

export const ToolProgramRunResult = ToolProgramLifecycleResult
export type ToolProgramRunResult = Schema.Schema.Type<
  typeof ToolProgramRunResult
>

export const ToolProgramResumeRequest = Schema.Struct({
  executionId: NonEmptyTrimmedString,
  yieldTimeMs: Schema.optional(NonNegativeNumber),
  terminate: Schema.optional(Schema.Boolean),
  resumeResponse: Schema.optional(ToolProgramResumeResponse),
})
export type ToolProgramResumeRequest = Schema.Schema.Type<
  typeof ToolProgramResumeRequest
>

export const ToolProgramResumeResult = ToolProgramLifecycleResult
export type ToolProgramResumeResult = Schema.Schema.Type<
  typeof ToolProgramResumeResult
>

export const ToolProgramPollRequest = Schema.Struct({
  executionId: NonEmptyTrimmedString,
  owner: ToolProgramExecutionAccessAddress,
  yieldTimeMs: Schema.optional(NonNegativeNumber),
})
export type ToolProgramPollRequest = Schema.Schema.Type<
  typeof ToolProgramPollRequest
>

export const ToolProgramModelResumeRequest = Schema.Struct({
  executionId: NonEmptyTrimmedString,
  owner: ToolProgramExecutionAccessAddress,
  yieldTimeMs: Schema.optional(NonNegativeNumber),
  response: ToolProgramModelPauseResponse,
})
export type ToolProgramModelResumeRequest = Schema.Schema.Type<
  typeof ToolProgramModelResumeRequest
>

export const ToolProgramHostResumeRequest = Schema.Struct({
  command: ToolProgramHostResolutionCommand,
})
export type ToolProgramHostResumeRequest = Schema.Schema.Type<
  typeof ToolProgramHostResumeRequest
>

export const ToolProgramHostResumeResult = ToolProgramHostResolutionConsumption
export type ToolProgramHostResumeResult =
  ToolProgramHostResolutionConsumptionData

export const ToolProgramExecutionLookupRequest = Schema.Struct({
  executionId: NonEmptyTrimmedString,
  owner: ToolProgramExecutionAccessAddress,
})
export type ToolProgramExecutionLookupRequest = Schema.Schema.Type<
  typeof ToolProgramExecutionLookupRequest
>

export const ToolProgramExecutionLookupResult = Schema.NullOr(
  ToolProgramLifecycleResult,
)
export type ToolProgramExecutionLookupResult = Schema.Schema.Type<
  typeof ToolProgramExecutionLookupResult
>

export const ToolProgramTerminateRequest = ToolProgramExecutionLookupRequest
export type ToolProgramTerminateRequest = ToolProgramExecutionLookupRequest

export const ToolProgramTerminateResult = ToolProgramLifecycleResult
export type ToolProgramTerminateResult = Schema.Schema.Type<
  typeof ToolProgramTerminateResult
>

export const ToolProgramExecutionError = ToolProgramPublicDiagnostic
export type ToolProgramExecutionError = ToolProgramPublicDiagnosticData

/**
 * ToolExecution is one tool call trace/result.
 * ToolDispatch is the host bridge for privileged calls.
 * ToolProgram is a controller execution that orchestrates dispatches.
 * ExecutionSurface is the model-facing adapter that chooses public tools.
 *
 * Tool Program executions are ephemeral unless an implementation explicitly
 * persists ToolProgramTrace snapshots and restores them on a later run.
 */
export interface ToolProgramExecutorServiceApi {
  readonly run: (
    request: ToolProgramRunRequest,
  ) => Effect.Effect<ToolProgramRunResult, ToolProgramExecutionError>
  readonly poll: (
    request: ToolProgramPollRequest,
  ) => Effect.Effect<ToolProgramResumeResult, ToolProgramExecutionError>
  readonly resumeModel: (
    request: ToolProgramModelResumeRequest,
  ) => Effect.Effect<ToolProgramResumeResult, ToolProgramExecutionError>
  readonly resolveHostPause: (request: {
    readonly command: ToolProgramHostResolutionCommandData
  }) => Effect.Effect<ToolProgramHostResumeResult, ToolProgramExecutionError>
  readonly getExecution: (
    request: ToolProgramExecutionLookupRequest,
  ) => Effect.Effect<
    ToolProgramExecutionLookupResult,
    ToolProgramExecutionError
  >
  readonly terminate: (
    request: ToolProgramTerminateRequest,
  ) => Effect.Effect<ToolProgramTerminateResult, ToolProgramExecutionError>
}

export class ToolProgramExecutorService extends EffectContext.Service<
  ToolProgramExecutorService,
  ToolProgramExecutorServiceApi
>()("@outer/ToolProgramExecutorService") {}

export const ToolExecutionOpaqueJsonSchema = {
  description:
    "This tool did not declare this schema. Treat the value as opaque runtime data.",
} satisfies ToolExecutionJsonSchema

export interface ExecutionSurfaceToolInventoryEntry {
  readonly program?: ProgramToolContract
  tool: ProcessorToolDefinition
  descriptor: ProcessorToolDescriptor
  policyEnabled: boolean
}

export interface ToolExecutionCatalogEntry {
  readonly program?: ProgramToolContract
  path: string
  tool: ProcessorToolDefinition
  descriptor: ProcessorToolDescriptor
}

export const ExecutionSurfaceRuntimeCapabilities = Schema.Struct({
  toolDispatch: Schema.optional(Schema.Boolean),
})
export type ExecutionSurfaceRuntimeCapabilities = Schema.Schema.Type<
  typeof ExecutionSurfaceRuntimeCapabilities
>

export const ToolDispatchSource = Schema.Struct({
  kind: Schema.Literals(["tool_program", "processor", "nested_attempt"]),
  surfaceId: Schema.optional(NonEmptyTrimmedString),
  controllerToolCallId: Schema.optional(NonEmptyTrimmedString),
  programExecutionId: Schema.optional(NonEmptyTrimmedString),
  runtimeDispatchId: Schema.optional(NonEmptyTrimmedString),
  metadata: Schema.optional(UnknownRecord),
})
export type ToolDispatchSource = Schema.Schema.Type<typeof ToolDispatchSource>

export const ToolExecutionInvocation = Schema.Struct({
  path: NonEmptyTrimmedString,
  args: Schema.optional(UnknownRecord),
  parentToolCallId: Schema.optional(NonEmptyTrimmedString),
})
export type ToolExecutionInvocation = Schema.Schema.Type<
  typeof ToolExecutionInvocation
>

export const ToolDispatchInvocation = Schema.Struct({
  path: NonEmptyTrimmedString,
  args: Schema.optional(UnknownRecord),
  source: Schema.optional(ToolDispatchSource),
  parentToolCallId: Schema.optional(NonEmptyTrimmedString),
})
export type ToolDispatchStarted = {
  toolCallId: string
  path: string
  source?: ToolDispatchSource
}
export type ToolDispatchInvocation = Schema.Schema.Type<
  typeof ToolDispatchInvocation
> & {
  signal?: AbortSignal
  onStarted?: (input: ToolDispatchStarted) => void
}

export const ToolDispatchInvocationError = Schema.Struct({
  code: NonEmptyTrimmedString,
  message: Schema.String,
  details: Schema.optional(UnknownRecord),
})
export type ToolDispatchInvocationError = Schema.Schema.Type<
  typeof ToolDispatchInvocationError
>

export const ToolExecutionResult = Schema.Struct({
  toolCallId: NonEmptyTrimmedString,
  path: NonEmptyTrimmedString,
  status: Schema.Literals(["completed", "paused", "error"]),
  result: ToolExecutionValue,
  error: Schema.optional(ToolExecutionError),
  pause: Schema.optional(ToolProgramPauseRequest),
  isError: Schema.optional(Schema.Boolean),
  trace: Schema.optional(ToolExecutionTrace),
})
export type ToolExecutionResult = Schema.Schema.Type<typeof ToolExecutionResult>

export const ToolDispatchResult = Schema.Struct({
  ...ToolExecutionResult.fields,
  source: Schema.optional(ToolDispatchSource),
  toolExecution: Schema.optional(ToolExecutionResult),
})
export type ToolDispatchResult = Schema.Schema.Type<typeof ToolDispatchResult>

const TOOL_DISPATCH_PRIVATE_FAULT = Symbol.for(
  "@outer/ToolDispatchPrivateFault",
)

export function attachToolDispatchPrivateFault<A extends ToolDispatchResult>(
  result: A,
  cause: ExecutionSurfaceRuntimeValue,
): A {
  Object.defineProperty(result, TOOL_DISPATCH_PRIVATE_FAULT, {
    value: cause,
    enumerable: false,
    configurable: false,
    writable: false,
  })
  return result
}

export function readToolDispatchPrivateFault(
  result: ToolDispatchResult,
): ExecutionSurfaceRuntimeValue {
  // SAFETY: attachToolDispatchPrivateFault is the sole writer for this private
  // symbol and stores an execution-surface boundary value non-enumerably.
  return (result as Record<PropertyKey, ExecutionSurfaceRuntimeValue>)[
    TOOL_DISPATCH_PRIVATE_FAULT
  ]
}

export interface ToolDispatchServiceApi {
  readonly invoke: (
    input: ToolDispatchInvocation,
  ) => Effect.Effect<ToolDispatchResult, ToolDispatchInvocationError>
}

export class ToolDispatchService extends EffectContext.Service<
  ToolDispatchService,
  ToolDispatchServiceApi
>()("@outer/ToolDispatchService") {}

function toolDispatchInvocationError(input: {
  code: string
  message: string
  details?: ExecutionSurfaceRuntimeRecord
  cause?: ExecutionSurfaceRuntimeValue
}): ToolDispatchInvocationError {
  const details =
    input.details || input.cause !== undefined
      ? {
          ...input.details,
          ...optionalProperties(input.cause !== undefined, {
            cause: {
              redacted: true,
              type:
                input.cause instanceof Error
                  ? input.cause.name || "Error"
                  : typeof input.cause,
            },
          }),
        }
      : undefined
  return {
    code: input.code,
    message: input.message,
    ...optionalProperties(Boolean(details), { details }),
  }
}

export function makeToolDispatchService(input: {
  toolDispatchHost: ToolDispatchHost
}): ToolDispatchServiceApi {
  return {
    invoke(rawInput) {
      return Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(ToolDispatchInvocation)(
          rawInput,
        )
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            toolDispatchInvocationError({
              code: "invalid_tool_program_invocation",
              message: "Invalid Tool Program tool invocation.",
              cause: decoded.failure,
            }),
          )
        }

        const invocation = decoded.success
        return yield* Effect.tryPromise({
          try: () =>
            input.toolDispatchHost.invoke({
              path: invocation.path,
              ...optionalProperties(Boolean(invocation.args), {
                args: invocation.args,
              }),
              ...optionalProperties(Boolean(invocation.source), {
                source: invocation.source,
              }),
              ...optionalProperties(Boolean(invocation.parentToolCallId), {
                parentToolCallId: invocation.parentToolCallId,
              }),
              ...optionalProperties(Boolean(rawInput.signal), {
                signal: rawInput.signal,
              }),
              ...optionalProperties(Boolean(rawInput.onStarted), {
                onStarted: rawInput.onStarted,
              }),
            }),
          catch: (cause) =>
            toolDispatchInvocationError({
              code: "tool_program_invocation_failed",
              message: "Tool Program tool invocation failed.",
              cause,
            }),
        })
      })
    },
  }
}

export const ToolDispatchCompletion = Schema.Struct({
  parentToolCallId: Schema.optional(NonEmptyTrimmedString),
})
export type ToolDispatchCompletion = Schema.Schema.Type<
  typeof ToolDispatchCompletion
>

export const ToolDispatchCancellation = Schema.Struct({
  parentToolCallId: Schema.optional(NonEmptyTrimmedString),
  message: Schema.optional(NonEmptyTrimmedString),
})
export type ToolDispatchCancellation = Schema.Schema.Type<
  typeof ToolDispatchCancellation
>

export {
  TOOL_FILE_REFERENCE_PREFIX,
  TOOL_RESULT_IMAGE_MAX_BYTES,
  TOOL_RESULT_IMAGES_MAX,
  TOOL_RESULT_IMAGES_MAX_TOTAL_BYTES,
  TURN_IMAGES_MAX,
  TURN_IMAGES_MAX_TOTAL_BYTES,
} from "@outer/processor"

export interface ToolDispatchHost {
  invoke(input: ToolDispatchInvocation): Promise<ToolDispatchResult>
  resolvePaused?(
    command: ToolProgramHostResolutionCommandData,
  ): Promise<ToolDispatchResult>
  complete?(input: ToolDispatchCompletion): Promise<void> | void
  cancel?(input: ToolDispatchCancellation): Promise<void> | void
}

export interface LlmHost {
  invoke(
    input: LlmProgramRequest,
    context: { readonly signal: AbortSignal; readonly executionId?: string },
  ): Promise<Schema.Json>
}

export interface TaskValuesHost {
  invoke(input: TaskValueRequest): Promise<TaskValueResult>
}

export interface ProgramReplayHost {
  invoke(input: ProgramReplayRequest): Promise<ProgramReplayResult>
}

export const WORKFLOW_MODULE_PREFIX = "// outer.workflow.modules.v1\n"
export const WorkflowModules = Schema.Struct({
  entry: Schema.String,
  files: Schema.Record(Schema.String, Schema.String),
})
export const workflowSourceBytes = 262144
export const workflowFileCount = 16
export const workflowImportDepth = 8

export const ProgramReadRequest = Schema.Struct({
  path: NonEmptyTrimmedString,
  place: Schema.optional(NonEmptyTrimmedString),
})
export type ProgramReadRequest = Schema.Schema.Type<typeof ProgramReadRequest>

export const ProgramImageResult = Schema.Struct({
  type: Schema.Literal("file"),
  path: NonEmptyTrimmedString,
  mimeType: NonEmptyTrimmedString,
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type ProgramImageResult = Schema.Schema.Type<typeof ProgramImageResult>

export const ProgramWriteRequest = Schema.Struct({
  path: NonEmptyTrimmedString,
  content: Schema.String,
  place: Schema.optional(NonEmptyTrimmedString),
})
export type ProgramWriteRequest = Schema.Schema.Type<typeof ProgramWriteRequest>

export const ProgramToolInPlaceRequest = Schema.Struct({
  path: NonEmptyTrimmedString,
  input: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  place: NonEmptyTrimmedString,
})
export type ProgramToolInPlaceRequest = Schema.Schema.Type<
  typeof ProgramToolInPlaceRequest
>

export const PROGRAM_RUN_MAX_TIMEOUT_MS = 600_000

export const ProgramRunRequest = Schema.Struct({
  command: NonEmptyTrimmedString,
  stdin: Schema.optional(Schema.String),
  tty: Schema.optional(Schema.Boolean),
  place: Schema.optional(NonEmptyTrimmedString),
  timeoutMs: Schema.optional(PositiveInteger),
})
export type ProgramRunRequest = Schema.Schema.Type<typeof ProgramRunRequest>

export const ProgramCommandChildRequest = Schema.Struct({
  command: NonEmptyTrimmedString,
  place: NonEmptyTrimmedString,
})
export type ProgramCommandChildRequest = typeof ProgramCommandChildRequest.Type

export const ProgramRunResult = Schema.Struct({
  stdout: Schema.String,
  stderr: Schema.String,
  exitCode: Schema.NullOr(Schema.Int),
  cwd: Schema.optional(Schema.NonEmptyString),
  timedOut: Schema.optional(Schema.Literal(true)),
  timeoutMs: Schema.optional(PositiveInteger),
})
export type ProgramRunResult = Schema.Schema.Type<typeof ProgramRunResult>

export function programNoBinariesMessage(command: string) {
  return `This place has no binaries, so it has no ${command} command. The Task needs a machine place to run it.`
}

export type ProgramPlaceCallContext = {
  readonly signal: AbortSignal
  readonly callId: string
  readonly executionId: string
  readonly waitsOutside?: (statement: string | null) => void
}

export interface ProgramPlaceHost {
  resourceScope?(
    scope: NonNullable<
      import("@outer/services/sandbox/runner").RunnerPlaceListPayload["scope"]
    >,
  ): Promise<
    Pick<
      import("@outer/services/sandbox/runner").RunnerPlaceListResult,
      "scope" | "resources"
    >
  >
  selectAccount?(
    selection: {
      readonly accountAlias: string
      readonly callableAddress: string
    },
    context: ProgramPlaceCallContext,
  ): Promise<
    | { readonly kind: "selected_space_account" }
    | { readonly kind: "account_id"; readonly accountId: string }
  >
  resources?(): Promise<
    import("@outer/services/sandbox/runner").RunnerPlaceListResult["resources"]
  >
  job?(
    request: import("@outer/services/sandbox/runner").ProgramJobInput,
    context: ProgramPlaceCallContext,
  ): Promise<import("@outer/services/sandbox/runner").RunnerJobResult>
  withdrawnTools?(signal?: AbortSignal): Promise<readonly string[]>
  waitForChild?(
    request: import("@outer/services/sandbox/runner").RunnerChildWait,
    signal: AbortSignal,
  ): Promise<import("@outer/services/sandbox/runner").RunnerChildOutcome>
  planCommand?(
    request: import("@outer/services/sandbox/runner").ProgramCommand,
  ): Promise<
    import("@outer/services/sandbox/runner").RunnerPlaceListResult["planned"]
  >
  startCommand?(
    request: ProgramCommandChildRequest,
    context: ProgramPlaceCallContext,
  ): Promise<{ readonly taskId: string; readonly key: string }>
  currentPlace?(): string | undefined
  sourceReader?(
    signal: AbortSignal,
  ): (path: string, remaining: number) => Promise<string>
  read(
    input: ProgramReadRequest,
    context: Omit<ProgramPlaceCallContext, "callId">,
  ): Promise<string>
  readImage?(
    input: ProgramReadRequest,
    context: Omit<ProgramPlaceCallContext, "callId">,
  ): Promise<ProgramImageResult>
  run(
    input: ProgramRunRequest,
    context: ProgramPlaceCallContext,
  ): Promise<ProgramRunResult>
  write?(
    input: ProgramWriteRequest,
    context: ProgramPlaceCallContext,
  ): Promise<void>
  toolInPlace?(
    input: ProgramToolInPlaceRequest,
    context: ProgramPlaceCallContext,
  ): Promise<Schema.Json>
  settle?(input: { readonly executionId: string }): Promise<void>
}

export interface ExecutionSurfaceBootstrapInput extends Record<
  string,
  unknown
> {
  readonly programOperations?: readonly string[]
  rawToolInventory: ExecutionSurfaceToolInventoryEntry[]
  toolProgramOwner?: Omit<ToolProgramExecutionOwnerData, "controllerToolCallId">
  runtimeAbi?: string
  runtimeManifestFingerprint?: string
  toolProgramRuntimeLease?: ToolProgramRuntimeLease
  toolProgramLifecycleObserver?: ToolProgramLifecycleObserverApi
  toolProgramLifecycleLookupHost?: {
    readonly lookup: (
      request: ToolProgramExecutionLookupRequest,
    ) => Promise<ToolProgramLifecycleLookup>
  }
  toolDispatchHost?: ToolDispatchHost
  llmHost?: LlmHost
  taskValuesHost?: TaskValuesHost
  programReplayHost?: ProgramReplayHost
  placeHost?: ProgramPlaceHost
  programInput?: () => Schema.Json | undefined
}

export interface ExecutionSurfaceBootstrapResult extends ExecutionSurfaceRuntimeRecord {
  publicToolInventory?: ExecutionSurfaceToolInventoryEntry[]
  runtimeState?: ExecutionSurfaceRuntimeRecord | null
}

export interface ExecutionSurfaceDefinition<
  TRunnerConfig extends ExecutionSurfaceRuntimeRecord | null =
    ExecutionSurfaceRuntimeRecord | null,
  TBootstrapInput extends ExecutionSurfaceRuntimeRecord =
    ExecutionSurfaceRuntimeRecord,
  TBootstrapResult extends ExecutionSurfaceRuntimeRecord =
    ExecutionSurfaceRuntimeRecord,
> {
  id: string
  bootstrap: (
    input: {
      execution: {
        surfaceId: string
        displayName: string
        description?: string | null
        runnerConfig?: TRunnerConfig | null
        capabilities?: ExecutionSurfaceRuntimeCapabilities | null
        integration?: {
          pluginId: string
          serviceSettings: Readonly<ExecutionSurfaceRuntimeRecord> | null
          userSettings: Readonly<ExecutionSurfaceRuntimeRecord> | null
          storage: {
            serviceDataDir: string
            userDataDir?: string
          }
        } | null
      }
    } & TBootstrapInput,
  ) => Promise<TBootstrapResult> | TBootstrapResult
}

export function defineExecutionSurface<
  TRunnerConfig extends ExecutionSurfaceRuntimeRecord | null =
    ExecutionSurfaceRuntimeRecord | null,
  TBootstrapInput extends ExecutionSurfaceRuntimeRecord =
    ExecutionSurfaceRuntimeRecord,
  TBootstrapResult extends ExecutionSurfaceRuntimeRecord =
    ExecutionSurfaceRuntimeRecord,
>(
  input: ExecutionSurfaceDefinition<
    TRunnerConfig,
    TBootstrapInput,
    TBootstrapResult
  >,
): ExecutionSurfaceDefinition<
  TRunnerConfig,
  TBootstrapInput,
  TBootstrapResult
> {
  return input
}

function decodeToolExecutionJsonSchema(
  value: ExecutionSurfaceRuntimeValue,
): ToolExecutionJsonSchema | undefined {
  const decoded = decodeUnknownRecordOption(value)
  return Option.isSome(decoded) ? decoded.value : undefined
}

export function getExecutionSurfaceToolInputJsonSchema(
  tool: ProcessorToolDefinition,
): ToolExecutionJsonSchema | undefined {
  return decodeToolExecutionJsonSchema(tool.inputSchema?.jsonSchema)
}

export function getExecutionSurfaceToolOutputJsonSchema(
  tool: ProcessorToolDefinition,
): ToolExecutionJsonSchema | undefined {
  return decodeToolExecutionJsonSchema(tool.outputSchema?.jsonSchema)
}

export function resolveToolExecutionSchemaQuality(
  schema: ExecutionSurfaceRuntimeValue,
): ToolExecutionSchemaQuality {
  return decodeToolExecutionJsonSchema(schema) ? "declared" : "opaque"
}

export function isExecutionSurfaceDefinition(
  value: ExecutionSurfaceRuntimeValue,
): value is ExecutionSurfaceDefinition {
  if (!Predicate.isObject(value)) return false
  // SAFETY: Predicate.isObject establishes the execution-surface definition
  // candidate record before its owned members are checked.
  const candidate = value as ExecutionSurfaceRuntimeRecord
  return (
    Predicate.isString(candidate.id) &&
    Predicate.isFunction(candidate.bootstrap)
  )
}

function nonEmptyString(
  ...values: ExecutionSurfaceRuntimeValue[]
): string | null {
  for (const value of values) {
    if (Predicate.isString(value) && value.trim()) return value.trim()
  }
  return null
}

function sanitizeProgrammaticToolPathSegment(
  value: ExecutionSurfaceRuntimeValue,
  fallback = "tool",
): string {
  const source = nonEmptyString(value) ?? fallback
  const normalized = source.replace(/[^a-zA-Z0-9_]/g, "_") || fallback
  return /^[0-9]/.test(normalized) ||
    normalized === "__proto__" ||
    normalized === "prototype" ||
    normalized === "constructor" ||
    normalized === "then"
    ? `_${normalized}`
    : normalized
}

function programmaticCatalogToolName(
  entry: ExecutionSurfaceToolInventoryEntry,
  index: number,
): string {
  return (
    nonEmptyString(
      entry.tool.name,
      entry.descriptor.name,
      entry.descriptor.toolName,
      entry.descriptor.displayName,
    ) ?? `tool_${index + 1}`
  )
}

function programmaticCatalogToolDescription(
  entry: ExecutionSurfaceToolInventoryEntry,
): string {
  return (
    nonEmptyString(entry.tool.description, entry.descriptor.description) ?? ""
  )
}

function nextUniqueProgrammaticToolPath(
  basePath: string,
  usedPaths: Set<string>,
): string {
  if (!usedPaths.has(basePath)) {
    usedPaths.add(basePath)
    return basePath
  }

  let index = 2
  while (usedPaths.has(`${basePath}_${index}`)) {
    index += 1
  }
  const uniquePath = `${basePath}_${index}`
  usedPaths.add(uniquePath)
  return uniquePath
}

export function buildToolExecutionCatalog(
  rawToolInventory: ExecutionSurfaceToolInventoryEntry[],
): ToolExecutionCatalogEntry[] {
  const usedPaths = new Set<string>()

  return rawToolInventory
    .filter(
      (entry) =>
        (entry.descriptor.enabled ?? true) && (entry.policyEnabled ?? true),
    )
    .map((entry, index) => {
      const name = programmaticCatalogToolName(entry, index)
      const tool = {
        ...entry.tool,
        name,
        description: programmaticCatalogToolDescription(entry),
      }
      const sourcePrefix =
        entry.descriptor.source === "service"
          ? [
              "service",
              sanitizeProgrammaticToolPathSegment(
                entry.descriptor.serviceId || "service",
              ),
            ]
          : entry.descriptor.source === "tool"
            ? [
                "tool",
                sanitizeProgrammaticToolPathSegment(
                  entry.descriptor.toolPackageId || "tool",
                ),
              ]
            : entry.descriptor.source === "mcp"
              ? [
                  "mcp",
                  sanitizeProgrammaticToolPathSegment(
                    entry.descriptor.serviceId ||
                      entry.descriptor.pluginId ||
                      "mcp",
                  ),
                ]
              : ["processor"]
      const basePath = [
        "tools",
        ...sourcePrefix,
        sanitizeProgrammaticToolPathSegment(name),
      ].join(".")

      const path = nextUniqueProgrammaticToolPath(basePath, usedPaths)

      return {
        ...(entry.program ? { program: entry.program } : {}),
        path,
        tool,
        descriptor: {
          ...entry.descriptor,
          name: path,
          toolName: entry.descriptor.toolName || name,
        },
      }
    })
}

function valueToTypeScriptLiteral(value: ExecutionSurfaceRuntimeValue): string {
  if (
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value) ||
    value === null
  ) {
    return JSON.stringify(value)
  }

  return "unknown"
}

function uniqueTypes(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)))
}

function indent(level: number): string {
  return "  ".repeat(Math.max(0, level))
}

function indentMultilineType(value: string, prefix: string): string {
  const lines = value.split("\n")
  if (lines.length <= 1) {
    return value
  }
  return [lines[0], ...lines.slice(1).map((line) => `${prefix}${line}`)].join(
    "\n",
  )
}

function formatTypeScriptPropertyName(value: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value)
    ? value
    : JSON.stringify(value)
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").replaceAll("*/", "* /").trim()
}

function objectSchemaToTypeScript(
  record: ExecutionSurfaceRuntimeRecord,
  indentLevel: number,
): string {
  const properties = decodeToolExecutionJsonSchema(record.properties) ?? {}
  const propertyEntries = Object.entries(properties)

  if (propertyEntries.length === 0) {
    if (Predicate.isObject(record.additionalProperties)) {
      return `Record<string, ${toolExecutionJsonSchemaToTypeScript(
        record.additionalProperties,
        indentLevel,
      )}>`
    }
    if (record.additionalProperties === true) {
      return "Record<string, unknown>"
    }
    return record.additionalProperties === false
      ? "Record<string, never>"
      : "{}"
  }

  const required = new Set(
    Array.isArray(record.required)
      ? record.required.filter(Predicate.isString)
      : [],
  )
  const nextIndent = indent(indentLevel + 1)
  const lines = propertyEntries.flatMap(([key, value]) => {
    const valueRecord = decodeToolExecutionJsonSchema(value)
    const description = Predicate.isString(valueRecord?.description)
      ? collapseWhitespace(valueRecord.description)
      : ""
    const optional = required.has(key) ? "" : "?"
    const propertyType = indentMultilineType(
      toolExecutionJsonSchemaToTypeScript(value, indentLevel + 1),
      nextIndent,
    )
    const propertyLine = `${nextIndent}${formatTypeScriptPropertyName(
      key,
    )}${optional}: ${propertyType};`
    return description
      ? [`${nextIndent}/** ${description} */`, propertyLine]
      : [propertyLine]
  })

  return ["{", ...lines, `${indent(indentLevel)}}`].join("\n")
}

export function toolExecutionJsonSchemaToTypeScript(
  schema: ExecutionSurfaceRuntimeValue,
  indentLevel = 0,
): string {
  const record = decodeToolExecutionJsonSchema(schema)
  if (!record) return "unknown"
  const type = record.type

  const impossible = decodeToolExecutionJsonSchema(record.not)
  if (impossible && !Object.keys(impossible).length) return "never"

  if (Object.hasOwn(record, "const")) {
    return valueToTypeScriptLiteral(record.const)
  }
  if (Array.isArray(record.enum) && record.enum.length > 0) {
    return record.enum.map(valueToTypeScriptLiteral).join(" | ")
  }
  if (Array.isArray(record.allOf) && record.allOf.length > 0) {
    return uniqueTypes(
      record.allOf.map((entry) => toolExecutionJsonSchemaToTypeScript(entry)),
    ).join(" & ")
  }
  if (Array.isArray(record.anyOf) && record.anyOf.length > 0) {
    return uniqueTypes(
      record.anyOf.map((entry) => toolExecutionJsonSchemaToTypeScript(entry)),
    ).join(" | ")
  }
  if (Array.isArray(record.oneOf) && record.oneOf.length > 0) {
    return uniqueTypes(
      record.oneOf.map((entry) => toolExecutionJsonSchemaToTypeScript(entry)),
    ).join(" | ")
  }

  if (Array.isArray(type) && type.length > 0) {
    return uniqueTypes(
      type.filter(Predicate.isString).map((value) =>
        toolExecutionJsonSchemaToTypeScript(
          {
            ...record,
            type: value,
          },
          indentLevel,
        ),
      ),
    ).join(" | ")
  }

  if (type === "string") return "string"
  if (type === "number" || type === "integer") return "number"
  if (type === "boolean") return "boolean"
  if (type === "null") return "null"
  if (type === "array") {
    if (Array.isArray(record.prefixItems)) {
      const items = record.prefixItems.map((entry) =>
        toolExecutionJsonSchemaToTypeScript(entry, indentLevel),
      )
      if (
        record.items !== false &&
        !(
          typeof record.maxItems === "number" && record.maxItems <= items.length
        )
      )
        items.push(
          "...Array<" +
            toolExecutionJsonSchemaToTypeScript(record.items, indentLevel) +
            ">",
        )
      return "[" + items.join(", ") + "]"
    }
    return `Array<${toolExecutionJsonSchemaToTypeScript(
      record.items,
      indentLevel,
    )}>`
  }
  if (type === "object" || record.properties) {
    return objectSchemaToTypeScript(record, indentLevel)
  }

  return "unknown"
}

function renderToolInvocationResultTypeAlias(): string {
  return [
    "type OuterToolResult<TData> =",
    "  | { ok: true; data: TData }",
    "  | {",
    "      ok: false;",
    "      error: {",
    "        code: string;",
    "        message: string;",
    "        status?: string;",
    "        details?: Record<string, unknown>;",
    "        retryable?: boolean;",
    "      };",
    "    };",
  ].join("\n")
}

function getToolParameterSchema(
  tool: ProcessorToolDefinition,
): ExecutionSurfaceRuntimeValue {
  return (
    getExecutionSurfaceToolInputJsonSchema(tool) ??
    ToolExecutionOpaqueJsonSchema
  )
}

function getToolOutputSchema(
  tool: ProcessorToolDefinition,
): ExecutionSurfaceRuntimeValue {
  return (
    getExecutionSurfaceToolOutputJsonSchema(tool) ??
    ToolExecutionOpaqueJsonSchema
  )
}

function getToolParameterSchemaQuality(
  tool: ProcessorToolDefinition,
): ToolExecutionSchemaQuality {
  return resolveToolExecutionSchemaQuality(
    getExecutionSurfaceToolInputJsonSchema(tool),
  )
}

function getToolOutputSchemaQuality(
  tool: ProcessorToolDefinition,
): ToolExecutionSchemaQuality {
  return resolveToolExecutionSchemaQuality(
    getExecutionSurfaceToolOutputJsonSchema(tool),
  )
}

function toolCatalogSourceIds(entry: ToolExecutionCatalogEntry) {
  return {
    source: entry.descriptor.source,
    ...optionalProperties(Boolean(entry.descriptor.pluginId), {
      pluginId: entry.descriptor.pluginId,
    }),
    ...optionalProperties(Boolean(entry.descriptor.serviceId), {
      serviceId: entry.descriptor.serviceId,
    }),
    ...optionalProperties(Boolean(entry.descriptor.toolPackageId), {
      toolPackageId: entry.descriptor.toolPackageId,
    }),
    ...optionalProperties(Boolean(entry.descriptor.toolPackageDisplayName), {
      toolPackageDisplayName: entry.descriptor.toolPackageDisplayName,
    }),
    ...optionalProperties(Boolean(entry.descriptor.toolName), {
      toolName: entry.descriptor.toolName,
    }),
  }
}

function toolNamespace(path: string): string {
  return path.split(".").slice(0, -1).join(".")
}

function normalizeApprovalHints(
  entry: ToolExecutionCatalogEntry,
): ToolExecutionJsonSchema[] {
  return Array.isArray(entry.tool.accessHints)
    ? entry.tool.accessHints.map((hint) => ({ ...hint }))
    : []
}

export function renderToolExecutionDeclaration(
  entry: ToolExecutionCatalogEntry,
): string {
  const segments = entry.path.split(".")
  const root = segments[0] === "tools" ? segments.slice(1) : segments
  const inputType = toolExecutionJsonSchemaToTypeScript(
    getToolParameterSchema(entry.tool),
  )
  const outputType = toolExecutionJsonSchemaToTypeScript(
    getToolOutputSchema(entry.tool),
  )
  const lines = [
    renderToolInvocationResultTypeAlias(),
    "declare const tools: {",
  ]

  root.forEach((segment, index) => {
    const isLast = index === root.length - 1
    const currentIndent = indent(index + 1)
    if (isLast) {
      lines.push(
        `${currentIndent}${formatTypeScriptPropertyName(
          segment,
        )}(input: ${indentMultilineType(
          inputType,
          currentIndent,
        )}): Promise<OuterToolResult<${indentMultilineType(
          outputType,
          currentIndent,
        )}>>;`,
      )
    } else {
      lines.push(`${currentIndent}${formatTypeScriptPropertyName(segment)}: {`)
    }
  })

  for (let index = root.length - 2; index >= 0; index -= 1) {
    lines.push(`${indent(index + 1)}};`)
  }
  lines.push("};")
  return lines.join("\n")
}

export function buildToolExecutionDescriptor(
  entry: ToolExecutionCatalogEntry,
): ToolExecutionDescriptor {
  const inputSchema = getToolParameterSchema(entry.tool)
  const outputSchema = getToolOutputSchema(entry.tool)
  const descriptor = {
    path: entry.path,
    callablePath: entry.path,
    name: entry.tool.name || entry.descriptor.toolName || entry.path,
    displayName:
      entry.descriptor.displayName ||
      entry.tool.displayName ||
      entry.tool.name ||
      entry.path,
    description: entry.tool.description || "",
    namespace: toolNamespace(entry.path),
    ...toolCatalogSourceIds(entry),
    ...(entry.descriptor.callableAddress
      ? { callableAddress: entry.descriptor.callableAddress }
      : {}),
    inputSchema,
    outputSchema,
    inputSchemaQuality: getToolParameterSchemaQuality(entry.tool),
    outputSchemaQuality: getToolOutputSchemaQuality(entry.tool),
    inputTypeScript: toolExecutionJsonSchemaToTypeScript(inputSchema),
    outputTypeScript: toolExecutionJsonSchemaToTypeScript(outputSchema),
    typeScriptDefinitions: renderToolExecutionDeclaration(entry),
    examples: [
      `const result = await ${entry.path}({ /* args */ })`,
      `if (!result.ok) throw new Error(result.error.message)`,
    ],
    effects: entry.tool.effects || "unknown",
    approvalHints: normalizeApprovalHints(entry),
    listed: entry.descriptor.exposure !== "search",
  }
  const decoded = Schema.decodeUnknownResult(ToolExecutionDescriptor)(
    descriptor,
  )
  if (Result.isFailure(decoded)) {
    throw new Error(
      `Malformed Tool Execution descriptor: ${String(decoded.failure)}`,
    )
  }
  return decoded.success
}

export function buildToolExecutionDescriptors(
  rawToolInventory: ExecutionSurfaceToolInventoryEntry[],
): ToolExecutionDescriptor[] {
  return buildToolExecutionCatalog(rawToolInventory).map((entry) =>
    buildToolExecutionDescriptor(entry),
  )
}

export const ToolExecutionCatalogError = Schema.Struct({
  code: NonEmptyTrimmedString,
  message: Schema.String,
  details: Schema.optional(UnknownRecord),
})
export type ToolExecutionCatalogError = Schema.Schema.Type<
  typeof ToolExecutionCatalogError
>

export const ToolExecutionCatalogSearchInput = Schema.Struct({
  query: Schema.optional(Schema.String),
  namespace: Schema.optional(Schema.String),
  limit: Schema.optional(NonNegativeNumber),
  offset: Schema.optional(NonNegativeNumber),
  cursor: Schema.optional(Schema.String),
})
export type ToolExecutionCatalogSearchInput = Schema.Schema.Type<
  typeof ToolExecutionCatalogSearchInput
>

export const ToolExecutionCatalogSearchResult = Schema.Struct({
  ...ToolExecutionDescriptor.fields,
  score: NonNegativeNumber,
})
export type ToolExecutionCatalogSearchResult = Schema.Schema.Type<
  typeof ToolExecutionCatalogSearchResult
>

export const ToolExecutionCatalogPage = Schema.Struct({
  items: Schema.Array(ToolExecutionCatalogSearchResult),
  total: NonNegativeNumber,
  nextOffset: Schema.NullOr(NonNegativeNumber),
  hasMore: Schema.Boolean,
  catalogFingerprint: NonEmptyTrimmedString,
  nextCursor: Schema.NullOr(NonEmptyTrimmedString),
})
export type ToolExecutionCatalogPage = Schema.Schema.Type<
  typeof ToolExecutionCatalogPage
>

export const ToolExecutionCatalogSource = Schema.Struct({
  source: ToolExecutionSource,
  namespace: Schema.String,
  pluginId: Schema.optional(NonEmptyTrimmedString),
  serviceId: Schema.optional(NonEmptyTrimmedString),
  toolPackageId: Schema.optional(NonEmptyTrimmedString),
  toolPackageDisplayName: Schema.optional(NonEmptyTrimmedString),
  toolName: Schema.optional(NonEmptyTrimmedString),
})
export type ToolExecutionCatalogSource = Schema.Schema.Type<
  typeof ToolExecutionCatalogSource
>

export const ToolExecutionCatalogSourcePage = Schema.Struct({
  items: Schema.Array(ToolExecutionCatalogSource),
  total: NonNegativeNumber,
  nextOffset: Schema.NullOr(NonNegativeNumber),
  hasMore: Schema.Boolean,
  catalogFingerprint: NonEmptyTrimmedString,
  nextCursor: Schema.NullOr(NonEmptyTrimmedString),
})
export type ToolExecutionCatalogSourcePage = Schema.Schema.Type<
  typeof ToolExecutionCatalogSourcePage
>

export const ToolExecutionCatalogNamespace = Schema.Struct({
  path: NonEmptyTrimmedString,
  callablePath: NonEmptyTrimmedString,
  depth: NonNegativeNumber,
  childNames: Schema.Array(NonEmptyTrimmedString),
  callableCount: NonNegativeNumber,
})
export type ToolExecutionCatalogNamespace = Schema.Schema.Type<
  typeof ToolExecutionCatalogNamespace
>

export const ToolExecutionCatalogNamespacePage = Schema.Struct({
  items: Schema.Array(ToolExecutionCatalogNamespace),
  total: NonNegativeNumber,
  nextOffset: Schema.NullOr(NonNegativeNumber),
  hasMore: Schema.Boolean,
  catalogFingerprint: NonEmptyTrimmedString,
  nextCursor: Schema.NullOr(NonEmptyTrimmedString),
})
export type ToolExecutionCatalogNamespacePage = Schema.Schema.Type<
  typeof ToolExecutionCatalogNamespacePage
>

export interface ToolExecutionCatalogServiceApi {
  readonly list: () => Effect.Effect<ToolExecutionDescriptor[]>
  readonly search: (
    input?: ToolExecutionCatalogSearchInput,
  ) => Effect.Effect<ToolExecutionCatalogPage, ToolExecutionCatalogError>
  readonly describeTool: (input: {
    path: string
  }) => Effect.Effect<ToolExecutionDescriptor, ToolExecutionCatalogError>
  readonly listSources: (
    input?: ToolExecutionCatalogSearchInput,
  ) => Effect.Effect<ToolExecutionCatalogSourcePage, ToolExecutionCatalogError>
  readonly listNamespaces: (
    input?: ToolExecutionCatalogSearchInput,
  ) => Effect.Effect<
    ToolExecutionCatalogNamespacePage,
    ToolExecutionCatalogError
  >
}

export class ToolExecutionCatalogService extends EffectContext.Service<
  ToolExecutionCatalogService,
  ToolExecutionCatalogServiceApi
>()("@outer/ToolExecutionCatalogService") {}

function toolExecutionCatalogError(input: {
  code: string
  message: string
  details?: ExecutionSurfaceRuntimeRecord
}): ToolExecutionCatalogError {
  return {
    code: input.code,
    message: input.message,
    ...optionalProperties(Boolean(input.details), { details: input.details }),
  }
}

function resolveCatalogPage(input?: ToolExecutionCatalogSearchInput) {
  const hasFilter = Boolean(input?.query?.trim() || input?.namespace?.trim())
  const limit =
    Predicate.isNumber(input?.limit) && Number.isFinite(input.limit)
      ? Math.max(1, Math.min(200, Math.trunc(input.limit)))
      : hasFilter
        ? 200
        : 20
  const offset =
    Predicate.isNumber(input?.offset) && Number.isFinite(input.offset)
      ? Math.max(0, Math.trunc(input.offset))
      : 0
  return { limit, offset }
}

function paginateCatalogValues<T>(input: {
  values: T[]
  limit: number
  offset: number
}) {
  const items = input.values.slice(input.offset, input.offset + input.limit)
  const nextOffset =
    input.offset + items.length < input.values.length
      ? input.offset + items.length
      : null
  return {
    items,
    total: input.values.length,
    nextOffset,
    hasMore: nextOffset !== null,
  }
}

const CatalogCursorSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TOOL_EXECUTION_CATALOG_CURSOR_SCHEMA_VERSION),
  kind: Schema.Literals(["search", "sources", "namespaces"]),
  catalogFingerprint: Schema.String,
  query: Schema.String,
  namespace: Schema.String,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
type CatalogCursor = typeof CatalogCursorSchema.Type
type CatalogCursorKind = CatalogCursor["kind"]
const decodeCatalogCursorOption =
  Schema.decodeUnknownOption(CatalogCursorSchema)

function catalogFingerprint(descriptors: ToolExecutionDescriptor[]): string {
  const canonical = descriptors
    .map((descriptor) => [
      descriptor.path,
      descriptor.source,
      descriptor.pluginId ?? "",
      descriptor.serviceId ?? "",
      descriptor.toolPackageId ?? "",
      descriptor.toolName ?? "",
      JSON.stringify(descriptor.inputSchema),
      JSON.stringify(descriptor.outputSchema),
    ])
    .sort(([left], [right]) => String(left).localeCompare(String(right)))
    .map((entry) => entry.join("\u0000"))
    .join("\u0001")
  let left = 0x811c9dc5
  let right = 0x9e3779b9
  for (let index = 0; index < canonical.length; index += 1) {
    const code = canonical.charCodeAt(index)
    left = Math.imul(left ^ code, 0x01000193) >>> 0
    right = Math.imul(right ^ code, 0x85ebca6b) >>> 0
  }
  return `catalog.v1:${left.toString(16).padStart(8, "0")}${right
    .toString(16)
    .padStart(8, "0")}:${descriptors.length}`
}

function encodeCatalogCursor(cursor: CatalogCursor): string {
  return `catalog-cursor.v1:${encodeURIComponent(JSON.stringify(cursor))}`
}

function decodeCatalogCursor(value: string): CatalogCursor | undefined {
  if (!value.startsWith("catalog-cursor.v1:")) return undefined
  try {
    const parsed: ExecutionSurfaceRuntimeValue = JSON.parse(
      decodeURIComponent(value.slice("catalog-cursor.v1:".length)),
    )
    return Option.getOrUndefined(decodeCatalogCursorOption(parsed))
  } catch {
    return undefined
  }
}

function singularCatalogToken(value: string): string {
  if (value.length > 4 && value.endsWith("ies")) return `${value.slice(0, -3)}y`
  if (
    value.length > 4 &&
    value.endsWith("es") &&
    /(ches|shes|sses|xes|zes)$/u.test(value)
  ) {
    return value.slice(0, -2)
  }
  if (value.length > 3 && value.endsWith("s") && !value.endsWith("ss")) {
    return value.slice(0, -1)
  }
  return value
}

function tokenizeCatalogQuery(value: string): string[] {
  const separated = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
  return [
    ...new Set(
      separated
        .split(/[^a-z0-9]+/u)
        .map((part) => singularCatalogToken(part.trim()))
        .filter(Boolean),
    ),
  ]
}

function normalizedCatalogPath(value: string): string {
  return tokenizeCatalogQuery(value).join(".")
}

function compactCatalogPath(value: string): string {
  return tokenizeCatalogQuery(value).join("")
}

function catalogTokenStem(value: string): string {
  if (value.length >= 7 && value.endsWith("ing")) return value.slice(0, -3)
  if (value.length >= 7 && value.endsWith("ed")) return value.slice(0, -2)
  return value
}

const CATALOG_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "tool",
  "with",
])

function stripToolsRootPrefix(value: string): string {
  return value.trim().replace(/^tools\./iu, "")
}

function effectiveCatalogQueryTokens(value: string): string[] {
  const tokens = tokenizeCatalogQuery(stripToolsRootPrefix(value))
  if (tokens.length <= 1) return tokens
  const filtered = tokens.filter((token) => !CATALOG_STOPWORDS.has(token))
  return filtered.length > 0 ? filtered : tokens
}

function catalogTokenMatches(query: string, candidate: string): boolean {
  if (query === candidate) return true
  if (query.length >= 6 && candidate.startsWith(query)) return true
  const queryStem = catalogTokenStem(query)
  if (queryStem.length >= 4 && queryStem === catalogTokenStem(candidate)) {
    return true
  }
  const longest = Math.max(query.length, candidate.length)
  const allowance = longest >= 8 ? 2 : longest >= 4 ? 1 : 0
  return allowance > 0 && levenshteinDistance(query, candidate) <= allowance
}

function tokenFieldMatchScore(
  token: string,
  tokens: ReadonlyArray<string>,
  exactScore: number,
  fuzzyScore: number,
): number {
  if (tokens.includes(token)) return exactScore
  return tokens.some((candidate) => catalogTokenMatches(token, candidate))
    ? fuzzyScore
    : 0
}

type SearchableOperation = Pick<
  ToolExecutionDescriptor,
  | "path"
  | "namespace"
  | "name"
  | "displayName"
  | "description"
  | "pluginId"
  | "serviceId"
  | "toolPackageId"
  | "toolPackageDisplayName"
  | "toolName"
> & { readonly source?: ToolExecutionSource }

function descriptorSourceText(descriptor: SearchableOperation): string {
  return [
    descriptor.source,
    descriptor.pluginId || "",
    descriptor.serviceId || "",
    descriptor.toolPackageId || "",
    descriptor.toolPackageDisplayName || "",
    descriptor.toolName || "",
  ]
    .join("\n")
    .toLowerCase()
}

function descriptorSearchText(descriptor: SearchableOperation): string {
  const names = [
    stripToolsRootPrefix(descriptor.path),
    descriptor.name,
    descriptor.displayName || "",
    stripToolsRootPrefix(descriptor.namespace),
  ].join("\n")
  return [
    names,
    names.toLowerCase(),
    descriptor.description.toLowerCase(),
    descriptorSourceText(descriptor),
  ].join("\n")
}

function scoreToolExecutionDescriptor(
  descriptor: SearchableOperation,
  query: string,
): number {
  const queryTokens = effectiveCatalogQueryTokens(query)
  const trimmedLowerQuery = query.trim().toLowerCase()
  if (queryTokens.length === 0) {
    return trimmedLowerQuery &&
      descriptorSearchText(descriptor).toLowerCase().includes(trimmedLowerQuery)
      ? 1
      : 0
  }

  const pathTokens = tokenizeCatalogQuery(stripToolsRootPrefix(descriptor.path))
  const nameTokens = tokenizeCatalogQuery(descriptor.name)
  const descriptionTokens = tokenizeCatalogQuery(descriptor.description)
  const sourceTokens = tokenizeCatalogQuery(descriptorSourceText(descriptor))
  const candidateTokens = tokenizeCatalogQuery(descriptorSearchText(descriptor))

  let matchedCount = 0
  let exactTokenCount = 0
  let fieldScoreSum = 0

  for (const token of queryTokens) {
    if (
      !candidateTokens.some((candidate) =>
        catalogTokenMatches(token, candidate),
      )
    ) {
      continue
    }
    matchedCount += 1
    if (candidateTokens.includes(token)) {
      exactTokenCount += 1
    }
    fieldScoreSum +=
      tokenFieldMatchScore(token, pathTokens, 1_000, 300) +
      tokenFieldMatchScore(token, nameTokens, 800, 240) +
      tokenFieldMatchScore(token, descriptionTokens, 400, 120) +
      tokenFieldMatchScore(token, sourceTokens, 300, 90)
  }

  if (matchedCount === 0) return 0

  const totalTokens = queryTokens.length
  const allMatched = matchedCount === totalTokens
  const rawNormalizedQuery = normalizedCatalogPath(stripToolsRootPrefix(query))
  const path = pathTokens.join(".")
  const name = nameTokens.join(".")
  const description = descriptionTokens.join(".")
  const sourceText = sourceTokens.join(".")
  const precisionBonus = Math.round(
    (200 * matchedCount) /
      Math.max(1, nameTokens.length + Math.min(20, descriptionTokens.length)),
  )

  let score =
    matchedCount * 10_000 +
    (allMatched ? 100_000 : 0) +
    Math.round((exactTokenCount * 2_000) / totalTokens) +
    Math.round(fieldScoreSum / totalTokens) +
    precisionBonus

  if (allMatched) {
    if (descriptor.path.toLowerCase() === trimmedLowerQuery) {
      score += 200_000
    }
    if (
      trimmedLowerQuery &&
      descriptor.path.toLowerCase().endsWith(`.${trimmedLowerQuery}`)
    ) {
      score += 20_000
    }
    if (rawNormalizedQuery) {
      if (path === rawNormalizedQuery) score += 150_000
      if (name === rawNormalizedQuery) score += 120_000
      if (compactCatalogPath(descriptor.path) === compactCatalogPath(query)) {
        score += 80_000
      }
      if (path.includes(rawNormalizedQuery)) score += 4_000
      if (name.includes(rawNormalizedQuery)) score += 3_500
      if (description.includes(rawNormalizedQuery)) score += 2_000
      if (sourceText.includes(rawNormalizedQuery)) score += 1_500
    }
  }

  return score
}

function descriptorMatchesCatalogSearch(input: {
  descriptor: SearchableOperation
  query: string
  namespace: string
}): boolean {
  if (input.namespace) {
    const lowerPath = input.descriptor.path.toLowerCase()
    const matchesNamespace = input.namespace.endsWith(".")
      ? lowerPath.startsWith(input.namespace)
      : lowerPath === input.namespace ||
        lowerPath.startsWith(`${input.namespace}.`)
    if (!matchesNamespace) return false
  }
  if (!input.query) return true
  return scoreToolExecutionDescriptor(input.descriptor, input.query) > 0
}

export function programMatchScore(
  path: string,
  description: string,
  query: string,
) {
  const dot = path.lastIndexOf(".")
  const descriptor: SearchableOperation = {
    path,
    description,
    name: path.slice(dot + 1),
    namespace: path.slice(0, dot),
  }
  const lower = query.toLowerCase()
  if (!tokenizeCatalogQuery(query).length)
    return (path + "\n" + description).toLowerCase().includes(lower)
      ? 1
      : undefined
  const score = scoreToolExecutionDescriptor(descriptor, query)
  return score > 0 ? score : undefined
}

function levenshteinDistance(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  const current = Array.from({ length: b.length + 1 }, () => 0)

  for (let i = 1; i <= a.length; i += 1) {
    current[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(
        current[j - 1]! + 1,
        previous[j]! + 1,
        previous[j - 1]! + cost,
      )
    }
    for (let j = 0; j < previous.length; j += 1) {
      previous[j] = current[j]!
    }
  }

  return previous[b.length] ?? Math.max(a.length, b.length)
}

function nearestToolExecutionPaths(
  descriptors: ToolExecutionDescriptor[],
  path: string,
): string[] {
  const normalizedPath = path.toLowerCase()
  const namespace = toolNamespace(normalizedPath)
  return descriptors
    .map((descriptor) => {
      const descriptorPath = descriptor.path.toLowerCase()
      const descriptorNamespace = toolNamespace(descriptorPath)
      const namespaceBonus =
        namespace && descriptorNamespace.includes(namespace) ? -20 : 0
      const substringBonus =
        descriptorPath.includes(normalizedPath) ||
        normalizedPath.includes(descriptorPath)
          ? -30
          : 0
      return {
        path: descriptor.path,
        distance:
          levenshteinDistance(normalizedPath, descriptorPath) +
          namespaceBonus +
          substringBonus,
      }
    })
    .sort((a, b) => a.distance - b.distance || a.path.localeCompare(b.path))
    .slice(0, 5)
    .map((entry) => entry.path)
}

function catalogSourceFromDescriptor(
  descriptor: ToolExecutionDescriptor,
): ToolExecutionCatalogSource {
  return {
    source: descriptor.source,
    namespace: descriptor.namespace,
    ...optionalProperties(Boolean(descriptor.pluginId), {
      pluginId: descriptor.pluginId,
    }),
    ...optionalProperties(Boolean(descriptor.serviceId), {
      serviceId: descriptor.serviceId,
    }),
    ...optionalProperties(Boolean(descriptor.toolPackageId), {
      toolPackageId: descriptor.toolPackageId,
    }),
    ...optionalProperties(Boolean(descriptor.toolPackageDisplayName), {
      toolPackageDisplayName: descriptor.toolPackageDisplayName,
    }),
    ...optionalProperties(Boolean(descriptor.toolName), {
      toolName: descriptor.toolName,
    }),
  }
}

function catalogSourceSearchText(source: ToolExecutionCatalogSource): string {
  return [
    source.source,
    source.namespace,
    source.pluginId || "",
    source.serviceId || "",
    source.toolPackageId || "",
    source.toolPackageDisplayName || "",
    source.toolName || "",
  ]
    .join("\n")
    .toLowerCase()
}

function callablePathFromSegments(segments: ReadonlyArray<string>): string {
  return segments.reduce(
    (path, segment, index) =>
      index === 0
        ? segment
        : /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(segment)
          ? `${path}.${segment}`
          : `${path}[${JSON.stringify(segment)}]`,
    "",
  )
}

function catalogNamespaces(
  descriptors: ReadonlyArray<ToolExecutionDescriptor>,
): ToolExecutionCatalogNamespace[] {
  const children = new Map<string, Set<string>>()
  const callableCounts = new Map<string, number>()
  for (const descriptor of descriptors) {
    const segments = descriptor.path.split(".")
    for (let depth = 1; depth < segments.length; depth += 1) {
      const path = segments.slice(0, depth).join(".")
      const child = segments[depth]
      if (child) {
        const entries = children.get(path) ?? new Set<string>()
        entries.add(child)
        children.set(path, entries)
      }
      callableCounts.set(path, (callableCounts.get(path) ?? 0) + 1)
    }
  }
  return [...children.keys()]
    .map((path) => ({
      path,
      callablePath: callablePathFromSegments(path.split(".")),
      depth: path.split(".").length - 1,
      childNames: [...(children.get(path) ?? [])].sort(),
      callableCount: callableCounts.get(path) ?? 0,
    }))
    .sort((left, right) => left.path.localeCompare(right.path))
}

export function toolExecutionCatalogLayer(
  inventory:
    | (() => ExecutionSurfaceToolInventoryEntry[])
    | { readonly descriptors: ToolExecutionDescriptor[] },
  withdrawn?: ReadonlySet<string>,
) {
  return Layer.sync(ToolExecutionCatalogService, () =>
    makeToolExecutionCatalogService(
      typeof inventory === "function"
        ? {
            rawToolInventory: inventory(),
            withdrawn,
          }
        : inventory,
    ),
  )
}

export function makeToolExecutionCatalogService(
  input:
    | { readonly descriptors: ToolExecutionDescriptor[] }
    | {
        rawToolInventory: ExecutionSurfaceToolInventoryEntry[]
        readonly withdrawn?: ReadonlySet<string>
      },
): ToolExecutionCatalogServiceApi {
  const descriptors =
    "descriptors" in input
      ? input.descriptors
      : input.withdrawn?.size
        ? buildToolExecutionCatalog(input.rawToolInventory)
            .filter(
              ({ descriptor }) =>
                !descriptor.callableAddress ||
                !input.withdrawn?.has(descriptor.callableAddress),
            )
            .map((entry) => buildToolExecutionDescriptor(entry))
        : buildToolExecutionDescriptors(input.rawToolInventory)
  const byPath = new Map(
    descriptors.map((descriptor) => [descriptor.path, descriptor]),
  )
  const fingerprint = catalogFingerprint(descriptors)
  const namespaces = catalogNamespaces(descriptors)

  const resolveCursor = (input: {
    readonly decoded: ToolExecutionCatalogSearchInput
    readonly kind: CatalogCursorKind
  }) =>
    Effect.gen(function* () {
      const requestedQuery = input.decoded.query?.trim().toLowerCase() || ""
      const requestedNamespace =
        input.decoded.namespace?.trim().toLowerCase() || ""
      if (!input.decoded.cursor) {
        return {
          query: requestedQuery,
          namespace: requestedNamespace,
          offset: resolveCatalogPage(input.decoded).offset,
        }
      }
      const cursor = decodeCatalogCursor(input.decoded.cursor)
      if (!cursor || cursor.kind !== input.kind) {
        return yield* Effect.fail(
          toolExecutionCatalogError({
            code: "invalid_tool_execution_catalog_cursor",
            message: "Invalid Tool Execution catalog cursor.",
          }),
        )
      }
      if (cursor.catalogFingerprint !== fingerprint) {
        return yield* Effect.fail(
          toolExecutionCatalogError({
            code: "tool_execution_catalog_snapshot_changed",
            message:
              "The Tool Execution catalog changed; restart discovery without the old cursor.",
            details: {
              cursorFingerprint: cursor.catalogFingerprint,
              catalogFingerprint: fingerprint,
            },
          }),
        )
      }
      if (
        (requestedQuery && requestedQuery !== cursor.query) ||
        (requestedNamespace && requestedNamespace !== cursor.namespace)
      ) {
        return yield* Effect.fail(
          toolExecutionCatalogError({
            code: "tool_execution_catalog_cursor_filter_mismatch",
            message:
              "The Tool Execution catalog cursor cannot be reused with different filters.",
          }),
        )
      }
      return {
        query: cursor.query,
        namespace: cursor.namespace,
        offset: cursor.offset,
      }
    })

  const pageWithCursor = <T>(input: {
    readonly values: T[]
    readonly limit: number
    readonly offset: number
    readonly kind: CatalogCursorKind
    readonly query: string
    readonly namespace: string
  }) => {
    const page = paginateCatalogValues(input)
    return {
      ...page,
      catalogFingerprint: fingerprint,
      nextCursor:
        page.nextOffset === null
          ? null
          : encodeCatalogCursor({
              schemaVersion: TOOL_EXECUTION_CATALOG_CURSOR_SCHEMA_VERSION,
              kind: input.kind,
              catalogFingerprint: fingerprint,
              query: input.query,
              namespace: input.namespace,
              offset: page.nextOffset,
            }),
    }
  }

  return {
    list: () => Effect.succeed([...descriptors]),
    search: (rawInput) =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(
          ToolExecutionCatalogSearchInput,
        )(rawInput ?? {})
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            toolExecutionCatalogError({
              code: "invalid_tool_execution_catalog_search",
              message: "Invalid Tool Execution catalog search input.",
              details: { cause: { redacted: true, type: "schema_error" } },
            }),
          )
        }

        const { query, namespace, offset } = yield* resolveCursor({
          decoded: decoded.success,
          kind: "search",
        })
        const values = descriptors
          .filter((descriptor) =>
            descriptorMatchesCatalogSearch({ descriptor, query, namespace }),
          )
          .map((descriptor) => ({
            ...descriptor,
            score: scoreToolExecutionDescriptor(descriptor, query),
          }))
          .sort(
            (left, right) =>
              right.score - left.score || left.path.localeCompare(right.path),
          )
        const { limit } = resolveCatalogPage(decoded.success)
        return pageWithCursor({
          values,
          limit,
          offset,
          kind: "search",
          query,
          namespace,
        })
      }),
    describeTool: ({ path }) =>
      Effect.gen(function* () {
        const trimmedPath = path.trim()
        const descriptor = byPath.get(trimmedPath)
        if (!descriptor) {
          const suggestions = nearestToolExecutionPaths(
            descriptors,
            trimmedPath,
          )
          return yield* Effect.fail(
            toolExecutionCatalogError({
              code: "tool_execution_not_found",
              message: [
                `Unknown tool path "${trimmedPath}".`,
                suggestions.length > 0
                  ? `Did you mean ${suggestions.map((value) => `"${value}"`).join(", ")}?`
                  : "Use tools.search({ query }) to find callable tool paths.",
              ].join(" "),
              details: {
                path: trimmedPath,
                suggestions,
              },
            }),
          )
        }
        return descriptor
      }),
    listSources: (rawInput) =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(
          ToolExecutionCatalogSearchInput,
        )(rawInput ?? {})
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            toolExecutionCatalogError({
              code: "invalid_tool_execution_catalog_source_search",
              message: "Invalid Tool Execution catalog source search input.",
              details: { cause: { redacted: true, type: "schema_error" } },
            }),
          )
        }

        const { query, namespace, offset } = yield* resolveCursor({
          decoded: decoded.success,
          kind: "sources",
        })
        const values = Array.from(
          new Map(
            descriptors.map((descriptor) => {
              const source = catalogSourceFromDescriptor(descriptor)
              return [
                `${source.source}\u0000${source.namespace}`,
                source,
              ] as const
            }),
          ).values(),
        )
          .filter(
            (source) =>
              (!namespace ||
                source.namespace.toLowerCase().startsWith(namespace)) &&
              (query ? catalogSourceSearchText(source).includes(query) : true),
          )
          .sort((left, right) => left.namespace.localeCompare(right.namespace))

        const { limit } = resolveCatalogPage(decoded.success)
        return pageWithCursor({
          values,
          limit,
          offset,
          kind: "sources",
          query,
          namespace,
        })
      }),
    listNamespaces: (rawInput) =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(
          ToolExecutionCatalogSearchInput,
        )(rawInput ?? {})
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            toolExecutionCatalogError({
              code: "invalid_tool_execution_catalog_namespace_search",
              message: "Invalid Tool Execution namespace search input.",
              details: { cause: { redacted: true, type: "schema_error" } },
            }),
          )
        }
        const { query, namespace, offset } = yield* resolveCursor({
          decoded: decoded.success,
          kind: "namespaces",
        })
        const values = namespaces.filter(
          (entry) =>
            (!namespace || entry.path.toLowerCase().startsWith(namespace)) &&
            (!query ||
              tokenizeCatalogQuery(query).every((token) =>
                tokenizeCatalogQuery(entry.path).some((candidate) =>
                  catalogTokenMatches(token, candidate),
                ),
              )),
        )
        const { limit } = resolveCatalogPage(decoded.success)
        return pageWithCursor({
          values,
          limit,
          offset,
          kind: "namespaces",
          query,
          namespace,
        })
      }),
  }
}
