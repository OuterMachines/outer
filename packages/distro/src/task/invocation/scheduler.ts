import { jobReceiptsForTurn } from "#outer/execution-host/declared-job-store"
import { DeclaredJobHost } from "#outer/execution-host/declared-job-peer"
import {
  AgentChildHost,
  type ChildConfirmation,
} from "#outer/task/core/agent-child-host"
import {
  commandAdoptionKey,
  isCommandChildOf,
} from "#outer/task/core/command-child"
import { automaticChild } from "#outer/task/core/agent-child"
import { recordTaskContinuity } from "#outer/execution-host/task-continuity"
import {
  TaskPlaces,
  type TaskStopReach,
} from "#outer/execution-host/task-places"
import { mcpInventoryRevision, OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { broughtHereSinceLastTurn } from "#outer/fleet/task-branch-carry"
import { TaskCarryService } from "#outer/task/carry/task-carry"
import { LeadClients } from "#outer/lead/lead-client"
import {
  adoptCarriedHarnessSession,
  sessionHoldsAttempt,
  recordHarnessSessionFolder,
} from "#outer/fleet/harness-session-carry"
import { placeJobNotices } from "#outer/execution-host/place-job-notices"
import { crashCommandKey } from "#outer/execution-core/crash"
import { startsAgain } from "#outer/task/core/starts-again"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { ExecutorWorkerLoss } from "#outer/place/worker"
import { EXECUTOR_MCP_TOOLS_LEARNED, Executor } from "@outer/processor/executor"
import { memberAccessRevoked } from "#outer/spaces/space-member-access"
import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import {
  COMPUTER_REMOVED_MESSAGE,
  StartRefusedOnRemovedComputer,
  removedFromPersonHere,
} from "#outer/computers/removed-computer-starts"
import { OuterUsersRepository } from "#outer/users/repository"
import { taskSteeringTurnId } from "#outer/task/core/task-steering-turn"
import {
  StandingPlaceNotUp,
  TaskPlacePreparation,
  type TaskPlaceSpacePlan,
} from "#outer/place/preparation"
import { TaskPlaceRuntime } from "#outer/place/runtime"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
  removedComputersAmong,
} from "#outer/computers/pairing-repository"
import {
  computersOfAMerge,
  dependencyMergesHere,
  type FolderServices,
  newestFoldersHere as newestSpaceFoldersHere,
} from "#outer/task/invocation/newest-folders-here"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import { gatewayUpdateProbation } from "#outer/gateway/update-probation"
import { gatewayStoodDown } from "#outer/fleet/gateway-instance"
import {
  MessageFileStore,
  type MessageFileStoreApi,
} from "#outer/conversation/message-file-store"
import { RUNNER_ATTACHED_FILES_DIRECTORY } from "@outer/invocation-runtime-protocol"
import {
  copyMessageFilesIntoPlace,
  fetchMissingMessageFiles,
  placeMessageFilesIn,
} from "#outer/conversation/task-message-files-copy"
import {
  attachedFileLines,
  messageFilePath,
  messageFilesShown,
  type MessageFile,
  type TurnAttachedFile,
} from "#outer/conversation/turn-attachments"
import {
  placeCannot,
  SPACE_HAS_NO_PLACE_LINE,
} from "@outer/gate/contracts/space-places"
import {
  placesWaitedOn,
  placesWaitOrigin,
  placesWaitRequest,
  placesWaitTurnText,
} from "#outer/task/invocation/places-wait"
import {
  forwardedTurnBody,
  turnForwarding,
  turnMessageIdLines,
  turnPlaceShift,
  turnRunsHereLine,
} from "#outer/conversation/turn-text"
import {
  compareCanonicalText,
  sameCanonicalJson,
} from "@outer/utils/canonical-json"
import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import {
  copyRetiredSince,
  liveCopiesOf,
} from "#outer/folders/copy-on-edit/copies"
import { recordTurnEndReply } from "#outer/execution-core/turn-end-requests"
import {
  openSettledMergeHub,
  waitingMergesOf,
} from "#outer/folders/waiting-merges"
import {
  addedToReport,
  addsToReport,
  placesAwayText,
  unmergedDroppedText,
  unmergedKeptText,
  unmergedTurnText,
} from "#outer/task/core/merge-turns"
import { tellConversationOfMerge } from "#outer/task/core/merge-raise"
import {
  attemptResultText,
  heldByCrash,
  holdsLatestResult,
  isDoneTask,
  isStoppedTask,
  latestOwnAttempt,
  stopBeforeFirstRunIdempotencyKey,
} from "#outer/task/core/progress"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { compactionOnReturnOf } from "#outer/task/core/conversation-cache"
import { isManagerComputerRunnerProfile } from "#outer/execution-host/manager-computer-runner"
import { offeredPromptPlace } from "#outer/instruction/plugin-sections"
import { PlacesPeerLink } from "#outer/execution-host/places-peer-link"
import { workArrivedInSpace } from "#outer/spaces/space-startup"
import {
  followingRecord,
  declarationKeepsRoot,
  type DeclaredRootRecord,
} from "#outer/spaces/declared-root-follow"
import { declarationInTaskRules } from "#outer/spaces/declared-root-law"
import { PluginDeclareHost } from "#outer/spaces/space-declarations"
import { AccountSettingsReader } from "#outer/users/account-files"
import { JournalReader } from "#outer/journal/read"
import {
  ATTEMPT_INPUT_WORKSPACE_ISOLATION_KEY,
  declaredWorkspaceStrategy,
} from "@outer/gate/contracts/workspace"
import {
  ConversationReader,
  ConversationJournalError,
  journalEntryEvidenceRef,
  restoredConversationOf,
  taskTurnIds,
} from "#outer/conversation/conversation-reader"
import { stopAskedFrom } from "#outer/task/core/addressed-commands"
import { initialTaskTurn } from "#outer/task/projections/submission"
import { finalModelCallOf } from "#outer/task/invocation/runtime/invocation-output-evidence"
import { makeIdleShutdownGate } from "#outer/task/invocation/idle-shutdown-gate"
import { taskBlocksUserRuntimeRefresh } from "#outer/runtime/refresh-queue-gate"
import { HostStopping } from "@outer/invocation-kernel/scheduler/programs/runtime-supervision"
import {
  makeSpacePlans,
  type SpacePlan,
} from "#outer/task/invocation/space-plans"
import {
  attemptHarnessApproval,
  checkedPlaceSettings,
} from "#outer/runtime/services/permission-authorization"
import type {
  EffectiveWebAccess,
  HarnessApproval,
} from "@outer/gate/contracts/space-place-permission"
import {
  tableReadFamily,
  type WatchedWrites,
} from "#outer/database/table-read-cache"
import { managedPolicyRevision } from "#outer/managed-policy/policy-revision"
import { pluginDataRevision } from "#outer/plugins/plugin-data"
import { mcpToolsRevision } from "#outer/runtime/services/mcp-run-preflight"
import {
  TaskSelection,
  type TaskSelectionSubject,
} from "#outer/task/core/task-selection"
import {
  folderBaseMovesBetween,
  harnessStartOf,
  type HeldSelection,
  heldSelectionOf,
  type MissingForStart,
  planDefinitionOf,
  planKeyOf,
  planStart,
  type PlannedStart,
  type UnplacedStart,
} from "#outer/task/invocation/scheduler-internal/start-plan"
import { recordTaskRead } from "#outer/task/core/read-restriction"

import { SpaceProjectionService } from "@outer/gate"

import {
  type Attempt,
  type AttemptOutputDeliverable,
  type AttemptStartInput,
  type ResolvedAttemptStartInput,
  attemptKindTakesWorkspaceGrant,
} from "@outer/gate/contracts/invocation"
import {
  decodeAttemptInputPlace,
  type PlaceCheckRefusal,
  PlaceCheckRefusalSchema,
  placeKey,
  type TaskPlaceChoice,
  type TaskPlaceEntry,
} from "@outer/gate/contracts/place"
import {
  type SpaceFolder,
  SpaceFolderIdSchema,
  SpaceFolderSpaceIdSchema,
  TaskFolderBindingSetSchema,
} from "@outer/gate/contracts/space-folders"
import { NativeManagedFileTreeKindMetadata } from "#outer/folders/kind-registry"
import {
  type AttemptSettlement,
  CARD_RAISED_SOURCE,
  isTerminalTaskStatus,
  PLACE_JOB_SOURCE,
  HANDLE_NOTIFY_SOURCE,
  RULES_REFUSED_SOURCE,
  type TaskAttemptRef,
  TaskDependencyInputSchema,
  type TaskEvidenceRef,
  type TaskRecord,
  type TaskTurn,
  type TaskView,
  UNMERGED_SOURCE,
} from "@outer/gate/contracts/task"
import type { TaskTenancyOwnerBinding } from "@outer/gate/contracts/task-tenancy-owner"
import { taskExecutorDeclares } from "@outer/gate/contracts/task-execution"
import {
  resolveSqliteGatewayDatabasePath,
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  HarnessSessions,
  type PlaceRanOn,
  type HarnessSession,
} from "#outer/task/invocation/harness-sessions"
import { HarnessTurns } from "#outer/task/invocation/scheduler-programs/harness-turn"
import { consumedTurnText } from "#outer/task/invocation/scheduler-internal/turn-input"
import { turnPromptOf } from "#outer/task/ingress/turn-prompt"
import { DelegatedTaskAuthority } from "#outer/spaces/subtree/delegated-authority"
import { answeredFilesOf } from "#outer/conversation/task-answered-files"
import { taskMessageFiles } from "#outer/conversation/task-message-files"
import { forkedTurnsPrompt } from "#outer/task/composition/forked-turns"
import { resolvePreparedProcessorExecutorClass } from "#outer/task/invocation/runtime/processor-discovery"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { taskRuntimeTenancy } from "#outer/task/invocation/runtime/task-runtime-context"
import { isLiveCallHarness } from "#outer/task/ingress/live-call-harness"
import type {
  PreparedTaskPlace,
  PreparedTaskExecution,
  TaskPlaceHandle,
} from "#outer/place/runtime"
import {
  foundItsSessionGone,
  gaveUpItsSession,
  lostItsHost,
  learnedItsMcpTools,
  missedItsStartDeadline,
  refusedToResume,
  RUNNER_START_RETRIED,
} from "#outer/place/resumed-turn"
import {
  type CredentialMisses,
  credentialGaveUpSummary,
  credentialRetryReason,
  credentialUnreadableCause,
  credentialWasUnreadable,
  MODEL_CREDENTIAL_UNREADABLE,
  nextCredentialRetry,
} from "#outer/model-egress/credential-unreadable"
import { settlementDiagnostic } from "#outer/task/invocation/scheduler-internal/settlement-diagnostic"
import {
  openPlaceReleasedHub,
  TaskPlaceRepository,
} from "#outer/place/repository"
import { PlaceRecoveryService } from "#outer/place/recovery-service"
import {
  ExecutionCoreCannotResume,
  ExecutionCoreCommit,
  ExecutionCorePlaceError,
  ExecutionCorePlaces,
  ExecutionCoreExecutorRefused,
  ExecutionCoreComputer,
  ExecutionCoreRefusal,
  ExecutionCoreStoreError,
  ExecutionCoreTaskError,
  ExecutionCoreTasks,
  type Acquired,
  type AttemptEnded,
  type AttemptRow,
  type HandIn,
  type ReleasedAfter,
  type ConsumedInput,
  type CutOffCall,
  type ExecutorTurn,
  type GrantRow,
  type HarnessSessionOrigin,
  type InstanceProcess,
  type Placement,
  type ResumedSession,
  type SubtreeTask,
  type TurnResult,
  type WaitingReason,
} from "#outer/execution-core/ports"
import {
  accept as acceptExecutionAttempt,
  acceptEvent,
  acceptTurn,
  startHeldByCrash,
  steerRefused,
  steerUntaken,
  type AcceptDecision,
  type TurnAccepted,
} from "#outer/execution-core/accept"
import { failLive, runWaiting, TAKE_ON_AGAIN } from "#outer/execution-core/run"
import { UNPLACED_PLACE } from "#outer/execution-core/plan"
import { dependentsOf } from "#outer/execution-core/dependencies"
import {
  cancel as cancelExecutionTask,
  stop as stopExecutionTask,
} from "#outer/execution-core/stop"
import {
  closeIdleInstances,
  recover as recoverExecutionCore,
} from "#outer/execution-core/recover"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import {
  messagesSentByAttempts,
  keptTurnTold,
  setAsideAnswersTo,
  sentBeforeItEnded,
} from "#outer/conversation/attempt-sent-messages"
import { Journal } from "#outer/journal/journal"
import {
  type HarnessContextCarry,
  rebuildHarnessContext,
  rebuildHarnessContextAhead,
  recordIdleHarnessHead,
} from "#outer/execution-core/harness-context"
import {
  consumedInputsOfAttempt,
  consumeHanded,
  dropIdleInstance,
  holdInstance,
  lastAttemptsOf,
  stoppedLatestAttemptsFor,
  noteInstanceProcesses,
  queuedSteersOf,
  attemptIsLive,
  readAttempt,
  readInstances,
  recordAttemptPlan,
  recordAttemptSession,
  recordAttemptWaited,
  releasePickUpsOfStoppedInstances,
  recordAttemptSelection,
  takeQueuedSteers,
  turnsFor,
  returnStartInputs,
  returnTurnsAReplyDidNotAnswer,
  turnsTakenBy,
  startInputsOf,
  queueInput,
  lastRanAttempt,
  liveAttemptOf,
  hasUnreadInputs,
  latestAttemptOf,
} from "#outer/execution-core/rows"
import {
  hasCancelledTurnEndSettle,
  TURN_END_SETTLE_CANCELLED_NOTICE,
  turnEndRequestOf,
} from "#outer/execution-core/turn-end-requests"
import {
  consumedInputsOf,
  executorOutcomeOf,
} from "#outer/task/invocation/scheduler-internal/core-attempt"
import {
  hostPlaceTarget,
  observeLocalProcessBirth,
  heldByLocalPlaces,
  markLocalPlacesStopping,
  signalLocalProcess,
} from "@outer/services/host-process"
import { endDescendantsOf } from "@outer/process-environment/process-tree"
import { gatewayIsStopping } from "#outer/runtime/gateway-started"
import {
  keptCallSaid,
  keptCallsEnded,
  keptCallsRunning,
  LocalPlacesKeptNotices,
} from "#outer/local-places/keeper"
import { ResourceMeterService } from "#outer/task/resources/meter"
import {
  outerTaskBudgetSpent,
  TASK_BUDGET_PAUSED,
} from "#outer/database/task-tree-budget-schema"
import {
  budgetRefusalOfDiagnostics,
  taskLimitStopSummary,
} from "#outer/model-egress/budget-refusal"
import {
  outgrownAttemptGrant,
  spentFigureOf,
  spentTaskBudget,
  type TaskBudgetFigure,
  taskBudgetFigures,
  taskBudgetPausedSummary,
  taskBudgetRaisedSummary,
} from "#outer/task/resources/task-budgets"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  LoadedPlugins,
  LoadedPluginsBinding,
  placeTaskPluginCopies,
} from "#outer/plugins/loaded-plugins-service"
import { type SettlementFailureClass } from "@outer/settlement"
import {
  PlaceStartFailed,
  failedToStart,
  START_FAILED,
  startFailureSummary,
  NEXT_PLACE_IS_DEFAULT,
  NO_PLACE_LEFT,
} from "#outer/execution-host/place-start"
import { and, eq, gte, inArray } from "drizzle-orm"
import {
  executionAttempts,
  executionDependencies,
  executionInputs,
} from "#outer/execution-core/schema"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Queue,
  Random,
  Ref,
  Result,
  Schedule,
  Schema,
  Scope,
  Stream,
  type Types,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { SubstrateLeaseService } from "@outer/gate/substrate"
import { readRestoredFrom } from "#outer/database/substrate-restore-admission"
import { Path } from "effect/Path"
import { taskHasLiveAttempt } from "#outer/task/triggers/task-triggers"
import { RequestTaskService } from "#outer/task/core/request-task"
import {
  cardCommandKey,
  cardRaisedText,
  type RaisedCard,
} from "#outer/task/core/card-wake"
import { takesQuestionTurn } from "#outer/task/core/question-rise"
import { raiseFromRun } from "#outer/task/core/raise-routing"
import { withdrawStaleTaskRaiseInputs } from "#outer/task/core/raise-turn-status"
import {
  raiseUnstarted,
  releaseUntilStarted,
} from "#outer/task/invocation/scheduler-internal/committed-release"
import { openTaskErasureHub } from "#outer/task/persistence/task-erasures"
import {
  rulesRefusedCommandKey,
  rulesRefusedText,
} from "#outer/task/core/rules-refused"
import {
  afterGoalPrompt,
  recoveryPrompt,
  goalPrompt,
  toldOnMove,
  releasedStartText,
} from "#outer/task/invocation/scheduler-internal/released-start"
import {
  awaitsFirstStart,
  makeReleasePorts,
  RELEASED_DISPLAY_GROUP,
} from "#outer/task/invocation/scheduler-internal/release-ports"
import {
  commitReleasing,
  release as coreRelease,
  releaseHandingOn,
  releaseInCommit,
} from "#outer/execution-core/release"
import { releasedResultsOf } from "#outer/task/core/dependency-gates"
import { callEndOf, callEndTurnId } from "#outer/task/core/call-end"
import type { TaskDependencyResult } from "@outer/invocation-kernel/scheduler/internal/task-dependencies"
import { TaskPromptToolCatalogService } from "#outer/task/ingress/prompt-tool-catalog"
import {
  forgetRunnerWait,
  holdModelCallsUntilStopped,
  interruptActiveRunner,
  nextRunnerToolResult,
  runnerActive,
  RunnerPlaceInactiveError,
  runnerReady,
  runnerTakesSteers,
  runnerSteerSent,
  steerActiveRunner,
  type RunnerFileSource,
} from "#outer/task/invocation/runtime/place-runner-service"
import {
  ExecutionSurfaceSelectionService,
  AttemptSchedulerService,
  type AttemptSchedulerServiceApi,
  type IdleCompaction,
  type MessageAccepted,
  type MessageInput,
} from "#outer/task/invocation/scheduler-contracts"
import {
  dependencyHandInCommandKey,
  dependencyResultFields,
  dependencyHandInText,
  makeAttemptId,
  preserveAttemptEnvelope,
  taskPromptStartInput,
} from "#outer/task/invocation/scheduler-internal/attempt-input"
import {
  AttemptRuntimePackBindingService,
  type LeftOutFolder,
  unusableBoundFolders,
} from "#outer/task/invocation/runtime/runtime-pack-binding"
import { makeAttemptPromptProgram } from "#outer/task/invocation/scheduler-programs/attempt-prompt"
import {
  type AttemptPlacementRequest,
  makeAttemptPlacementRequest,
  makeHarnessSessionCommit,
} from "#outer/task/invocation/scheduler-programs/attempt-admission"
import { retryFleetPeerBackpressure } from "#outer/fleet/peer-backpressure"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import type {
  SkippedPlace,
  WaitForHost,
} from "#outer/execution-host/surface-selection-service"
import { childSentMarks } from "#outer/task/core/sent-marks"
import { ExecutionHostedRunnerService } from "#outer/execution-host/runner-host"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import { spaceRuntimeContextRevision } from "#outer/task/invocation/runtime/space-runtime-context-revision"
import { ActiveGatewayPluginRuntimeSourcesRevisionService } from "#outer/plugins/source-revision"
import { bindSpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-binding"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import { EffectiveSkillManifestAdmissionService } from "#outer/task/invocation/effective-skill-manifest"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { AttemptProvisionAuthority } from "#outer/task/invocation/attempt-provision-authority"
import {
  recordValue,
  stringFromAttemptInput,
  valueFromAttemptInput,
} from "#outer/task/invocation/scheduler-internal/coerce"
import { mergeEvidenceRefs } from "#outer/task/invocation/scheduler-internal/evidence-refs"

import { classifySchedulerFailure } from "#outer/task/invocation/scheduler-internal/failure-classification"
import {
  INFRASTRUCTURE_FAILED,
  runtimeBoundaryFailure,
} from "#outer/task/invocation/scheduler-internal/runtime-boundary-failure"
import {
  STARTED_AGAIN_KEPT_MS,
  type StartedAgain,
  withCarried,
} from "#outer/task/invocation/scheduler-internal/started-again"
import {
  type EndedWait,
  endedWaitOf,
  endedWaitClosing,
  triggerWaitClosing,
  waitEndedSettlement,
} from "#outer/task/core/request-wait"
import { waitsOnTriggers } from "#outer/task/triggers/task-wait"
import { forgetJournalSubjectReads } from "#outer/journal/journal-read-cache"
import {
  harnessGaveUpTransiently,
  PROVIDER_CONTINUATIONS_KEPT_MS,
  PROVIDER_CONTINUES_AFTER_MS,
  PROVIDER_TRANSIENT_CONTINUES,
  type ProviderContinuation,
  providerContinuationReason,
  providerContinuationTurn,
} from "#outer/task/invocation/scheduler-internal/provider-continuation"
import { turnOutputMutation } from "#outer/task/ingress/target-admitted-task"
import { sha256Hex } from "#outer/crypto/hash"
import { outerTaskCancellationIntents } from "#outer/database/task-cancellation-schema"
import { AttemptWakes, EVERY_WAIT } from "#outer/execution-host/attempt-wakes"
import { RuntimePackAcquisitionService } from "#outer/runtime-packs/acquisition"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { FORWARDED_TURN_SOURCE } from "#outer/conversation/turn-text"
import { isJoinedPlaceProvider } from "#outer/joined-places/provider"
import { joinedPlaceStateIn } from "#outer/joined-places/place"
import { SpaceOwnPlaceRevisions } from "#outer/execution-host/space-own-places"
import { TaskHolders } from "#outer/lead/task-holders"
import { TaskHolderUnknown } from "#outer/journal/person-command"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { survivingARound } from "#outer/effect/surviving-round"
import { describeHostWait } from "#outer/execution-host/host-wait-question"
import type { WaitedHost } from "#outer/execution-host/host-wait-kinds"
import {
  LastRanAttemptReads,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import {
  spaceArchived,
  spaceArchivedMessage,
  TaskHeldInArchivedSpace,
  taskHeldInArchivedSpace,
} from "#outer/spaces/space-archive"
import { TaskRunsOnAnotherComputer } from "#outer/execution-host/task-runs-elsewhere"
import { unnamedByRootGraph } from "#outer/roots/graph-revision-row"
import {
  makeVmTimeClocks,
  meterVmTime,
  vmMeteringStepSeconds,
} from "#outer/execution-host/vm-time-budget"
import {
  localRoomLeft,
  SurfacePlacementRepository,
} from "#outer/execution-host/surface-placement-repository"
import { UserBudgetLedgerService } from "#outer/task/resources/user-budget-ledger"
import { UserBudgetPolicyService } from "#outer/task/resources/user-budget-policy-service"
import {
  heldUnderStop,
  modelRefusalIn,
  selectionNotWarm,
  taskStartRefused,
  TaskPluginCopyUnavailable,
  TaskWaitsForFolder,
  dependencyMergeWaits,
  type TaskStartRefused,
} from "#outer/task/invocation/start-refusal"
import { reviewedRequestOf } from "#outer/task/core/request-review"
import {
  type ProgramTaskInput,
  programTurnOf,
  shellProgramOf,
} from "#outer/task/core/program-source"
import {
  type CommandEnded,
  commandEndedSummary,
  commandSucceeded,
} from "#outer/task/invocation/command-run"
import { hasLiveAttempt } from "#outer/execution-host/computer-ask"
import {
  openWorkspaceChildren,
  workspaceChildrenNotice,
} from "#outer/execution-host/parent-workspace"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { ProviderCredentialCatalog } from "#outer/credentials/provider-credential-catalog"

import { TaskService } from "#outer/roots/service"
import {
  type GatheredSettlement,
  noSettlementGathered,
  outsideTaskLeases,
  SettlementGathered,
  TaskCommandPolicyError,
  TaskCommandService,
} from "#outer/task/commands/service"
import {
  awayGivenUp,
  awayGivenUpKey,
  awayStopKey,
  stoppedForAway,
} from "#outer/task/core/away-stop"
import { cutOffByTakeOver } from "#outer/execution-core/take-over"
import {
  afterSqliteTransactionCommit,
  afterSqliteTransactionRollback,
  catchUnlessRunAgainOutside,
  outsideSqliteTransaction,
  withoutSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  DISK_FULL_DETAIL,
  diskIsFull,
  volumeIsNearlyFull,
} from "#outer/database/disk-full"
import { TaskReferenceResolverService } from "#outer/task/composition/reference-resolution"
import {
  SchedulerEntityNotFoundError,
  SchedulerLifecycleError,
  SchedulerProviderDispatchError,
  SchedulerReceiptConflictError,
  TaskAttemptAlreadyRunningError,
  schedulerAttemptCompletionFailureFirstLine,
  TaskStopRefusedError,
  TaskSteeringRefusedError,
  type TaskShellError,
} from "#outer/task/errors"
import { ContentObjects } from "#outer/content-objects/content-objects"
import { recordTaskArtifact } from "#outer/task/artifacts/record-task-artifact"
import { taskArtifactEvidenceRef } from "#outer/task/artifacts/task-artifacts"
import { readTaskReadersOfPolicy } from "#outer/task/queries/callables"
import { TaskQueryService } from "#outer/task/queries/service"
import { HandleService } from "#outer/handles/service"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { TaskAttemptRunProfileService } from "#outer/task/invocation/run-profile"
import {
  idempotentAttemptIdOf,
  scheduleSemanticInputDigest,
} from "#outer/task/invocation/scheduler-programs/admission"
import type { ScheduledAttempt } from "@outer/invocation-kernel/scheduler/ports/admission"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import { harnessAttemptView } from "#outer/task/invocation/scheduler-internal/harness-attempt-view"
import { AttemptCancellationProgram } from "@outer/invocation-kernel/scheduler/programs/cancellation"
import { AttemptConversationEvidenceProgram } from "#outer/task/invocation/scheduler-programs/conversation-evidence"
import { taskAttemptRefFromAttempt } from "@outer/invocation-kernel/scheduler/programs/task-attempt-ref"
import {
  type AdmittedAttemptProviderResult,
  admitAttemptProviderResult,
} from "#outer/task/invocation/scheduler-programs/provider-dispatch"
import { AttemptSettlementProgram } from "#outer/task/invocation/scheduler-programs/settlement"
import { TurnRecordProgram } from "#outer/task/invocation/scheduler-programs/turn-record"
import {
  recordedTriggerEvents,
  triggerEventPrompts,
  triggerEventsHeard,
} from "#outer/task/triggers/task-triggers"
import { makeAttemptSchedulerMutableRuntimeState } from "#outer/task/invocation/scheduler-programs/runtime-supervision"
import { OuterRuntimeLifecycleReadiness } from "#outer/runtime/services/runtime-lifecycle-readiness"
import {
  prebuildSpaceVmSetups,
  standingPlaceWait,
} from "#outer/vm-setup/attached-places"
import { keptOutdatedBySetup, setupWaitFor } from "#outer/vm-setup/service"
import { explainPlaceWait } from "#outer/execution-host/place-wait"
import type { SandboxMcpRunFields } from "#outer/task/invocation/runtime/sandbox-mcp-run-fields"
import { makeWeighedCache } from "#outer/util/weighed-cache"

export {
  ExecutionSurfaceSelectionService,
  type ExecutionSurfaceSelectionServiceApi,
  AttemptSchedulerService,
  type AttemptSchedulerServiceApi,
  type TaskCallableInvocationOutput,
  TaskCallableInvocationService,
  type TaskCallableInvocationServiceApi,
  taskCallableInvocationUnavailableLayer,
} from "#outer/task/invocation/scheduler-contracts"
import * as Crypto from "@outer/utils/crypto"
export { taskAttemptRefFromAttempt } from "@outer/invocation-kernel/scheduler/programs/task-attempt-ref"

export function taskCancellationCommandKey(input: {
  readonly taskId: string
  readonly commandKey?: string
}) {
  return input.commandKey === undefined
    ? `task-cancel:${input.taskId}`
    : `task-cancel:${input.commandKey}`
}

function canceledKeyOf(commandKey: string, taskId: string) {
  return `${commandKey}:${taskId}`
}

export function canceledTaskCommandKey(input: {
  readonly taskId: string
  readonly commandKey: string
}) {
  return canceledKeyOf(taskCancellationCommandKey(input), input.taskId)
}

type KeptInstance = {
  readonly workspaceComputerId: string
  readonly digest: string
  readonly placeId: string
  readonly planKey: string | null
  readonly processes: ReadonlyArray<InstanceProcess>
  readonly since: string
}

type HeldTurnPlan = {
  readonly liveCall: boolean
  readonly space: SpacePlan
  readonly selection: HeldSelection | null
}

const forgetUntilRollback = <V>(
  database: SqliteGatewayDatabaseService,
  held: Map<string, V>,
  label: string,
  key: string,
) =>
  Effect.gen(function* () {
    const value = held.get(key)
    if (value === undefined) return
    held.delete(key)
    yield* afterSqliteTransactionRollback(
      Effect.sync(() => {
        if (!held.has(key)) held.set(key, value)
      }),
      database,
      `scheduler-forgotten:${label}:${key}`,
    )
  })

const keepUntilRollback = <V>(
  database: SqliteGatewayDatabaseService,
  held: Map<string, V>,
  label: string,
  key: string,
  value: V,
) =>
  Effect.gen(function* () {
    held.set(key, value)
    yield* afterSqliteTransactionRollback(
      Effect.sync(() => {
        if (held.get(key) === value) held.delete(key)
      }),
      database,
      `scheduler-kept:${label}:${key}`,
    )
  })

const TABLES_A_TURN_STAMP_HOLDS: ReadonlySet<string> = new Set([
  "outer_tasks",
  "outer_execution_attempts",
  "outer_records",
])

const tablesNotInTheStamp: WatchedWrites = (tables) =>
  new Set([...tables].filter((table) => !TABLES_A_TURN_STAMP_HOLDS.has(table)))

const decodeDependencyResults = Schema.decodeUnknownOption(
  Schema.Struct({
    dependencyResults: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
)

const noDependencyResults = (start: AttemptStartInput) =>
  Option.match(decodeDependencyResults(start.input), {
    onNone: () => false,
    onSome: (decoded) => (decoded.dependencyResults?.length ?? 0) === 0,
  })

const heldTurnPlans = tableReadFamily<HeldTurnPlan>(512, tablesNotInTheStamp)
const heldTurnApprovals = tableReadFamily<HarnessApproval | undefined>(
  512,
  tablesNotInTheStamp,
)
const HELD_PLAN_ATTEMPTS_KEPT = 4096
const TAKING_UP_SHOWN_AFTER_MS = 1_000
const TAKING_UP_STATEMENT =
  "Waiting for what this Task did on another computer to reach this computer, and the turn starts once it is here."
const KEPT_INSTANCES = 256
const INSTANCES_ENDED_AT_ONCE = 8

type HandedIn = {
  readonly start: AttemptStartInput
  readonly planned: PlannedStart | UnplacedStart
  readonly viewOwed: boolean
}

type HarnessHandedIn = {
  readonly start: AttemptStartInput
  readonly planned: PlannedStart
}

function harnessHandedIn(
  handed: HandedIn | undefined,
): HarnessHandedIn | undefined {
  return handed === undefined || "unplaced" in handed.planned
    ? undefined
    : { start: handed.start, planned: handed.planned }
}

function harnessSessionKey(taskId: string, digest: string) {
  return `harness-session:${taskId}:${digest.replace(/^sha256:/u, "")}`
}

function preparationSpacePlanOf(
  space: SpacePlan,
): TaskPlaceSpacePlan | undefined {
  return space.rulesVersionId === null || space.llmCatalog === null
    ? undefined
    : {
        runtimeContext: space.runtimeContext,
        rulesVersionId: space.rulesVersionId,
        defaults: space.defaults,
        catalog: space.llmCatalog.catalog,
      }
}

const StoppedBeforeFirstRun = Context.Reference<TaskAttemptRef | null>(
  "@outer/distro/StoppedBeforeFirstRun",
  { defaultValue: () => null },
)

const encodeTaskFolderBindingSet = Schema.encodeSync(TaskFolderBindingSetSchema)

const decodePlaceRefusal = Schema.decodeUnknownOption(PlaceCheckRefusalSchema)

const decodeDeliveredResults = Schema.decodeUnknownOption(
  Schema.Struct({
    dependencyResults: Schema.Array(Schema.Struct({ taskId: Schema.String })),
  }),
)

class SetupNotBuilt extends Data.Class<{ readonly reason: string | null }> {}
const START_DEADLINE_RETRY_MS = [5_000, 15_000, 45_000]
const START_DEADLINE_MISSES_KEPT_MS = 10 * 60 * 1_000
const TREE_SPENT_POLL_MS = 2_000
const SESSION_GONE_RESTARTS_KEPT_MS = 60 * 1_000
const LATE_MCP_LISTING_KEPT_MS = 5 * 60 * 1_000
const SESSION_AHEAD_TRIES = 3
const GOAL_HELD_IN_SESSION =
  "The run before this one stopped before it finished, and this run goes on with the Task from where this conversation is."
const CARRIED_CONTEXTS = 8
const SESSION_AHEAD_RETRY = Duration.seconds(1)
const LAPSED_OFFER_TRIED_AGAIN_AFTER = Duration.seconds(1)
const IDLE_COMPACTION_BOUND = Duration.minutes(3)
const COMPACTION_STOPPED_WITHIN = Duration.seconds(10)

function idleCompactionSkipped(
  reason: Extract<IdleCompaction, { readonly kind: "skipped" }>["reason"],
): IdleCompaction {
  return { kind: "skipped", reason }
}

function idleCompactionFailed(reason: string): IdleCompaction {
  return { kind: "failed", reason }
}
const OWN_HOST_TRIED_AGAIN_FIRST_MS = 5_000
const OWN_HOST_TRIED_AGAIN_LAST_MS = 300_000
const ANSWERING_HOST_TRIED_AGAIN_FIRST_MS = 5_000
const ANSWERING_HOST_TRIED_AGAIN_LAST_MS = 30_000
const HOST_WAITS_TOLD = 4096
const ROOM_WAITS_KEPT = 4096
const ROOM_CLAIM_KEPT_MS = 120_000
const ROOM_WAIT_PLAN_KEPT_MS = 300_000
const PLANNED_AT_ONCE = 8
const FORWARD_NOTE_WAIT = Duration.seconds(5)
const HAND_IN_GUIDANCE_BYTES = 65_536
const HAND_IN_TARGET_TRIES = 50
const HAND_IN_TARGET_POLL = Duration.millis(100)
const HAND_IN_RUNNER_POLL = Duration.millis(500)

type HandInDelivery = "taken" | "ended"

type NoteDue = {
  readonly key: string
  readonly taskId: string
  joins: boolean
  readonly arrived: Deferred.Deferred<void>
}

type SteeredTurn = {
  readonly turnId: string
  readonly turn: TaskTurn
  readonly attached: ReadonlyArray<TurnAttachedFile>
}

type FullHost = { readonly computerId: string; readonly placeId: string }

function fullHostKey(host: FullHost) {
  return `${host.computerId}\n${host.placeId}`
}

const TaskRecoverySchema = Schema.Struct({
  given: Schema.Array(Schema.String),
  ifHeld: Schema.String,
})
const decodeRecovery = Schema.decodeUnknownOption(TaskRecoverySchema)

const decodeCarriedTurns = Schema.decodeUnknownOption(
  Schema.Struct({
    steering: Schema.Struct({ carried: Schema.Array(Schema.String) }),
  }),
)

const carriedTurnIds = (start: AttemptStartInput): ReadonlyArray<string> =>
  Option.match(decodeCarriedTurns(start.input), {
    onNone: () => [],
    onSome: (decoded) => decoded.steering.carried,
  })

const aPersonWaitsOn = (task: TaskView, start: AttemptStartInput) => {
  if (task.declaration?.withoutGoal === true) return true
  if (
    (task.lineage ?? []).length === 0 &&
    task.declaration === undefined &&
    task.origin.kind === "user"
  )
    return true
  const carried = new Set(carriedTurnIds(start))
  return task.content.turns.some(
    (turn) =>
      carried.has(turn.turnId) &&
      recordValue(recordValue(turn.metadata).steering).steeredBy === "person",
  )
}

function withStartRetries(
  result: AdmittedAttemptProviderResult,
  misses: number,
): AdmittedAttemptProviderResult {
  if (misses === 0) return result
  return {
    ...result,
    diagnostics: [
      ...(result.diagnostics ?? []),
      settlementDiagnostic(
        RUNNER_START_RETRIED,
        `This run's harness missed its startup deadline ${misses} time${misses === 1 ? "" : "s"}, and a new harness host started it again each time.`,
      ),
    ],
  }
}

class PlacementRefused extends Data.TaggedError("PlacementRefused")<{
  readonly refusal: PlaceCheckRefusal
}> {}

export const attemptSchedulerServiceLayerBase = Layer.effect(
  AttemptSchedulerService,
  Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const schedulerConstructionContext = yield* Effect.context<
      | Crypto.Crypto
      | ProductDistributionService
      | LoadedPlugins
      | WorkspaceAuthorityService
      | Scope.Scope
      | JournalReader
      | FileSystem
      | Path
    >()
    const effectCrypto = Context.get(
      schedulerConstructionContext,
      Crypto.Crypto,
    )
    const clock = yield* Clock.Clock
    const serviceScope = yield* Effect.scope
    const nowIso = (epochMillis = clock.currentTimeMillisUnsafe()) =>
      new Date(epochMillis).toISOString()
    const runtimeState =
      yield* makeAttemptSchedulerMutableRuntimeState<AttemptSchedulerServiceApi>()
    let service!: AttemptSchedulerServiceApi
    const computerStartedAt = nowIso()
    const runtimeLifecycleReadiness = yield* Effect.serviceOption(
      OuterRuntimeLifecycleReadiness,
    )
    const runtimeLifecycleReady = Option.isSome(runtimeLifecycleReadiness)
      ? runtimeLifecycleReadiness.value.awaitReady
      : Effect.void
    const sqlite = yield* SqliteGatewayDatabase
    const kernel = yield* TaskCommandService
    const placeRepository = yield* TaskPlaceRepository
    const placeRecovery = yield* PlaceRecoveryService
    const taskQueries = yield* TaskQueryService
    const taskRecords = yield* OuterTaskRepository
    const requestTask = yield* Effect.serviceOption(RequestTaskService)
    const messageFileStore = yield* Effect.serviceOption(MessageFileStore)
    const resolver = yield* TaskReferenceResolverService
    const cancellationProgram = yield* AttemptCancellationProgram
    const conversationEvidenceProgram =
      yield* AttemptConversationEvidenceProgram
    const settlementProgram = yield* AttemptSettlementProgram
    const turnRecords = yield* TurnRecordProgram
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    const conversations = yield* ConversationReader
    const conversationJournal = yield* ConversationJournal
    const contextJournalReader = yield* JournalReader
    const contentObjects = yield* ContentObjects
    const taskTrees = yield* TaskService
    const idleShutdownGate = yield* makeIdleShutdownGate()
    const runProfile = yield* TaskAttemptRunProfileService
    const surfaceSelection = yield* Effect.serviceOption(
      ExecutionSurfaceSelectionService,
    )
    const attemptWakes = yield* Effect.serviceOption(AttemptWakes)
    const runtimePackAcquisitions = yield* Effect.serviceOption(
      RuntimePackAcquisitionService,
    )
    const wakeHostWaitsAfterALapsedOffer = Option.isNone(attemptWakes)
      ? Effect.void
      : Effect.sleep(LAPSED_OFFER_TRIED_AGAIN_AFTER).pipe(
          Effect.andThen(attemptWakes.value.wake(["host"])),
          Effect.forkIn(serviceScope),
          Effect.asVoid,
        )
    const ownHostRetry = {
      pending: false,
      afterMs: OWN_HOST_TRIED_AGAIN_FIRST_MS,
    }
    const hostWaitsTold = new Set<string>()
    const wakeHostWaitsForOwnHost = Option.isNone(attemptWakes)
      ? Effect.void
      : Effect.suspend(() => {
          if (ownHostRetry.pending) return Effect.void
          ownHostRetry.pending = true
          const afterMs = ownHostRetry.afterMs
          ownHostRetry.afterMs = Math.min(
            afterMs * 2,
            OWN_HOST_TRIED_AGAIN_LAST_MS,
          )
          return Effect.sleep(Duration.millis(afterMs)).pipe(
            Effect.andThen(
              Effect.sync(() => {
                ownHostRetry.pending = false
              }),
            ),
            Effect.andThen(attemptWakes.value.wake(["host"])),
            Effect.forkIn(serviceScope),
            Effect.asVoid,
          )
        })
    const answeringHosts = new Map<
      string,
      { pending: boolean; afterMs: number }
    >()
    const wakeHostWaitsWhenAnswering = (computerId: string) =>
      Effect.gen(function* () {
        const link = yield* Effect.serviceOption(PlacesPeerLink)
        if (Option.isNone(attemptWakes) || Option.isNone(link)) return
        const host = answeringHosts.get(computerId) ?? {
          pending: false,
          afterMs: 0,
        }
        answeringHosts.set(computerId, host)
        if (host.pending) return
        host.pending = true
        const { afterMs } = host
        host.afterMs = Math.min(
          Math.max(afterMs * 2, ANSWERING_HOST_TRIED_AGAIN_FIRST_MS),
          ANSWERING_HOST_TRIED_AGAIN_LAST_MS,
        )
        yield* Effect.sleep(Duration.millis(afterMs)).pipe(
          Effect.andThen(link.value.answering(computerId)),
          Effect.andThen(
            Effect.sync(() => {
              host.pending = false
            }),
          ),
          Effect.andThen(attemptWakes.value.wake(["host"])),
          Effect.forkIn(serviceScope),
        )
      })
    const planPermits = yield* makePermitsInTurn(PLANNED_AT_ONCE)
    const behindBackgroundUnless = <A, E, R>(
      personWaits: boolean,
      effect: Effect.Effect<A, E, R>,
    ) => (personWaits ? effect : planPermits.withPermit(effect))
    const waitsForARelease = new Set<string>()
    const roomWaits = new Map<string, ReadonlyArray<FullHost>>()
    const roomClaims = new Map<string, Map<string, number>>()
    const waitsForRoomOn = (
      attemptId: string,
      hosts: ReadonlyArray<FullHost>,
    ) => {
      roomWaits.delete(attemptId)
      roomWaits.set(attemptId, hosts)
      for (const kept of roomWaits.keys()) {
        if (roomWaits.size <= ROOM_WAITS_KEPT) break
        roomWaits.delete(kept)
      }
    }
    const stillWithoutRoom = (attemptId: string) =>
      Effect.gen(function* () {
        const hosts = roomWaits.get(attemptId)
        if (hosts === undefined) return false
        roomWaits.delete(attemptId)
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        for (const host of hosts) {
          const left = yield* localRoomLeft({
            database: sqlite,
            host,
            at,
          }).pipe(Effect.orElseSucceed(() => Option.none<number>()))
          if (Option.isNone(left)) return false
          const key = fullHostKey(host)
          const now = yield* Clock.currentTimeMillis
          const claims = roomClaims.get(key) ?? new Map<string, number>()
          for (const [claimant, claimedAt] of claims)
            if (now - claimedAt > ROOM_CLAIM_KEPT_MS) claims.delete(claimant)
          if (left.value - claims.size > 0) {
            claims.set(attemptId, now)
            roomClaims.set(key, claims)
            return false
          }
        }
        waitsForRoomOn(attemptId, hosts)
        return true
      })
    const roomGoneAhead = (input: {
      readonly attemptId: string
      readonly listed: ReadonlyArray<TaskPlaceEntry> | undefined
    }) =>
      Effect.gen(function* () {
        if (input.listed === undefined || input.listed.length === 0)
          return undefined
        const hosts = input.listed.map((entry) => ({
          computerId: entry.host?.computerId ?? coreComputer.computerId,
          placeId: entry.placeId,
        }))
        if (hosts.some((host) => host.computerId !== coreComputer.computerId))
          return undefined
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        for (const host of hosts) {
          const key = fullHostKey(host)
          const claims = roomClaims.get(key)
          if (claims?.has(input.attemptId) === true) return undefined
          const queued = [...roomWaits].some(
            ([waiter, waited]) =>
              waiter !== input.attemptId &&
              waited.some((each) => fullHostKey(each) === key),
          )
          if (!queued) return undefined
          const left = yield* localRoomLeft({
            database: sqlite,
            host,
            at,
          }).pipe(Effect.orElseSucceed(() => Option.none<number>()))
          if (Option.isNone(left) || left.value - (claims?.size ?? 0) > 0)
            return undefined
        }
        const queued: WaitForHost = {
          kind: "wait",
          hosts: hosts.map((host) => ({ ...host, state: "full" })),
        }
        return queued
      })
    const letGoOfRoom = (attemptId: string, wakeOthers: boolean) =>
      Effect.suspend(() => {
        let held = false
        for (const [key, claims] of roomClaims) {
          held = claims.delete(attemptId) || held
          if (claims.size === 0) roomClaims.delete(key)
        }
        return held && wakeOthers && Option.isSome(attemptWakes)
          ? attemptWakes.value.wake(["room"])
          : Effect.void
      })
    const places = yield* Effect.serviceOption(TaskPlaces)
    const taskJobs = yield* Effect.serviceOption(DeclaredJobHost)
    const handles = yield* Effect.serviceOption(HandleService)
    const localComputer = yield* LocalComputerIdentity
    const pairings = yield* OuterComputerPairingRepository
    const substrateLease = yield* Effect.serviceOption(SubstrateLeaseService)
    const restoredFrom = (computerId: string) =>
      Option.isNone(substrateLease)
        ? Effect.succeed(undefined)
        : readRestoredFrom(substrateLease.value.hold.substrateRoot).pipe(
            Effect.provide(schedulerConstructionContext),
            Effect.map((restored) =>
              Option.isSome(restored) &&
              restored.value.computerId === computerId
                ? { backupTakenAt: restored.value.backupTakenAt }
                : undefined,
            ),
            Effect.orElseSucceed(() => undefined),
          )
    const nameHere = yield* Ref.make(Option.none<string>())
    const thisComputerName = Ref.get(nameHere).pipe(
      Effect.flatMap(
        Option.match({
          onSome: (name) => Effect.succeed(Option.some(name)),
          onNone: () =>
            localComputer.named().pipe(
              Effect.tap((computer) =>
                Ref.set(nameHere, Option.some(computer.name)),
              ),
              Effect.map((computer) => Option.some(computer.name)),
              Effect.orElseSucceed(() => Option.none<string>()),
            ),
        }),
      ),
    )
    const placeAuthority = yield* Effect.serviceOption(TaskPlaceAuthority)
    const placeRegistry = yield* Effect.serviceOption(PlaceRegistry)
    const placeAttachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    const taskHolders = yield* Effect.serviceOption(TaskHolders)
    const agentChildren = yield* Effect.serviceOption(AgentChildHost)
    const spaceOwners = yield* Effect.serviceOption(SpaceRepository)
    const runsElsewhere = (taskId: string) =>
      Effect.gen(function* () {
        if (Option.isNone(taskHolders) || Option.isNone(spaceOwners))
          return false
        const task = yield* taskRecords.getTask(taskId)
        if (Option.isNone(task)) return false
        const owner = yield* spaceOwners.value.loadSpaceOwner(
          task.value.identity.spaceId,
        )
        return yield* taskHolders.value.runsElsewhere({ owner, taskId })
      }).pipe(Effect.orElseSucceed(() => false))
    const heldOnOtherComputer = (taskId: string) =>
      Effect.gen(function* () {
        if (Option.isNone(taskHolders) || Option.isNone(spaceOwners))
          return Option.none<string>()
        const task = yield* taskRecords.getTask(taskId)
        if (Option.isNone(task)) return Option.none<string>()
        const owner = yield* spaceOwners.value.loadSpaceOwner(
          task.value.identity.spaceId,
        )
        const holder = yield* taskHolders.value.holder({ owner, taskId })
        const here = yield* taskHolders.value.computer
        return Option.filter(
          Option.map(holder, (held) => held.computer),
          (computerId) => computerId !== here,
        )
      })
    const delegatedAuthority = yield* DelegatedTaskAuthority
    const budgetLedger = yield* Effect.serviceOption(UserBudgetLedgerService)
    const budgetPolicies = yield* Effect.serviceOption(UserBudgetPolicyService)
    const surfacePlacements = yield* Effect.serviceOption(
      SurfacePlacementRepository,
    )
    const runtimePackBindings = yield* AttemptRuntimePackBindingService
    const placePreparation = yield* Effect.serviceOption(TaskPlacePreparation)
    const placeRuntime = yield* Effect.serviceOption(TaskPlaceRuntime)
    const unboundSpaceRuntimeContextMap = yield* SpaceRuntimeContextMap
    const pluginsBinding = yield* Effect.serviceOption(LoadedPluginsBinding)
    const pluginArtifactHost = yield* PluginArtifactHost
    const spaceProjection = yield* SpaceProjectionService
    const spaceRuntimeContextMap = bindSpaceRuntimeContextMap({
      map: unboundSpaceRuntimeContextMap,
      pluginArtifactHost,
      spaceProjection,
    })
    const hostedRunner = yield* ExecutionHostedRunnerService
    const coreComputer = yield* ExecutionCoreComputer
    const coreCommit = yield* ExecutionCoreCommit
    const harnessSessions = yield* HarnessSessions
    const harnessTurns = yield* HarnessTurns
    const resourceMeter = yield* Effect.serviceOption(ResourceMeterService)
    const effectiveSkillAdmission =
      yield* EffectiveSkillManifestAdmissionService
    const spaceFolders = yield* Effect.serviceOption(SpaceFolderRepository)
    const resourceRuntime = yield* Effect.serviceOption(
      SpaceFolderRuntimeService,
    )
    const provisionAuthority = yield* AttemptProvisionAuthority
    const leftOutFolders = new Map<string, ReadonlyArray<LeftOutFolder>>()
    const prepareAttemptPrompt = makeAttemptPromptProgram({
      resolver,
      provisionAuthority,
      resourceRuntime,
      leftOutFolders: (taskId) => leftOutFolders.get(taskId) ?? [],
      taskQueries,
    })
    const spaces = yield* Effect.serviceOption(OuterSpacesRepository)
    const providerCredentials = yield* Effect.serviceOption(
      ProviderCredentialCatalog,
    )
    const failedBoundaryResult =
      conversationEvidenceProgram.failedBoundaryResult

    const rulesStore = yield* SpaceRulesStore
    const declareHost = yield* Effect.serviceOption(PluginDeclareHost)
    const programPreparationContext =
      yield* Effect.context<
        Effect.Services<
          ReturnType<
            typeof import("#outer/task/core/program-task").prepareProgramTaskStart
          >
        >
      >()
    const accountSettings = yield* AccountSettingsReader
    const readRestrictionContext = yield* Effect.context<
      | OuterSpacesRepository
      | Journal
      | Crypto.Crypto
      | ConversationReader
      | TaskQueryService
      | SqliteGatewayDatabase
    >()
    const promptToolCatalog = Context.get(
      programPreparationContext,
      TaskPromptToolCatalogService,
    )
    const spacePlans = makeSpacePlans({
      contexts: spaceRuntimeContextMap,
      rules: rulesStore,
      accounts: accountSettings,
      credentials: providerCredentials,
      tools: Option.some(promptToolCatalog),
      contentObjects,
      spaceFolders,
      resourceRuntime,
      places: placeAuthority,
      attachmentRevisions: yield* Effect.serviceOption(SpaceOwnPlaceRevisions),
      effectCrypto,
    })
    const withPlanningContext = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provide(programPreparationContext),
        Effect.provide(readRestrictionContext),
        Effect.provide(schedulerConstructionContext),
      )
    const taskSelection = yield* Effect.serviceOption(TaskSelection)
    const selectionSubject = (subject: TaskSelectionSubject) => ({
      spaceId: subject.spaceId,
      identity: { personId: subject.personId, spaceId: subject.spaceId },
      ownerPrincipal: subject.ownerPrincipal,
    })
    const spaceNeedsSetup = (subject: TaskSelectionSubject) =>
      withPlanningContext(
        spacePlans
          .baseOf(selectionSubject(subject))
          .pipe(Effect.flatMap(spacePlans.provisionalAt)),
      ).pipe(
        Effect.map(Option.isNone),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.succeed(false),
        ),
      )
    if (Option.isSome(taskSelection))
      yield* taskSelection.value.bind({
        readyForChild: (task) =>
          withPlanningContext(
            Effect.gen(function* () {
              const owner = yield* taskQueries.getTaskOwnerBinding(task.taskId)
              if (!owner || owner.rootRef.taskId !== task.rootRef.taskId)
                return false
              return yield* spacePlans.readyForChild(
                {
                  taskId: task.taskId,
                  spaceId: task.identity.spaceId,
                  identity: task.identity,
                  ownerPrincipal: owner.ownerPrincipal,
                  rules: task.rules,
                },
                task.executionSelection.selection,
              )
            }),
          ).pipe(Effect.orElseSucceed(() => false)),
        needsSetup: spaceNeedsSetup,
        harnesses: (subject) =>
          withPlanningContext(
            spacePlans.harnessesOf(selectionSubject(subject)),
          ),
        defaultOf: (subject) =>
          withPlanningContext(
            spacePlans.baseOf(selectionSubject(subject)).pipe(
              Effect.flatMap((base) =>
                spacePlans.selectionAt({
                  base,
                  actingPersonId: subject.personId,
                }),
              ),
            ),
          ).pipe(
            Effect.map(Option.some),
            Effect.orElseSucceed(() => Option.none()),
          ),
        ruleFiles: (subject) =>
          withPlanningContext(
            spacePlans.ruleFiles({
              spaceId: subject.spaceId,
              personId: subject.personId,
            }),
          ),
        prepare: (subject) =>
          withPlanningContext(
            subject.ownerPrincipal.kind === "collective"
              ? Effect.void
              : spacePlans.baseOf(selectionSubject(subject)),
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "A create could not warm its Space's selection before its commit.",
                { spaceId: subject.spaceId, cause: Cause.pretty(cause) },
              ),
            ),
          ),
        resolve: (request) =>
          withPlanningContext(
            spacePlans.selectionAtCreate({
              ...selectionSubject(request),
              taskId: request.taskId,
              named: request.named,
            }),
          ).pipe(
            Effect.map(Option.some),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Option.match(modelRefusalIn(cause), {
                    onSome: (refused) => Effect.fail(refused),
                    onNone: () =>
                      spaceNeedsSetup(request).pipe(
                        Effect.flatMap(
                          (
                            needsSetup,
                          ): Effect.Effect<
                            Option.Option<never>,
                            SchedulerLifecycleError
                          > =>
                            Option.match(
                              needsSetup
                                ? taskStartRefused(cause)
                                : Option.none(),
                              {
                                onSome: (refused) => Effect.fail(refused),
                                onNone: () =>
                                  Effect.logWarning(
                                    request.deferrable
                                      ? "The Task is created without a selection; its first start that can resolve one commits it."
                                      : "The create is refused as retryable: its selection could not be made inside its commit.",
                                    {
                                      taskId: request.taskId,
                                      cause: Cause.pretty(cause),
                                    },
                                  ).pipe(
                                    Effect.andThen(
                                      request.deferrable
                                        ? Effect.succeedNone
                                        : Effect.fail(selectionNotWarm()),
                                    ),
                                  ),
                              },
                            ),
                        ),
                      ),
                  }),
            ),
          ),
      })
    const settleRefusedFirstStart = (
      start: AttemptStartInput,
      refused: TaskStartRefused,
    ) =>
      start.executionKind !== "primary_task"
        ? Effect.void
        : kernel
            .withTaskTransaction(
              start.taskId,
              Effect.gen(function* () {
                const task = yield* taskQueries.getTask(start.taskId)
                if (
                  Option.isNone(task) ||
                  task.value.settlement !== null ||
                  task.value.attempts.length > 0 ||
                  task.value.standing === true ||
                  task.value.declaration !== undefined ||
                  isTerminalTaskStatus(task.value.status)
                )
                  return false
                yield* kernel.settleTask({
                  taskId: start.taskId,
                  outcome: "failed",
                  summary: refused.message,
                  refusalCode: refused.code,
                })
                return true
              }),
            )
            .pipe(Effect.asVoid)
    const mcpRuntime = yield* Effect.serviceOption(OuterMcpRuntime)
    const webOfPlaceServers = (
      task: TaskView,
      personId: string,
      webAccess: EffectiveWebAccess,
    ) =>
      Effect.gen(function* () {
        if (
          webAccess.enabled ||
          Option.isNone(places) ||
          Option.isNone(mcpRuntime)
        )
          return webAccess
        const described = yield* places.value
          .describe(task.taskId, { machinesOnly: true })
          .pipe(Effect.orElseSucceed(() => []))
        if (
          !described.some((place) => place.webAccess && place.refusal === null)
        )
          return webAccess
        const placeServers = yield* mcpRuntime.value.placeServerIds({
          personId,
          spaceId: task.spaceRef.spaceId,
        })
        return placeServers.length === 0
          ? webAccess
          : { ...webAccess, placeServers: [...placeServers].sort() }
      })
    const plannedWebAccess = (
      start: AttemptStartInput,
      task: TaskView,
      personId: string,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(placeAuthority)) return undefined
        const authority = placeAuthority.value
        const step = Option.flatMap(
          decodeAttemptInputPlace(start.input),
          (decoded) => Option.fromNullishOr(decoded.place),
        )
        const check = yield* authority.checkTask(
          task.taskId,
          Option.getOrUndefined(step),
        )
        if (check === null || check.refusal !== null) return undefined
        const checked = yield* checkedPlaceSettings({
          spaceId: task.spaceRef.spaceId,
          check,
        }).pipe(
          Effect.provideService(TaskPlaceAuthority, authority),
          Effect.provideService(SpaceRulesStore, rulesStore),
        )
        return yield* webOfPlaceServers(
          task,
          personId,
          checked.settings.webAccess,
        )
      }).pipe(
        Effect.mapError(
          (cause) =>
            new SchedulerLifecycleError({
              message: `Task ${task.taskId}'s place could not be read to plan its tools.`,
              module: "task.scheduler",
              cause,
            }),
        ),
      )
    const runsLiveCall = (task: TaskView, ownerPrincipal: OwnerPrincipalRef) =>
      Effect.gen(function* () {
        const processorId = task.executionSelection.selection?.processorId
        if (processorId === undefined) return false
        const { request } = yield* taskRuntimeTenancy({ task, ownerPrincipal })
        return yield* isLiveCallHarness({
          personId: request.personId,
          spaceId: task.spaceRef.spaceId,
          processorId,
        })
      })
    const planSubject = (
      start: AttemptStartInput,
      owner: TaskTenancyOwnerBinding | null,
      viewed?: TaskView,
    ) =>
      Effect.gen(function* () {
        const found =
          viewed === undefined
            ? yield* taskQueries.getTask(start.taskId)
            : Option.some(viewed)
        if (Option.isNone(found))
          return yield* new SchedulerEntityNotFoundError({
            message: `Task "${start.taskId}" was not found to plan its Attempt.`,
            module: "task.scheduler",
          })
        const task = found.value
        const spaceId = task.spaceRef.spaceId
        if (
          yield* spaceArchived(spaceId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.mapError(
              (cause) =>
                new SchedulerLifecycleError({
                  message: `Whether Space ${spaceId} is archived could not be read.`,
                  module: "task.scheduler",
                  cause,
                }),
            ),
          )
        )
          return yield* new TaskHeldInArchivedSpace({
            taskId: task.taskId,
            spaceId,
            message: spaceArchivedMessage(spaceId),
          })
        if (!owner || owner.rootRef.taskId !== task.rootRef.taskId)
          return yield* new SchedulerLifecycleError({
            message: `Task ${task.taskId} has no root Task tenancy to plan its Attempt under.`,
            module: "task.scheduler",
          })
        const parentId = task.place?.parentWorkspace
        const workspaceParent =
          parentId === undefined
            ? null
            : Option.getOrNull(yield* taskQueries.getTask(parentId))
        const ownerPrincipal = owner.ownerPrincipal
        if (!(yield* runsLiveCall(task, ownerPrincipal)))
          yield* harnessSessions.prepareMcp({
            personId: (yield* taskRuntimeTenancy({ task, ownerPrincipal }))
              .request.personId,
            spaceId,
            taskId: task.taskId,
          })
        const space = yield* spacePlans.of({
          taskId: task.taskId,
          spaceId: task.spaceRef.spaceId,
          identity: task.identity,
          ownerPrincipal,
          rules: task.rules,
          standing: task.standing === true,
          webAccess: yield* plannedWebAccess(
            start,
            task,
            (yield* taskRuntimeTenancy({ task, ownerPrincipal })).request
              .personId,
          ),
        })
        return {
          task,
          workspaceParent,
          ownerPrincipal,
          space,
          key: planKeyOf({ start, task, ownerPrincipal, space }),
        }
      })
    const ownPlaceRevisions = yield* Effect.serviceOption(
      SpaceOwnPlaceRevisions,
    )
    const heldPlanAttempts = new Map<string, string>()
    const lastRanReadBy = {
      plan: new Map<string, boolean>(),
      approval: new Map<string, boolean>(),
    }
    const lastRanStampOf = (reads: Map<string, boolean>, taskId: string) =>
      reads.get(taskId) !== true
        ? Effect.succeed(null)
        : lastRanAttempt(taskId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.map((ran) =>
              Option.match(ran, {
                onNone: () => "none",
                onSome: (last) => [last.computerId, last.placeId],
              }),
            ),
          )
    const noteLastRanReads = <A, E, R>(
      reads: Map<string, boolean>,
      taskId: string,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.gen(function* () {
        const noted = new Set<string>()
        const value = yield* effect.pipe(
          Effect.provideService(LastRanAttemptReads, noted),
        )
        reads.delete(taskId)
        reads.set(taskId, noted.size > 0)
        for (const kept of reads.keys()) {
          if (reads.size <= HELD_PLAN_ATTEMPTS_KEPT) break
          reads.delete(kept)
        }
        return value
      })
    const holdsTurnPlan = (
      start: AttemptStartInput,
      task: TaskView,
      owner: TaskTenancyOwnerBinding | null,
    ) =>
      owner !== null &&
      owner.rootRef.taskId === task.rootRef.taskId &&
      owner.ownerPrincipal.kind !== "collective" &&
      start.executionKind === "primary_task" &&
      (task.executor === undefined || task.executor.kind === "agent") &&
      task.place?.parentWorkspace === undefined &&
      task.place?.with === undefined &&
      task.declaration === undefined &&
      noDependencyResults(start) &&
      Option.isNone(
        decodeAttemptInputPlace(start.input).pipe(
          Option.flatMap((decoded) => Option.fromNullishOr(decoded.place)),
        ),
      )
    const turnPlanStampOf = (input: {
      readonly start: AttemptStartInput
      readonly task: TaskView
      readonly ownerPrincipal: OwnerPrincipalRef
      readonly warmOn: KeptInstance
    }) =>
      Effect.gen(function* () {
        const task = input.task
        const context = yield* spacePlans.contextFor({
          taskId: task.taskId,
          spaceId: task.spaceRef.spaceId,
          identity: task.identity,
          ownerPrincipal: input.ownerPrincipal,
          rules: task.rules,
          standing: task.standing === true,
        })
        const offered = Option.isNone(placeAuthority)
          ? null
          : canonicalJson([...(yield* placeAuthority.value.declarations)])
        const stamp = canonicalJson([
          planDefinitionOf(task),
          input.ownerPrincipal,
          coreComputer.computerId,
          yield* spaceRuntimeContextRevision(context),
          offered,
          Option.isNone(ownPlaceRevisions)
            ? 0
            : ownPlaceRevisions.value.of(task.spaceRef.spaceId),
          pluginDataRevision({
            spaceId: task.spaceRef.spaceId,
            personId: task.identity.personId,
          }),
          mcpToolsRevision(task.identity.personId),
          yield* mcpInventoryRevision(
            task.identity.personId,
            task.spaceRef.spaceId,
          ),
          managedPolicyRevision(sqlite),
          yield* lastRanStampOf(lastRanReadBy.plan, task.taskId),
          input.warmOn.digest,
          input.warmOn.placeId,
          "provider" in input.start ? input.start.provider : null,
          valueFromAttemptInput(input.start.input, "toolMode") ?? null,
          declaredWorkspaceStrategy(input.start.input),
        ])
        return { stamp, offered: offered ?? "" }
      }).pipe(
        Effect.map(Option.some),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.succeed(
                Option.none<{
                  readonly stamp: string
                  readonly offered: string
                }>(),
              ),
        ),
      )
    const turnPlanOf = (
      start: AttemptStartInput,
      owner: TaskTenancyOwnerBinding,
      task: TaskView,
      computed: { held: boolean },
    ) =>
      Effect.gen(function* () {
        computed.held = false
        const spaceId = task.spaceRef.spaceId
        if (
          yield* spaceArchived(spaceId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.mapError(
              (cause) =>
                new SchedulerLifecycleError({
                  message: `Whether Space ${spaceId} is archived could not be read.`,
                  module: "task.scheduler",
                  cause,
                }),
            ),
          )
        )
          return yield* new TaskHeldInArchivedSpace({
            taskId: task.taskId,
            spaceId,
            message: spaceArchivedMessage(spaceId),
          })
        const ownerPrincipal = owner.ownerPrincipal
        const liveCall = yield* runsLiveCall(task, ownerPrincipal)
        if (!liveCall)
          yield* harnessSessions.prepareMcp({
            personId: (yield* taskRuntimeTenancy({ task, ownerPrincipal }))
              .request.personId,
            spaceId,
            taskId: task.taskId,
          })
        const space = yield* spacePlans.of({
          taskId: task.taskId,
          spaceId,
          identity: task.identity,
          ownerPrincipal,
          rules: task.rules,
          standing: task.standing === true,
          webAccess: yield* plannedWebAccess(
            start,
            task,
            (yield* taskRuntimeTenancy({ task, ownerPrincipal })).request
              .personId,
          ),
        })
        const selection = yield* heldSelectionOf({
          start,
          task,
          space,
          spacePlans,
        }).pipe(
          Effect.map((held): HeldSelection | null => held),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.succeed(null),
          ),
        )
        const plan: HeldTurnPlan = { liveCall, space, selection }
        return plan
      })
    const warmSubjectOf = (
      start: AttemptStartInput,
      owner: TaskTenancyOwnerBinding | null,
      task: TaskView,
      warmOn: KeptInstance | null,
      attemptId: string,
    ) =>
      Effect.gen(function* () {
        if (
          warmOn === null ||
          owner === null ||
          !holdsTurnPlan(start, task, owner)
        )
          return {
            subject: yield* planSubject(start, owner, task),
            selection: undefined,
          }
        const stamped = yield* turnPlanStampOf({
          start,
          task,
          ownerPrincipal: owner.ownerPrincipal,
          warmOn,
        })
        if (Option.isNone(stamped))
          return {
            subject: yield* planSubject(start, owner, task),
            selection: undefined,
          }
        const computed = { held: true }
        const held = yield* heldTurnPlans(sqlite).read(
          task.taskId,
          stamped.value.stamp,
          noteLastRanReads(
            lastRanReadBy.plan,
            task.taskId,
            turnPlanOf(start, owner, task, computed),
          ),
        )
        const ownerPrincipal = owner.ownerPrincipal
        if (computed.held && !held.liveCall)
          yield* harnessSessions.prepareMcp({
            personId: (yield* taskRuntimeTenancy({ task, ownerPrincipal }))
              .request.personId,
            spaceId: task.spaceRef.spaceId,
            taskId: task.taskId,
          })
        heldPlanAttempts.delete(attemptId)
        heldPlanAttempts.set(attemptId, stamped.value.offered)
        for (const kept of heldPlanAttempts.keys()) {
          if (heldPlanAttempts.size <= HELD_PLAN_ATTEMPTS_KEPT) break
          heldPlanAttempts.delete(kept)
        }
        yield* Effect.annotateCurrentSpan("plan.held", computed.held)
        return {
          subject: {
            task,
            workspaceParent: null,
            ownerPrincipal,
            space: held.space,
            key: planKeyOf({ start, task, ownerPrincipal, space: held.space }),
          },
          selection: held.selection ?? undefined,
        }
      })
    const heldApprovalFor = (input: {
      readonly task: TaskView
      readonly attempt: AttemptRow
      readonly placeId: string
    }) => {
      const offered = heldPlanAttempts.get(input.attempt.attemptId)
      heldPlanAttempts.delete(input.attempt.attemptId)
      if (offered === undefined || Option.isNone(placeAuthority))
        return undefined
      const authority = placeAuthority.value
      const task = input.task
      return Effect.gen(function* () {
        const lastRan = yield* lastRanStampOf(
          lastRanReadBy.approval,
          task.taskId,
        )
        return yield* heldTurnApprovals(sqlite).read(
          task.taskId,
          canonicalJson([
            planDefinitionOf(task),
            input.placeId,
            input.attempt.computerId,
            coreComputer.computerId,
            offered,
            Option.isNone(ownPlaceRevisions)
              ? 0
              : ownPlaceRevisions.value.of(task.spaceRef.spaceId),
            managedPolicyRevision(sqlite),
            lastRan,
          ]),
          noteLastRanReads(
            lastRanReadBy.approval,
            task.taskId,
            attemptHarnessApproval({
              taskId: task.taskId,
              attemptId: input.attempt.attemptId,
              spaceId: task.spaceRef.spaceId,
            }).pipe(
              Effect.provideService(TaskPlaceAuthority, authority),
              Effect.provideService(SpaceRulesStore, rulesStore),
            ),
          ),
        )
      }).pipe(
        Effect.orElseSucceed((): HarnessApproval | undefined => undefined),
      )
    }
    const placeTaskPlugins = (start: AttemptStartInput, viewed?: TaskView) =>
      Effect.gen(function* () {
        const loaded = Option.isSome(pluginsBinding)
          ? yield* pluginsBinding.value.poll
          : Option.none()
        if (Option.isNone(loaded)) return
        const placed = yield* placeTaskPluginCopies(
          loaded.value,
          (viewed === undefined
            ? taskQueries.getTask(start.taskId)
            : Effect.succeed(Option.some(viewed))
          ).pipe(
            Effect.map(
              Option.map((task) => ({
                spaceId: task.spaceRef.spaceId,
                personId: task.identity.personId,
              })),
            ),
          ),
        )
        if (Option.isNone(placed)) return
        if (placed.value.unplaced.length > 0)
          yield* new TaskPluginCopyUnavailable(placed.value.unplaced)
        yield* spaceRuntimeContextMap.clearUser(placed.value.personId)
      })
    const planGivenStart = (
      start: AttemptStartInput,
      attemptId: string,
      grantId: string,
      viewed?: TaskView,
      warmOn: KeptInstance | null = null,
    ) =>
      Effect.gen(function* () {
        const undeclared =
          viewed === undefined || viewed.declaration !== undefined
            ? undefined
            : viewed
        if (undeclared === undefined) yield* followDeclaration(start)
        const owner = yield* taskQueries.getTaskOwnerBinding(start.taskId)
        yield* placeTaskPlugins(start, viewed)
        const newlyAttached = yield* bindNewlyAttachedFolders(start, owner)
        const moved = yield* newestFolderWhenUnedited(start, attemptId)
        if (moved) folderMovedFor.add(start.taskId)
        const current = moved || newlyAttached ? undefined : undeclared
        const held = newlyAttached
          ? null
          : (kept.get(start.taskId)?.planKey ?? null)
        const warm =
          held === null
            ? null
            : current === undefined
              ? {
                  subject: yield* planSubject(start, owner, current),
                  selection: undefined,
                }
              : yield* warmSubjectOf(start, owner, current, warmOn, attemptId)
        const taken = warm !== null && warm.subject.key === held ? warm : null
        if (taken === null) heldPlanAttempts.delete(attemptId)
        const bound =
          taken === null
            ? yield* bindSpaceFolder(start, owner, attemptId)
            : undefined
        const subject =
          taken?.subject ??
          (yield* planSubject(
            start,
            owner,
            current === undefined || bound === undefined || bound === null
              ? current
              : {
                  ...current,
                  folderBindings: encodeTaskFolderBindingSet(bound),
                },
          ))
        const planFrom = (from: typeof subject, selection?: HeldSelection) =>
          planStart({
            start,
            ...from,
            attemptId,
            grantId,
            spacePlans,
            effectiveSkillAdmission,
            ...(selection === undefined ? {} : { held: selection }),
          })
        const leftOut = Option.isNone(spaceFolders)
          ? []
          : yield* unusableBoundFolders({
              bindings: subject.task.folderBindings.bindings,
              pluginRuntimeSources:
                subject.space.runtimeContext.pluginRuntimeSources,
            })
        if (leftOut.length > 0 && Option.isSome(spaceFolders)) {
          yield* spaceFolders.value
            .releaseTaskFolderBindings(
              subject.task.taskId,
              leftOut.map((folder) => folder.folderId),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SchedulerLifecycleError({
                    message: `Task ${subject.task.taskId} could not leave out the Folders it cannot use.`,
                    module: "task.scheduler",
                    cause,
                  }),
              ),
            )
          leftOutFolders.set(subject.task.taskId, leftOut)
          for (const kept of leftOutFolders.keys()) {
            if (leftOutFolders.size <= 256) break
            leftOutFolders.delete(kept)
          }
        }
        if (leftOut.length > 0) heldPlanAttempts.delete(attemptId)
        const first =
          leftOut.length === 0
            ? yield* planFrom(subject, taken?.selection)
            : yield* planFrom(yield* planSubject(start, owner))
        if (!("unplaced" in first)) return first
        heldPlanAttempts.delete(attemptId)
        const loaded = Option.isSome(pluginsBinding)
          ? yield* pluginsBinding.value.poll
          : Option.none()
        if (Option.isNone(loaded))
          return yield* new SchedulerLifecycleError({
            message: `Task ${subject.task.taskId}'s plugins are not loaded on this computer yet, so its Attempt is planned once they are.`,
            module: "task.scheduler",
          })
        yield* loaded.value.retryUnavailable
        yield* spaceRuntimeContextMap.clearUser(
          subject.space.runtimeContext.key.personId,
        )
        return yield* planFrom(yield* planSubject(start, owner))
      }).pipe(
        withPlanningContext,
        Effect.tapError((cause) =>
          Option.match(taskStartRefused(cause), {
            onNone: () => Effect.void,
            onSome: (refused) => settleRefusedFirstStart(start, refused),
          }),
        ),
        Effect.withSpan("execution-core.plan", {
          attributes: { taskId: start.taskId, attemptId },
        }),
      )
    const claimFreeWhenLiveCall = (
      start: AttemptStartInput,
      viewed?: TaskView,
    ) =>
      Effect.gen(function* () {
        const task =
          viewed ??
          Option.getOrUndefined(yield* taskQueries.getTask(start.taskId))
        if (task !== undefined && Option.isSome(placePreparation))
          yield* placePreparation.value.warmSpaceWorkers(task.spaceRef.spaceId)
        const owner = yield* taskQueries.getTaskOwnerBinding(start.taskId)
        return task !== undefined &&
          owner !== null &&
          (yield* runsLiveCall(task, owner.ownerPrincipal))
          ? {
              ...start,
              input: {
                ...start.input,
                [ATTEMPT_INPUT_WORKSPACE_ISOLATION_KEY]: null,
              },
            }
          : start
      }).pipe(withPlanningContext)
    const planStartFor = (
      start: AttemptStartInput,
      attemptId: string,
      grantId: string,
      viewed?: TaskView,
      warmOn: KeptInstance | null = null,
    ) =>
      claimFreeWhenLiveCall(start, viewed).pipe(
        Effect.flatMap((claimed) =>
          planGivenStart(claimed, attemptId, grantId, viewed, warmOn),
        ),
      )
    const harnessSessionCommit = makeHarnessSessionCommit({
      prepareAttemptPrompt,
    })
    const recordDeclaredDeliverables = (input: {
      readonly attempt: Pick<Attempt, "taskId" | "attemptId">
      readonly deliverables: ReadonlyArray<AttemptOutputDeliverable>
    }) =>
      Effect.gen(function* () {
        const declared = (
          Option.getOrUndefined(
            yield* taskRecords.getTask(input.attempt.taskId),
          )?.attempts.find(
            (attempt) => attempt.attemptId === input.attempt.attemptId,
          )?.artifacts ?? []
        ).filter((artifact) => artifact.role === "deliverable")
        return yield* Effect.forEach(input.deliverables, (deliverable) =>
          Effect.gen(function* () {
            const bytes = new TextEncoder().encode(deliverable.content)
            const contentAddress = `sha256:${yield* sha256Hex([bytes])}`
            const named = declared.filter(
              (artifact) => artifact.fileName === deliverable.fileName,
            )
            if (
              named.length > 0 &&
              !named.some(
                (artifact) =>
                  artifact.contentAddress === contentAddress &&
                  artifact.mediaType === deliverable.mediaType,
              )
            )
              return yield* Effect.fail(
                new SchedulerProviderDispatchError({
                  message:
                    "Declared deliverable replay changed its exact host-retained Artifact.",
                  module: "task.scheduler",
                  cause: {
                    attemptId: input.attempt.attemptId,
                    fileName: deliverable.fileName,
                  },
                }),
              )
            const listing = yield* recordTaskArtifact({
              taskId: input.attempt.taskId,
              attemptId: input.attempt.attemptId,
              summary: deliverable.fileName,
              fileName: deliverable.fileName,
              bytes,
              mediaType: deliverable.mediaType,
              role: "deliverable",
            }).pipe(
              Effect.provideService(TaskCommandService, kernel),
              Effect.provideService(ContentObjects, contentObjects),
              Effect.provideService(SqliteGatewayDatabase, sqlite),
              Effect.provideService(Crypto.Crypto, effectCrypto),
              Effect.mapError(
                (cause) =>
                  new SchedulerProviderDispatchError({
                    message: cause.message,
                    module: "task.scheduler",
                    cause,
                  }),
              ),
            )
            return taskArtifactEvidenceRef(listing)
          }),
        )
      })
    const applyTurnCompletion = (input: {
      readonly attempt: Pick<Attempt, "taskId" | "attemptId">
      readonly turnId: string | undefined
      readonly result: AdmittedAttemptProviderResult
      readonly recordedAt: string
      readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
    }) =>
      Effect.gen(function* () {
        if (input.result.terminalOutcome !== "succeeded") return undefined
        if (
          recordValue(input.result.metadata?.materializedToolProgram)
            .hasResult === false
        )
          return undefined
        const namedTurnId = input.turnId === "" ? undefined : input.turnId
        const maybeTask = yield* taskRecords.getTask(input.attempt.taskId)
        if (Option.isNone(maybeTask)) {
          return yield* Effect.fail(
            new SchedulerEntityNotFoundError({
              message: `Task "${input.attempt.taskId}" was not found for turn completion.`,
              module: "task.scheduler",
            }),
          )
        }
        if (
          namedTurnId === undefined &&
          (maybeTask.value.currentOutputId === null ||
            maybeTask.value.standing === true ||
            (maybeTask.value.executor?.kind ?? "agent") !== "agent" ||
            input.result.summary.trim() === "")
        )
          return undefined
        const heldTurns = yield* taskTurnIds({
          database: sqlite,
          spaceId: maybeTask.value.identity.spaceId,
          taskId: maybeTask.value.taskId,
          restored: restoredConversationOf(maybeTask.value.metadata),
        }).pipe(
          Effect.mapError(
            (cause) =>
              new SchedulerProviderDispatchError({
                message: "The turns of the turn's Task are unreadable.",
                module: "task.scheduler",
                cause,
              }),
          ),
        )
        const turnId = namedTurnId ?? heldTurns.at(-1)?.turnId
        if (turnId === undefined) return undefined
        if (!heldTurns.some((turn) => turn.turnId === turnId)) {
          return yield* Effect.fail(
            new SchedulerProviderDispatchError({
              message:
                "The turn's Attempt names a turn its Task does not hold.",
              module: "task.scheduler",
              cause: { taskId: input.attempt.taskId, turnId },
            }),
          )
        }
        const outputMutation = yield* turnOutputMutation({
          task: maybeTask.value,
          turnId,
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
          Effect.provideService(Crypto.Crypto, effectCrypto),
          Effect.mapError(
            (cause) =>
              new SchedulerProviderDispatchError({
                message:
                  "The scheduler could not read how the turn's Task was admitted.",
                module: "task.scheduler",
                cause,
              }),
          ),
        )
        if (outputMutation === "none") return undefined
        const deliverableEvidenceRefs = yield* recordDeclaredDeliverables({
          attempt: input.attempt,
          deliverables: input.result.deliverables ?? [],
        })
        const outputEvidenceRefs = mergeEvidenceRefs(
          input.evidenceRefs,
          deliverableEvidenceRefs,
        )
        const outputRevisionMetadata: NonNullable<
          Parameters<typeof kernel.recordOutputRevision>[0]["metadata"]
        > = {
          lifecycle: input.result.lifecycle,
          terminalOutcome: input.result.terminalOutcome,
        }
        if (input.result.generatedTitle) {
          outputRevisionMetadata.generatedTitle = input.result.generatedTitle
        }
        const resultEvidenceRefs = outputEvidenceRefs
        const producing = maybeTask.value.attempts.find(
          (candidate) => candidate.attemptId === input.attempt.attemptId,
        )
        const finalModelCall =
          input.result.body === undefined || producing === undefined
            ? undefined
            : yield* finalModelCallOf({
                taskId: input.attempt.taskId,
                attemptId: input.attempt.attemptId,
                attempt: producing,
                attempts: maybeTask.value.attempts,
              }).pipe(
                Effect.provideService(ConversationReader, conversations),
                Effect.mapError(
                  (cause) =>
                    new SchedulerProviderDispatchError({
                      message:
                        "The scheduler could not read the model call that holds the Attempt's final reply.",
                      module: "task.scheduler",
                      cause,
                    }),
                ),
              )
        const bodyEntryRef =
          finalModelCall !== undefined &&
          finalModelCall.body === input.result.body
            ? finalModelCall.entryId
            : undefined
        const returnedBody =
          input.result.body !== undefined &&
          input.result.body !== input.result.summary &&
          bodyEntryRef === undefined &&
          maybeTask.value.standing !== true
            ? input.result.body
            : undefined
        const revision = {
          taskId: input.attempt.taskId,
          turnId,
          outputMutation,
          attemptId: input.attempt.attemptId,
          kind: "answer",
          title: input.result.generatedTitle ?? "Result",
          summary: input.result.summary,
          recordedAt: input.recordedAt,
          evidenceRefs: resultEvidenceRefs,
          metadata: outputRevisionMetadata,
        } satisfies Parameters<typeof kernel.recordOutputRevision>[0]
        if (returnedBody === undefined)
          Object.assign(revision, {
            body: input.result.body ?? input.result.summary,
          })
        if (bodyEntryRef !== undefined)
          Object.assign(revision, { bodyEntryRef })
        yield* kernel.recordOutputRevision(revision)
        return { evidenceRefs: resultEvidenceRefs, returnedBody }
      })

    const followDeclaration = (start: AttemptStartInput) =>
      Effect.gen(function* () {
        const found = yield* taskRecords.getTask(start.taskId)
        if (Option.isNone(found)) return
        const task = found.value
        if (task.declaration === undefined || task.settlement !== null) return
        const pinned = yield* declarationInTaskRules({
          root: { ...task, declaration: task.declaration },
          spaceId: task.identity.spaceId,
          rulesStore,
          database: sqlite,
          host: declareHost,
        })
        if (Option.isNone(pinned)) return
        const declaration = pinned.value.declaration
        const follow = (root: DeclaredRootRecord) =>
          declarationKeepsRoot({ root, declaration })
            ? followingRecord({
                root,
                declaration,
                triggers: "held",
                place: "held",
              })
            : root
        if (
          sameCanonicalJson(
            follow({ ...task, declaration: task.declaration }),
            task,
          )
        )
          return
        yield* kernel.followDeclaration({ taskId: task.taskId, follow })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The Attempt starts with its root's last followed declaration; reading the declaration in the rules it pins failed.",
            { taskId: start.taskId, cause },
          ),
        ),
      )
    const computerKey = yield* Effect.serviceOption(ComputerKeyService)
    const leadClients = yield* Effect.serviceOption(LeadClients)
    const folderPaths = Option.map(
      spaceFolders,
      (folders): FolderServices => ({
        folders,
        runtime: resourceRuntime,
        localComputer,
        pairings,
        database: sqlite,
        availability,
        computerKey,
        wakes: attemptWakes,
        leadClients,
      }),
    )
    const newestFoldersHere = (
      taskId: string,
      attemptId: string,
      folderPath: SpaceFolder,
      startsIn?: SpaceFolder,
    ) =>
      Option.isNone(folderPaths)
        ? Effect.void
        : newestSpaceFoldersHere(folderPaths.value, {
            taskId,
            attemptId,
            folder: folderPath,
            ...(startsIn === undefined ? {} : { startsIn }),
          })
    const attachedStartFolder = (
      startFolderId: string | undefined,
      folderPath: SpaceFolder,
      owner: TaskTenancyOwnerBinding | null,
    ) =>
      Effect.gen(function* () {
        if (
          Option.isNone(spaceFolders) ||
          owner === null ||
          startFolderId === undefined ||
          startFolderId === folderPath.folderId
        )
          return undefined
        const folderId =
          Schema.decodeUnknownOption(SpaceFolderIdSchema)(startFolderId)
        if (Option.isNone(folderId)) return undefined
        const folder = yield* spaceFolders.value
          .get(owner.ownerPrincipal, folderId.value)
          .pipe(Effect.option)
        return Option.isSome(folder) &&
          folder.value.kindId !== NativeManagedFileTreeKindMetadata.kindId
          ? folder.value
          : undefined
      })
    const bindNewlyAttachedFolders = (
      start: AttemptStartInput,
      owner: TaskTenancyOwnerBinding | null,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(spaceFolders) || owner === null) return false
        const starting = yield* taskRecords.getTask(start.taskId)
        if (
          Option.isNone(starting) ||
          starting.value.place?.parentWorkspace !== undefined
        )
          return false
        const declared = declaredWorkspaceStrategy(start.input)
        const takesWorkspace =
          declared.kind === "declared"
            ? declared.claim !== null
            : "provider" in start
              ? attemptKindTakesWorkspaceGrant(start.provider.kind)
              : true
        if (
          !takesWorkspace ||
          starting.value.folderBindings.bindings.length === 0
        )
          return false
        const bound = yield* spaceFolders.value.bindSpaceFolder(
          owner.ownerPrincipal,
          start.taskId,
        )
        return (
          bound !== null &&
          bound.revision !== starting.value.folderBindings.revision
        )
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A Folder newly attached to the Space could not be bound to this Task.",
            { taskId: start.taskId, cause },
          ).pipe(Effect.as(false)),
        ),
      )
    const bindSpaceFolder = (
      start: AttemptStartInput,
      owner: TaskTenancyOwnerBinding | null,
      attemptId: string,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(spaceFolders)) return undefined
        const declared = declaredWorkspaceStrategy(start.input)
        const takesWorkspace =
          declared.kind === "declared"
            ? declared.claim !== null
            : "provider" in start
              ? attemptKindTakesWorkspaceGrant(start.provider.kind)
              : true
        if (!takesWorkspace) return undefined
        const starting = yield* taskRecords.getTask(start.taskId)
        if (Option.isSome(starting)) {
          if (starting.value.place?.parentWorkspace !== undefined)
            return undefined
          const folderPath = yield* spaceFolders.value.spaceFolder(
            Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
              starting.value.identity.spaceId,
            ),
          )
          if (
            starting.value.folderBindings.bindings.some(
              (binding) =>
                binding.status === "active" &&
                binding.folderId === folderPath?.folderId,
            )
          )
            return undefined
          if (folderPath !== null)
            yield* newestFoldersHere(
              start.taskId,
              attemptId,
              folderPath,
              yield* attachedStartFolder(
                starting.value.startFolderId,
                folderPath,
                owner,
              ),
            )
        }
        if (!owner)
          return yield* new SchedulerLifecycleError({
            message: `Task ${start.taskId} takes a workspace but has no root Task owner binding to bind its own copy of the Space folder under.`,
            module: "task.scheduler",
          })
        return yield* spaceFolders.value
          .bindSpaceFolder(owner.ownerPrincipal, start.taskId)
          .pipe(Effect.withSpan("task.invocation.plan.bind_folders"))
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SchedulerLifecycleError
            ? cause
            : new SchedulerLifecycleError({
                message: `Task ${start.taskId} could not bind its own copy of the Space folder: ${Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message) ? cause.message : String(cause)}`,
                module: "task.scheduler",
                cause,
              }),
        ),
      )
    const mergeWaitsOn = new Set<string>()
    const mergeUnlanded = (
      dependency: TaskView | undefined,
      pending: ReadonlyArray<{ readonly taskId: string }>,
    ) =>
      dependency !== undefined &&
      (pending.some((request) => request.taskId === dependency.taskId) ||
        dependency.landing?.some(
          (note) => note.kind === "merge_waiting" && note.inHead !== true,
        ) === true)
    const heldOnOf = (taskId: string) =>
      heldOnOtherComputer(taskId).pipe(
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => undefined),
      )
    const personSpeaksIn = (taskId: string, attemptId: string) =>
      Effect.gen(function* () {
        const turnIds = yield* turnsFor({ taskId, attemptId }).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        for (const turnId of turnIds) {
          const said = yield* conversations.turn({ taskId, turnId })
          if (
            said?.entry.author.kind === "person" &&
            said.turn?.origin.source !== FORWARDED_TURN_SOURCE
          )
            return true
        }
        return false
      })
    const dependencyMergesSettled = (input: {
      readonly taskId: string
      readonly attemptId: string
      readonly dependencies: ReadonlyArray<string>
      readonly folder: SpaceFolder
    }) =>
      Effect.gen(function* () {
        if (input.dependencies.length === 0 || Option.isNone(folderPaths))
          return
        const services = folderPaths.value
        const pending = yield* waitingMergesOf().pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        const spoken = yield* Effect.cached(
          personSpeaksIn(input.taskId, input.attemptId),
        )
        const held = yield* Effect.filter(input.dependencies, (taskId) =>
          Effect.gen(function* () {
            const heldOn = yield* heldOnOf(taskId)
            if (heldOn === undefined) return true
            const { away } = yield* computersOfAMerge(services, {
              folder: input.folder,
              heldOn,
            })
            if (away === null) return true
            const dependency = yield* taskQueries.getTask(taskId)
            if (
              Option.isSome(dependency) &&
              parentTaskIdOf(dependency.value) === input.taskId
            )
              return false
            return !(yield* spoken)
          }),
        )
        for (const taskId of held) mergeWaitsOn.add(taskId)
        const unlanded = yield* Effect.filter(held, (taskId) =>
          taskQueries
            .getTask(taskId)
            .pipe(
              Effect.map((dependency) =>
                mergeUnlanded(Option.getOrUndefined(dependency), pending),
              ),
            ),
        )
        const waited = unlanded[0]
        if (waited === undefined) {
          yield* dependencyMergesHere(services, {
            folder: input.folder,
            dependencies: held,
          })
          return
        }
        const dependency = yield* taskQueries.getTask(waited)
        yield* dependencyMergeWaits({
          taskId: waited,
          reason:
            Option.getOrUndefined(dependency)?.landing?.find(
              (note) => note.kind === "merge_waiting",
            )?.reason ?? null,
        })
      })
    const mergeMarksOf = (input: {
      readonly task: TaskRecord
      readonly results: ReadonlyArray<TaskDependencyResult>
    }) =>
      Effect.gen(function* () {
        if (input.results.length === 0) return input.results
        const folderPath =
          Option.isNone(folderPaths) || Option.isNone(spaceFolders)
            ? null
            : yield* spaceFolders.value.spaceFolder(
                Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
                  input.task.identity.spaceId,
                ),
              )
        const pending =
          folderPath === null
            ? []
            : yield* waitingMergesOf().pipe(
                Effect.provideService(SqliteGatewayDatabase, sqlite),
              )
        const names = new Map<string, string>()
        const nameOf = (computerId: string) =>
          Effect.gen(function* () {
            const known = names.get(computerId)
            if (known !== undefined) return known
            const name =
              computerId === coreComputer.computerId
                ? Option.getOrElse(yield* thisComputerName, () => computerId)
                : yield* pairedComputerName(pairings, computerId)
            names.set(computerId, name)
            return name
          })
        return yield* Effect.forEach(input.results, (result) =>
          Effect.gen(function* () {
            const dependency = Option.getOrUndefined(
              yield* taskQueries.getTask(result.taskId),
            )
            const ran =
              dependency === undefined
                ? undefined
                : latestOwnAttempt(dependency)?.place
            const placed =
              ran?.host !== undefined &&
              dependency?.place?.parentWorkspace === input.task.taskId &&
              ran.host.computerId !== coreComputer.computerId
                ? {
                    ...result,
                    changesIn: { computer: yield* nameOf(ran.host.computerId) },
                  }
                : result
            if (
              folderPath === null ||
              Option.isNone(folderPaths) ||
              !mergeUnlanded(dependency, pending)
            )
              return placed
            const heldOn = yield* heldOnOf(result.taskId)
            if (heldOn === undefined) return placed
            const { computer } = yield* computersOfAMerge(folderPaths.value, {
              folder: folderPath,
              heldOn,
            })
            return { ...placed, mergeWaits: { computer } }
          }),
        )
      })
    const newestFolderWhenUnedited = (
      start: AttemptStartInput,
      attemptId: string,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(spaceFolders)) return false
        const starting = yield* taskRecords.getTask(start.taskId)
        if (
          Option.isNone(starting) ||
          starting.value.place?.parentWorkspace !== undefined
        )
          return false
        const folderPath = yield* spaceFolders.value.spaceFolder(
          Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
            starting.value.identity.spaceId,
          ),
        )
        const held =
          folderPath === null
            ? undefined
            : starting.value.folderBindings.bindings.find(
                (binding) =>
                  binding.kind === "workspace" &&
                  binding.status === "active" &&
                  binding.folderId === folderPath.folderId,
              )
        if (folderPath === null || held?.kind !== "workspace") return false
        const copies = yield* liveCopiesOf(start.taskId).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        if (copies.some((copy) => copy.folderId === folderPath.folderId))
          return false
        const dependencies = Option.match(decodeDeliveredResults(start.input), {
          onNone: () => [],
          onSome: (delivered) =>
            delivered.dependencyResults.map((result) => result.taskId),
        })
        yield* dependencyMergesSettled({
          taskId: start.taskId,
          attemptId,
          dependencies,
          folder: folderPath,
        })
        yield* newestFoldersHere(start.taskId, attemptId, folderPath)
        const owners = yield* spaceFolders.value.ownerFolder(
          Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
            starting.value.identity.spaceId,
          ),
        )
        const ownerBinding =
          owners === null ||
          copies.some((copy) => copy.folderId === owners.folderId)
            ? undefined
            : starting.value.folderBindings.bindings.find(
                (binding) =>
                  binding.kind === "workspace" &&
                  binding.status === "active" &&
                  binding.folderId === owners.folderId,
              )
        const unedited = [
          { folderId: folderPath.folderId, binding: held },
          ...(owners === null || ownerBinding?.kind !== "workspace"
            ? []
            : [{ folderId: owners.folderId, binding: ownerBinding }]),
        ]
        let moved = false
        for (const each of unedited) {
          const rebased = yield* spaceFolders.value.rebaseTaskBinding(
            start.taskId,
            each.folderId,
          )
          if (
            rebased.kind === "workspace" &&
            rebased.baseVersionRef.versionId !==
              each.binding.baseVersionRef.versionId
          )
            moved = true
        }
        return moved
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TaskWaitsForFolder
            ? cause
            : new SchedulerLifecycleError({
                message: `Task ${start.taskId} could not read its Space folder's newest version.`,
                module: "task.scheduler",
                cause,
              }),
        ),
      )
    const placementRequest = makeAttemptPlacementRequest({
      spaces,
      runtimePackBindings,
    })
    const placementFailure =
      (message: string) =>
      (cause: unknown): SchedulerLifecycleError =>
        cause instanceof SchedulerLifecycleError
          ? cause
          : new SchedulerLifecycleError({
              message: `${message} ${cause instanceof Error ? cause.message : String(cause)}`,
              module: "task.scheduler",
              cause,
            })
    const firstPlaceOf = (request: AttemptPlacementRequest, agent: boolean) =>
      Effect.gen(function* () {
        const taskId = request.operationRef.taskId
        const pinned = request.placement.place
        const order = Option.isNone(placeAuthority)
          ? null
          : yield* placeAuthority.value
              .launchOrder(taskId)
              .pipe(Effect.orElseSucceed(() => null))
        const usable = (order?.entries ?? []).filter(
          (entry) =>
            entry.refusal === null && entry.declaration?.available !== false,
        )
        if (!pinned && order?.automatic && Option.isSome(places)) {
          const selected = yield* places.value.automaticPlace({
            order: order.automatic,
            taskId,
            personId: request.runtimePackSourceInput.personId,
            spaceId: request.placement.spaceId,
            candidates: usable,
          })
          if (selected) return { first: selected, selected: true }
        }
        const here = (choice: TaskPlaceChoice) =>
          choice.host === undefined ||
          choice.host.computerId === coreComputer.computerId
        const first =
          pinned === undefined
            ? usable[0]?.choice
            : here(pinned) &&
                !usable.some(
                  (entry) =>
                    entry.choice.placeId === pinned.placeId &&
                    here(entry.choice),
                )
              ? usable.find((entry) => entry.choice.placeId === pinned.placeId)
                  ?.choice
              : pinned
        return {
          first: agent
            ? (first ?? order?.pinned ?? order?.entries[0]?.choice ?? undefined)
            : first,
          selected: false,
        }
      })
    const spaceHasNoPlace = (taskId: string) =>
      Option.isNone(placeAuthority)
        ? Effect.succeed(false)
        : placeAuthority.value.launchOrder(taskId).pipe(
            Effect.map(
              (order) =>
                order !== null &&
                order.pinned === null &&
                order.refusal?.reason === "no_place_attached",
            ),
            Effect.orElseSucceed(() => false),
          )
    const hasNoPlace = (request: AttemptPlacementRequest) =>
      request.placement.place !== undefined
        ? Effect.succeed(false)
        : spaceHasNoPlace(request.operationRef.taskId)
    const remoteDefaultPlace = (input: {
      readonly request: AttemptPlacementRequest
      readonly agent: boolean
    }) =>
      Effect.gen(function* () {
        const taskId = input.request.operationRef.taskId
        const { first, selected } = yield* firstPlaceOf(
          input.request,
          input.agent,
        )
        const host = first?.host?.computerId
        if (first === undefined || host === undefined) return undefined
        if (host === coreComputer.computerId && !selected) return undefined
        const place = {
          placeId: first.placeId,
          host: { computerId: host },
          source: "chosen",
        } satisfies TaskPlaceChoice
        if (host === coreComputer.computerId)
          return { reached: true, here: true, place }
        if (input.agent) {
          if (
            !selected &&
            !input.request.placement.place &&
            Option.isSome(places)
          ) {
            const available = yield* places.value.agentDefault(taskId, first)
            if (available)
              return {
                reached: true,
                here: available.computerId === coreComputer.computerId,
                place: {
                  placeId: available.placeId,
                  host: { computerId: available.computerId },
                  source: "chosen",
                } satisfies TaskPlaceChoice,
              }
          }
          return { reached: true, here: false, place }
        }
        const link = yield* Effect.serviceOption(PlacesPeerLink)
        if (Option.isNone(link)) return undefined
        const reached = yield* link.value.reaches({
          computerId: host,
          computer: yield* pairedComputerName(pairings, host),
          personId: input.request.runtimePackSourceInput.personId,
          taskId,
          placeId: first.placeId,
        })
        const instead =
          reached ||
          input.request.placement.place !== undefined ||
          Option.isNone(places)
            ? undefined
            : yield* places.value.upInsteadOfAsleep(taskId, {
                placeId: first.placeId,
                computerId: host,
              })
        if (instead === undefined || instead.kind === "awake")
          return { reached, here: false, place }
        if (instead.kind === "waits")
          return { reached, here: false, place, note: instead.note }
        return {
          reached: true,
          here: instead.place.computerId === coreComputer.computerId,
          place: {
            placeId: instead.place.placeId,
            host: { computerId: instead.place.computerId },
            source: "chosen",
          } satisfies TaskPlaceChoice,
        }
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.orElseSucceed(() => undefined),
      )
    const placesWaitChoice = (
      taskId: string,
      names: ReadonlyArray<string> | undefined,
    ) =>
      Effect.gen(function* () {
        if (names === undefined || Option.isNone(placeAuthority))
          return undefined
        const request = placesWaitRequest(names)
        if (Option.isNone(request)) return undefined
        const pin = yield* placeAuthority.value
          .pinForTask(taskId, request.value)
          .pipe(Effect.option)
        if (Option.isNone(pin)) return undefined
        return { ...pin.value, source: "chosen" } satisfies TaskPlaceChoice
      })
    const agentStartsAnyway = (request: AttemptPlacementRequest) =>
      firstPlaceOf(request, true).pipe(
        Effect.map(({ first }) =>
          first === undefined
            ? undefined
            : {
                kind: "remote_place" as const,
                place: {
                  placeId: first.placeId,
                  host: {
                    computerId:
                      first.host?.computerId ?? coreComputer.computerId,
                  },
                  source: "chosen",
                } satisfies TaskPlaceChoice,
                down: true,
              },
        ),
      )
    const confirmedPlace = (result: ChildConfirmation) =>
      result && typeof result !== "string"
        ? Effect.fail(
            new PlacementRefused({
              refusal: {
                reason: "nothing_can_run",
                placeId: null,
                message: result.refusal,
              },
            }),
          )
        : Effect.succeed(result)
    const confirmChildPlace = (taskId: string, spaceId: string) =>
      Effect.gen(function* () {
        if (
          Option.isNone(surfaceSelection) ||
          !surfaceSelection.value.currentSeat ||
          Option.isNone(agentChildren)
        )
          return null
        const seat = yield* surfaceSelection.value
          .currentSeat({ taskId, spaceId })
          .pipe(Effect.orElseSucceed(() => null))
        if (!seat || seat.holderComputer.computerId !== coreComputer.computerId)
          return null
        return yield* agentChildren.value
          .confirm(taskId, seat)
          .pipe(Effect.flatMap(confirmedPlace))
      })
    const childWaitStatement =
      "Waiting for this computer to confirm the child Task’s current seat, permissions and available Place."
    const childUnavailable = () =>
      Effect.succeed<WaitForHost>({
        kind: "wait",
        hosts: [],
        ownOfferLapsed: true,
      })
    const reserveSurface = (input: {
      readonly request: AttemptPlacementRequest
      readonly refused: ReadonlyArray<string>
      readonly agent: boolean
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(surfaceSelection))
          return yield* new SchedulerLifecycleError({
            message: "Execution-surface selection is unavailable.",
            module: "task.scheduler",
          })
        const selection = surfaceSelection.value
        const skipped: ReadonlyArray<SkippedPlace> = input.refused.map(
          (placeId) => ({
            placeId,
            computerId: coreComputer.computerId,
            computer: "this computer",
            refusal: "The place could not start this Attempt.",
            unreachable: false,
          }),
        )
        if (
          !input.request.placement.coLocate &&
          input.agent &&
          (yield* hasNoPlace(input.request))
        )
          return {
            kind: "remote_place" as const,
            place: {
              placeId: UNPLACED_PLACE,
              host: { computerId: coreComputer.computerId },
              source: "default",
            } satisfies TaskPlaceChoice,
            down: true,
          }
        const remotePlace = input.request.placement.coLocate
          ? undefined
          : yield* remoteDefaultPlace({
              request: input.request,
              agent: input.agent,
            })
        let startHere: TaskPlaceChoice | undefined =
          remotePlace?.here === true ? remotePlace.place : undefined
        const colocated = input.request.placement.coLocate === true
        const childId = input.request.operationRef.taskId
        if (colocated) {
          const placeId = yield* confirmChildPlace(
            childId,
            input.request.placement.spaceId,
          )
          if (!placeId) return yield* childUnavailable()
          startHere = {
            placeId,
            host: { computerId: coreComputer.computerId },
            source: "chosen",
          }
        }
        if (remotePlace?.reached === true && startHere === undefined)
          return {
            kind: "remote_place" as const,
            place: remotePlace.place,
            down: false,
          }
        if (remotePlace !== undefined && startHere === undefined)
          return {
            kind: "wait" as const,
            hosts: [
              {
                computerId: remotePlace.place.host.computerId,
                placeId: remotePlace.place.placeId,
                state: "offline" as const,
                ...("note" in remotePlace ? { note: remotePlace.note } : {}),
              },
            ],
          }
        const reserved = yield* retryFleetPeerBackpressure(
          Effect.gen(function* () {
            return yield* selection.reserve({
              placement:
                startHere === undefined
                  ? input.request.placement
                  : {
                      ...input.request.placement,
                      place: startHere,
                      checkPlace: true as const,
                    },
              runtimePackRequirementPlan:
                input.request.plannedRuntimePacks.requirementPlan,
              operationRef: input.request.operationRef,
              requestedAt: new Date(
                yield* Clock.currentTimeMillis,
              ).toISOString(),
              skipped,
            })
          }),
          { budgetMillis: 65000 },
        ).pipe(
          Effect.catchIf(
            (failure) =>
              colocated &&
              "code" in failure &&
              failure.code === "holder_unavailable",
            childUnavailable,
          ),
          Effect.catch((failure) =>
            Option.match(
              decodePlaceRefusal(
                "placeRefusal" in failure ? failure.placeRefusal : undefined,
              ),
              {
                onSome: (refusal) =>
                  Effect.fail(new PlacementRefused({ refusal })),
                onNone: () => Effect.fail(failure),
              },
            ),
          ),
        )
        if (colocated && reserved.kind === "reserved") {
          const selected = reserved.selectedOffer
          const confirmed =
            startHere &&
            Option.isSome(agentChildren) &&
            selected.targetComputer.computerId === coreComputer.computerId &&
            startHere.placeId === selected.profile.place.placeId
              ? yield* agentChildren.value.confirm(
                  childId,
                  reserved.taskSeat,
                  startHere.placeId,
                )
              : null
          if (!startHere || confirmed !== startHere.placeId) {
            if (selection.release) yield* selection.release(reserved)
            yield* confirmedPlace(confirmed)
            return yield* childUnavailable()
          }
        }
        if (reserved.kind === "wait" && input.agent && !colocated) {
          const anyway = yield* agentStartsAnyway(input.request)
          if (anyway !== undefined) return anyway
        }
        return reserved
      })
    const setupStartedFor = (spaceId: string) =>
      prebuildSpaceVmSetups(spaceId).pipe(Effect.forkDetach, Effect.asVoid)
    const keptPlanHolds = (input: {
      readonly taskId: string
      readonly kept: string | null
      readonly planned: string | null
      readonly folderMoved: boolean
    }) =>
      Effect.gen(function* () {
        if (input.kept === input.planned && !input.folderMoved)
          return { holds: true as const }
        if (input.kept === null || input.planned === null)
          return { holds: false as const, detail: "null_plan_key" }
        if (Option.isNone(resourceRuntime))
          return { holds: false as const, detail: "no_resource_runtime" }
        const moves = folderBaseMovesBetween(input.kept, input.planned)
        if (Option.isNone(moves))
          return { holds: false as const, detail: "plan_key_mismatch" }
        if (moves.value.length === 0 && !input.folderMoved)
          return { holds: true as const }
        return (yield* resourceRuntime.value.taskViewsAreCopies(input.taskId))
          ? { holds: false as const, detail: "copy_view" }
          : { holds: true as const }
      })
    const showingRunnerRoomWait = <A, E, R>(
      taskId: string,
      ready: Effect.Effect<A, E, R>,
    ) =>
      Option.isNone(places)
        ? ready
        : Effect.flatMap(thisComputerName, (name) =>
            places.value.showingRunnerRoomWait(
              {
                taskId,
                computerName: Option.getOrElse(
                  name,
                  () => coreComputer.computerId,
                ),
              },
              ready,
            ),
          )
    const placeAttempt = (input: {
      readonly start: AttemptStartInput
      readonly planned: PlannedStart
      readonly attemptId: string
      readonly refused: ReadonlyArray<string>
      readonly pinned: TaskPlaceChoice | null
      readonly kept: KeptInstance | undefined
      readonly waitingShownFor: AttemptRow | null
      readonly digestOf: (
        start: ResolvedAttemptStartInput,
      ) => Effect.Effect<string>
    }) =>
      Effect.gen(function* () {
        const task = input.planned.task
        yield* stopBackgroundCompaction(task.taskId)
        if (!placeOpenWhenPlaced.has(input.attemptId))
          placeOpenWhenPlaced.set(
            input.attemptId,
            Option.isSome(places) &&
              (yield* places.value.sessions).some(
                (session) => session.taskId === task.taskId,
              ),
          )
        const login = yield* users.loginOfPerson(task.identity.personId)
        if (
          login?.status === "paused" ||
          (yield* memberAccessRevoked(sqlite, {
            spaceId: task.identity.spaceId,
            memberId: task.identity.personId,
          }).pipe(Effect.orElseSucceed(() => false)))
        )
          return yield* new PlacementRefused({
            refusal: {
              reason: "nothing_can_run",
              placeId: null,
              message:
                "This Task's person no longer has access to this Outer, so nothing can run for it until an admin restores their access.",
            },
          })
        yield* workArrivedInSpace({
          personId: task.identity.personId,
          spaceId: task.identity.spaceId,
        })
        const folderMoved = folderMovedFor.delete(task.taskId)
        const lateEntries = lateEntriesFor.delete(task.taskId)
        const waitedChoice =
          (task.executor?.kind ?? "agent") === "agent"
            ? yield* placesWaitChoice(
                task.taskId,
                placesWaitedOn(
                  task.content.turns,
                  new Set(carriedTurnIds(input.start)),
                ),
              )
            : undefined
        if (input.kept !== undefined) {
          const keptPlace = input.kept
          const reused =
            waitedChoice !== undefined
              ? ({ kind: "drop", cause: "waited_choice" } as const)
              : input.refused.length > 0
                ? ({ kind: "drop", cause: "refused_places" } as const)
                : input.pinned !== null &&
                    input.pinned.placeId !== keptPlace.placeId
                  ? ({ kind: "drop", cause: "pinned_place" } as const)
                  : Option.isNone(placePreparation)
                    ? ({ kind: "drop", cause: "no_place_preparation" } as const)
                    : yield* Effect.gen(function* () {
                        if (
                          automaticChild(task.origin) &&
                          (yield* confirmChildPlace(
                            task.taskId,
                            task.identity.spaceId,
                          )) !== keptPlace.placeId
                        ) {
                          yield* wakeHostWaitsAfterALapsedOffer
                          return {
                            kind: "waiting" as const,
                            reason: "host" as const,
                            hosts: [],
                            statement: childWaitStatement,
                          }
                        }
                        const preparation = placePreparation.value
                        const keptDigest = yield* input.digestOf(
                          input.planned.prepared.start,
                        )
                        const copyRetired = yield* copyRetiredSince({
                          taskId: task.taskId,
                          at: keptPlace.since,
                        }).pipe(
                          Effect.provideService(SqliteGatewayDatabase, sqlite),
                          Effect.mapError(
                            placementFailure(
                              `Attempt ${input.attemptId}'s edit copies could not be read.`,
                            ),
                          ),
                        )
                        const copySwept = Option.isSome(resourceRuntime)
                          ? yield* resourceRuntime.value.takeCopySwept(
                              task.taskId,
                            )
                          : false
                        const setupOutdated = yield* keptOutdatedBySetup({
                          spaceId: task.identity.spaceId,
                          placeId: keptPlace.placeId,
                          since: keptPlace.since,
                        })
                        let sameWorkspace = true
                        if (
                          (task.executor?.kind ?? "agent") === "agent" &&
                          !automaticChild(task.origin) &&
                          Option.isSome(places)
                        ) {
                          const preferred = input.pinned
                            ? {
                                placeId: input.pinned.placeId,
                                computerId:
                                  input.pinned.host?.computerId ??
                                  coreComputer.computerId,
                              }
                            : yield* places.value.agentDefault(task.taskId)
                          sameWorkspace =
                            preferred === undefined
                              ? keptPlace.placeId === UNPLACED_PLACE
                              : preferred.placeId === keptPlace.placeId &&
                                preferred.computerId ===
                                  keptPlace.workspaceComputerId
                        }
                        const planHolds =
                          sameWorkspace &&
                          keptDigest === keptPlace.digest &&
                          !copyRetired &&
                          !copySwept &&
                          !lateEntries
                            ? yield* keptPlanHolds({
                                taskId: task.taskId,
                                kept: keptPlace.planKey,
                                planned: input.planned.key,
                                folderMoved,
                              })
                            : undefined
                        const cause = !sameWorkspace
                          ? "workspace"
                          : keptDigest !== keptPlace.digest
                            ? "digest"
                            : copyRetired
                              ? "copy_retired"
                              : copySwept
                                ? "copy_swept"
                                : lateEntries
                                  ? "late_entries"
                                  : planHolds !== undefined && !planHolds.holds
                                    ? "kept_plan"
                                    : setupOutdated
                                      ? "setup_outdated"
                                      : undefined
                        const detail =
                          planHolds !== undefined && !planHolds.holds
                            ? planHolds.detail
                            : undefined
                        const current =
                          cause === undefined
                            ? yield* preparation
                                .kept(task.taskId)
                                .pipe(
                                  Effect.mapError(
                                    placementFailure(
                                      `Attempt ${input.attemptId}'s kept place could not be read.`,
                                    ),
                                  ),
                                )
                            : null
                        const taken =
                          current !== null && (yield* current.promote)
                        if (current !== null && !taken)
                          yield* Effect.logInfo(
                            "The Attempt's kept place was being reclaimed for other work as it started, so it is placed in a fresh environment.",
                            {
                              code: "kept_place_reclaimed",
                              taskId: task.taskId,
                              attemptId: input.attemptId,
                            },
                          )
                        if (taken) {
                          return {
                            kind: "placed" as const,
                            placeId: keptPlace.placeId,
                            computerId: coreComputer.computerId,
                            workspaceComputerId: keptPlace.workspaceComputerId,
                            reused: true,
                            digest: keptDigest,
                            passedOver: [],
                          }
                        }
                        return {
                          kind: "drop" as const,
                          cause:
                            cause ??
                            (current === null
                              ? "no_kept_place"
                              : "kept_place_reclaimed"),
                          ...(detail === undefined ? {} : { detail }),
                        }
                      })
          if (reused.kind !== "drop") return reused
          yield* closeHarnessSession(task.taskId, {
            reason: "place_not_kept",
            cause: reused.cause,
            ...("detail" in reused && reused.detail !== undefined
              ? { detail: reused.detail }
              : {}),
            attemptId: input.attemptId,
          })
        }
        const requested = yield* placementRequest({
          start: input.planned.prepared.start,
          preparedStart: input.planned.prepared,
          task,
          operationHash: yield* scheduleSemanticInputDigest(input.start),
        })
        const pinned = waitedChoice ?? input.pinned
        const request =
          pinned === null
            ? requested
            : {
                ...requested,
                placement: {
                  ...requested.placement,
                  place: pinned,
                },
              }
        const personWaits = aPersonWaitsOn(task, input.start)
        const agent =
          (task.executor?.kind ?? "agent") === "agent" &&
          waitedChoice === undefined
        const reserved = yield* behindBackgroundUnless(
          personWaits,
          Effect.flatMap(
            personWaits || agent || input.refused.length > 0
              ? Effect.succeed(undefined)
              : roomGoneAhead({
                  attemptId: input.attemptId,
                  listed: pinned === null ? task.place?.list : [pinned],
                }),
            (queuedBehind) =>
              queuedBehind === undefined
                ? reserveSurface({
                    request,
                    refused: input.refused,
                    agent,
                  }).pipe(
                    Effect.withSpan("task.invocation.place.reserve", {
                      attributes: { taskId: task.taskId, personWaits },
                    }),
                  )
                : Effect.succeed(queuedBehind),
          ),
        )
        yield* letGoOfRoom(
          input.attemptId,
          reserved.kind !== "reserved" &&
            !(
              reserved.kind === "wait" &&
              reserved.hosts.some((host) => host.state === "full")
            ),
        )
        if (reserved.kind === "wait") {
          const explained = yield* explainPlaceWait({
            hosts: reserved.hosts,
            spaceId: task.identity.spaceId,
            attemptId: input.attemptId,
            localComputerId: coreComputer.computerId,
            provisioning: Option.map(
              placeAttachments,
              (attachments) => attachments.provisioning,
            ),
          })
          if (explained.cannotRun !== null)
            return yield* new SchedulerLifecycleError({
              message: explained.cannotRun,
              module: "task.scheduler",
            })
          const reason = reserved.hosts.some((host) => host.state === "full")
            ? ("room" as const)
            : reserved.hosts.length > 0 &&
                reserved.hosts.every((host) => host.state === "setup")
              ? ("setup" as const)
              : ("host" as const)
          if (reason === "setup") yield* setupStartedFor(task.identity.spaceId)
          if (reason === "host") {
            const ownHostOffline =
              reserved.ownOfferLapsed !== true &&
              reserved.hosts.some(
                (host) =>
                  host.computerId === coreComputer.computerId &&
                  host.state === "offline",
              )
            const awayHosts = new Set(
              reserved.hosts.flatMap((host) =>
                host.computerId !== coreComputer.computerId &&
                host.state === "offline"
                  ? [host.computerId]
                  : [],
              ),
            )
            if (!hostWaitsTold.has(input.attemptId)) {
              if (hostWaitsTold.size >= HOST_WAITS_TOLD) hostWaitsTold.clear()
              hostWaitsTold.add(input.attemptId)
              yield* Effect.logInfo(
                "An Attempt waits for a host to run it: these are the hosts it waits for and their states.",
                {
                  code: "host_wait",
                  taskId: task.taskId,
                  attemptId: input.attemptId,
                  hosts: reserved.hosts,
                  plannedAgain:
                    reserved.ownOfferLapsed === true
                      ? "in about a second, since this computer's own offer lapsed"
                      : ownHostOffline
                        ? "shortly, then at longer intervals while this computer offers no place for it"
                        : awayHosts.size > 0
                          ? "as soon as a computer it waits for answers a ping, and when a host's offers, readiness or pairing change"
                          : "when a host's offers, readiness or pairing change",
                },
              )
            }
            yield* Effect.forEach(awayHosts, wakeHostWaitsWhenAnswering, {
              discard: true,
            })
            if (reserved.ownOfferLapsed === true)
              yield* wakeHostWaitsAfterALapsedOffer
            else if (ownHostOffline) yield* wakeHostWaitsForOwnHost
          }
          if (
            reason === "room" &&
            reserved.hosts.every(
              (host) =>
                host.state === "full" &&
                host.computerId === coreComputer.computerId,
            )
          )
            waitsForRoomOn(
              input.attemptId,
              reserved.hosts.map(({ computerId, placeId }) => ({
                computerId,
                placeId,
              })),
            )
          return {
            kind: "waiting" as const,
            reason,
            hosts: explained.hosts,
            ...(request.placement.coLocate && !reserved.hosts.length
              ? { statement: childWaitStatement }
              : {}),
          }
        }
        if (reserved.kind === "wait_for_owner")
          return {
            kind: "waiting" as const,
            reason: "owner" as const,
            hosts: [],
            statement: reserved.statement,
          }
        if (reserved.kind !== "reserved" && reserved.kind !== "remote_place")
          return yield* new SchedulerLifecycleError({
            message: `Execution-surface reservation was refused: ${reserved.code}. ${reserved.message}`,
            module: "task.scheduler",
          })
        if (input.waitingShownFor !== null)
          yield* clearShownWaiting(input.waitingShownFor)
        hostWaitsTold.delete(input.attemptId)
        ownHostRetry.afterMs = OWN_HOST_TRIED_AGAIN_FIRST_MS
        const remotePlace =
          reserved.kind === "remote_place" ? reserved.place : undefined
        if (remotePlace?.host !== undefined)
          answeringHosts.delete(remotePlace.host.computerId)
        const computerId =
          reserved.kind === "remote_place"
            ? coreComputer.computerId
            : reserved.offer.targetComputer.computerId
        const declared =
          reserved.kind === "remote_place" || Option.isNone(placeRegistry)
            ? undefined
            : (yield* placeRegistry.value.resolve({
                exactBinding: {
                  providerId: reserved.offer.providerId,
                  profileId: reserved.offer.profileId,
                  selectedComputerId: computerId,
                },
              })).candidate.profile.place
        const placeId =
          reserved.kind === "remote_place"
            ? reserved.place.placeId
            : (declared?.placeId ?? reserved.offer.profileId)
        const destination = remotePlace?.host?.computerId ?? computerId
        const wasChosen =
          request.placement.place !== undefined ||
          (task.place?.list?.length ?? 0) > 0
        const reason = wasChosen
          ? "This Task uses the place you selected."
          : reserved.kind === "remote_place" && reserved.down
            ? "Waiting for a computer that can run this Task’s tools."
            : destination === coreComputer.computerId
              ? "This computer can run the Task without sending its files elsewhere."
              : "This computer can run the tools in the selected Space with the current permissions."
        yield* recordTaskContinuity(
          sqlite,
          {
            ownerId: task.identity.personId,
            taskId: task.taskId,
            spaceId: task.identity.spaceId,
          },
          { selectedPlace: placeId, selectedComputer: destination, reason },
        ).pipe(Effect.ignore)
        const { attemptId: _attemptId, ...packSource } =
          request.runtimePackSourceInput
        const digest = yield* input.digestOf(input.planned.prepared.start)
        const placed = {
          kind: "placed" as const,
          placeId,
          computerId,
          workspaceComputerId: destination,
          reused: false,
          digest,
          passedOver: reserved.kind === "reserved" ? reserved.passedOver : [],
        }
        if (shellProgramOf(input.planned.prepared.start.input) !== undefined)
          return placed
        const place = Option.isNone(placePreparation)
          ? null
          : yield* placePreparation.value
              .ensure(
                task.taskId,
                "work",
                {
                  ...packSource,
                  selectedComputerId: computerId,
                  place: remotePlace ?? {
                    placeId,
                    host: { computerId },
                    source: "chosen",
                  },
                  ...(reserved.kind === "reserved"
                    ? { reservedOffer: reserved.selectedOffer }
                    : { offerless: true, down: reserved.down }),
                  runtimePacks: request.plannedRuntimePacks.requirementPlan,
                  sessionDigest: digest,
                },
                preparationSpacePlanOf(input.planned.space),
              )
              .pipe(
                Effect.withSpan("task.invocation.place.place", {
                  attributes: { taskId: task.taskId },
                }),
                Effect.tap((prepared) =>
                  prepared === null
                    ? Effect.void
                    : Effect.all(
                        [
                          showingRunnerRoomWait(task.taskId, prepared.ready),
                          openSessionBeside({
                            handle: prepared,
                            planned: input.planned,
                            digest,
                          }),
                        ],
                        { concurrency: "unbounded", discard: true },
                      ),
                ),
                Effect.catch((cause) =>
                  cause instanceof StandingPlaceNotUp
                    ? Effect.succeed(
                        new SetupNotBuilt({ reason: cause.message }),
                      )
                    : diskIsFull(cause)
                      ? Effect.fail(cause)
                      : setupWaitFor({
                          spaceId: task.identity.spaceId,
                          placeId,
                          attemptId: input.attemptId,
                        }).pipe(
                          Effect.flatMap((wait) =>
                            wait.kind === "waits"
                              ? Effect.succeed(
                                  new SetupNotBuilt({ reason: wait.reason }),
                                )
                              : standingPlaceWait({
                                  spaceId: task.identity.spaceId,
                                  placeId,
                                  taskId: task.taskId,
                                }).pipe(
                                  Effect.flatMap((reason) =>
                                    reason === null
                                      ? Effect.fail(cause)
                                      : Effect.succeed(
                                          new SetupNotBuilt({ reason }),
                                        ),
                                  ),
                                ),
                          ),
                        ),
                ),
                Effect.mapError(
                  placementFailure(
                    `Attempt ${input.attemptId}'s place could not be made ready.`,
                  ),
                ),
              )
        if (place instanceof SetupNotBuilt) {
          yield* releaseSurfaceReservation(input.attemptId)
          yield* setupStartedFor(task.identity.spaceId)
          const reason = place.reason
          return {
            kind: "waiting" as const,
            reason: "setup" as const,
            hosts: [
              {
                computerId,
                placeId,
                state: "setup" as const,
                ...(reason === null ? {} : { note: reason }),
              },
            ],
          }
        }
        if (place === null)
          return {
            kind: "refused" as const,
            placeId,
            reason: "The place cannot hold this Task's harness.",
          }
        return placed
      })

    const tellFailedRun = (input: {
      readonly taskId: string
      readonly attemptId: string
    }) =>
      Effect.gen(function* () {
        const task = Option.getOrUndefined(
          yield* taskRecords.getTask(input.taskId),
        )
        if (task === undefined) return
        const waited = yield* dependentsOf([task.taskId]).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        const askedDuringRun = yield* sqlite.db
          .select({ taskId: executionDependencies.sourceTaskId })
          .from(executionDependencies)
          .innerJoin(
            executionAttempts,
            eq(executionAttempts.attemptId, input.attemptId),
          )
          .where(
            and(
              eq(executionDependencies.dependentTaskId, task.taskId),
              gte(executionDependencies.createdAt, executionAttempts.startedAt),
            ),
          )
          .all()
        const asking = yield* Effect.forEach(askedDuringRun, (source) =>
          taskRecords.getTask(source.taskId),
        ).pipe(
          Effect.map((sources) =>
            sources.some(
              (source) =>
                Option.isSome(source) &&
                source.value.external?.kind === "request" &&
                source.value.settlement?.lifecycle !== "terminal",
            ),
          ),
        )
        yield* raiseFromRun({
          task,
          shortId: taskQueries.getTask(input.taskId).pipe(
            Effect.map((view) =>
              Option.match(view, {
                onNone: () => input.taskId,
                onSome: (shown) => shown.shortId,
              }),
            ),
            Effect.orElseSucceed(() => input.taskId),
          ),
          attemptId: input.attemptId,
          waitedOn: waited.length > 0,
          asking,
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        }).pipe(Effect.provide(readRestrictionContext))
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                `The outcome of a run of Task ${input.taskId} could not be raised.`,
                { attemptId: input.attemptId, cause: Cause.pretty(cause) },
              ),
        ),
      )
    const releaseTasks = (taskIds: ReadonlyArray<string>) =>
      taskIds.length === 0
        ? Effect.void
        : coreRelease(taskIds).pipe(
            coreServices,
            Effect.asVoid,
            Effect.mapError(
              coreLifecycleError(
                `The Tasks ${taskIds.join(", ")} could not be released.`,
              ),
            ),
          )
    const coreServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(ExecutionCoreTasks, coreTasks),
        Effect.provideService(ExecutionCorePlaces, corePlaces),
        Effect.provideService(ExecutionCoreComputer, coreComputer),
        Effect.provideService(ExecutionCoreCommit, coreCommit),
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.provideService(ContentObjects, contentObjects),
        Effect.provideService(Crypto.Crypto, effectCrypto),
      )
    const coreLifecycleError =
      (message: string) =>
      (cause: unknown): SchedulerLifecycleError =>
        new SchedulerLifecycleError({
          message: `${message} ${cause instanceof Error ? cause.message : String(cause)}`,
          module: "task.scheduler",
          cause,
        })
    const isCoreStoreFailure = (
      cause: unknown,
    ): cause is ExecutionCoreStoreError | ExecutionCoreTaskError =>
      cause instanceof ExecutionCoreStoreError ||
      cause instanceof ExecutionCoreTaskError
    type PreparedCoreAttempt = {
      readonly started: TaskAttemptRef
      readonly handed: HandedIn
    }
    const handedOff = new Map<string, HandedIn>()
    const startedViewOf = (
      started: TaskAttemptRef,
      startedAt: string,
    ): TaskAttemptRef => ({
      ...started,
      metrics: {
        ...started.metrics,
        time: { ...started.metrics.time, startedAt },
      },
    })
    const recordStartedAttempt = (
      row: AttemptRow,
      prepared: PreparedCoreAttempt,
    ) =>
      Effect.gen(function* () {
        const { definitionSelection, readSpaces } = prepared.handed.planned
        if (definitionSelection !== null)
          yield* kernel.recordExecutionSelection({
            taskId: row.taskId,
            executionSelection: definitionSelection,
          })
        const recorded = yield* kernel.recordStart(
          startedViewOf(prepared.started, row.startedAt),
        )
        yield* recordTaskRead({
          taskId: row.taskId,
          spaceIds: readSpaces,
        }).pipe(Effect.provide(readRestrictionContext))
        if (!("unplaced" in prepared.handed.planned))
          yield* keepUntilRollback(
            sqlite,
            handedOff,
            "handed-off",
            row.attemptId,
            prepared.handed,
          )
        return recorded
      }).pipe(
        Effect.mapError(
          coreLifecycleError(
            `Attempt ${row.attemptId} could not be recorded as started.`,
          ),
        ),
      )
    const releaseAttemptResources = (
      attempt: Pick<Attempt, "attemptId" | "execution">,
    ) =>
      Effect.gen(function* () {
        if (Option.isSome(resourceMeter)) {
          yield* resourceMeter.value.releaseAttemptReservations({
            grant: attempt.execution.attemptGrant,
            attemptRef: attempt.execution.attemptRef,
          })
          yield* resourceMeter.value.reconcileAttemptFromLedger({
            grant: attempt.execution.attemptGrant,
            attemptRef: attempt.execution.attemptRef,
          })
        }
        if (
          Option.isSome(surfacePlacements) &&
          Option.isSome(surfaceSelection) &&
          surfaceSelection.value.release !== undefined
        ) {
          const reservation = yield* surfacePlacements.value.getReservation(
            `execution-surface-reservation:${attempt.attemptId}`,
          )
          if (
            reservation &&
            reservation.offer.targetComputer.computerId ===
              coreComputer.computerId
          )
            yield* surfaceSelection.value.release(reservation)
        }
      }).pipe(
        Effect.mapError(
          coreLifecycleError(
            `Attempt ${attempt.attemptId} could not release what it held.`,
          ),
        ),
      )
    const newResultsOnly = (
      taskId: string,
      consumed: ReadonlyArray<ConsumedInput>,
    ) =>
      Effect.gen(function* () {
        const results = consumed.filter((entry) => entry.kind === "result")
        if (results.length === 0) return consumed
        const taken = yield* sqlite.db
          .select({ ref: executionInputs.ref })
          .from(executionInputs)
          .where(
            and(
              eq(executionInputs.taskId, taskId),
              eq(executionInputs.kind, "result"),
              inArray(
                executionInputs.ref,
                results.map((entry) => entry.ref),
              ),
            ),
          )
          .all()
        const refs = new Set(taken.map((row) => row.ref))
        return consumed.filter(
          (entry) => entry.kind !== "result" || !refs.has(entry.ref),
        )
      })
    const startedOf = (planned: PlannedStart | UnplacedStart) =>
      Effect.gen(function* () {
        const harness = harnessStartOf(planned)
        return harnessAttemptView({
          start: harness.start,
          task: planned.task,
          attemptGrant: harness.attemptGrant,
          executor: harness.executor,
          display: yield* runProfile.displayFromStart(harness.start),
          metrics: yield* runProfile.emptyMetrics({
            startedAt: harness.startedAt,
          }),
        })
      })
    const acceptStart = (
      start: AttemptStartInput,
      attemptId: string,
      alreadyPlanned: PlannedStart | undefined,
    ) =>
      Effect.gen(function* () {
        if (yield* startsRefusedHere(start.taskId))
          return yield* new StartRefusedOnRemovedComputer({
            taskId: start.taskId,
            message: COMPUTER_REMOVED_MESSAGE,
          })
        if (
          Option.isSome(taskHolders) &&
          (yield* taskHolders.value.bornHere(start.taskId))
        )
          return yield* new TaskRunsOnAnotherComputer({
            taskId: start.taskId,
            computerId: "",
            message: `Task ${start.taskId} was made here and is left to the computer its Space ranks first, so its Attempt does not start here unless no computer ranked before this one takes it.`,
          })
        const held = yield* heldOnOtherComputer(start.taskId).pipe(
          Effect.mapError(
            (cause) =>
              new TaskHolderUnknown({
                taskId: start.taskId,
                message: `Who holds Task ${start.taskId} could not be read, so its Attempt does not start here until it can be.`,
                cause,
              }),
          ),
        )
        if (Option.isSome(held))
          return yield* new TaskRunsOnAnotherComputer({
            taskId: start.taskId,
            computerId: held.value,
            message: `Task ${start.taskId} is held by computer ${held.value}, which this computer reaches only once the connection to its lead comes.`,
          })
        if ((yield* unnamedByRootGraph(sqlite, start.taskId)) !== undefined)
          return yield* new TaskRunsOnAnotherComputer({
            taskId: start.taskId,
            computerId: "",
            message: `Task ${start.taskId} does not start: its root's graph does not name it, because the work on its parent that made it was set aside when another computer took the parent over. The computer holding its root decides again what to make.`,
          })
        const planned =
          alreadyPlanned ??
          (yield* planStartFor(
            start,
            attemptId,
            `invocation-resource-grant:${yield* effectCrypto.randomUUIDv4}`,
          ))
        const started = yield* startedOf(planned)
        const value: PreparedCoreAttempt = {
          started,
          handed: { start, planned, viewOwed: false },
        }
        return {
          plan: { ...planned.plan, placeId: UNPLACED_PLACE },
          folded: consumedInputsOf(start),
          value,
        }
      })
    const startCoreAttempt = <E, R>(input: {
      readonly taskId: string
      readonly attemptId: string
      readonly consumed: ReadonlyArray<ConsumedInput>
      readonly start: Effect.Effect<AttemptStartInput, E, R>
      readonly planned?: PlannedStart
    }) =>
      Effect.gen(function* () {
        const consumed = yield* newResultsOnly(input.taskId, input.consumed)
        return yield* acceptExecutionAttempt({
          taskId: input.taskId,
          attemptId: input.attemptId,
          consumed,
          prepare: endedTurnsOver(input.taskId).pipe(
            Effect.andThen(input.start),
            Effect.flatMap((start) =>
              acceptStart(start, input.attemptId, input.planned),
            ),
          ),
          within: recordStartedAttempt,
        })
      }).pipe(
        Effect.catchIf(isCoreStoreFailure, (cause) =>
          Effect.fail(
            coreLifecycleError(
              `Task ${input.taskId} could not start Attempt ${input.attemptId}.`,
            )(cause),
          ),
        ),
        coreServices,
      )
    const attemptOfDecision = (
      taskId: string,
      decision: AcceptDecision<PreparedCoreAttempt>,
    ): Effect.Effect<ScheduledAttempt, TaskShellError> =>
      decision.kind === "held"
        ? Effect.fail(
            heldUnderStop({
              taskId: decision.taskId,
              by: decision.by,
              closed: decision.closed,
              budget: decision.budget === true,
            }),
          )
        : decision.kind === "live"
          ? Effect.fail(
              new TaskAttemptAlreadyRunningError({
                message: `Task "${decision.attempt.taskId}" already runs Attempt ${decision.attempt.attemptId}; a Task runs one Attempt at a time.`,
                module: "task.scheduler",
              }),
            )
          : Effect.succeed({
              taskId,
              attemptId:
                decision.kind === "consumed"
                  ? decision.attemptId
                  : decision.attempt.attemptId,
            })
    const coreAttemptIdOf = (start: AttemptStartInput) =>
      start.idempotencyKey === undefined
        ? Effect.succeed(makeAttemptId())
        : idempotentAttemptIdOf({
            taskId: start.taskId,
            idempotencyKey: start.idempotencyKey,
          })
    const commitAttemptAdmission = (start: AttemptStartInput) =>
      Effect.gen(function* () {
        const decision = yield* startCoreAttempt({
          taskId: start.taskId,
          attemptId: yield* coreAttemptIdOf(start),
          consumed: consumedInputsOf(start),
          start: Effect.succeed(start),
        })
        return yield* attemptOfDecision(start.taskId, decision)
      })

    const policyReaders = (task: TaskRecord) =>
      rulesStore.current(task.identity.spaceId).pipe(
        Effect.map((current) =>
          readTaskReadersOfPolicy({
            task,
            policy: current.rules.policies.callableAdmission,
          }),
        ),
        Effect.mapError(
          (cause) =>
            new SchedulerLifecycleError({
              message: `The tools Task ${task.taskId}'s next Attempt is offered could not be read from its Space's rules.`,
              module: "task.scheduler",
              cause,
            }),
        ),
      )
    const sentMarksOf = (input: {
      readonly task: TaskRecord
      readonly results: ReadonlyArray<TaskDependencyResult>
    }) =>
      input.task.executor?.kind === "program"
        ? Effect.succeed(input.results)
        : childSentMarks({
            parent: input.task,
            childTaskIds: input.results.map((result) => result.taskId),
            taskQueries,
            conversations,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.map((marks) =>
              input.results.map((result) => {
                const sent = marks.get(result.taskId)
                return sent === undefined ? result : { ...result, sent }
              }),
            ),
            Effect.mapError(
              (cause) =>
                new SchedulerLifecycleError({
                  message: `Whether the children of Task ${input.task.taskId} spoke to its conversation could not be read.`,
                  module: "task.scheduler",
                  cause,
                }),
            ),
          )
    const resultMarksOf = (input: {
      readonly task: TaskRecord
      readonly results: ReadonlyArray<TaskDependencyResult>
    }) =>
      Effect.gen(function* () {
        const results: ReadonlyArray<TaskDependencyResult> =
          yield* sentMarksOf(input)
        return yield* mergeMarksOf({ task: input.task, results }).pipe(
          Effect.mapError(
            (cause) =>
              new SchedulerLifecycleError({
                message: `Whether the merges of Task ${input.task.taskId}'s dependencies have landed could not be read.`,
                module: "task.scheduler",
                cause,
              }),
          ),
        )
      })
    const closedWorkspaceChild = (taskId: string) =>
      Effect.gen(function* () {
        const closed = yield* taskRecords.getTask(taskId)
        const parentTaskId = Option.isSome(closed)
          ? closed.value.place?.parentWorkspace
          : undefined
        if (parentTaskId === undefined) return
        const parent = yield* taskRecords.getTask(parentTaskId)
        if (Option.isNone(parent) || hasLiveAttempt(parent.value)) return
        const running = yield* openWorkspaceChildren({
          database: sqlite,
          tasks: taskQueries,
          parentTaskId,
        })
        if (running.length === 0) yield* hostedRunner.releaseKept(parentTaskId)
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The place a Task kept for a child in its workspace was not released when that child closed.",
            { taskId, cause },
          ),
        ),
      )
    const handInLanes = new Map<
      string,
      {
        readonly taskId: string
        readonly queue: Array<HandIn["results"][number]>
        readonly held: Set<string>
        readonly recorded: Array<{
          readonly result: TaskDependencyResult
          readonly text: string
          readonly turnId: string
          readonly attempt: AttemptRow
        }>
        arrived: Deferred.Deferred<void>
        ended: boolean
      }
    >()
    const handInBytes = new TextEncoder()
    const handInResults = (handIn: HandIn) =>
      Effect.suspend(() => {
        const attemptId = handIn.attempt.attemptId
        const open = handInLanes.get(attemptId)
        const fresh = handIn.results.filter(
          (result) => open?.held.has(result.ref) !== true,
        )
        if (fresh.length === 0) return Effect.void
        const lane = open ?? {
          taskId: handIn.attempt.taskId,
          queue: [],
          held: new Set<string>(),
          recorded: [],
          arrived: Deferred.makeUnsafe<void>(),
          ended: false,
        }
        for (const result of fresh)
          if (!lane.held.has(result.ref)) {
            lane.held.add(result.ref)
            lane.queue.push(result)
          }
        if (open !== undefined)
          return Deferred.succeed(open.arrived, undefined).pipe(Effect.asVoid)
        handInLanes.set(attemptId, lane)
        return drainHandIns(attemptId, lane).pipe(
          Effect.forkIn(serviceScope),
          Effect.asVoid,
        )
      })
    const letHandInsGo = (
      lane: NonNullable<ReturnType<typeof handInLanes.get>>,
      refs: ReadonlyArray<string>,
    ) =>
      Effect.sync(() => {
        for (const ref of refs) lane.held.delete(ref)
      })
    const nextHandInSteer = (
      lane: NonNullable<ReturnType<typeof handInLanes.get>>,
    ) => {
      let bytes = 0
      let taking = 0
      for (const each of lane.recorded) {
        const size = handInBytes.encode(each.text).byteLength + 2
        if (taking > 0 && bytes + size > HAND_IN_GUIDANCE_BYTES) break
        bytes += size
        taking += 1
      }
      return lane.recorded.splice(0, taking)
    }
    const drainHandIns = (
      attemptId: string,
      lane: NonNullable<ReturnType<typeof handInLanes.get>>,
    ) =>
      Effect.gen(function* () {
        const delivering = { open: false }
        for (;;) {
          lane.arrived = Deferred.makeUnsafe<void>()
          if (lane.ended) return
          const batch = lane.queue.splice(0)
          if (batch.length > 0) {
            if (!(yield* handInTargetReady(attemptId))) {
              yield* letHandInsGo(lane, [
                ...batch.map((result) => result.ref),
                ...lane.recorded
                  .splice(0)
                  .map((each) => each.result.releaseRef),
              ])
              return
            }
            const steered = new Set<string>()
            yield* recordHandIns(
              { attemptId, taskId: lane.taskId },
              batch,
              steered,
              lane,
            ).pipe(
              Effect.ensuring(
                Effect.suspend(() =>
                  letHandInsGo(
                    lane,
                    batch.flatMap((result) =>
                      steered.has(result.ref) ? [] : [result.ref],
                    ),
                  ),
                ),
              ),
            )
          }
          if (!delivering.open && lane.recorded.length > 0) {
            delivering.open = true
            const delivered = nextHandInSteer(lane)
            yield* deliverHandIns(delivered).pipe(
              Effect.tap((outcome) =>
                Effect.sync(() => {
                  if (outcome === "ended") lane.ended = true
                }),
              ),
              Effect.ensuring(
                Effect.suspend(() => {
                  delivering.open = false
                  return letHandInsGo(
                    lane,
                    delivered.map((each) => each.result.releaseRef),
                  ).pipe(
                    Effect.andThen(Deferred.succeed(lane.arrived, undefined)),
                  )
                }),
              ),
              Effect.forkIn(serviceScope),
            )
          }
          if (
            !delivering.open &&
            lane.queue.length === 0 &&
            lane.recorded.length === 0
          ) {
            if (handInLanes.get(attemptId) === lane)
              handInLanes.delete(attemptId)
            return
          }
          if (lane.queue.length === 0) yield* Deferred.await(lane.arrived)
        }
      }).pipe(
        afterReleaseFault("take its released results", lane.taskId),
        Effect.ensuring(
          Effect.suspend(() => {
            if (handInLanes.get(attemptId) === lane)
              handInLanes.delete(attemptId)
            const left = lane.queue.splice(0)
            return letHandInsGo(lane, [
              ...left.map((result) => result.ref),
              ...lane.recorded.splice(0).map((each) => each.result.releaseRef),
            ])
          }),
        ),
      )
    const handInTargetReady = (attemptId: string) =>
      Effect.gen(function* () {
        let idle = 0
        while (idle < HAND_IN_TARGET_TRIES) {
          if (!(yield* attemptLive(attemptId))) return false
          const turn = liveTurns.get(attemptId)
          if (turn !== undefined) {
            if (
              (yield* Effect.raceFirst(
                runnerReady(attemptId).pipe(Effect.as(true)),
                Fiber.await(turn).pipe(Effect.as(false)),
              )) &&
              (yield* runnerActive(attemptId))
            )
              return true
          } else if (coreComputer.waiting.has(attemptId)) return true
          idle += 1
          yield* Effect.sleep(HAND_IN_TARGET_POLL)
        }
        return false
      })
    const consumedResultsOf = (taskId: string, refs: ReadonlyArray<string>) =>
      sqlite.db
        .select({ ref: executionInputs.ref })
        .from(executionInputs)
        .where(
          and(
            eq(executionInputs.taskId, taskId),
            eq(executionInputs.kind, "result"),
            eq(executionInputs.state, "consumed"),
            inArray(executionInputs.ref, [...refs]),
          ),
        )
        .all()
        .pipe(Effect.map((rows) => new Set(rows.map((row) => row.ref))))
    const takeHandedResults = (
      attempt: AttemptRow,
      results: ReadonlyArray<TaskDependencyResult>,
    ) =>
      coreCommit
        .commit(
          [attempt.taskId],
          Effect.gen(function* () {
            const row = yield* readAttempt(attempt.attemptId)
            if (Option.isNone(row) || row.value.outcome !== null) return false
            const recorded = Option.getOrUndefined(
              yield* taskQueries.getTaskWithAttempt({
                taskId: attempt.taskId,
                attemptId: attempt.attemptId,
              }),
            )?.attempt
            if (recorded === undefined) return false
            yield* consumeHanded({
              taskId: attempt.taskId,
              attemptId: attempt.attemptId,
              inputs: results.map(
                (result): ConsumedInput => ({
                  kind: "result",
                  ref: result.releaseRef,
                }),
              ),
            })
            const projected = yield* Schema.decodeUnknownEffect(
              Schema.Array(TaskDependencyInputSchema),
              { onExcessProperty: "ignore" },
            )(dependencyResultFields({ results }).dependencyResults)
            const known = new Set(
              (recorded.dependencyResults ?? []).map(
                (existing) => existing.releaseRef,
              ),
            )
            const added = projected.filter((each) => {
              if (known.has(each.releaseRef)) return false
              known.add(each.releaseRef)
              return true
            })
            if (added.length > 0)
              yield* kernel.recordAttempt({
                ...recorded,
                dependencyResults: [
                  ...(recorded.dependencyResults ?? []),
                  ...added,
                ],
              })
            return true
          }),
        )
        .pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
    const recordHandIns = (
      target: { readonly attemptId: string; readonly taskId: string },
      batch: HandIn["results"],
      steered: Set<string>,
      lane: NonNullable<ReturnType<typeof handInLanes.get>>,
    ) =>
      Effect.gen(function* () {
        const found = yield* taskRecords.getTask(target.taskId)
        if (Option.isNone(found)) return
        const task = found.value
        if (!taskExecutorDeclares(task.executor).takesSteers) return
        const hungUp = yield* conversations.turn({
          taskId: task.taskId,
          turnId: callEndTurnId(target.attemptId),
        })
        if (
          hungUp?.turn !== null &&
          hungUp?.turn !== undefined &&
          callEndOf(hungUp.turn)?.attemptId === target.attemptId
        )
          return
        const consumed = yield* consumedResultsOf(
          task.taskId,
          batch.map((result) => result.ref),
        )
        const unread = batch.filter((result) => !consumed.has(result.ref))
        if (unread.length === 0) return
        const readers = yield* policyReaders(task)
        const handed = (yield* releasedResultsOf({
          database: sqlite,
          task,
          at: nowIso(yield* Clock.currentTimeMillis),
          refs: unread.map((result) => result.ref),
        })).map(({ result }) => result)
        for (const result of yield* resultMarksOf({ task, results: handed })) {
          const text = dependencyHandInText(result, readers)
          const { accepted, turnId } = yield* acceptMessage(
            {
              actorTaskId: task.taskId,
              taskId: task.taskId,
              guidance: text,
              commandKey: dependencyHandInCommandKey(result.releaseRef),
              requestedAt: nowIso(yield* Clock.currentTimeMillis),
              targetAttemptId: target.attemptId,
            },
            target.attemptId,
          )
          if (accepted.kind !== "handed") continue
          steered.add(result.releaseRef)
          lane.recorded.push({
            result,
            text,
            turnId,
            attempt: accepted.attempt,
          })
        }
      })
    const deliverHandIns = (
      handed: ReadonlyArray<{
        readonly result: TaskDependencyResult
        readonly text: string
        readonly turnId: string
        readonly attempt: AttemptRow
      }>,
    ) =>
      Effect.gen(function* () {
        const first = handed[0]
        if (first === undefined) return "taken" satisfies HandInDelivery
        const results = handed.map((each) => each.result)
        let wakeForegroundCommand = false
        for (const result of results) {
          if (result.outcome !== "failed") continue
          const child = yield* taskQueries
            .getTaskRecord(result.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (
            Option.isSome(child) &&
            child.value.executor?.kind === "program" &&
            child.value.executor.language === "shell"
          ) {
            wakeForegroundCommand = true
            break
          }
        }
        return yield* handResultIn(first.attempt, {
          steerId: first.turnId,
          turnIds: handed.map((each) => each.turnId),
          guidance: handed.map((each) => each.text).join("\n\n"),
          inputs: results.map(
            (result): ConsumedInput => ({
              kind: "result",
              ref: result.releaseRef,
            }),
          ),
          take: takeHandedResults(first.attempt, results),
          wakeForegroundCommand,
        })
      })
    const afterReleaseFault =
      (what: string, taskId: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  `After its release, Task ${taskId} could not ${what}; the next computer start releases it again.`,
                  {
                    code: "release_after_commit_failed",
                    taskId,
                    cause: Cause.pretty(cause),
                  },
                ),
          ),
        )
    const releaseAfter = (released: ReleasedAfter) =>
      Effect.gen(function* () {
        for (const handIn of released.handIns)
          yield* handInResults(handIn).pipe(
            afterReleaseFault(
              "take its released results",
              handIn.attempt.taskId,
            ),
          )
        if (Option.isSome(attemptWakes))
          yield* attemptWakes.value.wake(["room"])
        const endedHere: Array<{
          taskId: string
          why: string
          handleOutcome?: "settled" | "canceled"
        }> = []
        for (const taskId of released.touched) {
          const task = yield* taskRecords
            .getTask(taskId)
            .pipe(Effect.orElseSucceed(() => Option.none<TaskRecord>()))
          if (Option.isNone(task)) continue
          if (task.value.settlement?.lifecycle !== "terminal") {
            if (latestOwnAttempt(task.value)?.status === "failed")
              endedHere.push({ taskId, why: "its run failed" })
            continue
          }
          endedHere.push({
            taskId,
            why: "its Task ended",
            handleOutcome:
              task.value.settlement.terminalOutcome?.kind === "canceled"
                ? "canceled"
                : "settled",
          })
          yield* closedWorkspaceChild(taskId)
          yield* forgetJournalSubjectReads(sqlite, taskId)
        }
        if (Option.isSome(handles) && endedHere.length > 0)
          for (const ended of endedHere)
            if (ended.handleOutcome !== undefined)
              yield* handles.value.onTaskEnded(
                ended.taskId,
                ended.handleOutcome,
              )
        if (Option.isSome(places) && endedHere.length > 0)
          yield* Effect.forEach(
            endedHere,
            (ended) =>
              places.value.stopTask(ended.taskId, ended.why, "everywhere"),
            { discard: true },
          ).pipe(Effect.forkIn(serviceScope))
      }).pipe(
        Effect.provide(schedulerConstructionContext),
        Effect.provideService(Crypto.Crypto, effectCrypto),
        Effect.provideService(SqliteGatewayDatabase, sqlite),
      )

    const attemptBinding = (attemptId: string) =>
      Effect.gen(function* () {
        const row = yield* readAttempt(attemptId).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        if (Option.isNone(row)) return null
        const recorded = yield* placeRepository.getForAttempt({
          taskId: row.value.taskId,
          attemptId,
        })
        if (recorded !== null) return recorded.binding
        const handle = Option.isNone(placeRuntime)
          ? null
          : yield* placeRuntime.value.current(row.value.taskId)
        return handle === null ? null : (yield* handle.ready).binding
      })

    const deliveredToTaskFolder = (
      taskId: string,
      files: ReadonlyArray<MessageFile>,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(resourceRuntime) || Option.isNone(messageFileStore))
          return "unheld" as const
        const task = yield* taskQueries.getTask(taskId)
        if (Option.isNone(task)) return "unheld" as const
        const folder = yield* resourceRuntime.value.taskFolder(
          task.value.place?.parentWorkspace ?? taskId,
        )
        if (!folder.ownFilesInTaskFolder) return "held" as const
        yield* placeMessageFilesIn({
          root: folder.ownFilesRoot,
          files,
        }).pipe(Effect.provideService(MessageFileStore, messageFileStore.value))
        return "in_task_folder" as const
      })

    const filesForRunner = (
      attempt: AttemptRow,
      files: ReadonlyArray<MessageFile>,
    ) =>
      Effect.gen(function* () {
        const binding = yield* attemptBinding(attempt.attemptId)
        const delivered = yield* deliveredToTaskFolder(attempt.taskId, files)
        const named = (held: ReadonlyArray<MessageFile>) =>
          held.map((file) => ({ file, path: messageFilePath(file) }))
        const inputs = harnessSessionsOpen.get(attempt.taskId)?.inputTypes ?? []
        const native = files.filter((file) =>
          Executor.acceptsMediaType(inputs, file.mediaType),
        )
        const attached = native.map((file) => ({
          file,
          path: `${RUNNER_ATTACHED_FILES_DIRECTORY}/${file.name}`,
        }))
        if (binding?.workspaceIsolationOwner === "place_owned")
          return Option.isSome(places) &&
            (yield* places.value.checkedOutPlaces(attempt.taskId)).length > 0
            ? named(files)
            : attached
        if (delivered === "unheld") return named(files)
        if (delivered === "held") return attached
        return binding !== null && isManagerComputerRunnerProfile(binding)
          ? named(native)
          : []
      })

    const steerWakes = new Map<string, Queue.Queue<void>>()
    const notesDue = new Map<string, NoteDue>()
    const filesPlaced = (
      attempt: AttemptRow,
      files: ReadonlyArray<MessageFile>,
    ) =>
      Effect.gen(function* () {
        if (files.length === 0) return "placed" as const
        if (!(yield* runnerActive(attempt.attemptId)))
          return "after_turn" as const
        if (Option.isNone(messageFileStore)) return "unavailable" as const
        const sent = yield* filesForRunner(attempt, files)
        if (!(yield* runnerActive(attempt.attemptId)))
          return "after_turn" as const
        if (sent.length > 0)
          yield* copyMessageFilesIntoPlace({
            attemptId: attempt.attemptId,
            files: sent,
          }).pipe(
            Effect.provideService(Crypto.Crypto, effectCrypto),
            Effect.provideService(MessageFileStore, messageFileStore.value),
          )
        return "placed" as const
      }).pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            if (
              cause instanceof RunnerPlaceInactiveError ||
              !(yield* runnerActive(attempt.attemptId))
            )
              return "after_turn" as const
            yield* Effect.logWarning(
              "The running Attempt could not receive its message files, so its harness is not steered.",
              { message: cause.message },
            )
            return "unavailable" as const
          }),
        ),
      )
    const filesFollowingTurn = (
      attempt: AttemptRow,
      files: ReadonlyArray<MessageFile>,
    ) =>
      Effect.gen(function* () {
        if (files.length === 0 || Option.isNone(messageFileStore)) return []
        const store = messageFileStore.value
        return (yield* filesForRunner(attempt, files)).map(
          (sent): RunnerFileSource => ({
            path: sent.path,
            sizeBytes: sent.file.sizeBytes,
            sha256: sent.file.sha256,
            chunks: store.stream(sent.file),
          }),
        )
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The Attempt's message files could not be readied for its place, so its turn starts without them.",
            { message: cause.message },
          ).pipe(Effect.as([])),
        ),
      )
    const steerNotTaken = (
      attempt: AttemptRow,
      steerId: string,
      guidance: string,
      inputs: ReadonlyArray<ConsumedInput>,
    ) =>
      steerRefused({
        taskId: attempt.taskId,
        attemptId: attempt.attemptId,
        inputs,
        by: { taskId: attempt.taskId, key: steerId },
        reason: `This Attempt ended because its harness could not take this, and the next Attempt took it over: ${guidance}`,
      }).pipe(
        coreServices,
        Effect.catchCause((cause) =>
          Effect.logError(
            `Task ${attempt.taskId} could not move a steer its harness did not take to its next Attempt: ${Cause.pretty(cause)}`,
          ),
        ),
        Effect.forkIn(serviceScope),
        Effect.asVoid,
      )
    const steerLeftForNextAttempt = (
      attempt: AttemptRow,
      inputs: ReadonlyArray<ConsumedInput>,
    ) =>
      steerUntaken({
        taskId: attempt.taskId,
        attemptId: attempt.attemptId,
        inputs,
      }).pipe(
        coreServices,
        Effect.catchCause((cause) =>
          Effect.logError(
            `Task ${attempt.taskId} could not keep a result its stopped Attempt did not take for its next Attempt: ${Cause.pretty(cause)}`,
          ),
        ),
        Effect.forkIn(serviceScope),
        Effect.asVoid,
      )
    const steerTaken = <E>(
      attempt: AttemptRow,
      taken: Effect.Effect<void, E>,
    ) =>
      taken.pipe(
        Effect.catchCause((cause) =>
          Effect.logError(
            `Task ${attempt.taskId} could not record a steer its harness took: ${Cause.pretty(cause)}`,
          ),
        ),
        Effect.uninterruptible,
      )
    const sendSteer = <E>(
      attempt: AttemptRow,
      steer: {
        readonly steerId: string
        readonly guidance: string
        readonly byPerson: boolean
        readonly backgroundNotice?: boolean
        readonly wakeForegroundCommand?: boolean
        readonly inputRefs: ReadonlyArray<string>
        readonly files: ReadonlyArray<MessageFile>
        readonly taken: Effect.Effect<void, E>
        readonly refused: Effect.Effect<void>
        readonly untaken: Effect.Effect<void>
      },
    ) =>
      Effect.gen(function* () {
        const placed = yield* filesPlaced(attempt, steer.files)
        const delivery =
          placed === "placed"
            ? yield* steerActiveRunner({
                attemptId: attempt.attemptId,
                steerId: steer.steerId,
                guidance: steer.guidance,
                byPerson: steer.byPerson,
                backgroundNotice: steer.backgroundNotice === true,
                wakeForegroundCommand: steer.wakeForegroundCommand === true,
                inputRefs: steer.inputRefs,
                messageFiles: steer.files.map((file) => ({
                  path: messageFilePath(file),
                  name: file.name,
                  mediaType: file.mediaType,
                })),
                taken: steerTaken(attempt, steer.taken),
                refused: steer.refused,
                untaken: steer.untaken,
              })
            : placed
        if (delivery === "unavailable") yield* steer.refused
        if (delivery === "after_turn") yield* steer.untaken
      })
    const noteKey = (input: Pick<MessageInput, "taskId" | "actorTaskId">) =>
      `${input.taskId}\n${input.actorTaskId}`
    const noteArrived = (due: NoteDue) =>
      Effect.sync(() => {
        if (notesDue.get(due.key) === due) notesDue.delete(due.key)
      }).pipe(Effect.andThen(Deferred.succeed(due.arrived, undefined)))
    const awaitNote = (input: MessageInput) =>
      Effect.gen(function* () {
        const key = noteKey(input)
        const open = notesDue.get(key)
        if (open !== undefined) return open
        const due: NoteDue = {
          key,
          taskId: input.taskId,
          joins: false,
          arrived: yield* Deferred.make<void>(),
        }
        notesDue.set(key, due)
        yield* Effect.sleep(FORWARD_NOTE_WAIT).pipe(
          Effect.andThen(noteArrived(due)),
          Effect.forkIn(serviceScope),
        )
        return due
      })
    const notesArrived = (taskId: string) =>
      Effect.suspend(() =>
        Effect.forEach(
          [...notesDue.values()].filter((due) => due.taskId === taskId),
          (due) => Deferred.await(due.arrived),
          { discard: true },
        ),
      )
    const steerTurns = (
      attempt: AttemptRow,
      above: ReadonlyArray<SteeredTurn>,
      steered: SteeredTurn,
    ) =>
      Effect.gen(function* () {
        const turnId = steered.turnId
        const turns = [...above, steered]
        const guidance = turns
          .map(({ turn, attached }) => {
            const body = turn.submission.parts
              .flatMap((part) => (part.kind === "text" ? [part.text] : []))
              .join("\n")
            return [
              ...forwardedTurnBody(turn, body),
              ...(hasCancelledTurnEndSettle(turn.metadata)
                ? [TURN_END_SETTLE_CANCELLED_NOTICE]
                : []),
              ...attachedFileLines(attached),
              ...turnMessageIdLines(turn),
            ]
              .join("\n")
              .trim()
          })
          .join("\n\n")
        yield* sendSteer(attempt, {
          steerId: turnId,
          guidance,
          inputRefs: turns.map((each) => each.turnId),
          byPerson: turns.some(
            ({ turn }) =>
              recordValue(recordValue(turn.metadata).steering).steeredBy ===
              "person",
          ),
          backgroundNotice: turns.every(
            ({ turn }) =>
              turn.origin.kind === "system" &&
              (turn.origin.source === PLACE_JOB_SOURCE ||
                turn.origin.source === HANDLE_NOTIFY_SOURCE),
          ),
          files: turns.flatMap(({ attached }) => attached),
          taken: coreCommit
            .commit(
              [attempt.taskId],
              consumeHanded({
                taskId: attempt.taskId,
                attemptId: attempt.attemptId,
                inputs: turns.map((steered) => ({
                  kind: "turn" as const,
                  ref: steered.turnId,
                })),
              }),
            )
            .pipe(Effect.provideService(SqliteGatewayDatabase, sqlite)),
          refused: steerNotTaken(attempt, turnId, guidance, []),
          untaken: Effect.void,
        })
      })
    const steerRows = (attempt: AttemptRow, wakes: Queue.Queue<void>) =>
      Effect.gen(function* () {
        yield* runnerReady(attempt.attemptId)
        for (;;) {
          if (!(yield* runnerActive(attempt.attemptId))) return
          yield* notesArrived(attempt.taskId)
          if (!(yield* runnerActive(attempt.attemptId))) return
          const forwarded: Array<SteeredTurn> = []
          for (const row of yield* queuedSteersOf(attempt.attemptId)) {
            if (yield* runnerSteerSent(attempt.attemptId, row.ref)) {
              forwarded.length = 0
              continue
            }
            const recorded = yield* conversations.turn({
              taskId: attempt.taskId,
              turnId: row.ref,
            })
            if (recorded === undefined || recorded.turn === null) continue
            const stale = yield* withdrawStaleTaskRaiseInputs({
              database: sqlite,
              taskId: attempt.taskId,
              turns: [recorded.turn],
            }).pipe(Effect.orElseSucceed(() => new Set<string>()))
            if (stale.has(row.ref)) {
              forwarded.length = 0
              continue
            }
            const steered: SteeredTurn = {
              turnId: row.ref,
              turn: recorded.turn,
              attached: recorded.attached,
            }
            const { noteFollows, notesForwarded } = turnForwarding(
              recorded.turn,
            )
            if (noteFollows) {
              forwarded.push(steered)
              continue
            }
            const above = forwarded.splice(0)
            if (notesForwarded) {
              yield* steerTurns(attempt, above, steered)
              continue
            }
            for (const alone of [...above, steered])
              yield* steerTurns(attempt, [], alone)
          }
          for (const alone of forwarded) yield* steerTurns(attempt, [], alone)
          yield* Queue.take(wakes)
        }
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logError(
                `Attempt ${attempt.attemptId} stopped taking steers: ${Cause.pretty(cause)}`,
              ),
        ),
      )
    const handResultIn = (
      attempt: AttemptRow,
      steer: {
        readonly steerId: string
        readonly turnIds: ReadonlyArray<string>
        readonly guidance: string
        readonly inputs: ReadonlyArray<ConsumedInput>
        readonly take: Effect.Effect<boolean, unknown>
        readonly wakeForegroundCommand?: boolean
      },
    ) =>
      Effect.gen(function* () {
        const settled = yield* Deferred.make<HandInDelivery>()
        const settles =
          (outcome: HandInDelivery) =>
          <E>(effect: Effect.Effect<void, E>) =>
            effect.pipe(Effect.ensuring(Deferred.succeed(settled, outcome)))
        const untaken = settles("ended")(
          steerLeftForNextAttempt(attempt, steer.inputs),
        )
        if (coreComputer.waiting.has(attempt.attemptId)) {
          const took = yield* coreCommit
            .commit(
              [attempt.taskId],
              Effect.gen(function* () {
                if (!(yield* steer.take)) return false
                yield* Effect.forEach(
                  steer.turnIds,
                  (turnId) =>
                    queueInput({
                      taskId: attempt.taskId,
                      input: { kind: "turn", ref: turnId },
                      meantFor: attempt.attemptId,
                    }),
                  { discard: true },
                )
                return true
              }),
            )
            .pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
          const wakes = steerWakes.get(attempt.attemptId)
          if (took && wakes !== undefined) yield* Queue.offer(wakes, undefined)
          const delivered: HandInDelivery = took ? "taken" : "ended"
          return delivered
        }
        if (!(yield* handInTargetReady(attempt.attemptId))) {
          yield* untaken
          return yield* Deferred.await(settled)
        }
        yield* sendSteer(attempt, {
          steerId: steer.steerId,
          guidance: steer.guidance,
          byPerson: false,
          wakeForegroundCommand: steer.wakeForegroundCommand === true,
          inputRefs: steer.turnIds,
          files: [],
          taken: settles("taken")(steer.take),
          refused: untaken,
          untaken,
        })
        return yield* Effect.raceFirst(
          Deferred.await(settled),
          runnerGone(attempt.attemptId).pipe(
            Effect.as<HandInDelivery>("ended"),
          ),
        )
      })
    const runnerGone = (attemptId: string) =>
      Effect.gen(function* () {
        while (yield* runnerActive(attemptId))
          yield* Effect.sleep(HAND_IN_RUNNER_POLL)
      })
    const attemptLive = (attemptId: string) =>
      readAttempt(attemptId).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.map((row) => Option.isSome(row) && row.value.outcome === null),
        Effect.orElseSucceed(() => false),
      )
    const turnRefusal = (
      input: MessageInput,
      accepted: Extract<
        TurnAccepted,
        { readonly kind: "refused" } | { readonly kind: "archived" }
      >,
    ) =>
      accepted.kind === "archived"
        ? new TaskHeldInArchivedSpace({
            taskId: input.taskId,
            spaceId: accepted.spaceId,
            message: spaceArchivedMessage(accepted.spaceId),
          })
        : new TaskSteeringRefusedError({
            reason:
              accepted.reason === "task_busy"
                ? TaskBusyRefusalCode
                : "task_settled",
            message:
              accepted.reason === "task_busy"
                ? `Task ${input.taskId} is running an Attempt, so the message was refused and nothing was recorded.`
                : `Task "${input.taskId}" is closed; only an open Task can be steered.`,
            taskId: input.taskId,
            actorTaskId: input.actorTaskId,
          })
    const placesWaitStillOwed = (
      task: Pick<TaskView, "attempts" | "content">,
      attemptId: string,
    ) => {
      const stopped = task.attempts.find(
        (attempt) => attempt.attemptId === attemptId,
      )
      return stopped === undefined || stopped.metrics.model.turns > 0
        ? undefined
        : placesWaitedOn(task.content.turns, new Set())
    }
    const attemptWaitingOnPlaces = (taskId: string) =>
      taskQueries.getTask(taskId).pipe(
        Effect.map((found) =>
          Option.flatMapNullishOr(found, (task) =>
            placesWaitedOn(task.content.turns, new Set()) === undefined
              ? undefined
              : task.attempts.find(
                  (attempt) =>
                    attempt.waiting !== undefined &&
                    attempt.metrics.time.completedAt === null,
                )?.attemptId,
          ),
        ),
        Effect.orElseSucceed(() => Option.none<string>()),
      )
    const wakeForSteer = (
      attemptId: string,
      waitingOnPlaces: Option.Option<string>,
    ) =>
      Effect.gen(function* () {
        const endsPlacesWait = Option.contains(waitingOnPlaces, attemptId)
        if (endsPlacesWait) handedOff.delete(attemptId)
        const wakes = steerWakes.get(attemptId)
        if (wakes !== undefined) yield* Queue.offer(wakes, undefined)
        else if (Option.isSome(attemptWakes))
          yield* attemptWakes.value.wake(endsPlacesWait ? ["host"] : ["space"])
      })
    const acceptMessage = (input: MessageInput, only: string | null = null) =>
      Effect.gen(function* () {
        const prepared = yield* turnRecords.prepare(input)
        const noted =
          input.passesOnFiles !== false
            ? undefined
            : input.forwardedFrom === undefined
              ? notesDue.get(noteKey(input))
              : yield* awaitNote(input)
        const placed = acceptPrepared(input, only, prepared, noted)
        if (noted === undefined) return yield* placed
        return yield* input.forwardedFrom === undefined
          ? placed.pipe(Effect.ensuring(noteArrived(noted)))
          : placed.pipe(
              Effect.tap(({ accepted }) =>
                Effect.sync(() => {
                  if (
                    accepted.kind === "started" ||
                    accepted.kind === "steered"
                  )
                    noted.joins = true
                }),
              ),
              Effect.onError(() => noteArrived(noted)),
            )
      })
    const acceptPrepared = (
      input: MessageInput,
      only: string | null,
      prepared: Effect.Success<ReturnType<typeof turnRecords.prepare>>,
      noted: NoteDue | undefined,
    ) =>
      Effect.gen(function* () {
        const waitingOnPlaces =
          only !== null || input.whenBusy === "reject"
            ? Option.none<string>()
            : yield* attemptWaitingOnPlaces(input.taskId)
        const accepted = yield* acceptTurn({
          taskId: input.taskId,
          turnId: prepared.turnId,
          whenBusy:
            noted?.joins === true || Option.isSome(waitingOnPlaces)
              ? "steer"
              : (input.whenBusy ?? "steer"),
          only,
          heldWhileStopped: input.heldWhileStopped === true,
          by: { taskId: input.taskId, key: prepared.turnId },
          reason: `Steered: ${prepared.guidance}`,
          record: prepared.record,
        }).pipe(
          coreServices,
          Effect.mapError((cause) =>
            isCoreStoreFailure(cause)
              ? coreLifecycleError(
                  Option.match(gatewayStoodDown(), {
                    onNone: () =>
                      `Task ${input.taskId} could not take the turn.`,
                    onSome: (stoodDown) => stoodDown.sentence,
                  }),
                )(cause)
              : cause,
          ),
        )
        if (accepted.kind === "refused" || accepted.kind === "archived")
          return yield* turnRefusal(input, accepted)
        if (accepted.kind === "replayed" && (yield* prepared.replayConflicts))
          return yield* new SchedulerLifecycleError({
            message: `Task steering command ${input.commandKey} conflicts with its recorded turn.`,
            module: "task.scheduler",
            cause: prepared.turnId,
          })
        if (accepted.kind === "steered")
          yield* wakeForSteer(accepted.attempt.attemptId, waitingOnPlaces)
        return {
          accepted,
          turnId: prepared.turnId,
          guidance: prepared.guidance,
        }
      })
    const recordTaskCancellationIntent = (input: {
      readonly commandKey: string
      readonly task: TaskView
      readonly reason: string
      readonly requestedAt: string
      readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    }) =>
      kernel.withTaskTransaction(
        input.task.taskId,
        Effect.gen(function* () {
          const existing = yield* sqlite.db
            .select({
              taskId: outerTaskCancellationIntents.taskId,
              requestedAt: outerTaskCancellationIntents.requestedAt,
            })
            .from(outerTaskCancellationIntents)
            .where(
              eq(outerTaskCancellationIntents.commandKey, input.commandKey),
            )
            .get()
          if (existing !== undefined) {
            if (existing.taskId !== input.task.taskId)
              return yield* Effect.fail(
                new SchedulerReceiptConflictError({
                  conflictKind: "task_cancellation",
                  message: `Task cancellation command ${input.commandKey} already cancels Task ${existing.taskId}.`,
                  module: "task.scheduler",
                }),
              )
            return { requestedAt: existing.requestedAt }
          }
          yield* sqlite.db
            .insert(outerTaskCancellationIntents)
            .values({
              commandKey: input.commandKey,
              taskId: input.task.taskId,
              reason: input.reason,
              evidenceRefsJson: canonicalJson(
                (input.evidenceRefs ?? []).filter(
                  (ref) => ref.taskId === input.task.taskId,
                ),
              ),
              requestedAt: input.requestedAt,
            })
            .run()
          return { requestedAt: input.requestedAt }
        }),
      )

    const recoverReleases = Effect.gen(function* () {
      const pending = (taskId: string) =>
        Effect.catchCause((cause: Cause.Cause<unknown>) =>
          Effect.logWarning(
            `Task ${taskId}'s release remains pending until the next computer start: ${Cause.pretty(cause)}`,
          ),
        )
      for (const taskId of yield* taskQueries.listOpenTasksForReleaseRecovery())
        yield* releaseTasks([taskId]).pipe(pending(taskId))
    })

    const stopRefused =
      (taskId: string) =>
      (refusal: ExecutionCoreRefusal): TaskShellError | TaskStopRefusedError =>
        refusal.reason === "not_started"
          ? new TaskStopRefusedError({
              reason: "not_started",
              taskId,
              message: refusal.message,
            })
          : refusal
    const coreEnded = <A, E, R>(
      taskId: string,
      ending: Effect.Effect<A, E, R>,
    ) =>
      ending.pipe(
        Effect.catchIf(isCoreStoreFailure, (cause) =>
          Effect.fail(
            coreLifecycleError(
              `Task ${taskId}'s ending could not be committed.`,
            )(cause),
          ),
        ),
      )
    const currentTask = (taskId: string) =>
      taskQueries.getTask(taskId).pipe(
        Effect.flatMap((task) =>
          Option.isSome(task)
            ? Effect.succeed(task.value)
            : Effect.fail(
                new SchedulerEntityNotFoundError({
                  message: `Task "${taskId}" was not found after it ended.`,
                  module: "task.scheduler",
                }),
              ),
        ),
      )
    const stopAlone = (input: {
      readonly taskId: string
      readonly reason: string
      readonly key: string
      readonly attemptId?: string
    }) =>
      coreEnded(
        input.taskId,
        stopExecutionTask({ ...input, alone: true }).pipe(coreServices),
      )

    const pauseForAway = (reason: string, taskIds: ReadonlySet<string>) =>
      Effect.gen(function* () {
        const instances = yield* readInstances({ live: true }).pipe(
          coreServices,
        )
        let stopped = 0
        const failed = new Set<string>()
        for (const instance of instances) {
          const attemptId = instance.liveAttemptId
          if (attemptId === null) continue
          const row = Option.getOrNull(
            yield* readAttempt(attemptId).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
              Effect.orElseSucceed(() => Option.none()),
            ),
          )
          if (
            row === null ||
            row.outcome !== null ||
            row.computerId !== coreComputer.computerId ||
            !taskIds.has(row.taskId)
          )
            continue
          const ended = yield* stopAlone({
            taskId: row.taskId,
            reason,
            key: awayStopKey(attemptId),
            attemptId,
          }).pipe(
            Effect.as(true),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A running turn could not be stopped before this computer went away, so its Task stays held here and the turn carries on when the computer is back.",
                    {
                      taskId: row.taskId,
                      attemptId,
                      cause: Cause.pretty(cause),
                    },
                  ).pipe(Effect.as(false)),
            ),
          )
          if (ended) stopped += 1
          else failed.add(row.taskId)
        }
        return { stopped, failed }
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "The running turns could not be read before this computer went away, so no Task is released and each turn carries on when the computer is back.",
                { cause: Cause.pretty(cause) },
              ).pipe(Effect.as({ stopped: 0, failed: taskIds })),
        ),
      )
    const copyReachedClaim = (taskId: string) =>
      Effect.gen(function* () {
        if (Option.isNone(taskHolders) || Option.isNone(spaceOwners)) return
        const task = yield* taskRecords.getTask(taskId)
        if (Option.isNone(task)) return
        const owner = yield* spaceOwners.value.loadSpaceOwner(
          task.value.identity.spaceId,
        )
        yield* taskHolders.value.copyReached({ owner, taskId })
      }).pipe(Effect.orElseSucceed(() => undefined))
    const waitingForRecovery = new Map<string, string>()
    const carryOn = (input: {
      readonly task: TaskView
      readonly attemptId: string
      readonly why: "away" | "crash"
      readonly told: string
      readonly resumesSession: boolean
    }) => {
      const { taskId } = input.task
      const claimedHere = Option.exists(taskHolders, (holders) =>
        holders.holdsHere(taskId),
      )
      const recover = (task: TaskView) =>
        Effect.gen(function* () {
          const sent = yield* messagesSentByAttempts(conversations, {
            taskId,
            attemptIds: [input.attemptId],
          })
          const prompt = yield* recoveryPrompt({
            task,
            attemptId: input.attemptId,
            told: [input.told, sentBeforeItEnded({ taskId, sent })].join(
              "\n\n",
            ),
            resumesSession: input.resumesSession,
            conversations,
          })
          yield* commitAttemptAdmission(
            yield* taskPromptStartInput({
              task,
              ...prompt,
              idempotencyKey: `task-${input.why}-wake:${input.attemptId}`,
            }),
          )
          return true
        })
      const retry = Effect.gen(function* () {
        const found = yield* taskQueries.getTask(taskId)
        if (Option.isNone(found)) return false
        const task = found.value
        const latest = latestOwnAttempt(task)
        if (
          latest?.attemptId !== input.attemptId ||
          task.settlement?.lifecycle === "terminal" ||
          latest.settlement?.pausedBy?.commandKey !==
            latestOwnAttempt(input.task)?.settlement?.pausedBy?.commandKey ||
          (claimedHere &&
            !Option.exists(taskHolders, (holders) =>
              holders.holdsHere(taskId),
            )) ||
          Option.isSome(yield* heldOnOtherComputer(taskId)) ||
          (yield* stopAskedFrom({
            spaceId: task.identity.spaceId,
            taskId,
            computerId: coreComputer.computerId,
          }))
        )
          return false
        return yield* recover(task)
      })
      const unreadable = (cause: unknown) =>
        cause instanceof ConversationJournalError &&
        (cause.code === "turn_missing" || cause.code === "read_failed")
      return recover(input.task).pipe(
        Effect.catchIf(unreadable, (cause) =>
          Effect.gen(function* () {
            if (waitingForRecovery.get(taskId) === input.attemptId) return false
            waitingForRecovery.set(taskId, input.attemptId)
            yield* retry.pipe(
              Effect.retry({ schedule: TAKE_ON_AGAIN, while: unreadable }),
              Effect.delay("1 second"),
              Effect.catch((error) =>
                Effect.logError("The interrupted Task could not resume.", {
                  taskId,
                  error,
                }),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  if (waitingForRecovery.get(taskId) === input.attemptId)
                    waitingForRecovery.delete(taskId)
                }),
              ),
              Effect.provide(schedulerConstructionContext),
              Effect.provideService(SqliteGatewayDatabase, sqlite),
              Effect.forkIn(serviceScope),
            )
            yield* Effect.logWarning(
              "The interrupted Task will retry when its messages are readable.",
              { taskId, cause },
            )
            return false
          }),
        ),
        Effect.provideService(SqliteGatewayDatabase, sqlite),
      )
    }
    const wakingAfterAway = new Set<string>()
    const wakeAfterAway = (taskId: string) =>
      Effect.suspend(() => {
        if (wakingAfterAway.has(taskId)) return Effect.succeed(false)
        wakingAfterAway.add(taskId)
        return wakeAfterAwayOnce(taskId).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              wakingAfterAway.delete(taskId)
            }),
          ),
        )
      })
    const wakeAfterAwayOnce = (taskId: string) =>
      Effect.gen(function* () {
        const task = yield* taskQueries.getTask(taskId)
        if (Option.isNone(task)) return false
        if (task.value.settlement?.lifecycle === "terminal") return false
        const latest = latestOwnAttempt(task.value)
        if (latest === undefined) return false
        if (!stoppedForAway(latest)) {
          if (!awayGivenUp(latest)) return false
          const ranHere = Option.exists(
            yield* readAttempt(latest.attemptId).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
              Effect.orElseSucceed(() => Option.none()),
            ),
            (row) => row.computerId === coreComputer.computerId,
          )
          if (!ranHere) return false
        }
        yield* copyReachedClaim(taskId)
        yield* ownerPluginsLoaded(task.value.identity.personId)
        if (Option.isSome(carrying)) yield* carrying.value.takeUp(taskId)
        const sessionHoldsTheStop = yield* sessionHoldsAttempt({
          taskId,
          attemptId: latest.attemptId,
          computerId: coreComputer.computerId,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
        return yield* carryOn({
          task: task.value,
          attemptId: latest.attemptId,
          why: "away",
          told: "The computer this Task's turn ran on went away while it ran, so the turn was stopped. Carry it on from where Outer's record of it ends.",
          resumesSession: sessionHoldsTheStop,
        })
      }).pipe(
        Effect.provide(schedulerConstructionContext),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A turn stopped while its computer was away did not carry on; the Task's next message starts it again.",
                { taskId, cause: Cause.pretty(cause) },
              ).pipe(Effect.as(false)),
        ),
      )
    const resumeAfterAway = (taskIds?: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const candidates =
          taskIds ??
          (yield* stoppedLatestAttemptsFor(coreComputer.computerId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.map((rows) => [...new Set(rows.map((row) => row.taskId))]),
          ))
        let carried = 0
        for (const taskId of candidates)
          if (yield* wakeAfterAway(taskId)) carried += 1
        if (carried > 0)
          yield* Effect.logInfo(
            "Turns stopped while their computer was away carry on, each once, with what their stopped Attempt already sent.",
            { code: "away_turns_carried_on", carried },
          )
        return carried
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "The turns stopped while this computer was away could not be read; each carries on at the Task's next message.",
                { cause: Cause.pretty(cause) },
              ).pipe(Effect.as(0)),
        ),
      )

    const liveDescendantsBottomUp = (taskId: string) =>
      Effect.gen(function* () {
        const order: Array<TaskView> = []
        const visited = new Set<string>([taskId])
        const reach = (
          parentTaskId: string,
        ): Effect.Effect<void, TaskShellError> =>
          Effect.gen(function* () {
            for (const childTaskId of yield* taskQueries.listChildTaskIds(
              parentTaskId,
            )) {
              if (visited.has(childTaskId)) continue
              visited.add(childTaskId)
              yield* reach(childTaskId)
              const child = yield* taskQueries.getTask(childTaskId)
              if (Option.isSome(child)) order.push(child.value)
            }
          })
        yield* reach(taskId)
        return { order }
      })

    const commandTransfer = (
      task: Pick<TaskView, "executor" | "place" | "origin">,
    ) => {
      const key = task.origin.metadata?.taskLabel
      const parent = task.place?.parentWorkspace
      if (
        !parent ||
        !commandAdoptionKey(key) ||
        !isCommandChildOf(task, parent)
      )
        return undefined
      return { key, holderTaskId: parent }
    }
    const pausedStopOf = (task: TaskView) => {
      const settlement = latestOwnAttempt(task)?.settlement
      return settlement?.pausedBy === undefined
        ? undefined
        : { ...settlement.pausedBy, recordedAt: settlement.recordedAt }
    }

    const stopBeforeFirstRun = (input: {
      readonly task: TaskView
      readonly reason: string
      readonly key: string
    }) =>
      Effect.gen(function* () {
        const start = yield* taskPromptStartInput({
          task: input.task,
          prompt: goalPrompt(input.task),
          idempotencyKey: stopBeforeFirstRunIdempotencyKey(input.task.taskId),
        })
        const attemptId = yield* coreAttemptIdOf(start)
        const planned = yield* planStartFor(
          start,
          attemptId,
          `invocation-resource-grant:${yield* effectCrypto.randomUUIDv4}`,
        )
        const view = startedViewOf(
          yield* startedOf(planned),
          nowIso(yield* Clock.currentTimeMillis),
        )
        yield* coreEnded(
          input.task.taskId,
          stopExecutionTask({
            taskId: input.task.taskId,
            reason: input.reason,
            key: input.key,
          }).pipe(
            coreServices,
            Effect.provideService(StoppedBeforeFirstRun, view),
            Effect.catchTag("ExecutionCoreRefusal", (refusal) =>
              Effect.fail(stopRefused(input.task.taskId)(refusal)),
            ),
          ),
        )
        return yield* currentTask(input.task.taskId)
      }).pipe(Effect.provide(schedulerConstructionContext))

    const endPlacesOf = (
      taskId: string,
      why: string,
      reach: TaskStopReach,
      descendants: Effect.Effect<ReadonlyArray<string>, TaskShellError>,
    ) =>
      Option.isNone(places)
        ? Effect.void
        : descendants.pipe(
            Effect.orElseSucceed((): ReadonlyArray<string> => []),
            Effect.flatMap((reached) =>
              Effect.forEach(
                [...reached, taskId],
                (ended) => places.value.stopTask(ended, why, reach),
                { discard: true },
              ),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "What a stopped Task had running in its places could not all be ended.",
                { taskId, cause: Cause.pretty(cause) },
              ),
            ),
            Effect.forkIn(serviceScope),
            Effect.asVoid,
          )

    const stopTaskTree = (
      input: Parameters<AttemptSchedulerServiceApi["interruptTask"]>[0],
    ) =>
      Effect.gen(function* () {
        const target = yield* taskQueries.getTask(input.taskId)
        if (Option.isSome(target) && target.value.attempts.length === 0) {
          if (target.value.standing !== true)
            return yield* new TaskStopRefusedError({
              reason: "not_started",
              taskId: input.taskId,
              message: `Task ${input.taskId} has not started any Attempt, so there is nothing to stop; cancel it instead.`,
            })
          return yield* stopBeforeFirstRun({
            task: target.value,
            reason: input.reason,
            key: input.commandKey,
          })
        }
        yield* coreEnded(
          input.taskId,
          stopExecutionTask({
            taskId: input.taskId,
            reason: input.reason,
            key: input.commandKey,
            stopJobs: input.stopJobs === true,
            attemptId: input.attemptId,
          }).pipe(
            coreServices,
            Effect.catchTag("ExecutionCoreRefusal", (refusal) =>
              Effect.fail(stopRefused(input.taskId)(refusal)),
            ),
          ),
        )
        yield* endPlacesOf(
          input.taskId,
          "its Task was stopped",
          "everywhere",
          liveDescendantsBottomUp(input.taskId).pipe(
            Effect.map(({ order }) => order.map((task) => task.taskId)),
          ),
        )
        return yield* currentTask(input.taskId)
      })

    const stopOneAttempt = (input: {
      readonly taskId: string
      readonly attemptId: string
      readonly reason: string
      readonly commandKey: string
    }) =>
      stopAlone({
        taskId: input.taskId,
        reason: input.reason,
        key: input.commandKey,
        attemptId: input.attemptId,
      }).pipe(Effect.andThen(currentTask(input.taskId)))

    const resumeHeldDescendants = (input: {
      readonly taskId: string
      readonly commandKey: string
      readonly requestedAt: string
    }) =>
      Effect.gen(function* () {
        const { order } = yield* liveDescendantsBottomUp(input.taskId)
        const open = order.filter(
          (descendant) => descendant.settlement?.lifecycle !== "terminal",
        )
        const paused = open.flatMap((descendant) => {
          if (commandTransfer(descendant)) return []
          const stop = pausedStopOf(descendant)
          return isStoppedTask(descendant) && stop?.taskId === input.taskId
            ? [{ descendant, stop }]
            : []
        })
        const latest = paused
          .map(({ stop }) => stop)
          .toSorted(
            (left, right) =>
              compareCanonicalText(right.recordedAt, left.recordedAt) ||
              compareCanonicalText(right.commandKey, left.commandKey),
          )[0]
        for (const { descendant, stop } of paused.toReversed()) {
          if (stop.commandKey !== latest?.commandKey) continue
          yield* acceptMessage({
            actorTaskId: input.taskId,
            taskId: descendant.taskId,
            guidance: `Task ${input.taskId}, which this Task is under, was resumed after the stop that paused this Task; continue where you left off.`,
            commandKey: `${input.commandKey}:resume:${descendant.taskId}`,
            requestedAt: input.requestedAt,
          })
        }
      })

    type CancelCommand = {
      readonly commandKey: string
      readonly taskId: string
      readonly reason: string
    }
    const reclaimForCommandStop = (task: TaskView, parentId: string) =>
      Effect.gen(function* () {
        if (Option.isNone(taskHolders) || Option.isNone(spaceOwners))
          return false
        const holders = taskHolders.value
        if (holders.holdsHere(parentId)) return true
        if (Option.isSome(yield* heldOnOtherComputer(task.taskId))) return false
        const parent = yield* taskQueries.getTask(parentId)
        if (
          Option.isNone(parent) ||
          parent.value.identity.personId !== task.identity.personId ||
          parent.value.identity.spaceId !== task.identity.spaceId ||
          (latestOwnAttempt(task) ?? latestOwnAttempt(parent.value))?.place
            ?.host?.computerId !== coreComputer.computerId
        )
          return false
        const owner = yield* spaceOwners.value.loadSpaceOwner(
          task.identity.spaceId,
        )
        const version = yield* holders.claim({ owner, taskId: parentId })
        return holders.claimVersionHere(parentId) === version
      }).pipe(Effect.orElseSucceed(() => false))
    const awaitingAdoptedStops = new Set<string>()
    const followAdoptedStop = (
      input: CancelCommand,
    ): Effect.Effect<void, never, Crypto.Crypto> =>
      Effect.gen(function* () {
        if (awaitingAdoptedStops.has(input.taskId)) return
        awaitingAdoptedStops.add(input.taskId)
        let delay = 0
        const follow = Effect.gen(function* () {
          while (true) {
            if (delay > 0) yield* Effect.sleep(delay)
            const result = yield* cancelTaskTree(input, "pending").pipe(
              Effect.result,
            )
            if (
              result._tag === "Success" &&
              result.success.settlement?.lifecycle === "terminal"
            )
              return
            const current = yield* taskQueries.getTask(input.taskId)
            if (
              Option.isNone(current) ||
              current.value.settlement?.lifecycle === "terminal"
            )
              return
            delay = Math.min(8000, Math.max(400, delay * 2))
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              awaitingAdoptedStops.delete(input.taskId)
            }),
          ),
        )
        yield* follow.pipe(Effect.forkIn(serviceScope))
      })
    const cancelTaskTree = (
      input: CancelCommand,
      phase: "requested" | "pending" = "requested",
    ): Effect.Effect<TaskView, TaskShellError, Crypto.Crypto> =>
      Effect.gen(function* () {
        const before = yield* taskQueries.getTask(input.taskId)
        if (
          Option.isSome(before) &&
          before.value.settlement?.canceledBy?.commandKey ===
            canceledKeyOf(input.commandKey, input.taskId)
        )
          return before.value
        if (
          Option.isSome(before) &&
          before.value.settlement?.lifecycle !== "terminal"
        ) {
          const task = before.value
          const transfer = commandTransfer(task)
          if (transfer) {
            if (task.status === "running") {
              yield* stopAlone({
                taskId: task.taskId,
                key: "stopped-command:" + task.taskId,
                reason: input.reason,
              })
              return yield* currentTask(task.taskId)
            }
            const pin = task.place?.list?.[0]
            const confirmed =
              pin?.host &&
              Option.isSome(places) &&
              (phase !== "pending" ||
                pin.host.computerId === coreComputer.computerId ||
                (yield* reclaimForCommandStop(task, transfer.holderTaskId))) &&
              (yield* places.value.confirmCommandStop({
                ...transfer,
                taskId: task.taskId,
                personId: task.identity.personId,
                spaceId: task.spaceRef.spaceId,
                place: {
                  placeId: pin.placeId,
                  computerId: pin.host.computerId,
                },
              }))
            if (!confirmed) {
              yield* followAdoptedStop(input)
              return task
            }
          }
        }
        const reached = yield* openDescendants(input.taskId).pipe(
          Effect.map((below) => below.map((task) => task.taskId)),
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        )
        yield* coreEnded(
          input.taskId,
          cancelExecutionTask({
            taskId: input.taskId,
            reason: input.reason,
            key: input.commandKey,
          }).pipe(coreServices),
        )
        yield* endPlacesOf(
          input.taskId,
          "its Task was canceled",
          "everywhere",
          Effect.succeed(reached),
        )
        const canceled = yield* currentTask(input.taskId)
        yield* taskTrees
          .requireSnapshot(canceled.rootRef.taskId)
          .pipe(Effect.ignore)
        return canceled
      })

    const cancelRecordedIntents = Effect.gen(function* () {
      const pending = yield* sqlite.db
        .select()
        .from(outerTaskCancellationIntents)
        .all()
      for (const intent of pending.toSorted(
        (left, right) =>
          left.requestedAt.localeCompare(right.requestedAt) ||
          left.commandKey.localeCompare(right.commandKey),
      ))
        yield* cancelTaskTree({
          commandKey: intent.commandKey,
          taskId: intent.taskId,
          reason: intent.reason,
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logError(
              "A recorded cancellation could not be carried out at computer start.",
              {
                code: "recorded_cancellation_failed",
                taskId: intent.taskId,
                commandKey: intent.commandKey,
                cause: Cause.pretty(cause),
              },
            ),
          ),
        )
    })

    const coreTaskError =
      (message: string) =>
      (cause: unknown): ExecutionCoreTaskError =>
        new ExecutionCoreTaskError({ message, cause })
    const liveTurns = new Map<string, Fiber.Fiber<unknown, unknown>>()
    const liveAcquisitions = new Map<string, Fiber.Fiber<unknown, unknown>>()
    const lostWorkers = new Map<string, ExecutorWorkerLoss>()
    const startDeadlineMisses = new Map<
      string,
      { readonly misses: number; readonly at: number }
    >()
    const mcpToolsRestarts = new Map<string, number>()
    const sessionRestarts = new Map<string, number>()
    const sessionGoneRestarts = new Map<string, number>()
    const credentialMisses: CredentialMisses = new Map()
    const providerContinuations = new Map<string, ProviderContinuation>()
    const startedAgain = new Map<string, StartedAgain>()
    const carriedBy = new Map<string, StartedAgain>()
    const startedAgainOf = (taskId: string) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        for (const [restartedTaskId, restarted] of startedAgain)
          if (now - restarted.at > STARTED_AGAIN_KEPT_MS)
            startedAgain.delete(restartedTaskId)
        return startedAgain.get(taskId)
      })
    const noteStartedAgain = (attempt: AttemptRow, task: TaskView) =>
      Effect.gen(function* () {
        const carried = carriedBy.get(attempt.attemptId)
        const consumed = yield* consumedInputsOfAttempt(attempt.attemptId).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        startedAgain.set(attempt.taskId, {
          at: yield* Clock.currentTimeMillis,
          carried: withCarried(carried?.carried ?? [], consumed),
          fresh:
            carried?.fresh ??
            !task.attempts.some(
              (prior) =>
                prior.execution.attemptRef.attemptId !== attempt.attemptId,
            ),
        })
      })
    const providerContinuationOf = (taskId: string) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        for (const [continuedTaskId, continued] of providerContinuations)
          if (now - continued.at > PROVIDER_CONTINUATIONS_KEPT_MS)
            providerContinuations.delete(continuedTaskId)
        return providerContinuations.get(taskId)
      })
    const startDeadlineMissesOf = (taskId: string) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        for (const [missedTaskId, missed] of startDeadlineMisses)
          if (now - missed.at > START_DEADLINE_MISSES_KEPT_MS)
            startDeadlineMisses.delete(missedTaskId)
        return startDeadlineMisses.get(taskId)?.misses ?? 0
      })
    const turnTasks = new Map<string, string>()
    const turnClaims = new Map<string, string>()
    const claimHere = (taskId: string) =>
      Option.isSome(taskHolders)
        ? taskHolders.value.claimVersionHere(taskId)
        : undefined
    const placeClosed = (taskId: string) =>
      Option.isNone(placeRuntime)
        ? Effect.void
        : placeRuntime.value.current(taskId).pipe(
            Effect.flatMap((handle) =>
              handle === null
                ? Effect.void
                : handle.state.pipe(
                    Effect.flatMap((state) =>
                      state === "closing" ? handle.closed : Effect.void,
                    ),
                  ),
            ),
            Effect.ignore,
          )
    const endedTurnsOver = (taskId: string) =>
      Effect.gen(function* () {
        for (const [attemptId, owner] of Array.from(turnTasks)) {
          const turn =
            liveTurns.get(attemptId) ?? liveAcquisitions.get(attemptId)
          if (owner !== taskId || turn === undefined) continue
          const row = yield* readAttempt(attemptId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.orElseSucceed(() => Option.none<AttemptRow>()),
          )
          if (Option.isNone(row) || row.value.outcome === null) continue
          const over = yield* Fiber.await(turn).pipe(
            Effect.timeoutOption(coreComputer.interruptBound),
          )
          if (Option.isNone(over)) yield* Fiber.interrupt(turn)
        }
        yield* placeClosed(taskId).pipe(
          Effect.timeoutOption(coreComputer.interruptBound),
        )
      })
    const turnsEnded = (ended: {
      readonly attempts: ReadonlyArray<AttemptRow>
    }) =>
      Effect.forEach(
        ended.attempts,
        (attempt) => {
          const turn =
            liveTurns.get(attempt.attemptId) ??
            liveAcquisitions.get(attempt.attemptId)
          return (turn === undefined ? Effect.void : Fiber.await(turn)).pipe(
            Effect.andThen(placeClosed(attempt.taskId)),
            Effect.timeoutOption(coreComputer.interruptBound),
            Effect.asVoid,
          )
        },
        { discard: true },
      )
    type Settling = {
      readonly attempt: Pick<AttemptRow, "taskId" | "attemptId">
      readonly turnId: string | undefined
    }
    const recordedAttemptOf = (
      attempt: Pick<AttemptRow, "taskId" | "attemptId">,
    ) =>
      Effect.gen(function* () {
        const recorded = Option.getOrUndefined(
          yield* taskRecords.getTask(attempt.taskId),
        )?.attempts.find(
          (candidate) => candidate.attemptId === attempt.attemptId,
        )
        if (recorded === undefined)
          return yield* new SchedulerLifecycleError({
            message: `Attempt ${attempt.attemptId} is not shown on its Task.`,
            module: "task.scheduler",
          })
        if (recorded.waiting === undefined || recorded.settlement === null)
          return recorded
        const { waiting: _ended, ...settled } = recorded
        const shown: TaskAttemptRef = settled
        return shown
      })
    const harnessSettlingOf = (
      attempt: AttemptRow,
      planned: PlannedStart,
    ): Settling => ({
      attempt,
      turnId: stringFromAttemptInput(planned.prepared.start.input, "turnId"),
    })
    const resultWithMerges = (
      attempt: Pick<AttemptRow, "taskId" | "attemptId">,
      result: AdmittedAttemptProviderResult,
      gathered: GatheredSettlement,
    ) =>
      Effect.gen(function* () {
        if (result.lifecycle !== "terminal") return result
        const droppedText = [
          gathered.unmerged?.next === "drop"
            ? unmergedDroppedText(gathered.unmerged.text)
            : "",
          placesAwayText(gathered.away ?? [], "its"),
        ]
          .filter((part) => part !== "")
          .join(" ")
        const dropped = droppedText === "" ? undefined : droppedText
        const report =
          result.terminalOutcome === "succeeded"
            ? yield* reportBefore(attempt)
            : undefined
        if (dropped === undefined && report === undefined) return result
        const said = (text: string) =>
          [addedToReport(report, text), dropped ?? ""]
            .filter((part) => part !== "")
            .join("\n\n")
        return yield* admitAttemptProviderResult({
          ...result,
          summary: said(result.body ?? result.summary),
          body: said(result.body ?? result.summary),
        })
      })
    const reportBefore = (attempt: Pick<AttemptRow, "taskId" | "attemptId">) =>
      Effect.gen(function* () {
        const turnIds = yield* turnsFor(attempt).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        const found = yield* taskQueries.getTask(attempt.taskId)
        if (Option.isNone(found) || found.value.standing === true)
          return undefined
        const task = found.value
        const turns = turnIds.flatMap(
          (turnId) =>
            task.content.turns.find((turn) => turn.turnId === turnId) ?? [],
        )
        if (turns.length !== turnIds.length || !addsToReport(turns))
          return undefined
        const index = task.attempts.findIndex(
          (held) => held.attemptId === attempt.attemptId,
        )
        const before = task.attempts
          .slice(0, index)
          .findLast(
            (held) => held.settlement?.terminalOutcome?.kind === "succeeded",
          )
        return before === undefined
          ? undefined
          : attemptResultText({ task, attempt: before })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A Task's earlier report could not be read, so its last turn's reply is its report.",
            { attemptId: attempt.attemptId, cause },
          ).pipe(Effect.as(undefined)),
        ),
      )
    const coreTurnResult = (
      settling: Settling,
      dispatched: AdmittedAttemptProviderResult,
    ) =>
      Effect.gen(function* () {
        const { attemptId } = settling.attempt
        if (executorOutcomeOf(dispatched) === "could-not-start")
          ranIn.delete(attemptId)
        else {
          handedOff.delete(attemptId)
          yield* recordRanIn(attemptId)
        }
        const runningAttempt = yield* recordedAttemptOf(settling.attempt)
        const completedAt = nowIso(yield* Clock.currentTimeMillis)
        const result = dispatched
        const providerMetrics = result.metrics ?? runningAttempt.metrics
        const resultMetrics = yield* runProfile.completeMetrics({
          metrics: {
            ...providerMetrics,
            time: {
              ...providerMetrics.time,
              heartbeatAt:
                providerMetrics.time.heartbeatAt ??
                runningAttempt.metrics.time.heartbeatAt,
            },
          },
          completedAt,
        })
        const sequence = runningAttempt.sequence + 1
        const settlementOf = (
          settled: AdmittedAttemptProviderResult,
          evidenceRefs: ReadonlyArray<TaskEvidenceRef>,
        ) =>
          settlementProgram.settlement({
            result: settled,
            sequence,
            recordedAt: completedAt,
            evidenceRefs,
            metrics: resultMetrics,
          })
        const preliminary = yield* settlementOf(
          result,
          mergeEvidenceRefs(runningAttempt.evidenceRefs, result.evidenceRefs),
        )
        const gathered = yield* Ref.make(noSettlementGathered)
        const aggregate = Effect.gen(function* () {
          const sealed = yield* Ref.get(gathered)
          let settled = yield* resultWithMerges(runningAttempt, result, sealed)
          if (
            settled.lifecycle === "terminal" &&
            settled.terminalOutcome === "succeeded" &&
            (settled.deliverables?.length ?? 0) > 0
          )
            settled = yield* admitAttemptProviderResult({
              ...settled,
              evidenceRefs: mergeEvidenceRefs(
                settled.evidenceRefs,
                yield* recordDeclaredDeliverables({
                  attempt: runningAttempt,
                  deliverables: settled.deliverables ?? [],
                }),
              ),
            })
          const dispositionEvidenceRefs = mergeEvidenceRefs(
            runningAttempt.evidenceRefs,
            settled.evidenceRefs,
          )
          if (
            settled.lifecycle === "waiting" &&
            (settled.continuation === null || waitsOnTriggers(settled)) &&
            settled.summary.trim() !== ""
          )
            yield* recordTurnEndReply({
              taskId: runningAttempt.taskId,
              attemptId: runningAttempt.attemptId,
              reply: settled.body ?? settled.summary,
              at: completedAt,
            }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
          const turnCompletion = yield* applyTurnCompletion({
            attempt: runningAttempt,
            turnId: settling.turnId,
            result: settled,
            recordedAt: completedAt,
            evidenceRefs: dispositionEvidenceRefs,
          }).pipe(Effect.withSpan("attempt_end.turn_completion"))
          const materializedBody = recordValue(
            settled.metadata?.materializedToolProgram,
          ).body
          const programBody =
            typeof materializedBody === "string"
              ? materializedBody
              : turnCompletion?.returnedBody
          const ended = yield* settlementOf(
            settled,
            mergeEvidenceRefs(
              dispositionEvidenceRefs,
              turnCompletion?.evidenceRefs ?? [],
            ),
          )
          const withBody: AttemptSettlement =
            typeof programBody === "string" && programBody !== settled.summary
              ? { ...ended, programBody }
              : ended
          const settlement: AttemptSettlement = {
            ...withBody,
            ...(sealed.copies.length === 0
              ? {}
              : {
                  copies: sealed.copies.map((copy) => ({
                    copyId: copy.copyId,
                    folderId: copy.folderId,
                    computerId: copy.computerId,
                    baseVersionId: copy.baseVersionId,
                    sealedVersionId: copy.sealedVersionId,
                  })),
                }),
            changed: sealed.changed,
          }
          yield* kernel
            .recordSettlement({
              taskId: runningAttempt.taskId,
              attemptId: runningAttempt.attemptId,
              sequence,
              settlement,
              metrics: resultMetrics,
            })
            .pipe(
              Effect.provideService(SettlementGathered, sealed),
              Effect.withSpan("attempt_end.record_settlement"),
            )
          yield* releaseAttemptResources(runningAttempt).pipe(
            Effect.withSpan("attempt_end.release_resources"),
          )
          yield* tellFailedRun(runningAttempt)
        }).pipe(
          Effect.withSpan("attempt_end.aggregate"),
          Effect.provideService(Crypto.Crypto, effectCrypto),
          Effect.mapError(
            coreTaskError(
              `Attempt ${runningAttempt.attemptId}'s result could not be recorded.`,
            ),
          ),
        )
        const outcome = executorOutcomeOf(result)
        const tellRefusedRules = (found: GatheredSettlement) =>
          Effect.gen(function* () {
            if (found.rulesRefused?.tell !== true) return
            const task = Option.getOrUndefined(
              yield* taskQueries.getTask(runningAttempt.taskId),
            )
            if (task === undefined) return
            const requestedAt = new Date(
              yield* Clock.currentTimeMillis,
            ).toISOString()
            yield* Effect.suspend(() =>
              service.accept({
                actorTaskId: runningAttempt.taskId,
                taskId: runningAttempt.taskId,
                guidance: rulesRefusedText(found.rulesRefused?.reason ?? ""),
                origin: {
                  kind: "system",
                  personId: task.identity.personId,
                  source: RULES_REFUSED_SOURCE,
                  occurredAt: requestedAt,
                },
                commandKey: rulesRefusedCommandKey(runningAttempt),
                requestedAt,
              }),
            ).pipe(Effect.provide(schedulerConstructionContext))
          }).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    `Task ${runningAttempt.taskId} was not told its rules change was refused.`,
                    { cause: Cause.pretty(cause) },
                  ),
            ),
          )
        const turnEndVersion = (
          attempt: { readonly taskId: string; readonly attemptId: string },
          copies: GatheredSettlement["copies"],
        ) =>
          Option.isNone(resourceRuntime) ||
          copies.every((copy) => copy.sealedVersionId === null)
            ? Effect.void
            : resourceRuntime.value.taskMerges.pipe(
                Effect.flatMap((merges) =>
                  merges.versions.recordChanged({
                    taskId: attempt.taskId,
                    kind: "turn_end",
                    attemptId: attempt.attemptId,
                    sealed: copies,
                  }),
                ),
                Effect.ignore,
                Effect.forkIn(serviceScope),
                Effect.asVoid,
              )
        const tellUnmerged = (found: GatheredSettlement) =>
          Effect.gen(function* () {
            const unmerged = found.unmerged
            if (unmerged === undefined) return
            const task = Option.getOrUndefined(
              yield* taskQueries.getTask(runningAttempt.taskId),
            )
            if (task === undefined) return
            const requestedAt = new Date(
              yield* Clock.currentTimeMillis,
            ).toISOString()
            if (unmerged.next === "keep" && unmerged.text !== "")
              yield* tellConversationOfMerge({
                task,
                attemptId: runningAttempt.attemptId,
                summary: unmergedKeptText(unmerged.text),
                key: `unmerged:${runningAttempt.attemptId}`,
                at: requestedAt,
              }).pipe(Effect.provide(readRestrictionContext))
            if (unmerged.next !== "tell") return
            yield* Effect.suspend(() =>
              service.accept({
                actorTaskId: runningAttempt.taskId,
                taskId: runningAttempt.taskId,
                guidance: unmergedTurnText(unmerged.text),
                origin: {
                  kind: "system",
                  personId: task.identity.personId,
                  source: UNMERGED_SOURCE,
                  occurredAt: requestedAt,
                },
                commandKey: `${UNMERGED_SOURCE}:${runningAttempt.attemptId}:${runningAttempt.taskId}`,
                whenBusy: "followUp",
                requestedAt,
              }),
            )
          }).pipe(
            Effect.provide(schedulerConstructionContext),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    `Task ${runningAttempt.taskId} was not told it has unmerged changes.`,
                    { cause: Cause.pretty(cause) },
                  ),
            ),
          )
        const turn: TurnResult = {
          outcome,
          reason: outcome === "could-not-start" ? result.summary : null,
          resultRef: null,
          gather: kernel
            .gatherSettlement({
              taskId: runningAttempt.taskId,
              attemptId: runningAttempt.attemptId,
              sequence,
              settlement: preliminary,
            })
            .pipe(
              Effect.withSpan("attempt_end.gather"),
              Effect.tap((found) => Ref.set(gathered, found)),
              Effect.tap((found) =>
                turnEndVersion(runningAttempt, found.copies),
              ),
              Effect.tap(tellRefusedRules),
              Effect.tap(tellUnmerged),
              Effect.tap((found) =>
                found.closesPlaces === undefined
                  ? Option.isNone(handles)
                    ? Effect.void
                    : Effect.gen(function* () {
                        const endedTask = yield* taskQueries
                          .getTask(runningAttempt.taskId)
                          .pipe(Effect.orElseSucceed(() => Option.none()))
                        const terminal =
                          Option.isSome(endedTask) &&
                          endedTask.value.settlement?.lifecycle === "terminal"
                        const canceled =
                          Option.isSome(endedTask) &&
                          endedTask.value.settlement?.terminalOutcome?.kind ===
                            "canceled"
                        if (
                          terminal ||
                          preliminary.terminalOutcome?.kind === "canceled"
                        ) {
                          yield* handles.value.onTaskEnded(
                            runningAttempt.taskId,
                            canceled ||
                              preliminary.terminalOutcome?.kind === "canceled"
                              ? "canceled"
                              : "settled",
                          )
                          return
                        }
                        const settlesOwn =
                          Option.isSome(endedTask) &&
                          !(
                            endedTask.value.standing === true &&
                            endedTask.value.declaration !== undefined
                          ) &&
                          ((preliminary.terminalOutcome?.kind === "failed" &&
                            endedTask.value.standing !== true) ||
                            (preliminary.terminalOutcome?.kind ===
                              "succeeded" &&
                              (yield* turnEndRequestOf(
                                runningAttempt.attemptId,
                              ).pipe(
                                Effect.provideService(
                                  SqliteGatewayDatabase,
                                  sqlite,
                                ),
                                Effect.map(
                                  (request) => request?.settle === true,
                                ),
                                Effect.orElseSucceed(() => false),
                              ))))
                        if (settlesOwn) {
                          yield* handles.value.onTaskSettling(
                            runningAttempt.taskId,
                          )
                          return
                        }
                        yield* handles.value.flushTrailersOnAttemptEnd(
                          runningAttempt.taskId,
                        )
                      })
                  : Effect.gen(function* () {
                      const placesOpt = yield* Effect.serviceOption(TaskPlaces)
                      if (Option.isSome(placesOpt))
                        yield* placesOpt.value.closeTaskSessions(
                          runningAttempt.taskId,
                          found.closesPlaces ?? "",
                        )
                      if (Option.isSome(handles)) {
                        const endedTask = yield* taskQueries
                          .getTask(runningAttempt.taskId)
                          .pipe(Effect.orElseSucceed(() => Option.none()))
                        const terminal =
                          Option.isNone(endedTask) ||
                          endedTask.value.settlement?.lifecycle === "terminal"
                        const canceled =
                          Option.isSome(endedTask) &&
                          endedTask.value.settlement?.terminalOutcome?.kind ===
                            "canceled"
                        yield* terminal
                          ? handles.value.onTaskEnded(
                              runningAttempt.taskId,
                              canceled ? "canceled" : "settled",
                            )
                          : handles.value.onTaskStopped(
                              runningAttempt.taskId,
                              found.closesPlaces ?? "",
                            )
                      }
                    }),
              ),
              Effect.map((found) => ({ changed: found.changed })),
              Effect.mapError((cause) =>
                coreTaskError(
                  cause instanceof TaskCommandPolicyError
                    ? `Attempt ${runningAttempt.attemptId}'s Folders could not be gathered: ${cause.reason}`
                    : `Attempt ${runningAttempt.attemptId}'s Folders could not be gathered.`,
                )(cause),
              ),
            ),
          aggregate: () => aggregate,
        }
        return turn
      })
    const workerListed = (turn: ExecutorTurn) =>
      workerProcessesOf(turn.attempt.taskId, turn.instance.processes).pipe(
        Effect.flatMap((processes) =>
          processes === turn.instance.processes
            ? Effect.void
            : noteInstanceProcesses(turn.instance.instanceId, processes),
        ),
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.catch((cause) =>
          Effect.logWarning(
            "The instance row did not record its worker process, so a restart cannot end it.",
            { attemptId: turn.attempt.attemptId, cause },
          ),
        ),
      )
    const instanceOpened = (turn: ExecutorTurn, ranOn: PlaceRanOn) =>
      recordRanIn(turn.attempt.attemptId, ranOn).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.andThen(turn.opened),
      )
    const harnessSessionsOpen = new Map<string, HarnessSession>()
    const sessionsOpenedAhead = new WeakSet<HarnessSession>()
    const placeOpenWhenPlaced = new Map<string, boolean>()
    const harnessRootInstructions = new Map<string, string>()
    const aheadTries = new Map<string, number>()
    const carriedContexts = new Map<string, HarnessContextCarry>()
    const carryContext = (
      taskId: string,
      carry: HarnessContextCarry | undefined,
    ) => {
      carriedContexts.delete(taskId)
      if (carry === undefined) return
      carriedContexts.set(taskId, carry)
      for (const held of carriedContexts.keys()) {
        if (carriedContexts.size <= CARRIED_CONTEXTS) break
        carriedContexts.delete(held)
      }
    }
    const carriedContextOf = (taskId: string) => {
      const carried = carriedContexts.get(taskId)
      carriedContexts.delete(taskId)
      return carried
    }
    const lateMcpListings = new Map<
      string,
      { readonly fields: SandboxMcpRunFields; readonly at: number }
    >()
    const lateMcpListingOf = (taskId: string) =>
      Effect.gen(function* () {
        const kept = lateMcpListings.get(taskId)
        lateMcpListings.delete(taskId)
        return kept !== undefined &&
          (yield* Clock.currentTimeMillis) - kept.at <= LATE_MCP_LISTING_KEPT_MS
          ? kept.fields
          : undefined
      })
    const closeHarnessSession = (
      taskId: string,
      details?: {
        readonly reason: string
        readonly cause?: string
        readonly detail?: string
        readonly replaces?: string
        readonly attemptId?: string
      },
    ) =>
      Effect.gen(function* () {
        const open = harnessSessionsOpen.get(taskId)
        harnessSessionsOpen.delete(taskId)
        harnessRootInstructions.delete(taskId)
        carriedContexts.delete(taskId)
        if (open === undefined) return
        yield* Effect.logInfo(
          "A Task's harness session was closed; its next turn, or a warm ahead of it, opens a new one.",
          {
            code: "harness_session_closed",
            taskId,
            ...details,
          },
        )
        const listedLate = open.mcpListedLate()
        const closedAt = yield* Clock.currentTimeMillis
        for (const [listedTaskId, listed] of lateMcpListings)
          if (closedAt - listed.at > LATE_MCP_LISTING_KEPT_MS)
            lateMcpListings.delete(listedTaskId)
        if (listedLate !== undefined)
          lateMcpListings.set(taskId, { fields: listedLate, at: closedAt })
        yield* open.close
      })
    const closeWithPlace = (input: {
      readonly taskId: string
      readonly session: HarnessSession
      readonly closed: Effect.Effect<void>
    }) =>
      input.closed.pipe(
        Effect.andThen(
          Effect.suspend(() =>
            harnessSessionsOpen.get(input.taskId) === input.session
              ? closeHarnessSession(input.taskId, { reason: "place_closed" })
              : Effect.void,
          ),
        ),
        Effect.forkIn(serviceScope),
        Effect.asVoid,
      )
    const sessionsOpening = new Map<string, Deferred.Deferred<void>>()
    const oneSessionOpenAtATime = <A, E, R>(
      taskId: string,
      open: Effect.Effect<A, E, R>,
    ) => {
      type Slot =
        | { readonly kind: "mine"; readonly mine: Deferred.Deferred<void> }
        | {
            readonly kind: "waiting"
            readonly pending: Deferred.Deferred<void>
          }
      type Step =
        | { readonly kind: "opened"; readonly value: A }
        | {
            readonly kind: "waiting"
            readonly pending: Deferred.Deferred<void>
          }
      const take = Effect.sync((): Slot => {
        const pending = sessionsOpening.get(taskId)
        if (pending !== undefined) return { kind: "waiting", pending }
        const mine = Deferred.makeUnsafe<void>()
        sessionsOpening.set(taskId, mine)
        return { kind: "mine", mine }
      })
      const use = (slot: Slot): Effect.Effect<Step, E, R> =>
        slot.kind === "mine"
          ? open.pipe(Effect.map((value): Step => ({ kind: "opened", value })))
          : Effect.succeed(slot)
      const give = (slot: Slot) =>
        slot.kind === "mine"
          ? Effect.sync(() => {
              if (sessionsOpening.get(taskId) === slot.mine)
                sessionsOpening.delete(taskId)
              Deferred.doneUnsafe(slot.mine, Exit.void)
            })
          : Effect.void
      return Effect.gen(function* () {
        while (true) {
          const step: Step = yield* Effect.acquireUseRelease(take, use, give)
          if (step.kind === "opened") return step.value
          yield* Deferred.await(step.pending)
        }
      })
    }
    const harnessSessionFor = (input: {
      readonly taskId: string
      readonly planned: PlannedStart
      readonly task: TaskView
      readonly place: PreparedTaskPlace
      readonly closed: Effect.Effect<void>
      readonly digest: string
    }) =>
      oneSessionOpenAtATime(
        input.taskId,
        Effect.gen(function* () {
          const rootOwner =
            input.task.declaration?.plugin === undefined
              ? Option.none()
              : Option.some(
                  yield* taskTrees.requireRootOwnerBinding(
                    input.task.rootRef.taskId,
                  ),
                )
          const rootInstructions = Option.isNone(rootOwner)
            ? ""
            : yield* spacePlans.rootInstructions(
                {
                  taskId: input.task.taskId,
                  spaceId: input.task.spaceRef.spaceId,
                  identity: input.task.identity,
                  ownerPrincipal: rootOwner.value.ownerPrincipal,
                  rules: input.task.rules,
                  standing: input.task.standing === true,
                },
                input.task.declaration,
              )
          const current = harnessSessionsOpen.get(input.taskId)
          const replaces =
            current === undefined
              ? "none"
              : (yield* broughtHereSinceLastTurn(input.taskId))
                ? "brought_here"
                : current.digest !== input.digest
                  ? "digest"
                  : current.place !== input.place
                    ? "place"
                    : harnessRootInstructions.get(input.taskId) !==
                        rootInstructions
                      ? "instructions"
                      : current.mcpListedLate() !== undefined
                        ? "late_mcp"
                        : (yield* current.mcpCurrent)
                          ? "kept"
                          : "mcp"
          if (current !== undefined && replaces === "kept") return current
          yield* closeHarnessSession(input.taskId, {
            reason: "session_replaced",
            replaces,
          })
          const listedMcp = yield* lateMcpListingOf(input.taskId)
          const { place, closed } =
            current?.place === input.place
              ? yield* Effect.gen(function* () {
                  if (Option.isSome(placeRuntime))
                    yield* placeRuntime.value.close(input.taskId)
                  const handle = Option.isNone(placePreparation)
                    ? null
                    : yield* placePreparation.value.ensure(
                        input.taskId,
                        "work",
                        undefined,
                        preparationSpacePlanOf(input.planned.space),
                      )
                  if (handle === null)
                    return yield* new PlaceStartFailed({
                      message: `Task ${input.taskId}'s place could not be prepared again for its new session.`,
                      cause: null,
                    })
                  return {
                    place: yield* showingRunnerRoomWait(
                      input.taskId,
                      handle.ready,
                    ),
                    closed: handle.closed,
                  }
                }).pipe(
                  Effect.mapError((cause) =>
                    cause instanceof PlaceStartFailed
                      ? cause
                      : new PlaceStartFailed({
                          message: `Task ${input.taskId}'s place could not be prepared again for its new session: ${cause.message}`,
                          cause,
                        }),
                  ),
                )
              : { place: input.place, closed: input.closed }
          const commit = yield* harnessSessionCommit({
            preparedStart: input.planned.prepared,
            task: {
              ...input.task,
              instructions:
                [input.task.instructions ?? "", rootInstructions]
                  .filter((part) => part.trim().length > 0)
                  .join("\n\n") || undefined,
            },
            place: place.binding,
            attemptPlace:
              place.defaultPlace !== null
                ? offeredPromptPlace(place.defaultPlace.declaration)
                : place.profile.place === undefined
                  ? undefined
                  : {
                      target: place.profile.place.target,
                      confinement: place.profile.confinementClass,
                      cannot: place.profile.place.cannot,
                      unbound: place.profile.place.unbound,
                      joined: isJoinedPlaceProvider(place.binding.providerId),
                    },
            sessionKey: harnessSessionKey(input.taskId, input.digest),
            unreachableServices:
              place.unreachableServices === undefined
                ? []
                : yield* place.unreachableServices,
          })
          const processor = input.planned.prepared.processor
          const executorClass =
            (processor === null
              ? undefined
              : yield* resolvePreparedProcessorExecutorClass(
                  processor,
                  place.profile.confinementClass,
                )) ?? "witnessed"
          const session = yield* harnessSessions
            .open({
              task: input.task,
              ownerPrincipal: input.planned.prepared.ownerPrincipal,
              commit,
              executorClass,
              place,
              digest: input.digest,
              ...(listedMcp === undefined ? {} : { listedMcp }),
            })
            .pipe(
              Effect.withSpan("task.invocation.session.open", {
                attributes: { taskId: input.taskId, replaces },
              }),
              Effect.provideService(TaskCommandService, kernel),
              Effect.provideService(TaskQueryService, taskQueries),
            )
          harnessSessionsOpen.set(input.taskId, session)
          harnessRootInstructions.set(input.taskId, rootInstructions)
          aheadTries.delete(input.taskId)
          yield* closeWithPlace({
            taskId: input.taskId,
            session,
            closed,
          })
          return session
        }),
      )
    const compactionStops = new Map<
      string,
      {
        readonly stop: Deferred.Deferred<void>
        readonly stopped: Deferred.Deferred<void>
      }
    >()
    const stopBackgroundCompaction = (taskId: string) =>
      Effect.suspend(() => {
        const running = compactionStops.get(taskId)
        return running === undefined
          ? Effect.void
          : Deferred.succeed(running.stop, undefined).pipe(
              Effect.andThen(
                Deferred.await(running.stopped).pipe(
                  Effect.timeoutOption(COMPACTION_STOPPED_WITHIN),
                ),
              ),
              Effect.asVoid,
            )
      })
    const stopsWithItsPlace = (task: TaskView, processorId: string) =>
      spaceRuntimeContextMap
        .resolve({
          personId: task.identity.personId,
          spaceId: task.spaceRef.spaceId,
        })
        .pipe(
          Effect.map(
            (runtime) =>
              runtime.processors.find(
                (processor) => processor.processorId === processorId,
              )?.protocolCapabilities?.compactionStopsWithItsPlace === true,
          ),
          Effect.orElseSucceed(() => false),
        )
    const openSessionToCompact = (taskId: string) =>
      Effect.gen(function* () {
        const task = yield* currentTask(taskId)
        if (taskHasLiveAttempt(task)) return undefined
        yield* carryTakenUp(taskId)
        const start = yield* taskPromptStartInput({
          task,
          prompt: "",
          idempotencyKey: `session-compact:${taskId}`,
        })
        const unstarted = yield* coreAttemptIdOf(start)
        const planned = yield* planStartFor(
          start,
          unstarted,
          `invocation-resource-grant:${yield* effectCrypto.randomUUIDv4}`,
        )
        if ("unplaced" in planned) return undefined
        const handle =
          (yield* currentPlaceOf(taskId)) ??
          (Option.isNone(placePreparation)
            ? null
            : yield* placePreparation.value.ensure(
                taskId,
                "work",
                undefined,
                preparationSpacePlanOf(planned.space),
              ))
        if (handle === null) return undefined
        const place = yield* handle.ready
        const session = yield* harnessSessionFor({
          taskId,
          planned,
          task: planned.task,
          place,
          closed: handle.closed,
          digest: yield* instanceDigestOf(planned),
        })
        const rebuilt = yield* rebuildHarnessContextAhead({
          taskId,
          attemptId: unstarted,
          executorId: planned.plan.executorId,
          computerId: coreComputer.computerId,
          session: yield* heldHarnessSession({
            taskId,
            attemptId: unstarted,
            executorId: planned.plan.executorId,
            processorDir: place.workspace.processorDir,
          }),
        }).pipe(
          Effect.map(({ rebuilt }) => rebuilt),
          Effect.provideService(ConversationReader, conversations),
          Effect.provideService(JournalReader, contextJournalReader),
        )
        return { session, rebuilt }
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.provideService(ContentObjects, contentObjects),
        Effect.provide(schedulerConstructionContext),
        Effect.provideService(Crypto.Crypto, effectCrypto),
      )
    const compactOpenSession = (input: {
      readonly taskId: string
      readonly reopened:
        | Effect.Success<ReturnType<typeof openSessionToCompact>>
        | undefined
    }) =>
      Effect.gen(function* () {
        const session = harnessSessionsOpen.get(input.taskId)
        if (session === undefined) return idleCompactionSkipped("no_session")
        const rebuilt = input.reopened?.rebuilt
        if (
          input.reopened === undefined
            ? !session.harnessOpen()
            : input.reopened.session !== session ||
              rebuilt?.missed === undefined
        )
          return idleCompactionSkipped("no_session")
        if (
          (yield* liveAttemptOf(input.taskId)) !== undefined ||
          (yield* hasUnreadInputs(input.taskId))
        )
          return idleCompactionSkipped("busy")
        const stop = yield* Deferred.make<void>()
        const stopped = yield* Deferred.make<void>()
        const running = { stop, stopped }
        compactionStops.set(input.taskId, running)
        return yield* Effect.gen(function* () {
          const latest = yield* latestAttemptOf(input.taskId)
          const handle = Option.isNone(placeRuntime)
            ? null
            : yield* placeRuntime.value.current(input.taskId)
          if (latest === undefined || handle === null)
            return idleCompactionSkipped("no_session")
          const task = yield* taskQueries.getTask(input.taskId)
          const endsWithItsPlace =
            Option.isSome(task) &&
            (yield* stopsWithItsPlace(task.value, session.processorId))
          const abandoned: IdleCompaction = { kind: "abandoned" }
          if (
            Deferred.isDoneUnsafe(stop) ||
            (yield* liveAttemptOf(input.taskId)) !== undefined ||
            (yield* hasUnreadInputs(input.taskId))
          )
            return abandoned
          const compacting = yield* Effect.forkChild(
            Effect.scoped(
              handle.hold.pipe(
                Effect.andThen(
                  (rebuilt === undefined
                    ? session.compact
                    : session.compactResumed(rebuilt)
                  ).pipe(Effect.timeoutOption(IDLE_COMPACTION_BOUND)),
                ),
              ),
            ).pipe(Effect.result),
          )
          const raced = yield* Effect.raceFirst(
            Fiber.join(compacting).pipe(
              Effect.map((done) => ({ kind: "done" as const, done })),
            ),
            Deferred.await(stop).pipe(Effect.as({ kind: "stopped" as const })),
          )
          if (raced.kind === "stopped") {
            yield* endsWithItsPlace
              ? Fiber.interrupt(compacting).pipe(
                  Effect.andThen(
                    closeHarnessSession(input.taskId, {
                      reason: "compaction_stopped",
                    }),
                  ),
                  Effect.andThen(
                    Option.isSome(placeRuntime)
                      ? placeRuntime.value.close(input.taskId)
                      : Effect.void,
                  ),
                )
              : session.stopCompacting.pipe(
                  Effect.andThen(
                    Fiber.join(compacting).pipe(
                      Effect.timeoutOption(COMPACTION_STOPPED_WITHIN),
                      Effect.flatMap((joined) =>
                        Option.isNone(joined)
                          ? Fiber.interrupt(compacting)
                          : Effect.void,
                      ),
                    ),
                  ),
                )
            return abandoned
          }
          const answered = raced.done
          const turnTookOver =
            (yield* liveAttemptOf(input.taskId)) !== undefined ||
            (yield* hasUnreadInputs(input.taskId))
          if (answered._tag === "Failure") {
            if (turnTookOver) return abandoned
            yield* closeHarnessSession(input.taskId, {
              reason: "compaction_failed",
            })
            return idleCompactionFailed(
              "message" in answered.failure &&
                typeof answered.failure.message === "string"
                ? answered.failure.message
                : "The Task's place or harness session went away.",
            )
          }
          if (Option.isNone(answered.success)) {
            yield* closeHarnessSession(input.taskId, {
              reason: "compaction_timed_out",
            })
            return idleCompactionFailed(
              "The harness did not finish compacting in time, so its session is closed and the next turn opens it again.",
            )
          }
          const answer = answered.success.value
          if (answer === undefined) return idleCompactionSkipped("no_session")
          if (answer.outcome !== "compacted") {
            if (turnTookOver) return abandoned
            if (answer.outcome !== "failed")
              return idleCompactionSkipped(answer.outcome)
            yield* closeHarnessSession(input.taskId, {
              reason: "compaction_answered_failed",
            })
            return idleCompactionFailed(answer.reason)
          }
          yield* kernel.withTaskTransaction(
            input.taskId,
            recordIdleHarnessHead({
              taskId: input.taskId,
              attemptId: latest.attemptId,
              harness: answer.harness,
              summary: answer.summary,
              firstKeptEntryId: answer.firstKeptEntryId,
              retainedContext: answer.retainedContext,
              ...(answer.checkpoint === undefined
                ? {}
                : { checkpoint: answer.checkpoint }),
            }).pipe(
              Effect.provideService(ConversationJournal, conversationJournal),
              Effect.provideService(SqliteGatewayDatabase, sqlite),
              Effect.provideService(Crypto.Crypto, effectCrypto),
            ),
          )
          const compacted: IdleCompaction = {
            kind: "compacted",
            harness: answer.harness,
            reopened: input.reopened !== undefined,
          }
          return compacted
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (compactionStops.get(input.taskId) === running)
                compactionStops.delete(input.taskId)
            }).pipe(Effect.andThen(Deferred.succeed(stopped, undefined))),
          ),
        )
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() =>
            input.reopened !== undefined &&
            harnessSessionsOpen.get(input.taskId) === input.reopened.session
              ? closeHarnessSession(input.taskId, {
                  reason: "compaction_reopened_cleanup",
                })
              : Effect.void,
          ),
        ),
        Effect.provideService(SqliteGatewayDatabase, sqlite),
      )
    const compactIdleConversation = (input: { readonly taskId: string }) =>
      Effect.gen(function* () {
        const open = harnessSessionsOpen.get(input.taskId)
        const reopened =
          open !== undefined && open.harnessOpen()
            ? undefined
            : yield* openSessionToCompact(input.taskId)
        if (open?.harnessOpen() !== true && reopened === undefined)
          return idleCompactionSkipped("no_place")
        return yield* oneSessionOpenAtATime(
          input.taskId,
          compactOpenSession({ taskId: input.taskId, reopened }),
        )
      })
    const openSessionBeside = (input: {
      readonly handle: TaskPlaceHandle
      readonly planned: PlannedStart
      readonly digest: string
    }) =>
      Option.isNone(placePreparation)
        ? Effect.void
        : placePreparation.value.planned(input.handle).pipe(
            Effect.flatMap((place) =>
              place === null
                ? Effect.void
                : harnessSessionFor({
                    taskId: input.planned.task.taskId,
                    planned: input.planned,
                    task: input.planned.task,
                    place,
                    closed: input.handle.closed,
                    digest: input.digest,
                  }),
            ),
            Effect.withSpan("task.invocation.session.beside", {
              attributes: { taskId: input.planned.task.taskId },
            }),
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.provideService(ContentObjects, contentObjects),
            Effect.provide(schedulerConstructionContext),
            Effect.provideService(Crypto.Crypto, effectCrypto),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logWarning(
                    "A Task's session could not open while its VM started; its turn opens it.",
                    {
                      code: "session_beside_vm_failed",
                      taskId: input.planned.task.taskId,
                      cause: Cause.pretty(cause),
                    },
                  ),
            ),
            Effect.asVoid,
          )
    const turnsThisTurnSays = (
      taskId: string,
      consumed: ReadonlyArray<ConsumedInput>,
    ) =>
      Effect.forEach(consumed, (input) =>
        input.kind === "turn" || input.kind === "answer"
          ? Effect.succeed([input.ref])
          : input.kind === "result"
            ? taskSteeringTurnId({
                taskId,
                commandKey: dependencyHandInCommandKey(input.ref),
              }).pipe(Effect.map((turnId) => [turnId]))
            : Effect.succeed([]),
      ).pipe(Effect.map((turnIds) => turnIds.flat()))
    const harnessTurnText = (
      input: Parameters<typeof harnessTurnBody>[0] & {
        readonly placeId: string | undefined
        readonly computerId?: string | null
      },
    ) =>
      Effect.gen(function* () {
        const told = yield* harnessTurnBody(input)
        const body = told.text
        const untaken =
          input.resumed === null
            ? undefined
            : [
                input.resumed.continuation,
                yield* harnessTurnSaid({ ...input, continuesThread: true }),
              ]
                .filter((part) => part.trim().length > 0)
                .join("\n\n")
        const placeId = input.placeId
        const placeComputer = input.computerId ?? null
        const nameOf = (at: string, computerId: string | null | undefined) =>
          Option.isNone(places)
            ? Effect.succeed(at)
            : places.value.nameOf(
                input.attempt.taskId,
                computerId === undefined || computerId === null
                  ? at
                  : placeKey(at, computerId),
              )
        const shift =
          placeId === undefined
            ? undefined
            : turnPlaceShift({
                task: input.task,
                attemptId: input.attempt.attemptId,
                placeId,
                computerId: placeComputer,
                thisComputer: coreComputer.computerId,
              })
        const runsHere =
          placeId === undefined || placeId === UNPLACED_PLACE
            ? placeId === UNPLACED_PLACE &&
              (yield* spaceHasNoPlace(input.attempt.taskId))
              ? SPACE_HAS_NO_PLACE_LINE
              : ""
            : turnRunsHereLine({
                continuing:
                  input.continuesThread && input.session.harnessOpen(),
                place: yield* nameOf(placeId, placeComputer),
                firstNamed:
                  shift?.firstNamed === undefined
                    ? undefined
                    : yield* nameOf(
                        shift.firstNamed.placeId,
                        shift.firstNamed.computerId,
                      ),
                movedFrom:
                  shift?.movedFrom === undefined
                    ? undefined
                    : yield* nameOf(
                        shift.movedFrom.placeId,
                        shift.movedFrom.computerId,
                      ),
                computer:
                  placeComputer === null
                    ? Option.getOrElse(
                        yield* thisComputerName,
                        () => coreComputer.computerId,
                      )
                    : yield* pairedComputerName(pairings, placeComputer),
                target: input.session.placeTarget,
                harnessTarget: hostPlaceTarget(),
                gone:
                  (placeComputer === null ||
                    placeComputer === coreComputer.computerId) &&
                  (yield* joinedPlaceStateIn({
                    spaceId: input.task.spaceRef.spaceId,
                    placeId,
                  }).pipe(
                    Effect.provideService(SqliteGatewayDatabase, sqlite),
                  )) === "gone",
              })
        const detached = Option.isNone(places)
          ? []
          : yield* places.value.takeDetachedTold(input.attempt.taskId)
        const receipts = yield* jobReceiptsForTurn({
          taskId: input.task.taskId,
          spaceId: input.task.spaceRef.spaceId,
          personId: input.task.identity.personId,
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
          Effect.orElseSucceed(
            () =>
              "Previous job receipts could not be checked. Reconcile existing effects before starting a command again.",
          ),
        )
        const placed = (text: string) =>
          [text, runsHere, receipts, ...detached]
            .filter((part) => part.trim().length > 0)
            .join("\n\n")
        return {
          text: placed(body),
          ifUntaken: untaken === undefined ? undefined : placed(untaken),
          ifHeld: told.ifHeld === undefined ? undefined : placed(told.ifHeld),
        }
      })
    const crashNoteOf = (
      crashed: Pick<TaskView["attempts"][number], "settlement">,
    ) => {
      const summary = crashed.settlement?.terminalOutcome?.summary
      return summary === undefined
        ? "This Task's last Attempt ended crashed."
        : `This Task's last Attempt ended crashed: ${summary.replace(/^Stopped: /, "")}`
    }
    const crashNoteBefore = (task: TaskView, attemptId: string) => {
      const before = latestOwnAttempt({
        attempts: task.attempts.filter(
          (attempt) => attempt.attemptId !== attemptId,
        ),
      })
      return before?.condition === "crashed" ? crashNoteOf(before) : undefined
    }
    const harnessTurnBody = (input: {
      readonly attempt: AttemptRow
      readonly session: HarnessSession
      readonly resumed: ResumedSession | null
      readonly start: ResolvedAttemptStartInput
      readonly task: TaskView
      readonly initial: ReadonlyArray<ConsumedInput>
      readonly continuesThread: boolean
      readonly goalHeld?: boolean
      readonly recovery?: typeof TaskRecoverySchema.Type
      readonly heldTurns: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const continuing = providerContinuations.get(input.task.taskId)
        if (input.resumed === null && continuing?.pending === true) {
          providerContinuations.set(input.task.taskId, {
            ...continuing,
            pending: false,
          })
          const delivered = new Set(
            continuing.delivered.map((given) => `${given.kind}:${given.ref}`),
          )
          const arrived = (yield* consumedInputsOfAttempt(
            input.attempt.attemptId,
          ).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))).filter(
            (given) => !delivered.has(`${given.kind}:${given.ref}`),
          )
          return {
            text: [
              providerContinuationTurn(continuing.waitMs),
              arrived.length === 0
                ? ""
                : ((yield* inputsText(input.task, arrived)) ?? ""),
            ]
              .filter((part) => part.trim().length > 0)
              .join("\n\n"),
          }
        }
        const restarted =
          input.resumed === null
            ? yield* startedAgainOf(input.task.taskId)
            : undefined
        if (restarted !== undefined) {
          startedAgain.delete(input.task.taskId)
          carriedBy.set(input.attempt.attemptId, restarted)
          const carried = withCarried(
            restarted.carried,
            yield* consumedInputsOfAttempt(input.attempt.attemptId).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
            ),
          )
          if (!restarted.fresh && carried.length > 0)
            return { text: (yield* inputsText(input.task, carried)) ?? "" }
        }
        if (input.resumed !== null) {
          const said =
            (input.initial.length === 0
              ? undefined
              : yield* inputsText(input.task, input.initial)) ?? ""
          return {
            text: [input.resumed.continuation, said]
              .filter((part) => part.trim().length > 0)
              .join("\n\n"),
          }
        }
        const children = yield* openWorkspaceChildren({
          database: sqlite,
          tasks: taskQueries,
          parentTaskId: input.task.taskId,
        })
        const noticed = yield* Effect.forEach(children, (child) =>
          Effect.gen(function* () {
            const ran = latestOwnAttempt(child)?.place?.host?.computerId
            return {
              child,
              wakes: input.task.dependsOn.some(
                (dependency) => dependency.taskId === child.taskId,
              ),
              elsewhere:
                ran === undefined || ran === coreComputer.computerId
                  ? null
                  : yield* pairedComputerName(pairings, ran),
            }
          }),
        )
        const composed = (text: string) =>
          [
            input.continuesThread ? "" : input.session.instructions.turn,
            text,
            noticed.length === 0 ? "" : workspaceChildrenNotice(noticed),
          ]
            .filter((part) => part.trim().length > 0)
            .join("\n\n")
        if (input.recovery !== undefined) {
          const initial =
            input.initial.length === 0
              ? undefined
              : yield* inputsText(input.task, input.initial)
          const withInitial = (text: string) =>
            composed(
              initial === undefined ? text : [text, initial].join("\n\n"),
            )
          return {
            text: withInitial(
              stringFromAttemptInput(input.start.input, "prompt") ?? "",
            ),
            ...(input.recovery.given.length > 0 &&
            input.recovery.given.every((turn) => input.heldTurns.includes(turn))
              ? { ifHeld: withInitial(input.recovery.ifHeld) }
              : {}),
          }
        }
        const said = yield* harnessTurnSaid(input)
        const afterGoal = afterGoalPrompt(said, input.task)
        const crash = crashNoteBefore(input.task, input.attempt.attemptId)
        const toldCrash = (text: string) =>
          crash === undefined ? text : [text, crash].join("\n\n")
        return input.goalHeld === true &&
          input.continuesThread &&
          toldOnMove(input.task).length === 0 &&
          afterGoal !== undefined
          ? {
              text: composed(toldCrash(said)),
              ifHeld: composed(
                toldCrash(`${GOAL_HELD_IN_SESSION}${afterGoal}`),
              ),
            }
          : { text: composed(toldCrash(said)) }
      })
    const inputsText = (
      task: TaskView,
      consumed: ReadonlyArray<ConsumedInput>,
    ) =>
      Effect.gen(function* () {
        const turns = new Set(
          consumed.flatMap((entry) =>
            entry.kind === "turn" ? [entry.ref] : [],
          ),
        )
        const untold = yield* Effect.filter(consumed, (entry) =>
          entry.kind !== "result"
            ? Effect.succeed(true)
            : taskSteeringTurnId({
                taskId: task.taskId,
                commandKey: dependencyHandInCommandKey(entry.ref),
              }).pipe(Effect.map((turnId) => !turns.has(turnId))),
        )
        const told = yield* keptTurnsTold(task, turns)
        const text = yield* consumedTurnText({
          database: sqlite,
          taskId: task.taskId,
          consumed: untold,
          readers: yield* policyReaders(task),
          turn: (turnId) =>
            conversations
              .turn({ taskId: task.taskId, turnId })
              .pipe(
                Effect.map((item) =>
                  item === undefined || item.turn === null
                    ? undefined
                    : { turn: item.turn, attached: item.attached },
                ),
              ),
          results: (refs) =>
            Effect.gen(function* () {
              const results = yield* releasedResultsOf({
                database: sqlite,
                task,
                at: new Date(yield* Clock.currentTimeMillis).toISOString(),
                refs,
              })
              return yield* resultMarksOf({
                task,
                results: results.map(({ result }) => result),
              })
            }),
          events: (refs) =>
            triggerEventPrompts(task, refs).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
              Effect.provideService(TaskQueryService, taskQueries),
            ),
        })
        if (told === undefined) return text
        return text === undefined ? told : `${text}\n\n${told}`
      })
    const keptTurnsTold = (task: TaskView, turns: ReadonlySet<string>) =>
      Effect.gen(function* () {
        const sent = yield* setAsideAnswersTo(
          sqlite,
          (toolCallId) =>
            conversations.messageDeliveredEvenSetAside({
              spaceId: task.identity.spaceId,
              taskId: task.taskId,
              toolCallId,
            }),
          {
            spaceId: task.identity.spaceId,
            taskId: task.taskId,
            turns: Effect.succeed(turns),
          },
        )
        return sent.length === 0
          ? undefined
          : keptTurnTold({ taskId: task.taskId, sent })
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "The messages a set-aside Attempt sent could not be read, so the turn answered again is not told them.",
                { taskId: task.taskId, cause: Cause.pretty(cause) },
              ).pipe(Effect.as(undefined)),
        ),
      )
    const harnessTurnSaid = (input: {
      readonly attempt: AttemptRow
      readonly session: HarnessSession
      readonly start: ResolvedAttemptStartInput
      readonly task: TaskView
      readonly initial: ReadonlyArray<ConsumedInput>
      readonly continuesThread: boolean
    }) =>
      Effect.gen(function* () {
        const committed = stringFromAttemptInput(input.start.input, "prompt")
        const fromRows =
          input.continuesThread || input.initial.length > 0
            ? yield* inputsText(
                input.task,
                input.continuesThread
                  ? yield* consumedInputsOfAttempt(
                      input.attempt.attemptId,
                    ).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
                  : input.initial,
              )
            : undefined
        if (input.continuesThread) return fromRows ?? committed ?? ""
        const opening = yield* turnPromptOf({
          taskId: input.task.taskId,
          attemptInput: input.start.input,
          conversation: conversations,
        }).pipe(
          Effect.provideService(TaskQueryService, taskQueries),
          Effect.provideService(TaskReferenceResolverService, resolver),
        )
        const handleContext = Option.isNone(handles)
          ? undefined
          : yield* handles.value.contextForAttemptStart({
              taskId: input.task.taskId,
              attemptId: input.attempt.attemptId,
              turn: 0,
            })
        const first = [
          opening ?? "",
          ...(opening !== undefined || committed === undefined
            ? forkedTurnsPrompt(input.task)
            : []),
          handleContext ?? "",
          committed ?? "",
        ]
        return [...first, fromRows ?? ""]
          .filter((text) => text.trim().length > 0)
          .join("\n\n")
      })
    const carrying = yield* Effect.serviceOption(TaskCarryService)
    const carryTakenUp = (taskId: string) =>
      Option.isNone(carrying) ? Effect.void : carrying.value.takeUp(taskId)
    const carryTakenUpShowing = (
      attempt: Pick<AttemptRow, "taskId" | "attemptId">,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(carrying)) return
        let showed = false
        const shown = yield* Effect.sleep(TAKING_UP_SHOWN_AFTER_MS).pipe(
          Effect.andThen(
            showWaiting({
              attempt,
              reason: "host",
              hosts: [],
              statement: TAKING_UP_STATEMENT,
            }).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  showed = true
                }),
              ),
              Effect.uninterruptible,
            ),
          ),
          Effect.forkChild,
        )
        yield* carrying.value
          .takeUp(attempt.taskId)
          .pipe(Effect.ensuring(Fiber.interrupt(shown)))
        if (!showed) return
        const wait = yield* shownWaitOf(attempt).pipe(
          Effect.orElseSucceed(() => undefined),
        )
        if (wait?.statement === TAKING_UP_STATEMENT)
          yield* clearShownWaiting(attempt).pipe(Effect.ignore)
      })
    const heldHarnessSession = (input: {
      readonly taskId: string
      readonly attemptId: string
      readonly executorId: string
      readonly processorDir: string
    }) =>
      adoptCarriedHarnessSession({
        ...input,
        computerId: coreComputer.computerId,
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The harness session another computer handed over with this Task could not be taken up; the Task continues from Outer's record of its conversation.",
            { taskId: input.taskId, cause },
          ).pipe(Effect.as(undefined)),
        ),
      )
    const harnessMessageFiles = (task: TaskView, text: string) =>
      Effect.gen(function* () {
        if (!text.includes(`${MESSAGE_FILES_DIRECTORY}/`)) return []
        const files = [
          ...(yield* taskMessageFiles({ conversations, task })),
          ...(yield* answeredFilesOf(sqlite, task.taskId)),
        ]
        return files.filter((file) => text.includes(messageFilePath(file)))
      })
    const dataDiskIsNearlyFull = resolveSqliteGatewayDatabasePath({}).pipe(
      Effect.flatMap(volumeIsNearlyFull),
    )
    const dispatchHarnessTurn = (input: {
      readonly turn: ExecutorTurn
      readonly resumed: ResumedSession | null
      readonly handed: HarnessHandedIn
    }) =>
      Effect.gen(function* () {
        yield* carryTakenUpShowing(input.turn.attempt)
        const handle = Option.isNone(placeRuntime)
          ? null
          : yield* placeRuntime.value.current(input.turn.attempt.taskId)
        const result = yield* harnessTurnIn({ ...input, handle }).pipe(
          Effect.onExit((exit) =>
            handle === null || Exit.isSuccess(exit)
              ? Effect.void
              : handle.letGo,
          ),
        )
        if (handle !== null && executorOutcomeOf(result) === "failed")
          yield* handle.park
        if (handle !== null) yield* handle.letGo
        return result
      })
    const commandResult = (ended: CommandEnded) =>
      admitAttemptProviderResult({
        summary: commandEndedSummary(ended),
        evidenceRefs: [],
        lifecycle: "terminal" as const,
        terminalOutcome: commandSucceeded(ended)
          ? ("succeeded" as const)
          : ("failed" as const),
        continuation: null,
      })
    const commandTurn = (input: {
      readonly turn: ExecutorTurn
      readonly task: TaskView
      readonly source: string
      readonly taskInput: ProgramTaskInput | undefined
    }) =>
      Effect.gen(function* () {
        const attempt = input.turn.attempt
        const placed = ranIn.get(attempt.attemptId)
        yield* recordRanIn(
          attempt.attemptId,
          placed && placed.workspaceComputerId !== placed.place.host?.computerId
            ? { placeHost: { computerId: placed.workspaceComputerId } }
            : undefined,
        ).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
          Effect.andThen(input.turn.opened),
        )
        yield* coreComputer.phases.working({
          taskId: input.task.taskId,
          attemptId: attempt.attemptId,
          personId: input.task.identity.personId,
          spaceId: input.task.identity.spaceId,
        })
        const ended = yield* harnessSessions
          .runCommand({
            task: input.task,
            attemptId: attempt.attemptId,
            attemptOrdinal: input.task.attempts.length,
            source: input.source,
            taskInput: input.taskInput,
          })
          .pipe(Effect.result)
        if (Result.isFailure(ended))
          return yield* failedBoundaryResult(
            attempt,
            ended.failure.message,
            START_FAILED,
          )
        return yield* commandResult(ended.success)
      })
    const harnessTurnIn = (input: {
      readonly turn: ExecutorTurn
      readonly resumed: ResumedSession | null
      readonly handed: HarnessHandedIn
      readonly handle: TaskPlaceHandle | null
    }) =>
      Effect.gen(function* () {
        const attempt = input.turn.attempt
        const planned = input.handed.planned
        const task = planned.task
        const shell = shellProgramOf(planned.prepared.start.input)
        if (shell !== undefined)
          return yield* commandTurn({
            turn: input.turn,
            task,
            source: shell.source,
            taskInput: shell.taskInput,
          })
        const handle = input.handle
        if (handle === null)
          return yield* (yield* dataDiskIsNearlyFull)
            ? new ExecutionCorePlaceError({
                message: `Attempt ${attempt.attemptId}'s place could not be prepared on a full disk.`,
                cause: DISK_FULL_DETAIL,
              })
            : failedBoundaryResult(
                attempt,
                `Attempt ${attempt.attemptId}'s place closed before its turn.`,
                INFRASTRUCTURE_FAILED,
              )
        const place = yield* showingRunnerRoomWait(
          attempt.taskId,
          handle.ready,
        ).pipe(
          Effect.mapError((cause) =>
            diskIsFull(cause)
              ? cause
              : new PlaceStartFailed({
                  message: `Attempt ${attempt.attemptId}'s place could not be prepared: ${cause.message}`,
                  cause,
                }),
          ),
        )
        const sessionBefore = harnessSessionsOpen.get(attempt.taskId)
        const turnedBefore = sessionBefore?.harnessOpen() === true
        yield* recordHarnessSessionFolder({
          taskId: attempt.taskId,
          executorId: planned.plan.executorId,
          processorDir: place.workspace.processorDir,
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "Where this Task's harness keeps its session could not be noted, so a move to another computer continues it from Outer's record of its conversation.",
              { taskId: attempt.taskId, cause },
            ),
          ),
        )
        const opened = yield* harnessSessionFor({
          taskId: attempt.taskId,
          planned,
          task,
          place,
          closed: handle.closed,
          digest:
            input.turn.instance.configurationDigest ??
            (yield* instanceDigestOf(planned)),
        }).pipe(Effect.result)
        if (opened._tag === "Failure")
          return failedToStart(opened.failure) && !diskIsFull(opened.failure)
            ? yield* failedBoundaryResult(
                attempt,
                startFailureSummary(opened.failure),
                START_FAILED,
              )
            : yield* Effect.fail(opened.failure)
        const session = opened.success
        const placeSessionOpened = !(
          placeOpenWhenPlaced.get(attempt.attemptId) ?? false
        )
        placeOpenWhenPlaced.delete(attempt.attemptId)
        const foundBeforeContext: HarnessSessionOrigin | null =
          input.resumed !== null
            ? "resumed"
            : session === sessionBefore && turnedBefore
              ? "kept"
              : session === sessionBefore && sessionsOpenedAhead.has(session)
                ? "opened_ahead"
                : place.fromSpare
                  ? "spare"
                  : null
        const program = programTurnOf({
          startInput: planned.prepared.start.input,
        })
        const restarted =
          input.resumed === null
            ? yield* startedAgainOf(task.taskId)
            : undefined
        const fresh =
          input.resumed === null &&
          (restarted?.fresh === true ||
            !task.attempts.some(
              (prior) =>
                prior.execution.attemptRef.attemptId !== attempt.attemptId,
            ))
        if (fresh)
          yield* session
            .openAhead(
              {},
              {
                by: "work",
                attempts: task.attempts.length,
                foldersOfItsOwn: false,
              },
            )
            .pipe(Effect.ignore)
        const carried = carriedContextOf(task.taskId)
        const prepare = Effect.gen(function* () {
          yield* notesArrived(task.taskId)
          const initial =
            (yield* queuedSteersOf(attempt.attemptId)).length > 0
              ? yield* coreCommit.commit(
                  [attempt.taskId],
                  takeQueuedSteers({
                    taskId: attempt.taskId,
                    attemptId: attempt.attemptId,
                  }),
                )
              : []
          const inputRefs = (yield* turnsTakenBy({
            database: sqlite,
            attemptId: attempt.attemptId,
            returning: false,
          })).map((taken) => taken.ref)
          const openingTurnId = initialTaskTurn(task)?.turnId
          const recovery =
            input.resumed === null &&
            restarted === undefined &&
            providerContinuations.get(task.taskId)?.pending !== true
              ? Option.getOrUndefined(
                  decodeRecovery(
                    valueFromAttemptInput(
                      planned.prepared.start.input,
                      "taskRecovery",
                    ),
                  ),
                )
              : undefined
          const rebuilt =
            fresh ||
            (input.resumed === null &&
              (session.harnessOpen() ||
                providerContinuations.get(task.taskId)?.pending === true))
              ? undefined
              : yield* Effect.gen(function* () {
                  const consumed = yield* consumedInputsOfAttempt(
                    attempt.attemptId,
                  )
                  const saysTheGoal =
                    input.resumed === null &&
                    restarted === undefined &&
                    consumed.length === 0 &&
                    openingTurnId !== undefined &&
                    task.declaration?.withoutGoal !== true &&
                    afterGoalPrompt(
                      stringFromAttemptInput(
                        planned.prepared.start.input,
                        "prompt",
                      ) ?? "",
                      task,
                    ) !== undefined
                  return yield* rebuildHarnessContext({
                    taskId: task.taskId,
                    attemptId: attempt.attemptId,
                    executorId: planned.plan.executorId,
                    computerId: coreComputer.computerId,
                    session: yield* heldHarnessSession({
                      taskId: task.taskId,
                      attemptId: attempt.attemptId,
                      executorId: planned.plan.executorId,
                      processorDir: place.workspace.processorDir,
                    }),
                    carried,
                    given: [
                      ...(yield* turnsThisTurnSays(
                        attempt.taskId,
                        input.resumed === null
                          ? withCarried(restarted?.carried ?? [], consumed)
                          : initial,
                      )),
                      ...(recovery?.given ?? []),
                      ...(saysTheGoal && openingTurnId !== undefined
                        ? [openingTurnId]
                        : []),
                    ],
                  })
                }).pipe(
                  Effect.provideService(JournalReader, contextJournalReader),
                  Effect.mapError(
                    coreLifecycleError(
                      "The Task's conversation could not be read for its new session.",
                    ),
                  ),
                )
          const rebuildContext = rebuilt?.rebuilt
          yield* recordAttemptSession({
            attemptId: attempt.attemptId,
            harnessSession:
              foundBeforeContext ??
              (rebuildContext === undefined ? "started" : "rebuilt"),
            placeSessionOpened,
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                "How this Attempt's sessions were found could not be recorded, so the latency report counts it without them.",
                { attemptId: attempt.attemptId, cause },
              ),
            ),
          )
          const said =
            program === undefined
              ? yield* harnessTurnText({
                  attempt,
                  placeId:
                    place.profile.place?.placeId ??
                    (isManagerComputerRunnerProfile(place.profile)
                      ? place.selection.placeId
                      : undefined),
                  computerId: place.defaultPlace?.computer ?? null,
                  session,
                  resumed: input.resumed,
                  start: planned.prepared.start,
                  task,
                  initial,
                  continuesThread:
                    session.harnessOpen() ||
                    rebuildContext?.missed !== undefined,
                  ...(recovery === undefined ? {} : { recovery }),
                  heldTurns: rebuilt?.heldTurns ?? [],
                  goalHeld:
                    rebuildContext?.missed !== undefined &&
                    openingTurnId !== undefined &&
                    rebuilt?.heldTurns.includes(openingTurnId) === true,
                })
              : { text: "", ifUntaken: undefined, ifHeld: undefined }
          const named =
            program === undefined
              ? yield* harnessMessageFiles(task, said.ifUntaken ?? said.text)
              : []
          const taskFolders =
            placeCannot(place.profile.place ?? null, ["task_folders"]) ===
            undefined
          const heldNow = (store: MessageFileStoreApi) =>
            Effect.filter(named, (file) => store.has(file))
          const held = !taskFolders
            ? []
            : Option.isNone(messageFileStore)
              ? named
              : yield* heldNow(messageFileStore.value).pipe(
                  Effect.flatMap((found) =>
                    found.length === named.length
                      ? Effect.succeed(found)
                      : fetchMissingMessageFiles(task.taskId).pipe(
                          Effect.provideService(
                            MessageFileStore,
                            messageFileStore.value,
                          ),
                          Effect.andThen(heldNow(messageFileStore.value)),
                        ),
                  ),
                )
          const following = yield* filesFollowingTurn(attempt, held)
          const shownFile = (file: (typeof held)[number]) => ({
            path: messageFilePath(file),
            mediaType: file.mediaType,
            name: file.name,
          })
          const files = held.map(shownFile)
          const namedIfHeld =
            said.ifHeld === undefined
              ? undefined
              : new Set(
                  (yield* harnessMessageFiles(task, said.ifHeld)).map((file) =>
                    messageFilePath(file),
                  ),
                )
          const notInFolder = named.filter((file) => !held.includes(file))
          return {
            text: messageFilesShown({
              text: said.text,
              notInFolder,
              taskFolders,
            }),
            inputRefs,
            textIfUntaken:
              said.ifUntaken === undefined
                ? undefined
                : messageFilesShown({
                    text: said.ifUntaken,
                    notInFolder,
                    taskFolders,
                  }),
            textIfHeld:
              said.ifHeld === undefined
                ? undefined
                : messageFilesShown({
                    text: said.ifHeld,
                    notInFolder,
                    taskFolders,
                  }),
            files,
            filesIfHeld:
              namedIfHeld === undefined
                ? undefined
                : held
                    .filter((file) => namedIfHeld.has(messageFilePath(file)))
                    .map(shownFile),
            following,
            rebuildContext,
          }
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
          Effect.provideService(ConversationReader, conversations),
          Effect.provideService(TaskQueryService, taskQueries),
          Effect.provideService(JournalReader, contextJournalReader),
          Effect.provide(schedulerConstructionContext),
          Effect.mapError(
            coreLifecycleError(
              "The turn's initial input could not be prepared.",
            ),
          ),
        )
        const approval =
          input.resumed === null
            ? heldApprovalFor({
                task,
                attempt,
                placeId: input.turn.instance.placeId,
              })
            : undefined
        const compactFirst =
          input.resumed === null
            ? yield* compactionOnReturnOf({
                task,
                attemptId: attempt.attemptId,
                now: yield* Clock.currentTimeMillis,
              }).pipe(
                Effect.provideService(
                  SpaceRuntimeContextMap,
                  unboundSpaceRuntimeContextMap,
                ),
                Effect.provideService(PluginArtifactHost, pluginArtifactHost),
                Effect.provideService(SpaceProjectionService, spaceProjection),
                Effect.provideService(SpaceRulesStore, rulesStore),
              )
            : undefined
        const result = yield* harnessTurns
          .run({
            task,
            session,
            approval,
            compactFirst,
            live: { attempt, grant: input.turn.grant },
            deadlineAt: planned.prepared.attemptGrant.deadlineAt,
            cancellationRef: planned.prepared.attemptGrant.cancellationRef,
            prepare: Effect.all([prepare, workerListed(input.turn)], {
              concurrency: "unbounded",
            }).pipe(Effect.map(([content]) => content)),
            unshown: steerTaken(
              attempt,
              coreCommit
                .commit([attempt.taskId], returnStartInputs(attempt.attemptId))
                .pipe(Effect.provideService(SqliteGatewayDatabase, sqlite)),
            ),
            replyHandedOn: (answered) =>
              steerTaken(
                attempt,
                coreCommit
                  .commit(
                    [attempt.taskId],
                    returnTurnsAReplyDidNotAnswer({
                      taskId: attempt.taskId,
                      attemptId: attempt.attemptId,
                      answered,
                    }),
                  )
                  .pipe(Effect.provideService(SqliteGatewayDatabase, sqlite)),
              ),
            program,
            resume: input.resumed !== null,
            opened: instanceOpened(input.turn, session.ranOn).pipe(
              Effect.andThen(
                coreComputer.phases.working({
                  taskId: task.taskId,
                  attemptId: attempt.attemptId,
                  personId: task.identity.personId,
                  spaceId: task.identity.spaceId,
                }),
              ),
            ),
          })
          .pipe(
            Effect.ensuring(
              place.workerLostDuring(attempt.attemptId).pipe(
                Effect.flatMap((lost) =>
                  Effect.sync(() => {
                    if (lost !== null) lostWorkers.set(attempt.attemptId, lost)
                  }),
                ),
              ),
            ),
          )
        return yield* admitAttemptProviderResult(result)
      }).pipe(
        Effect.provideService(ConversationReader, conversations),
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.provideService(TaskQueryService, taskQueries),
        (dispatched) =>
          withVmTimeBudget(
            input.turn.attempt,
            idleShutdownGate.withAttempt(dispatched),
          ),
        Effect.provideService(HostStopping, runtimeState.hostStopping),
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause) || diskIsFull(Cause.squash(cause)))
            return Effect.failCause(cause)
          const failure = runtimeBoundaryFailure({
            failure: Cause.squash(cause),
            summary: () =>
              `The harness turn failed: ${schedulerAttemptCompletionFailureFirstLine({ cause })}.`,
          })
          return failedBoundaryResult(
            input.turn.attempt,
            failure.summary,
            failure.failureClass,
          ).pipe(
            Effect.map((failed) =>
              failure.diagnostic === undefined
                ? failed
                : {
                    ...failed,
                    diagnostics: [
                      ...(failed.diagnostics ?? []),
                      failure.diagnostic,
                    ],
                  },
            ),
          )
        }),
      )
    const isWaitingAttempt = (
      prior: TaskAttemptRef,
      excludeAttemptId: string,
    ) =>
      prior.execution.attemptRef.attemptId !== excludeAttemptId &&
      prior.status === "waiting" &&
      prior.settlement?.lifecycle === "waiting"
    const closeEndedTriggerWaits = (input: {
      readonly task: TaskView
      readonly excludeAttemptId: string
      readonly at: string
    }) =>
      Effect.gen(function* () {
        const waited = input.task.attempts.filter(
          (prior) =>
            isWaitingAttempt(prior, input.excludeAttemptId) &&
            prior.settlement !== null &&
            waitsOnTriggers(prior.settlement),
        )
        if (waited.length === 0) return
        const heard = yield* recordedTriggerEvents(input.task).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        for (const ended of waited) {
          if (ended.settlement === null) continue
          yield* kernel.recordAttemptEnded({
            taskId: input.task.taskId,
            attemptId: ended.execution.attemptRef.attemptId,
            condition: null,
            settlement: waitEndedSettlement({
              waiting: ended.settlement,
              closing: triggerWaitClosing({
                endedAt: ended.settlement.recordedAt,
                heard,
              }),
              sequence: ended.sequence + 1,
              at: input.at,
            }),
            recordedAt: input.at,
          })
        }
      })
    const closeEndedWaits = (input: {
      readonly task: TaskView
      readonly excludeAttemptId: string
      readonly at: string
    }) =>
      Effect.gen(function* () {
        yield* closeEndedTriggerWaits(input)
        const waited = input.task.attempts.filter(
          (prior) =>
            isWaitingAttempt(prior, input.excludeAttemptId) &&
            prior.settlement !== null &&
            prior.settlement.continuation === null,
        )
        if (waited.length === 0) return
        const asked = new Map<string, Array<EndedWait>>()
        for (const dependency of input.task.dependsOn) {
          const upstream = yield* taskQueries.getTask(dependency.taskId)
          const wait = Option.isNone(upstream)
            ? undefined
            : endedWaitOf(upstream.value)
          if (wait === undefined) continue
          asked.set(wait.attemptId, [
            ...(asked.get(wait.attemptId) ?? []),
            wait,
          ])
        }
        for (const ended of waited) {
          const attemptId = ended.execution.attemptRef.attemptId
          const closing = endedWaitClosing(asked.get(attemptId) ?? [])
          if (closing === undefined || ended.settlement === null) continue
          yield* kernel.recordAttemptEnded({
            taskId: input.task.taskId,
            attemptId,
            condition: null,
            settlement: waitEndedSettlement({
              waiting: ended.settlement,
              closing,
              sequence: ended.sequence + 1,
              at: input.at,
            }),
            recordedAt: input.at,
          })
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "An Attempt that ended waiting for what it asked still reads waiting; its Task carries on.",
                {
                  taskId: input.task.taskId,
                  attemptId: input.excludeAttemptId,
                  cause: Cause.pretty(cause),
                },
              ),
        ),
      )
    const closeEndedWaitsForTaskId = (input: {
      readonly taskId: string
      readonly excludeAttemptId: string
      readonly at: string
    }) =>
      Effect.gen(function* () {
        const task = yield* taskQueries.getTask(input.taskId)
        if (Option.isNone(task)) return
        if (
          !task.value.attempts.some(
            (prior) =>
              isWaitingAttempt(prior, input.excludeAttemptId) &&
              prior.settlement !== null &&
              (waitsOnTriggers(prior.settlement) ||
                prior.settlement.continuation === null),
          )
        )
          return
        yield* closeEndedWaits({
          task: task.value,
          excludeAttemptId: input.excludeAttemptId,
          at: input.at,
        })
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "An Attempt that ended waiting for what it asked still reads waiting; its Task carries on.",
                {
                  taskId: input.taskId,
                  attemptId: input.excludeAttemptId,
                  cause: Cause.pretty(cause),
                },
              ),
        ),
        Effect.mapError(
          coreTaskError(
            "An Attempt that ended waiting for what it asked could not be closed.",
          ),
        ),
      )
    const runCoreTurn = (turn: ExecutorTurn, resumed: ResumedSession | null) =>
      Effect.gen(function* () {
        const attempt = turn.attempt
        const harness = harnessHandedIn(handedOff.get(attempt.attemptId))
        if (harness === undefined)
          return yield* new SchedulerLifecycleError({
            message: `Attempt ${attempt.attemptId} has no recorded input.`,
            module: "task.scheduler",
          })
        if (
          resumed !== null &&
          shellProgramOf(harness.planned.prepared.start.input) !== undefined
        )
          return yield* new ExecutionCoreCannotResume({
            message:
              "A command cut off by a restart is not picked up again, since it may have run in part.",
          })
        const claim = claimHere(attempt.taskId)
        if (
          (yield* runsElsewhere(attempt.taskId)) ||
          (claim !== undefined && claimHere(attempt.taskId) !== claim)
        ) {
          return {
            outcome: "cut-off",
            reason: "The Task's holder changed before its runner started.",
            resultRef: null,
            gather: Effect.succeed({ changed: false }),
            aggregate: () => Effect.void,
          } satisfies TurnResult
        }
        if (resumed === null)
          yield* closeEndedWaits({
            task: harness.planned.task,
            excludeAttemptId: attempt.attemptId,
            at: attempt.startedAt,
          })
        const wakes = yield* Queue.sliding<void>(1)
        steerWakes.set(attempt.attemptId, wakes)
        const steering = yield* steerRows(attempt, wakes).pipe(
          Effect.forkChild({ startImmediately: true }),
        )
        const dispatching = yield* dispatchHarnessTurn({
          turn,
          resumed,
          handed: harness,
        }).pipe(Effect.forkChild({ startImmediately: true }))
        liveTurns.set(attempt.attemptId, dispatching)
        turnTasks.set(attempt.attemptId, attempt.taskId)
        if (claim !== undefined) turnClaims.set(attempt.attemptId, claim)
        const deadlineAt = harness.planned.prepared.attemptGrant.deadlineAt
        let dispatchingSettled = false
        let stoppedForBudget: TaskBudgetFigure | undefined
        let raisedDuring: TaskBudgetFigure | undefined
        const grantFigures = harness.planned.prepared.budgetFigures
        const grantIssuedAt = Date.parse(
          harness.planned.prepared.attemptGrant.issuedAt,
        )
        const grantCeilings = harness.planned.prepared.attemptGrant.ceilings
        const outgrown = (now: ReadonlyArray<TaskBudgetFigure>) =>
          outgrownAttemptGrant({
            start: grantFigures,
            now,
            ceilings: grantCeilings,
            elapsedMs:
              clock.currentTimeMillisUnsafe() -
              grantIssuedAt +
              2 * TREE_SPENT_POLL_MS,
          })
        const joined = Fiber.join(dispatching).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              dispatchingSettled = true
            }),
          ),
          Effect.map(Option.some),
        )
        const treeSpent = budgetRead(taskBudgetFigures(attempt.taskId)).pipe(
          Effect.map((figures) => {
            const spent = spentFigureOf(figures)
            if (spent !== undefined) {
              stoppedForBudget = spent
              return true
            }
            raisedDuring = outgrown(figures)
            return raisedDuring !== undefined
          }),
          Effect.orElseSucceed(() => false),
          Effect.repeat({
            until: (stop) => stop,
            schedule: Schedule.spaced(Duration.millis(TREE_SPENT_POLL_MS)),
          }),
          Effect.as(Option.none()),
        )
        const finished = yield* Effect.raceFirst(
          deadlineAt === null
            ? joined
            : joined.pipe(
                Effect.timeoutOption(
                  Duration.millis(
                    Math.max(
                      0,
                      Date.parse(deadlineAt) - clock.currentTimeMillisUnsafe(),
                    ),
                  ),
                ),
                Effect.map(Option.flatten),
              ),
          treeSpent,
        ).pipe(
          Effect.onExit((exit) =>
            Effect.gen(function* () {
              if (!dispatchingSettled) {
                if (Exit.isSuccess(exit) && Option.isNone(exit.value)) {
                  yield* interruptActiveRunner({
                    attemptId: attempt.attemptId,
                    reason:
                      stoppedForBudget !== undefined
                        ? "The Task's budget is used up."
                        : raisedDuring !== undefined
                          ? "The Task's budget was raised past what this Attempt was given; a new Attempt carries on."
                          : "The Attempt ran past its deadline.",
                  }).pipe(Effect.ignore)
                }
                yield* Fiber.interrupt(dispatching)
              }
              if (steerWakes.get(attempt.attemptId) === wakes)
                steerWakes.delete(attempt.attemptId)
              yield* Fiber.interrupt(steering)
              yield* forgetRunnerWait(attempt.attemptId)
              if (liveTurns.get(attempt.attemptId) === dispatching) {
                liveTurns.delete(attempt.attemptId)
                turnTasks.delete(attempt.attemptId)
                turnClaims.delete(attempt.attemptId)
              }
            }),
          ),
        )
        const workerLoss = lostWorkers.get(attempt.attemptId)
        lostWorkers.delete(attempt.attemptId)
        const lost =
          workerLoss !== undefined
            ? `The worker this Attempt's session ran in was lost: ${workerLoss.reason}`
            : Option.isSome(finished) && lostItsHost(finished.value)
              ? "The harness process this Attempt's session ran in was lost."
              : null
        if (lost !== null) {
          const cutOff: TurnResult = {
            outcome: "cut-off",
            ...(workerLoss?.repeats === true ? { repeats: true } : {}),
            reason: lost,
            resultRef: null,
            gather: Effect.succeed({ changed: false }),
            aggregate: () => Effect.void,
          }
          return cutOff
        }
        if (
          resumed !== null &&
          Option.isSome(finished) &&
          refusedToResume(finished.value)
        )
          return yield* new ExecutionCoreCannotResume({
            message: finished.value.summary,
          })
        const now = yield* Clock.currentTimeMillis
        for (const [restartedTaskId, at] of mcpToolsRestarts)
          if (now - at > START_DEADLINE_MISSES_KEPT_MS)
            mcpToolsRestarts.delete(restartedTaskId)
        for (const [restartedTaskId, at] of sessionRestarts)
          if (now - at > START_DEADLINE_MISSES_KEPT_MS)
            sessionRestarts.delete(restartedTaskId)
        for (const [restartedTaskId, at] of sessionGoneRestarts)
          if (now - at > SESSION_GONE_RESTARTS_KEPT_MS)
            sessionGoneRestarts.delete(restartedTaskId)
        if (
          Option.isSome(finished) &&
          foundItsSessionGone(finished.value) &&
          !sessionGoneRestarts.has(attempt.taskId)
        ) {
          sessionGoneRestarts.set(attempt.taskId, now)
          yield* closeHarnessSession(attempt.taskId, {
            reason: "harness_session_gone",
            attemptId: attempt.attemptId,
          })
          const reason = finished.value.summary
          yield* Effect.logWarning(reason, {
            code: "harness_session_gone",
            taskId: attempt.taskId,
            attemptId: attempt.attemptId,
          })
          yield* noteStartedAgain(attempt, harness.planned.task)
          const startAgain: TurnResult = {
            outcome: "start-again",
            startAgainInMs: 0,
            keepsInstance: true,
            reason,
            resultRef: null,
            gather: Effect.succeed({ changed: false }),
            aggregate: () => Effect.void,
          }
          return startAgain
        }
        const sessionGivenUp = Option.isSome(finished)
          ? gaveUpItsSession(finished.value)
          : undefined
        if (sessionGivenUp !== undefined)
          yield* closeHarnessSession(attempt.taskId, {
            reason: "harness_session_given_up",
            attemptId: attempt.attemptId,
          })
        if (
          sessionGivenUp === "takes_again" &&
          !sessionRestarts.has(attempt.taskId)
        ) {
          sessionRestarts.set(attempt.taskId, now)
          const reason =
            "This Task's harness session could not take another request and could not be compacted, so its harness is closed and the turn starts again at once in a new session told the Task's conversation from Outer's record."
          yield* Effect.logWarning(reason, {
            code: "harness_session_given_up",
            taskId: attempt.taskId,
            attemptId: attempt.attemptId,
          })
          yield* noteStartedAgain(attempt, harness.planned.task)
          const startAgain: TurnResult = {
            outcome: "start-again",
            startAgainInMs: 0,
            keepsInstance: true,
            reason,
            resultRef: null,
            gather: Effect.succeed({ changed: false }),
            aggregate: () => Effect.void,
          }
          return startAgain
        }
        if (sessionGivenUp !== undefined)
          yield* Effect.logWarning(
            "This Task's harness session could not take another request and could not be compacted; the turn had already used tools, so it fails, and the Task's next turn opens a new session told its conversation from Outer's record.",
            {
              code: "harness_session_given_up",
              taskId: attempt.taskId,
              attemptId: attempt.attemptId,
              takenAgain: false,
            },
          )
        if (Option.isSome(finished) && !learnedItsMcpTools(finished.value))
          mcpToolsRestarts.delete(attempt.taskId)
        if (
          Option.isSome(finished) &&
          learnedItsMcpTools(finished.value) &&
          !mcpToolsRestarts.has(attempt.taskId)
        ) {
          mcpToolsRestarts.set(attempt.taskId, now)
          const reason =
            "This run learned the tools of an MCP server before its first model call, so it starts again at once on the same place with them."
          yield* Effect.logInfo(reason, {
            code: EXECUTOR_MCP_TOOLS_LEARNED,
            taskId: attempt.taskId,
            attemptId: attempt.attemptId,
          })
          yield* noteStartedAgain(attempt, harness.planned.task)
          yield* closeHarnessSession(attempt.taskId, {
            reason: "mcp_tools_learned",
            attemptId: attempt.attemptId,
          })
          if (Option.isSome(placeRuntime))
            yield* placeRuntime.value.close(attempt.taskId)
          const startAgain: TurnResult = {
            outcome: "start-again",
            startAgainInMs: 0,
            keepsInstance: true,
            reason,
            resultRef: null,
            gather: Effect.succeed({ changed: false }),
            aggregate: () => Effect.void,
          }
          return startAgain
        }
        const unreadable =
          Option.isSome(finished) && credentialWasUnreadable(finished.value)
            ? finished.value
            : undefined
        if (unreadable === undefined) credentialMisses.delete(attempt.taskId)
        const credentialRetry =
          unreadable === undefined
            ? undefined
            : nextCredentialRetry({
                misses: credentialMisses,
                taskId: attempt.taskId,
                now,
              })
        if (unreadable !== undefined && credentialRetry?.kind === "again") {
          const reason = credentialRetryReason({
            cause: credentialUnreadableCause(unreadable),
            retry: credentialRetry.retry,
            waitMs: credentialRetry.waitMs,
          })
          yield* Effect.logWarning(reason, {
            code: MODEL_CREDENTIAL_UNREADABLE,
            taskId: attempt.taskId,
            attemptId: attempt.attemptId,
            startAgainInMs: credentialRetry.waitMs,
          })
          yield* noteStartedAgain(attempt, harness.planned.task)
          const startAgain: TurnResult = {
            outcome: "start-again",
            startAgainInMs: credentialRetry.waitMs,
            keepsInstance: true,
            reason,
            resultRef: null,
            gather: Effect.succeed({ changed: false }),
            aggregate: () => Effect.void,
          }
          return startAgain
        }
        const settledAs =
          unreadable !== undefined && credentialRetry?.kind === "gave_up"
            ? Option.some({
                ...unreadable,
                summary: credentialGaveUpSummary({
                  cause: credentialUnreadableCause(unreadable),
                  tries: credentialRetry.tries,
                }),
              })
            : finished
        const misses = yield* startDeadlineMissesOf(attempt.taskId)
        const waitMs = START_DEADLINE_RETRY_MS[misses]
        const openSession = harnessSessionsOpen.get(attempt.taskId)
        const missedStart =
          Option.isSome(finished) && missedItsStartDeadline(finished.value)
        const stuckHostEnded =
          missedStart &&
          (yield* (
            openSession?.restartHarness(attempt.attemptId) ??
              Effect.succeed(false)
          ))
        const failedForRoom =
          Option.isSome(finished) &&
          executorOutcomeOf(finished.value) === "failed" &&
          diskIsFull(finished.value.summary)
        if ((missedStart || failedForRoom) && (yield* dataDiskIsNearlyFull))
          return yield* new ExecutionCorePlaceError({
            message:
              "This run's harness could not go on, and the disk that holds Outer's data is full.",
            cause: DISK_FULL_DETAIL,
          })
        if (
          waitMs !== undefined &&
          Option.isSome(finished) &&
          (stuckHostEnded ||
            (executorOutcomeOf(finished.value) === "could-not-start" &&
              openSession?.hostRestartedDuringTurn() === true))
        ) {
          startDeadlineMisses.set(attempt.taskId, {
            misses: misses + 1,
            at: yield* Clock.currentTimeMillis,
          })
          const startAgainInMs =
            waitMs + (yield* Random.nextIntBetween(0, waitMs / 5))
          const reason = `This run's harness did not start in time, so a new harness host starts it again (retry ${misses + 1} of ${START_DEADLINE_RETRY_MS.length}).`
          yield* Effect.logWarning(reason, {
            code: RUNNER_START_RETRIED,
            taskId: attempt.taskId,
            attemptId: attempt.attemptId,
            startAgainInMs,
          })
          yield* noteStartedAgain(attempt, harness.planned.task)
          const startAgain: TurnResult = {
            outcome: "start-again",
            startAgainInMs,
            reason,
            resultRef: null,
            gather: Effect.succeed({ changed: false }),
            aggregate: () => Effect.void,
          }
          return startAgain
        }
        startDeadlineMisses.delete(attempt.taskId)
        const failedHere =
          Option.isNone(settledAs) ||
          (settledAs.value.lifecycle === "terminal" &&
            settledAs.value.terminalOutcome === "failed")
        const refusedInTurn =
          openSession?.budgetRefusedInTurn() ??
          (Option.isSome(settledAs)
            ? budgetRefusalOfDiagnostics(settledAs.value.diagnostics ?? [])
            : undefined)
        const grantDeadlineAt = harness.planned.prepared.attemptGrant.deadlineAt
        const ranPastDeadline =
          stoppedForBudget === undefined &&
          raisedDuring === undefined &&
          (Option.isNone(finished) ||
            (grantDeadlineAt !== null &&
              clock.currentTimeMillisUnsafe() >= Date.parse(grantDeadlineAt)))
        const pausedOn =
          stoppedForBudget ??
          (failedHere && refusedInTurn?.cause?.kind === "task_tree"
            ? yield* budgetRead(taskBudgetFigures(attempt.taskId)).pipe(
                Effect.map(spentFigureOf),
                Effect.orElseSucceed(() => undefined),
              )
            : undefined)
        const summary = !failedHere
          ? undefined
          : pausedOn !== undefined
            ? taskBudgetPausedSummary(pausedOn)
            : raisedDuring !== undefined
              ? taskBudgetRaisedSummary(raisedDuring)
              : refusedInTurn === undefined && !ranPastDeadline
                ? undefined
                : taskLimitStopSummary({
                    refusal: refusedInTurn,
                    ranPastDeadline,
                    grantFigures,
                    grant: harness.planned.prepared.attemptGrant,
                  })
        if (summary !== undefined) {
          providerContinuations.delete(attempt.taskId)
          const ended = Option.isSome(settledAs)
            ? settledAs.value
            : yield* failedBoundaryResult(
                attempt,
                summary,
                classifySchedulerFailure({ kind: "budget_exhaustion" }),
              )
          const { failureClass: _failureClass, ...kept } = ended
          return yield* coreTurnResult(
            harnessSettlingOf(attempt, harness.planned),
            yield* admitAttemptProviderResult({
              ...kept,
              lifecycle: "waiting",
              terminalOutcome: null,
              continuation: null,
              summary,
              diagnostics: [
                ...(ended.diagnostics ?? []),
                { code: TASK_BUDGET_PAUSED, summary },
              ],
            }),
          )
        }
        const gaveUp =
          Option.isSome(settledAs) && harnessGaveUpTransiently(settledAs.value)
        const continued = gaveUp
          ? ((yield* providerContinuationOf(attempt.taskId))?.continued ?? 0)
          : 0
        const continueAfterMs = PROVIDER_CONTINUES_AFTER_MS[continued]
        if (gaveUp && continueAfterMs !== undefined) {
          const waitMs =
            continueAfterMs +
            (yield* Random.nextIntBetween(0, continueAfterMs / 5))
          const delivered = yield* consumedInputsOfAttempt(
            attempt.attemptId,
          ).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
          providerContinuations.set(attempt.taskId, {
            continued: continued + 1,
            at: yield* Clock.currentTimeMillis,
            waitMs,
            pending: true,
            delivered,
          })
          const reason = providerContinuationReason({
            continued: continued + 1,
            waitMs,
          })
          yield* Effect.logWarning(reason, {
            code: PROVIDER_TRANSIENT_CONTINUES,
            taskId: attempt.taskId,
            attemptId: attempt.attemptId,
            startAgainInMs: waitMs,
          })
          const startAgain: TurnResult = {
            outcome: "start-again",
            startAgainInMs: waitMs,
            keepsInstance: true,
            reason,
            resultRef: null,
            gather: Effect.succeed({ changed: false }),
            aggregate: () => Effect.void,
          }
          return startAgain
        }
        providerContinuations.delete(attempt.taskId)
        return yield* coreTurnResult(
          harnessSettlingOf(attempt, harness.planned),
          Option.isSome(settledAs)
            ? withStartRetries(settledAs.value, misses)
            : yield* failedBoundaryResult(
                attempt,
                `Attempt ${attempt.attemptId} ran past its deadline at ${deadlineAt}.`,
                classifySchedulerFailure({ kind: "budget_exhaustion" }),
              ),
        )
      }).pipe(Effect.provide(schedulerConstructionContext))
    const ownerPluginsLoaded = (personId: string) =>
      runtimeLifecycleReady.pipe(
        Effect.andThen(
          Context.get(schedulerConstructionContext, LoadedPlugins)
            .retryUnavailable,
        ),
        Effect.andThen(spaceRuntimeContextMap.clearUser(personId)),
      )
    const releasePlacedRun = (attempt: AttemptRow) =>
      attempt.placeId === UNPLACED_PLACE ||
      attempt.computerId !== coreComputer.computerId
        ? Effect.void
        : releaseSurfaceReservation(attempt.attemptId)
    const releaseSurfaceReservation = (attemptId: string) =>
      Effect.gen(function* () {
        if (
          Option.isNone(surfacePlacements) ||
          Option.isNone(surfaceSelection) ||
          surfaceSelection.value.release === undefined
        )
          return
        const reservation = yield* surfacePlacements.value.getReservation(
          `execution-surface-reservation:${attemptId}`,
        )
        if (reservation) yield* surfaceSelection.value.release(reservation)
      })
    const selectedOnFirstStart = (attempt: AttemptRow, planned: PlannedStart) =>
      coreCommit.commit(
        [attempt.taskId],
        Effect.gen(function* () {
          if (
            planned.definitionSelection === null ||
            !(yield* recordAttemptSelection({
              attemptId: attempt.attemptId,
              plan: planned.plan,
            }))
          )
            return
          yield* kernel.recordExecutionSelection({
            taskId: attempt.taskId,
            executionSelection: planned.definitionSelection,
          })
        }),
      )
    const recordPlannedView = (input: {
      readonly attempt: AttemptRow
      readonly planned: PlannedStart | UnplacedStart
      readonly place?: TaskPlaceChoice
      readonly ranOn?: PlaceRanOn | Pick<PlaceRanOn, "placeHost">
    }) =>
      Effect.gen(function* () {
        const started = startedViewOf(
          yield* startedOf(input.planned),
          input.attempt.startedAt,
        )
        const view =
          input.place === undefined
            ? started
            : { ...started, place: input.place, ...input.ranOn }
        yield* coreCommit.commit(
          [input.attempt.taskId],
          Effect.gen(function* () {
            const live =
              input.place === undefined
                ? yield* recordAttemptPlan({
                    attemptId: input.attempt.attemptId,
                    plan: input.planned.plan,
                  })
                : yield* attemptIsLive(input.attempt)
            if (!live) return
            if (input.planned.definitionSelection !== null)
              yield* kernel.recordExecutionSelection({
                taskId: input.attempt.taskId,
                executionSelection: input.planned.definitionSelection,
              })
            yield* kernel.recordAttempt(view)
            yield* recordTaskRead({
              taskId: input.attempt.taskId,
              spaceIds: input.planned.readSpaces,
            }).pipe(Effect.provide(readRestrictionContext))
          }),
        )
      }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
    const definitionStartOf = (
      attempt: Pick<AttemptRow, "taskId" | "attemptId">,
      idempotencyKey?: string,
      read?: { readonly task: TaskView; readonly recorded: TaskAttemptRef },
    ) =>
      Effect.gen(function* () {
        const task = read?.task ?? (yield* currentTask(attempt.taskId))
        const recorded = read?.recorded ?? (yield* recordedAttemptOf(attempt))
        const { consumed, readBefore } = yield* startInputsOf(attempt).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        const turn = consumed.find((entry) => entry.kind === "turn")
        const opening = initialTaskTurn(task)
        const openingEntry =
          opening !== undefined &&
          consumed.some(
            (entry) => entry.kind === "turn" && entry.ref === opening.turnId,
          )
            ? yield* conversations.turn({
                taskId: task.taskId,
                turnId: opening.turnId,
              })
            : undefined
        const text = yield* releasedStartText({
          database: sqlite,
          task,
          inputs: consumed,
          readBefore,
          readers: yield* policyReaders(task),
          sentMarks: (results) => resultMarksOf({ task, results }),
          attachedOf: (turnIds) =>
            conversations.turns({ taskId: task.taskId, turnIds }).pipe(
              Effect.map(
                (items) =>
                  new Map(
                    [...items].map(
                      ([turnId, item]) => [turnId, item.attached] as const,
                    ),
                  ),
              ),
              Effect.orElseSucceed(
                () => new Map<string, ReadonlyArray<TurnAttachedFile>>(),
              ),
            ),
          eventsHeard: (refs) =>
            triggerEventsHeard(task, refs).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
              Effect.provideService(TaskQueryService, taskQueries),
            ),
        })
        const fields: Types.Mutable<GatewayRecord> = { ...text.fields }
        if (turn !== undefined) fields["turnId"] = turn.ref
        if (openingEntry !== undefined && opening !== undefined)
          fields["turnContext"] = {
            turnRef: journalEntryEvidenceRef({
              taskId: task.taskId,
              entryId: openingEntry.entry.entryId,
            }),
            citedEvidenceRefs: opening.evidenceRefs.filter(
              (ref) =>
                !task.initiatingEvidenceRefs.some(
                  (origin) => origin.evidenceId === ref.evidenceId,
                ),
            ),
          }
        const start = preserveAttemptEnvelope({
          start: yield* taskPromptStartInput({
            task,
            prompt: text.prompt,
            idempotencyKey: recorded.execution.idempotencyKey,
            fields,
            evidenceRefs: recorded.execution.inputEvidenceRefs,
          }),
          previous: recorded,
        })
        return idempotencyKey === undefined
          ? start
          : { ...start, idempotencyKey }
      })
    const planKeptForRoomSince = new Map<string, number>()
    const keepPlanWhileRoomFrees = (attemptId: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          for (const [kept, since] of planKeptForRoomSince)
            if (now - since > ROOM_WAIT_PLAN_KEPT_MS)
              planKeptForRoomSince.delete(kept)
          if (!planKeptForRoomSince.has(attemptId))
            planKeptForRoomSince.set(attemptId, now)
        }),
      )
    const planStillKept = (attemptId: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          const since = planKeptForRoomSince.get(attemptId)
          if (since === undefined || now - since <= ROOM_WAIT_PLAN_KEPT_MS)
            return true
          planKeptForRoomSince.delete(attemptId)
          handedOff.delete(attemptId)
          return false
        }),
      )
    const plannedFor = (
      attempt: AttemptRow,
      grant: GrantRow,
      warmOn: KeptInstance | null,
    ) =>
      Effect.gen(function* () {
        const handed = handedOff.get(attempt.attemptId)
        if (handed !== undefined && (yield* planStillKept(attempt.attemptId)))
          return handed
        const recorded = yield* recordedAttemptOf(attempt)
        if (attempt.startedAt < computerStartedAt)
          yield* ownerPluginsLoaded(
            recorded.execution.attemptGrant.taskResourceRoot.owner.personId,
          )
        const task = yield* currentTask(attempt.taskId)
        const start = yield* definitionStartOf(attempt, undefined, {
          task,
          recorded,
        })
        yield* releasePlacedRun(attempt)
        const planned = yield* behindBackgroundUnless(
          aPersonWaitsOn(task, start),
          planStartFor(
            start,
            attempt.attemptId,
            recorded.execution.attemptGrant.grantId,
            task,
            warmOn,
          ),
        )
        if (!("unplaced" in planned) && planned.definitionSelection !== null)
          yield* selectedOnFirstStart(attempt, planned)
        const released = recorded.display.groupId === RELEASED_DISPLAY_GROUP
        const viewOwed = released && warmOn !== null && !("unplaced" in planned)
        if (released && !viewOwed)
          yield* recordPlannedView({ attempt, planned })
        else if (!released && grant.modelRoute === null)
          yield* coreCommit.commit(
            [attempt.taskId],
            recordAttemptPlan({
              attemptId: attempt.attemptId,
              plan: planned.plan,
            }),
          )
        const handedIn: HandedIn = { start, planned, viewOwed }
        handedOff.set(attempt.attemptId, handedIn)
        return handedIn
      }).pipe(Effect.provide(schedulerConstructionContext))
    const instanceDigestOf = (planned: PlannedStart) =>
      sha256Hex([
        canonicalJson({
          executorId: planned.plan.executorId,
          modelId: planned.plan.modelId,
          effort: planned.plan.effort,
          speed: planned.plan.speed,
          promptRef: planned.plan.promptRef,
          ...(planned.prepared.placeSections.length === 0
            ? {}
            : {
                placeSections: planned.prepared.placeSections.map((section) => [
                  section.contribution.contributionId,
                  section.contribution.version,
                  section.hasMatchingPlaceInSpace,
                ]),
              }),
          taskInstructions: planned.task.instructions ?? null,
          tools: planned.plan.grant.tools,
          folders: planned.plan.grant.folders,
          modelRoute: planned.plan.grant.modelRoute,
          rules: planned.prepared.rules,
          plugins: [...planned.prepared.runtimeContext.pluginRuntimeSources]
            .sort((left, right) =>
              compareCanonicalText(left.pluginId, right.pluginId),
            )
            .map((source) => [
              source.pluginId,
              source.pluginKey ?? null,
              source.artifactFingerprint ?? null,
              source.serviceSettings,
              source.userSettings,
            ]),
        }),
      ]).pipe(
        Effect.map((hex) => `sha256:${hex}`),
        Effect.provideService(Crypto.Crypto, effectCrypto),
        Effect.orDie,
      )
    const runtimeSourceRevisions = yield* Effect.serviceOption(
      ActiveGatewayPluginRuntimeSourcesRevisionService,
    )
    const kept = makeWeighedCache<string, KeptInstance>({
      entries: KEPT_INSTANCES,
      bytes: Number.POSITIVE_INFINITY,
      weigh: () => 0,
    })
    const folderMovedFor = new Set<string>()
    const lateEntriesFor = new Set<string>()
    const openingAhead = new Map<string, Deferred.Deferred<void>>()
    const aheadAgain = new Set<string>()
    const currentPlaceOf = (taskId: string) =>
      Option.isNone(placeRuntime)
        ? Effect.succeed(null)
        : placeRuntime.value.current(taskId)
    const dropIfPlaceGone = (taskId: string) =>
      Effect.gen(function* () {
        if (yield* runtimeState.hostStopping.stopping) return
        if ((yield* currentPlaceOf(taskId)) !== null) return
        yield* dropIdleInstance(`task-place:${taskId}`)
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A Task's place closed but its idle instance row could not be dropped; the next computer start drops it.",
                { taskId, cause: Cause.pretty(cause) },
              ),
        ),
      )
    const holdsOnlyTheSpaceFolder = (planned: PlannedStart) =>
      Effect.gen(function* () {
        const held = planned.plan.grant.folders.map((folder) => folder.folderId)
        if (Option.isNone(spaceFolders)) return held.length === 0
        const folder = yield* spaceFolders.value.spaceFolder(
          Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
            planned.task.spaceRef.spaceId,
          ),
        )
        return folder === null
          ? held.length === 0
          : held.length === 1 && held[0] === folder.folderId
      }).pipe(Effect.orElseSucceed(() => false))
    const openAheadIn = (taskId: string, handle: TaskPlaceHandle) =>
      Effect.gen(function* () {
        const task = yield* currentTask(taskId)
        if (taskHasLiveAttempt(task)) return
        yield* carryTakenUp(taskId)
        const start = yield* taskPromptStartInput({
          task,
          prompt: "",
          idempotencyKey: `session-ahead:${taskId}`,
        })
        const unstarted = yield* coreAttemptIdOf(start)
        const planned = yield* planStartFor(
          start,
          unstarted,
          `invocation-resource-grant:${yield* effectCrypto.randomUUIDv4}`,
        )
        if ("unplaced" in planned) return
        const place = yield* handle.ready
        const digest = yield* instanceDigestOf(planned)
        const session = yield* harnessSessionFor({
          taskId,
          planned,
          task: planned.task,
          place,
          closed: handle.closed,
          digest,
        })
        if (
          session.harnessOpen() ||
          taskHasLiveAttempt(yield* currentTask(taskId))
        )
          return
        yield* session.openAhead(
          task.attempts.length === 0
            ? {}
            : yield* rebuildHarnessContextAhead({
                taskId,
                attemptId: unstarted,
                executorId: planned.plan.executorId,
                computerId: coreComputer.computerId,
                session: yield* heldHarnessSession({
                  taskId,
                  attemptId: unstarted,
                  executorId: planned.plan.executorId,
                  processorDir: place.workspace.processorDir,
                }),
              }).pipe(
                Effect.tap(({ carry }) =>
                  Effect.sync(() => carryContext(taskId, carry)),
                ),
                Effect.map(({ rebuilt }) => ({ rebuildContext: rebuilt })),
                Effect.provideService(ConversationReader, conversations),
                Effect.provideService(JournalReader, contextJournalReader),
                Effect.orElseSucceed(() => undefined),
              ),
          {
            by: "warm",
            attempts: task.attempts.length,
            foldersOfItsOwn:
              task.attempts.length > 1 &&
              !(yield* holdsOnlyTheSpaceFolder(planned)),
          },
        )
        sessionsOpenedAhead.add(session)
        const processes = yield* workerProcessesOf(taskId, [])
        kept.set(taskId, {
          digest,
          placeId: place.selection.placeId,
          workspaceComputerId:
            place.defaultPlace?.computer ?? coreComputer.computerId,
          planKey: planned.key,
          processes,
          since:
            kept.get(taskId)?.since ??
            new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
        folderMovedFor.delete(taskId)
        yield* holdInstance({
          instance: {
            instanceId: `task-place:${taskId}`,
            harness: planned.plan.executorId,
            placeId: place.selection.placeId,
            configurationDigest: digest,
            keptForTaskId: taskId,
            pool: null,
            processes,
            reused: false,
          },
          attemptId: unstarted,
          at: nowIso(yield* Clock.currentTimeMillis),
        })
        yield* dropIfPlaceGone(taskId)
      }).pipe(
        Effect.withSpan("task.invocation.session.ahead", {
          attributes: { taskId },
        }),
      )
    const keptContextAhead = (taskId: string) =>
      Effect.gen(function* () {
        const found = yield* taskQueries.getTask(taskId)
        if (Option.isNone(found)) return
        const task = found.value
        const owner = yield* taskQueries.getTaskOwnerBinding(taskId)
        if (owner === null) return
        const context = yield* spacePlans.contextFor({
          taskId,
          spaceId: task.spaceRef.spaceId,
          identity: task.identity,
          ownerPrincipal: owner.ownerPrincipal,
          rules: task.rules,
          standing: task.standing === true,
        })
        yield* spaceRuntimeContextRevision(context)
      }).pipe(
        withPlanningContext,
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logDebug(
                "A kept Task's Space context was not built ahead after the plugins changed; its next turn builds it.",
                { taskId, cause: Cause.pretty(cause) },
              ),
        ),
      )
    const keptContextsAhead = Effect.suspend(() =>
      Effect.forEach(kept.keys(), keptContextAhead, { discard: true }),
    ).pipe(
      Effect.withSpan("task.invocation.kept_contexts_ahead", {
        attributes: { kept: kept.size() },
      }),
    )
    const openAheadFrom = (taskId: string, handle: TaskPlaceHandle) =>
      Effect.gen(function* () {
        let on = handle
        for (;;) {
          const tries = (aheadTries.get(taskId) ?? 0) + 1
          aheadTries.set(taskId, tries)
          const exit = yield* Effect.exit(openAheadIn(taskId, on))
          if (Exit.isSuccess(exit)) {
            aheadTries.delete(taskId)
            return true
          }
          if (Cause.hasInterruptsOnly(exit.cause))
            return yield* Effect.failCause(exit.cause)
          const next = yield* currentPlaceOf(taskId)
          const replaced =
            next !== null && next.selection.identity !== on.selection.identity
          const again = tries < SESSION_AHEAD_TRIES
          const letGo = next === null
          yield* (
            letGo || (again && replaced) ? Effect.logInfo : Effect.logWarning
          )(
            letGo
              ? "A conversation's session was not opened ahead of its first turn because its place was let go meanwhile; the place prepared for it next, or that turn, opens it."
              : !again
                ? `A Task's session could not be opened ahead of its next turn in ${tries} tries, so this computer stopped trying; that turn opens it.`
                : replaced
                  ? "A conversation's session could not be opened ahead of its first turn because its place was prepared again meanwhile; it opens on the new place."
                  : "A conversation's session could not be opened ahead of its first turn; this computer tries again shortly.",
            {
              code:
                letGo || again
                  ? "session_not_opened_ahead"
                  : "session_ahead_stopped",
              taskId,
              tries,
              replaced,
              letGo,
              cause: Cause.pretty(exit.cause),
            },
          )
          if (letGo) return true
          if (!again || !replaced) return !again
          const ready = yield* Effect.exit(next.ready)
          if (Exit.isFailure(ready)) return false
          on = next
        }
      })
    const openSessionAhead = (taskId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const handle = yield* currentPlaceOf(taskId)
        if (
          handle === null ||
          (yield* handle.state) !== "ready" ||
          harnessSessionsOpen.has(taskId)
        )
          return
        if (openingAhead.has(taskId)) {
          aheadAgain.add(taskId)
          return
        }
        if ((aheadTries.get(taskId) ?? 0) >= SESSION_AHEAD_TRIES) return
        const opening = yield* Deferred.make<void>()
        openingAhead.set(taskId, opening)
        const settled = yield* openAheadFrom(taskId, handle).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              openingAhead.delete(taskId)
              return Deferred.succeed(opening, undefined)
            }),
          ),
        )
        const again = aheadAgain.delete(taskId)
        if (settled && !again) return
        yield* (settled ? Effect.void : Effect.sleep(SESSION_AHEAD_RETRY)).pipe(
          Effect.andThen(currentPlaceOf(taskId)),
          Effect.flatMap((next) =>
            next === null
              ? Effect.void
              : next.ready.pipe(
                  Effect.andThen(openSessionAhead(taskId)),
                  Effect.ignore,
                ),
          ),
          Effect.forkIn(serviceScope),
        )
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.provideService(ContentObjects, contentObjects),
        Effect.provide(schedulerConstructionContext),
        Effect.provideService(Crypto.Crypto, effectCrypto),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A conversation's session could not be opened ahead of its first turn; that turn opens it.",
                {
                  code: "session_not_opened_ahead",
                  taskId,
                  cause: Cause.pretty(cause),
                },
              ),
        ),
      )
    if (Option.isSome(placePreparation))
      yield* placePreparation.value.sessionsOpenAheadBy(openSessionAhead)
    const ranIn = new Map<
      string,
      {
        readonly attempt: AttemptRow
        readonly place: TaskPlaceChoice
        readonly workspaceComputerId: string
        readonly planned: PlannedStart | null
      }
    >()
    const shownWaitOf = (attempt: Pick<AttemptRow, "taskId" | "attemptId">) =>
      taskRecords
        .getTask(attempt.taskId)
        .pipe(
          Effect.map(
            (task) =>
              Option.getOrUndefined(task)?.attempts.find(
                (candidate) => candidate.attemptId === attempt.attemptId,
              )?.waiting,
          ),
        )
    const clearShownWaiting = (
      attempt: Pick<AttemptRow, "taskId" | "attemptId">,
    ) =>
      Effect.gen(function* () {
        const recorded = yield* recordedAttemptOf(attempt)
        if (recorded.waiting === undefined) return
        const { waiting: _waiting, ...shown } = recorded
        yield* kernel.recordAttempt(shown)
      })
    const recordHarnessPlacement = (input: {
      readonly attempt: AttemptRow
      readonly placeId: string
      readonly computerId: string
      readonly workspaceComputerId: string
      readonly shownWaiting: boolean
      readonly owedView: PlannedStart | null
    }) =>
      Effect.gen(function* () {
        if (input.shownWaiting) {
          const { waiting: _waiting, ...shown } = yield* recordedAttemptOf(
            input.attempt,
          )
          yield* kernel.recordAttempt(shown)
        }
        ranIn.set(input.attempt.attemptId, {
          attempt: input.attempt,
          workspaceComputerId: input.workspaceComputerId,
          place: {
            placeId: input.placeId,
            host: { computerId: input.computerId },
            source: "chosen",
          },
          planned: input.owedView,
        })
      })
    const ranInShowing = new Map<string, Deferred.Deferred<void>>()
    const recordRanIn = (
      attemptId: string,
      ranOn?: PlaceRanOn | Pick<PlaceRanOn, "placeHost">,
    ) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.suspend(() => {
          const placement = ranIn.get(attemptId)
          if (placement === undefined) {
            const showing = ranInShowing.get(attemptId)
            return showing === undefined
              ? Effect.void
              : restore(Deferred.await(showing))
          }
          ranIn.delete(attemptId)
          const shown = Deferred.makeUnsafe<void>()
          ranInShowing.set(attemptId, shown)
          return restore(
            Effect.gen(function* () {
              if (placement.planned !== null)
                yield* recordPlannedView({
                  attempt: placement.attempt,
                  planned: placement.planned,
                  place: placement.place,
                  ...(ranOn === undefined ? {} : { ranOn }),
                })
              else {
                const { placeHost: _was, ...recorded } =
                  yield* recordedAttemptOf(placement.attempt)
                yield* kernel.recordAttempt({
                  ...recorded,
                  place: placement.place,
                  ...ranOn,
                })
              }
            }),
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "The place that runs this Attempt could not be shown on its Task.",
                { attemptId, cause: Cause.pretty(cause) },
              ),
            ),
            Effect.ensuring(
              Effect.suspend(() => {
                ranInShowing.delete(attemptId)
                return Deferred.succeed(shown, undefined)
              }),
            ),
          )
        }),
      )
    const recordRefusedPlaces = (
      attempt: AttemptRow,
      refused: Placement["refused"],
      then: typeof NEXT_PLACE_IS_DEFAULT | typeof NO_PLACE_LEFT,
    ) =>
      Effect.gen(function* () {
        const shown = Option.getOrUndefined(
          yield* taskQueries.getTask(attempt.taskId),
        )?.attempts.find(
          (candidate) => candidate.attemptId === attempt.attemptId,
        )
        if (shown === undefined) return
        const { place: _refused, ...unplaced } = shown
        yield* kernel.recordAttempt({
          ...unplaced,
          refusedPlaces: refused.map((each) => ({
            placeId: each.placeId,
            reason: `${each.reason} ${then}`,
          })),
        })
      })
    const harnessNameOf = (harness: string) =>
      Context.get(
        schedulerConstructionContext,
        ProductDistributionService,
      ).plugins.find((plugin) => plugin.pluginJson.id === harness)?.pluginJson
        .displayName ?? harness
    const waitingStatement = (input: {
      readonly reason: WaitingReason
      readonly hosts: ReadonlyArray<WaitedHost>
      readonly missing?: MissingForStart
      readonly unplacedPlugins?: ReadonlyArray<string>
      readonly statement?: string
    }) =>
      input.reason === "owner"
        ? Effect.succeed(
            input.statement ??
              "Waiting for a place that runs your work: attach a computer of your own to this Space, or ask a place's owner to let people in this Space run work there.",
          )
        : input.reason === "model"
          ? Effect.succeed(
              input.unplacedPlugins !== undefined
                ? `Waiting for ${input.unplacedPlugins.map(harnessNameOf).join(", ")}: this computer has not placed the copy its Space turns on yet, and this runs once it has.`
                : modelWaitStatement(input.missing),
            )
          : input.reason === "space"
            ? Effect.succeed(
                input.statement ??
                  "Waiting for its Space: it is archived, and this runs once the Space is mounted again.",
              )
            : input.statement !== undefined
              ? Effect.succeed(input.statement)
              : describeHostWait({
                  hosts: input.hosts,
                  localComputerId: coreComputer.computerId,
                  places: placeAuthority,
                })
    const modelWaitStatement = (missing: MissingForStart | undefined) => {
      switch (missing?.kind) {
        case "sign_in":
          return `Waiting for a sign-in to ${harnessNameOf(missing.providerId)}: this computer has no ${harnessNameOf(missing.providerId)} account this Task may use for ${missing.model}, and it runs once one is added.`
        case "harness":
          return `Waiting for ${harnessNameOf(missing.harness)}: it is turned off for this Space, and this runs once it is on again.`
        case "installing":
          return `Waiting for ${harnessNameOf(missing.harness)}: this computer is installing its new version, and this runs once it is installed.`
        case "unread":
          return `Waiting for ${harnessNameOf(missing.harness)}: this computer could not read its models, and this runs once it can.`
        default:
          return "Waiting for a model: connect one this Task may use and it runs."
      }
    }
    const showWaiting = (input: {
      readonly attempt: Pick<AttemptRow, "taskId" | "attemptId">
      readonly reason: WaitingReason
      readonly hosts: ReadonlyArray<WaitedHost>
      readonly missing?: MissingForStart
      readonly unplacedPlugins?: ReadonlyArray<string>
      readonly statement?: string
    }) =>
      Effect.gen(function* () {
        const current = yield* taskQueries.getTask(input.attempt.taskId)
        const shown = Option.getOrUndefined(current)?.attempts.find(
          (candidate) => candidate.attemptId === input.attempt.attemptId,
        )
        if (shown !== undefined)
          yield* kernel.recordAttempt({
            ...shown,
            waiting: {
              reason: input.reason,
              statement: yield* waitingStatement(input),
            },
          })
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The Task does not show why its Attempt waits for a place to run.",
            { attemptId: input.attempt.attemptId, cause: Cause.pretty(cause) },
          ),
        ),
      )
    const waitingFor = (input: {
      readonly attempt: AttemptRow
      readonly task: TaskView
      readonly reason: WaitingReason
      readonly hosts: ReadonlyArray<WaitedHost>
      readonly missing?: MissingForStart
      readonly statement?: string
    }) =>
      Effect.gen(function* () {
        if (
          input.reason === "room" &&
          input.hosts.length > 0 &&
          input.hosts.every(
            (host) =>
              host.state === "full" &&
              host.computerId === coreComputer.computerId,
          )
        )
          yield* keepPlanWhileRoomFrees(input.attempt.attemptId)
        else handedOff.delete(input.attempt.attemptId)
        const reviewed = yield* reviewedRequestOf(input.task).pipe(
          Effect.provideService(TaskQueryService, taskQueries),
        )
        if (Option.isSome(reviewed) && Option.isSome(requestTask)) {
          yield* requestTask.value.passOn({
            requestTaskId: reviewed.value.taskId,
            passedOn: {
              reviewerTaskId: input.attempt.taskId,
              code: "reviewer_unavailable",
              reason:
                "The request's reviewer has no place to run now, so the request came straight to you.",
            },
          })
          return yield* new PlacementRefused({
            refusal: {
              reason: "nothing_can_run",
              placeId: null,
              message:
                "The request's reviewer has no place to run now, so its person answers it.",
            },
          })
        }
        yield* showWaiting(input)
        const waiting: Acquired = { kind: "waiting", reason: input.reason }
        return waiting
      })
    const acquireInstance = (
      attempt: AttemptRow,
      grant: GrantRow,
      placement: Placement,
    ) =>
      Effect.gen(function* () {
        let succeeded = false
        const acquiring = yield* Effect.gen(function* () {
          const harness = attempt.executorId
          if (harness === null)
            return yield* new ExecutionCorePlaceError({
              message: `Attempt ${attempt.attemptId} was not accepted on this computer, so it has no harness here.`,
            })
          const placingSince = yield* Clock.currentTimeMillis
          const waited =
            placement.fromCommit || placement.pinned !== null
              ? undefined
              : yield* shownWaitOf(attempt)
          const openingSession = openingAhead.get(attempt.taskId)
          if (openingSession !== undefined)
            yield* Deferred.await(openingSession)
          if (
            attempt.resumedAt !== null &&
            (yield* placeRecovery.loseCopiedInAttempt(attempt))
          )
            return yield* new ExecutionCorePlaceError({
              message:
                "The copied-in place was lost when its host stopped. Its unmerged edits cannot be resumed; the next Attempt starts from the merged head.",
            })
          waitsForARelease.add(attempt.taskId)
          const recovering = yield* placeRepository.listRecoverable(
            attempt.taskId,
          )
          if (
            recovering.some(
              (record) =>
                record.state === "releasing" ||
                record.state === "recovery_pending",
            )
          ) {
            const waiting: Acquired = { kind: "waiting", reason: "host" }
            return waiting
          }
          waitsForARelease.delete(attempt.taskId)
          if (attempt.computerId !== coreComputer.computerId) {
            handedOff.delete(attempt.attemptId)
            const elsewhere: Acquired = {
              kind: "elsewhere",
              computerId: attempt.computerId,
            }
            return elsewhere
          }
          if (placement.refused.length > 0) {
            const current = yield* readAttempt(attempt.attemptId)
            if (Option.isSome(current)) yield* releasePlacedRun(current.value)
            yield* releaseSurfaceReservation(attempt.attemptId)
            yield* recordRefusedPlaces(
              attempt,
              placement.refused,
              NEXT_PLACE_IS_DEFAULT,
            )
          }
          if (yield* stillWithoutRoom(attempt.attemptId)) {
            const waiting: Acquired = { kind: "waiting", reason: "room" }
            return waiting
          }
          const keptInstance = kept.get(attempt.taskId)
          const handedIn = yield* plannedFor(
            attempt,
            grant,
            placement.fromCommit &&
              keptInstance !== undefined &&
              placement.refused.length === 0 &&
              placement.pinned === null
              ? keptInstance
              : null,
          ).pipe(
            Effect.map(
              (found): HandedIn | { readonly waiting: WaitingReason } => found,
            ),
            Effect.catchIf(
              (failure) => Option.isSome(taskHeldInArchivedSpace(failure)),
              () =>
                showWaiting({ attempt, reason: "space", hosts: [] }).pipe(
                  Effect.as({ waiting: "space" as const }),
                ),
            ),
            Effect.catchIf(
              (failure): failure is TaskPluginCopyUnavailable =>
                failure instanceof TaskPluginCopyUnavailable,
              (failure) =>
                showWaiting({
                  attempt,
                  reason: "model",
                  hosts: [],
                  unplacedPlugins: failure.pluginIds,
                }).pipe(Effect.as({ waiting: "model" as const })),
            ),
            Effect.catchIf(
              (failure): failure is TaskWaitsForFolder =>
                failure instanceof TaskWaitsForFolder,
              (failure) =>
                showWaiting({
                  attempt,
                  reason: "space",
                  hosts: [],
                  statement: failure.statement,
                }).pipe(Effect.as({ waiting: "space" as const })),
            ),
          )
          if ("waiting" in handedIn) {
            const waiting: Acquired = {
              kind: "waiting",
              reason: handedIn.waiting,
            }
            return waiting
          }
          const { start, planned, viewOwed } = handedIn
          if ("unplaced" in planned)
            return yield* waitingFor({
              attempt,
              task: planned.task,
              reason: "model",
              hosts: [],
              missing: planned.unplaced.missing,
            })
          const placed = yield* placeAttempt({
            start,
            planned,
            attemptId: attempt.attemptId,
            refused: placement.refused.map((each) => each.placeId),
            pinned:
              placement.pinned === null
                ? null
                : {
                    placeId: placement.pinned,
                    host: { computerId: attempt.computerId },
                    source: "chosen",
                  },
            kept: keptInstance,
            waitingShownFor: placement.fromCommit ? null : attempt,
            digestOf: () => instanceDigestOf(planned),
          }).pipe(
            Effect.tapError((cause) =>
              cause instanceof PlacementRefused && placement.refused.length > 0
                ? recordRefusedPlaces(
                    attempt,
                    placement.refused,
                    NO_PLACE_LEFT,
                  ).pipe(Effect.ignore)
                : Effect.void,
            ),
          )
          const deferred = viewOwed && placed.kind === "placed" && placed.reused
          if (viewOwed && !deferred) {
            yield* recordPlannedView({ attempt, planned })
            handedOff.set(attempt.attemptId, {
              ...handedIn,
              viewOwed: false,
            })
          }
          if (placed.kind === "refused") {
            const refused: Acquired = placed
            return refused
          }
          if (placed.kind === "waiting") {
            const waited = {
              attempt,
              task: planned.task,
              reason: placed.reason,
              hosts: placed.hosts,
              ...("statement" in placed ? { statement: placed.statement } : {}),
            }
            return yield* waitingFor(waited)
          }
          if (placed.passedOver.length > 0)
            yield* recordRefusedPlaces(
              attempt,
              [...placement.refused, ...placed.passedOver],
              NEXT_PLACE_IS_DEFAULT,
            )
          if (waited !== undefined && waited.reason !== "summary")
            yield* recordAttemptWaited({
              attemptId: attempt.attemptId,
              waitedFor: waited.reason,
              waitedUntil: new Date(placingSince).toISOString(),
            })
          yield* recordHarnessPlacement({
            attempt,
            placeId: placed.placeId,
            computerId: placed.computerId,
            workspaceComputerId: placed.workspaceComputerId,
            shownWaiting: !placement.fromCommit,
            owedView: deferred ? planned : null,
          })
          const processes = yield* workerProcessesOf(
            attempt.taskId,
            placed.reused ? (keptInstance?.processes ?? []) : [],
          )
          const stillLive = yield* readAttempt(attempt.attemptId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.orElseSucceed(() => Option.none<AttemptRow>()),
          )
          if (Option.isSome(stillLive) && stillLive.value.outcome !== null) {
            return yield* Effect.interrupt
          }
          kept.set(attempt.taskId, {
            digest: placed.digest,
            placeId: placed.placeId,
            workspaceComputerId: placed.workspaceComputerId,
            planKey: planned.key,
            processes,
            since:
              placed.reused && keptInstance !== undefined
                ? keptInstance.since
                : new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
          const acquired: Acquired = {
            kind: "instance",
            instance: {
              instanceId: `task-place:${attempt.taskId}`,
              harness,
              placeId: placed.placeId,
              configurationDigest: placed.digest,
              keptForTaskId: attempt.taskId,
              pool: null,
              processes,
              reused: placed.reused,
            },
            computerId: placed.computerId,
            plan: deferred ? planned.plan : null,
          }
          succeeded = true
          return acquired
        }).pipe(Effect.forkChild({ startImmediately: true }))
        liveAcquisitions.set(attempt.attemptId, acquiring)
        turnTasks.set(attempt.attemptId, attempt.taskId)
        return yield* Fiber.join(acquiring).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              if (liveAcquisitions.get(attempt.attemptId) === acquiring) {
                liveAcquisitions.delete(attempt.attemptId)
                if (!liveTurns.has(attempt.attemptId))
                  turnTasks.delete(attempt.attemptId)
              }
              if (!succeeded) {
                yield* Fiber.interrupt(acquiring)
                handedOff.delete(attempt.attemptId)
                ranIn.delete(attempt.attemptId)
                placeOpenWhenPlaced.delete(attempt.attemptId)
                if (
                  Option.isSome(surfacePlacements) &&
                  Option.isSome(surfaceSelection) &&
                  surfaceSelection.value.release !== undefined
                ) {
                  const reservation = yield* surfacePlacements.value
                    .getReservation(
                      `execution-surface-reservation:${attempt.attemptId}`,
                    )
                    .pipe(Effect.orElseSucceed(() => undefined))
                  if (
                    reservation &&
                    reservation.offer.targetComputer.computerId ===
                      coreComputer.computerId
                  )
                    yield* surfaceSelection.value
                      .release(reservation)
                      .pipe(Effect.ignore)
                }
                const liveNow = yield* liveAttemptOf(attempt.taskId).pipe(
                  Effect.orElseSucceed(() => undefined),
                )
                if (liveNow === undefined) {
                  yield* letGoOfUnusedRunner(attempt.taskId).pipe(Effect.ignore)
                }
              }
            }),
          ),
        )
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.provideService(ContentObjects, contentObjects),
        Effect.provide(schedulerConstructionContext),
        Effect.provideService(Crypto.Crypto, effectCrypto),
      )
    const hostWorkerProcesses = (
      processId: number | null,
      known: ReadonlyArray<InstanceProcess>,
    ) => {
      const [only, ...more] = known
      return processId === null || processId === process.pid
        ? Effect.succeed<ReadonlyArray<InstanceProcess>>([])
        : more.length === 0 &&
            only !== undefined &&
            "processId" in only &&
            only.processId === processId
          ? Effect.succeed(known)
          : observeLocalProcessBirth(processId).pipe(
              Effect.map(
                (birth): ReadonlyArray<InstanceProcess> =>
                  birth === null ? [] : [{ processId, birth }],
              ),
            )
    }
    const guestWorkerProcesses = (
      guestProcessId: number | null,
      known: ReadonlyArray<InstanceProcess>,
    ): ReadonlyArray<InstanceProcess> => {
      const [only, ...more] = known
      return guestProcessId === null
        ? []
        : more.length === 0 &&
            only !== undefined &&
            "guestProcessId" in only &&
            only.guestProcessId === guestProcessId
          ? known
          : [{ guestProcessId }]
    }
    const placeRoots = new WeakMap<
      PreparedTaskExecution["physical"],
      number | null
    >()
    const placeRootOf = (physical: PreparedTaskExecution["physical"]) => {
      const sampled = placeRoots.get(physical)
      return sampled !== undefined
        ? Effect.succeed(sampled)
        : physical.sampleResources.pipe(
            Effect.map(({ processId }) => processId),
            Effect.tap((root) =>
              Effect.sync(() => placeRoots.set(physical, root)),
            ),
          )
    }
    const workerProcessesOf = (
      taskId: string,
      known: ReadonlyArray<InstanceProcess>,
    ) =>
      Option.isNone(placeRuntime)
        ? Effect.succeed<ReadonlyArray<InstanceProcess>>([])
        : placeRuntime.value.current(taskId).pipe(
            Effect.flatMap((handle) =>
              handle === null
                ? Effect.succeed(null)
                : handle.state.pipe(
                    Effect.flatMap((state) =>
                      state === "ready" || state === "active"
                        ? handle.ready.pipe(
                            Effect.flatMap((place) => place.execution),
                          )
                        : Effect.succeed(null),
                    ),
                  ),
            ),
            Effect.flatMap((execution) =>
              execution === null
                ? Effect.succeed<ReadonlyArray<InstanceProcess>>([])
                : placeRootOf(execution.physical).pipe(
                    Effect.flatMap((root) =>
                      root === null
                        ? Effect.succeed(
                            guestWorkerProcesses(
                              execution.worker.processId,
                              known,
                            ),
                          )
                        : hostWorkerProcesses(root, known),
                    ),
                  ),
            ),
            Effect.orElseSucceed((): ReadonlyArray<InstanceProcess> => []),
          )
    const turnFailed = (attempt: AttemptRow, reason: string, cause: unknown) =>
      new ExecutionCorePlaceError({
        message: `Attempt ${attempt.attemptId}'s turn failed: ${reason}`,
        cause,
      })
    const corePlaces: typeof ExecutionCorePlaces.Service =
      ExecutionCorePlaces.of({
        acquire: (attempt, grant, placement) =>
          acquireInstance(attempt, grant, placement).pipe(
            Effect.onExit((exit) =>
              letGoOfRoom(
                attempt.attemptId,
                !(
                  Exit.isSuccess(exit) &&
                  (exit.value.kind === "instance" ||
                    (exit.value.kind === "waiting" &&
                      exit.value.reason === "room"))
                ),
              ),
            ),
            Effect.mapError(
              (cause): ExecutionCoreExecutorRefused | ExecutionCorePlaceError =>
                cause instanceof PlacementRefused
                  ? new ExecutionCoreExecutorRefused({
                      code: cause.refusal.reason,
                      message: cause.refusal.message,
                    })
                  : new ExecutionCorePlaceError({
                      message: `Attempt ${attempt.attemptId} could not be placed: ${Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message) ? cause.message : "its placement failed"}`,
                      cause,
                    }),
            ),
          ),
        turn: (turn) =>
          runCoreTurn(turn, null).pipe(
            Effect.mapError((cause) =>
              turnFailed(turn.attempt, String(cause.message), cause),
            ),
          ),
        resume: ({ continuation, ...turn }) =>
          runCoreTurn(turn, { continuation }).pipe(
            Effect.mapError((cause) =>
              cause instanceof ExecutionCoreCannotResume
                ? cause
                : turnFailed(turn.attempt, String(cause.message), cause),
            ),
          ),
        stopping: runtimeState.hostStopping.stopping,
        dataDiskIsNearlyFull: dataDiskIsNearlyFull.pipe(
          Effect.provide(schedulerConstructionContext),
        ),
        recordHeldAccounts: harnessSessions.recordHeldAccounts.pipe(
          Effect.mapError(
            (cause) =>
              new ExecutionCorePlaceError({
                message: "A model call's accounting could not be recorded yet.",
                cause,
              }),
          ),
        ),
        finishReleases: (taskId) =>
          placeRecovery.finishReleases(taskId).pipe(
            Effect.mapError(
              (cause) =>
                new ExecutionCorePlaceError({
                  message: `Task ${taskId}'s place could not finish its release: ${cause.message}`,
                  cause,
                }),
            ),
          ),
        interrupt: (attempt) =>
          Effect.gen(function* () {
            const acquiring = liveAcquisitions.get(attempt.attemptId)
            if (acquiring !== undefined) {
              yield* Fiber.interrupt(acquiring)
              return yield* Effect.void
            }
            const turn = liveTurns.get(attempt.attemptId)
            if (turn === undefined) return yield* Effect.void
            if (
              yield* interruptActiveRunner({
                attemptId: attempt.attemptId,
                reason: "The Attempt ended, so its turn is interrupted.",
              })
            )
              yield* Fiber.await(turn)
            else yield* Fiber.interrupt(turn)
            return yield* Effect.void
          }),
        endTurn: (attempt) =>
          Effect.suspend(() => {
            const acquiring = liveAcquisitions.get(attempt.attemptId)
            if (acquiring !== undefined)
              return Fiber.interrupt(acquiring).pipe(Effect.asVoid)
            const turn = liveTurns.get(attempt.attemptId)
            return turn === undefined
              ? Effect.void
              : Fiber.interrupt(turn).pipe(Effect.asVoid)
          }),
        endProcesses: (processes) =>
          Effect.forEach(
            processes.flatMap((recorded) =>
              "processId" in recorded ? [recorded] : [],
            ),
            (recorded) =>
              observeLocalProcessBirth(recorded.processId).pipe(
                Effect.flatMap((birth) =>
                  birth === recorded.birth
                    ? heldByLocalPlaces({
                        processId: recorded.processId,
                        birthIdentity: birth,
                      }).pipe(
                        Effect.flatMap((held) =>
                          held
                            ? Effect.void
                            : endDescendantsOf(recorded.processId).pipe(
                                Effect.andThen(
                                  signalLocalProcess(
                                    recorded.processId,
                                    "SIGKILL",
                                  ),
                                ),
                              ),
                        ),
                      )
                    : Effect.void,
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "A process an instance row recorded could not be ended.",
                    {
                      processId: recorded.processId,
                      cause: Cause.pretty(cause),
                    },
                  ),
                ),
              ),
            { discard: true },
          ),
        release: (instanceId) =>
          Effect.suspend(() => {
            const letGo = <E>(step: Effect.Effect<void, E>) =>
              step.pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning(
                        "Part of a place instance could not be released, so it is let go as it is; a place whose worker or VM was lost cannot release cleanly.",
                        { instanceId, cause: Cause.pretty(cause) },
                      ),
                ),
              )
            if (instanceId.startsWith("instance:"))
              return Option.isSome(placeRuntime)
                ? letGo(
                    placeRuntime.value.closeInstance(
                      instanceId.slice("instance:".length),
                    ),
                  )
                : Effect.void
            const taskId = instanceId.replace(/^task-place:/u, "")
            kept.delete(taskId)
            return letGo(
              closeHarnessSession(taskId, { reason: "instance_released" }),
            ).pipe(
              Effect.andThen(
                Option.isSome(placeRuntime)
                  ? letGo(placeRuntime.value.close(taskId))
                  : Effect.void,
              ),
              Effect.andThen(letGo(hostedRunner.releaseKept(taskId))),
            )
          }),
        dropIfPlaceGone: (instanceId) =>
          Option.isSome(placeRuntime) && instanceId.startsWith("task-place:")
            ? dropIfPlaceGone(instanceId.replace(/^task-place:/u, ""))
            : Effect.void,
      })
    const stoppedSettlementOf = (input: {
      readonly executor: Pick<Attempt, "metrics">
      readonly sequence: number
      readonly interruption: "canceled" | "failed" | "stopped"
      readonly reason: string
      readonly at: string
      readonly pausedBy?: {
        readonly taskId: string
        readonly commandKey: string
      }
      readonly failureClass?: SettlementFailureClass
    }) =>
      Effect.gen(function* () {
        const interrupted = {
          attempt: { sequence: input.sequence - 1 },
          interruption: input.interruption,
          reason: input.reason,
          recordedAt: input.at,
          evidenceRefs: [],
          resourceUsage: yield* settlementProgram.resourceUsage({
            metrics: input.executor.metrics,
            evidenceRefs: [],
          }),
        }
        const paused =
          input.pausedBy === undefined
            ? interrupted
            : { ...interrupted, pausedBy: input.pausedBy }
        return yield* cancellationProgram.interruptionSettlement(
          input.failureClass === undefined
            ? paused
            : { ...paused, failureClass: input.failureClass },
        )
      })
    const letGoOfUnusedRunner = (taskId: string) =>
      Option.isNone(placeRuntime)
        ? Effect.void
        : afterSqliteTransactionCommit(
            outsideSqliteTransaction(
              currentTask(taskId).pipe(
                Effect.flatMap((task) =>
                  taskHasLiveAttempt(task)
                    ? Effect.void
                    : placeRuntime.value.letGo(taskId),
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "The runner an ended Attempt asked for and never used could not be let go of, so it keeps its room until it is reclaimed.",
                    { taskId, cause: Cause.pretty(cause) },
                  ),
                ),
              ),
            ),
            sqlite,
            `let-go-unused-runner:${taskId}`,
          )
    const taskClosedRefusal = (taskId: string) =>
      new ExecutionCoreRefusal({
        reason: "task_closed",
        taskId,
        attemptId: null,
        message: `Task ${taskId} is closed.`,
      })
    const pausedByOf = (ended: AttemptEnded) => ({
      taskId: ended.by.taskId,
      commandKey: ended.by.key,
    })
    const canceledByOf = (ended: AttemptEnded) =>
      canceledKeyOf(ended.by.key, ended.taskId)
    const closedByCore = (ended: AttemptEnded) =>
      Effect.gen(function* () {
        yield* sqlite.db
          .delete(outerTaskCancellationIntents)
          .where(eq(outerTaskCancellationIntents.taskId, ended.taskId))
          .run()
      })
    const endedWithoutAttempt = (ended: AttemptEnded, task: TaskView) =>
      Effect.gen(function* () {
        if (ended.outcome === "canceled") {
          yield* kernel.cancelTask({
            taskId: ended.taskId,
            reason: ended.reason,
            canceledBy: canceledByOf(ended),
          })
          yield* closedByCore(ended)
          if (Option.isSome(handles))
            yield* handles.value.onTaskEnded(ended.taskId, "canceled")
          return yield* Effect.void
        }
        if (ended.outcome === "failed") {
          yield* kernel.settleTask({
            taskId: ended.taskId,
            outcome: "failed",
            summary: ended.reason,
          })
          yield* closedByCore(ended)
          if (Option.isSome(handles))
            yield* handles.value.onTaskEnded(ended.taskId, "settled")
          return yield* Effect.void
        }
        if (ended.outcome !== "stopped") return yield* Effect.void
        if (task.attempts.length > 0) {
          yield* kernel.stopWaitingAttempt({
            taskId: ended.taskId,
            recordedAt: ended.at,
            pausedBy: pausedByOf(ended),
          })
          return yield* Effect.void
        }
        const stopped = yield* StoppedBeforeFirstRun
        if (task.standing !== true || stopped === null)
          return yield* new ExecutionCoreRefusal({
            reason: "not_started",
            taskId: ended.taskId,
            attemptId: null,
            message: `Task ${ended.taskId} has not started any Attempt, so there is nothing to stop; cancel it instead.`,
          })
        yield* kernel.recordStart(stopped)
        yield* kernel.recordAttemptEnded({
          taskId: ended.taskId,
          attemptId: stopped.attemptId,
          condition: "interrupted",
          settlement: yield* stoppedSettlementOf({
            executor: stopped,
            sequence: stopped.sequence + 1,
            interruption: "stopped",
            reason: ended.reason,
            at: ended.at,
            pausedBy: pausedByOf(ended),
          }),
          recordedAt: ended.at,
        })
        return yield* Effect.void
      })
    const endedWithAttempt = (
      ended: AttemptEnded & { readonly attempt: AttemptRow },
      task: TaskView,
    ) =>
      Effect.gen(function* () {
        const recorded = task.attempts.find(
          (candidate) => candidate.attemptId === ended.attempt.attemptId,
        )
        if (recorded === undefined)
          return yield* new SchedulerLifecycleError({
            message: `Attempt ${ended.attempt.attemptId} is not shown on its Task.`,
            module: "task.scheduler",
          })
        const sequence = recorded.sequence + 1
        if (ended.outcome === "failed" || ended.outcome === "could-not-start") {
          const failed = yield* failedBoundaryResult(
            ended.attempt,
            ended.reason,
            ended.outcome === "could-not-start"
              ? START_FAILED
              : classifySchedulerFailure({ kind: "infrastructure_failure" }),
          )
          yield* kernel
            .recordSettlement({
              taskId: ended.taskId,
              attemptId: ended.attempt.attemptId,
              sequence,
              settlement: yield* settlementProgram.settlement({
                result: failed,
                sequence,
                recordedAt: ended.at,
                evidenceRefs: failed.evidenceRefs,
                metrics: recorded.metrics,
              }),
            })
            .pipe(
              Effect.provideService(SettlementGathered, noSettlementGathered),
            )
          yield* tellFailedRun({
            taskId: ended.taskId,
            attemptId: ended.attempt.attemptId,
          })
        } else {
          const pausedBy = pausedByOf(ended)
          yield* kernel.recordAttemptEnded({
            taskId: ended.taskId,
            attemptId: ended.attempt.attemptId,
            condition:
              ended.outcome === "crashed"
                ? "crashed"
                : ended.outcome === "stopped"
                  ? "interrupted"
                  : null,
            settlement: yield* stoppedSettlementOf({
              executor: recorded,
              sequence,
              interruption:
                ended.outcome === "canceled" ? "canceled" : "stopped",
              reason: ended.reason,
              at: ended.at,
              ...(ended.outcome === "canceled" ? {} : { pausedBy }),
            }),
            recordedAt: ended.at,
          })
          if (ended.outcome === "canceled") {
            yield* kernel.cancelTask({
              taskId: ended.taskId,
              reason: ended.reason,
              canceledBy: canceledByOf(ended),
            })
            yield* closedByCore(ended)
            if (Option.isSome(handles))
              yield* handles.value.onTaskEnded(ended.taskId, "canceled")
          }
        }
        yield* releaseAttemptResources(recorded)
        return yield* Effect.void
      })
    const crashedWith = (
      task: TaskView,
      keys: (attemptId: string) => ReadonlyArray<string>,
    ) => {
      const latest = latestOwnAttempt(task)
      const key = latest?.settlement?.pausedBy?.commandKey
      return (
        task.settlement?.lifecycle !== "terminal" &&
        latest?.condition === "crashed" &&
        key !== undefined &&
        keys(latest.attemptId).includes(key)
      )
    }
    const restartsPending = new Set<string>()
    const startHeld = (taskId: string) =>
      startHeldByCrash(taskId).pipe(
        coreServices,
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logError(
                "A standing Task held by its crash could not start the occurrence it holds; its next occurrence starts it.",
                {
                  code: "crash_held_start_failed",
                  taskId,
                  cause: Cause.pretty(cause),
                },
              ).pipe(Effect.as(false)),
        ),
      )
    const heldByItsCrash = (task: TaskView) =>
      crashedWith(task, (attemptId) => [
        crashCommandKey(attemptId),
        crashCommandKey(attemptId, { startsAgain: true }),
      ])
    const endedByItsCrash = (task: TaskView) =>
      crashedWith(task, (attemptId) => [crashCommandKey(attemptId)])
    const parentTaskIdOf = (task: Pick<TaskView, "lineage">) => {
      const parent = task.lineage?.find(
        (edge) => edge.relation === "parent",
      )?.taskRef
      return parent?.kind === "task" ? parent.taskId : undefined
    }
    const parentHeldElsewhereUnwaiting = (
      crashedTaskId: string,
      parentTaskId: string,
    ) =>
      Effect.gen(function* () {
        const holder = yield* heldOnOtherComputer(parentTaskId)
        if (Option.isNone(holder)) return holder
        const parent = yield* taskRecords.getTask(parentTaskId)
        return Option.exists(parent, (held) =>
          held.dependsOn.some(
            (dependency) => dependency.taskId === crashedTaskId,
          ),
        )
          ? Option.none<string>()
          : holder
      })
    const agentParentWaitsOn = (crashed: TaskView) =>
      Effect.gen(function* () {
        if (crashed.standing === true) return
        const parentTaskId = parentTaskIdOf(crashed)
        if (parentTaskId === undefined) return
        const parent = yield* taskRecords.getTask(parentTaskId)
        if (
          Option.isNone(parent) ||
          parent.value.settlement?.lifecycle === "terminal" ||
          !taskExecutorDeclares(parent.value.executor).takesSteers ||
          parent.value.dependsOn.some(
            (dependency) => dependency.taskId === crashed.taskId,
          )
        )
          return
        const elsewhere = yield* heldOnOtherComputer(parentTaskId)
        if (Option.isSome(elsewhere)) {
          yield* Effect.logInfo(
            "A crashed Task's agent parent is held by another computer, which alone can make it wait, so the crashed Task is woken here as a root is.",
            {
              code: "crash_woken_without_parent",
              taskId: crashed.taskId,
              parentTaskId,
              holder: elsewhere.value,
            },
          )
          return
        }
        yield* kernel.addDependencies({
          taskId: parentTaskId,
          dependsOn: [{ taskId: crashed.taskId }],
          reason: `Task ${crashed.taskId}'s Attempt crashed, so its agent parent waits on it and is told.`,
        })
      }).pipe(
        catchUnlessRunAgainOutside((cause) =>
          Effect.logWarning(
            "A crashed Task's agent parent could not be made to wait on it, so it is not told of the crash.",
            { code: "crash_parent_not_told", taskId: crashed.taskId, cause },
          ),
        ),
      )
    const crashedReviewEnds = (crashed: TaskView) =>
      Effect.gen(function* () {
        const ending = cancelTaskTree({
          commandKey: `review-crashed:${crashed.taskId}`,
          taskId: crashed.taskId,
          reason:
            "The review was cut off, so its request goes to its person instead.",
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "A review that was cut off could not be ended, so its request waits for it.",
              { taskId: crashed.taskId, cause },
            ),
          ),
        )
        const outside = withoutSqliteTransaction(
          yield* Effect.context<Effect.Services<typeof ending>>(),
          sqlite,
        )
        yield* afterSqliteTransactionCommit(
          ending.pipe(
            Effect.provide(outside),
            Effect.forkIn(serviceScope),
            Effect.asVoid,
          ),
          sqlite,
          `review-crashed:${crashed.taskId}`,
        )
      })
    const crashIsTold = (crashed: TaskView) =>
      reviewedRequestOf(crashed).pipe(
        Effect.provideService(TaskQueryService, taskQueries),
        Effect.flatMap((reviewed) =>
          Option.isSome(reviewed)
            ? crashedReviewEnds(crashed)
            : agentParentWaitsOn(crashed),
        ),
      )
    const startsAgainNoMore = (taskId: string) =>
      commitReleasing({
        taskIds: [taskId],
        sources: (held) => (held ? [taskId] : []),
        body: (at) =>
          Effect.gen(function* () {
            const task = yield* taskQueries.getTask(taskId)
            if (Option.isNone(task)) return false
            const latest = latestOwnAttempt(task.value)
            if (latest === undefined || !startsAgain(latest)) return false
            yield* kernel.stopWaitingAttempt({
              taskId,
              recordedAt: at,
              pausedBy: {
                taskId,
                commandKey: crashCommandKey(latest.attemptId),
              },
            })
            yield* crashIsTold(task.value)
            return true
          }).pipe(
            Effect.mapError(
              coreTaskError(
                `Task ${taskId}'s Attempt that did not start again could not be held.`,
              ),
            ),
          ),
      }).pipe(
        coreServices,
        Effect.catchCause((cause) =>
          Effect.logError(
            "A Task whose Attempt did not start again could not be held by its crash; the next computer start tries it again.",
            {
              code: "start_again_not_held",
              taskId,
              cause: Cause.pretty(cause),
            },
          ),
        ),
      )
    const carryOnNoMore = (taskId: string) =>
      commitReleasing({
        taskIds: [taskId],
        sources: (held: boolean) => (held ? [taskId] : []),
        body: (at) =>
          Effect.gen(function* () {
            const task = yield* taskQueries.getTask(taskId)
            if (Option.isNone(task)) return false
            const latest = latestOwnAttempt(task.value)
            if (latest === undefined || !stoppedForAway(latest)) return false
            yield* kernel.stopWaitingAttempt({
              taskId,
              recordedAt: at,
              pausedBy: {
                taskId,
                commandKey: awayGivenUpKey(latest.attemptId),
              },
            })
            return true
          }).pipe(
            Effect.mapError(
              coreTaskError(
                `Task ${taskId}'s turn stopped while its computer was away could not be given up.`,
              ),
            ),
          ),
      }).pipe(
        coreServices,
        Effect.map((done) => done.value),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A turn no computer could carry on was not given up; computers keep trying to carry it on.",
                { taskId, cause: Cause.pretty(cause) },
              ).pipe(Effect.as(false)),
        ),
      )
    const openDescendants = (taskId: string) =>
      Effect.gen(function* () {
        const order: Array<SubtreeTask> = []
        const childrenOf = new Map<string, Array<string>>()
        const listed = new Set<string>([taskId])
        for (let level = [taskId]; level.length > 0; ) {
          const children = (yield* taskRecords.listChildTaskIdsOf(
            level,
          )).filter((child) => !listed.has(child.taskId))
          for (const child of children) {
            listed.add(child.taskId)
            childrenOf.set(child.parentId, [
              ...(childrenOf.get(child.parentId) ?? []),
              child.taskId,
            ])
          }
          level = children.map((child) => child.taskId)
        }
        const visited = new Set<string>([taskId])
        const reach = (
          parentTaskId: string,
          spared: boolean,
        ): Effect.Effect<void, TaskShellError> =>
          Effect.gen(function* () {
            for (const childTaskId of childrenOf.get(parentTaskId) ?? []) {
              if (visited.has(childTaskId)) continue
              visited.add(childTaskId)
              const child = yield* taskQueries.getTaskRecord(childTaskId)
              if (Option.isNone(child)) continue
              const childSpared = spared || child.value.detached === true
              yield* reach(childTaskId, childSpared)
              if (child.value.settlement?.lifecycle !== "terminal")
                order.push({
                  taskId: childTaskId,
                  parentTaskId,
                  detached: childSpared,
                  crashed: heldByCrash(child.value),
                  done: isDoneTask(child.value),
                  adoptedCommand:
                    commandTransfer(child.value)?.holderTaskId === parentTaskId,
                  inParentWorkspace:
                    child.value.place?.parentWorkspace === parentTaskId,
                })
            }
          })
        yield* reach(taskId, false)
        return order
      })
    const holdRow = (taskId: string) =>
      cachedTaskRow(sqlite, taskId).pipe(Effect.map((held) => held?.row))
    const budgetRead = <A, E>(
      effect: Effect.Effect<A, E, SqliteGatewayDatabase>,
    ) =>
      effect.pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Option.isSome(budgetPolicies)
          ? Effect.provideService(UserBudgetPolicyService, budgetPolicies.value)
          : (read) => read,
      )
    const heldUnderAncestor = (taskId: string) =>
      Effect.gen(function* () {
        const walked = new Set<string>([taskId])
        let current = yield* holdRow(taskId)
        let underDetached = false
        while (current !== undefined) {
          underDetached ||= current.detached
          const parent = current.parentId
          if (parent === null || walked.has(parent)) return null
          walked.add(parent)
          current = yield* holdRow(parent)
          if (current === undefined) return null
          if (current.status === "stopped")
            return { taskId: parent, closed: false }
          if (
            !underDetached &&
            (current.status === "succeeded" ||
              current.status === "failed" ||
              current.status === "canceled")
          )
            return { taskId: parent, closed: true }
        }
        return null
      })
    const heldBy = (taskId: string) =>
      Effect.gen(function* () {
        const under = yield* heldUnderAncestor(taskId)
        if (under !== null) return under
        const spent = yield* budgetRead(spentTaskBudget(taskId))
        if (spent === undefined) return null
        yield* sqlite.db
          .insert(outerTaskBudgetSpent)
          .values({ taskId: spent.taskId })
          .onConflictDoNothing()
          .run()
        return { taskId: spent.taskId, closed: false, budget: true as const }
      }).pipe(
        Effect.mapError(
          coreTaskError(`Whether Task ${taskId} is held could not be read.`),
        ),
      )
    const startsRefusedHere = (taskId: string) =>
      Option.isSome(gatewayStoodDown())
        ? Effect.succeed(true)
        : cachedTaskRow(sqlite, taskId).pipe(
            Effect.flatMap((held) =>
              held === undefined
                ? Effect.succeed(false)
                : removedFromPersonHere(held.row.personId),
            ),
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.provideService(LocalComputerIdentity, localComputer),
          )
    const heldElsewhere = (taskId: string) =>
      Effect.gen(function* () {
        if (
          Option.isSome(taskHolders) &&
          (yield* taskHolders.value.bornHere(taskId))
        )
          return true
        if (
          Option.isNone(taskHolders) ||
          !taskHolders.value.holdsHere(taskId)
        ) {
          const row = yield* holdRow(taskId)
          if (row && row.parentId !== null) {
            const current = yield* taskQueries.getTaskRecord(taskId)
            if (Option.isSome(current) && automaticChild(current.value.origin))
              return true
          }
        }
        if (yield* startsRefusedHere(taskId)) return true
        return Option.isSome(yield* heldOnOtherComputer(taskId))
      }).pipe(
        Effect.mapError(
          coreTaskError(
            `Whether Task ${taskId} runs on another computer is unreadable.`,
          ),
        ),
      )
    const releasePorts = makeReleasePorts({
      sqlite,
      kernel,
      random: effectCrypto,
      heldBy,
      emptyMetrics: runProfile.emptyMetrics,
      runsElsewhere: heldElsewhere,
      firstStartRefused: (taskId) =>
        Effect.gen(function* () {
          return yield* delegatedAuthority
            .authorize({
              taskId,
              evaluatedAt: nowIso(yield* Clock.currentTimeMillis),
            })
            .pipe(
              Effect.as(null),
              Effect.catch((refused) =>
                Effect.succeed(`${refused.code}: ${refused.message}`),
              ),
            )
        }),
    })
    const coreTasks: typeof ExecutionCoreTasks.Service = ExecutionCoreTasks.of({
      settleDone: (input) =>
        kernel
          .settleDoneTask(input)
          .pipe(
            Effect.asVoid,
            Effect.mapError(
              coreTaskError(
                `Task ${input.taskId} could not settle with its parent.`,
              ),
            ),
          ),
      ended: (ended) =>
        Effect.gen(function* () {
          if (ended.startsAgain !== true)
            yield* forgetUntilRollback(
              sqlite,
              startedAgain,
              "started-again",
              ended.taskId,
            )
          if (ended.attempt !== null) {
            yield* forgetUntilRollback(
              sqlite,
              carriedBy,
              "carried-by",
              ended.attempt.attemptId,
            )
            yield* forgetUntilRollback(
              sqlite,
              handedOff,
              "handed-off",
              ended.attempt.attemptId,
            )
          }
          const task = yield* taskQueries.getTask(ended.taskId)
          if (Option.isNone(task))
            return yield* new SchedulerEntityNotFoundError({
              message: `Task "${ended.taskId}" was not found when its Attempt ended.`,
              module: "task.scheduler",
            })
          if (task.value.settlement?.lifecycle === "terminal") {
            yield* letGoOfUnusedRunner(ended.taskId)
            return yield* taskClosedRefusal(ended.taskId)
          }
          if (
            ended.outcome === "canceled" &&
            Option.isSome(taskJobs) &&
            Option.isSome(taskHolders) &&
            taskHolders.value.holdsHere(ended.taskId)
          )
            yield* taskJobs.value.control({
              mode: "cancel",
              taskId: ended.taskId,
            })
          if (
            ended.outcome === "stopped" &&
            (ended.by.taskId !== ended.taskId ||
              ended.by.key === "stopped-command:" + ended.taskId) &&
            commandTransfer(task.value)
          ) {
            const intent = {
              taskId: ended.taskId,
              commandKey: "stopped-command:" + ended.taskId,
              reason: ended.reason,
            }
            yield* recordTaskCancellationIntent({
              ...intent,
              task: task.value,
              requestedAt: ended.at,
            })
            const outside = withoutSqliteTransaction(
              yield* Effect.context<Crypto.Crypto>(),
              sqlite,
            )
            yield* afterSqliteTransactionCommit(
              followAdoptedStop(intent).pipe(Effect.provide(outside)),
              sqlite,
              intent.commandKey,
            )
            if (ended.attempt === null) return yield* Effect.void
          }
          if (ended.attempt === null)
            return yield* endedWithoutAttempt(ended, task.value)
          if (ended.stopJobs && Option.isSome(taskJobs))
            yield* taskJobs.value.control({
              mode: "cancel",
              taskId: ended.taskId,
              attemptId: ended.attempt.attemptId,
            })
          if (
            (ended.outcome === "stopped" || ended.outcome === "canceled") &&
            Option.isSome(places)
          )
            yield* places.value.stopTask(
              ended.taskId,
              `its Attempt was ${ended.outcome}`,
              "everywhere",
            )
          yield* endedWithAttempt(
            { ...ended, attempt: ended.attempt },
            task.value,
          )
          yield* letGoOfUnusedRunner(ended.taskId)
          if (ended.outcome === "crashed" && ended.startsAgain !== true)
            yield* crashIsTold(task.value)
          return yield* Effect.void
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
          Effect.provideService(ContentObjects, contentObjects),
          Effect.provideService(Crypto.Crypto, effectCrypto),
          Effect.mapError((cause) =>
            cause instanceof ExecutionCoreRefusal
              ? cause
              : coreTaskError(
                  `Task ${ended.taskId}'s ${ended.outcome} Attempt could not be recorded.`,
                )(cause),
          ),
        ),
      view: releasePorts.view,
      decide: releasePorts.decide,
      released: releasePorts.released,
      recordStarted: releasePorts.recordStarted,
      closeEndedWaits: closeEndedWaitsForTaskId,
      admits: releasePorts.admits,
      afterRelease: (released) =>
        releaseAfter(released).pipe(
          Effect.mapError(
            coreTaskError("What the release hands on could not be handed on."),
          ),
        ),
      subtree: (taskId) =>
        openDescendants(taskId).pipe(
          Effect.mapError(
            coreTaskError(
              `Task ${taskId}'s open descendants could not be read.`,
            ),
          ),
        ),
      crashLeftToParent: (taskId) =>
        Effect.gen(function* () {
          const task = yield* taskQueries.getTask(taskId)
          if (Option.isNone(task) || task.value.standing === true) return false
          const parentTaskId = parentTaskIdOf(task.value)
          if (parentTaskId === undefined) return false
          return Option.isNone(
            yield* parentHeldElsewhereUnwaiting(taskId, parentTaskId),
          )
        }).pipe(
          Effect.mapError(
            coreTaskError(`Task ${taskId}'s parent is unreadable.`),
          ),
        ),
      restart: (taskId, told) =>
        Effect.sync(() => {
          restartsPending.add(taskId)
        }).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              const task = yield* taskQueries.getTask(taskId)
              if (Option.isNone(task) || !heldByItsCrash(task.value)) return
              yield* ownerPluginsLoaded(task.value.identity.personId)
              const latest = latestOwnAttempt(task.value)
              if (latest === undefined) return
              yield* carryOn({
                task: task.value,
                attemptId: latest.attemptId,
                why: "crash",
                told: told ?? crashNoteOf(latest),
                resumesSession: false,
              })
            }).pipe(
              Effect.provide(schedulerConstructionContext),
              Effect.provideService(SqliteGatewayDatabase, sqlite),
              Effect.sandbox,
              Effect.retry({
                schedule: TAKE_ON_AGAIN,
                while: (cause) =>
                  !Cause.hasInterruptsOnly(cause) &&
                  diskIsFull(Cause.squash(cause)),
              }),
              Effect.catch((cause) =>
                Effect.logError(
                  "A crashed root could not wake itself; its next message starts it.",
                  {
                    code: "crash_wake_failed",
                    taskId,
                    cause: Cause.pretty(cause),
                  },
                ).pipe(
                  Effect.andThen(
                    Cause.hasInterruptsOnly(cause)
                      ? Effect.void
                      : startsAgainNoMore(taskId),
                  ),
                ),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  restartsPending.delete(taskId)
                }).pipe(Effect.andThen(startHeld(taskId))),
              ),
              Effect.forkIn(serviceScope),
              Effect.asVoid,
            ),
          ),
        ),
      crashHoldGivesWay: (taskId) =>
        Effect.gen(function* () {
          if (restartsPending.has(taskId)) return false
          const task = yield* taskQueries.getTask(taskId)
          return (
            Option.isSome(task) &&
            task.value.standing === true &&
            heldByItsCrash(task.value)
          )
        }).pipe(
          Effect.mapError(
            coreTaskError(
              `Whether Task ${taskId}'s crash still holds it is unreadable.`,
            ),
          ),
        ),
      startHeldByCrash: startHeld,
      heldBy,
      heldElsewhere,
      keptCallsRunning: (taskId) => keptCallsRunning(sqlite, taskId),
      claimToRecover: (taskId) =>
        Effect.gen(function* () {
          if (Option.isNone(taskHolders) || Option.isNone(spaceOwners))
            return "held_here" as const
          const task = yield* taskRecords.getTask(taskId)
          if (Option.isNone(task)) return "held_here" as const
          const owner = yield* spaceOwners.value.loadSpaceOwner(
            task.value.identity.spaceId,
          )
          return yield* taskHolders.value
            .claim({ owner, taskId, atOnce: true })
            .pipe(
              Effect.as("held_here" as const),
              Effect.catchTag("TaskHolderError", (refused) =>
                refused.code === "held_elsewhere"
                  ? Effect.logInfo(
                      "Another computer took this Task over while this computer was stopped, so its cut-off Attempt is given up here and not run again.",
                      {
                        code: "attempt_given_up_held_elsewhere",
                        taskId,
                        holder: refused.holder,
                      },
                    ).pipe(Effect.as("held_elsewhere" as const))
                  : Effect.succeed("held_here" as const),
              ),
            )
        }).pipe(Effect.orElseSucceed(() => "held_here" as const)),
      keptCallsEnded: (taskId) => keptCallsEnded(sqlite, taskId),
      cutOff: (attempt) =>
        conversationJournal
          .attemptToolCalls({
            taskId: attempt.taskId,
            attemptId: attempt.attemptId,
            inFlightOnly: true,
          })
          .pipe(
            Effect.flatMap((calls) =>
              Effect.forEach(calls, (call) =>
                keptCallSaid(
                  sqlite,
                  {
                    taskId: attempt.taskId,
                    toolCallId: call.toolCallId,
                  },
                  Option.isSome(places)
                    ? places.value.keepPromise({
                        taskId: attempt.taskId,
                        toolCallId: call.toolCallId,
                      })
                    : Effect.succeed(false),
                ).pipe(
                  Effect.provide(schedulerConstructionContext),
                  Effect.map(
                    (said): CutOffCall => ({
                      toolCallId: call.toolCallId,
                      name: call.toolName,
                      kind: call.ran ? "ran" : "interrupted",
                      ...(Option.isSome(said) ? { said: said.value } : {}),
                    }),
                  ),
                ),
              ),
            ),
            Effect.mapError(
              coreTaskError(
                `The calls Attempt ${attempt.attemptId} had in flight could not be read.`,
              ),
            ),
          ),
    })
    const vmTimeClocks = makeVmTimeClocks()
    const vmInstanceOf = (attempt: Pick<Attempt, "taskId" | "attemptId">) =>
      Effect.gen(function* () {
        const handle = Option.isNone(placeRuntime)
          ? null
          : yield* placeRuntime.value.current(attempt.taskId)
        if (handle === null) return attempt.attemptId
        const execution = yield* (yield* handle.ready).execution
        return execution?.slot?.slotId ?? attempt.attemptId
      }).pipe(Effect.orElseSucceed(() => attempt.attemptId))
    const vmTimeMeterFor = (attempt: Pick<Attempt, "taskId" | "attemptId">) =>
      Effect.gen(function* () {
        if (
          Option.isNone(budgetLedger) ||
          Option.isNone(budgetPolicies) ||
          Option.isNone(surfacePlacements) ||
          surfacePlacements.value.getReservationRequest === undefined
        )
          return Option.none<Effect.Effect<void>>()
        const reserved = yield* surfacePlacements.value.getReservationRequest(
          `execution-surface-reservation:${attempt.attemptId}`,
        )
        if (
          reserved === null ||
          reserved.offer.profile.confinementClass !== "vm_confined" ||
          reserved.offer.profile.place.unbound
        )
          return Option.none<Effect.Effect<void>>()
        const task = yield* taskQueries.getTask(attempt.taskId)
        if (Option.isNone(task)) return Option.none<Effect.Effect<void>>()
        const stop = (reason: string) =>
          failLive(attempt, reason).pipe(
            coreServices,
            Effect.catchCause((cause) =>
              Effect.logError(
                "An Attempt whose VM budget ran out could not be stopped.",
                { attemptId: attempt.attemptId, cause: Cause.pretty(cause) },
              ),
            ),
            Effect.forkIn(serviceScope),
            Effect.asVoid,
          )
        const ledger = budgetLedger.value
        const policies = budgetPolicies.value
        return Option.some(
          Effect.scoped(
            Effect.gen(function* () {
              const clock = yield* vmTimeClocks(yield* vmInstanceOf(attempt))
              return yield* meterVmTime({
                actingPersonId: task.value.identity.personId,
                spaceId: task.value.identity.spaceId,
                connectionPerson:
                  Option.getOrUndefined(providerCredentials)?.connectionPerson,
                taskId: attempt.taskId,
                attemptId: attempt.attemptId,
                priceMicrosPerHour: reserved.offer.cost.priceMicrosPerHour,
                stepSeconds: vmMeteringStepSeconds(task.value),
                ledger,
                policies,
                stop,
                clock,
              })
            }),
          ).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    "An Attempt's VM time could not be metered against its person's budgets.",
                    {
                      attemptId: attempt.attemptId,
                      cause: Cause.pretty(cause),
                    },
                  ),
            ),
          ),
        )
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "Whether an Attempt runs in a VM could not be read, so its VM time is not metered.",
            { attemptId: attempt.attemptId, cause },
          ).pipe(Effect.as(Option.none<Effect.Effect<void>>())),
        ),
      )
    const withVmTimeBudget = <A, E, R>(
      attempt: Pick<Attempt, "taskId" | "attemptId">,
      run: Effect.Effect<A, E, R>,
    ) =>
      Effect.gen(function* () {
        const meter = yield* vmTimeMeterFor(attempt)
        if (Option.isNone(meter)) return yield* run
        return yield* Effect.acquireUseRelease(
          meter.value.pipe(Effect.forkIn(serviceScope)),
          () => run,
          (metering) =>
            Fiber.interrupt(metering).pipe(
              Effect.forkIn(serviceScope),
              Effect.asVoid,
            ),
        )
      })
    const showCardUntold = (card: RaisedCard) =>
      Option.isNone(requestTask)
        ? Effect.void
        : Effect.gen(function* () {
            yield* requestTask.value.showAsk({
              requestTaskId: card.requestTaskId,
              byTaskId: card.frontTaskId,
              at: new Date(yield* Clock.currentTimeMillis).toISOString(),
            })
          }).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    `The card Task ${card.askingTaskId} raised could not be shown to its person after Task ${card.frontTaskId} was not told of it.`,
                    {
                      requestTaskId: card.requestTaskId,
                      cause: Cause.pretty(cause),
                    },
                  ),
            ),
          )
    const wakeFrontWithCard = (card: RaisedCard) =>
      Effect.gen(function* () {
        const request = Option.getOrUndefined(
          yield* taskQueries.getTask(card.requestTaskId),
        )
        if (request?.settlement?.lifecycle === "terminal") return
        if (yield* heldElsewhere(card.frontTaskId)) {
          yield* showCardUntold(card)
          return
        }
        const front = Option.getOrUndefined(
          yield* taskQueries.getTask(card.frontTaskId),
        )
        if (front === undefined || !takesQuestionTurn(front)) {
          yield* showCardUntold(card)
          return
        }
        yield* Effect.suspend(() =>
          service.accept({
            actorTaskId: card.frontTaskId,
            taskId: card.frontTaskId,
            guidance: cardRaisedText(card),
            origin: {
              kind: "system",
              personId: front.identity.personId,
              source: CARD_RAISED_SOURCE,
              occurredAt: card.raisedAt,
            },
            commandKey: cardCommandKey(card.requestTaskId),
            requestedAt: card.raisedAt,
          }),
        ).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  `Task ${card.frontTaskId} was not told of the card Task ${card.askingTaskId} put in front of its person, so the card is shown to the person as it is.`,
                  {
                    requestTaskId: card.requestTaskId,
                    cause: Cause.pretty(cause),
                  },
                ).pipe(Effect.andThen(showCardUntold(card))),
          ),
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                `Task ${card.frontTaskId} was not told of the card Task ${card.askingTaskId} put in front of its person.`,
                {
                  requestTaskId: card.requestTaskId,
                  cause: Cause.pretty(cause),
                },
              ),
        ),
      )
    let computerStartFiber:
      | Fiber.Fiber<void, SchedulerLifecycleError>
      | undefined
    const shutdown = yield* Effect.cached(
      Effect.gen(function* () {
        runtimeState.beginShutdown()
        yield* runtimeState.bootstrap
          .fail(
            Cause.fail(
              new Error(
                "This computer's execution core stopped before startup finished.",
              ),
            ),
          )
          .pipe(Effect.ignore)
        if (yield* gatewayIsStopping) yield* markLocalPlacesStopping("silent")
        yield* runtimeState.clearAttemptProducers
        yield* readInstances({ live: true }).pipe(
          Effect.flatMap((instances) =>
            Effect.forEach(
              instances,
              (instance) => corePlaces.endProcesses(instance.processes),
              { concurrency: INSTANCES_ENDED_AT_ONCE, discard: true },
            ),
          ),
          coreServices,
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "The processes of the cut-off Attempts' instances were not all ended at shutdown; recover ends them at the next computer start.",
              { cause: Cause.pretty(cause) },
            ),
          ),
        )
        yield* releasePickUpsOfStoppedInstances().pipe(
          coreServices,
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "The Attempts this computer stopped were not all marked as stopped on purpose; one it had already picked up once ends crashed at the next computer start.",
              { cause: Cause.pretty(cause) },
            ),
          ),
        )
        if (computerStartFiber !== undefined)
          yield* Fiber.interrupt(computerStartFiber)
        yield* closeIdleInstances().pipe(
          coreServices,
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "Idle place instances were not all closed at shutdown; recover ends their processes at the next computer start.",
              { cause: Cause.pretty(cause) },
            ),
          ),
        )
      }).pipe(
        Effect.provideService(Crypto.Crypto, effectCrypto),
        Effect.uninterruptible,
      ),
    )
    yield* Effect.addFinalizer(() => shutdown)
    const computerStart = Effect.gen(function* () {
      if (yield* gatewayUpdateProbation) {
        yield* Effect.logInfo(
          "This computer runs an update on probation, so it recovers and starts no Attempt until the update is kept and the Gateway starts again.",
        )
        return yield* Effect.never
      }
      const keptWhenStopped = yield* readInstances({ live: false }).pipe(
        Effect.map((instances) =>
          instances.flatMap((instance) =>
            instance.keptForTaskId === null ? [] : [instance.keptForTaskId],
          ),
        ),
        coreServices,
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )
      const recovered = yield* recoverExecutionCore().pipe(
        coreServices,
        Effect.mapError(
          coreLifecycleError(
            "This computer's Attempts could not be recovered.",
          ),
        ),
      )
      yield* Effect.logInfo("This computer recovered its Attempts.", recovered)
      yield* resumeAfterAway().pipe(Effect.forkIn(serviceScope))
      if (Option.isSome(placePreparation))
        yield* placePreparation.value.keptWhenStopped(keptWhenStopped)
      const woken = new Set<WaitingReason>()
      yield* Stream.mergeAll(
        [
          Option.isSome(placeRegistry)
            ? Stream.merge(
                placeRegistry.value.changes,
                placeRegistry.value.offersChanged,
              ).pipe(
                Stream.map(
                  (): ReadonlyArray<WaitingReason> => ["host", "room"],
                ),
              )
            : Stream.empty,
          Option.isSome(placeAttachments)
            ? placeAttachments.value.provisioning.readinessChanges.pipe(
                Stream.map(
                  (): ReadonlyArray<WaitingReason> => ["host", "setup"],
                ),
              )
            : Stream.empty,
          Option.isSome(attemptWakes) ? attemptWakes.value.wakes : Stream.empty,
          Option.isSome(runtimePackAcquisitions)
            ? runtimePackAcquisitions.value.ended.pipe(
                Stream.map((): ReadonlyArray<WaitingReason> => ["model"]),
              )
            : Stream.empty,
          Option.isSome(availability)
            ? availability.value.reachShown.pipe(
                Stream.filter(() => coreComputer.waiting.size > 0),
                Stream.map((): ReadonlyArray<WaitingReason> => ["host"]),
              )
            : Stream.empty,
          Option.isSome(resourceRuntime)
            ? resourceRuntime.value.custodyArrivals.pipe(
                Stream.map((): ReadonlyArray<WaitingReason> => ["space"]),
              )
            : Stream.empty,
          Stream.fromPubSub(yield* openSettledMergeHub(sqlite)).pipe(
            Stream.map((): ReadonlyArray<WaitingReason> => ["space"]),
          ),
          Stream.fromPubSub(yield* openPlaceReleasedHub(sqlite)).pipe(
            Stream.filter((taskId) => waitsForARelease.delete(taskId)),
            Stream.map((): ReadonlyArray<WaitingReason> => ["host"]),
          ),
          Option.isSome(availability)
            ? availability.value.wentAway.pipe(
                Stream.map((): ReadonlyArray<WaitingReason> => ["space"]),
              )
            : Stream.empty,
          Stream.fromPubSub(yield* openFolderHeadHub(sqlite)).pipe(
            Stream.map((): ReadonlyArray<WaitingReason> => ["space"]),
          ),
          Context.get(schedulerConstructionContext, LoadedPlugins).changes.pipe(
            Stream.map((): ReadonlyArray<WaitingReason> => EVERY_WAIT),
          ),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.tap((reasons) =>
          Effect.sync(() => {
            for (const reason of reasons) woken.add(reason)
          }),
        ),
        Stream.debounce("50 millis"),
        Stream.runForEach(() =>
          Effect.suspend(() => {
            const reasons = new Set(woken)
            woken.clear()
            if (
              reasons.has("host") ||
              reasons.has("owner") ||
              reasons.has("setup")
            )
              roomWaits.clear()
            return runWaiting(reasons).pipe(
              Effect.withSpan("execution-core.wake", {
                attributes: { reasons: [...reasons] },
              }),
              coreServices,
              survivingARound(
                "waiting_attempts_wake_died",
                "A wake of the waiting Attempts died; the next wake runs at the next change.",
              ),
            )
          }),
        ),
        Effect.forkScoped,
      )
      if (Option.isSome(runtimeSourceRevisions))
        yield* runtimeSourceRevisions.value.changes.pipe(
          Stream.debounce("100 millis"),
          Stream.runForEach(() => keptContextsAhead),
          Effect.forkScoped,
        )
      yield* cancelRecordedIntents
      const opened = yield* runtimeState.bootstrap.succeed
      if (opened && Option.isSome(runtimeLifecycleReadiness))
        yield* runtimeLifecycleReadiness.value.markAttemptRecoveryReady
      yield* recoverReleases.pipe(Effect.forkScoped)
      if (Option.isSome(requestTask)) {
        yield* requestTask.value.tellRecentlySettled.pipe(Effect.forkScoped)
        yield* requestTask.value.raisedCards.pipe(
          Stream.runForEach(wakeFrontWithCard),
          Effect.forkScoped,
        )
      }
      return yield* Effect.never
    })
    computerStartFiber = yield* Effect.scoped(computerStart).pipe(
      Effect.provide(schedulerConstructionContext),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause))
          return runtimeState.bootstrap
            .fail(cause)
            .pipe(Effect.ignore, Effect.andThen(Effect.interrupt))
        return Effect.logError(
          `This computer could not start its execution core: ${Cause.pretty(cause)}`,
          { cause: Cause.pretty(cause) },
        ).pipe(
          Effect.andThen(runtimeState.bootstrap.fail(cause)),
          Effect.flatMap((failedBeforeReadiness) =>
            failedBeforeReadiness
              ? Effect.void
              : Effect.fail(
                  new SchedulerLifecycleError({
                    message: `This computer's execution core failed after executable intake opened: ${Cause.pretty(cause)}`,
                    module: "task.scheduler",
                    cause,
                  }),
                ),
          ),
        )
      }),
      Effect.forkDetach({ startImmediately: true }),
    )
    const cutOffAttemptOf = ({
      taskId,
      from,
      unwoken,
    }: {
      readonly taskId: string
      readonly from: string
      readonly unwoken?: true
    }) =>
      Effect.gen(function* () {
        yield* copyReachedClaim(taskId)
        const [latest] = yield* lastAttemptsOf(taskId, 1).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        if (
          latest === undefined ||
          latest.outcome !== null ||
          latest.computerId !== from
        )
          return false
        const computer = yield* pairedComputerName(pairings, from)
        const restored = yield* restoredFrom(from)
        const removed = (yield* removedComputersAmong(pairings, [from]).pipe(
          Effect.orElseSucceed(() => new Map<string, string>()),
        )).has(from)
        yield* cutOffByTakeOver(
          latest,
          computer,
          unwoken === true ? "starts_again" : "carry_on",
          restored,
          removed,
        ).pipe(coreServices)
        yield* Effect.logInfo(
          "This computer took a Task over while its holder's Attempt was still running there, so that Attempt is ended as cut off and the Task is woken here.",
          {
            code: "attempt_cut_off_by_take_over",
            taskId,
            attemptId: latest.attemptId,
            from,
            restored: restored !== undefined,
          },
        )
        return true
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "The Attempt of a Task this computer took over could not be ended as cut off; the Task's next message starts it here.",
                { taskId, from, cause: Cause.pretty(cause) },
              ).pipe(Effect.as(false)),
        ),
      )
    service = AttemptSchedulerService.of({
      shutdown: () => shutdown,
      pauseForAway,
      resumeAfterAway,
      endWorkTakenOver: (taskIds, lost) =>
        endTakenOverWork(taskIds, takenOverEnding, lost),
      endWorkRemovedHere: (personId) =>
        Effect.gen(function* () {
          const taskIds = new Set<string>()
          for (const taskId of new Set(turnTasks.values())) {
            const held = yield* cachedTaskRow(sqlite, taskId).pipe(
              Effect.orElseSucceed(() => undefined),
            )
            if (held?.row.personId === personId) taskIds.add(taskId)
          }
          return yield* endTakenOverWork([...taskIds], removedEnding)
        }),
      cutOffLeftBehind: (taskId) =>
        Effect.gen(function* () {
          const [latest] = yield* lastAttemptsOf(taskId, 1).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
          )
          if (
            latest === undefined ||
            latest.outcome !== null ||
            latest.computerId === coreComputer.computerId
          )
            return false
          return yield* cutOffAttemptOf({ taskId, from: latest.computerId })
        }).pipe(Effect.orElseSucceed(() => false)),
      cutOffTakenOver: cutOffAttemptOf,
      carryOnNoMore,
      wakingAfterAway: (taskId) =>
        Effect.sync(
          () => wakingAfterAway.has(taskId) || waitingForRecovery.has(taskId),
        ),
      warmSpacePlan: (input) =>
        spacePlans
          .baseOf({
            spaceId: input.spaceId,
            identity: { personId: input.personId, spaceId: input.spaceId },
            ownerPrincipal: personRef(input.personId),
          })
          .pipe(
            withPlanningContext,
            Effect.asVoid,
            Effect.catch((cause) =>
              Effect.logDebug(
                "A Space's plan could not be built ahead; its next Task builds it.",
                { spaceId: input.spaceId, cause: cause.message },
              ),
            ),
            Effect.withSpan("execution-core.plan.ahead", {
              attributes: { spaceId: input.spaceId },
            }),
          ),
      prepareIdleShutdown: () =>
        idleShutdownGate
          .tryClose(
            taskQueries
              .listTaskUnsettledOrAttempting()
              .pipe(
                Effect.map((task) => task.some(taskBlocksUserRuntimeRefresh)),
              ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SchedulerLifecycleError({
                  message: "Could not inspect Tasks before Gateway shutdown.",
                  module: "task.scheduler",
                  cause,
                }),
            ),
          ),
      compactIdleConversation: (input) =>
        runtimeState.bootstrap.wait.pipe(
          Effect.andThen(compactIdleConversation(input)),
          Effect.catchCause((cause) =>
            Effect.succeed(idleCompactionFailed(Cause.pretty(cause))),
          ),
        ),
      recordTaskCancellation: (input) =>
        Effect.gen(function* () {
          const task = yield* taskQueries.getTask(input.taskId)
          if (Option.isNone(task))
            return yield* Effect.fail(
              new SchedulerEntityNotFoundError({
                message: `Cancellation Task "${input.taskId}" was not found.`,
                module: "task.scheduler",
              }),
            )
          yield* recordTaskCancellationIntent({
            ...input,
            task: task.value,
          })
          return yield* Effect.void
        }),
      cancelTask: (input) =>
        runtimeState.bootstrap.wait.pipe(
          Effect.andThen(
            cancelTaskTree({
              commandKey: taskCancellationCommandKey(input),
              taskId: input.taskId,
              reason: input.reason,
            }),
          ),
        ),
      interruptTask: (input) =>
        stopTaskTree(input).pipe(
          Effect.forkIn(serviceScope),
          Effect.flatMap(Fiber.join),
        ),
      cancelAttempt: stopOneAttempt,
      accept: (input) =>
        Effect.gen(function* () {
          const { accepted, turnId } = yield* acceptMessage(input)
          if (accepted.kind === "started" && accepted.resumes)
            yield* resumeHeldDescendants({
              taskId: input.taskId,
              commandKey: input.commandKey,
              requestedAt: input.requestedAt,
            })
          const answer: MessageAccepted = {
            kind:
              accepted.kind === "started" ||
              accepted.kind === "steered" ||
              accepted.kind === "held" ||
              accepted.kind === "replayed"
                ? accepted.kind
                : "queued",
            turnId,
          }
          return answer
        }),
      acceptLateEntries: (input) =>
        runtimeState.bootstrap.wait.pipe(
          Effect.andThen(
            Effect.gen(function* () {
              lateEntriesFor.add(input.taskId)
              for (const { turnId, whenBusy } of input.unanswered) {
                const accepted = yield* acceptTurn({
                  taskId: input.taskId,
                  turnId,
                  whenBusy,
                  only: null,
                  heldWhileStopped: false,
                  by: { taskId: input.taskId, key: turnId },
                  reason: `A message that arrived late: ${turnId}`,
                  record: () => input.record(turnId),
                }).pipe(
                  coreServices,
                  Effect.mapError((cause) =>
                    isCoreStoreFailure(cause)
                      ? coreLifecycleError(
                          `Task ${input.taskId} could not take a message that arrived late.`,
                        )(cause)
                      : cause,
                  ),
                )
                if (accepted.kind === "steered")
                  yield* wakeForSteer(
                    accepted.attempt.attemptId,
                    yield* attemptWaitingOnPlaces(input.taskId),
                  )
                if (accepted.kind === "refused" || accepted.kind === "archived")
                  yield* input.record(turnId)
              }
            }),
          ),
        ),
      queueBeforeStart: (input) =>
        Effect.gen(function* () {
          const prepared = yield* turnRecords.prepare(input)
          yield* queueInput({
            taskId: input.taskId,
            input: { kind: "turn", ref: prepared.turnId },
            meantFor: null,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.mapError(
              coreLifecycleError(
                `Task ${input.taskId} could not keep the message it starts with.`,
              ),
            ),
          )
          yield* prepared.record({ handedTo: null, followsUp: null })
        }),
      acceptEvent: (input) =>
        runtimeState.bootstrap.wait.pipe(
          Effect.andThen(
            acceptEvent(input).pipe(
              coreServices,
              Effect.mapError((cause) =>
                isCoreStoreFailure(cause)
                  ? coreLifecycleError(
                      `Task ${input.taskId} could not take event ${input.event}.`,
                    )(cause)
                  : cause,
              ),
            ),
          ),
        ),
      startHeldByCrash: (taskId) =>
        runtimeState.bootstrap.wait.pipe(Effect.andThen(startHeld(taskId))),
      restartTask: (input) =>
        Effect.gen(function* () {
          const task = yield* taskQueries.getTask(input.taskId)
          if (Option.isNone(task))
            return yield* new SchedulerEntityNotFoundError({
              message: `Task "${input.taskId}" was not found to restart.`,
              module: "task.scheduler",
            })
          const stillWaiting = placesWaitStillOwed(task.value, input.attemptId)
          const restart = (whenStopped: Effect.Effect<void>) =>
            stopExecutionTask({
              taskId: input.taskId,
              attemptId: input.attemptId,
              reason: input.guidance,
              key: input.commandKey,
              alone: true,
            }).pipe(
              coreServices,
              Effect.ensuring(whenStopped),
              Effect.flatMap(turnsEnded),
              Effect.catchTag("ExecutionCoreRefusal", () => Effect.void),
              Effect.andThen(
                acceptMessage({
                  actorTaskId: input.taskId,
                  steeredBy: {
                    kind: "runtime",
                    personId: task.value.identity.personId,
                  },
                  taskId: input.taskId,
                  guidance:
                    stillWaiting === undefined
                      ? input.guidance
                      : `${input.guidance} ${placesWaitTurnText(stillWaiting)}`,
                  ...(stillWaiting === undefined
                    ? {}
                    : {
                        origin: placesWaitOrigin({
                          personId: task.value.identity.personId,
                          names: stillWaiting,
                          at: input.requestedAt,
                        }),
                      }),
                  commandKey: input.commandKey,
                  requestedAt: input.requestedAt,
                }),
              ),
              Effect.provide(schedulerConstructionContext),
              Effect.asVoid,
              Effect.mapError(
                (cause) =>
                  new SchedulerLifecycleError({
                    message: `Task ${input.taskId} could not restart: ${cause.message}`,
                    module: "task.scheduler",
                    cause,
                  }),
              ),
            )
          if (
            input.afterCallResult !== true ||
            !(yield* runnerTakesSteers(input.attemptId))
          )
            return yield* restart(Effect.void)
          const releaseModelCalls = yield* holdModelCallsUntilStopped(
            input.attemptId,
          )
          const resultRecorded = yield* nextRunnerToolResult(input.attemptId)
          yield* runtimeState.runAttemptProducer(
            resultRecorded.pipe(
              Effect.andThen(restart(releaseModelCalls)),
              Effect.ensuring(releaseModelCalls),
              Effect.catchCause((cause) =>
                Effect.logError(
                  `Task ${input.taskId} did not restart after its Attempt's call was answered; the same call again restarts it: ${Cause.pretty(cause)}`,
                ),
              ),
            ),
            { startImmediately: true },
          )
          return yield* Effect.void
        }),
      release: (input) => releaseTasks(input.taskIds),
    })
    const tellOfDroppedWait = (
      taskId: string,
      dependencyTaskId: string,
      guidance: string,
    ) =>
      Effect.gen(function* () {
        const told = yield* taskQueries.getTask(taskId)
        if (
          Option.isNone(told) ||
          told.value.settlement?.lifecycle === "terminal"
        )
          return
        yield* acceptMessage({
          actorTaskId: taskId,
          taskId,
          guidance,
          commandKey: `cycle-dropped:${taskId}:${dependencyTaskId}`,
          requestedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
      })
    const breakArrivedCycle = (taskId: string) =>
      Effect.gen(function* () {
        const found = yield* kernel.arrivedCycle(taskId)
        if (Option.isNone(found)) return
        const { cycle, dependentTaskId, dependencyTaskId } = found.value
        if (yield* heldElsewhere(dependentTaskId)) return
        const dropped = yield* kernel.dropDependency({
          taskId: dependentTaskId,
          dependencyTaskId,
        })
        const guidance = `Task ${dependentTaskId} no longer waits on Task ${dependencyTaskId}. That wait and one made on the paired computer at the same moment closed a cycle, ${cycle.join(" waits on ")}, so both computers dropped the later of the two waits, this one.`
        const maker = parentTaskIdOf(dropped)
        if (
          maker !== undefined &&
          !(yield* heldElsewhere(maker)) &&
          (yield* taskQueries
            .getTask(maker)
            .pipe(
              Effect.map((task) =>
                Option.exists(task, (held) => held.attempts.length > 0),
              ),
            ))
        )
          yield* tellOfDroppedWait(maker, dependencyTaskId, guidance)
        const stillWaits = yield* Effect.forEach(
          dropped.dependsOn,
          (upstream) =>
            taskQueries
              .getTask(upstream.taskId)
              .pipe(
                Effect.map(
                  (task) =>
                    !Option.exists(
                      task,
                      (held) => held.settlement?.lifecycle === "terminal",
                    ),
                ),
              ),
        )
        if (dropped.attempts.length > 0 || !stillWaits.includes(true))
          yield* tellOfDroppedWait(dependentTaskId, dependencyTaskId, guidance)
        else yield* releaseTasks([dependentTaskId])
      })
    if (Option.isSome(placeRuntime))
      yield* placeRuntime.value.gone.pipe(
        Stream.runForEach(dropIfPlaceGone),
        Effect.forkIn(serviceScope),
      )
    yield* taskRecords.committed.pipe(
      Stream.tap((taskId) =>
        mergeWaitsOn.delete(taskId) && Option.isSome(attemptWakes)
          ? attemptWakes.value.wake(["space"])
          : Effect.void,
      ),
      Stream.runForEach((taskId) =>
        heldElsewhere(taskId).pipe(
          Effect.flatMap((elsewhere) =>
            elsewhere
              ? taskQueries.getTask(taskId).pipe(
                  Effect.flatMap((task) =>
                    Option.isSome(task) &&
                    (task.value.status === "done" ||
                      task.value.settlement?.lifecycle === "terminal" ||
                      holdsLatestResult(task.value) ||
                      endedByItsCrash(task.value) ||
                      (task.value.standing === true &&
                        task.value.currentRevision !== undefined))
                      ? releaseTasks([taskId])
                      : Effect.void,
                  ),
                  Effect.andThen(breakArrivedCycle(taskId)),
                )
              : Effect.void,
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `What Task ${taskId}, held by another computer, released here could not be handed on; its next change hands it on again.`,
              Cause.pretty(cause),
            ),
          ),
        ),
      ),
      Effect.forkIn(serviceScope),
    )
    let releasesInCommits = 0
    const erasures = yield* openTaskErasureHub(sqlite)
    const takenOverEnding = {
      interrupt:
        "Another computer took the Task over and runs it, so this computer's turn is interrupted.",
      log: "Another computer took over a Task whose Attempt this computer ran, so the turn here ends.",
      code: "turn_ended_claim_taken",
    }
    const removedEnding = {
      interrupt:
        "This computer was removed from the person's computers, so its turn is interrupted.",
      log: "This computer was removed from the person's computers, so the turns it ran for them end.",
      code: "turn_ended_computer_removed",
    }
    const endTakenOverWork = (
      taskIds: ReadonlyArray<string>,
      why: typeof takenOverEnding,
      lost?: string | ReadonlySet<string>,
    ) =>
      Effect.gen(function* () {
        const taken = new Set(taskIds)
        const ended: Array<string> = []
        for (const [attemptId, owner] of Array.from(turnTasks)) {
          const turn = liveTurns.get(attemptId)
          if (!taken.has(owner) || turn === undefined) continue
          if (typeof lost === "string") {
            const version = turnClaims.get(attemptId)
            if (version !== undefined && version !== lost) continue
            if (version === undefined && claimHere(owner) !== undefined)
              continue
          } else if (lost !== undefined && !lost.has(attemptId)) continue
          ended.push(attemptId)
          const asked = yield* interruptActiveRunner({
            attemptId,
            reason: why.interrupt,
          })
          const over = asked
            ? yield* Fiber.await(turn).pipe(
                Effect.timeoutOption(coreComputer.interruptBound),
              )
            : Option.none()
          if (Option.isNone(over)) yield* Fiber.interrupt(turn)
        }
        if (lost !== undefined)
          for (const attemptId of typeof lost === "string" ? ended : lost)
            yield* releaseSurfaceReservation(attemptId)
        for (const taskId of taken) {
          if (lost !== undefined && claimHere(taskId) !== undefined) continue
          yield* closeHarnessSession(taskId, { reason: why.code })
          if (Option.isSome(placeRuntime))
            yield* placeRuntime.value.close(taskId)
          yield* hostedRunner.releaseKept(taskId)
          if (lost !== undefined) continue
          const [latest] = yield* lastAttemptsOf(taskId, 1).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
          )
          if (
            latest !== undefined &&
            latest.computerId === coreComputer.computerId
          )
            yield* releaseSurfaceReservation(latest.attemptId)
        }
        if (ended.length > 0)
          yield* Effect.logInfo(why.log, { code: why.code, attempts: ended })
        return ended.length
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A turn of a Task another computer took over could not be ended here; it is set aside at the lead when it next writes.",
            { taskIds, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(0)),
        ),
      )
    const endErasedWork = (taskIds: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const erased = new Set(taskIds)
        for (const [attemptId, owner] of Array.from(turnTasks)) {
          const turn = liveTurns.get(attemptId)
          if (!erased.has(owner) || turn === undefined) continue
          const asked = yield* interruptActiveRunner({
            attemptId,
            reason: "The Task was erased, so its turn is interrupted.",
          })
          const over = asked
            ? yield* Fiber.await(turn).pipe(
                Effect.timeoutOption(coreComputer.interruptBound),
              )
            : Option.none()
          if (Option.isNone(over)) yield* Fiber.interrupt(turn)
        }
        for (const taskId of erased) {
          yield* closeHarnessSession(taskId, { reason: "task_erased" })
          if (Option.isSome(placeRuntime))
            yield* placeRuntime.value.close(taskId)
          yield* hostedRunner.releaseKept(taskId)
        }
      })
    yield* Stream.fromPubSub(erasures).pipe(
      Stream.runForEach((taskIds) =>
        endErasedWork(taskIds).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  "Work of an erased Task here could not all be ended; the next computer start ends it.",
                  { taskIds, cause: Cause.pretty(cause) },
                ),
          ),
        ),
      ),
      Effect.forkIn(serviceScope),
    )
    const releaseCommitted = (sources: ReadonlyArray<string>) =>
      outsideSqliteTransaction(
        outsideTaskLeases(
          releaseHandingOn({
            sources,
            handOn: (after) =>
              outsideSqliteTransaction(outsideTaskLeases(after)).pipe(
                Effect.forkIn(serviceScope),
                Effect.asVoid,
              ),
          }).pipe(coreServices),
        ),
      )
    yield* kernel.bindRelease({
      within: (sources) =>
        Effect.suspend(() => {
          releasesInCommits += 1
          return releaseInCommit({
            sources,
            database: sqlite,
            key: `execution-core-release:${releasesInCommits}`,
            afterCommit: (after) =>
              outsideSqliteTransaction(outsideTaskLeases(after)).pipe(
                Effect.forkIn(serviceScope),
                Effect.asVoid,
              ),
          }).pipe(
            coreServices,
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: sources[0] ?? "unknown",
                  operation: "releaseWithin",
                  reason: cause.message,
                  cause,
                }),
            ),
          )
        }),
      committed: (sources) =>
        Effect.exit(releaseCommitted(sources)).pipe(
          Effect.flatMap((exit) =>
            Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)
              ? Effect.void
              : Effect.logWarning(
                  `The admitted Tasks ${sources.join(", ")} could not start now; Outer tries each again in 1 s.`,
                  { code: "release_failed", cause: Cause.pretty(exit.cause) },
                ).pipe(
                  Effect.andThen(
                    releaseUntilStarted({
                      taskIds: sources,
                      release: (taskId) => releaseCommitted([taskId]),
                      awaitsStart: (taskId) =>
                        awaitsFirstStart(sqlite, taskId).pipe(
                          Effect.orElseSucceed(() => true),
                          Effect.flatMap((awaits) =>
                            awaits
                              ? runsElsewhere(taskId).pipe(
                                  Effect.map((elsewhere) => !elsewhere),
                                )
                              : Effect.succeed(false),
                          ),
                        ),
                      stillUnstarted: (unreleased) =>
                        raiseUnstarted(unreleased).pipe(
                          Effect.provide(readRestrictionContext),
                        ),
                      erasures,
                    }).pipe(Effect.forkIn(serviceScope)),
                  ),
                  Effect.asVoid,
                ),
          ),
        ),
    })
    yield* runtimeState.schedulerService.publish(service)
    if (Option.isSome(places))
      yield* places.value.tellJobsWith(
        placeJobNotices(service, schedulerConstructionContext),
      )
    if (Option.isSome(handles)) {
      yield* handles.value.setTurnDelivery((notice) =>
        Effect.gen(function* () {
          const targetTask = yield* taskQueries
            .getTask(notice.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (
            Option.isNone(targetTask) ||
            targetTask.value.settlement?.lifecycle === "terminal"
          )
            return false
          if (
            !(
              targetTask.value.standing === true &&
              targetTask.value.declaration !== undefined
            )
          ) {
            const latest = latestOwnAttempt(targetTask.value)
            if (latest !== undefined) {
              const settling = yield* turnEndRequestOf(latest.attemptId).pipe(
                Effect.provideService(SqliteGatewayDatabase, sqlite),
                Effect.map((request) => request?.settle === true),
                Effect.orElseSucceed(() => false),
              )
              if (settling) return false
            }
          }
          const at = new Date(yield* Clock.currentTimeMillis).toISOString()
          if (notice.mode === "interrupt")
            yield* service
              .interruptTask({
                taskId: notice.taskId,
                reason: notice.text,
                requestedAt: at,
                commandKey: `${HANDLE_NOTIFY_SOURCE}:interrupt:${notice.key}`,
              })
              .pipe(Effect.ignore)
          yield* service.accept({
            actorTaskId: notice.taskId,
            taskId: notice.taskId,
            guidance: notice.text,
            origin: {
              kind: "system",
              source: HANDLE_NOTIFY_SOURCE,
              occurredAt: at,
            },
            commandKey: `${HANDLE_NOTIFY_SOURCE}:${notice.serverId}:${notice.key}`,
            requestedAt: at,
            whenBusy: notice.mode === "followUp" ? "followUp" : "steer",
          })
          return true
        }).pipe(
          Effect.provide(schedulerConstructionContext),
          Effect.catchCause(() => Effect.succeed(false)),
        ),
      )
      yield* handles.value.setTaskRelease((taskId) =>
        service.release({ taskIds: [taskId] }).pipe(
          Effect.provide(schedulerConstructionContext),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 2 }),
          Effect.catch((cause) =>
            Effect.logWarning(
              "The Task could not advance after its blocking handle ended.",
              { taskId, cause },
            ),
          ),
          Effect.forkIn(serviceScope),
          Effect.asVoid,
        ),
      )
    }
    yield* Deferred.succeed(
      yield* LocalPlacesKeptNotices,
      placeJobNotices(service, schedulerConstructionContext),
    )
    return service
  }),
)
