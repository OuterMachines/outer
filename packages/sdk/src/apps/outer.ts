import {
  FOLDER_FILE_MAX_READ_BYTES,
  appendFolderCopy,
  type FolderCopySource,
} from "@outer/gate/contracts/space-folders"
import {
  AppUserConnectionsListResultSchema,
  AppUserConnectionRevokedResultSchema,
  APP_UPLOAD_SCHEMA_VERSION,
} from "@outer/gate/contracts/apps"
import {
  GatewayAccessTokensResultSchema,
  GatewayAccessTokenRevokeResultSchema,
} from "@outer/gate/contracts/users-auth"
import {
  contextMemberSigningBytes,
  type ContextMember,
  type ContextMemberKey,
} from "@outer/gate/contracts/context-identity"
import type { ComputerMemberVoucher } from "@outer/gate/contracts/computer-pairing"
import {
  AppSpaceProfilePatchSchema,
  AppSpaceExecutionSettingsInputSchema,
} from "@outer/gate/contracts/app-management"
import {
  PasswordEntrySchema,
  PasswordTokenSaveCommandSchema,
} from "@outer/gate/contracts/passwords"
import {
  SpaceExecutionSetupResponseSchema,
  type SpaceExecutionModelScope,
} from "@outer/gate/contracts/space-messages"
import {
  DevicePairingCreateInputSchema,
  DevicePairingCreatedSchema,
  DevicePairingStateSchema,
} from "@outer/gate/contracts/device-pairing"
import {
  SpaceRetentionStatusSchema,
  SpaceRetentionPreviewSchema,
  RetentionJobSchema,
  RetentionDeleteSpaceInputSchema,
} from "@outer/gate/contracts/retention"
import {
  UserPluginsResultSchema,
  UserPluginPairInputSchema,
  UserPluginPairResultSchema,
  UserPluginSettingsInputSchema,
  UserPluginSettingsResultSchema,
  UserPluginSetupStartInputSchema,
  UserPluginSetupStartResultSchema,
  SpacePluginsSchema,
} from "@outer/gate/contracts/user-plugins"
import {
  GatewayProviderAuthListResultSchema,
  GatewayProviderAuthUpdateResultSchema,
  GatewayProviderAuthStepResultSchema,
  GatewayProviderAuthOAuthCallbackInputSchema,
} from "@outer/gate/contracts/users-auth"
import {
  SpaceDocumentsSchema,
  SpaceDocumentAssetContentSchema,
} from "@outer/gate/contracts/space-rules"
import {
  SpaceConversationSchema,
  TaskTranscriptSchema,
} from "@outer/gate/contracts/task-transcript"
import {
  CallMediaAnswerSchema,
  CallMediaOfferSchema,
  type CallMediaOffer,
} from "@outer/gate/contracts/call-media"
import { ConversationReactionInputSchema } from "@outer/gate/contracts/message-send"
import {
  TaskAuthorizationPageSchema,
  makeTaskAuthorizationReply,
  type TaskAuthorizationPage,
  type TaskAuthorizationQuery,
} from "@outer/gate/contracts/task-authorizations"
import type { AppTaskCommandInput } from "@outer/gate/contracts/apps"
import { connectRuntimeCommandSocket } from "#runtime-socket.js"
import { outerContractFetch } from "#gate/contract-revision"
import { makeAppSessionLifetime } from "#session-lifetime.js"
import { classifyFleetVirtualEndpointRoute } from "@outer/gate/contracts/fleet-app-route"
import {
  TaskCommandSnapshotSchema,
  type TaskCommandSnapshot,
} from "@outer/gate/contracts/task-commands"
import {
  APP_EVIDENCE_ARTIFACT_MAX_BYTE_LENGTH,
  AppComposerQueryResultSchema,
  AppConnectionResultSchema,
  AppCurrentUserResultSchema,
  AppEvidenceInspectionResultSchema,
  AppEvidencePageResultSchema,
  AppIngestEventResultSchema,
  AppIntakeInputSchema,
  AppIntakeResultSchema,
  AppInteractionListResultSchema,
  AppPublicPairingCreateResultSchema,
  AppRevokeCurrentConnectionResultSchema,
  AppRuntimeReadyResultSchema,
  AppSpaceResultSchema,
  AppSpacesResultSchema,
  AppTaskCommandResultSchema,
  AppUploadCancelResultSchema,
  AppUploadChunkInputSchema,
  AppUploadCompleteInputSchema,
  AppUploadStartInputSchema,
  AppUploadStatusSchema,
  AppTaskResultSchema,
} from "@outer/gate/contracts/apps"
import { fleetDevicePublicKeysEqual } from "@outer/gate/contracts/fleet-authority"
import {
  PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
  ProductPluginLifecycleMutationResultSchema,
  ProductPluginLifecycleSnapshotSchema,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import { Effect, Schema, Semaphore } from "effect"
import {
  FLEET_SESSION_EXCHANGE_PATH,
  MANAGED_WORKLOAD_CREDENTIAL_TOKEN_PREFIX,
  FleetSessionExchangeRequestSchema,
  FleetSessionExchangeResponseSchema,
  decodeManagedWorkloadCredentialToken,
  type FleetSessionExchangeRequest,
  type FleetSessionExchangeResponse,
  FLEET_SESSION_EXCHANGE_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-session-exchange"
import {
  buildFleetDeviceSessionExchange,
  makeManagedAppSessionExchange,
} from "#fleet-session.js"
import type { SignedFleetAppGrant } from "@outer/gate/contracts/fleet-authority"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import {
  createRequestId,
  normalizeOuterGateway,
  normalizeOptionalString,
  parseGatewaySuccessResponse,
  OuterGatewayResponseError,
  throwIfAborted,
} from "#internal.js"
import {
  OuterFleetTransportError,
  FLEET_INTAKE_PATH,
  OuterDeviceSignerFailure,
  FleetComputerSessionExchangeError,
  classifyFleetDeviceProofFailure,
  classifyFleetTransportOutcome,
  fleetDeviceProofLifetime,
  fleetOutcomeRejectsComputerSession,
  makeFleetComputerSessionBroker,
  makeFleetTransportError,
  makeFleetRosterEndpointResolver,
  makeManagedWorkloadEndpointResolver,
  type FleetEndpointContact,
  type FleetEndpointOperationClass,
  type FleetEndpointPrincipal,
  type FleetEndpointResolver,
} from "#fleet-endpoint.js"
import { OuterAppSocket } from "#socket.js"
import { createDefaultCredentialStore } from "#stores.js"
import type {
  OuterBoundaryValue,
  OuterAppConnection,
  OuterAppCredential,
  OuterAppCredentialStore,
  OuterAppMakeConfig,
  OuterAppPairOptions,
  OuterComposerQueryInput,
  OuterComposerQueryResult,
  OuterCreateSpaceInput,
  OuterEventSubmitInput,
  OuterEventSubmitResult,
  OuterEventSubscription,
  OuterEvidenceAddress,
  OuterEvidenceContent,
  OuterEvidenceInspection,
  OuterEvidencePage,
  OuterGatewayPointer,
  OuterIntakeInput,
  OuterIntakeResult,
  OuterIntakeSubmitOptions,
  OuterInteractionListResult,
  OuterRootViewListener,
  OuterRootViewSubscribeOptions,
  OuterRootViewSubscription,
  OuterProductPluginLifecycleCommandInput,
  OuterProductPluginLifecycleMutation,
  OuterProductPluginLifecycleSnapshot,
  OuterSocketOptions,
  OuterSpace,
  OuterSpacesResult,
  OuterTaskCommandResult,
  OuterToolServeInput,
  OuterToolProviderRegistration,
  OuterUploadCancelResult,
  OuterUploadChunkInput,
  OuterUploadCompleteInput,
  OuterUploadStartInput,
  OuterUploadStatus,
  OuterTaskResult,
} from "#types.js"
import type {
  GatewayAppEventSocketEvent,
  RuntimeInteractionReplyInput,
  RuntimeInteractionReplyResult,
} from "../gate/client.js"
import {
  type OuterRuntimeSocketClient,
  createOuterRuntimeSocketClient,
} from "../gate/runtime-client.js"

type OuterAppRequestInput = {
  method: "GET" | "POST" | "PATCH" | "DELETE"
  token?: string
  headers?: Record<string, string>
  body?: OuterBoundaryValue
  signal?: AbortSignal
  origin?: string
  fleet?: OuterFleetRequestPlan
}

type OuterPreparedFleetAttempt = {
  readonly token: string
  readonly headers: Record<string, string>
  /** True when `token` is a computer-local session exchanged at this contact
   * rather than the issuer's paired token. */
  readonly computerSession: boolean
}

type OuterFleetRequestAttempt = {
  readonly contact: FleetEndpointContact
  readonly prepare: () => Promise<OuterPreparedFleetAttempt>
}

type OuterFleetAttemptResult<T> =
  | { readonly kind: "decoded"; readonly value: T }
  | { readonly kind: "failed"; readonly error: OuterFleetTransportError }

type OuterFleetRequestPlan = {
  readonly attempts: ReadonlyArray<OuterFleetRequestAttempt>
  readonly effectOnce: boolean
}

type OuterFleetOperationInput = {
  readonly resolver?: FleetEndpointResolver
  readonly credential: OuterAppCredential
  readonly operationClass: FleetEndpointOperationClass
  readonly effectOnce: boolean
  readonly requiredEntryComputer?: ComputerIdentityRef
  readonly signal?: AbortSignal
}

function executionSettingsPath(
  slug: string,
  models: Extract<SpaceExecutionModelScope, "all"> | undefined,
) {
  const path = `/gateway/v1/apps/spaces/${encodeURIComponent(slug)}/execution-settings`
  return models === undefined ? path : `${path}?models=${models}`
}

function pairedEvidencePath(address: OuterEvidenceAddress) {
  return `/gateway/v1/apps/tasks/${encodeURIComponent(address.taskId)}/evidence/${encodeURIComponent(address.evidenceId)}`
}

const DISPOSITION_FILE_NAME_REFUSED_CHARACTERS = /[\u0000-\u001f\u007f\\/"]/u

function validDispositionFileName(value: string) {
  return (
    value.length > 0 && !DISPOSITION_FILE_NAME_REFUSED_CHARACTERS.test(value)
  )
}

export interface OuterTaskClient {
  readonly messageFile: (
    address: {
      readonly taskId: string
      readonly entryId: string
      readonly sha256: string
    },
    input?: { readonly signal?: AbortSignal },
  ) => Promise<OuterEvidenceContent>
  readonly get: (taskId: string) => Promise<OuterTaskResult>
  readonly command: (
    taskId: string,
    input: AppTaskCommandInput,
  ) => Promise<OuterTaskCommandResult>
  readonly transcript: (
    taskId: string,
  ) => Promise<typeof TaskTranscriptSchema.Type>
  readonly snapshot: (taskId: string) => Promise<TaskCommandSnapshot>
  readonly authorizations: (
    taskId: string,
    query?: Partial<TaskAuthorizationQuery>,
  ) => Promise<TaskAuthorizationPage>
  readonly replyAuthorization: (
    input: Parameters<typeof makeTaskAuthorizationReply>[0],
  ) => Promise<RuntimeInteractionReplyResult>
}

export class OuterApp {
  readonly #config: Required<Pick<OuterAppMakeConfig, "app">> &
    Omit<OuterAppMakeConfig, "app">
  readonly #pointer: OuterGatewayPointer | undefined
  #gateway: string
  #followingPointer: Promise<void> | undefined
  readonly #fetch: typeof fetch
  readonly #store: OuterAppCredentialStore
  readonly #credentialGate = Effect.runSync(Semaphore.make(1))
  readonly #sessionLifetime = Effect.runSync(makeAppSessionLifetime)
  #sharedRpcSocket: OuterAppSocket | undefined
  #sharedRpcSocketOpening: Promise<OuterAppSocket> | undefined
  #sharedRpcSocketIdleTimer: ReturnType<typeof setTimeout> | undefined
  #sharedRpcSocketInFlight = 0
  #runtimeClient: OuterRuntimeSocketClient
  readonly #managedSessions: Effect.Success<
    ReturnType<typeof makeManagedAppSessionExchange>
  >
  readonly #computerSessions: Effect.Success<
    ReturnType<typeof makeFleetComputerSessionBroker>
  >

  private constructor(config: OuterAppMakeConfig) {
    this.#config = config
    if (typeof config.gateway === "object" && config.gateway !== null) {
      // Client discovery (target §13): follow the gateway pointer. The
      // loopback default holds until the pointer first resolves.
      this.#pointer = config.gateway
      this.#gateway = normalizeOuterGateway(undefined)
    } else {
      this.#gateway = normalizeOuterGateway(config.gateway)
    }
    const fetchImpl = config.fetch ?? globalThis.fetch
    if (!fetchImpl) {
      throw new Error("fetch is not available in this place")
    }
    this.#fetch = outerContractFetch(fetchImpl)
    this.#store = config.store ?? createDefaultCredentialStore(config.app.id)
    this.#runtimeClient = this.#createRuntimeClient()
    this.#managedSessions = Effect.runSync(
      makeManagedAppSessionExchange({
        exchange: (request) =>
          Effect.tryPromise({
            try: (signal) => this.#exchangeManagedSession(request, signal),
            catch: (cause) =>
              new Error("Managed app session exchange failed", { cause }),
          }),
      }),
    )
    this.#computerSessions = Effect.runSync(
      makeFleetComputerSessionBroker({
        exchange: (contact, grant, signal) =>
          Effect.tryPromise({
            try: () =>
              this.#exchangeComputerLocalSession(contact, grant, signal),
            catch: (cause) =>
              cause instanceof Error
                ? cause
                : new Error("Fleet computer-local session exchange failed", {
                    cause,
                  }),
          }),
        now: () => Date.now(),
      }),
    )
  }

  static make(config: OuterAppMakeConfig): OuterApp {
    return new OuterApp(config)
  }

  async pair(options: OuterAppPairOptions): Promise<OuterAppCredential> {
    options = { ...options, signal: await this.#sessionSignal(options.signal) }
    throwIfAborted(options.signal)
    const current = await this.#store.get()
    if (current?.token) {
      if (
        current.managedWorkloadCredential ||
        current.token.startsWith(MANAGED_WORKLOAD_CREDENTIAL_TOKEN_PREFIX)
      )
        return this.requireCredential()
      if (current.fleet) {
        if (current.fleet.grant.payload.appId !== this.#config.app.id)
          throw new Error("The retained fleet grant belongs to another app.")
        return current
      }
      await this.#store.delete()
    }
    const configuredKey = this.#config.devicePublicKey
    if (!configuredKey) {
      throw new Error(
        "Outer public pairing requires a caller-owned device public key.",
      )
    }

    const created = await this.#request(
      "/gateway/v1/apps/pair",
      {
        method: "POST",
        body: {
          app: {
            id: this.#config.app.id,
            name: this.#config.app.name,
            version: this.#config.app.version,
          },
          deviceName: this.#config.deviceName,
          scopes: this.#config.scopes ?? [],
          spaceSlugs: this.#config.spaceSlugs,
          devicePublicKey: configuredKey,
          code: options.code,
        },
        signal: options.signal,
      },
      AppPublicPairingCreateResultSchema,
    )
    const { request, delivery } = created
    if (
      delivery.pairingId !== request.id ||
      delivery.grant.payload.appId !== this.#config.app.id ||
      !fleetDevicePublicKeysEqual(
        configuredKey,
        delivery.grant.payload.devicePublicKey,
      )
    ) {
      throw new Error(
        "Outer fleet pairing delivery does not match the requested app and device key.",
      )
    }
    const credential: OuterAppCredential = {
      token: delivery.localComputerToken,
      connectionId: request.connectionId ?? undefined,
      userId: request.personId ?? undefined,
      appId: request.appId,
      scopes: request.approvedScopes,
      pairedAt: new Date().toISOString(),
      fleet: {
        devicePublicKey: configuredKey,
        trust: delivery.trust,
        grant: delivery.grant,
        roster: delivery.roster,
      },
    }
    await Effect.runPromise(
      Semaphore.withPermit(
        this.#credentialGate,
        Effect.tryPromise(() => {
          throwIfAborted(options.signal)
          return Promise.resolve(this.#store.set(credential))
        }),
      ),
    )
    await this.#resetRuntimeClient()
    return credential
  }

  async unpair(): Promise<void> {
    await Effect.runPromise(
      Semaphore.withPermit(
        this.#credentialGate,
        Effect.tryPromise({
          try: async () => {
            try {
              const credential = await this.requireCredential()
              await this.#request(
                "/gateway/v1/apps/connection/revoke",
                { method: "POST", token: credential.token, body: {} },
                AppRevokeCurrentConnectionResultSchema,
              )
              await this.#store.delete()
            } finally {
              this.#closeSharedRpcSocket("session reset")
              await Effect.runPromise(this.#sessionLifetime.reset)
              await Effect.runPromise(this.#computerSessions.clear)
              await Effect.runPromise(this.#managedSessions.clear)
              await this.#resetRuntimeClient()
            }
          },
          catch: (cause) => cause,
        }),
      ),
    )
  }

  readonly fleet = {
    vouch: async (input: {
      readonly member: ContextMember
      readonly key: ContextMemberKey
      readonly name: string
    }): Promise<ComputerMemberVoucher> => {
      const credential = await this.requireCredential()
      const fleet = credential.fleet
      const signer = this.#config.signProofBytes
      if (!fleet || credential.managedWorkloadCredential || !signer)
        throw this.#unpairedFleetCredential()
      const signedAt = new Date().toISOString()
      const record = {
        kind: "voucher",
        voucherId: `voucher:${fleet.devicePublicKey.keyId}:${input.key.keyId}:${signedAt}`,
        member: input.member,
        key: input.key,
        name: input.name,
        signedAt,
        signerKeyId: fleet.devicePublicKey.keyId,
      } as const
      const signature = await Effect.runPromise(
        signer(
          contextMemberSigningBytes({
            contextIdentityId: fleet.trust.context.contextIdentityId,
            record,
          }),
        ),
      )
      return { context: fleet.trust.context, voucher: { ...record, signature } }
    },
  }

  readonly connection = {
    current: async (): Promise<OuterAppConnection> => {
      const credential = await this.requireCredential()
      const result = await this.#request(
        "/gateway/v1/apps/connection/current",
        {
          method: "GET",
          token: credential.token,
        },
        AppConnectionResultSchema,
      )
      if (!result.connection) {
        throw new Error("Outer app connection is unavailable")
      }
      return result.connection
    },
  }

  readonly credential = {
    current: async (): Promise<OuterAppCredential | null> =>
      await this.#store.get(),
  }

  readonly user = {
    current: async (): Promise<{ id: string }> => {
      const credential = await this.requireCredential()
      const result = await this.#request(
        "/gateway/v1/apps/user",
        {
          method: "GET",
          token: credential.token,
        },
        AppCurrentUserResultSchema,
      )
      return result.user
    },
  }

  readonly runtimeReady = {
    get: async () => {
      const credential = await this.requireCredential()
      return await this.#request(
        "/gateway/v1/apps/runtime/ready",
        {
          method: "GET",
          token: credential.token,
        },
        AppRuntimeReadyResultSchema,
      )
    },
  }

  readonly conversation = {
    read: async (slug: string) => {
      const credential = await this.requireCredential()
      return this.#request(
        `/gateway/v1/apps/spaces/${encodeURIComponent(slug)}/conversation`,
        { method: "GET", token: credential.token },
        SpaceConversationSchema,
      )
    },
    react: async (
      taskId: string,
      input: typeof ConversationReactionInputSchema.Type,
    ) => {
      const body = await Effect.runPromise(
        Schema.decodeUnknownEffect(ConversationReactionInputSchema)(input),
      )
      const credential = await this.requireCredential()
      return this.#request(
        `/gateway/v1/apps/tasks/${encodeURIComponent(taskId)}/reactions`,
        { method: "POST", token: credential.token, body },
        TaskTranscriptSchema,
      )
    },
  }

  readonly passwords = {
    save: (input: typeof PasswordTokenSaveCommandSchema.Type) =>
      this.post("/gateway/v1/apps/passwords", input, PasswordEntrySchema),
  }

  readonly devices = {
    list: () =>
      this.get("/gateway/v1/apps/devices", AppUserConnectionsListResultSchema),
    signIns: () =>
      this.get(
        "/gateway/v1/apps/devices/sign-ins",
        GatewayAccessTokensResultSchema,
      ),
    revokeClient: (id: string) =>
      this.post(
        `/gateway/v1/apps/devices/clients/${encodeURIComponent(id)}/revoke`,
        {},
        AppUserConnectionRevokedResultSchema,
      ),
    revokeSignIn: (id: string) =>
      this.post(
        `/gateway/v1/apps/devices/sign-ins/${encodeURIComponent(id)}/revoke`,
        {},
        GatewayAccessTokenRevokeResultSchema,
      ),
  }
  readonly devicePairings = {
    create: (input: typeof DevicePairingCreateInputSchema.Type) =>
      this.post(
        "/gateway/v1/apps/device-pairings",
        input,
        DevicePairingCreatedSchema,
      ),
    get: (pairingId: string) =>
      this.get(
        `/gateway/v1/apps/device-pairings/${encodeURIComponent(pairingId)}`,
        DevicePairingStateSchema,
      ),
  }

  readonly spaces = {
    retention: (slug: string) =>
      this.get(
        `/gateway/v1/apps/spaces/${encodeURIComponent(slug)}/retention`,
        SpaceRetentionStatusSchema,
      ),
    deletionPreview: (slug: string, expectedDeclarationHash: string) =>
      this.post(
        `/gateway/v1/apps/spaces/${encodeURIComponent(slug)}/retention/deletion-preview`,
        { expectedDeclarationHash },
        SpaceRetentionPreviewSchema,
      ),
    delete: (
      slug: string,
      input: typeof RetentionDeleteSpaceInputSchema.Type,
    ) =>
      this.post(
        `/gateway/v1/apps/spaces/${encodeURIComponent(slug)}/retention/delete-space`,
        input,
        RetentionJobSchema,
      ),
    updateProfile: async (
      slug: string,
      patch: typeof AppSpaceProfilePatchSchema.Type,
      options?: { signal?: AbortSignal },
    ) => {
      const body = await Effect.runPromise(
        Schema.decodeUnknownEffect(AppSpaceProfilePatchSchema, {
          onExcessProperty: "error",
        })(patch),
      )
      return this.patch(
        `/gateway/v1/apps/spaces/${encodeURIComponent(slug)}/profile`,
        body,
        AppSpaceResultSchema,
        options,
      )
    },
    executionSettings: (
      slug: string,
      options?: {
        signal?: AbortSignal
        models?: Extract<SpaceExecutionModelScope, "all">
      },
    ) =>
      this.get(
        executionSettingsPath(slug, options?.models),
        SpaceExecutionSetupResponseSchema,
        options,
      ),
    updateExecutionSettings: async (
      slug: string,
      operation: typeof AppSpaceExecutionSettingsInputSchema.Type,
      options?: {
        signal?: AbortSignal
        models?: Extract<SpaceExecutionModelScope, "all">
      },
    ) => {
      const body = await Effect.runPromise(
        Schema.decodeUnknownEffect(AppSpaceExecutionSettingsInputSchema, {
          onExcessProperty: "error",
        })(operation),
      )
      return this.post(
        executionSettingsPath(slug, options?.models),
        body,
        SpaceExecutionSetupResponseSchema,
        options,
      )
    },
    documents: async (slug: string) => {
      const credential = await this.requireCredential()
      return this.#request(
        `/gateway/v1/apps/spaces/${encodeURIComponent(slug)}/documents`,
        { method: "GET", token: credential.token },
        SpaceDocumentsSchema,
      )
    },
    documentAsset: async (slug: string, path: string) => {
      const credential = await this.requireCredential()
      return this.#request(
        `/gateway/v1/apps/spaces/${encodeURIComponent(slug)}/documents/assets/${encodeURIComponent(path)}`,
        { method: "GET", token: credential.token },
        SpaceDocumentAssetContentSchema,
      )
    },
    list: async (input?: {
      chatJid?: string | null
      includeDefaultBot?: boolean
    }): Promise<OuterSpacesResult> => {
      const credential = await this.requireCredential()
      const query = new URLSearchParams()
      if (input?.chatJid) query.set("chatJid", input.chatJid)
      if (input?.includeDefaultBot) query.set("includeDefaultBot", "true")
      const suffix = query.size > 0 ? `?${query.toString()}` : ""
      const result = await this.#request(
        `/gateway/v1/apps/spaces${suffix}`,
        { method: "GET", token: credential.token },
        AppSpacesResultSchema,
      )
      return result
    },
    create: async (input: OuterCreateSpaceInput): Promise<OuterSpace> => {
      const credential = await this.requireCredential()
      const result = await this.#request(
        "/gateway/v1/apps/spaces",
        {
          method: "POST",
          token: credential.token,
          body: {
            slug: input.slug,
            displayName: input.displayName ?? input.name,
            description: input.description,
            spaceAvatar: input.spaceAvatar,
            spaceColor: input.spaceColor,
            workspaceMode: input.workspaceMode,
            workingDirectory: input.workingDirectory,
          },
        },
        AppSpaceResultSchema,
      )
      if (!result.space) {
        throw new Error("Outer Space creation returned no Space")
      }
      return result.space
    },
  }

  readonly events = {
    submit: async (
      input: OuterEventSubmitInput,
    ): Promise<OuterEventSubmitResult> => {
      const credential = await this.requireCredential()
      const result = await this.#request(
        "/gateway/v1/apps/events",
        {
          method: "POST",
          token: credential.token,
          body: input,
        },
        AppIngestEventResultSchema,
      )
      return {
        accepted: true,
        eventId: result.eventId,
        ingressEventId: result.ingressEventId,
        deduplicated: result.deduplicated,
      }
    },
    subscribe: async (
      listener: (event: GatewayAppEventSocketEvent) => void,
      options?: {
        signal?: AbortSignal
        onClose?: () => void
        onError?: (error: OuterBoundaryValue) => void
      },
    ): Promise<OuterEventSubscription> => {
      const socket = await this.connect(options)
      await socket.events.subscribe(listener)
      return {
        close: () => {
          socket.close()
        },
      }
    },
  }

  readonly composer = {
    query: async (
      input: OuterComposerQueryInput,
    ): Promise<OuterComposerQueryResult> => {
      const credential = await this.requireCredential()
      return await this.#request(
        "/gateway/v1/apps/composer/query",
        { method: "POST", token: credential.token, body: input },
        AppComposerQueryResultSchema,
      )
    },
  }

  readonly uploads = {
    start: async (input: OuterUploadStartInput): Promise<OuterUploadStatus> => {
      const body = Schema.decodeUnknownSync(AppUploadStartInputSchema)(input, {
        onExcessProperty: "error",
      })
      const credential = await this.requireCredential()
      return await this.#request(
        "/gateway/v1/apps/uploads",
        { method: "POST", token: credential.token, body },
        AppUploadStatusSchema,
      )
    },
    append: async (
      uploadId: string,
      input: OuterUploadChunkInput,
    ): Promise<OuterUploadStatus> => {
      const body = Schema.decodeUnknownSync(AppUploadChunkInputSchema)(input, {
        onExcessProperty: "error",
      })
      const credential = await this.requireCredential()
      return await this.#request(
        `/gateway/v1/apps/uploads/${encodeURIComponent(uploadId)}/chunks`,
        { method: "POST", token: credential.token, body },
        AppUploadStatusSchema,
      )
    },
    complete: async (
      uploadId: string,
      input: OuterUploadCompleteInput,
    ): Promise<OuterUploadStatus> => {
      const body = Schema.decodeUnknownSync(AppUploadCompleteInputSchema)(
        input,
        {
          onExcessProperty: "error",
        },
      )
      const credential = await this.requireCredential()
      return await this.#request(
        `/gateway/v1/apps/uploads/${encodeURIComponent(uploadId)}/complete`,
        { method: "POST", token: credential.token, body },
        AppUploadStatusSchema,
      )
    },
    cancel: async (uploadId: string): Promise<OuterUploadCancelResult> => {
      const credential = await this.requireCredential()
      return await this.#request(
        `/gateway/v1/apps/uploads/${encodeURIComponent(uploadId)}/cancel`,
        {
          method: "POST",
          token: credential.token,
          body: { schemaVersion: APP_UPLOAD_SCHEMA_VERSION },
        },
        AppUploadCancelResultSchema,
      )
    },
  }

  readonly providers = {
    list: (options?: { signal?: AbortSignal }) =>
      this.get(
        "/gateway/v1/apps/providers",
        GatewayProviderAuthListResultSchema,
        options,
      ),
    connectApiKey: (
      providerId: string,
      apiKey: string,
      options?: { signal?: AbortSignal },
    ) =>
      this.post(
        `/gateway/v1/apps/providers/${encodeURIComponent(providerId)}/api-key`,
        { apiKey },
        GatewayProviderAuthUpdateResultSchema,
        options,
      ),
    connectToken: (
      providerId: string,
      token: string,
      options?: { signal?: AbortSignal },
    ) =>
      this.post(
        `/gateway/v1/apps/providers/${encodeURIComponent(providerId)}/token`,
        { token },
        GatewayProviderAuthUpdateResultSchema,
        options,
      ),
    disconnect: (providerId: string, options?: { signal?: AbortSignal }) =>
      this.post(
        `/gateway/v1/apps/providers/${encodeURIComponent(providerId)}/disconnect`,
        {},
        GatewayProviderAuthUpdateResultSchema,
        options,
      ),
    authorize: (providerId: string, options?: { signal?: AbortSignal }) =>
      this.post(
        `/gateway/v1/apps/providers/${encodeURIComponent(providerId)}/oauth/authorize`,
        {},
        GatewayProviderAuthStepResultSchema,
        options,
      ),
    reply: async (
      providerId: string,
      input: typeof GatewayProviderAuthOAuthCallbackInputSchema.Type,
      options?: { signal?: AbortSignal },
    ) => {
      const body = await Effect.runPromise(
        Schema.decodeUnknownEffect(
          GatewayProviderAuthOAuthCallbackInputSchema,
          { onExcessProperty: "error" },
        )(input),
      )
      return this.post(
        `/gateway/v1/apps/providers/${encodeURIComponent(providerId)}/oauth/callback`,
        body,
        GatewayProviderAuthStepResultSchema,
        options,
      )
    },
    cancel: (
      providerId: string,
      loginId: string,
      options?: { signal?: AbortSignal },
    ) =>
      this.post(
        `/gateway/v1/apps/providers/${encodeURIComponent(providerId)}/oauth/cancel`,
        { loginId },
        GatewayProviderAuthUpdateResultSchema,
        options,
      ),
  }

  readonly plugins = {
    list: (options?: { signal?: AbortSignal }) =>
      this.get("/gateway/v1/apps/plugins", UserPluginsResultSchema, options),
    space: (spaceSlug: string, options?: { signal?: AbortSignal }) =>
      this.get(
        `/gateway/v1/apps/plugins/spaces/${encodeURIComponent(spaceSlug)}`,
        SpacePluginsSchema,
        options,
      ),
    settings: async (
      pluginId: string,
      input: typeof UserPluginSettingsInputSchema.Type,
      options?: { signal?: AbortSignal },
    ) => {
      const body = await Effect.runPromise(
        Schema.decodeUnknownEffect(UserPluginSettingsInputSchema, {
          onExcessProperty: "error",
        })(input),
      )
      return this.post(
        `/gateway/v1/apps/plugins/${encodeURIComponent(pluginId)}/settings`,
        body,
        UserPluginSettingsResultSchema,
        options,
      )
    },
    setup: async (
      pluginId: string,
      input: typeof UserPluginSetupStartInputSchema.Type = {},
      options?: { signal?: AbortSignal },
    ) => {
      const body = await Effect.runPromise(
        Schema.decodeUnknownEffect(UserPluginSetupStartInputSchema, {
          onExcessProperty: "error",
        })(input),
      )
      return this.post(
        `/gateway/v1/apps/plugins/${encodeURIComponent(pluginId)}/setup`,
        body,
        UserPluginSetupStartResultSchema,
        options,
      )
    },
    pair: async (
      pluginId: string,
      input: typeof UserPluginPairInputSchema.Type,
      options?: { signal?: AbortSignal },
    ) => {
      const body = await Effect.runPromise(
        Schema.decodeUnknownEffect(UserPluginPairInputSchema, {
          onExcessProperty: "error",
        })(input),
      )
      return this.post(
        `/gateway/v1/apps/plugins/${encodeURIComponent(pluginId)}/pair`,
        body,
        UserPluginPairResultSchema,
        options,
      )
    },
  }

  readonly productPlugins = {
    list: async (): Promise<OuterProductPluginLifecycleSnapshot> => {
      const credential = await this.requireCredential()
      return await this.#request(
        "/gateway/v1/apps/product-plugins",
        { method: "GET", token: credential.token },
        ProductPluginLifecycleSnapshotSchema,
      )
    },
    install: async (
      pluginId: string,
      input: OuterProductPluginLifecycleCommandInput,
    ): Promise<OuterProductPluginLifecycleMutation> =>
      await this.#productPluginLifecycleCommand(pluginId, "install", input),
    uninstall: async (
      pluginId: string,
      input: OuterProductPluginLifecycleCommandInput,
    ): Promise<OuterProductPluginLifecycleMutation> =>
      await this.#productPluginLifecycleCommand(pluginId, "uninstall", input),
    enable: async (
      pluginId: string,
      input: OuterProductPluginLifecycleCommandInput,
    ): Promise<OuterProductPluginLifecycleMutation> =>
      await this.#productPluginLifecycleCommand(pluginId, "enable", input),
    disable: async (
      pluginId: string,
      input: OuterProductPluginLifecycleCommandInput,
    ): Promise<OuterProductPluginLifecycleMutation> =>
      await this.#productPluginLifecycleCommand(pluginId, "disable", input),
  }

  readonly intake = {
    submit: async (
      input: OuterIntakeInput,
      options: OuterIntakeSubmitOptions = {},
    ): Promise<OuterIntakeResult> => {
      const body = Schema.decodeUnknownSync(AppIntakeInputSchema)(input, {
        onExcessProperty: "error",
      })
      const credential = await this.requireCredential()
      const fleet = await this.#fleetRequestPlan({
        credential,
        operationClass: "unaddressed_intent",
        effectOnce: true,
        signal: options.signal,
      })
      return await this.#request(
        FLEET_INTAKE_PATH,
        {
          method: "POST",
          token: credential.token,
          body,
          signal: options.signal,
          fleet,
        },
        AppIntakeResultSchema,
      )
    },
  }

  readonly calls = {
    media: async (taskId: string, attemptId: string, offer: CallMediaOffer) => {
      const credential = await this.requireCredential()
      const body = await Effect.runPromise(
        Schema.decodeUnknownEffect(CallMediaOfferSchema)(offer),
      )
      return await this.#request(
        `/gateway/v1/apps/tasks/${encodeURIComponent(taskId)}/attempts/${encodeURIComponent(attemptId)}/media`,
        { method: "POST", token: credential.token, body },
        CallMediaAnswerSchema,
      )
    },
  }

  readonly task: OuterTaskClient = {
    messageFile: (address, input = {}) =>
      this.#binaryContent(
        `/gateway/v1/apps/tasks/${encodeURIComponent(address.taskId)}/entries/${encodeURIComponent(address.entryId)}/files/${encodeURIComponent(address.sha256)}`,
        input,
      ),
    get: async (taskId: string): Promise<OuterTaskResult> => {
      const credential = await this.requireCredential()
      return await this.#request(
        `/gateway/v1/apps/tasks/${encodeURIComponent(taskId)}`,
        { method: "GET", token: credential.token },
        AppTaskResultSchema,
      )
    },
    authorizations: async (taskId, input = {}) => {
      const credential = await this.requireCredential()
      const query = new URLSearchParams()
      if (input.limit !== undefined) query.set("limit", String(input.limit))
      if (input.cursor != null)
        query.set("cursor", JSON.stringify(input.cursor))
      return await this.#request(
        `/gateway/v1/apps/tasks/${encodeURIComponent(taskId)}/authorizations?${query.toString()}`,
        { method: "GET", token: credential.token },
        TaskAuthorizationPageSchema,
      )
    },
    replyAuthorization: async (input) =>
      await this.interactions.reply(
        await Effect.runPromise(makeTaskAuthorizationReply(input)),
      ),

    command: async (taskId, input) =>
      await this.#taskCommand(taskId, "command", input),
    transcript: async (taskId: string) => {
      const credential = await this.requireCredential()
      return this.#request(
        `/gateway/v1/apps/tasks/${encodeURIComponent(taskId)}/transcript`,
        { method: "GET", token: credential.token },
        TaskTranscriptSchema,
      )
    },
    snapshot: async (taskId: string): Promise<TaskCommandSnapshot> => {
      const credential = await this.requireCredential()
      return await this.#request(
        `/gateway/v1/apps/tasks/${encodeURIComponent(taskId)}/snapshot`,
        { method: "GET", token: credential.token },
        TaskCommandSnapshotSchema,
      )
    },
  }

  readonly folders = {
    content: (
      folderId: string,
      path: string,
      input: {
        readonly signal?: AbortSignal
        readonly copy?: FolderCopySource
      } = {},
    ) => {
      const query = new URLSearchParams({ path })
      if (input.copy) appendFolderCopy(query, input.copy)
      return this.#binaryContent(
        `/gateway/v1/apps/folders/${encodeURIComponent(folderId)}/files/content?${query.toString()}`,
        input,
        FOLDER_FILE_MAX_READ_BYTES,
      )
    },
  }

  readonly evidence = {
    list: async (
      taskId: string,
      input: { limit?: number; cursor?: string } = {},
    ): Promise<OuterEvidencePage> => {
      const credential = await this.requireCredential()
      const query = new URLSearchParams()
      if (input.limit !== undefined) query.set("limit", String(input.limit))
      if (input.cursor) query.set("cursor", input.cursor)
      const suffix = query.size > 0 ? `?${query.toString()}` : ""
      return await this.#request(
        `/gateway/v1/apps/tasks/${encodeURIComponent(taskId)}/evidence${suffix}`,
        { method: "GET", token: credential.token },
        AppEvidencePageResultSchema,
      )
    },
    inspect: async (
      address: OuterEvidenceAddress,
      input: { signal?: AbortSignal } = {},
    ): Promise<OuterEvidenceInspection> => {
      const credential = await this.requireCredential()
      return await this.#request(
        pairedEvidencePath(address),
        {
          method: "GET",
          token: credential.token,
          signal: input.signal,
        },
        AppEvidenceInspectionResultSchema,
      )
    },
    content: (
      address: OuterEvidenceAddress,
      input: { signal?: AbortSignal } = {},
    ): Promise<OuterEvidenceContent> =>
      this.#binaryContent(`${pairedEvidencePath(address)}/content`, input),
  }

  async #binaryContent(
    path: string,
    input: { readonly signal?: AbortSignal },
    maxBytes: number = APP_EVIDENCE_ARTIFACT_MAX_BYTE_LENGTH,
  ): Promise<OuterEvidenceContent> {
    const credential = await this.requireCredential()
    return await this.#requestDecoded(
      path,
      { method: "GET", token: credential.token, signal: input.signal },
      (response) => this.#readBinaryContent(response, maxBytes),
    )
  }

  async #readBinaryContent(
    response: Response,
    maxBytes: number,
  ): Promise<OuterEvidenceContent> {
    if (!response.ok) {
      await parseGatewaySuccessResponse(response)
      throw new Error("Outer file content request failed")
    }
    const mediaType = (response.headers.get("content-type") ?? "")
      .split(";", 1)[0]!
      .trim()
    const declaredByteLength = Number(
      response.headers.get("content-length") ?? Number.NaN,
    )
    const dispositionHeader = response.headers.get("content-disposition") ?? ""
    const dispositionMatch = dispositionHeader.match(
      /^(inline|attachment); filename="([^"]+)"$/,
    )
    if (
      !mediaType ||
      !Number.isSafeInteger(declaredByteLength) ||
      declaredByteLength < 0 ||
      declaredByteLength > maxBytes ||
      !dispositionMatch?.[1] ||
      !dispositionMatch[2] ||
      !validDispositionFileName(dispositionMatch[2])
    ) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error("Outer file content headers were invalid")
    }
    let bytes: Uint8Array<ArrayBuffer>
    if (response.body) {
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let totalBytes = 0
      let completed = false
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) {
            completed = true
            break
          }
          totalBytes += value.byteLength
          if (totalBytes > declaredByteLength) {
            throw new Error("Outer file content exceeded declared length")
          }
          chunks.push(value)
        }
      } finally {
        if (!completed) {
          await reader.cancel().catch(() => undefined)
        }
        reader.releaseLock()
      }
      bytes = new Uint8Array(totalBytes)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
    } else {
      bytes = new Uint8Array(await response.arrayBuffer())
    }
    if (bytes.byteLength !== declaredByteLength) {
      throw new Error("Outer file content did not match its headers")
    }
    let blob: Blob | undefined
    return {
      bytes,
      get blob() {
        blob ??= new Blob([bytes], { type: mediaType })
        return blob
      },
      mediaType,
      byteLength: declaredByteLength,
      fileName: dispositionMatch[2],
      disposition: dispositionMatch[1] === "inline" ? "inline" : "attachment",
    }
  }

  readonly taskViews = {
    opened: async (taskId: string): Promise<void> => {
      await this.#withSharedRpcSocket(
        (socket) => socket.taskViews.opened(taskId),
        { retryOnClosed: true },
      )
    },
    subscribe: async (
      rootId: string,
      listener: OuterRootViewListener,
      options: OuterRootViewSubscribeOptions = {},
    ): Promise<OuterRootViewSubscription> => {
      const lifetime = await Effect.runPromise(this.#sessionLifetime.signal)
      const signal = options.signal
        ? AbortSignal.any([lifetime, options.signal])
        : lifetime
      let closed = false
      let socket: OuterAppSocket | undefined
      let reconnectTimer: ReturnType<typeof setTimeout> | undefined
      const reconnect = options.reconnect !== false
      const reconnectDelayMs = Math.max(0, options.reconnectDelayMs ?? 500)

      const scheduleReconnect = () => {
        if (
          closed ||
          !reconnect ||
          signal.aborted ||
          reconnectTimer !== undefined
        )
          return
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined
          if (closed || signal.aborted) return
          void connectRootView().catch((error) => {
            options.onError?.(error)
            scheduleReconnect()
          })
        }, reconnectDelayMs)
      }

      const connectRootView = async () => {
        const nextSocket = await this.connect({
          signal,
          onError: options.onError,
          onClose: (closedEvent) => {
            options.onClose?.(closedEvent)
            scheduleReconnect()
          },
        })
        if (closed || signal.aborted) {
          nextSocket.close(1000, "task view subscription closed")
          return
        }
        const previous = socket
        socket = nextSocket
        previous?.close(1000, "task view subscription reconnected")
        try {
          await nextSocket.taskViews.subscribe(rootId, listener)
        } catch (error) {
          if (socket === nextSocket) {
            socket = undefined
          }
          nextSocket.close(1000, "task view subscribe failed")
          throw error
        }
        if (closed || signal.aborted) {
          if (socket === nextSocket) {
            socket = undefined
          }
          nextSocket.close(1000, "task view subscription closed")
        }
      }

      const close = () => {
        if (closed) return
        closed = true
        signal.removeEventListener("abort", close)
        if (reconnectTimer !== undefined) {
          clearTimeout(reconnectTimer)
          reconnectTimer = undefined
        }
        const current = socket
        socket = undefined
        current?.close(1000, "task view subscription closed")
      }
      signal.addEventListener("abort", close, { once: true })
      if (signal.aborted) {
        close()
        return { close }
      }
      try {
        await connectRootView()
      } catch (error) {
        close()
        throw error
      }
      if (signal.aborted) close()
      return { close }
    },
  }

  readonly interactions = {
    list: async (): Promise<OuterInteractionListResult> =>
      await this.#withSharedRpcSocket(
        async (socket) => {
          const result = await socket.interactions.list()
          return Schema.decodeUnknownSync(AppInteractionListResultSchema)(
            result,
          )
        },
        { retryOnClosed: true },
      ),
    reply: async (
      input: RuntimeInteractionReplyInput,
    ): Promise<RuntimeInteractionReplyResult> =>
      await this.#withSharedRpcSocket(
        (socket) => socket.interactions.reply(input),
        { retryOnClosed: false },
      ),
  }

  #clearSharedRpcSocketIdleTimer(): void {
    if (this.#sharedRpcSocketIdleTimer !== undefined) {
      clearTimeout(this.#sharedRpcSocketIdleTimer)
      this.#sharedRpcSocketIdleTimer = undefined
    }
  }

  #scheduleSharedRpcSocketIdleClose(): void {
    this.#clearSharedRpcSocketIdleTimer()
    if (
      this.#sharedRpcSocket === undefined ||
      this.#sharedRpcSocketInFlight > 0
    )
      return
    const timer = setTimeout(() => {
      this.#sharedRpcSocketIdleTimer = undefined
      if (this.#sharedRpcSocketInFlight === 0) {
        this.#closeSharedRpcSocket("idle")
      }
    }, 60_000)
    if (
      typeof timer === "object" &&
      timer !== null &&
      "unref" in timer &&
      typeof timer.unref === "function"
    ) {
      timer.unref()
    }
    this.#sharedRpcSocketIdleTimer = timer
  }

  #closeSharedRpcSocket(reason: string): void {
    this.#clearSharedRpcSocketIdleTimer()
    const socket = this.#sharedRpcSocket
    this.#sharedRpcSocket = undefined
    socket?.close(1000, reason)
  }

  async #openSharedRpcSocket(): Promise<OuterAppSocket> {
    if (this.#sharedRpcSocket !== undefined) return this.#sharedRpcSocket
    if (this.#sharedRpcSocketOpening !== undefined)
      return await this.#sharedRpcSocketOpening
    let opened: OuterAppSocket | undefined
    let closedBeforeAssign = false
    const opening = this.connect({
      onClose: () => {
        if (opened === undefined) {
          closedBeforeAssign = true
          return
        }
        if (this.#sharedRpcSocket === opened) {
          this.#sharedRpcSocket = undefined
          this.#clearSharedRpcSocketIdleTimer()
        }
      },
    }).then((socket) => {
      opened = socket
      if (!closedBeforeAssign) {
        this.#sharedRpcSocket = socket
      }
      return socket
    })
    this.#sharedRpcSocketOpening = opening
    try {
      return await opening
    } finally {
      if (this.#sharedRpcSocketOpening === opening) {
        this.#sharedRpcSocketOpening = undefined
      }
    }
  }

  async #withSharedRpcSocket<T>(
    run: (socket: OuterAppSocket) => Promise<T>,
    options: { readonly retryOnClosed: boolean },
  ): Promise<T> {
    this.#clearSharedRpcSocketIdleTimer()
    this.#sharedRpcSocketInFlight += 1
    try {
      const reused = this.#sharedRpcSocket !== undefined
      const socket = await this.#openSharedRpcSocket()
      try {
        return await run(socket)
      } catch (error) {
        const closedBeforeSend =
          error instanceof Error &&
          error.message === "Outer app socket is closed"
        const shouldRetry =
          reused &&
          (closedBeforeSend ||
            (options.retryOnClosed && this.#sharedRpcSocket !== socket))
        if (!shouldRetry) throw error
        if (this.#sharedRpcSocket === socket) {
          this.#sharedRpcSocket = undefined
        }
        socket.close(1000, "reconnecting")
        const fresh = await this.#openSharedRpcSocket()
        return await run(fresh)
      }
    } finally {
      this.#sharedRpcSocketInFlight -= 1
      this.#scheduleSharedRpcSocketIdleClose()
    }
  }

  async connect(options: OuterSocketOptions = {}): Promise<OuterAppSocket> {
    const lifetime = await Effect.runPromise(this.#sessionLifetime.signal)
    options = {
      ...options,
      signal: options.signal
        ? AbortSignal.any([lifetime, options.signal])
        : lifetime,
    }
    const credential = await this.requireCredential()
    const managed = credential.managedWorkloadCredential
    if (managed) {
      const url = new URL("/gateway/v1/apps/socket", this.#gateway)
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
      return await OuterAppSocket.connect({
        url: url.toString(),
        exchangeTicket: async (signal) => {
          const response = await Effect.runPromise(
            this.#managedSessions.socket(managed),
            { signal },
          )
          if (!response.socketTicket)
            throw new Error(
              "Managed app session exchange returned no socket ticket",
            )
          return response.socketTicket.ticket
        },
        webSocketFactory: this.#config.webSocketFactory,
        options,
      })
    }
    const fleet = credential.fleet
    if (fleet) {
      return await this.#onReachableFleetContact(
        credential,
        async (contact) => {
          const url = new URL("/gateway/v1/apps/socket", contact.origin)
          url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
          return await OuterAppSocket.connect({
            url: url.toString(),
            exchangeTicket: async (signal) => {
              const response = await this.#exchangeComputerLocalSession(
                contact,
                fleet.grant,
                signal,
                "socket",
              )
              if (!response.socketTicket)
                throw new Error("Fleet socket exchange returned no ticket.")
              return response.socketTicket.ticket
            },
            webSocketFactory: this.#config.webSocketFactory,
            options,
          })
        },
      )
    }
    throw this.#unpairedFleetCredential()
  }

  readonly tools = {
    registerProvider: async (
      input: OuterToolProviderRegistration,
      options: OuterSocketOptions = {},
    ) => {
      const socket = await this.connect(options)
      try {
        return await socket.tools.registerProvider(input)
      } catch (error) {
        socket.close(1000, "provider registration failed")
        throw error
      }
    },
    serve: async (
      input: OuterToolServeInput,
      options: OuterSocketOptions = {},
    ): Promise<OuterAppSocket> => {
      const socket = await this.connect(options)
      try {
        await socket.tools.serve(input)
        return socket
      } catch (error) {
        socket.close(1000, "tool serve failed")
        throw error
      }
    },
  }

  async runtimeAsync(): Promise<OuterRuntimeSocketClient> {
    await this.#followGatewayPointer()
    await this.requireCredential()
    return this.#runtimeClient
  }

  async dispose(): Promise<void> {
    this.#closeSharedRpcSocket("disposed")
    await Effect.runPromise(this.#sessionLifetime.close)
    await Effect.runPromise(this.#managedSessions.clear)
    await Effect.runPromise(this.#computerSessions.clear)
    await this.#runtimeClient.dispose()
  }

  async #sessionSignal(signal?: AbortSignal): Promise<AbortSignal> {
    const lifetime = await Effect.runPromise(this.#sessionLifetime.signal)
    const combined = signal ? AbortSignal.any([lifetime, signal]) : lifetime
    return combined
  }

  async #exchangeManagedSession(
    input: FleetSessionExchangeRequest,
    signal: AbortSignal,
  ): Promise<FleetSessionExchangeResponse> {
    const request = await Effect.runPromise(
      Schema.decodeUnknownEffect(FleetSessionExchangeRequestSchema)(input, {
        onExcessProperty: "error",
      }),
    )
    if (request.principalKind !== "managed_workload")
      throw this.#unpairedFleetCredential()
    return await this.#request(
      FLEET_SESSION_EXCHANGE_PATH,
      { method: "POST", body: request, signal },
      FleetSessionExchangeResponseSchema,
    )
  }

  #unpairedFleetCredential() {
    return makeFleetTransportError({
      message:
        "A paired device requires its fleet grant and device proof signer.",
      outcome: {
        failureClass: "definitive",
        retryPermitted: false,
        originFallbackPermitted: false,
        discriminator: "fleet_credential_required",
      },
    })
  }

  async requireCredential(): Promise<OuterAppCredential> {
    const credential = await this.#store.get()
    if (!credential?.token) {
      throw new Error("Outer app is not paired")
    }
    if (
      credential.managedWorkloadCredential ||
      credential.token.startsWith(MANAGED_WORKLOAD_CREDENTIAL_TOKEN_PREFIX)
    ) {
      const managed =
        credential.managedWorkloadCredential ??
        (await Effect.runPromise(
          decodeManagedWorkloadCredentialToken(credential.token),
        ))
      if (managed.payload.appId !== this.#config.app.id)
        throw new Error("Managed workload credential belongs to another app")
      const response = await Effect.runPromise(
        this.#managedSessions.http(managed),
      )
      return {
        ...credential,
        token: response.token,
        managedWorkloadCredential: managed,
      }
    }
    if (
      !credential.fleet ||
      !this.#deviceSigner() ||
      credential.fleet.grant.payload.appId !== this.#config.app.id
    )
      throw this.#unpairedFleetCredential()
    return credential
  }

  async get<S extends Schema.Decoder<OuterBoundaryValue>>(
    path: string,
    schema: S,
    options?: { signal?: AbortSignal },
  ): Promise<S["Type"]> {
    const credential = await this.requireCredential()
    return await this.#request(
      path,
      {
        method: "GET",
        token: credential.token,
        signal: options?.signal,
      },
      schema,
    )
  }

  async post<S extends Schema.Decoder<OuterBoundaryValue>>(
    path: string,
    body: OuterBoundaryValue,
    schema: S,
    options?: { signal?: AbortSignal },
  ): Promise<S["Type"]> {
    const credential = await this.requireCredential()
    return await this.#request(
      path,
      {
        method: "POST",
        token: credential.token,
        body,
        signal: options?.signal,
      },
      schema,
    )
  }

  async patch<S extends Schema.Decoder<OuterBoundaryValue>>(
    path: string,
    body: OuterBoundaryValue,
    schema: S,
    options?: { signal?: AbortSignal },
  ): Promise<S["Type"]> {
    const credential = await this.requireCredential()
    return await this.#request(
      path,
      {
        method: "PATCH",
        token: credential.token,
        body,
        signal: options?.signal,
      },
      schema,
    )
  }

  async #taskCommand(
    taskId: string,
    action: "command",
    body: AppTaskCommandInput,
  ): Promise<OuterTaskCommandResult> {
    const credential = await this.requireCredential()
    const path = `/gateway/v1/apps/tasks/${encodeURIComponent(taskId)}/${action}`
    return await this.#request(
      path,
      { method: "POST", token: credential.token, body },
      AppTaskCommandResultSchema,
    )
  }

  #createRuntimeClient(): OuterRuntimeSocketClient {
    return createOuterRuntimeSocketClient({
      baseUrl: this.#gateway,
      connectRuntimeCommandSocket: async (options) => {
        const credential = await this.requireCredential()
        const connector =
          this.#config.connectRuntimeCommandSocket ??
          connectRuntimeCommandSocket
        if (!credential.fleet || credential.managedWorkloadCredential)
          return await connector(options)
        const grant = credential.fleet.grant
        return await this.#onReachableFleetContact(
          credential,
          async (contact) => {
            const session = await this.#exchangeComputerLocalSession(
              contact,
              grant,
              undefined,
              "socket",
              "runtime.lease",
            )
            return await connector({
              ...options,
              baseUrl: contact.origin,
              authToken: session.token,
            })
          },
        )
      },
      fetch: this.#fetch,
      shellMode: "desktop",
      webSocketFactory: this.#config.webSocketFactory,
      clientKind: this.#config.app.id,
      origin: `app://${this.#config.app.id}`,
      resolveAuthToken: async () => {
        const credential = await this.requireCredential()
        return credential.managedWorkloadCredential
          ? (
              await Effect.runPromise(
                this.#managedSessions.runtime(
                  credential.managedWorkloadCredential,
                ),
              )
            ).token
          : credential.token
      },
      runtimeLeasePath: "/gateway/v1/apps/runtime/lease",
    })
  }

  async #resetRuntimeClient(): Promise<void> {
    const previous = this.#runtimeClient
    this.#runtimeClient = this.#createRuntimeClient()
    await previous.dispose()
  }

  /**
   * Re-resolves the gateway pointer and rebinds the surface when the
   * gateway relocated — clients follow the substrate, no reconfiguration.
   */
  async #followGatewayPointer(): Promise<void> {
    if ((await this.#store.get())?.fleet) return
    const pointer = this.#pointer
    if (!pointer) return
    const pending = this.#followingPointer
    if (pending) {
      await pending
      return
    }
    const follow = (async () => {
      let resolved: string | null | undefined
      try {
        resolved = await pointer.resolve()
      } catch {
        // Discovery degraded: keep the last known gateway.
        return
      }
      const next = normalizeOptionalString(resolved)
      if (!next || next === this.#gateway) return
      this.#gateway = next
      await this.#resetRuntimeClient()
    })()
    this.#followingPointer = follow
    try {
      await follow
    } finally {
      this.#followingPointer = undefined
    }
  }

  async #productPluginLifecycleCommand(
    pluginId: string,
    action: "install" | "uninstall" | "enable" | "disable",
    input: OuterProductPluginLifecycleCommandInput,
  ): Promise<OuterProductPluginLifecycleMutation> {
    const credential = await this.requireCredential()
    return await this.#request(
      `/gateway/v1/apps/product-plugins/${encodeURIComponent(pluginId)}/${action}`,
      {
        method: "POST",
        token: credential.token,
        body: {
          schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
          ...input,
        },
      },
      ProductPluginLifecycleMutationResultSchema,
    )
  }

  #deviceSigner() {
    return this.#config.signProofBytes
  }

  #fleetPrincipal(credential: OuterAppCredential): FleetEndpointPrincipal {
    return credential.managedWorkloadCredential
      ? {
          kind: "managed_workload",
          issuerComputer:
            credential.managedWorkloadCredential.payload.issuerComputer,
        }
      : { kind: "fleet_device" }
  }

  #endpointResolver(
    credential: OuterAppCredential,
  ): FleetEndpointResolver | null {
    if (credential.managedWorkloadCredential)
      return makeManagedWorkloadEndpointResolver({
        issuerComputer:
          credential.managedWorkloadCredential.payload.issuerComputer,
        origin: this.#gateway,
      })
    if (!credential.fleet) return null
    if (this.#config.endpointResolver) return this.#config.endpointResolver
    return makeFleetRosterEndpointResolver({
      roster: credential.fleet.roster,
      clientPolicy: this.#config.entryPolicy,
      authoringAuthorityComputer:
        this.#config.authoringAuthorityComputer ??
        credential.fleet.trust.issuerComputer,
      pairedEntry: {
        computer: credential.fleet.trust.issuerComputer,
        origin: this.#gateway,
      },
    })
  }

  async #automaticFleetPlan(
    path: string,
    input: OuterAppRequestInput,
  ): Promise<OuterFleetRequestPlan | undefined> {
    if (
      !input.token ||
      input.origin !== undefined ||
      !path.startsWith("/gateway/v1/apps/") ||
      /^\/gateway\/v1\/apps\/pair(?:\/|$)/u.test(path)
    )
      return undefined
    const credential = await this.#store.get()
    if (!credential?.fleet || credential.managedWorkloadCredential)
      return undefined
    const matched = classifyFleetVirtualEndpointRoute(
      input.method,
      path.split("?")[0] ?? path,
    )
    if (
      !matched ||
      !matched.classification.principalModes.includes("fleet_device")
    )
      throw makeFleetTransportError({
        message: "The requested operation is not a paired fleet-device route.",
        outcome: {
          failureClass: "definitive",
          retryPermitted: false,
          originFallbackPermitted: false,
          discriminator: "unclassified_route",
        },
      })
    return await this.#fleetRequestPlan({
      credential,
      operationClass:
        matched.classification.routeClass === "seat_mutation"
          ? "seat_mutation"
          : "read",
      effectOnce: false,
      signal: input.signal,
    })
  }

  async #onReachableFleetContact<A>(
    credential: OuterAppCredential,
    open: (contact: FleetEndpointContact) => Promise<A>,
  ): Promise<A> {
    const resolver = this.#endpointResolver(credential)
    if (resolver === null)
      throw new Error("A signed fleet credential is required.")
    const resolution = await Effect.runPromise(
      resolver({
        principal: this.#fleetPrincipal(credential),
        operationClass: "read",
        effectOnce: false,
      }),
    )
    const contacts = resolution.fallbackAllowed
      ? [resolution.contact, ...resolution.fallbackContacts]
      : [resolution.contact]
    let failure: unknown = undefined
    for (const [index, contact] of contacts.entries()) {
      try {
        return await open(contact)
      } catch (cause) {
        failure = cause
        const remaining = index < contacts.length - 1
        if (
          !remaining ||
          !this.#fleetTransportError(cause, true, true, false).outcome
            .originFallbackPermitted
        )
          break
      }
    }
    throw failure
  }

  async #fleetRequestPlan(
    input: OuterFleetOperationInput,
  ): Promise<OuterFleetRequestPlan | undefined> {
    const resolver = input.resolver ?? this.#endpointResolver(input.credential)
    if (resolver === null) return undefined
    const resolution = await Effect.runPromise(
      resolver({
        principal: this.#fleetPrincipal(input.credential),
        operationClass: input.operationClass,
        effectOnce: input.effectOnce,
        requiredEntryComputer: input.requiredEntryComputer,
      }).pipe(
        Effect.mapError((error) =>
          makeFleetTransportError({
            message: `Fleet endpoint resolution refused: ${error.code}`,
            outcome: {
              failureClass: "definitive",
              retryPermitted: error.retryable,
              originFallbackPermitted: false,
              discriminator: error.code,
            },
            cause: error,
          }),
        ),
      ),
    )
    const contacts = [resolution.contact, ...resolution.fallbackContacts]
    return {
      effectOnce: input.effectOnce,
      attempts: contacts.map((contact) => ({
        contact,
        prepare: () => this.#prepareFleetAttempt(input, contact),
      })),
    }
  }

  async #prepareFleetAttempt(
    input: OuterFleetOperationInput,
    contact: FleetEndpointContact,
  ): Promise<OuterPreparedFleetAttempt> {
    const credential = input.credential
    const fleet = credential.fleet
    if (
      credential.managedWorkloadCredential !== undefined ||
      fleet === undefined
    )
      return { token: credential.token, headers: {}, computerSession: false }
    if (this.#deviceSigner() === undefined) {
      throw makeFleetTransportError({
        message:
          "Fleet origin selection requires a device proof signer to exchange a computer-local session.",
        outcome: {
          failureClass: "definitive",
          retryPermitted: false,
          originFallbackPermitted: false,
          discriminator: "device_signer_required",
        },
      })
    }
    const token = (
      await Effect.runPromise(
        this.#computerSessions.sessionFor(contact, fleet.grant, input.signal),
      )
    ).token
    return { token, headers: {}, computerSession: true }
  }

  /** Marks a signer rejection so it is surfaced as a definitive device
   * failure instead of a retryable pre-delivery transport failure. */
  #guardedDeviceSigner(
    signer: NonNullable<OuterAppMakeConfig["signProofBytes"]>,
  ) {
    return (bytes: Uint8Array) =>
      signer(bytes).pipe(
        Effect.mapError((cause) => new OuterDeviceSignerFailure({ cause })),
      )
  }

  async #exchangeComputerLocalSession(
    contact: FleetEndpointContact,
    grant: SignedFleetAppGrant,
    signal: AbortSignal | undefined,
    transportClass: "http" | "socket" = "http",
    requiredScope: SignedFleetAppGrant["payload"]["scopes"][number] = grant
      .payload.scopes[0] ?? "user.read",
  ): Promise<FleetSessionExchangeResponse> {
    const signer = this.#deviceSigner()
    if (signer === undefined)
      throw makeFleetTransportError({
        message: "Fleet session exchange requires a device proof signer.",
        outcome: {
          failureClass: "definitive",
          retryPermitted: false,
          originFallbackPermitted: false,
          discriminator: "device_signer_required",
        },
      })
    const lifetime = await Effect.runPromise(
      fleetDeviceProofLifetime(
        new Date().toISOString(),
        grant.payload.expiresAt,
      ),
    )
    const request = await Effect.runPromise(
      buildFleetDeviceSessionExchange({
        body: {
          schemaVersion: FLEET_SESSION_EXCHANGE_SCHEMA_VERSION,
          principalKind: "fleet_device",
          grant,
          transportClass,
          requiredScope,
          targetSpace: null,
        },
        entryComputer: contact.computer,
        proofId: createRequestId("proof"),
        nonce: createRequestId("nonce"),
        issuedAt: lifetime.issuedAt,
        expiresAt: lifetime.expiresAt,
        signProofBytes: this.#guardedDeviceSigner(signer),
      }).pipe(Effect.mapError(classifyFleetDeviceProofFailure)),
    )
    const response = await this.#request(
      FLEET_SESSION_EXCHANGE_PATH,
      { method: "POST", body: request, origin: contact.origin, signal },
      FleetSessionExchangeResponseSchema,
    )
    const session = response.signedSession.payload
    if (
      session.principalKind !== "fleet_device" ||
      session.grantPayloadDigest !== grant.payloadDigest ||
      session.issuerComputer.computerId !== contact.computer.computerId ||
      session.transportClass !== transportClass
    )
      throw makeFleetTransportError({
        message:
          "The exchanged session changed its computer, grant or transport.",
        outcome: {
          failureClass: "definitive",
          retryPermitted: false,
          originFallbackPermitted: false,
          discriminator: "session_substituted",
        },
      })
    return response
  }

  #fleetTransportError(
    cause: unknown,
    effectOnce: boolean,
    fallbackAllowed: boolean,
    delivered: boolean,
  ): OuterFleetTransportError {
    if (cause instanceof OuterFleetTransportError) return cause
    if (Schema.isSchemaError(cause))
      return makeFleetTransportError({
        message: "The fleet response failed its declared schema.",
        outcome: {
          failureClass: "definitive",
          retryPermitted: false,
          originFallbackPermitted: false,
          discriminator: "invalid_fleet_response",
        },
      })
    if (cause instanceof FleetComputerSessionExchangeError) {
      if (cause.code === "session_substituted")
        return makeFleetTransportError({
          message: `Computer ${cause.computer.computerId} substituted the exchanged computer-local session.`,
          outcome: {
            failureClass: "definitive",
            retryPermitted: false,
            originFallbackPermitted: false,
            discriminator: "session_substituted",
          },
          cause,
        })
      return this.#fleetTransportError(
        cause.cause,
        effectOnce,
        fallbackAllowed,
        false,
      )
    }
    const outcome = classifyFleetTransportOutcome({
      cause,
      effectOnce,
      fallbackAllowed: fallbackAllowed && effectOnce,
      delivered,
    })
    return makeFleetTransportError({
      message:
        cause instanceof Error ? cause.message : "Outer fleet transport failed",
      outcome,
      cause,
    })
  }

  /**
   * One origin's attempt. A computer-local session the computer no longer honors is
   * dropped and exchanged once more before the refusal is surfaced; nothing
   * else is retried here.
   */
  async #attemptFleetRequest<A>(
    path: string,
    input: OuterAppRequestInput,
    decode: (response: Response) => Promise<A>,
    attempt: OuterFleetRequestAttempt,
    effectOnce: boolean,
    fallbackAllowed: boolean,
    sessionRenewed = false,
  ): Promise<OuterFleetAttemptResult<A>> {
    let prepared: OuterPreparedFleetAttempt | undefined
    let delivered = false
    try {
      throwIfAborted(input.signal)
      prepared = await attempt.prepare()
      const response = await this.#response(path, {
        ...input,
        token: prepared.token,
        headers: { ...input.headers, ...prepared.headers },
        origin: attempt.contact.origin,
      })
      delivered = true
      return {
        kind: "decoded",
        value: await decode(response),
      }
    } catch (cause) {
      const error = this.#fleetTransportError(
        cause,
        effectOnce,
        fallbackAllowed,
        delivered || cause instanceof OuterGatewayResponseError,
      )
      if (
        prepared?.computerSession === true &&
        !sessionRenewed &&
        fleetOutcomeRejectsComputerSession(error.outcome)
      ) {
        await Effect.runPromise(
          this.#computerSessions.invalidate(attempt.contact.computer),
        )
        return await this.#attemptFleetRequest(
          path,
          input,
          decode,
          attempt,
          effectOnce,
          fallbackAllowed,
          true,
        )
      }
      return { kind: "failed", error }
    }
  }

  /**
   * Fleet-planned operations carry JSON bodies only, so every attempt is
   * replayable byte for byte at another origin; non-replayable (stream or
   * form) bodies never receive a fleet plan.
   */
  async #request<S extends Schema.Decoder<OuterBoundaryValue>>(
    path: string,
    input: OuterAppRequestInput,
    schema: S,
  ): Promise<S["Type"]> {
    return await this.#requestDecoded(path, input, async (response) =>
      Schema.decodeUnknownSync(schema)(
        await parseGatewaySuccessResponse(response),
        { onExcessProperty: "error" },
      ),
    )
  }

  async #requestDecoded<A>(
    path: string,
    input: OuterAppRequestInput,
    decode: (response: Response) => Promise<A>,
  ): Promise<A> {
    input = { ...input, signal: await this.#sessionSignal(input.signal) }
    const fleet = input.fleet ?? (await this.#automaticFleetPlan(path, input))
    if (fleet === undefined) {
      return await decode(await this.#response(path, input))
    }
    const replaySafe = fleet.effectOnce || input.method === "GET"
    for (const [index, attempt] of fleet.attempts.entries()) {
      const remaining = index < fleet.attempts.length - 1
      const outcome = await this.#attemptFleetRequest(
        path,
        input,
        decode,
        attempt,
        replaySafe,
        remaining,
      )
      if (outcome.kind === "decoded") return outcome.value
      if (
        replaySafe &&
        outcome.error.outcome.originFallbackPermitted &&
        remaining
      )
        continue
      throw outcome.error
    }
    throw makeFleetTransportError({
      message: "Fleet endpoint resolution produced no origin to contact.",
      outcome: {
        failureClass: "definitive",
        retryPermitted: false,
        originFallbackPermitted: false,
        discriminator: "no_available_entry",
      },
    })
  }

  async #response(
    path: string,
    input: OuterAppRequestInput,
  ): Promise<Response> {
    input = { ...input, signal: await this.#sessionSignal(input.signal) }
    await this.#followGatewayPointer()
    if (
      input.token &&
      input.origin === undefined &&
      path.startsWith("/gateway/v1/apps/") &&
      !/^\/gateway\/v1\/apps\/pair(?:\/|$)/u.test(path)
    ) {
      const credential = await this.#store.get()
      if (credential?.fleet && !credential.managedWorkloadCredential) {
        const matched = classifyFleetVirtualEndpointRoute(
          input.method,
          path.split("?")[0] ?? path,
        )
        if (
          !matched ||
          !matched.classification.principalModes.includes("fleet_device")
        )
          throw makeFleetTransportError({
            message:
              "The requested operation is not a paired fleet-device route.",
            outcome: {
              failureClass: "definitive",
              retryPermitted: false,
              originFallbackPermitted: false,
              discriminator: "unclassified_route",
            },
          })
        const resolver = this.#endpointResolver(credential)
        if (resolver === null)
          throw new Error("Fleet endpoint authority is unavailable.")
        const resolution = await Effect.runPromise(
          resolver({
            principal: { kind: "fleet_device" },
            operationClass:
              matched.classification.routeClass === "seat_mutation"
                ? "seat_mutation"
                : "read",
            effectOnce: false,
          }),
        )
        const session = await Effect.runPromise(
          this.#computerSessions.sessionFor(
            resolution.contact,
            credential.fleet.grant,
            input.signal,
          ),
        )
        input = {
          ...input,
          origin: resolution.contact.origin,
          token: session.token,
        }
      }
    }
    const headers = new Headers(input.headers)
    const FormDataCtor = globalThis.FormData
    const requestBody = input.body
    const formData =
      FormDataCtor !== undefined && requestBody instanceof FormDataCtor
        ? requestBody
        : undefined
    if (requestBody !== undefined && formData === undefined) {
      headers.set("content-type", "application/json")
    }
    if (input.token) {
      headers.set("authorization", `Bearer ${input.token}`)
    }
    const body =
      requestBody === undefined
        ? undefined
        : (formData ?? JSON.stringify(requestBody))
    throwIfAborted(input.signal)
    const response = await this.#fetch(
      new URL(path, input.origin ?? this.#gateway),
      {
        method: input.method,
        headers,
        body,
        redirect: "error",
        signal: input.signal,
      },
    )
    throwIfAborted(input.signal)
    return response
  }
}
