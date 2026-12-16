import { checkWorkflowRuntime } from "#outer/task/invocation/runtime/check-workflow-runtime"
import { DeclaredJobHost } from "#outer/execution-host/declared-job-peer"
import os from "node:os"
import { programLanguageOf } from "@outer/gate/contracts/task-execution"
import { quietestCallPlaceMs } from "#outer/execution-host/place-call-quiet"
import {
  isManagerComputerRunnerProfile,
  MANAGER_COMPUTER_RUNNER_PROVIDER_ID,
} from "#outer/execution-host/manager-computer-runner"
import {
  OUTER_SKILLS_HARNESS,
  OWN_SKILLS_AT,
  ownSourceFiles,
  refreshSkillsInTaskFolder,
  writeOwnSourceFiles,
} from "#outer/task/invocation/runtime/own-task-files"
import { placeCallNotHanded } from "#outer/execution-host/place-not-reached"
import { placeToolSpecOf } from "#outer/execution-host/place-tool-servers"
import { EXECUTOR_MCP_TOOLS_LEARNED } from "@outer/processor/executor"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { eq } from "drizzle-orm"
import {
  type PlaceCopyServices,
  PLACE_NOT_OPEN_FOR_LISTING,
  PlaceFailure,
  TaskPlaces,
} from "#outer/execution-host/task-places"
import { answerClassifyRequest } from "#outer/apps/services/classifier-service"
import { HandleService } from "#outer/handles/service"
import { answerPluginDataRequest } from "#outer/plugins/plugin-data"
import {
  beginListing,
  endListing,
  type HostedToolsAsked,
  listingFailure,
  listingKey,
  noteListingFailure,
} from "#outer/execution-host/place-hosted-tools"
import {
  managedHarnessEnvironment,
  managedHarnessLocked,
} from "@outer/gate/contracts/managed-policy"
import { runtimePackSupplyBoundaryForProfile } from "#outer/execution-host/runtime-pack-surface-observation"
import type {
  WorkerModelTransport,
  WorkerModelResult,
} from "#outer/place/worker"
import {
  type PlaceTarget,
  type EnvironmentDigest,
  type PlaceStart,
  PlaceHostedToolsSchema,
  placeFolderViews,
} from "@outer/gate/contracts/place"
import { PlaceToolServerSpecSchema } from "@outer/services/place"
import type { HarnessApproval } from "@outer/gate/contracts/space-place-permission"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import { placeCannot } from "@outer/gate/contracts/space-places"
import { canonicalJson, encodeCanonicalJson } from "@outer/utils/canonical-json"
import { AttemptApiApprover } from "#outer/egress/attempt-api-approval"
import {
  attemptHarnessApproval,
  attemptManagedPolicy,
  authorizeOuterPermission,
} from "#outer/runtime/services/permission-authorization"
import { capturePluginRuntimePackLocator } from "#outer/runtime-packs/plugin-runtime-pack-locator"
import {
  decodeCommittedLlmExecution,
  llmHarnessExecutions,
  llmHarnessesBeyond,
} from "#outer/task/invocation/runtime/llm-execution"
import { attemptLlmEgress } from "#outer/task/invocation/runtime/llm-egress"
import {
  makeReplyTypingObserver,
  makeReplyTypingPublisher,
} from "#outer/conversation/reply-typing"
import { makeReplyTypingResponses } from "#outer/conversation/reply-typing-transport"
import { TaskCopyPlaces } from "#outer/folders/copy-on-edit/task-copy-places"
import { HostStopping } from "@outer/invocation-kernel/scheduler/programs/runtime-supervision"
import { attemptToolMode } from "#outer/task/invocation/runtime/attempt-tool-mode"
import { hostPlaceTarget } from "@outer/services/host-process"
import { StreamingHash } from "@outer/services/streaming-hash"
import { programOperationsOf } from "#outer/spaces/callable-admission"
import { DISK_FULL_REFUSAL, diskIsFull } from "#outer/database/disk-full"
import { makeHeldAccounts } from "#outer/model-egress/held-accounts"
import { selectedSpaceExecutionSurfaceId } from "#outer/task/invocation/runtime/execution-surface-model-tools"
import { captureRunnerServiceOperationBinding } from "#outer/task/invocation/runtime/runner-service-operation-binding"
import { handleRunnerLlmRpc } from "#outer/task/invocation/runtime/runner-llm-rpc"
import {
  placeMcpHostFor,
  gatewayToolServers,
  mcpReaderFor,
  mcpToolCallerFor,
  type McpToolCallServices,
  placeToolServers,
  prepareSpaceMcpUnlessConfigured,
  remoteMcpGrantsFor,
} from "#outer/apps/services/mcp-service"
import { resolveSpaceOwner } from "#outer/spaces/task-space-access"
import {
  GatewayEventBus,
  type GatewayPluginPlaceLayerInput,
  McpService,
  SpaceProjectionService,
} from "@outer/gate"
import { AttemptInputSchema } from "@outer/gate/contracts/invocation"
import type { SettlementDiagnostic, TaskView } from "@outer/gate/contracts/task"
import { sessionFieldsOf } from "#outer/task/invocation/runtime/attempt-session-fields"
import {
  liveAttemptOf,
  type LiveAttempt,
} from "#outer/execution-core/live-attempt"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  RunnerCancellationStopSchema,
  RunnerContinuationDirectiveSchema,
  RunnerErrorSchema,
  RunnerErrorStopReasonSchema,
  type RunnerError,
  type RunnerEvent,
  type RunnerExecutorCompaction,
  type RunnerExecutorOpen,
  type RunnerExecutorProgram,
  type RunnerExecutorTurnInput,
  type RunnerHarnessRebuild,
  type RunnerFinalOutput,
  type RunnerHostRpcRequest,
  type RunnerWorkerModelRequest,
  type RunnerSessionConfiguration,
  type RunnerTurnRef,
} from "@outer/invocation-runtime-protocol"
import { runnerProtocolError } from "@outer/invocation-runtime-protocol/codec"
import {
  type FrozenProcessorHarnessEgressRoutes,
  type ModelEgressSettlement,
  harnessEgressRoutesForOptions,
} from "@outer/services/model"
import { ResourceMeterService } from "@outer/services/resource-accounting"
import {
  decodeRunnerRpcResponseResult,
  buildRunnerSessionConfiguration,
  preparedSkillsFolderName,
  prunePreparedSkillFolders,
  RunnerHostCallableInvokePayloadSchema,
  type RunnerHostMcpCalled,
  type RunnerHostPlaceCallEvent,
  type RunnerHostSkillsHoldPayload,
  RunnerRpcRequestPayloadSchemaByMethod,
  sandboxRunInputFromRunnerSessionInput,
  type RunnerRpcMethod,
  type RunnerRpcResponseResultByMethod,
  type SandboxMcpServerExecution,
  type SandboxRunInput,
  type SandboxRunOutput,
  SandboxHostPathsService,
  WorkspaceProviderService,
} from "@outer/services/sandbox"
import { PublishedCallableSchema } from "@outer/services/tool"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { keptRunResult } from "#outer/local-places/keeper"
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Context as EffectContext,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Schema,
  Scope,
  Stream,
  type Types,
} from "effect"
import { handleLiveCallRpc } from "#outer/task/invocation/runtime/live-call"
import {
  credentialBrieflyUnreadable,
  credentialCause,
  modelStreamOpened,
  modelStreamRefusedForGood,
  modelStreamSignInUnreadable,
  refusedForGood,
  type SignInWatch,
  signInUnreadableTooLong,
} from "#outer/model-egress/credential-unreadable"
import {
  budgetRefusalOfError,
  budgetRefusalOfStream,
  type ModelBudgetRefusal,
} from "#outer/model-egress/budget-refusal"
import {
  missedRunnerStartDeadline,
  modelCallsHeldUntilStopped,
  RunnerLifecycleService,
  runnerLifecycleServiceLive,
  takenRunnerSteers,
  type RunnerFileSource,
  type RunnerHostRpcStreamEmitter,
  type RunnerToolProgramHostControl,
} from "#outer/task/invocation/runtime/place-runner-service"
import { hostServedModelEndpoints } from "#outer/task/invocation/runtime/host-served-model-endpoints"
import { harnessLocalHttpPortCount } from "#outer/execution-host/local-http-ports"
import {
  holdHostModelEndpoint,
  servesModelEndpointForNetworkDeniedCell,
} from "#outer/execution-host/host-model-endpoint"
import { attemptPlaceLabel } from "#outer/execution-host/task-place"
import { startFailed } from "#outer/execution-host/place-start"
import {
  AttemptSchedulerService,
  ExecutionSurfaceSelectionService,
  TaskCallableInvocationService,
} from "#outer/task/invocation/scheduler-contracts"
import { preparedSkillsDigest } from "#outer/task/invocation/prepared-skills-folder"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import {
  type AuthorizedModelEgressOpenInput,
  AuthorizedModelEgressService,
  mergeModelEgressSettlements,
} from "#outer/model-egress/service"
import { createAuthorizedModelEgressBudgetState } from "#outer/model-egress/session"
import {
  attemptHarnessEgressRoutesForExecution,
  harnessEgressCredentialBrieflyUnreadable,
  harnessModelTransportAdmission,
  processorModelEgressCaller,
  processorUsesModelGraphEgress,
  selectHarnessEgressRoute,
} from "#outer/model-egress/harness-egress-routes"
import {
  harnessHoldsCredential,
  readHarnessHeldCredential,
} from "#outer/model-egress/harness-held-credential"
import { ProviderCredentialCatalog } from "#outer/credentials/provider-credential-catalog"
import { spaceProjectionRevision } from "#outer/spaces/services/space-projection-cache"
import { requireHarnessReconnect } from "#outer/model-egress/harness-reconnect"
import type { ExecutorClass } from "@outer/settlement"
import {
  executorClassMismatch,
  harnessConfinementForAdmittedClass,
} from "#outer/processors/executor-class"
import type { PhysicalExecutionReceipt } from "@outer/gate/contracts/execution-host"
import { TaskFolderExecutionContextSchema } from "@outer/gate/contracts/space-folders"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { holdsLogin, onLoginChange } from "#outer/execution-core/interrupting"
import { OuterModelGraphRepository } from "#outer/model-graph/repository"
import {
  launchedModelGraphConnection,
  modelGraphRouteCredentialProviderId,
} from "#outer/model-egress/model-graph-account"
import { relayFolderLiveDiff } from "#outer/folders/live-diff-relay"
import {
  type EditCopy,
  liveCopiesOf,
  liveCopy,
} from "#outer/folders/copy-on-edit/copies"
import {
  FolderWorkspaceIdSchema,
  SpaceFolderIdSchema,
} from "@outer/gate/contracts/space-folders"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  AttemptSpaceRuntimeContextMap,
  attemptSpaceTarget,
  prepareRunnerSessionInput,
  resolveAttemptWorkspaceLayerFactory,
  runnerAttemptContextFromSandboxRunInput,
} from "#outer/runtime/invocation-runner-bridge"
import { managerComputerWorkspaceLayer } from "#outer/task/invocation/runtime/place-layer-loader"
import {
  PluginArtifactHost,
  PluginArtifactHostCallService,
  type PluginArtifactScopedHostCallHandler,
  pluginArtifactHostLayerWithResourceGovernance,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { OuterRootRepository } from "#outer/roots/repository"
import { takeUpCarriedTaskCopies } from "#outer/task/invocation/runtime/task-branch-take-up"
import {
  type AuthorizedCommandLaunch,
  captureRunnerSpaceProjectionBinding,
  type DistributionRunnerRpcHandlerContext,
  type RunnerSpaceProjectionServices,
} from "#outer/task/invocation/runtime/runner-rpc-context"
import {
  createDistributionRunnerRpcHandler,
  type DistributionRunnerHostOperationServices,
  invokeSelectedRunnerCallable,
} from "#outer/task/invocation/runtime/runner-rpc-handler"
import { RunnerCallableInvocationService } from "#outer/task/invocation/runtime/runner-callable-invocation"
import {
  crashedRunCalls,
  type CrashedRunCalls,
  recordRunnerToolIntent,
} from "#outer/task/invocation/runtime/runner-tool-intent"
import {
  type CommandEnded,
  type CommandOfTask,
  commandFilesName,
  commandOutputName,
  runCommand,
} from "#outer/task/invocation/command-run"
import { commandAdoptionKey } from "#outer/task/core/command-child"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import {
  shellTaskCommand,
  shellTaskReferences,
} from "#outer/task/core/program-source"
import { readDependencyResult } from "#outer/task/core/dependency-result-text"
import { valueFromAttemptInput } from "#outer/task/invocation/scheduler-internal/coerce"
import {
  AttemptProvisionAuthority,
  HeldProvisionStandings,
} from "#outer/task/invocation/attempt-provision-authority"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { OuterUsersRepository } from "#outer/users/repository"
import { TaskCommandService } from "#outer/task/commands/service"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { TaskQueryService } from "#outer/task/queries/service"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  assertTaskRuntimeSpace,
  taskRuntimeTenancy,
} from "#outer/task/invocation/runtime/task-runtime-context"
import { workspaceClaimForAttempt } from "#outer/task/invocation/workspace-claim"
import { ToolProgramLifecycleRepository } from "#outer/task/invocation/tool-program-lifecycle-repository"
import { taskProcessorThreadId } from "#outer/task/invocation/runtime/task-processor-continuity"
import { personRef } from "@outer/gate/contracts/context-identity"
import { agentHarnessOptions } from "#outer/task/invocation/harness-options"
import {
  freezeNativeHarnessHostInputs,
  resolveCommittedProcessorExecution,
} from "#outer/task/invocation/runtime/default-processor-execution"
import { resolveWorkspaceProvider } from "#outer/task/invocation/runtime/workspace-provider-selection"
import {
  OuterMcpRunPreflightService,
  type TaskMcpRunFields,
  taskMcpRunFields,
} from "#outer/runtime/services/mcp-run-preflight"
import { spaceStanders } from "#outer/spaces/space-standing"
import { otherMainSpaceNameOf } from "#outer/spaces/designations"

import {
  mcpCapabilitiesDeadline,
  mcpServersLeftOut,
  offeredMcpServers,
  type SandboxMcpRunFields,
  unavailableMcpServerLines,
  withPlacesMcpServers,
  withinMcpListingDeadline,
} from "#outer/task/invocation/runtime/sandbox-mcp-run-fields"
import {
  CellEgressRemoteMcp,
  type CellEgressRemoteMcpApi,
} from "#outer/egress/cell-egress-remote-mcp"
import {
  RepositoryAccounts,
  type RepositoryAccountsApi,
  spaceRepositoryAccounts,
} from "#outer/plugins/repository-accounts"
import {
  prepareSandboxRunInput,
  taskCopyRescan,
} from "#outer/task/invocation/runtime/sandbox-run-input"
import { makeMcpCalls } from "#outer/apps/services/mcp-calls"
import {
  type HeldMcpPreparationMap,
  HeldMcpPreparations,
} from "#outer/apps/services/mcp-runtime-preparation"
import { committedNativeTools } from "#outer/task/invocation/runtime/committed-native-tools"
import { runtimeInventoryRevisionFromPluginRuntimeSourceRevision } from "#outer/plugins/source-revision"
import {
  TaskPlaceRuntime,
  type PreparedTaskPlace,
  type SpareTeach,
} from "#outer/place/runtime"
import type { HarnessSessionCommit } from "#outer/task/invocation/scheduler-programs/attempt-admission"
import {
  instructionDeliveryParts,
  INVOCATION_RUNTIME_PROTOCOL_VERSION,
  runnerFinalOutputWithRepeats,
} from "@outer/invocation-runtime-protocol"
import { promptLineParts, promptPart } from "#outer/instruction/prompt-parts"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import { openStartForModel } from "#outer/task/invocation/runtime/model-bound-text"
import { credentialTextMasked } from "#outer/redaction/shared"
import * as Crypto from "@outer/utils/crypto"
const PLACE_TOOL_LISTING_DEADLINE = Duration.minutes(1)
const PLACE_OPEN_AND_LIST_DEADLINE = Duration.minutes(10)
const CALL_PLACE_QUIET_CHECK = Duration.seconds(5)
const CALL_PLACE_QUIET = Duration.seconds(15)
const CALL_PLACE_AWAY = Duration.minutes(16)
const SUMMARY_SHOWN_TRIES = 240
const SUMMARY_SHOWN_EVERY = Duration.millis(500)
const COMPACTING_FIRST_STATEMENT =
  "This conversation is long, so it is being summarized before the reply."
function compactionBeforeTurnEnded(event: unknown) {
  return (
    Predicate.hasProperty(event, "type") &&
    (event.type === "executor.compacted" ||
      event.type === "executor.compaction_failed") &&
    Predicate.hasProperty(event, "beforeTurn") &&
    event.beforeTurn === true
  )
}
const CALL_PLACE_QUIET_STATEMENT =
  "The place its command runs in stopped answering, so this turn waits for it and goes on when the place answers again, for up to 15 minutes."
const PLACE_TOOL_FIRST_TURN_WAIT = Duration.millis(100)
const TOOLS_LISTED_AT_OPEN =
  "Outer listed the tools of a tool server in one of the Task's places as its session opened, so the run starts again with them before any model call."

const ACCOUNT_FILES_WITHHELD =
  "Shared Space: personal account files (.outer/account/, spaces.json, folders.json) are absent."

const thisSpaceLine = (spaceId: string) =>
  `Space id: ${spaceId} (use where tools ask for a Space).`

const decodeOpenedModelStream = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("opened"),
    streamId: Schema.String,
  }),
)
const decodeStartProgramOperations = Schema.decodeUnknownOption(
  Schema.Array(Schema.Literals(["read", "run", "llm"])),
)

const SandboxRunOutputRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
const SandboxRunOutputContentSchema = Schema.Struct({
  status: Schema.Literals(["success", "error", "retry"]),
  result: Schema.NullOr(Schema.String),
  metadata: Schema.optional(AttemptInputSchema),
  newProcessorSessionId: Schema.optional(Schema.String),
  generatedTitle: Schema.optional(Schema.String),
  scratchWorkspaceRoot: Schema.optional(Schema.String),
  reason: Schema.optional(
    Schema.Literals(["external_mount_granted", "context_length_exceeded"]),
  ),
  error: Schema.optional(Schema.String),
  termination: Schema.optional(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("continuation"),
        continuation: RunnerContinuationDirectiveSchema,
      }),
      Schema.Struct({
        kind: Schema.Literal("cancelled"),
        cancellation: RunnerCancellationStopSchema,
      }),
      Schema.Struct({
        kind: Schema.Literal("error"),
        stopReason: RunnerErrorStopReasonSchema,
      }),
    ]),
  ),
})

type ProcessorMessageFile = NonNullable<SandboxRunInput["messageFiles"]>[number]

type HarnessSessionSource = {
  readonly task: TaskView
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly commit: HarnessSessionCommit
  readonly executorClass: ExecutorClass
  readonly place: PreparedTaskPlace
  readonly digest: string
  readonly listedMcp?: SandboxMcpRunFields
}

type PlaceQuietShown = { statement: string | null }

export type HarnessTurnContent = {
  readonly text: string
  readonly textIfUntaken?: string
  readonly textIfHeld?: string
  readonly inputRefs?: ReadonlyArray<string>
  readonly files: ReadonlyArray<ProcessorMessageFile>
  readonly filesIfHeld?: ReadonlyArray<ProcessorMessageFile>
  readonly following?: ReadonlyArray<RunnerFileSource>
  readonly rebuildContext?: RunnerHarnessRebuild
}

export type HarnessTurnRequest = {
  readonly live: LiveAttempt
  readonly deadlineAt: string | null
  readonly cancellationRef: string
  readonly task: TaskView
  readonly prepare: Effect.Effect<HarnessTurnContent, RunnerError>
  readonly unshown: Effect.Effect<void>
  readonly resume: boolean
  readonly compactFirst?: boolean
  readonly program?: RunnerExecutorProgram
  readonly approval?: Effect.Effect<HarnessApproval | undefined> | undefined
  readonly opened: Effect.Effect<void>
  readonly onEvent: (event: RunnerEvent) => Effect.Effect<void, RunnerError>
  readonly onToolProgramHostControl: (
    control: RunnerToolProgramHostControl,
  ) => Effect.Effect<void, RunnerError>
  readonly onTextRepaired?: (characters: number) => Effect.Effect<void>
}

export type PlaceRanOn = {
  readonly environmentDigest: EnvironmentDigest
  readonly placeStart?: PlaceStart
  readonly placeHost?: ComputerIdentityRef
}

export type HarnessSession = {
  readonly modelId: string | undefined
  readonly inputTypes: ReadonlyArray<string>
  readonly digest: string
  readonly place: PreparedTaskPlace
  readonly placeTarget: PlaceTarget | undefined
  readonly ranOn: PlaceRanOn
  readonly instructions: { readonly turn: string }
  readonly processorId: string
  readonly harnessId: string | undefined
  readonly executorClass: ExecutorClass
  readonly diagnostics: ReadonlyArray<SettlementDiagnostic>
  readonly harnessOpen: () => boolean
  readonly openAhead: (
    start: RunnerExecutorOpen["start"],
    teach: SpareTeach,
  ) => Effect.Effect<void, RunnerError>
  readonly turn: (
    request: HarnessTurnRequest,
  ) => Effect.Effect<SandboxRunOutput, RunnerError, HostStopping>
  readonly restartHarness: (attemptId: string) => Effect.Effect<boolean>
  readonly hostRestartedDuringTurn: () => boolean
  readonly signInUnreadableInTurn: () => string | undefined
  readonly budgetRefusedInTurn: () => ModelBudgetRefusal | undefined
  readonly mcpListedLate: () => SandboxMcpRunFields | undefined
  readonly mcpCurrent: Effect.Effect<boolean>
  readonly compact: Effect.Effect<
    RunnerExecutorCompaction | undefined,
    RunnerError
  >
  readonly stopCompacting: Effect.Effect<void>
  readonly compactResumed: (
    rebuildContext: NonNullable<
      NonNullable<RunnerExecutorOpen["start"]>["rebuildContext"]
    >,
  ) => Effect.Effect<RunnerExecutorCompaction | undefined, RunnerError>
  readonly close: Effect.Effect<void>
}

type HarnessSessionsApi = {
  readonly open: (
    source: HarnessSessionSource,
  ) => Effect.Effect<HarnessSession, RunnerError>
  readonly prepareMcp: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly taskId: string
  }) => Effect.Effect<void>
  readonly recordHeldAccounts: Effect.Effect<void, unknown>
  readonly runCommand: (
    input: CommandOfTask,
  ) => Effect.Effect<CommandEnded, Error>
}

export class HarnessSessions extends EffectContext.Service<
  HarnessSessions,
  HarnessSessionsApi
>()("@outer/distro/HarnessSessions") {}

export function runnerErrorFromUnknown(error: unknown): RunnerError {
  if (Schema.is(RunnerErrorSchema)(error)) return error
  return runnerProtocolError({
    code: "runner_failed",
    message: diskIsFull(error)
      ? DISK_FULL_REFUSAL
      : error instanceof Error
        ? error.message
        : Predicate.hasProperty(error, "message") &&
            Predicate.isString(error.message)
          ? error.message
          : String(error),
    fatal: true,
    retryable: false,
    details: { cause: error },
  })
}

function hostRpcRefused(message: string, fatal = false) {
  return runnerProtocolError({
    code: "host_rpc_failed",
    message,
    fatal,
    retryable: false,
  })
}

function requireHostRpcService<A>(input: {
  readonly method: string
  readonly service: string
  readonly option: Option.Option<A>
}): Effect.Effect<A, RunnerError> {
  return Option.match(input.option, {
    onNone: () =>
      Effect.fail(
        hostRpcRefused(
          `Task invocation-runtime RPC "${input.method}" requires ${input.service}.`,
          true,
        ),
      ),
    onSome: Effect.succeed,
  })
}

function stringFromUnknown(value: unknown): string | undefined {
  return Predicate.isString(value) && value.trim() ? value.trim() : undefined
}

function brokeredCallablePayloadWithHostToolCallId(payload: unknown) {
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      RunnerHostCallableInvokePayloadSchema,
    )(payload, { onExcessProperty: "error" }).pipe(Effect.option)
    if (Option.isNone(decoded)) return Option.none()
    const currentToolCallId = stringFromUnknown(decoded.value.toolCallId)
    const toolCallId =
      currentToolCallId ??
      `call_${(yield* (yield* Crypto.Crypto).randomUUIDv4).replaceAll("-", "_")}`
    return Option.some({
      toolCallId,
      payload: { ...decoded.value, toolCallId },
    })
  })
}

function liveAttemptOfCall(input: {
  readonly called: RunnerTurnRef
  readonly running: RunnerTurnRef | undefined
}) {
  return Effect.gen(function* () {
    if (
      input.running === undefined ||
      input.running.attemptId !== input.called.attemptId ||
      input.running.grantId !== input.called.grantId
    )
      return yield* Effect.fail(
        runnerProtocolError({
          code: "invalid_envelope",
          message:
            "This call names a turn its instance is not running, so it does not reach Outer.",
          fatal: true,
          retryable: false,
        }),
      )
    const live = yield* liveAttemptOf(input.called).pipe(
      Effect.mapError(runnerErrorFromUnknown),
    )
    if (Option.isNone(live))
      return yield* Effect.fail(
        runnerProtocolError({
          code: "invalid_envelope",
          message:
            "The Attempt this call names has ended, so its grant no longer reaches Outer.",
          fatal: true,
          retryable: false,
        }),
      )
    return live.value
  })
}

function answerMcpRpc(
  context: DistributionRunnerRpcHandlerContext,
  request: RunnerHostRpcRequest,
  hostOperationContext?: EffectContext.Context<DistributionRunnerHostOperationServices>,
) {
  return Effect.gen(function* () {
    const calls = context.mcpCalls
    if (calls === undefined)
      return yield* Effect.fail(
        new Error("MCP calls require the session's MCP service."),
      )
    if (request.method === "host.mcp.settle") {
      const settled = yield* Schema.decodeUnknownEffect(
        RunnerRpcRequestPayloadSchemaByMethod["host.mcp.settle"],
      )(request.payload, { onExcessProperty: "error" })
      return yield* calls.settle(settled.callId, settled.outcome)
    }
    const call = yield* Schema.decodeUnknownEffect(
      RunnerRpcRequestPayloadSchemaByMethod["host.mcp.call"],
    )(request.payload, { onExcessProperty: "error" })
    const crypto = yield* Crypto.Crypto
    const started = yield* calls.start((place) =>
      Effect.gen(function* () {
        if (call.kind === "tool") {
          const brokered = yield* brokeredCallablePayloadWithHostToolCallId(
            call.invocation,
          )
          const callMcpTool = context.callMcpTool
          const result = yield* invokeSelectedRunnerCallable(
            {
              ...context,
              ...(callMcpTool === undefined
                ? {}
                : {
                    callMcpTool: (mcpCall) => callMcpTool(mcpCall, place),
                  }),
            },
            Option.isSome(brokered) ? brokered.value.payload : call.invocation,
            hostOperationContext,
          )
          return { kind: "tool" as const, result }
        }
        const readMcp = context.readMcp
        const live = context.live
        if (readMcp === undefined || live === undefined)
          return yield* Effect.fail(
            new Error(
              "MCP reads require the asking Attempt and the gateway's MCP service.",
            ),
          )
        const result = yield* readMcp(
          {
            ...call.read,
            spaceSlug: context.space.space.slug,
            attempt: {
              attemptId: live.attempt.attemptId,
              grantId: live.grant.grantId,
            },
          },
          place,
        )
        return { kind: "read" as const, result }
      }).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError((cause) =>
          cause instanceof Error ? cause : new Error(String(cause)),
        ),
      ),
    )
    return started.kind === "done" ? started.value : started
  })
}

function makeSessionHostRpcHandler(input: {
  readonly context: DistributionRunnerRpcHandlerContext
  readonly hostOperationContext?: EffectContext.Context<DistributionRunnerHostOperationServices>
}): (
  request: RunnerHostRpcRequest,
  live: LiveAttempt,
  turn: {
    readonly programInput: RunnerExecutorProgram["input"]
    readonly crashedRun: Effect.Effect<CrashedRunCalls | null, Error>
    readonly llmEgress: DistributionRunnerRpcHandlerContext["llmEgress"]
    readonly stream: RunnerHostRpcStreamEmitter
  },
) => Effect.Effect<
  RunnerRpcResponseResultByMethod[RunnerRpcMethod],
  RunnerError,
  Crypto.Crypto | StreamingHash
> {
  const authorizedCommandLaunches = new Map<string, AuthorizedCommandLaunch>()
  return (request, live, turn) =>
    Effect.gen(function* () {
      const decodedBrokeredPayload =
        request.method === "host.callable.invoke"
          ? yield* brokeredCallablePayloadWithHostToolCallId(
              request.payload,
            ).pipe(Effect.mapError(runnerErrorFromUnknown))
          : Option.none()
      const dispatchRequest = Option.isSome(decodedBrokeredPayload)
        ? { ...request, payload: decodedBrokeredPayload.value.payload }
        : request
      const turnContext: DistributionRunnerRpcHandlerContext = {
        ...input.context,
        live,
        authorizedCommandLaunches,
        programInput: turn.programInput,
        crashedRun: turn.crashedRun,
      }
      const egressContext: DistributionRunnerRpcHandlerContext =
        turn.llmEgress === undefined
          ? turnContext
          : { ...turnContext, llmEgress: turn.llmEgress }
      const placeCall = { handed: false }
      const dispatchContext: DistributionRunnerRpcHandlerContext =
        dispatchRequest.method === "host.place.call"
          ? {
              ...egressContext,
              placeCallHanded: () => {
                placeCall.handed = true
              },
              placeSetupWait: (statement) =>
                turn.stream
                  .emit({
                    kind: "setup_wait",
                    statement,
                  } satisfies RunnerHostPlaceCallEvent)
                  .pipe(Effect.ignore),
            }
          : egressContext
      if (
        dispatchRequest.method === "host.mcp.call" ||
        dispatchRequest.method === "host.mcp.settle"
      )
        return yield* answerMcpRpc(
          dispatchContext,
          dispatchRequest,
          input.hostOperationContext,
        ).pipe(Effect.mapError(runnerErrorFromUnknown))
      if (dispatchRequest.method === "host.llm.admit") {
        if (!input.hostOperationContext)
          return yield* Effect.fail(
            hostRpcRefused("The model authority is unavailable."),
          )
        return yield* handleRunnerLlmRpc(
          dispatchContext,
          dispatchRequest.payload,
        ).pipe(
          Effect.provide(input.hostOperationContext),
          Effect.mapError((refusal) => hostRpcRefused(refusal.message)),
        )
      }
      if (dispatchRequest.method === "host.callable.invoke")
        return yield* invokeSelectedRunnerCallable(
          dispatchContext,
          dispatchRequest.payload,
          input.hostOperationContext,
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.failCause(
              Cause.map(cause, (source) => {
                const error = runnerErrorFromUnknown(source)
                return {
                  ...error,
                  details: { ...error.details, cause: source },
                }
              }),
            ),
          ),
        )
      return yield* Effect.tryPromise({
        try: (signal) =>
          createDistributionRunnerRpcHandler(
            { ...dispatchContext, hostOperationSignal: signal },
            input.hostOperationContext,
          )(dispatchRequest.method, dispatchRequest.payload),
        catch: runnerErrorFromUnknown,
      }).pipe(
        Effect.catch((error) =>
          dispatchRequest.method !== "host.place.call" || placeCall.handed
            ? Effect.fail(error)
            : Option.match(
                placeCallNotHanded(dispatchRequest.payload, error.message),
                {
                  onNone: () => Effect.fail(error),
                  onSome: (answer) => Effect.succeed(answer),
                },
              ),
        ),
      )
    })
}

function sandboxOutputFromRunnerFinal(
  output: RunnerFinalOutput,
): Effect.Effect<SandboxRunOutput, RunnerError> {
  if (output.status === "final") {
    return Effect.gen(function* () {
      const record = runnerFinalOutputWithRepeats(
        yield* Schema.decodeUnknownEffect(SandboxRunOutputRecordSchema)(
          output.output,
        ).pipe(Effect.mapError(runnerErrorFromUnknown)),
      )
      if (
        record.status !== "success" &&
        record.status !== "error" &&
        record.status !== "retry"
      ) {
        return yield* Effect.fail(
          runnerProtocolError({
            code: "runner_failed",
            message: "Runner output must include a sandbox output status.",
            fatal: true,
            retryable: false,
          }),
        )
      }
      const content = yield* Schema.decodeUnknownEffect(
        SandboxRunOutputContentSchema,
        { onExcessProperty: "preserve" },
      )(record).pipe(Effect.mapError(runnerErrorFromUnknown))
      return {
        ...record,
        ...content,
        resourceUsage: output.usage,
        evidenceProposals: output.evidenceProposals,
      }
    })
  }
  if (output.status === "continuation") {
    return Effect.succeed({
      status: "retry",
      result: typeof output.output === "string" ? output.output : null,
      metadata: { reason: output.continuation.reason },
      resourceUsage: output.usage,
      evidenceProposals: output.evidenceProposals,
      termination: { kind: "continuation", continuation: output.continuation },
    })
  }
  if (output.status === "cancelled") {
    return Effect.succeed({
      status: "error",
      result: null,
      error: output.cancellation.reason,
      resourceUsage: output.usage,
      evidenceProposals: output.evidenceProposals,
      termination: { kind: "cancelled", cancellation: output.cancellation },
    })
  }
  return Effect.succeed({
    status: "error",
    result: null,
    error: output.error.message,
    resourceUsage: output.usage,
    evidenceProposals: output.evidenceProposals,
    termination: { kind: "error", stopReason: output.stopReason },
  })
}

function modelEgressResourceCounts(
  calls: ReadonlyArray<
    Pick<
      ModelEgressSettlement["calls"][number],
      "operation" | "semanticRequestId" | "attempts"
    >
  >,
) {
  return {
    modelTurns: new Set(calls.map((call) => call.semanticRequestId)).size,
    modelProviderAttempts: calls.reduce(
      (total, call) => total + call.attempts,
      0,
    ),
  }
}

function usageWithModelEgress(input: {
  readonly usage: NonNullable<SandboxRunOutput["resourceUsage"]>
  readonly settlement: ModelEgressSettlement
}) {
  const totals = input.settlement.calls
    .flatMap((call) => (call.usage ? [call.usage] : []))
    .reduce(
      (total, current) => ({
        inputTokens: total.inputTokens + current.inputTokens,
        outputTokens: total.outputTokens + current.outputTokens,
        totalTokens: total.totalTokens + current.totalTokens,
      }),
      { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    )
  return {
    ...input.usage,
    ...modelEgressResourceCounts(input.settlement.calls),
    modelTokens: totals.totalTokens,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
  }
}

function connectionPersonOf(task: Pick<TaskView, "identity">) {
  return Effect.gen(function* () {
    const credentials = yield* Effect.serviceOption(ProviderCredentialCatalog)
    if (Option.isNone(credentials)) return task.identity.personId
    return yield* credentials.value
      .connectionPerson({
        spaceId: task.identity.spaceId,
        actingPersonId: task.identity.personId,
      })
      .pipe(Effect.mapError(runnerErrorFromUnknown))
  })
}

const NO_USAGE: NonNullable<SandboxRunOutput["resourceUsage"]> = {
  modelTurns: 0,
  modelProviderAttempts: 0,
  modelTokens: 0,
  inputTokens: 0,
  outputTokens: 0,
  toolCalls: 0,
  wallClockMs: 0,
}

type HarnessSessionServices = {
  readonly heldAccounts: Effect.Success<typeof makeHeldAccounts>
  readonly hostRpcContext: EffectContext.Context<
    Crypto.Crypto | RunnerSpaceProjectionServices
  >
  readonly pluginArtifactHost: typeof PluginArtifactHost.Service
  readonly pluginArtifactHostCallHandler: PluginArtifactScopedHostCallHandler
  readonly hostOperationContext: EffectContext.Context<DistributionRunnerHostOperationServices>
  readonly mcpCallServices: EffectContext.Context<McpToolCallServices>
  readonly remoteMcp: Option.Option<CellEgressRemoteMcpApi>
  readonly repositoryAccounts: Option.Option<RepositoryAccountsApi>
  readonly liveRelayFailures: Map<string, string>
}

function runnerCallableInvocationLayer() {
  return RunnerCallableInvocationService.layer()
}

type HarnessSessionTask = Omit<TaskView, "goal" | "goalContent" | "content">

function sessionTaskOf(view: TaskView): HarnessSessionTask {
  const {
    goal: _goal,
    goalContent: _goalContent,
    content: _content,
    ...task
  } = view
  return task
}

function openHarnessSession(
  source: HarnessSessionSource,
  services: HarnessSessionServices,
  sessionScope: Scope.Closeable,
) {
  return openHeldHarnessSession(
    { ...source, task: sessionTaskOf(source.task) },
    services,
    sessionScope,
  )
}

function openHeldHarnessSession(
  source: Omit<HarnessSessionSource, "task"> & {
    readonly task: HarnessSessionTask
  },
  services: HarnessSessionServices,
  sessionScope: Scope.Closeable,
) {
  return Effect.gen(function* () {
    const task = source.task
    const commit = source.commit
    const place = source.place
    const hostRpcContext = services.hostRpcContext
    const hostCrypto = yield* Crypto.Crypto
    const path = yield* Path.Path.pipe(Effect.provide(BunPath.layer))
    const streamingHash = yield* StreamingHash
    const database = yield* SqliteGatewayDatabase
    const lifecycle = yield* RunnerLifecycleService
    const placeRuntime = yield* TaskPlaceRuntime
    const hostEffects = {
      hostCrypto,
      callableInvocation: yield* RunnerCallableInvocationService,
    }
    const runtimePackLocator = yield* capturePluginRuntimePackLocator
    const serviceOperationBinding = yield* captureRunnerServiceOperationBinding
    const runtimeContextMap = yield* AttemptSpaceRuntimeContextMap
    const taskQueries = yield* TaskQueryService
    const runtimeTenancy = yield* taskRuntimeTenancy({
      task,
      ownerPrincipal: source.ownerPrincipal,
    }).pipe(Effect.mapError(runnerErrorFromUnknown))
    const runtimePersonId = runtimeTenancy.request.personId
    const ownerPrincipal =
      runtimeTenancy.memberOf ?? personRef(task.identity.personId)
    const runtimeContext = yield* runtimeContextMap
      .resolve({
        personId: runtimePersonId,
        spaceId: task.identity.spaceId,
      })
      .pipe(
        Effect.flatMap((resolved) =>
          runtimeTenancy.memberOf
            ? assertTaskRuntimeSpace({ task, runtimeContext: resolved })
            : Effect.succeed(resolved),
        ),
      )
    const plan = runtimeContext.plan
    const start = commit.start
    const startInput = yield* Schema.decodeUnknownEffect(AttemptInputSchema)(
      start.input,
    ).pipe(Effect.mapError(runnerErrorFromUnknown))
    const committedPublishedCallables = yield* Schema.decodeUnknownEffect(
      Schema.Array(PublishedCallableSchema),
      { onExcessProperty: "error" },
    )(valueFromAttemptInput(startInput, "publishedCallables") ?? []).pipe(
      Effect.mapError(runnerErrorFromUnknown),
    )
    const committedPayload = yield* Schema.decodeUnknownEffect(
      Schema.UndefinedOr(AttemptInputSchema),
    )(startInput.payload).pipe(Effect.mapError(runnerErrorFromUnknown))
    const requestedToolMode = attemptToolMode({
      place: place.profile.place ?? null,
      tools: task.tools,
      committed: yield* Schema.decodeUnknownEffect(
        Schema.UndefinedOr(
          Schema.Literals(["default", "none", "callables_only"]),
        ),
      )(committedPayload?.toolMode).pipe(
        Effect.mapError(runnerErrorFromUnknown),
      ),
    })
    const committed = commit.processorExecution
    const selection = committed?.decision.selection
    const processorId = start.provider.providerId
    const protocolCapabilities = runtimeContext.processors.find(
      (candidate) => candidate.processorId === processorId,
    )?.protocolCapabilities
    if (committed?.harnessCodeMode === true)
      return yield* Effect.fail(
        runnerErrorFromUnknown(
          new Error(
            "This Attempt used the harness's retired execution mode. Review its completed work before starting another Attempt.",
          ),
        ),
      )
    const nativeTools =
      committed === null
        ? []
        : committedNativeTools({
            roster: committed.callableRoster,
            processorId,
            toolMode: requestedToolMode,
          })
    const toolMode = requestedToolMode
    const harnessConfinement = harnessConfinementForAdmittedClass(
      source.executorClass,
    )
    const resolvedProcessor = yield* resolveCommittedProcessorExecution({
      plan,
      processorId,
      harnessConfinement,
    }).pipe(
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
      Effect.mapError(runnerErrorFromUnknown),
    )
    const processorExecution = yield* freezeNativeHarnessHostInputs({
      plan,
      space: runtimeContext.space,
      processorExecution: resolvedProcessor,
      processor: runtimeContext.processors.find(
        (candidate) => candidate.processorId === processorId,
      ),
      nativeTools,
    }).pipe(Effect.mapError(runnerErrorFromUnknown))
    const thinksOnManagerComputer = isManagerComputerRunnerProfile(
      place.profile,
    )
    const providerBinding = thinksOnManagerComputer
      ? undefined
      : resolveWorkspaceProvider({
          pluginRuntimeSources: runtimeContext.pluginRuntimeSources,
          owner: place.binding.workspaceIsolationOwner,
          placeProviderId: place.binding.providerId,
        })
    if (providerBinding?.kind === "unavailable")
      return yield* Effect.fail(
        runnerErrorFromUnknown(
          new Error(
            `No workspace provider is available for @space ${runtimeContext.space.space.slug}.`,
          ),
        ),
      )
    const placeProvider = providerBinding?.provider
    const mcpService = yield* Effect.serviceOption(McpService)
    const taskPlaces = yield* Effect.serviceOption(TaskPlaces)
    if (Option.isSome(taskPlaces))
      yield* taskPlaces.value.holdServices(
        task.taskId,
        yield* Effect.context<PlaceCopyServices>(),
      )
    const boundPlace = place.defaultPlace?.name ?? place.selection.placeId
    const onThisComputer = (place.defaultPlace?.computer ?? null) === null
    const defaultPlaceAt =
      Option.isSome(taskPlaces) && onThisComputer
        ? taskPlaces.value.ownPlace(boundPlace)
        : boundPlace
    const defaultPlaceName = Option.isSome(taskPlaces)
      ? yield* taskPlaces.value.giveName(task.taskId, defaultPlaceAt)
      : boundPlace
    const localWarmup =
      thinksOnManagerComputer &&
      place.defaultPlace !== null &&
      place.defaultPlace.computer === null &&
      Option.isSome(taskPlaces)
        ? yield* taskPlaces.value
            .warm({
              existingMachineOnly: true,
              taskId: task.taskId,
              placeId: defaultPlaceAt,
              services: yield* Effect.context<PlaceCopyServices>(),
            })
            .pipe(Effect.forkDetach)
        : undefined
    const mcpPlace = thinksOnManagerComputer
      ? Option.isNone(taskPlaces)
        ? null
        : yield* taskPlaces.value.declarationOf(task.taskId, defaultPlaceAt)
      : place.profile.place
    const defaultPlaceOff = Option.isSome(taskPlaces)
      ? yield* taskPlaces.value.toolServersOffIn(task.taskId, defaultPlaceAt)
      : []
    const defaultPlaceWeb = Option.isSome(taskPlaces)
      ? yield* taskPlaces.value.webAccessIn(task.taskId, defaultPlaceAt)
      : undefined
    const placeMcpOn = (target: string) =>
      placeMcpHostFor({
        personId: runtimePersonId,
        target,
        services: services.mcpCallServices,
        runnerPlace: thinksOnManagerComputer
          ? undefined
          : place.selection.placeId,
        runtimePacks: {
          target: place.profile.place?.target,
          supplyBoundary: runtimePackSupplyBoundaryForProfile(place.profile),
          locate: runtimePackLocator,
          session: sessionScope,
        },
      })
    const placeMcp = placeMcpOn(mcpPlace?.target ?? "")
    const placeCopyServices = yield* Effect.context<PlaceCopyServices>()
    yield* takeUpCarriedTaskCopies(task.taskId).pipe(
      Effect.provide(placeCopyServices),
    )
    const placesHere = yield* Effect.serviceOption(TaskPlaces)
    if (Option.isSome(placesHere))
      yield* placesHere.value.takeBackHosted(task.taskId, placeCopyServices)
    const scriptOpensItsPlaces = task.executor?.kind === "program"
    const listInPlace = (
      placeId: string,
      execution: SandboxMcpServerExecution,
      opens = false,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(taskPlaces)) return undefined
        const found = placeToolSpecOf({
          server: { serverId: execution.serverId },
          name: "tools/list",
          executions: [execution],
          learned: [],
        })
        if (found.kind === "refused") return undefined
        return yield* taskPlaces.value.listTools({
          taskId: task.taskId,
          placeId,
          serverName: execution.serverName,
          server:
            found.kind === "plugin"
              ? { kind: "plugin", server: found.server }
              : { kind: "spec", spec: found.spec },
          pluginPack: (pack, use) =>
            placeMcp.placePack({
              use,
              serverId: execution.serverId,
              spaceId: task.identity.spaceId,
              taskId: task.taskId,
              packId: pack.packId,
              entrypoint: pack.entrypoint,
            }),
          services: placeCopyServices,
          ...(opens ? {} : { openOnly: true as const }),
        })
      })
    const listingKeyOf = (
      execution: SandboxMcpServerExecution,
      declaration: ListedPlace,
    ) =>
      listingKey({
        server: [
          execution.serverId,
          "command" in execution
            ? [execution.command]
            : [execution.entryPath, execution.packageRootHostPath],
          execution.arguments,
        ],
        place: declaration,
      })
    const notOpen = (cause: unknown) =>
      cause instanceof PlaceFailure &&
      cause.message === PLACE_NOT_OPEN_FOR_LISTING
    const transientListingFailure = (cause: unknown) =>
      Cause.isTimeoutError(cause) ||
      (cause instanceof PlaceFailure &&
        (cause.code === "unreachable" || cause.code === "interrupted"))
    const syncCachedPeerTools = (input: {
      readonly placeId: string
      readonly declaration: ListedPlace
      readonly executions: ReadonlyArray<SandboxMcpServerExecution>
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(taskPlaces)) return false
        const unknownIds = input.executions.flatMap((execution) =>
          execution.toolsUnknown === true ? [execution.serverId] : [],
        )
        if (unknownIds.length === 0) return false
        const keys = yield* placeMcp
          .learnedKeys({
            spaceId: task.identity.spaceId,
            serverIds: unknownIds,
          })
          .pipe(Effect.orElseSucceed(() => []))
        if (keys.length === 0) return false
        const cached = yield* taskPlaces.value.cachedTools({
          taskId: task.taskId,
          placeId: input.placeId,
          target: input.declaration.target,
          serverKeys: keys.map((entry) => entry.serverKey),
        })
        if (cached.length === 0) return false
        const serverIdByKey = new Map(
          keys.map((entry) => [entry.serverKey, entry.serverId] as const),
        )
        const host = placeMcpOn(input.declaration.target)
        const kept = yield* Effect.forEach(
          cached,
          (entry) => {
            const serverId = serverIdByKey.get(entry.serverKey)
            if (serverId === undefined) return Effect.succeed(false)
            return host
              .keep({
                spaceId: task.identity.spaceId,
                serverId,
                tools: entry.tools,
              })
              .pipe(
                Effect.map((result) => result.kept),
                Effect.orElseSucceed(() => false),
              )
          },
          { concurrency: "unbounded" },
        )
        return kept.some(Boolean)
      })
    const listAndKeep = (input: {
      readonly placeId: string
      readonly declaration: ListedPlace
      readonly execution: SandboxMcpServerExecution
      readonly opens?: boolean
    }) => {
      const key = listingKeyOf(input.execution, input.declaration)
      if (!beginListing(key)) return Effect.succeed(false)
      return listInPlace(input.placeId, input.execution, input.opens).pipe(
        Effect.flatMap((tools) =>
          tools === undefined
            ? Effect.succeed(false)
            : placeMcpOn(input.declaration.target)
                .keep({
                  spaceId: task.identity.spaceId,
                  serverId: input.execution.serverId,
                  tools,
                })
                .pipe(Effect.map((kept) => kept.kept)),
        ),
        Effect.timeout(
          input.opens === true
            ? PLACE_OPEN_AND_LIST_DEADLINE
            : PLACE_TOOL_LISTING_DEADLINE,
        ),
        Effect.tapError((cause) =>
          notOpen(cause)
            ? Effect.void
            : transientListingFailure(cause)
              ? Effect.logWarning(
                  "A tool server's tools could not be listed because the place was busy or unreachable, so a later run will try again.",
                  {
                    serverId: input.execution.serverId,
                    placeId: input.placeId,
                    reason: String(cause),
                  },
                )
              : Effect.sync(() => noteListingFailure(key, String(cause))).pipe(
                  Effect.andThen(
                    Effect.logWarning(
                      "A tool server's tools could not be listed in a place open for a Task's work, so they are not listed there again until the server, its plugin or the place changes.",
                      {
                        serverId: input.execution.serverId,
                        placeId: input.placeId,
                        reason: String(cause),
                      },
                    ),
                  ),
                ),
        ),
        Effect.orElseSucceed(() => false),
        Effect.ensuring(Effect.sync(() => endListing(key))),
      )
    }
    const unlisted = (
      executions: ReadonlyArray<SandboxMcpServerExecution>,
      declaration: ListedPlace,
    ) =>
      executions.filter(
        (execution) =>
          listingFailure(listingKeyOf(execution, declaration)) === undefined,
      )
    const defaultOpenForWork = Option.isNone(taskPlaces)
      ? Effect.succeed(false)
      : taskPlaces.value.openForWork(task.taskId, defaultPlaceAt)
    const scriptNames = new Set(
      scriptOpensItsPlaces
        ? (task.place?.list ?? []).map((entry) => entry.placeId)
        : [],
    )
    const learnInPlaces = (
      executions: ReadonlyArray<SandboxMcpServerExecution>,
      open: boolean,
      elsewhere: ReadonlyArray<{
        readonly placeId: string
        readonly named: boolean
        readonly declaration: ListedPlace
        readonly unknown: ReadonlyArray<SandboxMcpServerExecution>
        readonly keptFromPeer: boolean
      }>,
      defaultKeptFromPeer: boolean,
    ) => {
      const keptFromPeer =
        defaultKeptFromPeer ||
        elsewhere.some((listedPlace) => listedPlace.keptFromPeer)
      const listings = [
        ...(Option.isNone(taskPlaces) ||
        mcpPlace === null ||
        mcpPlace === undefined ||
        !open
          ? []
          : unlisted(executions, mcpPlace).map((execution) =>
              listAndKeep({
                placeId: defaultPlaceAt,
                declaration: mcpPlace,
                execution,
                opens: scriptOpensItsPlaces,
              }),
            )),
        ...elsewhere.flatMap((listedPlace) =>
          listedPlace.named
            ? unlisted(listedPlace.unknown, listedPlace.declaration).map(
                (execution) =>
                  listAndKeep({
                    placeId: listedPlace.placeId,
                    declaration: listedPlace.declaration,
                    execution,
                    opens: true,
                  }),
              )
            : [],
        ),
      ]
      if (listings.length === 0)
        return keptFromPeer
          ? Effect.succeed(true).pipe(Effect.forkDetach)
          : Effect.succeed(undefined)
      return Effect.all(listings, { concurrency: "unbounded" }).pipe(
        Effect.map((kept) => keptFromPeer || kept.some(Boolean)),
        Effect.forkDetach,
      )
    }
    const lookIn = (
      placeId: string,
      executions: ReadonlyArray<SandboxMcpServerExecution>,
    ) =>
      Effect.forEach(
        executions,
        (execution) =>
          listInPlace(placeId, execution).pipe(
            Effect.timeout(PLACE_TOOL_LISTING_DEADLINE),
            Effect.tapError((cause) =>
              notOpen(cause)
                ? Effect.void
                : Effect.logWarning(
                    "A screen's look server could not start in a place open for the Task's work.",
                    {
                      serverId: execution.serverId,
                      placeId,
                      reason: String(cause),
                    },
                  ),
            ),
            Effect.ignore,
          ),
        { concurrency: "unbounded", discard: true },
      )
    const looks = (executions: ReadonlyArray<SandboxMcpServerExecution>) =>
      executions.filter(
        (execution) =>
          execution.listTools === true && execution.toolsUnknown !== true,
      )
    const lookInDefaultPlace = (
      executions: ReadonlyArray<SandboxMcpServerExecution>,
      open: boolean,
    ) =>
      Option.isNone(taskPlaces) || !open || executions.length === 0
        ? Effect.void
        : lookIn(defaultPlaceAt, executions).pipe(
            Effect.forkDetach,
            Effect.asVoid,
          )
    const liveCall = processorExecution.liveCall === true
    const mcpRevisions = yield* Effect.serviceOption(
      OuterMcpRunPreflightService,
    )
    const mcpRevision = Option.isNone(mcpRevisions)
      ? Effect.succeed(0)
      : mcpRevisions.value.revision(runtimePersonId)
    const placeHosted = Option.getOrUndefined(
      Schema.decodeUnknownOption(PlaceHostedToolsSchema)(
        protocolCapabilities?.placeHosted,
      ),
    )
    const placeToolServer = Option.getOrUndefined(
      Schema.decodeUnknownOption(PlaceToolServerSpecSchema)(
        protocolCapabilities?.placeToolServer,
      ),
    )
    const hostedAsked: HostedToolsAsked | undefined =
      placeHosted === undefined
        ? undefined
        : {
            tools: placeHosted,
            revision: String(
              commit.effectiveSkillManifest.runtimeInventoryRevision,
            ),
            ...(placeToolServer === undefined
              ? {}
              : { toolServer: placeToolServer }),
          }
    if (Option.isSome(taskPlaces))
      yield* taskPlaces.value.noteHostedTools(task.taskId, hostedAsked)
    const describedMachinePlaces = Option.isNone(taskPlaces)
      ? Effect.succeed([])
      : taskPlaces.value
          .describe(task.taskId, {
            machinesOnly: true,
            ...(hostedAsked === undefined ? {} : { hosted: hostedAsked }),
          })
          .pipe(Effect.orElseSucceed(() => []))
    const hostingOf = (
      described: Effect.Success<typeof describedMachinePlaces>,
    ) =>
      described.flatMap((listedPlace) =>
        listedPlace.app === undefined &&
        listedPlace.notHosting === undefined &&
        (listedPlace.refusal === null || listedPlace.state === "unreachable")
          ? [listedPlace.placeId]
          : [],
      )
    const placesKeyOf = (
      described: Effect.Success<typeof describedMachinePlaces>,
    ) =>
      Option.isNone(taskPlaces)
        ? Effect.succeed("")
        : Effect.forEach(
            described.filter((listedPlace) => listedPlace.app === undefined),
            (listedPlace) =>
              taskPlaces.value
                .toolServersOffIn(task.taskId, listedPlace.placeId)
                .pipe(
                  Effect.map((off) => [
                    listedPlace.placeId,
                    listedPlace.refusal === null,
                    off,
                  ]),
                ),
          ).pipe(
            Effect.map((described) => JSON.stringify(described)),
            Effect.orElseSucceed(() => ""),
          )
    const listWhenOpened = (placeId: string) =>
      Effect.gen(function* () {
        if (Option.isNone(taskPlaces)) return
        const declaration = yield* taskPlaces.value.declarationOf(
          task.taskId,
          placeId,
        )
        if (declaration === null) return
        const servers = yield* placeMcp.servers({
          spaceSlug: runtimeContext.space.space.slug,
          spaceId: task.identity.spaceId,
          taskId: task.taskId,
          serving: "place",
          off: yield* taskPlaces.value.toolServersOffIn(task.taskId, placeId),
          webAccess: yield* taskPlaces.value.webAccessIn(task.taskId, placeId),
          place: declaration,
        })
        yield* Effect.all(
          [
            lookIn(placeId, looks(servers.executions)),
            Effect.forEach(
              unlisted(
                servers.executions.filter(
                  (execution) => execution.toolsUnknown === true,
                ),
                declaration,
              ),
              (execution) => listAndKeep({ placeId, declaration, execution }),
              { concurrency: "unbounded", discard: true },
            ),
          ],
          { concurrency: "unbounded", discard: true },
        )
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "A place opened for a Task's work, but its tool servers could not be read there, so none were listed.",
            { taskId: task.taskId, placeId, error },
          ),
        ),
      )
    if (Option.isSome(taskPlaces))
      yield* taskPlaces.value
        .whenOpenedForWork(task.taskId, listWhenOpened)
        .pipe(Scope.provide(sessionScope))
    const readElsewherePlace = (
      listedPlace: Effect.Success<typeof describedMachinePlaces>[number],
    ) =>
      withinMcpListingDeadline(
        Effect.gen(function* () {
          if (Option.isNone(taskPlaces)) return null
          const declaration = yield* taskPlaces.value.declarationOf(
            task.taskId,
            listedPlace.placeId,
          )
          if (declaration === null) return null
          const off = yield* taskPlaces.value.toolServersOffIn(
            task.taskId,
            listedPlace.placeId,
          )
          const readServers = () =>
            placeMcp.servers({
              spaceSlug: runtimeContext.space.space.slug,
              spaceId: task.identity.spaceId,
              taskId: task.taskId,
              serving: "place",
              off,
              webAccess: listedPlace.webAccess,
              place: declaration,
            })
          let servers = yield* readServers()
          const keptFromPeer = yield* syncCachedPeerTools({
            placeId: listedPlace.placeId,
            declaration,
            executions: servers.executions,
          })
          if (keptFromPeer) servers = yield* readServers()
          return {
            ready: true as const,
            place: {
              placeId: listedPlace.placeId,
              target: declaration.target,
              servers: {
                ...servers,
                executions: servers.executions.filter(
                  (execution) => execution.toolsUnknown !== true,
                ),
              },
              named: scriptNames.has(listedPlace.bareId),
              declaration,
              unknown: servers.executions.filter(
                (execution) => execution.toolsUnknown === true,
              ),
              keptFromPeer,
            },
          }
        }),
        () =>
          Effect.logWarning(
            "Another place's tool servers were not ready in time, so its tools are not offered in this session.",
            { taskId: task.taskId, placeId: listedPlace.placeId },
          ).pipe(
            Effect.as({
              ready: false as const,
              placeId: listedPlace.placeId,
            }),
          ),
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "A place's tool servers could not be read, so its tools are not offered in this session.",
            { taskId: task.taskId, placeId: listedPlace.placeId, error },
          ).pipe(
            Effect.as({
              ready: false as const,
              placeId: listedPlace.placeId,
            }),
          ),
        ),
      )
    const readGatewayScope = thinksOnManagerComputer
      ? withinMcpListingDeadline(
          placeMcp
            .servers({
              spaceSlug: runtimeContext.space.space.slug,
              spaceId: task.identity.spaceId,
              taskId: task.taskId,
              serving: "gateway",
              place: {
                target: hostPlaceTarget(),
                cannot: [],
                folders: { supports: ["on_disk"], starting: "on_disk" },
                displayName: "this Gateway",
              },
            })
            .pipe(Effect.map((servers) => ({ ready: true as const, servers }))),
          () =>
            Effect.logWarning(
              "The Space's Gateway tool servers were not ready in time, so their tools are not offered in this session.",
              { taskId: task.taskId },
            ).pipe(
              Effect.as({
                ready: false as const,
                reason: `it was not ready on this Gateway within ${Duration.toSeconds(mcpCapabilitiesDeadline())} seconds.`,
              }),
            ),
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "The Space's Gateway tool servers could not be read, so their tools are not offered in this session.",
              { taskId: task.taskId, error },
            ).pipe(
              Effect.as({
                ready: false as const,
                reason: "it could not be prepared on this Gateway.",
              }),
            ),
          ),
        )
      : Effect.succeed({ ready: true as const, servers: undefined })
    const readDefaultPlace = () =>
      placeMcp.servers({
        spaceSlug: runtimeContext.space.space.slug,
        spaceId: task.identity.spaceId,
        taskId: task.taskId,
        serving: thinksOnManagerComputer ? "place" : undefined,
        off: defaultPlaceOff,
        webAccess: defaultPlaceWeb,
        place: mcpPlace ?? undefined,
      })
    const readDefaultScope = withinMcpListingDeadline(
      Effect.gen(function* () {
        const initial = yield* readDefaultPlace()
        const keptFromPeer =
          thinksOnManagerComputer && mcpPlace !== null && mcpPlace !== undefined
            ? yield* syncCachedPeerTools({
                placeId: defaultPlaceAt,
                declaration: mcpPlace,
                executions: initial.executions,
              })
            : false
        const servers = keptFromPeer ? yield* readDefaultPlace() : initial
        return { ready: true as const, servers, keptFromPeer }
      }),
      () =>
        Effect.logWarning(
          "The Space's MCP servers for this place were not ready in time, so this Attempt starts without this place's MCP tools.",
          { taskId: task.taskId, placeId: defaultPlaceName },
        ).pipe(
          Effect.as({
            ready: false as const,
            reason: `it was not ready in ${defaultPlaceName} within ${Duration.toSeconds(mcpCapabilitiesDeadline())} seconds.`,
          }),
        ),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          "The Space's MCP servers for this place could not be prepared, so this Attempt starts without this place's MCP tools.",
          { taskId: task.taskId, placeId: defaultPlaceName, error },
        ).pipe(
          Effect.as({
            ready: false as const,
            reason: `it could not be prepared in ${defaultPlaceName}.`,
          }),
        ),
      ),
    )
    const offersMcp = Option.isSome(mcpService) && !liveCall
    const offerMcp = (
      listed: SandboxMcpRunFields | undefined,
      described: typeof describedMachinePlaces = describedMachinePlaces,
      options?: { readonly probeOnly?: boolean },
    ) => {
      const mcpPreparations: HeldMcpPreparationMap = new Map()
      const probeOnly = options?.probeOnly === true
      return Effect.gen(function* () {
        const listedMcp: TaskMcpRunFields | undefined =
          Option.isNone(mcpService) || liveCall
            ? undefined
            : listed !== undefined
              ? { ready: true, fields: listed }
              : yield* taskMcpRunFields({
                  mcp: mcpService.value,
                  personId: runtimePersonId,
                  spaceSlug: runtimeContext.space.space.slug,
                  runId: commit.sessionKey,
                  taskId: task.taskId,
                }).pipe(Effect.withSpan("task.invocation.session.mcp"))
        const offeredMcp =
          listedMcp?.ready === true ? listedMcp.fields : undefined
        const placeMcpServers =
          offeredMcp === undefined
            ? undefined
            : yield* Effect.gen(function* () {
                const [gatewayOutcome, defaultOutcome, elsewhereOutcomes] =
                  yield* Effect.all(
                    [
                      readGatewayScope,
                      readDefaultScope,
                      described.pipe(
                        Effect.flatMap((places) =>
                          Option.isNone(taskPlaces)
                            ? Effect.succeed([])
                            : Effect.forEach(
                                places.filter(
                                  (listedPlace) =>
                                    listedPlace.app === undefined &&
                                    listedPlace.refusal === null &&
                                    !listedPlace.inUse &&
                                    listedPlace.placeId !== defaultPlaceName,
                                ),
                                readElsewherePlace,
                                { concurrency: "unbounded" },
                              ),
                        ),
                      ),
                    ],
                    { concurrency: "unbounded" },
                  )
                const elsewhere = elsewhereOutcomes.flatMap((outcome) =>
                  outcome !== null && outcome.ready ? [outcome.place] : [],
                )
                const elsewhereIncomplete = elsewhereOutcomes.some(
                  (outcome) => outcome !== null && !outcome.ready,
                )
                const onTheGateway = gatewayOutcome.ready
                  ? gatewayOutcome.servers
                  : undefined
                const offeredElsewhere = new Set(
                  elsewhere.flatMap((listedPlace) =>
                    listedPlace.servers.executions.map(
                      (execution) => execution.serverId,
                    ),
                  ),
                )
                const remoteIds = new Set(
                  (offeredMcp.remoteServers ?? []).map(
                    (server) => server.serverId,
                  ),
                )
                const appIds = new Set(
                  (offeredMcp.publishedCallables ?? []).flatMap((callable) =>
                    callable.provenance.publisher.kind === "dynamic_source" &&
                    callable.provenance.publisher.sourceKind ===
                      "app_socket_provider"
                      ? [callable.provenance.publisher.sourceId]
                      : [],
                  ),
                )
                const allOffered = offeredMcpServers(offeredMcp)
                if (!defaultOutcome.ready) {
                  const gatewayIds = new Set(
                    thinksOnManagerComputer
                      ? (onTheGateway?.executions ?? []).map(
                          (execution) => execution.serverId,
                        )
                      : [],
                  )
                  const defaultUnavailable = allOffered
                    .filter(
                      (server) =>
                        !remoteIds.has(server.serverId) &&
                        !appIds.has(server.serverId) &&
                        !gatewayIds.has(server.serverId),
                    )
                    .map((server) => ({
                      ...server,
                      reason: defaultOutcome.reason,
                    }))
                  return {
                    mcp: withPlacesMcpServers(offeredMcp, {
                      places: [
                        {
                          placeId: defaultPlaceName,
                          target: mcpPlace?.target ?? "",
                          servers: {
                            executions: [],
                            unavailable: defaultUnavailable,
                            learned: [],
                          },
                        },
                        ...elsewhere,
                      ],
                      local: thinksOnManagerComputer ? onTheGateway : undefined,
                      gatewayServerIds: gatewayIds,
                    }),
                    unavailable: defaultUnavailable.filter(
                      (server) => !offeredElsewhere.has(server.serverId),
                    ),
                    noScreen: undefined,
                    listing: probeOnly
                      ? undefined
                      : yield* learnInPlaces([], false, elsewhere, false),
                    incomplete: true,
                  }
                }
                const servers =
                  !defaultOutcome.keptFromPeer &&
                  elsewhere.some((listedPlace) => listedPlace.keptFromPeer)
                    ? yield* withinMcpListingDeadline(readDefaultPlace(), () =>
                        Effect.succeed(defaultOutcome.servers),
                      ).pipe(Effect.orElseSucceed(() => defaultOutcome.servers))
                    : defaultOutcome.servers
                const unknown = thinksOnManagerComputer
                  ? servers.executions.filter(
                      (execution) => execution.toolsUnknown === true,
                    )
                  : []
                const open =
                  unknown.length === 0 &&
                  !servers.executions.some(
                    (execution) => execution.listTools === true,
                  )
                    ? false
                    : yield* defaultOpenForWork
                const failedBefore = (execution: SandboxMcpServerExecution) =>
                  mcpPlace === null || mcpPlace === undefined
                    ? undefined
                    : listingFailure(listingKeyOf(execution, mcpPlace))
                if (!probeOnly)
                  yield* lookInDefaultPlace(
                    thinksOnManagerComputer ? looks(servers.executions) : [],
                    open,
                  )
                const listedNow = new Set(
                  unknown.map((execution) => execution.serverId),
                )
                const known = {
                  ...servers,
                  learned: servers.learned.map((entry) =>
                    listedNow.has(entry.serverId)
                      ? { ...entry, tools: [] }
                      : entry,
                  ),
                }
                const gatewayUnavailable =
                  thinksOnManagerComputer && !gatewayOutcome.ready
                    ? (() => {
                        const placeKnownIds = new Set([
                          ...servers.executions.map(
                            (execution) => execution.serverId,
                          ),
                          ...servers.unavailable.map(
                            (server) => server.serverId,
                          ),
                          ...offeredElsewhere,
                        ])
                        return allOffered
                          .filter(
                            (server) =>
                              !remoteIds.has(server.serverId) &&
                              !appIds.has(server.serverId) &&
                              !placeKnownIds.has(server.serverId),
                          )
                          .map((server) => ({
                            ...server,
                            reason: gatewayOutcome.reason,
                          }))
                      })()
                    : []
                return {
                  mcp: withPlacesMcpServers(offeredMcp, {
                    places: [
                      {
                        placeId: defaultPlaceName,
                        target: mcpPlace?.target ?? "",
                        servers: known,
                      },
                      ...elsewhere,
                      ...(gatewayUnavailable.length > 0
                        ? [
                            {
                              placeId: "this Gateway",
                              target: hostPlaceTarget(),
                              servers: {
                                executions: [],
                                unavailable: gatewayUnavailable,
                                learned: [],
                              },
                            },
                          ]
                        : []),
                    ],
                    local: thinksOnManagerComputer ? onTheGateway : known,
                    gatewayServerIds: new Set(
                      thinksOnManagerComputer
                        ? (onTheGateway?.executions ?? []).map(
                            (execution) => execution.serverId,
                          )
                        : servers.gatewayServerIds,
                    ),
                  }),
                  unavailable: [
                    ...servers.unavailable.filter(
                      (server) => !offeredElsewhere.has(server.serverId),
                    ),
                    ...gatewayUnavailable,
                    ...unknown.map((execution) => ({
                      serverId: execution.serverId,
                      serverName: execution.serverName,
                      reason: listingReason({
                        place: defaultPlaceName,
                        open,
                        failed: failedBefore(execution),
                      }),
                    })),
                  ],
                  noScreen: servers.noScreen,
                  listing: probeOnly
                    ? undefined
                    : yield* learnInPlaces(
                        unknown,
                        open || scriptOpensItsPlaces,
                        elsewhere,
                        defaultOutcome.keptFromPeer,
                      ),
                  incomplete: !gatewayOutcome.ready || elsewhereIncomplete,
                }
              })
        const leftOut =
          listedMcp?.ready === true
            ? mcpServersLeftOut({
                committed: committedPublishedCallables,
                listed: listedMcp.fields,
              })
            : []
        const incomplete =
          (offersMcp && listedMcp?.ready !== true) ||
          leftOut.length > 0 ||
          placeMcpServers?.incomplete === true
        return { listedMcp, placeMcpServers, leftOut, incomplete }
      }).pipe(Effect.provideService(HeldMcpPreparations, mcpPreparations))
    }
    const mcpOfferKey = (
      offered: Effect.Success<ReturnType<typeof offerMcp>>,
    ) =>
      encodeCanonicalJson({
        ready: offered.listedMcp?.ready ?? null,
        mcp: offered.placeMcpServers?.mcp ?? null,
        unavailable: offered.placeMcpServers?.unavailable ?? [],
        noScreen: offered.placeMcpServers?.noScreen ?? null,
      }).pipe(Effect.option)
    const mcpRevisionAtOpen = yield* mcpRevision
    const describingAtOpen = yield* describedMachinePlaces.pipe(
      Effect.forkChild({ startImmediately: true }),
    )
    const describedAtOpen = Fiber.join(describingAtOpen)
    const [offeredFirst, placesAtOpen] = yield* Effect.all(
      [
        offerMcp(source.listedMcp, describedAtOpen),
        describedAtOpen.pipe(Effect.flatMap(placesKeyOf)),
      ],
      { concurrency: "unbounded" },
    )
    const offeredAtOpen =
      offeredFirst.leftOut.length > 0 && source.listedMcp === undefined
        ? yield* offerMcp(undefined, describedAtOpen)
        : offeredFirst
    const { listedMcp, placeMcpServers } = offeredAtOpen
    const mcp = placeMcpServers?.mcp
    let listingAtOpen = placeMcpServers?.listing
    if (offeredAtOpen.leftOut.length > 0)
      yield* Effect.logWarning(
        "The Space's MCP servers listed without some servers this Task's tools name, so its session starts without them and says so; its next turn lists them again.",
        {
          taskId: task.taskId,
          servers: offeredAtOpen.leftOut.map((server) => server.serverId),
        },
      )
    const mcpNotHere = [
      ...(listedMcp?.ready === false
        ? [`The Space's MCP servers aren't available here: ${listedMcp.reason}`]
        : []),
      ...unavailableMcpServerLines([
        ...(placeMcpServers?.unavailable ?? []),
        ...offeredAtOpen.leftOut,
      ]),
      ...(placeMcpServers?.noScreen === undefined
        ? []
        : [placeMcpServers.noScreen]),
    ]
    if (Option.isSome(services.remoteMcp) && mcp?.remoteServers !== undefined)
      yield* services.remoteMcp.value
        .grant({
          taskId: task.taskId,
          servers: remoteMcpGrantsFor({
            personId: runtimePersonId,
            services: services.mcpCallServices,
            spaceSlug: runtimeContext.space.space.slug,
            spaceId: runtimeContext.space.space.id,
            taskId: task.taskId,
            servers: mcp.remoteServers,
          }),
        })
        .pipe(Scope.provide(sessionScope))
    if (Option.isSome(services.repositoryAccounts) && !liveCall)
      yield* services.repositoryAccounts.value
        .grant({
          taskId: task.taskId,
          accounts: yield* spaceRepositoryAccounts({
            spaceId: task.identity.spaceId,
            services: services.mcpCallServices,
          }).pipe(
            Effect.provide(services.mcpCallServices),
            Effect.orElseSucceed(() => []),
          ),
        })
        .pipe(Scope.provide(sessionScope))
    const mcpCalls = makeMcpCalls<RunnerHostMcpCalled>({
      scope: sessionScope,
      taskId: task.taskId,
      onThisComputer: thinksOnManagerComputer || onThisComputer,
      placeServers: (mcp?.mcpServerExecutions ?? []).map(
        (execution) => execution.serverId,
      ),
      remoteMcp: services.remoteMcp,
    })
    const threadPrompt =
      committed === null || selection === undefined
        ? { processorId }
        : {
            processorId,
            model: {
              providerID: selection.execution.modelRouteRef.accessProviderId,
              modelID: selection.modelId,
            },
            modelRouteRef: selection.execution.modelRouteRef,
            processorExecutionCommit: committed,
          }
    const runtimeInventoryRevision =
      runtimeInventoryRevisionFromPluginRuntimeSourceRevision(
        commit.effectiveSkillManifest.runtimeInventoryRevision,
      )
    const createdAt = task.createdAt
    const selectedRoute = selection?.execution.modelRouteRef
    const selectedModel =
      runtimeContext.internalModelCatalog.executionModels.find(
        (model) =>
          model.processorId === processorId &&
          model.accessProviderId === selectedRoute?.accessProviderId &&
          model.routeId === selectedRoute.routeId,
      )
    const inputTypes = selectedModel?.inputModalities ?? ["text", "image"]
    const compiled = yield* prepareSandboxRunInput({
      modelProviderMetadata: threadPrompt.model
        ? [{ ...threadPrompt.model, input: [...inputTypes] }]
        : undefined,
      plan,
      run: {
        personId: runtimePersonId,
        space: runtimeContext.space,
        queued: {
          accepted: true,
          eventId: `event:${commit.sessionKey}`,
          runId: commit.sessionKey,
          threadId: taskProcessorThreadId(task.taskId),
          spaceId: task.identity.spaceId,
          generationId: commit.sessionKey,
          itemId: commit.sessionKey,
          prompt: "",
          createdAt,
          status: "queued",
          events: [],
        },
        prompt: "",
        payload: {
          ...committedPayload,
          folderAuthoritySnapshot: commit.folderAuthoritySnapshot,
          taskPlaceBinding: place.binding,
        },
        source: "task-invocation-runtime",
        fallbackReason: "task-invocation-runtime",
        threadPrompt,
        attemptExecution: commit.execution,
        committedPublishedCallables,
        runnerEvidenceRefs: [],
        effectiveSkillManifest: commit.effectiveSkillManifest,
        runtimeInventoryRevision,
        toolMode,
        executionSurfaceId:
          committed === null
            ? (selectedSpaceExecutionSurfaceId(runtimeContext) ?? undefined)
            : undefined,
        ...(yield* workspaceClaimForAttempt({
          input: startInput,
          provider: start.provider,
        }).pipe(Effect.mapError(runnerErrorFromUnknown))),
        runtimePlan: plan,
        processorExecution,
        pluginRuntimeSources: runtimeContext.pluginRuntimeSources,
      },
      processorExecution,
      spaceBindings: runtimeContext.spaceBindings,
      pluginRuntimeSources: runtimeContext.pluginRuntimeSources,
      ...(mcp === undefined ? {} : { mcp }),
      taskFolders:
        placeCannot(place.profile.place ?? null, ["task_folders"]) ===
        undefined,
      folderViews: placeFolderViews(place.profile.place ?? null),
    }).pipe(
      Effect.provideService(HeldProvisionStandings, new Map()),
      Effect.withSpan("task.invocation.session.compile"),
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
      Effect.mapError(runnerErrorFromUnknown),
    )
    const llmExecution = Option.getOrUndefined(
      decodeCommittedLlmExecution(
        valueFromAttemptInput(startInput, "llmExecution"),
      ),
    )
    const llmHarnesses =
      llmExecution === undefined
        ? []
        : yield* llmHarnessExecutions({
            plan,
            space: runtimeContext.space,
            processors: runtimeContext.processors,
            processorIds: llmHarnessesBeyond(llmExecution, processorId),
            harnessConfinement,
          }).pipe(
            Effect.provide(BunFileSystem.layer),
            Effect.provide(BunPath.layer),
            Effect.mapError(runnerErrorFromUnknown),
          )
    const modelConnectionPersonId = yield* connectionPersonOf(task)
    const harnessRoutes = yield* attemptHarnessEgressRoutesForExecution({
      sources: runtimeContext.pluginRuntimeSources,
      processorId: processorExecution.processorId,
      harnessId: processorExecution.harnessId,
      executorClass: processorExecution.executorClass,
    }).pipe(Effect.mapError((cause) => hostRpcRefused(cause.message, true)))
    const credentialCatalog = yield* Effect.serviceOption(
      ProviderCredentialCatalog,
    )
    const harnessEgressFor = (
      frozen: FrozenProcessorHarnessEgressRoutes,
      modelRouteId: string | undefined,
    ) =>
      Effect.gen(function* () {
        const credentials = yield* requireHostRpcService({
          method: "harness egress",
          service: "the provider credential catalog",
          option: credentialCatalog,
        })
        return yield* selectHarnessEgressRoute({
          processorId: frozen.processorId,
          frozen,
          personId: modelConnectionPersonId,
          actingPersonId: task.identity.personId,
          credentials,
          modelRouteId,
          agentId: selection?.execution.agentId,
          spaceId: task.identity.spaceId,
        }).pipe(
          Effect.mapError((cause) =>
            runnerProtocolError({
              code: "host_rpc_failed",
              message: cause.message,
              fatal: true,
              retryable: harnessEgressCredentialBrieflyUnreadable(cause),
              details: {
                refusal: cause.code,
                processorId: cause.processorId,
              },
            }),
          ),
        )
      })
    const egressRevision = JSON.stringify(
      spaceProjectionRevision(runtimeContext.key.spaceId),
    )
    const harnessEgressSelection =
      harnessRoutes === undefined
        ? undefined
        : yield* harnessEgressFor(
            harnessRoutes,
            selection?.execution.modelRouteRef.routeId,
          )
    let heldEgress = harnessEgressSelection && {
      revision: egressRevision,
      selected: harnessEgressSelection,
    }
    const keptHarnessEgress = Effect.gen(function* () {
      const held = heldEgress
      if (harnessRoutes === undefined || held === undefined) return undefined
      const revision = JSON.stringify(
        spaceProjectionRevision(runtimeContext.key.spaceId),
      )
      if (held.revision === revision && Option.isSome(credentialCatalog)) {
        const profile = yield* credentialCatalog.value
          .get({
            personId: modelConnectionPersonId,
            providerId: held.selected.route.credentialProviderId,
            connectionId: held.selected.connectionId,
          })
          .pipe(Effect.option)
        if (
          Option.isSome(profile) &&
          profile.value.credentialRef?.credentialVersionId ===
            held.selected.credentialVersionId
        )
          return held.selected
      }
      const selected = yield* harnessEgressFor(
        harnessRoutes,
        held.selected.routeRef.routeId,
      )
      heldEgress = { revision, selected }
      return selected
    })
    const modelGraphRouteSelected =
      processorExecution.executorClass === "unconfined" &&
      harnessRoutes === undefined &&
      processorUsesModelGraphEgress({
        sources: runtimeContext.pluginRuntimeSources,
        processorId: processorExecution.processorId,
      })
    const attemptPolicy = yield* attemptManagedPolicy({
      spaceId: task.spaceRef.spaceId,
    }).pipe(Effect.provide(services.hostOperationContext))
    const declaredHarnessOptions = yield* agentHarnessOptions({
      sources: runtimeContext.pluginRuntimeSources,
      processorId: processorExecution.processorId,
      agentId: selection?.execution.agentId,
      connectionPersonId: modelConnectionPersonId,
      credentialProviderId: harnessEgressSelection?.route.credentialProviderId,
      credentials: credentialCatalog,
    })
    const harnessOptions = managedHarnessLocked(attemptPolicy, [
      processorId,
      processorExecution.processorId,
    ])
      ? undefined
      : declaredHarnessOptions
    const optionedHarnessRoutes =
      harnessRoutes === undefined
        ? undefined
        : harnessEgressRoutesForOptions({
            frozen: harnessRoutes,
            options: harnessOptions,
          })
    const hostingAtOpen = hostingOf(yield* describedAtOpen)
    const toolAuthority = processorExecution.harnessToolAuthority
    const hostedExecution =
      placeHosted === undefined || toolAuthority === undefined
        ? processorExecution
        : {
            ...processorExecution,
            harnessToolAuthority: {
              ...toolAuthority,
              tools:
                hostingAtOpen.length > 0
                  ? toolAuthority.tools
                  : toolAuthority.tools.filter(
                      (tool) => !placeHosted.tools.includes(tool),
                    ),
              hostingPlaces: hostingAtOpen,
            },
          }
    const optionedExecution =
      harnessOptions === undefined ||
      hostedExecution.harnessSettings === undefined
        ? hostedExecution
        : {
            ...hostedExecution,
            harnessSettings: {
              ...hostedExecution.harnessSettings,
              options: harnessOptions,
            },
          }
    const sessionProcessorExecution =
      harnessEgressSelection !== undefined
        ? {
            ...optionedExecution,
            harnessEgressRoute: harnessEgressSelection.routeRef,
          }
        : modelGraphRouteSelected
          ? { ...optionedExecution, modelGraphEgress: true as const }
          : optionedExecution
    const harnessApproval = yield* attemptHarnessApproval({
      taskId: task.taskId,
      attemptId: commit.sessionKey,
      spaceId: task.spaceRef.spaceId,
    }).pipe(
      Effect.provide(services.hostOperationContext),
      Effect.orElseSucceed(() => undefined),
    )
    const pinnedEnvironment = managedHarnessEnvironment(attemptPolicy, [
      processorId,
      processorExecution.processorId,
    ])
    const sandboxRunInput: SandboxRunInput = {
      ...compiled,
      ...(llmHarnesses.length === 0 ? {} : { llmHarnesses }),
      processorExecution: sessionProcessorExecution,
      attemptExecution: commit.execution,
      attemptDeadlineAt: commit.execution.attemptGrant.deadlineAt,
      runtimePackBinding: place.packs.binding.resolution,
      effectiveSkillManifest: commit.effectiveSkillManifest,
      programOperations:
        committed === null
          ? Option.getOrUndefined(
              decodeStartProgramOperations(
                valueFromAttemptInput(startInput, "programOperations"),
              ),
            )
          : programOperationsOf(
              committed.callableRoster.callables.map(
                (callable) => callable.address,
              ),
            ),
      runId: commit.sessionKey,
      taskId: task.taskId,
      attemptId: commit.sessionKey,
      attemptCreatedAt: createdAt,
      authorityRefs: [...commit.execution.authorityRefs],
      evidenceRefs: [],
      prompt: "",
      threadPrompt: { ...compiled.threadPrompt, ...threadPrompt },
    }
    if (harnessApproval !== undefined)
      sandboxRunInput.harnessApproval = harnessApproval
    if (pinnedEnvironment !== undefined)
      sandboxRunInput.harnessEnvironment = pinnedEnvironment
    const folderInstructionsMaxBytes = yield* SpaceRulesStore.use((store) =>
      store.current(task.spaceRef.spaceId),
    ).pipe(
      Effect.map((view) => view.rules.folderInstructions?.maxBytes),
      Effect.provide(services.hostOperationContext),
      Effect.orElseSucceed(() => undefined),
    )
    if (folderInstructionsMaxBytes !== undefined)
      sandboxRunInput.folderInstructionsMaxBytes = folderInstructionsMaxBytes
    const opening = yield* prepareRunnerSessionInput({
      attempt: runnerAttemptContextFromSandboxRunInput(sandboxRunInput),
      runInput: sandboxRunInput,
    }).pipe(
      Effect.provide(BunPath.layer),
      Effect.mapError(runnerErrorFromUnknown),
    )
    const workspaceLayerInput: GatewayPluginPlaceLayerInput = {
      pluginId: placeProvider?.pluginId ?? MANAGER_COMPUTER_RUNNER_PROVIDER_ID,
      personId: runtimePersonId,
      spaceId: task.identity.spaceId,
      spaceSlug: runtimeContext.space.space.slug,
      logger: {
        debug: () => {},
        info: () => {},
        warn: (message, meta) => console.warn(message, meta),
        error: (message, meta) => console.error(message, meta),
      },
    }
    const workspaceLayer =
      placeProvider === undefined
        ? managerComputerWorkspaceLayer(workspaceLayerInput)
        : (yield* resolveAttemptWorkspaceLayerFactory(placeProvider).pipe(
            Effect.mapError(runnerErrorFromUnknown),
          ))(workspaceLayerInput)
    const workspaceContext = yield* Layer.buildWithScope(
      workspaceLayer.pipe(Layer.provideMerge(runtimeContext.sandboxHostLayer)),
      sessionScope,
    ).pipe(Effect.mapError(runnerErrorFromUnknown))
    const workspaceProvider = EffectContext.get(
      workspaceContext,
      WorkspaceProviderService,
    )
    const skillsFolder = preparedSkillsFolderName(
      yield* preparedSkillsDigest(commit.effectiveSkillManifest),
    )
    yield* placeRuntime
      .startsOnSkills(task.taskId, skillsFolder)
      .pipe(
        Effect.mapError((cause) => startFailed(runnerErrorFromUnknown(cause))),
      )
    if (place.binding.taskId !== opening.attempt.taskId)
      return yield* Effect.fail(
        runnerErrorFromUnknown(
          new Error(
            "Workspace preparation requires the exact admitted Task place binding.",
          ),
        ),
      )
    const prepared = yield* Effect.acquireRelease(
      workspaceProvider
        .prepare({
          init: opening,
          space: attemptSpaceTarget(runtimeContext.space, runtimePersonId),
          ownerPrincipal,
          taskPlaceBinding: place.binding,
          metadata: {
            ...(placeProvider === undefined
              ? {}
              : {
                  providerId: placeProvider.providerId,
                  sourceKind: placeProvider.sourceKind,
                }),
            taskId: task.taskId,
            attemptId: commit.sessionKey,
          },
          workspaceMaterialization:
            place.native !== undefined &&
            place.binding.workspaceIsolationOwner === "place_owned"
              ? "place"
              : "host",
        })
        .pipe(
          Effect.withSpan("task.invocation.session.workspace"),
          Effect.mapError((cause) =>
            startFailed(runnerErrorFromUnknown(cause)),
          ),
        ),
      (preparedWorkspace) =>
        workspaceProvider
          .release({
            prepared: preparedWorkspace,
            reason: { code: "runner_scope_closed" },
          })
          .pipe(Effect.ignore),
    ).pipe(Scope.provide(sessionScope))
    const projectedSkillsDir =
      prepared.init.runnerDirectories?.workspaceSkillsDir
    const skillsDir =
      projectedSkillsDir !== undefined &&
      path.basename(projectedSkillsDir) === skillsFolder &&
      path.dirname(path.dirname(projectedSkillsDir)) ===
        prepared.init.runnerDirectories?.workspaceProcessorDir
        ? projectedSkillsDir
        : undefined
    const hostPaths = EffectContext.getOption(
      workspaceContext,
      SandboxHostPathsService,
    )
    const hostSkillsDir = Option.isNone(hostPaths)
      ? undefined
      : yield* hostPaths.value
          .resolveSharedSpaceThreadDir({
            personId: runtimePersonId,
            spaceId: task.identity.spaceId,
          })
          .pipe(
            Effect.map((threadDir) =>
              path.join(
                threadDir,
                ".outer",
                "processor",
                "skills",
                skillsFolder,
              ),
            ),
            Effect.flatMap((folder) =>
              FileSystem.FileSystem.pipe(
                Effect.flatMap((files) => files.exists(folder)),
                Effect.map((found) => (found ? folder : undefined)),
              ),
            ),
            Effect.provideService(Crypto.Crypto, hostCrypto),
            Effect.provide(BunFileSystem.layer),
            Effect.orElseSucceed(() => undefined),
          )
    const ownSkillsDir = hostSkillsDir ?? skillsDir
    if (skillsDir !== undefined)
      yield* placeRuntime.pruneSkills((inUse) =>
        prunePreparedSkillFolders({
          skillsRoot: path.dirname(skillsDir),
          inUse,
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Skill folders no Task is using were left.", {
              cause,
            }),
          ),
        ),
      )
    const spaceFolderRuntime = yield* Effect.serviceOption(
      SpaceFolderRuntimeService,
    )
    const skillsHolderTaskId = task.place?.parentWorkspace ?? task.taskId
    const workspaceGrants = yield* Effect.serviceOption(
      WorkspaceAuthorityService,
    )
    if (Option.isSome(workspaceGrants))
      yield* Scope.addFinalizer(
        sessionScope,
        workspaceGrants.value
          .listGrants({
            runId: commit.sessionKey,
            scope: "run",
            status: "active",
          })
          .pipe(
            Effect.flatMap((grants) =>
              Effect.forEach(
                grants,
                (grant) =>
                  workspaceGrants.value.revokeGrant({ grantId: grant.id }),
                { discard: true },
              ),
            ),
            Effect.ignore,
          ),
      )
    const servesModelEndpoint = servesModelEndpointForNetworkDeniedCell({
      hostProcess: place.native === undefined,
      profile: place.profile,
      capabilities: prepared.init.capabilities,
    })
    const portCount = harnessLocalHttpPortCount({
      networkDenied:
        place.native === undefined &&
        place.profile.confinementClass === "kernel_confined" &&
        place.profile.claims.network.direct === "denied",
      sharedModelEndpoint: isManagerComputerRunnerProfile(place.profile),
      capabilities: prepared.init.capabilities,
    })
    const attachment = yield* place
      .openSession({
        sessionKey: commit.sessionKey,
        spaceSlug: runtimeContext.space.space.slug,
        protocolVersion: prepared.init.protocolVersion,
        workspace: prepared,
        localHttpPortCount: portCount,
      })
      .pipe(
        Scope.provide(sessionScope),
        Effect.withSpan("task.invocation.session.attach"),
        Effect.mapError((cause) => startFailed(runnerErrorFromUnknown(cause))),
      )
    if (Option.isSome(spaceFolderRuntime))
      yield* spaceFolderRuntime.value.holdTaskSkills({
        taskId: task.taskId,
        harness: OUTER_SKILLS_HARNESS,
        folders:
          ownSkillsDir === undefined
            ? []
            : [{ at: OWN_SKILLS_AT, folder: ownSkillsDir }],
      })
    if (ownSkillsDir !== undefined && Option.isSome(spaceFolderRuntime)) {
      yield* spaceFolderRuntime.value.taskFolder(skillsHolderTaskId).pipe(
        Effect.flatMap((folder) =>
          folder.ownFilesInTaskFolder
            ? refreshSkillsInTaskFolder({
                taskFolder: folder.folder,
                skillsDir: ownSkillsDir,
              })
            : Effect.void,
        ),
        Effect.withSpan("task.invocation.session.refresh_skills", {
          attributes: { taskId: task.taskId },
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The skills in this Task's checked-out folder could not be brought up to date with its session's.",
            { taskId: task.taskId, cause },
          ),
        ),
        Effect.forkIn(sessionScope),
      )
    }
    const holdHarnessSkills = (payload: RunnerHostSkillsHoldPayload) =>
      Effect.gen(function* () {
        const named = (name: string) =>
          name.length > 0 &&
          name !== "." &&
          name !== ".." &&
          !name.includes("/") &&
          !name.includes("\\")
        if (
          place.native !== undefined ||
          Option.isNone(spaceFolderRuntime) ||
          !named(payload.harness)
        )
          return { held: [] }
        const fileSystem = yield* FileSystem.FileSystem
        const home = os.homedir()
        const allowedSkillRoots = yield* Effect.forEach(
          [
            path.join(home, ".codex", "skills"),
            path.join(home, ".agents", "skills"),
            path.join(home, ".claude", "skills"),
          ],
          (candidate) =>
            fileSystem
              .realPath(candidate)
              .pipe(Effect.option, Effect.map(Option.getOrUndefined)),
        ).pipe(
          Effect.map((roots) =>
            roots.filter((root): root is string => root !== undefined),
          ),
        )
        const withinAllowedRoot = (candidate: string) =>
          allowedSkillRoots.some((root) => {
            const rel = path.relative(root, candidate)
            return (
              rel === "" ||
              (rel !== ".." &&
                !rel.startsWith(`..${path.sep}`) &&
                !path.isAbsolute(rel))
            )
          })
        const held = yield* Effect.filter(payload.skills, (skill) =>
          named(skill.name) &&
          named(skill.file) &&
          path.isAbsolute(skill.folder)
            ? Effect.gen(function* () {
                const realFolder = yield* fileSystem
                  .realPath(skill.folder)
                  .pipe(Effect.option)
                if (
                  Option.isNone(realFolder) ||
                  !withinAllowedRoot(realFolder.value)
                )
                  return false
                const filePath = path.join(realFolder.value, skill.file)
                if (
                  Option.isSome(
                    yield* fileSystem.readLink(filePath).pipe(Effect.option),
                  )
                )
                  return false
                const info = yield* fileSystem
                  .stat(filePath)
                  .pipe(Effect.option)
                return Option.isSome(info) && info.value.type === "File"
              })
            : Effect.succeed(false),
        )
        const folders = held.map((skill) => ({
          at: `${OWN_SKILLS_AT}/${payload.harness}/${skill.name}`,
          folder: skill.folder,
        }))
        yield* spaceFolderRuntime.value.holdTaskSkills({
          taskId: task.taskId,
          harness: payload.harness,
          folders,
        })
        yield* spaceFolderRuntime.value.taskFolder(skillsHolderTaskId).pipe(
          Effect.flatMap((folder) =>
            folder.ownFilesInTaskFolder
              ? ownSourceFiles({ skills: folders, messages: [] }).pipe(
                  Effect.flatMap((files) =>
                    writeOwnSourceFiles({ taskFolder: folder.folder, files }),
                  ),
                )
              : Effect.void,
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A harness's skills could not be put in this Task's checked-out folder.",
                  { taskId: task.taskId, cause },
                ),
          ),
          Effect.forkIn(sessionScope),
        )
        return { held: held.map((skill) => skill.name) }
      }).pipe(Effect.provide(BunFileSystem.layer))
    const instanceModelEndpoint = attachment.endpoints?.modelEndpoint
    const modelEndpoint =
      servesModelEndpoint && instanceModelEndpoint !== undefined
        ? holdHostModelEndpoint(instanceModelEndpoint, source.digest)
        : undefined
    if (modelEndpoint !== undefined)
      yield* Scope.addFinalizer(sessionScope, modelEndpoint.close)
    const localHttpPorts = attachment.endpoints?.localHttpPorts ?? []
    const receipt = attachment.receipt
    const classMismatch = executorClassMismatch({
      admitted: processorExecution.executorClass,
      confinementClass: receipt.confinementClass,
    })
    if (classMismatch !== undefined)
      return yield* Effect.fail(
        startFailed(hostRpcRefused(classMismatch.message, true)),
      )
    yield* recordSessionReceipt({
      task,
      sessionKey: commit.sessionKey,
      binding: place.binding,
      receipt,
    })
    const physicalExecutorClass: ExecutorClass =
      receipt.confinementClass === "unconfined"
        ? "unconfined"
        : "boundary_verified"
    const profile = place.profile
    const onManagerComputer = isManagerComputerRunnerProfile(profile)
    const programRunsElsewhere =
      !onManagerComputer && (place.defaultPlace?.computer ?? null) !== null
    const programInItsPlaces =
      task.executor?.kind === "program" &&
      (task.place?.parentWorkspace !== undefined ||
        (task.place?.with === undefined &&
          place.binding.workspaceIsolationOwner === "folder_owned" &&
          programLanguageOf(task.executor) === "code_mode"))
    const callsItsPlaces = onManagerComputer || programInItsPlaces
    const builtInCommandsOnly =
      profile.place?.cannot.some((limit) => limit.feature === "binaries") ===
      true
    const withDirectories = {
      ...prepared.init,
      ...(onManagerComputer
        ? {
            folderExecutionDirectory: undefined,
            placeFolderExecutionDirectory:
              prepared.init.folderExecutionDirectory,
          }
        : {}),
      runnerDirectories: {
        workspacePrimaryDir:
          prepared.hostBinding.cwd ?? place.workspace.primaryDir,
        workspaceExtraDir: place.workspace.extraDir,
        exchangeDir: place.workspace.extraDir,
        ...prepared.init.runnerDirectories,
        ...(place.native === true
          ? {}
          : { exchangeDir: place.workspace.extraDir }),
        workspaceProcessorDir: place.workspace.processorDir,
        instanceDir: place.instanceDir,
        workspaceSkillsDir:
          prepared.init.runnerDirectories === undefined
            ? undefined
            : (skillsDir ??
              path.join(
                prepared.init.runnerDirectories.workspaceProcessorDir,
                "skills",
              )),
      },
      capabilities: withProgramShell(
        prepared.init.capabilities,
        builtInCommandsOnly,
      ),
    }
    if (onManagerComputer && place.defaultPlace !== null)
      withDirectories.capabilities = {
        ...withDirectories.capabilities,
        programPlace: defaultPlaceName,
      }
    else if (programInItsPlaces)
      withDirectories.capabilities = {
        ...withDirectories.capabilities,
        programPlace: defaultPlaceName,
      }
    if (onManagerComputer) {
      withDirectories.runnerDirectories = {
        ...withDirectories.runnerDirectories,
        workspacePrimaryDir: place.workspace.primaryDir,
      }
    }
    if (localHttpPorts.length > 0)
      withDirectories.capabilities = {
        ...withDirectories.capabilities,
        localHttpPorts,
      }
    const hostLocalHttpPorts = attachment.endpoints?.hostLocalHttpPorts ?? []
    if (hostLocalHttpPorts.length > 0)
      withDirectories.capabilities = {
        ...withDirectories.capabilities,
        hostLocalHttpPorts,
      }
    if (attachment.sessionEnvironment !== undefined)
      withDirectories.capabilities = {
        ...withDirectories.capabilities,
        sessionEnvironment: attachment.sessionEnvironment,
      }
    if (attachment.attemptApi !== undefined)
      withDirectories.capabilities = {
        ...withDirectories.capabilities,
        attemptApi: attachment.attemptApi,
      }
    if (attachment.runnerEgress !== undefined)
      withDirectories.capabilities = {
        ...withDirectories.capabilities,
        runnerEgress: attachment.runnerEgress,
      }
    if (attachment.attemptApiClient !== undefined)
      withDirectories.capabilities = {
        ...withDirectories.capabilities,
        attemptApiClient: attachment.attemptApiClient,
      }
    const sessionInit =
      modelEndpoint === undefined
        ? withDirectories
        : {
            ...withDirectories,
            capabilities: {
              ...withDirectories.capabilities,
              modelEndpointPort: modelEndpoint.port,
            },
          }
    const sessionRunInput = sandboxRunInputFromRunnerSessionInput(sessionInit)
    const instructions = instructionDeliveryParts(
      commit.instructionDeliveryArtifact,
    )
    const sharedSpace =
      (yield* spaceStanders(database, runtimeContext.space.space.id)).length > 1
    const spaceName = runtimeContext.space.space.displayName
    const callName = !liveCall
      ? undefined
      : sharedSpace
        ? spaceName
        : Option.getOrElse(
            yield* otherMainSpaceNameOf(
              task.identity.personId,
              runtimeContext.space.space.id,
            ).pipe(Effect.provideService(SqliteGatewayDatabase, database)),
            () => spaceName,
          )
    const callVoice =
      !liveCall || Option.isNone(credentialCatalog)
        ? undefined
        : (yield* credentialCatalog.value
            .agent({
              personId: modelConnectionPersonId,
              agentId: selection?.execution.agentId,
              spaceId: runtimeContext.space.space.id,
            })
            .pipe(Effect.orElseSucceed(() => undefined)))?.speakingVoice
    const folderHolderTaskId = task.place?.parentWorkspace ?? task.taskId
    const configuration: RunnerSessionConfiguration =
      yield* buildRunnerSessionConfiguration({
        session: {
          taskId: task.taskId,
          title: redactCredentialTextForModel(
            task.title?.trim() || task.taskId,
          ),
          callName,
          callVoice,
        },
        runInput: sessionRunInput,
        prompt: [
          ...instructions.system.flatMap(({ id, text }) =>
            promptPart(id, redactCredentialTextForModel(text)),
          ),
          ...promptPart(
            "task.instructions",
            redactCredentialTextForModel(instructions.task),
          ),
          ...promptPart(
            "space.id",
            thisSpaceLine(runtimeContext.space.space.id),
          ),
          ...promptPart(
            "account.withheld",
            sharedSpace ? ACCOUNT_FILES_WITHHELD : "",
          ),
          ...promptLineParts("not-here", [
            ...mcpNotHere,
            ...unavailableMcpServerLines(
              attachment.unavailableMcpServers ?? [],
            ),
          ]),
        ],
        reasoning: selection?.execution.reasoning ?? { kind: "omit" },
        speed: selection?.execution.speed ?? { kind: "standard" },
        transportPolicy: sessionInit.transportPolicy,
      }).pipe(
        Effect.provide(BunPath.layer),
        Effect.withSpan("task.invocation.session.configuration"),
      )
    const copyPlaces = yield* Effect.serviceOption(TaskCopyPlaces)
    if (
      Option.isSome(copyPlaces) &&
      !onManagerComputer &&
      sessionRunInput.folderExecutionDirectory?.kind === "folder_workspace"
    ) {
      const places = copyPlaces.value
      const copyPlaceId = place.profile.place?.placeId ?? place.binding.placeId
      yield* Effect.acquireRelease(
        places.open({
          taskId: task.taskId,
          holderTaskId: folderHolderTaskId,
          placeId: copyPlaceId,
          kind: "same_disk",
          copies: [],
          listing: () => undefined,
          ...(Option.isNone(spaceFolderRuntime)
            ? {}
            : {
                rescan: taskCopyRescan({
                  holderTaskId: folderHolderTaskId,
                  folders: spaceFolderRuntime.value,
                }),
              }),
        }),
        (token) =>
          places.close({
            taskId: task.taskId,
            placeId: copyPlaceId,
            token,
          }),
      ).pipe(Scope.provide(sessionScope))
    }
    const option = <A>(service: Option.Option<A>) =>
      Option.getOrUndefined(service)
    const sessionPlaces = yield* Effect.serviceOption(TaskPlaces)
    if (Option.isSome(sessionPlaces))
      yield* sessionPlaces.value.holdServices(
        task.taskId,
        yield* Effect.context<PlaceCopyServices>(),
      )
    const pluginArtifactHost = services.pluginArtifactHost
    const spaceProjection = option(
      yield* Effect.serviceOption(SpaceProjectionService),
    )
    const spaceProjectionQueries = yield* captureRunnerSpaceProjectionBinding
    const placeCallFields: Types.Mutable<
      Pick<
        DistributionRunnerRpcHandlerContext,
        "placesOnly" | "placeHosted" | "answersOnlyItsProgram"
      >
    > = {}
    if (callsItsPlaces) placeCallFields.placesOnly = true
    if (task.executor?.kind === "program" && !programRunsElsewhere)
      placeCallFields.answersOnlyItsProgram = true
    if (hostedAsked !== undefined) placeCallFields.placeHosted = hostedAsked
    const rpcContext: DistributionRunnerRpcHandlerContext = {
      serviceOperationBinding,
      hostEffects,
      plan,
      ...sessionFieldsOf({
        commit: committed ?? undefined,
        input: startInput,
        task,
      }),
      effectiveSkillManifest: commit.effectiveSkillManifest,
      committedPublishedCallables,
      provisionAuthority: option(
        yield* Effect.serviceOption(AttemptProvisionAuthority),
      ),
      jobHost: option(yield* Effect.serviceOption(DeclaredJobHost)),
      programScopes: { programs: new Map(), calls: new Map() },
      programModelConnection: () =>
        Effect.gen(function* () {
          const held = yield* keptHarnessEgress
          if (held) return held.connectionId
          const graph = yield* modelGraphConnectionNow
          return Option.getOrUndefined(graph)?.connectionId
        }).pipe(Effect.orElseSucceed(() => undefined)),
      jobPhysical: receipt,
      jobSessionKey: commit.sessionKey,
      resourceReading:
        sessionRunInput.programOperations?.includes("read") === true,
      commandPlanning:
        sessionRunInput.programOperations?.includes("run") === true,
      selection: option(
        yield* Effect.serviceOption(ExecutionSurfaceSelectionService),
      ),
      places: option(yield* Effect.serviceOption(TaskPlaces)),
      ...placeCallFields,
      placeServices: yield* Effect.context<PlaceCopyServices>(),
      executionSurfaceId: sessionRunInput.executionSurfaceExecution?.surfaceId,
      executionSurfaceRuntimeManifestFingerprint:
        sessionRunInput.executionSurfaceExecution?.runtimeManifestFingerprint ??
        sessionRunInput.executionSurfaceExecution?.integration?.plugin
          ?.pluginId ??
        sessionRunInput.executionSurfaceExecution?.surfaceId,
      toolProgramLifecycle: option(
        yield* Effect.serviceOption(ToolProgramLifecycleRepository),
      ),
      callMcpTool: mcpToolCallerFor({
        personId: runtimePersonId,
        services: services.mcpCallServices,
      }),
      readMcp: mcpReaderFor({
        personId: runtimePersonId,
        services: services.mcpCallServices,
      }),
      placeMcp,
      mcpCalls,
      spaceRuntimeContext: runtimeContext,
      spaceFolderRuntime: option(spaceFolderRuntime),
      pluginRuntimeSources: runtimeContext.pluginRuntimeSources,
      taskTrees: yield* requireHostRpcService({
        method: "session",
        service: "OuterRootRepository",
        option: yield* Effect.serviceOption(OuterRootRepository),
      }),
      taskQueries,
      attemptScheduler: option(
        yield* Effect.serviceOption(AttemptSchedulerService),
      ),
      taskCallableInvocation: option(
        yield* Effect.serviceOption(TaskCallableInvocationService),
      ),
      pluginArtifactHost,
      runtimePackBroker: attachment.packs,
      eventBus: yield* requireHostRpcService({
        method: "session",
        service: "GatewayEventBus",
        option: yield* Effect.serviceOption(GatewayEventBus),
      }),
      sqliteGatewayDatabase: database,
      keptRun: (call) =>
        keptRunResult(database, call).pipe(
          Effect.provide(BunFileSystem.layer),
          Effect.provide(BunPath.layer),
        ),
      users: option(yield* Effect.serviceOption(OuterUsersRepository)),
      spaces: option(yield* Effect.serviceOption(OuterSpacesRepository)),
      contextIdentities: option(
        yield* Effect.serviceOption(ContextIdentityPersistenceRepository),
      ),
      personId: task.identity.personId,
      ownerPrincipal,
      spaceTenancyPersonId: runtimePersonId,
      space: runtimeContext.space,
      spaceProjection,
      spaceProjectionQueries,
    }
    const sessionPlaceHandle = yield* placeRuntime.current(task.taskId)
    let workerOpen = true
    const sessionEnded = Effect.gen(function* () {
      if (!workerOpen) return
      if (sessionPlaceHandle !== null) {
        const current = yield* placeRuntime.current(task.taskId)
        if (current !== sessionPlaceHandle) return
      }
      yield* placeRuntime.invalidate(task.taskId)
    }).pipe(Effect.ignore)
    let workerModelRoute: WorkerModelTransport | undefined
    let workerPlaceRoute: WorkerModelTransport | undefined
    const workerClosing = new Set<() => void>()
    let workerRequest = 0
    const workerStreams = new Map<
      string,
      {
        readonly handle: (
          request: RunnerWorkerModelRequest,
          stream: RunnerHostRpcStreamEmitter,
        ) => Effect.Effect<WorkerModelResult, RunnerError>
        readonly close: Effect.Effect<void>
      }
    >()
    yield* Scope.addFinalizer(
      sessionScope,
      Effect.gen(function* () {
        workerOpen = false
        for (const wake of workerClosing) wake()
        yield* Effect.forEach(
          [...workerStreams.values()],
          (stream) => stream.close,
          { discard: true },
        )
        workerStreams.clear()
      }),
    )
    let liveTurn: RunnerTurnRef | undefined
    const handleSessionRpc = makeSessionHostRpcHandler({
      context: rpcContext,
      hostOperationContext: services.hostOperationContext,
    })
    let harnessOpen = false
    let openedSessionId: string | undefined
    let hostRestartsAtTurn = 0
    let signInUnreadable: string | undefined
    let budgetRefused: ModelBudgetRefusal | undefined
    const signInWatch: SignInWatch = { unreadableSince: undefined }
    const signInRefusedForGood = (seen: {
      readonly unreadable: string | undefined
      readonly readable: boolean
    }) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          if (seen.unreadable !== undefined) signInUnreadable = seen.unreadable
          else if (seen.readable) signInUnreadable = undefined
          return signInUnreadableTooLong(signInWatch, {
            unreadable: seen.unreadable !== undefined,
            readable: seen.readable,
            now,
          })
        }),
      )
    const modelEndpoints =
      modelEndpoint === undefined
        ? undefined
        : yield* Effect.acquireRelease(
            hostServedModelEndpoints({
              launch: source.digest,
              modelEndpointPort: modelEndpoint.port,
            }),
            (endpoints) => endpoints?.close ?? Effect.void,
          ).pipe(Scope.provide(sessionScope))
    const modelGraph = yield* Effect.serviceOption(OuterModelGraphRepository)
    const modelTransportUsers =
      yield* Effect.serviceOption(OuterUsersRepository)
    const modelTransportMeter =
      yield* Effect.serviceOption(ResourceMeterService)
    const authorizedModelEgress = yield* Effect.serviceOption(
      AuthorizedModelEgressService,
    )
    const selectedTransportRoute =
      harnessEgressSelection?.routeRef ?? selection?.execution.modelRouteRef
    const modelGraphConnectionNow =
      harnessRoutes === undefined &&
      selectedTransportRoute !== undefined &&
      Option.isSome(modelGraph)
        ? Effect.gen(function* () {
            const credentials = credentialCatalog
            if (Option.isNone(credentials)) return Option.none()
            const credentialProviderId = modelGraphRouteCredentialProviderId({
              graph: yield* modelGraph.value
                .getActiveGraph()
                .pipe(Effect.mapError(runnerErrorFromUnknown)),
              route: selectedTransportRoute,
            })
            if (credentialProviderId === undefined) return Option.none()
            return yield* launchedModelGraphConnection({
              processorId: processorExecution.processorId,
              credentialProviderId,
              route: selectedTransportRoute,
              personId: modelConnectionPersonId,
              agentId: selection?.execution.agentId,
              credentials: credentials.value,
            }).pipe(
              Effect.mapError((cause) =>
                runnerProtocolError({
                  code: "host_rpc_failed",
                  message: cause.message,
                  fatal: true,
                  retryable: harnessEgressCredentialBrieflyUnreadable(cause),
                  details: {
                    refusal: cause.code,
                    processorId: cause.processorId,
                  },
                }),
              ),
            )
          })
        : Effect.succeed(Option.none())
    const workerModelTransport = (
      rpc: RunnerWorkerModelRequest,
      stream: RunnerHostRpcStreamEmitter,
    ): Effect.Effect<WorkerModelResult, RunnerError> =>
      Effect.gen(function* () {
        if (!workerOpen)
          return yield* Effect.fail(
            hostRpcRefused(
              "The executor worker has closed its provider connection.",
            ),
          )
        if (rpc.method === "host.turn.request") {
          const asked = yield* Schema.decodeUnknownEffect(
            RunnerRpcRequestPayloadSchemaByMethod["host.turn.request"],
          )(rpc.payload, { onExcessProperty: "error" }).pipe(
            Effect.mapError(runnerErrorFromUnknown),
          )
          const places = rpcContext.places
          const told =
            places === undefined
              ? false
              : yield* places.notice({
                  taskId: task.taskId,
                  key: asked.key,
                  text: asked.text,
                })
          return { told }
        }
        if (rpc.method === "host.place.call") {
          const placeRoute = workerPlaceRoute
          return placeRoute === undefined
            ? yield* Effect.fail(
                hostRpcRefused(
                  "A call in a place that may outlive its turn starts only during one of the Task's turns, and none is running.",
                ),
              )
            : yield* placeRoute(rpc, stream)
        }
        if (
          rpc.method === "host.hook_endpoint.serve" ||
          rpc.method === "host.hook_endpoint.take" ||
          rpc.method === "host.hook_endpoint.read_body" ||
          rpc.method === "host.hook_endpoint.answer" ||
          rpc.method === "host.hook_endpoint.answer_body" ||
          rpc.method === "host.hook_endpoint.close"
        )
          return modelEndpoints === undefined
            ? yield* Effect.fail(
                hostRpcRefused("This session serves no model endpoint."),
              )
            : yield* modelEndpoints.answer(rpc)
        if (rpc.method !== "host.model_transport.open") {
          const payload = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ streamId: Schema.String }),
          )(rpc.payload).pipe(Effect.mapError(runnerErrorFromUnknown))
          const opened = workerStreams.get(payload.streamId)
          if (opened === undefined)
            return yield* Effect.fail(
              hostRpcRefused(
                "The provider stream does not belong to this worker.",
              ),
            )
          return yield* opened
            .handle(rpc, stream)
            .pipe(
              Effect.ensuring(
                rpc.method === "host.model_transport.close"
                  ? Effect.sync(() => workerStreams.delete(payload.streamId))
                  : Effect.void,
              ),
            )
        }
        let handle = workerModelRoute
        let close = Effect.void
        let settle: Effect.Effect<void, RunnerError> = Effect.void
        if (handle === undefined) {
          if (
            selection === undefined ||
            selectedTransportRoute === undefined ||
            Option.isNone(modelGraph) ||
            Option.isNone(authorizedModelEgress)
          )
            return yield* Effect.fail(
              hostRpcRefused("This worker has no provider route."),
            )
          const harnessEgress = yield* keptHarnessEgress
          const modelGraphConnection = yield* modelGraphConnectionNow
          const transport = authorizedModelEgress.value.open({
            ...(optionedHarnessRoutes !== undefined &&
            harnessEgress !== undefined
              ? harnessModelTransportAdmission({
                  frozen: optionedHarnessRoutes,
                  selected: harnessEgress,
                })
              : Option.isSome(modelGraphConnection)
                ? { credentialConnection: modelGraphConnection.value }
                : {}),
            caller: {
              kind: "worker",
              executorClass: physicalExecutorClass,
              personId: task.identity.personId,
              spaceId: task.identity.spaceId,
              taskId: task.taskId,
              workerId: rpc.sessionId,
            },
            initialSemanticRequestId: rpc.requestId,
            threadId: sessionRunInput.threadId,
            rootId: task.rootRef.taskId,
            modelId: selection.modelId,
            selectedRoute: selectedTransportRoute,
            modelGraph: modelGraph.value,
            requireDurableSettlement: true,
            resourceMeter: Option.getOrUndefined(modelTransportMeter),
            holdAccount: services.heldAccounts.hold,
            fence: {
              current: () => Effect.sync(() => workerOpen),
              changes: (wake) => {
                workerClosing.add(wake)
                return () => {
                  workerClosing.delete(wake)
                }
              },
            },
            isSettlementFenceCurrent: () => Effect.sync(() => workerOpen),
          })
          yield* transport.prepare()
          handle = transport.handle
          close = transport.closeAll()
          settle = transport.settle().pipe(Effect.asVoid)
        }
        const selected = handle
        const openedStreams: string[] = []
        let settled = false
        return yield* selected(rpc, {
          emit: (event) => {
            const opened =
              Predicate.hasProperty(event, "type") && event.type === "opened"
                ? decodeOpenedModelStream(event)
                : Option.none()
            if (Option.isSome(opened)) {
              openedStreams.push(opened.value.streamId)
              workerStreams.set(opened.value.streamId, {
                handle: selected,
                close,
              })
            }
            return stream.emit(event)
          },
        }).pipe(
          Effect.flatMap((result) =>
            settle.pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  settled = true
                }),
              ),
              Effect.as(result),
            ),
          ),
          Effect.ensuring(
            Effect.gen(function* () {
              for (const streamId of openedStreams)
                workerStreams.delete(streamId)
              yield* close
              if (!settled) yield* settle.pipe(Effect.ignore)
            }),
          ),
        )
      }).pipe(Effect.provide(hostRpcContext))
    const liveCallCommands = yield* Effect.serviceOption(TaskCommandService)
    const placeQuietQueries = yield* Effect.serviceOption(TaskQueryService)
    const showPlaceQuiet = (input: {
      readonly taskId: string
      readonly attemptId: string
      readonly statement: string | null
      readonly shown: PlaceQuietShown
      readonly reason?: "host" | "summary"
      readonly wanted?: () => boolean
    }) =>
      Option.isNone(liveCallCommands) || Option.isNone(placeQuietQueries)
        ? Effect.void
        : liveCallCommands.value
            .withTaskTransaction(
              input.taskId,
              Effect.gen(function* () {
                const found = Option.getOrUndefined(
                  yield* placeQuietQueries.value.getTask(input.taskId),
                )
                const attempt = found?.attempts.find(
                  (candidate) =>
                    candidate.attemptId === input.attemptId &&
                    candidate.status === "running",
                )
                if (attempt === undefined) return
                if (input.statement === null) {
                  const shown = input.shown.statement
                  input.shown.statement = null
                  if (shown === null || attempt.waiting?.statement !== shown)
                    return
                  const { waiting: _waiting, ...cleared } = attempt
                  yield* liveCallCommands.value.recordAttempt(cleared)
                  return
                }
                if (attempt.waiting !== undefined) return
                if (input.wanted !== undefined && !input.wanted()) return
                yield* liveCallCommands.value.recordAttempt({
                  ...attempt,
                  waiting: {
                    reason: input.reason ?? "host",
                    statement: input.statement,
                  },
                })
                input.shown.statement = input.statement
              }),
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "The Task does not show that its turn waits for its place.",
                  { taskId: input.taskId, cause: Cause.pretty(cause) },
                ),
              ),
            )
    const whileCallPlaceAnswers = <A, E, R>(
      taskId: string,
      attemptId: string,
      call: Effect.Effect<A, E, R>,
    ) =>
      Effect.gen(function* () {
        const shown: PlaceQuietShown = { statement: null }
        const show = (statement: string | null) =>
          showPlaceQuiet({ taskId, attemptId, statement, shown })
        const watching = yield* Effect.forkDetach(
          Effect.gen(function* () {
            while (true) {
              yield* Effect.sleep(CALL_PLACE_QUIET_CHECK)
              const quietMs = yield* quietestCallPlaceMs(taskId)
              const waits =
                quietMs >= Duration.toMillis(CALL_PLACE_QUIET) &&
                quietMs < Duration.toMillis(CALL_PLACE_AWAY)
              if (waits && shown.statement === null)
                yield* show(CALL_PLACE_QUIET_STATEMENT)
              if (!waits && shown.statement !== null) yield* show(null)
            }
          }),
        )
        return yield* call.pipe(
          Effect.ensuring(
            Fiber.interrupt(watching).pipe(
              Effect.andThen(
                Effect.suspend(() =>
                  shown.statement === null ? Effect.void : show(null),
                ),
              ),
            ),
          ),
        )
      })
    const publishTyping = yield* makeReplyTypingPublisher
    const runtimeEventBus = yield* Effect.serviceOption(GatewayEventBus)
    const executorClass = processorExecution.executorClass ?? "witnessed"
    const policy = {
      taskId: task.taskId,
      transportPolicy: configuration.transportPolicy,
      heartbeat: configuration.heartbeat,
      executionSurfaceExecution:
        configuration.capabilities.executionSurfaceExecution,
      liveCall,
      takesSteers: selection !== undefined,
    }
    const turn = (request: HarnessTurnRequest) =>
      Effect.gen(function* () {
        const listing = listingAtOpen
        listingAtOpen = undefined
        if (
          listing !== undefined &&
          (yield* Fiber.await(listing).pipe(
            Effect.timeoutOption(
              scriptOpensItsPlaces
                ? PLACE_OPEN_AND_LIST_DEADLINE
                : PLACE_TOOL_FIRST_TURN_WAIT,
            ),
            Effect.map(
              Option.exists((exit) => Exit.isSuccess(exit) && exit.value),
            ),
          ))
        )
          return {
            status: "error",
            result: null,
            error: TOOLS_LISTED_AT_OPEN,
            termination: {
              kind: "error",
              stopReason: {
                kind: "start_refused",
                reason: TOOLS_LISTED_AT_OPEN,
                providerReason: EXECUTOR_MCP_TOOLS_LEARNED,
              },
            },
          } satisfies SandboxRunOutput
        const live = request.live
        const attemptId = live.attempt.attemptId
        const crashedRun = yield* Effect.cached(
          crashedRunCalls({ taskId: task.taskId, attemptId }).pipe(
            Effect.provide(services.hostOperationContext),
            Effect.provideService(SqliteGatewayDatabase, database),
          ),
        )
        const ref = { attemptId, grantId: live.grant.grantId }
        const startMissed = attachment.execution.worker.startMissed
        if (startMissed !== undefined) return yield* Effect.fail(startMissed)
        const harnessEgress = yield* keptHarnessEgress
        const modelGraphConnection = yield* modelGraphConnectionNow
        const handle = yield* placeRuntime.current(task.taskId)
        if (handle !== null)
          yield* handle
            .attach({ attemptId })
            .pipe(Effect.mapError(runnerErrorFromUnknown))
        const caller = yield* processorModelEgressCaller({
          executorClass,
          harnessRouteSelected:
            harnessEgress !== undefined &&
            !harnessHoldsCredential(harnessEgress.route),
          modelGraphRouteSelected,
          place:
            executorClass === "unconfined"
              ? yield* attemptPlaceLabel({
                  taskId: task.taskId,
                  attemptId,
                })
              : undefined,
          identity: {
            personId: task.identity.personId,
            spaceId: task.identity.spaceId,
            taskId: task.taskId,
            attemptId,
            resourceGrantId: live.grant.grantId,
            subleaseId: live.grant.grantId,
            fencingToken: live.grant.grantId,
          },
        }).pipe(
          Effect.mapError((cause) =>
            runnerProtocolError({
              code: "host_rpc_failed",
              message: cause.message,
              fatal: true,
              retryable: false,
              details: { refusal: cause.code },
            }),
          ),
        )
        const budgetState = createAuthorizedModelEgressBudgetState()
        const typing = makeReplyTypingObserver({
          taskId: task.taskId,
          attemptId,
          publish: publishTyping,
        })
        const typingResponses = makeReplyTypingResponses(typing)
        const currentness = () =>
          holdsLogin(attemptId).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
          )
        const modelTransport =
          caller === undefined ||
          selection === undefined ||
          selectedTransportRoute === undefined ||
          Option.isNone(modelGraph) ||
          Option.isNone(authorizedModelEgress)
            ? undefined
            : authorizedModelEgress.value.open({
                ...(optionedHarnessRoutes !== undefined &&
                harnessEgress !== undefined
                  ? harnessModelTransportAdmission({
                      frozen: optionedHarnessRoutes,
                      selected: harnessEgress,
                    })
                  : Option.isSome(modelGraphConnection)
                    ? { credentialConnection: modelGraphConnection.value }
                    : {}),
                threadId: sessionRunInput.threadId,
                rootId: task.rootRef.taskId,
                caller,
                attemptGrant: turnResourceGrant(request),
                modelId: selection.modelId,
                routeListPrice: selection.listPrice,
                selectedRoute: selectedTransportRoute,
                modelGraph: modelGraph.value,
                requireDurableSettlement: true,
                budgetState,
                resourceMeter: Option.getOrUndefined(modelTransportMeter),
                holdAccount: services.heldAccounts.hold,
                fence: {
                  current: () =>
                    modelCallsHeldUntilStopped(attemptId).pipe(
                      Effect.andThen(currentness()),
                    ),
                  changes: (wake) => onLoginChange(database, wake),
                },
                isSettlementFenceCurrent: currentness,
                responseObserver: typingResponses,
              } satisfies AuthorizedModelEgressOpenInput)
        const llmEgress =
          llmExecution === undefined
            ? undefined
            : yield* attemptLlmEgress({
                task: request.task,
                turn: {
                  attemptId,
                  grantId: live.grant.grantId,
                  subleaseId: live.grant.grantId,
                },
                harnesses:
                  selection === undefined
                    ? llmHarnesses
                    : [sessionProcessorExecution, ...llmHarnesses],
                runtime: runtimeContext,
                threadId: sessionRunInput.threadId,
                budgetState,
                agentId: selection?.execution.agentId,
                responseObserver: typingResponses,
              }).pipe(Effect.mapError(runnerErrorFromUnknown))
        yield* Effect.addFinalizer(() => typing.clear)
        const closeTransports = (
          modelTransport?.closeAll() ?? Effect.void
        ).pipe(Effect.andThen(llmEgress?.closeAll ?? Effect.void))
        let modelSettled = false
        let llmSettled = false
        yield* Effect.addFinalizer(() =>
          closeTransports.pipe(
            Effect.andThen(
              modelTransport === undefined || modelSettled
                ? Effect.void
                : modelTransport.settle().pipe(Effect.ignore),
            ),
            Effect.andThen(
              llmEgress === undefined || llmSettled
                ? Effect.void
                : llmEgress.settle.pipe(Effect.ignore),
            ),
          ),
        )
        const route = (
          rpc: RunnerHostRpcRequest,
          stream: RunnerHostRpcStreamEmitter,
        ): Effect.Effect<
          RunnerRpcResponseResultByMethod[RunnerRpcMethod],
          RunnerError,
          Crypto.Crypto | RunnerSpaceProjectionServices
        > => {
          if (llmEgress?.claims(rpc)) return llmEgress.handle(rpc, stream)
          if (rpc.method.startsWith("host.model_transport."))
            return modelTransport === undefined
              ? Effect.fail(
                  hostRpcRefused(
                    "This harness has no model route on this computer.",
                    true,
                  ),
                )
              : rpc.method === "host.model_transport.open"
                ? modelTransport
                    .handle(rpc, {
                      emit: (event) =>
                        Effect.sync(() => {
                          budgetRefused = modelStreamOpened(event)
                            ? undefined
                            : (budgetRefusalOfStream(event) ?? budgetRefused)
                        }).pipe(
                          Effect.andThen(
                            signInRefusedForGood({
                              unreadable: modelStreamSignInUnreadable(event),
                              readable: modelStreamOpened(event),
                            }).pipe(
                              Effect.flatMap((refused) =>
                                stream.emit(
                                  refused
                                    ? modelStreamRefusedForGood(event)
                                    : event,
                                ),
                              ),
                            ),
                          ),
                        ),
                    })
                    .pipe(
                      Effect.tapError((error) =>
                        Effect.sync(() => {
                          budgetRefused =
                            budgetRefusalOfError(error) ?? budgetRefused
                        }),
                      ),
                      Effect.catch((error) =>
                        signInRefusedForGood({
                          unreadable: credentialBrieflyUnreadable(error)
                            ? credentialCause(error)
                            : undefined,
                          readable: false,
                        }).pipe(
                          Effect.flatMap((refused) =>
                            Effect.fail(
                              refused ? refusedForGood(error) : error,
                            ),
                          ),
                        ),
                      ),
                    )
                : modelTransport.handle(rpc, stream)
          return liveAttemptOfCall({
            called: rpc.turn,
            running: liveTurn,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.flatMap((live) => answer(rpc, live, stream)),
          )
        }
        const answer = (
          rpc: RunnerHostRpcRequest,
          live: LiveAttempt,
          stream: RunnerHostRpcStreamEmitter,
        ): Effect.Effect<
          RunnerRpcResponseResultByMethod[RunnerRpcMethod],
          RunnerError,
          Crypto.Crypto | RunnerSpaceProjectionServices
        > => {
          if (rpc.method === "host.voice_call")
            return processorExecution.liveCall !== true ||
              Option.isNone(liveCallCommands)
              ? Effect.fail(
                  hostRpcRefused(
                    "Only a running Attempt of a live-call harness has a call port.",
                  ),
                )
              : Schema.decodeUnknownEffect(
                  RunnerRpcRequestPayloadSchemaByMethod["host.voice_call"],
                )(rpc.payload).pipe(
                  Effect.flatMap((payload) =>
                    handleLiveCallRpc({
                      payload,
                      taskId: task.taskId,
                      attemptId,
                      personId: task.identity.personId,
                      kernel: liveCallCommands.value,
                      heard: takenRunnerSteers(attemptId),
                    }),
                  ),
                  Effect.mapError((cause) =>
                    hostRpcRefused(
                      `The call port refused the request: ${cause.message}`,
                    ),
                  ),
                )
          if (rpc.method === "host.skills.hold")
            return Schema.decodeUnknownEffect(
              RunnerRpcRequestPayloadSchemaByMethod["host.skills.hold"],
            )(rpc.payload).pipe(
              Effect.flatMap(holdHarnessSkills),
              Effect.mapError((cause) =>
                hostRpcRefused(
                  `Outer could not hold the harness's skills: ${cause.message}`,
                ),
              ),
            )
          if (rpc.method === "host.harness_credential.read")
            return Option.match(modelTransportUsers, {
              onNone: () =>
                Effect.fail(
                  hostRpcRefused(
                    "Reading a harness's held credential requires the credential repository.",
                    true,
                  ),
                ),
              onSome: (users) =>
                readHarnessHeldCredential({
                  executorClass,
                  selected: harnessEgress,
                  personId: task.identity.personId,
                  connectionPersonId: modelConnectionPersonId,
                  listCredentials: users.listProviderAuthCredentials,
                }).pipe(
                  Effect.mapError((refusal) =>
                    runnerProtocolError({
                      code: "host_rpc_failed",
                      message: refusal.message,
                      fatal: false,
                      retryable: false,
                      details: { refusal: refusal.code },
                    }),
                  ),
                ),
            })
          return handleSessionRpc(rpc, live, {
            programInput: request.program?.input,
            crashedRun,
            llmEgress,
            stream,
          }).pipe(Effect.provideService(StreamingHash, streamingHash))
        }
        if (modelTransport !== undefined)
          yield* modelTransport
            .prepare()
            .pipe(Effect.withSpan("task.invocation.prepare_model_transport"))
        yield* watchEditCopies({
          task: request.task,
          attemptId,
          bindingRevision:
            sessionRunInput.folderExecutionDirectory?.kind ===
            "folder_workspace"
              ? sessionRunInput.folderExecutionDirectory.bindingRevision
              : undefined,
          ownerPrincipal,
          holderTaskId: folderHolderTaskId,
          database,
          runtimeEventBus,
          spaceFolderRuntime,
          failures: services.liveRelayFailures,
        })
        const finished = yield* Deferred.make<void>()
        signInUnreadable = undefined
        budgetRefused = undefined
        signInWatch.unreadableSince = undefined
        liveTurn = ref
        const modelRoute: WorkerModelTransport = (rpc, stream) =>
          route(
            {
              ...rpc,
              protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
              requestId: `worker:${++workerRequest}`,
              turn: ref,
            },
            stream,
          ).pipe(
            Effect.flatMap((result) =>
              Effect.try({
                try: () =>
                  decodeRunnerRpcResponseResult({ method: rpc.method, result }),
                catch: runnerErrorFromUnknown,
              }),
            ),
            Effect.provide(hostRpcContext),
          )
        const placeRoute: WorkerModelTransport = (rpc, stream) =>
          whileCallPlaceAnswers(
            request.task.taskId,
            attemptId,
            modelRoute(rpc, stream),
          )
        workerModelRoute = modelRoute
        workerPlaceRoute = placeRoute
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (liveTurn === ref) liveTurn = undefined
            if (workerModelRoute === modelRoute) workerModelRoute = undefined
            if (workerPlaceRoute === placeRoute) workerPlaceRoute = undefined
          }).pipe(Effect.andThen(Deferred.succeed(finished, undefined))),
        )
        if (request.program && localWarmup && rpcContext.commandPlanning)
          yield* Fiber.join(localWarmup)
        if (request.program)
          yield* checkWorkflowRuntime({
            task: request.task,
            places: rpcContext.places,
            services: placeCopyServices,
            plan: rpcContext.selection?.prepareTask,
            commandPlanning: rpcContext.commandPlanning === true,
            place: defaultPlaceName,
          }).pipe(
            Effect.provideService(Crypto.Crypto, hostCrypto),
            Effect.provide(services.hostOperationContext),
            Effect.mapError(runnerErrorFromUnknown),
          )
        const opened = yield* attachment.execution.worker
          .session({
            attemptId,
            configuration,
            digest: source.digest,
            harness: processorId,
            resume: request.resume,
            start: undefined,
            modelTransport: workerModelTransport,
            packs: {
              handle: attachment.packs.handle,
              keep: place.packs.keep,
            },
            plugin: place.processorPluginId,
            ended: sessionEnded,
          })
          .pipe(
            attachment.execution.worker.holdTurn,
            Effect.mapError((cause) => {
              const error = runnerErrorFromUnknown(cause)
              return missedRunnerStartDeadline(error)
                ? error
                : startFailed(error)
            }),
          )
        openedSessionId = opened.sessionId
        hostRestartsAtTurn = attachment.execution.worker.hostRestarts()
        const turnChannel = yield* attachment.execution.worker.channel(
          (reason) =>
            reason.code === "runner_scope_closed" ? Effect.void : sessionEnded,
          request.opened,
        )
        const turnScope = yield* Effect.scope
        const placeQuietShown: PlaceQuietShown = { statement: null }
        const summary = { ended: false }
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            summary.ended = true
          }).pipe(
            Effect.andThen(
              placeQuietShown.statement === null
                ? Effect.void
                : showPlaceQuiet({
                    taskId: request.task.taskId,
                    attemptId,
                    statement: null,
                    shown: placeQuietShown,
                  }).pipe(Effect.ignore),
            ),
          ),
        )
        const showSummary = Effect.gen(function* () {
          for (let tries = 0; tries < SUMMARY_SHOWN_TRIES; tries += 1) {
            if (summary.ended) return
            yield* showPlaceQuiet({
              taskId: request.task.taskId,
              attemptId,
              statement: COMPACTING_FIRST_STATEMENT,
              shown: placeQuietShown,
              reason: "summary",
              wanted: () => !summary.ended,
            })
            yield* Effect.sleep(SUMMARY_SHOWN_EVERY)
          }
        })
        const output = yield* attachment.execution.worker.holdTurn(
          Effect.gen(function* () {
            const final = yield* lifecycle
              .run({
                sessionId: opened.sessionId,
                turn: ref,
                input: Effect.all([
                  request.prepare,
                  request.approval ??
                    attemptHarnessApproval({
                      taskId: request.task.taskId,
                      attemptId,
                      spaceId: request.task.spaceRef.spaceId,
                    }).pipe(
                      Effect.provide(services.hostOperationContext),
                      Effect.orElseSucceed(() => undefined),
                    ),
                ]).pipe(
                  Effect.map(([content, approval]) => ({
                    input: turnInputOf({
                      ...content,
                      program:
                        programRunsElsewhere &&
                        request.program?.input !== undefined
                          ? {
                              ...request.program,
                              input: credentialTextMasked(
                                request.program.input,
                              ),
                            }
                          : request.program,
                      approval,
                    }),
                    following: content.following ?? [],
                    ...(request.compactFirst === true
                      ? { compactFirst: true as const }
                      : {}),
                  })),
                  Effect.tap(() =>
                    request.compactFirst === true
                      ? showSummary.pipe(Effect.forkIn(turnScope))
                      : Effect.void,
                  ),
                ),
                unshown: request.unshown,
                policy,
                channel: turnChannel,
                onEvent: (event) =>
                  request.compactFirst === true &&
                  event.type === "runner.stream" &&
                  compactionBeforeTurnEnded(event.event)
                    ? Effect.sync(() => {
                        summary.ended = true
                      }).pipe(
                        Effect.andThen(
                          showPlaceQuiet({
                            taskId: request.task.taskId,
                            attemptId,
                            statement: null,
                            shown: placeQuietShown,
                          }),
                        ),
                        Effect.andThen(request.onEvent(event)),
                      )
                    : request.onEvent(event),
                onHostRpcRequest: (rpc, stream) =>
                  whileCallPlaceAnswers(
                    request.task.taskId,
                    attemptId,
                    route(rpc, stream).pipe(Effect.provide(hostRpcContext)),
                  ),
                onToolProgramHostControl: request.onToolProgramHostControl,
                onTextRepaired: request.onTextRepaired,
                onPlaceQuiet: (statement) =>
                  showPlaceQuiet({
                    taskId: request.task.taskId,
                    attemptId,
                    statement,
                    shown: placeQuietShown,
                  }),
              })
              .pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    if (liveTurn === ref) liveTurn = undefined
                    if (workerModelRoute === modelRoute)
                      workerModelRoute = undefined
                    if (workerPlaceRoute === placeRoute)
                      workerPlaceRoute = undefined
                  }).pipe(
                    Effect.andThen(Deferred.succeed(finished, undefined)),
                  ),
                ),
                Effect.ensuring(closeTransports),
              )
            const turnOutput = yield* sandboxOutputFromRunnerFinal(final)
            harnessOpen = !refusedBeforeTheHarnessRan(turnOutput)
            return turnOutput
          }),
        )
        if (harnessEgress !== undefined && Option.isSome(credentialCatalog))
          yield* requireHarnessReconnect({
            personId: modelConnectionPersonId,
            actingPersonId: task.identity.personId,
            connectionId: harnessEgress.connectionId,
            credentialVersionId: harnessEgress.credentialVersionId,
            processorResult: output.processorResult,
          }).pipe(
            Effect.provideService(
              ProviderCredentialCatalog,
              credentialCatalog.value,
            ),
          )
        const explained = Effect.mapError((error: RunnerError) => ({
          ...error,
          message: `${error.message} Sandbox output status=${output.status}${output.error ? `, error=${output.error}` : ""}.`,
        }))
        const settlements = [
          ...(modelTransport === undefined
            ? []
            : [
                yield* modelTransport.settle().pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      modelSettled = true
                    }),
                  ),
                  explained,
                ),
              ]),
          ...(llmEgress === undefined
            ? []
            : [
                yield* llmEgress.settle.pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      llmSettled = true
                    }),
                  ),
                  explained,
                ),
              ]),
        ].filter((entry) => entry !== undefined)
        const settlement =
          settlements.length === 0
            ? undefined
            : mergeModelEgressSettlements(settlements)
        const usage = output.resourceUsage ?? NO_USAGE
        return {
          ...output,
          resourceUsage:
            settlement === undefined
              ? usage
              : usageWithModelEgress({ usage, settlement }),
          metadata: {
            ...output.metadata,
            executorClass: physicalExecutorClass,
            ...(settlement === undefined
              ? {}
              : {
                  modelEgressSettlement: settlement,
                  modelEgressReceiptIds: settlement.receiptIds,
                  modelEgressDebitRefs: settlement.debitRefs,
                }),
          },
        } satisfies SandboxRunOutput
      }).pipe(
        Effect.scoped,
        Effect.provide(runnerCallableInvocationLayer()),
        Effect.withSpan("task.invocation.session.turn"),
        Effect.provide(hostRpcContext),
      )
    const mcpContext = yield* Effect.context()
    let mcpOffered = {
      revision: mcpRevisionAtOpen,
      key: yield* mcpOfferKey(offeredAtOpen),
      incomplete: offeredAtOpen.incomplete,
      places: placesAtOpen,
    }
    const hostingKeyAtOpen = hostingAtOpen.join("\n")
    const mcpCurrent = Effect.gen(function* () {
      const described = yield* describedMachinePlaces
      if (
        hostedAsked !== undefined &&
        hostingOf(described).join("\n") !== hostingKeyAtOpen
      )
        return false
      if (!offersMcp) return true
      const revision = yield* mcpRevision
      const places = yield* placesKeyOf(described)
      if (
        revision === mcpOffered.revision &&
        !mcpOffered.incomplete &&
        places === mcpOffered.places
      )
        return true
      const offered = yield* offerMcp(undefined, Effect.succeed(described), {
        probeOnly: true,
      })
      if (offered.listedMcp?.ready !== true) return true
      const key = yield* mcpOfferKey(offered)
      const same =
        Option.isNone(key) ||
        Option.isNone(mcpOffered.key) ||
        key.value === mcpOffered.key.value
      if (same)
        mcpOffered = {
          revision,
          key,
          incomplete: offered.incomplete,
          places,
        }
      return same
    }).pipe(
      Effect.provide(mcpContext),
      Effect.withSpan("task.invocation.session.mcp_current"),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Whether the Task's MCP servers changed since its session opened could not be read, so the session is kept.",
          { taskId: task.taskId, cause: Cause.pretty(cause) },
        ).pipe(Effect.as(true)),
      ),
    )
    const physical = attachment.execution.physical
    const ranOn: Types.Mutable<PlaceRanOn> = {
      environmentDigest: physical.environmentDigest,
    }
    if (physical.placeStart !== undefined)
      ranOn.placeStart = physical.placeStart
    const atIndex = defaultPlaceAt.lastIndexOf("@")
    const ranPlaceId =
      atIndex > 0 ? defaultPlaceAt.slice(0, atIndex) : defaultPlaceAt
    const placeComputer =
      atIndex > 0
        ? defaultPlaceAt.slice(atIndex + 1)
        : (place.defaultPlace?.computer ?? null)
    const runsLocally =
      placeComputer === null ||
      (Option.isSome(taskPlaces) &&
        taskPlaces.value.ownPlace(ranPlaceId) ===
          `${ranPlaceId}@${placeComputer}`)
    if (!runsLocally) ranOn.placeHost = { computerId: placeComputer }
    const session: HarnessSession = {
      modelId: selection?.modelId,
      inputTypes,
      digest: source.digest,
      place,
      ranOn,
      instructions: { turn: instructions.turn },
      processorId,
      harnessId: processorExecution.harnessId,
      executorClass,
      diagnostics: attachment.diagnostics,
      placeTarget: mcpPlace?.target,
      harnessOpen: () => harnessOpen,
      openAhead: (start, teach) =>
        attachment.execution.worker
          .session({
            configuration,
            digest: source.digest,
            harness: processorId,
            resume: false,
            start: start === undefined ? undefined : openStartForModel(start),
            modelTransport: workerModelTransport,
            packs: {
              handle: attachment.packs.handle,
              keep: place.packs.keep,
            },
            plugin: place.processorPluginId,
            ended: sessionEnded,
          })
          .pipe(
            Effect.tap(
              (opened) =>
                place.spares?.({
                  sessionId: opened.sessionId,
                  digest: source.digest,
                  holds: opened.holds,
                  ...teach,
                }) ?? Effect.void,
            ),
            Effect.asVoid,
            Effect.mapError((cause) =>
              startFailed(runnerErrorFromUnknown(cause)),
            ),
          ),
      turn,
      restartHarness: (attemptId) =>
        place.processorPluginId === null
          ? Effect.succeed(false)
          : attachment.execution.worker
              .restartHosts(place.processorPluginId, attemptId)
              .pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              ),
      hostRestartedDuringTurn: () =>
        attachment.execution.worker.hostRestarts() !== hostRestartsAtTurn,
      signInUnreadableInTurn: () => signInUnreadable,
      budgetRefusedInTurn: () => budgetRefused,
      mcpListedLate: () =>
        listedMcp?.ready === false ? listedMcp.listedLate() : undefined,
      mcpCurrent,
      compact: Effect.suspend(() =>
        openedSessionId === undefined ||
        !harnessOpen ||
        !workerOpen ||
        liveTurn !== undefined
          ? Effect.succeed(undefined)
          : attachment.execution.worker
              .compact(openedSessionId)
              .pipe(Effect.mapError(runnerErrorFromUnknown)),
      ),
      stopCompacting: Effect.suspend(() =>
        openedSessionId === undefined
          ? Effect.void
          : attachment.execution.worker
              .stopCompacting(openedSessionId)
              .pipe(Effect.ignore),
      ),
      compactResumed: (rebuildContext) =>
        Effect.suspend(() =>
          !workerOpen || liveTurn !== undefined || harnessOpen
            ? Effect.succeed(undefined)
            : attachment.execution.worker
                .session({
                  configuration,
                  digest: source.digest,
                  harness: processorId,
                  resume: false,
                  start: openStartForModel({ rebuildContext }),
                  modelTransport: workerModelTransport,
                  packs: {
                    handle: attachment.packs.handle,
                    keep: place.packs.keep,
                  },
                  plugin: place.processorPluginId,
                  ended: sessionEnded,
                })
                .pipe(
                  Effect.flatMap((opened) => {
                    openedSessionId = opened.sessionId
                    return attachment.execution.worker.compact(opened.sessionId)
                  }),
                  Effect.mapError(runnerErrorFromUnknown),
                ),
        ),
      close: Scope.close(sessionScope, Exit.void),
    }
    return session
  }).pipe(
    Effect.provide(runnerCallableInvocationLayer()),
    Effect.provide(services.hostRpcContext),
    Effect.mapError(runnerErrorFromUnknown),
  )
}

function recordSessionReceipt(input: {
  readonly task: Pick<TaskView, "taskId">
  readonly sessionKey: string
  readonly binding: PreparedTaskPlace["binding"]
  readonly receipt: PhysicalExecutionReceipt
}) {
  return Effect.gen(function* () {
    const folders = yield* Effect.serviceOption(SpaceFolderRepository)
    if (Option.isNone(folders)) return
    yield* folders.value.recordTaskExecutionContext(
      yield* Schema.decodeUnknownEffect(TaskFolderExecutionContextSchema)({
        taskRef: { kind: "task", taskId: input.task.taskId },
        attemptId: input.sessionKey,
        taskPlaceBinding: input.binding,
        physicalReceipt: input.receipt,
        recordedAt: input.receipt.validatedAt,
      }),
    )
  }).pipe(
    Effect.mapError((cause) => startFailed(runnerErrorFromUnknown(cause))),
  )
}

function refusedBeforeTheHarnessRan(output: SandboxRunOutput) {
  const termination = output.termination
  return (
    termination?.kind === "error" &&
    (termination.stopReason.kind === "start_refused" ||
      termination.stopReason.kind === "resume_refused" ||
      termination.stopReason.kind === "executor_refused")
  )
}

function turnResourceGrant(request: HarnessTurnRequest) {
  const budget = (name: string) =>
    request.live.grant.budgets.find((entry) => entry.name === name)?.limit
  const ceilings: Types.Mutable<
    NonNullable<AuthorizedModelEgressOpenInput["attemptGrant"]>["ceilings"]
  > = {}
  const tokens = budget("modelTokens")
  if (tokens !== undefined) ceilings.modelTokens = tokens
  const turns = budget("modelTurns")
  if (turns !== undefined) ceilings.modelTurns = turns
  const providerAttempts = budget("modelProviderAttempts")
  if (providerAttempts !== undefined)
    ceilings.modelProviderAttempts = providerAttempts
  const requestBytes = budget("requestBytesPerAttempt")
  if (requestBytes !== undefined) ceilings.requestBytesPerAttempt = requestBytes
  const responseBytes = budget("responseBytesPerAttempt")
  if (responseBytes !== undefined)
    ceilings.responseBytesPerAttempt = responseBytes
  return {
    grantId: request.live.grant.grantId,
    subleaseId: request.live.grant.grantId,
    cancellationRef: request.cancellationRef,
    deadlineAt: request.deadlineAt,
    ceilings,
  }
}

function withProgramShell<Capabilities extends object>(
  capabilities: Capabilities,
  builtInCommandsOnly: boolean,
) {
  return builtInCommandsOnly
    ? { ...capabilities, programShell: "virtual" as const }
    : capabilities
}

function turnInputOf(input: {
  readonly text: string
  readonly textIfUntaken?: string
  readonly textIfHeld?: string
  readonly inputRefs?: ReadonlyArray<string>
  readonly rebuildContext?: RunnerHarnessRebuild
  readonly files: ReadonlyArray<ProcessorMessageFile>
  readonly filesIfHeld?: ReadonlyArray<ProcessorMessageFile>
  readonly program: RunnerExecutorProgram | undefined
  readonly approval: HarnessApproval | undefined
}): RunnerExecutorTurnInput {
  const turnInput: Types.Mutable<RunnerExecutorTurnInput> = {
    text: input.text,
  }
  if (input.approval !== undefined) turnInput.approval = input.approval
  if (input.textIfUntaken !== undefined)
    turnInput.textIfUntaken = input.textIfUntaken
  if (input.textIfHeld !== undefined) turnInput.textIfHeld = input.textIfHeld
  if (input.filesIfHeld !== undefined) turnInput.filesIfHeld = input.filesIfHeld
  if (input.inputRefs !== undefined) turnInput.inputRefs = input.inputRefs
  if (input.files.length > 0) turnInput.files = input.files
  if (input.rebuildContext !== undefined)
    turnInput.rebuildContext = input.rebuildContext
  if (input.program !== undefined) turnInput.program = input.program
  return turnInput
}

const LIVE_RELAY_FAILURES_KEPT = 256
const LIVE_RELAY_CAUSES_SHOWN = 6

function failureChain(failure: Error | string) {
  if (typeof failure === "string") return failure
  const messages: Array<string> = []
  for (
    let at: Error | undefined = failure;
    at !== undefined && messages.length < LIVE_RELAY_CAUSES_SHOWN;
    at = at.cause instanceof Error ? at.cause : undefined
  )
    messages.push(`${at.name}: ${at.message}`)
  return messages.join(" <- ")
}

function reportLiveRelayFailure(input: {
  readonly failures: Map<string, string>
  readonly attemptId: string
  readonly taskId: string
  readonly folderId: string
  readonly copyId: string
  readonly reason: string
  readonly cause: string
}) {
  return Effect.suspend(() => {
    if (input.failures.get(input.copyId) === input.reason) return Effect.void
    input.failures.delete(input.copyId)
    input.failures.set(input.copyId, input.reason)
    for (const oldest of input.failures.keys()) {
      if (input.failures.size <= LIVE_RELAY_FAILURES_KEPT) break
      input.failures.delete(oldest)
    }
    return Effect.logWarning(
      "A Task's edit copy could not be observed for its live diff, so it is observed again after a pause that grows while the failure lasts. The same failure of this copy is not reported again.",
      {
        attemptId: input.attemptId,
        taskId: input.taskId,
        folderId: input.folderId,
        copyId: input.copyId,
        reason: input.reason,
        cause: input.cause,
      },
    )
  })
}

function watchEditCopies(input: {
  readonly task: TaskView
  readonly attemptId: string
  readonly bindingRevision: number | undefined
  readonly ownerPrincipal: Parameters<
    (typeof SpaceFolderRuntimeService.Service)["watchCopyLiveDiff"]
  >[0]
  readonly holderTaskId: string
  readonly database: SqliteGatewayDatabaseService
  readonly runtimeEventBus: Option.Option<typeof GatewayEventBus.Service>
  readonly spaceFolderRuntime: Option.Option<
    typeof SpaceFolderRuntimeService.Service
  >
  readonly failures: Map<string, string>
}) {
  return Effect.gen(function* () {
    if (
      input.bindingRevision === undefined ||
      Option.isNone(input.spaceFolderRuntime) ||
      Option.isNone(input.runtimeEventBus) ||
      input.runtimeEventBus.value.publishTransient === undefined
    )
      return
    const publishTransient = input.runtimeEventBus.value.publishTransient
    const runtime = input.spaceFolderRuntime.value
    const scope = yield* Effect.scope
    const made = yield* runtime.editCopiesMade
    const watched = new Set<string>()
    const watch = (copy: EditCopy) =>
      Effect.suspend(() => {
        if (watched.has(copy.copyId)) return Effect.void
        watched.add(copy.copyId)
        const report = (reason: string, cause: string) =>
          reportLiveRelayFailure({
            failures: input.failures,
            attemptId: input.attemptId,
            taskId: input.task.taskId,
            folderId: copy.folderId,
            copyId: copy.copyId,
            reason,
            cause,
          })
        return relayFolderLiveDiff({
          identity: {
            personId: input.task.identity.personId,
            spaceId: input.task.identity.spaceId,
            taskId: input.task.taskId,
            attemptId: input.attemptId,
            bindingRevision: input.bindingRevision ?? 0,
            workspace: {
              folderId: Schema.decodeUnknownSync(SpaceFolderIdSchema)(
                copy.folderId,
              ),
              workspaceId: Schema.decodeUnknownSync(FolderWorkspaceIdSchema)(
                copy.copyId,
              ),
              generation: 1,
              baseVersionRef: copy.base.version,
            },
          },
          observations: runtime.watchCopyLiveDiff(input.ownerPrincipal, copy),
          publish: publishTransient,
          onFailure: (reason, cause) => report(reason, failureChain(cause)),
        }).pipe(
          Effect.catchCause((cause) => {
            const failure = Cause.squash(cause)
            return Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : report(
                  failure instanceof Error ? failure.message : String(failure),
                  failureChain(
                    failure instanceof Error ? failure : String(failure),
                  ),
                )
          }),
          Effect.forkIn(scope),
          Effect.asVoid,
        )
      })
    const copies = yield* liveCopiesOf(input.holderTaskId).pipe(
      Effect.provideService(SqliteGatewayDatabase, input.database),
    )
    yield* Effect.forEach(copies, watch, { discard: true })
    yield* Stream.fromSubscription(made).pipe(
      Stream.filter((copy) => copy.taskId === input.holderTaskId),
      Stream.mapEffect((copy) =>
        liveCopy({
          taskId: input.holderTaskId,
          folderId: copy.folderId,
          attemptId: null,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, input.database)),
      ),
      Stream.runForEach((copy) => (copy === null ? Effect.void : watch(copy))),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "An edit copy the Task made during this turn is not relayed live.",
          { attemptId: input.attemptId, cause: Cause.pretty(cause) },
        ),
      ),
      Effect.forkIn(scope),
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "The Task's edit copies are not relayed live this turn.",
        { attemptId: input.attemptId, cause: Cause.pretty(cause) },
      ),
    ),
  )
}

type HarnessSessionKernelServices =
  | Exclude<
      Effect.Services<ReturnType<typeof openHarnessSession>>,
      RunnerCallableInvocationService
    >
  | Effect.Services<ReturnType<typeof prepareSpaceMcpUnlessConfigured>>
  | SqliteGatewayDatabase

export const harnessSessionsLayer = Layer.effect(
  HarnessSessions,
  Effect.gen(function* () {
    const pluginArtifactHostCalls = yield* PluginArtifactHostCallService
    const configuredPluginArtifactHost =
      yield* Effect.serviceOption(PluginArtifactHost)
    const pluginArtifactHost = Option.isSome(configuredPluginArtifactHost)
      ? configuredPluginArtifactHost.value
      : yield* PluginArtifactHost.pipe(
          Effect.provide(
            pluginArtifactHostLayerWithResourceGovernance({
              hostCallService: pluginArtifactHostCalls,
            }),
          ),
        )
    const services: HarnessSessionServices = {
      heldAccounts: yield* makeHeldAccounts,
      hostRpcContext: yield* Effect.context<
        Crypto.Crypto | RunnerSpaceProjectionServices
      >(),
      pluginArtifactHost,
      pluginArtifactHostCallHandler: pluginArtifactHostCalls.handle,
      hostOperationContext:
        yield* Effect.context<DistributionRunnerHostOperationServices>(),
      mcpCallServices: yield* Effect.context<McpToolCallServices>(),
      remoteMcp: yield* Effect.serviceOption(CellEgressRemoteMcp),
      repositoryAccounts: yield* Effect.serviceOption(RepositoryAccounts),
      liveRelayFailures: new Map(),
    }
    const listingPlaces = yield* Effect.serviceOption(TaskPlaces)
    const spaceStore = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isSome(listingPlaces) && Option.isSome(spaceStore)) {
      const spaceSlugOf = (spaceId: string) =>
        resolveSpaceOwner(spaceId).pipe(
          Effect.provideService(SqliteGatewayDatabase, spaceStore.value),
          Effect.map((space) => space.spaceSlug),
        )
      yield* listingPlaces.value.toolsWith({
        places: (input) =>
          Effect.gen(function* () {
            const spaceSlug = yield* spaceSlugOf(input.spaceId)
            const listed = yield* Effect.forEach(
              input.places,
              (place) =>
                placeToolServers({
                  personId: input.personId,
                  services: services.mcpCallServices,
                  spaceSlug,
                  spaceId: input.spaceId,
                  taskId: input.taskId,
                  off: place.off,
                  webAccess: place.webAccess,
                  place: place.declaration,
                }).pipe(
                  Effect.map(
                    (servers) =>
                      [
                        place.placeId,
                        {
                          groups: servers.toolCounts.map((server) =>
                            server.tools === null
                              ? {
                                  name: server.serverName,
                                  tools: null,
                                  pending: true as const,
                                }
                              : {
                                  name: server.serverName,
                                  tools: server.tools,
                                },
                          ),
                          notHere: servers.unavailable.map((server) => ({
                            name: server.serverName,
                            reason: server.reason,
                          })),
                        },
                      ] as const,
                  ),
                  Effect.option,
                ),
              { concurrency: "unbounded" },
            )
            return new Map(listed.flatMap(Option.toArray))
          }).pipe(Effect.orElseSucceed(() => new Map())),
        gateway: (input) =>
          spaceSlugOf(input.spaceId).pipe(
            Effect.flatMap((spaceSlug) =>
              gatewayToolServers({
                personId: input.personId,
                services: services.mcpCallServices,
                spaceSlug,
                spaceId: input.spaceId,
                taskId: input.taskId,
              }),
            ),
            Effect.map((servers) =>
              servers.map((server) => ({
                name: server.serverName,
                tools: server.tools,
              })),
            ),
            Effect.orElseSucceed(() => []),
          ),
        space: (input) =>
          spaceSlugOf(input.spaceId).pipe(
            Effect.flatMap((spaceSlug) =>
              placeToolServers({
                personId: input.personId,
                services: services.mcpCallServices,
                spaceSlug,
                spaceId: input.spaceId,
                taskId: undefined,
                off: [],
                place: input.declaration,
              }),
            ),
            Effect.map((servers) => [
              ...servers.toolCounts.map((server) => ({
                serverId: server.serverId,
                name: server.serverName,
                tools: server.tools,
              })),
              ...servers.unavailable.map((server) => ({
                serverId: server.serverId,
                name: server.serverName,
                tools: null,
                cannot: server.reason,
              })),
            ]),
            Effect.orElseSucceed(() => []),
          ),
      })
    }
    const approver = yield* Effect.serviceOption(AttemptApiApprover)
    const approvalEvents = yield* Effect.serviceOption(GatewayEventBus)
    if (Option.isSome(approver) && Option.isSome(approvalEvents))
      yield* approver.value.install((request) =>
        authorizeOuterPermission({
          eventBus: approvalEvents.value,
          request: {
            personId: request.personId,
            permission: "gateway_api",
            patterns: [canonicalJson(request.call)],
            title: `Gateway API: ${request.operationId}`,
            message: `The agent wants to call ${request.operationId}, a ${request.consequenceClass.replaceAll("_", " ")}.`,
            source: "attempt_api",
            metadata: {
              taskId: request.taskId,
              attemptId: request.attemptId,
              operationId: request.operationId,
            },
          },
        }).pipe(
          Effect.provide(services.hostOperationContext),
          Effect.provide(services.hostRpcContext),
          Effect.catchCause(() =>
            Effect.succeed({
              allowed: false,
              message:
                "The approval for this Gateway API change could not be asked.",
            }),
          ),
        ),
      )
    const kernelContext = yield* Effect.context<HarnessSessionKernelServices>()
    const placesHere = yield* Effect.serviceOption(TaskPlaces)
    const handlesHere = yield* Effect.serviceOption(HandleService)
    const commandPlaceServices = yield* Effect.context<PlaceCopyServices>()
    if (Option.isSome(handlesHere))
      yield* handlesHere.value.setHostRequests({
        classify: (asked) =>
          answerClassifyRequest(asked).pipe(
            Effect.provide(services.mcpCallServices),
            Effect.flatMap((answered) =>
              answered.ok
                ? Effect.succeed(
                    Schema.decodeUnknownSync(Schema.Json)(answered.result),
                  )
                : Effect.fail(new Error(answered.message)),
            ),
          ),
        pluginData: (asked) =>
          answerPluginDataRequest(asked).pipe(
            Effect.provide(services.mcpCallServices),
            Effect.flatMap((answered) =>
              answered.ok
                ? Effect.succeed(
                    Schema.decodeUnknownSync(Schema.Json)(answered.result),
                  )
                : Effect.fail(new Error(answered.message)),
            ),
          ),
      })
    if (Option.isSome(placesHere))
      yield* placesHere.value.wakeServersWith(commandPlaceServices)
    if (Option.isSome(placesHere))
      yield* placesHere.value.serveToolServersWith((asked) =>
        Effect.gen(function* () {
          const refused = (message: string) => ({
            kind: "refused" as const,
            message,
          })
          const task = yield* (yield* TaskQueryService)
            .getTask(asked.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isNone(task))
            return refused(
              `This computer holds no Task ${asked.taskId} to run a tool server for.`,
            )
          const declaration = yield* placesHere.value.declarationOf(
            asked.taskId,
            asked.placeId,
          )
          if (declaration === null)
            return refused(
              `${asked.placeId} could not be read for this Task, so nothing ran there.`,
            )
          const spaceId = task.value.spaceRef.spaceId
          const space = yield* (yield* SqliteGatewayDatabase).db
            .select({ slug: outerUserSpaces.slug })
            .from(outerUserSpaces)
            .where(eq(outerUserSpaces.id, spaceId))
            .get()
          const placeMcp = placeMcpHostFor({
            personId: task.value.identity.personId,
            target: declaration.target ?? "",
            services: services.mcpCallServices,
            runtimePacks: {
              target: declaration.target,
              supplyBoundary: "full_computer",
              locate: yield* capturePluginRuntimePackLocator,
            },
          })
          const offered = yield* placeMcp.servers({
            spaceSlug: space?.slug ?? "",
            spaceId,
            taskId: asked.taskId,
            place: declaration,
          })
          const found = placeToolSpecOf({
            server: { serverId: asked.serverId },
            name: asked.name,
            executions: offered.executions,
            learned: offered.learned,
          })
          if (found.kind === "refused") return refused(found.message)
          if (found.kind !== "plugin")
            return refused(
              `${asked.serverId} is not a plugin's tool server in ${asked.placeId}, so nothing ran.`,
            )
          return {
            kind: "plugin" as const,
            server: found.server,
            turn: latestOwnAttempt(task.value)?.attemptId,
            pack: (
              pack: {
                readonly packId: string
                readonly entrypoint: string
              },
              use: Scope.Scope,
            ) =>
              placeMcp.placePack({
                use,
                serverId: asked.serverId,
                spaceId,
                taskId: asked.taskId,
                packId: pack.packId,
                entrypoint: pack.entrypoint,
              }),
          }
        }).pipe(
          Effect.provide(kernelContext),
          Effect.catchCause((cause) =>
            Effect.succeed({
              kind: "refused" as const,
              message: `This computer could not find the tool server there: ${Cause.pretty(cause).split("\n")[0] ?? ""}`,
            }),
          ),
        ),
      )
    return HarnessSessions.of({
      open: (source) =>
        Effect.gen(function* () {
          const scope = yield* Scope.make()
          const commands = yield* Effect.serviceOption(TaskCommandService)
          const queries = yield* Effect.serviceOption(TaskQueryService)
          const withCommands = Option.isSome(commands)
            ? EffectContext.add(
                kernelContext,
                TaskCommandService,
                commands.value,
              )
            : kernelContext
          const opened = Option.isSome(queries)
            ? EffectContext.add(withCommands, TaskQueryService, queries.value)
            : withCommands
          return yield* openHarnessSession(source, services, scope).pipe(
            Effect.provide(opened),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          )
        }),
      prepareMcp: (input) =>
        prepareSpaceMcpUnlessConfigured(input).pipe(
          Effect.provide(kernelContext),
        ),
      recordHeldAccounts: services.heldAccounts.record,
      runCommand: (asked) =>
        Effect.gen(function* () {
          if (Option.isNone(placesHere))
            return yield* Effect.fail(
              new Error(
                "This computer runs no places, so the command did not run.",
              ),
            )
          const places = placesHere.value
          if (Option.isNone(approvalEvents))
            return yield* Effect.fail(
              new Error(
                "This computer cannot ask before a command, so the command did not run.",
              ),
            )
          const eventBus = approvalEvents.value
          const task = asked.task
          const taskId = task.taskId
          const attemptId = asked.attemptId
          const ranOn = yield* TaskPlaceAuthority.use((authority) =>
            authority.attemptRunsOn(attemptId),
          ).pipe(
            Effect.orElseSucceed(() => undefined),
            Effect.provide(services.hostOperationContext),
          )
          const local = ranOn?.placeId
          const inUse = yield* places.inUse(taskId)
          const placeId =
            inUse === undefined
              ? local === undefined
                ? undefined
                : places.ownPlace(local)
              : inUse.includes("@")
                ? inUse
                : places.ownPlace(inUse)
          if (placeId === undefined)
            return yield* Effect.fail(
              new Error(
                "This command's Task has no place to run it in, so it did not run.",
              ),
            )
          const spaceSlug = Option.isSome(spaceStore)
            ? yield* resolveSpaceOwner(task.spaceRef.spaceId).pipe(
                Effect.provideService(SqliteGatewayDatabase, spaceStore.value),
                Effect.map((space) => space.spaceSlug),
                Effect.orElseSucceed(() => undefined),
              )
            : undefined
          const crashedRun = yield* Effect.cached(
            crashedRunCalls({ taskId, attemptId }).pipe(
              Effect.provide(services.hostOperationContext),
              Effect.orElseSucceed(() => null),
            ),
          )
          const intent = (
            phase: "intent" | "result",
            place: { readonly placeId: string; readonly computerId: string },
          ) =>
            recordRunnerToolIntent({
              taskId,
              attemptId,
              request: { toolCallId: "command", toolName: "run", phase },
              place: { placeId: place.placeId, computerId: place.computerId },
              crashedRun,
            }).pipe(Effect.provide(services.hostOperationContext))
          const references = shellTaskReferences(asked.taskInput)
          const store = spaceStore
          const holderTaskId = task.place?.parentWorkspace
          const adoptionKey = task.origin.metadata?.taskLabel
          if (commandAdoptionKey(adoptionKey) && !holderTaskId)
            return yield* Effect.fail(
              new Error(
                "A command handover requires its original Task workspace. Outer did not start it again.",
              ),
            )
          let intended:
            | { readonly placeId: string; readonly computerId: string }
            | undefined
          const ended = yield* runCommand({
            places,
            services: commandPlaceServices,
            taskId,
            attemptId,
            placeId,
            command: (results) =>
              shellTaskCommand({
                source: asked.source,
                taskInput: asked.taskInput,
                results,
              }),
            judged: asked.source,
            outputName: commandOutputName(task, asked.attemptOrdinal),
            adopt:
              holderTaskId === undefined || !commandAdoptionKey(adoptionKey)
                ? undefined
                : places
                    .adopt({
                      taskId,
                      holderTaskId,
                      command: asked.source,
                      key: adoptionKey,
                    })
                    .pipe(
                      Effect.tap((adopted) =>
                        Option.isNone(adopted) || ranOn === undefined
                          ? Effect.void
                          : intent("intent", ranOn).pipe(
                              Effect.tap(() =>
                                Effect.sync(() => {
                                  intended = ranOn
                                }),
                              ),
                              Effect.ignore,
                            ),
                      ),
                    ),
            files:
              references.length === 0 || Option.isNone(store)
                ? undefined
                : {
                    name: commandFilesName(attemptId),
                    read: Effect.forEach(references, (reference) =>
                      readDependencyResult({
                        task: asked.task,
                        dependency: reference.dependency,
                        ...(reference.value === undefined
                          ? {}
                          : { value: reference.value }),
                      }).pipe(
                        Effect.map((text) => ({
                          name: reference.file,
                          content: new TextEncoder().encode(text),
                        })),
                      ),
                    ).pipe(
                      Effect.provideService(SqliteGatewayDatabase, store.value),
                      Effect.mapError(
                        (cause) =>
                          new Error(
                            `The results this command reads could not be read: ${cause.message}`,
                          ),
                      ),
                    ),
                  },
            judge: {
              local: undefined,
              intend: (place) =>
                intent("intent", place).pipe(
                  Effect.tap((recorded) =>
                    Effect.sync(() => {
                      if (recorded.disposition === "recorded")
                        intended = {
                          placeId: place.placeId,
                          computerId: place.computerId,
                        }
                    }),
                  ),
                  Effect.catchCause(() =>
                    Effect.succeed({
                      disposition: "interrupted" as const,
                      message:
                        "Outer could not record this command before it runs, so it does not run.",
                    }),
                  ),
                ),
              authorize: (judged) => {
                const authorization: Types.Mutable<
                  Parameters<typeof authorizeOuterPermission>[0]
                > = {
                  eventBus,
                  request: {
                    personId: task.identity.personId,
                    permission: judged.permission,
                    patterns: [...judged.patterns],
                    source: "runner_rpc_permission",
                    metadata: {
                      taskId,
                      attemptId,
                      runId: attemptId,
                      toolName: "run",
                      ...(spaceSlug === undefined ? {} : { spaceSlug }),
                    },
                    place: {
                      placeId: judged.place.placeId,
                      computerId: judged.place.computerId,
                      name: judged.place.spoken,
                      ...(judged.asks === undefined
                        ? {}
                        : { asks: judged.asks }),
                    },
                  },
                }
                if (judged.review !== undefined)
                  authorization.review = judged.review
                if (judged.scratch !== undefined)
                  authorization.scratch = judged.scratch
                return authorizeOuterPermission(authorization).pipe(
                  Effect.provide(services.hostOperationContext),
                  Effect.provide(services.hostRpcContext),
                  Effect.orElseSucceed(() => ({
                    allowed: false,
                    message: `${judged.place.name}'s rules could not decide on this command.`,
                  })),
                )
              },
              finish: () => Effect.void,
            },
          })
          const recordedAt = intended
          if (recordedAt !== undefined)
            yield* intent("result", recordedAt).pipe(Effect.ignore)
          return ended
        }),
    })
  }),
).pipe(Layer.provideMerge(runnerLifecycleServiceLive))

function listingReason(input: {
  readonly place: string
  readonly open: boolean
  readonly failed: string | undefined
}) {
  if (input.failed !== undefined)
    return `its tools could not be listed in ${input.place}: ${input.failed}`
  return input.open
    ? `its tools in ${input.place} are being listed now, so the next turn offers them.`
    : `its tools are listed once this Task's work opens ${input.place}, and the turn after that offers them.`
}

type ListedPlace = {
  readonly target: string
  readonly cannot?: unknown
  readonly folders?: unknown
}
