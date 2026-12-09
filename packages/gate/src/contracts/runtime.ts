import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Context as EffectContext, Schema } from "effect"
import type { GatewayServiceEffect } from "./common.js"
import { GatewayNonEmptyStringSchema } from "./common.js"

export const RuntimeCommandInputSchema = Schema.Struct({
  action: GatewayNonEmptyStringSchema,
  payload: Schema.optional(Schema.Unknown),
})

export const UserRuntimeLifecycleStateSchema = Schema.Literals([
  "starting",
  "ready",
  "refreshing",
  "stopped",
  "error",
])
const RuntimeNullableRuntimeInstanceIdSchema = Schema.NullOr(Schema.String)
const RuntimeOptionalNullableSocketConnectionIdSchema = Schema.optional(
  Schema.NullOr(Schema.String),
)
const RuntimePersonIdSchema = GatewayNonEmptyStringSchema

export const UserRuntimeStateSnapshotSchema = Schema.Struct({
  personId: RuntimePersonIdSchema,
  runtimeInstanceId: RuntimeNullableRuntimeInstanceIdSchema,
  ready: Schema.Boolean,
  lifecycleState: UserRuntimeLifecycleStateSchema,
  heartbeatAt: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  stoppedAt: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.String,
  refreshReason: Schema.NullOr(Schema.String),
  stopReason: Schema.optional(Schema.NullOr(Schema.String)),
  socketConnectionId: RuntimeOptionalNullableSocketConnectionIdSchema,
  socketClientKind: Schema.optional(Schema.NullOr(Schema.String)),
  socketConnectedAt: Schema.optional(Schema.NullOr(Schema.String)),
  socketDisconnectedAt: Schema.optional(Schema.NullOr(Schema.String)),
  restartCount: Schema.optional(Schema.Number),
  restartAfterAt: Schema.optional(Schema.NullOr(Schema.String)),
  lastError: Schema.NullOr(Schema.String),
})

export const RuntimeStatusResultSchema = Schema.Struct({
  personId: RuntimePersonIdSchema,
  runtimeInstanceId: RuntimeNullableRuntimeInstanceIdSchema,
  ready: Schema.Boolean,
  lifecycleState: UserRuntimeLifecycleStateSchema,
  heartbeatAt: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  stoppedAt: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.NullOr(Schema.String),
  refreshReason: Schema.NullOr(Schema.String),
  stopReason: Schema.optional(Schema.NullOr(Schema.String)),
  socketConnectionId: RuntimeOptionalNullableSocketConnectionIdSchema,
  socketClientKind: Schema.optional(Schema.NullOr(Schema.String)),
  socketConnectedAt: Schema.optional(Schema.NullOr(Schema.String)),
  socketDisconnectedAt: Schema.optional(Schema.NullOr(Schema.String)),
  restartCount: Schema.optional(Schema.Number),
  restartAfterAt: Schema.optional(Schema.NullOr(Schema.String)),
  lastError: Schema.NullOr(Schema.String),
})
export type RuntimeCommandServiceApi = {
  readonly execute: (input: {
    action: string
    payload: GatewayUnknownValue
  }) => GatewayServiceEffect<GatewayUnknownValue>
  readonly status: () => GatewayServiceEffect<RuntimeStatusResult>
}

export type UserRuntimeLifecycleState = Schema.Schema.Type<
  typeof UserRuntimeLifecycleStateSchema
>

export type UserRuntimeStateSnapshot = Schema.Schema.Type<
  typeof UserRuntimeStateSnapshotSchema
>

export type RuntimeStatusResult = Schema.Schema.Type<
  typeof RuntimeStatusResultSchema
>

export type UserRuntimeServiceApi = {
  readonly list: () => GatewayServiceEffect<{
    readonly runtimes: ReadonlyArray<UserRuntimeStateSnapshot>
  }>
  readonly get: (
    personId: string,
  ) => GatewayServiceEffect<UserRuntimeStateSnapshot | null>
  readonly start: (input: {
    readonly personId: string
    readonly reason?: string
    readonly reuseExistingInstanceId?: boolean
  }) => GatewayServiceEffect<UserRuntimeStateSnapshot>
  readonly stop: (input: {
    readonly personId: string
    readonly reason?: string
  }) => GatewayServiceEffect<UserRuntimeStateSnapshot | null>
  readonly refresh: (input: {
    readonly personId: string
    readonly reason: string
  }) => GatewayServiceEffect<UserRuntimeStateSnapshot | null>
  readonly reportReady: (input: {
    readonly personId: string
    readonly runtimeInstanceId: string
    readonly socketConnectionId?: string
    readonly socketClientKind?: string | null
  }) => GatewayServiceEffect<{ readonly accepted: boolean }>
  readonly reportSocketDisconnected: (input: {
    readonly personId: string
    readonly runtimeInstanceId: string
    readonly socketConnectionId: string
  }) => GatewayServiceEffect<{ readonly accepted: boolean }>
  readonly heartbeat: (input: {
    readonly personId: string
    readonly runtimeInstanceId?: string
    readonly socketConnectionId?: string
  }) => GatewayServiceEffect<UserRuntimeStateSnapshot | null>
  readonly warm: (input: {
    readonly personId: string
    readonly reason?: string
  }) => GatewayServiceEffect<UserRuntimeStateSnapshot | null>
}

export class RuntimeCommandService extends EffectContext.Service<
  RuntimeCommandService,
  RuntimeCommandServiceApi
>()("@outer/gate/RuntimeCommandService") {}

export class UserRuntimeService extends EffectContext.Service<
  UserRuntimeService,
  UserRuntimeServiceApi
>()("@outer/gate/UserRuntimeService") {}

export const GatewayRuntimeStatusResultSchema = Schema.Struct({
  runtime: RuntimeStatusResultSchema,
})

export const RuntimeLeaseTransportModeSchema = Schema.Literals([
  "direct",
  "network",
])
export type RuntimeLeaseTransportMode = Schema.Schema.Type<
  typeof RuntimeLeaseTransportModeSchema
>
export const DEFAULT_RUNTIME_LEASE_TRANSPORT_MODE: RuntimeLeaseTransportMode =
  "direct"

export const RuntimeLeaseComputerAuthRequirementSchema = Schema.Struct({
  kind: Schema.Literal("computer_principal"),
  principal: Schema.Literal("computer_token"),
  bearerHeader: Schema.Literal("authorization"),
  webSocketSubprotocolPrefix: Schema.Literal("outer.bearer.v1."),
})
export type RuntimeLeaseComputerAuthRequirement = Schema.Schema.Type<
  typeof RuntimeLeaseComputerAuthRequirementSchema
>

const RuntimeLeaseCapabilitiesSchema = Schema.Struct({
  commandSocket: Schema.Literal(true),
  uploads: Schema.optional(Schema.Boolean),
})

const RuntimeLeaseResponseBaseSchema = Schema.Struct({
  leaseId: Schema.String,
  authPersonId: Schema.String,
  runtimeInstanceId: Schema.NullOr(Schema.String),
  socketUrl: Schema.String,
  token: Schema.String,
  expiresAt: Schema.String,
  capabilities: RuntimeLeaseCapabilitiesSchema,
  maxFrameBytes: Schema.Number,
})

export const RuntimeLeaseResponseSchema = Schema.Union([
  Schema.Struct({
    ...RuntimeLeaseResponseBaseSchema.fields,
    transportMode: Schema.Literal("direct"),
  }),
  Schema.Struct({
    ...RuntimeLeaseResponseBaseSchema.fields,
    transportMode: Schema.Literal("network"),
    computerAuth: RuntimeLeaseComputerAuthRequirementSchema,
  }),
])
export type RuntimeLeaseResponse = Schema.Schema.Type<
  typeof RuntimeLeaseResponseSchema
>

export const RuntimeLeaseRequestSchema = Schema.Struct({
  clientKind: Schema.String,
  transportMode: Schema.optional(
    Schema.NullOr(RuntimeLeaseTransportModeSchema),
  ),
  shellMode: Schema.optional(
    Schema.NullOr(Schema.Literals(["desktop", "web-attached", "web-detached"])),
  ),
  profileKind: Schema.optional(
    Schema.NullOr(Schema.Literals(["local", "remote"])),
  ),
  origin: Schema.optional(Schema.NullOr(Schema.String)),
  threadId: Schema.optional(Schema.NullOr(Schema.String)),
  sessionId: Schema.optionalKey(Schema.Never),
  spaceSlug: Schema.optional(Schema.NullOr(Schema.String)),
  scopes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
})

export const RuntimeReadyResultSchema = Schema.Struct({
  accepted: Schema.Boolean,
  socket: Schema.Struct({
    host: Schema.String,
    port: Schema.Number,
    path: Schema.String,
    maxFrameBytes: Schema.Number,
  }),
})

export type RuntimeLeaseRequest = Schema.Schema.Type<
  typeof RuntimeLeaseRequestSchema
>
export type RuntimeLeaseResponsePayload = Schema.Schema.Type<
  typeof RuntimeLeaseResponseSchema
>

export function runtimeLeaseTransportMode(
  input: RuntimeLeaseRequest,
): RuntimeLeaseTransportMode {
  return input.transportMode ?? DEFAULT_RUNTIME_LEASE_TRANSPORT_MODE
}
