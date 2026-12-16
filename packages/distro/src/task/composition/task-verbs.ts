import { TOOL_DISPATCH_PREFIX, toolCallIdSegment } from "@outer/services/tool"
import {
  ToolProgramLifecycleRepository,
  type ToolProgramLifecycleRepositoryApi,
} from "#outer/task/invocation/tool-program-lifecycle-repository"
import {
  jobProcesses,
  runningProcessRefusal,
} from "#outer/task/commands/running-processes"
import { DeclaredJobHost } from "#outer/execution-host/declared-job-peer"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { automaticChild } from "#outer/task/core/agent-child"
import { resourceRevision } from "#outer/spaces/resource-seat"
import { isCommandChildOf } from "#outer/task/core/command-child"
import { PlacesPeerLink } from "#outer/execution-host/places-peer-link"
import {
  placesWaitOrigin,
  placesWaitTurnText,
} from "#outer/task/invocation/places-wait"
import { notePersonStart } from "#outer/task/triggers/schedule-pacing"
import { SPACE_CONVERSATION_TARGET } from "@outer/gate/contracts/message-send"
import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import {
  type PlaceFailure,
  type PlaceDescription,
  type PlaceSizeView,
  otherSpaceVmLines,
  placeVmLines,
  type PlaceToolGroup,
  type ServedPortState,
  TaskPlaces,
  type TaskPlacesApi,
  taskPlaceFiles,
} from "#outer/execution-host/task-places"
import { gatewayListenerPorts } from "#outer/egress/gateway-own-api-route"
import { GatewayListeners } from "@outer/gate/http"
import { resolveTaskResultsTo } from "#outer/task/composition/task-results-to"
import { requestLocation } from "#outer/task/composition/request-location"
import {
  draftConfig,
  draftSpacePlaces,
} from "#outer/task/composition/draft-config"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import {
  ConfigDraftSubmit,
  type ConfigDraftSubmitApi,
} from "#outer/task/composition/config-draft-submit"
import type { TaskFileHandoff } from "@outer/gate/contracts/task-files"
import type { TaskWhenBusy } from "@outer/gate/contracts/task-intake"
import { placeKey } from "@outer/gate/contracts/place"
import { unknownPlaceRefusal } from "@outer/gate/contracts/space-places"
import { personRef } from "@outer/gate/contracts/context-identity"
import { AdmissionReceiptRepository } from "#outer/task/ingress/admission-receipts"
import { recordTurnAuthor } from "#outer/task/ingress/task-authoring-admission"
import { initialTaskTurn } from "#outer/task/projections/submission"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import { sha256Hex } from "#outer/crypto/hash"
import { TYPED_BY_PERSON_KEY } from "#outer/conversation/typed-by-person"
import { channelSender } from "#outer/task/composition/task-delivery"
import {
  TASK_DELIVERY_KEY,
  type TaskDelivery,
} from "@outer/gate/contracts/message-send"
import {
  type CreatedMemberTurn,
  type MemberTurnCommand,
  memberTurnOriginRefusal,
  memberTurnTaskId,
  queueCreatedTurn,
  senderTurnKey,
  sentMemberTurn,
} from "#outer/task/ingress/member-turn"
import { readsAsMember } from "#outer/spaces/space-standing"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import { IngressArrivalRepository } from "#outer/ingress/arrival-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { networkOptionsOfComputer } from "#outer/network-options/peer"
import { TASK_GRAPH_CHILD_CREATOR } from "#outer/task/persistence/repository"
import {
  taskTriggersWaitIssue,
  type TaskTrigger,
  type TaskTriggerEvent,
  type TaskTriggerInput,
} from "@outer/gate/contracts/task-trigger"
import {
  type DeliverySenderAccount,
  deliverySenderAccount,
} from "#outer/task/triggers/delivery-sender"
import {
  LoadedPlugins,
  LoadedPluginsBinding,
} from "#outer/plugins/loaded-plugins-service"
import { readFiredTriggerEvent } from "#outer/task/triggers/task-triggers"
import { consumedEventOf, turnPlacement } from "#outer/execution-core/rows"
import { taskSteeringTurnId } from "#outer/task/core/task-steering-turn"
import {
  type MessageSendDependencies,
  type StagedSentFile,
  unfoundFileReason,
  sendMessage,
} from "#outer/task/composition/message-send"
import {
  reactToMessage,
  type MessageReactDependencies,
} from "#outer/task/composition/message-react"
import { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import {
  beginDatabaseTool,
  completeDatabaseTool,
  commitDatabaseTool,
  withDatabaseToolDecision,
} from "#outer/execution-core/tool-result"
import { Journal } from "#outer/journal/journal-service"
import { OuterInteractionRepository } from "#outer/runtime/interaction-repository"
import { checkedOutPlacesOf } from "#outer/folders/copy-on-edit/place-holds"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { deliveredFilesOf } from "#outer/task/triggers/delivered-files"
import { TaskPlaceRepository } from "#outer/place/repository"
import { TaskPlaceRuntime } from "#outer/place/runtime"
import { HandleService, type HandleServiceApi } from "#outer/handles/service"
import { hadGatewayAttachment } from "#outer/handles/store"
import { OUTER_JOB_HANDLE_SERVER_ID } from "@outer/gate/contracts/handles"
import { FleetBlobPeerClient } from "#outer/fleet/blob-peer-client"
import {
  fetchMissingMessageFiles,
  stageTaskArtifact,
  stageTaskFile,
} from "#outer/conversation/task-message-files-copy"
import { ArtifactInvalid } from "@outer/artifact-runtime/compile"
import {
  inheritedReadRestriction,
  recordTaskRead,
} from "#outer/task/core/read-restriction"
import {
  boundedNote,
  type FolderMergeOutcome,
  type FolderMergeRefused,
  type FolderMergeRequest,
} from "#outer/folders/folder-merge-types"
import { requestSettleAtTurnEnd } from "#outer/execution-core/turn-end-requests"
import { openTaskQuestions } from "#outer/task/core/asked-questions"
import type { TaskMerges } from "#outer/folders/service"
import type {
  NamedFolderPaths,
  RestoredFolder,
  RestoreTarget,
  TaskMergeResult,
} from "#outer/folders/task-merge-types"
import { branchVersionNumber } from "#outer/folders/branch-versions"
import type { ListedBranchVersion } from "#outer/folders/task-branch-versions"
import {
  restoredLine,
  mergedFolderLine,
  pathsIn,
} from "#outer/task/composition/merge-summaries"
import {
  folderNameIn,
  namedPaths,
  placesAwayText,
} from "#outer/task/core/merge-turns"
import { waitingMergesOf } from "#outer/folders/waiting-merges"
import { doneTasksBelow, unmergedWithin } from "#outer/task/core/unmerged"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { approveLineDeletion } from "#outer/task/composition/line-deletion-approval"
import {
  checkoutStartOf,
  dropNamedLine,
  retiredOptionsRefused,
  type TaskFilesLines,
} from "#outer/task/composition/task-files-lines"
import { OuterChannelRepository } from "#outer/runtime/channel-repository"
import { type DeclaredRoot, defaultRootFor } from "#outer/spaces/default-root"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { taskAuthorPerson } from "#outer/task/authority/task-control-author"
import {
  conversationRootOf,
  groupConversationOf,
} from "#outer/spaces/default-root"
import {
  SPACE_SUBTREE_SEARCH_PAGE,
  type SpaceSubtreeAddTaskInput,
  SpaceSubtreeDelegationPendingSchema,
  SpaceSubtreeSearchInputSchema,
  SpaceSubtreeSearchResultSchema,
  type SpaceSubtreeSteerTaskInput,
} from "@outer/gate/contracts/space-subtree-command"
import {
  PlacesToolInputSchema,
  ModelsToolInputSchema,
  SpacesToolInputSchema,
  OuterTaskToolNames,
  CreateTaskInputSchema,
  outerToolHelpAnswer,
  type OuterTaskToolName,
  UpdateTaskInputSchema,
  TaskFilesInputSchema,
  type TaskFilesInput,
  type CreateTaskInput,
  type CreateTaskNode,
  type TaskPort,
} from "@outer/gate/contracts/task-tools"
import {
  PLACES_WAIT_SOURCE,
  type TaskEvidenceRef,
  type TaskRecord,
  type TaskView,
} from "@outer/gate/contracts/task"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import {
  decodeTaskGraphProposal,
  flattenTaskCreateTrees,
  worksInParentCopy,
  TASK_RESULTS_TO_CONVERSATION,
  taskCreateNodeDetached,
  taskCreateNodeRecurring,
  taskCreateNodeWaitedOn,
  taskCreatePlaceNames,
  taskCreateVmNames,
  type TaskCreate,
  type TaskCreateNode,
} from "@outer/gate/contracts/task-graph"
import {
  decodeRemovedCreateTaskFields,
  forwardedMessageIdsByKey,
  removedCreateTaskFieldRefusal,
  taskCreateOfNodes,
  taskHandlesByKey,
  taskPortsByKey,
} from "#outer/task/composition/create-task-nodes"
import {
  FolderMergeInputSchema,
  FolderRebaseInputSchema,
  TaskSettleInputSchema,
  TaskAnswerInputSchema,
  TaskControlInputSchema,
  TaskTurnInputSchema,
  TaskVerbCallables,
} from "#outer/task/composition/task-verb-callables"
import type {
  CreatedTask,
  PlacesToolOutput,
  PortOutput,
  SpaceModel,
} from "#outer/task/composition/task-verb-outputs"
import {
  TaskEmissionKernelAdmissionService,
  type TaskQuestionDependencies,
} from "#outer/task/emission/ports"
import { taskEvidenceOf } from "#outer/task/outputs/task-evidence"
import { readTarget } from "#outer/task/queries/callables"
import {
  taskCheckout,
  taskFetch,
  taskPull,
} from "#outer/task/invocation/runtime/runner-folder-edit"
import type { TaskCopyPullLine } from "#outer/folders/service/pulls"
import { placeCopyListing } from "#outer/folders/copy-on-edit/place-copies"
import { viewerVisibleTask } from "#outer/task/queries/viewer-visible-task"
import { privateRootHiddenFrom } from "#outer/spaces/private-root-reader"
import { liveCopiesOf } from "#outer/folders/copy-on-edit/copies"
import {
  SpaceFolderIdSchema,
  spaceFolderMountTargetPath,
} from "@outer/gate/contracts/space-folders"
import { readAttempt, readGrant } from "#outer/execution-core/rows"
import {
  checkoutAsked,
  checkoutTaskFiles,
  editTaskFiles,
  lookAtTaskFiles,
  accountFilesIn,
  ownFilesLayers,
  pullTaskFiles,
  type TaskFilesCheckout,
  type TaskFilesPull,
  type TaskFilesEditor,
  type TaskFilesReader,
} from "#outer/task/composition/task-files"
import {
  fetchTaskFiles,
  type TaskFilesFetch,
} from "#outer/task/composition/task-files-fetch"
import { FolderContentService } from "@outer/services/folder-content"
import {
  type AskHolds,
  askParent,
  passQuestionUp,
  questionAnsweredByTask,
  questionForTaskToAnswer,
  sourceAttemptOf,
  type TaskQuestionVerbDependencies,
} from "#outer/task/composition/task-questions"
import {
  passesQuestionOn,
  questionFieldRefusal,
  questionOfPayload,
  type QuestionOrReference,
} from "@outer/gate/contracts/question"
import { holdsLatestResult } from "#outer/task/core/progress"
import {
  type GatewayRecord,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { accountSpaceIdOf } from "#outer/task/core/question-secrets"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { and, eq, or } from "drizzle-orm"
import { executionInputs } from "#outer/execution-core/schema"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
  type Scope,
  type Types,
} from "effect"
import type { CopyMergeResult } from "@outer/gate/contracts/journal-command-kinds"
import { copiesBroughtFrom } from "#outer/fleet/harness-session-carry"
import { workspaceChildIds } from "#outer/execution-host/parent-workspace"
import {
  CopyMergeAsk,
  type CopyMergeAskError,
} from "#outer/folders/copy-merge-relay"
import {
  TaskCopyPlaces,
  type TaskCopyPlacesApi,
} from "#outer/folders/copy-on-edit/task-copy-places"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import {
  type TaskPublishedToolInvocationHandler,
  type TaskPublishedToolInvocationInput,
  TaskPublishedToolRegistry,
} from "#outer/runtime/services/task-callable-invocation"
import {
  SpaceSubtreeCommandRefused,
  SpaceSubtreeCommandService,
  type SpaceSubtreeCommandServiceApi,
  type SpaceSubtreeDelegationAwaitingApproval,
  type SpaceSubtreeInvocation,
  type SpaceSubtreeListedSpace,
  type SpaceSubtreeCommandOutcome,
} from "#outer/spaces/subtree/commands"
import type { ExecutionSelectionChoice } from "#outer/spaces/execution-selection-policy"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import { delegatedForestIssue } from "#outer/spaces/subtree/delegated-task-command"
import type { SpaceSubtreeFound } from "#outer/spaces/subtree/search"
import { taskGoesTo, taskSeatRoute } from "#outer/journal/person-command"
import {
  relayRequestTaskAnswer,
  type RelayedRequestTaskAnswer,
} from "#outer/task/core/request-task-answer-relay"
import { AnsweredAsks, AskHeldElsewhere } from "#outer/task/core/task-ask-error"
import {
  TaskAuthorityRepository,
  type TaskAuthorityRepositoryApi,
} from "#outer/roots/authority-repository"
import {
  requireTaskControlAuthorPrincipal,
  requireTaskTreeControlAuthorPrincipal,
  taskControlOperationForVerb,
} from "#outer/task/authority/task-control-author"
import {
  TaskCommandService,
  type TaskCommandServiceApi,
} from "#outer/task/commands/service"
import {
  refusedParentWorkspace,
  TaskGraphAdmissionRefused,
  TaskGraphAdmissionService,
  type TaskGraphAdmissionInput,
  type TaskGraphAdmissionServiceApi,
} from "#outer/task/composition/task-graph-admission"
import {
  RequestTaskService,
  type RequestTaskServiceApi,
} from "#outer/task/core/request-task"
import {
  explainedSchemaRefusal,
  strictDecode,
  taskVerbRefusal,
} from "#outer/task/composition/schema-refusal"
import {
  type TaskShellError,
  TaskSteeringRefusedError,
  TaskStopRefusedError,
  TaskVerbRejection,
} from "#outer/task/errors"
import {
  TaskInteractionService,
  type TaskInteractionServiceApi,
} from "#outer/task/ingress/interaction-delivery"
import { requestTaskBudget } from "#outer/task/resources/task-budget-request"
import {
  agentAmount,
  shownAmountAtLeast,
} from "#outer/task/resources/task-budget-text"
import {
  taskBudgetFigures,
  treeSpentUnder,
} from "#outer/task/resources/task-budgets"
import {
  AttemptSchedulerService,
  type AttemptSchedulerServiceApi,
} from "#outer/task/invocation/scheduler"
import type { TaskCallableInvocationOutput } from "#outer/task/invocation/scheduler"
import { type RaiseLedger, raiseVerb } from "#outer/task/composition/task-raise"
import type { MessageInput } from "#outer/task/invocation/scheduler-contracts"
import type {
  MessageAccepted,
  TaskSteeringAsk,
} from "#outer/task/invocation/scheduler-contracts"
import { rebaseAskCommandKey } from "#outer/task/invocation/scheduler-internal/attempt-input"
import {
  TaskQueryService,
  type TaskQueryApi,
} from "#outer/task/queries/service"
import { makeTaskShortIds, type TaskShortIdsApi } from "#outer/task/short-id"
import { RuntimeSchedulerProviderService } from "@outer/services/scheduler"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import type { McpEventType } from "#outer/mcp/events-client"
import {
  admitTaskTriggerSources,
  scheduleProviderOrUnavailable,
  timedTaskTriggers,
} from "#outer/task/triggers/trigger-admission"
import {
  requestAddedTriggerApproval,
  requestStandingTriggerApproval,
  standingTriggerTasks,
} from "#outer/task/triggers/standing-trigger-approval"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  ConversationReader,
  type ConversationReaderApi,
} from "#outer/conversation/conversation-reader"
import {
  creatorConversation,
  settledConversation,
} from "#outer/task/composition/forked-turns"
import {
  filesHandedOnBy,
  handedFilesOf,
} from "#outer/conversation/task-message-files"
import {
  type MessageFile,
  mediaTypeOfFileName,
  messageFilesNamedApart,
} from "#outer/conversation/turn-attachments"
import {
  type ForwardedTurn,
  forwardedTurnMessage,
  forwardedTurns,
  personMessageIn,
} from "#outer/conversation/forwarded-turns"
import { placeSystemName } from "#outer/conversation/turn-text"
import {
  programLanguageOf,
  type TaskForkedTurn,
} from "@outer/gate/contracts/task-execution"
import { liveCallHarnessTrust } from "#outer/task/ingress/live-call-harness"
import { isLiveCall } from "#outer/task/invocation/runtime/live-call"
import { unavailableMcpServerLines } from "#outer/task/invocation/runtime/sandbox-mcp-run-fields"
import {
  relayTaskCommand,
  type RelayedTaskCommand,
} from "#outer/roots/task-command-relay"
import {
  TASK_VERB_COMMAND_SCHEMA_VERSION,
  type TaskVerbCommand,
} from "@outer/gate/contracts/task-commands"
import { readableDependency } from "#outer/task/composition/readable-dependency"
import { taskTitleOf } from "#outer/task/composition/task-node-plan"
import { subtreeCommandOutput } from "#outer/task/composition/subtree-tool-result"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import * as Crypto from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"
import {
  MERGE_PREVIEW_SHOWN_BYTES_MAX,
  mergePreview,
  mergePreviewFileName,
} from "#outer/task/composition/merge-preview-file"
import {
  folderResolutionsOf,
  heldFolderNamesOf,
  notInTaskFolder,
  placeInTaskFolder,
  taskFolderPathOf,
} from "#outer/task/composition/task-folder-file"
import {
  type SpaceRuleFile,
  TaskSelection,
  type TaskSelectionSubject,
} from "#outer/task/core/task-selection"
import type {
  SpaceAgentHarness,
  SpaceAgentHarnessModel,
} from "#outer/spaces/space-agent-harnesses"

type TaskVerbControlOperations = {
  readonly cancelTask: (input: {
    readonly taskId: string
    readonly reason: string
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    readonly commandKey: string
  }) => Effect.Effect<TaskView, TaskShellError>
  readonly interruptTask: (input: {
    readonly taskId: string
    readonly reason: string
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    readonly commandKey: string
    readonly requestedAt: string
  }) => Effect.Effect<TaskView, TaskShellError>
  readonly accept: (input: {
    readonly actorTaskId: string
    readonly from?: MessageInput["from"]
    readonly steeredBy?: MessageInput["steeredBy"]
    readonly forwardedFrom?: MessageInput["forwardedFrom"]
    readonly forwarded?: MessageInput["forwarded"]
    readonly forwardedNote?: MessageInput["forwardedNote"]
    readonly passesOnFiles?: MessageInput["passesOnFiles"]
    readonly origin?: MessageInput["origin"]
    readonly asks?: TaskSteeringAsk
    readonly authorityRefs?: ReadonlyArray<string>
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    readonly guidance: string
    readonly taskId: string
    readonly commandKey: string
    readonly requestedAt: string
    readonly files?: ReadonlyArray<MessageFile>
    readonly whenBusy?: TaskWhenBusy
    readonly keepsFiles?: Effect.Effect<void, Error>
    readonly recordsWith?: Effect.Effect<void, Error>
  }) => Effect.Effect<MessageAccepted, TaskShellError>
  readonly queueBeforeStart: (
    input: MessageInput,
  ) => Effect.Effect<void, TaskShellError>
  readonly releaseTasks: (input: {
    readonly taskIds: ReadonlyArray<string>
  }) => Effect.Effect<void, TaskShellError>
  readonly restartTask: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly guidance: string
    readonly commandKey: string
    readonly requestedAt: string
    readonly afterCallResult?: true
  }) => Effect.Effect<void, TaskShellError>
}

type TaskVerbFolderMerges = {
  readonly merge: (
    input: FolderMergeRequest,
  ) => Effect.Effect<FolderMergeOutcome, FolderMergeRefused>
  readonly taskMerges: Effect.Effect<TaskMerges, FolderMergeRefused>
  readonly copyNotes?: (taskId: string) => Effect.Effect<ReadonlyArray<string>>
}

type TaskVerbCopyMerges = {
  readonly paired: Effect.Effect<ReadonlySet<string>>
  readonly ask: CopyMergeAsk["Service"]["ask"]
  readonly computerName: (computerId: string) => Effect.Effect<string>
}

type TaskVerbTriggers = {
  readonly admit: (input: {
    readonly task: TaskView
    readonly trigger: TaskTriggerInput
  }) => Effect.Effect<TaskTrigger, Error>
}

type TaskVerbDependencies = {
  readonly jobs?: DeclaredJobHost["Service"] | undefined
  readonly triggers?: TaskVerbTriggers | undefined
  readonly mcpEventLines?:
    | ((
        task: Pick<TaskView, "identity">,
      ) => Effect.Effect<ReadonlyArray<string>>)
    | undefined
  readonly database?: SqliteGatewayDatabaseService | undefined
  readonly raiseLedger?: RaiseLedger | undefined
  readonly questions?: TaskQuestionDependencies | undefined
  readonly folders?: TaskVerbFolderMerges | undefined
  readonly copyMerges?: TaskVerbCopyMerges | undefined
  readonly copyPlaces?: TaskCopyPlacesApi | undefined
  readonly files?: TaskFilesReader | undefined
  readonly filesEdit?: TaskFilesEditor | undefined
  readonly placeFile?:
    | ((input: {
        readonly taskId: string
        readonly attemptId: string | undefined
        readonly path: string
        readonly bytes: Uint8Array
      }) => Effect.Effect<boolean, Error>)
    | undefined
  readonly checkout?: TaskFilesCheckout | undefined
  readonly pull?: TaskFilesPull | undefined
  readonly fetch?: TaskFilesFetch | undefined
  readonly lines?: TaskFilesLines | undefined
  readonly interactions?: TaskInteractionServiceApi | undefined
  readonly shortIds: TaskShortIdsApi
  readonly requestTasks?: RequestTaskServiceApi | undefined
  readonly configDrafts?: ConfigDraftSubmitApi | undefined
  readonly control?: TaskVerbControlOperations | undefined
  readonly relayTurn?: (
    input: Parameters<typeof relayTaskCommand>[0],
  ) => Effect.Effect<RelayedTaskCommand, Error>
  readonly relayTaskAnswer?: (
    input: Parameters<typeof relayRequestTaskAnswer>[0],
  ) => Effect.Effect<RelayedRequestTaskAnswer, Error>
  readonly graphAdmission: TaskGraphAdmissionServiceApi
  readonly spawnAdmissions: ReturnType<typeof makeKeyedPermits>
  readonly localComputer: LocalComputerIdentity["Service"]
  readonly taskTrees: Pick<TaskAuthorityRepositoryApi, "getRoot">
  readonly kernel: TaskCommandServiceApi
  readonly taskQueries: TaskQueryApi
  readonly subtree?: SpaceSubtreeCommandServiceApi | undefined
  readonly conversations?:
    | Pick<
        ConversationReaderApi,
        | "thread"
        | "threadConversation"
        | "taskConversation"
        | "turn"
        | "latestTurn"
      >
    | undefined
  readonly ranOnCallHarness?:
    | ((task: TaskView) => Effect.Effect<boolean, Error>)
    | undefined
  readonly placeReaches?: PlacesPeerLink["Service"]["reaches"] | undefined
  readonly places?:
    | Pick<
        TaskPlacesApi,
        | "describe"
        | "describeSpace"
        | "gatewayTools"
        | "runningOf"
        | "adoptionPlace"
        | "checkoutIn"
        | "checkedOutPlaces"
        | "syncsSettled"
        | "takeNotes"
        | "copyChanged"
        | "openPort"
        | "discoverListeningPort"
        | "closePort"
        | "portsOf"
        | "keyOf"
        | "nameOf"
        | "ownPlace"
        | "namedVmRefusal"
        | "inUse"
        | "vms"
        | "vmsOfOtherSpaces"
        | "claim"
        | "release"
        | "remoteVmLines"
        | "spareVmLines"
      >
    | undefined
  readonly handles?: HandleServiceApi | undefined
  readonly toolPrograms?: ToolProgramLifecycleRepositoryApi | undefined
  readonly gatewayPorts?: Effect.Effect<ReadonlyArray<number>> | undefined
  readonly harnesses?:
    | ((
        subject: TaskSelectionSubject,
      ) => Effect.Effect<ReadonlyArray<SpaceAgentHarness>, Error>)
    | undefined
  readonly defaultSelection?:
    | ((
        subject: TaskSelectionSubject,
      ) => Effect.Effect<Option.Option<ExecutionSelectionChoice>, Error>)
    | undefined
  readonly ruleFiles?:
    | ((
        subject: TaskSelectionSubject,
      ) => Effect.Effect<ReadonlyArray<SpaceRuleFile>, Error>)
    | undefined
  readonly reactions?: Omit<MessageReactDependencies, "messages"> | undefined
  readonly messages?: MessageSendDependencies | undefined
  readonly defaultRoot?:
    | ((input: {
        readonly spaceId: string
        readonly author: Pick<TaskView, "taskId" | "identity">
      }) => Effect.Effect<Option.Option<DeclaredRoot>, Error>)
    | undefined
  readonly senderAccount?:
    | ((input: {
        readonly personId: string
        readonly spaceId: string
        readonly event: TaskTriggerEvent
      }) => Effect.Effect<Option.Option<DeliverySenderAccount>, Error>)
    | undefined
  readonly deliveredFiles?:
    | ((input: {
        readonly event: TaskTriggerEvent
      }) => Effect.Effect<ReadonlyArray<MessageFile>, Error>)
    | undefined
  readonly queueCreatedTurn?:
    | ((
        input: Parameters<typeof queueCreatedTurn>[0],
      ) => Effect.Effect<CreatedMemberTurn, Error, Crypto.Crypto>)
    | undefined
  readonly recordTurnAuthor?:
    | ((
        input: Parameters<typeof recordTurnAuthor>[0],
      ) => Effect.Effect<void, Error>)
    | undefined
}

function errorFromUnknown(error: unknown) {
  return Predicate.isError(error) ? error : new Error(String(error))
}

function explainedRefusal(
  tool: OuterTaskToolName,
  rawInput?: TaskPublishedToolInvocationInput["arguments"],
) {
  return explainedSchemaRefusal(tool, rawInput)
}

function refusal(message: string) {
  return taskVerbRefusal(message)
}

const UpdateTaskActionArgumentSchema = Schema.Struct({
  action: Schema.String,
})

function verbOf(invocation: TaskPublishedToolInvocationInput) {
  return Option.match(
    Schema.decodeUnknownOption(UpdateTaskActionArgumentSchema)(
      invocation.arguments,
    ),
    {
      onNone: () => invocation.callable.name,
      onSome: ({ action }) => `${invocation.callable.name} ${action}`,
    },
  )
}

function subtreeInvocation(
  invocation: TaskPublishedToolInvocationInput,
): SpaceSubtreeInvocation {
  const toolCallId = invocation.caller.toolCallId
  const processorId = invocation.caller.processorId
  const identity: SpaceSubtreeInvocation = {
    sourceTaskId: invocation.task.taskId,
    attemptId: invocation.caller.attemptId,
    requestedAt: invocation.caller.startedAt,
  }
  const withProcessor =
    processorId === undefined ? identity : { ...identity, processorId }
  return toolCallId ? { ...withProcessor, toolCallId } : withProcessor
}

function awaitingApprovalOutput(
  awaiting: SpaceSubtreeDelegationAwaitingApproval,
) {
  return Schema.encodeEffect(SpaceSubtreeDelegationPendingSchema)(
    awaiting.pending,
  ).pipe(
    Effect.map((output) => ({
      summary: `${awaiting.message} Nothing is created there yet: tell the author it is waiting for that approval and end your turn. This step resumes once it is answered, with the Task admitted or a typed refusal.`,
      evidenceRefs: [],
      output,
    })),
  )
}

function subtreeRefused(input: {
  readonly invocation: TaskPublishedToolInvocationInput
}) {
  return (refused: SpaceSubtreeCommandRefused) =>
    refused.code === TaskBusyRefusalCode
      ? refusal(`${refused.code}: ${refused.message}`)
      : Effect.logWarning(refused.message).pipe(
          Effect.annotateLogs({
            code: "task.verb_refused",
            refusal: refused.code,
            callableName: verbOf(input.invocation),
            taskId: input.invocation.task.taskId,
            attemptId: input.invocation.caller.attemptId,
          }),
          Effect.andThen(refusal(`${refused.code}: ${refused.message}`)),
        )
}

function subtreeValue<A>(
  invocation: TaskPublishedToolInvocationInput,
  run: Effect.Effect<A, SpaceSubtreeCommandRefused>,
): Effect.Effect<A, Error> {
  return run.pipe(
    Effect.catchTag(
      "SpaceSubtreeCommandRefused",
      subtreeRefused({ invocation }),
    ),
  )
}

function runSubtree<A>(input: {
  readonly invocation: TaskPublishedToolInvocationInput
  readonly run: Effect.Effect<
    A,
    | SpaceSubtreeCommandRefused
    | SpaceSubtreeDelegationAwaitingApproval
    | Schema.SchemaError
  >
  readonly output: (
    value: A,
  ) => Effect.Effect<TaskCallableInvocationOutput, Schema.SchemaError>
}): Effect.Effect<TaskCallableInvocationOutput, Error> {
  return input.run.pipe(
    Effect.flatMap(input.output),
    Effect.catchTag(
      "SpaceSubtreeDelegationAwaitingApproval",
      awaitingApprovalOutput,
    ),
    Effect.catchTag("SpaceSubtreeCommandRefused", subtreeRefused(input)),
    Effect.mapError(errorFromUnknown),
  )
}

function namedTaskId(input: {
  readonly invocation: TaskPublishedToolInvocationInput
  readonly taskQueries: TaskQueryApi
  readonly shortIds: TaskShortIdsApi
  readonly text: string
}) {
  return Effect.gen(function* () {
    if (
      yield* input.taskQueries
        .hasTask(input.text)
        .pipe(Effect.mapError(errorFromUnknown))
    )
      return input.text
    const resolved = yield* input.shortIds.resolve({
      spaceIds: [input.invocation.task.identity.spaceId],
      text: input.text,
    })
    return Option.isSome(resolved) ? resolved.value.taskId : input.text
  })
}

function requireControlTarget(input: {
  readonly database: SqliteGatewayDatabaseService | undefined
  readonly invocation: TaskPublishedToolInvocationInput
  readonly operation: "cancel" | "interrupt" | "steer"
  readonly taskQueries: TaskQueryApi
  readonly targetTaskId: string
}) {
  return Effect.gen(function* () {
    const maybeTarget = yield* input.taskQueries
      .getTask(input.targetTaskId)
      .pipe(Effect.mapError(errorFromUnknown))
    if (Option.isNone(maybeTarget))
      return yield* refusal(`Task "${input.targetTaskId}" was not found.`)
    const target = maybeTarget.value
    const caller = personRef(input.invocation.task.identity.personId)
    const targetOwner = yield* input.taskQueries
      .getTaskOwnerBinding(target.taskId)
      .pipe(Effect.mapError(errorFromUnknown))
    if (input.database === undefined)
      return yield* refusal(
        `Control of Task ${target.taskId} is unavailable here.`,
      )
    const control = {
      caller,
      operation: taskControlOperationForVerb(input.operation),
      tenancyOwner: targetOwner?.ownerPrincipal ?? null,
    }
    yield* requireTaskControlAuthorPrincipal({ task: target, ...control }).pipe(
      Effect.andThen(
        input.operation === "steer"
          ? Effect.void
          : requireTaskTreeControlAuthorPrincipal({
              taskId: target.taskId,
              ...control,
            }),
      ),
      Effect.provideService(SqliteGatewayDatabase, input.database),
      Effect.mapError((refused) => new Error(refused.message)),
    )
    return target
  })
}

function controlCommandKey(invocation: TaskPublishedToolInvocationInput) {
  return (targetTaskId: string) =>
    `task-control:${invocation.caller.attemptId}:${verbOf(invocation)}:${targetTaskId}`
}

function messageCommandKey(
  invocation: TaskPublishedToolInvocationInput,
  targetTaskId: string,
  said: Pick<
    Schema.Schema.Type<typeof TaskTurnInputSchema>,
    "text" | "forward"
  >,
) {
  return Effect.gen(function* () {
    const toolCallId = invocation.caller.toolCallId
    const message =
      toolCallId !== undefined
        ? toolCallId
        : `text:${yield* sha256Hex([said.text ?? "", ...(said.forward ?? [])])}`
    return `${controlCommandKey(invocation)(targetTaskId)}:${message}`
  })
}

function verbOnTheComputerThatHolds(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  input: {
    readonly target: TaskView
    readonly kind: "task.cancel" | "task.settle"
    readonly reason: string
  },
) {
  return Effect.gen(function* () {
    const relayTurn = deps.relayTurn
    if (relayTurn === undefined)
      return Option.none<TaskCallableInvocationOutput>()
    const { target } = input
    const holder = yield* taskGoesTo({
      taskId: target.taskId,
      spaceId: target.spaceRef.spaceId,
    }).pipe(
      Effect.provideService(LocalComputerIdentity, deps.localComputer),
      Effect.mapError(errorFromUnknown),
    )
    if (Option.isNone(holder))
      return Option.none<TaskCallableInvocationOutput>()
    const relayed = yield* relayTurn({
      person: personRef(invocation.task.identity.personId),
      rootId: target.rootRef.taskId,
      taskId: target.taskId,
      spaceId: target.spaceRef.spaceId,
      sentBy: "runtime",
      command: {
        schemaVersion: TASK_VERB_COMMAND_SCHEMA_VERSION,
        commandId: `${input.kind}:${invocation.task.taskId}:${target.taskId}:${invocation.caller.attemptId}`,
        taskId: target.taskId,
        kind: input.kind,
        reason: input.reason,
      },
      holderComputerId: holder.value,
    })
    if (relayed.kind === "decided" && relayed.result.kind === "refused")
      return yield* refusal(`${relayed.result.code}: ${relayed.result.message}`)
    const verb = input.kind === "task.cancel" ? "Canceled" : "Settled"
    return Option.some({
      summary:
        relayed.kind === "decided"
          ? `${verb} Task ${target.taskId} on the computer that holds it.`
          : `Task ${target.taskId} is ${input.kind === "task.cancel" ? "canceled" : "settled"} once the computer that holds it answers.`,
      evidenceRefs: [],
      output: {
        taskId: target.taskId,
        status: target.status,
        relayed: relayed.kind,
      },
    } satisfies TaskCallableInvocationOutput)
  })
}

function controlTask(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  mode: "cancel" | "interrupt",
  args: Schema.Schema.Type<typeof TaskControlInputSchema>,
) {
  return Effect.gen(function* () {
    const subtree = deps.subtree
    if (
      args.taskId !== undefined &&
      subtree !== undefined &&
      (yield* actsForPerson(deps, invocation, args.taskId))
    ) {
      const request = { taskId: args.taskId, reason: args.reason }
      const identity = subtreeInvocation(invocation)
      if (mode === "cancel") {
        const elsewhere = yield* verbOnTheComputerThatHolds(deps, invocation, {
          target: yield* personControlTarget(
            subtree,
            invocation,
            args.taskId,
            "cancel",
          ),
          kind: "task.cancel",
          reason: args.reason,
        })
        if (Option.isSome(elsewhere)) return elsewhere.value
      }
      return yield* runSubtree({
        invocation,
        run:
          mode === "cancel"
            ? subtree.cancelTask({ ...identity, request })
            : subtree.interruptTask({ ...identity, request }),
        output: subtreeCommandOutput,
      })
    }
    const targetTaskId =
      args.taskId === undefined
        ? invocation.task.taskId
        : yield* namedTaskId({ ...deps, invocation, text: args.taskId })
    const target = yield* requireControlTarget({
      database: deps.database,
      invocation,
      operation: mode,
      taskQueries: deps.taskQueries,
      targetTaskId,
    })
    if (
      mode === "interrupt" &&
      target.attempts.length === 0 &&
      target.standing !== true
    )
      return yield* new TaskStopRefusedError({
        reason: "not_started",
        taskId: target.taskId,
        message: `Task ${target.taskId} has not started any Attempt, so there is nothing to stop; cancel it instead.`,
      })
    if (mode === "cancel" && target.taskId !== invocation.task.taskId) {
      const elsewhere = yield* verbOnTheComputerThatHolds(deps, invocation, {
        target,
        kind: "task.cancel",
        reason: args.reason,
      })
      if (Option.isSome(elsewhere)) return elsewhere.value
    }
    if (deps.control === undefined)
      return yield* refusal(
        `${verbOf(invocation)} requires the scheduler's control authority.`,
      )
    const requestedAt = invocation.caller.startedAt
    const updated = yield* withDatabaseToolDecision({
      taskId: target.taskId,
      output: Effect.gen(function* () {
        const changed = yield* deps.taskQueries
          .getTask(target.taskId)
          .pipe(Effect.mapError(errorFromUnknown))
        if (Option.isNone(changed))
          return yield* Effect.fail(
            new Error("The stopped Task's projection is unavailable."),
          )
        return {
          summary:
            mode === "cancel"
              ? `Canceled Task ${target.taskId}.`
              : `Stopped Task ${target.taskId}.`,
          evidenceRefs: [],
          output: { status: changed.value.status, taskId: target.taskId },
        }
      }),
      operation: (mode === "cancel"
        ? deps.control.cancelTask({
            taskId: target.taskId,
            reason: args.reason,
            commandKey: controlCommandKey(invocation)(target.taskId),
          })
        : deps.control.interruptTask({
            taskId: target.taskId,
            reason: args.reason,
            commandKey: controlCommandKey(invocation)(target.taskId),
            requestedAt,
          })
      ).pipe(Effect.mapError(errorFromUnknown)),
    })
    return {
      summary:
        mode === "cancel"
          ? `Canceled Task ${updated.taskId}.`
          : `Stopped Task ${updated.taskId}.`,
      evidenceRefs: [],
      output: {
        status: updated.status,
        taskId: updated.taskId,
      },
    }
  })
}

function personControlTarget(
  subtree: SpaceSubtreeCommandServiceApi,
  invocation: TaskPublishedToolInvocationInput,
  taskId: string,
  operation: "steer" | "cancel",
) {
  return subtree
    .controlTarget({
      ...subtreeInvocation(invocation),
      operation,
      request: { taskId },
    })
    .pipe(
      Effect.catchTag("SpaceSubtreeCommandRefused", (refused) =>
        refusal(`${refused.code}: ${refused.message}`),
      ),
    )
}

function toldWith<A>(output: A, notices: ReadonlyArray<string>): A {
  return notices.length === 0 ||
    !Predicate.isObject(output) ||
    !("summary" in output) ||
    !Predicate.isString(output.summary)
    ? output
    : { ...output, summary: [output.summary, ...notices].join(" ") }
}

function turnTask(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof TaskTurnInputSchema>,
) {
  const told: Array<string> = []
  return Effect.gen(function* () {
    const whenBusy = args.whenBusy
    const interrupt = args.interrupt === true
    const note = args.text
    const toConversation = args.taskId === SPACE_CONVERSATION_TARGET
    if (interrupt) {
      if (whenBusy === "followUp" || whenBusy === "reject")
        return yield* refusal(
          "tools.tasks.update action message with interrupt cannot be combined with whenBusy followUp or reject.",
        )
      if (args.taskId === undefined || toConversation)
        return yield* refusal(
          "tools.tasks.update action message with interrupt must name another Task in taskId.",
        )
    }
    if (toConversation && args.runsAs !== "sender")
      return yield* refusal(
        `tools.tasks.update names ${SPACE_CONVERSATION_TARGET} only with runsAs sender: it is the conversation of the person who sent the delivery this Attempt started with.`,
      )
    if (note === undefined) {
      if (args.forward === undefined || args.forward.length === 0)
        return yield* refusal(
          "tools.tasks.update action message takes text, or forward with the Message ids of the person's messages.",
        )
      if (args.files !== undefined || args.runsAs !== undefined)
        return yield* refusal(
          `tools.tasks.update action message with ${args.files === undefined ? "runsAs" : "files"} takes text.`,
        )
    }
    const forwarded = yield* forwardedOf(deps, invocation, args.forward)
    if (args.taskId !== undefined && args.runsAs === undefined) {
      const elsewhere = yield* turnOnTheComputerThatHolds(
        deps,
        invocation,
        args,
        forwarded,
      )
      if (elsewhere !== undefined) return elsewhere
    }
    if (
      args.taskId !== undefined &&
      args.runsAs === undefined &&
      deps.subtree !== undefined &&
      (yield* actsForPerson(deps, invocation, args.taskId))
    ) {
      const subtree = deps.subtree
      const target = args.taskId
      const identity = subtreeInvocation(invocation)
      if (interrupt) {
        const targetView = yield* personControlTarget(
          subtree,
          invocation,
          target,
          "cancel",
        )
        if (targetView.taskId === invocation.task.taskId)
          return yield* refusal(
            "A Task cannot interrupt itself with tools.tasks.update action message.",
          )
        if (targetView.status === "running")
          yield* runSubtree({
            invocation,
            run: subtree.interruptTask({
              ...identity,
              request: {
                taskId: target,
                reason: note ?? "Interrupted to deliver message.",
              },
            }),
            output: subtreeCommandOutput,
          })
      }
      const {
        files,
        keep: keepFiles,
        notices,
      } = yield* namedFilesOf({
        deps,
        sender: invocation.task,
        attemptId: sourceAttemptOf(invocation),
        files: args.files,
      })
      told.push(...notices)
      const steer = (request: SpaceSubtreeSteerTaskInput) =>
        runSubtree({
          invocation,
          run: subtree.steerTask({
            ...identity,
            request: {
              ...request,
              ...(whenBusy === undefined ? {} : { whenBusy }),
            },
            keepsFiles: keepFiles,
          }),
          output: subtreeCommandOutput,
        })
      const [firstForwarded] = forwarded
      if (firstForwarded !== undefined) {
        const request: Types.Mutable<SpaceSubtreeSteerTaskInput> = {
          taskId: target,
          guidance: forwarded.map((turn) => turn.text).join("\n\n"),
          files: messageFilesNamedApart([
            ...forwarded.flatMap((turn) => turn.files),
            ...files,
          ]),
          forwardedFrom: firstForwarded.from,
        }
        if (forwarded.length > 1)
          request.forwarded = forwarded.map((turn) => ({
            from: turn.from,
            text: turn.text,
          }))
        if (note !== undefined) request.forwardedNote = note
        return yield* steer(request)
      }
      if (note === undefined)
        return yield* refusal(
          "tools.tasks.update action message had nothing to forward.",
        )
      return yield* steer({
        taskId: target,
        guidance: note,
        files,
      })
    }
    const conversationSender = toConversation
      ? yield* deliverySender(deps, invocation)
      : undefined
    const targetTaskId =
      args.taskId === undefined
        ? invocation.task.taskId
        : conversationSender !== undefined
          ? yield* senderConversation(deps, invocation, conversationSender)
          : yield* namedTaskId({ ...deps, invocation, text: args.taskId })
    if (interrupt && targetTaskId === invocation.task.taskId)
      return yield* refusal(
        "A Task cannot interrupt itself with tools.tasks.update action message.",
      )
    const target = yield* requireControlTarget({
      database: deps.database,
      invocation,
      operation: interrupt ? "interrupt" : "steer",
      taskQueries: deps.taskQueries,
      targetTaskId,
    })
    const forwardedHere = forwarded.find(
      (turn) => turn.from.taskId === target.taskId,
    )
    if (forwardedHere !== undefined)
      return yield* refusal(
        `forward_same_conversation: message ${forwardedHere.from.turnId} was sent in ${target.taskId}, so forwarding it there would post it a second time. Nothing was sent. Name the Task it is for in taskId; tools.tasks.search marks the conversation itself with conversation: true.`,
      )
    if (
      conversationSender !== undefined &&
      conversationSender.account.personId !== target.identity.personId
    )
      return yield* refusal(
        `no_conversation_for_sender: the Space's conversation ${target.taskId} is shared and does not run as the sender of arrival ${conversationSender.delivery.arrivalId}, so their message cannot be their own turn there.`,
      )
    if (deps.control === undefined)
      return yield* refusal(
        `${verbOf(invocation)} requires the scheduler's steering authority.`,
      )
    const forSomeoneElse =
      target.identity.personId !== invocation.task.identity.personId &&
      (yield* inGroupConversation(deps, invocation.task))
    if (
      forSomeoneElse &&
      !(yield* speakersThisTurn(deps, invocation)).has(target.identity.personId)
    )
      return yield* refusal(
        `group_message_current: Task ${target.taskId} acts for someone you are not answering now. In a group conversation you send a Task a message only while you answer a message of the person it acts for. Nothing was sent.`,
      )
    const sender =
      conversationSender ??
      (args.runsAs === "sender"
        ? yield* messageSender(deps, invocation, target)
        : undefined)
    const {
      files: named,
      keep: keepFiles,
      notices,
    } = yield* namedFilesOf({
      deps,
      sender: invocation.task,
      attemptId: sourceAttemptOf(invocation),
      files: args.files,
    })
    told.push(...notices)
    const handedWithMessage =
      forwarded.length > 0
        ? messageFilesNamedApart([
            ...forwarded.flatMap((turn) => turn.files),
            ...named,
          ])
        : messageFilesNamedApart([
            ...(yield* filesOfDelivery(deps, invocation)),
            ...named,
          ])
    const commandKey =
      args.key === undefined
        ? yield* messageCommandKey(invocation, target.taskId, args)
        : `task-message:${invocation.task.taskId}:${args.key}`
    if (interrupt && target.status === "running")
      yield* deps.control
        .interruptTask({
          taskId: target.taskId,
          reason: note ?? "Interrupted to deliver message.",
          commandKey: `${commandKey}:interrupt`,
          requestedAt: invocation.caller.startedAt,
        })
        .pipe(Effect.mapError(errorFromUnknown))
    const [firstForwarded] = forwarded
    const guidance =
      firstForwarded !== undefined
        ? forwarded.map((turn) => turn.text).join("\n\n")
        : note
    if (guidance === undefined)
      return yield* refusal(
        "tools.tasks.update action message had nothing to forward.",
      )
    const steer: Types.Mutable<
      Parameters<TaskVerbControlOperations["accept"]>[0]
    > = {
      actorTaskId: invocation.task.taskId,
      authorityRefs: invocation.authorityRefs,
      evidenceRefs: [],
      guidance,
      taskId: target.taskId,
      commandKey,
      requestedAt: invocation.caller.startedAt,
    }
    if (handedWithMessage.length > 0) steer.files = handedWithMessage
    if (firstForwarded !== undefined) {
      steer.steeredBy = {
        kind: "person",
        personId:
          forwarded.at(-1)?.personId ?? invocation.task.identity.personId,
      }
      steer.forwardedFrom = firstForwarded.from
      if (forwarded.length > 1)
        steer.forwarded = forwarded.map((turn) => ({
          from: turn.from,
          text: turn.text,
        }))
      if (note !== undefined) steer.forwardedNote = note
    } else if (forSomeoneElse)
      steer.steeredBy = { kind: "runtime", personId: target.identity.personId }
    if (sender !== undefined) {
      steer.steeredBy = { kind: "person", personId: sender.account.personId }
      steer.from = channelSender({
        delivery: sender.delivery,
        personId: sender.account.personId,
      })
      steer.origin = {
        kind: "user",
        personId: sender.account.personId,
        source: "steer",
        occurredAt: invocation.caller.startedAt,
        metadata: { [TYPED_BY_PERSON_KEY]: true },
      }
    }
    if (whenBusy !== undefined) steer.whenBusy = whenBusy
    const sent = (accepted: string) => messageSent({ deps, target, accepted })
    const database = deps.database
    if (database === undefined)
      return yield* refusal(
        `${verbOf(invocation)} needs this computer's Task database.`,
      )
    const turnId = yield* taskSteeringTurnId({
      taskId: target.taskId,
      commandKey,
    }).pipe(Effect.mapError(errorFromUnknown))
    const recordAuthor = deps.recordTurnAuthor
    steer.keepsFiles = keepFiles
    if (sender !== undefined && recordAuthor !== undefined)
      steer.recordsWith = recordAuthor({
        task: target,
        turnId,
        submissionKey: commandKey,
        author: personRef(sender.account.personId),
      })
    const accepted = yield* withDatabaseToolDecision({
      taskId: target.taskId,
      output: turnPlacement({ taskId: target.taskId, turnId }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(errorFromUnknown),
        Effect.flatMap(sent),
      ),
      operation: deps.control
        .accept(steer)
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof TaskSteeringRefusedError &&
            (cause.reason === TaskBusyRefusalCode ||
              cause.reason === "task_settled")
              ? new Error(
                  cause.reason === "task_settled"
                    ? `${cause.reason}: ${cause.message} To carry on from it, use tools.tasks.create with a node's continues.`
                    : `${cause.reason}: ${cause.message}`,
                )
              : errorFromUnknown(cause),
          ),
        ),
    })
    if (sender !== undefined && accepted.kind === "started")
      yield* notePersonStart([target.taskId])
    return yield* sent(accepted.kind)
  }).pipe(
    Effect.scoped,
    Effect.map((output) => toldWith(output, told)),
  )
}

function messageSent(input: {
  readonly deps: TaskVerbDependencies
  readonly target: TaskView
  readonly accepted: string
}) {
  const { deps, target, accepted } = input
  return Effect.gen(function* () {
    const changed = yield* deps.taskQueries
      .getTask(target.taskId)
      .pipe(Effect.mapError(errorFromUnknown))
    if (Option.isNone(changed))
      return yield* Effect.fail(
        new Error("The message Task's projection is unavailable."),
      )
    const priorEvidenceIds = new Set(
      target.evidenceRefs.map((ref) => ref.evidenceId),
    )
    const evidenceRefs = changed.value.evidenceRefs.filter(
      (ref) => !priorEvidenceIds.has(ref.evidenceId),
    )
    return {
      summary: `Sent a turn to Task ${target.taskId}.`,
      evidenceRefs,
      output: {
        evidenceRefs,
        status: changed.value.status,
        taskId: target.taskId,
        accepted,
      },
    }
  })
}

function turnOnTheComputerThatHolds(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof TaskTurnInputSchema>,
  forwarded: ReadonlyArray<ForwardedTurn>,
) {
  return Effect.gen(function* () {
    if (args.taskId === undefined || deps.relayTurn === undefined)
      return undefined
    const relayTurn = deps.relayTurn
    const named = yield* namedTaskId({
      ...deps,
      invocation,
      text: args.taskId,
    })
    if (named === invocation.task.taskId) return undefined
    const target =
      deps.subtree !== undefined &&
      (yield* actsForPerson(deps, invocation, args.taskId))
        ? yield* personControlTarget(
            deps.subtree,
            invocation,
            args.taskId,
            "steer",
          )
        : yield* requireControlTarget({
            database: deps.database,
            invocation,
            operation: "steer",
            taskQueries: deps.taskQueries,
            targetTaskId: named,
          })
    if (target.settlement?.lifecycle === "terminal") return undefined
    const taskId = target.taskId
    const holder = yield* taskGoesTo({
      taskId,
      spaceId: target.spaceRef.spaceId,
    }).pipe(
      Effect.provideService(LocalComputerIdentity, deps.localComputer),
      Effect.mapError(errorFromUnknown),
    )
    if (Option.isNone(holder)) return undefined
    if (args.interrupt === true)
      return yield* refusal(
        `interrupt_not_relayed: Task ${taskId} is held on another computer; send a normal message or stop it there.`,
      )
    const {
      files,
      keep: keepFiles,
      notices,
    } = yield* namedFilesOf({
      deps,
      sender: invocation.task,
      attemptId: sourceAttemptOf(invocation),
      files: args.files,
    })
    const commandKey =
      args.key === undefined
        ? yield* messageCommandKey(invocation, taskId, args)
        : `task-message:${invocation.task.taskId}:${args.key}`
    const relay = (input: {
      readonly commandId: string
      readonly sentBy: "person" | "runtime"
      readonly personId: string
      readonly text: string
      readonly fromTask: NonNullable<
        Extract<TaskVerbCommand, { readonly kind: "task.turn" }>["fromTask"]
      >
    }) =>
      Effect.gen(function* () {
        const relayed = yield* relayTurn({
          person: personRef(input.personId),
          rootId: target.rootRef.taskId,
          taskId,
          spaceId: target.spaceRef.spaceId,
          sentBy: input.sentBy,
          command: {
            schemaVersion: TASK_VERB_COMMAND_SCHEMA_VERSION,
            commandId: input.commandId,
            taskId,
            kind: "task.turn",
            text: input.text,
            ...(args.whenBusy === undefined ? {} : { whenBusy: args.whenBusy }),
            fromTask: input.fromTask,
          },
          holderComputerId: holder.value,
        })
        if (relayed.kind === "decided" && relayed.result.kind === "refused")
          return yield* refusal(
            `${relayed.result.code}: ${relayed.result.message}`,
          )
        return relayed
      })
    const forwardedHere = forwarded.find((turn) => turn.from.taskId === taskId)
    if (forwardedHere !== undefined)
      return yield* refusal(
        `forward_same_conversation: message ${forwardedHere.from.turnId} was sent in ${taskId}, so forwarding it there would post it a second time. Nothing was sent. Name the Task it is for in taskId; tools.tasks.search marks the conversation itself with conversation: true.`,
      )
    yield* keepFiles
    const note = args.text
    const answer = (relayed: RelayedTaskCommand | undefined) =>
      toldWith(
        {
          summary:
            relayed?.kind === "decided"
              ? `Sent a turn to Task ${taskId}.`
              : `The turn for Task ${taskId} waits for the computer that holds it, and reaches the Task once that computer answers.`,
          evidenceRefs: [],
          output: {
            evidenceRefs: [],
            status: target.status,
            taskId,
            accepted: "queued",
          },
        } satisfies TaskCallableInvocationOutput,
        notices,
      )
    const [firstForwarded] = forwarded
    if (firstForwarded !== undefined) {
      const fromTask: Types.Mutable<
        NonNullable<
          Extract<TaskVerbCommand, { readonly kind: "task.turn" }>["fromTask"]
        >
      > = {
        taskId: invocation.task.taskId,
        forwardedFrom: firstForwarded.from,
        files: messageFilesNamedApart([
          ...forwarded.flatMap((turn) => turn.files),
          ...files,
        ]),
      }
      if (forwarded.length > 1)
        fromTask.forwarded = forwarded.map((turn) => ({
          from: turn.from,
          text: turn.text,
        }))
      if (note !== undefined) fromTask.forwardedNote = note
      return answer(
        yield* relay({
          commandId: commandKey,
          sentBy: "person",
          personId:
            forwarded.at(-1)?.personId ?? invocation.task.identity.personId,
          text: forwarded.map((turn) => turn.text).join("\n\n"),
          fromTask,
        }),
      )
    }
    if (note === undefined)
      return yield* refusal(
        "tools.tasks.update action message had nothing to forward.",
      )
    const fromTask: Types.Mutable<
      NonNullable<
        Extract<TaskVerbCommand, { readonly kind: "task.turn" }>["fromTask"]
      >
    > = { taskId: invocation.task.taskId }
    if (files.length > 0) fromTask.files = files
    return answer(
      yield* relay({
        commandId: commandKey,
        sentBy: "runtime",
        personId: invocation.task.identity.personId,
        text: note,
        fromTask,
      }),
    )
  })
}

function senderConversation(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  sender: Effect.Success<ReturnType<typeof deliverySender>>,
) {
  return Effect.gen(function* () {
    if (sender.delivery.chat !== "direct")
      return yield* refusal(
        `conversation_takes_direct_chats: arrival ${sender.delivery.arrivalId} came in a chat other people read, so it stays out of the Space's conversation.`,
      )
    const resolve = deps.messages?.spaceConversation
    const taskId =
      resolve === undefined || Option.isNone(resolve)
        ? undefined
        : yield* resolve.value({
            spaceId: invocation.task.identity.spaceId,
            personId: sender.account.personId,
          })
    if (taskId === undefined)
      return yield* refusal(
        `no_conversation_for_sender: this Space has no conversation for the sender of arrival ${sender.delivery.arrivalId}, so their message cannot be their own turn there.`,
      )
    return taskId
  })
}

function messageSender(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  target: Pick<TaskView, "taskId" | "identity">,
) {
  return Effect.gen(function* () {
    const sender = yield* deliverySender(deps, invocation)
    if (sender.account.personId !== target.identity.personId)
      return yield* refusal(
        `sender_not_task_person: Task ${target.taskId} does not run as the sender of arrival ${sender.delivery.arrivalId}, so their message reaches it only as your own message.`,
      )
    return sender
  })
}

function deliverySender(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const triggered = yield* triggerDelivery(deps, invocation)
    if (triggered === undefined)
      return yield* refusal(
        "sender_turn_without_delivery: only a trigger Attempt sends a message as its delivery's sender, for the delivery it started with.",
      )
    const sender = yield* (
      deps.senderAccount ??
      (() => Effect.succeed(Option.none<DeliverySenderAccount>()))
    )({
      personId: triggered.triggerTask.identity.personId,
      spaceId: triggered.triggerTask.identity.spaceId,
      event: triggered.event,
    })
    if (Option.isNone(sender))
      return yield* refusal(
        `sender_not_linked: the sender of arrival ${triggered.delivery.arrivalId} is not an identity the author of Task ${invocation.task.taskId} or one member of its Space linked, so their message is content the Task reads, never their turn.`,
      )
    return { account: sender.value, delivery: triggered.delivery }
  })
}

function inGroupConversation(
  deps: TaskVerbDependencies,
  creator: Pick<TaskView, "taskId" | "rootRef">,
) {
  return Effect.gen(function* () {
    if (
      deps.database === undefined ||
      creator.taskId !== creator.rootRef.taskId
    )
      return false
    return Option.isSome(
      yield* groupConversationOf(creator.rootRef.taskId).pipe(
        Effect.provideService(SqliteGatewayDatabase, deps.database),
        Effect.mapError(errorFromUnknown),
      ),
    )
  })
}

function turnsTakenThisTurn(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    if (deps.database === undefined) return new Set<string>()
    const rows = yield* deps.database.db
      .select({ ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, invocation.task.taskId),
          eq(executionInputs.kind, "turn"),
          eq(executionInputs.state, "consumed"),
          eq(executionInputs.attemptId, invocation.caller.attemptId),
        ),
      )
      .all()
      .pipe(Effect.mapError(errorFromUnknown))
    return new Set(rows.map((row) => row.ref))
  })
}

function speakersThisTurn(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const speakers = new Set<string>()
    if (deps.conversations === undefined) return speakers
    for (const turnId of yield* turnsTakenThisTurn(deps, invocation)) {
      const found = yield* deps.conversations
        .turn({ taskId: invocation.task.taskId, turnId })
        .pipe(Effect.orElseSucceed(() => undefined))
      if (found !== undefined && found.entry.author.kind === "person")
        speakers.add(found.entry.author.person.contextIdentityId)
    }
    return speakers
  })
}

function groupDependenciesStayHome(input: {
  readonly deps: TaskVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly trees: ReadonlyArray<TaskCreateNode>
}) {
  return Effect.gen(function* () {
    for (const { node } of flattenTaskCreateTrees(input.trees))
      for (const dependency of node.dependsOn ?? []) {
        if (!("taskId" in dependency)) continue
        const taskId = yield* namedTaskId({
          ...input.deps,
          invocation: input.invocation,
          text: dependency.taskId,
        })
        const upstream = yield* input.deps.taskQueries
          .getTask(taskId)
          .pipe(Effect.mapError(errorFromUnknown))
        if (
          Option.isNone(upstream) ||
          upstream.value.rootRef.taskId !== input.invocation.task.rootRef.taskId
        )
          return yield* refusal(
            `group_dependency_elsewhere: node ${node.key} waits on Task ${dependency.taskId}, which is not in this group conversation. A group conversation's Tasks wait only on Tasks in it. Nothing was created.`,
          )
      }
    return true
  })
}

function groupActsFor(input: {
  readonly trees: ReadonlyArray<TaskCreateNode>
  readonly forwardedByKey: ReadonlyMap<string, ReadonlyArray<ForwardedTurn>>
  readonly taken: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const actsFor = new Map<string, string>()
    const anchors = new Map<string, string>()
    for (const tree of input.trees) {
      const nodes = flattenTaskCreateTrees([tree])
      if (nodes.some(({ node }) => node.triggers !== undefined))
        return yield* refusal(
          `group_recurring: node ${tree.key} has triggers, and a group conversation does not create recurring Tasks yet. Tell the person so. Nothing was created.`,
        )
      const keys = nodes.map(({ node }) => node.key)
      const forwarded = keys.flatMap(
        (key) => input.forwardedByKey.get(key) ?? [],
      )
      const stale = forwarded.find((turn) => !input.taken.has(turn.from.turnId))
      if (stale !== undefined)
        return yield* refusal(
          `group_forward_current: node ${tree.key} forwards message ${stale.from.turnId}, which is not one you are answering now. In a group conversation a Task acts for someone only through a message of theirs that this turn of yours took in, so ask them to write again for later work. Nothing was created.`,
        )
      const people = new Set(
        keys.flatMap((key) =>
          (input.forwardedByKey.get(key) ?? []).flatMap((turn) =>
            turn.personId === undefined ? [] : [turn.personId],
          ),
        ),
      )
      const [person, ...others] = people
      if (person === undefined)
        return yield* refusal(
          `group_forward_required: this is a group conversation, so each Task you create acts for the one person who asked for it, and you name that person by forwarding their message. Give node ${tree.key} forward with the Message id of the message it acts on; for follow-up work, forward the message that asked for it. Nothing was created.`,
        )
      if (others.length > 0)
        return yield* refusal(
          `group_one_person: node ${tree.key} forwards messages from more than one person. A Task acts for one person, so create one Task for each person's request. Nothing was created.`,
        )
      for (const key of keys) actsFor.set(key, person)
      const anchor = forwarded.filter((turn) => turn.personId === person).at(-1)
        ?.from.turnId
      if (anchor !== undefined) anchors.set(tree.key, anchor)
    }
    return { actsFor, anchors }
  })
}

function forwardedOf(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  turnIds: ReadonlyArray<string> | undefined,
) {
  if (turnIds === undefined) return Effect.succeed([])
  if (deps.conversations === undefined)
    return refusal(
      "forward_unavailable: this computer cannot read the conversation the forwarded messages are in, so nothing was sent.",
    )
  return forwardedTurns({
    conversations: deps.conversations,
    taskIds: [
      ...new Set([invocation.task.taskId, invocation.task.rootRef.taskId]),
    ],
    turnIds,
  }).pipe(Effect.mapError((missing) => new Error(missing.message)))
}

function inOwnRoot(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  text: string,
) {
  return namedTaskId({ ...deps, invocation, text }).pipe(
    Effect.flatMap((taskId) =>
      deps.taskQueries.getTask(taskId).pipe(Effect.mapError(errorFromUnknown)),
    ),
    Effect.map((found) =>
      Option.exists(
        found,
        (task) => task.rootRef.taskId === invocation.task.rootRef.taskId,
      ),
    ),
  )
}

function actsForPerson(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  taskId: string,
) {
  return Effect.gen(function* () {
    return (
      !(yield* inOwnRoot(deps, invocation, taskId)) &&
      (yield* isConversationTurn(deps, invocation))
    )
  })
}

function isConversationTurn(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    if (deps.subtree === undefined || deps.database === undefined) return false
    return Option.exists(
      yield* conversationRootOf(invocation.task.rootRef.taskId).pipe(
        Effect.provideService(SqliteGatewayDatabase, deps.database),
        Effect.mapError(errorFromUnknown),
      ),
      (root) => root.declaration.default === true,
    )
  })
}

function aboveTarget(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  text: string,
) {
  return Effect.gen(function* () {
    const found = yield* deps.taskQueries
      .getTask(yield* namedTaskId({ ...deps, invocation, text }))
      .pipe(Effect.mapError(errorFromUnknown))
    if (Option.isNone(found))
      return yield* refusal(`Task "${text}" was not found.`)
    const target = found.value
    if (yield* isBelow(deps, target, invocation.task.taskId)) return target
    if (yield* actsForPerson(deps, invocation, target.taskId)) {
      yield* requireControlTarget({
        database: deps.database,
        invocation,
        operation: "steer",
        taskQueries: deps.taskQueries,
        targetTaskId: target.taskId,
      })
      return target
    }
    return yield* refusal(
      `not_authorized: Task ${target.taskId} is not below you, so only it, a Task above it or its person may merge or settle it.`,
    )
  })
}

function isBelow(
  deps: TaskVerbDependencies,
  task: TaskView,
  ancestorTaskId: string,
) {
  return Effect.gen(function* () {
    const seen = new Set<string>([task.taskId])
    let parentTaskId = parentTaskIdOf(task)
    while (parentTaskId !== undefined && !seen.has(parentTaskId)) {
      if (parentTaskId === ancestorTaskId) return true
      seen.add(parentTaskId)
      const parent = yield* deps.taskQueries
        .getTask(parentTaskId)
        .pipe(Effect.mapError(errorFromUnknown))
      if (Option.isNone(parent)) return false
      parentTaskId = parentTaskIdOf(parent.value)
    }
    return false
  })
}

function copyHoldersOf(
  deps: TaskVerbDependencies,
  task: Pick<TaskView, "taskId" | "attempts">,
) {
  return Effect.gen(function* () {
    const database = deps.database
    if (database === undefined || deps.copyMerges === undefined) return []
    const here = (yield* deps.localComputer.current()).computerId
    const children = yield* workspaceChildIds({
      database,
      parentTaskId: task.taskId,
    })
    const helpers = yield* Effect.forEach(children, (taskId) =>
      deps.taskQueries.getTask(taskId),
    )
    const holders = new Set<string>()
    for (const view of [
      task,
      ...helpers.flatMap((helper) => Option.toArray(helper)),
    ]) {
      const brought = yield* copiesBroughtFrom(view.taskId)
      for (const attempt of view.attempts) {
        const host = attempt.place?.host?.computerId
        if (host === undefined) continue
        const came = brought.find((entry) => entry.computerId === host)
        const carried = came?.attempts.find(
          (covered) => covered.attemptId === attempt.attemptId,
        )?.carried
        const changedThere = (attempt.settlement?.copies ?? []).filter(
          (copy) => copy.computerId === host && copy.sealedVersionId !== null,
        )
        if (
          came === undefined ||
          came.heldBack.length > 0 ||
          carried === undefined ||
          attempt.settlement === undefined ||
          changedThere.some((copy) => !carried.includes(copy.folderId))
        )
          holders.add(host)
      }
    }
    holders.delete(here)
    if (holders.size === 0) return []
    const paired = yield* deps.copyMerges.paired
    return [...holders].filter((computerId) => paired.has(computerId))
  }).pipe(Effect.mapError(errorFromUnknown))
}

function elsewhereLine(input: {
  readonly computer: string
  readonly whose: string
  readonly copy: string
  readonly decided: Result.Result<
    Option.Option<CopyMergeResult>,
    CopyMergeAskError
  >
}) {
  const changes = `${input.whose} changes in ${input.copy} copy on ${input.computer}`
  const Changes = `${changes.charAt(0).toUpperCase()}${changes.slice(1)}`
  if (Result.isFailure(input.decided))
    return `${Changes} could not be sent there: ${input.decided.failure.message}`
  if (Option.isNone(input.decided.success))
    return `${Changes} merge once ${input.computer} answers; the merge waits there.`
  const decided = input.decided.success.value
  const paths = (
    entries: ReadonlyArray<{ readonly paths: ReadonlyArray<string> }>,
  ) => entries.flatMap((entry) => entry.paths).join(", ")
  if (decided.kind === "merged") return `Merged ${changes} into the folders.`
  if (decided.kind === "conflict")
    return `${Changes} clash with newer changes in the folder at ${paths(decided.conflicts)}; nothing merged from there.`
  if (decided.kind === "clean")
    return `${Changes} merge cleanly: ${paths(decided.changes)}.`
  if (decided.kind === "dropped")
    return `Dropped ${changes}: ${paths(decided.changes)}.`
  return decided.code === "not_waiting"
    ? null
    : `${Changes} did not merge: ${decided.message}`
}

function mergeElsewhere(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  input: Omit<Parameters<typeof askElsewhere>[2], "action">,
) {
  return askElsewhere(deps, invocation, { ...input, action: "merge" })
}

function askElsewhere(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  input: {
    readonly task: Pick<TaskView, "taskId" | "identity">
    readonly holders: ReadonlyArray<string>
    readonly own: boolean
    readonly action: "merge" | "drop"
    readonly paths?: ReadonlyArray<string> | undefined
    readonly preview?: boolean | undefined
    readonly resolutions?: FolderMergeRequest["resolutions"]
    readonly options?: GatewayJsonObject | null | undefined
  },
) {
  return Effect.gen(function* () {
    const copyMerges = deps.copyMerges
    if (copyMerges === undefined || input.holders.length === 0) return []
    const owner = (yield* deps.taskQueries.getTaskOwnerBinding(
      input.task.taskId,
    ))?.ownerPrincipal
    if (owner === undefined) return []
    const lines = yield* Effect.forEach(input.holders, (holder) =>
      Effect.gen(function* () {
        const decided = yield* copyMerges
          .ask({
            owner,
            spaceId: input.task.identity.spaceId,
            taskId: input.task.taskId,
            holder,
            requestedBy: {
              taskId: invocation.task.taskId,
              attemptId: invocation.caller.attemptId,
            },
            action: input.action,
            paths: input.paths === undefined ? null : [...input.paths],
            preview: input.preview === true,
            options: input.options ?? null,
            resolutions: input.resolutions ?? null,
          })
          .pipe(Effect.result)
        return elsewhereLine({
          computer: yield* copyMerges.computerName(holder),
          whose: input.own ? "your" : `Task ${input.task.taskId}'s`,
          copy: input.own ? "your" : "its",
          decided,
        })
      }),
    )
    return lines.flatMap((line) => line ?? [])
  }).pipe(Effect.mapError(errorFromUnknown))
}

const SETTLE_SLOW_STEP_LOG_AFTER = Duration.seconds(5)
const SETTLE_PROCESSES_WITHIN = Duration.seconds(20)
const SETTLE_DISCARD_WITHIN = Duration.seconds(30)
const SETTLE_UNMERGED_WITHIN = Duration.seconds(45)
const SETTLE_PLACE_SYNC_WITHIN = Duration.seconds(15)

function watchSettleStep<A, E, R, E2 = never>(
  meta: {
    readonly taskId: string
    readonly step: string
    readonly own: boolean
    readonly discard: boolean
  },
  effect: Effect.Effect<A, E, R>,
  bound?: {
    readonly within: Duration.Input
    readonly onTimeout: () => Effect.Effect<never, E2>
  },
): Effect.Effect<A, E | E2, R> {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const slowMs = Duration.toMillis(SETTLE_SLOW_STEP_LOG_AFTER)
    let timedOut = false
    const watcher = yield* Effect.sleep(SETTLE_SLOW_STEP_LOG_AFTER).pipe(
      Effect.andThen(
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) =>
            Effect.logWarning("A settle step is still running.", {
              ...meta,
              elapsedMs: now - startedAt,
            }),
          ),
        ),
      ),
      Effect.forkChild,
    )
    const timed: Effect.Effect<A, E | E2, R> =
      bound === undefined
        ? effect
        : effect.pipe(
            Effect.timeoutOption(bound.within),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.suspend(() => {
                    timedOut = true
                    return Effect.logWarning("A settle step timed out.", {
                      ...meta,
                      waitedMs: Duration.toMillis(bound.within),
                    }).pipe(Effect.andThen(bound.onTimeout()))
                  }),
                onSome: Effect.succeed,
              }),
            ),
          )
    return yield* timed.pipe(
      Effect.ensuring(
        Fiber.interrupt(watcher).pipe(
          Effect.andThen(Clock.currentTimeMillis),
          Effect.flatMap((now) => {
            const elapsedMs = now - startedAt
            return !timedOut && elapsedMs >= slowMs
              ? Effect.logWarning("A settle step finished slowly.", {
                  ...meta,
                  elapsedMs,
                })
              : Effect.void
          }),
        ),
      ),
    )
  })
}

function discardUnmergedForSettle(
  deps: TaskVerbDependencies,
  taskId: string,
  own: boolean,
) {
  return Effect.gen(function* () {
    const database = deps.database
    if (database === undefined) return false
    const below = yield* doneTasksBelow(taskId).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.mapError(errorFromUnknown),
    )
    const ids = [taskId, ...below.map((child) => child.taskId)]
    for (const id of ids) {
      const waiting = yield* waitingMergesOf(id).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(errorFromUnknown),
      )
      if (waiting.length > 0)
        return yield* refusal(
          own
            ? `unmerged_changes: ${id === taskId ? "you have" : `the done Task ${id} has`} a merge that waits to land, so you did not settle with discard.`
            : `unmerged_changes: Task ${id} has a merge that waits to land, so Task ${taskId} was not settled with discard.`,
        )
    }
    const folders = deps.folders
    if (folders === undefined) return false
    const merges = yield* folders.taskMerges.pipe(
      Effect.mapError(folderRefused),
    )
    let droppedAny = false
    for (const id of ids) {
      const dropped = yield* merges
        .dropBranch({ taskId: id, folderIds: undefined, summarize: false })
        .pipe(Effect.mapError(folderRefused))
      if (dropped.length > 0) {
        droppedAny = true
        if (deps.places !== undefined) {
          const notified = yield* deps.places
            .copyChanged(id)
            .pipe(Effect.timeoutOption(SETTLE_PLACE_SYNC_WITHIN))
          if (Option.isNone(notified))
            yield* Effect.logWarning(
              "Notifying a Task's places after dropping its branch for settle took too long, so settle continues without waiting.",
              {
                taskId: id,
                waitedMs: Duration.toMillis(SETTLE_PLACE_SYNC_WITHIN),
              },
            )
        }
      }
    }
    return droppedAny
  })
}

function isCallingProgramExecution(
  toolCallId: string | undefined,
  record: Pick<
    Effect.Success<
      ReturnType<ToolProgramLifecycleRepositoryApi["listForAttempt"]>
    >[number],
    "executionId" | "owner"
  >,
) {
  if (toolCallId === undefined) return false
  if (
    toolCallId === record.owner.controllerToolCallId ||
    toolCallId.startsWith(`${record.owner.controllerToolCallId}:`)
  )
    return true
  if (!toolCallId.startsWith(`${TOOL_DISPATCH_PREFIX}:`)) return false
  const segments = toolCallId.split(":")
  if (segments.length < 4) return false
  const executionSegment = segments[3]
  if (executionSegment === toolCallIdSegment(record.executionId)) return true
  return (
    executionSegment === "program" &&
    segments[2] === toolCallIdSegment(record.owner.controllerToolCallId)
  )
}

function settleOwnAtTurnEnd(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  discard: boolean,
) {
  return Effect.gen(function* () {
    const database = deps.database
    if (database === undefined)
      return yield* refusal("Settling is unavailable here.")
    const openQuestions = yield* openTaskQuestions({
      database,
      taskId: invocation.task.taskId,
    }).pipe(Effect.mapError(errorFromUnknown))
    if (openQuestions.length > 0) {
      const listed = openQuestions
        .map((item) => `${item.requestTaskId} (${item.summary})`)
        .join("; ")
      return yield* refusal(
        `open_questions: you have unanswered questions or drafted forms still waiting for a reply, so you did not settle: ${listed}. End your turn without calling settle so they stay open and the answer wakes you.`,
      )
    }
    const activePrograms =
      deps.toolPrograms === undefined
        ? []
        : (yield* deps.toolPrograms
            .listForAttempt({
              taskId: invocation.task.taskId,
              attemptId: invocation.caller.attemptId,
            })
            .pipe(Effect.mapError(errorFromUnknown))).filter(
            (record) =>
              (record.status === "pending" ||
                record.status === "running" ||
                record.status === "paused") &&
              !isCallingProgramExecution(invocation.caller.toolCallId, record),
          )
    if (activePrograms.length > 0) {
      const executionIds = activePrograms.map((record) => record.executionId)
      return yield* refusal(
        `program_running: You have active program_run execution(s) (${executionIds.join(", ")}), so you did not settle. Wait for each with program_resume or stop it with program_resume({ execution_id, terminate: true }), then call update_task({ action: "settle" }) again.`,
      )
    }
    const keepsOpen =
      invocation.task.standing === true &&
      invocation.task.declaration !== undefined
    let discarded = false
    let unmerged:
      | {
          readonly text: string
          readonly waits: boolean
          readonly away: ReadonlyArray<string>
        }
      | undefined
    if (!keepsOpen) {
      if (discard) {
        discarded = yield* watchSettleStep(
          {
            taskId: invocation.task.taskId,
            step: "discard_branch",
            own: true,
            discard: true,
          },
          discardUnmergedForSettle(deps, invocation.task.taskId, true),
          {
            within: SETTLE_DISCARD_WITHIN,
            onTimeout: () =>
              refusal(
                "busy: Dropping your branch for settle took too long, so you did not settle. Try again in a moment.",
              ),
          },
        )
      } else {
        unmerged = yield* watchSettleStep(
          {
            taskId: invocation.task.taskId,
            step: "unmerged_changes",
            own: true,
            discard: false,
          },
          unmergedChangesOf(deps, invocation, yield* ownView(deps, invocation)),
          {
            within: SETTLE_UNMERGED_WITHIN,
            onTimeout: () =>
              refusal(
                "busy: Checking your unmerged changes took too long, so you did not settle. Try again in a moment, or settle with discard true to drop unmerged changes.",
              ),
          },
        )
        if (unmerged.text !== "")
          return yield* refusal(
            `unmerged_changes: you have changes that are not merged, so you did not settle: ${unmerged.text}. Merge them with tools.files.task action merge, settle with discard true to drop them, or throw them away with tools.files.task action restore and to "base", with taskId for a done Task below you, then settle again.`,
          )
      }
    }
    yield* requestSettleAtTurnEnd({
      taskId: invocation.task.taskId,
      attemptId: invocation.caller.attemptId,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    }).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.mapError(errorFromUnknown),
    )
    if (!keepsOpen && deps.handles !== undefined)
      yield* deps.handles.onTaskSettling(invocation.task.taskId)
    return {
      summary: [
        keepsOpen
          ? "Your Space keeps this Task open, so it does not settle: this turn ends as usual and the Task waits for its next one."
          : unmerged?.waits === true
            ? "You settle once the merge that waits has landed, after this turn ends."
            : discarded
              ? "You settle when this turn ends; unmerged changes on your branch were dropped."
              : "You settle when this turn ends.",
        placesAwayText(unmerged?.away ?? [], "your"),
      ]
        .filter((part) => part !== "")
        .join(" "),
      evidenceRefs: [],
      output: {
        taskId: invocation.task.taskId,
        settle: true,
        ...(discarded ? { discarded: true } : {}),
      },
    }
  })
}

function unmergedChangesOf(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  task: Pick<TaskView, "taskId" | "folderBindings" | "identity" | "attempts">,
) {
  return Effect.gen(function* () {
    const { database, folders } = deps
    if (folders === undefined || database === undefined)
      return { text: "", waits: false, away: [] }
    const found = yield* unmergedWithin({
      merges: yield* folders.taskMerges,
      task,
      places: deps.copyPlaces,
      recordOf: (taskId) =>
        deps.taskQueries
          .getTask(taskId)
          .pipe(Effect.map(Option.getOrUndefined)),
    }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
    const elsewhere = yield* mergeElsewhere(deps, invocation, {
      task,
      holders: yield* copyHoldersOf(deps, task),
      own: task.taskId === invocation.task.taskId,
      preview: true,
    })
    return {
      text: [found.text, ...elsewhere].filter((part) => part !== "").join("; "),
      waits: found.waits,
      away: found.away,
    }
  }).pipe(Effect.mapError(errorFromUnknown))
}

function placesBroughtIn(
  deps: TaskVerbDependencies,
  task: Pick<TaskView, "taskId">,
) {
  return Effect.gen(function* () {
    const places = deps.copyPlaces
    if (places === undefined) return []
    const away: Array<string> = []
    for (const place of yield* places.heldBy(task.taskId)) {
      if (place.kind !== "copied_in" || away.includes(place.placeId)) continue
      const synced = yield* places
        .sync({ taskId: place.taskId, placeId: place.placeId })
        .pipe(Effect.timeoutOption(SETTLE_PLACE_SYNC_WITHIN), Effect.result)
      if (synced._tag === "Success" && Option.isSome(synced.success)) continue
      yield* Effect.logWarning(
        "A place that holds a Task's copy could not be reached, so what it changed since its last command came back was not brought in.",
        {
          taskId: task.taskId,
          placeId: place.placeId,
          message:
            synced._tag === "Failure"
              ? synced.failure.message
              : `it did not answer within ${String(Duration.toMillis(SETTLE_PLACE_SYNC_WITHIN))} ms`,
        },
      )
      away.push(place.placeId)
    }
    return away
  })
}

const placeNameOf =
  (deps: TaskVerbDependencies, taskId: string) => (key: string) =>
    deps.places === undefined
      ? Effect.succeed(key)
      : deps.places.nameOf(taskId, key)

function placeNotes(
  deps: TaskVerbDependencies,
  task: Pick<TaskView, "taskId" | "folderBindings">,
  away: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const nameOf = placeNameOf(deps, task.taskId)
    const untaken = yield* Effect.forEach(
      deps.copyPlaces === undefined
        ? []
        : yield* deps.copyPlaces.unresolvedIn(task.taskId),
      (clash) =>
        nameOf(clash.placeId).pipe(
          Effect.map((placeId) => ({ ...clash, placeId })),
        ),
    )
    return [
      ...(yield* Effect.forEach(away, nameOf)).map(
        (placeId) =>
          `${placeId} could not be reached, so this merge holds what came back from it up to its last finished command; anything it changed after that counts as unmerged once it can be reached again.`,
      ),
      ...[...new Set(untaken.map((clash) => clash.placeId))].map(
        (placeId) =>
          `${placeId} and the working copy both changed ${namedPaths(
            untaken.flatMap((clash) =>
              clash.placeId === placeId
                ? [`${folderNameIn(task, clash.folderId)}/${clash.path}`]
                : [],
            ),
          )}, so the working copy's version is what merged and that place's change stays there, unmerged: write what the file should hold, or restore it to the base, then merge again.`,
      ),
    ]
  })
}

function namedInTask(
  task: Pick<TaskView, "folderBindings">,
  paths: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const folders = heldFolderNamesOf(task.folderBindings)
    const names = folders.map((folder) => folder.folderName)
    const named = new Map<string, Array<string>>()
    for (const text of paths) {
      const at = taskFolderPathOf(text, names)
      const folder =
        at?.kind === "folder"
          ? folders.find((held) => held.folderName === at.folderName)
          : undefined
      if (at?.kind !== "folder" || folder === undefined)
        return yield* refusal(notInTaskFolder(text, names))
      named.set(folder.folderId, [
        ...(named.get(folder.folderId) ?? []),
        at.relative,
      ])
    }
    return [...named].map(([folderId, held]) => ({ folderId, paths: held }))
  })
}

function folderNamer(task: Pick<TaskView, "folderBindings">) {
  return (folderId: string) => folderNameIn(task, folderId)
}

function namedRefused(
  cause: FolderMergeRefused,
  named: (folderId: string) => string,
) {
  const unchanged = cause.named
  return unchanged === undefined || !cause.message.startsWith("unchanged: ")
    ? folderRefused(cause)
    : new Error(
        `unchanged: ${pathsIn(named(unchanged.folderId), unchanged.paths)} ${cause.message.slice(cause.message.lastIndexOf("has no change"))}`,
      )
}

function mergeTaskNow(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  input: {
    readonly task: TaskView
    readonly own: boolean
    readonly args: Schema.Schema.Type<typeof FolderMergeInputSchema>
    readonly resolutions?: FolderMergeRequest["resolutions"]
  },
) {
  return Effect.gen(function* () {
    const folders = deps.folders
    if (folders === undefined)
      return yield* refusal("Merging folder changes is unavailable here.")
    const { args, own, task } = input
    const away = yield* placesBroughtIn(deps, task)
    const named = folderNamer(task)
    const folderIds = yield* branchFolderIds(
      task,
      args.folders,
      own ? "your" : `Task ${task.taskId}'s`,
    )
    const paths =
      args.paths === undefined
        ? undefined
        : yield* namedInTask(task, args.paths)
    const merged = yield* (yield* folders.taskMerges.pipe(
      Effect.mapError(folderRefused),
    ))
      .mergeNow({
        taskId: task.taskId,
        attemptId: own ? invocation.caller.attemptId : null,
        options: args.options,
        folderIds,
        named: paths,
        preview: args.preview,
        diffs: own && args.preview === true,
        resolutions: input.resolutions,
      })
      .pipe(Effect.mapError((cause) => namedRefused(cause, named)))
    const elsewhere = yield* mergeElsewhere(deps, invocation, {
      task,
      holders: yield* copyHoldersOf(deps, task),
      own,
      paths:
        args.paths ??
        (args.folders === undefined || args.folders === "all"
          ? undefined
          : args.folders.map((folder) => folder.replace(/\/+$/u, ""))),
      preview: args.preview,
      resolutions: input.resolutions,
      options: args.options,
    })
    return {
      merged,
      elsewhere,
      named,
      places: yield* placeNotes(deps, task, away),
    }
  })
}

function mergeAnswer(input: {
  readonly taskId: string
  readonly own: boolean
  readonly merged: TaskMergeResult
  readonly elsewhere: ReadonlyArray<string>
  readonly notes: ReadonlyArray<string>
  readonly places: ReadonlyArray<string>
  readonly named: (folderId: string) => string
}) {
  const { elsewhere, merged, named, own, taskId } = input
  const lines = merged.folders.map((result) =>
    mergedFolderLine({
      result,
      named,
      own,
      whose: own ? "your" : `Task ${taskId}'s`,
    }),
  )
  const landed = merged.folders.some(
    (result) => result.outcome === "merged" || result.outcome === "waits",
  )
  const summary = [
    ...lines,
    ...(merged.folders.length > 0
      ? []
      : [
          own
            ? "You have no changes to merge: your copies hold what your Folders held."
            : elsewhere.length > 0
              ? ""
              : `Task ${taskId} has no changes waiting to merge.`,
        ]),
    ...input.notes,
    ...input.places,
    ...elsewhere,
  ]
    .filter((line) => line !== "")
    .join(" ")
  if (merged.folders.length > 0 && !landed && elsewhere.length === 0) {
    const code = merged.folders.some((result) => result.outcome === "conflict")
      ? "clash"
      : "not_merged"
    return Effect.fail(
      new TaskVerbRejection({
        reason: "nothing_merged",
        message: code + ": " + summary,
        explanation: code + ": " + lines.join(" "),
      }),
    )
  }
  return Effect.succeed({
    summary,
    evidenceRefs: [],
    output: {
      taskId,
      folders: merged.folders.map((result) => ({
        ...result,
        folder: named(result.folderId),
      })),
      ...(elsewhere.length === 0 ? {} : { elsewhere }),
    },
  })
}

function mergeOwnChanges(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof FolderMergeInputSchema>,
) {
  return Effect.gen(function* () {
    const task = yield* ownView(deps, invocation)
    const holder = task.place?.parentWorkspace
    if (holder !== undefined)
      return yield* refusal(
        `not_yours: you work in Task ${holder}'s files, so its merge takes your changes with its own; you have none to merge.`,
      )
    const notes =
      deps.folders?.copyNotes === undefined
        ? []
        : (yield* deps.folders.copyNotes(task.taskId)).map(
            (note) =>
              `The folder's provider says of your working copy: "${boundedNote(note)}"`,
          )
    const answered = yield* mergeTaskNow(deps, invocation, {
      task,
      own: true,
      args,
    })
    return args.preview === true
      ? yield* previewAnswer(deps, invocation, answered)
      : yield* mergeAnswer({
          taskId: task.taskId,
          own: true,
          notes,
          ...answered,
        })
  })
}

function ownView(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return deps.taskQueries.getTask(invocation.task.taskId).pipe(
    Effect.mapError(errorFromUnknown),
    Effect.flatMap((found) =>
      Option.isNone(found)
        ? refusal(`Task ${invocation.task.taskId} was not found.`)
        : Effect.succeed(found.value),
    ),
  )
}

function takenBackInPlaces(
  deps: TaskVerbDependencies,
  taskId: string,
  restored: ReadonlyArray<RestoredFolder>,
  all: boolean,
) {
  return Effect.gen(function* () {
    if (deps.places !== undefined) yield* deps.places.copyChanged(taskId)
    if (deps.copyPlaces === undefined) return
    for (const folder of restored) {
      const paths = new Set(folder.paths)
      yield* deps.copyPlaces
        .droppedIn({
          holderTaskId: taskId,
          folderId: folder.folderId,
          names: (path) => all || paths.has(path),
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "What a Task restored reaches its places on other disks at their next call.",
              { taskId, message: cause.message },
            ),
          ),
        )
    }
  })
}

function restoredWithPlaces(
  deps: TaskVerbDependencies,
  input: {
    readonly task: Pick<TaskView, "taskId">
    readonly merges: TaskMerges
    readonly named: ReadonlyArray<NamedFolderPaths> | undefined
    readonly to: RestoreTarget
  },
): Effect.Effect<ReadonlyArray<RestoredFolder>, FolderMergeRefused> {
  return Effect.gen(function* () {
    const untaken =
      deps.copyPlaces === undefined
        ? []
        : yield* deps.copyPlaces.unresolvedIn(input.task.taskId)
    const heldThere = (folderId: string, path: string) =>
      untaken.some(
        (clash) =>
          clash.folderId === folderId &&
          (clash.path === path || clash.path.startsWith(`${path}/`)),
      )
    const placeOnly: Array<RestoredFolder> = []
    let named = input.named
    for (;;) {
      const tried = yield* input.merges
        .restore({ taskId: input.task.taskId, named, to: input.to })
        .pipe(Effect.result)
      if (tried._tag === "Success") return [...tried.success, ...placeOnly]
      const unchanged = tried.failure.named
      if (
        named === undefined ||
        unchanged === undefined ||
        !tried.failure.message.startsWith("unchanged: ") ||
        !unchanged.paths.every((path) => heldThere(unchanged.folderId, path))
      )
        return yield* tried.failure
      placeOnly.push({ ...unchanged, saved: null })
      const left = named.flatMap((entry) => {
        if (entry.folderId !== unchanged.folderId) return [entry]
        const paths = entry.paths.filter(
          (path) => !unchanged.paths.includes(path),
        )
        return paths.length === 0 ? [] : [{ ...entry, paths }]
      })
      if (left.length === 0) return placeOnly
      named = left
    }
  })
}

function branchFolderIds(
  task: Pick<TaskView, "folderBindings">,
  folders: TaskFilesInput["folders"],
  whose = "your",
) {
  return Effect.gen(function* () {
    if (folders === undefined || folders === "all") return undefined
    const held = heldFolderNamesOf(task.folderBindings)
    const available =
      held.length === 0
        ? "none are bound"
        : `they are ${held.map((folder) => folder.folderName).join(", ")}`
    const ids = yield* Effect.forEach(folders, (raw) => {
      const name = raw.replace(/\/+$/u, "")
      const found = held.find((folder) => folder.folderName === name)
      return found === undefined
        ? refusal(
            `${raw} is not one of ${whose} Folders; ${available}.${raw.includes("/") && held.some((folder) => raw.startsWith(`${folder.folderName}/`)) ? " Use paths for files or folders inside a Folder." : ""}`,
          )
        : Effect.succeed(found.folderId)
    })
    return [...new Set(ids)]
  })
}

function branchVersionKindText(version: ListedBranchVersion) {
  switch (version.kind) {
    case "saved":
      return version.turn === null ? "saved" : `saved in turn ${version.turn}`
    case "turn_end":
      return version.turn === null
        ? "end of a turn"
        : `end of turn ${version.turn}`
    case "merge":
      return "made for a merge"
    case "hand_over":
      return "made for a hand-over"
    case "before_restore":
      return "what a restore replaced"
  }
  return version.kind satisfies never
}

function saveBranchVersion(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Pick<TaskFilesInput, "folders" | "note">,
) {
  return Effect.gen(function* () {
    const folders = deps.folders
    if (folders === undefined)
      return yield* refusal("Saving a version is unavailable here.")
    const task = yield* ownView(deps, invocation)
    const named = folderNamer(task)
    const merges = yield* folders.taskMerges.pipe(
      Effect.mapError(folderRefused),
    )
    const saved = yield* merges.versions
      .save({
        task,
        folderIds: yield* branchFolderIds(task, args.folders),
        note: args.note ?? null,
        attemptId: invocation.caller.attemptId,
        kind: "saved",
      })
      .pipe(Effect.mapError(folderRefused))
    if (saved === null)
      return yield* refusal(
        "nothing_to_save: you have no branch of those Folders yet: your branch of a Folder starts with your first write to it or checkout of it.",
      )
    const names = saved.folders.map((folder) => named(folder.folderId))
    return {
      summary: `Saved ${saved.name} of your branch of ${names.join(", ")}${args.note === undefined ? "" : `, "${args.note}"`}. tools.files.task action restore with to "${saved.name}" takes it back to this; it is your branch's version, not the Folder's.`,
      evidenceRefs: [],
      output: {
        taskId: task.taskId,
        version: saved.name,
        folders: saved.folders.map((folder) => ({
          folder: named(folder.folderId),
          ...folder,
        })),
      },
    }
  })
}

function listBranchVersions(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Pick<TaskFilesInput, "folders">,
) {
  return Effect.gen(function* () {
    const folders = deps.folders
    if (folders === undefined)
      return yield* refusal("Listing versions is unavailable here.")
    const task = yield* ownView(deps, invocation)
    const named = folderNamer(task)
    const merges = yield* folders.taskMerges.pipe(
      Effect.mapError(folderRefused),
    )
    const listed = yield* merges.versions
      .listed({
        taskId: task.taskId,
        folderIds: yield* branchFolderIds(task, args.folders),
      })
      .pipe(Effect.mapError(folderRefused))
    const lines = listed.map(
      (version) =>
        `${version.name} ${branchVersionKindText(version)}${version.note === null ? "" : ` "${version.note}"`}: ${version.folders
          .map(
            (folder) =>
              `${named(folder.folderId)} ${folder.filesChanged === null ? "changed" : `${folder.filesChanged} ${folder.filesChanged === 1 ? "file" : "files"} changed`}`,
          )
          .join(", ")}`,
    )
    return {
      summary:
        lines.length === 0
          ? "You have no versions yet: one is made at the end of each turn in which your branch changed, by tools.files.task action save, for a merge and before a restore."
          : `Your branch's versions, newest first; these are yours, not the Folder's own versions. ${lines.join("; ")}.`,
      evidenceRefs: [],
      output: {
        taskId: task.taskId,
        versions: listed.map((version) => ({
          ...version,
          folders: version.folders.map((folder) => ({
            folder: named(folder.folderId),
            ...folder,
          })),
        })),
      },
    }
  })
}

function dropOwnBranch(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Pick<TaskFilesInput, "folders" | "options">,
) {
  return Effect.gen(function* () {
    const folders = deps.folders
    if (folders === undefined)
      return yield* refusal("Dropping a branch is unavailable here.")
    if (args.folders === undefined)
      return yield* refusal(
        'tools.files.task action drop takes folders: the Folders, by name, whose branch of yours to delete for good, or "all".',
      )
    const task = yield* ownView(deps, invocation)
    const named = folderNamer(task)
    const merges = yield* folders.taskMerges.pipe(
      Effect.mapError(folderRefused),
    )
    const places =
      deps.copyPlaces === undefined
        ? []
        : (yield* deps.copyPlaces.heldBy(task.taskId)).filter(
            (place) => place.kind === "copied_in",
          )
    const dropped = yield* merges
      .dropBranch({
        taskId: task.taskId,
        folderIds: yield* branchFolderIds(task, args.folders),
      })
      .pipe(Effect.mapError((cause) => namedRefused(cause, named)))
    if (deps.places !== undefined) yield* deps.places.copyChanged(task.taskId)
    const placeNames = [...new Set(places.map((place) => place.placeId))]
    return {
      summary: [
        ...dropped.map((branch) => {
          const folder = named(branch.folderId)
          return `Dropped your branch of ${folder} for good: ${branch.paths.length === 0 ? "it held no changes" : `its changes to ${pathsIn(folder, branch.paths)}`}${branch.versions.length === 0 ? "" : `, its versions ${branch.versions.join(", ")}`}, and its working copy${placeNames.length === 0 ? "" : ` here and in ${placeNames.join(", ")}`}.`
        }),
        "The Folders are as they were; a later write or checkout starts a fresh branch from the Folder as it is then.",
      ].join(" "),
      evidenceRefs: [],
      output: {
        taskId: task.taskId,
        dropped: dropped.map((branch) => ({
          folder: named(branch.folderId),
          ...branch,
        })),
      },
    }
  })
}

function restoreChanges(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: {
    readonly taskId?: string | undefined
    readonly paths?: ReadonlyArray<string> | undefined
    readonly to?: string | undefined
  },
) {
  return Effect.gen(function* () {
    const folders = deps.folders
    if (folders === undefined)
      return yield* refusal("Restoring changes is unavailable here.")
    const number =
      args.to === undefined || args.to === "base"
        ? null
        : branchVersionNumber(args.to)
    if (args.to === undefined || (args.to !== "base" && number === null))
      return yield* refusal(
        'tools.files.task action restore takes to: "base", the Folder\'s version your branch was made on or last pulled, or one of your branch\'s versions by name, such as "v3", which tools.files.task action versions lists.',
      )
    const to: RestoreTarget =
      number === null ? { kind: "base" } : { kind: "version", number }
    if (args.paths === undefined || args.paths.length === 0)
      return yield* refusal(
        'tools.files.task action restore takes paths: the files or folders to take back, a Folder\'s name for the whole Folder, or ["all"] for every Folder.',
      )
    const own =
      args.taskId === undefined ||
      (yield* namedTaskId({ ...deps, invocation, text: args.taskId })) ===
        invocation.task.taskId
    const task = own
      ? yield* ownView(deps, invocation)
      : yield* aboveTarget(deps, invocation, args.taskId ?? "")
    if (!own && task.status === "running")
      return yield* refusal(
        `busy: Task ${task.taskId} is running; restore its changes once it is done, or ask it to restore them itself.`,
      )
    if (!own && task.settlement?.lifecycle === "terminal")
      return yield* refusal(
        `task_settled: Task ${task.taskId} has already settled, so it holds no changes.`,
      )
    const holder = task.place?.parentWorkspace
    if (holder !== undefined)
      return yield* refusal(
        `not_yours: ${own ? "you work" : `Task ${task.taskId} works`} in Task ${holder}'s files, which are restored with that Task's.`,
      )
    const all = args.paths.includes("all")
    if (all && args.paths.length > 1)
      return yield* refusal(
        'tools.files.task action restore takes ["all"] alone, or the paths to take back.',
      )
    const away = yield* Effect.forEach(
      yield* placesBroughtIn(deps, task),
      placeNameOf(deps, task.taskId),
    )
    const named = folderNamer(task)
    const restored = yield* restoredWithPlaces(deps, {
      task,
      merges: yield* folders.taskMerges.pipe(Effect.mapError(folderRefused)),
      named: all ? undefined : yield* namedInTask(task, args.paths),
      to,
    }).pipe(Effect.mapError((cause) => namedRefused(cause, named)))
    yield* takenBackInPlaces(deps, task.taskId, restored, all)
    const elsewhere = yield* askElsewhere(deps, invocation, {
      task,
      holders: yield* copyHoldersOf(deps, task),
      own,
      action: "drop",
      paths: all ? ["all"] : args.paths,
    })
    return {
      summary: [
        ...(restored.length === 0 && elsewhere.length === 0
          ? [
              own
                ? "You have no changes to restore."
                : `Task ${task.taskId} has no changes to restore.`,
            ]
          : restored.map((folder) =>
              restoredLine(
                folder,
                named,
                number === null ? null : (args.to ?? null),
              ),
            )),
        ...[...new Set(restored.flatMap((folder) => folder.saved ?? []))].map(
          (saved) =>
            `What it replaced is kept as ${saved} of your branch: tools.files.task action restore with to "${saved}" takes it back.`,
        ),
        ...away.map(
          (placeId) =>
            `${placeId} could not be reached, so it is put back when it can be reached again.`,
        ),
        ...elsewhere,
      ].join(" "),
      evidenceRefs: [],
      output: {
        taskId: task.taskId,
        folders: restored.map((folder) => ({
          ...folder,
          folder: named(folder.folderId),
        })),
        ...(elsewhere.length === 0 ? {} : { elsewhere }),
      },
    }
  })
}

function requireSamePersonResolve(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  target: TaskView,
) {
  return Effect.gen(function* () {
    const database = deps.database
    if (database === undefined)
      return yield* refusal("Resolving a clash is unavailable here.")
    const [integrator, author] = yield* Effect.all([
      taskAuthorPerson(invocation.task),
      taskAuthorPerson(target),
    ]).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.mapError(errorFromUnknown),
    )
    if (
      Option.isSome(integrator) &&
      Option.isSome(author) &&
      integrator.value.contextIdentityId === author.value.contextIdentityId
    )
      return yield* Effect.void
    return yield* refusal(
      `not_authorized: Task ${target.taskId} serves another person's request, so its clash is not resolved for them; ask it to pull and settle the clash with tools.tasks.update action message and rebase true.`,
    )
  })
}

function folderRefused(cause: FolderMergeRefused) {
  return new Error(`${cause.code}: ${cause.message}`)
}

function syncTaskCopy(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  named: string | undefined,
) {
  return Effect.gen(function* () {
    const places = deps.copyPlaces
    if (places === undefined)
      return yield* refusal("Syncing a place is unavailable here.")
    const taskId = invocation.task.taskId
    const open = yield* places.placesOf(taskId)
    const taskPlaces = deps.places
    const nameOf = (key: string) =>
      taskPlaces === undefined
        ? Effect.succeed(key)
        : taskPlaces.nameOf(taskId, key)
    const inUse =
      named === undefined && taskPlaces !== undefined
        ? yield* taskPlaces.inUse(taskId)
        : undefined
    const key =
      named === undefined
        ? (
            open.find((place) => place.placeId === inUse) ??
            open.find((place) => place.kind === "copied_in") ??
            open[0]
          )?.placeId
        : taskPlaces === undefined
          ? named
          : yield* taskPlaces
              .keyOf(taskId, named)
              .pipe(Effect.mapError((failure) => new Error(failure.message)))
    if (key === undefined)
      return yield* refusal(
        "tools.files.task action sync takes from, the place to sync from: this Task holds no copy of its files in any place now.",
      )
    const synced = yield* places.sync({ taskId, placeId: key })
    if (synced.kind === "unknown_place") {
      const names = yield* Effect.forEach(open, (place) =>
        nameOf(place.placeId),
      )
      return yield* refusal(
        `${named ?? (yield* nameOf(key))} holds no copy of this Task's files now, so there is nothing to sync from it.${names.length === 0 ? "" : ` This Task works in ${names.join(", ")}.`}`,
      )
    }
    const from = yield* nameOf(key)
    if (synced.kind === "same_disk")
      return {
        summary: `${from} works on this Task's copy itself, on the same disk, so there is nothing to sync: what commands change there is already in the Task's copy.`,
        evidenceRefs: [],
        output: { from, sameDisk: true, taken: [], clashes: [] },
      }
    const taken = synced.folds.flatMap((fold) => fold.taken)
    const clashes = synced.folds.flatMap((fold) => fold.clashes)
    const combined = synced.folds.flatMap((fold) => fold.combined)
    const version = Math.max(0, ...synced.folds.map((fold) => fold.version))
    return {
      summary: [
        taken.length === 0
          ? `Nothing ${from} changed is missing from this Task's copy.`
          : `This Task's copy now holds what ${from} changed: ${namedPaths(taken)}.`,
        combined.length === 0
          ? ""
          : `These files changed both in ${from} and in this Task's copy, in different lines, so the two were combined line by line and ${from} gets the result before its next call: ${namedPaths(combined)}.`,
        clashes.length === 0
          ? ""
          : `These paths changed both in ${from} and in this Task's copy, in the same lines, so this Task's copy kept its own and ${from}'s change was not taken; it stays in ${from}: ${namedPaths(clashes)}. Read them in the Task's copy, choose what each should hold and write it again.`,
      ]
        .filter((line) => line.length > 0)
        .join(" "),
      evidenceRefs: [],
      output: { from, sameDisk: false, version, taken, combined, clashes },
    }
  })
}

function mergeFolderChanges(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof FolderMergeInputSchema>,
) {
  return Effect.gen(function* () {
    if (args.folders !== undefined && args.paths !== undefined)
      return yield* refusal(
        "Pass either folders or paths to tools.files.task action merge, not both: folders selects whole Folders, and paths selects specific files or subfolders.",
      )
    if (Array.isArray(args.folders) && args.folders.length === 0)
      return yield* refusal(
        'tools.files.task action merge takes non-empty Folder names in folders, or "all", or omit folders to merge all changed Folders.',
      )
    if (
      args.taskId === undefined ||
      (yield* namedTaskId({ ...deps, invocation, text: args.taskId })) ===
        invocation.task.taskId
    ) {
      if (args.resolve !== undefined)
        return yield* refusal(
          "tools.files.task action merge takes resolve only for a Task below you that is done; settle your own clashes with pull, then merge.",
        )
      return yield* mergeOwnChanges(deps, invocation, args)
    }
    const target = yield* aboveTarget(deps, invocation, args.taskId)
    if (target.status === "running")
      return yield* refusal(
        `busy: Task ${target.taskId} is running; merge it once it is done, or ask it to merge itself.`,
      )
    if ((args.resolve?.length ?? 0) > 0 && args.preview !== true)
      yield* requireSamePersonResolve(deps, invocation, target)
    const settled =
      args.resolve === undefined
        ? undefined
        : folderResolutionsOf(
            args.resolve,
            heldFolderNamesOf(target.folderBindings).map(
              (folder) => folder.folderName,
            ),
          )
    if (typeof settled === "string") return yield* refusal(settled)
    const answered = yield* mergeTaskNow(deps, invocation, {
      task: target,
      own: false,
      args,
      resolutions: settled,
    })
    if (args.preview === true) {
      const lines = answered.merged.folders.map((result) =>
        mergedFolderLine({
          result,
          named: answered.named,
          own: false,
          whose: `Task ${target.taskId}'s`,
        }),
      )
      return {
        summary: [
          ...(lines.length === 0 && answered.elsewhere.length === 0
            ? [`Task ${target.taskId} has no changes waiting to merge.`]
            : lines),
          ...answered.elsewhere,
          "Nothing changed.",
        ].join(" "),
        evidenceRefs: [],
        output: {
          taskId: target.taskId,
          folders: answered.merged.folders,
          ...(answered.elsewhere.length === 0
            ? {}
            : { elsewhere: answered.elsewhere }),
        },
      }
    }
    return yield* mergeAnswer({
      taskId: target.taskId,
      own: false,
      notes: [],
      ...answered,
    })
  })
}

function previewAnswer(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  answered: {
    readonly merged: TaskMergeResult
    readonly elsewhere: ReadonlyArray<string>
    readonly named: (folderId: string) => string
  },
) {
  return Effect.gen(function* () {
    const taskId = invocation.task.taskId
    const { elsewhere, merged, named } = answered
    const notMerged =
      "Nothing merged and your turn goes on; your changes merge only when you call tools.files.task action merge without preview."
    const trouble = merged.folders.flatMap((result) =>
      result.outcome === "conflict" || result.outcome === "refused"
        ? [mergedFolderLine({ result, named, own: true, whose: "your" })]
        : [],
    )
    const clean = merged.folders.flatMap((result) =>
      result.outcome === "clean"
        ? result.changes.map((change) => ({
            ...change,
            folder: named(change.folderId),
          }))
        : [],
    )
    if (clean.length === 0)
      return {
        summary: [
          ...(trouble.length === 0
            ? ["Your copy holds no changes to merge on this computer."]
            : trouble),
          ...elsewhere,
          notMerged,
        ].join(" "),
        evidenceRefs: [],
        output: {
          taskId,
          preview: true,
          folders: merged.folders,
          elsewhere,
        },
      }
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const preview = mergePreview({ at, folders: clean })
    const path = mergePreviewFileName(at)
    const written =
      deps.placeFile === undefined
        ? false
        : yield* deps
            .placeFile({
              taskId,
              attemptId: invocation.caller.attemptId,
              path,
              bytes: new TextEncoder().encode(preview.text),
            })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "A merge preview could not be written into the Task's folder.",
                  { taskId, cause: cause.message },
                ).pipe(Effect.as(false)),
              ),
            )
    const count = preview.folders.reduce(
      (sum, folder) => sum + folder.files.length,
      0,
    )
    return {
      summary: [
        `Merging now would land ${count} changed ${count === 1 ? "file" : "files"}: ${preview.folders
          .map(
            (folder) =>
              `${folder.folder}: ${namedPaths(folder.files.map((file) => file.path))}`,
          )
          .join("; ")}.`,
        ...trouble,
        written
          ? `It is written to ${path}: to ask your person whether to merge, attach it with tools.tasks.sendMessage's files.`
          : "The preview could not be written into your Task folder, so there is no file to attach.",
        preview.inFileOnly
          ? `Diffs past the first ${MERGE_PREVIEW_SHOWN_BYTES_MAX / 1024} KiB are in the file only.`
          : "",
        ...elsewhere,
        notMerged,
      ]
        .filter((line) => line.length > 0)
        .join(" "),
      evidenceRefs: [],
      output: {
        taskId,
        preview: true,
        file: written ? path : null,
        folders: preview.folders,
        elsewhere,
      },
    }
  })
}

function waitsOnItsQuestions(deps: TaskVerbDependencies, target: TaskView) {
  return Effect.gen(function* () {
    const records = deps.questions?.records
    if (
      records === undefined ||
      target.status !== "waiting" ||
      target.waitingOn.length === 0 ||
      !holdsLatestResult(target)
    )
      return false
    const asked = yield* Effect.forEach(target.waitingOn, (requestTaskId) =>
      records.findInteraction({ requestTaskId }),
    )
    return asked.every(
      (record) =>
        record !== null &&
        record.taskId === target.taskId &&
        record.status === "pending" &&
        questionOfPayload(record.payload) !== undefined,
    )
  })
}

function runningCommandChildren(
  deps: TaskVerbDependencies,
  task: Pick<TaskView, "taskId" | "dependsOn">,
) {
  return Effect.gen(function* () {
    const children = yield* Effect.forEach(task.dependsOn, (dependency) =>
      deps.taskQueries.getTask(dependency.taskId),
    )
    return children.flatMap((child) =>
      Option.isSome(child) &&
      isCommandChildOf(child.value, task.taskId) &&
      child.value.status === "running"
        ? [child.value]
        : [],
    )
  })
}

function processesStillRunning(
  deps: TaskVerbDependencies,
  task: Pick<TaskView, "taskId" | "dependsOn">,
  own: boolean,
) {
  return Effect.gen(function* () {
    const taskId = task.taskId
    const running =
      deps.places === undefined ? [] : yield* deps.places.runningOf(taskId)
    const commands = yield* runningCommandChildren(deps, task)
    const blockingHandles =
      deps.handles === undefined
        ? []
        : (yield* deps.handles.blockingHandles(taskId)).filter(
            (row) => row.handle.serverId !== OUTER_JOB_HANDLE_SERVER_ID,
          )
    const now = yield* Clock.currentTimeMillis
    const jobs = yield* jobProcesses(deps.jobs, taskId, now).pipe(
      Effect.mapError(errorFromUnknown),
    )
    const reason = runningProcessRefusal(
      taskId,
      own,
      [
        ...running.map(
          (placed) =>
            `- ${placed.command} in ${placed.place} (process ${placed.processId}, running ${String(Math.max(0, Math.round((now - placed.startedAt) / 1000)))} s)`,
        ),
        ...jobs,
      ],
      commands.map(
        (child) =>
          `- Task ${child.shortId} ${child.title ?? "command"} (a command child, running)`,
      ),
      blockingHandles.map(
        (row) =>
          `- ${row.handle.kind} handle ${row.handle.handleId}${row.handle.label === null ? "" : ` (${row.handle.label})`} from ${row.handle.serverId}`,
      ),
    )
    if (reason) yield* Effect.fail(reason)
  })
}

function settleDoneTask(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof TaskSettleInputSchema>,
) {
  return Effect.gen(function* () {
    const discard = args.discard === true
    if (
      args.taskId === undefined ||
      (yield* namedTaskId({ ...deps, invocation, text: args.taskId })) ===
        invocation.task.taskId
    ) {
      if (
        invocation.task.standing !== true ||
        invocation.task.declaration === undefined
      )
        yield* watchSettleStep(
          {
            taskId: invocation.task.taskId,
            step: "processes_running",
            own: true,
            discard,
          },
          processesStillRunning(deps, invocation.task, true),
          {
            within: SETTLE_PROCESSES_WITHIN,
            onTimeout: () =>
              refusal(
                "busy: Checking whether your processes are still running took too long, so you did not settle. Try again in a moment.",
              ),
          },
        )
      return yield* settleOwnAtTurnEnd(deps, invocation, discard)
    }
    const target = yield* aboveTarget(deps, invocation, args.taskId)
    if (target.status !== "done" && !(yield* waitsOnItsQuestions(deps, target)))
      return yield* refusal(
        target.settlement?.lifecycle === "terminal"
          ? `task_settled: Task ${target.taskId} has already settled.`
          : `busy: Task ${target.taskId} is ${target.status}; it can be settled once it is done.`,
      )
    yield* watchSettleStep(
      {
        taskId: target.taskId,
        step: "processes_running",
        own: false,
        discard,
      },
      processesStillRunning(deps, target, false),
      {
        within: SETTLE_PROCESSES_WITHIN,
        onTimeout: () =>
          refusal(
            `busy: Checking whether Task ${target.taskId}'s processes are still running took too long, so it was not settled. Try again in a moment.`,
          ),
      },
    )
    let discarded = false
    let away: ReadonlyArray<string> = []
    if (discard) {
      discarded = yield* watchSettleStep(
        {
          taskId: target.taskId,
          step: "discard_branch",
          own: false,
          discard: true,
        },
        discardUnmergedForSettle(deps, target.taskId, false),
        {
          within: SETTLE_DISCARD_WITHIN,
          onTimeout: () =>
            refusal(
              `busy: Dropping Task ${target.taskId}'s branch for settle took too long, so it was not settled. Try again in a moment.`,
            ),
        },
      )
    } else {
      const unmerged = yield* watchSettleStep(
        {
          taskId: target.taskId,
          step: "unmerged_changes",
          own: false,
          discard: false,
        },
        unmergedChangesOf(deps, invocation, target),
        {
          within: SETTLE_UNMERGED_WITHIN,
          onTimeout: () =>
            refusal(
              `busy: Checking Task ${target.taskId}'s unmerged changes took too long, so it was not settled. Try again in a moment, or settle it with discard true to drop unmerged changes.`,
            ),
        },
      )
      away = unmerged.away
      if (unmerged.text !== "" || unmerged.waits)
        return yield* refusal(
          `unmerged_changes: Task ${target.taskId} has changes that are not merged, so it was not settled: ${[unmerged.text, unmerged.waits ? "a merge that waits to land" : ""].filter((part) => part !== "").join("; ")}. Merge them with tools.files.task action merge and its taskId, settle it with discard true to drop them, throw them away with tools.files.task action restore, to "base" and its taskId, or send it a message; then settle it again.`,
        )
    }
    const elsewhere = yield* watchSettleStep(
      {
        taskId: target.taskId,
        step: "relay_settle",
        own: false,
        discard,
      },
      verbOnTheComputerThatHolds(deps, invocation, {
        target,
        kind: "task.settle",
        reason: `Settled by Task ${invocation.task.taskId}.`,
      }),
    )
    if (Option.isSome(elsewhere)) return elsewhere.value
    const settled = yield* watchSettleStep(
      {
        taskId: target.taskId,
        step: "kernel_settle",
        own: false,
        discard,
      },
      deps.kernel
        .settleTask({
          taskId: target.taskId,
          outcome: "succeeded",
          summary: `Settled by Task ${invocation.task.taskId}.`,
        })
        .pipe(Effect.mapError(errorFromUnknown)),
    )
    if (deps.handles !== undefined)
      yield* watchSettleStep(
        {
          taskId: target.taskId,
          step: "end_handles",
          own: false,
          discard,
        },
        deps.handles.onTaskEnded(target.taskId, "settled"),
      )
    return {
      summary: [
        discarded
          ? `Settled Task ${target.taskId}; unmerged changes on its branch were dropped.`
          : `Settled Task ${target.taskId}.`,
        placesAwayText(away, "its"),
      ]
        .filter((part) => part !== "")
        .join(" "),
      evidenceRefs: [],
      output: {
        taskId: target.taskId,
        status: settled.status,
        ...(discarded ? { discarded: true } : {}),
      },
    }
  })
}

function rebaseFolderChanges(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof FolderRebaseInputSchema>,
) {
  return Effect.gen(function* () {
    const folderPaths = deps.folders
    if (folderPaths === undefined)
      return yield* refusal("Merging folder changes is unavailable here.")
    const target = yield* aboveTarget(deps, invocation, args.taskId)
    const preview = yield* folderPaths
      .merge({ taskId: target.taskId, preview: true })
      .pipe(Effect.mapError(folderRefused))
    if (preview.outcome !== "conflict")
      return yield* refusal(
        `nothing_to_rebase: Task ${target.taskId}'s changes do not clash with its folders; merge them instead.`,
      )
    if (deps.control === undefined)
      return yield* refusal(
        `${verbOf(invocation)} requires the scheduler's steering authority.`,
      )
    const clashes = preview.conflicts
      .map(
        (conflict) =>
          `${conflict.paths.join(", ")} (now the Folder's version ${conflict.folderVersion.ordinal})`,
      )
      .join("; ")
    const rebasedOutput = (updated: typeof target) => ({
      summary: `Asked Task ${updated.taskId} to pull its Folder's newer work into its working copy, settle what clashes and merge again. Its working copies, its changes and its own commits stay as they are.`,
      evidenceRefs: [],
      output: { taskId: updated.taskId, status: updated.status },
    })
    yield* withDatabaseToolDecision({
      taskId: target.taskId,
      output: Effect.gen(function* () {
        const changed = yield* deps.taskQueries
          .getTask(target.taskId)
          .pipe(Effect.mapError(errorFromUnknown))
        if (Option.isNone(changed))
          return yield* Effect.fail(
            new Error("The rebased Task's projection is unavailable."),
          )
        return rebasedOutput(changed.value)
      }),
      operation: deps.control
        .accept({
          actorTaskId: invocation.task.taskId,
          asks: "rebase",
          authorityRefs: invocation.authorityRefs,
          evidenceRefs: [],
          guidance: `Your changes did not merge: they clash with newer work in the Folder at ${clashes}. Your working copy, your changes and your own commits are as you left them. Run tools.files.task action pull to bring the Folder's newer work into your working copy, settle what clashes there with pull's resolve or by editing the files, then merge again. For files you changed without a checkout, read them with origin true and write them again. ${args.note}`,
          taskId: target.taskId,
          commandKey: rebaseAskCommandKey({
            attemptId: invocation.caller.attemptId,
            taskId: target.taskId,
          }),
          requestedAt: invocation.caller.startedAt,
        })
        .pipe(Effect.mapError(errorFromUnknown)),
    })
    const updated = yield* deps.taskQueries
      .getTask(target.taskId)
      .pipe(Effect.mapError(errorFromUnknown))
    if (Option.isNone(updated))
      return yield* Effect.fail(
        new Error("The rebased Task's projection is unavailable."),
      )
    return rebasedOutput(updated.value)
  })
}

function questionInteractionId(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  text: string,
) {
  return Effect.gen(function* () {
    if (deps.database === undefined)
      return yield* refusal(
        "Answering a question is unavailable on this computer.",
      )
    const taskId = yield* namedTaskId({ ...deps, invocation, text })
    const question = yield* deps.database.db
      .select({ interactionId: outerRequestTaskProjection.interactionId })
      .from(outerRequestTaskProjection)
      .where(
        or(
          eq(outerRequestTaskProjection.requestTaskId, taskId),
          eq(outerRequestTaskProjection.interactionId, text),
        ),
      )
      .get()
      .pipe(Effect.mapError(errorFromUnknown))
    return question?.interactionId ?? text
  })
}

function answerAsk(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof TaskAnswerInputSchema>,
) {
  return Effect.gen(function* () {
    if (deps.subtree === undefined)
      return yield* refusal(
        "Answering a request is unavailable on this computer.",
      )
    const subtree = deps.subtree
    const request = {
      interactionRequestId: yield* questionInteractionId(
        deps,
        invocation,
        args.taskId,
      ),
      answer: args.answer,
    }
    return yield* runSubtree({
      invocation,
      run: subtree.answerAsk({ ...subtreeInvocation(invocation), request }),
      output: subtreeCommandOutput,
    })
  })
}

function personWordOf(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  turnId: string,
) {
  return Effect.gen(function* () {
    if (deps.conversations === undefined)
      return yield* refusal(
        "person_message_unavailable: this computer cannot read the conversation the person's message is in, so nothing was answered.",
      )
    const word = yield* personMessageIn({
      conversations: deps.conversations,
      taskIds: [
        ...new Set([invocation.task.taskId, invocation.task.rootRef.taskId]),
      ],
      turnId,
    }).pipe(Effect.mapError(errorFromUnknown))
    if (word === undefined)
      return yield* refusal(
        `person_message_unknown: ${turnId} is not the Message id of a message the person sent in this conversation, so nothing was answered. personMessage takes the id shown as "Message id" under their message that tells you to.`,
      )
    return word
  })
}

function answerOnWord(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof TaskAnswerInputSchema>,
) {
  return Effect.gen(function* () {
    if (deps.subtree === undefined || args.personMessage === undefined)
      return yield* refusal(
        "Answering a request is unavailable on this computer.",
      )
    const subtree = deps.subtree
    const word = yield* personWordOf(deps, invocation, args.personMessage)
    const request = {
      interactionRequestId: yield* questionInteractionId(
        deps,
        invocation,
        args.taskId,
      ),
      answer: args.answer,
    }
    return yield* runSubtree({
      invocation,
      run: subtree.answerAsk({
        ...subtreeInvocation(invocation),
        request,
        word,
        ...(deps.configDrafts === undefined
          ? {}
          : { submitDraft: deps.configDrafts.submit }),
      }),
      output: subtreeCommandOutput,
    })
  })
}

function answerQuestionBelow(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: { readonly taskId: string; readonly answer: GatewayRecord },
) {
  return Effect.gen(function* () {
    if (deps.requestTasks === undefined)
      return yield* refusal(
        "Answering a question is unavailable on this computer.",
      )
    const received = yield* questionForTaskToAnswer({
      deps: yield* questionDependencies(deps),
      holder: invocation.task,
      reference: args.taskId,
    })
    const request = yield* deps.taskQueries
      .getTask(received.requestTaskId)
      .pipe(Effect.mapError(errorFromUnknown))
    const seat = Option.isNone(request)
      ? Option.none()
      : yield* taskSeatRoute({
          taskId: received.requestTaskId,
          spaceId: request.value.spaceRef.spaceId,
        }).pipe(
          Effect.map(Option.some),
          Effect.provideService(LocalComputerIdentity, deps.localComputer),
          Effect.mapError(errorFromUnknown),
        )
    if (Option.isSome(seat) && seat.value.kind === "remote") {
      if (deps.relayTaskAnswer === undefined || Option.isNone(request))
        return yield* refusal(
          `question_held_elsewhere: question ${args.taskId} is held on the person's other computer, which this computer cannot pass an answer on to now, so nothing was answered. It waits for the person.`,
        )
      const response = yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
        args.answer,
      ).pipe(Effect.mapError(errorFromUnknown))
      const relayed = yield* deps.relayTaskAnswer({
        requestId: received.interactionId,
        requestTaskId: received.requestTaskId,
        askingTaskId: received.askingTaskId,
        spaceId: request.value.spaceRef.spaceId,
        person: personRef(invocation.task.identity.personId),
        answeringTaskId: invocation.task.taskId,
        answeringAttemptId: sourceAttemptOf(invocation),
        response,
      })
      if (relayed.kind === "decided" && relayed.result.kind === "refused")
        return yield* refusal(
          `question_answer_refused: ${relayed.result.message}`,
        )
      return {
        summary:
          relayed.kind === "decided"
            ? "Answered the question on the computer that holds it. The Task that asked resumes with the answer."
            : "The answer waits for the computer that holds the question, and reaches it once that computer answers.",
        evidenceRefs: [],
        output: {
          kind: "question_answered",
          requestTaskId: received.requestTaskId,
          askingTaskId: received.askingTaskId,
          relayed: relayed.kind,
        },
      }
    }
    const output = {
      summary:
        "Answered the question. The Task that asked resumes with the answer.",
      evidenceRefs: [],
      output: {
        kind: "question_answered",
        requestTaskId: received.requestTaskId,
        askingTaskId: received.askingTaskId,
      },
    }
    yield* withDatabaseToolDecision({
      taskId: received.requestTaskId,
      output: Effect.succeed(output),
      operation: deps.requestTasks
        .settleByTask({
          requestTaskId: received.requestTaskId,
          answererTaskId: invocation.task.taskId,
          answererAttemptId: sourceAttemptOf(invocation),
          response: args.answer,
        })
        .pipe(
          Effect.mapError(
            (cause) => new Error(`question_answer_refused: ${cause.message}`),
          ),
        ),
    })
    return output
  })
}

function placeSizeText(size: PlaceSizeView | undefined) {
  if (size === undefined) return ""
  const gigabytes = size.memoryBytes / 1_073_741_824
  const memory = `${gigabytes >= 10 ? Math.round(gigabytes) : Math.round(gigabytes * 10) / 10} GB of memory`
  const cpus = `${String(size.cpuCount)} ${size.cpuCount === 1 ? "CPU" : "CPUs"}`
  return size.of === "computer"
    ? `, the computer's ${cpus} and ${memory}`
    : size.of === "vm_chosen"
      ? `, ${cpus} and ${memory}, as the Space's settings set it`
      : `, ${cpus} and ${memory}, the VM's default size, which the Space's settings can raise`
}

function placeRequestError(failure: PlaceFailure) {
  if (failure.code !== "refused" || failure.callUnknown)
    return new Error(failure.message)
  return new TaskVerbRejection({
    reason: "invalid_arguments",
    message: failure.message,
    explanation: failure.message,
  })
}

function describePlaces(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    if (deps.places === undefined)
      return yield* refusal(
        "Describing places is unavailable on this computer.",
      )
    const args = yield* strictDecode(PlacesToolInputSchema)(
      invocation.arguments,
    ).pipe(
      Effect.mapError(
        explainedRefusal(OuterTaskToolNames.places, invocation.arguments),
      ),
    )
    const asked = [
      args.place === undefined ? [] : ["place"],
      args.claim === undefined ? [] : ["claim"],
      args.release === undefined ? [] : ["release"],
      args.task === undefined ? [] : ["task"],
      args.wait === undefined ? [] : ["wait"],
    ].flat()
    if (asked.length > 1)
      return yield* Effect.fail(
        new TaskVerbRejection({
          reason: "invalid_arguments",
          message: `places takes one of place, claim, release, task and wait at a time, and was given ${asked.join(" and ")}.`,
          explanation:
            "Invalid arguments. Pass only one of place, claim, release, task or wait.",
        }),
      )
    if (args.wait !== undefined)
      return yield* waitForPlaces(deps, deps.places, invocation, args.wait)
    if (args.claim !== undefined) {
      const held = yield* deps.places
        .claim(invocation.task.taskId, args.claim)
        .pipe(Effect.mapError(placeRequestError))
      const named = args.claim.includes(":")
        ? args.claim
        : `${args.claim}:${held}`
      return {
        summary: `This Task holds ${named} until it releases it, settles or is cancelled. Name ${named} on a call to work in it.`,
        evidenceRefs: [],
        output: { held: named },
      }
    }
    if (args.release !== undefined) {
      const released = yield* deps.places
        .release(invocation.task.taskId, args.release)
        .pipe(Effect.mapError(placeRequestError))
      return {
        summary: `This Task let go of ${released.join(", ")}. A VM nobody else holds is thrown away once nothing runs in it.`,
        evidenceRefs: [],
        output: { released },
      }
    }
    if (args.task !== undefined) {
      const target = yield* namedTaskId({
        invocation,
        taskQueries: deps.taskQueries,
        shortIds: deps.shortIds,
        text: args.task,
      })
      const held = yield* deps.places
        .vms(invocation.task.taskId, { task: target })
        .pipe(Effect.mapError((failure) => new Error(failure.message)))
      const elsewhere = yield* deps.places.remoteVmLines(
        invocation.task.taskId,
        { task: target },
      )
      return {
        summary:
          held.length + elsewhere.length === 0
            ? `Task ${args.task} holds no VM and works in none now.`
            : [...placeVmLines(held), ...elsewhere].join("\n"),
        evidenceRefs: [],
        output: { vms: held },
      }
    }
    if (args.place !== undefined)
      yield* deps.places
        .keyOf(invocation.task.taskId, args.place)
        .pipe(Effect.mapError(placeRequestError))
    const places = yield* deps.places.describe(invocation.task.taskId, {
      tools: true,
      jobDevices: invocation.caller.canPlanJobs,
      ...(args.place === undefined ? {} : { only: args.place }),
    })
    const gateway = yield* deps.places.gatewayTools(invocation.task.taskId)
    if (args.place !== undefined && places.length === 0)
      return yield* refusal(
        unknownPlaceRefusal(
          args.place,
          (yield* deps.places.describe(invocation.task.taskId)).map(
            (place) => place.placeId,
          ),
        ),
      )
    const marked =
      deps.places === undefined
        ? []
        : yield* deps.places.checkedOutPlaces(invocation.task.taskId)
    const markedPlaces = checkedOutPlacesOf(marked)
    const placed = places.map(({ bareId, spoken: _spoken, ...place }) => ({
      ...place,
      filesCheckedOut: markedPlaces.has(placeKey(bareId, place.computerId)),
    }))
    const groups = (tools: ReadonlyArray<PlaceToolGroup>) =>
      tools
        .map((group) =>
          group.tools !== null
            ? `${group.name} (${group.tools} tools)`
            : group.pending === true
              ? `${group.name} (tools load on first use)`
              : group.name,
        )
        .join(", ")
    const limits = (place: (typeof placed)[number]) => [
      ...(place.cannot ?? []),
      ...unavailableMcpServerLines(
        (place.toolsNotHere ?? [])
          .filter((absent) => absent.reason !== place.notHosting)
          .map((absent) => ({
            serverName: absent.name,
            reason: absent.reason,
          })),
      ),
    ]
    const ports = yield* deps.places.portsOf(invocation.task.taskId)
    const portsLine =
      ports.length === 0
        ? ""
        : `Open ports: ${ports
            .map(
              (state) =>
                `${String(state.port)} in ${state.placeId ?? "its place"} (${state.web ? "web page" : "not a web page"}${state.state === "waiting" ? ", opens once the place session opens" : ""})`,
            )
            .join("; ")}`
    const vms = yield* deps.places
      .vms(invocation.task.taskId)
      .pipe(Effect.orElseSucceed(() => []))
    const vmsElsewhere = [
      ...(yield* deps.places.spareVmLines(invocation.task.taskId)),
      ...(yield* deps.places.remoteVmLines(invocation.task.taskId)),
      ...otherSpaceVmLines(
        yield* deps.places.vmsOfOtherSpaces(invocation.task.taskId),
      ),
    ]
    const mcpEvents =
      deps.mcpEventLines === undefined
        ? []
        : yield* deps.mcpEventLines(invocation.task)
    const placesOutput: Types.Mutable<PlacesToolOutput> = {
      places: placed,
      gateway,
    }
    if (vms.length > 0) placesOutput.vms = vms
    if (ports.length > 0)
      placesOutput.ports = ports.map((state) => ({
        port: {
          taskId: state.taskId,
          placeId: state.placeId,
          port: state.port,
        },
        web: state.web,
        state: state.state,
      }))
    return {
      summary: [
        [
          ...placed.map((place) =>
            place.app === undefined
              ? `${place.placeId}${place.inUse ? " (this Attempt)" : ""}${place.default ? " (the Space's default)" : ""}: ${place.os === null ? "" : `${placeSystemName(place.os)}, `}${place.state}${place.waiting === undefined ? "" : ` (${place.waiting})`}${placeSizeText(place.size)}, this Task's files ${place.filesCheckedOut ? "checked out" : "not checked out"}${place.tools === undefined || place.tools.length === 0 ? "" : `, ${groups(place.tools)}`}${limits(place).length === 0 ? "" : ` (${limits(place).join(" ")})`}`
              : `${place.placeId}: ${/^[aeiou]/iu.test(place.app) ? "an" : "a"} ${place.app} app, ${place.state}, so it runs only its own tools${place.tools === undefined || place.tools.length === 0 ? "" : `: ${groups(place.tools)}`}`,
          ),
          ...(gateway.length === 0
            ? []
            : [`on the Gateway, in no place: ${groups(gateway)}`]),
        ].join("; "),
        portsLine,
        ...(mcpEvents.length === 0
          ? []
          : [
              "MCP events, which a trigger on outer mcp.event with mcp {server, event, arguments} listens to:",
              ...mcpEvents,
            ]),
        ...(vms.length + vmsElsewhere.length === 0
          ? []
          : ["VMs:", ...placeVmLines(vms), ...vmsElsewhere]),
      ]
        .filter((line) => line.length > 0)
        .join("\n"),
      evidenceRefs: [],
      output: placesOutput,
    }
  })
}

function waitForPlaces(
  deps: TaskVerbDependencies,
  places: NonNullable<TaskVerbDependencies["places"]>,
  invocation: TaskPublishedToolInvocationInput,
  wait: string | ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const names = typeof wait === "string" ? [wait] : [...wait]
    const taskId = invocation.task.taskId
    const keys = yield* Effect.forEach(names, (name) =>
      places.keyOf(taskId, name).pipe(
        Effect.map((key) => ({ name, key })),
        Effect.mapError(placeRequestError),
      ),
    )
    const all = yield* places
      .describe(taskId)
      .pipe(Effect.mapError(errorFromUnknown))
    const here = (found: (typeof all)[number]) =>
      places.ownPlace(found.bareId) === placeKey(found.bareId, found.computerId)
    const askedFor = (found: (typeof all)[number]) =>
      keys.find(
        ({ name, key }) =>
          found.placeId === name ||
          (here(found)
            ? found.bareId
            : placeKey(found.bareId, found.computerId)) === key,
      )
    const isUp = (found: (typeof all)[number]) =>
      found.refusal !== null
        ? Effect.succeed(false)
        : found.state === "running" || (found.state === "idle" && here(found))
          ? Effect.succeed(true)
          : found.state === "idle" && deps.placeReaches !== undefined
            ? deps.placeReaches({
                computerId: found.computerId,
                computer: found.computer,
                personId: invocation.task.identity.personId,
                taskId,
                placeId: found.bareId,
              })
            : Effect.succeed(false)
    const upNow = yield* Effect.filter(
      all.filter(
        (found) => found.app === undefined && askedFor(found) !== undefined,
      ),
      isUp,
      { concurrency: "unbounded" },
    )
    const up = upNow[0] === undefined ? undefined : askedFor(upNow[0])
    if (up !== undefined)
      return {
        summary: `${up.name} is up now, so there is nothing to wait for: carry on in this turn.`,
        evidenceRefs: [],
        output: { waiting: false, up: up.name, places: names },
      }
    if (deps.control === undefined)
      return yield* refusal(
        "Waiting for a place is unavailable on this computer.",
      )
    const at = invocation.caller.startedAt
    yield* deps.control
      .accept({
        actorTaskId: taskId,
        taskId,
        from: { kind: "outer", reason: PLACES_WAIT_SOURCE },
        origin: placesWaitOrigin({
          personId: invocation.task.identity.personId,
          names,
          at,
        }),
        guidance: placesWaitTurnText(names),
        commandKey: `places-wait:${taskId}:${invocation.caller.toolCallId ?? at}`,
        requestedAt: at,
        whenBusy: "followUp",
      })
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A places wait could not queue the turn that ends it, so the Task does not wait for the place.",
                { taskId, places: names, cause: Cause.pretty(cause) },
              ),
        ),
      )
    return {
      summary: `Waiting for ${names.join(" or ")}: end your turn now. A new turn starts when ${names.length === 1 ? "it is" : "one of them is"} up, or when a message comes first. tools.files.task still reads and writes meanwhile.`,
      evidenceRefs: [],
      output: { waiting: true, places: names },
    }
  })
}

function modelLine(model: SpaceAgentHarnessModel) {
  const choices = [
    model.reasoning.length === 0
      ? ""
      : ` reasoning ${model.reasoning.join("|")}`,
    model.speed.length === 0 ? "" : ` speed ${model.speed.join("|")}`,
    model.available ? "" : " not available now",
  ].join("")
  return `${model.name} ${JSON.stringify(model.model)}${choices}`
}

function harnessLine(harness: SpaceAgentHarness) {
  const signIns =
    harness.signIns.length === 0
      ? "no sign-in with an available model"
      : `signed in with ${harness.signIns.join(", ")}`
  const options = harness.options.map(
    (option) =>
      `${option.label} (${option.id}) ${option.inEffect ? "on" : option.on ? `on, but not in effect without the ${option.signIn ?? ""} sign-in` : "off"}`,
  )
  return [
    `${harness.name} (${harness.harness}), ${signIns}`,
    ...(options.length === 0 ? [] : [`options: ${options.join("; ")}`]),
    harness.models.length === 0
      ? "no models"
      : `models: ${harness.models.map(modelLine).join("; ")}`,
  ].join("; ")
}

function describeModels(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    if (deps.harnesses === undefined)
      return yield* refusal(
        "Describing models is unavailable on this computer.",
      )
    yield* strictDecode(ModelsToolInputSchema)(invocation.arguments).pipe(
      Effect.mapError(
        explainedRefusal(OuterTaskToolNames.models, invocation.arguments),
      ),
    )
    const owner = yield* deps.taskQueries
      .getTaskOwnerBinding(invocation.task.taskId)
      .pipe(Effect.mapError(errorFromUnknown))
    if (owner === null)
      return yield* refusal(
        "This Task has no owner to read its Space's agent for.",
      )
    const harnesses = yield* deps.harnesses({
      spaceId: invocation.task.identity.spaceId,
      personId: invocation.task.identity.personId,
      ownerPrincipal: owner.ownerPrincipal,
    })
    return {
      summary:
        harnesses.length === 0
          ? "This Space's agent has no harness that can run Tasks here."
          : harnesses.map(harnessLine).join("\n"),
      evidenceRefs: [],
      output: { harnesses },
    }
  })
}

function spaceModelOf(selection: ExecutionSelectionTuple): SpaceModel {
  const model = {
    harness: selection.processorId,
    provider: selection.modelRouteRef.accessProviderId,
    route: selection.modelRouteRef.routeId,
  }
  return selection.reasoning.kind === "set" &&
    selection.reasoning.value !== undefined
    ? { ...model, reasoning: selection.reasoning.value }
    : model
}

function spacePlaceLine(
  place: Pick<
    PlaceDescription,
    "placeId" | "computer" | "state" | "waiting" | "default" | "refusal"
  >,
) {
  return `${place.placeId} on ${place.computer}, ${place.state}${place.waiting === undefined ? "" : ` (${place.waiting})`}${place.default ? ", default" : ""}${place.refusal === null ? "" : `, cannot run now: ${place.refusal}`}`
}

function spaceOwner(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return deps.taskQueries.getTaskOwnerBinding(invocation.task.taskId).pipe(
    Effect.mapError(errorFromUnknown),
    Effect.flatMap((owner) =>
      owner === null
        ? refusal("This Task has no owner to read its Spaces for.")
        : Effect.succeed(owner.ownerPrincipal),
    ),
  )
}

function describeSpaces(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const { subtree, places, harnesses, defaultSelection, ruleFiles } = deps
    if (
      subtree === undefined ||
      places === undefined ||
      harnesses === undefined ||
      defaultSelection === undefined ||
      ruleFiles === undefined
    )
      return yield* refusal(
        "Describing Spaces is unavailable on this computer.",
      )
    const args = yield* strictDecode(SpacesToolInputSchema)(
      invocation.arguments,
    ).pipe(
      Effect.mapError(
        explainedRefusal(OuterTaskToolNames.spaces, invocation.arguments),
      ),
    )
    const ownerPrincipal = yield* spaceOwner(deps, invocation)
    const ownSpaceId = invocation.task.identity.spaceId
    const settingsOf = (space: SpaceSubtreeListedSpace) =>
      Effect.gen(function* () {
        const subject = {
          spaceId: space.spaceId,
          personId: space.personId,
          ownerPrincipal,
        }
        const chosen = yield* defaultSelection(subject)
        const placed = yield* places.describeSpace({
          spaceId: space.spaceId,
          personId: space.personId,
        })
        return {
          subject,
          defaultModel: Option.match(chosen, {
            onNone: () => null,
            onSome: (choice) => spaceModelOf(choice.selection),
          }),
          places: placed.map(
            ({
              bareId: _bareId,
              spoken: _spoken,
              inUse: _inUse,
              folder: _folder,
              ...place
            }) => place,
          ),
        }
      })
    const heading = (space: SpaceSubtreeListedSpace) =>
      `${space.name} (${space.spaceSlug}, ${space.spaceId})${space.spaceId === ownSpaceId ? ", this Space" : ""}`
    const defaultLine = (model: SpaceModel | null) =>
      model === null
        ? "no default model it can run now"
        : `default model ${JSON.stringify(model)}`
    if (args.space === undefined) {
      const listed = yield* subtreeValue(
        invocation,
        subtree.spaces(subtreeInvocation(invocation)),
      )
      const rows = yield* Effect.forEach(listed, (space) =>
        settingsOf(space).pipe(
          Effect.map((settings) => ({
            spaceId: space.spaceId,
            slug: space.spaceSlug,
            name: space.name,
            description: firstLineOf(space.description),
            thisSpace: space.spaceId === ownSpaceId,
            defaultModel: settings.defaultModel,
            places: settings.places.map((place) => ({
              placeId: place.placeId,
              name: place.name,
              computer: place.computer,
              state: place.state,
              default: place.default,
              refusal: place.refusal,
            })),
          })),
        ),
      )
      return {
        summary: listed
          .map((space, index) => {
            const row = rows[index]!
            return [
              `${heading(space)}${row.description === null ? "" : `: ${row.description}`}`,
              defaultLine(row.defaultModel),
              row.places.length === 0
                ? "no places"
                : `places: ${row.places.map(spacePlaceLine).join("; ")}`,
            ].join("; ")
          })
          .join("\n"),
        evidenceRefs: [],
        output: { spaces: rows },
      }
    }
    const asked = args.space
    const visible = yield* subtreeValue(
      invocation,
      subtree.spaces(subtreeInvocation(invocation)),
    )
    const named = visible.find(
      (space) => space.spaceId === asked || space.spaceSlug === asked,
    )
    if (named === undefined)
      return yield* subtreeValue(
        invocation,
        subtree.readSpace({ ...subtreeInvocation(invocation), space: asked }),
      ).pipe(
        Effect.andThen(
          refusal(`Space ${asked} could not be read. Nothing was read.`),
        ),
      )
    const settings = yield* settingsOf(named)
    const rules = yield* ruleFiles(settings.subject)
    const offered = yield* harnesses(settings.subject)
    const read = {
      summary: [
        `${heading(named)}${named.description === null ? "" : `: ${named.description}`}`,
        defaultLine(settings.defaultModel),
        settings.places.length === 0
          ? "No places are attached."
          : `Places: ${settings.places.map(spacePlaceLine).join("; ")}`,
        offered.length === 0
          ? "Its agent has no harness that can run Tasks."
          : offered.map(harnessLine).join("\n"),
        rules.length === 0
          ? "It has no rules or instructions."
          : rules.map((rule) => `${rule.path}:\n${rule.content}`).join("\n\n"),
      ].join("\n"),
      evidenceRefs: [],
      output: {
        space: {
          spaceId: named.spaceId,
          slug: named.spaceSlug,
          name: named.name,
          description: named.description,
          thisSpace: named.spaceId === ownSpaceId,
        },
        defaultModel: settings.defaultModel,
        places: settings.places,
        harnesses: offered,
        rules,
      },
    }
    return yield* commitDatabaseTool(
      [invocation.task.taskId],
      subtreeValue(
        invocation,
        subtree.readSpace({ ...subtreeInvocation(invocation), space: asked }),
      ).pipe(Effect.as(read)),
    )
  })
}

function firstLineOf(text: string | null) {
  const line = text?.split("\n").find((candidate) => candidate.trim() !== "")
  return line === undefined ? null : line.trim()
}

function modelNotInSpace(input: {
  readonly deps: TaskVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly nodes: ReadonlyArray<CreateTaskNode>
  readonly spaceId: string
  readonly spaceName: string | undefined
}) {
  return Effect.gen(function* () {
    const named = input.nodes.flatMap((node) => {
      const selection = node.model ?? node.executionSelection
      return selection === undefined ? [] : [{ key: node.key, selection }]
    })
    if (named.length === 0 || input.deps.harnesses === undefined)
      return undefined
    const owner = yield* input.deps.taskQueries
      .getTaskOwnerBinding(input.invocation.task.taskId)
      .pipe(Effect.orElseSucceed(() => null))
    if (owner === null) return undefined
    const offered = yield* input.deps
      .harnesses({
        spaceId: input.spaceId,
        personId: input.invocation.task.identity.personId,
        ownerPrincipal: owner.ownerPrincipal,
      })
      .pipe(Effect.orElseSucceed((): ReadonlyArray<SpaceAgentHarness> => []))
    if (offered.length === 0) return undefined
    const where =
      input.spaceName === undefined ? "this Space" : `Space ${input.spaceName}`
    const lister =
      input.spaceName === undefined
        ? "models lists them"
        : `spaces with space "${input.spaceName}" lists them`
    for (const { key, selection } of named) {
      const model = spaceModelOf(selection)
      const harness = offered.find((entry) => entry.harness === model.harness)
      const named = `the ${model.harness} harness with ${model.route} through ${model.provider}`
      if (harness === undefined)
        return `model_not_in_space: node ${key} names ${named}, and ${where} has no ${model.harness} harness: it has ${offered.map((entry) => entry.harness).join(", ")}; ${lister}. Nothing was created.`
      if (
        harness.models.length > 0 &&
        !harness.models.some(
          (entry) =>
            entry.model.provider === model.provider &&
            entry.model.route === model.route,
        )
      )
        return `model_not_in_space: node ${key} names ${named}, which ${where} does not have; ${lister}. Nothing was created.`
    }
    return undefined
  })
}

function subtreeSearchSummary(count: number, text: SpaceSubtreeFound["text"]) {
  if (text?.kind === "missing")
    return `Found ${count} Task item(s) in this Space's subtree by title and short id only; what was said and done in Tasks was not searched: ${text.reason}`
  if (text?.kind === "partial")
    return `Found ${count} Task item(s) in this Space's subtree. The history is still being made, and ${text.tasksLeft} Task(s) are not in it yet: unless one of them changed since, it was matched only by its title and short id, not by its goal, result, artifacts or what was said and done in it.`
  return `Found ${count} Task item(s) in this Space's subtree.`
}

function searchSubtree(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    if (deps.subtree === undefined)
      return yield* refusal("Searching tasks is unavailable on this computer.")
    const subtree = deps.subtree
    const args = yield* strictDecode(SpaceSubtreeSearchInputSchema)(
      invocation.arguments,
    ).pipe(
      Effect.mapError(
        explainedRefusal(OuterTaskToolNames.searchTasks, invocation.arguments),
      ),
    )
    const parent =
      args.parent === undefined
        ? undefined
        : yield* namedTaskId({ ...deps, invocation, text: args.parent })
    const request = {
      query: args.query ?? "",
      limit: args.limit ?? SPACE_SUBTREE_SEARCH_PAGE,
      cursor: args.cursor ?? null,
      ...(parent === undefined ? {} : { parent }),
    }
    const asked = { ...subtreeInvocation(invocation), request }
    const texts = yield* Effect.result(subtree.matchText(asked))
    return yield* commitDatabaseTool(
      [invocation.task.taskId],
      runSubtree({
        invocation,
        run: Result.isSuccess(texts)
          ? subtree.search({ ...asked, texts: texts.success })
          : Effect.fail(texts.failure),
        output: ({ result, text }) =>
          Schema.encodeEffect(SpaceSubtreeSearchResultSchema)(result).pipe(
            Effect.map((output) => ({
              summary: subtreeSearchSummary(result.items.length, text),
              evidenceRefs: [],
              output,
            })),
          ),
      }),
    )
  })
}

type Created = Omit<CreatedTask, "runsOn">

type CreatedRunning = {
  readonly entry: CreatedTask
  readonly program: boolean
}

const PROGRAM_NAMES = {
  shell: "a shell program",
  code_mode: "a Code Mode program",
} as const

function placeRunsIn(
  places: TaskVerbDependencies["places"],
  taskId: string,
  pin: TaskRecord["place"],
) {
  if (pin?.parentWorkspace !== undefined)
    return Effect.succeed("in its creator's working copy")
  if (pin?.list === undefined)
    return Effect.succeed("on the Space's list of places")
  return Effect.forEach(pin.list, (entry) =>
    entry.host === undefined || places === undefined
      ? Effect.succeed(entry.placeId)
      : places.nameOf(taskId, placeKey(entry.placeId, entry.host.computerId)),
  ).pipe(Effect.map((names) => `in ${names.join(", else ")}`))
}

function taskRunsOn(
  places: TaskVerbDependencies["places"],
  taskId: string,
  record: TaskRecord,
) {
  const selection = record.executionSelection.selection
  const language = programLanguageOf(record.executor)
  const execution =
    language !== undefined
      ? PROGRAM_NAMES[language]
      : selection === undefined
        ? "the Space's default harness and model"
        : `the ${selection.processorId} harness with ${selection.modelRouteRef.routeId}, reasoning ${selection.reasoning.kind === "set" ? selection.reasoning.value : "the model's default"}`
  return placeRunsIn(places, taskId, record.place).pipe(
    Effect.map((runsIn) => `${execution}, ${runsIn}`),
  )
}

function createdRunning(
  { taskQueries, places }: Pick<TaskVerbDependencies, "taskQueries" | "places">,
  created: ReadonlyArray<Created>,
) {
  return Effect.forEach(created, (entry) =>
    taskQueries.getTaskRecord(entry.taskId).pipe(
      Effect.mapError(errorFromUnknown),
      Effect.flatMap((record) =>
        Option.isNone(record)
          ? Effect.succeed({
              runsOn: "a Task this computer does not hold",
              program: false,
            })
          : taskRunsOn(places, entry.taskId, record.value).pipe(
              Effect.map((runsOn) => ({
                runsOn,
                program: programLanguageOf(record.value.executor) !== undefined,
              })),
            ),
      ),
      Effect.map(
        ({ runsOn, program }): CreatedRunning => ({
          entry: { ...entry, runsOn },
          program,
        }),
      ),
    ),
  )
}

function dependencyReader(invocation: TaskPublishedToolInvocationInput) {
  return Effect.succeed(personRef(invocation.task.identity.personId)).pipe(
    Effect.map((principal): OwnerPrincipalRef | undefined => principal),
    Effect.catch(() => Effect.succeed(undefined)),
  )
}

function readableExisting(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  taskId: string,
  spaceId: string,
) {
  return Effect.gen(function* () {
    if (deps.database === undefined)
      return yield* refusal(
        `dependency_unreadable: Task ${taskId} cannot be checked on this computer.`,
      )
    return yield* readableDependency({
      taskId,
      spaceId,
      reader: yield* dependencyReader(invocation),
    }).pipe(
      Effect.provideService(TaskQueryService, deps.taskQueries),
      Effect.provideService(SqliteGatewayDatabase, deps.database),
      Effect.mapError((cause) => new Error(cause.message)),
    )
  })
}

function existingDependency(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  spaceId: string,
) {
  return (
    dependency: TaskCreateNode["dependsOn"] extends
      | ReadonlyArray<infer D>
      | undefined
      ? D
      : never,
  ) =>
    Effect.gen(function* () {
      if (!("taskId" in dependency)) return dependency
      const taskId = yield* namedTaskId({
        ...deps,
        invocation,
        text: dependency.taskId,
      })
      const upstream = yield* readableExisting(
        deps,
        invocation,
        taskId,
        spaceId,
      )
      return { ...dependency, taskId: upstream.taskId }
    })
}

function resolveExistingTasks(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  spaceId: string,
  trees: ReadonlyArray<TaskCreateNode>,
): Effect.Effect<ReadonlyArray<TaskCreateNode>, Error> {
  const resolve = (
    node: TaskCreateNode,
  ): Effect.Effect<TaskCreateNode, Error> =>
    Effect.gen(function* () {
      const dependsOn =
        node.dependsOn === undefined
          ? undefined
          : yield* Effect.forEach(
              node.dependsOn,
              existingDependency(deps, invocation, spaceId),
            )
      const children =
        node.children === undefined
          ? undefined
          : yield* Effect.forEach(node.children, resolve)
      const resolved: Types.Mutable<TaskCreateNode> = { ...node }
      if (
        node.resultsTo !== undefined &&
        node.resultsTo !== TASK_RESULTS_TO_CONVERSATION
      )
        resolved.resultsTo = yield* namedTaskId({
          ...deps,
          invocation,
          text: node.resultsTo,
        })
      if (dependsOn !== undefined) resolved.dependsOn = dependsOn
      if (children !== undefined) resolved.children = children
      return resolved
    })
  return Effect.forEach(trees, resolve)
}

const decodeDeliveredActor = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.Union([Schema.NonEmptyString, Schema.Number]),
    name: Schema.optional(Schema.NonEmptyString),
  }),
)

const decodeDeliveredTurn = Schema.decodeUnknownOption(
  Schema.Struct({
    conversation: Schema.optional(
      Schema.Struct({ kind: Schema.optional(Schema.NonEmptyString) }),
    ),
    identity: Schema.optional(
      Schema.Struct({
        externalEventId: Schema.optional(Schema.NonEmptyString),
      }),
    ),
  }),
)

function triggerDelivery(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    if (deps.database === undefined) return undefined
    const sourceAttemptId = invocation.caller.sourceAttemptId
    const task = invocation.task
    const startedWith = yield* consumedEventOf(sourceAttemptId).pipe(
      Effect.provideService(SqliteGatewayDatabase, deps.database),
      Effect.mapError(errorFromUnknown),
    )
    if (startedWith === null) return undefined
    const fired = yield* readFiredTriggerEvent({ task, ref: startedWith }).pipe(
      Effect.provideService(SqliteGatewayDatabase, deps.database),
      Effect.mapError(errorFromUnknown),
    )
    if (Option.isNone(fired)) return undefined
    const event = fired.value.event
    if (event.kind !== "source" || event.subject === undefined) return undefined
    const delivery: Types.Mutable<TaskDelivery> = {
      channel: event.bundle,
      event: event.event,
      arrivalId: event.arrivalId,
      thread: event.subject,
    }
    const sender = decodeDeliveredActor(event.actor)
    if (Option.isSome(sender)) {
      const named: Types.Mutable<NonNullable<TaskDelivery["sender"]>> = {
        id: String(sender.value.id),
      }
      if (sender.value.name !== undefined) named.name = sender.value.name
      delivery.sender = named
    }
    const turn = decodeDeliveredTurn(event.payload)
    if (Option.isSome(turn)) {
      const chat = turn.value.conversation?.kind
      const messageId = turn.value.identity?.externalEventId
      if (chat !== undefined) delivery.chat = chat
      if (messageId !== undefined) delivery.messageId = messageId
    }
    return { event, triggerTask: task, delivery }
  })
}

function childHandleGateway(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  parent: StoredTask,
) {
  return Effect.gen(function* () {
    const seat = yield* taskSeatRoute({
      taskId: parent.taskId,
      spaceId: parent.identity.spaceId,
    }).pipe(
      Effect.provideService(LocalComputerIdentity, deps.localComputer),
      Effect.mapError(errorFromUnknown),
    )
    if (
      seat.kind !== "local" ||
      !seat.held ||
      invocation.task.taskId !== parent.taskId
    )
      return yield* refusal(
        "Only the computer holding the parent Task can confirm child handles.",
      )
    return (
      (yield* (
        deps.handles?.gatewayHome(parent.taskId) ?? Effect.succeed(undefined)
      )) ?? seat.computer.computerId
    )
  })
}

function admitInRoot(input: {
  readonly automatic: ReadonlySet<string>
  readonly handlesByKey: ReturnType<typeof taskHandlesByKey>
  readonly deps: TaskVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly parent: StoredTask
  readonly creator: StoredTask
  readonly trees: ReadonlyArray<TaskCreateNode>
  readonly proposalId: string
  readonly forkedConversation: ReadonlyArray<TaskForkedTurn>
  readonly fileHandoff: TaskFileHandoff
  readonly keepFiles: Effect.Effect<void, Error>
  readonly forwardedByKey?: ReadonlyMap<string, ReadonlyArray<ForwardedTurn>>
  readonly actsFor?: ReadonlyMap<string, string>
  readonly anchors?: ReadonlyMap<string, string>
  readonly onCreated?: (
    created: ReadonlyArray<Created>,
    admittedNow: boolean,
  ) => Effect.Effect<void, Error, Crypto.Crypto>
}): Effect.Effect<ReadonlyArray<Created>, Error, Crypto.Crypto> {
  const { deps, invocation, parent } = input
  const admit = Effect.gen(function* () {
    const nodes = flattenTaskCreateTrees(input.trees)
    const root = yield* deps.taskTrees
      .getRoot(parent.rootRef.taskId)
      .pipe(Effect.mapError(errorFromUnknown))
    if (Option.isNone(root))
      return yield* refusal(
        `The root Task of Task ${parent.taskId} is not held on this computer.`,
      )
    if (root.value.kind === "ordinary") {
      const triggered = yield* triggerDelivery(deps, invocation)
      const delivery = triggered?.delivery
      const senderTurn = nodes.some(({ node }) => node.runsAs === "sender")
      const originEvidenceRef = parent.initiatingEvidenceRefs[0]
      if (originEvidenceRef === undefined)
        return yield* refusal(
          `Task ${parent.taskId} has no admitted Evidence to create Tasks under.`,
        )
      const answered = (yield* AnsweredAsks).get(input.proposalId)
      const committed =
        answered === undefined
          ? yield* deps.graphAdmission
              .admittedReceipt({ parent, proposalId: input.proposalId })
              .pipe(
                Effect.mapError(errorFromUnknown),
                Effect.map(
                  Option.map((receipt) =>
                    receipt.labelMap.map((entry) => ({
                      label: entry.label,
                      taskId: entry.taskRef.taskId,
                    })),
                  ),
                ),
              )
          : Option.some(answered.created)
      if (Option.isSome(committed)) {
        const taskIdByKey = new Map<string, string>(
          committed.value.map((entry) => [entry.label, entry.taskId]),
        )
        if (
          taskIdByKey.size !== nodes.length ||
          nodes.some(({ node }) => !taskIdByKey.has(node.key))
        )
          return yield* refusal(
            `key_reused: create call ${input.proposalId} already created a different tree.`,
          )
        for (const { node, parentKey } of nodes) {
          const prior = yield* deps.taskQueries
            .getTaskRecord(taskIdByKey.get(node.key)!)
            .pipe(Effect.mapError(errorFromUnknown))
          const requested = input.automatic.has(node.key)
          if (Option.isNone(prior)) {
            if (requested)
              return yield* refusal(
                "Wait for the previously accepted Task to arrive before retrying this spawn.",
              )
            continue
          }
          const origin = prior.value.origin
          if (!requested && !automaticChild(origin)) continue
          const expectedParent =
            parentKey === null ? parent.taskId : taskIdByKey.get(parentKey)!
          if (
            !requested ||
            !automaticChild(origin) ||
            prior.value.identity.spaceId !== parent.identity.spaceId ||
            prior.value.identity.personId !== parent.identity.personId ||
            prior.value.rootRef.taskId !== parent.rootRef.taskId ||
            origin.metadata?.childIntentDigest !==
              resourceRevision({
                goal: node.goal,
                key: node.key,
                parent: expectedParent,
              })
          )
            return yield* refusal(
              "key_reused: this key already created a different child Task.",
            )
        }
        const created = nodes.map(({ node, parentKey }) => ({
          key: node.key,
          taskId: taskIdByKey.get(node.key)!,
          parentTaskId:
            parentKey === null ? parent.taskId : taskIdByKey.get(parentKey)!,
        }))
        if (input.onCreated !== undefined)
          yield* deps.kernel.withTaskTransaction(
            parent.taskId,
            input.onCreated(created, false),
          )
        return created
      }
      if (senderTurn && triggered === undefined)
        return yield* refusal(
          "sender_turn_without_delivery: only a trigger Attempt runs a Task as its delivery's sender, for the delivery it started with.",
        )
      const sender =
        senderTurn && triggered !== undefined
          ? yield* (
              deps.senderAccount ??
              (() => Effect.succeed(Option.none<DeliverySenderAccount>()))
            )({
              personId: parent.identity.personId,
              spaceId: parent.identity.spaceId,
              event: triggered.event,
            })
          : Option.none<DeliverySenderAccount>()
      if (senderTurn && triggered !== undefined && Option.isNone(sender))
        return yield* refusal(
          `sender_not_linked: the sender of arrival ${triggered.delivery.arrivalId} is not an identity the author of Task ${parent.taskId} or one member of its Space linked, so their message is content the Task reads, never their turn.`,
        )
      if (
        Option.isSome(sender) &&
        sender.value.personId !== parent.identity.personId &&
        nodes.some(
          ({ node }) => node.runsAs === "sender" && node.standing === true,
        )
      )
        return yield* refusal(
          `sender_turn_standing: the sender of arrival ${triggered?.delivery.arrivalId} is not the author of Task ${parent.taskId}, so their own turn is one request and does not stand.`,
        )
      const gatewayHandles = new Map<
        string,
        { computerId: string; digest: string | null }
      >()
      if (input.automatic.size > 0) {
        if (!deps.handles)
          return yield* refusal(
            "Automatic placement requires the parent Task's own Gateway to confirm its handles.",
          )
        const computerId = yield* childHandleGateway(deps, invocation, parent)
        for (const key of input.automatic) {
          const digest = yield* deps.handles.childGatewayHandleDigest({
            parentTaskId: parent.taskId,
            identity: parent.identity,
            override: input.handlesByKey.get(key),
          })
          gatewayHandles.set(key, { computerId, digest })
        }
      }
      const admitOnce = Effect.gen(function* () {
        const current = yield* deps.taskTrees
          .getRoot(parent.rootRef.taskId)
          .pipe(Effect.mapError(errorFromUnknown))
        const ordinary = Option.getOrUndefined(current)
        if (ordinary === undefined || ordinary.kind !== "ordinary")
          return yield* refusal(
            `The root Task of Task ${parent.taskId} is no longer open to new Tasks.`,
          )
        const proposal = yield* Effect.try({
          try: () =>
            decodeTaskGraphProposal({
              proposalId: input.proposalId,
              rootId: ordinary.rootId,
              expectedPriorHeadRevisionId: ordinary.graphHeadRevisionId,
              rootGoalRef: ordinary.goalHead,
              parentTaskId: parent.taskId,
              originEvidenceRef,
              trees: input.trees,
              fileHandoff: input.fileHandoff,
            }),
          catch: errorFromUnknown,
        })
        const admission: Types.Mutable<TaskGraphAdmissionInput> = {
          automatic: input.automatic,
          gatewayHandles,
          adoptionPlace: deps.places?.adoptionPlace,
          proposal,
          actorAttemptId: invocation.caller.attemptId,
          authorityRefs: invocation.authorityRefs,
          proposedAt: invocation.caller.startedAt,
          forkedConversation: input.forkedConversation,
        }
        if (delivery !== undefined) admission.delivery = delivery
        if (Option.isSome(sender)) admission.sender = sender.value
        if (input.actsFor !== undefined) admission.actsFor = input.actsFor
        if (input.anchors !== undefined) admission.anchors = input.anchors
        if (input.onCreated !== undefined)
          admission.onCommitted = (receipt) => {
            const taskIdByKey = new Map<string, string>(
              receipt.labelMap.map((entry) => [
                entry.label,
                entry.taskRef.taskId,
              ]),
            )
            return input.onCreated!(
              nodes.map(({ node, parentKey }) => ({
                key: node.key,
                taskId: taskIdByKey.get(node.key)!,
                parentTaskId:
                  parentKey === null
                    ? parent.taskId
                    : taskIdByKey.get(parentKey)!,
              })),
              true,
            )
          }
        admission.recordsWith = input.keepFiles
        return yield* deps.graphAdmission.admit(admission)
      })
      const receipt = yield* admitOnce.pipe(
        Effect.retry({
          times: 2,
          while: (cause) =>
            cause instanceof TaskGraphAdmissionRefused &&
            cause.refusal.kind === "stale_task_head",
        }),
        Effect.catch((cause) =>
          Effect.gen(function* () {
            const rootSeat = yield* taskSeatRoute({
              taskId: parent.rootRef.taskId,
              spaceId: parent.identity.spaceId,
            }).pipe(
              Effect.provideService(LocalComputerIdentity, deps.localComputer),
              Effect.option,
            )
            if (Option.isNone(rootSeat) || rootSeat.value.kind !== "remote")
              return yield* Effect.fail(cause)
            const viewed = yield* deps.taskQueries
              .getTask(parent.taskId)
              .pipe(Effect.mapError(errorFromUnknown))
            if (Option.isNone(viewed)) return yield* Effect.fail(cause)
            const asked = yield* deps.graphAdmission.askedOnItsBehalf({
              automatic: input.automatic,
              rootComputerId: rootSeat.value.computer.computerId,
              parent: viewed.value,
              trees: input.trees,
              actorAttemptId: invocation.caller.attemptId,
            })
            const { vm: _vm, ...creatorPreference } = input.creator.place ?? {}
            yield* input.keepFiles
            return yield* new AskHeldElsewhere({
              rootId: parent.rootRef.taskId,
              spaceId: parent.identity.spaceId,
              person: personRef(parent.identity.personId),
              askingTaskId: parent.taskId,
              attemptId: invocation.caller.attemptId,
              anchorTurnId: asked.anchorTurnId,
              message:
                "The computer that holds this Task's tree has to admit the new Tasks.",
              ask: {
                kind: "graph",
                key: input.proposalId,
                ...(input.automatic.size
                  ? {
                      automatic: [...input.automatic],
                      gatewayHandles: [...gatewayHandles].map(
                        ([key, { digest }]) => ({ key, digest }),
                      ),
                    }
                  : {}),
                parentTaskId: parent.taskId,
                originEvidenceRef,
                trees: input.trees,
                fileHandoff: input.fileHandoff,
                authorityRefs: [...invocation.authorityRefs],
                proposedAt: invocation.caller.startedAt,
                forkedConversation: [...input.forkedConversation],
                creatorPlacement: input.creator.place
                  ? creatorPreference
                  : undefined,
                placements: asked.placements,
                delivery,
                senderPersonId: Option.getOrUndefined(sender)?.personId,
                forwarded:
                  input.forwardedByKey === undefined ||
                  input.forwardedByKey.size === 0
                    ? undefined
                    : [...input.forwardedByKey].map(([key, turns]) => ({
                        key,
                        turns,
                      })),
              },
            })
          }),
        ),
        Effect.mapError((cause) =>
          cause instanceof AskHeldElsewhere
            ? cause
            : cause instanceof TaskGraphAdmissionRefused
              ? new Error(`${cause.refusal.kind}: ${cause.message}`)
              : errorFromUnknown(cause),
        ),
      )
      const taskIdByKey = new Map<string, string>(
        receipt.labelMap.map((entry) => [entry.label, entry.taskRef.taskId]),
      )
      if (Option.isSome(sender))
        yield* authorSendersOpeningTurns({
          deps,
          author: personRef(sender.value.personId),
          taskIds: nodes.flatMap(({ node }) =>
            node.runsAs === "sender" ? [taskIdByKey.get(node.key)!] : [],
          ),
          submissionKey: input.proposalId,
        })
      return nodes.map(({ node, parentKey }) => ({
        key: node.key,
        taskId: taskIdByKey.get(node.key)!,
        parentTaskId:
          parentKey === null ? parent.taskId : taskIdByKey.get(parentKey)!,
      }))
    }
    return yield* refusal(
      `The root Task of Task ${parent.taskId} is no longer open to new Tasks.`,
    )
  })
  return input.automatic.size
    ? deps.spawnAdmissions.withPermit(parent.rootRef.taskId, admit)
    : admit
}

function authorSendersOpeningTurns(input: {
  readonly deps: TaskVerbDependencies
  readonly author: ReturnType<typeof personRef>
  readonly taskIds: ReadonlyArray<string>
  readonly submissionKey: string
}) {
  const record = input.deps.recordTurnAuthor
  if (record === undefined) return Effect.void
  return Effect.forEach(
    input.taskIds,
    (taskId) =>
      Effect.gen(function* () {
        const task = yield* input.deps.taskQueries
          .getTask(taskId)
          .pipe(Effect.mapError(errorFromUnknown))
        if (Option.isNone(task))
          return yield* refusal(
            `Task ${taskId} was created but is not readable, so its sender's turn has no author.`,
          )
        const opening = initialTaskTurn(task.value)
        if (opening === undefined)
          return yield* refusal(
            `Task ${taskId} was created without an opening turn, so its sender's turn has no author.`,
          )
        return yield* record({
          task: task.value,
          turnId: opening.turnId,
          submissionKey: `${input.submissionKey}:${taskId}`,
          author: input.author,
        })
      }),
    { discard: true },
  )
}

function conversationFor(input: {
  readonly deps: TaskVerbDependencies
  readonly creator: StoredTask
  readonly trees: ReadonlyArray<TaskCreateNode>
}) {
  return Effect.gen(function* () {
    if (
      !flattenTaskCreateTrees(input.trees).some(
        ({ node }) => node.forkTurns !== undefined,
      )
    )
      return []
    if (input.deps.conversations === undefined)
      return yield* refusal(
        "forkTurns copies the creator's conversation, which this computer cannot read.",
      )
    return yield* creatorConversation({
      conversations: input.deps.conversations,
      creator: input.creator,
    })
  })
}

function namedFilesOf(input: {
  readonly deps: TaskVerbDependencies
  readonly sender: { readonly taskId: string }
  readonly attemptId: string
  readonly files:
    | ReadonlyArray<{ readonly path: string; readonly place?: string }>
    | undefined
}): Effect.Effect<
  {
    readonly files: ReadonlyArray<MessageFile>
    readonly keep: Effect.Effect<void, Error>
    readonly notices: ReadonlyArray<string>
  },
  Error,
  Scope.Scope
> {
  return Effect.gen(function* () {
    const named = input.files ?? []
    if (named.length === 0) return { files: [], keep: Effect.void, notices: [] }
    const sentFiles = Option.flatten(
      Option.fromNullishOr(input.deps.messages?.sentFiles),
    )
    if (Option.isNone(sentFiles))
      return yield* refusal(
        "files_unavailable: this Task cannot hand on the bytes of its named files. Nothing was created or sent.",
      )
    const handed: Array<MessageFile> = []
    const staged: Array<StagedSentFile> = []
    for (const file of named) {
      const name = file.path.split("/").at(-1) ?? file.path
      const stored = yield* sentFiles.value.stage({
        taskId: input.sender.taskId,
        attemptId: input.attemptId,
        path: file.path,
        place: file.place,
        mediaType: mediaTypeOfFileName(name),
      })
      if ("unfound" in stored)
        return yield* refusal(
          `file_unreadable: ${unfoundFileReason(file.path, stored)}. Nothing was created or sent.`,
        )
      staged.push(stored)
      handed.push({
        name,
        mediaType: stored.mediaType,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
      })
    }
    return {
      files: messageFilesNamedApart(handed),
      keep: Effect.forEach(staged, (file) => file.publish, { discard: true }),
      notices: staged.flatMap((file) =>
        file.notice === undefined ? [] : [file.notice],
      ),
    }
  })
}

function filesOfDelivery(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const none: ReadonlyArray<MessageFile> = []
    if (deps.deliveredFiles === undefined) return none
    const triggered = yield* triggerDelivery(deps, invocation)
    return triggered === undefined
      ? none
      : yield* deps.deliveredFiles({ event: triggered.event })
  })
}

function filesHandedOn(input: {
  readonly deps: TaskVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly creator: StoredTask
}) {
  return Effect.gen(function* () {
    const own =
      input.deps.conversations === undefined
        ? handedFilesOf(input.creator)
        : yield* filesHandedOnBy({
            conversations: input.deps.conversations,
            task: input.creator,
          }).pipe(Effect.mapError(errorFromUnknown))
    return [...own, ...(yield* filesOfDelivery(input.deps, input.invocation))]
  })
}

function captureTaskFiles(input: {
  readonly deps: TaskVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly creator: StoredTask
  readonly trees: ReadonlyArray<TaskCreateNode>
  readonly forwarding: ReadonlySet<string>
}): Effect.Effect<
  {
    readonly handoff: TaskFileHandoff
    readonly keep: Effect.Effect<void, Error>
    readonly notices: ReadonlyArray<string>
  },
  Error,
  Scope.Scope
> {
  return Effect.gen(function* () {
    const inherited = yield* filesHandedOn(input)
    const captured = yield* Effect.forEach(
      flattenTaskCreateTrees(input.trees),
      ({ node }) =>
        namedFilesOf({
          deps: input.deps,
          sender: input.creator,
          attemptId: sourceAttemptOf(input.invocation),
          files: node.files,
        }).pipe(
          Effect.map((named) => ({
            entry: {
              taskKey: node.key,
              files: messageFilesNamedApart([
                ...(input.forwarding.has(node.key) ? [] : inherited),
                ...named.files,
              ]),
            },
            keep: named.keep,
            notices: named.notices,
          })),
        ),
    )
    return {
      handoff: captured.map(({ entry }) => entry),
      keep: Effect.forEach(captured, ({ keep }) => keep, { discard: true }),
      notices: captured.flatMap(({ notices }) => notices),
    }
  })
}

function liveCallCreate(input: {
  readonly invocation: TaskPublishedToolInvocationInput
  readonly creator: StoredTask
  readonly args: TaskCreate
  readonly parentTaskId: string | undefined
}): TaskCreate {
  if (
    !isLiveCall(input.invocation.caller.attemptId) ||
    (input.parentTaskId !== undefined &&
      input.parentTaskId !== input.creator.taskId) ||
    input.args.roots === true ||
    (input.args.space !== undefined &&
      input.args.space !== input.creator.identity.spaceId)
  )
    return input.args
  const owner = (input.creator.lineage ?? []).find(
    (edge) =>
      edge.relation === "parent" &&
      edge.taskRef.kind === "task" &&
      edge.rootRef.taskId === input.creator.rootRef.taskId,
  )
  if (owner === undefined || owner.taskRef.kind !== "task") return input.args
  return {
    ...input.args,
    parent: owner.taskRef.taskId,
    wait: input.args.trees.some(taskCreateNodeWaitedOn),
  }
}

const QuestionOnlySchema = Schema.Struct({ question: Schema.Unknown })

function askHoldsOf(requestTasks: RequestTaskServiceApi): AskHolds {
  return {
    move: (input) =>
      requestTasks.moveAsk(input).pipe(Effect.mapError(errorFromUnknown)),
    show: (input) =>
      requestTasks.showAsk(input).pipe(Effect.mapError(errorFromUnknown)),
    contactOf: (taskId) =>
      requestTasks
        .pointOfContactOf(taskId)
        .pipe(Effect.mapError(errorFromUnknown)),
  }
}

function questionDependencies(
  deps: TaskVerbDependencies,
): Effect.Effect<TaskQuestionVerbDependencies, Error> {
  const control = deps.control
  return deps.questions === undefined
    ? refusal("Asking a question is unavailable on this computer.")
    : Effect.succeed({
        questions: deps.questions,
        interactions: deps.interactions,
        records: deps.questions.records,
        taskQueries: {
          getTask: (taskId) =>
            deps.taskQueries
              .getTask(taskId)
              .pipe(Effect.mapError(errorFromUnknown)),
        },
        conversations: deps.conversations,
        steer:
          control === undefined
            ? undefined
            : (input) =>
                control
                  .accept(input)
                  .pipe(Effect.asVoid, Effect.mapError(errorFromUnknown)),
        holds:
          deps.requestTasks === undefined
            ? undefined
            : askHoldsOf(deps.requestTasks),
      })
}

function questionRoot(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  asked: QuestionOrReference,
) {
  return Effect.gen(function* () {
    yield* strictDecode(QuestionOnlySchema)(invocation.arguments).pipe(
      Effect.mapError(
        () =>
          new TaskVerbRejection({
            reason: "invalid_arguments",
            message:
              "A question is asked in your own root Task and takes no other tools.tasks.create field.",
            explanation:
              "A question is asked in your own root Task and takes no other tools.tasks.create field.",
          }),
      ),
    )
    if (passesQuestionOn(asked)) {
      const questions = yield* questionDependencies(deps)
      const crypto = yield* Crypto.Crypto
      return yield* commitDatabaseTool(
        [invocation.task.taskId],
        Effect.gen(function* () {
          const passed = yield* passQuestionUp({
            deps: questions,
            invocation,
            reference: asked.passOn,
          })
          return {
            summary:
              passed.takenBy === undefined
                ? "No Task above you takes questions, so the question now waits for the person, unchanged. Its answer goes straight to the Task that asked."
                : "Passed the question up to the Task above you, unchanged. Its answer goes straight to the Task that asked.",
            evidenceRefs: [],
            output: {
              kind: "question_passed_on",
              requestTaskId: passed.requestTaskId,
              to: passed.takenBy ?? "person",
            },
          }
        }).pipe(Effect.provideService(Crypto.Crypto, crypto)),
      )
    }
    const questions = yield* questionDependencies(deps)
    const crypto = yield* Crypto.Crypto
    return yield* commitDatabaseTool(
      [invocation.task.taskId],
      Effect.gen(function* () {
        const result = yield* askParent({
          deps: questions,
          invocation,
          question: asked,
        })
        return {
          summary:
            result.takenBy === undefined
              ? "No Task above you takes questions, so the question waits for the person. End your turn without settling: the answer comes back to you as a turn."
              : "Asked the Task above you the question. End your turn without settling: the answer comes back to you as a turn.",
          evidenceRefs: [...result.evidenceRefs],
          output: {
            kind: "request_input_admitted",
            interactionId: result.interactionId,
            requestTaskId: result.requestTaskId,
            asked: result.takenBy ?? "person",
            defaultReplyBinding: "disabled",
            nextStep:
              'End your turn without calling tools.tasks.update({action:"settle"}): the answer comes back to you as a turn and wakes this Task.',
          },
        }
      }).pipe(Effect.provideService(Crypto.Crypto, crypto)),
    )
  })
}

function targetSpaceIdOf(input: {
  readonly database: SqliteGatewayDatabaseService | undefined
  readonly creator: StoredTask
  readonly space: string | undefined
}) {
  const { database, creator, space } = input
  if (
    space === undefined ||
    space === creator.identity.spaceId ||
    database === undefined
  )
    return Effect.succeed(space)
  return standingSpaceIdOf(creator.identity.personId, space).pipe(
    Effect.provideService(SqliteGatewayDatabase, database),
    Effect.mapError(errorFromUnknown),
    Effect.map(Option.getOrElse(() => space)),
  )
}

function continuingCall(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  asked: CreateTaskInput,
) {
  return Effect.gen(function* () {
    const nodes = asked.nodes ?? []
    const named = nodes.find((node) => node.continues !== undefined)
    if (named?.continues === undefined)
      return { asked, conversation: undefined, continued: undefined }
    if (
      nodes.some((node) => node.forkTurns !== undefined) ||
      nodes.filter((node) => node.continues !== undefined).length > 1
    )
      return yield* refusal(
        "continues_alone: one tools.tasks.create call continues one Task and copies no other conversation. Nothing was created.",
      )
    if (deps.conversations === undefined)
      return yield* refusal(
        "continues copies a closed Task's conversation, which this computer cannot read.",
      )
    const thread = yield* deps.conversations
      .thread(
        yield* namedTaskId({ ...deps, invocation, text: named.continues }),
      )
      .pipe(Effect.mapError(errorFromUnknown))
    const newest = thread.tasks.at(-1)
    if (newest === undefined)
      return yield* refusal(`Task "${named.continues}" was not found.`)
    if (!thread.resolved)
      return yield* refusal(
        `continues_open: Task ${newest} is still open, so send it a message with tools.tasks.update. Nothing was created.`,
      )
    const closed = yield* requireControlTarget({
      database: deps.database,
      invocation,
      operation: "steer",
      taskQueries: deps.taskQueries,
      targetTaskId: newest,
    })
    const carried = yield* settledConversation({
      conversations: deps.conversations,
      settled: closed,
      reader: { kind: "person", personId: invocation.task.identity.personId },
    }).pipe(Effect.mapError(errorFromUnknown))
    const selection =
      named.executionSelection ??
      ((yield* deps.ranOnCallHarness?.(closed) ?? Effect.succeed(false))
        ? undefined
        : closed.executionSelection.selection)
    const continuing: Types.Mutable<CreateTaskNode> = { ...named }
    if (selection !== undefined) continuing.executionSelection = selection
    if (carried !== undefined) continuing.forkTurns = "all"
    return {
      asked: {
        ...asked,
        nodes: nodes.map((node) => (node === named ? continuing : node)),
      },
      conversation: carried?.copied ?? [],
      continued: { key: named.key, taskId: closed.taskId },
    }
  })
}

function createTask(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  const told: Array<string> = []
  return Effect.gen(function* () {
    const unsupported = questionFieldRefusal(
      Option.getOrUndefined(
        Schema.decodeUnknownOption(QuestionOnlySchema)(invocation.arguments),
      )?.question,
    )
    if (unsupported !== undefined) return yield* refusal(unsupported)
    const removed = Option.flatMap(
      decodeRemovedCreateTaskFields(invocation.arguments),
      (found) => Option.fromNullishOr(removedCreateTaskFieldRefusal(found)),
    )
    if (Option.isSome(removed)) return yield* refusal(removed.value)
    const asked = yield* strictDecode(CreateTaskInputSchema)(
      invocation.arguments,
    ).pipe(
      Effect.mapError(
        explainedRefusal(OuterTaskToolNames.createTask, invocation.arguments),
      ),
    )
    if (asked.question !== undefined)
      return yield* questionRoot(deps, invocation, asked.question)
    const continuing = yield* continuingCall(deps, invocation, asked)
    const decoded: TaskCreate = yield* taskCreateOfNodes(continuing.asked)
    const forwardedByKey = new Map(
      yield* Effect.forEach(forwardedMessageIdsByKey(asked), ([key, ids]) =>
        forwardedOf(deps, invocation, ids).pipe(
          Effect.map((turns) => [key, turns] as const),
        ),
      ),
    )
    const standingForward = flattenTaskCreateTrees(decoded.trees).find(
      ({ node }) => forwardedByKey.has(node.key) && node.triggers !== undefined,
    )
    if (standingForward !== undefined)
      return yield* refusal(
        `forward_standing: node ${standingForward.node.key} has triggers, so it starts only when they fire and takes no forwarded message. Nothing was created.`,
      )
    const creator = invocation.task
    const space = yield* targetSpaceIdOf({
      database: deps.database,
      creator,
      space: decoded.space,
    })
    const requested: TaskCreate =
      space === undefined ? decoded : { ...decoded, space }
    const args = liveCallCreate({
      invocation,
      creator,
      args: requested,
      parentTaskId:
        requested.parent === undefined
          ? undefined
          : yield* namedTaskId({ ...deps, invocation, text: requested.parent }),
    })
    const creatorSpaceId = creator.identity.spaceId
    const parentTaskId =
      args.parent === undefined
        ? undefined
        : yield* namedTaskId({ ...deps, invocation, text: args.parent })
    const parentTask =
      parentTaskId === undefined
        ? undefined
        : Option.getOrUndefined(
            yield* deps.taskQueries
              .getStoredTask(parentTaskId)
              .pipe(Effect.mapError(errorFromUnknown)),
          )
    if (parentTaskId !== undefined && parentTask === undefined)
      return yield* refusal(`Task "${args.parent}" was not found.`)
    const forkedConversation =
      continuing.conversation ??
      (yield* conversationFor({
        deps,
        creator,
        trees: args.trees,
      }))
    const delegated =
      args.roots === true ||
      (args.space !== undefined && args.space !== creatorSpaceId) ||
      (parentTask !== undefined &&
        parentTask.rootRef.taskId !== creator.rootRef.taskId)
    const outOfSpace = yield* modelNotInSpace({
      deps,
      invocation,
      nodes: asked.nodes ?? [],
      spaceId: parentTask?.identity.spaceId ?? args.space ?? creatorSpaceId,
      spaceName:
        (parentTask?.identity.spaceId ?? args.space ?? creatorSpaceId) ===
        creatorSpaceId
          ? undefined
          : (decoded.space ?? args.space),
    })
    if (outOfSpace !== undefined) return yield* refusal(outOfSpace)
    if (delegated && continuing.conversation !== undefined)
      return yield* refusal(
        "continues_elsewhere: a Task that continues a closed Task is a child in your own root Task, never a new root or a Task in another Space. Nothing was created.",
      )
    const group = yield* inGroupConversation(deps, creator)
    const replayed =
      group &&
      args.key !== undefined &&
      Option.isSome(
        yield* deps.graphAdmission
          .admittedReceipt({
            parent: parentTask ?? creator,
            proposalId: `create:${creator.taskId}:${args.key}`,
          })
          .pipe(Effect.mapError(errorFromUnknown)),
      )
    if (group && delegated)
      return yield* refusal(
        "group_elsewhere: this is a group conversation, so the Tasks you create stay in it, under you, each acting for the person who asked. Never create one in another Space, as a new root or under another root Task. Nothing was created.",
      )
    if (group && !replayed && continuing.conversation !== undefined)
      return yield* refusal(
        "group_continues: a group conversation does not continue a closed Task. Create a new Task that forwards the message asking for it. Nothing was created.",
      )
    if (group && !replayed)
      yield* groupDependenciesStayHome({ deps, invocation, trees: args.trees })
    const acting =
      group && !replayed
        ? yield* groupActsFor({
            trees: args.trees,
            forwardedByKey,
            taken: yield* turnsTakenThisTurn(deps, invocation),
          })
        : undefined
    const borrower = flattenTaskCreateTrees(args.trees).find(({ node }) =>
      worksInParentCopy(node),
    )
    if (delegated && borrower !== undefined)
      return yield* refusedParentWorkspace(borrower.node.key, "new_root").pipe(
        Effect.mapError(
          (cause) => new Error(`${cause.refusal.kind}: ${cause.message}`),
        ),
      )
    const forwardedTop = args.trees[0]
    if (
      delegated &&
      forwardedByKey.size > 0 &&
      (args.trees.length !== 1 ||
        forwardedTop === undefined ||
        forwardedByKey.size !== 1 ||
        !forwardedByKey.has(forwardedTop.key))
    )
      return yield* refusal(
        "forward_elsewhere: in another Space or as a new root, forward goes with a single top node. Nothing was created.",
      )
    if (
      delegated &&
      flattenTaskCreateTrees(args.trees).some(
        ({ node }) => node.runsAs !== undefined,
      )
    ) {
      if (forwardedByKey.size > 0)
        return yield* refusal(
          "forward_sender_turn: a delivery's sender's own turn takes no forwarded message. Nothing was created.",
        )
      return yield* senderTurnInSharedSpace({
        deps,
        invocation,
        args,
        creator,
      })
    }
    const {
      handoff: fileHandoff,
      keep: keepFiles,
      notices,
    } = yield* captureTaskFiles({
      deps,
      invocation,
      creator,
      trees: args.trees,
      forwarding: new Set(forwardedByKey.keys()),
    })
    told.push(...notices)
    const portsByKey = taskPortsByKey(asked)
    const handlesByKey = taskHandlesByKey(asked)
    if (delegated && handlesByKey.size > 0)
      return yield* refusal(
        "handles_elsewhere: handles attach or inherit only on Tasks you create under you in your own root Task; a new root or a Task in another Space attaches its own. Nothing was created.",
      )
    if (deps.handles !== undefined) {
      for (const node of continuing.asked.nodes ?? []) {
        const override = handlesByKey.get(node.key)
        if (override === undefined) continue
        const refused = yield* deps.handles.validateCreateNodeHandles({
          creator,
          nodeKey: node.key,
          override,
          restricted:
            node.tools !== undefined ||
            node.replyOnly === true ||
            creator.tools !== undefined ||
            creator.replyOnly === true,
        })
        if (refused !== undefined) return yield* refusal(refused)
      }
    }
    const vmsByKey = new Map<string, ReadonlyArray<string>>(
      (continuing.asked.nodes ?? []).flatMap((node) =>
        node.place === undefined || taskCreateVmNames(node.place).length === 0
          ? []
          : [[node.key, taskCreatePlaceNames(node.place)] as const],
      ),
    )
    if (delegated && vmsByKey.size > 0)
      return yield* refusal(
        `vm_elsewhere: node ${[...vmsByKey.keys()].join(", ")} names a VM, which a Task you create under you in your own root Task may name; a new root or a Task in another Space can choose a Place, then claim a VM there. Nothing was created.`,
      )
    for (const node of continuing.asked.nodes ?? []) {
      const names = vmsByKey.get(node.key)
      if (names === undefined) continue
      if (deps.places === undefined)
        return yield* refusal(
          `Node ${node.key}, place: this computer keeps no places, so no VM can be named. Nothing was created.`,
        )
      for (const named of taskCreateVmNames(names)) {
        const refused = yield* deps.places.namedVmRefusal({
          creatorTaskId: creator.taskId,
          named,
          restricted:
            node.tools !== undefined ||
            node.replyOnly === true ||
            creator.tools !== undefined ||
            creator.replyOnly === true,
        })
        if (refused !== undefined)
          return yield* refusal(
            `Node ${node.key}, place ${named}: ${refused} Nothing was created.`,
          )
      }
    }
    if (delegated && portsByKey.size > 0)
      return yield* refusal(
        "ports_elsewhere: ports open only on Tasks you create under you, in your own root Task; a new root or a Task in another Space opens its own. Nothing was created.",
      )
    if (delegated) {
      return yield* createElsewhere({
        deps,
        invocation,
        args,
        creator,
        parentTask,
        forkedConversation,
        fileHandoff,
        keepFiles,
        forwarded:
          forwardedTop === undefined
            ? undefined
            : forwardedByKey.get(forwardedTop.key),
      })
    }
    if (args.authorityExpiresAt !== undefined || args.consequence !== undefined)
      return yield* refusal(
        "authorityExpiresAt and consequence apply only to Tasks in another Space or new roots.",
      )
    const parent = parentTask ?? creator
    const ownChildren = parent.taskId === creator.taskId
    const trees = yield* resolveExistingTasks(
      deps,
      invocation,
      creatorSpaceId,
      ownChildren && args.wait === false
        ? args.trees.map((tree) => ({ ...tree, parentWaits: false }))
        : args.trees,
    )
    for (const { node } of flattenTaskCreateTrees(trees)) {
      if (node.resultsTo === undefined) continue
      const refused = yield* resolveTaskResultsTo({
        resultsTo: node.resultsTo,
        creator: parent,
        taskOf: (taskId) =>
          deps.taskQueries
            .getTask(taskId)
            .pipe(Effect.mapError(errorFromUnknown)),
      }).pipe(
        Effect.as(undefined),
        Effect.catchTag("TaskResultsToRefused", (cause) =>
          Effect.succeed(cause.message),
        ),
      )
      if (refused !== undefined) return yield* refusal(refused)
    }
    const proposalId =
      args.key === undefined
        ? `create:${invocation.caller.attemptId}:${yield* sha256Hex([JSON.stringify(args)])}`
        : `create:${creator.taskId}:${args.key}`
    const approvedEarlier = yield* deps.graphAdmission
      .admittedReceipt({ parent, proposalId })
      .pipe(Effect.mapError(errorFromUnknown))
    if (
      standingTriggerTasks({ trees }).length > 0 &&
      Option.isNone(approvedEarlier)
    ) {
      if (deps.interactions === undefined)
        return yield* refusal(
          "Standing Tasks with triggers need the person's approval, and this computer cannot ask for it.",
        )
      const root = yield* deps.taskTrees
        .getRoot(parent.rootRef.taskId)
        .pipe(Effect.mapError(errorFromUnknown))
      const originEvidenceRef = parent.initiatingEvidenceRefs[0]
      if (
        Option.isNone(root) ||
        root.value.kind !== "ordinary" ||
        originEvidenceRef === undefined
      )
        return yield* refusal(
          "Standing Tasks with triggers are created only in a Task tree this computer holds, by a Task with its opening evidence; nothing was asked or created.",
        )
      const approvalOutput = (requestId: string, reviewed: boolean) => ({
        summary: reviewed
          ? "Standing Tasks with triggers run only once they are allowed: the Space's reviewer is deciding now, and you hear the outcome when it decides or passes the request to the person. These Tasks are created when it is allowed."
          : "Standing Tasks with triggers run only once the person allows them: a card asks the person to allow them, and these Tasks are created when it is allowed.",
        evidenceRefs: [],
        output: { requestId, admitted: false },
      })
      yield* beginDatabaseTool
      const approval = yield* requestStandingTriggerApproval({
        request: (request) =>
          deps.interactions!.request({
            ...request,
            commitWithRequest: (registered) =>
              keepFiles.pipe(
                Effect.andThen(
                  completeDatabaseTool(
                    approvalOutput(request.interaction.id, registered.reviewed),
                  ),
                ),
                Effect.asVoid,
              ),
          }),
        task: invocation.task,
        author: personRef(invocation.task.identity.personId),
        approval: {
          proposal: decodeTaskGraphProposal({
            proposalId,
            rootId: root.value.rootId,
            expectedPriorHeadRevisionId: root.value.graphHeadRevisionId,
            rootGoalRef: root.value.goalHead,
            parentTaskId: parent.taskId,
            originEvidenceRef,
            trees,
            fileHandoff,
          }),
          actorAttemptId: invocation.caller.attemptId,
          authorityRefs: [...invocation.authorityRefs],
          proposedAt: invocation.caller.startedAt,
          forkedConversation: [...forkedConversation],
        },
      }).pipe(Effect.mapError(errorFromUnknown))
      return yield* completeDatabaseTool(
        approvalOutput(approval.id, approval.requested.reviewed),
      )
    }
    const openedPorts: Array<ServedPortState> = []
    const createdOutput = (created: ReadonlyArray<CreatedRunning>) => ({
      summary: [
        `Created ${created.length} Task${created.length === 1 ? "" : "s"}: ${created.map(({ entry, program }) => `${entry.key} ${program ? "is" : "runs on"} ${entry.runsOn}`).join("; ")}. If that is not what the person asked for or the Space's rules name, cancel it and create it again with ${created.every(({ program }) => program) ? "place" : "model and place"}. The ones you wait on wake you with their results after your turn ends, so end your turn unless you have other work.`,
        ...openedPorts.map(portLine),
      ].join(" "),
      evidenceRefs: [],
      output:
        openedPorts.length === 0
          ? { created: created.map(({ entry }) => entry) }
          : {
              created: created.map(({ entry }) => entry),
              ports: openedPorts.map((state) => ({
                port: {
                  taskId: state.taskId,
                  placeId: state.placeId,
                  port: state.port,
                },
                web: state.web,
                state: state.state,
                listening: state.listening,
              })),
            },
    })
    yield* beginDatabaseTool
    const automatic = new Set<string>(
      asked.nodes
        ?.filter((node) => node.placement === "auto")
        .map((node) => node.key),
    )
    const created = yield* admitInRoot({
      automatic,
      handlesByKey,
      deps,
      invocation,
      parent,
      creator,
      trees,
      proposalId,
      forkedConversation,
      fileHandoff,
      keepFiles,
      forwardedByKey,
      ...(acting === undefined
        ? {}
        : { actsFor: acting.actsFor, anchors: acting.anchors }),
      onCreated: (created, admittedNow) =>
        Effect.gen(function* () {
          if (admittedNow)
            yield* Effect.forEach(
              created,
              (entry) =>
                Effect.forEach(
                  forwardedByKey.get(entry.key) ?? [],
                  (turn) => {
                    if (deps.control === undefined)
                      return refusal(
                        `${verbOf(invocation)} requires the scheduler's steering authority.`,
                      )
                    return deps.control
                      .queueBeforeStart(
                        forwardedTurnMessage({
                          actorTaskId: invocation.task.taskId,
                          personId:
                            turn.personId ?? invocation.task.identity.personId,
                          authorityRefs: invocation.authorityRefs,
                          taskId: entry.taskId,
                          turn,
                          requestedAt: invocation.caller.startedAt,
                        }),
                      )
                      .pipe(Effect.mapError(errorFromUnknown))
                  },
                  { discard: true },
                ),
              { discard: true },
            )
          if (args.wait === true && !ownChildren)
            yield* deps.kernel
              .addDependencies({
                taskId: creator.taskId,
                dependsOn: created
                  .filter((entry) => entry.parentTaskId === parent.taskId)
                  .map((entry) => ({
                    taskId: entry.taskId,
                    ...(args.deadline === undefined
                      ? {}
                      : { deadline: args.deadline }),
                  })),
                reason: `Task ${creator.taskId} waits on the Task it created under ${parent.taskId}.`,
              })
              .pipe(Effect.mapError(errorFromUnknown))
          if (deps.handles !== undefined) {
            for (const entry of created) {
              const auto = automatic.has(entry.key)
              if (!admittedNow && !auto) continue
              const childTask = yield* deps.taskQueries
                .getTask(entry.taskId)
                .pipe(Effect.mapError(errorFromUnknown))
              if (Option.isNone(childTask)) {
                if (auto)
                  yield* refusal(
                    "The admitted child Task has not reached its parent's Gateway yet.",
                  )
                continue
              }
              const child = childTask.value
              const digest = child.origin.metadata?.childGatewayHandleDigest
              if (
                !admittedNow &&
                (digest === undefined ||
                  child.attempts.length ||
                  child.settlement?.lifecycle === "terminal")
              )
                continue
              if (auto) {
                const owner = yield* childHandleGateway(
                  deps,
                  invocation,
                  parent,
                )
                if (
                  digest !== undefined &&
                  (typeof digest !== "string" ||
                    child.origin.metadata?.childGatewayComputerId !== owner)
                )
                  yield* refusal(
                    "The selected handles belong to another Gateway.",
                  )
              }
              if (
                !admittedNow &&
                auto &&
                deps.database &&
                (yield* hadGatewayAttachment(deps.database, child.taskId).pipe(
                  Effect.mapError(errorFromUnknown),
                ))
              )
                continue
              if (!admittedNow && auto && typeof digest === "string") {
                const current = yield* deps.handles.childGatewayHandleDigest({
                  parentTaskId: entry.parentTaskId ?? parent.taskId,
                  identity: child.identity,
                  override: handlesByKey.get(entry.key),
                })
                if (current !== digest) continue
              }
              yield* deps.handles.inheritHandlesForTask({
                parentTaskId: entry.parentTaskId ?? parent.taskId,
                childTask: child,
                override: handlesByKey.get(entry.key),
                ...(auto
                  ? {
                      expectedGatewayDigest:
                        typeof digest === "string" ? digest : null,
                    }
                  : {}),
              })
            }
          }
          openedPorts.length = 0
          for (const entry of created)
            for (const port of portsByKey.get(entry.key) ?? [])
              openedPorts.push(
                yield* openTaskPort(deps, { taskId: entry.taskId, port }),
              )
          const continued = continuing.continued
          const continuedAs =
            continued === undefined
              ? undefined
              : created.find((entry) => entry.key === continued.key)
          if (
            continued !== undefined &&
            continuedAs !== undefined &&
            deps.files !== undefined
          )
            yield* deps.files.recordRead({
              taskId: continuedAs.taskId,
              spaceId: creatorSpaceId,
              fromTaskId: continued.taskId,
            })
          yield* deps.kernel
            .releaseWithin(created.map((entry) => entry.taskId))
            .pipe(Effect.mapError(errorFromUnknown))
          yield* completeDatabaseTool(
            createdOutput(yield* createdRunning(deps, created)),
          )
        }),
    })
    return createdOutput(yield* createdRunning(deps, created))
  }).pipe(
    Effect.scoped,
    Effect.map((output) => toldWith(output, told)),
  )
}

const CARRIED_SENDER_TURN_FIELDS: ReadonlySet<string> = new Set([
  "key",
  "title",
  "goal",
  "runsAs",
  "children",
])

function senderTurnInSharedSpace(input: {
  readonly deps: TaskVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly args: TaskCreate
  readonly creator: StoredTask
}) {
  return Effect.gen(function* () {
    const { deps, invocation, args, creator } = input
    const nodes = flattenTaskCreateTrees(args.trees)
    const only = nodes.length === 1 ? nodes[0]?.node : undefined
    const spaceId = args.space
    if (
      only === undefined ||
      spaceId === undefined ||
      spaceId === creator.identity.spaceId ||
      args.parent !== undefined
    )
      return yield* refusal(
        "sender_turn_elsewhere: a delivery's sender's own turn is created in the root Task the delivery arrived in, or as one new root Task in a Space another person shares with the sender.",
      )
    const { key, title, goal } = only
    if (
      Object.entries(only).some(
        ([field, value]) =>
          value !== undefined && !CARRIED_SENDER_TURN_FIELDS.has(field),
      ) ||
      args.wait !== undefined ||
      args.deadline !== undefined ||
      args.authorityExpiresAt !== undefined ||
      args.consequence !== undefined
    )
      return yield* refusal(
        "sender_turn_settings: a sender's own turn in a Space another person holds carries its goal and title only; that person's computer decides the rest.",
      )
    const triggered = yield* triggerDelivery(deps, invocation)
    if (triggered === undefined)
      return yield* refusal(
        "sender_turn_without_delivery: only a trigger Attempt runs a Task as its delivery's sender, for the delivery it started with.",
      )
    const sender = yield* (
      deps.senderAccount ??
      (() => Effect.succeed(Option.none<DeliverySenderAccount>()))
    )({
      personId: creator.identity.personId,
      spaceId: creator.identity.spaceId,
      event: triggered.event,
    })
    if (Option.isNone(sender))
      return yield* refusal(
        `sender_not_linked: the sender of arrival ${triggered.delivery.arrivalId} is not an identity the author of Task ${creator.taskId} or one member of its Space linked, so their message is content the Task reads, never their turn.`,
      )
    if (deps.database === undefined || deps.queueCreatedTurn === undefined)
      return yield* refusal(
        "Carrying a sender's turn to another person's Space is unavailable on this computer.",
      )
    if (
      !(yield* readsAsMember(deps.database, {
        spaceId,
        contextIdentityId: sender.value.personId,
      }).pipe(Effect.mapError(errorFromUnknown)))
    )
      return yield* refusal(
        `sender_not_member: the sender's person does not stand in Space ${spaceId} as a member whose turns another person's computers take, so their turn is not carried there.`,
      )
    const person = personRef(sender.value.personId)
    const turnKey = senderTurnKey({
      triggerTaskId: triggered.triggerTask.taskId,
      arrivalId: triggered.delivery.arrivalId,
    })
    const turnAt = (position: number) => {
      const turn: Types.Mutable<MemberTurnCommand["turn"]> = {
        key: position === 0 ? turnKey : `${turnKey}:${position}`,
        to: { kind: "new_root", spaceId },
        origin: {
          kind: "external",
          source: TASK_GRAPH_CHILD_CREATOR,
          metadata: { [TASK_DELIVERY_KEY]: triggered.delivery },
        },
        sentBy: "person",
        submission: {
          kind: "prompt",
          summary: goal.statement,
          parts: [{ kind: "text", text: goal.details ?? goal.statement }],
        },
        requestedAt: invocation.caller.startedAt,
        start: { kind: "agent" },
      }
      if (title !== undefined) turn.title = title
      return { turn }
    }
    const unspoken = memberTurnOriginRefusal(turnAt(0).turn)
    if (Option.isSome(unspoken)) return yield* refusal(unspoken.value)
    const queued = yield* deps.queueCreatedTurn({
      person,
      spaceId,
      createCall:
        args.key === undefined
          ? `call:${invocation.caller.attemptId}`
          : `key:${args.key}`,
      at: turnAt,
    })
    const predicted = yield* memberTurnTaskId(queued.commandId).pipe(
      Effect.mapError(errorFromUnknown),
    )
    const sent = yield* sentMemberTurn({
      database: deps.database,
      person,
      spaceId,
      key: queued.key,
    }).pipe(Effect.mapError(errorFromUnknown))
    if (sent.kind === "refused")
      return yield* refusal(
        `sender_turn_refused: the Space owner's computer refused this message as the sender's turn in Space ${spaceId}: ${sent.message}`,
      )
    const taskId = sent.kind === "sent" ? sent.taskId : predicted
    if (queued.replayed) {
      const rootId = sent.kind === "sent" ? sent.rootId : taskId
      return {
        summary: `This create call was already sent as the sender's turn to root Task ${rootId} in Space ${spaceId}; one create call is carried there once.`,
        evidenceRefs: [],
        output: { created: [{ key, taskId, rootId }] },
      } satisfies TaskCallableInvocationOutput
    }
    return {
      summary: `Sent the sender's turn to Space ${spaceId}, where the Space owner's computer opens it as root Task ${taskId}.`,
      evidenceRefs: [],
      output: { created: [{ key, taskId, rootId: taskId }] },
    } satisfies TaskCallableInvocationOutput
  })
}

function createElsewhere(input: {
  readonly deps: TaskVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly args: TaskCreate
  readonly creator: StoredTask
  readonly parentTask: StoredTask | undefined
  readonly forkedConversation: ReadonlyArray<TaskForkedTurn>
  readonly fileHandoff: TaskFileHandoff
  readonly keepFiles: Effect.Effect<void, Error>
  readonly forwarded: ReadonlyArray<ForwardedTurn> | undefined
}) {
  return Effect.gen(function* () {
    const { deps, invocation, args } = input
    if (deps.subtree === undefined)
      return yield* refusal(
        "Creating Tasks in another Space or as new roots is unavailable on this computer.",
      )
    const subtree = deps.subtree
    const invoked = subtreeInvocation(invocation)
    const identity =
      args.key === undefined
        ? invoked
        : {
            sourceTaskId: invoked.sourceTaskId,
            attemptId: `create-key:${args.key}`,
            toolCallId: args.key,
            requestedAt: invoked.requestedAt,
            ...(invoked.processorId === undefined
              ? {}
              : { processorId: invoked.processorId }),
          }
    const spaceId =
      input.parentTask?.identity.spaceId ??
      args.space ??
      input.creator.identity.spaceId
    if (
      input.parentTask !== undefined &&
      args.space !== undefined &&
      args.space !== input.parentTask.identity.spaceId
    )
      return yield* refusal(
        `Task ${input.parentTask.taskId} is not in Space ${args.space}.`,
      )
    const issue = delegatedForestIssue(args.trees)
    if (issue !== undefined)
      return yield* refusal(`${issue.code}: ${issue.message}`)
    const resolvedTrees = yield* Effect.forEach(args.trees, (tree) =>
      resolveTargetDependencies(deps, invocation, spaceId, tree),
    )
    const targetConversation =
      spaceId === input.creator.identity.spaceId ||
      deps.defaultRoot === undefined
        ? Option.none<DeclaredRoot>()
        : yield* deps.defaultRoot({ spaceId, author: input.creator })
    const trees = yield* Effect.forEach(resolvedTrees, (tree) => {
      if (tree.resultsTo === undefined) return Effect.succeed(tree)
      const resolveInput: Types.Mutable<
        Parameters<typeof resolveTaskResultsTo<Error>>[0]
      > = {
        resultsTo: tree.resultsTo,
        creator: input.creator,
        taskOf: (taskId) =>
          deps.taskQueries
            .getTask(taskId)
            .pipe(Effect.mapError(errorFromUnknown)),
      }
      if (spaceId !== input.creator.identity.spaceId)
        resolveInput.targetSpace = {
          spaceId,
          conversationTaskId: Option.isSome(targetConversation)
            ? targetConversation.value.taskId
            : undefined,
        }
      if (input.parentTask === undefined && args.roots === true)
        resolveInput.newRoot = { spaceId }
      return resolveTaskResultsTo(resolveInput).pipe(
        Effect.map(
          (target): TaskCreateNode => ({
            ...tree,
            resultsTo: target.taskId,
          }),
        ),
        Effect.catchTag("TaskResultsToRefused", (cause) =>
          refusal(cause.message),
        ),
      )
    })
    const defaultRoot =
      input.parentTask !== undefined ||
      args.roots === true ||
      spaceId === input.creator.identity.spaceId ||
      trees.every(
        (tree) => taskCreateNodeRecurring(tree) && taskCreateNodeDetached(tree),
      )
        ? Option.none<DeclaredRoot>()
        : targetConversation
    const into = Option.isSome(defaultRoot)
      ? {
          rootId: defaultRoot.value.taskId,
          parentTaskId: defaultRoot.value.taskId,
        }
      : input.parentTask === undefined
        ? undefined
        : {
            rootId: input.parentTask.rootRef.taskId,
            parentTaskId: input.parentTask.taskId,
          }
    const placed = Option.isSome(defaultRoot)
      ? trees.map((tree) => ({ ...tree, parentWaits: false }))
      : trees
    const wait =
      args.wait ??
      (spaceId === input.creator.identity.spaceId
        ? undefined
        : trees.some(
            (tree) =>
              !taskCreateNodeDetached(tree) && tree.resultsTo === undefined,
          ) || undefined)
    const first = trees[0]!
    const single = trees.length === 1
    const request = single
      ? (first.goal.details ?? first.goal.statement)
      : trees.map((tree) => tree.goal.statement).join("; ")
    const title = single ? taskTitleOf(first) : undefined
    const shared: Types.Mutable<
      Omit<SpaceSubtreeAddTaskInput, "rootId" | "parentTaskId" | "request">
    > = { trees: placed, fileHandoff: input.fileHandoff }
    if (wait !== undefined) shared.waitForResult = wait
    if (args.deadline !== undefined) shared.deadline = args.deadline
    if (args.authorityExpiresAt !== undefined)
      shared.authorityExpiresAt = args.authorityExpiresAt
    if (args.consequence !== undefined) shared.consequence = args.consequence
    if (input.forkedConversation.length > 0)
      shared.forkedConversation = input.forkedConversation
    if (input.forwarded !== undefined) shared.forwarded = input.forwarded
    return yield* runSubtree({
      invocation,
      run: (into === undefined
        ? subtree.createRoot({
            ...identity,
            request: {
              spaceId,
              ...(title === undefined ? {} : { title }),
              request,
              ...shared,
            },
            recordsWith: input.keepFiles,
          })
        : subtree.addTask({
            ...identity,
            request: {
              ...into,
              request,
              ...shared,
            },
            recordsWith: input.keepFiles,
          })
      ).pipe(
        Effect.flatMap((outcome) =>
          elsewhereRunning(deps, outcome, trees).pipe(
            Effect.map((running) => ({ outcome, running })),
          ),
        ),
      ),
      output: ({ outcome, running }) =>
        subtreeCommandOutput(outcome).pipe(
          Effect.map((result) =>
            running.length === 0
              ? result
              : {
                  ...result,
                  summary: `${result.summary} ${running.join("; ")}. If that is not what the person asked for or that Space's rules name, cancel it and create it again with model and place.`,
                },
          ),
        ),
    })
  })
}

function plannedRunsOn(node: TaskCreateNode | undefined) {
  const selection = node?.executionSelection
  const execution =
    selection === undefined
      ? "the Space's default harness and model"
      : `the ${selection.processorId} harness with ${selection.modelRouteRef.routeId}, reasoning ${selection.reasoning.kind === "set" ? selection.reasoning.value : "the model's default"}`
  const places = node?.places
  const runsIn =
    places !== undefined && "list" in places && places.list !== undefined
      ? `in ${places.list.map((entry) => entry.placeId).join(", else ")}`
      : "in the Space's default place"
  return `${execution}, ${runsIn}, once the computer holding that Space admits it`
}

function elsewhereRunning(
  deps: TaskVerbDependencies,
  outcome: SpaceSubtreeCommandOutcome,
  trees: ReadonlyArray<TaskCreateNode>,
) {
  return Effect.forEach(outcome.receipt.created, (entry, index) =>
    deps.taskQueries.getTaskRecord(entry.taskId).pipe(
      Effect.mapError(errorFromUnknown),
      Effect.flatMap((record) =>
        Option.isNone(record)
          ? Effect.succeed(
              plannedRunsOn(
                trees.find((tree) => tree.key === entry.key) ?? trees[index],
              ),
            )
          : taskRunsOn(deps.places, entry.taskId, record.value),
      ),
      Effect.orElseSucceed(() =>
        plannedRunsOn(
          trees.find((tree) => tree.key === entry.key) ?? trees[index],
        ),
      ),
      Effect.map(
        (runsOn) =>
          `${entry.key === null ? entry.taskId : entry.key} runs on ${runsOn}`,
      ),
    ),
  )
}

function resolveTargetDependencies(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  spaceId: string,
  tree: TaskCreateNode,
): Effect.Effect<TaskCreateNode, Error> {
  return Effect.gen(function* () {
    const dependsOn =
      tree.dependsOn === undefined
        ? undefined
        : yield* Effect.forEach(tree.dependsOn, (dependency) =>
            Effect.gen(function* () {
              if (!("taskId" in dependency)) return dependency
              yield* readableExisting(
                deps,
                invocation,
                dependency.taskId,
                spaceId,
              )
              return dependency
            }),
          )
    const children =
      tree.children === undefined
        ? undefined
        : yield* Effect.forEach(tree.children, (child) =>
            resolveTargetDependencies(deps, invocation, spaceId, child),
          )
    const resolved: Types.Mutable<TaskCreateNode> = { ...tree }
    if (dependsOn !== undefined) resolved.dependsOn = dependsOn
    if (children !== undefined) resolved.children = children
    if (
      tree.resultsTo !== undefined &&
      tree.resultsTo !== TASK_RESULTS_TO_CONVERSATION
    )
      resolved.resultsTo = yield* namedTaskId({
        ...deps,
        invocation,
        text: tree.resultsTo,
      })
    return resolved
  })
}

function actionArguments<Args extends { readonly action: string }>(
  args: Args,
  kept: ReadonlyArray<Exclude<keyof Args, "action"> & string>,
  tool: string = OuterTaskToolNames.updateTask,
) {
  const extra = Object.keys(args).filter(
    (key) => key !== "action" && !kept.some((field) => field === key),
  )
  return extra.length > 0
    ? refusal(
        `${tool} ${args.action} does not take ${extra.join(", ")}; it takes ${kept.join(", ")}.`,
      )
    : Effect.succeed(
        Object.fromEntries(
          Object.entries(args).filter(([key]) =>
            kept.some((field) => field === key),
          ),
        ),
      )
}

function pullLineOf(
  action: "pull" | "fetch",
  options: Readonly<Record<string, string>> | undefined,
): Effect.Effect<TaskCopyPullLine | undefined, Error> {
  const other = Object.keys(options ?? {}).filter((key) => key !== "branch")
  if (other.length > 0)
    return refusal(
      `${OuterTaskToolNames.taskFiles} ${action} takes options {"branch": <name>}, naming the line to take, a Git branch or a Jujutsu bookmark; it does not take ${other.join(", ")}.`,
    )
  const name = options?.["branch"]
  return Effect.succeed(
    name === undefined ? undefined : { key: "branch" as const, name },
  )
}

const PORT_WAIT_POLL_MS = 250

type PortWaitOutcome =
  | {
      readonly ended: {
        readonly status: TaskView["status"]
        readonly summary: string | undefined
      }
      readonly timedOutSeconds?: undefined
    }
  | {
      readonly ended?: undefined
      readonly timedOutSeconds: number
    }

function portLine(state: ServedPortState) {
  const where = state.placeId === null ? "its place" : `place ${state.placeId}`
  const kind = state.web ? "web page" : "port"
  if (state.state === "closed")
    return `Port ${String(state.port)} in ${where} is closed.`
  if (state.state === "waiting")
    return `Port ${String(state.port)} (${kind}) opens in ${where} once the Task's place session opens there.`
  const listens =
    state.listening === true
      ? "something listens there now"
      : state.listening === false
        ? "nothing listens there yet; it answers once the server starts"
        : "whether anything listens there could not be told"
  return `Port ${String(state.port)} (${kind}) in ${where} is open for the person: ${listens}.`
}

function portWaitLine(state: ServedPortState, wait: PortWaitOutcome) {
  const where = state.placeId === null ? "its place" : `place ${state.placeId}`
  const kind = state.web ? "web page" : "port"
  if (wait.ended !== undefined) {
    const detail =
      wait.ended.summary !== undefined && wait.ended.summary.trim().length > 0
        ? ` (${wait.ended.summary.trim()})`
        : ""
    return `Port ${String(state.port)} (${kind}) in ${where} never started listening: Task ${state.taskId} ${wait.ended.status}${detail}.`
  }
  if (state.state === "waiting")
    return `Port ${String(state.port)} (${kind}) did not open within ${String(wait.timedOutSeconds)} s; it opens in ${where} once the Task's place session opens there.`
  if (state.listening !== true)
    return `Port ${String(state.port)} (${kind}) in ${where} is open for the person, but nothing listened there within ${String(wait.timedOutSeconds)} s; it answers once the server starts.`
  return portLine(state)
}

function portOutput(state: ServedPortState, wait?: PortWaitOutcome) {
  const output: Types.Mutable<PortOutput> = {
    port: {
      taskId: state.taskId,
      placeId: state.placeId,
      port: state.port,
    },
    web: state.web,
    state: state.state,
    listening: wait?.ended !== undefined ? false : state.listening,
  }
  if (wait?.ended !== undefined) {
    output.taskStatus = wait.ended.status
    if (wait.ended.summary !== undefined)
      output.taskSummary = wait.ended.summary
  }
  if (wait?.timedOutSeconds !== undefined) output.timedOut = true
  return {
    summary: wait === undefined ? portLine(state) : portWaitLine(state, wait),
    evidenceRefs: [],
    output,
  }
}

function stoppedOrEndedPortTarget(
  deps: TaskVerbDependencies,
  taskId: string,
  callerTaskId: string,
) {
  if (taskId === callerTaskId) return Effect.succeed(undefined)
  return deps.taskQueries.getTask(taskId).pipe(
    Effect.mapError(errorFromUnknown),
    Effect.map((found) => {
      if (Option.isNone(found)) return undefined
      const task = found.value
      if (
        task.settlement?.lifecycle !== "terminal" &&
        task.status !== "stopped"
      )
        return undefined
      const summary = task.settlement?.terminalOutcome?.summary
      return {
        status: task.status,
        summary:
          typeof summary === "string" && summary.trim().length > 0
            ? summary
            : undefined,
      }
    }),
  )
}

function portRefusal(message: string, explanation = message) {
  return Effect.fail(
    new TaskVerbRejection({
      reason: "invalid_arguments",
      message,
      explanation,
    }),
  )
}

function portTarget(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  text: string | undefined,
) {
  return Effect.gen(function* () {
    if (text === undefined) return invocation.task.taskId
    const taskId = yield* namedTaskId({ ...deps, invocation, text })
    if (taskId === invocation.task.taskId) return taskId
    const found = yield* deps.taskQueries
      .getTask(taskId)
      .pipe(Effect.mapError(errorFromUnknown))
    if (Option.isNone(found))
      return yield* portRefusal(
        `Task "${text}" was not found.`,
        "Choose this Task or a Task below it to manage its ports.",
      )
    if (!(yield* isBelow(deps, found.value, invocation.task.taskId)))
      return yield* portRefusal(
        `not_authorized: Task ${taskId} is not below you, so only it or a Task above it opens or closes its ports.`,
        "You can only open or close ports for this Task or a Task below it.",
      )
    if (found.value.settlement?.lifecycle === "terminal")
      return yield* portRefusal(
        `Task ${taskId} has ended and cannot serve ports.`,
        "The Task has ended and cannot serve ports.",
      )
    return taskId
  })
}

function defaultPlaceOf(deps: TaskVerbDependencies, taskId: string) {
  return deps.places === undefined
    ? Effect.succeed(undefined)
    : deps.places.describe(taskId).pipe(
        Effect.map(
          (described) =>
            described.find((place) => place.inUse)?.placeId ??
            (described.length === 1 ? described[0]?.placeId : undefined),
        ),
        Effect.orElseSucceed(() => undefined),
      )
}

function openTaskPort(
  deps: TaskVerbDependencies,
  input: {
    readonly taskId: string
    readonly port: TaskPort
  },
) {
  return Effect.gen(function* () {
    if (deps.places === undefined)
      return yield* refusal("Opening ports is unavailable on this computer.")
    const refused = yield* deps.gatewayPorts ?? Effect.succeed([])
    const opened = yield* deps.places
      .openPort({
        taskId: input.taskId,
        placeId: input.port.place,
        port: input.port.port,
        web: input.port.web,
        refused,
      })
      .pipe(Effect.mapError((failure) => new Error(failure.message)))
    if (opened.placeId !== null) return opened
    const placeId = yield* defaultPlaceOf(deps, input.taskId)
    return placeId === undefined ? opened : { ...opened, placeId }
  })
}

function updateTaskPort(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof UpdateTaskInputSchema>,
) {
  return Effect.gen(function* () {
    const places = deps.places
    if (places === undefined)
      return yield* portRefusal(
        "Opening ports is unavailable on this computer.",
      )
    yield* actionArguments(
      args,
      args.action === "open_port"
        ? ["taskId", "port", "web", "place", "waitSeconds"]
        : ["taskId", "port", "place"],
    )
    if (args.action === "open_port" && args.web === undefined)
      return yield* portRefusal(
        "tools.tasks.update action open_port takes web: true when the port serves a web page, false otherwise.",
      )
    const taskId = yield* portTarget(deps, invocation, args.taskId)
    const place = args.place
    if (args.action === "open_port") {
      const waitSeconds = args.waitSeconds
      const deadline =
        waitSeconds === undefined || waitSeconds <= 0
          ? null
          : (yield* Clock.currentTimeMillis) + Math.round(waitSeconds * 1000)
      const resolveOpenPort = Effect.gen(function* () {
        if (args.port !== undefined && args.port >= 1) return args.port
        const refused = yield* deps.gatewayPorts ?? Effect.succeed([])
        for (;;) {
          const found = yield* places
            .discoverListeningPort({ taskId, placeId: place, refused })
            .pipe(Effect.mapError(placeRequestError))
          if (found !== null) return found
          const ended = yield* stoppedOrEndedPortTarget(
            deps,
            taskId,
            invocation.task.taskId,
          )
          if (ended !== undefined)
            return yield* portRefusal(
              `No listening port was found for Task ${taskId}: Task ${taskId} ${ended.status}${ended.summary === undefined ? "" : ` (${ended.summary})`}.`,
              "The Task ended before a server started listening. No port was opened.",
            )
          const remaining =
            deadline === null ? 0 : deadline - (yield* Clock.currentTimeMillis)
          if (remaining <= 0)
            return yield* portRefusal(
              `No listening port was found for Task ${taskId}${place === undefined ? "" : ` in ${place}`}. Start the server first or pass port explicitly.`,
              "No listening port was found. Start the server first, pass its port or set waitSeconds.",
            )
          yield* Effect.sleep(Math.min(PORT_WAIT_POLL_MS, remaining))
        }
      })
      const port = yield* resolveOpenPort
      const request = {
        taskId,
        port: {
          port,
          web: args.web === true,
          ...(place === undefined ? {} : { place }),
        },
      }
      let latest = yield* openTaskPort(deps, request)
      if (
        waitSeconds === undefined ||
        waitSeconds <= 0 ||
        (latest.state === "open" && latest.listening === true)
      )
        return portOutput(latest)
      const endedBefore = yield* stoppedOrEndedPortTarget(
        deps,
        taskId,
        invocation.task.taskId,
      )
      if (endedBefore !== undefined)
        return portOutput(latest, { ended: endedBefore })
      for (;;) {
        const remaining =
          deadline === null ? 0 : deadline - (yield* Clock.currentTimeMillis)
        if (remaining <= 0)
          return portOutput(latest, { timedOutSeconds: waitSeconds })
        yield* Effect.sleep(Math.min(PORT_WAIT_POLL_MS, remaining))
        const ended = yield* stoppedOrEndedPortTarget(
          deps,
          taskId,
          invocation.task.taskId,
        )
        if (ended !== undefined) return portOutput(latest, { ended })
        latest = yield* openTaskPort(deps, request)
        if (latest.state === "open" && latest.listening === true)
          return portOutput(latest)
      }
    }
    const closingPort = args.port
    if (closingPort === undefined || closingPort < 1)
      return yield* portRefusal(
        "tools.tasks.update close_port takes the port to close (1 to 65535).",
      )
    return portOutput(
      yield* places
        .closePort({ taskId, placeId: place, port: closingPort })
        .pipe(Effect.mapError(placeRequestError)),
    )
  })
}

function triggerTarget(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  text: string | undefined,
) {
  return Effect.gen(function* () {
    const taskId =
      text === undefined
        ? invocation.task.taskId
        : yield* namedTaskId({ ...deps, invocation, text })
    const found = yield* deps.taskQueries
      .getTask(taskId)
      .pipe(Effect.mapError(errorFromUnknown))
    if (Option.isNone(found))
      return yield* refusal(`Task "${text ?? taskId}" was not found.`)
    if (
      taskId !== invocation.task.taskId &&
      !(yield* isBelow(deps, found.value, invocation.task.taskId))
    )
      return yield* refusal(
        `not_authorized: Task ${taskId} is not below you, so only it or a Task above it changes its triggers.`,
      )
    if (found.value.settlement?.lifecycle === "terminal")
      return yield* refusal(
        `task_settled: Task ${taskId} has settled, so it holds no triggers.`,
      )
    return found.value
  })
}

function requestOwnBudget(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof UpdateTaskInputSchema>,
) {
  return Effect.gen(function* () {
    yield* actionArguments(args, ["taskId", "budget", "reason"])
    const budget = args.budget
    if (budget === undefined)
      return yield* refusal(
        "tools.tasks.update action request_budget takes budget.",
      )
    const target = yield* triggerTarget(deps, invocation, args.taskId)
    if (target.taskId !== invocation.task.taskId)
      return yield* refusal(
        "not_authorized: a Task asks the person for its own budget only; narrow a child's limits when you create it.",
      )
    const interactions = deps.interactions
    const database = deps.database
    if (interactions === undefined || database === undefined)
      return yield* refusal(
        "Asking the person for budget is unavailable on this computer.",
      )
    const period = budget.meter === "usd" ? (budget.period ?? "total") : "total"
    if (budget.meter !== "usd" && budget.period === "month")
      return yield* refusal(
        "Only a usd limit takes period month; tokens, turns and time count the whole tree's lifetime.",
      )
    const own = (yield* taskBudgetFigures(target.taskId).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.mapError(errorFromUnknown),
    )).find(
      (figure) =>
        figure.taskId === target.taskId && figure.meter === budget.meter,
    )
    const under = yield* treeSpentUnder({
      taskId: target.taskId,
      meter: budget.meter,
      period,
    }).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.mapError(errorFromUnknown),
    )
    const replaced =
      own === undefined || own.period === period
        ? undefined
        : {
            period: own.period,
            limit: own.limit,
            spent: own.spent,
            month: own.month,
          }
    const asked = shownAmountAtLeast(budget.meter, budget.limit)
    const requestId = yield* requestTaskBudget({
      attemptId: invocation.caller.attemptId,
      request: {
        taskId: target.taskId,
        meter: budget.meter,
        period,
        limit: replaced === undefined ? (own?.limit ?? null) : null,
        asked,
        spent: under.spent,
        paused: false,
        month: under.month,
        reason: args.reason,
        replaces: replaced,
      },
    }).pipe(
      Effect.provideService(TaskQueryService, deps.taskQueries),
      Effect.provideService(TaskInteractionService, interactions),
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.provideService(LocalComputerIdentity, deps.localComputer),
      Effect.mapError(errorFromUnknown),
    )
    return {
      summary: `A card asks the person to set your ${budget.meter} budget to ${agentAmount(budget.meter, asked)}${period === "month" ? " a month" : " in total"}. Only their answer changes it; it reaches you after this turn ends.`,
      evidenceRefs: [],
      output: { taskId: target.taskId, budgetRequestId: requestId },
    }
  })
}

function askToAddStandingTrigger(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  task: TaskView,
  trigger: TaskTrigger,
) {
  return Effect.gen(function* () {
    const interactions = deps.interactions
    if (interactions === undefined)
      return yield* refusal(
        "A trigger on a standing Task needs the person's approval, and this computer cannot ask for it.",
      )
    const approvalOutput = (requestId: string, reviewed: boolean) => ({
      summary: reviewed
        ? `Task ${task.taskId} is standing, so trigger ${trigger.key} runs it each time it fires only once it is allowed: the Space's reviewer is deciding now. It is added when it is allowed.`
        : `Task ${task.taskId} is standing, so trigger ${trigger.key} runs it each time it fires only once the person allows it: a card asks them. It is added when it is allowed.`,
      evidenceRefs: [],
      output: { requestId, added: false },
    })
    yield* beginDatabaseTool
    const approval = yield* requestAddedTriggerApproval({
      request: (request) =>
        interactions.request({
          ...request,
          commitWithRequest: (registered) =>
            completeDatabaseTool(
              approvalOutput(request.interaction.id, registered.reviewed),
            ).pipe(Effect.asVoid),
        }),
      asking: invocation.task,
      attemptId: invocation.caller.attemptId,
      author: personRef(invocation.task.identity.personId),
      taskId: task.taskId,
      trigger,
    }).pipe(Effect.mapError(errorFromUnknown))
    return yield* completeDatabaseTool(
      approvalOutput(approval.id, approval.requested.reviewed),
    )
  })
}

const decodeEventArguments = Schema.decodeUnknownOption(
  Schema.Struct({
    properties: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    required: Schema.optional(Schema.Array(Schema.String)),
  }),
)

function mcpEventLine(event: McpEventType) {
  const declared = Option.getOrUndefined(
    decodeEventArguments(event.inputSchema),
  )
  const required = new Set(declared?.required ?? [])
  const names = Object.keys(declared?.properties ?? {}).map((name) =>
    required.has(name) ? name : `${name}?`,
  )
  return `${event.name} (by ${event.delivery.filter((mode) => mode !== "webhook").join(" and ")}; arguments ${names.length === 0 ? "none" : names.join(", ")})${event.description === undefined ? "" : `: ${event.description}`}`
}

function triggerLine(trigger: TaskTrigger) {
  return trigger.expiresAt === undefined
    ? `${trigger.key} (${trigger.label})`
    : `${trigger.key} (${trigger.label}, until ${trigger.expiresAt})`
}

function updateTaskTriggers(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Schema.Schema.Type<typeof UpdateTaskInputSchema>,
) {
  return Effect.gen(function* () {
    const triggers = deps.triggers
    if (triggers === undefined)
      return yield* refusal(
        "Changing triggers is unavailable on this computer.",
      )
    yield* actionArguments(
      args,
      args.action === "add_trigger" ? ["taskId", "trigger"] : ["taskId", "key"],
    )
    const target = yield* triggerTarget(deps, invocation, args.taskId)
    const whose =
      target.taskId === invocation.task.taskId
        ? "your"
        : `Task ${target.taskId}'s`
    if (args.action === "remove_trigger") {
      const key = args.key
      if (key === undefined)
        return yield* refusal(
          "tools.tasks.update action remove_trigger takes key.",
        )
      if (!(target.triggers ?? []).some((trigger) => trigger.key === key))
        return yield* refusal(
          `trigger_not_found: ${whose} triggers have no trigger ${key}.`,
        )
      const output = {
        summary: `Removed trigger ${key} from ${whose} triggers.`,
        evidenceRefs: [],
        output: { taskId: target.taskId, removed: key },
      }
      yield* withDatabaseToolDecision({
        taskId: target.taskId,
        output: Effect.succeed(output),
        operation: deps.kernel.replaceTriggers({
          taskId: target.taskId,
          change: (current) => current.filter((trigger) => trigger.key !== key),
        }),
      }).pipe(Effect.mapError(errorFromUnknown))
      return output
    }
    const trigger = args.trigger
    if (trigger === undefined)
      return yield* refusal(
        "tools.tasks.update action add_trigger takes trigger.",
      )
    const waitIssue = taskTriggersWaitIssue({
      standing: target.standing,
      triggers: [trigger],
    })
    if (waitIssue !== undefined) return yield* refusal(waitIssue)
    const admitted = yield* triggers.admit({ task: target, trigger })
    if (target.standing === true)
      return yield* askToAddStandingTrigger(deps, invocation, target, admitted)
    const output = {
      summary: `Added trigger ${triggerLine(admitted)} to ${whose} triggers. ${target.taskId === invocation.task.taskId ? "Your" : "Its"} turn ends waiting, and the first trigger to fire or the earliest expiry wakes it once and closes its triggers. Check the real state once now, since what it waits for may already have happened.`,
      evidenceRefs: [],
      output: { taskId: target.taskId, added: admitted.key },
    }
    yield* withDatabaseToolDecision({
      taskId: target.taskId,
      output: Effect.succeed(output),
      operation: deps.kernel.replaceTriggers({
        taskId: target.taskId,
        change: (current) => [
          ...current.filter((candidate) => candidate.key !== admitted.key),
          admitted,
        ],
      }),
    }).pipe(Effect.mapError(errorFromUnknown))
    return output
  })
}

function updateTask(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const args = yield* strictDecode(UpdateTaskInputSchema)(
      invocation.arguments,
    ).pipe(
      Effect.mapError(
        explainedRefusal(OuterTaskToolNames.updateTask, invocation.arguments),
      ),
    )
    switch (args.action) {
      case "open_port":
      case "close_port":
        return yield* updateTaskPort(deps, invocation, args)
      case "message": {
        if (args.rebase === true) {
          const picked = yield* actionArguments(args, [
            "taskId",
            "text",
            "rebase",
          ])
          if (typeof picked.text !== "string")
            return yield* refusal(
              "tools.tasks.update action message with rebase takes text.",
            )
          return yield* rebaseFolderChanges(
            deps,
            invocation,
            yield* strictDecode(FolderRebaseInputSchema)({
              taskId: picked.taskId,
              note: picked.text,
            }).pipe(
              Effect.mapError(
                explainedRefusal(
                  OuterTaskToolNames.updateTask,
                  invocation.arguments,
                ),
              ),
            ),
          )
        }
        const { rebase: _rebase, ...turn } = yield* actionArguments(args, [
          "taskId",
          "text",
          "key",
          "whenBusy",
          "interrupt",
          "rebase",
          "files",
          "forward",
          "runsAs",
        ])
        return yield* turnTask(
          deps,
          invocation,
          yield* strictDecode(TaskTurnInputSchema)(turn).pipe(
            Effect.mapError(
              explainedRefusal(
                OuterTaskToolNames.updateTask,
                invocation.arguments,
              ),
            ),
          ),
        )
      }
      case "stop":
      case "cancel":
        return yield* controlTask(
          deps,
          invocation,
          args.action === "stop" ? "interrupt" : "cancel",
          yield* strictDecode(TaskControlInputSchema)(
            yield* actionArguments(args, ["taskId", "reason"]),
          ).pipe(
            Effect.mapError(
              explainedRefusal(
                OuterTaskToolNames.updateTask,
                invocation.arguments,
              ),
            ),
          ),
        )
      case "add_trigger":
      case "remove_trigger":
        return yield* updateTaskTriggers(deps, invocation, args)
      case "request_budget":
        return yield* requestOwnBudget(deps, invocation, args)
      case "settle":
        if (args.answer !== undefined && args.personMessage !== undefined)
          return yield* answerOnWord(
            deps,
            invocation,
            yield* strictDecode(TaskAnswerInputSchema)(
              yield* actionArguments(args, [
                "taskId",
                "answer",
                "personMessage",
              ]),
            ).pipe(
              Effect.mapError(
                explainedRefusal(
                  OuterTaskToolNames.updateTask,
                  invocation.arguments,
                ),
              ),
            ),
          )
        if (
          args.answer !== undefined &&
          deps.questions !== undefined &&
          (yield* questionAnsweredByTask({
            deps: {
              records: deps.questions.records,
              taskQueries: {
                getTask: (taskId) =>
                  deps.taskQueries
                    .getTask(taskId)
                    .pipe(Effect.mapError(errorFromUnknown)),
              },
            },
            holder: invocation.task,
            reference: args.taskId,
          }))
        )
          return yield* answerQuestionBelow(
            deps,
            invocation,
            yield* strictDecode(
              Schema.Struct({
                taskId: Schema.NonEmptyString,
                answer: GatewayRecordSchema,
              }),
            )(yield* actionArguments(args, ["taskId", "answer"])).pipe(
              Effect.mapError(
                explainedRefusal(
                  OuterTaskToolNames.updateTask,
                  invocation.arguments,
                ),
              ),
            ),
          )
        if (args.answer !== undefined)
          return yield* answerAsk(
            deps,
            invocation,
            yield* strictDecode(TaskAnswerInputSchema)(
              yield* actionArguments(args, ["taskId", "answer"]),
            ).pipe(
              Effect.mapError(
                explainedRefusal(
                  OuterTaskToolNames.updateTask,
                  invocation.arguments,
                ),
              ),
            ),
          )
        return yield* settleDoneTask(
          deps,
          invocation,
          yield* strictDecode(TaskSettleInputSchema)(
            yield* actionArguments(args, ["taskId", "discard"]),
          ).pipe(
            Effect.mapError(
              explainedRefusal(
                OuterTaskToolNames.updateTask,
                invocation.arguments,
              ),
            ),
          ),
        )
    }
    return args.action satisfies never
  })
}

function taskFiles(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const places = deps.places
    if (places !== undefined) yield* places.syncsSettled(invocation.task.taskId)
    const answer = yield* taskFilesAction(deps, invocation)
    const notes =
      places === undefined
        ? []
        : yield* places.takeNotes(invocation.task.taskId)
    return notes.length === 0
      ? answer
      : { ...answer, summary: [answer.summary, ...notes].join("\n") }
  })
}

function checkoutFiles(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
  args: Pick<
    TaskFilesInput,
    | "place"
    | "directory"
    | "folders"
    | "leaveOut"
    | "options"
    | "taskId"
    | "version"
  >,
) {
  return Effect.gen(function* () {
    if (
      deps.checkout === undefined ||
      deps.places === undefined ||
      deps.files === undefined
    )
      return yield* refusal("Checking out a Task's files is unavailable here.")
    const start = yield* checkoutStartOf({
      options: args.options,
      taskId: args.taskId,
      version: args.version,
      resolveTaskId: (text) => namedTaskId({ ...deps, invocation, text }),
    })
    const answer = yield* checkoutTaskFiles(
      deps.checkout,
      deps.places.checkoutIn,
      invocation,
      args,
      yield* checkoutAsked(deps.files, invocation, args),
      start,
    )
    if (
      answer.output.folders.some(
        (folderPath) => folderPath.broughtIn.length > 0,
      )
    )
      yield* deps.places.copyChanged(invocation.task.taskId)
    return answer
  })
}

function taskFilesAction(
  deps: TaskVerbDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const args = yield* strictDecode(TaskFilesInputSchema)(
      invocation.arguments,
    ).pipe(
      Effect.mapError(
        explainedRefusal(OuterTaskToolNames.taskFiles, invocation.arguments),
      ),
    )
    const picked = (
      kept: ReadonlyArray<Exclude<keyof TaskFilesInput, "action">>,
    ) => actionArguments(args, kept, OuterTaskToolNames.taskFiles)
    yield* retiredOptionsRefused(args.action, args.options)
    switch (args.action) {
      case "read":
      case "list":
      case "search": {
        yield* picked(
          args.action === "read"
            ? ["path", "taskId", "origin", "offset", "limit"]
            : args.action === "list"
              ? ["path", "taskId", "origin", "glob"]
              : ["path", "taskId", "origin", "glob", "pattern"],
        )
        if (deps.files === undefined)
          return yield* refusal("Reading a Task's files is unavailable here.")
        return yield* lookAtTaskFiles(deps.files, invocation, {
          ...args,
          action: args.action,
        })
      }
      case "checkout": {
        yield* picked([
          "place",
          "directory",
          "folders",
          "leaveOut",
          "options",
          "taskId",
          "version",
        ])
        return yield* checkoutFiles(deps, invocation, args)
      }
      case "sync":
        yield* picked(["from"])
        return yield* syncTaskCopy(deps, invocation, args.from)
      case "fetch": {
        yield* picked(["taskId", "options", "version"])
        const line = yield* pullLineOf(args.action, args.options)
        if (deps.fetch === undefined || deps.files === undefined)
          return yield* refusal(
            "Fetching into a Task's copy is unavailable here.",
          )
        const answer = yield* fetchTaskFiles({
          reader: deps.files,
          fetch: deps.fetch,
          invocation,
          taskId: args.taskId,
          version: args.version,
          line,
        })
        if (deps.places !== undefined)
          yield* deps.places.copyChanged(invocation.task.taskId)
        return answer
      }
      case "pull": {
        yield* picked(["resolve", "options", "folders"])
        const line = yield* pullLineOf(args.action, args.options)
        if (deps.pull === undefined)
          return yield* refusal(
            "Pulling into a Task's copy is unavailable here.",
          )
        const folderIds =
          args.folders === undefined || args.folders === "all"
            ? undefined
            : yield* branchFolderIds(
                yield* ownView(deps, invocation),
                args.folders,
              )
        const answer = yield* pullTaskFiles(
          deps.pull,
          invocation,
          args.resolve ?? [],
          line,
          folderIds,
        )
        if (deps.places !== undefined)
          yield* deps.places.copyChanged(invocation.task.taskId)
        return answer
      }
      case "merge":
        return yield* mergeFolderChanges(
          deps,
          invocation,
          yield* strictDecode(FolderMergeInputSchema)(
            yield* picked([
              "taskId",
              "folders",
              "paths",
              "preview",
              "resolve",
              "options",
            ]),
          ).pipe(
            Effect.mapError(
              explainedRefusal(
                OuterTaskToolNames.taskFiles,
                invocation.arguments,
              ),
            ),
          ),
        )
      case "restore":
        return yield* restoreChanges(
          deps,
          invocation,
          yield* picked(["taskId", "paths", "to"]),
        )
      case "save":
        yield* picked(["folders", "note"])
        return yield* saveBranchVersion(deps, invocation, args)
      case "versions":
        yield* picked(["folders"])
        return yield* listBranchVersions(deps, invocation, args)
      case "drop": {
        if (args.options !== undefined && "branch" in args.options) {
          yield* picked(["options", "path"])
          if (deps.lines === undefined)
            return yield* refusal("Deleting a branch is unavailable here.")
          return yield* dropNamedLine({
            lines: deps.lines,
            invocation,
            options: args.options,
            path: args.path,
          })
        }
        yield* picked(["folders", "options"])
        return yield* dropOwnBranch(deps, invocation, args)
      }
      case "write":
      case "edit":
      case "remove": {
        yield* picked(
          args.action === "write"
            ? ["path", "text", "checkout"]
            : args.action === "edit"
              ? ["path", "old", "new", "all"]
              : ["path"],
        )
        if (deps.files === undefined || deps.filesEdit === undefined)
          return yield* refusal("Changing a Task's files is unavailable here.")
        const first =
          args.checkout === undefined
            ? undefined
            : yield* checkoutFiles(deps, invocation, {
                folders: args.checkout,
              })
        const changed = yield* editTaskFiles(
          deps.files,
          deps.filesEdit,
          invocation,
          { ...args, action: args.action },
        )
        return first === undefined
          ? changed
          : { ...changed, summary: `${first.summary} ${changed.summary}` }
      }
    }
    return args.action satisfies never
  })
}

function taskVerbCallableHandler(
  deps: TaskVerbDependencies,
): TaskPublishedToolInvocationHandler {
  return (invocation) => {
    const help = outerToolHelpAnswer(
      invocation.callable.name,
      invocation.arguments,
    )
    if (help.kind === "answer") {
      const answer = { summary: help.text }
      return Effect.succeed({ ...answer, output: answer })
    }
    if (help.kind === "unknown_topic") return refusal(help.text)
    switch (invocation.callable.name) {
      case OuterTaskToolNames.createTask:
        return createTask(deps, invocation).pipe(
          Effect.mapError(errorFromUnknown),
        )
      case OuterTaskToolNames.updateTask:
        return updateTask(deps, invocation).pipe(
          Effect.mapError(errorFromUnknown),
        )
      case OuterTaskToolNames.taskFiles:
        return taskFiles(deps, invocation).pipe(
          Effect.mapError(errorFromUnknown),
        )
      case OuterTaskToolNames.searchTasks:
        return searchSubtree(deps, invocation)
      case OuterTaskToolNames.react:
        return deps.messages === undefined || deps.reactions === undefined
          ? refusal("Reactions are unavailable on this computer.")
          : reactToMessage(
              { ...deps.reactions, messages: deps.messages },
              invocation,
            ).pipe(Effect.mapError(errorFromUnknown))
      case OuterTaskToolNames.requestLocation:
        return deps.messages === undefined
          ? refusal("Requesting location is unavailable on this computer.")
          : requestLocation(deps.messages, invocation).pipe(
              Effect.mapError(errorFromUnknown),
            )
      case OuterTaskToolNames.draftConfig:
        return deps.messages === undefined
          ? refusal("Drafting changes is unavailable on this computer.")
          : draftConfig(deps.messages, invocation).pipe(
              Effect.mapError(errorFromUnknown),
            )
      case OuterTaskToolNames.raise:
        return raiseVerb(deps.database, deps.raiseLedger, invocation)
      case OuterTaskToolNames.places:
        return describePlaces(deps, invocation)
      case OuterTaskToolNames.models:
        return describeModels(deps, invocation)
      case OuterTaskToolNames.spaces:
        return describeSpaces(deps, invocation)
      case OuterTaskToolNames.sendMessage:
        return deps.messages === undefined
          ? refusal("Sending messages is unavailable on this computer.")
          : sendMessage(deps.messages, invocation)
      default:
        return refusal(`Unsupported Outer tool ${invocation.callable.name}.`)
    }
  }
}

type VerbSchedulerRequirements = Effect.Services<
  ReturnType<
    AttemptSchedulerServiceApi[
      | "cancelTask"
      | "interruptTask"
      | "accept"
      | "release"]
  >
>

export const taskVerbRegistrationLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* TaskPublishedToolRegistry
    const subtree = yield* SpaceSubtreeCommandService
    const graphAdmission = yield* TaskGraphAdmissionService
    const kernel = yield* TaskCommandService
    const taskQueries = yield* TaskQueryService
    const taskTrees = yield* TaskAuthorityRepository
    const database = yield* SqliteGatewayDatabase
    const requestTasks = yield* Effect.serviceOption(RequestTaskService)
    const interactions = yield* Effect.serviceOption(TaskInteractionService)
    const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
    const conversations = yield* Effect.serviceOption(ConversationReader)
    const admissionReceipts = yield* AdmissionReceiptRepository
    const pluginSources =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof liveCallHarnessTrust>>
      >()
    const rulesStore = yield* Effect.serviceOption(SpaceRulesStore)
    const reactionProviders = yield* Effect.serviceOption(
      OuterAppToolProviderRegistry,
    )
    const conversationJournal = yield* Effect.serviceOption(ConversationJournal)
    const journal = yield* Journal
    const interactionRecords = yield* OuterInteractionRepository
    const resourceRuntime = yield* Effect.serviceOption(
      SpaceFolderRuntimeService,
    )
    const folderRepository = yield* Effect.serviceOption(SpaceFolderRepository)
    const messageFileStore = yield* Effect.serviceOption(MessageFileStore)
    const configDrafts = yield* Effect.serviceOption(ConfigDraftSubmit)
    const taskPlaces = yield* Effect.serviceOption(TaskPlaceRepository)
    const taskPlaceRuntime = yield* Effect.serviceOption(TaskPlaceRuntime)
    const blobPeers = yield* Effect.serviceOption(FleetBlobPeerClient)
    const eventBus = yield* Effect.serviceOption(GatewayEventBus)
    const channelRepository = yield* Effect.serviceOption(
      OuterChannelRepository,
    )
    const identities = yield* ContextIdentityPersistenceRepository
    const pluginsBinding = yield* Effect.serviceOption(LoadedPluginsBinding)
    const loadedPlugins = yield* Effect.serviceOption(LoadedPlugins)
    const mcpRuntime = yield* Effect.serviceOption(OuterMcpRuntime)
    const arrivals = yield* Effect.serviceOption(IngressArrivalRepository)
    const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
    const heldLocalComputer = yield* LocalComputerIdentity
    const schedulerContext = yield* Effect.context<VerbSchedulerRequirements>()
    const relayContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof relayTaskCommand>>
      >()
    const answerRelayContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof relayRequestTaskAnswer>>
      >()
    const lineApprovalContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof approveLineDeletion>>
      >()
    const networkOptionsContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof networkOptionsOfComputer>>
      >()
    const shortIds = yield* makeTaskShortIds.pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.provide(NodeCrypto.layer),
    )
    const emissionAdmission = yield* Effect.serviceOption(
      TaskEmissionKernelAdmissionService,
    )
    const jobs = yield* Effect.serviceOption(DeclaredJobHost)
    const places = yield* Effect.serviceOption(TaskPlaces)
    const placeAuthority = yield* Effect.serviceOption(TaskPlaceAuthority)
    const handles = yield* Effect.serviceOption(HandleService)
    const toolPrograms = yield* Effect.serviceOption(
      ToolProgramLifecycleRepository,
    )
    const placesLink = yield* Effect.serviceOption(PlacesPeerLink)
    const taskSelection = yield* Effect.serviceOption(TaskSelection)
    const taskFilesLocation = (file: {
      readonly taskId: string
      readonly attemptId: string
    }) =>
      Effect.gen(function* () {
        const recorded = Option.isNone(taskPlaces)
          ? null
          : yield* taskPlaces.value
              .getForAttempt({ taskId: file.taskId, attemptId: file.attemptId })
              .pipe(Effect.orElseSucceed(() => null))
        const binding =
          recorded !== null
            ? recorded.binding
            : Option.isNone(taskPlaceRuntime)
              ? null
              : yield* taskPlaceRuntime.value.current(file.taskId).pipe(
                  Effect.flatMap((handle) =>
                    handle === null
                      ? Effect.succeed(null)
                      : Effect.map(handle.ready, (ready) => ready.binding),
                  ),
                  Effect.orElseSucceed(() => null),
                )
        return {
          placeOwnsCopy:
            binding === null ||
            binding.workspaceIsolationOwner === "place_owned",
          places: Option.isNone(places)
            ? undefined
            : taskPlaceFiles(places.value, file.taskId),
        }
      })
    const gatewayListeners = yield* Effect.serviceOption(GatewayListeners)
    const copyMergeAsk = yield* Effect.serviceOption(CopyMergeAsk)
    const copyPlaces = yield* Effect.serviceOption(TaskCopyPlaces)
    const namedPairings = yield* Effect.serviceOption(
      OuterComputerPairingRepository,
    )
    const spacesRepository = yield* Effect.serviceOption(OuterSpacesRepository)
    const questions: TaskQuestionDependencies | undefined =
      Option.isSome(emissionAdmission) && Option.isSome(interactions)
        ? {
            admission: emissionAdmission.value,
            evidence: taskEvidenceOf(database),
            interactions: interactions.value,
            records: interactionRecords,
            accountHeld: (personId) =>
              Option.isNone(spacesRepository)
                ? Effect.succeed(false)
                : accountSpaceIdOf({
                    spaces: spacesRepository.value,
                    personId,
                  }).pipe(Effect.map((spaceId) => spaceId !== undefined)),
          }
        : undefined
    const contentStore = yield* Effect.serviceOption(FolderContentService)
    const checkout: TaskFilesCheckout | undefined = Option.isSome(
      resourceRuntime,
    )
      ? (input) =>
          taskCheckout(input).pipe(
            Effect.provideService(TaskQueryService, taskQueries),
            Effect.provideService(
              SpaceFolderRuntimeService,
              resourceRuntime.value,
            ),
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.provide(NodeCrypto.layer),
            Effect.provide(BunFileSystem.layer),
            Effect.provide(BunPath.layer),
            Effect.mapError(errorFromUnknown),
          )
      : undefined
    const invoke = taskVerbCallableHandler({
      database,
      configDrafts: Option.getOrUndefined(configDrafts),
      raiseLedger: Option.isSome(conversations)
        ? { journal, conversations: conversations.value }
        : undefined,
      questions,
      folders: Option.isSome(resourceRuntime)
        ? {
            merge: resourceRuntime.value.mergeTask,
            taskMerges: resourceRuntime.value.taskMerges,
            copyNotes: resourceRuntime.value.editCopyNotes,
          }
        : undefined,
      copyPlaces: Option.getOrUndefined(copyPlaces),
      placeFile: Option.isSome(resourceRuntime)
        ? (input) =>
            placeInTaskFolder(input).pipe(
              Effect.provideService(TaskQueryService, taskQueries),
              Effect.provideService(
                SpaceFolderRuntimeService,
                resourceRuntime.value,
              ),
              Effect.provide(NodeCrypto.layer),
              Effect.provide(BunFileSystem.layer),
              Effect.provide(BunPath.layer),
              Effect.mapError(errorFromUnknown),
            )
        : undefined,
      files:
        Option.isSome(resourceRuntime) && Option.isSome(conversations)
          ? {
              target: (reading, text) =>
                readTarget({
                  invocation: reading,
                  text,
                  dependencies: {
                    taskQueries: {
                      getTaskForIdentity: (input) =>
                        taskQueries
                          .getTaskForIdentity(input)
                          .pipe(Effect.mapError(errorFromUnknown)),
                      listTaskForIdentity: (input) =>
                        taskQueries
                          .listTaskForIdentity(input)
                          .pipe(Effect.mapError(errorFromUnknown)),
                      getTaskForViewer: (input) =>
                        viewerVisibleTask({
                          ownerPrincipal: personRef(input.personId),
                          queries: taskQueries,
                          taskId: input.taskId,
                          reader: { kind: "person", personId: input.personId },
                        }).pipe(
                          Effect.provideService(
                            SqliteGatewayDatabase,
                            database,
                          ),
                          Effect.mapError(errorFromUnknown),
                        ),
                    },
                    privateRootHidden: (input) =>
                      privateRootHiddenFrom(input).pipe(
                        Effect.provideService(
                          ContextIdentityPersistenceRepository,
                          identities,
                        ),
                        Effect.provideService(SqliteGatewayDatabase, database),
                        Effect.mapError(errorFromUnknown),
                      ),
                  },
                }),
              recordRead: (read) =>
                Effect.gen(function* () {
                  const { added } = yield* inheritedReadRestriction({
                    taskId: read.taskId,
                    spaceId: read.spaceId,
                    fromTaskIds: [read.fromTaskId],
                  })
                  yield* recordTaskRead({
                    taskId: read.taskId,
                    spaceIds: added,
                  })
                }).pipe(
                  Effect.provideService(TaskQueryService, taskQueries),
                  Effect.provideService(
                    ConversationReader,
                    conversations.value,
                  ),
                  Effect.provideService(Journal, journal),
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.provide(NodeCrypto.layer),
                  Effect.mapError(errorFromUnknown),
                ),
              originFolder: (folderId) =>
                Schema.decodeUnknownEffect(SpaceFolderIdSchema)(folderId).pipe(
                  Effect.flatMap(resourceRuntime.value.originAt),
                  Effect.mapError(errorFromUnknown),
                ),
              heldFiles: (taskId) =>
                resourceRuntime.value
                  .heldFiles(taskId)
                  .pipe(Effect.mapError(errorFromUnknown)),
              recordPathRead: (read) =>
                resourceRuntime.value
                  .recordPathRead(read)
                  .pipe(Effect.mapError(errorFromUnknown)),
              recordOwnPathRead: (read) =>
                resourceRuntime.value
                  .recordOwnPathRead(read)
                  .pipe(Effect.mapError(errorFromUnknown)),
              holderBindings: (holderTaskId) =>
                taskQueries.getTask(holderTaskId).pipe(
                  Effect.mapError(errorFromUnknown),
                  Effect.flatMap((found) =>
                    Option.isNone(found)
                      ? Effect.fail(
                          new Error(
                            `Task ${holderTaskId}, whose folder this Task works in, could not be read.`,
                          ),
                        )
                      : Effect.succeed(found.value.folderBindings),
                  ),
                ),
              liveCopies: (taskId) =>
                liveCopiesOf(taskId).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.mapError(errorFromUnknown),
                ),
              localComputerId: heldLocalComputer.current().pipe(
                Effect.map((computer) => computer.computerId),
                Effect.mapError(errorFromUnknown),
              ),
              computerName: (computerId) =>
                Option.isSome(namedPairings)
                  ? pairedComputerName(namedPairings.value, computerId)
                  : Effect.succeed(computerId),
              ownFiles: (input) =>
                Effect.gen(function* () {
                  const folder = yield* resourceRuntime.value.taskFolder(
                    input.holderTaskId,
                  )
                  const local = yield* heldLocalComputer.current()
                  if (folder.computerId !== local.computerId) return null
                  return yield* ownFilesLayers({
                    ownFilesRoot: folder.ownFilesRoot,
                    inTaskFolder: folder.ownFilesInTaskFolder,
                    sources: folder.ownFilesInTaskFolder
                      ? { skills: [], messages: [] }
                      : yield* resourceRuntime.value.taskOwnFileSources(input),
                  })
                }).pipe(Effect.orElseSucceed(() => null)),
              accountFiles: (holderTaskId) =>
                Effect.gen(function* () {
                  const folder =
                    yield* resourceRuntime.value.taskFolder(holderTaskId)
                  const local = yield* heldLocalComputer.current()
                  if (folder.computerId !== local.computerId) return null
                  const held =
                    yield* resourceRuntime.value.taskAccountFiles(holderTaskId)
                  return held === null || "copyOf" in held
                    ? held
                    : yield* accountFilesIn(held.view)
                }).pipe(Effect.orElseSucceed(() => null)),
            }
          : undefined,
      checkout,
      lines: Option.isSome(resourceRuntime)
        ? {
            start: resourceRuntime.value.startTaskCopyAt,
            deleteLine: resourceRuntime.value.deleteNamedLine,
            approve: (asked) =>
              approveLineDeletion(asked).pipe(
                Effect.provide(lineApprovalContext),
              ),
          }
        : undefined,
      fetch: Option.isSome(resourceRuntime)
        ? (input) =>
            taskFetch(input).pipe(
              Effect.provideService(TaskQueryService, taskQueries),
              Effect.provideService(
                SpaceFolderRuntimeService,
                resourceRuntime.value,
              ),
              Effect.mapError(errorFromUnknown),
            )
        : undefined,
      pull: Option.isSome(resourceRuntime)
        ? (input) =>
            Effect.gen(function* () {
              const pulled = yield* taskPull(input)
              if (Option.isNone(copyPlaces)) return pulled
              yield* Effect.forEach(
                pulled.folders,
                (folderPath) =>
                  copyPlaces.value.pulledIntoCopy({
                    holderTaskId: pulled.holderTaskId,
                    folderId: folderPath.folderId,
                    paths: [
                      ...folderPath.taken,
                      ...folderPath.rowsMerged,
                      ...folderPath.linesMerged,
                    ],
                    listing: Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
                      folderPath.folderId,
                    ).pipe(
                      Effect.flatMap((folderId) =>
                        resourceRuntime.value.taskCopyListing({
                          taskId: pulled.holderTaskId,
                          folderId,
                          logicalTarget: spaceFolderMountTargetPath(folderId),
                        }),
                      ),
                      Effect.map((pages) =>
                        pages === null ? undefined : placeCopyListing(pages),
                      ),
                      Effect.mapError(errorFromUnknown),
                    ),
                  }),
                { discard: true },
              )
              return pulled
            }).pipe(
              Effect.provideService(TaskQueryService, taskQueries),
              Effect.provideService(
                SpaceFolderRuntimeService,
                resourceRuntime.value,
              ),
              Effect.mapError(errorFromUnknown),
            )
        : undefined,
      filesEdit:
        Option.isNone(resourceRuntime) || Option.isNone(contentStore)
          ? undefined
          : {
              heldAside: resourceRuntime.value.taskHeldAside,
              taskFolderOf: (holderTaskId) =>
                resourceRuntime.value
                  .taskFolder(holderTaskId)
                  .pipe(Effect.map((held) => held.folder)),
              originNow: (folderId) =>
                Schema.decodeUnknownEffect(SpaceFolderIdSchema)(folderId).pipe(
                  Effect.flatMap(resourceRuntime.value.originNow),
                  Effect.mapError(errorFromUnknown),
                ),
              hold: (held) =>
                Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
                  held.folderId,
                ).pipe(
                  Effect.flatMap((folderId) =>
                    resourceRuntime.value.holdTaskFiles({ ...held, folderId }),
                  ),
                  Effect.mapError(errorFromUnknown),
                ),
              store: (input) =>
                Effect.gen(function* () {
                  const stored =
                    input.content === null
                      ? null
                      : yield* contentStore.value.importBytes(input.content)
                  const entry =
                    stored === null
                      ? null
                      : {
                          kind: "file" as const,
                          path: input.path,
                          mode: input.mode,
                          contentDigest: stored.contentDigest,
                          byteLength: stored.byteLength,
                        }
                  const persist = resourceRuntime.value.copyBackFromPlace({
                    taskId: input.holderTaskId,
                    folderId: input.folderId,
                    changes: {
                      removed: entry === null ? [input.path] : [],
                      changed: entry === null ? [] : [entry],
                    },
                  })
                  yield* Option.isNone(copyPlaces)
                    ? persist
                    : copyPlaces.value.edited({
                        holderTaskId: input.holderTaskId,
                        folderId: input.folderId,
                        entry,
                        path: input.path,
                        persist,
                      })
                }).pipe(Effect.mapError(errorFromUnknown)),
              placesHolding: (holderTaskId) =>
                Option.isNone(copyPlaces)
                  ? Effect.succeed([])
                  : copyPlaces.value.heldBy(holderTaskId).pipe(
                      Effect.flatMap((held) =>
                        Effect.forEach(
                          held.filter((place) => place.kind === "copied_in"),
                          (place) =>
                            Option.isNone(places)
                              ? Effect.succeed(place.placeId)
                              : places.value.nameOf(
                                  place.taskId,
                                  place.placeId,
                                ),
                        ),
                      ),
                    ),
              mayEdit: (input) =>
                Effect.gen(function* () {
                  const attempt = yield* readAttempt(input.attemptId)
                  const grant =
                    Option.isNone(attempt) || attempt.value.outcome !== null
                      ? Option.none()
                      : yield* readGrant(attempt.value.attemptId)
                  if (Option.isNone(grant))
                    return `Attempt ${input.attemptId} has ended, so it can edit nothing.`
                  return grant.value.folders.some(
                    (folder) =>
                      folder.folderId === input.folderId &&
                      folder.mode === "edit",
                  )
                    ? null
                    : `This Task may read Folder ${input.folderId} but not edit it.`
                }).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.mapError(errorFromUnknown),
                ),
            },
      copyMerges:
        Option.isSome(copyMergeAsk) && Option.isSome(namedPairings)
          ? {
              ask: copyMergeAsk.value.ask,
              paired: namedPairings.value
                .listActivePairedComputers()
                .pipe(
                  Effect.map(
                    (pairs) =>
                      new Set(pairs.map((pair) => pair.peer.computerId)),
                  ),
                ),
              computerName: (computerId) =>
                pairedComputerName(namedPairings.value, computerId),
            }
          : undefined,
      shortIds,
      mcpEventLines: Option.isNone(mcpRuntime)
        ? undefined
        : (task) =>
            Effect.gen(function* () {
              const scope = {
                personId: task.identity.personId,
                spaceId: task.identity.spaceId,
              }
              const statuses = yield* mcpRuntime.value.listStatuses(scope)
              const lines: Array<string> = []
              for (const status of statuses) {
                const learned = yield* mcpRuntime.value.eventTypes({
                  ...scope,
                  serverId: status.serverId,
                })
                if (learned === undefined || !learned.offered) continue
                const offered = learned.events.filter((event) =>
                  event.delivery.some(
                    (mode) => mode === "poll" || mode === "push",
                  ),
                )
                if (offered.length > 0)
                  lines.push(
                    `- ${status.serverId}: ${offered.map(mcpEventLine).join("; ")}`,
                  )
              }
              return lines
            }),
      triggers: Option.isNone(loadedPlugins)
        ? undefined
        : {
            admit: (input) =>
              Effect.gen(function* () {
                const admittedAt = new Date(
                  yield* Clock.currentTimeMillis,
                ).toISOString()
                const timed = yield* timedTaskTriggers({
                  triggers: [input.trigger],
                  admittedAt,
                }).pipe(
                  Effect.provideService(
                    RuntimeSchedulerProviderService,
                    yield* scheduleProviderOrUnavailable,
                  ),
                )
                yield* admitTaskTriggerSources({
                  triggers: timed,
                  task: input.task.standing === true ? { standing: true } : {},
                  spaceId: input.task.spaceRef.spaceId,
                  personId: input.task.identity.personId,
                  rules: null,
                })
                const [admitted] = timed
                if (admitted === undefined)
                  return yield* Effect.fail(
                    new Error("The trigger was not admitted."),
                  )
                return admitted
              }).pipe(
                Effect.provideService(LoadedPlugins, loadedPlugins.value),
                Effect.provideService(SqliteGatewayDatabase, database),
                Option.isSome(mcpRuntime)
                  ? Effect.provideService(OuterMcpRuntime, mcpRuntime.value)
                  : (admitting) => admitting,
                Effect.provide(NodeCrypto.layer),
                Effect.mapError(errorFromUnknown),
              ),
          },
      graphAdmission,
      spawnAdmissions: makeKeyedPermits(),
      localComputer: heldLocalComputer,
      taskTrees,
      kernel,
      taskQueries,
      subtree,
      requestTasks: Option.getOrUndefined(requestTasks),
      interactions: Option.getOrUndefined(interactions),
      conversations: Option.getOrUndefined(conversations),
      jobs: Option.getOrUndefined(jobs),
      places: Option.getOrUndefined(places),
      handles: Option.getOrUndefined(handles),
      toolPrograms: Option.getOrUndefined(toolPrograms),
      placeReaches: Option.isNone(placesLink)
        ? undefined
        : placesLink.value.reaches,
      harnesses: Option.isNone(taskSelection)
        ? undefined
        : (subject) =>
            taskSelection.value
              .harnesses(subject)
              .pipe(Effect.mapError(errorFromUnknown)),
      defaultSelection: Option.isNone(taskSelection)
        ? undefined
        : (subject) =>
            taskSelection.value
              .defaultOf(subject)
              .pipe(Effect.mapError(errorFromUnknown)),
      ruleFiles: Option.isNone(taskSelection)
        ? undefined
        : (subject) =>
            taskSelection.value
              .ruleFiles(subject)
              .pipe(Effect.mapError(errorFromUnknown)),
      gatewayPorts: Option.isNone(gatewayListeners)
        ? Effect.succeed([])
        : gatewayListenerPorts.pipe(
            Effect.provideService(GatewayListeners, gatewayListeners.value),
            Effect.orElseSucceed((): ReadonlyArray<number> => []),
          ),
      ranOnCallHarness: (task) =>
        Effect.gen(function* () {
          const processorId = task.executionSelection.selection?.processorId
          if (processorId === undefined) return false
          const trust = yield* liveCallHarnessTrust({
            personId: task.identity.personId,
            spaceId: task.spaceRef.spaceId,
            processorId,
          })
          return trust !== undefined
        }).pipe(
          Effect.provide(pluginSources),
          Effect.mapError(errorFromUnknown),
        ),
      reactions:
        Option.isSome(conversationJournal) && Option.isSome(conversations)
          ? {
              conversation: conversationJournal.value,
              reader: conversations.value,
              providers: reactionProviders,
            }
          : undefined,
      messages:
        Option.isSome(conversationJournal) && Option.isSome(conversations)
          ? {
              database,
              journal,
              conversation: conversationJournal.value,
              conversations: conversations.value,
              questions,
              taskQueries,
              values: Option.map(
                resourceRuntime,
                (runtime) => runtime.taskValues,
              ),
              sentFiles:
                Option.isSome(resourceRuntime) &&
                Option.isSome(folderRepository) &&
                Option.isSome(messageFileStore)
                  ? Option.some({
                      store: messageFileStore.value,
                      fetchMissing: (taskId) => {
                        const fetched = fetchMissingMessageFiles(taskId).pipe(
                          Effect.provideService(
                            MessageFileStore,
                            messageFileStore.value,
                          ),
                          Effect.provideService(
                            ConversationReader,
                            conversations.value,
                          ),
                          Effect.mapError(errorFromUnknown),
                        )
                        const located = Option.isSome(localComputer)
                          ? fetched.pipe(
                              Effect.provideService(
                                LocalComputerIdentity,
                                localComputer.value,
                              ),
                            )
                          : fetched
                        return Option.isSome(blobPeers)
                          ? located.pipe(
                              Effect.provideService(
                                FleetBlobPeerClient,
                                blobPeers.value,
                              ),
                            )
                          : located
                      },
                      recordRead: (read) =>
                        Effect.gen(function* () {
                          const { added } = yield* inheritedReadRestriction({
                            taskId: read.taskId,
                            spaceId: read.spaceId,
                            fromTaskIds: [read.fromTaskId],
                          })
                          yield* recordTaskRead({
                            taskId: read.taskId,
                            spaceIds: added,
                          })
                        }).pipe(
                          Effect.provideService(TaskQueryService, taskQueries),
                          Effect.provideService(
                            ConversationReader,
                            conversations.value,
                          ),
                          Effect.provideService(Journal, journal),
                          Effect.provideService(
                            SqliteGatewayDatabase,
                            database,
                          ),
                          Effect.mapError(errorFromUnknown),
                        ),
                      stageArtifact: (artifact) =>
                        Effect.gen(function* () {
                          const staged = yield* stageTaskArtifact({
                            ...artifact,
                            ...(yield* taskFilesLocation(artifact)),
                          })
                          return {
                            sha256: staged.sha256,
                            sizeBytes: staged.sizeBytes,
                            title: staged.title,
                            publish: staged.publish.pipe(
                              Effect.mapError(errorFromUnknown),
                            ),
                          }
                        }).pipe(
                          Effect.provideService(
                            MessageFileStore,
                            messageFileStore.value,
                          ),
                          Effect.provideService(
                            SpaceFolderRuntimeService,
                            resourceRuntime.value,
                          ),
                          Effect.provideService(
                            SpaceFolderRepository,
                            folderRepository.value,
                          ),
                          Effect.provideService(
                            SqliteGatewayDatabase,
                            database,
                          ),
                          Effect.mapError((cause) =>
                            cause instanceof ArtifactInvalid
                              ? cause
                              : errorFromUnknown(cause),
                          ),
                        ),
                      stage: (file) =>
                        Effect.gen(function* () {
                          const staged = yield* stageTaskFile({
                            ...file,
                            ...(yield* taskFilesLocation(file)),
                          })
                          return "unfound" in staged
                            ? staged
                            : {
                                sha256: staged.sha256,
                                sizeBytes: staged.sizeBytes,
                                publish: staged.publish.pipe(
                                  Effect.mapError(errorFromUnknown),
                                ),
                                path: staged.path,
                                mediaType: staged.mediaType,
                                ...("notice" in staged
                                  ? { notice: staged.notice }
                                  : {}),
                              }
                        }).pipe(
                          Effect.provideService(
                            MessageFileStore,
                            messageFileStore.value,
                          ),
                          Effect.provideService(
                            SpaceFolderRuntimeService,
                            resourceRuntime.value,
                          ),
                          Effect.provideService(
                            SpaceFolderRepository,
                            folderRepository.value,
                          ),
                          Effect.provideService(
                            SqliteGatewayDatabase,
                            database,
                          ),
                          Effect.mapError(errorFromUnknown),
                        ),
                    })
                  : Option.none(),
              interactionRecords,
              interactions,
              channels:
                Option.isSome(eventBus) && Option.isSome(channelRepository)
                  ? Option.some({
                      eventBus: eventBus.value,
                      repository: channelRepository.value,
                    })
                  : Option.none(),
              delivering:
                Option.isSome(arrivals) && Option.isSome(localComputer)
                  ? Option.some({
                      arrivals: arrivals.value,
                      localComputer: localComputer.value,
                    })
                  : Option.none(),
              wake: Option.isSome(scheduler)
                ? Option.some((input: MessageInput) =>
                    scheduler.value
                      .accept(input)
                      .pipe(
                        Effect.provide(schedulerContext),
                        Effect.asVoid,
                        Effect.mapError(errorFromUnknown),
                      ),
                  )
                : Option.none(),
              holds: Option.map(requestTasks, askHoldsOf),
              spaceConversation: Option.isSome(rulesStore)
                ? Option.some(
                    (input: {
                      readonly spaceId: string
                      readonly personId: string
                    }) =>
                      defaultRootFor({
                        spaceId: input.spaceId,
                        viewer: input.personId,
                      }).pipe(
                        Effect.map((root) =>
                          Option.isSome(root) ? root.value.taskId : undefined,
                        ),
                        Effect.provideService(SqliteGatewayDatabase, database),
                        Effect.provideService(
                          SpaceRulesStore,
                          rulesStore.value,
                        ),
                        Effect.mapError(errorFromUnknown),
                      ),
                  )
                : Option.none(),
              networkOptions: Option.some({
                computers: (personId) =>
                  Effect.gen(function* () {
                    const here = yield* heldLocalComputer.named()
                    const paired = Option.isNone(namedPairings)
                      ? []
                      : yield* namedPairings.value.listActivePairedComputers({
                          personId,
                        })
                    return [
                      here,
                      ...paired.map((pair) => ({
                        computerId: pair.peer.computerId,
                        name: pair.peer.displayName,
                      })),
                    ]
                  }).pipe(Effect.mapError(errorFromUnknown)),
                view: (input) =>
                  networkOptionsOfComputer(input).pipe(
                    Effect.provide(networkOptionsContext),
                    Effect.mapError(errorFromUnknown),
                  ),
              }),
              spacePlaces: Option.map(
                placeAuthority,
                (authority) => (input) => draftSpacePlaces(authority, input),
              ),
            }
          : undefined,
      defaultRoot: Option.isSome(rulesStore)
        ? (input) =>
            Effect.gen(function* () {
              const author = yield* taskAuthorPerson(input.author)
              if (Option.isNone(author)) return Option.none<DeclaredRoot>()
              return yield* defaultRootFor({
                spaceId: input.spaceId,
                viewer: author.value.contextIdentityId,
              })
            }).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.provideService(SpaceRulesStore, rulesStore.value),
              Effect.mapError(errorFromUnknown),
            )
        : undefined,
      recordTurnAuthor: Option.isSome(conversations)
        ? (input) =>
            recordTurnAuthor(input).pipe(
              Effect.provideService(ConversationReader, conversations.value),
              Effect.provideService(
                AdmissionReceiptRepository,
                admissionReceipts,
              ),
              Effect.provide(NodeCrypto.layer),
              Effect.mapError(errorFromUnknown),
            )
        : undefined,
      queueCreatedTurn: (input) =>
        queueCreatedTurn(input).pipe(
          Effect.provideService(Journal, journal),
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.mapError(errorFromUnknown),
        ),
      deliveredFiles: (input) => {
        const found = deliveredFilesOf(input.event)
        const bound = Option.isSome(pluginsBinding)
          ? found.pipe(
              Effect.provideService(LoadedPluginsBinding, pluginsBinding.value),
            )
          : found
        return Option.isSome(messageFileStore)
          ? bound.pipe(
              Effect.provideService(MessageFileStore, messageFileStore.value),
            )
          : bound
      },
      senderAccount: (input) =>
        Option.isSome(pluginsBinding)
          ? deliverySenderAccount(input).pipe(
              Effect.provideService(LoadedPluginsBinding, pluginsBinding.value),
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.mapError(errorFromUnknown),
            )
          : Effect.succeed(Option.none<DeliverySenderAccount>()),
      relayTurn: (input) =>
        relayTaskCommand(input).pipe(
          Effect.provideContext(relayContext),
          Effect.mapError(errorFromUnknown),
        ),
      relayTaskAnswer: (input) =>
        relayRequestTaskAnswer(input).pipe(
          Effect.provideContext(answerRelayContext),
          Effect.mapError(errorFromUnknown),
        ),
      control: Option.isSome(scheduler)
        ? ({
            cancelTask: (input) =>
              scheduler.value
                .cancelTask(input)
                .pipe(Effect.provide(schedulerContext)),
            interruptTask: (input) =>
              scheduler.value
                .interruptTask(input)
                .pipe(Effect.provide(schedulerContext)),
            accept: (input) =>
              scheduler.value
                .accept(input)
                .pipe(Effect.provide(schedulerContext)),
            queueBeforeStart: (input) =>
              scheduler.value.queueBeforeStart(input),
            releaseTasks: (input) =>
              scheduler.value
                .release(input)
                .pipe(Effect.provide(schedulerContext)),
            restartTask: (input) =>
              scheduler.value
                .restartTask(input)
                .pipe(Effect.provide(schedulerContext)),
          } satisfies TaskVerbControlOperations)
        : undefined,
    })
    yield* Effect.forEach(
      TaskVerbCallables,
      (callable) =>
        registry.register({
          callable,
          invoke: (invocation) =>
            invoke(invocation).pipe(
              Effect.provideService(
                ContextIdentityPersistenceRepository,
                identities,
              ),
              (effect) =>
                Option.isSome(conversations)
                  ? Effect.provideService(
                      effect,
                      ConversationReader,
                      conversations.value,
                    )
                  : effect,
            ),
        }),
      { discard: true },
    )
  }),
)
