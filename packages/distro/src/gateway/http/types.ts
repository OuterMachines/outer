import type { GatewayRecord } from "@outer/gate/contracts/common"
import {
  ComputerIdentitySchema,
  GatewayAuthContextSchema,
  ComputerKeySchema,
  ComputerPairRequestStatusSchema,
  ComputerPeerSchema,
  PairedComputerApprovalSchema,
} from "@outer/gate"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { SignedComputerAddressesSchema } from "@outer/gate/contracts/computer-addresses"
import { GatewayPointerDocument } from "@outer/gate/host"
import { PlaceHandlesSchema } from "@outer/gate/contracts/place-server"
import {
  PlaceFeatureSchema,
  PlaceTargetSchema,
} from "@outer/gate/contracts/place"
import {
  ManagedMcpServerToolSchema,
  ManagedMcpServerToolsFromSchema,
} from "@outer/gate/contracts/mcp"
import { type Effect, Schema } from "effect"

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const StringRecordSchema = Schema.Record(Schema.String, Schema.String)
const NullableString = Schema.NullOr(Schema.String)
const NullableTenantId = Schema.NullOr(Schema.Trim.check(Schema.isMinLength(1)))
type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export const GatewayHttpServerOptionsSchema = Schema.Struct({
  host: Schema.optional(Schema.String),
  port: Schema.optional(Schema.Number),
  corsOrigins: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  ),
  allowedHosts: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  ),
  allowedOrigins: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  ),
  webShellMode: Schema.optional(Schema.Literals(["attached", "detached"])),
  substrate: Schema.optional(
    Schema.Struct({
      epoch: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(1),
      ),
    }),
  ),
})

export type GatewayHttpServerOptions = Schema.Schema.Type<
  typeof GatewayHttpServerOptionsSchema
> & {
  readonly addresses?: () => ReadonlyArray<{ readonly origin: string }>
  readonly shutdown?: {
    readonly request: (reason: string) => void
  }
}

export const RuntimeUserSpaceProvenanceSchema = Schema.Struct({
  bundleKey: Schema.String,
  payloadId: Schema.String,
  fingerprint: Schema.String,
  instantiatedAt: Schema.String,
})

export const RuntimeUserSpaceRecordSchema = Schema.Struct({
  id: Schema.String,
  ownerPrincipal: OwnerPrincipalRefSchema,
  slug: Schema.String,
  displayName: Schema.String,
  description: NullableString,
  workspaceMode: Schema.String,
  workingDirectory: NullableString,
  provenance: Schema.NullOr(RuntimeUserSpaceProvenanceSchema),
  ownerAppConnectionId: Schema.optional(NullableString),
  ownerAppId: Schema.optional(NullableString),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})

export type RuntimeUserSpaceRecord = Schema.Schema.Type<
  typeof RuntimeUserSpaceRecordSchema
>

export const GatewayUserRecordSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["admin", "member"]),
  status: Schema.Literals(["active", "paused"]),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})

export type GatewayUserRecord = Schema.Schema.Type<
  typeof GatewayUserRecordSchema
>

export const GatewayPlaceMcpServerSchema = Schema.Struct({
  packageRootHostPath: Schema.String,
  targets: Schema.Array(
    Schema.Struct({
      target: PlaceTargetSchema,
      entryHostPath: Schema.String,
    }),
  ),
  args: Schema.Array(Schema.String),
  environment: StringRecordSchema,
  tools: Schema.optional(Schema.Array(ManagedMcpServerToolSchema)),
  needs: Schema.optional(Schema.Array(PlaceFeatureSchema)),
  serves: Schema.optional(Schema.Literal("task")),
  describes: Schema.optional(Schema.Array(Schema.String)),
  wake: Schema.optional(Schema.String),
  handles: Schema.optional(PlaceHandlesSchema),
  screenLook: Schema.optional(Schema.Literal(true)),
  runsIn: Schema.optional(Schema.Literal("space-vms")),
  gateway: Schema.optional(Schema.Literal(true)),
  toolsFrom: Schema.optional(ManagedMcpServerToolsFromSchema),
  runtimePacks: Schema.optional(
    Schema.Array(
      Schema.Struct({ packId: Schema.String, entrypoint: Schema.String }),
    ),
  ),
  sourceVersion: Schema.optional(Schema.String),
})
export type GatewayPlaceMcpServer = Schema.Schema.Type<
  typeof GatewayPlaceMcpServerSchema
>

export const GatewayMcpServerRecordSchema = Schema.Struct({
  id: Schema.String,
  personId: Schema.String,
  serverId: Schema.String,
  displayName: Schema.String,
  source: Schema.optional(Schema.Literals(["user", "plugin", "managed"])),
  ownerPluginId: Schema.optional(Schema.String),
  ownerPluginName: Schema.optional(Schema.String),
  ownerServiceId: Schema.optional(Schema.String),
  ownerServiceName: Schema.optional(Schema.String),
  settingsTarget: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  transportKind: Schema.Literals(["process", "streamable_http", "in_gateway"]),
  url: Schema.optional(NullableString),
  command: NullableString,
  args: Schema.Array(Schema.String),
  env: StringRecordSchema,
  secretHeaders: Schema.optional(
    Schema.Array(
      Schema.Struct({
        header: Schema.String,
        secret: Schema.String,
        prefix: Schema.String,
      }),
    ),
  ),
  secretEnv: Schema.optional(
    Schema.Array(Schema.Struct({ name: Schema.String, secret: Schema.String })),
  ),
  apiHosts: Schema.optional(Schema.Array(Schema.String)),
  custodySpaceId: Schema.optional(Schema.String),
  accountPluginId: Schema.optional(Schema.String),
  accountScopes: Schema.optional(Schema.Array(Schema.String)),
  oauthClient: Schema.optional(
    Schema.Struct({
      clientId: Schema.String,
      clientSecret: Schema.optional(Schema.String),
    }),
  ),
  place: Schema.optional(GatewayPlaceMcpServerSchema),
  settings: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  enabled: Schema.Boolean,
  hidden: Schema.optional(Schema.Boolean),
  locked: Schema.optional(Schema.Boolean),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})

export type GatewayMcpServerRecord = Schema.Schema.Type<
  typeof GatewayMcpServerRecordSchema
>

export const GatewayAppPairRequestRecordSchema = Schema.Struct({
  id: Schema.String,
  personId: NullableString,
  tenantId: NullableTenantId,
  appId: Schema.String,
  appName: Schema.String,
  appVersion: NullableString,
  deviceName: NullableString,
  requestedScopes: Schema.Array(Schema.String),
  requestedSpaceSlugs: Schema.Array(Schema.String),
  approvedScopes: Schema.Array(Schema.String),
  approvedSpaceIds: Schema.Array(Schema.String),
  approvedSpacesToMake: Schema.Array(Schema.String),
  approvedSpaceSlugs: Schema.Array(Schema.String),
  status: Schema.Literals([
    "pending",
    "approved",
    "denied",
    "expired",
    "cancelled",
  ]),
  connectionId: NullableString,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  expiresAt: Schema.String,
  resolvedAt: NullableString,
})

export type GatewayAppPairRequestRecord = Schema.Schema.Type<
  typeof GatewayAppPairRequestRecordSchema
>

export type GatewayAppPairRequestWrite = Omit<
  GatewayAppPairRequestRecord,
  "approvedSpaceSlugs"
>

export const GatewayAppConnectionRecordSchema = Schema.Struct({
  fleetSession: GatewayAuthContextSchema.fields.fleetSession,
  credentialAuthorityGeneration: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  ),
  id: Schema.String,
  personId: Schema.String,
  tenantId: NullableTenantId,
  appId: Schema.String,
  name: Schema.String,
  appVersion: NullableString,
  deviceName: NullableString,
  scopes: Schema.Array(Schema.String),
  spaceIds: Schema.Array(Schema.String),
  spacesToMake: Schema.Array(Schema.String),
  reach: Schema.NullOr(
    Schema.Struct({
      spaceIds: Schema.Array(Schema.String),
      spaceSlugs: Schema.Array(Schema.String),
    }),
  ),
  status: Schema.Literals(["active", "revoked"]),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  revokedAt: NullableString,
  lastUsedAt: NullableString,
  token: Schema.String,
  pairedDevice: Schema.Boolean,
})

export type GatewayAppConnectionRecord = Schema.Schema.Type<
  typeof GatewayAppConnectionRecordSchema
>

export type GatewayAppConnectionWrite = Omit<
  GatewayAppConnectionRecord,
  "reach"
>

export const GatewayComputerPairRequestRecordSchema = Schema.Struct({
  id: Schema.String,
  requester: ComputerPeerSchema,
  machineIdHash: NullableString,
  status: ComputerPairRequestStatusSchema,
  approvedPairId: NullableString,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  expiresAt: Schema.String,
  resolvedAt: NullableString,
})

export type GatewayComputerPairRequestRecord = Schema.Schema.Type<
  typeof GatewayComputerPairRequestRecordSchema
>

export const GatewayPairedComputerSchema = Schema.Struct({
  pairId: Schema.String,
  personId: Schema.String,
  peer: ComputerIdentitySchema,
  peerKey: ComputerKeySchema,
  peerRecipientKey: Schema.String,
  peerGatewayUrl: NullableString,
  peerPointer: Schema.optional(Schema.NullOr(GatewayPointerDocument)),
  peerAddresses: Schema.optional(Schema.NullOr(SignedComputerAddressesSchema)),
  machineIdHash: NullableString,
  approval: PairedComputerApprovalSchema,
  status: Schema.Literals(["active", "revoked"]),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  revokedAt: NullableString,
})

export type GatewayPairedComputer = Schema.Schema.Type<
  typeof GatewayPairedComputerSchema
>

export const GatewayAppEventTypeRecordSchema = Schema.Struct({
  id: Schema.String,
  personId: Schema.String,
  connectionId: NullableString,
  appId: NullableString,
  type: Schema.String,
  displayName: NullableString,
  description: NullableString,
  schema: Schema.NullOr(UnknownRecordSchema),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})

export type GatewayAppEventTypeRecord = Schema.Schema.Type<
  typeof GatewayAppEventTypeRecordSchema
>

export const GatewayUserAccessTokenRecordSchema = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  name: Schema.String,
  tokenHash: Schema.String,
  status: Schema.Literals(["active", "revoked"]),
  expiresAt: NullableString,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  lastUsedAt: NullableString,
  revokedAt: NullableString,
})

export type GatewayUserAccessTokenRecord = Schema.Schema.Type<
  typeof GatewayUserAccessTokenRecordSchema
>

export const RuntimeAuthSessionRecordSchema = Schema.Struct({
  userId: Schema.String,
  token: NullableString,
  tokenId: NullableString,
  createdAt: NullableString,
  updatedAt: Schema.String,
})

export type RuntimeAuthSessionRecord = Mutable<
  Schema.Schema.Type<typeof RuntimeAuthSessionRecordSchema>
>

export const RuntimeAuthTokenRecordSchema = Schema.Struct({
  id: Schema.String,
  personId: Schema.String,
  name: Schema.String,
  tokenHash: Schema.String,
  runtimeInstanceId: NullableString,
  leasedByTokenId: NullableString,
  status: Schema.Literals(["active", "revoked"]),
  expiresAt: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  lastUsedAt: NullableString,
  revokedAt: NullableString,
})

export type RuntimeAuthTokenRecord = Schema.Schema.Type<
  typeof RuntimeAuthTokenRecordSchema
>

export const GatewayProviderOAuthCredentialSchema = Schema.Struct({
  type: Schema.Literal("oauth"),
  access: Schema.String,
  refresh: Schema.optional(Schema.String),
  expires: Schema.optional(Schema.Number),
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
})

const GatewayProviderApiKeyCredentialSchema = Schema.Struct({
  type: Schema.Literal("api_key"),
  key: Schema.String,
})

export const GatewayProviderAuthCredentialSchema = Schema.Union([
  GatewayProviderOAuthCredentialSchema,
  GatewayProviderApiKeyCredentialSchema,
])

export type GatewayProviderAuthCredential = Schema.Schema.Type<
  typeof GatewayProviderAuthCredentialSchema
>

export const GatewayProviderAuthRecordSchema = Schema.Struct({
  personId: Schema.String,
  providerId: Schema.String,
  connectionId: Schema.optional(Schema.String),
  credentialVersion: Schema.optional(Schema.String),
  accountProviderId: Schema.optional(Schema.String),
  accountId: Schema.optional(Schema.String),
  methodId: Schema.optional(Schema.String),
  importSource: Schema.optional(Schema.String),
  lentBy: Schema.optional(Schema.String),
  reconnectRequired: Schema.optional(Schema.Literal(true)),
  credentialType: Schema.NullOr(Schema.Literals(["api_key", "oauth"])),
  credential: Schema.NullOr(GatewayProviderAuthCredentialSchema),
  connected: Schema.Boolean,
  updatedAt: NullableString,
})

export type GatewayProviderAuthRecord = Schema.Schema.Type<
  typeof GatewayProviderAuthRecordSchema
>

export const RuntimeServiceStatusRecordSchema = Schema.Struct({
  personId: Schema.String,
  serviceId: Schema.String,
  spaceId: Schema.String,
  key: Schema.String,
  label: Schema.String,
  state: Schema.Literals(["active", "disabled", "inactive", "error"]),
  error: Schema.optional(Schema.String),
  lastTriggeredAt: Schema.optional(Schema.String),
  notice: Schema.optional(UnknownRecordSchema),
  updatedAt: Schema.String,
})

export type RuntimeServiceStatusRecord = Schema.Schema.Type<
  typeof RuntimeServiceStatusRecordSchema
>

export const RuntimeUserRuntimeRecordSchema = Schema.Struct({
  personId: Schema.String,
  runtimeInstanceId: NullableString,
  ready: Schema.Boolean,
  lifecycleState: Schema.Literals([
    "starting",
    "ready",
    "refreshing",
    "stopped",
    "error",
  ]),
  startedAt: NullableString,
  stoppedAt: NullableString,
  heartbeatAt: NullableString,
  updatedAt: Schema.String,
  refreshReason: NullableString,
  stopReason: NullableString,
  socketConnectionId: Schema.optional(NullableString),
  socketClientKind: Schema.optional(NullableString),
  socketConnectedAt: Schema.optional(NullableString),
  socketDisconnectedAt: Schema.optional(NullableString),
  restartCount: Schema.Number,
  restartAfterAt: Schema.optional(NullableString),
  crashTimestampsJson: Schema.optional(Schema.String),
  lastError: NullableString,
})

export type RuntimeUserRuntimeRecord = Schema.Schema.Type<
  typeof RuntimeUserRuntimeRecordSchema
>

export type GatewaySocketConnection = {
  readonly closed: boolean
  readonly drained: Effect.Effect<void>
  readonly queued: () => number
  sendJson(data: GatewayRecord): boolean
  sendLive(data: GatewayRecord): boolean
  close(code?: number, reason?: string): void
  revoke(code: number, reason: string, goaway?: GatewayRecord): void
}
