import { programDirectory } from "#program-search"
import { programToolsSource, webGlobalsSource } from "#program-tools"
import {
  exactResult,
  oversizedResult,
  programValue,
  resultRefusal,
  taskRefusal,
} from "#program-values"
import {
  programDescriptors,
  programOperationIndex,
} from "@outer/services/execution-surface/program-catalog"
import { SpaceToolSearchInputSchema } from "@outer/gate/contracts/space-resources"
import {
  TaskTriggerEventSchema,
  taskTriggerEventKey,
} from "@outer/gate/contracts/task-trigger"
import type { Types } from "effect"
import {
  PROGRAM_ACTIVITY_OPERATION_LIMIT,
  ProgramActivitySchema,
  type ProgramActivity,
} from "@outer/gate/contracts/program-activity"
import {
  ProgramJobInputSchema,
  type RunnerJobResult,
  RunnerJobResultSchema,
  isUnplacedJob,
} from "@outer/services/sandbox/runner"
import {
  capturedLocation,
  ProgramEffects,
  ProgramFailureReport,
  renderProgramFailure,
} from "#program-effects"
import { SpaceProgramRunInputSchema } from "@outer/gate/contracts/space-resources"
import {
  captureProgram,
  buildGuestProgramSource,
  CapturedModules,
  isCompatibleProgramHost,
  isLegacyProgram,
} from "#program-source"
import { workflowPreview, type ProgramToolVisibility } from "#workflow-preview"
import { createHash } from "node:crypto"
import {
  copyToolProgramPlainData,
  normalizeToolProgramFailure,
  observeToolProgramOperation,
  type ProgramReplayInFlightCall,
  type ProgramReplayOutcome,
  type ProgramReplaySnapshot,
  readToolDispatchPrivateFault,
  type ToolProgramBridgeExtension,
  ToolProgramExecutionAccessAddress,
  type ToolProgramExecutionAccessAddress as ToolProgramExecutionAccessAddressData,
  type ToolProgramExecutionOwner,
  type ToolProgramFailureSource,
  ToolProgramHostResolutionCommand,
  type ToolProgramHostResolutionCommand as ToolProgramHostResolutionCommandData,
  type ToolProgramHostResolutionConsumption,
  type ToolProgramLifecycleObserverApi,
  type ToolProgramLifecycleObserverEvent,
  type ToolProgramLifecycleLedgerRecord,
  type ToolProgramOperationKind,
  type ToolProgramOperationRecord,
  ToolProgramOperationScopeSnapshot,
  type ToolProgramPrivateFaultServiceApi,
  ToolProgramPublicDiagnostic,
  type ToolProgramRuntimeLease,
  ToolProgramRuntimeRunnerConfig,
  type ToolProgramRuntimeRunnerConfig as ToolProgramRuntimeRunnerConfigData,
  sanitizeToolProgramPublicMessage,
  transitionToolProgramOperation,
  TOOL_PROGRAM_LIFECYCLE_OBSERVER_SCHEMA_VERSION,
  TOOL_PROGRAM_REFUSAL_PREFIX,
} from "@outer/services/execution-surface"
import {
  buildToolExecutionCatalog,
  type ExecutionSurfaceBootstrapInput,
  type ExecutionSurfaceDefinition,
  makeToolExecutionCatalogService,
  type ToolDispatchHost,
  ToolDispatchSource,
  type ToolDispatchSource as ToolDispatchSourceType,
  type ToolExecutionCatalogEntry,
  type ToolExecutionCatalogError,
  type ToolExecutionCatalogServiceApi,
  ToolExecutionDiagnostic,
  ToolExecutionPermissionManifest,
  type ToolExecutionPermissionManifest as ToolExecutionPermissionManifestData,
  type ToolExecutionTrace,
  ToolExecutionValue,
  ToolProgramActiveToolExecution,
  ToolProgramExecutionError,
  type ToolProgramExecutionError as ToolProgramExecutionErrorData,
  ToolProgramExecutionLookupRequest,
  type ToolProgramExecutionLookupRequest as ToolProgramExecutionLookupRequestData,
  type ToolProgramExecutorServiceApi,
  ToolProgramLifecycleResult,
  type ToolProgramLifecycleResult as ToolProgramLifecycleResultData,
  ToolProgramModelResumeRequest,
  ToolProgramPauseRequest,
  type ToolProgramPauseRequest as ToolProgramPauseRequestData,
  ToolProgramPauseState,
  type ToolProgramPauseState as ToolProgramPauseStateData,
  ToolProgramPermissionManifest,
  type ToolProgramPermissionManifest as ToolProgramPermissionManifestData,
  ToolProgramPollRequest,
  ProgramImageResult,
  ToolProgramResumeResponse,
  ToolProgramRunRequest,
  ToolProgramTerminateRequest,
  ToolProgramTrace,
  type ToolProgramTrace as ToolProgramTraceData,
  TOOL_FILE_REFERENCE_PREFIX,
  TOOL_RESULT_IMAGE_MAX_BYTES,
  TOOL_RESULT_IMAGES_MAX,
  TOOL_RESULT_IMAGES_MAX_TOTAL_BYTES,
} from "@outer/services/execution-surface/runtime"
import { llmRefusalCodeOf } from "@outer/services/model"
import { fittedOuterToolDescription } from "@outer/services/tool"
import { makeInMemoryToolProgramBridgeRegistry } from "@outer/tool-program-runtime/bridge-registry"
import {
  makeTaskValueStore,
  type ToolProgramValueStore,
} from "@outer/tool-program-runtime/task-values"
import { makeInMemoryToolProgramPrivateFaultService } from "@outer/tool-program-runtime/private-fault-service"
import {
  notRecordingProgramReplay,
  openProgramReplay,
  ProgramBindings,
  type ProgramReplay,
  type ProgramReplayStep,
  replayedOutcome,
  replayValue,
  valueOutcome,
} from "@outer/tool-program-runtime/program-replay"
import {
  Deferred,
  Effect,
  Exit,
  Option,
  Predicate,
  Queue,
  Result,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import {
  CRYO_STATUS,
  CryoWasmVm,
  supportsCryoSnapshot,
  type PendingHostCall,
} from "@outermachines/cryo"
import ts from "typescript"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type UnknownRecordData = Schema.Schema.Type<typeof UnknownRecordSchema>
const ToolProgramPlainValueSchema = Schema.Unknown
type ToolProgramPlainValue = Schema.Schema.Type<
  typeof ToolProgramPlainValueSchema
>
const decodeUnknownRecordOption =
  Schema.decodeUnknownOption(UnknownRecordSchema)
const decodeToolJob = Schema.decodeUnknownOption(
  Schema.Struct({
    details: Schema.Struct({
      serverId: Schema.NonEmptyString,
      toolName: Schema.NonEmptyString,
      job: RunnerJobResultSchema,
    }),
  }),
)
const CatalogSearchInput = Schema.UndefinedOr(
  Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    namespace: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Finite),
    offset: Schema.optionalKey(Schema.Finite),
    cursor: Schema.optionalKey(Schema.String),
  }),
)
const CatalogDescribeInput = Schema.UndefinedOr(
  Schema.Struct({ path: Schema.optionalKey(Schema.String) }),
)

const CodeModeProgramExecutionId = NonEmptyTrimmedString
const CodeModeRuntimeDispatchId = NonEmptyTrimmedString
const CodeModeToolExecutionId = NonEmptyTrimmedString
export const CodeModeProgramToolInvocation = Schema.Struct({
  programExecutionId: CodeModeProgramExecutionId,
  runtimeDispatchId: CodeModeRuntimeDispatchId,
  path: NonEmptyTrimmedString,
  args: UnknownRecordSchema,
})
export type CodeModeProgramToolInvocation = Schema.Schema.Type<
  typeof CodeModeProgramToolInvocation
>

const CodeModeProgramToolResult = Schema.Struct({
  toolCallId: CodeModeToolExecutionId,
  source: ToolDispatchSource,
  status: Schema.Literals(["completed", "paused", "error"]),
  result: ToolExecutionValue,
  error: Schema.optional(Schema.String),
  pause: Schema.optional(ToolProgramPauseRequest),
  isError: Schema.optional(Schema.Boolean),
})
type CodeModeProgramToolResult = Schema.Schema.Type<
  typeof CodeModeProgramToolResult
> & {
  readonly privateFault?: unknown
}

const CodeModeControllerMetadata = Schema.Struct({
  codeMode: Schema.Struct({
    executionId: CodeModeProgramExecutionId,
    role: Schema.Literal("controller"),
  }),
})
const ToolProgramRegisteredBridgeInvocation = Schema.Struct({
  path: NonEmptyTrimmedString,
  input: Schema.optional(Schema.Unknown),
})
const ToolProgramInputTextContent = Schema.Struct({
  type: Schema.Literal("input_text"),
  text: Schema.String,
})
const ToolProgramInputImageContent = Schema.Struct({
  type: Schema.Literal("input_image"),
  imageUrl: Schema.String,
  mime: Schema.String,
})
type ToolProgramInputImageContent = Schema.Schema.Type<
  typeof ToolProgramInputImageContent
>
const ToolProgramModelContent = Schema.Union([
  ToolProgramInputTextContent,
  ToolProgramInputImageContent,
])
type ActiveToolExecution = Schema.Schema.Type<
  typeof ToolProgramActiveToolExecution
>

export { renderProgramFailure }

export const CodeModeToolResultDetails = Schema.Struct({
  status: Schema.Literals([
    "pending",
    "running",
    "paused",
    "completed",
    "failed",
    "terminated",
    "lost",
    "expired",
  ]),
  execution_id: CodeModeProgramExecutionId,
  codeMode: Schema.optional(
    Schema.Struct({
      executionId: CodeModeProgramExecutionId,
      role: Schema.Literal("controller"),
    }),
  ),
  waiting_on_tool: Schema.optional(ToolProgramActiveToolExecution),
  waiting_on_tools: Schema.optional(
    Schema.Array(ToolProgramActiveToolExecution),
  ),
  waiting_outside: Schema.optional(Schema.Array(Schema.String)),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String),
  pause: Schema.optional(ToolProgramPauseState),
  logs: Schema.optional(Schema.Array(Schema.String)),
  diagnostics: Schema.optional(Schema.Array(ToolProgramPublicDiagnostic)),
  execution_diagnostics: Schema.optional(Schema.Array(ToolExecutionDiagnostic)),
  error_diagnostic: Schema.optional(ToolProgramPublicDiagnostic),
  effects: Schema.optionalKey(ProgramFailureReport),
  permission_manifest: Schema.optional(ToolProgramPermissionManifest),
  trace: Schema.optional(ToolProgramTrace),
})
export type CodeModeToolResultDetails = Schema.Schema.Type<
  typeof CodeModeToolResultDetails
>

export const CodeModeToolResultOutput = Schema.Struct({
  content: Schema.Array(ToolProgramModelContent),
  details: CodeModeToolResultDetails,
  isError: Schema.optional(Schema.Boolean),
})
export const CodeModeProgramRunInput = SpaceProgramRunInputSchema
export type CodeModeProgramRunInput = Schema.Schema.Type<
  typeof CodeModeProgramRunInput
>
export const CodeModeProgramResumeInput = Schema.Struct({
  execution_id: Schema.String.annotate({
    description: "The execution id returned from program_run.",
  }),
  yield_time_ms: Schema.optionalKey(
    Schema.Finite.annotate({
      description: "Milliseconds to wait for more progress.",
    }),
  ),
  terminate: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Terminate the tracked execution immediately.",
    }),
  ),
  resume_response: Schema.optionalKey(
    ToolProgramResumeResponse.annotate({
      description: "Resume payload for a paused Tool Program execution.",
    }),
  ),
})
export type CodeModeProgramResumeInput = Schema.Schema.Type<
  typeof CodeModeProgramResumeInput
>
const CodeModeExecutionCompletion = Schema.Struct({
  programExecutionId: CodeModeProgramExecutionId,
  parentToolCallId: Schema.optional(CodeModeToolExecutionId),
})

type CatalogEntry = ToolExecutionCatalogEntry

type CodeModeToolDispatchHost = {
  invoke(
    invocation: CodeModeProgramToolInvocation,
    context: ToolDispatchInvocationContext,
  ): Promise<CodeModeProgramToolResult>
  resolvePaused?(
    command: ToolProgramHostResolutionCommandData,
  ): Promise<CodeModeProgramToolResult>
  completeExecution?(
    input: Schema.Schema.Type<typeof CodeModeExecutionCompletion>,
    execution: ToolProgramExecutionState,
  ): Promise<void> | void
}

type ToolDispatchInvocationContext = {
  readonly legacy: boolean
  readonly scopeBound: boolean
  parentToolCallId: string
  signal?: AbortSignal
  onStarted?: (input: { toolCallId: string }) => void
}

type ActiveTimer = {
  timer: ReturnType<typeof setTimeout>
  callId: number
}

type PendingToolProgramCall = {
  readonly callId: number
  readonly settled: Promise<void>
  readonly markSettled: () => void
  isSettled: boolean
}

type PendingCryoSettlement =
  | { readonly callId: number; readonly kind: "resolveUndefined" }
  | {
      readonly callId: number
      readonly kind: "resolveString"
      readonly value: string
    }
  | {
      readonly callId: number
      readonly kind: "resolveJson"
      readonly value: string
    }
  | {
      readonly callId: number
      readonly kind: "reject"
      readonly message: string
    }

type CodeModePausedExecution = {
  state: ToolProgramPauseStateData
  response: Deferred.Deferred<ToolProgramInternalPauseResponse, Error>
  requestedActionDigest: string
  publicTraceRef: string
  expired: boolean
}

type ToolProgramInternalPauseResponse = {
  pauseId: string
  action: "accept" | "decline" | "cancel" | "respond"
  content?: unknown
  dispatchResult?: CodeModeProgramToolResult
}

type ToolProgramExecutionState = {
  promise: Promise<ToolProgramPlainValue>
  cleanup?: Promise<void>
  surfaceId: string
  source: string
  capture?: unknown
  logs: string[]
  diagnostics: Array<ToolProgramTraceData["diagnostics"][number]>
  publicDiagnostics: ToolProgramPublicDiagnostic[]
  modelMedia: ToolProgramInputImageContent[]
  modelMediaBytes: number
  toolExecutions: ToolExecutionTrace[]
  permissionManifest: ToolProgramPermissionManifestData
  result?: ToolProgramPlainValue
  error?: string
  publicError?: ToolProgramPublicDiagnostic
  status:
    | "running"
    | "paused"
    | "completed"
    | "failed"
    | "terminated"
    | "expired"
  terminated: boolean
  currentPause?: CodeModePausedExecution
  pausePermit: Semaphore.Semaphore
  liveLogBytes: number
  pauseQueue: Queue.Queue<ToolProgramPauseStateData>
  startedAt: string
  updatedAt: string
  completedAt?: string
  vm?: CryoWasmVm
  pendingDeferreds: Set<PendingToolProgramCall>
  pendingSettlements: Array<PendingCryoSettlement>
  waitingOutside: Map<string, string>
  activeTimers: Map<number, ActiveTimer>
  activityWaiters: Set<() => void>
  steering: boolean
  steeringWaiters: Set<() => void>
  firstActivity: Promise<void>
  signalFirstActivity: () => void
  nextTimerId: number
  nextRuntimeToolCallIndex: number
  nextOperationIndex: number
  admissionOpen: boolean
  acceptingChildUpdates: boolean
  operationRecords: Map<string, SupervisedToolProgramOperation>
  effects: ProgramEffects
  failurePosition?: ProgramFailureReport["location"]
  syncBridgeFault?: Error
  admittedToolCalls: number
  maxToolCalls: number
  maxLiveExecutions: number
  toolCallPermit: Semaphore.Semaphore
  parentToolCallId: string
  owner?: ToolProgramExecutionOwner
  abortController: AbortController
  activeToolExecutions: Map<string, ActiveToolExecution>
  outputBudget: {
    maxBytes: number
    observedBytes: number
    truncated: boolean
  }
  privateFaultService: ToolProgramPrivateFaultServiceApi
  privateFaultCorrelationIds: Set<string>
  readonly decidedRefusals: Set<string>
  lifecycleObserver?: ToolProgramLifecycleObserverApi
  runtimeLease?: ToolProgramRuntimeLease
  runtimeAbi: string
  manifestFingerprint: string
  nextLifecycleSequence: number
  activeTimeMs: number
  activeStartedAtMs?: number
  activeTimeoutMs: number
  pauseLeaseMs: number
  pauseLeaseExpired: boolean
  replay: ProgramReplay
}

const bridgeOperationNames = new Map([
  ["__outerResources", "tools.resources.list"],
  ["__outerLookup", "places.lookup"],
  ["__outerCommand", "run"],
  ["__outerPreview", "workflows.preview"],
  ["__outerNextTask", "tasks.asCompleted"],
  ["__outerImage", "image"],
  ["__outerToolInPlace", "tools.inPlace"],
  ["read", "read"],
  ["write", "write"],
  ["run", "run"],
  ["llm", "llm"],
])

type SupervisedToolProgramOperation = {
  sdk?: {
    readonly name: string
    readonly placeId?: string
    readonly computerId?: string
    readonly receiptId?: string
    readonly revision?: number
  }

  record: ToolProgramOperationRecord
  abortController: AbortController
}

function jobActivity(
  name: string,
  job: Extract<RunnerJobResult, { receiptId: string }>,
) {
  const { receiptId, computerId, placeId, revision } = job
  return { name, receiptId, computerId, placeId, revision }
}

type ToolProgramExecutionRegistry = Map<string, ToolProgramExecutionState>
type RetainedTerminalExecution = {
  readonly owner: ToolProgramExecutionAccessAddressData
  readonly result: ToolProgramLifecycleResultData
  readonly privateFaultCorrelationIds: ReadonlyArray<string>
  readonly expiresAtMs: number
}

const DEFAULT_INITIAL_YIELD_MS = 15_000
const DEFAULT_EXECUTION_TIMEOUT_MS = 5 * 60_000
const DEFAULT_PAUSE_LEASE_MS = 30 * 60_000
const DEFAULT_MEMORY_LIMIT_BYTES = 128 * 1024 * 1024
const DEFAULT_MAX_STACK_SIZE_BYTES = 1024 * 1024
const DEFAULT_MAX_TOOL_CALLS = 128
const DEFAULT_MAX_CONCURRENT_TOOL_CALLS = 8
const DEFAULT_MAX_LIVE_EXECUTIONS = 32
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024
const DEFAULT_MAX_OUTPUT_TOKENS = 10_000
const APPROXIMATE_BYTES_PER_TOKEN = 4
const DEFAULT_TERMINAL_RETENTION_MS = 24 * 60 * 60_000
export const TOOL_PROGRAM_RUNTIME_ABI = "tool-program-quickjs-v1"
const TOOL_PROGRAM_SOURCE_FILENAME = "outer-tool-program.ts"
const EXECUTION_FILENAME = "outer-tool-program-runtime.js"
const _DEFAULT_HELPER_SEARCH_LIMIT = 20
const MAX_LOG_ARGUMENT_LENGTH = 20_000
const MAX_LOG_LINE_LENGTH = 60_000
const EMBEDDED_DATA_URL_PATTERN = /data:[^,\s"']*;base64,/i
const BASE64_FIELD_NAME_PATTERN =
  /(?:base64|blob|bytes|content|data|dataUrl|image|imageUrl|payload)/i
const BASE64_PAYLOAD_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
const JSON_TEXT_FIELD_NAME_PATTERN = /^(?:content|response|result|text)$/i
const TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE =
  "Tool Program bridge failed. See the controller trace for details."
const UNKNOWN_TOOL_PREFIX = "unknown tool: "
const OUTPUT_TRUNCATION_SUFFIX =
  " [output truncated: reduce the returned value or logs]"

const textEncoder = new TextEncoder()

function publicDiagnostic(input: {
  kind: ToolProgramPublicDiagnostic["kind"]
  code: string
  message: string
  retryable?: boolean
  correlationId?: string
}): ToolProgramPublicDiagnostic {
  return {
    kind: input.kind,
    code: input.code,
    message: input.message,
    retryable: input.retryable ?? false,
    ...(input.correlationId ? { correlationId: input.correlationId } : {}),
  }
}

function toolProgramActiveTimeMs(execution: ToolProgramExecutionState): number {
  return Math.max(
    0,
    Math.trunc(
      execution.activeTimeMs +
        (execution.activeStartedAtMs === undefined
          ? 0
          : Date.now() - execution.activeStartedAtMs),
    ),
  )
}

function suspendToolProgramActiveClock(execution: ToolProgramExecutionState) {
  if (execution.activeStartedAtMs === undefined) return
  execution.activeTimeMs = toolProgramActiveTimeMs(execution)
  execution.activeStartedAtMs = undefined
}

function resumeToolProgramActiveClock(execution: ToolProgramExecutionState) {
  if (execution.steering || execution.activeStartedAtMs !== undefined) return
  execution.activeStartedAtMs = Date.now()
}

function holdActiveClockWhileWaitingOutside(
  execution: ToolProgramExecutionState,
) {
  const waiting = execution.waitingOutside.size
  if (waiting > 0 && waiting >= execution.pendingDeferreds.size) {
    suspendToolProgramActiveClock(execution)
    return
  }
  if (
    execution.status === "running" &&
    !execution.terminated &&
    execution.currentPause === undefined
  )
    resumeToolProgramActiveClock(execution)
}

function waitsOutside(execution: ToolProgramExecutionState, callId: string) {
  return (statement: string | null) => {
    const trimmed = statement?.trim() ?? ""
    if (statement === null || trimmed.length === 0)
      execution.waitingOutside.delete(callId)
    else execution.waitingOutside.set(callId, trimmed)
    holdActiveClockWhileWaitingOutside(execution)
    signalActivity(execution)
  }
}

function toolProgramActiveTimeoutExceeded(
  execution: ToolProgramExecutionState,
): boolean {
  return toolProgramActiveTimeMs(execution) >= execution.activeTimeoutMs
}

function remainingToolProgramActiveTimeMs(
  execution: ToolProgramExecutionState,
): number {
  return Math.max(
    0,
    execution.activeTimeoutMs - toolProgramActiveTimeMs(execution),
  )
}

function remainingBudget(execution: ToolProgramExecutionState) {
  return {
    toolCalls: Math.max(
      0,
      execution.maxToolCalls - execution.admittedToolCalls,
    ),
    activeTimeMs: remainingToolProgramActiveTimeMs(execution),
  }
}

function terminalRetentionExpiresAt(terminalAt: string): string {
  return new Date(
    Date.parse(terminalAt) + DEFAULT_TERMINAL_RETENTION_MS,
  ).toISOString()
}

function toolProgramPublicTraceRef(executionId: string, phase: string): string {
  return `tool-program-trace:${executionId}:${phase}`
}

type ToolProgramLifecycleEmission<
  Event extends ToolProgramLifecycleObserverEvent =
    ToolProgramLifecycleObserverEvent,
> = Event extends ToolProgramLifecycleObserverEvent
  ? Omit<
      Event,
      | "schemaVersion"
      | "eventId"
      | "sequence"
      | "executionId"
      | "owner"
      | "runtimeAbi"
      | "manifestFingerprint"
      | "runtimeLease"
      | "occurredAt"
    > & { readonly occurredAt?: string }
  : never

const decodeProgramCapture = Schema.decodeUnknownOption(
  Schema.Struct({
    entry: Schema.NonEmptyString,
  }),
)

function programOperations(execution: ToolProgramExecutionState) {
  const operations: Array<ProgramActivity["operations"][number]> = []
  let omitted = 0
  for (const { record, sdk } of execution.operationRecords.values()) {
    if (!sdk) continue
    if (operations.length === PROGRAM_ACTIVITY_OPERATION_LIMIT) {
      omitted++
      continue
    }
    operations.push({
      id: record.operationId,
      status: record.lifecycle,
      ...sdk,
    })
  }
  return { operations, omitted }
}

function programActivity(
  executionId: string,
  execution: ToolProgramExecutionState,
  status: ProgramActivity["status"],
) {
  const captured = Option.getOrUndefined(
    decodeProgramCapture(execution.capture),
  )
  const activity: Types.Mutable<ProgramActivity> = {
    schemaVersion: "outer.program-activity.v1",
    executionId,
    status,
    ...programOperations(execution),
  }
  if (captured && captured.entry !== "inline.ts") activity.file = captured.entry
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(ProgramActivitySchema)(activity),
  )
}

async function emitToolProgramLifecycle(
  executionId: string,
  execution: ToolProgramExecutionState,
  event: ToolProgramLifecycleEmission,
): Promise<void> {
  if (
    !execution.lifecycleObserver ||
    !execution.owner ||
    !execution.runtimeLease
  ) {
    return
  }
  const occurredAt = event.occurredAt ?? currentIsoTimestamp()
  const sequence = execution.nextLifecycleSequence++
  const { occurredAt: _occurredAt, ...fields } = event
  if (
    event.kind === "opened" ||
    event.kind === "paused" ||
    event.kind === "terminal"
  ) {
    const status =
      event.kind === "terminal"
        ? event.status
        : event.kind === "opened"
          ? "running"
          : "paused"
    const activity = programActivity(executionId, execution, status)
    if (activity) Object.assign(fields, { activity })
  }
  // SAFETY: ToolProgramLifecycleEmission removes envelope fields from the same event union; this statement restores that complete envelope.
  await Effect.runPromise(
    execution.lifecycleObserver.observe({
      schemaVersion: TOOL_PROGRAM_LIFECYCLE_OBSERVER_SCHEMA_VERSION,
      eventId: `${executionId}:${sequence}:${event.kind}`,
      sequence,
      executionId,
      owner: execution.owner,
      runtimeAbi: execution.runtimeAbi,
      manifestFingerprint: execution.manifestFingerprint,
      runtimeLease: {
        ...execution.runtimeLease,
        renewedAt:
          event.kind === "heartbeat"
            ? occurredAt
            : execution.runtimeLease.renewedAt,
      },
      occurredAt,
      ...fields,
    } as ToolProgramLifecycleObserverEvent),
  )
}

function executionFailureSource(input: {
  readonly status: "failed" | "terminated" | "expired"
  readonly unsafeError?: string
  readonly guestHeadline?: string
}): ToolProgramFailureSource {
  if (input.status === "terminated") {
    return "cancelled"
  }
  if (input.status === "expired") {
    return "host_pause_expired"
  }
  const rawError = input.guestHeadline ?? input.unsafeError ?? ""
  const firstLine = rawError.split("\n", 1)[0] ?? ""
  if (firstLine.startsWith("Code mode execution timed out after ")) {
    return "timeout"
  }
  if (/tool-call limit of \d+/.test(firstLine)) {
    return "tool_call_limit"
  }
  if (firstLine.startsWith("unhandled_tool_rejection:")) {
    return "unhandled_tool_rejection"
  }
  const llmCode = llmRefusalCodeOf(firstLine)
  if (llmCode === "llm_executor_not_allowed") {
    return "permission_denied"
  }
  if (llmCode !== undefined || TOOL_PROGRAM_REFUSAL_PREFIX.test(firstLine)) {
    return "tool_refusal"
  }
  if (
    firstLine.includes("fetch is not available") ||
    firstLine.includes(
      "Tool Program executions cannot use import/export declarations",
    )
  ) {
    return "unsupported_syntax"
  }
  if (firstLine.startsWith("Invalid Tool Program TypeScript:")) {
    return "typescript_parse"
  }
  const dataFailureCode = firstLine.match(
    /\b(nested_undefined|array_hole|non_finite_number|bigint_not_data|symbol_not_data|function_not_data|promise_not_data|cyclic_data|accessor_not_data|non_plain_prototype|blocked_member|depth_exceeded|unsupported_value)\b/,
  )?.[1]
  if (
    dataFailureCode ||
    firstLine.includes("invalid Tool Program data") ||
    firstLine.includes("Tool Program plain data")
  ) {
    return "boundary"
  }
  if (firstLine.includes(TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE)) {
    return "tool_defect"
  }
  if (input.guestHeadline !== undefined) {
    return "script_error"
  }
  if (/permission|denied|unauthorized/i.test(firstLine)) {
    return "permission_denied"
  }
  if (/pause.*expired|expired.*pause/i.test(firstLine)) {
    return "host_pause_expired"
  }
  if (
    /unknown (?:hidden )?tool|tool .*not (?:available|found)/i.test(firstLine)
  ) {
    return "unknown_tool"
  }
  return "internal"
}

function executionPublicDiagnostic(input: {
  readonly status: "failed" | "terminated" | "expired"
  readonly unsafeError?: string
  readonly guestHeadline?: string
  readonly correlationId?: string
  readonly publicTraceRef?: string
}): ToolProgramPublicDiagnostic {
  const source = executionFailureSource(input)
  const rawError = input.guestHeadline ?? input.unsafeError ?? ""
  const firstLine = sanitizeToolProgramPublicMessage(
    rawError.split("\n", 1)[0] ?? "",
  )
  const llmCode = llmRefusalCodeOf(firstLine)
  const normalized = normalizeToolProgramFailure({
    source,
    ...(llmCode && llmCode !== "llm_executor_not_allowed"
      ? { declaredCode: llmCode }
      : undefined),
    ...(source === "tool_refusal" ||
    source === "typescript_parse" ||
    source === "quickjs_parse"
      ? { declaredMessage: rawError }
      : source === "script_error"
        ? { declaredMessage: input.guestHeadline }
        : undefined),
    ...(input.correlationId
      ? { correlationId: input.correlationId }
      : undefined),
  })
  if (llmCode === "llm_executor_not_allowed") {
    return {
      ...normalized,
      kind: "permission_denied",
      code: "llm_executor_not_allowed",
      message:
        "llm_executor_not_allowed: Choose a model and account this Task can use in its Space.",
      retryable: false,
    }
  }
  if (rawError.startsWith("interrupted: ")) {
    return {
      ...normalized,
      code: "TOOL_CALL_INTERRUPTED",
      message: sanitizeToolProgramPublicMessage(rawError),
      retryable: false,
    }
  }
  if (source === "tool_refusal" || source === "script_error") {
    return normalized
  }
  const toolCallLimit = rawError.match(/tool-call limit of (\d+)/)?.[1]
  if (source === "tool_call_limit" && toolCallLimit) {
    return {
      ...normalized,
      message: `Tool Program execution exceeded its tool-call limit of ${toolCallLimit}.`,
    }
  }
  if (source === "boundary") {
    const dataFailureCode = rawError.match(
      /\b(nested_undefined|array_hole|non_finite_number|bigint_not_data|symbol_not_data|function_not_data|promise_not_data|cyclic_data|accessor_not_data|non_plain_prototype|blocked_member|depth_exceeded|unsupported_value)\b/,
    )?.[1]
    return dataFailureCode
      ? {
          ...normalized,
          message: `Tool Program execution produced invalid plain data (${dataFailureCode}).`,
        }
      : normalized
  }
  if (source === "unsupported_syntax") {
    if (rawError.includes("fetch is not available")) {
      return {
        ...normalized,
        code: "AMBIENT_FETCH_UNAVAILABLE",
        message:
          "fetch is not available inside Tool Programs; use a governed tool.",
      }
    }
    if (rawError.includes("import/export declarations")) {
      return {
        ...normalized,
        code: "MODULE_SYNTAX_UNAVAILABLE",
        message:
          "Tool Program executions cannot use import/export declarations.",
      }
    }
  }
  if (
    source === "tool_defect" &&
    rawError.includes(TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE)
  ) {
    return {
      ...normalized,
      code: "TOOL_PROGRAM_BRIDGE_FAILED",
      message: TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE,
    }
  }
  return normalized
}

function recordExecutionPrivateFault(input: {
  readonly execution: ToolProgramExecutionState
  readonly cause: unknown
  readonly diagnostic: ToolProgramPublicDiagnostic
}) {
  const error = toError(input.cause)
  const correlationId =
    input.diagnostic.correlationId ?? `fault:${crypto.randomUUID()}`
  Effect.runSync(
    input.execution.privateFaultService.record({
      correlationId,
      diagnosticKind: input.diagnostic.kind,
      occurredAt: currentIsoTimestamp(),
      unsafeMessage: toErrorMessage(input.cause),
      ...(error.stack ? { stack: error.stack } : {}),
      cause: input.cause,
    }),
  )
  input.execution.privateFaultCorrelationIds.add(correlationId)
}

function stableDigestValue(value: unknown): string {
  if (value === null || !Predicate.isObject(value)) return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map(stableDigestValue).join(",")}]`
  }
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([key, member]) => `${JSON.stringify(key)}:${stableDigestValue(member)}`,
    )
    .join(",")}}`
}

type RequestedActionDigestInput = {
  toolCallId?: string
  toolPath?: string
  payload?: ToolProgramPlainValue
}

async function requestedActionDigest(input: RequestedActionDigestInput) {
  const bytes = textEncoder.encode(stableDigestValue(input))
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return `sha256:${[...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`
}

function currentIsoTimestamp(): string {
  return new Date().toISOString()
}

function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return ""
  if (utf8ByteLength(value) <= maxBytes) return value

  let lower = 0
  let upper = value.length
  while (lower < upper) {
    const middle = Math.ceil((lower + upper) / 2)
    if (utf8ByteLength(value.slice(0, middle)) <= maxBytes) {
      lower = middle
    } else {
      upper = middle - 1
    }
  }
  return value.slice(0, lower)
}

function modelOutputTruncationSuffix(maxOutputTokens: number) {
  return ` [output truncated at ${maxOutputTokens} tokens: the rest stays in the program's values; store() what a later run needs and load() it back]`
}

function truncateTextWithNotice(
  value: string,
  maxBytes: number,
  notice = OUTPUT_TRUNCATION_SUFFIX,
): string {
  if (utf8ByteLength(value) <= maxBytes) return value
  const suffix = truncateUtf8(notice, maxBytes)
  const prefixBudget = Math.max(0, maxBytes - utf8ByteLength(suffix))
  return `${truncateUtf8(value, prefixBudget)}${suffix}`
}

function serializeOutputValue(value: ToolProgramPlainValue): string {
  if (value === undefined) return ""
  try {
    return JSON.stringify(value) ?? ""
  } catch {
    return "[unserializable Tool Program output]"
  }
}

function boundToolProgramOutput(input: {
  result: unknown
  logs: string[]
  maxOutputBytes: number
}) {
  const serializedResult = serializeOutputValue(input.result)
  const resultBytes = utf8ByteLength(serializedResult)
  const serializedLogs = serializeOutputValue(input.logs)
  const logBytes = utf8ByteLength(serializedLogs)
  const observedBytes = resultBytes + logBytes
  if (observedBytes <= input.maxOutputBytes) {
    return {
      result: input.result,
      logs: input.logs,
      observedBytes,
      truncated: false,
    }
  }

  const boundedResult =
    resultBytes > input.maxOutputBytes
      ? truncateTextWithNotice(serializedResult, input.maxOutputBytes)
      : input.result
  const boundedResultBytes = Math.min(resultBytes, input.maxOutputBytes)
  const remainingBytes = Math.max(0, input.maxOutputBytes - boundedResultBytes)
  const boundedLogs =
    remainingBytes > 0
      ? [
          truncateTextWithNotice(
            input.logs.join("\n"),
            Math.max(0, remainingBytes),
          ),
        ].filter(Boolean)
      : []

  return {
    result: boundedResult,
    logs: boundedLogs,
    observedBytes,
    truncated: true,
  }
}

function applyToolProgramOutputBudget(input: {
  execution: ToolProgramExecutionState
  result: unknown
  maxOutputBytes: number
}) {
  const boundedOutput = boundToolProgramOutput({
    result: input.result,
    logs: input.execution.logs,
    maxOutputBytes: input.maxOutputBytes,
  })
  input.execution.logs = boundedOutput.logs
  input.execution.outputBudget = {
    maxBytes: input.maxOutputBytes,
    observedBytes: boundedOutput.observedBytes,
    truncated: boundedOutput.truncated,
  }
  if (
    boundedOutput.truncated &&
    !input.execution.diagnostics.some(
      (diagnostic) => diagnostic.code === "TOOL_PROGRAM_OUTPUT_TRUNCATED",
    )
  ) {
    input.execution.diagnostics.push({
      severity: "warning",
      code: "TOOL_PROGRAM_OUTPUT_TRUNCATED",
      message: `Tool Program result and logs exceeded the ${input.maxOutputBytes}-byte output limit and were truncated.`,
      details: {
        maxOutputBytes: input.maxOutputBytes,
        observedBytes: boundedOutput.observedBytes,
      },
    })
  }
  return boundedOutput.result
}

function asRecord(value: ToolProgramPlainValue): UnknownRecordData | undefined {
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(UnknownRecordSchema)(value),
  )
}

function decodePermissionManifest(
  value: ToolProgramPermissionManifestData,
): ToolProgramPermissionManifestData {
  const decoded = Schema.decodeUnknownResult(ToolProgramPermissionManifest)(
    value,
  )
  if (Result.isSuccess(decoded)) return decoded.success

  throw new Error(
    `Malformed Tool Program permission manifest: ${String(decoded.failure)}`,
  )
}

function decodeToolExecutionPermissionManifest(
  value: ToolExecutionPermissionManifestData,
): ToolExecutionPermissionManifestData {
  const decoded = Schema.decodeUnknownResult(ToolExecutionPermissionManifest)(
    value,
  )
  if (Result.isSuccess(decoded)) return decoded.success

  throw new Error(
    `Malformed Tool Execution permission manifest: ${String(decoded.failure)}`,
  )
}

function toolExecutionPermissionManifest(input: {
  path: string
  entry?: CatalogEntry
}): ToolExecutionPermissionManifestData {
  const effect = input.entry?.tool.effects || "unknown"
  const approvalRequirements = Array.isArray(input.entry?.tool.accessHints)
    ? input.entry.tool.accessHints.map((hint) => ({ ...hint }))
    : []
  return decodeToolExecutionPermissionManifest({
    requestedToolPath: input.path,
    observedToolPath: input.path,
    sideEffect: effect,
    filesystemScopes: [],
    networkScopes: [],
    runtimeScopes: [],
    approvalRequirements,
  })
}

function emptyPermissionManifest(): ToolProgramPermissionManifestData {
  return decodePermissionManifest({
    requestedToolPaths: [],
    observedToolPaths: [],
    sideEffects: [],
    filesystemScopes: [],
    networkScopes: [],
    runtimeScopes: [],
    approvalRequirements: [],
    toolExecutionPermissionManifests: [],
    resumabilityRequirements: [],
  })
}

function appendUniqueString(
  values: ReadonlyArray<string>,
  value: string,
): string[] {
  return values.includes(value) ? [...values] : [...values, value]
}

function appendUniqueEffect(
  values: ToolProgramPermissionManifestData["sideEffects"],
  value: "read_only" | "mutating" | "unknown",
): ToolProgramPermissionManifestData["sideEffects"] {
  return values.includes(value) ? values : [...values, value]
}

function updateExecutionPermissionManifest(input: {
  execution: ToolProgramExecutionState
  path: string
  entry?: CatalogEntry
}): ToolExecutionPermissionManifestData {
  const toolManifest = toolExecutionPermissionManifest({
    path: input.path,
    ...(input.entry ? { entry: input.entry } : {}),
  })
  const effect = input.entry?.tool.effects || "unknown"
  const approvalRequirements = Array.isArray(input.entry?.tool.accessHints)
    ? input.entry.tool.accessHints.map((hint) => ({ ...hint }))
    : []
  input.execution.permissionManifest = decodePermissionManifest({
    ...input.execution.permissionManifest,
    observedToolPaths: appendUniqueString(
      input.execution.permissionManifest.observedToolPaths,
      input.path,
    ),
    sideEffects: appendUniqueEffect(
      input.execution.permissionManifest.sideEffects,
      effect,
    ),
    approvalRequirements: [
      ...input.execution.permissionManifest.approvalRequirements,
      ...approvalRequirements,
    ],
    toolExecutionPermissionManifests: [
      ...input.execution.permissionManifest.toolExecutionPermissionManifests,
      toolManifest,
    ],
  })
  input.execution.updatedAt = currentIsoTimestamp()
  return toolManifest
}

type ToolProgramDispatchError = {
  code: string
  message: string
  status: "error"
  retryable: false
}

function dispatchErrorFromString(
  code: string,
  message: string | undefined,
): ToolProgramDispatchError {
  return {
    code,
    message: message || "Tool Program execution failed.",
    status: "error",
    retryable: false,
  }
}

function appendExecutionToolExecution(input: {
  execution: ToolProgramExecutionState
  call: ToolExecutionTrace
}): ToolExecutionTrace {
  if (!input.execution.acceptingChildUpdates) return input.call
  input.execution.toolExecutions.push(input.call)
  input.execution.updatedAt = currentIsoTimestamp()
  return input.call
}

function updateExecutionToolExecution(input: {
  execution: ToolProgramExecutionState
  runtimeDispatchId: string
  update: (call: ToolExecutionTrace) => ToolExecutionTrace
}) {
  if (!input.execution.acceptingChildUpdates) return
  const index = input.execution.toolExecutions.findIndex(
    (call) => call.dispatchId === input.runtimeDispatchId,
  )
  if (index < 0) return
  input.execution.toolExecutions[index] = input.update(
    input.execution.toolExecutions[index]!,
  )
  input.execution.updatedAt = currentIsoTimestamp()
}

function findExecutionToolExecution(input: {
  execution: ToolProgramExecutionState
  runtimeDispatchId: string
}): ToolExecutionTrace | undefined {
  return input.execution.toolExecutions.find(
    (call) => call.dispatchId === input.runtimeDispatchId,
  )
}

function pauseResumabilityRequirements(
  request: ToolProgramPauseRequestData,
): UnknownRecordData[] {
  const metadata = asRecord(request.metadata)
  const explicitRequirements = metadata?.resumabilityRequirements
  if (Array.isArray(explicitRequirements)) {
    const decoded = explicitRequirements.flatMap((requirement) => {
      const result = decodeUnknownRecordOption(requirement)
      return Option.isSome(result) ? [result.value] : []
    })
    if (decoded.length > 0) return decoded
  }

  return [
    {
      reason: request.reason,
      message: request.message,
    },
  ]
}

function decodeToolProgramPauseState(
  value: unknown,
): ToolProgramPauseStateData {
  const decoded = Schema.decodeUnknownResult(ToolProgramPauseState)(value)
  if (Result.isSuccess(decoded)) return decoded.success

  throw new Error(
    `Malformed Tool Program pause state: ${String(decoded.failure)}`,
  )
}

async function pauseToolProgramExecution(input: {
  executionId: string
  execution: ToolProgramExecutionState
  runtimeDispatchId: string
  request: ToolProgramPauseRequestData
}): Promise<ToolProgramInternalPauseResponse> {
  const copiedRequest = copyToolProgramPlainData({
    value: input.request,
    mode: "pause_payload",
  })
  if (!copiedRequest.ok) {
    throw new Error(
      `Tool Program pause request contains invalid data (${copiedRequest.failure.code}) at ${copiedRequest.failure.path}: ${copiedRequest.failure.message}`,
    )
  }
  const request = Schema.decodeUnknownSync(ToolProgramPauseRequest)(
    copiedRequest.value,
    { onExcessProperty: "error" },
  )
  const now = currentIsoTimestamp()
  const pauseId =
    request.pauseId || `${input.executionId}:${input.runtimeDispatchId}:pause`
  const resumabilityRequirements = pauseResumabilityRequirements(request)
  const requestedAction: RequestedActionDigestInput = {}
  if (request.toolCallId) {
    Object.assign(requestedAction, { toolCallId: request.toolCallId })
  }
  if (request.toolPath) {
    Object.assign(requestedAction, { toolPath: request.toolPath })
  }
  if (request.payload !== undefined) {
    Object.assign(requestedAction, { payload: request.payload })
  }
  const actionDigest = await requestedActionDigest(requestedAction)
  input.execution.permissionManifest = decodePermissionManifest({
    ...input.execution.permissionManifest,
    resumabilityRequirements: [
      ...input.execution.permissionManifest.resumabilityRequirements,
      ...resumabilityRequirements,
    ],
  })
  const pauseState = decodeToolProgramPauseState({
    executionId: input.executionId,
    pauseId,
    reason: request.reason,
    authority: request.authority,
    message: request.message,
    request: {
      ...request,
      pauseId,
    },
    ...(findExecutionToolExecution({
      execution: input.execution,
      runtimeDispatchId: input.runtimeDispatchId,
    })
      ? {
          toolExecution: findExecutionToolExecution({
            execution: input.execution,
            runtimeDispatchId: input.runtimeDispatchId,
          }),
        }
      : {}),
    createdAt: now,
    updatedAt: now,
    resumabilityRequirements,
    metadata: {
      ...request.metadata,
      requestedActionDigest: actionDigest,
    },
  })
  const response = await Effect.runPromise(
    Deferred.make<ToolProgramInternalPauseResponse, Error>(),
  )
  const paused: CodeModePausedExecution = {
    state: pauseState,
    response,
    requestedActionDigest: actionDigest,
    publicTraceRef: toolProgramPublicTraceRef(
      input.executionId,
      `pause:${pauseState.pauseId}`,
    ),
    expired: false,
  }

  return await Effect.runPromise(
    input.execution.pausePermit.withPermits(1)(
      Effect.tryPromise({
        try: async () => {
          if (
            input.execution.terminated ||
            input.execution.abortController.signal.aborted
          ) {
            throw new Error("Tool Program execution was cancelled.")
          }
          input.execution.currentPause = paused
          input.execution.status = "paused"
          suspendToolProgramActiveClock(input.execution)
          input.execution.updatedAt = now
          const configuredPauseLeaseExpiresAt =
            Date.now() + input.execution.pauseLeaseMs
          const parsedRuntimeLeaseExpiresAt = input.execution.runtimeLease
            ? Date.parse(input.execution.runtimeLease.expiresAt)
            : Number.POSITIVE_INFINITY
          const runtimeLeaseExpiresAt = Number.isFinite(
            parsedRuntimeLeaseExpiresAt,
          )
            ? parsedRuntimeLeaseExpiresAt
            : Number.POSITIVE_INFINITY
          const pauseLeaseExpiresAt = new Date(
            Math.min(configuredPauseLeaseExpiresAt, runtimeLeaseExpiresAt),
          ).toISOString()
          const pausedEvent = {
            kind: "paused",
            pauseId,
            pauseLeaseExpiresAt,
            authority: request.authority,
            requestedActionDigest: actionDigest,
            occurredAt: now,
          } as const
          if (request.toolCallId) {
            Object.assign(pausedEvent, { childToolCallId: request.toolCallId })
          }
          if (request.toolPath) {
            Object.assign(pausedEvent, { toolPath: request.toolPath })
          }
          await emitToolProgramLifecycle(
            input.executionId,
            input.execution,
            pausedEvent,
          )
          if (
            request.authority === "host" &&
            request.toolCallId &&
            request.toolPath
          ) {
            await emitToolProgramLifecycle(input.executionId, input.execution, {
              kind: "host_resolution_requested",
              pauseId,
              childToolCallId: request.toolCallId,
              toolPath: request.toolPath,
              requestedActionDigest: actionDigest,
              occurredAt: now,
            })
          }
          await Effect.runPromise(
            Queue.offer(input.execution.pauseQueue, pauseState),
          )
          if (request.authority === "model") {
            for (const notify of input.execution.steeringWaiters) notify()
          }
          signalActivity(input.execution)

          let pauseLeaseTimer: ReturnType<typeof setTimeout> | undefined
          const signal = input.execution.abortController.signal
          const onAbort = () => {
            if (paused.expired) return
            paused.expired = true
            const error = new Error("Tool Program execution was cancelled.")
            void Effect.runPromise(Deferred.fail(response, error))
          }
          signal.addEventListener("abort", onAbort, { once: true })
          try {
            if (signal.aborted) {
              onAbort()
            }
            const remainingPauseLeaseMs = Math.max(
              0,
              Date.parse(pauseLeaseExpiresAt) - Date.now(),
            )
            const pauseLeaseExpiry = new Promise<never>((_resolve, reject) => {
              pauseLeaseTimer = setTimeout(() => {
                if (paused.expired) return
                paused.expired = true
                input.execution.pauseLeaseExpired = true
                closeOperationScope(input.execution, "pause_lease_expired")
                if (!input.execution.abortController.signal.aborted) {
                  input.execution.abortController.abort(
                    "Tool Program pause lease expired.",
                  )
                }
                cancelExecutionActivity(input.execution)
                const error = new Error("Tool Program pause lease expired.")
                void Effect.runPromise(Deferred.fail(response, error))
                reject(error)
              }, remainingPauseLeaseMs)
            })
            return await Promise.race([
              Effect.runPromise(Deferred.await(response)),
              pauseLeaseExpiry,
            ])
          } finally {
            signal.removeEventListener("abort", onAbort)
            if (pauseLeaseTimer) clearTimeout(pauseLeaseTimer)
            if (input.execution.currentPause === paused) {
              input.execution.currentPause = undefined
              let resumed = false
              if (
                !paused.expired &&
                !input.execution.terminated &&
                input.execution.status === "paused"
              ) {
                input.execution.status = "running"
                resumeToolProgramActiveClock(input.execution)
                resumed = true
              }
              input.execution.updatedAt = currentIsoTimestamp()
              if (resumed) {
                await emitToolProgramLifecycle(
                  input.executionId,
                  input.execution,
                  {
                    kind: "resumed",
                    pauseId,
                    authority: request.authority,
                    occurredAt: input.execution.updatedAt,
                  },
                )
              }
              signalActivity(input.execution)
            }
          }
        },
        catch: (cause) =>
          cause instanceof Error ? cause : new Error(String(cause)),
      }),
    ),
  )
}

function modelMediaToTraceArtifacts(
  media: ToolProgramInputImageContent[],
): ToolProgramTraceData["media"] {
  return media.map((item, index) => ({
    id: `media_${index + 1}`,
    kind: "image" as const,
    mimeType: item.mime,
    uri: item.imageUrl,
  }))
}

function isTerminalExecutionStatus(
  status: ToolProgramExecutionState["status"],
): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "terminated" ||
    status === "expired"
  )
}

function executionTrace(
  executionId: string,
  execution: ToolProgramExecutionState,
): ToolProgramTraceData {
  const completed =
    execution.status === "completed" ||
    execution.status === "failed" ||
    execution.status === "terminated" ||
    execution.status === "expired"
  if (completed) {
    const nonterminalOperations = [
      ...execution.operationRecords.values(),
    ].filter(({ record }) =>
      ["queued", "running", "cancelling"].includes(record.lifecycle),
    )
    if (
      execution.activeToolExecutions.size > 0 ||
      nonterminalOperations.length > 0
    ) {
      throw new Error(
        "A terminal Tool Program cannot retain active or nonterminal child operations.",
      )
    }
  }
  const operationScope = Schema.decodeUnknownSync(
    ToolProgramOperationScopeSnapshot,
  )(
    {
      controllerId: execution.parentToolCallId,
      admissionOpen: execution.admissionOpen,
      parentStatus: execution.status,
      operations: [...execution.operationRecords.values()].map(
        ({ record }) => record,
      ),
    },
    { onExcessProperty: "error" },
  )
  const error =
    execution.status === "failed" ||
    execution.status === "terminated" ||
    execution.status === "expired"
      ? (execution.publicError ??
        executionPublicDiagnostic({
          status: execution.status,
          ...(execution.error ? { unsafeError: execution.error } : {}),
        }))
      : undefined
  const publicDiagnostics = error
    ? [
        ...execution.publicDiagnostics,
        ...(execution.publicDiagnostics.some(
          (diagnostic) =>
            diagnostic.correlationId === error.correlationId &&
            diagnostic.code === error.code,
        )
          ? []
          : [error]),
      ]
    : [...execution.publicDiagnostics]
  const trace = {
    schemaVersion: 1 as const,
    executionId,
    surfaceId: execution.surfaceId,
    parentToolCallId: execution.parentToolCallId,
    source: execution.source,
    status: execution.status,
    diagnostics: execution.diagnostics,
    publicDiagnostics,
    toolExecutions: execution.toolExecutions,
    permissionManifest: execution.permissionManifest,
    logs: [...execution.logs],
    media: modelMediaToTraceArtifacts(execution.modelMedia),
    startedAt: execution.startedAt,
    updatedAt: execution.updatedAt,
    metadata: {
      outputBudget: execution.outputBudget,
      remainingBudget: remainingBudget(execution),
      yieldedForSteering:
        execution.steering && isToolProgramLiveStatus(execution.status),
      toolCalls: {
        admitted: execution.admittedToolCalls,
        configured: execution.maxToolCalls,
      },
      liveExecutions: {
        admitted: 1,
        configured: execution.maxLiveExecutions,
      },
      operationScope,
      sdkOperations: programOperations(execution).operations,
    },
  }
  if (execution.capture !== undefined)
    Object.assign(trace.metadata, { capture: execution.capture })
  if (error)
    Object.assign(trace.metadata, {
      effects: execution.effects.failure(
        execution.capture,
        execution.error,
        execution.failurePosition,
      ),
    })
  if (execution.status === "completed") {
    Object.assign(trace, { result: execution.result })
  }
  if (error) Object.assign(trace, { error })
  if (execution.currentPause) {
    Object.assign(trace, { pause: execution.currentPause.state })
  }
  if (completed) {
    Object.assign(trace, {
      completedAt: execution.completedAt ?? execution.updatedAt,
    })
  }
  const decoded = Schema.decodeUnknownResult(ToolProgramTrace)(trace)
  if (Result.isSuccess(decoded)) return decoded.success

  throw new Error(`Malformed Tool Program trace: ${String(decoded.failure)}`)
}

function formatTypeScriptDiagnostic(
  diagnostic: ts.Diagnostic,
  sourceFile?: ts.SourceFile,
): string {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")
  const file = diagnostic.file ?? sourceFile
  if (file && typeof diagnostic.start === "number") {
    const position = file.getLineAndCharacterOfPosition(diagnostic.start)
    return `${TOOL_PROGRAM_SOURCE_FILENAME}:${position.line + 1}:${
      position.character + 1
    } - ${message}`
  }
  return message
}

function hasExportModifier(statement: ts.Statement): boolean {
  return Boolean(
    ts.canHaveModifiers(statement) &&
    ts
      .getModifiers(statement)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
  )
}

function isToolProgramModuleSyntax(statement: ts.Statement): boolean {
  return (
    ts.isImportDeclaration(statement) ||
    ts.isImportEqualsDeclaration(statement) ||
    ts.isExportDeclaration(statement) ||
    ts.isExportAssignment(statement) ||
    hasExportModifier(statement)
  )
}

export function prepareToolProgramSource(code: string): string {
  const sourceFile = ts.createSourceFile(
    TOOL_PROGRAM_SOURCE_FILENAME,
    code,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.TS,
  )
  const result = ts.transpileModule(code, {
    fileName: TOOL_PROGRAM_SOURCE_FILENAME,
    reportDiagnostics: true,
    compilerOptions: {
      isolatedModules: true,
      module: ts.ModuleKind.Preserve,
      target: ts.ScriptTarget.ES2023,
      verbatimModuleSyntax: true,
    },
  })
  const diagnostics =
    result.diagnostics?.filter(
      (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
    ) ?? []
  if (diagnostics.length > 0) {
    throw new Error(
      [
        "Invalid Tool Program TypeScript:",
        ...diagnostics.map((diagnostic) =>
          formatTypeScriptDiagnostic(diagnostic, sourceFile),
        ),
      ].join("\n"),
    )
  }

  const moduleStatement = sourceFile.statements.find(isToolProgramModuleSyntax)
  if (moduleStatement) {
    const position = sourceFile.getLineAndCharacterOfPosition(
      moduleStatement.getStart(sourceFile),
    )
    throw new Error(
      `Tool Program executions cannot use import/export declarations (${TOOL_PROGRAM_SOURCE_FILENAME}:${
        position.line + 1
      }:${position.character + 1}). Use the injected tools proxy and catalog helpers instead.`,
    )
  }

  return result.outputText
}

function runCatalogEffect<T>(
  effect: Effect.Effect<T, ToolExecutionCatalogError>,
): T {
  return Effect.runSync(
    effect.pipe(
      Effect.match({
        onFailure: (error) => {
          throw new Error(error.message)
        },
        onSuccess: (value) => value,
      }),
    ),
  )
}

type ProgramCatalogView = ProgramToolVisibility & {
  readonly resources?: import("@outer/services/sandbox/runner").RunnerPlaceListResult["resources"]
  readonly scope?: string
  readonly entry: (path: string) => CatalogEntry | undefined
  readonly service: () => ToolExecutionCatalogServiceApi
}
type ProgramCatalog = (
  signal?: AbortSignal,
  legacy?: boolean,
  scope?: { readonly executionId: string; readonly frozen?: string },
) => Promise<ProgramCatalogView>

function programCatalog(
  input: CodeModeRuntimeKernelInput,
  catalog: readonly CatalogEntry[],
): ProgramCatalog {
  const physical = new Map(catalog.map((entry) => [entry.path, entry]))
  let cached: { key: string; view: ProgramCatalogView } | undefined
  let retryResourcesAt = 0
  const readResources = async () => {
    if (!input.placeHost?.resources || performance.now() < retryResourcesAt)
      return undefined
    const resources = await input.placeHost.resources()
    if (resources === undefined) retryResourcesAt = performance.now() + 500
    return resources
  }
  return async (signal, legacy = false, request) => {
    const [removed, current] = await Promise.all([
      input.placeHost?.withdrawnTools?.(signal) ?? [],
      request && input.placeHost?.resourceScope
        ? input.placeHost.resourceScope(request)
        : {
            resources: legacy ? undefined : await readResources(),
            scope: undefined,
          },
    ])
    const { resources, scope } = current
    if (request?.frozen !== undefined && request.frozen !== scope)
      throw new Error(
        "interrupted: The original resource scope cannot be verified. Review prior effects before trying a new program.",
      )
    const key = JSON.stringify([legacy, removed, resources])
    const scoped = (view: ProgramCatalogView) =>
      scope === undefined ? view : { ...view, scope, resources }
    if (cached?.key === key) return scoped(cached.view)
    const withdrawn = new Set(removed)
    const operations = legacy
      ? undefined
      : programOperationIndex(catalog, withdrawn, {
          operations: input.programOperations ?? [],
          resources,
          jobs: typeof input.placeHost?.job === "function",
          waitForChild: typeof input.placeHost?.waitForChild === "function",
          preview: typeof input.placeHost?.sourceReader === "function",
        })
    const entry = (path: string) => {
      const target = operations
        ? operations.get(path)?.entry
        : physical.get(path)
      const address = target?.descriptor.callableAddress
      return address && withdrawn.has(address) ? undefined : target
    }
    const has = (path: string) =>
      operations ? operations.has(path) : entry(path) !== undefined
    let service: ToolExecutionCatalogServiceApi | undefined
    let children: Map<string, Set<string>> | undefined
    const namespaces = () => {
      if (children) return children
      const namespaceChildren = new Map<string, Set<string>>()
      for (const path of operations?.keys() ?? physical.keys()) {
        if (!has(path)) continue
        const segments = path.split(".")
        const relative = segments[0] === "tools" ? segments.slice(1) : segments
        for (let index = 0; index < relative.length; index += 1) {
          const key = relative.slice(0, index).join(".")
          const children = namespaceChildren.get(key) ?? new Set<string>()
          const child = relative[index]
          if (child) children.add(child)
          namespaceChildren.set(key, children)
        }
      }

      children = namespaceChildren
      return children
    }
    let discover: ReturnType<typeof programDirectory> | undefined
    const view: ProgramCatalogView = {
      ...(operations
        ? {
            discover: (
              name: "__outerSearchTools" | "__outerDescribeTool",
              args: string,
            ) => (discover ??= programDirectory(operations, key))(name, args),
          }
        : {}),
      entry,
      has,
      names: (namespace) => [...(namespaces().get(namespace) ?? [])].sort(),
      listed: (item) => {
        const dot = item.lastIndexOf(".")
        return (
          namespaces()
            .get(item.substring(0, dot))
            ?.has(item.slice(dot + 1)) ?? false
        )
      },
      service: () =>
        (service ??= makeToolExecutionCatalogService(
          operations
            ? { descriptors: programDescriptors(operations) }
            : {
                rawToolInventory: input.rawToolInventory,
                withdrawn,
              },
        )),
    }
    cached = { key, view }
    return scoped(view)
  }
}

function createSearchHelpers(
  catalogService: () => ToolExecutionCatalogServiceApi,
) {
  return {
    search(input?: {
      query?: string
      namespace?: string
      limit?: number
      offset?: number
      cursor?: string
    }) {
      return runCatalogEffect(catalogService().search(input))
    },
    describeTool(path: string) {
      return runCatalogEffect(catalogService().describeTool({ path }))
    },
    listSources(input?: {
      query?: string
      namespace?: string
      limit?: number
      offset?: number
      cursor?: string
    }) {
      return runCatalogEffect(catalogService().listSources(input))
    },
    listNamespaces(input?: {
      query?: string
      namespace?: string
      limit?: number
      offset?: number
      cursor?: string
    }) {
      return runCatalogEffect(catalogService().listNamespaces(input))
    },
  }
}

const PROGRAM_RUN_GUIDE = [
  "Pass TypeScript source or a Task-relative .ts file under a checked-out Folder name or temporary/, plus optional JSON input. Modules use export default async function(input) { ... }. A saved entry can import ./helper.ts. Editing a file only affects new runs.",
  "Call known operations directly with await tools.namespace.method(input). No imports needed. Calls return values and throw on failure. Inside a program, tools.search() lists namespaces, {namespace} lists operations, {query} finds signatures and {paths} looks up exact signatures in order. Page with nextCursor as cursor. Use tools.search.describe({path}) for details.",
  "Bare run('git status') and read(path) use the Attempt's Place. Bound foreground run() with {timeoutMs}. Find Places with tools.places.list({}) and executables with tools.places.lookup({command:['ffmpeg']}). const linux = place('firecracker@omarchy') selects on first use and reuses that workspace for calls like await linux.run('bun test') without moving the Attempt.",
  "Use folder('footage') or volume('renders') with authorized aliases. file(path) binds a job file. Pass {revision} as its second argument to pin an input or {expected} to guard an output. Use read(path), list(), stage(path,{contentBase64}), then merge(stage) on Folders or publish(stage) on Volumes. Select an authorized model via model('reviewer').ask({prompt}). Pass account('alias') as account only to compatible providers.",
  "For a fresh private sandbox, pass sandbox:true or map inputs and outputs to committed alias/path files. Example: const h = await place({gpu:true}).run(['ffmpeg','-i','in.mov','out.mp4'], {inputs:{'in.mov':'footage/in.mov'}, outputs:{'out.mp4':'renders/out.mp4'}, detached:true}). Each sandbox selects independently within your requirements and pins.",
  "Steering can move a foreground command to a child Task. If run returns taskId, use that handle to wait or cancel. Never restart that command.",
  "detached:true returns a command child or sandbox job handle. Use await wait(h), cancel(h) or work({cursor,limit}). await wait(h,{timeoutMs}) returns the result or {timedOut:true,...} at the deadline. wait(job,{timeoutMs:0}) reads its receipt. Waiting never publishes. Authorize tools.files.merge({alias,path,stageId}) for Versioned changes or tools.files.publish({alias,path,stageId}) for a Volume separately.",
  'For a child Task that needs an AI agent, use tools.tasks.spawn({goal,placement:"auto"}) and for await (const child of tools.tasks.asCompleted(handles)). Pin a Place only when required. Use a command child Task for a long-lived process such as a dev server.',
  "Keep large results in variables. store(key,value) and load(key) use Task-local JSON synchronously, without await or .catch(). Missing keys return undefined. TextEncoder, TextDecoder, btoa, atob and Buffer are available. await image(path) displays PNG/JPEG/GIF/WebP from a workspace, temporary/ or an authorized file. image(entry) accepts tool image entries. globalThis.budget.remaining() reports time and calls left. Limit a module with export const budget = {maxToolCalls:8, timeoutMs:10000}.",
  "Independent MCP jobs return { content, details } with a details.job receipt even without a preview. Recover results and private stages via work() and wait({receiptId}). Other MCP calls return structured data directly without media, even for unknown output types, or { content, details } for text, images or files.",
  "Use program_resume with the same execution_id to check a running program or answer a model pause. A failed run is terminal. Check completed effects and reconcile any unconfirmed operations before submitting only the remaining work with program_run.",
].join("\n")

type ProgramRunLimits = {
  readonly maxToolCalls: number
  readonly maxConcurrentToolCalls: number
  readonly timeoutMs: number
}

function programRunLimitsGuide(limits: ProgramRunLimits) {
  return `- One run makes at most ${limits.maxToolCalls} calls, ${limits.maxConcurrentToolCalls} at a time, in ${Math.round(limits.timeoutMs / 60_000)} minutes.`
}

function programRunDescription(limits: ProgramRunLimits) {
  return fittedOuterToolDescription({
    tool: "program_run",
    description: [
      "Run a TypeScript program in this Task with its current permissions and approvals.",
      "",
      PROGRAM_RUN_GUIDE,
      programRunLimitsGuide(limits),
    ].join("\n"),
  })
}

function buildProgramResumeToolDescription(): string {
  return [
    "Resume or terminate a running Tool Program execution.",
    "",
    "Use `program_resume` after `program_run` returns a result whose details.status is `running` or `paused`. Pass the `execution_id` from that program result.",
    "",
    "Inputs:",
    "- `execution_id`: the running execution id returned from `program_run`.",
    "- `yield_time_ms`: optional milliseconds to wait for more progress before returning.",
    "- `terminate`: optional boolean. Set to true to stop the tracked execution immediately.",
    "- `resume_response`: accepted only for a model-authority pause. Include the pause id, authority `model`, an action, and optional plain-data content. Host-authority pauses cannot be resolved through this tool.",
  ].join("\n")
}

function toError(cause: unknown): Error {
  return Predicate.isError(cause) ? cause : new Error(String(cause))
}

function toErrorMessage(cause: unknown): string {
  if (Predicate.isObject(cause)) {
    const message =
      "message" in cause && Predicate.isString(cause.message)
        ? cause.message
        : undefined

    if (message) {
      return message
    }
  }

  return toError(cause).message
}

function toBridgeErrorMessage(cause: unknown): string {
  const message = toErrorMessage(cause)
  if (llmRefusalCodeOf(message) !== undefined) return message
  if (
    TOOL_PROGRAM_REFUSAL_PREFIX.test(message) ||
    message.startsWith("interrupted: ")
  )
    return message
  const toolCallLimitMessage = message.match(TOOL_CALL_LIMIT_REFUSAL)?.[0]
  if (toolCallLimitMessage) {
    return toolCallLimitMessage
  }
  if (message.startsWith(UNKNOWN_TOOL_PREFIX)) return message
  return TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE
}

function unknownToolMessage(path: string): string {
  const named = path.startsWith("tools.") ? path : `tools.${path}`
  return `${UNKNOWN_TOOL_PREFIX}${named} is not a tool this program can call. await tools.search() lists the namespaces it can call.`
}

function serializeJson(
  value: ToolProgramPlainValue,
  label: string,
): string | undefined {
  if (Predicate.isUndefined(value)) {
    return undefined
  }

  const copied = copyToolProgramPlainData({
    value,
    mode: "outbound_result",
  })
  if (!copied.ok) {
    throw new Error(
      `${label} contains invalid Tool Program data at ${copied.failure.path}: ${copied.failure.message}`,
    )
  }

  try {
    return JSON.stringify(copied.value)
  } catch (cause) {
    throw new Error(
      `${label} is not JSON serializable: ${toError(cause).message}`,
      { cause },
    )
  }
}

function looksLikeInterruptedError(message: string): boolean {
  return /\binterrupted\b/i.test(message)
}

function timeoutMessage(timeoutMs: number): string {
  return `Code mode execution timed out after ${timeoutMs}ms`
}

function normalizeExecutionError(
  cause: unknown,
  execution: ToolProgramExecutionState,
): string {
  const message = toErrorMessage(cause)
  if (message.includes(TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE)) {
    execution.failurePosition = capturedLocation(execution.capture, message)
    return TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE
  }
  return toolProgramActiveTimeoutExceeded(execution) &&
    looksLikeInterruptedError(message)
    ? timeoutMessage(execution.activeTimeoutMs)
    : message
}

function normalizeStoredExecutionError(cause: unknown): string {
  const message = toErrorMessage(cause)
  return message.includes(TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE)
    ? TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE
    : message
}

function decodeCodeModeProgramToolInvocation(
  value: unknown,
): CodeModeProgramToolInvocation {
  const result = Schema.decodeUnknownResult(CodeModeProgramToolInvocation)(
    value,
  )
  if (Result.isSuccess(result)) {
    return result.success
  }

  throw new Error(
    `Malformed Code Mode tool invocation: ${String(result.failure)}`,
  )
}

function decodeCodeModeProgramToolResult(
  value: unknown,
): CodeModeProgramToolResult {
  const result = Schema.decodeUnknownResult(CodeModeProgramToolResult)(value)
  if (Result.isSuccess(result)) {
    return result.success
  }

  throw new Error(`Malformed Code Mode tool result: ${String(result.failure)}`)
}

function decodeCodeModeExecutionCompletion(value: unknown) {
  const result = Schema.decodeUnknownResult(CodeModeExecutionCompletion)(value)
  if (Result.isSuccess(result)) {
    return result.success
  }

  throw new Error(
    `Malformed Code Mode execution completion: ${String(result.failure)}`,
  )
}

function codeModeControllerMetadata(programExecutionId: string) {
  const result = Schema.decodeUnknownResult(CodeModeControllerMetadata)({
    codeMode: {
      executionId: programExecutionId,
      role: "controller",
    },
  })
  if (Result.isSuccess(result)) return result.success

  throw new Error(
    `Malformed Code Mode controller metadata: ${String(result.failure)}`,
  )
}

function toolExecutionName(entry: CatalogEntry): string {
  return entry.descriptor.toolName || entry.tool.name || entry.descriptor.name
}

const accountMarker = Schema.is(
  Schema.Struct({ kind: Schema.Literal("outer.account.v1") }),
)
function createCodeModeToolDispatchHost(
  host: ToolDispatchHost,
  surfaceId: string,
  catalog: ProgramCatalog,
  placeHost: CodeModeRuntimeKernelInput["placeHost"],
): CodeModeToolDispatchHost {
  return {
    async invoke(rawAttempt, context) {
      const invocation = decodeCodeModeProgramToolInvocation(rawAttempt)
      const source: ToolDispatchSourceType = {
        kind: "tool_program",
        surfaceId,
        controllerToolCallId: context.parentToolCallId,
        programExecutionId: invocation.programExecutionId,
        runtimeDispatchId: invocation.runtimeDispatchId,
      }
      const target = (await catalog(context.signal, context.legacy)).entry(
        invocation.path,
      )
      const unavailable = (
        message = "Operation unavailable.",
        code = "unavailable",
      ) => {
        const error = {
          code,
          message,
          retryable: false,
        }
        return {
          toolCallId: invocation.runtimeDispatchId,
          source,
          status: "error" as const,
          result: { ok: false as const, error },
          error: error.message,
          isError: true,
        }
      }
      if (!target) return unavailable()
      const args = invocation.args
      let dispatchSource = source
      if (
        !context.legacy &&
        (accountMarker(args.account) || accountMarker(args.accountId))
      ) {
        const deny = () =>
          unavailable(
            "tool_refused: This provider cannot use that account. Choose the account selected for this Space.",
            "permission_denied",
          )
        if (args.account !== undefined && args.accountId !== undefined)
          return deny()
        const selection = args.account ?? args.accountId
        if (
          !context.scopeBound ||
          !target.descriptor.callableAddress ||
          !placeHost?.selectAccount ||
          !Schema.is(Schema.Struct({ alias: Schema.NonEmptyString }))(selection)
        )
          return deny()
        dispatchSource = {
          ...source,
          metadata: { accountAlias: selection.alias },
        }
      }
      const hostAttempt = {
        path: target.path,
        args,
        source: dispatchSource,
        parentToolCallId: context.parentToolCallId,
      }
      if (context.signal) {
        Object.assign(hostAttempt, { signal: context.signal })
      }
      if (context.onStarted) {
        Object.assign(hostAttempt, { onStarted: context.onStarted })
      }
      const result = await host.invoke(hostAttempt)
      const resolvedSource = Schema.decodeUnknownResult(ToolDispatchSource)(
        result.source,
      )
      const resultInput = {
        toolCallId: result.toolCallId,
        source: Result.isSuccess(resolvedSource)
          ? resolvedSource.success
          : source,
        status: result.status,
        result: result.result,
      }
      if (result.pause) Object.assign(resultInput, { pause: result.pause })
      if (result.error) {
        Object.assign(resultInput, { error: result.error.message })
        if (result.status !== "paused") {
          Object.assign(resultInput, { isError: true })
        }
      }
      const decoded = decodeCodeModeProgramToolResult(resultInput)
      const privateFault = readToolDispatchPrivateFault(result)
      return privateFault === undefined ? decoded : { ...decoded, privateFault }
    },
    ...(host.resolvePaused
      ? {
          async resolvePaused(command: ToolProgramHostResolutionCommandData) {
            const result = await host.resolvePaused!(command)
            const resolvedSource = Schema.decodeUnknownResult(
              ToolDispatchSource,
            )(result.source)
            const resultInput = {
              toolCallId: result.toolCallId,
              source: Result.isSuccess(resolvedSource)
                ? resolvedSource.success
                : {
                    kind: "tool_program",
                    surfaceId,
                    controllerToolCallId: "host-control",
                    programExecutionId: command.executionId,
                    runtimeDispatchId: command.childToolCallId,
                  },
              status: result.status,
              result: result.result,
            }
            if (result.pause)
              Object.assign(resultInput, { pause: result.pause })
            if (result.error) {
              Object.assign(resultInput, {
                error: result.error.message,
                isError: true,
              })
            }
            const decoded = decodeCodeModeProgramToolResult(resultInput)
            const privateFault = readToolDispatchPrivateFault(result)
            return privateFault === undefined
              ? decoded
              : { ...decoded, privateFault }
          },
        }
      : {}),
    async completeExecution(input, execution) {
      const completion = decodeCodeModeExecutionCompletion(input)
      if (execution.status === "terminated") {
        await host.cancel?.({
          parentToolCallId: completion.parentToolCallId,
          message: "Code Mode execution terminated.",
        })
        return
      }
      if (execution.status === "failed" || execution.status === "expired") {
        await host.cancel?.({
          parentToolCallId: completion.parentToolCallId,
          message:
            execution.publicError?.message || "Code Mode execution failed.",
        })
        return
      }

      await host.complete?.({
        parentToolCallId: completion.parentToolCallId,
      })
    },
  }
}

function normalizePrivateToolDispatchResult(input: {
  execution: ToolProgramExecutionState
  result: CodeModeProgramToolResult
}): CodeModeProgramToolResult {
  if (input.result.privateFault === undefined) return input.result

  const correlationId = `fault:${crypto.randomUUID()}`
  const diagnostic = normalizeToolProgramFailure({
    source: "tool_defect",
    correlationId,
  })
  recordExecutionPrivateFault({
    execution: input.execution,
    cause: input.result.privateFault,
    diagnostic,
  })
  input.execution.publicDiagnostics.push(diagnostic)

  const error = {
    code: diagnostic.code,
    message: diagnostic.message,
    status: "exception",
    details: { correlationId },
    retryable: diagnostic.retryable,
  }
  return {
    toolCallId: input.result.toolCallId,
    source: input.result.source,
    status: "error",
    result: { ok: false, error },
    error: diagnostic.message,
    isError: true,
  }
}

async function raceWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      promise.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, Math.trunc(ms)))
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function runHostOperationWithCancellation<T>(
  signal: AbortSignal,
  operation: () => Promise<T>,
): Promise<T> {
  if (signal.aborted) {
    throw new Error("Tool Program operation was cancelled.")
  }

  const value = await operation()
  if (signal.aborted) {
    throw new Error("Tool Program operation was cancelled.")
  }
  return value
}

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value
  }

  return `${value.slice(0, maxLength)}\n...[truncated ${value.length - maxLength} characters]`
}

function omittedLargeString(kind: string, length: number): string {
  return `[${kind} omitted: ${length} characters]`
}

function looksLikeBase64Payload(value: string): boolean {
  return value.length % 4 === 0 && BASE64_PAYLOAD_PATTERN.test(value)
}

function sanitizeJsonTextField(
  value: string,
  maxLength: number,
  fieldName: string,
): string | null {
  if (!JSON_TEXT_FIELD_NAME_PATTERN.test(fieldName)) return null
  const trimmed = value.trimStart()
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null

  try {
    const parsed: ToolProgramPlainValue = JSON.parse(value)
    const sanitized = JSON.stringify(parsed, (key, nestedValue) =>
      typeof nestedValue === "string"
        ? sanitizeBridgeString(nestedValue, maxLength, key)
        : nestedValue,
    )
    return sanitized.length <= maxLength
      ? sanitized
      : truncateText(sanitized, maxLength)
  } catch {
    return null
  }
}

function sanitizeBridgeString(
  value: string,
  maxLength: number,
  fieldName = "",
): string {
  if (EMBEDDED_DATA_URL_PATTERN.test(value)) {
    return omittedLargeString("embedded data URL", value.length)
  }

  if (value.length <= maxLength) {
    return value
  }

  const sanitizedJsonText = sanitizeJsonTextField(value, maxLength, fieldName)
  if (sanitizedJsonText !== null) {
    return sanitizedJsonText
  }

  if (
    BASE64_FIELD_NAME_PATTERN.test(fieldName) &&
    looksLikeBase64Payload(value)
  ) {
    return omittedLargeString("large base64 string", value.length)
  }

  return truncateText(value, maxLength)
}

function buildExecutionSource(
  bridgeExtensions: ReadonlyArray<ToolProgramBridgeExtension>,
  programInput: Schema.Json | undefined,
  spawnScope: string,
  legacy: boolean,
): string {
  const bridgeGuestPaths = bridgeExtensions
    .map((extension) => extension.descriptor.guestPath)
    .filter((path) => path !== "__outerCommand" || !legacy)
  return [
    "(() => {",
    '"use strict";',
    `const __maxLogArgLength = ${MAX_LOG_ARGUMENT_LENGTH};`,
    `const __maxLogLineLength = ${MAX_LOG_LINE_LENGTH};`,
    "const __cryoCall = globalThis.__cryoCall;",
    "const __cryoSyncCall = globalThis.__cryoSyncCall;",
    "try { delete globalThis.__cryoCall; } catch {}",
    "try { delete globalThis.__cryoSyncCall; } catch {}",
    "try { delete globalThis.__cryoConsole; } catch {}",
    "const __log = (line) => { __cryoSyncCall('__outerLog', String(line)); };",
    "const __storeValue = (key, value) => { __cryoSyncCall('__outerStoreValue', JSON.stringify([key, value])); };",
    "const __loadValue = (key) => __cryoSyncCall('__outerLoadValue', String(key));",
    "const __showImage = (itemJson) => __cryoSyncCall('__outerShowImage', String(itemJson));",
    "const __observeOperation = (operationId, observation) => { __cryoSyncCall('__outerObserveOperation', JSON.stringify([operationId, observation === undefined ? 'observed' : observation])); };",
    "const __cancelOperation = (operationId, reason) => { __cryoSyncCall('__outerCancelOperation', JSON.stringify([operationId, reason])); };",
    "const __searchTools = (input) => __cryoSyncCall('__outerSearchTools', input === undefined ? '' : JSON.stringify(input));",
    "const __describeTool = (input) => __cryoSyncCall('__outerDescribeTool', input === undefined ? '' : JSON.stringify(input));",
    "const __listSources = (input) => __cryoSyncCall('__outerListSources', input === undefined ? '' : JSON.stringify(input));",
    "const __listNamespaces = (input) => __cryoSyncCall('__outerListNamespaces', input === undefined ? '' : JSON.stringify(input));",
    "Object.defineProperty(globalThis, '__outerRemainingBudget', {value: () => __cryoSyncCall('__outerBudget', '')});",
    "const __reading = (kind) => Number(__cryoSyncCall('__outerReading', String(kind)));",
    "const __invokeTool = (path, serialized) => { const operationId = __cryoSyncCall('__outerPrepareTool', JSON.stringify(serialized === undefined ? { path } : { path, serialized })); const raw = __cryoCall('__outerInvokeTool', operationId); raw.__outerOperationId = operationId; return raw; };",
    "const __invokeRegisteredBridge = (input) => { const operationId = __cryoSyncCall('__outerPrepareBridge', input === undefined ? '' : JSON.stringify(input)); const raw = __cryoCall('__outerInvokeRegisteredBridge', operationId); raw.__outerOperationId = operationId; return raw; };",
    "const __activeTimerCallbacks = new Map();",
    "const __setTimer = (callback, delay = 0) => {",
    "  if (typeof callback !== 'function') throw new Error('setTimeout callback must be a function');",
    "  const delayMs = delay === undefined ? 0 : Math.max(0, Math.trunc(Number(delay) || 0));",
    "  const timerId = Number(__cryoSyncCall('__outerAllocTimer', String(delayMs)));",
    "  __activeTimerCallbacks.set(timerId, callback);",
    "  __cryoCall('__outerWaitTimer', JSON.stringify({ timerId, delayMs })).then((fired) => {",
    "    const fn = __activeTimerCallbacks.get(timerId);",
    "    __activeTimerCallbacks.delete(timerId);",
    "    if (!fired || typeof fn !== 'function') return;",
    "    try { fn(); } catch (cause) { __log('Timer callback failed: ' + (cause && typeof cause === 'object' && typeof cause.message === 'string' ? cause.message : String(cause))); }",
    "  }, () => { __activeTimerCallbacks.delete(timerId); });",
    "  return timerId;",
    "};",
    "const __clearTimer = (timerId) => {",
    "  const id = timerId === undefined ? NaN : Math.trunc(Number(timerId));",
    "  __activeTimerCallbacks.delete(id);",
    "  __cryoSyncCall('__outerClearTimeout', String(id));",
    "};",
    "const __embeddedDataUrlPattern = /data:[^,\\s\"']*;base64,/i;",
    "const __base64FieldNamePattern = /(?:base64|blob|bytes|content|data|dataUrl|image|imageUrl|payload)/i;",
    "const __base64PayloadPattern = /^[A-Za-z0-9+/]+={0,2}$/;",
    "const __looksLikeBase64Payload = (value) => value.length % 4 === 0 && __base64PayloadPattern.test(value);",
    "const __omittedLargeString = (kind, length) => '[' + kind + ' omitted: ' + length + ' characters]';",
    "const __sanitizeBridgeString = (value, maxLength = __maxLogArgLength, key = '') => {",
    "  if (__embeddedDataUrlPattern.test(value)) return __omittedLargeString('embedded data URL', value.length);",
    "  if (value.length <= maxLength) return value;",
    "  if (__base64FieldNamePattern.test(String(key)) && __looksLikeBase64Payload(value)) return __omittedLargeString('large base64 string', value.length);",
    "  return value.slice(0, maxLength) + '\\n...[truncated ' + (value.length - maxLength) + ' characters]';",
    "};",
    "const __decodeBridgeJson = (raw) => raw === undefined ? undefined : JSON.parse(raw, (_key, value) => {",
    "  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.assign(Object.create(null), value);",
    "  return value;",
    "});",
    "const __blockedDataMembers = new Set(['__proto__', 'prototype', 'constructor']);",
    "const __dataPath = (parent, key) => /^[A-Za-z_$][\\w$]*$/.test(key) ? parent + '.' + key : parent + '[' + JSON.stringify(key) + ']';",
    "const __assertPlainData = (root, label, allowTopUndefined = false) => {",
    "  const ancestors = new WeakSet();",
    "  const fail = (code, path, message) => { throw new TypeError(label + ' contains invalid Tool Program data (' + code + ') at ' + path + ': ' + message); };",
    "  const visit = (value, path, depth, top) => {",
    "    if (depth > 32) fail('depth_exceeded', path, 'maximum depth is 32');",
    "    if (value === undefined) { if (top && allowTopUndefined) return; fail('nested_undefined', path, 'undefined is only an absent top-level argument'); }",
    "    if (value === null || typeof value === 'boolean' || typeof value === 'string') return;",
    "    if (typeof value === 'number') { if (!Number.isFinite(value)) fail('non_finite_number', path, 'numbers must be finite'); return; }",
    "    if (typeof value === 'bigint') fail('bigint_not_data', path, 'bigint is not plain data');",
    "    if (typeof value === 'symbol') fail('symbol_not_data', path, 'symbols are not plain data');",
    "    if (typeof value === 'function') fail('function_not_data', path, 'functions are not plain data');",
    "    if (typeof value !== 'object') fail('unsupported_value', path, 'unsupported value');",
    "    if (ancestors.has(value)) fail('cyclic_data', path, 'cycles are not plain data');",
    "    const prototype = Object.getPrototypeOf(value);",
    "    const descriptors = Object.getOwnPropertyDescriptors(value);",
    "    if (Array.isArray(value)) {",
    "      if (prototype !== Array.prototype) fail('non_plain_prototype', path, 'array prototype is not plain');",
    "      ancestors.add(value);",
    "      try {",
    "        for (let index = 0; index < value.length; index += 1) {",
    "          const descriptor = descriptors[String(index)]; const itemPath = path + '[' + index + ']';",
    "          if (!descriptor) fail('array_hole', itemPath, 'sparse arrays are not plain data');",
    "          if (descriptor.get || descriptor.set) fail('accessor_not_data', itemPath, 'accessors are not plain data');",
    "          visit(descriptor.value, itemPath, depth + 1, false);",
    "        }",
    "        for (const key of Object.keys(descriptors)) if (key !== 'length' && !/^(?:0|[1-9]\\d*)$/.test(key)) fail(__blockedDataMembers.has(key) ? 'blocked_member' : 'unsupported_value', __dataPath(path, key), 'arrays cannot carry named data members');",
    "      } finally { ancestors.delete(value); }",
    "      return;",
    "    }",
    "    if (prototype !== Object.prototype && prototype !== null) fail('non_plain_prototype', path, 'records must have a plain or null prototype');",
    "    const thenDescriptor = descriptors.then;",
    "    if (thenDescriptor && !thenDescriptor.get && !thenDescriptor.set && typeof thenDescriptor.value === 'function') fail('promise_not_data', path, 'promises and thenables are not plain data');",
    "    ancestors.add(value);",
    "    try {",
    "      for (const [key, descriptor] of Object.entries(descriptors)) {",
    "        const memberPath = __dataPath(path, key);",
    "        if (__blockedDataMembers.has(key)) fail('blocked_member', memberPath, 'member is blocked');",
    "        if (descriptor.get || descriptor.set) fail('accessor_not_data', memberPath, 'accessors are not plain data');",
    "        if (descriptor.value === undefined) continue;",
    "        visit(descriptor.value, memberPath, depth + 1, false);",
    "      }",
    "    } finally { ancestors.delete(value); }",
    "  };",
    "  visit(root, '$', 0, true);",
    "  return root;",
    "};",
    "const __formatLogArg = (value) => {",
    "  if (typeof value === 'string') return __sanitizeBridgeString(value);",
    "  try {",
    "    return __sanitizeBridgeString(JSON.stringify(value, (key, nestedValue) => typeof nestedValue === 'string' ? __sanitizeBridgeString(nestedValue, __maxLogArgLength, key) : nestedValue, 2));",
    "  } catch {",
    "    return __sanitizeBridgeString(String(value));",
    "  }",
    "};",
    "const __formatLogLine = (args) => __sanitizeBridgeString(args.map(__formatLogArg).join(' '), __maxLogLineLength);",
    "const __decodeMaybeJson = (raw) => __decodeBridgeJson(raw);",
    "const __NativePromise = Promise;",
    "const __toolPromiseStates = new WeakMap();",
    "const __stateOf = (value) => value && typeof value === 'object' ? __toolPromiseStates.get(value) : undefined;",
    "const __membersOf = (value) => [...(__stateOf(value)?.members || [])];",
    "const __rawPromiseOf = (value) => __stateOf(value)?.promise || value;",
    "const __unionMembers = (values) => [...new Set(values.flatMap(__membersOf))];",
    "const __makeToolPromiseState = (members = [], promise = undefined) => ({ members: new Set(members.filter(Boolean)), promise, observation: undefined, cancellationReason: undefined, cancellationExclusions: new Set(), dependents: new Set() });",
    "const __addMember = (state, operationId) => { if (!operationId || state.members.has(operationId)) return; state.members.add(operationId); if (state.observation) __observeOperation(operationId, state.observation); if (state.cancellationReason && !state.cancellationExclusions.has(operationId)) __cancelOperation(operationId, state.cancellationReason); for (const dependent of state.dependents) __addMember(dependent, operationId); };",
    "const __linkState = (source, dependent) => { if (!source || source === dependent || source.dependents.has(dependent)) return; source.dependents.add(dependent); for (const operationId of source.members) __addMember(dependent, operationId); };",
    "const __observeState = (state, observation) => { state.observation = state.observation === 'handled' || observation === 'handled' ? 'handled' : 'observed'; for (const operationId of state.members) __observeOperation(operationId, state.observation); };",
    "const __adoptMembers = (state, value) => { const source = __stateOf(value); if (source) __linkState(source, state); else for (const operationId of __membersOf(value)) __addMember(state, operationId); return __rawPromiseOf(value); };",
    "const __combinedState = (values) => { const state = __makeToolPromiseState(); for (const value of values) { const source = __stateOf(value); if (source) __linkState(source, state); else for (const operationId of __membersOf(value)) __addMember(state, operationId); } return state; };",
    "const __cancelState = (state, reason, exclusions = new Set()) => { if (!state) return; state.cancellationReason = reason; state.cancellationExclusions = exclusions; for (const operationId of state.members) if (!exclusions.has(operationId)) __cancelOperation(operationId, reason); };",
    "class __ToolPromise {",
    "  #promise;",
    "  constructor(operationIds, promise, state) { const nextState = state || __makeToolPromiseState(operationIds, promise); nextState.promise = promise; __toolPromiseStates.set(this, nextState); this.#promise = promise; }",
    "  #observe(observation = 'observed') { __observeState(__stateOf(this), observation); }",
    "  then(onFulfilled, onRejected) { if (typeof onRejected === 'function') this.#observe('handled'); const state = __makeToolPromiseState(); __linkState(__stateOf(this), state); const fulfilled = typeof onFulfilled === 'function' ? (value) => __adoptMembers(state, onFulfilled(value)) : undefined; const rejected = typeof onRejected === 'function' ? (error) => __adoptMembers(state, onRejected(error)) : undefined; const promise = this.#promise.then(fulfilled, rejected); state.promise = promise; return new __ToolPromise([], promise, state); }",
    "  catch(onRejected) { return this.then(undefined, onRejected); }",
    "  finally(onFinally) { const state = __makeToolPromiseState(); __linkState(__stateOf(this), state); const finalizer = typeof onFinally === 'function' ? () => __adoptMembers(state, onFinally()) : onFinally; const promise = this.#promise.finally(finalizer); state.promise = promise; return new __ToolPromise([], promise, state); }",
    "}",
    "const __callSite = () => {",
    "  const origin = new Error().stack;",
    "  return error => {",
    "    if (error instanceof Error && origin) error.stack = origin;",
    "    throw error;",
    "  };",
    "};",
    "const __wrapOperationPromise = (raw, transformed) => new __ToolPromise(raw && raw.__outerOperationId ? [raw.__outerOperationId] : [], transformed);",
    "const __cancelLosingMembers = (values, winnerIndex) => {",
    "  const winner = new Set(__membersOf(values[winnerIndex]));",
    "  for (let index = 0; index < values.length; index += 1) if (index !== winnerIndex) { const state = __stateOf(values[index]); if (state) __cancelState(state, 'race_lost', winner); else for (const operationId of __membersOf(values[index])) if (!winner.has(operationId)) __cancelOperation(operationId, 'race_lost'); }",
    "};",
    "const __nativeResolve = __NativePromise.resolve.bind(__NativePromise);",
    "const __nativeReject = __NativePromise.reject.bind(__NativePromise);",
    "const __nativeAll = __NativePromise.all.bind(__NativePromise);",
    "const __nativeAllSettled = __NativePromise.allSettled.bind(__NativePromise);",
    "const __nativeRace = __NativePromise.race.bind(__NativePromise);",
    "const __nativeAny = __NativePromise.any.bind(__NativePromise);",
    "Object.defineProperties(__NativePromise, {",
    "  resolve: { configurable: true, writable: true, value(value) { const members = __membersOf(value); const promise = __nativeResolve(__rawPromiseOf(value)); if (members.length === 0) return promise; const state = __combinedState([value]); state.promise = promise; return new __ToolPromise([], promise, state); } },",
    "  reject: { configurable: true, writable: true, value(value) { const members = __membersOf(value); const promise = __nativeReject(value); if (members.length === 0) return promise; const state = __combinedState([value]); state.promise = promise; return new __ToolPromise([], promise, state); } },",
    "  all: { configurable: true, writable: true, value(iterable) { const values = Array.from(iterable); const members = __unionMembers(values); if (members.length === 0) return __nativeAll(values); const state = __combinedState(values); const promise = __nativeAll(values.map(__rawPromiseOf)); state.promise = promise; return new __ToolPromise([], promise, state); } },",
    "  allSettled: { configurable: true, writable: true, value(iterable) { const values = Array.from(iterable); const members = __unionMembers(values); if (members.length === 0) return __nativeAllSettled(values); const state = __combinedState(values); const promise = __nativeAllSettled(values.map(__rawPromiseOf)); state.promise = promise; return new __ToolPromise([], promise, state); } },",
    "  race: { configurable: true, writable: true, value(iterable) { const values = Array.from(iterable); const members = __unionMembers(values); if (members.length === 0) return __nativeRace(values); const state = __combinedState(values); const tagged = values.map((value, index) => __nativeResolve(__rawPromiseOf(value)).then(result => ({ index, ok: true, result }), error => ({ index, ok: false, error }))); const promise = __nativeRace(tagged).then(outcome => { __cancelLosingMembers(values, outcome.index); if (outcome.ok) return outcome.result; throw outcome.error; }); state.promise = promise; return new __ToolPromise([], promise, state); } },",
    "  any: { configurable: true, writable: true, value(iterable) { const values = Array.from(iterable); const members = __unionMembers(values); if (members.length === 0) return __nativeAny(values); const state = __combinedState(values); const tagged = values.map((value, index) => __nativeResolve(__rawPromiseOf(value)).then(result => ({ index, result }))); const promise = __nativeAny(tagged).then(outcome => { __cancelLosingMembers(values, outcome.index); return outcome.result; }); state.promise = promise; return new __ToolPromise([], promise, state); } },",
    "});",
    "const __invokeSerialized = (fn, input) => { __assertPlainData(input, 'Tool Program bridge input', true); const raw = fn(input); return __wrapOperationPromise(raw, Promise.resolve(raw).then(__decodeMaybeJson, __callSite())); };",
    "let __workflowGraphIndex = 0;",
    ...(legacy
      ? [
          "const __makeToolsProxy = (path = []) => new Proxy(() => undefined, {",
          "  get(_target, prop) {",
          "    if (prop === 'then' || typeof prop === 'symbol') {",
          "      return undefined;",
          "    }",
          "    if (path.length === 0 && prop === 'search') {",
          "      return (input) => __invokeSerialized(__searchTools, input);",
          "    }",
          "    if (path.length === 0 && prop === 'describe') {",
          "      return {",
          "        tool: (input) => __invokeSerialized(__describeTool, input),",
          "      };",
          "    }",
          "    if (path.length === 0 && prop === 'outer') {",
          "      return {",
          "        sources: {",
          "          list: (input) => __invokeSerialized(__listSources, input),",
          "        },",
          "        namespaces: {",
          "          list: (input) => __invokeSerialized(__listNamespaces, input),",
          "        },",
          "      };",
          "    }",
          "    return __makeToolsProxy([...path, String(prop)]);",
          "  },",
          "  ownKeys() {",
          "    const admitted = JSON.parse(__cryoSyncCall('__outerToolNames', path.join('.')));",
          "    return path.length === 0 ? [...new Set(['search', 'describe', 'outer', ...admitted])] : admitted;",
          "  },",
          "  getOwnPropertyDescriptor(_target, prop) {",
          "    if (typeof prop !== 'string') return undefined;",
          "    if (!(path.length === 0 && ['search', 'describe', 'outer'].includes(prop)) && (prop.includes('.') || __cryoSyncCall('__outerToolListed', [...path, prop].join('.')) !== '1')) return undefined;",
          "    return { enumerable: true, configurable: true };",
          "  },",
          "  apply(_target, _thisArg, args) {",
          "    if (path.length === 0) {",
          "      throw new Error('Pathless tool call. Use tools.search({ query }) to find a callable path, then call tools.<path>(args).');",
          "    }",
          "    const toolPath = ['tools', ...path].join('.');",
          "    let payload = args.length > 0 ? args[0] : undefined;",
          "    __assertPlainData(payload, 'Hidden tool argument', true);",
          "    if (toolPath === 'tools.tool.tool.create_task' && __outerSpawnScope.startsWith('event-') && Array.isArray(payload?.nodes)) {",
          "      const key = payload.key === undefined ? 'graph-' + (++__workflowGraphIndex) : payload.key;",
          "      if (typeof key === 'string' && key.trim()) payload = {...payload,key:__outerSpawnScope + '-' + key};",
          "    }",
          "    const options = args.length > 1 ? args[1] : undefined;",
          "    if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) throw new TypeError(toolPath + '(input, options) takes an options object as its second argument.');",
          "    if (options !== undefined && options.place !== undefined) {",
          "      if (typeof globalThis.__outerToolInPlace !== 'function') throw new Error(toolPath + ' cannot be called in another place from this program.');",
          "      return globalThis.__outerToolInPlace(payload === undefined ? { path: toolPath, place: options.place } : { path: toolPath, input: payload, place: options.place });",
          "    }",
          "    const serialized = payload === undefined ? undefined : JSON.stringify(payload);",
          "    const raw = __invokeTool(toolPath, serialized);",
          "    return __wrapOperationPromise(raw, Promise.resolve(raw).then(__decodeMaybeJson, __callSite()));",
          "  },",
          "});",
          "globalThis.tools = __makeToolsProxy();",
        ]
      : [programToolsSource]),
    webGlobalsSource,
    `const __registeredBridgePaths = ${JSON.stringify(bridgeGuestPaths)};`,
    "const __llmCall = (invokeBridge) => (prompt, options) => {",
    "  if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) throw new TypeError('llm(prompt, options) takes an options object as its second argument.');",
    "  return invokeBridge({ ...(options || {}), prompt }).catch((error) => {",
    "    const refusal = /^(llm_[a-z_]+): /.exec(String(error && error.message));",
    "    if (refusal && error && typeof error === 'object') error.code = refusal[1];",
    "    throw error;",
    "  });",
    "};",
    "const __readCall = (invokeBridge) => (path, options) => {",
    "  if (typeof path !== 'string' || path.trim().length === 0) throw new TypeError('read(path, options) takes the path of a file in this Task\\'s place.');",
    "  if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) throw new TypeError('read(path, options) takes an options object as its second argument.');",
    "  return invokeBridge({ ...(options || {}), path });",
    "};",
    "const __runCall = (invokeBridge) => (command, options) => {",
    "  if (typeof command !== 'string' || command.trim().length === 0) throw new TypeError('run(command, options) takes a shell command.');",
    "  if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) throw new TypeError('run(command, options) takes an options object as its second argument.');",
    "  return invokeBridge({ ...(options || {}), command });",
    "};",
    "const __writeCall = (invokeBridge) => (path, content, options) => {",
    "  if (typeof path !== 'string' || path.trim().length === 0) throw new TypeError('write(path, content, options) takes the path of a file.');",
    "  if (typeof content !== 'string') throw new TypeError('write(path, content, options) takes the file\\'s text as its second argument.');",
    "  if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) throw new TypeError('write(path, content, options) takes an options object as its third argument.');",
    "  return invokeBridge({ ...(options || {}), path, content }).then(() => undefined);",
    "};",
    "for (const __bridgePath of __registeredBridgePaths) {",
    legacy
      ? "  if (__bridgePath.startsWith('__') && __bridgePath !== '__outerToolInPlace') continue;"
      : "  if (__bridgePath.startsWith('__')) continue;",
    ...(!legacy ? ["  if (__bridgePath === 'run') continue;"] : []),
    "  const __segments = __bridgePath.split('.');",
    "  let __target = globalThis;",
    "  for (const __segment of __segments.slice(0, -1)) {",
    "    if (!Object.prototype.hasOwnProperty.call(__target, __segment)) Object.defineProperty(__target, __segment, { value: Object.create(null), enumerable: true });",
    "    __target = __target[__segment];",
    "  }",
    "  const __leaf = __segments[__segments.length - 1];",
    "  const __invokeBridge = (input) => __invokeSerialized(__invokeRegisteredBridge, input === undefined ? { path: __bridgePath } : { path: __bridgePath, input });",
    "  Object.defineProperty(__target, __leaf, { enumerable: true, value: __bridgePath === 'llm' ? __llmCall(__invokeBridge) : __bridgePath === 'read' ? __readCall(__invokeBridge) : __bridgePath === 'run' ? __runCall(__invokeBridge) : __bridgePath === 'write' ? __writeCall(__invokeBridge) : __invokeBridge });",
    "}",
    "globalThis.console = {",
    "  log: (...args) => __log(__formatLogLine(args)),",
    "  info: (...args) => __log(__formatLogLine(args)),",
    "  warn: (...args) => __log(__formatLogLine(args)),",
    "  error: (...args) => __log(__formatLogLine(args)),",
    "};",
    "globalThis.store = (key, value) => {",
    "  if (typeof key !== 'string' || !/^[^{}\\s]+$/.test(key)) throw new TypeError('store(key, value) needs a non-empty string key without spaces or braces, so a value reference in the final text can name it.');",
    "  if (value === undefined) throw new TypeError('store(key, value) needs a JSON value.');",
    "  __assertPlainData(value, 'Stored value');",
    "  __storeValue(key, JSON.stringify(value));",
    "};",
    "globalThis.load = (key) => {",
    "  if (typeof key !== 'string' || key.length === 0) throw new TypeError('load(key) needs a non-empty string key.');",
    "  const raw = __loadValue(key);",
    "  return raw === undefined ? undefined : JSON.parse(raw);",
    "};",
    "const __imageCall = (invokeBridge) => (pathOrEntry, options) => {",
    "  if (typeof pathOrEntry === 'string') {",
    "    if (pathOrEntry.trim().length === 0) throw new TypeError('image(pathOrEntry, options) takes a non-empty file path or a tool-returned file entry.');",
    "    if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) throw new TypeError('image(path, options) takes an options object as its second argument.');",
    "    if (!__registeredBridgePaths.includes('__outerImage')) throw new Error('image(path) is unavailable in this program: it has no place.');",
    "    return invokeBridge({ ...(options || {}), path: pathOrEntry }).then(() => undefined);",
    "  }",
    `  if (pathOrEntry === null || typeof pathOrEntry !== 'object' || pathOrEntry.type !== 'file' || typeof pathOrEntry.path !== 'string') throw new TypeError('image(pathOrEntry) takes a file path or a file a tool returned with type "file".');`,
    `  if (!/^image\\/(png|jpeg|gif|webp)$/.test(String(pathOrEntry.mimeType))) throw new TypeError('image(pathOrEntry) shows only PNG, JPEG, GIF and WebP images; ' + pathOrEntry.path + ' is ' + pathOrEntry.mimeType + '. Read it with run() or attach it with tools.tasks.sendMessage.');`,
    `  const refused = __showImage(JSON.stringify({ type: 'input_image', imageUrl: ${JSON.stringify(TOOL_FILE_REFERENCE_PREFIX)} + pathOrEntry.path, mime: pathOrEntry.mimeType, bytes: typeof pathOrEntry.bytes === 'number' ? pathOrEntry.bytes : 0 }));`,
    "  if (typeof refused === 'string') throw new TypeError(refused);",
    "};",
    "globalThis.image = __imageCall((input) => __invokeSerialized(__invokeRegisteredBridge, { path: '__outerImage', input }));",
    "globalThis.setTimeout = (callback, delay = 0) => __setTimer(callback, delay);",
    "const __NativeDate = Date;",
    "globalThis.Date = new Proxy(__NativeDate, {",
    "  construct: (target, args, newTarget) => Reflect.construct(target, args.length === 0 ? [__reading('clock')] : args, newTarget),",
    "  apply: () => new __NativeDate(__reading('clock')).toString(),",
    "  get: (target, prop, receiver) => prop === 'now' ? () => __reading('clock') : Reflect.get(target, prop, receiver),",
    "});",
    "let __randomState;",
    "Math.random = () => {",
    "  if (__randomState === undefined) __randomState = __reading('seed') >>> 0;",
    "  __randomState = (__randomState + 0x6D2B79F5) >>> 0;",
    "  let mixed = Math.imul(__randomState ^ (__randomState >>> 15), __randomState | 1);",
    "  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);",
    "  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;",
    "};",
    "globalThis.clearTimeout = (timerId) => __clearTimer(timerId);",
    "globalThis.fetch = (..._args) => {",
    "  throw new Error('fetch is not available in code mode');",
    "};",
    "const __freezeInput = value => { if (value && typeof value === 'object') { for (const child of Object.values(value)) __freezeInput(child); Object.freeze(value); } return value; };",
    `Object.defineProperty(globalThis, '__outerSpawnScope', {value:${JSON.stringify(spawnScope)}});`,
    `Object.defineProperty(globalThis, 'input', {value:__freezeInput(JSON.parse(${JSON.stringify(JSON.stringify(programInput ?? null))}))});`,
    "})();",
  ].join("\n")
}

const ALLOWED_SHOWN_IMAGE_MIME = /^image\/(?:png|jpeg|gif|webp)$/u

const decodeShownImage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ...ToolProgramInputImageContent.fields,
      mime: Schema.String.check(Schema.isPattern(ALLOWED_SHOWN_IMAGE_MIME)),
      bytes: Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(TOOL_RESULT_IMAGE_MAX_BYTES),
      ),
    }),
  ),
)

function byteCount(bytes: number): string {
  return String(bytes).replace(/\B(?=(\d{3})+(?!\d))/gu, ",")
}

function shownImageRefusal(
  execution: ToolProgramExecutionState,
  shown: ToolProgramInputImageContent & { readonly bytes: number },
): string | undefined {
  const path = shown.imageUrl.slice(TOOL_FILE_REFERENCE_PREFIX.length)
  if (execution.modelMedia.some((item) => item.imageUrl === shown.imageUrl))
    return undefined
  if (execution.modelMedia.length >= TOOL_RESULT_IMAGES_MAX)
    return `image(pathOrEntry) shows at most ${TOOL_RESULT_IMAGES_MAX} images with one program's result, so ${path} was not shown. Return its path, or show it from another program.`
  if (
    execution.modelMediaBytes + shown.bytes >
    TOOL_RESULT_IMAGES_MAX_TOTAL_BYTES
  )
    return `image(pathOrEntry) shows at most ${byteCount(TOOL_RESULT_IMAGES_MAX_TOTAL_BYTES)} bytes of images with one program's result, and ${path} would bring it to ${byteCount(execution.modelMediaBytes + shown.bytes)}, so it was not shown. Return its path, or show it from another program.`
  return undefined
}

function registerShownImage(
  execution: ToolProgramExecutionState,
  shown: ToolProgramInputImageContent & { readonly bytes: number },
): string | undefined {
  const refusal = shownImageRefusal(execution, shown)
  if (refusal !== undefined) return refusal
  if (execution.modelMedia.some((item) => item.imageUrl === shown.imageUrl)) {
    return undefined
  }
  execution.modelMediaBytes += shown.bytes
  appendExecutionModelMedia(execution, [
    { type: "input_image", imageUrl: shown.imageUrl, mime: shown.mime },
  ])
  return undefined
}

function registerShownProgramImage(
  execution: ToolProgramExecutionState,
  value: unknown,
): string | undefined {
  if (
    !Schema.is(ProgramImageResult)(value) ||
    !ALLOWED_SHOWN_IMAGE_MIME.test(value.mimeType) ||
    value.bytes > TOOL_RESULT_IMAGE_MAX_BYTES
  ) {
    return "image(pathOrEntry) requires a valid PNG, JPEG, GIF, or WebP file reference within the image byte limit."
  }
  return registerShownImage(execution, {
    type: "input_image",
    imageUrl: `${TOOL_FILE_REFERENCE_PREFIX}${value.path}`,
    mime: value.mimeType,
    bytes: value.bytes,
  })
}

function failShownProgramImage(
  effects: ProgramEffects,
  operationId: string,
  refusal: string,
): string {
  const message = TOOL_PROGRAM_REFUSAL_PREFIX.test(refusal)
    ? refusal
    : `image_refused: ${refusal}`
  effects.failed(
    operationId,
    normalizeToolProgramFailure({
      source: "tool_refusal",
      declaredCode: "image_refused",
      declaredMessage: message,
    }),
  )
  return message
}

function containsEmbeddedDataUrl(value: ToolProgramPlainValue): boolean {
  const pending = [value]
  while (pending.length > 0) {
    const current = pending.pop()
    if (Predicate.isString(current)) {
      if (EMBEDDED_DATA_URL_PATTERN.test(current)) return true
      continue
    }
    if (Array.isArray(current)) {
      pending.push(...current)
      continue
    }
    if (!Predicate.isObject(current)) continue
    pending.push(...Object.values(current))
  }
  return false
}

function appendExecutionModelMedia(
  execution: ToolProgramExecutionState,
  media: ToolProgramInputImageContent[],
) {
  if (media.length === 0) return

  const seen = new Set(execution.modelMedia.map((item) => item.imageUrl))

  for (const item of media) {
    if (seen.has(item.imageUrl)) continue
    seen.add(item.imageUrl)
    execution.modelMedia.push(item)
  }
  execution.updatedAt = currentIsoTimestamp()
}

const decodeCryoResultEnvelope = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ value: Schema.Unknown })),
)

const decodeCryoErrorEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
      stack: Schema.optionalKey(Schema.String),
    }),
  ),
)

const decodeTwoStrings = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
)

const decodePrepareToolPayload = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      serialized: Schema.optionalKey(Schema.String),
    }),
  ),
)

const decodeWaitTimerPayload = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      timerId: Schema.Finite,
      delayMs: Schema.Finite,
    }),
  ),
)

class GuestScriptError extends Error {
  readonly headline: string
  constructor(headline: string, message: string) {
    super(message)
    this.name = "GuestScriptError"
    this.headline = headline
  }
}

function hasStructuredGuestPrefix(message: string): boolean {
  return (
    TOOL_PROGRAM_REFUSAL_PREFIX.test(message) ||
    llmRefusalCodeOf(message) !== undefined ||
    message.startsWith("interrupted: ") ||
    message.startsWith("unhandled_tool_rejection: ") ||
    TOOL_CALL_LIMIT_REFUSAL.test(message)
  )
}

function formatCryoHeadline(envelope: {
  readonly name?: string
  readonly message?: string
}): string {
  const name = envelope.name?.trim() ?? ""
  const message = envelope.message ?? ""
  if (name && message) {
    if (hasStructuredGuestPrefix(message) || message.startsWith(`${name}:`)) {
      return message
    }
    return `${name}: ${message}`
  }
  return message || name
}

function formatCryoError(raw: string): string {
  const parsed = decodeCryoErrorEnvelope(raw)
  if (Option.isSome(parsed)) {
    const headline = formatCryoHeadline(parsed.value)
    const stack = parsed.value.stack ?? ""
    if (headline && stack) {
      return stack.includes(headline) ? stack : `${headline}\n${stack}`
    }
    if (headline) return headline
    if (stack) return stack
  }
  return raw || "Tool Program execution failed."
}

function cryoExecutionError(
  raw: string,
  execution: ToolProgramExecutionState,
): Error {
  const normalized = normalizeExecutionError(formatCryoError(raw), execution)
  if (
    normalized === TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE ||
    normalized.startsWith("Code mode execution timed out after ")
  ) {
    return new Error(normalized)
  }
  const parsed = decodeCryoErrorEnvelope(raw)
  if (Option.isNone(parsed)) {
    return new Error(normalized)
  }
  const headline =
    formatCryoHeadline(parsed.value) ||
    "Error: Non-error value thrown in Tool Program."
  return new GuestScriptError(headline, normalized)
}

function runHostSyncCall<T>(
  execution: ToolProgramExecutionState,
  action: () => T,
): T {
  try {
    return action()
  } catch (cause) {
    execution.syncBridgeFault = toError(cause)
    throw new Error(TOOL_PROGRAM_BRIDGE_ERROR_MESSAGE, { cause })
  }
}

type CryoResultState = {
  settled: boolean
  value: ToolProgramPlainValue
  error: ToolProgramPlainValue
  rawError?: string
}

function readCryoResultState(vm: CryoWasmVm): CryoResultState {
  const status = vm.status()
  if (status === CRYO_STATUS.PENDING || status === CRYO_STATUS.IDLE) {
    return {
      settled: false,
      value: undefined,
      error: undefined,
    }
  }
  if (status === CRYO_STATUS.COMPLETED) {
    const raw = vm.resultText()
    const value = raw.length === 0 ? null : decodeCryoResultEnvelope(raw).value
    return {
      settled: true,
      value,
      error: undefined,
    }
  }
  const rawError = vm.resultText()
  return {
    settled: true,
    value: undefined,
    error: formatCryoError(rawError),
    rawError,
  }
}

function requestSteeringYield(execution: ToolProgramExecutionState) {
  if (execution.steering || !isToolProgramLiveStatus(execution.status)) return
  execution.steering = true
  suspendToolProgramActiveClock(execution)
  for (const notify of execution.steeringWaiters) notify()
  signalActivity(execution)
}

async function waitForSteeringDecision(execution: ToolProgramExecutionState) {
  while (
    execution.steering &&
    !execution.terminated &&
    execution.admissionOpen
  ) {
    await new Promise<void>((resolve) => {
      execution.activityWaiters.add(resolve)
    })
  }
  if (execution.terminated || !execution.admissionOpen)
    throw new Error("Execution terminated")
}

async function waitForResultOrSteering(
  execution: ToolProgramExecutionState,
  timeoutMs: number,
) {
  if (
    execution.steering ||
    execution.currentPause?.state.authority === "model"
  ) {
    return
  }
  let notify: () => void
  const yielded = new Promise<void>((resolve) => {
    notify = resolve
    execution.steeringWaiters.add(resolve)
  })
  try {
    await raceWithTimeout(Promise.race([execution.promise, yielded]), timeoutMs)
  } finally {
    execution.steeringWaiters.delete(notify!)
  }
}

function signalActivity(execution: ToolProgramExecutionState) {
  const waiters = Array.from(execution.activityWaiters)
  execution.activityWaiters.clear()
  for (const waiter of waiters) {
    waiter()
  }
}

function cancelExecutionActivity(execution: ToolProgramExecutionState) {
  for (const activeTimer of execution.activeTimers.values()) {
    clearTimeout(activeTimer.timer)
  }
  execution.activeTimers.clear()
  signalActivity(execution)
}

async function waitForActivity(
  execution: ToolProgramExecutionState,
): Promise<void> {
  if (execution.terminated) {
    throw new Error("Execution terminated")
  }

  const remainingMs = remainingToolProgramActiveTimeMs(execution)
  if (remainingMs <= 0) {
    throw new Error(timeoutMessage(execution.activeTimeoutMs))
  }

  await new Promise<void>((resolve) => {
    const onActivity = () => {
      clearTimeout(timeout)
      resolve()
    }

    const timeout = setTimeout(() => {
      execution.activityWaiters.delete(onActivity)
      resolve()
    }, remainingMs)

    execution.activityWaiters.add(onActivity)
  })

  if (execution.terminated) {
    throw new Error("Execution terminated")
  }

  if (toolProgramActiveTimeoutExceeded(execution)) {
    throw new Error(timeoutMessage(execution.activeTimeoutMs))
  }
}

async function waitForActivityWithin(
  execution: ToolProgramExecutionState,
  timeoutMs: number,
): Promise<void> {
  if (timeoutMs <= 0) return

  await new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      execution.activityWaiters.delete(onActivity)
      resolve()
    }
    const onActivity = () => finish()
    const timeout = setTimeout(finish, timeoutMs)
    execution.activityWaiters.add(onActivity)
  })
}

function cleanupExecution(execution: ToolProgramExecutionState) {
  cancelExecutionActivity(execution)

  for (const deferred of execution.pendingDeferreds) {
    deferred.markSettled()
  }
  execution.pendingDeferreds.clear()
  execution.pendingSettlements.length = 0

  execution.vm?.requestInterrupt()
  execution.vm = undefined
}

function parseJsonPlainInput(raw: string): ToolProgramPlainValue {
  if (raw.length === 0) return undefined
  const value: unknown = JSON.parse(raw)
  const copied = copyToolProgramPlainData({
    value,
    mode: "inbound_argument",
  })
  if (!copied.ok) {
    throw new Error(
      `Tool Program bridge input contains invalid data at ${copied.failure.path}: ${copied.failure.message}`,
    )
  }
  return copied.value
}

function createPendingCall(
  execution: ToolProgramExecutionState,
  callId: number,
): PendingToolProgramCall {
  let resolveSettled = () => {}
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve
  })
  const pending: PendingToolProgramCall = {
    callId,
    settled,
    isSettled: false,
    markSettled() {
      if (pending.isSettled) return
      pending.isSettled = true
      execution.pendingDeferreds.delete(pending)
      holdActiveClockWhileWaitingOutside(execution)
      resolveSettled()
      signalActivity(execution)
    },
  }
  execution.pendingDeferreds.add(pending)
  holdActiveClockWhileWaitingOutside(execution)
  return pending
}

function enqueueCryoSettlement(
  execution: ToolProgramExecutionState,
  settlement: PendingCryoSettlement,
) {
  execution.pendingSettlements.push(settlement)
  signalActivity(execution)
}

function parseSerializedBridgeInput(
  serialized: string | undefined,
): UnknownRecordData | undefined {
  if (serialized === undefined || serialized.length === 0) return undefined
  const value: ToolProgramPlainValue = JSON.parse(serialized)
  const copied = copyToolProgramPlainData({
    value,
    mode: "inbound_argument",
  })
  if (!copied.ok) {
    throw new Error(
      `Tool Program bridge input contains invalid data (${copied.failure.code}) at ${copied.failure.path}: ${copied.failure.message}`,
    )
  }
  const result = copied.value
  if (result === undefined) return undefined
  const decoded = Schema.decodeUnknownOption(UnknownRecordSchema)(result)
  if (Option.isNone(decoded)) {
    throw new Error("Tool Program tool arguments must be a plain record.")
  }
  return decoded.value
}

function registerDeferredOperation(input: {
  execution: ToolProgramExecutionState
  kind: ToolProgramOperationKind
  traceSlotId?: string
}) {
  const operationId = `operation:${input.execution.nextOperationIndex++}`
  input.execution.operationRecords.set(operationId, {
    record: {
      operationId,
      controllerId: input.execution.parentToolCallId,
      parentCallId: input.execution.parentToolCallId,
      kind: input.kind,
      lifecycle: "queued",
      observation: "unobserved",
      admittedAt: currentIsoTimestamp(),
      traceSlotId: input.traceSlotId ?? operationId,
    },
    abortController: new AbortController(),
  })
  input.execution.signalFirstActivity()
  if (!input.execution.admissionOpen) {
    const operation = requireOperation(input.execution, operationId)
    transitionOperation(operation, {
      kind: "cancel",
      at: currentIsoTimestamp(),
      reason: input.execution.terminated ? "terminated" : "parent_failed",
    })
    transitionOperation(operation, {
      kind: "acknowledge_cancellation",
      at: currentIsoTimestamp(),
    })
  }
  return operationId
}

const TOOL_CALL_LIMIT_REFUSAL =
  /Tool Program exceeded its tool-call limit of \d+\./u

function toolCallLimitRefusal(maxToolCalls: number) {
  return `Tool Program exceeded its tool-call limit of ${maxToolCalls}.`
}

function admitToolCall(
  execution: ToolProgramExecutionState,
  maxToolCalls: number,
) {
  if (execution.admittedToolCalls >= maxToolCalls)
    throw new Error(toolCallLimitRefusal(maxToolCalls))
  execution.admittedToolCalls += 1
}

function operationFailureKind(
  cause: unknown,
): ToolProgramPublicDiagnostic["kind"] {
  return TOOL_CALL_LIMIT_REFUSAL.test(toErrorMessage(cause))
    ? "resource_limit_exceeded"
    : "tool_defect"
}

function requireOperation(
  execution: ToolProgramExecutionState,
  operationId: string,
) {
  const operation = execution.operationRecords.get(operationId)
  if (!operation) {
    throw new Error(`Unknown supervised operation ${operationId}.`)
  }
  return operation
}

function transitionOperation(
  operation: SupervisedToolProgramOperation,
  transition: Parameters<typeof transitionToolProgramOperation>[1],
) {
  operation.record = Effect.runSync(
    transitionToolProgramOperation(operation.record, transition),
  )
}

function startOperation(
  execution: ToolProgramExecutionState,
  operationId: string,
) {
  const operation = requireOperation(execution, operationId)
  if (
    operation.record.lifecycle !== "queued" ||
    execution.abortController.signal.aborted
  ) {
    if (operation.record.lifecycle !== "queued") {
      throw new Error("Tool Program operation admission was closed.")
    }
    transitionOperation(operation, {
      kind: "cancel",
      at: currentIsoTimestamp(),
      reason: execution.terminated ? "terminated" : "parent_failed",
    })
    transitionOperation(operation, {
      kind: "acknowledge_cancellation",
      at: currentIsoTimestamp(),
    })
    throw new Error("Tool Program operation scope is closed.")
  }
  transitionOperation(operation, {
    kind: "start",
    at: currentIsoTimestamp(),
  })
  return AbortSignal.any([
    execution.abortController.signal,
    operation.abortController.signal,
  ])
}

function completeOperation(
  execution: ToolProgramExecutionState,
  operationId: string,
) {
  const operation = requireOperation(execution, operationId)
  if (operation.record.lifecycle === "running") {
    transitionOperation(operation, {
      kind: "complete",
      at: currentIsoTimestamp(),
    })
  } else if (operation.record.lifecycle === "cancelling") {
    transitionOperation(operation, {
      kind: "acknowledge_cancellation",
      at: currentIsoTimestamp(),
    })
  }
}

function failOperation(
  execution: ToolProgramExecutionState,
  operationId: string,
  kind: ToolProgramPublicDiagnostic["kind"] = "tool_defect",
) {
  const operation = requireOperation(execution, operationId)
  if (
    operation.record.lifecycle === "queued" ||
    operation.record.lifecycle === "running"
  ) {
    transitionOperation(operation, {
      kind: "fail",
      at: currentIsoTimestamp(),
      diagnostic: publicDiagnostic({
        kind,
        code: "TOOL_PROGRAM_OPERATION_FAILED",
        message: "A supervised Tool Program operation failed.",
      }),
    })
  } else if (operation.record.lifecycle === "cancelling") {
    transitionOperation(operation, {
      kind: "acknowledge_cancellation",
      at: currentIsoTimestamp(),
    })
  }
}

function cancelOperation(
  execution: ToolProgramExecutionState,
  operationId: string,
  reason:
    | "race_lost"
    | "parent_failed"
    | "timeout"
    | "terminated"
    | "process_teardown"
    | "pause_lease_expired",
) {
  const operation = requireOperation(execution, operationId)
  if (
    operation.record.lifecycle !== "queued" &&
    operation.record.lifecycle !== "running"
  ) {
    return
  }
  const wasQueued = operation.record.lifecycle === "queued"
  transitionOperation(operation, {
    kind: "cancel",
    at: currentIsoTimestamp(),
    reason,
  })
  operation.abortController.abort(reason)
  if (wasQueued) {
    transitionOperation(operation, {
      kind: "acknowledge_cancellation",
      at: currentIsoTimestamp(),
    })
  }
}

function closeOperationScope(
  execution: ToolProgramExecutionState,
  reason:
    | "parent_failed"
    | "timeout"
    | "terminated"
    | "process_teardown"
    | "pause_lease_expired",
) {
  execution.admissionOpen = false
  for (const operation of execution.operationRecords.values()) {
    if (
      operation.record.lifecycle !== "queued" &&
      operation.record.lifecycle !== "running"
    ) {
      continue
    }
    cancelOperation(execution, operation.record.operationId, reason)
  }
}

async function drainOperationAcknowledgements(
  execution: ToolProgramExecutionState,
) {
  while (execution.pendingDeferreds.size > 0) {
    const pending = [...execution.pendingDeferreds].map((deferred) =>
      deferred.settled.catch(() => undefined),
    )
    await Promise.all(pending)
  }
  const nonterminal = [...execution.operationRecords.values()].filter(
    ({ record }) =>
      record.lifecycle === "queued" ||
      record.lifecycle === "running" ||
      record.lifecycle === "cancelling",
  )
  if (nonterminal.length > 0) {
    throw new Error(
      `Tool Program operation drain left ${nonterminal.length} nonterminal operation(s).`,
    )
  }
}

function checkExecutionGuards(execution: ToolProgramExecutionState) {
  if (execution.terminated) {
    throw new Error("Execution terminated")
  }

  const diverged = execution.replay.diverged()
  if (diverged !== undefined) throw new Error(diverged)

  if (toolProgramActiveTimeoutExceeded(execution)) {
    throw new Error(timeoutMessage(execution.activeTimeoutMs))
  }
}

function applyPendingSettlements(input: {
  vm: CryoWasmVm
  execution: ToolProgramExecutionState
}) {
  const { vm, execution } = input
  while (execution.pendingSettlements.length > 0) {
    checkExecutionGuards(execution)
    const next = execution.pendingSettlements.shift()
    if (!next) break
    if (vm.status() !== CRYO_STATUS.PENDING) {
      continue
    }
    if (next.kind === "resolveUndefined") {
      vm.resolveCallString(next.callId, undefined)
    } else if (next.kind === "resolveString") {
      vm.resolveCallString(next.callId, next.value)
    } else if (next.kind === "resolveJson") {
      vm.resolveCall(next.callId, { hasValue: true, json: next.value })
    } else {
      vm.rejectCall(next.callId, next.message)
    }
    checkExecutionGuards(execution)
  }
  if (vm.status() === CRYO_STATUS.PENDING) {
    checkExecutionGuards(execution)
    vm.drainJobs()
    checkExecutionGuards(execution)
  }
}

function programSourceDigest(code: string): string {
  return createHash("sha256").update(code).digest("hex")
}

const workflowWake = buildGuestProgramSource(
  [
    'if(input.dependencyResults.some(step=>step.outcome!=="succeeded")) await store("__outerWorkflowFailed",true);',
    'if(await load("__outerWorkflowFailed"))throw new Error("A workflow dependency failed.");',
    'return input.running.length > 0 ? "Waiting for the remaining workflow steps." : "Workflow steps completed.";',
  ].join("\n"),
)
const workflowInput = Schema.decodeUnknownOption(
  Schema.Struct({
    taskId: Schema.String,
    goalRef: Schema.Json,
    dependencyResults: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    trigger: Schema.optionalKey(
      Schema.Struct({ key: Schema.String, event: TaskTriggerEventSchema }),
    ),
  }),
)

function canRestoreProgramSnapshot(
  snapshot: ProgramReplaySnapshot | undefined,
  sourceSha256: string,
): snapshot is ProgramReplaySnapshot {
  return (
    snapshot !== undefined &&
    snapshot.format === "cryo-v1" &&
    snapshot.sourceSha256 === sourceSha256 &&
    supportsCryoSnapshot(snapshot.wasmSha256)
  )
}

type ActiveInFlightCallEntry = {
  readonly callId: number
  readonly callIndex: number
  readonly operationId: string
  readonly bridgeKind: "tool" | "registered_bridge"
  readonly path: string
  readonly input: Schema.Json | undefined
  readonly pending: PendingToolProgramCall
  readonly preparedArgs?: UnknownRecordData
  readonly bridgeInvocation?: Schema.Schema.Type<
    typeof ToolProgramRegisteredBridgeInvocation
  >
  admitted: boolean
}

const completedResultLimit = "outer.program.completed-result-limit.v1"
function completedWithoutValue(outcome: ProgramReplayOutcome | undefined) {
  return (
    outcome?.kind === "threw" &&
    !outcome.denied &&
    outcome.message === completedResultLimit
  )
}

function restoreProgramEffects(
  { replay, effects }: Pick<ToolProgramExecutionState, "replay" | "effects">,
  resolve: (path: string) => CatalogEntry | undefined,
) {
  const snapshot = replay.snapshot
  if (!snapshot) return
  for (const call of snapshot.inFlightCalls) {
    const prior = replay.previous(call.callIndex)
    if (!prior || prior.path !== call.path) continue
    const { path, operationId } = call
    const outcome = prior.outcome
    if (call.bridgeKind === "tool") {
      if (resolve(path)?.tool.effects === "read_only") continue
      effects.begin(operationId, path)
      if (
        outcome?.kind === "value" &&
        Schema.is(CodeModeProgramToolResult)(outcome.value)
      ) {
        const { status, result } = outcome.value
        if (status === "completed" && result.ok) effects.completed(operationId)
        if (
          !result.ok &&
          (result.error.code.toLowerCase() === "permission_denied" ||
            taskRefusal(path, result) !== undefined)
        )
          effects.refused(operationId)
      }
    } else {
      const job =
        path === "__outerJob" && Schema.is(ProgramJobInputSchema)(call.input)
          ? call.input
          : undefined
      if (!bridgeOperationNames.has(path) && path !== "__outerJob")
        effects.begin(operationId, "retired_operation")
      effects.bridge(
        operationId,
        path,
        job?.kind,
        job && "receiptId" in job && typeof job.receiptId === "string"
          ? job.receiptId
          : undefined,
      )
      if (outcome?.kind === "value")
        effects.returned(operationId, path, outcome.value)
    }
    if (completedWithoutValue(outcome)) effects.completed(operationId)
    if (outcome?.kind === "threw" && outcome.denied)
      effects.refused(operationId)
  }
}

async function runQuickJsProgramExecution(input: {
  modules?: CapturedModules
  programExecutionId: string
  code: string
  programInput: Schema.Json | undefined
  catalog: CatalogEntry[]
  catalogService: ProgramCatalog
  toolDispatchHost: CodeModeToolDispatchHost
  bridgeExtensions: ReadonlyArray<ToolProgramBridgeExtension>
  values: ToolProgramValueStore
  execution: ToolProgramExecutionState
  timeoutMs: number
  memoryLimitBytes: number
  maxStackSizeBytes: number
  maxToolCalls: number
}): Promise<ToolProgramPlainValue> {
  const { modules } = input
  const frozenCapture = input.execution.replay.snapshot?.frozen
  const dispatchExecutionId =
    frozenCapture?.executionId ?? input.programExecutionId
  if (frozenCapture) input.execution.effects.restore(frozenCapture.effects)
  const workflow = modules?.workflow
    ? Option.getOrUndefined(workflowInput(input.programInput))
    : undefined
  const wake =
    !workflow?.trigger && (workflow?.dependencyResults?.length ?? 0) > 0
  const plan = wake ? undefined : modules?.plan
  if (modules && !isCompatibleProgramHost(modules))
    throw new Error(
      "interrupted: This script requires another version of the program host. Review its previous effects before retrying.",
    )
  const event = workflow?.trigger
    ? [workflow.trigger.key, taskTriggerEventKey(workflow.trigger.event)]
    : undefined
  const legacy = isLegacyProgram(modules, input.execution.capture)
  const originalDigest = programSourceDigest(
    modules
      ? JSON.stringify([
          modules.plan.identity.hostSha256,
          modules.plan.identity.graphSha256,
          workflow
            ? [workflow.taskId, workflow.goalRef, event]
            : input.programInput,
          wake,
        ])
      : legacy
        ? input.code
        : JSON.stringify(["outer.places.v1", input.code, input.programInput]),
  )
  const oldReader =
    input.execution.replay.snapshot?.sourceSha256 === originalDigest
  const sourceSha256 = oldReader
    ? originalDigest
    : programSourceDigest("exact-results.v1:" + originalDigest)
  const refreshCatalog = (frozen?: string) => {
    const request =
      legacy || (frozenCapture && !frozenCapture.scope)
        ? undefined
        : frozen
          ? { executionId: dispatchExecutionId, frozen }
          : { executionId: dispatchExecutionId }
    return input.catalogService(
      input.execution.abortController.signal,
      legacy,
      request,
    )
  }
  let visible = await refreshCatalog(frozenCapture?.scope)
  const scope = visible.scope
  const helpers = createSearchHelpers(() => visible.service())
  const resolveTool = (path: string) => visible.entry(path)
  restoreProgramEffects(input.execution, resolveTool)

  const recordValue = async (
    index: number,
    operationId: string,
    value: ToolProgramPlainValue,
    delivered: ToolProgramPlainValue = value,
  ) => {
    const { replay, effects } = input.execution
    if (!replay.recording) return
    const refusal = resultRefusal(JSON.stringify(delivered), false)
    if (refusal) {
      await replay.finish(index, {
        kind: "threw",
        message: effects.isCompleted(operationId)
          ? completedResultLimit
          : refusal,
        denied: false,
      })
      throw new Error(refusal)
    }
    await replay.finish(index, valueOutcome(replayValue(value)))
  }

  const restoreValue = (operationId: string, outcome: ProgramReplayOutcome) => {
    if (completedWithoutValue(outcome)) {
      input.execution.effects.completed(operationId)
      throw new Error(oversizedResult)
    }
    return replayedOutcome(outcome)
  }

  const bindings = new ProgramBindings(
    input.execution.capture,
    frozenCapture,
    resolveTool,
  )
  const extensionByPath = new Map(
    input.bridgeExtensions.map((extension) => [
      extension.descriptor.guestPath,
      extension,
    ]),
  )
  const preparedToolCalls = new Map<
    string,
    {
      readonly path: string
      readonly args: UnknownRecordData | undefined
    }
  >()
  const preparedBridgeCalls = new Map<
    string,
    Schema.Schema.Type<typeof ToolProgramRegisteredBridgeInvocation>
  >()
  const activeInFlightCalls = new Map<number, ActiveInFlightCallEntry>()
  const pendingToDispatch: Array<number> = []
  const clearedTimerIds = new Set<number>()

  const invokePath = async (
    path: string,
    args: UnknownRecordData | undefined,
    operationId: string,
    runtimeToolCallIndex: number,
  ) => {
    admitToolCall(input.execution, input.maxToolCalls)
    const runtimeDispatchId = `runtime:${runtimeToolCallIndex}`
    const operation = requireOperation(input.execution, operationId)
    operation.record = {
      ...operation.record,
      traceSlotId: runtimeDispatchId,
    }
    const entry = resolveTool(path)
    bindings.check(path, entry)
    if (!entry) throw new Error(unknownToolMessage(path))
    operation.sdk = { name: path }
    const started = () => {
      if (entry && entry.tool.effects !== "read_only")
        input.execution.effects.begin(operationId, path)
    }
    const permissionManifest = updateExecutionPermissionManifest({
      execution: input.execution,
      path,
      ...(entry ? { entry } : {}),
    })
    const startedAt = currentIsoTimestamp()
    const traceCallInput: ToolExecutionTrace = {
      toolCallId: runtimeDispatchId,
      parentToolCallId: input.execution.parentToolCallId,
      dispatchId: runtimeDispatchId,
      path,
      input: args || {},
      status: "pending",
      permissionManifest,
      startedAt,
      updatedAt: startedAt,
      logs: [],
      media: [],
      diagnostics: [],
    }
    if (entry) {
      Object.assign(traceCallInput, {
        displayName:
          entry.descriptor.displayName ||
          entry.tool.displayName ||
          toolExecutionName(entry),
      })
    }
    const traceCall = appendExecutionToolExecution({
      execution: input.execution,
      call: traceCallInput,
    })
    const invocation = decodeCodeModeProgramToolInvocation({
      programExecutionId: dispatchExecutionId,
      runtimeDispatchId,
      path,
      args: args || {},
    })
    input.execution.activeToolExecutions.set(runtimeDispatchId, {
      path,
      ...(entry ? { name: toolExecutionName(entry) } : {}),
    })
    const dispatchToolPath = async () => {
      const dispatchedResult = await Effect.runPromise(
        Semaphore.withPermit(
          input.execution.toolCallPermit,
          Effect.promise(async () => {
            if (input.execution.steering)
              await waitForSteeringDecision(input.execution)
            const signal = startOperation(input.execution, operationId)
            started()
            return runHostOperationWithCancellation(signal, () =>
              input.toolDispatchHost.invoke(invocation, {
                legacy,
                scopeBound: scope !== undefined,
                parentToolCallId: input.execution.parentToolCallId,
                signal,
                onStarted: ({ toolCallId }) => {
                  updateExecutionToolExecution({
                    execution: input.execution,
                    runtimeDispatchId,
                    update: (call) => ({
                      ...call,
                      toolCallId,
                      status: "running",
                      updatedAt: currentIsoTimestamp(),
                    }),
                  })
                  const activeTool =
                    input.execution.activeToolExecutions.get(runtimeDispatchId)
                  if (activeTool) {
                    input.execution.activeToolExecutions.set(
                      runtimeDispatchId,
                      {
                        ...activeTool,
                        toolCallId,
                      },
                    )
                  }
                },
              }),
            )
          }),
        ),
      )
      const normalizedResult = normalizePrivateToolDispatchResult({
        execution: input.execution,
        result: dispatchedResult,
      })
      const copiedResult = copyToolProgramPlainData({
        value: normalizedResult,
        mode: "outbound_result",
      })
      if (!copiedResult.ok) {
        throw new Error(
          `Tool dispatch result contains invalid Tool Program data (${copiedResult.failure.code}) at ${copiedResult.failure.path}.`,
        )
      }
      if (containsEmbeddedDataUrl(copiedResult.value)) {
        throw new Error(
          "Tool dispatch result contains embedded base64 media; return a host-owned artifact reference instead.",
        )
      }
      return copiedResult.value
    }
    let replayStep: ProgramReplayStep | undefined
    try {
      replayStep = await input.execution.replay.begin({
        index: runtimeToolCallIndex,
        path,
        physicalPath: entry?.path,
        input: replayValue(args || {}),
      })
      let dispatchedValue: ToolProgramPlainValue
      if (replayStep.kind === "replayed") {
        startOperation(input.execution, operationId)
        started()
        if (replayStep.outcome.kind === "threw" && replayStep.outcome.denied)
          input.execution.effects.refused(operationId)
        dispatchedValue = restoreValue(operationId, replayStep.outcome)
      } else dispatchedValue = await dispatchToolPath()
      const result = decodeCodeModeProgramToolResult(dispatchedValue)
      const deliver = (value: ToolExecutionValue) => {
        const details =
          value.ok && entry.descriptor.source === "mcp"
            ? Option.getOrUndefined(decodeToolJob(value.data))?.details
            : undefined
        if (
          details?.job.ok &&
          "receiptId" in details.job &&
          details.serverId === entry.descriptor.serviceId &&
          details.toolName === entry.program?.method
        ) {
          operation.sdk = jobActivity(path, details.job)
          return programValue(entry, value, path, true)
        }
        return programValue(entry, value, path)
      }
      if (result.status === "completed" && result.result.ok)
        input.execution.effects.completed(operationId)
      if (
        !result.result.ok &&
        (result.result.error.code.toLowerCase() === "permission_denied" ||
          taskRefusal(path, result.result) !== undefined)
      )
        input.execution.effects.refused(operationId)
      const delivered =
        legacy || replayStep.kind === "replayed" || result.status === "paused"
          ? result.result
          : deliver(result.result)
      if (replayStep.kind === "run" && result.status !== "paused") {
        replayStep = undefined
        await recordValue(
          runtimeToolCallIndex,
          operationId,
          { ...result, result: delivered },
          delivered,
        )
      }
      if (result.status === "paused") {
        if (!result.pause) {
          throw new Error(
            "Tool dispatch returned paused without a Tool Program pause request.",
          )
        }

        const pausedAt = currentIsoTimestamp()
        const pauseRequest = {
          ...result.pause,
          pauseId:
            result.pause.pauseId ||
            `${input.programExecutionId}:${runtimeDispatchId}:pause`,
          toolCallId: result.pause.toolCallId || result.toolCallId,
          toolPath: result.pause.toolPath || path,
        } satisfies ToolProgramPauseRequestData
        updateExecutionToolExecution({
          execution: input.execution,
          runtimeDispatchId,
          update: (call) => ({
            ...call,
            toolCallId: result.toolCallId,
            status: "paused",
            result: result.result,
            ...(result.result.ok
              ? { decodedOutput: result.result.data }
              : { error: result.result.error }),
            metadata: {
              ...call.metadata,
              pause: pauseRequest,
            },
            updatedAt: pausedAt,
          }),
        })

        const resumeResponse = await pauseToolProgramExecution({
          executionId: input.programExecutionId,
          execution: input.execution,
          runtimeDispatchId,
          request: pauseRequest,
        })
        const completedAt = currentIsoTimestamp()
        const resumedDispatch = resumeResponse.dispatchResult
        const resumeValue = resumedDispatch
          ? resumeResponse.content
          : Object.hasOwn(resumeResponse, "content")
            ? resumeResponse.content
            : resumeResponse
        const resumeResult = resumedDispatch?.result ?? {
          ok: true as const,
          data: resumeValue,
        }
        if (resumeResult.ok && resumedDispatch?.status !== "error")
          input.execution.effects.completed(operationId)
        if (
          !resumeResult.ok &&
          (resumeResult.error.code.toLowerCase() === "permission_denied" ||
            taskRefusal(path, resumeResult) !== undefined)
        )
          input.execution.effects.refused(operationId)
        updateExecutionToolExecution({
          execution: input.execution,
          runtimeDispatchId,
          update: (call) => ({
            ...call,
            status:
              resumedDispatch &&
              (resumedDispatch.status === "error" || !resumedDispatch.result.ok)
                ? "error"
                : "completed",
            result: resumeResult,
            ...(resumeResult.ok
              ? { decodedOutput: resumeResult.data }
              : { error: resumeResult.error }),
            updatedAt: completedAt,
            completedAt,
            durationMs: Math.max(
              0,
              Date.parse(completedAt) -
                Date.parse(traceCall.startedAt ?? completedAt),
            ),
          }),
        })
        return legacy ? resumeValue : deliver(resumeResult)
      }
      const completedAt = currentIsoTimestamp()
      if (result.status === "error" || !result.result.ok) {
        failOperation(input.execution, operationId)
      }
      updateExecutionToolExecution({
        execution: input.execution,
        runtimeDispatchId,
        update: (call) => ({
          ...call,
          status: result.status === "completed" ? "completed" : "error",
          result: result.result,
          ...(result.result.ok
            ? { decodedOutput: result.result.data }
            : { error: result.result.error }),
          ...(result.error
            ? {
                error: dispatchErrorFromString(
                  "TOOL_PROGRAM_DISPATCH_FAILED",
                  result.error,
                ),
              }
            : {}),
          updatedAt: completedAt,
          completedAt,
          durationMs: Math.max(
            0,
            Date.parse(completedAt) -
              Date.parse(traceCall.startedAt ?? completedAt),
          ),
        }),
      })
      return delivered
    } catch (cause) {
      failOperation(input.execution, operationId)
      const operation = requireOperation(input.execution, operationId)
      const cancellationExpected =
        operation.record.lifecycle === "cancelling" ||
        operation.record.lifecycle === "cancelled" ||
        input.execution.abortController.signal.aborted
      if (replayStep?.kind === "run" && !cancellationExpected)
        await input.execution.replay.finish(runtimeToolCallIndex, {
          kind: "threw",
          message: toBridgeErrorMessage(cause),
          denied: false,
        })
      if (!input.execution.publicError && !cancellationExpected) {
        const unsafeError = toBridgeErrorMessage(cause)
        const correlationId = `fault:${crypto.randomUUID()}`
        input.execution.publicError = executionPublicDiagnostic({
          status: "failed",
          unsafeError: input.execution.pauseLeaseExpired
            ? "Tool Program pause lease expired."
            : unsafeError,
          correlationId,
        })
        recordExecutionPrivateFault({
          execution: input.execution,
          cause,
          diagnostic: input.execution.publicError,
        })
      }
      const completedAt = currentIsoTimestamp()
      updateExecutionToolExecution({
        execution: input.execution,
        runtimeDispatchId,
        update: (call) => ({
          ...call,
          status: "error",
          error: dispatchErrorFromString(
            "TOOL_PROGRAM_DISPATCH_FAILED",
            toBridgeErrorMessage(cause),
          ),
          updatedAt: completedAt,
          completedAt,
          durationMs: Math.max(
            0,
            Date.parse(completedAt) -
              Date.parse(traceCall.startedAt ?? completedAt),
          ),
        }),
      })
      throw cause
    } finally {
      input.execution.activeToolExecutions.delete(runtimeDispatchId)
    }
  }

  const invokeRegisteredBridge = async (
    operationId: string,
    invocation: Schema.Schema.Type<
      typeof ToolProgramRegisteredBridgeInvocation
    >,
    signal: AbortSignal,
    index: number,
  ): Promise<ToolProgramPlainValue> => {
    const extension = extensionByPath.get(invocation.path)
    if (!extension) {
      throw new Error("The registered Tool Program bridge is unavailable.")
    }
    admitToolCall(input.execution, input.maxToolCalls)
    const callId = `${input.execution.parentToolCallId}:bridge:${index}`
    const operation = requireOperation(input.execution, operationId)
    const job =
      invocation.path === "__outerJob" &&
      Schema.is(ProgramJobInputSchema)(invocation.input)
        ? invocation.input
        : undefined
    const operationName = (kind: string) => {
      if (kind.startsWith("folder_"))
        return "files." + kind.slice("folder_".length)
      if (kind.startsWith("volume_"))
        return "volumes." + kind.slice("volume_".length)
      if (kind === "list") return "work"
      if (kind === "select_workspace") return "place"
      if (kind === "lookup") return "wait"
      if (kind === "cancel_child") return "cancel"
      if (kind === "availability") return "places.lookup"
      return kind
    }
    const name = job ? operationName(job.kind) : invocation.path
    if (job) operation.sdk = { name }
    const noteReceipt = (value: unknown) => {
      if (!job || !Schema.is(RunnerJobResultSchema)(value)) return value
      if (job.kind === "run" && isUnplacedJob(value))
        throw new Error(
          "run_refused: " + value.error.code + ": " + value.error.message,
        )
      if (value.ok && "receiptId" in value) {
        operation.sdk = jobActivity(name, value)
      } else if (value.ok && "file" in value) {
        operation.sdk = { name, receiptId: value.file.stageId }
      }
      return value
    }
    const copiedInput = copyToolProgramPlainData({
      value: invocation.input,
      mode: extension.descriptor.inputBoundaryMode,
    })
    if (!copiedInput.ok) {
      throw new Error(
        `Registered bridge input contains invalid Tool Program data (${copiedInput.failure.code}) at ${copiedInput.failure.path}.`,
      )
    }
    const step = await input.execution.replay.begin({
      index,
      path: invocation.path,
      input: replayValue(copiedInput.value),
    })
    const effects = input.execution.effects
    const knownReceipt =
      job && "receiptId" in job && typeof job.receiptId === "string"
        ? job.receiptId
        : undefined
    if (step.kind === "replayed") {
      effects.bridge(operationId, invocation.path, job?.kind, knownReceipt)
      if (step.outcome.kind === "threw" && step.outcome.denied)
        effects.refused(operationId)
      if (step.outcome.kind === "threw" && step.outcome.denied)
        input.execution.decidedRefusals.add(
          step.outcome.message.split("\n")[0] ?? step.outcome.message,
        )
      const restored = restoreValue(operationId, step.outcome)
      if (invocation.path === "__outerImage") {
        const refusal = registerShownProgramImage(input.execution, restored)
        if (refusal !== undefined) {
          throw new Error(failShownProgramImage(effects, operationId, refusal))
        }
        effects.returned(operationId, invocation.path, restored)
        return noteReceipt(null)
      }
      effects.returned(operationId, invocation.path, restored)
      return noteReceipt(restored)
    }
    if (input.execution.steering) await waitForSteeringDecision(input.execution)
    if (!legacy && !scope) {
      const usesAlias =
        job &&
        ("alias" in job ||
          job.kind === "select_account" ||
          job.kind === "volume_list" ||
          (job.kind === "run" &&
            (job.inputs !== undefined || job.outputs !== undefined)))
      const asksAlias =
        invocation.path === "llm" &&
        (Predicate.hasProperty(invocation.input, "modelAlias") ||
          Predicate.hasProperty(invocation.input, "accountAlias"))
      if (usesAlias || asksAlias || invocation.path === "__outerResources") {
        const message =
          "permission_denied: This program has no verified resource scope. Start a new program with current access."
        input.execution.decidedRefusals.add(message)
        await input.execution.replay.finish(index, {
          kind: "threw",
          message,
          denied: true,
        })
        throw new Error(message)
      }
    }
    effects.bridge(operationId, invocation.path, job?.kind, knownReceipt)
    let denied = false
    const value = await Effect.runPromise(
      extension
        .handler(copiedInput.value, {
          signal: extension.descriptor.cancellationSupported
            ? signal
            : new AbortController().signal,
          callId,
          executionId: dispatchExecutionId,
          readResources:
            invocation.path === "__outerResources" && scope
              ? async () => (await refreshCatalog(scope)).resources
              : undefined,
          waitsOutside: waitsOutside(input.execution, callId),
        })
        .pipe(
          Effect.mapError((error) => {
            effects.failed(operationId, error)
            if (error.kind === "permission_denied") {
              denied = true
              input.execution.decidedRefusals.add(
                error.message.split("\n")[0] ?? error.message,
              )
            }
            return new Error(error.message)
          }),
          Effect.ensuring(
            Effect.sync(() => waitsOutside(input.execution, callId)(null)),
          ),
        ),
    ).catch(async (cause: unknown) => {
      if (!signal.aborted)
        await input.execution.replay.finish(index, {
          kind: "threw",
          message: toBridgeErrorMessage(cause),
          denied,
        })
      throw cause
    })
    const copiedOutput = copyToolProgramPlainData({
      value,
      mode: extension.descriptor.outputBoundaryMode,
    })
    if (!copiedOutput.ok) {
      throw new Error(
        `Registered bridge result contains invalid Tool Program data (${copiedOutput.failure.code}) at ${copiedOutput.failure.path}.`,
      )
    }
    if (invocation.path === "__outerImage") {
      const refusal = registerShownProgramImage(
        input.execution,
        copiedOutput.value,
      )
      if (refusal !== undefined) {
        const message = failShownProgramImage(effects, operationId, refusal)
        if (!signal.aborted)
          await input.execution.replay.finish(index, {
            kind: "threw",
            message,
            denied: false,
          })
        throw new Error(message)
      }
      effects.returned(operationId, invocation.path, value)
      await recordValue(index, operationId, copiedOutput.value)
      return noteReceipt(null)
    }
    effects.returned(operationId, invocation.path, value)
    await recordValue(index, operationId, copiedOutput.value)
    return noteReceipt(copiedOutput.value)
  }

  const handleSyncCall = (name: string, args: string): string | undefined => {
    switch (name) {
      case "__outerLog": {
        const line = sanitizeBridgeString(args, MAX_LOG_LINE_LENGTH)
        const lineBytes = Buffer.byteLength(line, "utf8") + 1
        const maxLiveLogBytes = Math.max(
          input.execution.outputBudget.maxBytes * 2,
          64 * 1024,
        )
        if (input.execution.liveLogBytes + lineBytes <= maxLiveLogBytes) {
          input.execution.logs.push(line)
          input.execution.liveLogBytes += lineBytes
        } else {
          input.execution.outputBudget.truncated = true
        }
        input.execution.updatedAt = currentIsoTimestamp()
        return undefined
      }
      case "__outerBudget":
        return JSON.stringify(remainingBudget(input.execution))
      case "__outerStoreValue": {
        const [key, value] = runHostSyncCall(input.execution, () =>
          decodeTwoStrings(args),
        )
        runHostSyncCall(input.execution, () => {
          input.values.store(input.programExecutionId, key, value)
        })
        return undefined
      }
      case "__outerLoadValue": {
        return runHostSyncCall(input.execution, () =>
          input.values.load(input.programExecutionId, args),
        )
      }
      case "__outerShowImage": {
        const shown = decodeShownImage(args)
        if (
          Option.isNone(shown) ||
          !shown.value.imageUrl.startsWith(TOOL_FILE_REFERENCE_PREFIX)
        )
          return "image(pathOrEntry) requires a valid PNG, JPEG, GIF, or WebP file reference within the image byte limit."
        return registerShownImage(input.execution, shown.value)
      }
      case "__outerObserveOperation": {
        const [operationId, observation] = runHostSyncCall(
          input.execution,
          () => decodeTwoStrings(args),
        )
        runHostSyncCall(input.execution, () => {
          const operation = input.execution.operationRecords.get(operationId)
          if (operation) {
            operation.record = observeToolProgramOperation(
              operation.record,
              observation === "handled" ? "handled" : "observed",
            )
          }
        })
        return undefined
      }
      case "__outerCancelOperation": {
        const [operationId, reason] = decodeTwoStrings(args)
        if (reason !== "race_lost") {
          throw new Error("Guest cancellation reason is not supported.")
        }
        cancelOperation(input.execution, operationId, reason)
        return undefined
      }
      case "__outerToolNames":
        return JSON.stringify(visible.names(args))
      case "__outerToolListed":
        return visible.listed(args) ? "1" : "0"
      case "__outerSearchTools": {
        if (visible.discover)
          return visible.discover("__outerSearchTools", args)
        const parsed = parseJsonPlainInput(args)
        if (!legacy) {
          const query = Schema.decodeUnknownSync(SpaceToolSearchInputSchema, {
            onExcessProperty: "error",
          })(parsed)
          if (!query.paths && !query.namespace && !query.query)
            throw new Error("Supply a query, namespace or exact tool paths.")
          const full = (path: string) =>
            path.startsWith("tools.") ? path : "tools." + path
          const page = query.paths
            ? { items: query.paths.map((p) => helpers.describeTool(full(p))) }
            : helpers.search({
                ...query,
                namespace: query.namespace ? full(query.namespace) : undefined,
              })
          return serializeJson(page, "tools.search result")
        }
        const result = helpers.search(
          Schema.decodeUnknownSync(CatalogSearchInput)(parsed, {
            onExcessProperty: "error",
          }),
        )
        return serializeJson(result, "tools.search result")
      }
      case "__outerDescribeTool": {
        if (visible.discover)
          return visible.discover("__outerDescribeTool", args)
        const parsed = parseJsonPlainInput(args)
        const path =
          Schema.decodeUnknownSync(CatalogDescribeInput)(parsed, {
            onExcessProperty: "error",
          })?.path ?? ""
        const result = helpers.describeTool(
          legacy || path.startsWith("tools.") ? path : "tools." + path,
        )
        return serializeJson(result, "tools.describe.tool result")
      }
      case "__outerListSources": {
        const parsed = parseJsonPlainInput(args)
        const result = helpers.listSources(
          Schema.decodeUnknownSync(CatalogSearchInput)(parsed, {
            onExcessProperty: "error",
          }),
        )
        return serializeJson(result, "tools.outer.sources.list result")
      }
      case "__outerListNamespaces": {
        const parsed = parseJsonPlainInput(args)
        const result = helpers.listNamespaces(
          Schema.decodeUnknownSync(CatalogSearchInput)(parsed, {
            onExcessProperty: "error",
          }),
        )
        return serializeJson(result, "tools.outer.namespaces.list result")
      }
      case "__outerReading": {
        return runHostSyncCall(input.execution, () =>
          String(
            input.execution.replay.reading(args === "seed" ? "seed" : "clock"),
          ),
        )
      }
      case "__outerPrepareTool": {
        if (preparedToolCalls.size + preparedBridgeCalls.size >= 256) {
          throw new Error(
            "Tool Program exceeded maximum queued pending operations.",
          )
        }
        const payload = runHostSyncCall(input.execution, () =>
          decodePrepareToolPayload(args),
        )
        bindings.check(payload.path, resolveTool(payload.path))
        const parsedArgs = parseSerializedBridgeInput(payload.serialized)
        const operationId = runHostSyncCall(input.execution, () =>
          registerDeferredOperation({
            execution: input.execution,
            kind: "tool_dispatch",
          }),
        )
        preparedToolCalls.set(operationId, {
          path: payload.path,
          args: parsedArgs,
        })
        return operationId
      }
      case "__outerPrepareBridge": {
        if (preparedToolCalls.size + preparedBridgeCalls.size >= 256) {
          throw new Error(
            "Tool Program exceeded maximum queued pending operations.",
          )
        }
        const plainInput = parseJsonPlainInput(args)
        const { parsed, operationId } = runHostSyncCall(input.execution, () => {
          const decoded = Schema.decodeUnknownSync(
            ToolProgramRegisteredBridgeInvocation,
          )(plainInput, { onExcessProperty: "error" })
          const kind =
            extensionByPath.get(decoded.path)?.descriptor.operationKind ??
            "registered_bridge"
          const id = registerDeferredOperation({
            execution: input.execution,
            kind,
          })
          const name = bridgeOperationNames.get(decoded.path)
          if (name && extensionByPath.has(decoded.path))
            requireOperation(input.execution, id).sdk = { name }
          return { parsed: decoded, operationId: id }
        })
        preparedBridgeCalls.set(operationId, parsed)
        return operationId
      }
      case "__outerAllocTimer": {
        const timerId = input.execution.nextTimerId++
        return String(timerId)
      }
      case "__outerClearTimeout": {
        const timerId = Math.trunc(Number(args))
        const activeTimer = input.execution.activeTimers.get(timerId)
        if (activeTimer) {
          clearTimeout(activeTimer.timer)
          input.execution.activeTimers.delete(timerId)
          enqueueCryoSettlement(input.execution, {
            callId: activeTimer.callId,
            kind: "resolveJson",
            value: "false",
          })
        } else if (
          Number.isInteger(timerId) &&
          timerId > 0 &&
          timerId < input.execution.nextTimerId &&
          clearedTimerIds.size < 1_024
        ) {
          clearedTimerIds.add(timerId)
        }
        return undefined
      }
      default:
        return runHostSyncCall(input.execution, () => {
          throw new Error(`Unknown Tool Program sync bridge: ${name}`)
        })
    }
  }

  const handleAsyncCall = (call: PendingHostCall) => {
    if (call.tool === "__outerWaitTimer") {
      const { timerId, delayMs } = decodeWaitTimerPayload(call.argsJson)
      if (input.execution.terminated || clearedTimerIds.has(timerId)) {
        clearedTimerIds.delete(timerId)
        enqueueCryoSettlement(input.execution, {
          callId: call.callId,
          kind: "resolveJson",
          value: "false",
        })
        return
      }
      const existing = input.execution.activeTimers.get(timerId)
      if (existing) {
        clearTimeout(existing.timer)
        input.execution.activeTimers.delete(timerId)
        enqueueCryoSettlement(input.execution, {
          callId: existing.callId,
          kind: "resolveJson",
          value: "false",
        })
      }
      if (input.execution.activeTimers.size >= 256) {
        enqueueCryoSettlement(input.execution, {
          callId: call.callId,
          kind: "reject",
          message: "Tool Program exceeded maximum concurrent active timers.",
        })
        return
      }
      const boundedDelay = Math.min(
        Math.max(0, Math.trunc(delayMs)),
        input.execution.activeTimeoutMs,
      )
      const timer = setTimeout(() => {
        input.execution.activeTimers.delete(timerId)
        enqueueCryoSettlement(input.execution, {
          callId: call.callId,
          kind: "resolveJson",
          value: input.execution.terminated ? "false" : "true",
        })
      }, boundedDelay)
      input.execution.activeTimers.set(timerId, {
        timer,
        callId: call.callId,
      })
      return
    }

    if (call.tool === "__outerInvokeTool") {
      const operationId = call.argsJson
      const prepared = preparedToolCalls.get(operationId)
      preparedToolCalls.delete(operationId)
      const pending = createPendingCall(input.execution, call.callId)
      if (!prepared) {
        enqueueCryoSettlement(input.execution, {
          callId: call.callId,
          kind: "reject",
          message: `Missing prepared Tool Program invocation for ${operationId}.`,
        })
        pending.markSettled()
        return
      }
      const callIndex = input.execution.nextRuntimeToolCallIndex++
      const serializedInput = Option.getOrUndefined(replayValue(prepared.args))
      activeInFlightCalls.set(call.callId, {
        callId: call.callId,
        callIndex,
        operationId,
        bridgeKind: "tool",
        path: prepared.path,
        input: serializedInput,
        pending,
        preparedArgs: prepared.args,
        admitted: false,
      })
      pendingToDispatch.push(call.callId)
      return
    }

    if (call.tool === "__outerInvokeRegisteredBridge") {
      const operationId = call.argsJson
      const parsed = preparedBridgeCalls.get(operationId)
      preparedBridgeCalls.delete(operationId)
      const pending = createPendingCall(input.execution, call.callId)
      if (!parsed) {
        enqueueCryoSettlement(input.execution, {
          callId: call.callId,
          kind: "reject",
          message: `Missing prepared Tool Program bridge invocation for ${operationId}.`,
        })
        pending.markSettled()
        return
      }
      const callIndex = input.execution.nextRuntimeToolCallIndex++
      const serializedInput = Option.getOrUndefined(replayValue(parsed.input))
      activeInFlightCalls.set(call.callId, {
        callId: call.callId,
        callIndex,
        operationId,
        bridgeKind: "registered_bridge",
        path: parsed.path,
        input: serializedInput,
        pending,
        bridgeInvocation: parsed,
        admitted: false,
      })
      pendingToDispatch.push(call.callId)
      return
    }

    enqueueCryoSettlement(input.execution, {
      callId: call.callId,
      kind: "reject",
      message: `Unknown Tool Program async bridge: ${call.tool}`,
    })
  }

  const dispatchInFlightCall = (entry: ActiveInFlightCallEntry) => {
    const { callId, callIndex, operationId, pending } = entry
    entry.admitted = true
    if (entry.bridgeKind === "tool") {
      void invokePath(
        entry.path,
        entry.preparedArgs,
        operationId,
        callIndex,
      ).then(
        (value) => {
          activeInFlightCalls.delete(callId)
          if (input.execution.terminated || pending.isSettled) {
            completeOperation(input.execution, operationId)
            enqueueCryoSettlement(input.execution, {
              callId,
              kind: "reject",
              message: "Tool Program operation was cancelled.",
            })
            pending.markSettled()
            return
          }
          try {
            const serialized = exactResult(
              serializeJson(value, "Tool result"),
              oldReader,
            )
            completeOperation(input.execution, operationId)
            if (typeof serialized === "undefined") {
              enqueueCryoSettlement(input.execution, {
                callId,
                kind: "resolveUndefined",
              })
            } else {
              enqueueCryoSettlement(input.execution, {
                callId,
                kind: "resolveString",
                value: serialized,
              })
            }
          } catch (cause) {
            failOperation(input.execution, operationId, "invalid_data_value")
            enqueueCryoSettlement(input.execution, {
              callId,
              kind: "reject",
              message: toBridgeErrorMessage(cause),
            })
          } finally {
            pending.markSettled()
          }
        },
        (cause) => {
          activeInFlightCalls.delete(callId)
          failOperation(
            input.execution,
            operationId,
            operationFailureKind(cause),
          )
          enqueueCryoSettlement(input.execution, {
            callId,
            kind: "reject",
            message: toBridgeErrorMessage(cause),
          })
          pending.markSettled()
        },
      )
      return
    }

    const bridgeInvocation: Schema.Schema.Type<
      typeof ToolProgramRegisteredBridgeInvocation
    > =
      entry.bridgeInvocation ??
      (entry.input === undefined
        ? { path: entry.path }
        : { path: entry.path, input: entry.input })
    void Effect.runPromise(
      Semaphore.withPermit(
        input.execution.toolCallPermit,
        Effect.promise(async () => {
          if (input.execution.steering)
            await waitForSteeringDecision(input.execution)
          const signal = startOperation(input.execution, operationId)
          return runHostOperationWithCancellation(signal, () =>
            invokeRegisteredBridge(
              operationId,
              bridgeInvocation,
              signal,
              callIndex,
            ),
          )
        }),
      ),
    ).then(
      (value) => {
        activeInFlightCalls.delete(callId)
        if (input.execution.terminated || pending.isSettled) {
          completeOperation(input.execution, operationId)
          enqueueCryoSettlement(input.execution, {
            callId,
            kind: "reject",
            message: "Tool Program operation was cancelled.",
          })
          pending.markSettled()
          return
        }
        try {
          const serialized = exactResult(
            serializeJson(value, "registered bridge result"),
            oldReader,
          )
          completeOperation(input.execution, operationId)
          if (typeof serialized === "undefined") {
            enqueueCryoSettlement(input.execution, {
              callId,
              kind: "resolveUndefined",
            })
          } else {
            enqueueCryoSettlement(input.execution, {
              callId,
              kind: "resolveString",
              value: serialized,
            })
          }
        } catch (cause) {
          failOperation(input.execution, operationId, "invalid_data_value")
          enqueueCryoSettlement(input.execution, {
            callId,
            kind: "reject",
            message: toBridgeErrorMessage(cause),
          })
        } finally {
          pending.markSettled()
        }
      },
      (cause) => {
        activeInFlightCalls.delete(callId)
        failOperation(input.execution, operationId, operationFailureKind(cause))
        enqueueCryoSettlement(input.execution, {
          callId,
          kind: "reject",
          message: toBridgeErrorMessage(cause),
        })
        pending.markSettled()
      },
    )
  }

  const vmCallbacks = {
    shouldInterrupt: () => {
      if (input.execution.terminated) return true
      if (input.execution.replay.diverged() !== undefined) return true
      return toolProgramActiveTimeoutExceeded(input.execution)
    },
    onSyncCall: (name: string, args: string) =>
      exactResult(handleSyncCall(name, args), oldReader),
    onCall: handleAsyncCall,
  }

  const savedSnapshot = input.execution.replay.snapshot
  let restoredSnapshot: ProgramReplaySnapshot | undefined
  let vm: CryoWasmVm | undefined
  if (savedSnapshot !== undefined) {
    const review = () =>
      new Error(
        "interrupted: The original program snapshot cannot be verified with this engine, graph or host version. " +
          input.execution.effects.review(),
      )
    if (!canRestoreProgramSnapshot(savedSnapshot, sourceSha256)) throw review()
    try {
      const bytes = new Uint8Array(
        Buffer.from(savedSnapshot.bytesBase64, "base64"),
      )
      const restored = CryoWasmVm.fromBytes(bytes, {
        ...vmCallbacks,
        moduleHostSha256: plan?.identity.hostSha256,
        moduleGraphSha256: plan?.identity.graphSha256,
      })
      if (restored.header.wasmSha256 !== savedSnapshot.wasmSha256)
        throw review()
      vm = restored.vm
      restoredSnapshot = savedSnapshot
    } catch {
      throw review()
    }
  } else {
    vm = CryoWasmVm.createRaw({
      maxMemoryBytes: input.memoryLimitBytes,
      maxStackBytes: input.maxStackSizeBytes,
      ...vmCallbacks,
    })
  }
  input.execution.vm = vm

  const dispatchQueuedCalls = async () => {
    if (pendingToDispatch.length === 0) return
    const queuedCallIds = pendingToDispatch.splice(0, pendingToDispatch.length)
    if (
      input.execution.replay.recording &&
      !input.execution.terminated &&
      vm.status() === CRYO_STATUS.PENDING
    ) {
      let alreadyAdmittedCount = 0
      const inFlightCalls: Array<ProgramReplayInFlightCall> = []
      for (const entry of activeInFlightCalls.values()) {
        if (entry.admitted) alreadyAdmittedCount += 1
        const observation =
          input.execution.operationRecords.get(entry.operationId)?.record
            .observation ?? "unobserved"
        const snapshotCall: ProgramReplayInFlightCall =
          entry.input === undefined
            ? {
                callId: entry.callId,
                callIndex: entry.callIndex,
                operationId: entry.operationId,
                bridgeKind: entry.bridgeKind,
                path: entry.path,
                observation,
              }
            : {
                callId: entry.callId,
                callIndex: entry.callIndex,
                operationId: entry.operationId,
                bridgeKind: entry.bridgeKind,
                path: entry.path,
                observation,
                input: entry.input,
              }
        inFlightCalls.push(snapshotCall)
      }
      const snapshotBytes = vm.toBytes()
      const snapshot: ProgramReplaySnapshot = {
        frozen: bindings.freeze(
          input.programInput,
          input.execution.effects.history(),
          dispatchExecutionId,
          scope,
        ),
        format: "cryo-v1",
        wasmSha256: vm.wasmSha256,
        sourceSha256,
        bytesBase64: Buffer.from(snapshotBytes).toString("base64"),
        nextRuntimeToolCallIndex: input.execution.nextRuntimeToolCallIndex,
        nextOperationIndex: input.execution.nextOperationIndex,
        nextTimerId: input.execution.nextTimerId,
        admittedToolCalls: Math.max(
          0,
          input.execution.admittedToolCalls - alreadyAdmittedCount,
        ),
        activeTimeMs: toolProgramActiveTimeMs(input.execution),
        logs: [...input.execution.logs],
        inFlightCalls,
      }
      await input.execution.replay.checkpoint(snapshot)
      if (input.execution.terminated) return
    }
    if (input.execution.terminated) return
    for (const callId of queuedCallIds) {
      const entry = activeInFlightCalls.get(callId)
      if (entry) dispatchInFlightCall(entry)
    }
  }

  try {
    if (restoredSnapshot !== undefined) {
      input.execution.nextRuntimeToolCallIndex =
        restoredSnapshot.nextRuntimeToolCallIndex
      input.execution.nextOperationIndex = restoredSnapshot.nextOperationIndex
      input.execution.nextTimerId = restoredSnapshot.nextTimerId
      input.execution.admittedToolCalls = restoredSnapshot.admittedToolCalls
      input.execution.activeTimeMs = restoredSnapshot.activeTimeMs
      input.execution.logs.push(...restoredSnapshot.logs)
      input.execution.replay.markRestoredFromSnapshot(
        restoredSnapshot.inFlightCalls.map((entry) => entry.callIndex),
      )
      const restoredEntries: Array<ActiveInFlightCallEntry> = []
      for (const savedCall of restoredSnapshot.inFlightCalls) {
        const operationKind: ToolProgramOperationKind =
          savedCall.bridgeKind === "tool"
            ? "tool_dispatch"
            : (extensionByPath.get(savedCall.path)?.descriptor.operationKind ??
              "registered_bridge")
        input.execution.operationRecords.set(savedCall.operationId, {
          record: {
            operationId: savedCall.operationId,
            controllerId: input.execution.parentToolCallId,
            parentCallId: input.execution.parentToolCallId,
            kind: operationKind,
            lifecycle: "queued",
            observation: savedCall.observation,
            admittedAt: currentIsoTimestamp(),
            traceSlotId: savedCall.operationId,
          },
          abortController: new AbortController(),
        })
        input.execution.signalFirstActivity()
        const pending = createPendingCall(input.execution, savedCall.callId)
        const restoredArgs =
          savedCall.bridgeKind === "tool" && savedCall.input !== undefined
            ? Option.getOrUndefined(decodeUnknownRecordOption(savedCall.input))
            : undefined
        const restoredBridgeInvocation:
          | Schema.Schema.Type<typeof ToolProgramRegisteredBridgeInvocation>
          | undefined =
          savedCall.bridgeKind === "registered_bridge"
            ? savedCall.input === undefined
              ? { path: savedCall.path }
              : { path: savedCall.path, input: savedCall.input }
            : undefined
        const entry: ActiveInFlightCallEntry = {
          callId: savedCall.callId,
          callIndex: savedCall.callIndex,
          operationId: savedCall.operationId,
          bridgeKind: savedCall.bridgeKind,
          path: savedCall.path,
          input: savedCall.input,
          pending,
          preparedArgs: restoredArgs,
          bridgeInvocation: restoredBridgeInvocation,
          admitted: false,
        }
        activeInFlightCalls.set(savedCall.callId, entry)
        restoredEntries.push(entry)
      }
      for (const entry of restoredEntries) {
        dispatchInFlightCall(entry)
      }
    } else {
      const script =
        plan || wake
          ? workflowWake
          : buildGuestProgramSource(prepareToolProgramSource(input.code))
      const workflowScope = event
        ? "event-" + programSourceDigest(JSON.stringify(event)).slice(0, 32)
        : "workflow"
      if (
        event &&
        input.values.load(input.programExecutionId, "__outerWorkflowFailed") ===
          "true"
      )
        input.values.store(
          input.programExecutionId,
          "__outerWorkflowFailed",
          "false",
        )
      const preludeStatus = vm.eval(
        buildExecutionSource(
          input.bridgeExtensions,
          input.programInput,
          input.execution.replay.recording
            ? workflowScope
            : programSourceDigest(input.execution.parentToolCallId).slice(
                0,
                32,
              ),
          legacy,
        ),
        "outer-tool-program-prelude.js",
      )
      if (preludeStatus === CRYO_STATUS.ERROR) {
        throw new Error(
          normalizeExecutionError(
            formatCryoError(vm.resultText()),
            input.execution,
          ),
        )
      }
      const evalStatus = plan
        ? vm.evalModules(plan)
        : vm.eval(script, EXECUTION_FILENAME)
      checkExecutionGuards(input.execution)
      await dispatchQueuedCalls()
      if (
        evalStatus === CRYO_STATUS.ERROR &&
        input.execution.pendingDeferreds.size === 0
      ) {
        throw cryoExecutionError(vm.resultText(), input.execution)
      }
    }

    while (true) {
      if (input.execution.steering && input.execution.admissionOpen)
        await waitForSteeringDecision(input.execution)
      if (input.execution.pendingSettlements.length > 0)
        visible = await refreshCatalog(scope)
      applyPendingSettlements({
        vm,
        execution: input.execution,
      })
      await dispatchQueuedCalls()

      const state = readCryoResultState(vm)
      if (state.settled) {
        if (typeof state.error !== "undefined") {
          throw cryoExecutionError(
            state.rawError ?? toErrorMessage(state.error),
            input.execution,
          )
        }
        input.execution.admissionOpen = false
        if (input.execution.pendingDeferreds.size > 0) {
          await waitForActivity(input.execution)
          continue
        }
        for (const [operationId, operation] of input.execution
          .operationRecords) {
          if (
            operation.record.lifecycle === "queued" ||
            operation.record.lifecycle === "running"
          ) {
            cancelOperation(input.execution, operationId, "parent_failed")
          }
        }
        const unhandledFailure = [
          ...input.execution.operationRecords.entries(),
        ].find(
          ([, operation]) =>
            operation.record.lifecycle === "failed" &&
            operation.record.observation === "unobserved",
        )
        if (
          unhandledFailure?.[1].record.exit?.status === "failed" &&
          unhandledFailure[1].record.exit.diagnostic.kind ===
            "resource_limit_exceeded"
        ) {
          throw new Error(toolCallLimitRefusal(input.maxToolCalls))
        }
        if (unhandledFailure) {
          throw new Error(
            `unhandled_tool_rejection: ${unhandledFailure[1].record.kind} failed without an observed ToolPromise; await the call or attach catch().`,
          )
        }
        input.execution.acceptingChildUpdates = false
        return state.value
      }

      if (input.execution.pendingSettlements.length > 0) {
        continue
      }

      await waitForActivity(input.execution)
    }
  } catch (cause) {
    closeOperationScope(
      input.execution,
      input.execution.terminated
        ? "terminated"
        : toolProgramActiveTimeoutExceeded(input.execution)
          ? "timeout"
          : "parent_failed",
    )
    if (!input.execution.abortController.signal.aborted) {
      input.execution.abortController.abort("Tool Program parent failed.")
    }
    cancelExecutionActivity(input.execution)
    await drainOperationAcknowledgements(input.execution)
    input.execution.acceptingChildUpdates = false
    throw cause
  } finally {
    cleanupExecution(input.execution)
  }
}

async function startToolProgramExecution(input: {
  modules?: CapturedModules
  capture?: unknown
  code: string
  programInput: Schema.Json | undefined
  catalog: CatalogEntry[]
  catalogService: ProgramCatalog
  toolDispatchHost: CodeModeToolDispatchHost
  bridgeExtensions: ReadonlyArray<ToolProgramBridgeExtension>
  values: ToolProgramValueStore
  replay: ProgramReplay | undefined
  executions: ToolProgramExecutionRegistry
  parentToolCallId: string
  yieldTimeMs: number
  timeoutMs: number
  pauseLeaseMs: number
  memoryLimitBytes: number
  maxStackSizeBytes: number
  maxToolCalls: number
  maxConcurrentToolCalls: number
  maxLiveExecutions: number
  maxOutputBytes: number
  privateFaultService: ToolProgramPrivateFaultServiceApi
  lifecycleObserver?: ToolProgramLifecycleObserverApi
  runtimeLease?: ToolProgramRuntimeLease
  runtimeAbi: string
  manifestFingerprint: string
  surfaceId: string
  owner?: Omit<ToolProgramExecutionOwner, "controllerToolCallId">
}) {
  const executionId = `program_${crypto.randomUUID()}`
  const timeoutMs = Math.min(
    input.timeoutMs,
    input.modules?.budget?.timeoutMs ?? input.timeoutMs,
  )
  const maxToolCalls = Math.min(
    input.maxToolCalls,
    input.modules?.budget?.maxToolCalls ?? input.maxToolCalls,
  )
  const startedAt = currentIsoTimestamp()
  const pauseQueue = await Effect.runPromise(
    Queue.unbounded<ToolProgramPauseStateData>(),
  )
  const toolCallPermit = await Effect.runPromise(
    Semaphore.make(input.maxConcurrentToolCalls),
  )
  let signalFirstActivity = () => {}
  const firstActivity = new Promise<void>((resolve) => {
    signalFirstActivity = resolve
  })
  const execution: ToolProgramExecutionState = {
    promise: Promise.resolve(undefined),
    surfaceId: input.surfaceId,
    source: input.code,
    capture: input.capture,
    logs: [],
    diagnostics: [],
    publicDiagnostics: [],
    modelMedia: [],
    modelMediaBytes: 0,
    toolExecutions: [],
    permissionManifest: emptyPermissionManifest(),
    status: "running",
    terminated: false,
    pausePermit: Semaphore.makeUnsafe(1),
    liveLogBytes: 0,
    pauseQueue,
    startedAt,
    updatedAt: startedAt,
    pendingDeferreds: new Set(),
    pendingSettlements: [],
    waitingOutside: new Map(),
    activeTimers: new Map(),
    activityWaiters: new Set(),
    steering: false,
    steeringWaiters: new Set(),
    firstActivity,
    signalFirstActivity,
    nextTimerId: 1,
    nextRuntimeToolCallIndex: 1,
    nextOperationIndex: 1,
    operationRecords: new Map(),
    effects: new ProgramEffects(),
    admissionOpen: true,
    acceptingChildUpdates: true,
    admittedToolCalls: 0,
    maxToolCalls,
    maxLiveExecutions: input.maxLiveExecutions,
    toolCallPermit,
    parentToolCallId: input.parentToolCallId,
    abortController: new AbortController(),
    activeToolExecutions: new Map(),
    outputBudget: {
      maxBytes: input.maxOutputBytes,
      observedBytes: 0,
      truncated: false,
    },
    privateFaultService: input.privateFaultService,
    privateFaultCorrelationIds: new Set(),
    decidedRefusals: new Set(),
    runtimeAbi: input.runtimeAbi,
    manifestFingerprint: input.manifestFingerprint,
    nextLifecycleSequence: 0,
    activeTimeMs: 0,
    activeStartedAtMs: Date.now(),
    activeTimeoutMs: timeoutMs,
    pauseLeaseMs: input.pauseLeaseMs,
    pauseLeaseExpired: false,
    replay: input.replay ?? notRecordingProgramReplay,
  }
  if (input.owner) {
    Object.assign(execution, {
      owner: {
        ...input.owner,
        controllerToolCallId: input.parentToolCallId,
      },
    })
  }
  if (input.lifecycleObserver) {
    Object.assign(execution, { lifecycleObserver: input.lifecycleObserver })
  }
  if (input.runtimeLease) {
    Object.assign(execution, { runtimeLease: input.runtimeLease })
  }

  await emitToolProgramLifecycle(executionId, execution, {
    kind: "opened",
    limits: {
      timeoutMs,
      pauseLeaseMs: input.pauseLeaseMs,
      memoryLimitBytes: input.memoryLimitBytes,
      maxStackSizeBytes: input.maxStackSizeBytes,
      maxToolCalls,
      maxConcurrentToolCalls: input.maxConcurrentToolCalls,
      maxLiveExecutions: input.maxLiveExecutions,
      maxOutputBytes: input.maxOutputBytes,
    },
    occurredAt: startedAt,
  })

  const promise = runQuickJsProgramExecution({
    modules: input.modules,
    programExecutionId: executionId,
    code: input.code,
    programInput: input.programInput,
    catalog: input.catalog,
    catalogService: input.catalogService,
    toolDispatchHost: input.toolDispatchHost,
    bridgeExtensions: input.bridgeExtensions,
    values: input.values,
    execution,
    timeoutMs,
    memoryLimitBytes: input.memoryLimitBytes,
    maxStackSizeBytes: input.maxStackSizeBytes,
    maxToolCalls,
  })
  input.executions.set(executionId, execution)

  const settledPromise = promise
    .then(async (result) => {
      if (execution.terminated) {
        return
      }

      const unasked = execution.replay.unasked()
      if (unasked !== undefined) throw new Error(unasked)

      const copiedResult = copyToolProgramPlainData({
        value: result,
        mode: "outbound_result",
      })
      if (!copiedResult.ok) {
        throw new Error(
          `Tool Program result contains invalid data (${copiedResult.failure.code}) at ${copiedResult.failure.path}: ${copiedResult.failure.message}`,
        )
      }

      execution.result = applyToolProgramOutputBudget({
        execution,
        result: copiedResult.value ?? null,
        maxOutputBytes: input.maxOutputBytes,
      })
      execution.status = "completed"
      execution.updatedAt = currentIsoTimestamp()
      execution.completedAt = execution.updatedAt
      await emitToolProgramLifecycle(executionId, execution, {
        kind: "terminal",
        status: "completed",
        publicTraceRef: toolProgramPublicTraceRef(executionId, "completed"),
        retentionExpiresAt: terminalRetentionExpiresAt(execution.updatedAt),
        occurredAt: execution.updatedAt,
      })
      await emitToolProgramLifecycle(executionId, execution, {
        kind: "lease_released",
        reason: "completed",
        occurredAt: execution.updatedAt,
      })
    })
    .catch(async (error) => {
      if (execution.terminated) {
        return
      }

      applyToolProgramOutputBudget({
        execution,
        result: undefined,
        maxOutputBytes: input.maxOutputBytes,
      })
      const diverged = execution.replay.diverged()
      execution.error = normalizeStoredExecutionError(
        diverged === undefined ? error : new Error(diverged),
      )
      if (diverged !== undefined)
        execution.publicError = executionPublicDiagnostic({
          status: "failed",
          unsafeError: diverged,
        })
      if (
        !execution.publicError ||
        (error instanceof GuestScriptError && !execution.pauseLeaseExpired)
      ) {
        const correlationId = `fault:${crypto.randomUUID()}`
        const diagnostic = executionPublicDiagnostic({
          status: execution.pauseLeaseExpired ? "expired" : "failed",
          unsafeError: execution.error,
          correlationId,
          ...(error instanceof GuestScriptError
            ? { guestHeadline: error.headline }
            : undefined),
        })
        execution.publicError =
          execution.decidedRefusals.has(diagnostic.message) ||
          (error instanceof GuestScriptError &&
            execution.decidedRefusals.has(
              error.headline.split("\n", 1)[0] ?? error.headline,
            ))
            ? { ...diagnostic, kind: "permission_denied" }
            : diagnostic
        recordExecutionPrivateFault({
          execution,
          cause: execution.syncBridgeFault ?? error,
          diagnostic: execution.publicError,
        })
      }
      closeOperationScope(
        execution,
        execution.error.startsWith("Code mode execution timed out after ")
          ? "timeout"
          : "parent_failed",
      )
      execution.status = execution.pauseLeaseExpired ? "expired" : "failed"
      execution.updatedAt = currentIsoTimestamp()
      execution.completedAt = execution.updatedAt
      if (!execution.abortController.signal.aborted) {
        execution.abortController.abort(execution.error)
      }
      cancelExecutionActivity(execution)
      await emitToolProgramLifecycle(executionId, execution, {
        kind: "terminal",
        status: execution.pauseLeaseExpired ? "expired" : "failed",
        publicTraceRef: toolProgramPublicTraceRef(
          executionId,
          execution.pauseLeaseExpired ? "expired" : "failed",
        ),
        retentionExpiresAt: terminalRetentionExpiresAt(execution.updatedAt),
        occurredAt: execution.updatedAt,
      })
      await emitToolProgramLifecycle(executionId, execution, {
        kind: "lease_released",
        reason: execution.pauseLeaseExpired ? "expired" : "failed",
        occurredAt: execution.updatedAt,
      })
    })

  execution.promise = settledPromise

  const clampedYieldTimeMs = Math.min(
    Math.max(0, Math.trunc(input.yieldTimeMs)),
    input.timeoutMs,
  )
  await (clampedYieldTimeMs === 0
    ? raceWithTimeout(
        Promise.race([
          settledPromise.catch(() => undefined),
          execution.firstActivity.then(() =>
            raceWithTimeout(settledPromise, 10),
          ),
        ]),
        25,
      )
    : waitForResultOrSteering(execution, clampedYieldTimeMs))
  return {
    executionId,
    execution,
  }
}

function formatToolResultField(label: string, value: string): string[] {
  if (!value) return []
  if (value.includes("\n")) {
    return [`${label}:`, value]
  }
  return [`${label}: ${value}`]
}

function formatToolResultJson(value: ToolProgramPlainValue): string {
  if (value === undefined) return ""
  try {
    return JSON.stringify(value, null, 2) ?? ""
  } catch {
    return "[unserializable Tool Program result]"
  }
}

function formatToolResultText(details: CodeModeToolResultDetails): string {
  const lines = [
    `status: ${details.status}`,
    `execution_id: ${details.execution_id}`,
  ]

  if (details.trace?.metadata?.yieldedForSteering === true) {
    lines.push(
      "A new instruction arrived. Review accepted operations before continuing with program_resume or terminating.",
    )
  }
  if (
    details.status === "running" &&
    Array.isArray(details.waiting_outside) &&
    details.waiting_outside.length > 0
  ) {
    lines.push(
      ...formatToolResultField("waiting", details.waiting_outside.join("; ")),
    )
  }
  if ("result" in details) {
    lines.push(
      ...formatToolResultField("result", formatToolResultJson(details.result)),
    )
  }

  if (typeof details.error === "string" && details.error.trim()) {
    lines.push(...formatToolResultField("error", details.error))
  }

  if (details.effects) lines.push(...renderProgramFailure(details.effects))
  if (details.pause) {
    lines.push(
      ...formatToolResultField(
        "pause",
        formatToolResultJson({
          pause_id: details.pause.pauseId,
          reason: details.pause.reason,
          message: details.pause.message,
        }),
      ),
    )
  }

  if (Array.isArray(details.logs) && details.logs.length > 0) {
    lines.push(
      ...formatToolResultField("logs", formatToolResultJson(details.logs)),
    )
  }

  return lines.join("\n")
}

const EMBEDDED_DATA_URL = /data:[^,\s"']*;base64,[A-Za-z0-9+/=]*/giu

function withoutEmbeddedDataUrls(text: string): string {
  return text.replace(
    EMBEDDED_DATA_URL,
    (url) =>
      `[embedded data URL omitted: ${url.length} characters; await image(path) displays an image file or image(entry) shows a file a tool returned]`,
  )
}

function buildToolResult(
  details: CodeModeToolResultDetails,
  isError = false,
  media: ToolProgramInputImageContent[] = [],
  maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS,
) {
  const enrichedDetails = {
    ...details,
    ...codeModeControllerMetadata(details.execution_id),
  }
  const text = truncateTextWithNotice(
    withoutEmbeddedDataUrls(formatToolResultText(enrichedDetails)),
    maxOutputTokens * APPROXIMATE_BYTES_PER_TOKEN,
    modelOutputTruncationSuffix(maxOutputTokens),
  )
  return {
    content: [
      {
        type: "input_text" as const,
        text,
      },
      ...media,
    ],
    details: enrichedDetails,
    ...(isError ? { isError: true } : {}),
  }
}

function isToolProgramLiveStatus(
  status: CodeModeToolResultDetails["status"],
): boolean {
  return ["pending", "running", "paused"].includes(status)
}

function isToolProgramErrorStatus(
  status: CodeModeToolResultDetails["status"],
): boolean {
  return ["failed", "terminated", "lost", "expired"].includes(status)
}

function modelMediaFromTraceDetails(
  details: CodeModeToolResultDetails,
): ToolProgramInputImageContent[] {
  return (details.trace?.media ?? []).flatMap((artifact) => {
    if (artifact.kind !== "image" || !artifact.uri) return []
    return [
      {
        type: "input_image" as const,
        mime: artifact.mimeType || "image/png",
        imageUrl: artifact.uri,
      },
    ]
  })
}

function decodeToolProgramLifecycleResult(
  value: unknown,
): ToolProgramLifecycleResultData {
  const decoded = Schema.decodeUnknownResult(ToolProgramLifecycleResult)(value)
  if (Result.isSuccess(decoded)) return decoded.success

  throw new Error(
    `Malformed Tool Program lifecycle result: ${String(decoded.failure)}`,
  )
}

function activeToolExecutionSnapshot(execution: ToolProgramExecutionState) {
  const waitingTools = Array.from(execution.activeToolExecutions.values()).map(
    (tool) => ({ ...tool }),
  )
  return {
    waitingTools,
    waitingTool:
      waitingTools.length > 0
        ? waitingTools[waitingTools.length - 1]
        : undefined,
  }
}

function executionLifecycleResult(
  executionId: string,
  execution: ToolProgramExecutionState,
): ToolProgramLifecycleResultData {
  const { waitingTool, waitingTools } = activeToolExecutionSnapshot(execution)
  const trace = executionTrace(executionId, execution)
  const lifecycleResult = {
    executionId,
    status: execution.status,
    diagnostics: trace.diagnostics,
    publicDiagnostics: trace.publicDiagnostics,
    logs: [...execution.logs],
    media: trace.media,
    permissionManifest: execution.permissionManifest,
    trace,
  }
  if (waitingTool) {
    Object.assign(lifecycleResult, {
      waitingOnTool: waitingTool,
      waitingOnTools: waitingTools,
    })
  }
  const waitingOutsideStatements = [
    ...new Set(execution.waitingOutside.values()),
  ]
  if (waitingOutsideStatements.length > 0) {
    Object.assign(lifecycleResult, {
      waitingOutside: waitingOutsideStatements,
    })
  }
  if (execution.status === "completed") {
    Object.assign(lifecycleResult, { result: execution.result ?? null })
  }
  if (trace.error) Object.assign(lifecycleResult, { error: trace.error })
  if (execution.currentPause) {
    Object.assign(lifecycleResult, { pause: execution.currentPause.state })
  }
  return decodeToolProgramLifecycleResult(lifecycleResult)
}

function durableExecutionLifecycleResult(
  execution: ToolProgramLifecycleLedgerRecord,
): ToolProgramLifecycleResultData {
  const failureSource =
    execution.status === "lost"
      ? "execution_lost"
      : execution.status === "expired"
        ? "host_pause_expired"
        : execution.status === "terminated"
          ? "cancelled"
          : execution.status === "failed"
            ? "internal"
            : undefined
  const error = failureSource
    ? normalizeToolProgramFailure({ source: failureSource })
    : undefined
  const permissionManifest = emptyPermissionManifest()
  const publicDiagnostics = error ? [error] : []
  const trace = {
    schemaVersion: 1 as const,
    executionId: execution.executionId,
    surfaceId: execution.owner.surfaceId,
    parentToolCallId: execution.owner.controllerToolCallId,
    source:
      "Durable Tool Program lifecycle lookup; source is not retained by this runtime.",
    status: execution.status,
    diagnostics: [],
    publicDiagnostics,
    toolExecutions: [],
    permissionManifest,
    logs: [],
    media: [],
    startedAt: execution.startedAt,
    updatedAt: execution.updatedAt,
    metadata: {
      durableLifecycle: {
        reconstructed: true,
      },
    },
  }
  if (error) Object.assign(trace, { error })
  if (execution.terminalAt) {
    Object.assign(trace, { completedAt: execution.terminalAt })
  }
  if (execution.publicTraceRef) {
    Object.assign(trace.metadata.durableLifecycle, {
      publicTraceRef: execution.publicTraceRef,
    })
  }
  if (execution.reconciliationReason) {
    Object.assign(trace.metadata.durableLifecycle, {
      reconciliationReason: execution.reconciliationReason,
    })
  }
  const lifecycleResult = {
    executionId: execution.executionId,
    status: execution.status,
    diagnostics: [],
    publicDiagnostics,
    logs: [],
    media: [],
    permissionManifest,
    trace,
  }
  if (error) Object.assign(lifecycleResult, { error })
  return decodeToolProgramLifecycleResult(lifecycleResult)
}

function lifecycleResultToCodeModeDetails(
  result: ToolProgramLifecycleResultData,
): CodeModeToolResultDetails {
  const details: CodeModeToolResultDetails = {
    status: result.status,
    execution_id: result.executionId,
    diagnostics: result.publicDiagnostics,
    execution_diagnostics: result.diagnostics,
    logs: [...result.logs],
    permission_manifest: result.permissionManifest,
    trace: result.trace,
  }
  if (result.waitingOnTool) {
    Object.assign(details, {
      waiting_on_tool: result.waitingOnTool,
      waiting_on_tools: result.waitingOnTools ?? [result.waitingOnTool],
    })
  }
  if (result.waitingOutside && result.waitingOutside.length > 0) {
    Object.assign(details, {
      waiting_outside: [...result.waitingOutside],
    })
  }
  if (result.status === "completed") {
    Object.assign(details, { result: result.result ?? null })
  }
  if (result.error) {
    Object.assign(details, {
      error: result.error.message,
      error_diagnostic: result.error,
    })
  }
  if (
    result.status === "failed" ||
    result.status === "expired" ||
    result.status === "lost" ||
    result.status === "terminated"
  ) {
    const effects = Option.getOrUndefined(
      Schema.decodeUnknownOption(ProgramFailureReport)(
        result.trace.metadata?.effects,
      ),
    )
    if (effects) Object.assign(details, { effects })
  }
  if (result.pause) Object.assign(details, { pause: result.pause })
  return details
}

async function completeCodeModeExecution(
  toolDispatchHost: CodeModeToolDispatchHost,
  executionId: string,
  execution: ToolProgramExecutionState,
) {
  await toolDispatchHost.completeExecution?.(
    {
      programExecutionId: executionId,
      parentToolCallId: execution.parentToolCallId,
    },
    execution,
  )
}

async function deleteTerminalExecution(input: {
  toolDispatchHost: CodeModeToolDispatchHost
  executions: ToolProgramExecutionRegistry
  executionId: string
  execution: ToolProgramExecutionState
}) {
  try {
    await completeCodeModeExecution(
      input.toolDispatchHost,
      input.executionId,
      input.execution,
    )
  } finally {
    input.executions.delete(input.executionId)
  }
}

function executorError(input: {
  code: string
  message: string
  kind?: ToolProgramPublicDiagnostic["kind"]
  retryable?: boolean
  details?: UnknownRecordData
}): ToolProgramExecutionErrorData {
  const decoded = Schema.decodeUnknownResult(ToolProgramExecutionError)({
    kind: input.kind ?? "internal_error",
    code: input.code,
    message: input.message,
    retryable: input.retryable ?? false,
  })
  if (Result.isSuccess(decoded)) return decoded.success

  return {
    kind: "internal_error",
    code: "tool_program_executor_error",
    message: "Tool Program executor failed.",
    retryable: false,
  }
}

async function terminateExecutionState(
  executionId: string,
  execution: ToolProgramExecutionState,
  message: string,
) {
  if (
    !isTerminalExecutionStatus(execution.status) &&
    !execution.abortController.signal.aborted
  ) {
    execution.promise = terminateLiveExecution(executionId, execution, message)
  }
  await execution.promise
}

async function terminateLiveExecution(
  executionId: string,
  execution: ToolProgramExecutionState,
  message: string,
) {
  const running = execution.promise
  execution.terminated = true
  closeOperationScope(execution, "terminated")
  execution.abortController.abort(message)
  const paused = execution.currentPause
  if (paused) {
    await Effect.runPromise(
      Deferred.succeed(paused.response, {
        pauseId: paused.state.pauseId,
        action: "cancel",
      }),
    )
  }
  cancelExecutionActivity(execution)
  await running.catch(() => undefined)
  await drainOperationAcknowledgements(execution)
  execution.acceptingChildUpdates = false
  execution.status = "terminated"
  execution.error = message
  const correlationId = `fault:${crypto.randomUUID()}`
  execution.publicError = executionPublicDiagnostic({
    status: "terminated",
    publicTraceRef: toolProgramPublicTraceRef(executionId, "terminated"),
    unsafeError: message,
    correlationId,
  })
  recordExecutionPrivateFault({
    execution,
    cause: new Error(message),
    diagnostic: execution.publicError,
  })
  execution.updatedAt = currentIsoTimestamp()
  execution.completedAt = execution.updatedAt
  await emitToolProgramLifecycle(executionId, execution, {
    kind: "terminal",
    status: "terminated",
    publicTraceRef: toolProgramPublicTraceRef(executionId, "terminated"),
    retentionExpiresAt: terminalRetentionExpiresAt(execution.updatedAt),
    occurredAt: execution.updatedAt,
  })
  await emitToolProgramLifecycle(executionId, execution, {
    kind: "lease_released",
    reason: "terminated",
    occurredAt: execution.updatedAt,
  })
}

function makeQuickJsToolProgramExecutorService(input: {
  catalog: CatalogEntry[]
  programInput: (() => Schema.Json | undefined) | undefined
  catalogService: ProgramCatalog
  toolDispatchHost: CodeModeToolDispatchHost
  bridgeExtensions: ReadonlyArray<ToolProgramBridgeExtension>
  values: ToolProgramValueStore
  replays: Map<string, ProgramReplay>
  initialYieldMs: number
  timeoutMs: number
  pauseLeaseMs: number
  memoryLimitBytes: number
  maxStackSizeBytes: number
  maxToolCalls: number
  maxConcurrentToolCalls: number
  maxLiveExecutions: number
  maxOutputBytes: number
  privateFaultService: ToolProgramPrivateFaultServiceApi
  lifecycleObserver?: ToolProgramLifecycleObserverApi
  runtimeLease?: ToolProgramRuntimeLease
  runtimeAbi: string
  manifestFingerprint: string
  surfaceId: string
  owner: ToolProgramExecutionAccessAddressData
  lifecycleLookupHost?: NonNullable<
    ExecutionSurfaceBootstrapInput["toolProgramLifecycleLookupHost"]
  >
}): ToolProgramExecutorServiceApi & {
  readonly shutdown: Effect.Effect<void, ToolProgramExecutionErrorData>
  readonly programStatus: (
    executionId: string,
  ) => ToolProgramLifecycleResultData["status"] | null
  readonly programYield: () => void
  readonly continueAfterSteering: (
    executionId: string,
    owner: ToolProgramExecutionAccessAddressData,
  ) => void
  readonly programStop: (reason: string) => Promise<void>
} {
  const executions: ToolProgramExecutionRegistry = new Map()
  const terminalExecutions = new Map<string, RetainedTerminalExecution>()
  const consumedHostResolutions = new Map<string, string>()
  const consumedHostPauses = new Set<string>()
  const inFlightHostPauses = new Set<string>()
  const reservedExecutions = new Set<string>()
  let liveExecutionCount = 0
  let admissionOpen = true

  const isTerminalLifecycleStatus = (status: string) =>
    status === "completed" ||
    status === "failed" ||
    status === "terminated" ||
    status === "lost" ||
    status === "expired"

  const sameTaskSurface = (
    owner: ToolProgramExecutionAccessAddressData | undefined,
    caller: ToolProgramExecutionAccessAddressData,
  ) =>
    !!owner &&
    owner.taskId === caller.taskId &&
    owner.surfaceId === caller.surfaceId &&
    owner.runtimeManifestFingerprint === caller.runtimeManifestFingerprint

  const ownerMatches = (
    execution: ToolProgramExecutionState,
    owner: ToolProgramExecutionAccessAddressData,
  ) =>
    sameTaskSurface(execution.owner, owner) &&
    execution.owner?.attemptId === owner.attemptId

  const ownerMismatchError = () =>
    executorError({
      kind: "permission_denied",
      code: "TOOL_PROGRAM_OWNER_MISMATCH",
      message: "The Tool Program execution is owned by another address.",
    })

  const priorAttemptActiveError = () =>
    executorError({
      kind: "invalid_data_value",
      code: "TOOL_PROGRAM_ATTEMPT_ENDED",
      message:
        "The Tool Program execution belonged to an earlier turn of this Task that has ended and is no longer live.",
    })

  const checkLiveOrPriorAttempt = (
    executionId: string,
    execution: ToolProgramExecutionState,
    owner: ToolProgramExecutionAccessAddressData,
  ) => {
    if (ownerMatches(execution, owner)) return Effect.succeed(undefined)
    if (!sameTaskSurface(execution.owner, owner)) {
      return Effect.fail(ownerMismatchError())
    }
    if (isTerminalLifecycleStatus(execution.status)) {
      return Effect.succeed(executionLifecycleResult(executionId, execution))
    }
    return Effect.fail(priorAttemptActiveError())
  }

  const deleteRetainedTerminalExecution = (executionId: string) => {
    const terminal = terminalExecutions.get(executionId)
    if (!terminal) return
    terminalExecutions.delete(executionId)
    input.values.end(executionId)
    Effect.runSync(
      input.privateFaultService.erase(terminal.privateFaultCorrelationIds),
    )
  }

  const collectTerminalExecutions = () => {
    const now = Date.now()
    for (const [executionId, terminal] of terminalExecutions) {
      if (terminal.expiresAtMs <= now) {
        deleteRetainedTerminalExecution(executionId)
      }
    }
    const maxRetained = Math.max(32, input.maxLiveExecutions * 4)
    while (terminalExecutions.size > maxRetained) {
      const oldest = terminalExecutions.keys().next().value
      if (typeof oldest !== "string") break
      deleteRetainedTerminalExecution(oldest)
    }
  }

  const retainedTerminalResult = (
    executionId: string,
    owner: ToolProgramExecutionAccessAddressData,
  ) => {
    collectTerminalExecutions()
    const terminal = terminalExecutions.get(executionId)
    if (!terminal) return undefined
    if (!sameTaskSurface(terminal.owner, owner)) return ownerMismatchError()
    return terminal.result
  }

  const notFoundError = () =>
    executorError({
      kind: "invalid_data_value",
      code: "TOOL_PROGRAM_EXECUTION_NOT_FOUND",
      message: "The Tool Program execution id is not known to this owner.",
    })

  const lookupDurableExecution = (
    request: ToolProgramExecutionLookupRequestData,
  ): Effect.Effect<
    ToolProgramLifecycleResultData | null,
    ToolProgramExecutionErrorData
  > => {
    if (!input.lifecycleLookupHost) return Effect.succeed(null)
    return Effect.tryPromise({
      try: () => input.lifecycleLookupHost!.lookup(request),
      catch: () =>
        executorError({
          code: "tool_program_lifecycle_lookup_failed",
          message: "Tool Program durable lifecycle lookup failed.",
        }),
    }).pipe(
      Effect.flatMap((lookup) => {
        if (lookup.status === "not_found") return Effect.succeed(null)
        const execution = lookup.execution
        if (execution.executionId !== request.executionId) {
          return Effect.fail(
            executorError({
              kind: "permission_denied",
              code: "TOOL_PROGRAM_EXECUTION_LOOKUP_MISMATCH",
              message:
                "The durable lifecycle response identifies another execution.",
            }),
          )
        }
        if (!sameTaskSurface(execution.owner, request.owner)) {
          return Effect.fail(ownerMismatchError())
        }
        if (
          execution.owner.attemptId !== request.owner.attemptId &&
          !isTerminalLifecycleStatus(execution.status)
        ) {
          return Effect.fail(priorAttemptActiveError())
        }
        return Effect.succeed(durableExecutionLifecycleResult(execution))
      }),
    )
  }

  const cleanupTerminalExecution = async (request: {
    executionId: string
    execution: ToolProgramExecutionState
  }) => {
    if (request.execution.cleanup) return request.execution.cleanup
    try {
      if (request.execution.owner) {
        terminalExecutions.set(request.executionId, {
          owner: request.execution.owner,
          result: executionLifecycleResult(
            request.executionId,
            request.execution,
          ),
          privateFaultCorrelationIds: [
            ...request.execution.privateFaultCorrelationIds,
          ],
          expiresAtMs: Date.now() + DEFAULT_TERMINAL_RETENTION_MS,
        })
        collectTerminalExecutions()
      } else {
        Effect.runSync(
          input.privateFaultService.erase([
            ...request.execution.privateFaultCorrelationIds,
          ]),
        )
      }
      request.execution.cleanup = deleteTerminalExecution({
        toolDispatchHost: input.toolDispatchHost,
        executions,
        ...request,
      })
      await request.execution.cleanup
    } finally {
      for (const [resolutionId, executionId] of consumedHostResolutions) {
        if (executionId === request.executionId) {
          consumedHostResolutions.delete(resolutionId)
        }
      }
      for (const pauseKey of consumedHostPauses) {
        if (pauseKey.startsWith(`${request.executionId}\u0000`)) {
          consumedHostPauses.delete(pauseKey)
        }
      }
      if (reservedExecutions.delete(request.executionId)) {
        liveExecutionCount = Math.max(0, liveExecutionCount - 1)
      }
    }
  }

  const decodeLookupRequest = (
    rawRequest: unknown,
  ): Effect.Effect<
    ToolProgramExecutionLookupRequestData,
    ToolProgramExecutionErrorData
  > =>
    Effect.gen(function* () {
      const decoded = Schema.decodeUnknownResult(
        ToolProgramExecutionLookupRequest,
      )(rawRequest)
      if (Result.isSuccess(decoded)) return decoded.success

      return yield* Effect.fail(
        executorError({
          code: "invalid_tool_program_execution_lookup_request",
          message: "Invalid Tool Program execution lookup request.",
          details: { cause: { redacted: true, type: "schema_error" } },
        }),
      )
    })

  return {
    programStatus: (executionId) => {
      const execution = executions.get(executionId)
      if (execution) {
        return ownerMatches(execution, input.owner) ||
          isTerminalLifecycleStatus(execution.status)
          ? execution.status
          : null
      }
      const retained = retainedTerminalResult(executionId, input.owner)
      return retained && "executionId" in retained ? retained.status : null
    },
    programYield: () => {
      for (const execution of executions.values())
        if (ownerMatches(execution, input.owner))
          requestSteeringYield(execution)
    },
    continueAfterSteering: (executionId, owner) => {
      const execution = executions.get(executionId)
      if (!execution?.steering || !ownerMatches(execution, owner)) return
      execution.steering = false
      holdActiveClockWhileWaitingOutside(execution)
      signalActivity(execution)
    },
    programStop: async (reason) => {
      for (const [executionId, execution] of executions.entries())
        if (execution.status === "running" || execution.status === "paused") {
          await terminateExecutionState(executionId, execution, reason)
          await cleanupTerminalExecution({ executionId, execution }).catch(
            () => undefined,
          )
        }
    },
    shutdown: Effect.gen(function* () {
      admissionOpen = false
      yield* Effect.forEach(
        [...executions],
        ([executionId, execution]) =>
          Effect.tryPromise({
            try: async () => {
              if (
                execution.status === "running" ||
                execution.status === "paused"
              )
                await terminateExecutionState(
                  executionId,
                  execution,
                  "Code Mode runtime scope closed.",
                )
              await cleanupTerminalExecution({ executionId, execution })
            },
            catch: () =>
              executorError({
                code: "tool_program_shutdown_failed",
                message:
                  "Tool Program runtime scope could not drain its executions.",
              }),
          }),
        { concurrency: "unbounded", discard: true },
      )
    }),
    run: (rawRequest) =>
      Effect.gen(function* () {
        if (!admissionOpen)
          return yield* Effect.fail(
            executorError({
              code: "tool_program_runtime_closed",
              message: "Tool Program runtime scope is closed.",
            }),
          )
        const decoded = Schema.decodeUnknownResult(ToolProgramRunRequest)(
          rawRequest,
        )
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            executorError({
              code: "invalid_tool_program_run_request",
              message: "Invalid Tool Program run request.",
              details: { cause: { redacted: true, type: "schema_error" } },
            }),
          )
        }

        const request = decoded.success
        if (!request.parentToolCallId) {
          return yield* Effect.fail(
            executorError({
              code: "invalid_tool_program_run_request",
              message:
                "Code Mode Tool Program runs require a parent tool call id.",
            }),
          )
        }
        if (liveExecutionCount >= input.maxLiveExecutions) {
          return yield* Effect.fail(
            executorError({
              kind: "resource_limit_exceeded",
              code: "TOOL_PROGRAM_LIVE_EXECUTION_LIMIT_EXCEEDED",
              message: `Tool Program live-execution limit of ${input.maxLiveExecutions} was reached.`,
              retryable: true,
            }),
          )
        }
        liveExecutionCount += 1
        let slotAccounted = false
        const releaseSlotIfUnaccounted = () => {
          if (!slotAccounted) {
            slotAccounted = true
            liveExecutionCount = Math.max(0, liveExecutionCount - 1)
          }
        }
        const parentToolCallId = request.parentToolCallId
        const replay = input.replays.get(parentToolCallId)
        input.replays.delete(parentToolCallId)
        const started = yield* Effect.tryPromise({
          try: () =>
            startToolProgramExecution({
              code: request.source,
              programInput:
                request.arguments?.input === undefined
                  ? input.programInput?.()
                  : Schema.decodeUnknownSync(Schema.Json)(
                      request.arguments.input,
                    ),
              capture: request.arguments?.capture,
              modules:
                request.arguments?.modules === undefined
                  ? undefined
                  : Schema.decodeUnknownSync(CapturedModules, {
                      onExcessProperty: "error",
                    })(request.arguments.modules),
              catalog: input.catalog,
              catalogService: input.catalogService,
              toolDispatchHost: input.toolDispatchHost,
              bridgeExtensions: input.bridgeExtensions,
              values: input.values,
              replay,
              executions,
              parentToolCallId,
              yieldTimeMs: Math.min(
                Math.max(
                  0,
                  Math.trunc(request.yieldTimeMs ?? input.initialYieldMs),
                ),
                input.timeoutMs,
              ),
              timeoutMs: input.timeoutMs,
              pauseLeaseMs: input.pauseLeaseMs,
              memoryLimitBytes: input.memoryLimitBytes,
              maxStackSizeBytes: input.maxStackSizeBytes,
              maxToolCalls: input.maxToolCalls,
              maxConcurrentToolCalls: input.maxConcurrentToolCalls,
              maxLiveExecutions: input.maxLiveExecutions,
              maxOutputBytes: input.maxOutputBytes,
              privateFaultService: input.privateFaultService,
              lifecycleObserver: input.lifecycleObserver,
              runtimeLease: input.runtimeLease,
              runtimeAbi: input.runtimeAbi,
              manifestFingerprint: input.manifestFingerprint,
              surfaceId: input.surfaceId,
              owner: input.owner,
            }),
          catch: (_cause) =>
            executorError({
              code: "tool_program_run_failed",
              message: "Tool Program execution could not be started.",
            }),
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? Effect.sync(releaseSlotIfUnaccounted)
              : Effect.void,
          ),
        )
        reservedExecutions.add(started.executionId)
        slotAccounted = true

        let result: ToolProgramLifecycleResultData
        try {
          result = executionLifecycleResult(
            started.executionId,
            started.execution,
          )
        } catch {
          yield* Effect.tryPromise({
            try: () => cleanupTerminalExecution(started),
            catch: () =>
              executorError({
                code: "tool_program_cleanup_failed",
                message: "Tool Program execution cleanup failed.",
              }),
          }).pipe(Effect.ignore)
          return yield* Effect.fail(
            executorError({
              code: "tool_program_run_failed",
              message: "Tool Program execution result could not be encoded.",
            }),
          )
        }
        if (
          started.execution.status === "completed" ||
          started.execution.status === "failed" ||
          started.execution.status === "terminated" ||
          started.execution.status === "expired"
        ) {
          yield* Effect.tryPromise({
            try: () => cleanupTerminalExecution(started),
            catch: (_cause) =>
              executorError({
                code: "tool_program_cleanup_failed",
                message: "Tool Program execution cleanup failed.",
              }),
          })
        }

        return result
      }),
    poll: (rawRequest) =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(ToolProgramPollRequest)(
          rawRequest,
        )
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            executorError({
              kind: "invalid_data_value",
              code: "invalid_tool_program_poll_request",
              message: "Invalid Tool Program poll request.",
            }),
          )
        }
        const request = decoded.success
        const execution = executions.get(request.executionId)
        if (!execution) {
          const retained = retainedTerminalResult(
            request.executionId,
            request.owner,
          )
          if (retained && "executionId" in retained) return retained
          if (retained) return yield* Effect.fail(retained)
          const durable = yield* lookupDurableExecution(request)
          return durable ?? (yield* Effect.fail(notFoundError()))
        }
        const access = yield* checkLiveOrPriorAttempt(
          request.executionId,
          execution,
          request.owner,
        )
        if (access) return access
        const emitHeartbeat = () =>
          Effect.tryPromise({
            try: () =>
              emitToolProgramLifecycle(request.executionId, execution, {
                kind: "heartbeat",
                activeTimeMs: toolProgramActiveTimeMs(execution),
              }),
            catch: () =>
              executorError({
                code: "tool_program_lifecycle_heartbeat_failed",
                message: "Tool Program lifecycle heartbeat failed.",
              }),
          })
        const yieldTimeMs = request.yieldTimeMs ?? input.initialYieldMs
        if (execution.status === "paused") {
          yield* Effect.tryPromise({
            try: () => waitForActivityWithin(execution, yieldTimeMs),
            catch: () =>
              executorError({
                code: "tool_program_poll_failed",
                message: "Tool Program poll failed.",
              }),
          })
          if (
            execution.status !== "paused" &&
            !isTerminalExecutionStatus(execution.status)
          ) {
            yield* emitHeartbeat()
          }
        } else {
          if (!isTerminalExecutionStatus(execution.status)) {
            yield* emitHeartbeat()
          }
          yield* Effect.tryPromise({
            try: () =>
              waitForResultOrSteering(
                execution,
                Math.min(Math.max(0, Math.trunc(yieldTimeMs)), input.timeoutMs),
              ),
            catch: () =>
              executorError({
                code: "tool_program_poll_failed",
                message: "Tool Program poll failed.",
              }),
          })
        }
        const result = executionLifecycleResult(request.executionId, execution)
        if (
          execution.status === "completed" ||
          execution.status === "failed" ||
          execution.status === "terminated" ||
          execution.status === "expired"
        ) {
          yield* Effect.tryPromise({
            try: () =>
              cleanupTerminalExecution({
                executionId: request.executionId,
                execution,
              }),
            catch: () =>
              executorError({
                code: "tool_program_cleanup_failed",
                message: "Tool Program execution cleanup failed.",
              }),
          })
        }
        return result
      }),
    resumeModel: (rawRequest) =>
      Effect.gen(function* () {
        const envelope = Schema.decodeUnknownResult(
          Schema.Struct({
            executionId: Schema.String,
            owner: ToolProgramExecutionAccessAddress,
            yieldTimeMs: Schema.optional(Schema.Finite),
            response: Schema.Struct({ pauseId: Schema.String }),
          }),
          { onExcessProperty: "preserve" },
        )(rawRequest)
        if (Result.isFailure(envelope)) {
          return yield* Effect.fail(
            executorError({
              kind: "invalid_data_value",
              code: "invalid_tool_program_model_resume_envelope",
              message: "Invalid Tool Program model resume envelope.",
            }),
          )
        }
        const execution = executions.get(envelope.success.executionId)
        if (!execution) {
          const retained = retainedTerminalResult(
            envelope.success.executionId,
            envelope.success.owner,
          )
          if (retained && "executionId" in retained) return retained
          if (retained) return yield* Effect.fail(retained)
          const durable = yield* lookupDurableExecution(envelope.success)
          return durable ?? (yield* Effect.fail(notFoundError()))
        }
        const access = yield* checkLiveOrPriorAttempt(
          envelope.success.executionId,
          execution,
          envelope.success.owner,
        )
        if (access) return access
        const paused = execution.currentPause
        if (!paused) {
          return yield* Effect.fail(
            executorError({
              code: "tool_program_not_paused",
              message: "The Tool Program execution is not paused.",
            }),
          )
        }
        if (paused.state.authority === "host") {
          return yield* Effect.fail(
            executorError({
              kind: "permission_denied",
              code: "tool_program_host_control_required",
              message:
                "The execution is paused for host authority and cannot be model-resumed.",
            }),
          )
        }
        const decoded = Schema.decodeUnknownResult(
          ToolProgramModelResumeRequest,
          { onExcessProperty: "error" },
        )(rawRequest)
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            executorError({
              kind: "invalid_data_value",
              code: "invalid_tool_program_model_resume_request",
              message: "Invalid Tool Program model resume request.",
            }),
          )
        }
        const request = decoded.success
        if (request.response.pauseId !== paused.state.pauseId) {
          return yield* Effect.fail(
            executorError({
              code: "tool_program_pause_id_mismatch",
              message: "The model response targets another pause.",
            }),
          )
        }
        const copiedResponse = copyToolProgramPlainData({
          value: request.response,
          mode: "pause_payload",
        })
        if (!copiedResponse.ok) {
          return yield* Effect.fail(
            executorError({
              kind: "invalid_data_value",
              code: copiedResponse.failure.code,
              message: `Invalid Tool Program model resume data at ${copiedResponse.failure.path}.`,
            }),
          )
        }
        const response = Schema.decodeUnknownSync(ToolProgramResumeResponse)(
          copiedResponse.value,
          { onExcessProperty: "error" },
        )
        const resumed = yield* Effect.tryPromise({
          try: () =>
            Effect.runPromise(
              Deferred.succeed(paused.response, {
                pauseId: response.pauseId,
                action: response.action,
                ...(response.content === undefined
                  ? {}
                  : { content: response.content }),
              }),
            ),
          catch: () =>
            executorError({
              code: "tool_program_model_resume_failed",
              message: "Tool Program model resume failed.",
            }),
        })
        if (!resumed) {
          return yield* Effect.fail(
            executorError({
              code: "tool_program_model_resume_failed",
              message: "Tool Program pause is no longer active.",
            }),
          )
        }
        yield* Effect.tryPromise({
          try: () =>
            waitForResultOrSteering(
              execution,
              Math.min(
                Math.max(
                  0,
                  Math.trunc(request.yieldTimeMs ?? input.initialYieldMs),
                ),
                input.timeoutMs,
              ),
            ),
          catch: () =>
            executorError({
              code: "tool_program_model_resume_failed",
              message: "Tool Program model resume failed.",
            }),
        })
        const result = executionLifecycleResult(request.executionId, execution)
        if (
          execution.status === "completed" ||
          execution.status === "failed" ||
          execution.status === "terminated" ||
          execution.status === "expired"
        ) {
          yield* Effect.tryPromise({
            try: () =>
              cleanupTerminalExecution({
                executionId: request.executionId,
                execution,
              }),
            catch: () =>
              executorError({
                code: "tool_program_cleanup_failed",
                message: "Tool Program execution cleanup failed.",
              }),
          })
        }
        return result
      }),
    resolveHostPause: (rawRequest) =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(
          Schema.Struct({ command: ToolProgramHostResolutionCommand }),
          { onExcessProperty: "error" },
        )(rawRequest)
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            executorError({
              code: "invalid_tool_program_host_resolution",
              message: "Invalid Tool Program host resolution command.",
              details: { cause: { redacted: true, type: "schema_error" } },
            }),
          )
        }

        const command: ToolProgramHostResolutionCommandData =
          decoded.success.command
        const refuse = (
          code: string,
          message: string,
          status: "replayed" | "refused" = "refused",
        ): ToolProgramHostResolutionConsumption => ({
          status,
          resolutionId: command.resolutionId,
          diagnostic: publicDiagnostic({
            kind: "permission_denied",
            code,
            message,
          }),
        })

        const pauseKey = `${command.executionId}\u0000${command.pauseId}\u0000${command.requestedActionDigest}`
        if (
          consumedHostResolutions.has(command.resolutionId) ||
          consumedHostPauses.has(pauseKey) ||
          inFlightHostPauses.has(pauseKey)
        ) {
          return refuse(
            "HOST_RESOLUTION_REPLAYED",
            "The host resolution was already consumed.",
            "replayed",
          )
        }

        const execution = executions.get(command.executionId)
        const paused = execution?.currentPause
        if (!execution || !paused || paused.state.authority !== "host") {
          return refuse(
            "HOST_RESOLUTION_TARGET_MISMATCH",
            "The host resolution does not target a live host-authority pause.",
          )
        }

        const owner = execution.owner
        const request = paused.state.request
        const now = Date.now()
        if (
          !owner ||
          owner.taskId !== command.taskId ||
          owner.attemptId !== command.attemptId ||
          paused.state.pauseId !== command.pauseId ||
          request.toolCallId !== command.childToolCallId ||
          request.toolPath !== command.toolPath ||
          paused.requestedActionDigest !== command.requestedActionDigest
        ) {
          return refuse(
            "HOST_RESOLUTION_BINDING_MISMATCH",
            "The host resolution does not match the paused action and owner.",
          )
        }
        if (
          !Number.isFinite(Date.parse(command.issuedAt)) ||
          !Number.isFinite(Date.parse(command.expiresAt)) ||
          Date.parse(command.issuedAt) > now ||
          Date.parse(command.expiresAt) <= now
        ) {
          return refuse(
            "HOST_RESOLUTION_EXPIRED",
            "The host resolution is expired or not yet valid.",
          )
        }

        if (!input.toolDispatchHost.resolvePaused) {
          return refuse(
            "HOST_RESOLUTION_CONTINUATION_UNAVAILABLE",
            "The paused child tool has no host-owned continuation.",
          )
        }
        inFlightHostPauses.add(pauseKey)
        return yield* Effect.gen(function* () {
          const rawDispatchResult = yield* Effect.tryPromise({
            try: () => input.toolDispatchHost.resolvePaused!(command),
            catch: () =>
              executorError({
                code: "tool_program_host_dispatch_resume_failed",
                message: "The paused child tool could not be resolved.",
              }),
          })
          const normalizedDispatchResult = normalizePrivateToolDispatchResult({
            execution,
            result: rawDispatchResult,
          })
          if (normalizedDispatchResult.status === "paused") {
            return refuse(
              "HOST_RESOLUTION_CONTINUATION_PAUSED_AGAIN",
              "The approved child tool did not reach a terminal outcome.",
            )
          }
          const copiedResult = copyToolProgramPlainData({
            value: normalizedDispatchResult,
            mode: "outbound_result",
          })
          if (!copiedResult.ok) {
            return refuse(
              "HOST_RESOLUTION_INVALID_RESULT",
              "The resolved child tool returned invalid Tool Program data.",
            )
          }
          if (containsEmbeddedDataUrl(copiedResult.value)) {
            return refuse(
              "HOST_RESOLUTION_EMBEDDED_MEDIA_FORBIDDEN",
              "The resolved child tool returned embedded base64 media.",
            )
          }
          const sanitizedResult = decodeCodeModeProgramToolResult(
            copiedResult.value,
          )
          if (
            paused.expired ||
            execution.terminated ||
            execution.currentPause !== paused
          ) {
            return refuse(
              "HOST_RESOLUTION_EXPIRED",
              "The paused child tool is no longer active.",
            )
          }
          const inertOutcome = {
            decision: command.decision,
            outcome: sanitizedResult.result,
          }
          const settled = yield* Effect.tryPromise({
            try: () =>
              Effect.runPromise(
                Deferred.succeed(paused.response, {
                  pauseId: paused.state.pauseId,
                  action:
                    command.decision === "allow"
                      ? "accept"
                      : command.decision === "deny"
                        ? "decline"
                        : "cancel",
                  content: inertOutcome,
                  dispatchResult: sanitizedResult,
                }),
              ),
            catch: (_cause) =>
              executorError({
                code: "tool_program_host_resume_failed",
                message: "Tool Program host resume failed.",
              }),
          })
          if (!settled) {
            return refuse(
              "HOST_RESOLUTION_EXPIRED",
              "The paused child tool is no longer awaiting resolution.",
            )
          }
          consumedHostResolutions.set(command.resolutionId, command.executionId)
          consumedHostPauses.add(pauseKey)

          return {
            status: "consumed" as const,
            resolutionId: command.resolutionId,
            consumedAt: currentIsoTimestamp(),
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              inFlightHostPauses.delete(pauseKey)
            }),
          ),
        )
      }),
    getExecution: (rawRequest) =>
      Effect.gen(function* () {
        const request = yield* decodeLookupRequest(rawRequest)
        const execution = executions.get(request.executionId)
        if (!execution) {
          const retained = retainedTerminalResult(
            request.executionId,
            request.owner,
          )
          if (!retained) return yield* lookupDurableExecution(request)
          if (!("executionId" in retained)) {
            return yield* Effect.fail(retained)
          }
          return retained
        }
        const access = yield* checkLiveOrPriorAttempt(
          request.executionId,
          execution,
          request.owner,
        )
        if (access) return access

        return executionLifecycleResult(request.executionId, execution)
      }),
    terminate: (rawRequest) =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownResult(ToolProgramTerminateRequest)(
          rawRequest,
        )
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            executorError({
              code: "invalid_tool_program_execution_lookup_request",
              message: "Invalid Tool Program execution lookup request.",
              details: { cause: { redacted: true, type: "schema_error" } },
            }),
          )
        }

        const request = decoded.success
        const execution = executions.get(request.executionId)
        if (!execution) {
          const retained = retainedTerminalResult(
            request.executionId,
            request.owner,
          )
          if (retained && "executionId" in retained) return retained
          if (retained) return yield* Effect.fail(retained)
          const durable = yield* lookupDurableExecution(request)
          return durable ?? (yield* Effect.fail(notFoundError()))
        }
        const access = yield* checkLiveOrPriorAttempt(
          request.executionId,
          execution,
          request.owner,
        )
        if (access) return access

        yield* Effect.tryPromise({
          try: () =>
            terminateExecutionState(
              request.executionId,
              execution,
              "Code Mode execution terminated.",
            ),
          catch: (_cause) =>
            executorError({
              code: "tool_program_terminate_failed",
              message: "Tool Program termination failed.",
            }),
        })
        const result = executionLifecycleResult(request.executionId, execution)
        yield* Effect.tryPromise({
          try: () =>
            cleanupTerminalExecution({
              executionId: request.executionId,
              execution,
            }),
          catch: (_cause) =>
            executorError({
              code: "tool_program_cleanup_failed",
              message: "Tool Program execution cleanup failed.",
            }),
        })
        return result
      }),
  }
}

export type CodeModeRuntimeKernelInput = Parameters<
  ExecutionSurfaceDefinition<
    ToolProgramRuntimeRunnerConfigData | null,
    ExecutionSurfaceBootstrapInput
  >["bootstrap"]
>[0] & {
  readonly bridgeExtensions?: ReadonlyArray<ToolProgramBridgeExtension>
}

export function createCodeModeRuntimeKernel(input: CodeModeRuntimeKernelInput) {
  return Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope)
    return yield* Effect.gen(function* () {
      if (!input.toolDispatchHost) {
        throw new Error(
          "Code Mode requires a tool dispatch host; refusing to bootstrap without host-routed tool execution.",
        )
      }
      const catalog = buildToolExecutionCatalog(input.rawToolInventory)
      const catalogService = programCatalog(input, catalog)
      const toolDispatchHost = createCodeModeToolDispatchHost(
        input.toolDispatchHost,
        input.execution.surfaceId,
        catalogService,
        input.placeHost,
      )
      const privateFaultService =
        yield* makeInMemoryToolProgramPrivateFaultService()
      const bridgeRegistry = makeInMemoryToolProgramBridgeRegistry()
      for (const extension of input.bridgeExtensions ?? []) {
        yield* bridgeRegistry.register(extension)
      }
      const runnerConfig = yield* Schema.decodeUnknownEffect(
        ToolProgramRuntimeRunnerConfig,
        { onExcessProperty: "error" },
      )(input.execution.runnerConfig ?? {})
      yield* bridgeRegistry.register(
        workflowPreview({
          host: input.placeHost,
          catalog: catalogService,
          config: runnerConfig,
          bootstrap: (sample) =>
            buildExecutionSource(
              input.bridgeExtensions ?? [],
              sample,
              "workflow",
              false,
            ),
          read: readCryoResultState,
        }),
      )
      const bridgeExtensions = yield* bridgeRegistry.list()
      const initialYieldMs =
        runnerConfig.initialYieldMs !== undefined
          ? Math.max(0, runnerConfig.initialYieldMs)
          : DEFAULT_INITIAL_YIELD_MS
      const timeoutMs = Math.min(
        runnerConfig.programBudget?.timeoutMs ?? Infinity,
        runnerConfig.timeoutMs !== undefined
          ? Math.max(100, runnerConfig.timeoutMs)
          : DEFAULT_EXECUTION_TIMEOUT_MS,
      )
      const pauseLeaseMs =
        runnerConfig.pauseLeaseMs !== undefined
          ? Math.max(100, runnerConfig.pauseLeaseMs)
          : DEFAULT_PAUSE_LEASE_MS
      const memoryLimitBytes =
        runnerConfig.memoryLimitBytes !== undefined
          ? Math.max(1024 * 1024, runnerConfig.memoryLimitBytes)
          : DEFAULT_MEMORY_LIMIT_BYTES
      const maxStackSizeBytes =
        runnerConfig.maxStackSizeBytes !== undefined
          ? Math.max(64 * 1024, runnerConfig.maxStackSizeBytes)
          : DEFAULT_MAX_STACK_SIZE_BYTES
      const maxToolCalls = Math.min(
        runnerConfig.programBudget?.maxToolCalls ?? Infinity,
        runnerConfig.maxToolCalls !== undefined
          ? Math.max(0, runnerConfig.maxToolCalls)
          : DEFAULT_MAX_TOOL_CALLS,
      )
      const maxConcurrentToolCalls =
        runnerConfig.maxConcurrentToolCalls !== undefined
          ? Math.max(1, runnerConfig.maxConcurrentToolCalls)
          : DEFAULT_MAX_CONCURRENT_TOOL_CALLS
      const maxLiveExecutions =
        runnerConfig.maxLiveExecutions !== undefined
          ? Math.max(1, runnerConfig.maxLiveExecutions)
          : DEFAULT_MAX_LIVE_EXECUTIONS
      const maxOutputBytes =
        runnerConfig.maxOutputBytes !== undefined
          ? Math.max(1, runnerConfig.maxOutputBytes)
          : DEFAULT_MAX_OUTPUT_BYTES
      const maxOutputTokens =
        runnerConfig.maxOutputTokens !== undefined
          ? Math.max(1, runnerConfig.maxOutputTokens)
          : DEFAULT_MAX_OUTPUT_TOKENS
      const values = makeTaskValueStore(input.taskValuesHost)
      const replays = new Map<string, ProgramReplay>()
      const runToolDescription = programRunDescription({
        maxToolCalls,
        maxConcurrentToolCalls,
        timeoutMs,
      })
      const resumeToolDescription = fittedOuterToolDescription({
        tool: "program_resume",
        description: buildProgramResumeToolDescription(),
      })
      const executionOwner: ToolProgramExecutionAccessAddressData =
        input.toolProgramOwner ?? {
          taskId: `ephemeral-task:${crypto.randomUUID()}`,
          attemptId: `ephemeral-attempt:${crypto.randomUUID()}`,
          surfaceId: input.execution.surfaceId,
          runtimeManifestFingerprint: `ephemeral-manifest:${crypto.randomUUID()}`,
        }
      const executorService = makeQuickJsToolProgramExecutorService({
        catalog,
        programInput: input.programInput,
        catalogService,
        toolDispatchHost,
        bridgeExtensions,
        values,
        replays,
        initialYieldMs,
        timeoutMs,
        pauseLeaseMs,
        memoryLimitBytes,
        maxStackSizeBytes,
        maxToolCalls,
        maxConcurrentToolCalls,
        maxLiveExecutions,
        maxOutputBytes,
        privateFaultService,
        lifecycleObserver: input.toolProgramLifecycleObserver,
        lifecycleLookupHost: input.toolProgramLifecycleLookupHost,
        runtimeLease: input.toolProgramRuntimeLease,
        runtimeAbi: input.runtimeAbi ?? TOOL_PROGRAM_RUNTIME_ABI,
        manifestFingerprint:
          input.runtimeManifestFingerprint ??
          executionOwner.runtimeManifestFingerprint,
        surfaceId: input.execution.surfaceId,
        owner: executionOwner,
      })
      yield* Effect.addFinalizer(() =>
        executorService.shutdown.pipe(Effect.orDie),
      )

      const restoredDispatches = new Map<string, string>()
      const settlePlace = async (
        details: CodeModeToolResultDetails,
      ): Promise<CodeModeToolResultDetails> => {
        if (!isToolProgramLiveStatus(details.status)) {
          const executionId =
            restoredDispatches.get(details.execution_id) ?? details.execution_id
          restoredDispatches.delete(details.execution_id)
          await input.placeHost?.settle?.({ executionId })
        }
        return details
      }

      const admitRun = async (
        runInput: CodeModeProgramRunInput,
        context: { readonly toolCallId: string; readonly abort?: AbortSignal },
      ) => {
        const opened = await openProgramReplay({
          host: input.programReplayHost,
          controllerToolCallId: context.toolCallId,
        })
        const restore = {
          recording: opened.replay.recording,
          historical: opened.replay.historical,
          frozen: opened.snapshot?.frozen,
        }
        const captured = await Effect.runPromise(
          Schema.decodeUnknownEffect(CodeModeProgramRunInput, {
            onExcessProperty: "error",
          })(runInput).pipe(
            Effect.mapError(() => ({
              message:
                "Supply exactly one nonempty source or Task-relative .ts file, optional JSON input and a nonnegative integer yield_time_ms.",
            })),
            Effect.flatMap((request) =>
              captureProgram(
                request,
                input.placeHost,
                context.abort
                  ? AbortSignal.any([
                      context.abort,
                      AbortSignal.timeout(timeoutMs),
                    ])
                  : AbortSignal.timeout(timeoutMs),
                false,
                restore,
              ),
            ),
            Effect.result,
          ),
        )
        if (Result.isFailure(captured)) {
          const effects = new ProgramEffects()
          if (restore.frozen) effects.restore(restore.frozen.effects)
          restoreProgramEffects(
            { replay: opened.replay, effects },
            () => undefined,
          )
          const diagnostic: ToolProgramPublicDiagnostic = {
            kind: "invalid_tool_input",
            code: restore.historical
              ? "TOOL_CALL_INTERRUPTED"
              : "program_source_invalid",
            message: restore.historical
              ? "interrupted: The saved program requires a different host, graph or compiler. " +
                effects.review()
              : captured.failure.message,
            retryable: false,
          }
          return buildToolResult(
            {
              status: "failed",
              effects: effects.failure(
                undefined,
                restore.historical
                  ? "interrupted: previous program"
                  : undefined,
                !restore.historical && "location" in captured.failure
                  ? captured.failure.location
                  : undefined,
              ),
              execution_id: "rejected_" + crypto.randomUUID(),
              error: diagnostic.message,
              error_diagnostic: diagnostic,
            },
            true,
            [],
            maxOutputTokens,
          )
        }
        const { yield_time_ms } = runInput
        const { code: source, capture, modules } = captured.success
        if (opened.values === undefined || opened.snapshot !== undefined) {
          await values.ready()
        } else {
          await values.seed(opened.values)
        }
        replays.set(context.toolCallId, opened.replay)
        let lifecycleResult: ToolProgramLifecycleResultData
        try {
          lifecycleResult = await Effect.runPromise(
            executorService
              .run({
                source,
                arguments: { input: capture.input, capture, modules },
                parentToolCallId: context.toolCallId,
                yieldTimeMs:
                  typeof yield_time_ms === "number" &&
                  Number.isFinite(yield_time_ms)
                    ? Math.min(
                        Math.max(0, Math.trunc(yield_time_ms)),
                        timeoutMs,
                      )
                    : initialYieldMs,
              })
              .pipe(Effect.mapError((error) => new Error(error.message))),
          )
        } finally {
          replays.delete(context.toolCallId)
        }
        const original = opened.snapshot?.frozen?.executionId
        if (original !== undefined)
          restoredDispatches.set(lifecycleResult.executionId, original)
        await values.settle(
          lifecycleResult.executionId,
          !isToolProgramLiveStatus(lifecycleResult.status),
        )
        const details = await settlePlace(
          lifecycleResultToCodeModeDetails(lifecycleResult),
        )
        return buildToolResult(
          details,
          isToolProgramErrorStatus(details.status),
          modelMediaFromTraceDetails(details),
          maxOutputTokens,
        )
      }

      const executeResume = async (resumeInput: CodeModeProgramResumeInput) => {
        const { execution_id, yield_time_ms, terminate, resume_response } =
          resumeInput
        const yieldTimeMs =
          typeof yield_time_ms === "number" && Number.isFinite(yield_time_ms)
            ? Math.max(0, Math.trunc(yield_time_ms))
            : initialYieldMs
        if (!terminate)
          executorService.continueAfterSteering(execution_id, executionOwner)
        const operation = terminate
          ? executorService.terminate({
              executionId: execution_id,
              owner: executionOwner,
            })
          : resume_response
            ? executorService.resumeModel({
                executionId: execution_id,
                owner: executionOwner,
                yieldTimeMs,
                response: resume_response,
              })
            : executorService.poll({
                executionId: execution_id,
                owner: executionOwner,
                yieldTimeMs,
              })
        const lifecycleResult = await Effect.runPromise(
          operation.pipe(Effect.mapError((error) => new Error(error.message))),
        )
        await values.settle(
          lifecycleResult.executionId,
          !isToolProgramLiveStatus(lifecycleResult.status),
        )
        const details = await settlePlace(
          lifecycleResultToCodeModeDetails(lifecycleResult),
        )
        return buildToolResult(
          details,
          isToolProgramErrorStatus(details.status),
          modelMediaFromTraceDetails(details),
          maxOutputTokens,
        )
      }

      const delivered = new Map<
        string,
        {
          digest: string
          execution: Promise<ReturnType<typeof buildToolResult> | string>
        }
      >()
      let deliveryAttempt: string | undefined
      const executeRun = async (
        request: CodeModeProgramRunInput,
        context: Parameters<typeof admitRun>[1],
      ) => {
        const attemptId = executionOwner.attemptId
        if (deliveryAttempt !== attemptId) {
          delivered.clear()
          deliveryAttempt = attemptId
        }
        const digest = programSourceDigest(
          JSON.stringify([
            request.file,
            request.source,
            request.input !== undefined,
            request.input,
          ]),
        )
        const prior = delivered.get(context.toolCallId)
        if (prior) {
          if (prior.digest !== digest)
            throw new Error(
              "This tool call already identifies a different program.",
            )
          const execution = await prior.execution
          if (typeof execution !== "string") return execution
          return executeResume({
            execution_id: execution,
            ...(request.yield_time_ms === undefined
              ? {}
              : { yield_time_ms: request.yield_time_ms }),
          })
        }
        const result = admitRun(request, context)
        const execution = result.then((value) =>
          value.details.execution_id.startsWith("rejected_")
            ? value
            : value.details.execution_id,
        )
        delivered.set(context.toolCallId, { digest, execution })
        await execution
        return result
      }

      return {
        runToolDescription,
        resumeToolDescription,
        executeRun,
        executeResume,
        runtimeState: {
          surfaceId: input.execution.surfaceId,
          programStatus: executorService.programStatus,
          programYield: executorService.programYield,
          programStop: executorService.programStop,
          executionControl: {
            poll: (
              request: ToolProgramExecutionLookupRequestData & {
                readonly yieldTimeMs?: number
              },
            ) => Effect.runPromise(executorService.poll(request)),
            resumeModel: (
              request: Schema.Schema.Type<typeof ToolProgramModelResumeRequest>,
            ) => Effect.runPromise(executorService.resumeModel(request)),
            getExecution: (request: ToolProgramExecutionLookupRequestData) =>
              Effect.runPromise(executorService.getExecution(request)),
            terminate: (request: ToolProgramExecutionLookupRequestData) =>
              Effect.runPromise(executorService.terminate(request)),
          },
          hostControl: {
            resolvePause: (command: ToolProgramHostResolutionCommandData) =>
              Effect.runPromise(executorService.resolveHostPause({ command })),
          },
          privateFaultControl: {
            get: (correlationId: string) =>
              Effect.runPromise(privateFaultService.get(correlationId)),
            eraseExpired: (now: string) =>
              Effect.runPromise(privateFaultService.eraseExpired(now)),
            maintenanceFailure: () =>
              Effect.runPromise(privateFaultService.maintenanceFailure()),
          },
        },
      }
    }).pipe(
      Scope.provide(scope),
      Effect.onExit((exit) =>
        Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void,
      ),
    )
  })
}
