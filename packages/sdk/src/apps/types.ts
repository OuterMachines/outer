import type { Effect } from "effect"
import type { SignedManagedWorkloadCredential } from "@outer/gate/contracts/fleet-authority"
import type {
  AppServerFrame,
  AppSocketToolProviderRegistrationResult,
} from "@outer/sdk/gate/transport"
import type { McpToolAnnotationHints } from "@outer/gate/contracts/callable-admission"
import type {
  AppSocketChannelReceiveOutcome,
  AppSocketChannelReceiveStartParams,
} from "@outer/gate/contracts/app-socket-rpc"
import type {
  AppChannelOutboundDraft,
  AppChannelOutboundMessage,
  AppChannelOutboundTyping,
  AppSocketConnection,
} from "@outer/gate/contracts/apps"
import type {
  AppComposerQueryInput,
  AppComposerQueryResult,
  AppConnection,
  AppEvidenceAddress,
  AppEvidenceInspectionResult,
  AppEvidenceSummary,
  AppIntakeInput,
  AppIntakeResult,
  AppInteractionListResult,
  AppInteractionProjection,
  AppPairRequest,
  AppScope,
  AppSpacesResult,
  AppTaskCommandResult,
  AppUploadCancelResult,
  AppUploadChunkInput,
  AppUploadCompleteInput,
  AppUploadStartInput,
  AppUploadStatus,
  FleetDevicePublicKey,
  FleetPairingTrustPresentation,
  ProductPluginLifecycleCommandInput,
  ProductPluginLifecycleMutationResult,
  ProductPluginLifecycleSnapshot,
  SpaceSummary,
  TaskView,
} from "@outer/gate/contracts"
import type { SignedFleetAppGrant } from "@outer/gate/contracts/fleet-authority"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import type { FleetClientEntryPolicy } from "@outer/gate/contracts/fleet-entry-policy"
import type { SignedFleetRoster } from "@outer/gate/contracts/fleet-roster"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type { FleetEndpointResolver } from "#fleet-endpoint.js"
import type {
  GatewayAppEventSocketEvent,
  RuntimeCommandSocketConnector,
  RuntimeSocketLike,
} from "../gate/client.js"
import type {
  SdkBoundaryRecord,
  SdkBoundaryValue,
} from "../gate/boundary-values.js"

export type OuterBoundaryRecord = SdkBoundaryRecord
export type OuterBoundaryValue = SdkBoundaryValue

export type OuterAppScope = AppScope
export type OuterUploadStartInput = AppUploadStartInput
export type OuterUploadChunkInput = AppUploadChunkInput
export type OuterUploadCompleteInput = AppUploadCompleteInput
export type OuterUploadStatus = AppUploadStatus
export type OuterUploadCancelResult = AppUploadCancelResult
export type OuterInteractionProjection = AppInteractionProjection
export type OuterInteractionListResult = AppInteractionListResult

export type OuterProductPluginLifecycleCommandInput = Omit<
  ProductPluginLifecycleCommandInput,
  "schemaVersion"
>
export type OuterProductPluginLifecycleSnapshot = ProductPluginLifecycleSnapshot
export type OuterProductPluginLifecycleMutation =
  ProductPluginLifecycleMutationResult

export type OuterAppIdentity = {
  id: string
  name: string
  version?: string | null
}

/**
 * A gateway pointer source (target architecture §13 client discovery): how
 * a client finds the *current* gateway. `resolve` returns the gateway base
 * URL — or null/undefined when nothing is discoverable, which keeps the
 * last known gateway. The app re-resolves before requests and connects, so
 * a relocated gateway (new host/port, handoff to another placement) is
 * followed without reconfiguration.
 */
export type OuterGatewayPointer = {
  resolve(): string | null | undefined | Promise<string | null | undefined>
}

export type OuterAppCredential = {
  token: string
  managedWorkloadCredential?: SignedManagedWorkloadCredential
  connectionId?: string
  userId?: string
  appId?: string
  scopes?: ReadonlyArray<OuterAppScope>
  pairedAt?: string
  fleet?: {
    readonly devicePublicKey: FleetDevicePublicKey
    readonly trust: FleetPairingTrustPresentation
    readonly grant: SignedFleetAppGrant
    readonly roster: SignedFleetRoster
  }
}

export type OuterAppCredentialStore = {
  get(): OuterAppCredential | null | Promise<OuterAppCredential | null>
  set(credential: OuterAppCredential): void | Promise<void>
  delete(): void | Promise<void>
}

export type OuterAppMakeConfig = {
  app: OuterAppIdentity
  /**
   * The gateway base URL, or a pointer the app follows across gateway
   * relocation. Default: the local-first loopback gateway.
   */
  gateway?: string | OuterGatewayPointer
  scopes?: ReadonlyArray<OuterAppScope>
  spaceSlugs?: ReadonlyArray<string>
  deviceName?: string | null
  /** Public half of a caller-owned device keypair. The private key never enters the SDK or Gateway. */
  devicePublicKey?: FleetDevicePublicKey
  entryPolicy?: FleetClientEntryPolicy
  authoringAuthorityComputer?: ComputerIdentityRef
  endpointResolver?: FleetEndpointResolver
  signProofBytes?: (bytes: Uint8Array) => Effect.Effect<string, Error>
  store?: OuterAppCredentialStore
  fetch?: typeof fetch
  connectRuntimeCommandSocket?: RuntimeCommandSocketConnector
  webSocketFactory?: (
    url: string,
    protocols?: string | Array<string>,
  ) => RuntimeSocketLike
}

export type OuterAppPairOptions = {
  code: string
  signal?: AbortSignal
}

export type OuterAppPairRequest = AppPairRequest
export type OuterAppConnection = AppConnection
export type OuterSpace = SpaceSummary
export type OuterSpacesResult = AppSpacesResult

export type OuterCreateSpaceInput = {
  slug?: string
  displayName?: string
  name?: string
  description?: string | null
  spaceAvatar?: string | null
  spaceColor?: string | null
  workspaceMode?: "shared" | "isolated" | "hybrid"
  workingDirectory?: string
}

export type OuterEventSubmitInput = {
  type: string
  content: string
  externalEventId?: string
  metadata?: OuterBoundaryRecord
  spaceSlug?: string
  space?: string
}

export type OuterEventSubmitResult = {
  accepted: true
  eventId: string
  ingressEventId: string
  deduplicated?: boolean
}

export type OuterEventTypeDefinition = {
  type: string
  displayName?: string | null
  description?: string | null
  schema?: OuterBoundaryRecord
}

export type OuterRegisteredEventType = {
  type: string
  displayName: string | null
  description: string | null
  schema: OuterBoundaryRecord | null
  appId: string
  connectionId: string
  createdAt: string
  updatedAt: string
}

export type OuterChannelDefinition = {
  id: string
  channelId?: string
  displayName?: string | null
  jidPrefixes?: string[]
  capabilities: string[]
  eventTypes?: OuterEventTypeDefinition[]
}

export type OuterEventSubscription = {
  close(): void
}
export type OuterEvent = GatewayAppEventSocketEvent

export type OuterIntakeInput = AppIntakeInput
export type OuterIntakeResult = AppIntakeResult
export type OuterIntakeSubmitOptions = {
  readonly signal?: AbortSignal
}

export type OuterTaskCommandResult = AppTaskCommandResult

export type OuterTaskResult = { task: TaskView }

export type OuterEvidencePage = {
  taskId: string
  evidence: ReadonlyArray<AppEvidenceSummary>
  nextCursor: string | null
  total: number
}

export type OuterEvidenceAddress = AppEvidenceAddress
export type OuterEvidenceInspection = AppEvidenceInspectionResult
export type OuterEvidenceContent = {
  bytes: Uint8Array
  readonly blob: Blob
  mediaType: string
  byteLength: number
  fileName: string
  disposition: "inline" | "attachment"
}

export type OuterComposerQueryInput = AppComposerQueryInput
export type OuterComposerQueryResult = AppComposerQueryResult

export type OuterRootViewSubscription = {
  close(): void
}

export type OuterRootViewSubscribeOptions = OuterSocketOptions & {
  reconnect?: boolean
  reconnectDelayMs?: number
}

export type OuterRootViewListener = (
  taskTree: TaskSnapshot,
) => void | Promise<void>

export type OuterSocketClosed = {
  readonly code: number | null
  readonly reason: string
  readonly closedBy: "this_end" | "other_end"
  readonly goaway: { readonly code: string; readonly message: string } | null
}

export type OuterSocketOptions = {
  signal?: AbortSignal
  onClose?: (closed: OuterSocketClosed) => void
  onError?: (error: OuterBoundaryValue) => void
}

export type OuterSocketChannelDefinition = Omit<
  OuterChannelDefinition,
  "id"
> & {
  id?: string
  channelId: string
}

export type OuterSocketChannelInboundInput = {
  channelId: string
  chatJid: string
  chatType: "direct" | "group" | "channel"
  message: {
    id: string
    revisionId?: string
    replyToMessageId?: string
    content: string
    timestamp: string
    sender?: string
    senderName?: string
    attachments?: OuterSocketInboundAttachment[]
  }
  channelName?: string
  metadata?: OuterBoundaryRecord
}

export type OuterSocketInboundAttachment = {
  id?: string
  kind?:
    | "audio"
    | "image"
    | "video"
    | "document"
    | "sticker"
    | "location"
    | "contact"
    | "other"
  placeholder?: string
  fileName?: string
  contentType?: string
  sizeBytes?: number
  path?: string
}

export type OuterSocketOutboundAttachment = NonNullable<
  AppChannelOutboundMessage["attachment"]
>

export type OuterSocketOutboundMessage = AppChannelOutboundMessage

export type OuterSocketOutboundTyping = AppChannelOutboundTyping

export type OuterSocketOutboundDraft = AppChannelOutboundDraft

export type OuterSocketChannelReceiveWindow =
  AppSocketChannelReceiveStartParams & {
    readonly signal: AbortSignal
    readonly stillHere: () => boolean
  }

export type OuterSocketChannelReceiveEnd = {
  readonly outcome: AppSocketChannelReceiveOutcome
  readonly received: number
  readonly message?: string
}

export type OuterSocketChannelReceiver = (
  window: OuterSocketChannelReceiveWindow,
) => Promise<OuterSocketChannelReceiveEnd>

export type OuterToolDefinition = {
  name: string
  description?: string
  inputSchema?: OuterBoundaryRecord
  outputSchema?: OuterBoundaryRecord
  effects?: "read_only" | "mutating"
  annotations?: McpToolAnnotationHints
  metadata?: OuterBoundaryRecord
}

export type OuterToolProviderRegistration = {
  providerId: string
  displayName?: string
  tools: ReadonlyArray<OuterToolDefinition>
}

export type OuterToolProviderRegistrationResult =
  AppSocketToolProviderRegistrationResult

export type OuterToolServeInput = OuterToolProviderRegistration & {
  handlers?: Record<string, OuterToolHandler>
}

export type OuterToolCallInput = {
  providerId: string
  toolName: string
  arguments: OuterBoundaryRecord
  runId?: string
  threadId?: string
  chatJid?: string
  spaceSlug?: string
}

export type OuterToolCallResult = {
  content: Array<{
    type: string
    text?: string
    data?: string
    mimeType?: string
    resource?: OuterBoundaryRecord
  }>
  isError?: boolean
}

export type OuterToolHandler = (
  args: OuterBoundaryRecord,
  context: Omit<OuterToolCallInput, "arguments">,
) => OuterToolCallResult | Promise<OuterBoundaryValue>

export type OuterSocketServerFrame = AppServerFrame

export type OuterAppSocketConnection = AppSocketConnection
