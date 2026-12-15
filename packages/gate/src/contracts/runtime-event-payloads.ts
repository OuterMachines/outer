import { Schema } from "effect"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import {
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { RuntimeEvidenceBackedEventPropertiesSchema } from "@outer/gate/contracts/event-bus"
import { McpServerCapabilitiesSchema } from "@outer/gate/contracts/mcp"
import { NetworkOptionsChangedEventSchema } from "@outer/gate/contracts/network-option"
import { ProductPluginDownloadSchema } from "@outer/gate/contracts/product-plugin-lifecycle"
import { UserRuntimeStateSnapshotSchema } from "@outer/gate/contracts/runtime"
import {
  RUNTIME_EVENT_ACCESS_TOKEN_REVOKED,
  RUNTIME_EVENT_COMPUTER_SETUP_CHANGED,
  RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED,
  RUNTIME_EVENT_RECORDS_CHANGED,
  RECORDS_CHANGED_MOST_SUBJECTS,
  RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED,
  RUNTIME_EVENT_SPACE_CHANGED,
  RUNTIME_EVENT_SPACE_STARTUP,
  RUNTIME_EVENT_TASK_ATTEMPT_PHASE,
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
  RUNTIME_EVENT_TASK_REPLY_TYPING,
  SpaceStartupChangedSchema,
  TaskAttemptPhaseChangedSchema,
  TaskReplyTypingSchema,
} from "@outer/gate/contracts/runtime-rpc"
import {
  FolderLiveDiffFrameSchema,
  FolderSettledDiffFrameSchema,
} from "@outer/gate/contracts/space-folders"
import { GatewayAuthPrincipalSchema } from "@outer/gate/contracts/users-auth"

const Text = Schema.String
const Count = Schema.Number

export const TASK_BUDGET_EXHAUSTED_EVENT_TYPE = "task.budget_exhausted"
export const TASK_BUDGET_THRESHOLD_EVENT_TYPE = "task.budget_threshold"
export const TASK_BUDGET_EXHAUSTED_EVENT_SCHEMA_VERSION =
  "task.budget_exhausted.v1"
export const TASK_BUDGET_THRESHOLD_EVENT_SCHEMA_VERSION =
  "task.budget_threshold.v1"
export const WEBHOOK_PROBE_NEEDS_ATTENTION_EVENT_TYPE =
  "runtime.webhook_probe.needs_attention"
export const WEBHOOK_PROBE_NEEDS_ATTENTION_SCHEMA_VERSION =
  "webhook_probe.needs_attention.v1"
export const CHANNEL_INTERACTION_REQUEST_EVENT =
  "runtime.app_channel.interaction_request"

const BudgetNotificationNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const BudgetExhaustedNotificationSourceSchema = Schema.Literals([
  "task_resource_meter",
  "user_budget_ledger",
])

export const BudgetExhaustedRuntimeEventPropertiesSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_BUDGET_EXHAUSTED_EVENT_SCHEMA_VERSION),
  notificationKind: Schema.Literal("needs_attention"),
  notificationType: Schema.Literal("budget_exhausted"),
  personId: GatewayNonEmptyStringSchema,
  taskId: GatewayNonEmptyStringSchema,
  meter: GatewayNonEmptyStringSchema,
  limit: BudgetNotificationNonNegativeIntegerSchema,
  used: BudgetNotificationNonNegativeIntegerSchema,
  localDay: GatewayNonEmptyStringSchema,
  notificationSource: BudgetExhaustedNotificationSourceSchema,
  evidenceRef: Schema.optional(TaskEvidenceRefSchema),
  currency: Schema.optional(Schema.Literal("USD")),
  usdMicrosAttempted: Schema.optional(
    BudgetNotificationNonNegativeIntegerSchema,
  ),
  usdMicrosLimit: Schema.optional(BudgetNotificationNonNegativeIntegerSchema),
  usdMicrosUsed: Schema.optional(BudgetNotificationNonNegativeIntegerSchema),
})

export const BudgetThresholdRuntimeEventPropertiesSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_BUDGET_THRESHOLD_EVENT_SCHEMA_VERSION),
  notificationKind: Schema.Literal("needs_attention"),
  notificationType: Schema.Literal("user_budget_threshold"),
  personId: GatewayNonEmptyStringSchema,
  taskId: GatewayNonEmptyStringSchema,
  meter: GatewayNonEmptyStringSchema,
  limit: BudgetNotificationNonNegativeIntegerSchema,
  used: BudgetNotificationNonNegativeIntegerSchema,
  localDay: GatewayNonEmptyStringSchema,
  notificationSource: Schema.Literal("user_budget_ledger"),
})

export const RuntimeRefreshQueueRecordSchema = Schema.Struct({
  id: Text,
  personId: Text,
  reason: Text,
  createdAt: Text,
  updatedAt: Text,
})

export const ManagedAppRuntimeStatusValueSchema = Schema.Literals([
  "scheduled",
  "starting",
  "running",
  "skipped",
  "failed",
  "exited",
  "stopped",
])

export const ManagedAppRuntimeStatusSchema = Schema.Struct({
  key: Text,
  personId: Text,
  pluginId: Text,
  pluginKey: Schema.optional(Text),
  appId: Text,
  status: ManagedAppRuntimeStatusValueSchema,
  updatedAt: Count,
  artifactFingerprint: Schema.optional(Text),
  sourceConfigurationFingerprint: Schema.optional(Text),
  generation: Schema.optional(Count),
  pid: Schema.optional(Count),
  exitCode: Schema.optional(Count),
  errorCode: Schema.optional(Text),
  errorMessage: Schema.optional(Text),
  waitingFor: Schema.optional(Schema.Array(Text)),
})

export const ChannelOutboundAttachmentSchema = Schema.Struct({
  path: Text,
  mimeType: Schema.optional(Text),
  fileName: Schema.optional(Text),
})

const ComputerNoticeSchema = Schema.Struct({
  schemaVersion: Schema.Literals([
    "fleet.computer_added.v1",
    "fleet.computer_removed.v1",
  ]),
  notificationKind: Schema.Literal("needs_attention"),
  notificationType: Schema.Literals(["computer_added", "computer_removed"]),
  personId: Text,
  pairId: Text,
  computerId: Text,
  displayName: Text,
  removePath: Text,
})

const InteractionAskedSchema = Schema.Union([
  Schema.Struct({
    requestId: Text,
    kind: Schema.Literal("permission"),
    taskId: Text,
    attemptId: Text,
    permission: Text,
    patterns: Schema.Array(Text),
  }),
  Schema.Struct({
    requestId: Text,
    kind: Text,
    taskId: Schema.optional(Text),
    attemptId: Schema.optional(Text),
    status: Text,
  }),
  Schema.Struct({ requestId: Text, kind: Schema.Literal("elicitation") }),
  Schema.Struct({ creatorPersonId: Text, status: Text }),
])

const InteractionRepliedSchema = Schema.Union([
  Schema.Struct({
    requestId: Text,
    kind: Text,
    rootId: Text,
    taskId: Text,
    attemptId: Schema.optional(Text),
    answerRef: TaskEvidenceRefSchema,
    wakeEvidenceRef: TaskEvidenceRefSchema,
    status: Text,
  }),
  Schema.Struct({ requestId: Text, kind: Schema.Literal("elicitation") }),
  Schema.Struct({ creatorPersonId: Text, status: Text }),
])

const McpElicitationSchema = Schema.Struct({
  requestId: Text,
  serverId: Text,
  serverName: Schema.optional(Text),
  decision: Schema.optional(Schema.Literals(["submit", "decline", "cancel"])),
})

const AppEventReceivedSchema = Schema.Union([
  Schema.Struct({
    spaceSlug: Schema.optional(Text),
    eventId: Text,
    ingressEventId: Text,
    type: Text,
    status: Schema.Literals(["delivery_deferred", "committed"]),
    deduplicated: Schema.Boolean,
  }),
  Schema.Struct({
    endpointId: Text,
    ingressEventId: Text,
    eventType: Text,
    status: Schema.Literals(["delivery_deferred", "committed"]),
  }),
])

export const RecordsChangedSchema = Schema.Struct({
  scope: Schema.Literals(["person", "space"]),
  spaceId: Schema.optional(Text),
  subjects: Schema.Array(Text).check(
    Schema.isMaxLength(RECORDS_CHANGED_MOST_SUBJECTS),
  ),
  more: Schema.Boolean,
}).annotate({
  description:
    "Records this computer admitted, written here or taken from another of the person's computers, or other state the app shows, changed: the person's own (scope person), or a Space's (scope space, with its spaceId). subjects names what changed, up to 32; more says there were others. Subjects that are not a record: computers (a computer heard again or gone quiet, a pairing, an address exchange), hosted-setup (a hosted computer's setup moved), device-pairings (a pairing code was made, used, spent or expired), sign-ins (a sign-in moved to its next step or ended), account-folders (a new Folder's preparation moved), vm-setup (a Space's VM setup status changed, scope space), and spaces (a record in one of the person's Spaces changed).",
})

export const RUNTIME_EVENT_PAYLOAD_SCHEMAS = {
  "fleet.computer_added": ComputerNoticeSchema,
  "fleet.computer_removed": ComputerNoticeSchema,
  [RUNTIME_EVENT_TASK_ATTEMPT_PHASE]: TaskAttemptPhaseChangedSchema,
  [RUNTIME_EVENT_TASK_CHANGED]: Schema.Struct({ taskId: Text }),
  [RUNTIME_EVENT_TASK_REPLY_TYPING]: TaskReplyTypingSchema,
  [RUNTIME_EVENT_TASK_CONVERSATION_ENTRY]:
    RuntimeEvidenceBackedEventPropertiesSchema,
  [RUNTIME_EVENT_SPACE_CHANGED]: Schema.Struct({
    spaceId: Schema.optional(Text),
    documents: Schema.optional(Schema.Literal(true)),
    places: Schema.optional(Schema.Literal(true)),
    pluginViews: Schema.optional(Schema.Literal(true)),
  }),
  [RUNTIME_EVENT_SPACE_STARTUP]: SpaceStartupChangedSchema,
  [RUNTIME_EVENT_ACCESS_TOKEN_REVOKED]: Schema.Struct({ tokenId: Text }),
  [RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED]: Schema.Struct({
    pluginId: Text,
    space: Schema.NullOr(Text),
    download: Schema.NullOr(ProductPluginDownloadSchema),
  }),
  [RUNTIME_EVENT_COMPUTER_SETUP_CHANGED]: Schema.Struct({}),
  [RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED]: NetworkOptionsChangedEventSchema,
  [RUNTIME_EVENT_RECORDS_CHANGED]: RecordsChangedSchema,
  "runtime.user_runtime.refresh_queued": RuntimeRefreshQueueRecordSchema,
  "runtime.user_runtime.refresh_queue_drained": Schema.Struct({
    drained: Count,
    reasons: Schema.Array(Text),
  }),
  "runtime.user_runtime.started": UserRuntimeStateSnapshotSchema,
  "runtime.user_runtime.ready": UserRuntimeStateSnapshotSchema,
  "runtime.user_runtime.refreshed": UserRuntimeStateSnapshotSchema,
  "runtime.user_runtime.restarted": UserRuntimeStateSnapshotSchema,
  "runtime.user_runtime.stopped": UserRuntimeStateSnapshotSchema,
  "runtime.user_runtime.failed": UserRuntimeStateSnapshotSchema,
  "runtime.user_runtime.socket_connected": UserRuntimeStateSnapshotSchema,
  "runtime.user_runtime.socket_disconnected": UserRuntimeStateSnapshotSchema,
  "runtime.configuration.updated": Schema.Struct({
    areas: Schema.Array(Text),
    scope: Schema.Literals(["space", "user"]),
    reason: Schema.optional(Text),
    spaceSlug: Schema.optional(Text),
  }),
  "runtime.interaction.asked": InteractionAskedSchema,
  "runtime.interaction.replied": InteractionRepliedSchema,
  "runtime.interaction.delivery_failed": Schema.Struct({
    requestId: Text,
    kind: Schema.Literal("permission"),
    reason: Text,
  }),
  "runtime.mcp_elicitation.asked": McpElicitationSchema,
  "runtime.mcp_elicitation.replied": McpElicitationSchema,
  "runtime.mcp_status.upserted": Schema.Struct({
    scope: Schema.Literals(["user", "space"]),
    serverId: Text,
    runtimeState: Schema.Literals(["connecting", "ready", "error", "closed"]),
    capabilities: McpServerCapabilitiesSchema,
    spaceSlug: Schema.optional(Text),
    runtimeError: Schema.optional(Text),
    authUrl: Schema.optional(Text),
  }),
  "runtime.managed_app.status": ManagedAppRuntimeStatusSchema,
  "runtime.plugin_runtime.started": Schema.Struct({
    pluginId: Text,
    started: Count,
  }),
  "runtime.plugin_runtime.start_failed": Schema.Struct({
    pluginId: Text,
    error: Text,
  }),
  "runtime.plugin_runtime.stopped": Schema.Struct({
    stopped: Count,
    managedApps: Schema.Array(Schema.Struct({ pluginId: Text, appId: Text })),
  }),
  "runtime.app_channel.outbound_message": Schema.Struct({
    outboundId: Text,
    connectionId: Text,
    appId: Schema.optional(Text),
    channelId: Text,
    chatJid: Text,
    text: Schema.optional(Text),
    replyToMessageId: Schema.optional(Text),
    attachment: Schema.optional(ChannelOutboundAttachmentSchema),
    metadata: Schema.optional(GatewayRecordSchema),
  }),
  "runtime.app_channel.outbound_typing": Schema.Struct({
    outboundId: Text,
    connectionId: Text,
    channelId: Text,
    chatJid: Text,
    isTyping: Schema.Boolean,
    metadata: Schema.optional(GatewayRecordSchema),
  }),
  [CHANNEL_INTERACTION_REQUEST_EVENT]: Schema.Struct({
    connectionId: Text,
    channelId: Text,
    chatJid: Text,
    request: GatewayRecordSchema,
  }),
  "runtime.app_event.received": AppEventReceivedSchema,
  [WEBHOOK_PROBE_NEEDS_ATTENTION_EVENT_TYPE]: Schema.Struct({
    schemaVersion: Schema.Literal(WEBHOOK_PROBE_NEEDS_ATTENTION_SCHEMA_VERSION),
    notificationKind: Schema.Literal("needs_attention"),
    notificationType: Schema.Literal("webhook_probe_streak"),
    notificationSource: Schema.Literal("gateway_webhook_ingress"),
    endpointId: Text,
    endpointName: Text,
    providerKind: Text,
    reason: Text,
    failureCount: Count,
    totalFailureCount: Count,
    alertId: Schema.NullOr(Text),
    receiptId: Text,
    sourceAddresses: Schema.Array(Text),
  }),
  [TASK_BUDGET_EXHAUSTED_EVENT_TYPE]:
    BudgetExhaustedRuntimeEventPropertiesSchema,
  [TASK_BUDGET_THRESHOLD_EVENT_TYPE]:
    BudgetThresholdRuntimeEventPropertiesSchema,
  "task.submission.admitted": Schema.Struct({
    schemaVersion: Text,
    outboxId: Text,
    commandKey: Text,
    rootId: Text,
    taskId: Text,
    originEvidenceRef: TaskEvidenceRefSchema,
  }),
  "folder.diff.live": Schema.Struct({ frame: FolderLiveDiffFrameSchema }),
  "folder.diff.settled": Schema.Struct({
    frame: FolderSettledDiffFrameSchema,
  }),
  "server.connected": Schema.Struct({
    runtimeInstanceId: Schema.NullOr(Text),
    socketConnectionId: Text,
    socketClientKind: Schema.NullOr(Text),
    authPersonId: Text,
    authPrincipal: GatewayAuthPrincipalSchema,
    transportMode: Schema.Literals(["direct", "network"]),
  }),
} as const satisfies Readonly<Record<string, Schema.Top>>

export type RuntimeEventType = keyof typeof RUNTIME_EVENT_PAYLOAD_SCHEMAS

export type RuntimeEventPayload<Type extends RuntimeEventType> =
  Schema.Codec.Encoded<(typeof RUNTIME_EVENT_PAYLOAD_SCHEMAS)[Type]>

const runtimeEventPayloadSchemas = new Map<string, Schema.Top>(
  Object.entries(RUNTIME_EVENT_PAYLOAD_SCHEMAS),
)

export function runtimeEventPayloadSchema(
  type: string,
): Schema.Top | undefined {
  return runtimeEventPayloadSchemas.get(type)
}
