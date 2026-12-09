import { Effect, Schema, SchemaGetter, SchemaIssue, Struct } from "effect"
import {
  AppSocketChannelsOutboundAckResultSchema,
  AppSocketChannelsOutboundDraftParamsSchema,
  AppSocketChannelsOutboundMessageParamsSchema,
  AppSocketChannelsOutboundSubscribeParamsSchema,
  AppSocketChannelsOutboundSubscribeResultSchema,
  AppSocketChannelsOutboundTypingParamsSchema,
  AppSocketEventsSubmitResultSchema,
  AppSocketEventsSubscribeResultSchema,
  AppSocketInteractionRequestParamsSchema,
  AppSocketInteractionResolvedParamsSchema,
  AppSocketReadyParamsSchema,
  AppSocketRegisteredEventTypesSchema,
  AppSocketTaskFollowResultSchema,
  AppSocketTaskUnfollowResultSchema,
  AppSocketTaskViewChangeParamsSchema,
  AppSocketToolCallParamsSchema,
  AppSocketChannelReceiveEndedResultSchema,
  AppSocketChannelReceiveStartParamsSchema,
  AppSocketChannelReceiveStopParamsSchema,
  appSocketChannelReceiveEndedPayloadSchema,
  AppSocketToolResultReceivedSchema,
  appSocketChannelOutboundAckPayloadSchema,
  appSocketEventSubmitPayloadSchema,
  appSocketEventSubscribePayloadSchema,
  appSocketTaskSubscribePayloadSchema,
  appSocketToolProviderRegistrationResultSchema,
  appSocketToolResultPayloadSchema,
  appSocketToolsRegisterProviderPayloadSchema,
} from "@outer/gate/contracts/app-socket-rpc"
import {
  AppUploadCancelInputSchema,
  AppUploadCancelResultSchema,
  AppUploadChunkInputSchema,
  AppUploadCompleteInputSchema,
  AppUploadIdSchema,
  AppUploadStartInputSchema,
  AppUploadStatusSchema,
} from "@outer/gate/contracts/apps"
import {
  InteractionAddresseeProposalSchema,
  PersonAddressedBlockerStateSchema,
  PersonAddressedInteractionRecordSchema,
} from "@outer/gate/contracts/person-addressed-interaction"
import {
  ChannelAppChannelIdSchema,
  ChannelMessageIdSchema,
} from "@outer/gate/contracts/channel-delivery-route"
import {
  CommandExecuteInputSchema,
  CommandExecuteResultSchema,
  CommandListInputSchema,
  CommandListResultSchema,
} from "./commands.js"
import {
  GatewayNonEmptyStringSchema,
  GatewayOptionalRecordSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { ServedWakeSelectorSchema } from "@outer/gate/contracts/correlation"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { ContractRevisionSchema } from "@outer/gate/contracts/contract-rule"
import { RuntimeEventEnvelopeSchema } from "@outer/gate/contracts/event-bus"
import {
  TurnOutcomeSchema,
  TurnSchema,
} from "@outer/gate/contracts/turn-intake"
import {
  JsonRpcErrorResponseSchema,
  JsonRpcIdSchema,
  JsonRpcNotificationSchema,
  JsonRpcRequestSchema,
  JsonRpcSuccessResponseSchema,
} from "./json-rpc.js"
import { TaskIdSchema, TaskRefSchema } from "@outer/gate/contracts/task-refs"
import {
  SpaceThreadGroupConversationSchema,
  SpaceThreadRowSchema,
  SpaceThreadScopeSchema,
  SpaceThreadTaskFactsSchema,
  SpaceThreadTaskIndexSchema,
  SpaceThreadWindowedSchema,
  SpaceThreadWindowSchema,
} from "@outer/gate/contracts/space-thread"
import { SpaceMessageProjectionSchema } from "@outer/gate/contracts/space-messages"
import {
  TaskThreadSchema,
  TaskTranscriptSchema,
} from "@outer/gate/contracts/task-transcript"
import {
  ThreadTraceJsonRecordSchema,
  ThreadTraceJsonSchema,
} from "@outer/gate/contracts/thread-trace"
import {
  TaskAttemptWaitingSchema,
  TaskAwaySchema,
  TaskContentProjectionSchema,
  TaskLineageRefSchema,
  TaskStatusSchema,
  TaskViewSchema,
} from "@outer/gate/contracts/task"
import {
  WorkspaceAccessGrantSchema,
  WorkspaceAccessModeSchema,
  WorkspaceGrantRevokeInputSchema,
  WorkspaceGrantScopeSchema,
  WorkspaceGrantSourceKindSchema,
  WorkspaceReflectionSchema,
  WorkspaceRootRoleSchema,
} from "@outer/gate/contracts/workspace"

/**
 * Runtime RPC is the transport ABI for gateway commands and notifications.
 *
 * Method names, params, results, and socket frames live here so clients and
 * runtimes agree. The behavior behind those methods belongs to distro/services.
 */

const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const RuntimeRpcSpaceSlugSchema = GatewayNonEmptyStringSchema

export const RuntimeRpcCommandMethodSchema = Schema.Literals([
  "commands.list",
  "commands.execute",
  "workspace.describe",
  "workspace.grants.create",
  "workspace.grants.revoke",
  "turns.submit",
  "interactions.request",
  "interactions.list",
  "interactions.read",
  "interactions.reply",
  "apps.ingress.enqueue",
  "channels.register",
  "channels.unregister",
  "channels.inbound.submit",
  "runtime.status.get",
])
export type RuntimeRpcCommandMethod = Schema.Schema.Type<
  typeof RuntimeRpcCommandMethodSchema
>

export const RuntimeRpcInitializeParamsSchema = Schema.optional(
  Schema.Struct({
    contractRevision: Schema.optional(ContractRevisionSchema),
    client: Schema.optional(
      Schema.StructWithRest(
        Schema.Struct({
          name: Schema.optional(GatewayNonEmptyStringSchema),
          version: Schema.optional(GatewayNonEmptyStringSchema),
        }),
        [GatewayRecordSchema],
      ),
    ),
    capabilities: GatewayOptionalRecordSchema,
  }),
)
export type RuntimeRpcInitializeParams = Schema.Schema.Type<
  typeof RuntimeRpcInitializeParamsSchema
>
export const RUNTIME_EVENT_TASK_CONVERSATION_ENTRY = "task.conversation.entry"
export const RUNTIME_EVENT_TASK_REPLY_TYPING = "task.reply.typing"
export const TaskReplyTypingSchema = Schema.Struct({
  taskId: GatewayNonEmptyStringSchema,
  attemptId: GatewayNonEmptyStringSchema,
  toolCallId: GatewayNonEmptyStringSchema,
  active: Schema.Boolean,
})
export type TaskReplyTyping = typeof TaskReplyTypingSchema.Type
export const RUNTIME_EVENT_TASK_ATTEMPT_PHASE = "task.attempt.phase"
export const TaskAttemptPhaseChangedSchema = Schema.Struct({
  taskId: GatewayNonEmptyStringSchema,
  attemptId: GatewayNonEmptyStringSchema,
  phase: Schema.Literal("working"),
})
export type TaskAttemptPhaseChanged = typeof TaskAttemptPhaseChangedSchema.Type
export const RUNTIME_EVENT_TASK_CHANGED = "task.changed"
export const RUNTIME_EVENT_SPACE_CHANGED = "space.changed"
export const RUNTIME_EVENT_SPACE_STARTUP = "space.startup"
export const RUNTIME_EVENT_ACCESS_TOKEN_REVOKED =
  "runtime.auth.access_token_revoked"
export const SpaceStartupStatusSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literals(["starting", "ready"]),
  }),
  Schema.Struct({
    state: Schema.Literal("blocked"),
    reason: Schema.Literals([
      "setup",
      "model_account",
      "default_root",
      "syncing",
    ]),
  }),
])
export type SpaceStartupStatus = typeof SpaceStartupStatusSchema.Type
export const SpaceStartupChangedSchema = Schema.Union([
  Schema.Struct({
    spaceId: GatewayNonEmptyStringSchema,
    state: Schema.Literals(["starting", "ready"]),
  }),
  Schema.Struct({
    spaceId: GatewayNonEmptyStringSchema,
    state: Schema.Literal("blocked"),
    reason: Schema.Literals([
      "setup",
      "model_account",
      "default_root",
      "syncing",
    ]),
  }),
])
export type SpaceStartupChanged = typeof SpaceStartupChangedSchema.Type
export const RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED = "plugin.downloads.changed"
export const RUNTIME_EVENT_COMPUTER_SETUP_CHANGED = "computer_setup.changed"
export const RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED = "network_options.changed"
export const RUNTIME_EVENT_RECORDS_CHANGED = "records.changed"
export const RUNTIME_SOCKET_CONNECTION_HEADER = "x-outer-socket"
export const RUNTIME_SOCKET_SEQ_HEADER = "x-outer-socket-seq"
export const RECORDS_CHANGED_MOST_SUBJECTS = 32
export const RECORDS_CHANGED_COMPUTERS_SUBJECT = "computers"
export const RECORDS_CHANGED_HOSTED_SETUP_SUBJECT = "hosted-setup"
export const RECORDS_CHANGED_DEVICE_PAIRINGS_SUBJECT = "device-pairings"
export const RECORDS_CHANGED_SIGN_INS_SUBJECT = "sign-ins"
export const RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT = "account-folders"
export const RECORDS_CHANGED_SPACE_FOLDER_SUBJECT_PREFIX = "space_folder:"
export const RECORDS_CHANGED_PERSON_ACCOUNT_SUBJECT_PREFIX = "person-account:"
export const RECORDS_CHANGED_VM_SETUP_SUBJECT = "vm-setup"
export const RECORDS_CHANGED_SPACES_SUBJECT = "spaces"
export const COMPUTER_PLACES_PROVISIONING_SUBJECT_PREFIX =
  "computer-places-provisioning:"

export const RuntimeRpcInitializeResultSchema = Schema.Struct({
  contractRevision: ContractRevisionSchema,
  oldestContractRevision: ContractRevisionSchema,
  capabilities: Schema.StructWithRest(
    Schema.Struct({
      runtimeEvents: Schema.Boolean,
      taskViews: Schema.Boolean,
      uploads: Schema.Boolean,
    }),
    [GatewayRecordSchema],
  ),
})
export type RuntimeRpcInitializeResult = Schema.Schema.Type<
  typeof RuntimeRpcInitializeResultSchema
>

export const RuntimeRpcCommandsListParamsSchema = CommandListInputSchema
export const RuntimeRpcCommandsExecuteParamsSchema = CommandExecuteInputSchema
export const RuntimeRpcTurnsSubmitParamsSchema = TurnSchema
const RuntimeRpcRequestIdSchema = GatewayNonEmptyStringSchema

export const RuntimeRpcInteractionsRequestParamsSchema = Schema.StructWithRest(
  Schema.Struct({
    addressee: InteractionAddresseeProposalSchema,
    kind: GatewayNonEmptyStringSchema,
    requestId: RuntimeRpcRequestIdSchema,
    payload: GatewayOptionalRecordSchema,
  }),
  [GatewayRecordSchema],
)
export const RuntimeRpcInteractionsListParamsSchema = Schema.optional(
  Schema.Struct({}),
)
export const RuntimeRpcInteractionsReadParamsSchema = Schema.Struct({
  requestId: RuntimeRpcRequestIdSchema,
})
export const RuntimeRpcInteractionsReadResultSchema = Schema.Struct({
  interaction: PersonAddressedInteractionRecordSchema,
})
const RuntimeRpcOptionIdSchema = GatewayNonEmptyStringSchema

export const RuntimeRpcInteractionsReplyParamsSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("permission"),
    requestId: RuntimeRpcRequestIdSchema,
    optionId: RuntimeRpcOptionIdSchema,
    message: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("elicitation"),
    requestId: RuntimeRpcRequestIdSchema,
    decision: Schema.Literals(["submit", "decline", "cancel"]),
    content: GatewayOptionalRecordSchema,
    message: Schema.optional(Schema.String),
    meta: Schema.optional(ThreadTraceJsonSchema),
  }),
  Schema.StructWithRest(
    Schema.Struct({
      requestId: RuntimeRpcRequestIdSchema,
    }),
    [GatewayRecordSchema],
  ),
])
const RuntimeRpcOptionalConnectionIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const RuntimeRpcOptionalNullableAppIdSchema = Schema.optional(
  Schema.NullOr(GatewayNonEmptyStringSchema),
)
const RuntimeRpcOptionalNullableExternalEventIdSchema = Schema.optional(
  Schema.NullOr(GatewayNonEmptyStringSchema),
)
const RuntimeRpcOptionalNullableSpaceSlugSchema = Schema.optional(
  Schema.NullOr(GatewayNonEmptyStringSchema),
)

export const RuntimeRpcAppsIngressEnqueueParamsSchema = Schema.Struct({
  connectionId: RuntimeRpcOptionalConnectionIdSchema,
  appId: RuntimeRpcOptionalNullableAppIdSchema,
  type: GatewayNonEmptyStringSchema.check(
    Schema.makeFilter((value) =>
      value === "channel.message"
        ? "Channel messages must enter through channels.inbound.submit."
        : undefined,
    ),
  ),
  content: GatewayNonEmptyStringSchema,
  externalEventId: RuntimeRpcOptionalNullableExternalEventIdSchema,
  metadata: GatewayOptionalRecordSchema,
  servedWakeSelector: Schema.optional(ServedWakeSelectorSchema),
  spaceSlug: RuntimeRpcOptionalNullableSpaceSlugSchema,
})
export const RuntimeRpcChannelEventTypeSchema = Schema.Struct({
  type: GatewayNonEmptyStringSchema,
  displayName: Schema.optional(Schema.NullOr(GatewayNonEmptyStringSchema)),
  description: Schema.optional(Schema.NullOr(GatewayNonEmptyStringSchema)),
  schema: GatewayOptionalRecordSchema,
})
const RuntimeRpcChannelIdSchema = ChannelAppChannelIdSchema
const RuntimeRpcConnectionIdSchema = GatewayNonEmptyStringSchema
const RuntimeRpcThreadIdSchema = GatewayNonEmptyStringSchema
const RuntimeRpcRevisionIdSchema = GatewayNonEmptyStringSchema
const RuntimeRpcPersonIdSchema = GatewayNonEmptyStringSchema
const RuntimeRpcAppIdSchema = GatewayNonEmptyStringSchema
export const RuntimeRpcChannelsRegisterParamsSchema = Schema.Struct({
  channelId: RuntimeRpcChannelIdSchema,
  displayName: Schema.optional(GatewayNonEmptyStringSchema),
  jidPrefixes: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
  capabilities: Schema.Array(GatewayNonEmptyStringSchema),
  eventTypes: Schema.optional(Schema.Array(RuntimeRpcChannelEventTypeSchema)),
})
export type RuntimeRpcChannelsRegisterParams = Schema.Schema.Type<
  typeof RuntimeRpcChannelsRegisterParamsSchema
>
export const RuntimeRpcChannelsUnregisterParamsSchema = Schema.Struct({
  channelId: RuntimeRpcChannelIdSchema,
})
export type RuntimeRpcChannelsUnregisterParams = Schema.Schema.Type<
  typeof RuntimeRpcChannelsUnregisterParamsSchema
>
export const RuntimeRpcChannelMessageAttachmentSchema = Schema.Struct({
  id: Schema.optional(GatewayNonEmptyStringSchema),
  kind: Schema.optional(
    Schema.Literals([
      "audio",
      "image",
      "video",
      "document",
      "sticker",
      "location",
      "contact",
      "other",
    ]),
  ),
  placeholder: Schema.optional(GatewayNonEmptyStringSchema),
  fileName: Schema.optional(GatewayNonEmptyStringSchema),
  contentType: Schema.optional(GatewayNonEmptyStringSchema),
  sizeBytes: Schema.optional(NonNegativeInteger),
  path: Schema.optional(GatewayNonEmptyStringSchema),
})
export const RuntimeRpcChannelsInboundSubmitParamsSchema = Schema.Struct({
  channelId: RuntimeRpcChannelIdSchema,
  chatJid: GatewayNonEmptyStringSchema,
  chatType: Schema.Literals(["direct", "group", "channel"]),
  channelName: Schema.optional(Schema.NullOr(Schema.String)),
  threadId: Schema.optional(RuntimeRpcThreadIdSchema),
  metadata: GatewayOptionalRecordSchema,
  message: Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    revisionId: Schema.optional(RuntimeRpcRevisionIdSchema),
    replyToMessageId: Schema.optional(ChannelMessageIdSchema),
    content: GatewayNonEmptyStringSchema,
    timestamp: GatewayNonEmptyStringSchema,
    sender: Schema.optional(GatewayNonEmptyStringSchema),
    senderName: Schema.optional(GatewayNonEmptyStringSchema),
    attachments: Schema.optional(
      Schema.Array(RuntimeRpcChannelMessageAttachmentSchema),
    ),
  }),
})
export type RuntimeRpcChannelsInboundSubmitParams = Schema.Schema.Type<
  typeof RuntimeRpcChannelsInboundSubmitParamsSchema
>
export const RuntimeRpcRuntimeStatusGetParamsSchema = Schema.optional(
  Schema.Struct({}),
)
const RuntimeRpcOptionalNullableRunIdSchema = Schema.optional(
  Schema.NullOr(GatewayNonEmptyStringSchema),
)
const RuntimeRpcOptionalNullableThreadIdSchema = Schema.optional(
  Schema.NullOr(GatewayNonEmptyStringSchema),
)
export const RuntimeRpcWorkspaceContextParamsSchema = Schema.Struct({
  spaceSlug: RuntimeRpcOptionalNullableSpaceSlugSchema,
  threadId: RuntimeRpcOptionalNullableThreadIdSchema,
  sessionId: Schema.optional(Schema.Never),
  runId: RuntimeRpcOptionalNullableRunIdSchema,
})
export const RuntimeRpcWorkspaceDescribeParamsSchema =
  RuntimeRpcWorkspaceContextParamsSchema
const RuntimeRpcOptionalNullableSourceIdSchema = Schema.optional(
  Schema.NullOr(GatewayNonEmptyStringSchema),
)

export const RuntimeRpcWorkspaceGrantsCreateParamsSchema = Schema.Struct({
  ...RuntimeRpcWorkspaceContextParamsSchema.fields,
  scope: Schema.optional(WorkspaceGrantScopeSchema),
  rootRole: Schema.optional(WorkspaceRootRoleSchema),
  sourceKind: Schema.optional(WorkspaceGrantSourceKindSchema),
  sourceId: RuntimeRpcOptionalNullableSourceIdSchema,
  hostPath: GatewayNonEmptyStringSchema,
  targetPath: Schema.optional(Schema.NullOr(GatewayNonEmptyStringSchema)),
  accessMode: Schema.optional(WorkspaceAccessModeSchema),
  permissionPattern: Schema.optional(
    Schema.NullOr(GatewayNonEmptyStringSchema),
  ),
  restartRequired: Schema.optional(Schema.Boolean),
  metadata: GatewayOptionalRecordSchema,
})
export const RuntimeRpcWorkspaceGrantsRevokeParamsSchema = Schema.Struct({
  ...RuntimeRpcWorkspaceContextParamsSchema.fields,
  ...WorkspaceGrantRevokeInputSchema.fields,
})

export const RuntimeRpcCommandParamsSchemaByMethod = {
  "commands.list": RuntimeRpcCommandsListParamsSchema,
  "commands.execute": RuntimeRpcCommandsExecuteParamsSchema,
  "workspace.describe": RuntimeRpcWorkspaceDescribeParamsSchema,
  "workspace.grants.create": RuntimeRpcWorkspaceGrantsCreateParamsSchema,
  "workspace.grants.revoke": RuntimeRpcWorkspaceGrantsRevokeParamsSchema,
  "turns.submit": RuntimeRpcTurnsSubmitParamsSchema,
  "interactions.request": RuntimeRpcInteractionsRequestParamsSchema,
  "interactions.list": RuntimeRpcInteractionsListParamsSchema,
  "interactions.read": RuntimeRpcInteractionsReadParamsSchema,
  "interactions.reply": RuntimeRpcInteractionsReplyParamsSchema,
  "apps.ingress.enqueue": RuntimeRpcAppsIngressEnqueueParamsSchema,
  "channels.register": RuntimeRpcChannelsRegisterParamsSchema,
  "channels.unregister": RuntimeRpcChannelsUnregisterParamsSchema,
  "channels.inbound.submit": RuntimeRpcChannelsInboundSubmitParamsSchema,
  "runtime.status.get": RuntimeRpcRuntimeStatusGetParamsSchema,
} as const

export const RuntimeRpcCommandsListResultSchema = CommandListResultSchema
export const RuntimeRpcCommandsExecuteResultSchema = CommandExecuteResultSchema
export const RuntimeRpcWorkspaceDescribeResultSchema = WorkspaceReflectionSchema
export const RuntimeRpcWorkspaceGrantsCreateResultSchema =
  Schema.StructWithRest(
    Schema.Struct({
      grant: WorkspaceAccessGrantSchema,
    }),
    [GatewayRecordSchema],
  )
export const RuntimeRpcWorkspaceGrantsRevokeResultSchema =
  Schema.StructWithRest(
    Schema.Struct({
      grant: Schema.NullOr(WorkspaceAccessGrantSchema),
      revoked: Schema.Boolean,
    }),
    [GatewayRecordSchema],
  )
export const RuntimeRpcTurnsSubmitResultSchema = Schema.Struct({
  outcome: TurnOutcomeSchema,
  task: TaskViewSchema,
})
export const RuntimeRpcInteractionsRequestResultSchema = Schema.StructWithRest(
  Schema.Struct({
    interaction: Schema.optional(ThreadTraceJsonRecordSchema),
  }),
  [GatewayRecordSchema],
)
const RuntimeRpcInteractionsListResultRootIdSchema = GatewayNonEmptyStringSchema
const RuntimeRpcInteractionsListResultSpaceIdSchema =
  GatewayNonEmptyStringSchema

export const RuntimeRpcInteractionsListResultSchema = Schema.StructWithRest(
  Schema.Struct({
    interactions: Schema.Array(
      Schema.StructWithRest(
        Schema.Struct({
          id: GatewayNonEmptyStringSchema,
          rootId: RuntimeRpcInteractionsListResultRootIdSchema,
          spaceId: RuntimeRpcInteractionsListResultSpaceIdSchema,
        }),
        [GatewayRecordSchema],
      ),
    ),
    blockers: Schema.Array(PersonAddressedBlockerStateSchema),
  }),
  [GatewayRecordSchema],
)
export const RuntimeRpcInteractionsReplyResultSchema = Schema.StructWithRest(
  Schema.Struct({
    accepted: Schema.optional(Schema.Boolean),
    replied: Schema.optional(Schema.Boolean),
  }),
  [GatewayRecordSchema],
)
const RuntimeRpcEventIdSchema = GatewayNonEmptyStringSchema
const RuntimeRpcIngressEventIdSchema = GatewayNonEmptyStringSchema

export const RuntimeRpcAppsIngressEnqueueResultSchema = Schema.StructWithRest(
  Schema.Struct({
    accepted: Schema.Literal(true),
    eventId: RuntimeRpcEventIdSchema,
    ingressEventId: RuntimeRpcIngressEventIdSchema,
  }),
  [GatewayRecordSchema],
)
export const RuntimeRpcRegisteredChannelSchema = Schema.Struct({
  personId: RuntimeRpcPersonIdSchema,
  id: GatewayNonEmptyStringSchema,
  connectionId: RuntimeRpcConnectionIdSchema,
  appId: Schema.NullOr(RuntimeRpcAppIdSchema),
  displayName: Schema.NullOr(GatewayNonEmptyStringSchema),
  jidPrefixes: Schema.Array(GatewayNonEmptyStringSchema),
  capabilities: Schema.Array(GatewayNonEmptyStringSchema),
  createdAt: GatewayNonEmptyStringSchema,
  updatedAt: GatewayNonEmptyStringSchema,
})
export const RuntimeRpcChannelsRegisterResultSchema = Schema.Struct({
  registered: Schema.Literal(true),
  channel: RuntimeRpcRegisteredChannelSchema,
  eventTypes: Schema.optional(AppSocketRegisteredEventTypesSchema),
})
export type RuntimeRpcChannelsRegisterResult = Schema.Schema.Type<
  typeof RuntimeRpcChannelsRegisterResultSchema
>
export const RuntimeRpcChannelsUnregisterResultSchema = Schema.Struct({
  channelId: RuntimeRpcChannelIdSchema,
  deleted: Schema.Boolean,
})
export type RuntimeRpcChannelsUnregisterResult = Schema.Schema.Type<
  typeof RuntimeRpcChannelsUnregisterResultSchema
>
const RuntimeRpcChannelsInboundSubmitResultArrivalIdSchema =
  GatewayNonEmptyStringSchema

export const RuntimeRpcChannelsInboundSubmitResultSchema = Schema.Struct({
  accepted: Schema.Literal(true),
  messageId: ChannelMessageIdSchema,
  arrivalId: RuntimeRpcChannelsInboundSubmitResultArrivalIdSchema,
  admission: Schema.Literals(["inserted", "duplicate"]),
  deliveryDeferred: Schema.Boolean,
})
export type RuntimeRpcChannelsInboundSubmitResult = Schema.Schema.Type<
  typeof RuntimeRpcChannelsInboundSubmitResultSchema
>
const RuntimeRpcNullableRuntimeInstanceIdSchema = Schema.NullOr(Schema.String)

export const RuntimeRpcRuntimeStatusGetResultSchema = Schema.StructWithRest(
  Schema.Struct({
    personId: RuntimeRpcPersonIdSchema,
    runtimeInstanceId: RuntimeRpcNullableRuntimeInstanceIdSchema,
    ready: Schema.Boolean,
    lifecycleState: GatewayNonEmptyStringSchema,
  }),
  [GatewayRecordSchema],
)

type RuntimeRpcCommandResultSchemaMap = {
  readonly "commands.list": typeof RuntimeRpcCommandsListResultSchema
  readonly "commands.execute": typeof RuntimeRpcCommandsExecuteResultSchema
  readonly "workspace.describe": typeof RuntimeRpcWorkspaceDescribeResultSchema
  readonly "workspace.grants.create": typeof RuntimeRpcWorkspaceGrantsCreateResultSchema
  readonly "workspace.grants.revoke": typeof RuntimeRpcWorkspaceGrantsRevokeResultSchema
  readonly "turns.submit": typeof RuntimeRpcTurnsSubmitResultSchema
  readonly "interactions.request": typeof RuntimeRpcInteractionsRequestResultSchema
  readonly "interactions.list": typeof RuntimeRpcInteractionsListResultSchema
  readonly "interactions.read": typeof RuntimeRpcInteractionsReadResultSchema
  readonly "interactions.reply": typeof RuntimeRpcInteractionsReplyResultSchema
  readonly "apps.ingress.enqueue": typeof RuntimeRpcAppsIngressEnqueueResultSchema
  readonly "channels.register": typeof RuntimeRpcChannelsRegisterResultSchema
  readonly "channels.unregister": typeof RuntimeRpcChannelsUnregisterResultSchema
  readonly "channels.inbound.submit": typeof RuntimeRpcChannelsInboundSubmitResultSchema
  readonly "runtime.status.get": typeof RuntimeRpcRuntimeStatusGetResultSchema
}

export const RuntimeRpcCommandResultSchemaByMethod: RuntimeRpcCommandResultSchemaMap =
  {
    "commands.list": RuntimeRpcCommandsListResultSchema,
    "commands.execute": RuntimeRpcCommandsExecuteResultSchema,
    "workspace.describe": RuntimeRpcWorkspaceDescribeResultSchema,
    "workspace.grants.create": RuntimeRpcWorkspaceGrantsCreateResultSchema,
    "workspace.grants.revoke": RuntimeRpcWorkspaceGrantsRevokeResultSchema,
    "turns.submit": RuntimeRpcTurnsSubmitResultSchema,
    "interactions.request": RuntimeRpcInteractionsRequestResultSchema,
    "interactions.list": RuntimeRpcInteractionsListResultSchema,
    "interactions.read": RuntimeRpcInteractionsReadResultSchema,
    "interactions.reply": RuntimeRpcInteractionsReplyResultSchema,
    "apps.ingress.enqueue": RuntimeRpcAppsIngressEnqueueResultSchema,
    "channels.register": RuntimeRpcChannelsRegisterResultSchema,
    "channels.unregister": RuntimeRpcChannelsUnregisterResultSchema,
    "channels.inbound.submit": RuntimeRpcChannelsInboundSubmitResultSchema,
    "runtime.status.get": RuntimeRpcRuntimeStatusGetResultSchema,
  } as const
export const RuntimeRpcSubscribeSpaceParamsSchema = Schema.Struct({
  spaceSlug: RuntimeRpcSpaceSlugSchema,
})
export const RuntimeRpcThreadOpenedParamsSchema = Schema.Struct({
  taskId: TaskIdSchema,
}).annotate({
  description:
    "The Task whose thread the person just opened, so the Gateway can bring its harness session back before they write.",
})
export const SpaceViewDigestSchema = GatewayNonEmptyStringSchema.annotate({
  description:
    "The digest of one part of a Space's view, made the same way by the client and the Gateway from that part's encoding in this contract, so equal digests mean equal parts.",
})
export const SpaceViewThreadFollowSchema = Schema.Struct({
  taskId: TaskIdSchema,
  cursor: GatewayNonEmptyStringSchema,
  summary: Schema.optional(SpaceViewDigestSchema).annotate({
    description:
      "The digest of the thread's anchor, Tasks, resolution and nested threads as the client's copy holds them, so a read that brings nothing new and the same summary is not sent.",
  }),
  threads: Schema.optional(Schema.Array(TaskIdSchema)).annotate({
    description:
      "The nested threads the client's copy holds when it holds only some of them: the Gateway then sends the changes to these and to the threads that hang off turns it sends, not to every nested thread.",
  }),
}).annotate({
  description:
    "A thread whose transcript the client holds, by the cursor its copy ends at.",
})
export type SpaceViewThreadFollow = typeof SpaceViewThreadFollowSchema.Type
export const SpaceViewHeldSchema = Schema.Struct({
  tasks: Schema.Array(Schema.NullOr(SpaceViewDigestSchema)).annotate({
    description:
      "The digest of each followed Task's record, without its content, as the client holds it, in the order of the follow's tasks; null for a Task whose record it does not hold.",
  }),
  contents: Schema.Array(Schema.NullOr(SpaceViewDigestSchema)).annotate({
    description:
      "The digest of the content of each Task whose content the client shows, as it holds it, in the order of the follow's contents; null for a Task whose content it does not hold.",
  }),
  rows: Schema.optional(
    Schema.Array(
      Schema.Tuple([GatewayNonEmptyStringSchema, SpaceViewDigestSchema]),
    ),
  ).annotate({
    description:
      "The thread rows of the followed scope the client holds, in its order, each with its digest; absent when it holds none.",
  }),
  group: Schema.optional(SpaceViewDigestSchema).annotate({
    description:
      "The digest of the scope's group conversation as the client holds it, or of its absence.",
  }),
  catalog: Schema.optional(SpaceViewDigestSchema).annotate({
    description:
      "The digest of the Space list and personal Space tree the client holds.",
  }),
  started: Schema.optional(
    Schema.Array(
      Schema.Tuple([GatewayNonEmptyStringSchema, SpaceViewDigestSchema]),
    ),
  ).annotate({
    description:
      "The started-Task facts of a windowed scope the client holds, each Task with its digest.",
  }),
  index: Schema.optional(SpaceViewDigestSchema).annotate({
    description:
      "The digest of the Tasks-panel index of a windowed scope as the client holds it, or of its absence.",
  }),
  window: Schema.optional(SpaceViewDigestSchema).annotate({
    description:
      "The digest of what a windowed scope's rows hold (page, earlier, started count) as the client holds it.",
  }),
}).annotate({
  description:
    "What the client already holds of a followed Space's view, so the Gateway starts a follow from it and sends only what differs.",
})
export type SpaceViewHeld = typeof SpaceViewHeldSchema.Type
export const spaceViewHeldDigests = (
  taskIds: ReadonlyArray<string>,
  digests: ReadonlyArray<string | null>,
) =>
  new Map(
    taskIds.flatMap((taskId, index) => {
      const digest = digests[index]
      return digest === undefined || digest === null
        ? []
        : [[taskId, digest] as const]
    }),
  )
export const spaceViewAlignedDigests = (
  taskIds: ReadonlyArray<string>,
  held: ReadonlyMap<string, string>,
) => taskIds.map((taskId) => held.get(taskId) ?? null)
export const RuntimeRpcSpaceFollowParamsSchema = Schema.Struct({
  spaceSlug: RuntimeRpcSpaceSlugSchema,
  spaces: Schema.Array(RuntimeRpcSpaceSlugSchema),
  scope: Schema.optional(SpaceThreadScopeSchema),
  window: Schema.optional(SpaceThreadWindowSchema),
  threads: Schema.Array(SpaceViewThreadFollowSchema),
  tasks: Schema.Array(TaskIdSchema),
  contents: Schema.Array(TaskIdSchema),
  held: Schema.optional(SpaceViewHeldSchema),
  reset: Schema.Boolean,
}).annotate({
  description:
    "What the client holds of a Space's view, so the Gateway sends it each change after it: the Spaces whose Tasks the view shows, the thread scope whose rows it holds, the threads it holds with their cursors, the Tasks it holds outside those Spaces, the Tasks whose content it shows, and the digests of what it holds of them. reset says the Gateway may have dropped what it knew the client holds, as after a reconnect: it starts again from held, sends everything held does not match, and says the Space list changed unless the catalog digest still matches.",
})
export type RuntimeRpcSpaceFollowParams =
  typeof RuntimeRpcSpaceFollowParamsSchema.Type
const SpaceViewFollowPlaceSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const SETTLEMENT_ROW_PREFIX = "settlement:"
const SpaceViewHeldWireSchema = Schema.Struct({
  ...SpaceViewHeldSchema.fields,
  rows: Schema.optional(
    Schema.Array(
      Schema.Tuple([
        Schema.Union([GatewayNonEmptyStringSchema, SpaceViewFollowPlaceSchema]),
        SpaceViewDigestSchema,
      ]),
    ),
  ).annotate({
    description:
      "The thread rows of the followed scope the client holds, in its order, each with its digest; a row named by a number is the settlement row of the Task at that place in the follow's tasks. Absent when it holds none.",
  }),
})
const followWireIssue = (message: string) =>
  new SchemaIssue.InvalidValue({ message })
type FollowWire = typeof RuntimeRpcSpaceFollowWireParamsFieldsSchema.Type
type FollowedTaskId = RuntimeRpcSpaceFollowParams["tasks"][number]
const expandedFollow = (wire: FollowWire) =>
  Effect.gen(function* () {
    const taskAt = (
      place: FollowedTaskId | number,
    ): Effect.Effect<FollowedTaskId, SchemaIssue.InvalidValue> => {
      if (typeof place !== "number") return Effect.succeed(place)
      const taskId = wire.tasks[place]
      return taskId === undefined
        ? Effect.fail(followWireIssue(`No followed Task is at place ${place}.`))
        : Effect.succeed(taskId)
    }
    const contents = yield* Effect.forEach(wire.contents, taskAt)
    if (wire.held === undefined) {
      const { held: _held, ...rest } = wire
      return { ...rest, contents }
    }
    const { rows, ...held } = wire.held
    if (rows === undefined) return { ...wire, contents, held }
    const named = yield* Effect.forEach(
      rows,
      ([row, digest]): Effect.Effect<
        readonly [string, string],
        SchemaIssue.InvalidValue
      > =>
        typeof row === "string"
          ? Effect.succeed([row, digest])
          : taskAt(row).pipe(
              Effect.map((taskId) => [
                `${SETTLEMENT_ROW_PREFIX}${taskId}`,
                digest,
              ]),
            ),
    )
    return { ...wire, contents, held: { ...held, rows: named } }
  })
const compactFollow = (params: RuntimeRpcSpaceFollowParams) =>
  Effect.sync(() => {
    const places = new Map<string, number>(
      params.tasks.map((taskId, place) => [taskId, place]),
    )
    const contents = params.contents.map(
      (taskId) => places.get(taskId) ?? taskId,
    )
    if (params.held === undefined) return { ...params, contents }
    const { rows, ...held } = params.held
    if (rows === undefined) return { ...params, contents, held }
    const named = rows.map(
      ([row, digest]): readonly [string | number, string] => [
        (row.startsWith(SETTLEMENT_ROW_PREFIX)
          ? places.get(row.slice(SETTLEMENT_ROW_PREFIX.length))
          : undefined) ?? row,
        digest,
      ],
    )
    return { ...params, contents, held: { ...held, rows: named } }
  })
const RuntimeRpcSpaceFollowWireParamsFieldsSchema = Schema.Struct({
  ...RuntimeRpcSpaceFollowParamsSchema.fields,
  contents: Schema.Array(
    Schema.Union([TaskIdSchema, SpaceViewFollowPlaceSchema]),
  ).annotate({
    description:
      "The Tasks whose content the client shows, each by its id or by the place of its id in tasks.",
  }),
  held: Schema.optional(SpaceViewHeldWireSchema),
})
export const RuntimeRpcSpaceFollowWireParamsSchema =
  RuntimeRpcSpaceFollowWireParamsFieldsSchema.pipe(
    Schema.decodeTo(Schema.toType(RuntimeRpcSpaceFollowParamsSchema), {
      decode: SchemaGetter.transformEffect(expandedFollow),
      encode: SchemaGetter.transformEffect(compactFollow),
    }),
  ).annotate({
    description:
      "space.follow as it is sent: a Task id the follow's tasks already name is sent in contents and in a settlement row's name as its place in tasks.",
  })
export const RuntimeRpcSpaceUnfollowParamsSchema = Schema.Struct({
  spaceSlug: RuntimeRpcSpaceSlugSchema,
})
const SpaceViewOutcomeSchema = Schema.Struct({
  kind: GatewayNonEmptyStringSchema,
  summary: Schema.String,
  recordedAt: GatewayNonEmptyStringSchema,
})
export const SpaceViewTaskSchema = Schema.Struct({
  taskId: GatewayNonEmptyStringSchema,
  shortId: GatewayNonEmptyStringSchema,
  title: Schema.optional(Schema.String),
  status: TaskStatusSchema,
  statusLine: Schema.optional(Schema.String),
  waitingOn: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
  away: Schema.optional(TaskAwaySchema),
  requestId: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "For a question or form Task, the request it holds: the interactionRequestId its ask carries in the Space thread.",
  }),
  standing: Schema.optional(Schema.Boolean),
  triggers: Schema.optional(
    Schema.Array(
      Schema.Struct({
        key: Schema.String,
        label: Schema.optional(Schema.String),
        nextAt: Schema.optional(Schema.NullOr(Schema.String)),
        expiresAt: Schema.optional(Schema.String),
        source: Schema.Struct({ kind: Schema.String }),
      }),
    ),
  ),
  attempt: Schema.optional(
    Schema.Struct({
      phase: Schema.optional(Schema.String),
      waiting: Schema.optional(
        Schema.Struct({
          reason: TaskAttemptWaitingSchema.fields.reason,
          statement: Schema.optional(TaskAttemptWaitingSchema.fields.statement),
        }),
      ),
      place: Schema.optional(
        Schema.Struct({
          placeId: GatewayNonEmptyStringSchema,
          host: Schema.optional(ComputerIdentityRefSchema).annotate({
            description:
              "The computer the place is on: the place's computer (placeHost) when that is not the computer that runs the Attempt, else place.host.",
          }),
        }),
      ),
      outcome: Schema.optional(SpaceViewOutcomeSchema),
    }),
  ),
  lastOutcome: Schema.optional(SpaceViewOutcomeSchema),
  attempted: Schema.Boolean,
  expired: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "true for a question or approval nobody answered before its time ran out.",
  }),
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
  lineage: Schema.optional(Schema.Array(TaskLineageRefSchema)),
  rootRef: TaskRefSchema,
  spaceRef: Schema.Struct({ spaceId: GatewayNonEmptyStringSchema }),
  receipts: Schema.Array(GatewayNonEmptyStringSchema),
  dependsOn: Schema.Array(
    Schema.Struct({ taskId: GatewayNonEmptyStringSchema }),
  ),
  executor: Schema.optional(
    Schema.Struct({
      kind: GatewayNonEmptyStringSchema,
      plugin: Schema.optional(GatewayNonEmptyStringSchema),
      person: Schema.optional(
        Schema.Struct({ contextIdentityId: GatewayNonEmptyStringSchema }),
      ),
    }),
  ),
  declaration: Schema.optional(
    Schema.Struct({ plugin: Schema.optional(GatewayNonEmptyStringSchema) }),
  ),
  messages: Schema.Array(SpaceMessageProjectionSchema),
  content: Schema.optional(TaskContentProjectionSchema),
}).annotate({
  description:
    "What a Space's view shows of one Task, from the same view task.get reads: its status and line, what it waits on, the paired computer it waits on that is away or can't be reached right now, its triggers, its newest Attempt's phase, wait, place and outcome, the last outcome an Attempt reached, its lineage, Space, receipts, dependencies, executor and landing notes. Its size does not grow with its Attempts or turns. content, its turns and outputs, is sent only for a Task whose content the client follows, and only when it changed.",
})
export type SpaceViewTask = typeof SpaceViewTaskSchema.Type
export const SpaceViewTranscriptSchema = TaskTranscriptSchema.mapFields(
  Struct.omit(["threads"]),
).annotate({
  description:
    "A followed thread's transcript read from the cursor the client holds, without its child threads: the change's threads carries those that changed.",
})
export type SpaceViewTranscript = typeof SpaceViewTranscriptSchema.Type
export const SpaceViewThreadsChangeSchema = Schema.Struct({
  changed: Schema.Array(TaskThreadSchema),
  removed: Schema.Array(GatewayNonEmptyStringSchema),
  order: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
}).annotate({
  description:
    "The child threads of a followed thread that changed since the client's copy: each new or changed thread whole, the Task ids of those that went, and the order of all of them when it is not the client's order with the new ones after it.",
})
export type SpaceViewThreadsChange = typeof SpaceViewThreadsChangeSchema.Type
export const SpaceViewRowMoveSchema = Schema.Struct({
  rowId: GatewayNonEmptyStringSchema,
  after: Schema.NullOr(GatewayNonEmptyStringSchema),
}).annotate({
  description:
    "One thread row moved: the row goes right after the row named by after, or first when after is null.",
})
export type SpaceViewRowMove = typeof SpaceViewRowMoveSchema.Type
export const SpaceViewChangeSchema = Schema.Struct({
  spaceSlug: RuntimeRpcSpaceSlugSchema,
  spaceId: GatewayNonEmptyStringSchema,
  seq: NonNegativeInteger,
  tasks: Schema.Array(SpaceViewTaskSchema),
  transcripts: Schema.Array(
    Schema.Struct({
      taskId: GatewayNonEmptyStringSchema,
      after: GatewayNonEmptyStringSchema,
      transcript: SpaceViewTranscriptSchema,
      threads: Schema.optional(SpaceViewThreadsChangeSchema),
    }),
  ),
  rows: Schema.optional(
    Schema.Struct({
      changed: Schema.Array(SpaceThreadRowSchema),
      removed: Schema.Array(GatewayNonEmptyStringSchema),
      order: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
      moves: Schema.optional(Schema.Array(SpaceViewRowMoveSchema)),
    }),
  ),
  groupConversation: Schema.optional(
    Schema.NullOr(SpaceThreadGroupConversationSchema),
  ),
  started: Schema.optional(
    Schema.Struct({
      changed: Schema.Array(SpaceThreadTaskFactsSchema),
      removed: Schema.Array(GatewayNonEmptyStringSchema),
    }),
  ),
  index: Schema.optional(Schema.NullOr(SpaceThreadTaskIndexSchema)),
  window: Schema.optional(SpaceThreadWindowedSchema),
  catalog: Schema.Boolean,
  resync: Schema.Boolean,
}).annotate({
  description:
    "One change to a followed Space's view, numbered by seq from 1 on each socket: the Tasks whose records changed, each followed thread's transcript read with after from the cursor the client holds to the one it ends at, which carries the new items and every earlier item whose view changed since, such as a turn since taken or a message since delivered to its channel, with the child threads that changed since the client's copy beside it, the thread rows that changed or went with, when their order changed, the rows that moved, applied in turn to the client's order with the new rows after it, or the whole order when half of the rows or more moved, each with only its newest Evidence reference and with its authoring address only when it carries a reply, the scope's group conversation when it or its people changed, null when the scope's conversation stopped being one, for a windowed scope the started-Task facts that changed or left its newest started Tasks, its Tasks-panel index and what its rows hold when they changed, whether the Space list or tree changed, and resync when the client must follow again because changes were dropped.",
})
export type SpaceViewChange = typeof SpaceViewChangeSchema.Type
export const RuntimeRpcUploadStartParamsSchema = AppUploadStartInputSchema
export const RuntimeRpcUploadChunkParamsSchema = Schema.Struct({
  uploadId: AppUploadIdSchema,
  ...AppUploadChunkInputSchema.fields,
})
export const RuntimeRpcUploadFinishParamsSchema = Schema.Struct({
  uploadId: AppUploadIdSchema,
  ...AppUploadCompleteInputSchema.fields,
})
export const RuntimeRpcUploadAbortParamsSchema = Schema.Struct({
  uploadId: AppUploadIdSchema,
  ...AppUploadCancelInputSchema.fields,
})

export const RuntimeRpcPingResultSchema = Schema.Struct({
  pong: Schema.Literal(true),
})
export const RuntimeRpcSubscribeResultSchema = Schema.Struct({
  subscribed: Schema.Literal(true),
})
export const RuntimeRpcUnsubscribeResultSchema = Schema.Struct({
  unsubscribed: Schema.Literal(true),
})
export const RuntimeRpcThreadOpenedResultSchema = Schema.Struct({
  opened: Schema.Literal(true),
})
export const RuntimeRpcSpaceFollowResultSchema = Schema.Struct({
  followed: Schema.Literal(true),
})
export const RuntimeRpcSpaceUnfollowResultSchema = Schema.Struct({
  unfollowed: Schema.Literal(true),
})
export const RuntimeRpcUploadStartResultSchema = AppUploadStatusSchema
export const RuntimeRpcUploadChunkResultSchema = AppUploadStatusSchema
export const RuntimeRpcUploadFinishResultSchema = AppUploadStatusSchema
export const RuntimeRpcUploadAbortResultSchema = AppUploadCancelResultSchema

export const RuntimeRpcControlMethodSchema = Schema.Literals([
  "initialize",
  "ping",
  "space.subscribe",
  "space.unsubscribe",
  "space.follow",
  "space.unfollow",
  "thread.opened",
  "upload.start",
  "upload.chunk",
  "upload.finish",
  "upload.abort",
  "events.submit",
  "events.subscribe",
  "channels.outbound.subscribe",
  "channels.outbound.ack",
  "tools.register_provider",
  "tool.result",
  "task.follow",
  "task.unfollow",
  "channels.receive.ended",
])
export type RuntimeRpcControlMethod = Schema.Schema.Type<
  typeof RuntimeRpcControlMethodSchema
>

export const RuntimeRpcClientMethodSchema = Schema.Union([
  RuntimeRpcCommandMethodSchema,
  RuntimeRpcControlMethodSchema,
])
export type RuntimeRpcClientMethod = Schema.Schema.Type<
  typeof RuntimeRpcClientMethodSchema
>

type RuntimeRpcControlResultSchemaMap = {
  readonly initialize: typeof RuntimeRpcInitializeResultSchema
  readonly ping: typeof RuntimeRpcPingResultSchema
  readonly "space.subscribe": typeof RuntimeRpcSubscribeResultSchema
  readonly "space.unsubscribe": typeof RuntimeRpcUnsubscribeResultSchema
  readonly "space.follow": typeof RuntimeRpcSpaceFollowResultSchema
  readonly "space.unfollow": typeof RuntimeRpcSpaceUnfollowResultSchema
  readonly "thread.opened": typeof RuntimeRpcThreadOpenedResultSchema
  readonly "upload.start": typeof RuntimeRpcUploadStartResultSchema
  readonly "upload.chunk": typeof RuntimeRpcUploadChunkResultSchema
  readonly "upload.finish": typeof RuntimeRpcUploadFinishResultSchema
  readonly "upload.abort": typeof RuntimeRpcUploadAbortResultSchema
  readonly "events.submit": typeof AppSocketEventsSubmitResultSchema
  readonly "events.subscribe": typeof AppSocketEventsSubscribeResultSchema
  readonly "channels.outbound.subscribe": typeof AppSocketChannelsOutboundSubscribeResultSchema
  readonly "channels.outbound.ack": typeof AppSocketChannelsOutboundAckResultSchema
  readonly "tools.register_provider": typeof appSocketToolProviderRegistrationResultSchema
  readonly "tool.result": typeof AppSocketToolResultReceivedSchema
  readonly "task.follow": typeof AppSocketTaskFollowResultSchema
  readonly "task.unfollow": typeof AppSocketTaskUnfollowResultSchema
  readonly "channels.receive.ended": typeof AppSocketChannelReceiveEndedResultSchema
}

type RuntimeRpcClientResultSchemaMap = RuntimeRpcCommandResultSchemaMap &
  RuntimeRpcControlResultSchemaMap

export const RuntimeRpcClientResultSchemaByMethod: RuntimeRpcClientResultSchemaMap =
  {
    ...RuntimeRpcCommandResultSchemaByMethod,
    initialize: RuntimeRpcInitializeResultSchema,
    ping: RuntimeRpcPingResultSchema,
    "space.subscribe": RuntimeRpcSubscribeResultSchema,
    "space.unsubscribe": RuntimeRpcUnsubscribeResultSchema,
    "space.follow": RuntimeRpcSpaceFollowResultSchema,
    "space.unfollow": RuntimeRpcSpaceUnfollowResultSchema,
    "thread.opened": RuntimeRpcThreadOpenedResultSchema,
    "upload.start": RuntimeRpcUploadStartResultSchema,
    "upload.chunk": RuntimeRpcUploadChunkResultSchema,
    "upload.finish": RuntimeRpcUploadFinishResultSchema,
    "upload.abort": RuntimeRpcUploadAbortResultSchema,
    "events.submit": AppSocketEventsSubmitResultSchema,
    "events.subscribe": AppSocketEventsSubscribeResultSchema,
    "channels.outbound.subscribe":
      AppSocketChannelsOutboundSubscribeResultSchema,
    "channels.outbound.ack": AppSocketChannelsOutboundAckResultSchema,
    "tools.register_provider": appSocketToolProviderRegistrationResultSchema,
    "tool.result": AppSocketToolResultReceivedSchema,
    "task.follow": AppSocketTaskFollowResultSchema,
    "task.unfollow": AppSocketTaskUnfollowResultSchema,
    "channels.receive.ended": AppSocketChannelReceiveEndedResultSchema,
  }

export type RuntimeRpcClientResult<Method extends RuntimeRpcClientMethod> =
  RuntimeRpcClientResultSchemaMap[Method]["Type"]

export const RuntimeRpcClientRequestSchema = Schema.Union([
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("initialize"),
    params: RuntimeRpcInitializeParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("commands.list"),
    params: RuntimeRpcCommandsListParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("commands.execute"),
    params: RuntimeRpcCommandsExecuteParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("workspace.describe"),
    params: RuntimeRpcWorkspaceDescribeParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("workspace.grants.create"),
    params: RuntimeRpcWorkspaceGrantsCreateParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("workspace.grants.revoke"),
    params: RuntimeRpcWorkspaceGrantsRevokeParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("turns.submit"),
    params: RuntimeRpcTurnsSubmitParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("interactions.request"),
    params: RuntimeRpcInteractionsRequestParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("interactions.list"),
    params: RuntimeRpcInteractionsListParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("interactions.reply"),
    params: RuntimeRpcInteractionsReplyParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("interactions.read"),
    params: RuntimeRpcInteractionsReadParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("apps.ingress.enqueue"),
    params: RuntimeRpcAppsIngressEnqueueParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("channels.register"),
    params: RuntimeRpcChannelsRegisterParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("channels.unregister"),
    params: RuntimeRpcChannelsUnregisterParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("channels.inbound.submit"),
    params: RuntimeRpcChannelsInboundSubmitParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("runtime.status.get"),
    params: RuntimeRpcRuntimeStatusGetParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("ping"),
    params: Schema.optional(Schema.Void),
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("space.subscribe"),
    params: RuntimeRpcSubscribeSpaceParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("space.unsubscribe"),
    params: RuntimeRpcSubscribeSpaceParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("space.follow"),
    params: RuntimeRpcSpaceFollowWireParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("space.unfollow"),
    params: RuntimeRpcSpaceUnfollowParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("thread.opened"),
    params: RuntimeRpcThreadOpenedParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("upload.start"),
    params: RuntimeRpcUploadStartParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("upload.chunk"),
    params: RuntimeRpcUploadChunkParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("upload.finish"),
    params: RuntimeRpcUploadFinishParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("upload.abort"),
    params: RuntimeRpcUploadAbortParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("events.submit"),
    params: appSocketEventSubmitPayloadSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("events.subscribe"),
    params: appSocketEventSubscribePayloadSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("channels.outbound.subscribe"),
    params: AppSocketChannelsOutboundSubscribeParamsSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("channels.outbound.ack"),
    params: appSocketChannelOutboundAckPayloadSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("tools.register_provider"),
    params: appSocketToolsRegisterProviderPayloadSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("tool.result"),
    params: appSocketToolResultPayloadSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("task.follow"),
    params: appSocketTaskSubscribePayloadSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("task.unfollow"),
    params: appSocketTaskSubscribePayloadSchema,
  }),
  Schema.Struct({
    ...JsonRpcRequestSchema.fields,
    method: Schema.Literal("channels.receive.ended"),
    params: appSocketChannelReceiveEndedPayloadSchema,
  }),
])
export type RuntimeRpcClientRequest = Schema.Schema.Type<
  typeof RuntimeRpcClientRequestSchema
>

/**
 * Socket notification for the canonical runtime event bus.
 *
 * Clients that need kernel-level runtime behavior should consume this stream
 * before reaching for thread-live projections.
 */
export const RuntimeRpcRuntimeEventNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("runtime.event"),
  params: Schema.Struct({
    event: RuntimeEventEnvelopeSchema,
  }),
})

export const RuntimeRpcSpaceViewNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("space.view"),
  params: SpaceViewChangeSchema,
})

export const RuntimeRpcGoAwayNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("goaway"),
  params: Schema.Struct({
    code: GatewayNonEmptyStringSchema,
    message: GatewayNonEmptyStringSchema,
  }),
})

export const RuntimeRpcReadyNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("ready"),
  params: AppSocketReadyParamsSchema,
})

export const RuntimeRpcChannelsOutboundMessageNotificationSchema =
  Schema.Struct({
    ...JsonRpcNotificationSchema.fields,
    method: Schema.Literal("channels.outbound.message"),
    params: AppSocketChannelsOutboundMessageParamsSchema,
  })

export const RuntimeRpcChannelsOutboundTypingNotificationSchema = Schema.Struct(
  {
    ...JsonRpcNotificationSchema.fields,
    method: Schema.Literal("channels.outbound.typing"),
    params: AppSocketChannelsOutboundTypingParamsSchema,
  },
)

export const RuntimeRpcChannelsOutboundDraftNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("channels.outbound.draft"),
  params: AppSocketChannelsOutboundDraftParamsSchema,
})

export const RuntimeRpcInteractionRequestNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("interaction.request"),
  params: AppSocketInteractionRequestParamsSchema,
})

export const RuntimeRpcInteractionResolvedNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("interaction.resolved"),
  params: AppSocketInteractionResolvedParamsSchema,
})

export const RuntimeRpcToolCallNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("tool.call"),
  params: AppSocketToolCallParamsSchema,
})

export const RuntimeRpcTaskViewChangeNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("task.view.change"),
  params: AppSocketTaskViewChangeParamsSchema,
})

export const RuntimeRpcChannelsReceiveStartNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("channels.receive.start"),
  params: AppSocketChannelReceiveStartParamsSchema,
})

export const RuntimeRpcChannelsReceiveStopNotificationSchema = Schema.Struct({
  ...JsonRpcNotificationSchema.fields,
  method: Schema.Literal("channels.receive.stop"),
  params: AppSocketChannelReceiveStopParamsSchema,
})

export const RuntimeRpcServerNotificationSchema = Schema.Union([
  RuntimeRpcRuntimeEventNotificationSchema,
  RuntimeRpcSpaceViewNotificationSchema,
  RuntimeRpcGoAwayNotificationSchema,
  RuntimeRpcReadyNotificationSchema,
  RuntimeRpcChannelsOutboundMessageNotificationSchema,
  RuntimeRpcChannelsOutboundTypingNotificationSchema,
  RuntimeRpcChannelsOutboundDraftNotificationSchema,
  RuntimeRpcInteractionRequestNotificationSchema,
  RuntimeRpcInteractionResolvedNotificationSchema,
  RuntimeRpcToolCallNotificationSchema,
  RuntimeRpcTaskViewChangeNotificationSchema,
  RuntimeRpcChannelsReceiveStartNotificationSchema,
  RuntimeRpcChannelsReceiveStopNotificationSchema,
])
export type RuntimeRpcServerNotification = Schema.Schema.Type<
  typeof RuntimeRpcServerNotificationSchema
>

export const RuntimeRpcClientMessageSchema = RuntimeRpcClientRequestSchema
export type RuntimeRpcClientMessage = RuntimeRpcClientRequest

export const RuntimeRpcServerMessageSchema = Schema.Union([
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
  RuntimeRpcServerNotificationSchema,
])
export type RuntimeRpcServerMessage = Schema.Schema.Type<
  typeof RuntimeRpcServerMessageSchema
>

export type RuntimeRpcMethod = RuntimeRpcClientRequest["method"]
export type RuntimeRpcId = Schema.Schema.Type<typeof JsonRpcIdSchema>
