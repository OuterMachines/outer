import {
  AppChannelOutboundDraftSchema,
  AppChannelOutboundMessageSchema,
  AppChannelOutboundTypingSchema,
  AppSocketConnectionSchema,
} from "@outer/gate/contracts/apps"
import { RuntimeEventEnvelopeSchema } from "@outer/gate/contracts/event-bus"
import {
  RuntimeRpcInteractionsReadParamsSchema,
  RuntimeRpcInteractionsListParamsSchema,
  type RuntimeRpcClientMessage,
  RuntimeRpcClientMessageSchema,
  type RuntimeRpcCommandMethod,
  RuntimeRpcCommandMethodSchema,
  type RuntimeRpcServerMessage,
  RuntimeRpcServerMessageSchema,
} from "@outer/gate/contracts/runtime-rpc"
import { TaskSnapshotSchema } from "@outer/gate/contracts/task-commands"
import { Schema } from "effect"
import { APP_SOCKET_FRAME_UNDECODABLE } from "@outer/gate/contracts/contract-translation"
import {
  appSocketEventSubmitPayloadSchema,
  appSocketEventSubscribePayloadSchema,
  appSocketChannelRegisterPayloadSchema,
  appSocketChannelInboundSubmitPayloadSchema,
  appSocketChannelOutboundAckPayloadSchema,
  appSocketToolDefinitionSchema,
  appSocketToolsRegisterProviderPayloadSchema,
  appSocketToolProviderRegistrationResultSchema,
  appSocketToolResultPayloadSchema,
  appSocketTaskSubscribePayloadSchema,
} from "@outer/gate/contracts/app-socket-rpc"
export type { AppSocketToolProviderRegistrationResult } from "@outer/gate/contracts/app-socket-rpc"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

export const runtimeRpcCommandMethodSchema = RuntimeRpcCommandMethodSchema
export type RuntimeRpcSocketCommandMethod = RuntimeRpcCommandMethod

export const runtimeRpcClientMessageSchema = RuntimeRpcClientMessageSchema
export type RuntimeRpcSocketClientMessage = RuntimeRpcClientMessage

export const runtimeRpcServerMessageSchema = RuntimeRpcServerMessageSchema
export type RuntimeRpcSocketServerMessage = RuntimeRpcServerMessage

const appSocketRequestIdSchema = NonEmptyTrimmedString

export { APP_SOCKET_FRAME_UNDECODABLE }

export {
  appSocketEventSubmitPayloadSchema,
  appSocketEventSubscribePayloadSchema,
  appSocketChannelRegisterPayloadSchema,
  appSocketChannelInboundSubmitPayloadSchema,
  appSocketChannelOutboundAckPayloadSchema,
  appSocketToolDefinitionSchema,
  appSocketToolsRegisterProviderPayloadSchema,
  appSocketToolProviderRegistrationResultSchema,
  appSocketToolResultPayloadSchema,
  appSocketTaskSubscribePayloadSchema,
}

export const appSocketClientMessageSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("ping"),
  }),
  Schema.Struct({
    type: Schema.Literal("events.submit"),
    requestId: appSocketRequestIdSchema,
    payload: appSocketEventSubmitPayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("events.subscribe"),
    requestId: appSocketRequestIdSchema,
    payload: appSocketEventSubscribePayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("channels.register"),
    requestId: appSocketRequestIdSchema,
    payload: appSocketChannelRegisterPayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("channels.inbound.submit"),
    requestId: appSocketRequestIdSchema,
    payload: appSocketChannelInboundSubmitPayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("channels.outbound.subscribe"),
    requestId: appSocketRequestIdSchema,
    payload: Schema.optional(Schema.Struct({})),
  }),
  Schema.Struct({
    type: Schema.Literal("channels.outbound.ack"),
    requestId: appSocketRequestIdSchema,
    payload: appSocketChannelOutboundAckPayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("tools.register_provider"),
    requestId: appSocketRequestIdSchema,
    payload: appSocketToolsRegisterProviderPayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("tool.result"),
    payload: appSocketToolResultPayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("task.subscribe"),
    requestId: appSocketRequestIdSchema,
    payload: appSocketTaskSubscribePayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("task.unsubscribe"),
    requestId: appSocketRequestIdSchema,
    payload: appSocketTaskSubscribePayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("interactions.read"),
    requestId: appSocketRequestIdSchema,
    payload: RuntimeRpcInteractionsReadParamsSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("interactions.list"),
    requestId: appSocketRequestIdSchema,
    payload: RuntimeRpcInteractionsListParamsSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("interactions.reply"),
    requestId: appSocketRequestIdSchema,
    payload: Schema.Unknown,
  }),
])

export type AppSocketEventSubmitPayload = Schema.Schema.Type<
  typeof appSocketEventSubmitPayloadSchema
>

export type AppSocketChannelRegisterPayload = Schema.Schema.Type<
  typeof appSocketChannelRegisterPayloadSchema
>

export type AppSocketChannelInboundSubmitPayload = Schema.Schema.Type<
  typeof appSocketChannelInboundSubmitPayloadSchema
>

export type AppSocketToolsRegisterProviderPayload = Schema.Schema.Type<
  typeof appSocketToolsRegisterProviderPayloadSchema
>

export type AppSocketToolResultPayload = Schema.Schema.Type<
  typeof appSocketToolResultPayloadSchema
>

export type AppSocketTaskSubscribePayload = Schema.Schema.Type<
  typeof appSocketTaskSubscribePayloadSchema
>

export type AppClientFrame = Schema.Schema.Type<
  typeof appSocketClientMessageSchema
>

const AppSocketTaskScopeSchema = Schema.Struct({
  taskId: NonEmptyTrimmedString,
  attemptId: Schema.optional(NonEmptyTrimmedString),
})

export const appSocketRootViewFrameSchema = Schema.Struct({
  type: Schema.Literal("task.view"),
  taskTree: TaskSnapshotSchema,
})

export const appSocketTaskAttemptProgressFrameSchema = Schema.Struct({
  type: Schema.Literal("task.invocation.progress"),
  event: RuntimeEventEnvelopeSchema,
})

export const appSocketTaskEvidenceAnnouncementFrameSchema = Schema.Struct({
  type: Schema.Literal("task.evidence.announced"),
  evidence: UnknownRecord,
})

export const appSocketTaskPermissionFrameSchema = Schema.Struct({
  type: Schema.Literal("task.permission.request"),
  request: Schema.Unknown,
  scope: AppSocketTaskScopeSchema,
})

export const appSocketInteractionRequestFrameSchema = Schema.Struct({
  type: Schema.Literal("interaction.request"),
  request: Schema.Unknown,
  scope: Schema.optional(AppSocketTaskScopeSchema),
})

export const appSocketInteractionResolvedFrameSchema = Schema.Struct({
  type: Schema.Literal("interaction.resolved"),
  requestId: NonEmptyTrimmedString,
  kind: NonEmptyTrimmedString,
  reply: UnknownRecord,
  chatJid: NonEmptyTrimmedString,
  runId: Schema.optional(NonEmptyTrimmedString),
  threadId: Schema.optional(NonEmptyTrimmedString),
  sessionId: Schema.optional(Schema.Never),
  scope: Schema.optional(AppSocketTaskScopeSchema),
})

type AppSocketPrimaryActivityFrame =
  | Schema.Schema.Type<typeof appSocketRootViewFrameSchema>
  | Schema.Schema.Type<typeof appSocketTaskAttemptProgressFrameSchema>
  | Schema.Schema.Type<typeof appSocketTaskEvidenceAnnouncementFrameSchema>
  | Schema.Schema.Type<typeof appSocketTaskPermissionFrameSchema>
  | Schema.Schema.Type<typeof appSocketInteractionRequestFrameSchema>
  | Schema.Schema.Type<typeof appSocketInteractionResolvedFrameSchema>
type AppSocketPrimaryActivityFrameEncoded =
  | Schema.Codec.Encoded<typeof appSocketRootViewFrameSchema>
  | Schema.Codec.Encoded<typeof appSocketTaskAttemptProgressFrameSchema>
  | Schema.Codec.Encoded<typeof appSocketTaskEvidenceAnnouncementFrameSchema>
  | Schema.Codec.Encoded<typeof appSocketTaskPermissionFrameSchema>
  | Schema.Codec.Encoded<typeof appSocketInteractionRequestFrameSchema>
  | Schema.Codec.Encoded<typeof appSocketInteractionResolvedFrameSchema>

export const appSocketPrimaryActivityFrameSchema: Schema.Codec<
  AppSocketPrimaryActivityFrame,
  AppSocketPrimaryActivityFrameEncoded
> = Schema.Union([
  appSocketRootViewFrameSchema,
  appSocketTaskAttemptProgressFrameSchema,
  appSocketTaskEvidenceAnnouncementFrameSchema,
  appSocketTaskPermissionFrameSchema,
  appSocketInteractionRequestFrameSchema,
  appSocketInteractionResolvedFrameSchema,
])

export const appSocketTraceOnlyFrameSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("trace.session_live.snapshot"),
    trace: UnknownRecord,
  }),
  Schema.Struct({
    type: Schema.Literal("trace.session_live.event"),
    trace: UnknownRecord,
  }),
  Schema.Struct({
    type: Schema.Literal("trace.session_live.state"),
    trace: UnknownRecord,
  }),
])

const appSocketBaseServerFrameSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("ready"),
    connection: AppSocketConnectionSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("response"),
    requestId: NonEmptyTrimmedString,
    ok: Schema.Literal(true),
    data: Schema.Unknown,
  }),
  Schema.Struct({
    type: Schema.Literal("response"),
    requestId: Schema.optional(NonEmptyTrimmedString),
    ok: Schema.Literal(false),
    error: NonEmptyTrimmedString,
    code: Schema.Literal(APP_SOCKET_FRAME_UNDECODABLE),
    frame: Schema.NullOr(NonEmptyTrimmedString),
  }),
  Schema.Struct({
    type: Schema.Literal("response"),
    requestId: NonEmptyTrimmedString,
    ok: Schema.Literal(false),
    error: NonEmptyTrimmedString,
  }),
  Schema.Struct({
    type: Schema.Literal("event"),
    event: RuntimeEventEnvelopeSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("channels.outbound.message"),
    message: AppChannelOutboundMessageSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("channels.outbound.typing"),
    typing: AppChannelOutboundTypingSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("channels.outbound.draft"),
    draft: AppChannelOutboundDraftSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("tool.call"),
    callId: NonEmptyTrimmedString,
    providerId: NonEmptyTrimmedString,
    toolName: NonEmptyTrimmedString,
    arguments: UnknownRecord,
    runId: Schema.optional(NonEmptyTrimmedString),
    threadId: Schema.optional(NonEmptyTrimmedString),
    sessionId: Schema.optional(Schema.Never),
    chatJid: Schema.optional(NonEmptyTrimmedString),
    spaceSlug: Schema.optional(NonEmptyTrimmedString),
  }),
  Schema.Struct({
    type: Schema.Literal("pong"),
  }),
  Schema.Struct({
    type: Schema.Literal("goaway"),
    reason: NonEmptyTrimmedString,
  }),
])

type AppSocketServerFrameWire =
  | Schema.Schema.Type<typeof appSocketBaseServerFrameSchema>
  | AppSocketPrimaryActivityFrame
  | Schema.Schema.Type<typeof appSocketTraceOnlyFrameSchema>
type AppSocketServerFrameEncoded =
  | Schema.Codec.Encoded<typeof appSocketBaseServerFrameSchema>
  | AppSocketPrimaryActivityFrameEncoded
  | Schema.Codec.Encoded<typeof appSocketTraceOnlyFrameSchema>
export const appSocketServerFrameSchema: Schema.Codec<
  AppSocketServerFrameWire,
  AppSocketServerFrameEncoded
> = Schema.Union([
  appSocketBaseServerFrameSchema,
  appSocketPrimaryActivityFrameSchema,
  appSocketTraceOnlyFrameSchema,
])

export type AppServerFrame = Schema.Schema.Type<
  typeof appSocketServerFrameSchema
>
