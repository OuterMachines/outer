import { ProgramActivitySchema } from "@outer/gate/contracts/program-activity"
import {
  RunnerWorkspaceFileOperationSchema,
  RunnerWorkspaceFileResultSchema,
  RunnerMessageFileSchema,
} from "@outer/invocation-runtime-protocol/workspace-file"
export {
  RUNNER_ATTACHED_FILES_DIRECTORY,
  RUNNER_FILE_ABSENT,
  RUNNER_FILE_CHUNK_BYTES,
  RUNNER_FILE_NOT_ORDINARY,
  runnerFramePayload,
  splitRunnerFramePayload,
  type RunnerReadOnlyCommandResult,
  type RunnerWorkspaceFileAnswer,
  type RunnerWorkspaceFileOperation,
  type RunnerWorkspaceFilePage,
  type RunnerWorkspaceFileResult,
} from "@outer/invocation-runtime-protocol/workspace-file"
import { ExecutorClassSchema } from "@outer/settlement"
import { ExecutionProviderAuthProfileSchema } from "@outer/gate/contracts/execution-credentials"
import {
  type InstructionDeliveryArtifact,
  type RenderProvenanceSource,
} from "@outer/gate/contracts/instruction-artifacts"
import { AttemptEffortProviderDirectiveSchema } from "@outer/gate/contracts/effort"
import { ExecutionSpeedSelectionSchema } from "@outer/gate/contracts/execution-selection"
import { FolderInstructionsMaxBytesSchema } from "@outer/gate/contracts/folder-instructions"
import { HarnessApprovalSchema } from "@outer/gate/contracts/space-place-permission"
import {
  RuntimePackAttemptBindingSchema,
  RuntimePackAttemptGrantProjectionListSchema,
} from "@outer/gate/contracts/runtime-packs"
import { EffectiveSkillManifestSchema } from "@outer/gate/contracts/prepared-skill"
import { ToolAnnotationsSchema } from "@outer/gate/contracts/callable-admission"
import {
  FolderExecutionMountSchema,
  type FolderExecutionMount,
  TaskFolderExecutionDirectorySchema,
  type TaskFolderExecutionDirectory,
} from "@outer/gate/contracts/space-folders"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  PlaceAnswerSchema,
  PlaceOperationSchema,
} from "@outer/gate/contracts/place-call"

import { Option, Predicate, Schema, SchemaGetter } from "effect"
import { RunnerTransportPolicySchema } from "#transport-policy"
import { ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION } from "@outer/gate/contracts/invocation-address"
import { ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION } from "@outer/gate/contracts/invocation-resource-grant"

export const TOOL_PROGRAM_RUNNER_LIFECYCLE_SCHEMA_VERSION =
  "tool-program-runner-lifecycle.v1" as const
export const TOOL_PROGRAM_HOST_RESOLUTION_ACK_SCHEMA_VERSION =
  "tool-program-host-resolution-ack.v1" as const
export const TOOL_PROGRAM_HOST_RESOLUTION_SCHEMA_VERSION =
  "tool-program-host-resolution.v1" as const

export {
  BOOTSTRAP_RUNNER_TRANSPORT_POLICY,
  DEFAULT_RUNNER_TRANSPORT_POLICY,
  decodeRunnerTransportPolicy,
  isRunnerEnvelopeTooLarge,
  isRunnerTransportSaturated,
  makeRunnerCorrelatedOperationBudget,
  makeRunnerTransportAdmission,
  MAX_RUNNER_TRANSPORT_QUEUED_FRAMES,
  runnerEnvelopeCeilingBytes,
  runnerEnvelopeTooLarge,
  RUNNER_ENVELOPE_TOO_LARGE_REFUSAL,
  RunnerTransportResourceExhaustedError,
  type RunnerCorrelatedOperationBudget,
  type RunnerTransportAdmission,
  type RunnerTransportPolicy,
  type RunnerTransportReservation,
} from "#transport-policy"
export {
  makeRunnerTransportDispatcher,
  runnerTransportPriority,
  type RunnerTransportDispatcher,
} from "#transport-routes"

export const INVOCATION_RUNTIME_PROTOCOL_VERSION = 51 as const

export const CUT_OFF_REPLY_ANSWERED_INPUTS =
  "cutOffReplyAnsweredInputs" as const

const NonEmptyString = Schema.NonEmptyString
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)
const PositiveInteger = NonNegativeInteger.check(
  Schema.isGreaterThanOrEqualTo(1),
)
const IsoTimestamp = NonEmptyString.check(
  Schema.makeFilter((value) =>
    Number.isNaN(Date.parse(value))
      ? "Expected an ISO-compatible timestamp."
      : undefined,
  ),
)
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const StringRecord = Schema.Record(Schema.String, Schema.String)

/** Provider-owned extension members preserved across the runner boundary. */
type RunnerModelExtensionRecord = Schema.Schema.Type<typeof UnknownRecord>

const InvocationRuntimeProtocolVersionSchema = Schema.Literal(
  INVOCATION_RUNTIME_PROTOCOL_VERSION,
)

export const RuntimeInventoryRevisionSchema = Schema.Struct({
  pluginRuntimeSourceRevision: NonNegativeInteger,
})
export type RuntimeInventoryRevision = Schema.Schema.Type<
  typeof RuntimeInventoryRevisionSchema
>

const RunnerLifecycleStateSchema = Schema.Union([
  Schema.Literal("starting"),
  Schema.Literal("ready"),
  Schema.Literal("running"),
  Schema.Literal("paused"),
  Schema.Literal("cancelling"),
  Schema.Literal("completed"),
  Schema.Literal("failed"),
  Schema.Literal("closed"),
])
export type RunnerLifecycleState = Schema.Schema.Type<
  typeof RunnerLifecycleStateSchema
>

const RunnerErrorCodeSchema = Schema.Union([
  Schema.Literal("invalid_protocol_version"),
  Schema.Literal("invalid_session_input"),
  Schema.Literal("invalid_envelope"),
  Schema.Literal("invalid_host_response"),
  Schema.Literal("unknown_message_type"),
  Schema.Literal("channel_closed"),
  Schema.Literal("heartbeat_timeout"),
  Schema.Literal("cancelled"),
  Schema.Literal("resource_exhausted"),
  Schema.Literal("deadline_exceeded"),
  Schema.Literal("provider_terminated"),
  Schema.Literal("runner_failed"),
  Schema.Literal("host_rpc_failed"),
])

export const RunnerErrorSchema = Schema.Struct({
  code: RunnerErrorCodeSchema,
  message: NonEmptyString,
  fatal: Schema.optional(Schema.Boolean),
  retryable: Schema.optional(Schema.Boolean),
  details: Schema.optional(UnknownRecord),
})
export type RunnerError = Schema.Schema.Type<typeof RunnerErrorSchema>

export const RunnerWorkspaceRootSchema = Schema.Struct({
  id: NonEmptyString,
  placePath: NonEmptyString,
  hostPath: Schema.optional(NonEmptyString),
})
export type RunnerWorkspaceRoot = Schema.Schema.Type<
  typeof RunnerWorkspaceRootSchema
>

export const RunnerFolderExecutionMountSchema = FolderExecutionMountSchema
export type RunnerFolderExecutionMount = FolderExecutionMount

export const RunnerFolderExecutionDirectorySchema =
  TaskFolderExecutionDirectorySchema
export type RunnerFolderExecutionDirectory = TaskFolderExecutionDirectory

export const RunnerRuntimePackGrantProjectionListSchema =
  RuntimePackAttemptGrantProjectionListSchema

const RunnerAuthMaterializationReferenceSchema = Schema.Struct({
  id: NonEmptyString,
  kind: Schema.Union([
    Schema.Literal("provider-auth"),
    Schema.Literal("user-secret"),
    Schema.Literal("runtime-token"),
    Schema.Literal("mcp-secret"),
  ]),
  filePath: Schema.optional(NonEmptyString),
  expiresAt: Schema.optional(NonEmptyString),
})

export const RUNNER_AUTH_PLACEHOLDER_DOCUMENT_VERSION =
  "runner-auth-placeholder.v1" as const
export const RUNNER_MODEL_API_KEY_PLACEHOLDER =
  "outer-model-transport-credential.v1" as const
export const RUNNER_MODEL_OAUTH_ACCESS_PLACEHOLDER =
  "eyJhbGciOiJub25lIn0.eyJodHRwczovL2FwaS5vcGVuYWkuY29tL2F1dGgiOnsiY2hhdGdwdF9hY2NvdW50X2lkIjoiYXN0ZXItbW9kZWwtdHJhbnNwb3J0LWFjY291bnQudjEifX0." as const
export const RUNNER_MODEL_OAUTH_ACCOUNT_PLACEHOLDER =
  "outer-model-transport-account.v1" as const

const RunnerAuthPlaceholderCredentialSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("api_key"),
    key: Schema.Literal(RUNNER_MODEL_API_KEY_PLACEHOLDER),
  }),
  Schema.Struct({
    type: Schema.Literal("oauth"),
    access: Schema.Literal(RUNNER_MODEL_OAUTH_ACCESS_PLACEHOLDER),
    accountId: Schema.Literal(RUNNER_MODEL_OAUTH_ACCOUNT_PLACEHOLDER),
  }),
])

const RunnerAuthPlaceholderProfileSchema = Schema.Struct({
  profile: ExecutionProviderAuthProfileSchema,
  transportCredential: RunnerAuthPlaceholderCredentialSchema,
}).check(
  Schema.makeFilter((entry) =>
    entry.profile.connected &&
    entry.profile.credentialRef !== null &&
    entry.profile.credentialType === entry.transportCredential.type
      ? undefined
      : "A runner auth placeholder must match one connected provider credential reference.",
  ),
)

export const RunnerAuthPlaceholderDocumentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNNER_AUTH_PLACEHOLDER_DOCUMENT_VERSION),
  kind: Schema.Literal("credential_placeholder_document"),
  binding: Schema.Struct({
    taskId: NonEmptyString,
    attemptId: NonEmptyString,
    cellId: NonEmptyString,
    cancellationRef: NonEmptyString,
    issuedAt: IsoTimestamp,
    expiresAt: IsoTimestamp,
  }),
  providers: Schema.Record(Schema.String, RunnerAuthPlaceholderProfileSchema),
}).check(
  Schema.makeFilter((document) =>
    Date.parse(document.binding.expiresAt) >
    Date.parse(document.binding.issuedAt)
      ? undefined
      : "A runner auth placeholder document must expire after issuance.",
  ),
)

type RunnerModelInputModality = string

export interface RunnerModel {
  readonly provider: string
  readonly id: string
  readonly input: ReadonlyArray<RunnerModelInputModality>
  readonly maxTokens?: number
  readonly contextWindow?: number
  readonly reasoning?: boolean
  readonly speedTiers?: ReadonlyArray<string>
  readonly speedTierMappings?: Readonly<Record<string, string>>
}

const RunnerModelUsageCostSchema = Schema.Struct({
  input: Schema.optional(Schema.Number.check(Schema.isFinite())),
  output: Schema.optional(Schema.Number.check(Schema.isFinite())),
  cacheRead: Schema.optional(Schema.Number.check(Schema.isFinite())),
  cacheWrite: Schema.optional(Schema.Number.check(Schema.isFinite())),
  total: Schema.optional(Schema.Number.check(Schema.isFinite())),
})

const RunnerModelUsageSchema = Schema.Struct({
  input: Schema.optional(NonNegativeInteger),
  output: Schema.optional(NonNegativeInteger),
  cacheRead: Schema.optional(NonNegativeInteger),
  cacheWrite: Schema.optional(NonNegativeInteger),
  inputTokens: Schema.optional(NonNegativeInteger),
  outputTokens: Schema.optional(NonNegativeInteger),
  total: Schema.optional(Schema.Number.check(Schema.isFinite())),
  totalTokens: Schema.optional(NonNegativeInteger),
  cost: Schema.optional(RunnerModelUsageCostSchema),
})
export type RunnerModelUsage = Schema.Schema.Type<
  typeof RunnerModelUsageSchema
> & {
  readonly input?: number
  readonly output?: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly total?: number
  readonly totalTokens?: number
  readonly cost?: {
    readonly input?: number
    readonly output?: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
    readonly total?: number
  }
} & RunnerModelExtensionRecord

const RunnerPublishedCallableToolUiChromeSchema = Schema.Struct({
  toolId: Schema.optional(NonEmptyString),
  group: Schema.optional(NonEmptyString),
  rendererKey: Schema.optional(NonEmptyString),
  statusLabels: Schema.optional(
    Schema.Struct({
      pending: Schema.optional(NonEmptyString),
      running: Schema.optional(NonEmptyString),
      completed: Schema.optional(NonEmptyString),
      error: Schema.optional(NonEmptyString),
    }),
  ),
})

const RunnerPublishedCallableChromeSchema = Schema.Struct({
  icon: Schema.optional(NonEmptyString),
  title: Schema.optional(NonEmptyString),
  subtitle: Schema.optional(NonEmptyString),
  toolUi: Schema.optional(RunnerPublishedCallableToolUiChromeSchema),
})

const RunnerPublishedCallableSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  kind: Schema.Literal("published_callable"),
  protocol: UnknownRecord,
  address: NonEmptyString,
  name: NonEmptyString,
  displayName: Schema.optional(NonEmptyString),
  description: Schema.String,
  effects: Schema.optional(Schema.Literals(["read_only", "mutating"])),
  internal: Schema.optional(Schema.Literal(true)),
  web: Schema.optional(Schema.Literal(true)),
  transcription: Schema.optional(Schema.Literal(true)),
  image: Schema.optional(Schema.Literal(true)),
  consequence: Schema.optional(
    Schema.Literals(["inconsequential", "consequential"]),
  ),
  inputSchema: UnknownRecord,
  outputSchema: Schema.optional(UnknownRecord),
  annotations: Schema.optional(ToolAnnotationsSchema),
  chrome: Schema.optional(RunnerPublishedCallableChromeSchema),
  permissionDisplay: Schema.optional(UnknownRecord),
  authority: UnknownRecord,
  provenance: UnknownRecord,
  visibility: Schema.Literals(["system", "space", "role"]),
  requirements: Schema.optional(Schema.Array(UnknownRecord)),
})

const RunnerHeartbeatPolicySchema = Schema.Struct({
  intervalMs: Schema.Number,
  timeoutMs: Schema.Number,
  stillWorking: Schema.Struct({
    intervalMs: PositiveInteger,
    timeoutMs: PositiveInteger,
  }),
})

export const RunnerDirectoriesSchema = Schema.Struct({
  workspacePrimaryDir: NonEmptyString,
  workspaceLocalDir: Schema.optional(NonEmptyString),
  workspaceExtraDir: NonEmptyString,
  workspaceProcessorDir: NonEmptyString,
  instanceDir: Schema.optional(NonEmptyString),
  workspaceSkillsDir: Schema.optional(NonEmptyString),
  sharedAuthDir: Schema.optional(NonEmptyString),
  exchangeDir: NonEmptyString,
  ipcDir: Schema.optional(NonEmptyString),
  ipcInputRootDir: Schema.optional(NonEmptyString),
})

const RunnerRootRefSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  taskId: NonEmptyString,
})
const RunnerTaskRefSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  taskId: NonEmptyString,
})
const RunnerAttemptRefSchema = Schema.Struct({
  kind: Schema.Literal("attempt"),
  taskId: NonEmptyString,
  attemptId: NonEmptyString,
})
const RunnerExecutionEvidenceRefSchema = Schema.Struct({
  kind: Schema.Literals([
    "fact",
    "artifact",
    "receipt",
    "diagnostic",
    "projection",
  ]),
  taskId: NonEmptyString,
  evidenceId: NonEmptyString,
  contentAddress: Schema.optional(NonEmptyString),
})
const RunnerExecutionArtifactRefSchema = Schema.Struct({
  kind: Schema.Literal("artifact"),
  taskId: NonEmptyString,
  contentAddress: NonEmptyString,
})
const RunnerParentAttemptRefSchema = Schema.Struct({
  rootRef: RunnerRootRefSchema,
  taskRef: RunnerTaskRefSchema,
  attemptRef: RunnerAttemptRefSchema,
}).check(
  Schema.makeFilter((parent) =>
    parent.attemptRef.taskId !== parent.taskRef.taskId
      ? "Runner parent Invocation must belong to the parent Task."
      : undefined,
  ),
)
const RunnerChildTaskAdmissionRefSchema = Schema.Struct({
  kind: Schema.Literal("child_task_admission"),
  admissionId: NonEmptyString,
  rootRef: RunnerRootRefSchema,
  parentTaskRef: RunnerTaskRefSchema,
  childTaskRef: RunnerTaskRefSchema,
  evidenceRefs: Schema.Array(RunnerExecutionEvidenceRefSchema),
  admittedAt: NonEmptyString,
})

const RunnerResourceOwnerScopeSchema = Schema.Struct({
  personId: NonEmptyString,
  spaceId: NonEmptyString,
})
const RunnerResourceCeilingsSchema = Schema.Struct({
  modelTokens: Schema.optional(NonNegativeInteger),
  modelTurns: Schema.optional(NonNegativeInteger),
  modelProviderAttempts: Schema.optional(NonNegativeInteger),
  toolCalls: Schema.optional(NonNegativeInteger),
  wallClockMs: Schema.optional(NonNegativeInteger),
  concurrentAttempts: Schema.optional(NonNegativeInteger),
  structuralChanges: Schema.optional(NonNegativeInteger),
})
const RunnerAttemptResourceCountersSchema = Schema.Struct({
  modelTurns: NonNegativeInteger,
  /** Host-observed physical opens. A confined runner cannot author this value. */
  modelProviderAttempts: Schema.optional(NonNegativeInteger),
  modelTokens: NonNegativeInteger,
  inputTokens: NonNegativeInteger,
  outputTokens: NonNegativeInteger,
  toolCalls: NonNegativeInteger,
  wallClockMs: NonNegativeInteger,
})
export type RunnerAttemptResourceCounters = Schema.Schema.Type<
  typeof RunnerAttemptResourceCountersSchema
>

const RunnerResourceTimingSchema = Schema.Struct({
  idleTimeoutMs: PositiveInteger,
  heartbeatIntervalMs: PositiveInteger,
})
const RunnerTaskResourceRootSchema = Schema.Struct({
  kind: Schema.Literal("task_resource_root"),
  rootRef: RunnerRootRefSchema,
  taskRef: RunnerTaskRefSchema,
  owner: RunnerResourceOwnerScopeSchema,
})
const RunnerAttemptResourceGrantRefSchema = Schema.Struct({
  kind: Schema.Literal("attempt_resource_grant"),
  grantId: NonEmptyString,
  subleaseId: NonEmptyString,
  taskRef: RunnerTaskRefSchema,
  attemptRef: RunnerAttemptRefSchema,
}).check(
  Schema.makeFilter((ref) =>
    ref.taskRef.taskId === ref.attemptRef.taskId
      ? undefined
      : "Runner Invocation resource grant refs must resolve to one Task.",
  ),
)
const RunnerAttemptResourceGrantSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION),
  grantId: NonEmptyString,
  subleaseId: NonEmptyString,
  parentGrantRef: Schema.optional(RunnerAttemptResourceGrantRefSchema),
  taskResourceRoot: RunnerTaskResourceRootSchema,
  attemptRef: RunnerAttemptRefSchema,
  authorityRefs: Schema.Array(NonEmptyString),
  ceilings: RunnerResourceCeilingsSchema,
  capabilityCeiling: Schema.Array(NonEmptyString),
  timing: RunnerResourceTimingSchema,
  issuedAt: IsoTimestamp,
  deadlineAt: Schema.NullOr(IsoTimestamp),
  cancellationRef: NonEmptyString,
  parentCancellationRef: Schema.optional(NonEmptyString),
  reservationRefs: Schema.Array(NonEmptyString),
  debitRefs: Schema.Array(NonEmptyString),
}).check(
  Schema.makeFilter((grant) => {
    if (grant.attemptRef.taskId !== grant.taskResourceRoot.taskRef.taskId) {
      return "Runner Invocation resource grant must debit its bound Task root."
    }
    if (
      grant.deadlineAt !== null &&
      Date.parse(grant.deadlineAt) < Date.parse(grant.issuedAt)
    ) {
      return "Runner Invocation resource grant deadline cannot precede issuance."
    }
    if (
      grant.timing.heartbeatIntervalMs > grant.timing.idleTimeoutMs ||
      (grant.ceilings.wallClockMs !== undefined &&
        grant.ceilings.wallClockMs > 0 &&
        grant.timing.idleTimeoutMs > grant.ceilings.wallClockMs)
    ) {
      return "Runner Invocation resource timing must remain inside the wall-clock ceiling."
    }
    if (!grant.parentGrantRef && grant.parentCancellationRef) {
      return "Runner root resource grant cannot claim parent cancellation."
    }
    return grant.parentGrantRef && !grant.parentCancellationRef
      ? "Runner resource sublease must remain bound to parent cancellation."
      : undefined
  }),
)

const RunnerAttemptExecutionEnvelopeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION),
  rootRef: RunnerRootRefSchema,
  taskRef: RunnerTaskRefSchema,
  attemptRef: RunnerAttemptRefSchema,
  parentAttemptRef: Schema.optional(RunnerParentAttemptRefSchema),
  childTaskAdmissionRef: Schema.optional(RunnerChildTaskAdmissionRefSchema),
  idempotencyKey: NonEmptyString,
  deadlineAt: Schema.NullOr(NonEmptyString),
  cancellationRef: NonEmptyString,
  authorityRefs: Schema.Array(NonEmptyString),
  attemptGrant: RunnerAttemptResourceGrantSchema,
  inputEvidenceRefs: Schema.Array(RunnerExecutionEvidenceRefSchema),
  artifactRefs: Schema.Array(RunnerExecutionArtifactRefSchema),
}).check(
  Schema.makeFilter((execution) => {
    const taskId = execution.taskRef.taskId
    if (execution.attemptRef.taskId !== taskId) {
      return "Runner invocation Task references must match."
    }
    const grant = execution.attemptGrant
    if (
      grant.taskResourceRoot.rootRef.taskId !== execution.rootRef.taskId ||
      grant.taskResourceRoot.taskRef.taskId !== taskId ||
      grant.attemptRef.attemptId !== execution.attemptRef.attemptId ||
      grant.attemptRef.taskId !== taskId ||
      grant.deadlineAt !== execution.deadlineAt ||
      grant.cancellationRef !== execution.cancellationRef ||
      grant.authorityRefs.length !== execution.authorityRefs.length ||
      grant.authorityRefs.some(
        (ref, index) => ref !== execution.authorityRefs[index],
      )
    ) {
      return "Runner Invocation resource grant binding must match the execution envelope."
    }
    const parent = execution.parentAttemptRef
    if (!parent) {
      return execution.childTaskAdmissionRef
        ? "Runner child-Task admission requires a parent Invocation."
        : undefined
    }
    if (parent.rootRef.taskId !== execution.rootRef.taskId) {
      return "Runner nested Invocations cannot cross root Task ownership."
    }
    const crossesTask = parent.taskRef.taskId !== taskId
    if (!crossesTask) {
      return execution.childTaskAdmissionRef
        ? "Runner same-Task nesting must not claim child-Task admission."
        : undefined
    }
    const admission = execution.childTaskAdmissionRef
    if (!admission) {
      return "Runner cross-Task nesting requires child-Task admission."
    }
    return admission.rootRef.taskId !== execution.rootRef.taskId ||
      admission.parentTaskRef.taskId !== parent.taskRef.taskId ||
      admission.childTaskRef.taskId !== taskId
      ? "Runner child-Task admission does not match the nested execution address."
      : undefined
  }),
)
type RunnerAttemptExecutionEnvelope = Schema.Schema.Type<
  typeof RunnerAttemptExecutionEnvelopeSchema
>

function runnerExecutionIdentityIssue(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly spaceId?: string
  readonly execution: RunnerAttemptExecutionEnvelope
}) {
  if (
    input.spaceId !== undefined &&
    input.spaceId !==
      input.execution.attemptGrant.taskResourceRoot.owner.spaceId
  ) {
    return "Runner Invocation owner must match its execution envelope."
  }
  return input.taskId !== input.execution.taskRef.taskId ||
    input.attemptId !== input.execution.attemptRef.attemptId
    ? "Runner flat execution identity must match its versioned invocation envelope."
    : undefined
}

const RunnerAttemptInputFieldsSchema = Schema.Struct({
  taskId: NonEmptyString,
  attemptId: NonEmptyString,
  runtimeInventoryRevision: RuntimeInventoryRevisionSchema,
  execution: RunnerAttemptExecutionEnvelopeSchema,
  deadlineAt: Schema.NullOr(IsoTimestamp),
  runtimePackBinding: RuntimePackAttemptBindingSchema,
  spaceId: NonEmptyString,
  spaceSlug: NonEmptyString,
  createdAt: Schema.optional(NonEmptyString),
  evidenceRefs: Schema.Array(NonEmptyString),
})
const RunnerAttemptInputSchema = RunnerAttemptInputFieldsSchema.check(
  Schema.makeFilter((input) => {
    const identityIssue = runnerExecutionIdentityIssue(input)
    if (identityIssue) return identityIssue
    return input.deadlineAt !== input.execution.deadlineAt
      ? "Runner Invocation deadline must exactly match its execution envelope."
      : undefined
  }),
)
export type RunnerAttemptInput = Schema.Schema.Type<
  typeof RunnerAttemptInputSchema
>

const RunnerWorkspaceClaimSchema = Schema.Null

const RunnerLineageSchema = Schema.Struct({
  processorSessionId: Schema.optional(Schema.String),
  chatJid: Schema.optional(Schema.String),
  workspaceIsolation: Schema.optional(RunnerWorkspaceClaimSchema),
  activeProviders: Schema.optional(Schema.Array(Schema.String)),
})

const RunnerActiveProcessorToolConfigurationSchema = Schema.Struct({
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
})

const RunnerPolicySchema = Schema.Struct({
  processorToolBoundary: Schema.optional(
    Schema.Literals(["default", "none", "callables_only"]),
  ),
  harnessApproval: Schema.optional(HarnessApprovalSchema),
  harnessEnvironment: Schema.optional(
    Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  ),
  folderInstructionsMaxBytes: Schema.optional(FolderInstructionsMaxBytesSchema),
  allowedToolIds: Schema.optional(Schema.Array(Schema.String)),
  activeProcessorToolConfiguration: Schema.optional(
    RunnerActiveProcessorToolConfigurationSchema,
  ),
})

export const RunnerProviderMountLifecycleSchema = Schema.Union([
  Schema.Literals(["run", "session", "space"]),
  Schema.Literal("thread").pipe(
    Schema.decodeTo(Schema.Literal("session"), {
      decode: SchemaGetter.transform(() => "session" as const),
      encode: SchemaGetter.transform(() => "thread" as const),
    }),
  ),
])
export type RunnerProviderMountLifecycle =
  typeof RunnerProviderMountLifecycleSchema.Type
const RunnerProviderMountSourceSchema = Schema.Literals(["managed", "external"])

const RunnerAdditionalMountSchema = Schema.Struct({
  hostPath: NonEmptyString,
  targetPath: Schema.optional(NonEmptyString),
  readonly: Schema.optional(Schema.Boolean),
  source: Schema.optional(Schema.Literals(["user", "external_directory"])),
  permissionPattern: Schema.optional(Schema.String),
})

const RunnerExternalMountSchema = Schema.Struct({
  hostPath: NonEmptyString,
  targetPath: NonEmptyString,
  readonly: Schema.Boolean,
  source: Schema.optional(Schema.Literals(["user", "external_directory"])),
})

const RunnerSandboxMountedPathSchema = Schema.Struct({
  hostPath: NonEmptyString,
  targetPath: NonEmptyString,
  readonly: Schema.Boolean,
  source: Schema.String,
})

const RunnerProviderMountSchema = Schema.Struct({
  providerId: NonEmptyString,
  key: NonEmptyString,
  hostPath: NonEmptyString,
  targetPath: NonEmptyString,
  readonly: Schema.Boolean,
  create: Schema.Boolean,
  lifecycle: RunnerProviderMountLifecycleSchema,
  source: RunnerProviderMountSourceSchema,
})

const RunnerPluginMountSchema = Schema.Struct({
  pluginId: NonEmptyString,
  key: NonEmptyString,
  hostPath: NonEmptyString,
  targetPath: NonEmptyString,
  readonly: Schema.Boolean,
  create: Schema.Boolean,
  lifecycle: RunnerProviderMountLifecycleSchema,
  source: RunnerProviderMountSourceSchema,
})

const RunnerResolvedProviderMountSchema = Schema.Struct({
  providerId: NonEmptyString,
  key: NonEmptyString,
  hostPath: NonEmptyString,
  path: NonEmptyString,
  readonly: Schema.Boolean,
  lifecycle: RunnerProviderMountLifecycleSchema,
  source: RunnerProviderMountSourceSchema,
})

const RunnerMaterializedMountsSchema = Schema.Struct({
  externalMounts: Schema.optional(Schema.Array(RunnerExternalMountSchema)),
  sandboxMountedPaths: Schema.optional(
    Schema.Array(RunnerSandboxMountedPathSchema),
  ),
  temporaryAdditionalMounts: Schema.optional(
    Schema.Array(RunnerAdditionalMountSchema),
  ),
  providerMounts: Schema.optional(Schema.Array(RunnerProviderMountSchema)),
  pluginMounts: Schema.optional(Schema.Array(RunnerPluginMountSchema)),
  resolvedProviderMounts: Schema.optional(
    Schema.Array(RunnerResolvedProviderMountSchema),
  ),
})

const RunnerSandboxModelDescriptorSchema = Schema.Struct({
  providerID: NonEmptyString,
  modelID: NonEmptyString,
})

const RunnerSandboxModelProviderMetadataSchema = Schema.Struct({
  ...RunnerSandboxModelDescriptorSchema.fields,
  input: Schema.optional(Schema.Array(NonEmptyString)),
  speedTiers: Schema.optional(Schema.Array(Schema.String)),
  speedTierMappings: Schema.optional(StringRecord),
})

const RunnerRunScopedSkillSchema = Schema.Struct({
  skillId: NonEmptyString,
  preparedIdentity: NonEmptyString,
  description: Schema.String,
  documentContentAddress: NonEmptyString,
  packageFingerprint: NonEmptyString,
  disableModelInvocation: Schema.Boolean,
})

const RunnerServicePluginIntegrationSchema = Schema.Struct({
  pluginId: NonEmptyString,
  serviceSettings: Schema.NullOr(UnknownRecord),
  userSettings: Schema.NullOr(UnknownRecord),
  storage: Schema.Struct({
    serviceDataDir: NonEmptyString,
    userDataDir: Schema.optional(NonEmptyString),
  }),
})

const RunnerProviderRuntimeIntegrationContextSchema = Schema.Struct({
  plugin: Schema.NullOr(RunnerServicePluginIntegrationSchema),
})

const RunnerExecutionSurfaceExecutionSchema = Schema.Struct({
  source: Schema.Literal("installed"),
  surfaceId: NonEmptyString,
  displayName: NonEmptyString,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  entryPath: NonEmptyString,
  hostEntryPath: Schema.optional(NonEmptyString),
  packageRootHostPath: NonEmptyString,
  runtimeManifestFingerprint: Schema.optional(NonEmptyString),
  integration: Schema.optional(RunnerProviderRuntimeIntegrationContextSchema),
  runnerConfig: Schema.optional(Schema.NullOr(UnknownRecord)),
  capabilities: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        toolDispatch: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
})

const RunnerMcpToolDefinitionSchema = Schema.Struct({
  serverId: NonEmptyString,
  serverName: NonEmptyString,
  name: NonEmptyString,
  description: Schema.String,
  inputSchema: UnknownRecord,
  folderBindingRequired: Schema.optional(Schema.Boolean),
  runsInPlace: Schema.optional(Schema.Literal(true)),
  returnsJob: Schema.optional(Schema.Literal(true)),
})

const RunnerMcpResourceDefinitionSchema = Schema.Struct({
  serverId: NonEmptyString,
  serverName: NonEmptyString,
  uri: NonEmptyString,
  name: NonEmptyString,
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  folderBindingRequired: Schema.optional(Schema.Boolean),
})

const RunnerMcpPromptArgumentSchema = Schema.Struct({
  name: NonEmptyString,
  description: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
})

const RunnerMcpPromptDefinitionSchema = Schema.Struct({
  serverId: NonEmptyString,
  serverName: NonEmptyString,
  name: NonEmptyString,
  description: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Array(RunnerMcpPromptArgumentSchema)),
  folderBindingRequired: Schema.optional(Schema.Boolean),
})

const RunnerProviderRuntimeMetadataSchema = Schema.Union([
  Schema.Literal(false),
  Schema.Struct({
    hooks: Schema.optional(Schema.Literal(true)),
  }),
])

const RunnerProviderExecutionSchema = Schema.Struct({
  source: Schema.Literal("installed"),
  providerId: NonEmptyString,
  displayName: NonEmptyString,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  entryPath: NonEmptyString,
  hostEntryPath: Schema.optional(NonEmptyString),
  packageRootHostPath: NonEmptyString,
  integration: Schema.optional(RunnerProviderRuntimeIntegrationContextSchema),
  runnerProviderRuntime: Schema.optional(RunnerProviderRuntimeMetadataSchema),
})

const RunnerMcpServerExecutionSchema = Schema.Union([
  Schema.Struct({
    serverId: NonEmptyString,
    serverName: Schema.String,
    arguments: Schema.Array(Schema.String),
    environment: Schema.Record(Schema.String, Schema.String),
    listTools: Schema.optional(Schema.Literal(true)),
    toolsUnknown: Schema.optional(Schema.Literal(true)),
    toolsLearnedAfterAdmission: Schema.optional(Schema.Literal(true)),
    runtimePacks: Schema.optional(
      Schema.Array(
        Schema.Struct({ packId: NonEmptyString, entrypoint: NonEmptyString }),
      ),
    ),
    serves: Schema.optional(Schema.Literal("task")),
    describes: Schema.optional(Schema.Array(NonEmptyString)),
    wake: Schema.optional(NonEmptyString),
    handles: Schema.optional(
      Schema.Struct({
        argument: NonEmptyString,
        list: Schema.optional(NonEmptyString),
      }),
    ),
    entryPath: NonEmptyString,
    packageRootHostPath: NonEmptyString,
  }),
  Schema.Struct({
    serverId: NonEmptyString,
    serverName: Schema.String,
    arguments: Schema.Array(Schema.String),
    environment: Schema.Record(Schema.String, Schema.String),
    listTools: Schema.optional(Schema.Literal(true)),
    toolsUnknown: Schema.optional(Schema.Literal(true)),
    toolsLearnedAfterAdmission: Schema.optional(Schema.Literal(true)),
    command: NonEmptyString,
  }),
])

const RunnerHarnessToolAuthoritySchema = Schema.Struct({
  manifest: Schema.Unknown,
  tools: Schema.Array(NonEmptyString),
  hostingPlaces: Schema.optional(Schema.Array(NonEmptyString)).annotate({
    description:
      "The places that host the harness's own file and shell tools as the session opened, by the names the places tool uses; absent when the harness declares no such tools.",
  }),
})
export type RunnerHarnessToolAuthority = Schema.Schema.Type<
  typeof RunnerHarnessToolAuthoritySchema
>

const RunnerHarnessSettingsSchema = Schema.Struct({
  serviceId: NonEmptyString,
  values: Schema.Record(Schema.String, Schema.Unknown),
  options: Schema.optional(Schema.Record(NonEmptyString, Schema.Boolean)),
})
export type RunnerHarnessSettings = Schema.Schema.Type<
  typeof RunnerHarnessSettingsSchema
>

const RunnerHarnessEgressRouteSchema = Schema.Struct({
  accessProviderId: NonEmptyString,
  routeId: NonEmptyString,
})
export type RunnerHarnessEgressRoute = Schema.Schema.Type<
  typeof RunnerHarnessEgressRouteSchema
>

const RunnerProcessorExecutionBaseSchema = Schema.Struct({
  source: Schema.Literals(["builtin", "provider"]),
  id: NonEmptyString,
  providerId: Schema.optional(NonEmptyString),
  localProcessorId: Schema.optional(NonEmptyString),
  slug: NonEmptyString,
  displayName: NonEmptyString,
  executorClass: Schema.optional(ExecutorClassSchema),
  harnessId: Schema.optional(NonEmptyString),
  localHttpServer: Schema.optional(Schema.Literal(true)),
  modelEndpointAdapters: Schema.optional(
    Schema.Array(
      Schema.Struct({ id: NonEmptyString, version: NonEmptyString }),
    ),
  ),
  harnessToolAuthority: Schema.optional(RunnerHarnessToolAuthoritySchema),
  harnessSettings: Schema.optional(RunnerHarnessSettingsSchema),
  harnessEgressRoute: Schema.optional(RunnerHarnessEgressRouteSchema),
  modelGraphEgress: Schema.optional(Schema.Literal(true)),
  liveCall: Schema.optional(Schema.Literal(true)),
})

const RunnerNativeProcessorExecutionSchema = Schema.Struct({
  ...RunnerProcessorExecutionBaseSchema.fields,
  processorId: NonEmptyString,
  entryPath: NonEmptyString,
  hostEntryPath: Schema.optional(NonEmptyString),
  packageRootHostPath: Schema.optional(NonEmptyString),
})

const RunnerProviderProcessorExecutionSchema = Schema.Struct({
  ...RunnerProcessorExecutionBaseSchema.fields,
  processorId: NonEmptyString,
})

const RunnerProcessorExecutionSchema = Schema.Union([
  RunnerNativeProcessorExecutionSchema,
  RunnerProviderProcessorExecutionSchema,
])

export const RunnerAttemptApiSchema = Schema.Struct({
  connection: UnknownRecord,
  credential: UnknownRecord,
  certificateAuthorityPem: NonEmptyString,
})
export type RunnerAttemptApi = Schema.Schema.Type<typeof RunnerAttemptApiSchema>

export const RunnerEgressSchema = Schema.Struct({
  proxyUrl: NonEmptyString,
  certificateAuthorityFile: NonEmptyString,
})
export type RunnerEgress = Schema.Schema.Type<typeof RunnerEgressSchema>

export const RunnerAttemptApiClientSchema = Schema.Struct({
  command: NonEmptyString,
  context: NonEmptyString,
})
export type RunnerAttemptApiClient = Schema.Schema.Type<
  typeof RunnerAttemptApiClientSchema
>

export const RunnerCapabilityMaterializationSchema = Schema.Struct({
  effectiveSkillManifest: EffectiveSkillManifestSchema,
  modelProviderMetadata: Schema.optional(
    Schema.Array(RunnerSandboxModelProviderMetadataSchema),
  ),
  runScopedSkills: Schema.optional(Schema.Array(RunnerRunScopedSkillSchema)),
  executionSurfaceExecution: Schema.optional(
    RunnerExecutionSurfaceExecutionSchema,
  ),
  programOperations: Schema.optional(
    Schema.Array(Schema.Literals(["read", "run", "llm"])),
  ),
  programShell: Schema.optional(Schema.Literal("virtual")),
  programPlace: Schema.optional(Schema.NonEmptyString),
  modelEndpointPort: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
  ),
  localHttpPorts: Schema.optional(
    Schema.Array(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
    ).check(Schema.isMaxLength(8)),
  ),
  hostLocalHttpPorts: Schema.optional(
    Schema.Array(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
    ).check(Schema.isMaxLength(8)),
  ),
  attemptApi: Schema.optional(RunnerAttemptApiSchema),
  attemptApiClient: Schema.optional(RunnerAttemptApiClientSchema),
  runnerEgress: Schema.optional(RunnerEgressSchema),
  sessionEnvironment: Schema.optional(
    Schema.Record(Schema.String, Schema.String),
  ),
  mcpToolDefinitions: Schema.optional(
    Schema.Array(RunnerMcpToolDefinitionSchema),
  ),
  mcpResourceDefinitions: Schema.optional(
    Schema.Array(RunnerMcpResourceDefinitionSchema),
  ),
  mcpPromptDefinitions: Schema.optional(
    Schema.Array(RunnerMcpPromptDefinitionSchema),
  ),
  providerExecutions: Schema.optional(
    Schema.Array(RunnerProviderExecutionSchema),
  ),
  mcpServerExecutions: Schema.optional(
    Schema.Array(RunnerMcpServerExecutionSchema),
  ),
  publishedCallables: Schema.optional(
    Schema.Array(RunnerPublishedCallableSchema),
  ),
  processorExecution: Schema.optional(RunnerProcessorExecutionSchema),
  llmHarnesses: Schema.optional(Schema.Array(RunnerProcessorExecutionSchema)),
})
export type RunnerCapabilityMaterialization = Schema.Schema.Type<
  typeof RunnerCapabilityMaterializationSchema
>

const RunnerRunFieldsSchema = Schema.Struct({
  protocolVersion: InvocationRuntimeProtocolVersionSchema,
  workspaceRoots: Schema.Array(RunnerWorkspaceRootSchema),
  folderExecutionDirectory: Schema.optional(
    RunnerFolderExecutionDirectorySchema,
  ),
  placeFolderExecutionDirectory: Schema.optional(
    RunnerFolderExecutionDirectorySchema,
  ),
  authMaterialization: Schema.Array(RunnerAuthMaterializationReferenceSchema),
  heartbeat: RunnerHeartbeatPolicySchema,
  transportPolicy: RunnerTransportPolicySchema,
  runnerDirectories: Schema.optional(RunnerDirectoriesSchema),
  lineage: Schema.optional(RunnerLineageSchema),
  policy: Schema.optional(RunnerPolicySchema),
  materializedMounts: Schema.optional(RunnerMaterializedMountsSchema),
  capabilities: RunnerCapabilityMaterializationSchema,
})

const RunnerSessionInputFieldsSchema = Schema.Struct({
  ...RunnerRunFieldsSchema.fields,
  attempt: RunnerAttemptInputSchema,
})
type RunnerSessionInputFields = Schema.Schema.Type<
  typeof RunnerSessionInputFieldsSchema
>

const RunnerSessionIdentitySchema = Schema.Struct({
  taskId: NonEmptyString,
  title: NonEmptyString,
  spaceId: NonEmptyString,
  spaceSlug: NonEmptyString,
  runtimeInventoryRevision: RuntimeInventoryRevisionSchema,
  runtimePackBinding: RuntimePackAttemptBindingSchema,
  callName: Schema.optional(NonEmptyString),
  callVoice: Schema.optional(NonEmptyString),
})

const RunnerPromptEntrySchema = Schema.Struct({
  id: NonEmptyString,
  text: NonEmptyString,
})

export const RunnerPromptPartSchema = Schema.Struct({
  id: NonEmptyString,
  text: NonEmptyString,
  change: Schema.Literals(["told", "untold", "rebuilds"]),
  gone: Schema.optional(NonEmptyString),
  list: Schema.optional(
    Schema.Struct({
      added: NonEmptyString,
      removed: NonEmptyString,
      entries: Schema.Array(RunnerPromptEntrySchema),
    }),
  ),
})
export type RunnerPromptPart = Schema.Schema.Type<typeof RunnerPromptPartSchema>

export function runnerPromptText(parts: ReadonlyArray<RunnerPromptPart>) {
  return parts.map((part) => part.text).join("\n\n")
}

const RunnerSessionConfigurationSchema = Schema.Struct({
  ...RunnerRunFieldsSchema.fields,
  session: RunnerSessionIdentitySchema,
  prompt: Schema.Array(RunnerPromptPartSchema),
  reasoning: AttemptEffortProviderDirectiveSchema,
  speed: ExecutionSpeedSelectionSchema,
  threadPrompt: Schema.optional(UnknownRecord),
}).check(
  Schema.makeFilter((configuration) =>
    configuration.capabilities.processorExecution === undefined
      ? "An executor session requires its harness."
      : undefined,
  ),
)
export type RunnerSessionConfiguration = Schema.Schema.Type<
  typeof RunnerSessionConfigurationSchema
>

export const TASK_INSTRUCTIONS_GRAPH_REF_PREFIX = "task-instructions:"

type InstructionDeliverySection = {
  readonly id: string
  readonly text: string
}

function instructionSectionId(source: RenderProvenanceSource) {
  return source.kind === "graph_data"
    ? source.graphRef
    : source.kind === "contribution"
      ? source.contributionId
      : source.templateId
}

function instructionDeliveryPart(source: RenderProvenanceSource) {
  if (source.kind === "graph_data")
    return source.graphRef.startsWith(TASK_INSTRUCTIONS_GRAPH_REF_PREFIX)
      ? "task"
      : "turn"
  if (source.kind === "contribution") return "system"
  if (source.templateId === "instruction.task_instructions_separator")
    return "task"
  return source.templateId === "instruction.tail_separator" ||
    source.templateId === "tail.interrupted_attempt" ||
    source.templateId === "tail.external_context"
    ? "turn"
    : "system"
}

export function instructionDeliveryParts(
  artifact: InstructionDeliveryArtifact | undefined,
) {
  const system: Array<InstructionDeliverySection> = []
  const parts = { task: "", turn: "" }
  if (artifact === undefined) return { ...parts, system }
  const bytes = new TextEncoder().encode(artifact.renderedBytes)
  const decoder = new TextDecoder()
  for (const span of artifact.provenanceMap.spans) {
    const text = decoder.decode(bytes.slice(span.byteStart, span.byteEnd))
    const part = instructionDeliveryPart(span.source)
    if (part !== "system") parts[part] += text
    else if (text.trim().length > 0)
      system.push({ id: instructionSectionId(span.source), text: text.trim() })
  }
  return { system, task: parts.task.trim(), turn: parts.turn.trim() }
}

function runnerProtocolJsonEquals<A>(left: A, right: A): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

function runnerSkillProjectionIssue(input: {
  readonly capabilities: RunnerCapabilityMaterialization
}) {
  const committedSkills = input.capabilities.effectiveSkillManifest.entries.map(
    ({ preparedSkill }) => ({
      skillId: preparedSkill.skillId,
      preparedIdentity: preparedSkill.identity,
      description: preparedSkill.display.description,
      documentContentAddress: preparedSkill.document.contentAddress,
      packageFingerprint: preparedSkill.package.fingerprint,
      disableModelInvocation: preparedSkill.policy.disableModelInvocation,
    }),
  )
  return runnerProtocolJsonEquals(
    input.capabilities.runScopedSkills ?? [],
    committedSkills,
  )
    ? undefined
    : "Runner Skill projection must exactly match the committed effective Skill manifest."
}

function runnerCapabilityScopeIssue(input: RunnerSessionInputFields) {
  return input.capabilities.effectiveSkillManifest.spaceId !==
    input.attempt.execution.attemptGrant.taskResourceRoot.owner.spaceId
    ? "Runner capability manifests must match the exact Invocation execution scope."
    : undefined
}

export const RunnerSessionInputSchema = Schema.Struct({
  ...RunnerSessionInputFieldsSchema.fields,
  threadPrompt: Schema.optional(UnknownRecord),
}).check(
  Schema.makeFilter(runnerSkillProjectionIssue),
  Schema.makeFilter(runnerCapabilityScopeIssue),
)
export type RunnerSessionInput = Schema.Schema.Type<
  typeof RunnerSessionInputSchema
>

export const RunnerHostRpcMethodSchema = Schema.Union([
  Schema.Literal("host.native_input.request"),
  Schema.Literal("host.permission.authorize"),
  Schema.Literal("host.tool_intent.record"),
  Schema.Literal("host.tool_call.hook"),
  Schema.Literal("host.mcp.call"),
  Schema.Literal("host.mcp.request"),
  Schema.Literal("host.mcp.listed"),
  Schema.Literal("host.mcp.settle"),
  Schema.Literal("host.harness_credential.read"),
  Schema.Literal("host.skills.hold"),
  Schema.Literal("host.voice_call"),
  Schema.Literal("host.llm.admit"),
  Schema.Literal("host.task_values.invoke"),
  Schema.Literal("host.program_replay.invoke"),
  Schema.Literal("host.tool_program.lifecycle.lookup"),
  Schema.Literal("host.model_transport.open"),
  Schema.Literal("host.model_transport.send"),
  Schema.Literal("host.model_transport.half_close"),
  Schema.Literal("host.model_transport.close"),
  Schema.Literal("host.hook_endpoint.serve"),
  Schema.Literal("host.hook_endpoint.take"),
  Schema.Literal("host.hook_endpoint.read_body"),
  Schema.Literal("host.hook_endpoint.answer"),
  Schema.Literal("host.hook_endpoint.answer_body"),
  Schema.Literal("host.hook_endpoint.close"),
  Schema.Literal("host.service-operations.invoke"),
  Schema.Literal("host.callable.invoke"),
  Schema.Literal("host.provider.call"),
  Schema.Literal("host.runtime_pack.call"),
  Schema.Literal("host.place.call"),
  Schema.Literal("host.place.list"),
  Schema.Literal("host.turn.request"),
  Schema.Literal("host.program.catalog"),
  Schema.Literal("host.task.wait"),
  Schema.Literal("host.job.invoke"),
  Schema.Literal("host.command"),
])
export type RunnerHostRpcMethod = Schema.Schema.Type<
  typeof RunnerHostRpcMethodSchema
>

const RunnerHostRpcStillWorkingMethodSchema = Schema.Literals([
  "host.callable.invoke",
  "host.model_transport.open",
  "host.hook_endpoint.take",
  "host.permission.authorize",
  "host.mcp.call",
  "host.mcp.request",
  "host.place.call",
  "host.voice_call",
])
export const hostSaysStillWorking = Schema.is(
  RunnerHostRpcStillWorkingMethodSchema,
)

const RunnerTurnRefSchema = Schema.Struct({
  attemptId: NonEmptyString,
  grantId: NonEmptyString,
})
export type RunnerTurnRef = Schema.Schema.Type<typeof RunnerTurnRefSchema>

const RunnerHostRpcRequestSchema = Schema.Struct({
  protocolVersion: InvocationRuntimeProtocolVersionSchema,
  requestId: NonEmptyString,
  turn: RunnerTurnRefSchema,
  method: RunnerHostRpcMethodSchema,
  payload: Schema.optional(Schema.Unknown),
  timeoutMs: Schema.optional(Schema.Number),
})
export type RunnerHostRpcRequest = Schema.Schema.Type<
  typeof RunnerHostRpcRequestSchema
>

const RunnerHostRpcCancellationSchema = Schema.Struct({
  protocolVersion: InvocationRuntimeProtocolVersionSchema,
  requestId: NonEmptyString,
  turn: RunnerTurnRefSchema,
  reason: NonEmptyString,
})

const RunnerHostRpcCancellationAckSchema = Schema.Struct({
  protocolVersion: InvocationRuntimeProtocolVersionSchema,
  requestId: NonEmptyString,
  turn: RunnerTurnRefSchema,
  status: Schema.Literals(["cancelled", "already_terminal"]),
})

const RunnerHostRpcResponseSchema = Schema.Union([
  Schema.Struct({
    protocolVersion: InvocationRuntimeProtocolVersionSchema,
    requestId: NonEmptyString,
    turn: RunnerTurnRefSchema,
    ok: Schema.Literal(true),
    result: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({
    protocolVersion: InvocationRuntimeProtocolVersionSchema,
    requestId: NonEmptyString,
    turn: RunnerTurnRefSchema,
    ok: Schema.Literal(false),
    error: RunnerErrorSchema,
  }),
])
export type RunnerHostRpcResponse = Schema.Schema.Type<
  typeof RunnerHostRpcResponseSchema
>

const RunnerHostRpcStreamEventSchema = Schema.Struct({
  protocolVersion: InvocationRuntimeProtocolVersionSchema,
  requestId: NonEmptyString,
  turn: RunnerTurnRefSchema,
  sequence: NonNegativeInteger,
  event: Schema.Unknown,
})
export type RunnerHostRpcStreamEvent = Schema.Schema.Type<
  typeof RunnerHostRpcStreamEventSchema
>

const RunnerHostRpcWorkingSchema = Schema.Struct({
  protocolVersion: InvocationRuntimeProtocolVersionSchema,
  requestId: NonEmptyString,
  turn: RunnerTurnRefSchema,
})

const RunnerToolProgramOwnerSchema = Schema.Struct({
  taskId: NonEmptyString,
  attemptId: NonEmptyString,
  controllerToolCallId: NonEmptyString,
  surfaceId: NonEmptyString,
  runtimeManifestFingerprint: NonEmptyString,
})

const RunnerToolProgramRuntimeLeaseSchema = Schema.Struct({
  leaseId: NonEmptyString,
  epoch: PositiveInteger,
  ownerAddress: NonEmptyString,
  acquiredAt: IsoTimestamp,
  renewedAt: IsoTimestamp,
  expiresAt: IsoTimestamp,
})

const RunnerToolProgramLifecycleFrameFields = {
  schemaVersion: Schema.Literal(TOOL_PROGRAM_RUNNER_LIFECYCLE_SCHEMA_VERSION),
  eventId: NonEmptyString,
  sequence: NonNegativeInteger,
  executionId: NonEmptyString,
  owner: RunnerToolProgramOwnerSchema,
  runtimeAbi: NonEmptyString,
  manifestFingerprint: NonEmptyString,
  runtimeLease: RunnerToolProgramRuntimeLeaseSchema,
  occurredAt: IsoTimestamp,
} as const

export const RunnerToolProgramLifecycleFrameSchema = Schema.Union([
  Schema.Struct({
    ...RunnerToolProgramLifecycleFrameFields,
    kind: Schema.Literal("opened"),
    activity: Schema.optionalKey(ProgramActivitySchema),
    limits: UnknownRecord,
  }),
  Schema.Struct({
    ...RunnerToolProgramLifecycleFrameFields,
    kind: Schema.Literal("heartbeat"),
    activeTimeMs: NonNegativeInteger,
  }),
  Schema.Struct({
    ...RunnerToolProgramLifecycleFrameFields,
    kind: Schema.Literal("paused"),
    activity: Schema.optionalKey(ProgramActivitySchema),
    pauseId: NonEmptyString,
    pauseLeaseExpiresAt: IsoTimestamp,
    authority: Schema.Literals(["host", "model"]),
    childToolCallId: Schema.optional(NonEmptyString),
    toolPath: Schema.optional(NonEmptyString),
    requestedActionDigest: NonEmptyString,
    publicTraceRef: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    ...RunnerToolProgramLifecycleFrameFields,
    kind: Schema.Literal("host_resolution_requested"),
    pauseId: NonEmptyString,
    childToolCallId: NonEmptyString,
    toolPath: NonEmptyString,
    requestedActionDigest: NonEmptyString,
  }),
  Schema.Struct({
    ...RunnerToolProgramLifecycleFrameFields,
    kind: Schema.Literal("resumed"),
    pauseId: NonEmptyString,
    authority: Schema.Literals(["host", "model"]),
  }),
  Schema.Struct({
    ...RunnerToolProgramLifecycleFrameFields,
    kind: Schema.Literal("terminal"),
    activity: Schema.optionalKey(ProgramActivitySchema),
    status: Schema.Literals(["completed", "failed", "terminated", "expired"]),
    publicTraceRef: Schema.optional(NonEmptyString),
    retentionExpiresAt: IsoTimestamp,
  }),
  Schema.Struct({
    ...RunnerToolProgramLifecycleFrameFields,
    kind: Schema.Literal("lease_released"),
    reason: Schema.Literals([
      "completed",
      "failed",
      "terminated",
      "expired",
      "runner_closing",
    ]),
  }),
])
export type RunnerToolProgramLifecycleFrame = Schema.Schema.Type<
  typeof RunnerToolProgramLifecycleFrameSchema
>

function runnerToolProgramLifecycleAddressIssue(input: {
  readonly attemptId: string
  readonly frame: RunnerToolProgramLifecycleFrame
}) {
  const owner = input.frame.owner
  return owner.attemptId !== input.attemptId ||
    owner.runtimeManifestFingerprint !== input.frame.manifestFingerprint
    ? "Tool Program lifecycle frame does not match its Attempt or runtime manifest address."
    : undefined
}

const RunnerToolProgramLifecycleEventSchema = Schema.Struct({
  ...RunnerTurnRefSchema.fields,
  type: Schema.Literal("runner.tool_program.lifecycle"),
  sequence: PositiveInteger,
  at: NonEmptyString,
  frame: RunnerToolProgramLifecycleFrameSchema,
}).check(Schema.makeFilter(runnerToolProgramLifecycleAddressIssue))

const RunnerEventSchema = Schema.Union([
  Schema.Struct({
    ...RunnerTurnRefSchema.fields,
    type: Schema.Literal("runner.state"),
    state: RunnerLifecycleStateSchema,
    sequence: PositiveInteger,
    at: NonEmptyString,
    detail: Schema.optional(UnknownRecord),
  }),
  Schema.Struct({
    ...RunnerTurnRefSchema.fields,
    type: Schema.Literal("runner.heartbeat"),
    sequence: PositiveInteger,
    at: NonEmptyString,
    state: RunnerLifecycleStateSchema,
  }),
  Schema.Struct({
    ...RunnerTurnRefSchema.fields,
    type: Schema.Literal("runner.stream"),
    sequence: PositiveInteger,
    at: NonEmptyString,
    event: Schema.Unknown,
  }),
  Schema.Struct({
    ...RunnerTurnRefSchema.fields,
    type: Schema.Literal("runner.permission.pause"),
    sequence: PositiveInteger,
    at: NonEmptyString,
    requestId: NonEmptyString,
    permission: UnknownRecord,
  }),
  Schema.Struct({
    ...RunnerTurnRefSchema.fields,
    type: Schema.Literal("runner.error"),
    sequence: PositiveInteger,
    at: NonEmptyString,
    error: RunnerErrorSchema,
  }),
  RunnerToolProgramLifecycleEventSchema,
])
export type RunnerEvent = Schema.Schema.Type<typeof RunnerEventSchema>

const RunnerTerminationEvidenceProposalSchema = Schema.Struct({
  proposalId: NonEmptyString,
  kind: Schema.Literals(["fact", "diagnostic"]),
  summary: NonEmptyString,
  metadata: Schema.optional(UnknownRecord),
})
export type RunnerTerminationEvidenceProposal = Schema.Schema.Type<
  typeof RunnerTerminationEvidenceProposalSchema
>

const RunnerFinalStopReasonSchema = Schema.Struct({
  kind: Schema.Literal("final_response"),
  providerReason: NonEmptyString,
})

export const RunnerContinuationDirectiveSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("await_event"),
    reason: NonEmptyString,
    correlationRef: NonEmptyString,
  }),
])
export type RunnerContinuationDirective = Schema.Schema.Type<
  typeof RunnerContinuationDirectiveSchema
>

export const RunnerCancellationStopSchema = Schema.Struct({
  kind: Schema.Literal("attempt_cancelled"),
  cancellationRef: NonEmptyString,
  reason: NonEmptyString,
})
export type RunnerCancellationStop = Schema.Schema.Type<
  typeof RunnerCancellationStopSchema
>

export const RunnerErrorStopReasonSchema = Schema.Struct({
  kind: Schema.Literals([
    "provider_termination",
    "protocol_failure",
    "runtime_failure",
    "start_refused",
    "resume_refused",
    "executor_refused",
  ]),
  reason: NonEmptyString,
  providerReason: Schema.optional(NonEmptyString),
})
export type RunnerErrorStopReason = Schema.Schema.Type<
  typeof RunnerErrorStopReasonSchema
>

const RunnerFinalOutputSharedFields = {
  ...RunnerTurnRefSchema.fields,
  protocolVersion: InvocationRuntimeProtocolVersionSchema,
  completedAt: IsoTimestamp,
  usage: RunnerAttemptResourceCountersSchema,
  evidenceProposals: Schema.Array(RunnerTerminationEvidenceProposalSchema),
} as const

const RunnerFinalOutputSchema = Schema.Union([
  Schema.Struct({
    ...RunnerFinalOutputSharedFields,
    status: Schema.Literal("final"),
    stopReason: RunnerFinalStopReasonSchema,
    output: Schema.Unknown,
  }),
  Schema.Struct({
    ...RunnerFinalOutputSharedFields,
    status: Schema.Literal("continuation"),
    continuation: RunnerContinuationDirectiveSchema,
    output: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({
    ...RunnerFinalOutputSharedFields,
    status: Schema.Literal("cancelled"),
    cancellation: RunnerCancellationStopSchema,
  }),
  Schema.Struct({
    ...RunnerFinalOutputSharedFields,
    status: Schema.Literal("error"),
    stopReason: RunnerErrorStopReasonSchema,
    error: RunnerErrorSchema,
  }),
])
export type RunnerFinalOutput = Schema.Schema.Type<
  typeof RunnerFinalOutputSchema
>

const RepeatedFinalTextSchema = Schema.Literals(["body", "result"])
type RepeatedFinalText = Schema.Schema.Type<typeof RepeatedFinalTextSchema>

type FinalOutputTexts = {
  readonly result?: string | null
  readonly processorResult?: {
    readonly summary: string
    readonly body?: string | undefined
  }
}

export function runnerFinalOutputWithoutRepeats<
  Output extends FinalOutputTexts,
>(output: Output) {
  const processorResult = output.processorResult
  if (processorResult === undefined) return output
  const repeated: Array<RepeatedFinalText> = []
  if (processorResult.body === processorResult.summary) repeated.push("body")
  if (output.result === (processorResult.body ?? processorResult.summary))
    repeated.push("result")
  if (repeated.length === 0) return output
  const { body: _body, ...withoutBody } = processorResult
  const { result: _result, ...withoutResult } = output
  return {
    ...(repeated.includes("result") ? withoutResult : output),
    processorResult: repeated.includes("body") ? withoutBody : processorResult,
    repeatedTexts: repeated,
  }
}

const RepeatedFinalTextsSchema = Schema.Struct({
  repeatedTexts: Schema.Array(RepeatedFinalTextSchema),
  processorResult: Schema.StructWithRest(
    Schema.Struct({
      summary: Schema.String,
      body: Schema.optional(Schema.String),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
})
const decodeRepeatedFinalTexts = Schema.decodeUnknownOption(
  RepeatedFinalTextsSchema,
)

export const RunnerFinalOutputRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
export type RunnerFinalOutputRecord = Schema.Schema.Type<
  typeof RunnerFinalOutputRecordSchema
>

export function runnerFinalOutputWithRepeats(
  output: RunnerFinalOutputRecord,
): RunnerFinalOutputRecord {
  const decoded = decodeRepeatedFinalTexts(output)
  if (Option.isNone(decoded)) return output
  const { repeatedTexts: _repeatedTexts, ...rest } = output
  const repeated = decoded.value.repeatedTexts
  const sent = decoded.value.processorResult
  const processorResult = repeated.includes("body")
    ? { ...sent, body: sent.summary }
    : sent
  return {
    ...rest,
    processorResult,
    ...(repeated.includes("result")
      ? { result: processorResult.body ?? processorResult.summary }
      : {}),
  }
}

export function runnerStreamEventCrossesToHost(event: unknown): boolean {
  if (!Predicate.hasProperty(event, "type")) return false
  switch (event.type) {
    case "executor.compacted":
    case "executor.compaction_failed":
      return true
    case "item.started":
      return (
        Predicate.hasProperty(event, "role") &&
        event.role === "assistant" &&
        Predicate.hasProperty(event, "itemID") &&
        Predicate.isString(event.itemID)
      )
    case "part.started":
      return (
        Predicate.hasProperty(event, "fields") &&
        Predicate.hasProperty(event.fields, "metadata") &&
        Predicate.isString(event.fields.metadata)
      )
    case "part.block.completed":
      return (
        Predicate.hasProperty(event, "partType") &&
        event.partType === "text" &&
        Predicate.hasProperty(event, "text") &&
        Predicate.isString(event.text)
      )
    case "part.completed":
      return (
        Predicate.hasProperty(event, "final") &&
        Predicate.hasProperty(event.final, "type") &&
        (event.final.type === "tool" || event.final.type === "text")
      )
    default:
      return false
  }
}

const RunnerToolProgramHostDecisionSchema = Schema.Literals([
  "allow",
  "deny",
  "cancel",
])

const RunnerToolProgramHostResolutionSchema = Schema.Struct({
  ...RunnerTurnRefSchema.fields,
  schemaVersion: Schema.Literal(TOOL_PROGRAM_HOST_RESOLUTION_SCHEMA_VERSION),
  owner: RunnerToolProgramOwnerSchema,
  manifestFingerprint: NonEmptyString,
  command: Schema.Struct({
    resolutionId: NonEmptyString,
    taskId: NonEmptyString,
    attemptId: NonEmptyString,
    executionId: NonEmptyString,
    pauseId: NonEmptyString,
    childToolCallId: NonEmptyString,
    toolPath: NonEmptyString,
    requestedActionDigest: NonEmptyString,
    decision: RunnerToolProgramHostDecisionSchema,
    issuer: NonEmptyString,
    issuedAt: IsoTimestamp,
    expiresAt: IsoTimestamp,
  }),
}).check(
  Schema.makeFilter((input) =>
    input.command.attemptId !== input.attemptId ||
    input.owner.attemptId !== input.attemptId ||
    input.owner.runtimeManifestFingerprint !== input.manifestFingerprint
      ? "Host Tool Program resolution does not match its Attempt or runtime manifest address."
      : undefined,
  ),
)
export type RunnerToolProgramHostResolution = Schema.Schema.Type<
  typeof RunnerToolProgramHostResolutionSchema
>

const RunnerToolProgramHostResolutionAckSchema = Schema.Struct({
  ...RunnerTurnRefSchema.fields,
  schemaVersion: Schema.Literal(
    TOOL_PROGRAM_HOST_RESOLUTION_ACK_SCHEMA_VERSION,
  ),
  owner: RunnerToolProgramOwnerSchema,
  manifestFingerprint: NonEmptyString,
  executionId: NonEmptyString,
  resolutionId: NonEmptyString,
  status: Schema.Literals(["consumed", "replayed", "refused"]),
  consumedAt: Schema.optional(IsoTimestamp),
  diagnostic: Schema.optional(UnknownRecord),
}).check(
  Schema.makeFilter((input) =>
    input.owner.attemptId !== input.attemptId ||
    input.owner.runtimeManifestFingerprint !== input.manifestFingerprint
      ? "Runner Tool Program resolution acknowledgement does not match its Attempt or runtime manifest address."
      : undefined,
  ),
)
export type RunnerToolProgramHostResolutionAck = Schema.Schema.Type<
  typeof RunnerToolProgramHostResolutionAckSchema
>

const RunnerSessionAddressSchema = Schema.Struct({
  sessionId: NonEmptyString,
})

export const RunnerWorkerSessionMethodSchema = Schema.Literals([
  "host.model_transport.open",
  "host.model_transport.send",
  "host.model_transport.half_close",
  "host.model_transport.close",
  "host.turn.request",
  "host.hook_endpoint.serve",
  "host.hook_endpoint.take",
  "host.hook_endpoint.read_body",
  "host.hook_endpoint.answer",
  "host.hook_endpoint.answer_body",
  "host.hook_endpoint.close",
])
export type RunnerWorkerSessionMethod =
  typeof RunnerWorkerSessionMethodSchema.Type

export const RunnerWorkerSessionRequestMethodSchema = Schema.Literals([
  ...RunnerWorkerSessionMethodSchema.literals,
  "host.place.call",
]).annotate({
  description:
    "The methods a session's worker may ask its host on the session rather than on a turn. A call in a place goes this way when it may outlive the turn that made it: the host runs it through that turn's Attempt, and it ends when the worker cancels it or the session closes, not when the turn ends.",
})
export type RunnerWorkerSessionRequestMethod =
  typeof RunnerWorkerSessionRequestMethodSchema.Type

const RunnerWorkerModelRequestSchema = Schema.Struct({
  ...RunnerSessionAddressSchema.fields,
  requestId: NonEmptyString,
  method: RunnerWorkerSessionRequestMethodSchema,
  payload: Schema.optional(Schema.Unknown),
})
export type RunnerWorkerModelRequest =
  typeof RunnerWorkerModelRequestSchema.Type

const RunnerWorkerModelResponseSchema = Schema.Union([
  Schema.Struct({
    ...RunnerSessionAddressSchema.fields,
    requestId: NonEmptyString,
    ok: Schema.Literal(true),
    result: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({
    ...RunnerSessionAddressSchema.fields,
    requestId: NonEmptyString,
    ok: Schema.Literal(false),
    error: RunnerErrorSchema,
  }),
])

const RunnerSessionPackCallSchema = Schema.Struct({
  ...RunnerSessionAddressSchema.fields,
  host: Schema.optional(NonEmptyString),
  requestId: NonEmptyString,
  operation: Schema.Literals(["describe", "locate", "release"]),
  request: Schema.Unknown,
})
export type RunnerSessionPackCall = Schema.Schema.Type<
  typeof RunnerSessionPackCallSchema
>

export const RUNNER_HARNESS_CHECKPOINT_DATA_CHARACTERS = 1_048_576

const RunnerHarnessCheckpointFormatSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
)

export const RunnerHarnessCheckpointSchema = Schema.Struct({
  format: RunnerHarnessCheckpointFormatSchema,
  data: Schema.String.check(
    Schema.isMaxLength(RUNNER_HARNESS_CHECKPOINT_DATA_CHARACTERS),
  ),
})

export const RunnerHarnessCheckpointOfAnySizeSchema = Schema.Struct({
  format: RunnerHarnessCheckpointFormatSchema,
  data: Schema.String,
})
export type RunnerHarnessCheckpoint = typeof RunnerHarnessCheckpointSchema.Type

const RunnerHarnessRebuildSchema = Schema.Struct({
  text: Schema.String,
  missed: Schema.optional(Schema.String),
  heldBy: Schema.optional(
    Schema.Array(
      Schema.Struct({
        attemptId: NonEmptyString,
        refs: Schema.Array(NonEmptyString),
      }),
    ),
  ),
  checkpoint: Schema.optional(RunnerHarnessCheckpointSchema),
})
export type RunnerHarnessRebuild = typeof RunnerHarnessRebuildSchema.Type

const RunnerExecutorOpenSchema = Schema.Struct({
  ...RunnerSessionAddressSchema.fields,
  harnessSessionId: NonEmptyString,
  digest: NonEmptyString,
  configuration: RunnerSessionConfigurationSchema.check(
    Schema.makeFilter(runnerSkillProjectionIssue),
  ),
  resume: Schema.optional(Schema.Literal(true)),
  start: Schema.optional(
    Schema.Struct({
      rebuildContext: Schema.optional(RunnerHarnessRebuildSchema),
    }),
  ),
})
export type RunnerExecutorOpen = Schema.Schema.Type<
  typeof RunnerExecutorOpenSchema
>

const RunnerExecutorHostHoldsSchema = Schema.Literals(["one", "many"])

const RunnerExecutorSpareSchema = Schema.Struct({
  ...RunnerSessionAddressSchema.fields,
  from: NonEmptyString,
  processorDir: NonEmptyString,
  localHttpPorts: Schema.optional(
    Schema.Array(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
    ).check(Schema.isMaxLength(8)),
  ),
})
export type RunnerExecutorSpare = Schema.Schema.Type<
  typeof RunnerExecutorSpareSchema
>

const RunnerExecutorProgramSchema = Schema.Struct({
  source: NonEmptyString,
  input: Schema.optional(Schema.Json),
})
export type RunnerExecutorProgram = typeof RunnerExecutorProgramSchema.Type

const RunnerExecutorTurnInputSchema = Schema.Struct({
  text: Schema.String,
  textIfUntaken: Schema.optional(Schema.String),
  textIfHeld: Schema.optional(Schema.String),
  rebuildContext: Schema.optional(RunnerHarnessRebuildSchema),
  files: Schema.optional(Schema.Array(RunnerMessageFileSchema)),
  filesIfHeld: Schema.optional(Schema.Array(RunnerMessageFileSchema)),
  program: Schema.optional(RunnerExecutorProgramSchema),
  approval: Schema.optional(HarnessApprovalSchema),
  inputRefs: Schema.optional(Schema.Array(NonEmptyString)),
})
export type RunnerExecutorTurnInput = Schema.Schema.Type<
  typeof RunnerExecutorTurnInputSchema
>

const RunnerExecutorTurnSchema = Schema.Struct({
  ...RunnerSessionAddressSchema.fields,
  ...RunnerTurnRefSchema.fields,
  input: RunnerExecutorTurnInputSchema,
  heldForFiles: Schema.optional(Schema.Literal(true)),
  compactFirst: Schema.optional(Schema.Literal(true)),
})
export type RunnerExecutorTurn = Schema.Schema.Type<
  typeof RunnerExecutorTurnSchema
>

const RunnerExecutorSteerSchema = Schema.Struct({
  ...RunnerTurnRefSchema.fields,
  steerId: NonEmptyString,
  text: NonEmptyString,
  byPerson: Schema.Boolean,
  backgroundNotice: Schema.optional(Schema.Literal(true)),
  wakeForegroundCommand: Schema.optional(Schema.Literal(true)),
  files: Schema.optional(Schema.Array(RunnerMessageFileSchema)),
  inputRefs: Schema.optional(Schema.Array(NonEmptyString)),
})
export type RunnerExecutorSteer = Schema.Schema.Type<
  typeof RunnerExecutorSteerSchema
>

const RunnerExecutorCompactSchema = Schema.Struct({
  ...RunnerSessionAddressSchema.fields,
  requestId: NonEmptyString,
})
export type RunnerExecutorCompact = Schema.Schema.Type<
  typeof RunnerExecutorCompactSchema
>

export const RunnerExecutorCompactionSchema = Schema.Union([
  Schema.Struct({
    ...RunnerSessionAddressSchema.fields,
    requestId: NonEmptyString,
    outcome: Schema.Literal("compacted"),
    harness: NonEmptyString,
    summary: Schema.String,
    firstKeptEntryId: Schema.NullOr(Schema.String),
    retainedContext: Schema.String,
    checkpoint: Schema.optional(RunnerHarnessCheckpointOfAnySizeSchema),
  }),
  Schema.Struct({
    ...RunnerSessionAddressSchema.fields,
    requestId: NonEmptyString,
    outcome: Schema.Literals(["busy", "unavailable", "failed"]),
    reason: NonEmptyString,
  }),
])
export type RunnerExecutorCompaction = Schema.Schema.Type<
  typeof RunnerExecutorCompactionSchema
>

function runnerEnvelope<Kind extends string, Payload extends Schema.Top>(
  kind: Kind,
  payload: Payload,
) {
  return Schema.Struct({
    protocolVersion: InvocationRuntimeProtocolVersionSchema,
    envelopeId: NonEmptyString,
    sentAt: NonEmptyString,
    kind: Schema.Literal(kind),
    payload,
  })
}

export const RunnerEnvelopeSchema = Schema.Union([
  runnerEnvelope("executor.open", RunnerExecutorOpenSchema),
  runnerEnvelope(
    "executor.opened",
    Schema.Struct({
      ...RunnerSessionAddressSchema.fields,
      digest: NonEmptyString,
      executorId: NonEmptyString,
      processId: Schema.Int.check(Schema.isGreaterThan(1)),
      holds: Schema.optional(RunnerExecutorHostHoldsSchema),
    }),
  ),
  runnerEnvelope("executor.spare", RunnerExecutorSpareSchema),
  runnerEnvelope("executor.turn", RunnerExecutorTurnSchema),
  runnerEnvelope("executor.steer", RunnerExecutorSteerSchema),
  runnerEnvelope(
    "executor.steered",
    Schema.Struct({
      ...RunnerTurnRefSchema.fields,
      steerId: NonEmptyString,
      taken: Schema.Boolean,
    }),
  ),
  runnerEnvelope(
    "executor.interrupt",
    Schema.Struct({
      ...RunnerTurnRefSchema.fields,
      reason: NonEmptyString,
    }),
  ),
  runnerEnvelope("executor.close", RunnerSessionAddressSchema),
  runnerEnvelope("executor.closed", RunnerSessionAddressSchema),
  runnerEnvelope("executor.compact", RunnerExecutorCompactSchema),
  runnerEnvelope("executor.compaction", RunnerExecutorCompactionSchema),
  runnerEnvelope("executor.compact.stop", RunnerSessionAddressSchema),
  runnerEnvelope(
    "executor.unhost",
    Schema.Struct({
      ...RunnerSessionAddressSchema.fields,
      host: NonEmptyString,
    }),
  ),
  runnerEnvelope("executor.model.request", RunnerWorkerModelRequestSchema),
  runnerEnvelope("executor.model.response", RunnerWorkerModelResponseSchema),
  runnerEnvelope(
    "executor.model.stream",
    Schema.Struct({
      ...RunnerSessionAddressSchema.fields,
      requestId: NonEmptyString,
      sequence: NonNegativeInteger,
      event: Schema.Unknown,
    }),
  ),
  runnerEnvelope(
    "executor.model.working",
    Schema.Struct({
      ...RunnerSessionAddressSchema.fields,
      requestId: NonEmptyString,
    }),
  ),
  runnerEnvelope(
    "executor.model.cancel",
    Schema.Struct({
      ...RunnerSessionAddressSchema.fields,
      requestId: NonEmptyString,
      reason: NonEmptyString,
    }),
  ),
  runnerEnvelope(
    "place.file",
    Schema.Struct({
      requestId: NonEmptyString,
      operation: PlaceOperationSchema,
    }),
  ),
  runnerEnvelope(
    "place.filed",
    Schema.Struct({
      requestId: NonEmptyString,
      answer: Schema.optional(PlaceAnswerSchema),
      error: Schema.optional(NonEmptyString),
      refused: Schema.optional(Schema.Literal(true)),
      hardLinked: Schema.optional(Schema.Literal(true)),
    }),
  ),
  runnerEnvelope("executor.pack", RunnerSessionPackCallSchema),
  runnerEnvelope(
    "executor.packed",
    Schema.Struct({
      ...RunnerSessionAddressSchema.fields,
      requestId: NonEmptyString,
      result: Schema.optional(Schema.Unknown),
      error: Schema.optional(NonEmptyString),
    }),
  ),
  runnerEnvelope("runner.event", RunnerEventSchema),
  runnerEnvelope("runner.final", RunnerFinalOutputSchema),
  runnerEnvelope(
    "host.tool_program.resolve",
    RunnerToolProgramHostResolutionSchema,
  ),
  runnerEnvelope(
    "runner.tool_program.resolution_ack",
    RunnerToolProgramHostResolutionAckSchema,
  ),
  runnerEnvelope("host.rpc.request", RunnerHostRpcRequestSchema),
  runnerEnvelope("host.rpc.cancel", RunnerHostRpcCancellationSchema),
  runnerEnvelope("host.rpc.cancelled", RunnerHostRpcCancellationAckSchema),
  runnerEnvelope("host.rpc.response", RunnerHostRpcResponseSchema),
  runnerEnvelope("host.rpc.stream", RunnerHostRpcStreamEventSchema),
  runnerEnvelope("host.rpc.working", RunnerHostRpcWorkingSchema),
  runnerEnvelope(
    "runner.file.request",
    Schema.Struct({
      ...RunnerTurnRefSchema.fields,
      requestId: NonEmptyString,
      operation: RunnerWorkspaceFileOperationSchema,
    }),
  ),
  runnerEnvelope(
    "runner.file.response",
    Schema.Struct({
      ...RunnerTurnRefSchema.fields,
      requestId: NonEmptyString,
      result: RunnerWorkspaceFileResultSchema,
    }),
  ),
])
export type RunnerEnvelope = Schema.Schema.Type<typeof RunnerEnvelopeSchema>

export type ReceivedRunnerEnvelope = RunnerEnvelope & {
  readonly attachment?: Uint8Array
}

export function runnerEnvelopeAttemptId(
  envelope: RunnerEnvelope,
): string | undefined {
  switch (envelope.kind) {
    case "host.rpc.request":
    case "host.rpc.cancel":
    case "host.rpc.cancelled":
    case "host.rpc.response":
    case "host.rpc.stream":
    case "host.rpc.working":
      return envelope.payload.turn.attemptId
    case "executor.turn":
    case "executor.steer":
    case "executor.steered":
    case "executor.interrupt":
    case "runner.event":
    case "runner.final":
    case "host.tool_program.resolve":
    case "runner.tool_program.resolution_ack":
    case "runner.file.request":
    case "runner.file.response":
      return envelope.payload.attemptId
    default:
      return undefined
  }
}

export const decodeRunnerSessionConfiguration = Schema.decodeUnknownSync(
  RunnerSessionConfigurationSchema,
  { onExcessProperty: "error" },
)
export const decodeRunnerSessionInput = Schema.decodeUnknownSync(
  RunnerSessionInputSchema,
  { onExcessProperty: "error" },
)
const decodeAnyRunnerEnvelope = Schema.decodeUnknownSync(RunnerEnvelopeSchema)
const decodeRunnerEnvelopeOfKind = new Map<
  string,
  typeof decodeAnyRunnerEnvelope
>(
  RunnerEnvelopeSchema.members.map(
    (member) =>
      [member.fields.kind.literal, Schema.decodeUnknownSync(member)] as const,
  ),
)
const decodeJsonText = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
)

export function decodeRunnerEnvelope(input: unknown): RunnerEnvelope {
  const decode =
    Predicate.hasProperty(input, "kind") && Predicate.isString(input.kind)
      ? decodeRunnerEnvelopeOfKind.get(input.kind)
      : undefined
  return decode === undefined ? decodeAnyRunnerEnvelope(input) : decode(input)
}

export function decodeRunnerEnvelopeJson(text: string): RunnerEnvelope {
  return decodeRunnerEnvelope(decodeJsonText(text))
}

const PASSED_THROUGH_STREAM_KINDS: ReadonlySet<RunnerEnvelope["kind"]> =
  new Set(["executor.model.stream", "host.rpc.stream"])

export function encodeRunnerEnvelope(envelope: RunnerEnvelope): string {
  return JSON.stringify(
    PASSED_THROUGH_STREAM_KINDS.has(envelope.kind)
      ? envelope
      : decodeRunnerEnvelope(envelope),
  )
}

export type RunnerSaidAbout = {
  readonly taskId?: string | undefined
  readonly attemptId?: string | undefined
}

const RUNNER_SAID_ABOUT = /^\[task (\S+?)(?:, attempt (\S+?))?\] /u

export function runnerSaidAbout(about: RunnerSaidAbout, message: string) {
  if (about.taskId === undefined) return message
  const attempt =
    about.attemptId === undefined ? "" : `, attempt ${about.attemptId}`
  return `[task ${about.taskId}${attempt}] ${message}`
}

export function runnerSaidOf(line: string): RunnerSaidAbout & {
  readonly said: string
} {
  const about = RUNNER_SAID_ABOUT.exec(line)
  if (about === null) return { said: line }
  return {
    taskId: about[1],
    ...(about[2] === undefined ? {} : { attemptId: about[2] }),
    said: line.slice(about[0].length),
  }
}
