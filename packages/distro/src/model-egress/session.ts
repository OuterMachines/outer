import {
  managedModelEndpoint,
  managedProviderDenial,
} from "@outer/gate/contracts/managed-policy"
import type { ResolvedManagedPolicy } from "#outer/managed-policy/managed-policy"
import {
  usageState,
  observeUsageBytes,
  observeUsageMessage,
  usageObservation,
  type UsageState,
} from "#outer/model-egress/usage-extractor"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { usageLimitResetsAt } from "#outer/model-egress/usage-limit"
import { DISK_FULL_DETAIL, diskIsFull } from "#outer/database/disk-full"
import type { HeldAccount } from "#outer/model-egress/held-accounts"
import {
  makeBearerExchange,
  protectExchangedCredentials,
  type BearerExchangeDeclaration,
  type BearerExchangeHold,
} from "#outer/model-egress/bearer-exchange"
import { createHash } from "node:crypto"
import { isIP } from "node:net"
import type {
  ExecutionCredentialRef,
  ExecutionCredentialScope,
  ExecutionProviderAuthProfile,
} from "@outer/gate/contracts/execution-credentials"
import { ExecutionCredentialScopeSchema } from "@outer/gate/contracts/execution-credentials"
import {
  type RunnerError,
  RunnerErrorSchema,
  type RunnerHostRpcRequest,
} from "@outer/invocation-runtime-protocol"
import { runnerProtocolError } from "@outer/invocation-runtime-protocol/codec"
import {
  OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER,
  OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
  type ProcessorModelTransportEvent,
  type ProcessorModelTransportGrantView,
} from "@outer/processor"
import {
  AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
  decodeModelEgressCallReceipt,
  decodeModelEgressRoutePolicy,
  type ModelEgressAttemptRelationship,
  type ModelEgressAttemptTicket,
  type ModelEgressCaller,
  type ModelEgressCallGrant,
  type ModelEgressCallOutcome,
  type ModelEgressCallReceipt,
  type ModelEgressDestinationClass,
  type FrozenProcessorHarnessEgressRoutes,
  harnessEgressServiceRoute,
  type ModelEgressMetering,
  type ModelEgressOperation,
  modelEgressRequestTargetRule,
  type ModelEgressPurpose,
  type ModelEgressRequestTargetRule,
  type ModelEgressRoutePolicy,
  type ModelEgressServiceRoute,
  type ModelEgressSettlement,
  type ModelEgressUsageObservation,
  ORIGINLESS_ROUTE_RELATIVE_SCHEMA_VERSION,
} from "@outer/services/model"
import type {
  NormalizedModelGraph,
  NormalizedModelRoute,
} from "@outer/services/model-graph"
import type { ModelListPrice } from "@outer/services/processor"
import type { ResourceMeterServiceApi } from "@outer/services/resource-accounting"
import {
  decodeRunnerRpcRequestPayload,
  MODEL_TRANSPORT_PROTOCOL_VERSION,
  type RunnerRpcRequestPayloadByMethod,
  type RunnerRpcResponseResultByMethod,
  type RunnerHostModelTransportOpenPayload,
  type RunnerHostModelTransportOpenResult,
} from "@outer/services/sandbox"
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Predicate,
  Schedule,
  Schema,
  Semaphore,
  type Types,
} from "effect"
import type { HostCredentialAuthorityApi } from "#outer/credentials/host-credential-authority"
import {
  fetchViaRemoteRoomBridge,
  isRemoteRoomCredentialRef,
} from "#outer/spaces/shared-rooms/room-member-bridge"
import type { SpendExecutionCredentialGrantInput } from "#outer/credentials/host-credential-authority"
import type {
  ChosenProviderConnection,
  ProviderCredentialCatalogApi,
} from "#outer/credentials/provider-credential-catalog"
import type {
  CredentialPricing,
  CredentialPricingLookup,
} from "#outer/model-egress/credential-pricing"
import type { ModelBudgetRefusalCode } from "#outer/model-egress/budget-refusal"
import {
  type ModelSpendingBudget,
  spendingBudgetUsedUp,
  treeBudgetUsedUp,
} from "#outer/model-egress/spending-budget"
import type {
  ProviderCredentialFreshnessApi,
  ProviderCredentialFreshnessError,
  ProviderOAuthCredential,
} from "#outer/credentials/provider-credential-freshness"
import type { GatewayProviderAuthCredential } from "#outer/gateway/http/types"
import type { RunnerHostRpcStreamEmitter } from "#outer/task/invocation/runtime/place-runner-service"
import type {
  AuthorizedModelEgressConnectionPoolApi,
  AuthorizedModelEgressFetch,
} from "#outer/model-egress/connection-pool"
import {
  type BodiedEgressCallMeter,
  type EgressCallBody,
  bodiedEgressCallMeter,
  revealScopedCredential,
} from "#outer/egress/egress-call"
import { RESOURCE_ACCOUNTING_SCHEMA_VERSION } from "@outer/services/resource-accounting"
import * as Crypto from "@outer/utils/crypto"

type TransportMethod =
  | "host.model_transport.open"
  | "host.model_transport.send"
  | "host.model_transport.half_close"
  | "host.model_transport.close"

type TransportOpener = "processor" | "refreshed"

function isTransportMethod(method: string): method is TransportMethod {
  return (
    method === "host.model_transport.open" ||
    method === "host.model_transport.send" ||
    method === "host.model_transport.half_close" ||
    method === "host.model_transport.close"
  )
}

type TransportEventDraft = ProcessorModelTransportEvent extends infer Event
  ? Event extends ProcessorModelTransportEvent
    ? Omit<Event, "streamId" | "sequence">
    : never
  : never

type TransportMetrics = {
  readonly streamId: string
  readonly transport: "http" | "websocket"
  readonly openedAt: string
  nextSequence: number
}

type TransportState = {
  readonly metrics: TransportMetrics
  readonly abortController: AbortController
  readonly emit: RunnerHostRpcStreamEmitter
  readonly call: AuthorizedModelEgressCallState
  readonly ticket: ModelEgressAttemptTicket
  readonly requestTarget: string
  readonly normalizedRequestTarget: string
  readonly metering: ModelEgressMetering
  readonly charged: ChargedConnection
  readonly meter: BodiedEgressCallMeter
  readonly usage: UsageState
  readonly responseReactions: Array<Effect.Effect<void>>
  readonly credentialExchange: boolean
  finalization?: Deferred.Deferred<
    RunnerHostModelTransportOpenResult,
    RunnerError
  >
  readonly terminalPromise: Promise<void>
  readonly resolveTerminal: () => void
  readonly rejectTerminal: (cause: unknown) => void
  requestBodyController?: ReadableStreamDefaultController<Uint8Array>
  readonly requestBodyDrainWaiters: Array<() => void>
  websocket?: WebSocket
  deadlineTimer?: ReturnType<typeof setTimeout>
  stopFenceWatch?: () => void
  fenceCheckInFlight: boolean
  fenceCheckAgain: boolean
  leaseLost: boolean
  deadlineExceeded: boolean
  terminal: boolean
  budgetFailure?: RunnerError
  outcome?: ModelEgressCallOutcome
  status?: number
}

function providerAnswered(input: {
  readonly state: TransportState
  readonly outcome: ModelEgressCallOutcome
  readonly usage: ModelEgressUsageObservation | undefined
}) {
  if (
    input.state.credentialExchange ||
    input.outcome !== "completed" ||
    input.state.usage.failedResponseObserved
  )
    return false
  const status = input.state.status
  return status === undefined
    ? input.state.metrics.transport === "websocket" && input.usage !== undefined
    : status >= 200 && status < 300
}

type ModelEgressCallAttempt = {
  readonly streamId: string
  readonly transport: "http" | "websocket"
  readonly outcome: ModelEgressCallOutcome
  readonly metering: ModelEgressMetering
  readonly usage: ModelEgressUsageObservation | undefined
  readonly status: number | null
  readonly openedAt: string
  readonly firstByteAt: string | null
  readonly closedAt: string
  readonly request: EgressCallBody
  readonly response: EgressCallBody
  readonly debitRefs: ReadonlyArray<string>
}

type AuthorizedRoute = {
  readonly accessProviderId: string
  readonly routeId: string
  readonly baseUrl: string
  readonly base: URL
  readonly basePath: string
  readonly destinationClass: ModelEgressDestinationClass
  readonly unixSocketPath?: string
  readonly credentialProviderId: string
  readonly credentialType: ExecutionProviderAuthProfile["credentialType"]
  readonly connectionPersonId: string
  readonly credentialBindingId: string
  readonly credentialLineageId: string
  readonly credentialRef: ExecutionCredentialRef
  readonly policy: ModelEgressRoutePolicy
  readonly credentialKinds?: ModelEgressServiceRoute["credentialKinds"]
  readonly credentialPresentation?: ModelEgressServiceRoute["credentialPresentation"]
  readonly requiredHeaders?: ModelEgressServiceRoute["requiredHeaders"]
}

type CredentialAuthorizedRoute = AuthorizedRoute & {
  readonly credential: GatewayProviderAuthCredential
}

type ChargedConnection = Pick<
  AuthorizedRoute,
  "connectionPersonId" | "credentialProviderId" | "credentialType"
>

export type AuthorizedModelEgressCallState = {
  readonly budgetKey: string
  readonly grant: ModelEgressCallGrant
  readonly attemptTickets: Map<number, ModelEgressAttemptTicket>
  readonly usedTicketIds: Set<string>
  readonly attempts: ModelEgressCallAttempt[]
  semanticTurnReservationActive: boolean
  settled: boolean
  usageLimitResetsAt?: string
}

export type ModelEgressResponseObserver = {
  readonly eventTypes: ReadonlyArray<string>
  readonly event: (
    streamId: string,
    event: Schema.Json,
  ) => Effect.Effect<void> | undefined
  readonly ended: (streamId: string, clean: boolean) => Effect.Effect<void>
}

export type ModelEgressFence = {
  readonly current: () => Effect.Effect<boolean, Error>
  readonly changes: (wake: () => void) => () => void
}

export type AuthorizedModelEgressCallRegistry = Map<
  string,
  AuthorizedModelEgressCallState
>

export type AuthorizedModelEgressSettlementInput = {
  /**
   * Semantic calls that reached a provider terminal error over an otherwise
   * successful physical transport. Their call receipts settle as failed and
   * do not require provider usage.
   */
  readonly failedSemanticRequestIds?: ReadonlyArray<string>
}

export interface AuthorizedModelEgressSession {
  readonly handles: (method: string) => method is TransportMethod
  readonly prepare: () => Effect.Effect<void, RunnerError>
  readonly handle: (
    request: Pick<RunnerHostRpcRequest, "method" | "payload">,
    stream: RunnerHostRpcStreamEmitter,
  ) => Effect.Effect<
    RunnerRpcResponseResultByMethod[TransportMethod],
    RunnerError
  >
  readonly handleOperation: (
    method: TransportMethod,
    payload: RunnerRpcRequestPayloadByMethod[TransportMethod],
    stream: RunnerHostRpcStreamEmitter,
  ) => Effect.Effect<
    RunnerRpcResponseResultByMethod[TransportMethod],
    RunnerError
  >
  readonly settle: (
    input?: AuthorizedModelEgressSettlementInput,
  ) => Effect.Effect<ModelEgressSettlement, RunnerError>
  readonly closeAll: () => Effect.Effect<void>
}

/**
 * Host-only budget state shared by provider-session retries for one frozen
 * invocation resource grant. Serialized boundary contracts remain backed by
 * Effect Schema; this mutable value never crosses an RPC or evidence boundary.
 */
export type AuthorizedModelEgressBudgetState = {
  readonly semanticCallKeys: Set<string>
  readonly semanticCallReservations: Map<
    string,
    {
      pending: number
      active: number
      settled: boolean
    }
  >
  readonly providerAttemptsBySemanticCall: Map<string, number>
  readonly modelTokenReservations: Map<
    string,
    {
      readonly maximumTokens: number
      readonly purpose: ModelEgressPurpose
    }
  >
  providerAttemptsIssued: number
  reservedModelTokens: number
  settledObservedModelTokens: number
  tokenBudgetExhausted: boolean
}

export function createAuthorizedModelEgressBudgetState(): AuthorizedModelEgressBudgetState {
  return {
    semanticCallKeys: new Set(),
    semanticCallReservations: new Map(),
    providerAttemptsBySemanticCall: new Map(),
    modelTokenReservations: new Map(),
    providerAttemptsIssued: 0,
    reservedModelTokens: 0,
    settledObservedModelTokens: 0,
    tokenBudgetExhausted: false,
  }
}

export type AuthorizedModelEgressSessionInput = {
  readonly threadId?: string
  readonly rootId?: string
  /** Effect-schema-decoded host identity and the sole ownership authority. */
  readonly caller: ModelEgressCaller
  readonly attemptGrant?: {
    readonly grantId: string
    readonly subleaseId: string
    readonly cancellationRef: string
    readonly deadlineAt: string | null
    readonly ceilings: {
      readonly modelTokens?: number
      readonly modelTurns?: number
      readonly modelProviderAttempts?: number
      readonly requestBytesPerAttempt?: number
      readonly responseBytesPerAttempt?: number
    }
  }
  readonly modelId: string
  readonly routeListPrice?: ModelListPrice | undefined
  readonly selectedRoute: {
    readonly accessProviderId: string
    readonly routeId: string
  }
  readonly purpose?: ModelEgressPurpose
  readonly operation?: ModelEgressOperation
  /** Maximum total tokens this physical attempt may consume. */
  readonly maximumModelTokens?: number
  readonly initialSemanticRequestId?: string
  readonly modelGraph?: {
    readonly getActiveGraph: () => Effect.Effect<NormalizedModelGraph, Error>
  }
  /** Host-decoded route authority for model services outside the model graph. */
  readonly serviceRoute?: ModelEgressServiceRoute
  readonly harnessEgressRoutes?: FrozenProcessorHarnessEgressRoutes
  readonly credentialConnection?: ChosenProviderConnection
  readonly chargedConnection?: { personId?: string }
  readonly credentialFreshness?: ProviderCredentialFreshnessApi
  readonly credentialPricing?: CredentialPricingLookup
  readonly spendingBudget?: ModelSpendingBudget
  readonly managedPolicies?:
    | {
        readonly forSpaceId: (
          spaceId: string,
        ) => Effect.Effect<ResolvedManagedPolicy>
      }
    | undefined
  readonly credentialCatalog: ProviderCredentialCatalogApi
  readonly credentialAuthority: HostCredentialAuthorityApi
  readonly resourceMeter?: ResourceMeterServiceApi
  readonly holdAccount?: (account: HeldAccount) => Effect.Effect<void>
  readonly effectCrypto?: Crypto.Crypto
  /** Shared across provider-session retries for this invocation attempt. */
  readonly budgetState?: AuthorizedModelEgressBudgetState
  /** Service-owned semantic authority shared across host retry sessions. */
  readonly callRegistry?: AuthorizedModelEgressCallRegistry
  /** Production callers fail closed unless usage is metered durably. */
  readonly requireDurableSettlement?: boolean
  readonly bearerExchangeHold?: BearerExchangeHold
  readonly fence?: ModelEgressFence
  readonly responseObserver?: ModelEgressResponseObserver
  readonly isSettlementFenceCurrent?: () => Effect.Effect<boolean, Error>
  readonly now?: () => Date
  readonly fetch?: AuthorizedModelEgressFetch
  readonly connectionPool?: AuthorizedModelEgressConnectionPoolApi
  readonly websocketFactory?: HostWebSocketConstructor
  readonly modelCallAnswered?: (
    answered: ModelCallAnswered,
  ) => Effect.Effect<void>
}

export type ModelCallAnswered = {
  readonly taskId: string | undefined
  readonly attemptId: string | undefined
  readonly connectionPersonId: string
  readonly accessProviderId: string
  readonly routeId: string
  readonly modelId: string
}

const REQUEST_BYTE_CEILING = 64 * 1024 * 1024
const REQUEST_BODY_BUFFERED_BYTES = 4 * 1024 * 1024
const RESPONSE_BYTE_CEILING = 64 * 1024 * 1024
const HELD_CREDENTIAL_GRANT_MARGIN_MS = 5_000
const CREDENTIAL_REQUEST_HEADER =
  /(?:^|[-_])(?:authorization|api[-_]?key|account[-_]?id)(?:$|[-_])/iu
const ACCOUNT_REQUEST_HEADER = /(?:^|[-_])account[-_]?id(?:$|[-_])/iu
const AUTHORIZATION_REQUEST_HEADER = /(?:^|[-_])authorization(?:$|[-_])/iu
const STRIPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "upgrade",
  "content-length",
  "transfer-encoding",
])
const STRIPPED_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "set-cookie2",
  "proxy-authenticate",
])
const CREDENTIAL_QUERY_KEYS =
  /(?:^|_)(?:api_?key|access_?token|auth|authorization|credential|secret|token)(?:$|_)/iu
const PROVISIONAL_HOST_CREDENTIAL = "outer-provisional-host-credential"
const SAFE_REQUEST_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
])
const METHOD_OVERRIDE_REQUEST_HEADER = /^x-(?:http-)?method(?:-override)?$/u
const MODEL_TRANSPORT_PLACEHOLDERS = [
  OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
  OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER,
] as const

function containsCredentialPlaceholder(value: string): boolean {
  return MODEL_TRANSPORT_PLACEHOLDERS.some((placeholder) =>
    value.includes(placeholder),
  )
}

function validProtectedHeaderTemplate(name: string, value: string): boolean {
  const normalizedValue = value.trim()
  if (ACCOUNT_REQUEST_HEADER.test(name)) {
    return normalizedValue === OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER
  }
  if (AUTHORIZATION_REQUEST_HEADER.test(name)) {
    return (
      normalizedValue === OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER ||
      normalizedValue ===
        `Bearer ${OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER}`
    )
  }
  return normalizedValue === OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER
}

const ModelEgressBoundaryValueSchema = Schema.Unknown
type ModelEgressBoundaryValue = Schema.Schema.Type<
  typeof ModelEgressBoundaryValueSchema
>
const ModelEgressJsonRecordSchema = Schema.Record(
  Schema.String,
  ModelEgressBoundaryValueSchema,
)
type ModelEgressJsonRecord = Schema.Schema.Type<
  typeof ModelEgressJsonRecordSchema
>
const isModelEgressJsonRecord = Schema.is(ModelEgressJsonRecordSchema)

function record(
  value: ModelEgressBoundaryValue,
): ModelEgressJsonRecord | undefined {
  return isModelEgressJsonRecord(value) ? value : undefined
}

function stringField(
  value: ModelEgressJsonRecord | undefined,
  key: string,
): string | undefined {
  const field = value?.[key]
  return Predicate.isString(field) && field.trim() ? field.trim() : undefined
}

const CREDENTIAL_READ_RETRY = Schedule.exponential("250 millis", 3)
const CREDENTIAL_READ_RETRIES = 3

function transportError(input: {
  readonly message: string
  readonly code?: string
  readonly retryable?: boolean
  readonly cause?: unknown
  readonly details?: Readonly<Record<string, string>>
}): RunnerError {
  const details = diskIsFull(input.cause)
    ? { ...input.details, ...DISK_FULL_DETAIL }
    : input.details
  const cause =
    input.cause === undefined
      ? undefined
      : Predicate.isError(input.cause)
        ? input.cause.message
        : Predicate.isString(input.cause)
          ? input.cause
          : isRunnerError(input.cause)
            ? `${Predicate.isString(input.cause.details?.transportCode) ? input.cause.details.transportCode : input.cause.code}: ${input.cause.message}`
            : "typed failure"
  const errorInput = {
    code: "host_rpc_failed",
    message: input.message,
    fatal: true,
    retryable: input.retryable ?? false,
  } satisfies Parameters<typeof runnerProtocolError>[0]
  if (input.code && cause) {
    return runnerProtocolError({
      ...errorInput,
      details: { ...details, transportCode: input.code, cause },
    })
  }
  if (input.code) {
    return runnerProtocolError({
      ...errorInput,
      details: { ...details, transportCode: input.code },
    })
  }
  if (cause)
    return runnerProtocolError({
      ...errorInput,
      details: { ...details, cause },
    })
  if (details) return runnerProtocolError({ ...errorInput, details })
  return runnerProtocolError(errorInput)
}

const isRunnerError = Schema.is(RunnerErrorSchema)

type ModelHttpTransportFailure = {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
}

function modelHttpTransportFailure(input: {
  readonly aborted: boolean
  readonly at: Date
  readonly cause: unknown
  readonly deadlineAt: string | null
  readonly deadlineExceeded: boolean
  readonly leaseLost: boolean
}): ModelHttpTransportFailure {
  if (input.aborted) {
    if (input.leaseLost) {
      return {
        code: "lease_lost",
        message: "The model execution lease was lost.",
        retryable: true,
      }
    }
    if (
      input.deadlineExceeded ||
      (input.deadlineAt !== null &&
        input.at.getTime() > Date.parse(input.deadlineAt))
    ) {
      return {
        code: "timeout",
        message: "The model provider did not respond before the deadline.",
        retryable: true,
      }
    }
    return {
      code: "cancelled",
      message: "The model request was cancelled.",
      retryable: false,
    }
  }

  if (isRunnerError(input.cause)) {
    const transportCode = input.cause.details?.transportCode
    if (Predicate.isString(transportCode) && transportCode.trim()) {
      return {
        code: transportCode,
        message: input.cause.message,
        retryable: input.cause.retryable ?? false,
      }
    }
  }

  return {
    code: "connection_failed",
    message: "The connection failed before the model provider responded.",
    retryable: true,
  }
}

const stableJson = sharedCanonicalJson

function sha256Bytes(value: Uint8Array | string): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`
}

function credentialSecret(credential: GatewayProviderAuthCredential): string {
  const value =
    credential.type === "api_key" ? credential.key : credential.access
  if (!value.trim()) {
    throw transportError({
      code: "model_egress_credential_missing",
      message: "The selected model route has no usable credential.",
    })
  }
  return value
}

function replaceCredentialPlaceholders(
  value: string,
  route: CredentialAuthorizedRoute,
): string {
  const secret = credentialSecret(route.credential)
  const accountId =
    route.credential.type === "oauth" ? route.credential.accountId : undefined
  let result = value
    .replaceAll(OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER, secret)
    .replaceAll(
      encodeURIComponent(OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER),
      encodeURIComponent(secret),
    )
  const encodedAccountPlaceholder = encodeURIComponent(
    OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER,
  )
  if (
    result.includes(OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER) ||
    result.includes(encodedAccountPlaceholder)
  ) {
    if (!accountId?.trim()) {
      throw transportError({
        code: "model_egress_account_missing",
        message: "The selected model route requires an account credential.",
      })
    }
    result = result
      .replaceAll(OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER, accountId)
      .replaceAll(encodedAccountPlaceholder, encodeURIComponent(accountId))
  }
  return result
}

function redactCredential(
  value: string,
  route: CredentialAuthorizedRoute,
): string {
  const secret = credentialSecret(route.credential)
  const accountId =
    route.credential.type === "oauth" ? route.credential.accountId : undefined
  let result = value
    .replaceAll(secret, "[credential]")
    .replaceAll(encodeURIComponent(secret), "[credential]")
  if (accountId !== undefined && accountId.length > 0) {
    result = result
      .replaceAll(accountId, "[account]")
      .replaceAll(encodeURIComponent(accountId), "[account]")
  }
  return result
}

function normalizedBasePath(pathname: string) {
  if (!pathname || pathname === "/") return "/"
  return pathname.endsWith("/") ? pathname.slice(0, -1) : pathname
}

function classifyIpv4Host(ipv4: string): ModelEgressDestinationClass {
  if (ipv4.startsWith("127.") || ipv4.startsWith("0.")) return "loopback"
  if (
    ipv4.startsWith("10.") ||
    ipv4.startsWith("192.168.") ||
    ipv4.startsWith("169.254.") ||
    ipv4 === "168.63.129.16" ||
    /^172\.(?:1[6-9]|2\d|3[01])\./u.test(ipv4) ||
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u.test(ipv4)
  ) {
    return "private_network"
  }
  return "remote"
}

function ipv4FromEmbeddedIpv6(hostname: string): string | undefined {
  const dotted =
    /^(?:::ffff:|::|64:ff9b::)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/u.exec(
      hostname,
    )
  if (dotted?.[1]) return dotted[1]
  const hex = /^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(
    hostname,
  )
  if (hex?.[1] && hex[2]) {
    const high = Number.parseInt(hex[1], 16)
    const low = Number.parseInt(hex[2], 16)
    return `${(high >> 8) & 255}.${high & 255}.${(low >> 8) & 255}.${low & 255}`
  }
  const sixToFour = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/u.exec(
    hostname,
  )
  if (sixToFour?.[1] && sixToFour[2]) {
    const high = Number.parseInt(sixToFour[1], 16)
    const low = Number.parseInt(sixToFour[2], 16)
    return `${(high >> 8) & 255}.${high & 255}.${(low >> 8) & 255}.${low & 255}`
  }
  return undefined
}

function destinationClass(
  url: URL,
  unixSocketPath?: string,
): ModelEgressDestinationClass {
  if (unixSocketPath) return "unix_socket"
  if (url.protocol === "unix:" || url.protocol === "http+unix:") {
    return "unix_socket"
  }
  const hostname = url.hostname.replace(/^\[|\]$/gu, "").toLowerCase()
  if (
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "0:0:0:0:0:0:0:1" ||
    hostname === "::" ||
    hostname === "0:0:0:0:0:0:0:0" ||
    hostname === "0.0.0.0"
  ) {
    return "loopback"
  }
  const ipVersion = isIP(hostname)
  if (ipVersion === 4) {
    return classifyIpv4Host(hostname)
  }
  if (ipVersion === 6) {
    const embeddedIpv4 = ipv4FromEmbeddedIpv6(hostname)
    if (embeddedIpv4 !== undefined) return classifyIpv4Host(embeddedIpv4)
    if (/^(?:fc|fd|fe8|fe9|fea|feb)/u.test(hostname)) {
      return "private_network"
    }
  }
  return "remote"
}

type AuthorizedRequestTarget = {
  readonly url: URL
  readonly normalizedRequestTarget: string
  readonly metering: ModelEgressMetering
}

function decodedPathIsUnsafe(pathname: string): boolean {
  let current = pathname
  for (let pass = 0; pass < 3; pass += 1) {
    if (/%(?:25)*(?:2f|5c)/iu.test(current)) return true
    let decoded: string
    try {
      decoded = decodeURIComponent(current)
    } catch {
      return true
    }
    if (
      /[\p{Cc}?#\\]/u.test(decoded) ||
      decoded.startsWith("//") ||
      decoded.split("/").some((segment) => segment === "." || segment === "..")
    ) {
      return true
    }
    if (decoded === current) return false
    current = decoded
  }
  return current.includes("%")
}

type RouteRelativeTarget = {
  readonly resolved: URL
  readonly relativePath: string
}

function routeRelativeTarget(input: {
  readonly requestTarget: string
  readonly base: URL
  readonly basePath: string
}): RouteRelativeTarget | undefined {
  let resolved: URL
  try {
    resolved = new URL(input.requestTarget, input.base.origin)
  } catch (cause) {
    throw transportError({
      code: "model_egress_target_refused",
      message: "Model egress received an invalid request target.",
      cause,
    })
  }
  if (resolved.origin !== input.base.origin) {
    throw transportError({
      code: "model_egress_target_refused",
      message: "Model egress request target changed the frozen route origin.",
    })
  }
  const basePath = input.basePath
  if (
    basePath !== "/" &&
    resolved.pathname !== basePath &&
    !resolved.pathname.startsWith(`${basePath}/`)
  )
    return undefined
  return {
    resolved,
    relativePath:
      basePath === "/"
        ? resolved.pathname
        : resolved.pathname === basePath
          ? "/"
          : resolved.pathname.slice(basePath.length),
  }
}

function otherHostTarget(input: {
  readonly requestTarget: string
  readonly rules: ReadonlyArray<ModelEgressRequestTargetRule>
  readonly ruleFor: (
    target: RouteRelativeTarget,
    baseUrl: string,
  ) => ModelEgressRequestTargetRule | undefined
}) {
  const baseUrls = new Set(
    input.rules.flatMap((rule) =>
      rule.baseUrl === undefined ? [] : [rule.baseUrl],
    ),
  )
  for (const baseUrl of baseUrls) {
    const base = new URL(baseUrl)
    if (destinationClass(base) !== "remote") continue
    const target = routeRelativeTarget({
      requestTarget: input.requestTarget,
      base,
      basePath: normalizedBasePath(base.pathname),
    })
    const rule = target && input.ruleFor(target, baseUrl)
    if (target !== undefined && rule !== undefined) return { target, rule }
  }
  return undefined
}

function authorizedUrl(input: {
  readonly requestTarget: string
  readonly route: CredentialAuthorizedRoute
  readonly transport: "http" | "websocket"
  readonly operation: ModelEgressOperation
  readonly method: string
  readonly harnessRequest?: { readonly carriesBody: boolean }
}): AuthorizedRequestTarget {
  if (
    !/^\/(?!\/)[^\s#\\\p{Cc}]*$/u.test(input.requestTarget) ||
    decodedPathIsUnsafe(input.requestTarget.split("?", 1)[0] ?? "")
  ) {
    throw transportError({
      code: "model_egress_target_refused",
      message: "Model egress requires an originless absolute request target.",
    })
  }
  const method = input.method.toUpperCase()
  const ruleFor = (target: RouteRelativeTarget, baseUrl?: string) =>
    modelEgressRequestTargetRule({
      requestTargets: input.route.policy.requestTargets,
      operation: input.operation,
      transport: input.transport,
      method,
      relativePath: target.relativePath,
      ...(baseUrl === undefined ? {} : { baseUrl }),
    })
  const routeTarget = routeRelativeTarget({
    requestTarget: input.requestTarget,
    base: input.route.base,
    basePath: input.route.basePath,
  })
  const routeRule = routeTarget && ruleFor(routeTarget)
  const otherHost =
    routeRule || input.route.unixSocketPath !== undefined
      ? undefined
      : otherHostTarget({
          requestTarget: input.requestTarget,
          rules: input.route.policy.requestTargets,
          ruleFor,
        })
  const chosen = otherHost?.target ?? routeTarget
  const allowed = otherHost?.rule ?? routeRule
  if (chosen === undefined)
    throw transportError({
      code: "model_egress_target_refused",
      message: "Model egress request target escaped the route base path.",
    })
  const { resolved, relativePath } = chosen
  if (
    !allowed &&
    !(
      input.harnessRequest !== undefined &&
      cannotStartModelCall({
        transport: input.transport,
        method,
        carriesBody: input.harnessRequest.carriesBody,
      })
    )
  ) {
    throw transportError({
      code: "model_egress_target_refused",
      message:
        input.harnessRequest === undefined
          ? `Model egress refused ${input.operation} ${method} ${relativePath} outside the frozen route grant.`
          : `Model egress refused ${input.operation} ${method} ${relativePath}: the harness's route lists no such request target, and an unlisted request is let through only as a GET, HEAD or OPTIONS without a body, since any other could start a model call that no usage or spending budget would see.`,
    })
  }
  if (input.transport === "http") {
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") {
      throw transportError({
        code: "model_egress_protocol_refused",
        message: "HTTP model egress requires an HTTP(S) route.",
      })
    }
  } else {
    if (input.route.unixSocketPath) {
      throw transportError({
        code: "model_egress_protocol_refused",
        message: "Unix-socket model routes support HTTP transport only.",
      })
    }
    resolved.protocol = resolved.protocol === "https:" ? "wss:" : "ws:"
  }
  let decodedPath = resolved.pathname
  try {
    decodedPath = decodeURIComponent(resolved.pathname)
  } catch {
    throw transportError({
      code: "model_egress_target_refused",
      message: "Model egress received an invalid percent-encoded path.",
    })
  }
  if (
    containsCredentialPlaceholder(resolved.pathname) ||
    containsCredentialPlaceholder(decodedPath)
  ) {
    throw transportError({
      code: "model_egress_target_refused",
      message:
        "Model egress refused a credential placeholder in the request path.",
    })
  }
  for (const [key, value] of resolved.searchParams) {
    if (containsCredentialPlaceholder(key)) {
      throw transportError({
        code: "model_egress_query_credential_refused",
        message:
          "Model egress refused a credential placeholder in a query parameter name.",
      })
    }
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]+/gu, "_")
    if (CREDENTIAL_QUERY_KEYS.test(normalizedKey)) {
      if (!MODEL_TRANSPORT_PLACEHOLDERS.some((item) => item === value)) {
        throw transportError({
          code: "model_egress_query_credential_refused",
          message: `Model egress refused a harness-supplied credential query parameter: ${key}.`,
        })
      }
      continue
    }
    if (containsCredentialPlaceholder(value)) {
      throw transportError({
        code: "model_egress_query_credential_refused",
        message:
          "Model egress refused a credential placeholder outside an authorized query field.",
      })
    }
  }
  const substitutedSearch = replaceCredentialPlaceholders(
    resolved.search,
    input.route,
  )
  const safeSearch = redactCredential(substitutedSearch, input.route)
  const finalUrl = new URL(resolved.toString())
  finalUrl.search = substitutedSearch
  return {
    url: finalUrl,
    normalizedRequestTarget: `${relativePath}${safeSearch}`,
    metering:
      allowed === undefined
        ? "unmetered"
        : (allowed.metering ?? "usage_required"),
  }
}

function cannotStartModelCall(request: {
  readonly transport: "http" | "websocket"
  readonly method: string
  readonly carriesBody: boolean
}): boolean {
  return (
    request.transport === "http" &&
    SAFE_REQUEST_METHODS.has(request.method) &&
    !request.carriesBody
  )
}

function methodOverrideRefusal(
  headers: Readonly<Record<string, string>> | undefined,
): RunnerError | undefined {
  const override = Object.keys(headers ?? {})
    .map((name) => name.toLowerCase())
    .find((name) => METHOD_OVERRIDE_REQUEST_HEADER.test(name))
  return override === undefined
    ? undefined
    : transportError({
        code: "model_egress_target_refused",
        message: `Model egress refused a request carrying ${override}: a provider can take it as another method than the one the route's request targets were matched on.`,
      })
}

function authorizedHeaders(
  headers: Readonly<Record<string, string>> | undefined,
  route: CredentialAuthorizedRoute,
): Headers {
  const result = new Headers()
  for (const [name, value] of Object.entries(headers ?? {})) {
    const normalized = name.toLowerCase()
    if (
      STRIPPED_REQUEST_HEADERS.has(normalized) ||
      normalized.startsWith("proxy-") ||
      normalized.startsWith("sec-websocket-")
    ) {
      continue
    }
    if (CREDENTIAL_REQUEST_HEADER.test(normalized)) {
      if (!containsCredentialPlaceholder(value)) continue
      if (!validProtectedHeaderTemplate(normalized, value)) {
        throw transportError({
          code: "model_egress_header_credential_refused",
          message: `Model egress refused an invalid credential template for ${normalized}.`,
        })
      }
    } else if (containsCredentialPlaceholder(value)) {
      throw transportError({
        code: "model_egress_header_credential_refused",
        message:
          "Model egress refused a credential placeholder outside an authorized header.",
      })
    }
    result.set(name, replaceCredentialPlaceholders(value, route))
  }
  for (const required of route.requiredHeaders ?? []) {
    const members = (result.get(required.name) ?? "")
      .split(",")
      .map((member) => member.trim())
      .filter((member) => member.length > 0)
    if (!members.includes(required.listMember)) {
      result.set(required.name, [...members, required.listMember].join(","))
    }
  }
  return result
}

type CredentialContractIdentity = Pick<
  ModelEgressServiceRoute,
  "credentialKinds" | "credentialPresentation" | "requiredHeaders"
>

function credentialContractIdentity(
  route: ModelEgressServiceRoute | undefined,
): CredentialContractIdentity {
  let identity: CredentialContractIdentity = {}
  if (route?.credentialKinds) {
    identity = { ...identity, credentialKinds: route.credentialKinds }
  }
  if (route?.credentialPresentation) {
    identity = {
      ...identity,
      credentialPresentation: route.credentialPresentation,
    }
  }
  if (route?.requiredHeaders) {
    identity = { ...identity, requiredHeaders: route.requiredHeaders }
  }
  return identity
}

function credentialKindRefused(
  credentialKinds: ReadonlyArray<"oauth" | "api_key">,
): RunnerError {
  return transportError({
    code: "model_egress_credential_kind_refused",
    message: `The selected model route accepts only ${credentialKinds.join(" or ")} credentials.`,
  })
}

function freshnessTransportError(
  cause: ProviderCredentialFreshnessError,
): RunnerError {
  switch (cause.code) {
    case "reauthorize_required":
      return transportError({
        code: "model_egress_credential_reauthorize_required",
        message: cause.message,
      })
    case "refresh_failed":
      return transportError({
        code: "model_egress_credential_refresh_failed",
        message: cause.message,
        retryable: true,
      })
    case "credential_unavailable":
      return transportError({
        code: "model_egress_credential_unavailable",
        message: cause.message,
        retryable: true,
      })
    case "reconnect_needed":
      return transportError({
        code: "model_egress_credential_reconnect_needed",
        message: cause.message,
        details: {
          providerId: cause.providerId,
          ...(cause.connectionId === undefined
            ? {}
            : { connectionId: cause.connectionId }),
        },
      })
  }
  return cause.code satisfies never
}

function credentialPresentationRefusal(
  headers: Readonly<Record<string, string>> | undefined,
  requestTarget: string,
  route: AuthorizedRoute,
): RunnerError | undefined {
  const presentation = route.credentialPresentation
  if (!presentation) return undefined
  if (presentation.kind === "harness_held")
    return transportError({
      code: "model_egress_credential_presentation_refused",
      message:
        "The selected route's harness holds its own credential and never egresses through Outer.",
    })
  if (containsCredentialPlaceholder(requestTarget)) {
    return transportError({
      code: "model_egress_credential_presentation_refused",
      message:
        "The selected route accepts its credential only in its declared header.",
    })
  }
  const credentialHeaders = Object.entries(headers ?? {})
    .filter(([, value]) => containsCredentialPlaceholder(value))
    .map(([name, value]) => [name.toLowerCase(), value.trim()] as const)
  const expectedHeader =
    presentation.kind === "api_key_header"
      ? presentation.headerName
      : "authorization"
  const presented = credentialHeaders.filter(
    ([name]) => name === expectedHeader,
  )
  const foreign = credentialHeaders.filter(
    ([name, value]) =>
      name !== expectedHeader &&
      !(
        ACCOUNT_REQUEST_HEADER.test(name) &&
        value === OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER
      ),
  )
  const presentedValue = presented[0]?.[1]
  const accepted =
    presented.length === 1 &&
    foreign.length === 0 &&
    presentedValue !== undefined &&
    (presentation.kind !== "api_key_header"
      ? presentedValue ===
        `Bearer ${OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER}`
      : presentedValue === OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER)
  return accepted
    ? undefined
    : transportError({
        code: "model_egress_credential_presentation_refused",
        message: `The selected route requires its credential as ${
          presentation.kind !== "api_key_header"
            ? "an Authorization Bearer placeholder"
            : `the ${presentation.headerName} placeholder`
        }.`,
      })
}

function outboundHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries(headers.entries())
}

function responseHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries(
    [...headers.entries()].filter(([name]) => {
      const normalized = name.toLowerCase()
      return (
        !STRIPPED_RESPONSE_HEADERS.has(normalized) &&
        !CREDENTIAL_REQUEST_HEADER.test(normalized)
      )
    }),
  )
}

function bytesFromBase64(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(value, "base64"))
}

function base64FromBytes(value: Uint8Array): string {
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString(
    "base64",
  )
}

type HostWebSocketMessageData = string | ArrayBuffer | ArrayBufferView | Blob

function transportBytes(value: HostWebSocketMessageData): Promise<{
  readonly bytes: Uint8Array
  readonly binary: boolean
}> {
  if (Predicate.isString(value)) {
    return Promise.resolve({
      bytes: new TextEncoder().encode(value),
      binary: false,
    })
  }
  if (value instanceof ArrayBuffer) {
    return Promise.resolve({ bytes: new Uint8Array(value), binary: true })
  }
  if (ArrayBuffer.isView(value)) {
    return Promise.resolve({
      bytes: new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
      binary: true,
    })
  }
  if (value instanceof Blob) {
    return value.arrayBuffer().then((buffer) => ({
      bytes: new Uint8Array(buffer),
      binary: true,
    }))
  }
  return Promise.resolve({ bytes: new Uint8Array(), binary: true })
}

export type HostWebSocketConstructor = new (
  url: string,
  options: {
    readonly headers?: Record<string, string>
    readonly protocols?: ReadonlyArray<string>
    readonly taskId?: string
  },
) => WebSocket

function websocketConstructor(
  injected?: HostWebSocketConstructor,
): HostWebSocketConstructor {
  if (injected) return injected
  throw transportError({
    code: "model_egress_unavailable",
    message:
      "The authorized model-egress service has no host WebSocket transport.",
  })
}

function modelTransportMetadata(route: NormalizedModelRoute) {
  const metadata = record(route.metadata)
  return record(metadata?.modelTransport)
}

function readBoundedModelErrorBody(response: Response, maximumBytes: number) {
  return Effect.gen(function* () {
    const body = response.body
    if (body === null) return new Uint8Array(0)
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => body.getReader()),
      (reader) =>
        Effect.gen(function* () {
          const chunks: Uint8Array[] = []
          let length = 0
          for (;;) {
            const chunk = yield* Effect.tryPromise(() => reader.read())
            if (chunk.done) break
            length += chunk.value.byteLength
            if (length > maximumBytes)
              return yield* Effect.fail(
                transportError({
                  code: "model_egress_response_bytes_exhausted",
                  message:
                    "The model error response exceeded its bounded response allowance.",
                }),
              )
            chunks.push(chunk.value)
          }
          const bytes = new Uint8Array(length)
          let offset = 0
          for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
          }
          return bytes
        }),
      (reader) =>
        Effect.tryPromise(() => reader.cancel()).pipe(
          Effect.ignore,
          Effect.ensuring(Effect.sync(() => reader.releaseLock())),
        ),
    )
  })
}

function abortTransportStateOnInterruption(
  state: Pick<TransportState, "abortController" | "terminal">,
  interruption: AbortSignal,
): void {
  const abort = () => {
    if (state.terminal || state.abortController.signal.aborted) return
    state.abortController.abort("request_aborted")
  }
  if (interruption.aborted) abort()
  else interruption.addEventListener("abort", abort, { once: true })
}

function runModelTransportFinalizationOnce<A, E>(input: {
  readonly state: { finalization?: Deferred.Deferred<A, E> }
  readonly effect: Effect.Effect<A, E>
  readonly onFailure: (cause: Cause.Cause<E>) => void
}): Effect.Effect<A, E> {
  return Effect.uninterruptibleMask((restore) =>
    Effect.suspend(() => {
      const current = input.state.finalization
      if (current) return restore(Deferred.await(current))
      const finalization = Deferred.makeUnsafe<A, E>()
      input.state.finalization = finalization
      return restore(input.effect).pipe(
        Effect.onExit((exit) =>
          Deferred.done(finalization, exit).pipe(
            Effect.andThen(() =>
              Effect.sync(() => {
                if (Exit.isFailure(exit)) input.onFailure(exit.cause)
              }),
            ),
          ),
        ),
      )
    }),
  )
}

function callReceiptId(call: AuthorizedModelEgressCallState) {
  return `receipt:model-call:${call.grant.callGrantId}`
}

const budgetGates = new WeakMap<
  AuthorizedModelEgressBudgetState,
  Semaphore.Semaphore
>()

function budgetGateFor(
  budgetState: AuthorizedModelEgressBudgetState,
): Semaphore.Semaphore {
  let gate = budgetGates.get(budgetState)
  if (!gate) {
    gate = Semaphore.makeUnsafe(1)
    budgetGates.set(budgetState, gate)
  }
  return gate
}

export function createAuthorizedModelEgressSession(
  input: AuthorizedModelEgressSessionInput,
): AuthorizedModelEgressSession {
  const callerIdentity = input.caller
  const taskCaller = callerIdentity.kind === "task" ? callerIdentity : undefined
  const workerCaller =
    callerIdentity.kind === "worker" ? callerIdentity : undefined
  const taskOwner = taskCaller ?? workerCaller
  const actingPersonId = callerIdentity.personId
  const spaceId = callerIdentity.spaceId ?? "kernel-model-egress"
  const chargedConnection = input.chargedConnection ?? {}
  const connectionPerson = (
    taskOwner === undefined
      ? Effect.succeed(actingPersonId)
      : input.credentialCatalog
          .connectionPerson({ spaceId: taskOwner.spaceId, actingPersonId })
          .pipe(
            Effect.mapError((cause) =>
              transportError({
                code: "model_egress_credential_unavailable",
                message:
                  "The person whose model connection this Space uses could not be read.",
                retryable: true,
                cause,
              }),
            ),
          )
  ).pipe(
    Effect.flatMap((personId) => {
      chargedConnection.personId ??= personId
      return chargedConnection.personId === personId
        ? Effect.succeed(personId)
        : Effect.fail(
            transportError({
              code: "model_egress_credential_unavailable",
              message:
                "The person whose model connection this Attempt uses changed while it ran, so its next model call is refused.",
              retryable: false,
            }),
          )
    }),
  )
  const operationIdentity =
    callerIdentity.kind === "runtime_model_operation"
      ? callerIdentity.operationId
      : callerIdentity.kind === "worker"
        ? callerIdentity.workerId
        : callerIdentity.attemptId
  const runtimeOperationId =
    callerIdentity.kind === "runtime_model_operation"
      ? callerIdentity.operationId
      : undefined
  const states = new Map<string, TransportState>()
  const heldAccountingFailures = new Map<string, RunnerError>()
  const bearerExchange = makeBearerExchange(input.bearerExchangeHold)
  const calls =
    input.callRegistry ?? new Map<string, AuthorizedModelEgressCallState>()
  const now = input.now ?? input.connectionPool?.now ?? (() => new Date())
  const muxInstanceId = crypto.randomUUID()
  const initialSemanticRequestId =
    input.initialSemanticRequestId ?? "pi-model-turn:1"
  let authorizedRoute: AuthorizedRoute | undefined
  const budgetState =
    input.budgetState ?? createAuthorizedModelEgressBudgetState()
  const budgetGate = budgetGateFor(budgetState)
  const localAttemptClaims = new Set<string>()
  const localBudgetReservationTicketIds = new Set<string>()

  const reserveSemanticTurn = (inputReservation: {
    readonly budgetKey: string
    readonly limit: number | undefined
  }): Effect.Effect<boolean, RunnerError> =>
    Effect.suspend(() => {
      let reservation = budgetState.semanticCallReservations.get(
        inputReservation.budgetKey,
      )
      if (!reservation) {
        if (
          inputReservation.limit !== undefined &&
          budgetState.semanticCallKeys.size >= inputReservation.limit
        ) {
          return Effect.fail(
            transportError({
              code: "model_egress_turn_budget_exhausted" satisfies ModelBudgetRefusalCode,
              message: "The semantic model-turn budget is exhausted.",
            }),
          )
        }
        reservation = { pending: 0, active: 0, settled: false }
        budgetState.semanticCallReservations.set(
          inputReservation.budgetKey,
          reservation,
        )
        budgetState.semanticCallKeys.add(inputReservation.budgetKey)
      }
      reservation.pending += 1
      return Effect.succeed(true)
    })

  const dropSemanticTurnIfUnused = (budgetKey: string) => {
    const reservation = budgetState.semanticCallReservations.get(budgetKey)
    if (
      reservation &&
      reservation.pending === 0 &&
      reservation.active === 0 &&
      !reservation.settled
    ) {
      budgetState.semanticCallReservations.delete(budgetKey)
      budgetState.semanticCallKeys.delete(budgetKey)
    }
  }

  const cancelPendingSemanticTurn = (budgetKey: string) =>
    Effect.sync(() => {
      const reservation = budgetState.semanticCallReservations.get(budgetKey)
      if (!reservation) return
      reservation.pending = Math.max(0, reservation.pending - 1)
      dropSemanticTurnIfUnused(budgetKey)
    })

  const commitSemanticTurn = (budgetKey: string) => {
    const reservation = budgetState.semanticCallReservations.get(budgetKey)
    if (!reservation) return
    reservation.pending = Math.max(0, reservation.pending - 1)
    reservation.active += 1
  }

  const reconcileSemanticTurn = (
    call: AuthorizedModelEgressCallState,
    completed: boolean,
  ) => {
    if (!call.semanticTurnReservationActive) return
    call.semanticTurnReservationActive = false
    const reservation = budgetState.semanticCallReservations.get(call.budgetKey)
    if (!reservation) return
    reservation.active = Math.max(0, reservation.active - 1)
    reservation.settled ||= completed
    dropSemanticTurnIfUnused(call.budgetKey)
  }

  const reserveAttemptBudget = (
    call: AuthorizedModelEgressCallState,
    ticket: ModelEgressAttemptTicket,
    localClaimKey: string,
    metering: ModelEgressMetering = "usage_required",
  ): Effect.Effect<void, RunnerError> =>
    Effect.suspend(() => {
      if (
        localAttemptClaims.has(localClaimKey) ||
        call.usedTicketIds.has(ticket.ticketId)
      ) {
        return Effect.fail(
          transportError({
            code: "model_egress_ticket_replayed",
            message: "The physical model-attempt ticket was already consumed.",
          }),
        )
      }
      if (budgetState.modelTokenReservations.has(ticket.ticketId)) {
        return Effect.fail(
          transportError({
            code: "model_egress_ticket_replayed",
            message: "The physical model-attempt ticket was already consumed.",
          }),
        )
      }
      const tokenCeiling = call.grant.ceilings.modelTokens
      const unreservedTokens =
        tokenCeiling === undefined
          ? undefined
          : tokenCeiling -
            budgetState.settledObservedModelTokens -
            budgetState.reservedModelTokens
      const maximumTokens =
        metering === "unmetered"
          ? undefined
          : unreservedTokens === undefined
            ? input.maximumModelTokens
            : Math.min(
                input.maximumModelTokens ?? unreservedTokens,
                unreservedTokens,
              )
      if (
        maximumTokens !== undefined &&
        (!Number.isSafeInteger(maximumTokens) || maximumTokens < 1)
      )
        return Effect.fail(
          transportError({
            code: "model_egress_token_budget_exhausted" satisfies ModelBudgetRefusalCode,
            message: "The host-observed model token budget is exhausted.",
          }),
        )
      const reservedTokens = maximumTokens ?? 0
      budgetState.modelTokenReservations.set(ticket.ticketId, {
        maximumTokens: reservedTokens,
        purpose: call.grant.purpose,
      })
      budgetState.reservedModelTokens += reservedTokens
      localBudgetReservationTicketIds.add(ticket.ticketId)
      localAttemptClaims.add(localClaimKey)
      call.usedTicketIds.add(ticket.ticketId)
      return Effect.void
    })

  const reconcileAttemptBudget = (inputReconciliation: {
    readonly ticketId: string
    readonly actualTokens: number
    readonly tokenCeiling: number | undefined
  }): RunnerError | undefined => {
    const reservation = budgetState.modelTokenReservations.get(
      inputReconciliation.ticketId,
    )
    if (!reservation) return undefined
    budgetState.modelTokenReservations.delete(inputReconciliation.ticketId)
    localBudgetReservationTicketIds.delete(inputReconciliation.ticketId)
    budgetState.reservedModelTokens = Math.max(
      0,
      budgetState.reservedModelTokens - reservation.maximumTokens,
    )
    budgetState.settledObservedModelTokens += inputReconciliation.actualTokens
    if (
      inputReconciliation.tokenCeiling !== undefined &&
      budgetState.settledObservedModelTokens + budgetState.reservedModelTokens >
        inputReconciliation.tokenCeiling
    ) {
      budgetState.tokenBudgetExhausted = true
      return transportError({
        code: "model_egress_token_budget_exhausted" satisfies ModelBudgetRefusalCode,
        message: "The host-observed model token budget is exhausted.",
      })
    }
    return undefined
  }

  const caller = (): ModelEgressCaller => callerIdentity

  const loadCredentialProfile = (personId: string, providerId: string) =>
    input.credentialCatalog.get({ personId, providerId }).pipe(
      Effect.retry({
        schedule: CREDENTIAL_READ_RETRY,
        times: CREDENTIAL_READ_RETRIES,
        while: (cause) => cause.reason !== "chosen_unavailable",
      }),
      Effect.mapError((cause) =>
        cause.reason === "chosen_unavailable"
          ? transportError({
              code: "model_egress_chosen_credential_unavailable",
              message: cause.message,
            })
          : cause.reason === "unavailable"
            ? transportError({
                code: "model_egress_credential_unavailable",
                message: `This computer has no ${providerId} sign-in or key this Task may use.`,
                retryable: true,
              })
            : transportError({
                code: "model_egress_credential_unavailable",
                message: "The selected model credential could not be loaded.",
                retryable: true,
                cause,
              }),
      ),
    )

  const freshCredentialProfile = (
    personId: string,
    providerId: string,
    profile: ExecutionProviderAuthProfile,
  ) =>
    Effect.gen(function* () {
      const freshness = input.credentialFreshness
      if (
        !freshness ||
        profile.credentialType !== "oauth" ||
        isRemoteRoomCredentialRef(profile.credentialRef)
      )
        return profile
      const outcome = yield* freshness
        .ensureFresh({ personId, providerId })
        .pipe(Effect.mapError(freshnessTransportError))
      return outcome === "unchanged"
        ? profile
        : yield* loadCredentialProfile(personId, providerId)
    })

  const currentRoute = Effect.gen(function* () {
    const cached = authorizedRoute
    if (!cached || !input.credentialFreshness) return yield* resolveRoute
    const connectionPersonId = yield* connectionPerson
    if (cached.connectionPersonId !== connectionPersonId)
      return yield* resolveRoute
    const profile = yield* freshCredentialProfile(
      connectionPersonId,
      cached.credentialProviderId,
      yield* loadCredentialProfile(
        connectionPersonId,
        cached.credentialProviderId,
      ),
    )
    if (
      profile.credentialRef?.credentialVersionId ===
      cached.credentialRef.credentialVersionId
    ) {
      return cached
    }
    if (authorizedRoute === cached) authorizedRoute = undefined
    return yield* resolveRoute
  })

  const resolveRoute = Effect.gen(function* () {
    const connectionPersonId = yield* connectionPerson
    const cached = authorizedRoute
    if (cached?.connectionPersonId === connectionPersonId) return cached
    const frozenHarness = input.harnessEgressRoutes
    const selectsHarnessRoute =
      frozenHarness?.processorId === input.selectedRoute.accessProviderId
    const harnessRoute =
      frozenHarness && selectsHarnessRoute
        ? harnessEgressServiceRoute({
            frozen: frozenHarness,
            routeId: input.selectedRoute.routeId,
            modelId: input.modelId,
          })
        : undefined
    if (
      (selectsHarnessRoute && !harnessRoute) ||
      (harnessRoute &&
        input.serviceRoute &&
        stableJson(harnessRoute) !== stableJson(input.serviceRoute))
    ) {
      return yield* Effect.fail(
        transportError({
          code: "model_egress_harness_route_unfrozen",
          message:
            "The selected harness egress route is not in the attempt's frozen route set.",
        }),
      )
    }
    const serviceRoute = harnessRoute ?? input.serviceRoute
    if (
      serviceRoute &&
      (serviceRoute.routeRef.accessProviderId !==
        input.selectedRoute.accessProviderId ||
        serviceRoute.routeRef.routeId !== input.selectedRoute.routeId)
    ) {
      return yield* Effect.fail(
        transportError({
          code: "model_egress_route_unavailable",
          message: "The selected model service route does not match its grant.",
        }),
      )
    }
    const graphRoute = serviceRoute
      ? undefined
      : yield* Effect.gen(function* () {
          if (!input.modelGraph) {
            return yield* Effect.fail(
              transportError({
                code: "model_egress_route_unavailable",
                message: "The active model graph is unavailable.",
              }),
            )
          }
          const graph = yield* input.modelGraph.getActiveGraph().pipe(
            Effect.mapError((cause) =>
              transportError({
                code: "model_egress_route_unavailable",
                message: "The selected model route could not be resolved.",
                retryable: true,
                cause,
              }),
            ),
          )
          const route = graph.routes.find(
            (candidate) =>
              candidate.modelRouteRef.accessProviderId ===
                input.selectedRoute.accessProviderId &&
              candidate.modelRouteRef.routeId === input.selectedRoute.routeId,
          )
          if (!route) {
            return yield* Effect.fail(
              transportError({
                code: "model_egress_route_unavailable",
                message: "The selected model route is not active.",
              }),
            )
          }
          return route
        })
    const metadata = record(graphRoute?.metadata)
    const declaredBaseUrl =
      serviceRoute?.baseUrl ?? stringField(metadata, "baseUrl")
    const credentialProviderId =
      serviceRoute?.credentialProviderId ??
      stringField(metadata, "credentialProviderId")
    if (!declaredBaseUrl || !credentialProviderId) {
      return yield* Effect.fail(
        transportError({
          code: "model_egress_route_unavailable",
          message:
            "The selected model route does not declare endpoint and credential authority.",
        }),
      )
    }
    const managedPolicy =
      input.managedPolicies === undefined ||
      callerIdentity.spaceId === undefined
        ? null
        : (yield* input.managedPolicies.forSpaceId(callerIdentity.spaceId))
            .policy
    const providerDenied =
      managedPolicy === null
        ? undefined
        : managedProviderDenial(managedPolicy, credentialProviderId)
    if (providerDenied !== undefined) {
      return yield* Effect.fail(
        transportError({
          code: "model_egress_provider_refused",
          message: providerDenied,
        }),
      )
    }
    const baseUrl =
      managedModelEndpoint(managedPolicy, credentialProviderId) ??
      declaredBaseUrl
    const policy = yield* decodeModelEgressRoutePolicy(
      serviceRoute?.policy ?? modelTransportMetadata(graphRoute!),
    ).pipe(
      Effect.mapError((cause) =>
        transportError({
          code: "model_egress_policy_invalid",
          message: "The selected model route has no valid egress policy.",
          cause,
        }),
      ),
    )
    const operation = input.operation ?? "completion"
    if (!policy.operations.includes(operation)) {
      return yield* Effect.fail(
        transportError({
          code: "model_egress_operation_refused",
          message: `The selected model route does not grant ${operation} egress.`,
        }),
      )
    }
    let base: URL
    try {
      base = new URL(baseUrl)
    } catch (cause) {
      return yield* Effect.fail(
        transportError({
          code: "model_egress_route_unavailable",
          message: "The selected model route endpoint is invalid.",
          cause,
        }),
      )
    }
    if (
      (base.protocol !== "http:" && base.protocol !== "https:") ||
      base.username.length > 0 ||
      base.password.length > 0 ||
      base.search.length > 0 ||
      base.hash.length > 0
    ) {
      return yield* Effect.fail(
        transportError({
          code: "model_egress_route_unavailable",
          message:
            "The selected model route endpoint must be a credential-free HTTP(S) base URL.",
        }),
      )
    }
    const credentialKinds = serviceRoute?.credentialKinds
    const initialProfile = yield* loadCredentialProfile(
      connectionPersonId,
      credentialProviderId,
    )
    if (
      credentialKinds &&
      (initialProfile.credentialType === null ||
        !credentialKinds.includes(initialProfile.credentialType))
    ) {
      return yield* Effect.fail(credentialKindRefused(credentialKinds))
    }
    const credentialProfile = yield* freshCredentialProfile(
      connectionPersonId,
      credentialProviderId,
      initialProfile,
    )
    const credentialRef = credentialProfile.credentialRef
    if (!credentialRef) {
      return yield* Effect.fail(
        transportError({
          code: "model_egress_credential_unavailable",
          message: "The selected model route is not authenticated.",
        }),
      )
    }
    let resolvedRoute: AuthorizedRoute = {
      accessProviderId: input.selectedRoute.accessProviderId,
      routeId: input.selectedRoute.routeId,
      baseUrl,
      base,
      basePath: normalizedBasePath(base.pathname),
      destinationClass: destinationClass(base, policy.unixSocketPath),
      credentialProviderId,
      credentialType: credentialProfile.credentialType,
      connectionPersonId,
      credentialBindingId: `credential-binding:${sha256Bytes(
        stableJson({
          accessProviderId: input.selectedRoute.accessProviderId,
          routeId: input.selectedRoute.routeId,
          baseUrl,
          credentialProviderId,
          credentialRefId: credentialRef.credentialRefId,
          credentialVersionId: credentialRef.credentialVersionId,
          credentialVersionFingerprint: credentialRef.versionFingerprint,
          policy,
          ...credentialContractIdentity(serviceRoute),
        }),
      ).slice("sha256:".length)}`,
      credentialLineageId: `credential-lineage:${sha256Bytes(
        stableJson({
          accessProviderId: input.selectedRoute.accessProviderId,
          routeId: input.selectedRoute.routeId,
          baseUrl,
          credentialProviderId,
          credentialRefId: credentialRef.credentialRefId,
          policy,
          ...credentialContractIdentity(serviceRoute),
        }),
      ).slice("sha256:".length)}`,
      credentialRef,
      policy,
    }
    if (policy.unixSocketPath) {
      resolvedRoute = {
        ...resolvedRoute,
        unixSocketPath: policy.unixSocketPath,
      }
    }
    if (credentialKinds) {
      resolvedRoute = { ...resolvedRoute, credentialKinds }
    }
    if (serviceRoute?.credentialPresentation) {
      resolvedRoute = {
        ...resolvedRoute,
        credentialPresentation: serviceRoute.credentialPresentation,
      }
    }
    if (serviceRoute?.requiredHeaders) {
      resolvedRoute = {
        ...resolvedRoute,
        requiredHeaders: serviceRoute.requiredHeaders,
      }
    }
    authorizedRoute = resolvedRoute
    return resolvedRoute
  })

  const provisionalCredentialRoute = (
    route: AuthorizedRoute,
  ): CredentialAuthorizedRoute => ({
    ...route,
    credential: {
      type: "oauth",
      access: PROVISIONAL_HOST_CREDENTIAL,
      refresh: "",
      expires: 0,
      accountId: "outer-provisional-account",
    },
  })

  const credentialScopes = (inputScope: {
    readonly payload: RunnerHostModelTransportOpenPayload
    readonly target: AuthorizedRequestTarget
    readonly method: string
    readonly route: AuthorizedRoute
  }): ReadonlyArray<ExecutionCredentialScope> => {
    const locations: Array<{
      readonly location:
        | "authorization_header"
        | "named_header"
        | "query_parameter"
      readonly locationName: string
    }> = []
    for (const [name, value] of Object.entries(
      inputScope.payload.headers ?? {},
    )) {
      if (!containsCredentialPlaceholder(value)) continue
      locations.push({
        location:
          name.toLowerCase() === "authorization"
            ? "authorization_header"
            : "named_header",
        locationName: name.toLowerCase(),
      })
    }
    for (const [name, value] of inputScope.target.url.searchParams) {
      if (
        !value.includes("outer-provisional-host-credential") &&
        !value.includes("outer-provisional-account")
      ) {
        continue
      }
      locations.push({ location: "query_parameter", locationName: name })
    }
    const unique = [
      ...new Map(
        locations.map((location) => [
          `${location.location}:${location.locationName}`,
          location,
        ]),
      ).values(),
    ]
    const exchange = inputScope.route.credentialPresentation
    const target =
      exchange?.kind === "bearer_exchange"
        ? authorizedUrl({
            requestTarget: exchange.requestTarget,
            route: provisionalCredentialRoute(inputScope.route),
            transport: "http",
            operation: input.operation ?? "completion",
            method: "POST",
          }).url
        : inputScope.target.url
    const protocol = target.protocol
    const scheme =
      protocol === "https:" || protocol === "wss:" ? "https" : "http"
    const port = target.port
      ? Number(target.port)
      : scheme === "https"
        ? 443
        : 80
    return unique.map((selected) =>
      Schema.decodeUnknownSync(ExecutionCredentialScopeSchema)({
        kind: "http_request",
        destinationId: `model-route:${input.selectedRoute.accessProviderId}:${input.selectedRoute.routeId}`,
        scheme,
        hostname: target.hostname.toLowerCase(),
        port,
        method:
          exchange?.kind === "bearer_exchange"
            ? "POST"
            : inputScope.method.toUpperCase(),
        path: target.pathname,
        ...selected,
      }),
    )
  }

  const heldCredentialGrants = new Map<
    string,
    ReadonlyArray<SpendExecutionCredentialGrantInput>
  >()

  const withRouteCredential = <A>(inputCredential: {
    readonly route: AuthorizedRoute
    readonly payload: RunnerHostModelTransportOpenPayload
    readonly provisionalTarget: AuthorizedRequestTarget
    readonly ticket: ModelEgressAttemptTicket
    readonly method: string
    readonly use: (
      route: CredentialAuthorizedRoute,
    ) => Effect.Effect<A, RunnerError>
  }): Effect.Effect<A, RunnerError> =>
    Effect.gen(function* () {
      const scopes = credentialScopes({
        payload: inputCredential.payload,
        target: inputCredential.provisionalTarget,
        method: inputCredential.method,
        route: inputCredential.route,
      })
      if (scopes.length === 0) {
        return yield* inputCredential.use(
          provisionalCredentialRoute(inputCredential.route),
        )
      }
      const issued = now()
      const issuedAt = issued.toISOString()
      const defaultExpiryMs = issued.getTime() + 120_000
      const deadlineAt = input.attemptGrant?.deadlineAt
      const expiresAt = new Date(
        Math.min(
          deadlineAt ? Date.parse(deadlineAt) : defaultExpiryMs,
          defaultExpiryMs,
        ),
      ).toISOString()
      const personId = inputCredential.route.connectionPersonId
      const heldKey = stableJson({
        personId,
        credentialRef: inputCredential.route.credentialRef,
        scopes,
      })
      const heldGrants = heldCredentialGrants.get(heldKey)
      const held =
        heldGrants !== undefined &&
        heldGrants.every(
          (grant) =>
            Date.parse(grant.expiresAt) - issued.getTime() >
            HELD_CREDENTIAL_GRANT_MARGIN_MS,
        )
      const grants: ReadonlyArray<SpendExecutionCredentialGrantInput> =
        held && heldGrants !== undefined
          ? heldGrants
          : scopes.map((scope, index) => {
              const suffix = `${index + 1}:${scope.kind === "http_request" ? `${scope.location}:${scope.locationName}` : scope.hostOperationId}`
              return {
                commandId: `credential-command:${inputCredential.ticket.ticketId}:${suffix}`,
                idempotencyKey: `model-egress:mint:${inputCredential.ticket.ticketId}:${suffix}`,
                grantId: `credential-grant:${inputCredential.ticket.ticketId}:${index + 1}`,
                personId,
                spaceId: spaceId,
                taskId: taskOwner?.taskId ?? `runtime:${operationIdentity}`,
                attemptId:
                  taskCaller?.attemptId ?? `runtime:${operationIdentity}`,
                cellId: `cell:model-egress:${operationIdentity}`,
                credentialRef: inputCredential.route.credentialRef,
                slotId: `slot:model-egress:${inputCredential.ticket.ticketId}:${index + 1}`,
                scope,
                issuedAt,
                expiresAt,
              }
            })
      return yield* revealScopedCredential({
        authority: input.credentialAuthority,
        grants,
        held,
        use: (credential) => {
          if (!held) heldCredentialGrants.set(heldKey, grants)
          const credentialKinds = inputCredential.route.credentialKinds
          return credentialKinds && !credentialKinds.includes(credential.type)
            ? Effect.fail(credentialKindRefused(credentialKinds))
            : inputCredential.use({ ...inputCredential.route, credential })
        },
      }).pipe(
        Effect.mapError((cause) =>
          isRunnerError(cause)
            ? cause
            : transportError({
                code: "model_egress_credential_unavailable",
                message: "Host credential authority refused the model request.",
                cause,
              }),
        ),
      )
    })

  const checkCurrentFence = (currentness = input.fence?.current) =>
    Effect.gen(function* () {
      if (!currentness) return undefined
      const current = yield* currentness().pipe(
        Effect.mapError((cause) =>
          transportError({
            code: "model_egress_fence_check_failed",
            message: "The model-egress attempt fence could not be verified.",
            retryable: true,
            cause,
          }),
        ),
      )
      if (!current) {
        return yield* Effect.fail(
          transportError({
            code: "model_egress_lease_lost",
            message: "The model-egress attempt no longer owns its lease.",
          }),
        )
      }
      return undefined
    })

  const checkFence = Effect.gen(function* () {
    if (
      input.attemptGrant?.deadlineAt !== null &&
      input.attemptGrant?.deadlineAt !== undefined &&
      now().getTime() > Date.parse(input.attemptGrant.deadlineAt)
    ) {
      return yield* Effect.fail(
        transportError({
          code: "model_egress_deadline_exceeded" satisfies ModelBudgetRefusalCode,
          message: "The model-egress attempt deadline has elapsed.",
        }),
      )
    }
    yield* checkCurrentFence()
    return yield* Effect.void
  })

  const callGrantUnlocked = (
    route: AuthorizedRoute,
    semanticRequestId: string,
  ): Effect.Effect<AuthorizedModelEgressCallState, RunnerError> => {
    const operation = input.operation ?? "completion"
    const purpose = input.purpose ?? "primary"
    const budgetKey = `${operation}:${semanticRequestId}`
    const callKey = `${budgetKey}:${route.credentialBindingId}`
    return Effect.gen(function* () {
      const existing = calls.get(callKey)
      if (existing) return existing
      const semanticTurnReserved = yield* reserveSemanticTurn({
        budgetKey,
        limit: input.attemptGrant?.ceilings.modelTurns,
      })
      let committed = false
      return yield* Effect.gen(function* () {
        const modelProviderAttemptLimit =
          input.attemptGrant?.ceilings.modelProviderAttempts
        if (
          modelProviderAttemptLimit !== undefined &&
          modelProviderAttemptLimit < 1
        ) {
          return yield* Effect.fail(
            transportError({
              code: "model_egress_attempt_budget_exhausted" satisfies ModelBudgetRefusalCode,
              message:
                "The invocation model provider-attempt budget is exhausted.",
            }),
          )
        }
        yield* checkFence
        const issuedAt = now().toISOString()
        const callGrantId = `model-call-grant:${muxInstanceId}:${crypto.randomUUID()}`
        const destination: Types.Mutable<ModelEgressCallGrant["destination"]> =
          {
            class: route.destinationClass,
            origin: route.base.origin,
            basePath: route.basePath,
            transports: route.policy.transports,
            requestTargets: route.policy.requestTargets,
          }
        if (route.unixSocketPath !== undefined)
          destination.unixSocketPath = route.unixSocketPath
        if (input.harnessEgressRoutes !== undefined)
          destination.requestTargetScope = "provider"
        const grant: ModelEgressCallGrant = {
          schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
          callGrantId,
          semanticRequestId,
          caller: caller(),
          purpose,
          operation,
          routeRef: {
            accessProviderId: route.accessProviderId,
            routeId: route.routeId,
          },
          credentialBindingId: route.credentialBindingId,
          destination,
          deadlineAt: input.attemptGrant?.deadlineAt ?? null,
          cancellationRef:
            input.attemptGrant?.cancellationRef ??
            `cancel:${operationIdentity}`,
          ceilings: {
            modelTokens: input.attemptGrant?.ceilings.modelTokens,
            modelTurns: input.attemptGrant?.ceilings.modelTurns,
            modelProviderAttempts: modelProviderAttemptLimit,
            requestBytesPerAttempt:
              input.attemptGrant?.ceilings.requestBytesPerAttempt ??
              REQUEST_BYTE_CEILING,
            responseBytesPerAttempt:
              input.attemptGrant?.ceilings.responseBytesPerAttempt ??
              RESPONSE_BYTE_CEILING,
          },
          usageExtractor: route.policy.usageExtractor,
          rateLimit: route.policy.rateLimit,
          issuedAt,
        }
        const call: AuthorizedModelEgressCallState = {
          budgetKey,
          grant,
          attemptTickets: new Map(),
          usedTicketIds: new Set(),
          attempts: [],
          semanticTurnReservationActive: semanticTurnReserved,
          settled: false,
        }
        yield* issueTicketUnlocked(call, 0, "initial")
        calls.set(callKey, call)
        if (semanticTurnReserved) {
          commitSemanticTurn(budgetKey)
          committed = true
        }
        return call
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) && semanticTurnReserved && !committed
            ? cancelPendingSemanticTurn(budgetKey)
            : Effect.void,
        ),
      )
    })
  }

  const issueTicketUnlocked = (
    call: AuthorizedModelEgressCallState,
    physicalAttemptIndex: number,
    relationship: ModelEgressAttemptRelationship,
    options?: { readonly internalExchange?: boolean },
  ): Effect.Effect<ModelEgressAttemptTicket, RunnerError> =>
    Effect.gen(function* () {
      const internalExchange = options?.internalExchange === true
      const existing = internalExchange
        ? undefined
        : call.attemptTickets.get(physicalAttemptIndex)
      if (existing) return existing
      if (
        !internalExchange &&
        physicalAttemptIndex !== call.attemptTickets.size
      ) {
        return yield* Effect.fail(
          transportError({
            code: "model_egress_attempt_out_of_sequence",
            message:
              "Physical model-provider attempts must be requested in sequence.",
          }),
        )
      }
      const semanticAttemptIndex =
        budgetState.providerAttemptsBySemanticCall.get(call.budgetKey) ?? 0
      if (
        !internalExchange &&
        call.grant.ceilings.modelProviderAttempts !== undefined &&
        semanticAttemptIndex >= call.grant.ceilings.modelProviderAttempts
      ) {
        return yield* Effect.fail(
          transportError({
            code: "model_egress_attempt_budget_exhausted" satisfies ModelBudgetRefusalCode,
            message: "The model provider-attempt budget is exhausted.",
          }),
        )
      }
      if (
        !internalExchange &&
        budgetState.providerAttemptsIssued >=
          (call.grant.ceilings.modelProviderAttempts ??
            Number.POSITIVE_INFINITY)
      ) {
        return yield* Effect.fail(
          transportError({
            code: "model_egress_attempt_budget_exhausted" satisfies ModelBudgetRefusalCode,
            message:
              "The invocation model provider-attempt budget is exhausted.",
          }),
        )
      }
      yield* checkFence
      const issuedAt = now().toISOString()
      const ticketId = `model-attempt-ticket:${muxInstanceId}:${crypto.randomUUID()}`
      const physicalAttemptId = `model-attempt:${muxInstanceId}:${crypto.randomUUID()}`
      const ticket: ModelEgressAttemptTicket = {
        schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
        ticketId,
        callGrantId: call.grant.callGrantId,
        physicalAttemptId,
        semanticRequestId: call.grant.semanticRequestId,
        physicalAttemptIndex: semanticAttemptIndex,
        relationship:
          call.grant.purpose === "retry" || semanticAttemptIndex > 0
            ? ("retry" as const)
            : relationship,
        fencingToken:
          call.grant.caller.kind === "task"
            ? call.grant.caller.fencingToken
            : call.grant.caller.kind === "worker"
              ? call.grant.caller.workerId
              : call.grant.callGrantId,
        routeRef: call.grant.routeRef,
        destination: {
          class: call.grant.destination.class,
          origin: call.grant.destination.origin,
          basePath: call.grant.destination.basePath,
          ...(call.grant.destination.unixSocketPath
            ? { unixSocketPath: call.grant.destination.unixSocketPath }
            : {}),
        },
        transports: call.grant.destination.transports,
        relativeTargetGrammar: ORIGINLESS_ROUTE_RELATIVE_SCHEMA_VERSION,
        ...(call.grant.destination.requestTargetScope === undefined
          ? {}
          : { requestTargetScope: call.grant.destination.requestTargetScope }),
        requestTargets: call.grant.destination.requestTargets,
        credentialBindingId: call.grant.credentialBindingId,
        ceilings: {
          requestBytes: call.grant.ceilings.requestBytesPerAttempt,
          responseBytes: call.grant.ceilings.responseBytesPerAttempt,
        },
        usageExtractor: call.grant.usageExtractor,
        rateLimit: call.grant.rateLimit,
        issuedAt,
        notAfter: call.grant.deadlineAt,
        state: "issued" as const,
      }
      if (!internalExchange) {
        budgetState.providerAttemptsIssued += 1
        budgetState.providerAttemptsBySemanticCall.set(
          call.budgetKey,
          semanticAttemptIndex + 1,
        )
        call.attemptTickets.set(physicalAttemptIndex, ticket)
      }
      return ticket
    })

  const prepareCall = (semanticRequestId: string) =>
    Effect.gen(function* () {
      const route = yield* resolveRoute
      return yield* Semaphore.withPermit(
        budgetGate,
        callGrantUnlocked(route, semanticRequestId),
      )
    })

  const grantView = (
    call: AuthorizedModelEgressCallState,
    ticket: ModelEgressAttemptTicket,
  ): ProcessorModelTransportGrantView => ({
    grantId: call.grant.callGrantId,
    semanticRequestId: call.grant.semanticRequestId,
    attemptTicketId: ticket.ticketId,
    physicalAttemptIndex: ticket.physicalAttemptIndex,
    resourceGrantId:
      call.grant.caller.kind === "task"
        ? call.grant.caller.resourceGrantId
        : call.grant.callGrantId,
    subleaseId:
      call.grant.caller.kind === "task"
        ? call.grant.caller.subleaseId
        : call.grant.callGrantId,
    executorClass: call.grant.caller.executorClass,
    routeRef: call.grant.routeRef,
    deadlineAt: call.grant.deadlineAt,
  })

  const ticketFor = (
    route: AuthorizedRoute,
    payload: RunnerHostModelTransportOpenPayload,
    metering: ModelEgressMetering,
    opener: TransportOpener,
  ) =>
    Semaphore.withPermit(
      budgetGate,
      Effect.gen(function* () {
        const semanticRequestId =
          payload.semanticRequestId ?? initialSemanticRequestId
        const call = yield* callGrantUnlocked(route, semanticRequestId)
        const requestedAttemptIndex =
          opener === "refreshed"
            ? call.attemptTickets.size
            : (payload.physicalAttemptIndex ?? 0)
        const localClaimKey = `${call.grant.callGrantId}:${requestedAttemptIndex}`
        if (localAttemptClaims.has(localClaimKey)) {
          return yield* Effect.fail(
            transportError({
              code: "model_egress_ticket_replayed",
              message:
                "The physical model-attempt index was already claimed by this provider session.",
            }),
          )
        }
        const requestedTicket = call.attemptTickets.get(requestedAttemptIndex)
        const physicalAttemptIndex =
          requestedTicket && call.usedTicketIds.has(requestedTicket.ticketId)
            ? call.attemptTickets.size
            : requestedAttemptIndex
        const relationship =
          opener === "refreshed"
            ? "retry"
            : (payload.relationship ??
              (physicalAttemptIndex === 0 ? "initial" : "retry"))
        const ticket = yield* issueTicketUnlocked(
          call,
          physicalAttemptIndex,
          relationship,
        )
        yield* reserveAttemptBudget(call, ticket, localClaimKey, metering)
        return { call, ticket }
      }),
    )

  const responseObserved = (
    observer: ModelEgressResponseObserver,
    state: TransportState,
    event: TransportEventDraft,
  ) =>
    Effect.suspend(() => {
      if (event.type === "closed" || event.type === "failed")
        return observer.ended(
          state.metrics.streamId,
          event.type === "closed" && event.wasClean !== false,
        )
      if (state.responseReactions.length === 0) return Effect.void
      return Effect.forEach(
        state.responseReactions.splice(0),
        (reaction) => reaction,
        { discard: true },
      )
    })

  const eventEmission =
    (state: TransportState) => (event: TransportEventDraft) =>
      Effect.suspend(() => {
        const sequence = state.metrics.nextSequence
        state.metrics.nextSequence += 1
        const emitted = state.emit.emit({
          ...event,
          streamId: state.metrics.streamId,
          sequence,
        })
        const observer = input.responseObserver
        return observer === undefined
          ? emitted
          : emitted.pipe(
              Effect.andThen(responseObserved(observer, state, event)),
            )
      })

  const eventEmitter = (state: TransportState) => {
    const emission = eventEmission(state)
    return (event: TransportEventDraft) => Effect.runPromise(emission(event))
  }

  const relayResponseBody = (
    state: TransportState,
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ) => {
    const emission = eventEmission(state)
    const read = Effect.tryPromise({
      try: () => reader.read(),
      catch: (cause) => cause,
    })
    return Effect.gen(function* () {
      while (true) {
        const chunk = yield* read
        if (chunk.done) break
        if (state.abortController.signal.aborted)
          yield* Effect.fail(state.abortController.signal.reason)
        yield* Effect.try({
          try: () => observeResponse(state, chunk.value),
          catch: (cause) => cause,
        })
        yield* emission({
          type: "frame",
          data: {
            encoding: "base64",
            data: base64FromBytes(chunk.value),
          },
          binary: false,
        })
      }
    })
  }

  const makeState = (inputState: {
    readonly transport: "http" | "websocket"
    readonly stream: RunnerHostRpcStreamEmitter
    readonly call: AuthorizedModelEgressCallState
    readonly ticket: ModelEgressAttemptTicket
    readonly requestTarget: string
    readonly normalizedRequestTarget: string
    readonly metering: ModelEgressMetering
    readonly charged: ChargedConnection
    readonly credentialExchange?: boolean
  }): TransportState => {
    const streamId = `model_transport_${crypto.randomUUID()}`
    let resolveTerminal: () => void = () => undefined
    let rejectTerminal: (cause: unknown) => void = () => undefined
    const terminalPromise = new Promise<void>((resolve, reject) => {
      resolveTerminal = resolve
      rejectTerminal = reject
    })
    void terminalPromise.catch(() => undefined)
    const observer = input.responseObserver
    const responseReactions: Array<Effect.Effect<void>> = []
    const observeEvent =
      observer === undefined
        ? undefined
        : {
            eventTypes: observer.eventTypes,
            event: (event: Schema.Json) => {
              if (state.terminal) return
              const reaction = observer.event(streamId, event)
              if (reaction !== undefined) responseReactions.push(reaction)
            },
          }
    const state: TransportState = {
      metrics: {
        streamId,
        transport: inputState.transport,
        openedAt: now().toISOString(),
        nextSequence: 0,
      },
      abortController: new AbortController(),
      emit: inputState.stream,
      call: inputState.call,
      ticket: inputState.ticket,
      requestTarget: inputState.requestTarget,
      normalizedRequestTarget: inputState.normalizedRequestTarget,
      metering: inputState.metering,
      charged: {
        connectionPersonId: inputState.charged.connectionPersonId,
        credentialProviderId: inputState.charged.credentialProviderId,
        credentialType: inputState.charged.credentialType,
      },
      meter: bodiedEgressCallMeter({
        ceilings: {
          request: inputState.call.grant.ceilings.requestBytesPerAttempt,
          response: inputState.call.grant.ceilings.responseBytesPerAttempt,
        },
        now: () => now().getTime(),
      }),
      usage: usageState(inputState.call.grant.usageExtractor, observeEvent),
      responseReactions,
      credentialExchange: inputState.credentialExchange ?? false,
      terminalPromise,
      resolveTerminal,
      rejectTerminal,
      requestBodyDrainWaiters: [],
      fenceCheckInFlight: false,
      fenceCheckAgain: false,
      leaseLost: false,
      deadlineExceeded: false,
      terminal: false,
    }
    const terminate = (reason: "lease_lost" | "deadline_exceeded") => {
      if (state.terminal || state.abortController.signal.aborted) return
      state.leaseLost = reason === "lease_lost"
      state.deadlineExceeded = reason === "deadline_exceeded"
      state.abortController.abort(reason)
      state.websocket?.close(reason === "lease_lost" ? 4001 : 4008, reason)
    }
    const scheduleDeadline = () => {
      if (inputState.call.grant.deadlineAt === null) return
      const remainingMs =
        Date.parse(inputState.call.grant.deadlineAt) - now().getTime()
      if (remainingMs <= 0) {
        terminate("deadline_exceeded")
        return
      }
      state.deadlineTimer = setTimeout(
        scheduleDeadline,
        Math.min(remainingMs, 2_147_483_647),
      )
      state.deadlineTimer.unref?.()
    }
    scheduleDeadline()
    const fence = input.fence
    if (fence) {
      const recheckFence = () => {
        if (state.terminal) return
        if (state.fenceCheckInFlight) {
          state.fenceCheckAgain = true
          return
        }
        state.fenceCheckInFlight = true
        void Effect.runPromise(fence.current())
          .then((current) => {
            if (!current) terminate("lease_lost")
          })
          .catch(() => terminate("lease_lost"))
          .finally(() => {
            state.fenceCheckInFlight = false
            if (!state.fenceCheckAgain) return
            state.fenceCheckAgain = false
            recheckFence()
          })
      }
      state.stopFenceWatch = fence.changes(() => {
        setImmediate(recheckFence)
      })
      recheckFence()
    }
    return state
  }

  const observeRequest = (state: TransportState, bytes: Uint8Array) => {
    if (!state.meter.sent(bytes)) {
      throw transportError({
        code: "model_egress_request_bytes_exhausted",
        message: "The model-egress request byte ceiling is exhausted.",
      })
    }
  }

  const observeResponse = (state: TransportState, bytes: Uint8Array) => {
    if (!state.meter.received(bytes)) {
      throw transportError({
        code: "model_egress_response_bytes_exhausted",
        message: "The model-egress response byte ceiling is exhausted.",
      })
    }
    if (!state.credentialExchange) {
      if (state.metrics.transport === "websocket")
        observeUsageMessage(state.usage, bytes)
      else observeUsageBytes(state.usage, bytes)
    }
  }

  const meterPricedAttempt = (metered: {
    readonly state: TransportState
    readonly closedAt: string
    readonly usage: ModelEgressUsageObservation | undefined
    readonly pricing: CredentialPricing
    readonly resourceMeter: ResourceMeterServiceApi
  }) => {
    const { state, closedAt, usage, pricing } = metered
    const debitId = `model-egress:${state.ticket.ticketId}`
    const routeIdentity = {
      providerId: state.charged.credentialProviderId,
      credentialProviderId: state.charged.credentialProviderId,
      accessProviderId: input.selectedRoute.accessProviderId,
      modelId: input.modelId,
      priceProviderId: pricing.priceProviderId,
      routePriceProviderId:
        input.routeListPrice?.providerId ?? pricing.priceProviderId,
      routePriceModelId: input.routeListPrice?.modelId ?? input.modelId,
      billing: pricing.billing,
      ...(usage?.model === undefined ? {} : { servedModelId: usage.model }),
    }
    const accountingFailed = (cause: unknown) =>
      transportError({
        code: "model_egress_accounting_failed",
        message: "Failed to account for the physical model attempt.",
        retryable: true,
        cause,
      })
    const budget = input.spendingBudget
    const account = metered.resourceMeter
      .debit({
        schemaVersion: RESOURCE_ACCOUNTING_SCHEMA_VERSION,
        debitId,
        subject: taskCaller
          ? {
              kind: "attempt",
              personId: state.charged.connectionPersonId,
              spaceId,
              threadId: input.threadId,
              rootId: input.rootId,
              taskId: taskCaller.taskId,
              attemptId: taskCaller.attemptId,
              metadata: {
                attemptId: taskCaller.attemptId,
                actingPersonId,
                ...routeIdentity,
              },
            }
          : {
              kind: "runtime",
              personId: state.charged.connectionPersonId,
              spaceId,
              threadId: input.threadId,
              rootId: input.rootId,
              taskId: workerCaller?.taskId,
              metadata: {
                operationId: runtimeOperationId,
                workerId: workerCaller?.workerId,
                ...routeIdentity,
              },
            },
        amount: {
          iterations: 1,
          wallClockMs: Math.max(
            0,
            Date.parse(closedAt) - Date.parse(state.metrics.openedAt),
          ),
          ...(usage
            ? {
                tokens: usage.totalTokens,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                reasoningTokens: usage.reasoningTokens,
                reusedTokens: usage.cacheReadTokens,
                cacheWriteTokens: usage.cacheWriteTokens,
                freshTokens: Math.max(
                  0,
                  usage.inputTokens -
                    usage.cacheReadTokens -
                    usage.cacheWriteTokens,
                ),
              }
            : {}),
        },
        occurredAt: closedAt,
        source: "authorized-model-egress",
        evidence: {
          kind: "model_transport_receipt",
          ref: callReceiptId(state.call),
        },
        metadata: {
          transport: state.metrics.transport,
          routeId: input.selectedRoute.routeId,
          ...routeIdentity,
          semanticRequestId: state.call.grant.semanticRequestId,
          physicalAttemptIndex: state.ticket.physicalAttemptIndex,
          relationship: state.ticket.relationship,
          bytesSent: state.meter.requestBytes(),
          bytesReceived: state.meter.responseBytes(),
          callGrantId: state.call.grant.callGrantId,
          attemptTicketId: state.ticket.ticketId,
          usageAuthority: usage
            ? "host_observed"
            : state.metering === "unmetered"
              ? "unmetered"
              : "not_observed",
          ...(usage?.cacheWriteSeconds === undefined
            ? {}
            : { promptCacheSeconds: usage.cacheWriteSeconds }),
        },
      })
      .pipe(
        Effect.flatMap((debit) =>
          budget === undefined || pricing.billing === "subscription"
            ? Effect.void
            : budget.spend({
                subject: {
                  personId: state.charged.connectionPersonId,
                  actingPersonId,
                  taskId: taskOwner?.taskId ?? `runtime:${runtimeOperationId}`,
                  ...(workerCaller === undefined
                    ? {
                        attemptId:
                          taskCaller?.attemptId ??
                          `runtime:${runtimeOperationId}`,
                      }
                    : {}),
                },
                debit,
              }),
        ),
        Effect.as(debitId),
      )
    return account.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("A model call could not be accounted for.", {
          debitId,
          cause: Cause.pretty(Cause.fail(cause)),
        }),
      ),
      Effect.catch((cause) => {
        if (!diskIsFull(cause) || input.holdAccount === undefined) {
          return Effect.fail(accountingFailed(cause))
        }
        heldAccountingFailures.set(debitId, accountingFailed(cause))
        return input
          .holdAccount(
            account.pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  heldAccountingFailures.delete(debitId)
                }),
              ),
            ),
          )
          .pipe(Effect.as(debitId))
      }),
    )
  }

  const declaredPricing = (
    charged: ChargedConnection,
  ): Effect.Effect<CredentialPricing> =>
    input.credentialPricing?.({
      credentialProviderId: charged.credentialProviderId,
      credentialType: charged.credentialType,
    }) ??
    Effect.succeed({
      priceProviderId: charged.credentialProviderId,
      billing: "metered",
    })

  const refuseWhenSpendingBudgetIsUsedUp = (
    route: AuthorizedRoute,
  ): Effect.Effect<void, RunnerError> => {
    const budget = input.spendingBudget
    if (budget === undefined) return Effect.void
    return declaredPricing(route).pipe(
      Effect.flatMap((pricing) =>
        pricing.billing === "subscription"
          ? Effect.succeed(null)
          : budget.usedUp(route.connectionPersonId).pipe(
              Effect.mapError((cause) =>
                transportError({
                  code: "model_egress_spending_budget_unavailable",
                  message: "Today's spending budget could not be read.",
                  retryable: true,
                  cause,
                }),
              ),
            ),
      ),
      Effect.flatMap((limit) =>
        limit === null
          ? Effect.void
          : Effect.fail(
              transportError({
                code: "model_egress_spending_budget_exhausted" satisfies ModelBudgetRefusalCode,
                message: spendingBudgetUsedUp(limit),
              }),
            ),
      ),
    )
  }

  const refuseWhenTreeBudgetIsUsedUp = (): Effect.Effect<void, RunnerError> => {
    const budget = input.spendingBudget
    if (budget === undefined || taskCaller === undefined) return Effect.void
    return budget.treeUsedUp(taskCaller.taskId).pipe(
      Effect.mapError((cause) =>
        transportError({
          code: "model_egress_tree_budget_unavailable",
          message: "The Task tree's budgets could not be read.",
          retryable: true,
          cause,
        }),
      ),
      Effect.flatMap((figure) =>
        figure === undefined
          ? Effect.void
          : Effect.fail(
              transportError({
                code: "model_egress_tree_budget_exhausted" satisfies ModelBudgetRefusalCode,
                message: treeBudgetUsedUp(figure),
              }),
            ),
      ),
    )
  }

  const meterAttempt = (
    state: TransportState,
    closedAt: string,
    usage: ModelEgressUsageObservation | undefined,
  ) => {
    const resourceMeter = input.resourceMeter
    if (!resourceMeter) {
      return Effect.succeed(undefined)
    }
    return declaredPricing(state.charged).pipe(
      Effect.flatMap((pricing) =>
        meterPricedAttempt({ state, closedAt, usage, pricing, resourceMeter }),
      ),
    )
  }

  const openResult = (
    state: TransportState,
    closedAt: string,
  ): RunnerHostModelTransportOpenResult => {
    const request = state.meter.request()
    const response = state.meter.response()
    return {
      protocolVersion: MODEL_TRANSPORT_PROTOCOL_VERSION,
      streamId: state.metrics.streamId,
      transport: state.metrics.transport,
      grant: grantView(state.call, state.ticket),
      openedAt: state.metrics.openedAt,
      closedAt,
      bytesSent: request.bytes,
      bytesReceived: response.bytes,
      framesSent: request.frames,
      framesReceived: response.frames,
      transportReceiptEvidenceRef: callReceiptId(state.call),
    }
  }

  const finalizeStateOnce = (
    state: TransportState,
    outcome: ModelEgressCallOutcome,
  ): Effect.Effect<RunnerHostModelTransportOpenResult, RunnerError> =>
    Effect.gen(function* () {
      if (state.budgetFailure) {
        return yield* Effect.fail(state.budgetFailure)
      }
      if (state.terminal && state.outcome) {
        const existing = state.call.attempts.find(
          (attempt) => attempt.streamId === state.metrics.streamId,
        )
        if (existing) return openResult(state, existing.closedAt)
      }
      state.terminal = true
      state.outcome = outcome
      if (state.deadlineTimer) clearTimeout(state.deadlineTimer)
      state.stopFenceWatch?.()
      const closedAt = now().toISOString()
      const usage = usageObservation(state.usage, closedAt)
      const budgetFailure = reconcileAttemptBudget({
        ticketId: state.ticket.ticketId,
        actualTokens: usage?.totalTokens ?? 0,
        tokenCeiling: state.call.grant.ceilings.modelTokens,
      })
      state.budgetFailure = budgetFailure
      const debitRef = yield* meterAttempt(state, closedAt, usage)
      const firstByteAt = state.meter.firstByteAt()
      state.call.attempts.push({
        streamId: state.metrics.streamId,
        transport: state.metrics.transport,
        outcome:
          outcome === "completed" && state.usage.failedResponseObserved
            ? "failed"
            : outcome,
        metering: state.metering,
        usage,
        status: state.status ?? null,
        openedAt: state.metrics.openedAt,
        firstByteAt:
          firstByteAt === undefined
            ? null
            : new Date(firstByteAt).toISOString(),
        closedAt,
        request: state.meter.request(),
        response: state.meter.response(),
        debitRefs: debitRef ? [debitRef] : [],
      })
      states.delete(state.metrics.streamId)
      if (
        input.modelCallAnswered !== undefined &&
        providerAnswered({ state, outcome, usage })
      )
        yield* input.modelCallAnswered({
          taskId: taskCaller?.taskId,
          attemptId: taskCaller?.attemptId,
          connectionPersonId: state.charged.connectionPersonId,
          accessProviderId: input.selectedRoute.accessProviderId,
          routeId: input.selectedRoute.routeId,
          modelId: input.modelId,
        })
      if (budgetFailure) {
        state.rejectTerminal(budgetFailure)
        return yield* Effect.fail(budgetFailure)
      }
      state.resolveTerminal()
      return openResult(state, closedAt)
    }).pipe(
      Effect.tapError((cause) =>
        Effect.sync(() => {
          state.rejectTerminal(cause)
        }),
      ),
    )

  const finalizeState = (
    state: TransportState,
    outcome: ModelEgressCallOutcome,
  ): Effect.Effect<RunnerHostModelTransportOpenResult, RunnerError> =>
    runModelTransportFinalizationOnce({
      state,
      effect: finalizeStateOnce(state, outcome),
      onFailure: state.rejectTerminal,
    })

  const exchangeCredential = (options: {
    readonly declaration: BearerExchangeDeclaration
    readonly route: CredentialAuthorizedRoute
    readonly target: AuthorizedRequestTarget
    readonly call: AuthorizedModelEgressCallState
    readonly fetch: (url: URL, init: RequestInit) => Promise<Response>
  }) => {
    let exchangeState: TransportState | undefined
    const acquire = bearerExchange.acquire({
      declaration: options.declaration,
      binding: JSON.stringify([
        options.route.credentialBindingId,
        options.target.url.href,
        options.declaration.responseTokenField,
        options.declaration.maximumAgeSeconds,
      ]),
      now: () => now().getTime(),
      request: (signal) =>
        Effect.gen(function* () {
          const ticket = yield* Semaphore.withPermit(
            budgetGate,
            Effect.gen(function* () {
              const issued = yield* issueTicketUnlocked(
                options.call,
                options.call.attemptTickets.size,
                "initial",
                { internalExchange: true },
              )
              yield* reserveAttemptBudget(
                options.call,
                issued,
                `credential-exchange:${issued.ticketId}`,
                "unmetered",
              )
              return issued
            }),
          )
          const state = makeState({
            transport: "http",
            stream: { emit: () => Effect.void },
            call: options.call,
            ticket,
            requestTarget: options.declaration.requestTarget,
            normalizedRequestTarget: options.target.normalizedRequestTarget,
            metering: "unmetered",
            charged: options.route,
            credentialExchange: true,
          })
          exchangeState = state
          states.set(state.metrics.streamId, state)
          const headers = new Headers({
            authorization: `Bearer ${credentialSecret(options.route.credential)}`,
            "content-type": "application/json",
          })
          observeRequest(state, new TextEncoder().encode("{}"))
          const response = yield* Effect.tryPromise(() =>
            options.fetch(options.target.url, {
              method: "POST",
              headers,
              body: "{}",
              redirect: "manual",
              signal: AbortSignal.any([signal, state.abortController.signal]),
            }),
          )
          state.status = response.status
          const reader = response.body?.getReader()
          const body =
            reader === undefined
              ? null
              : new ReadableStream<Uint8Array>(
                  {
                    async pull(controller) {
                      try {
                        const next = await reader.read()
                        if (next.done) {
                          controller.close()
                          reader.releaseLock()
                          return
                        }
                        observeResponse(state, next.value)
                        controller.enqueue(next.value)
                      } catch (error) {
                        controller.error(error)
                        await reader.cancel().catch(() => undefined)
                      }
                    },
                    cancel: (reason) => reader.cancel(reason),
                  },
                  { highWaterMark: 0 },
                )
          return new Response(body, {
            status: response.status,
            headers: { "content-type": "application/json" },
          })
        }).pipe((effect) => Effect.runPromise(effect, { signal })),
    })
    return acquire.pipe(
      Effect.tap(() => checkFence),
      Effect.onExit((exit) =>
        exchangeState === undefined
          ? Effect.void
          : finalizeState(
              exchangeState,
              Exit.isSuccess(exit) ? "completed" : "failed",
            ).pipe(Effect.asVoid),
      ),
      Effect.onError(() => Effect.sync(() => bearerExchange.invalidate())),
    )
  }

  const openHttp = (
    payload: RunnerHostModelTransportOpenPayload,
    route: CredentialAuthorizedRoute,
    stream: RunnerHostRpcStreamEmitter,
    authorizedTarget: AuthorizedRequestTarget,
    authority: {
      readonly call: AuthorizedModelEgressCallState
      readonly ticket: ModelEgressAttemptTicket
    },
    onUnauthorized?: (credential: ProviderOAuthCredential) => void,
  ) =>
    Effect.tryPromise({
      try: async (interruption) => {
        const state = makeState({
          transport: "http",
          stream,
          call: authority.call,
          ticket: authority.ticket,
          requestTarget: payload.requestTarget,
          normalizedRequestTarget: authorizedTarget.normalizedRequestTarget,
          metering: authorizedTarget.metering,
          charged: route,
        })
        states.set(state.metrics.streamId, state)
        abortTransportStateOnInterruption(state, interruption)
        const emit = eventEmitter(state)
        let exchangedCredential: string | undefined
        try {
          const remoteBridged = isRemoteRoomCredentialRef(route.credentialRef)
          const exchange =
            !remoteBridged &&
            route.credentialPresentation?.kind === "bearer_exchange"
              ? route.credentialPresentation
              : undefined
          const fetchProvider = (url: URL, init: RequestInit) =>
            remoteBridged
              ? fetchViaRemoteRoomBridge({
                  credentialRef: route.credentialRef,
                  modelId: input.modelId,
                  url,
                  init,
                })
              : input.fetch
                ? input.fetch(
                    url,
                    route.unixSocketPath
                      ? Object.assign(init, { unix: route.unixSocketPath })
                      : init,
                  )
                : input.connectionPool!.fetch(url, init, {
                    partitionKey: route.credentialBindingId,
                    credentialLineageKey: route.credentialLineageId,
                    ...(route.unixSocketPath
                      ? { unixSocketPath: route.unixSocketPath }
                      : {}),
                    taskId: taskCaller?.taskId,
                  })
          if (exchange) {
            const exchangeTarget = authorizedUrl({
              requestTarget: exchange.requestTarget,
              route,
              transport: "http",
              operation: input.operation ?? "completion",
              method: "POST",
            })
            exchangedCredential = await Effect.runPromise(
              exchangeCredential({
                declaration: exchange,
                route,
                target: exchangeTarget,
                call: authority.call,
                fetch: fetchProvider,
              }),
              { signal: state.abortController.signal },
            ).catch(() => {
              throw transportError({
                code: "model_egress_credential_exchange_failed",
                message:
                  "The broker could not exchange the selected account credential.",
              })
            })
          }
          const presentedRoute =
            exchangedCredential === undefined
              ? route
              : {
                  ...route,
                  credential: {
                    type: "api_key" as const,
                    key: exchangedCredential,
                  },
                }
          const headers = authorizedHeaders(payload.headers, presentedRoute)
          const method = (payload.method ?? "POST").toUpperCase()
          const initialBody = payload.body
            ? bytesFromBase64(payload.body.data)
            : undefined
          let body: BodyInit | undefined = initialBody?.buffer
          let duplex: "half" | undefined
          if (payload.requestBodyMode === "stream" && !initialBody) {
            const drained = () => {
              for (const waiting of state.requestBodyDrainWaiters.splice(0)) {
                waiting()
              }
            }
            body = new ReadableStream<Uint8Array>(
              {
                start(controller) {
                  state.requestBodyController = controller
                  state.abortController.signal.addEventListener(
                    "abort",
                    () => {
                      drained()
                      try {
                        controller.error(state.abortController.signal.reason)
                      } catch {
                        // The processor may already have half-closed the body.
                      }
                    },
                    { once: true },
                  )
                },
                pull: drained,
                cancel: drained,
              },
              new ByteLengthQueuingStrategy({
                highWaterMark: REQUEST_BODY_BUFFERED_BYTES,
              }),
            )
            duplex = "half"
          }
          if (initialBody) observeRequest(state, initialBody)
          if (payload.requestBodyMode === "stream") {
            await emit({
              type: "opened",
              transport: "http",
              grant: grantView(authority.call, authority.ticket),
            })
          }
          if (!input.fetch && !input.connectionPool) {
            throw transportError({
              code: "model_egress_unavailable",
              message:
                "The authorized model-egress service has no host HTTP transport.",
            })
          }
          const requestInit: RequestInit & { duplex?: "half" } = {
            method,
            headers,
            redirect: "manual",
            signal: state.abortController.signal,
          }
          if (body) requestInit.body = body
          if (duplex) requestInit.duplex = duplex
          const upstream =
            exchange && payload.requestTarget === exchange.requestTarget
              ? Response.json({
                  [exchange.responseTokenField]:
                    OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
                })
              : await fetchProvider(authorizedTarget.url, requestInit)
          const response =
            exchangedCredential === undefined
              ? upstream
              : protectExchangedCredentials(upstream, [
                  credentialSecret(route.credential),
                  exchangedCredential,
                ])
          if (response.status === 401 && exchange) bearerExchange.invalidate()
          if (state.abortController.signal.aborted) {
            throw state.abortController.signal.reason
          }
          if (response.status >= 300 && response.status < 400) {
            throw transportError({
              code: "model_egress_redirect_refused",
              message: "Model egress refused a provider redirect.",
            })
          }
          state.status = response.status
          if (
            !remoteBridged &&
            response.status === 401 &&
            exchange === undefined &&
            onUnauthorized &&
            route.credential.type === "oauth" &&
            route.credential.access !== PROVISIONAL_HOST_CREDENTIAL
          ) {
            await response.body?.cancel().catch(() => undefined)
            await Effect.runPromise(finalizeState(state, "failed"))
            onUnauthorized(route.credential)
            throw transportError({
              code: "model_egress_credential_unauthorized",
              message:
                "The model provider rejected the route credential before any response reached the processor.",
              retryable: true,
            })
          }
          if (
            response.headers.get("content-type")?.split(";")[0]?.trim() ===
            "application/json"
          )
            state.usage.framing = "json"
          const limitBody =
            response.status === 429
              ? await Effect.runPromise(
                  readBoundedModelErrorBody(
                    response,
                    Math.min(
                      1_048_576,
                      state.call.grant.ceilings.responseBytesPerAttempt,
                    ),
                  ),
                  { signal: state.abortController.signal },
                )
              : undefined
          const resetsAt =
            limitBody === undefined
              ? undefined
              : usageLimitResetsAt({
                  status: response.status,
                  declaration: state.call.grant.rateLimit,
                  headers: response.headers,
                  body: new TextDecoder().decode(limitBody),
                  now: now(),
                })
          if (resetsAt !== undefined) state.call.usageLimitResetsAt = resetsAt
          const openedHeaders = responseHeaders(response.headers)
          await emit({
            type: "opened",
            transport: "http",
            grant: grantView(authority.call, authority.ticket),
            status: response.status,
            statusText: response.statusText,
            headers: {
              ...openedHeaders,
              ...(resetsAt === undefined
                ? {}
                : { "x-outer-usage-limit-resets-at": resetsAt }),
            },
          })
          const deliveredLimitBody = limitBody
          if (deliveredLimitBody !== undefined) {
            if (deliveredLimitBody.byteLength > 0) {
              observeResponse(state, deliveredLimitBody)
              await emit({
                type: "frame",
                data: {
                  encoding: "base64",
                  data: base64FromBytes(deliveredLimitBody),
                },
                binary: false,
              })
            }
          } else if (response.body) {
            const reader = response.body.getReader()
            const cancelReader = () => {
              void reader
                .cancel(state.abortController.signal.reason)
                .catch(() => undefined)
            }
            state.abortController.signal.addEventListener(
              "abort",
              cancelReader,
              { once: true },
            )
            try {
              await Effect.runPromise(relayResponseBody(state, reader))
              if (state.abortController.signal.aborted) {
                throw state.abortController.signal.reason
              }
            } finally {
              state.abortController.signal.removeEventListener(
                "abort",
                cancelReader,
              )
            }
          }
          await emit({ type: "closed", wasClean: true })
          return await Effect.runPromise(
            finalizeState(state, response.ok ? "completed" : "failed"),
          )
        } catch (cause) {
          if (state.terminal && state.outcome === "completed") {
            return await Effect.runPromise(finalizeState(state, "completed"))
          }
          const runnerCause = isRunnerError(cause) ? cause : undefined
          const internalMessage = redactCredential(
            (cause instanceof Error ? cause.message : String(cause)).replaceAll(
              exchangedCredential ?? "\u0000",
              "[credential]",
            ),
            route,
          )
          const failure = modelHttpTransportFailure({
            aborted: state.abortController.signal.aborted,
            at: now(),
            cause,
            deadlineAt: state.call.grant.deadlineAt,
            deadlineExceeded: state.deadlineExceeded,
            leaseLost: state.leaseLost,
          })
          const outcome = state.abortController.signal.aborted
            ? state.leaseLost
              ? "lease_lost"
              : state.deadlineExceeded ||
                  (state.call.grant.deadlineAt !== null &&
                    now().getTime() > Date.parse(state.call.grant.deadlineAt))
                ? "deadline_exceeded"
                : "cancelled"
            : "failed"
          if (!state.terminal) {
            await emit({
              type: "failed",
              error: {
                code: failure.code,
                message: failure.message,
                retryable: failure.retryable,
              },
            }).catch(() => undefined)
            await Effect.runPromise(finalizeState(state, outcome)).catch(
              () => undefined,
            )
          }
          if (runnerCause) throw runnerCause
          throw transportError({
            code: failure.code,
            message: failure.message,
            retryable: failure.retryable,
            cause: internalMessage,
          })
        }
      },
      catch: (cause) =>
        isRunnerError(cause)
          ? cause
          : transportError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
    })

  const openWebSocket = (
    payload: RunnerHostModelTransportOpenPayload,
    route: CredentialAuthorizedRoute,
    stream: RunnerHostRpcStreamEmitter,
    authorizedTarget: AuthorizedRequestTarget,
    authority: {
      readonly call: AuthorizedModelEgressCallState
      readonly ticket: ModelEgressAttemptTicket
    },
  ) =>
    Effect.tryPromise({
      try: (interruption) =>
        new Promise<RunnerHostModelTransportOpenResult>((resolve, reject) => {
          const state = makeState({
            transport: "websocket",
            stream,
            call: authority.call,
            ticket: authority.ticket,
            requestTarget: payload.requestTarget,
            normalizedRequestTarget: authorizedTarget.normalizedRequestTarget,
            metering: authorizedTarget.metering,
            charged: route,
          })
          states.set(state.metrics.streamId, state)
          abortTransportStateOnInterruption(state, interruption)
          const emit = eventEmitter(state)
          let emission: Promise<void> = Promise.resolve()
          let emitFailure: unknown
          const enqueue = (event: TransportEventDraft) => {
            emission = emission
              .then(() => emit(event))
              .catch((cause) => {
                emitFailure ??= cause
              })
            return emission
          }
          const finish = (
            outcome: ModelEgressCallOutcome,
            resolveResult: boolean,
            cause?: unknown,
          ) => {
            void emission
              .then(() => Effect.runPromise(finalizeState(state, outcome)))
              .then((result) => {
                if (resolveResult && emitFailure === undefined) resolve(result)
                else
                  reject(
                    cause ??
                      transportError({
                        code: "model_egress_websocket_failed",
                        message:
                          emitFailure instanceof Error
                            ? redactCredential(emitFailure.message, route)
                            : "Provider WebSocket stream failed.",
                        retryable: !state.abortController.signal.aborted,
                        cause: emitFailure,
                      }),
                  )
              })
              .catch(reject)
          }
          const failureOutcome = (): ModelEgressCallOutcome =>
            state.leaseLost
              ? "lease_lost"
              : state.deadlineExceeded
                ? "deadline_exceeded"
                : state.abortController.signal.aborted
                  ? "cancelled"
                  : "failed"
          const fail = (cause: unknown) => {
            if (state.terminal) return
            state.terminal = true
            const failure = modelHttpTransportFailure({
              aborted: state.abortController.signal.aborted,
              at: now(),
              cause,
              deadlineAt: state.call.grant.deadlineAt,
              deadlineExceeded: state.deadlineExceeded,
              leaseLost: state.leaseLost,
            })
            const message = redactCredential(
              cause instanceof Error ? cause.message : String(cause),
              route,
            )
            const errorCode = state.abortController.signal.aborted
              ? failure.code
              : "model_egress_websocket_failed"
            const errorMessage = state.abortController.signal.aborted
              ? failure.message
              : message
            const retryable = state.abortController.signal.aborted
              ? failure.retryable
              : true
            void enqueue({
              type: "failed",
              error: {
                code: errorCode,
                message: errorMessage,
                retryable,
              },
            }).then(() =>
              finish(
                failureOutcome(),
                false,
                isRunnerError(cause)
                  ? cause
                  : transportError({
                      code: errorCode,
                      message: errorMessage,
                      retryable,
                      cause,
                    }),
              ),
            )
          }
          try {
            if (state.abortController.signal.aborted) {
              fail(state.abortController.signal.reason)
              return
            }
            if (route.credentialPresentation?.kind === "bearer_exchange") {
              fail(
                transportError({
                  code: "model_egress_transport_unsupported",
                  message:
                    "WebSocket model transport is not permitted on bearer-exchange routes.",
                }),
              )
              return
            }
            const headers = outboundHeaders(
              authorizedHeaders(payload.headers, route),
            )
            const protocols = payload.protocols
            const WebSocketConstructor = websocketConstructor(
              input.websocketFactory ?? input.connectionPool?.websocketFactory,
            )
            const socket = new WebSocketConstructor(
              authorizedTarget.url.toString(),
              {
                headers,
                ...(protocols ? { protocols } : {}),
                taskId: taskCaller?.taskId,
              },
            )
            state.websocket = socket
            const onAbort = () => {
              try {
                socket.close(
                  state.leaseLost ? 4001 : state.deadlineExceeded ? 4008 : 1000,
                  state.leaseLost
                    ? "lease_lost"
                    : state.deadlineExceeded
                      ? "deadline_exceeded"
                      : "attempt_closed",
                )
              } catch {
                // Socket may already be closed.
              }
              fail(state.abortController.signal.reason)
            }
            if (state.abortController.signal.aborted) {
              onAbort()
              return
            }
            state.abortController.signal.addEventListener("abort", onAbort, {
              once: true,
            })
            socket.addEventListener("open", () => {
              if (state.terminal) return
              void enqueue({
                type: "opened",
                transport: "websocket",
                grant: grantView(authority.call, authority.ticket),
                protocol: socket.protocol,
                extensions: socket.extensions,
              }).then(() => {
                if (emitFailure !== undefined && !state.terminal) {
                  try {
                    socket.close(1000, "stream_failed")
                  } catch {
                    // Socket may already be closed.
                  }
                  fail(emitFailure)
                }
              })
            })
            socket.addEventListener("message", (event) => {
              if (state.terminal) return
              void transportBytes(event.data)
                .then(({ bytes, binary }) => {
                  if (state.terminal) return undefined
                  observeResponse(state, bytes)
                  return enqueue({
                    type: "frame",
                    data: {
                      encoding: "base64",
                      data: base64FromBytes(bytes),
                    },
                    binary,
                  }).then(() => {
                    if (emitFailure !== undefined && !state.terminal) {
                      try {
                        socket.close(1000, "stream_failed")
                      } catch {
                        // Socket may already be closed.
                      }
                      fail(emitFailure)
                    }
                  })
                })
                .catch(fail)
            })
            socket.addEventListener("error", () => {
              fail(new Error("Provider WebSocket transport failed."))
            })
            socket.addEventListener("close", (event) => {
              if (state.terminal) return
              state.terminal = true
              const outcome: ModelEgressCallOutcome = state.leaseLost
                ? "lease_lost"
                : state.deadlineExceeded
                  ? "deadline_exceeded"
                  : state.abortController.signal.aborted
                    ? "cancelled"
                    : event.wasClean
                      ? "completed"
                      : "failed"
              const completed = outcome === "completed"
              const closeCause = completed
                ? undefined
                : transportError({
                    code:
                      outcome === "lease_lost"
                        ? "lease_lost"
                        : outcome === "deadline_exceeded"
                          ? "timeout"
                          : outcome === "cancelled"
                            ? "cancelled"
                            : "model_egress_websocket_failed",
                    message:
                      event.reason && event.reason.length > 0
                        ? redactCredential(event.reason, route)
                        : outcome === "lease_lost"
                          ? "The model execution lease was lost."
                          : outcome === "deadline_exceeded"
                            ? "The model provider did not respond before the deadline."
                            : outcome === "cancelled"
                              ? "The model request was cancelled."
                              : "Provider WebSocket closed abnormally.",
                    retryable: outcome !== "cancelled",
                  })
              void enqueue({
                type: "closed",
                code: event.code,
                reason: event.reason,
                wasClean: event.wasClean,
              }).then(() => finish(outcome, completed, closeCause))
            })
          } catch (cause) {
            fail(cause)
          }
        }),
      catch: (cause) =>
        isRunnerError(cause)
          ? cause
          : transportError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
    })

  const stateFor = (streamId: string) => {
    const state = states.get(streamId)
    return state
      ? Effect.succeed(state)
      : Effect.fail(
          transportError({
            code: "model_egress_stream_unknown",
            message: "The model transport stream is not active.",
          }),
        )
  }

  const mutationResult = (streamId: string) => ({
    protocolVersion: MODEL_TRANSPORT_PROTOCOL_VERSION,
    streamId,
    accepted: true as const,
  })

  const canCompleteObservedHttpResponse = (
    state: TransportState,
    reason: string | undefined,
  ) =>
    !state.websocket &&
    reason === "response_body_cancelled" &&
    state.usage.terminalResponseObserved &&
    state.status !== undefined &&
    state.status >= 200 &&
    state.status < 300

  const decodeTransportPayload = <M extends TransportMethod>(
    method: M,
    payload: ModelEgressBoundaryValue,
  ) =>
    Effect.try({
      try: () => decodeRunnerRpcRequestPayload({ method, payload }),
      catch: (cause) =>
        transportError({
          code: "model_egress_payload_invalid",
          message: `Invalid ${method} payload.`,
          cause,
        }),
    })

  const openTransport = (
    requestPayload: ModelEgressBoundaryValue,
    stream: RunnerHostRpcStreamEmitter,
    opener: TransportOpener,
  ): Effect.Effect<RunnerHostModelTransportOpenResult, RunnerError> =>
    Effect.gen(function* () {
      yield* checkFence
      const route = yield* currentRoute
      const payload = yield* decodeTransportPayload(
        "host.model_transport.open",
        requestPayload,
      )
      if (!route.policy.transports.includes(payload.transport)) {
        return yield* Effect.fail(
          transportError({
            code: "model_egress_transport_refused",
            message: `The selected route does not grant ${payload.transport} transport.`,
          }),
        )
      }
      const harnessRequest =
        input.harnessEgressRoutes === undefined
          ? undefined
          : {
              carriesBody:
                payload.body !== undefined ||
                payload.requestBodyMode === "stream",
            }
      const authorizedTarget = yield* Effect.try({
        try: () =>
          authorizedUrl({
            requestTarget: payload.requestTarget,
            ...(harnessRequest === undefined ? {} : { harnessRequest }),
            route: provisionalCredentialRoute(route),
            transport: payload.transport,
            operation: input.operation ?? "completion",
            method:
              payload.transport === "websocket"
                ? "CONNECT"
                : (payload.method ?? "POST"),
          }),
        catch: (cause) =>
          isRunnerError(cause)
            ? cause
            : transportError({
                code: "model_egress_target_refused",
                message: "Model egress refused the request target.",
                cause,
              }),
      })
      if (
        payload.protocols?.some((protocol) =>
          containsCredentialPlaceholder(protocol),
        )
      ) {
        return yield* Effect.fail(
          transportError({
            code: "model_egress_header_credential_refused",
            message:
              "Model egress refused a credential placeholder in WebSocket protocols.",
          }),
        )
      }
      const presentationRefusal = credentialPresentationRefusal(
        payload.headers,
        payload.requestTarget,
        route,
      )
      if (presentationRefusal) {
        return yield* Effect.fail(presentationRefusal)
      }
      const overrideRefusal = methodOverrideRefusal(payload.headers)
      if (overrideRefusal) {
        return yield* Effect.fail(overrideRefusal)
      }
      const credentialFreshness = input.credentialFreshness
      let rejectedCredential: ProviderOAuthCredential | undefined
      const onUnauthorized =
        opener === "processor" &&
        credentialFreshness &&
        payload.transport === "http" &&
        payload.requestBodyMode !== "stream"
          ? (credential: ProviderOAuthCredential) => {
              rejectedCredential = credential
            }
          : undefined
      yield* refuseWhenSpendingBudgetIsUsedUp(route)
      yield* refuseWhenTreeBudgetIsUsedUp()
      const authority = yield* ticketFor(
        route,
        payload,
        authorizedTarget.metering,
        opener,
      )
      const method =
        payload.transport === "websocket"
          ? "CONNECT"
          : (payload.method ?? "POST")
      return yield* withRouteCredential({
        route,
        payload,
        provisionalTarget: authorizedTarget,
        ticket: authority.ticket,
        method,
        use: (credentialRoute) =>
          Effect.gen(function* () {
            const credentialTarget = yield* Effect.try({
              try: () =>
                authorizedUrl({
                  requestTarget: payload.requestTarget,
                  ...(harnessRequest === undefined ? {} : { harnessRequest }),
                  route: credentialRoute,
                  transport: payload.transport,
                  operation: input.operation ?? "completion",
                  method,
                }),
              catch: (cause) =>
                isRunnerError(cause)
                  ? cause
                  : transportError({
                      code: "model_egress_target_refused",
                      message: "Model egress refused the request target.",
                      cause,
                    }),
            })
            return yield* payload.transport === "websocket"
              ? openWebSocket(
                  payload,
                  credentialRoute,
                  stream,
                  credentialTarget,
                  authority,
                )
              : openHttp(
                  payload,
                  credentialRoute,
                  stream,
                  credentialTarget,
                  authority,
                  onUnauthorized,
                )
          }),
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) &&
          budgetState.modelTokenReservations.has(authority.ticket.ticketId)
            ? Effect.sync(() => {
                reconcileAttemptBudget({
                  ticketId: authority.ticket.ticketId,
                  actualTokens: 0,
                  tokenCeiling: authority.call.grant.ceilings.modelTokens,
                })
              })
            : Effect.void,
        ),
        Effect.catchIf(
          () => rejectedCredential !== undefined,
          () =>
            Effect.gen(function* () {
              const rejectedAccess = rejectedCredential?.access ?? ""
              rejectedCredential = undefined
              if (credentialFreshness) {
                yield* credentialFreshness
                  .refreshAfterUnauthorized({
                    personId: route.connectionPersonId,
                    providerId: route.credentialProviderId,
                    rejectedAccess,
                  })
                  .pipe(Effect.mapError(freshnessTransportError))
              }
              if (authorizedRoute === route) authorizedRoute = undefined
              return yield* openTransport(requestPayload, stream, "refreshed")
            }),
        ),
      )
    })

  const handleOperationBoundary = (
    method: TransportMethod,
    requestPayload: ModelEgressBoundaryValue,
    stream: RunnerHostRpcStreamEmitter,
  ): Effect.Effect<
    RunnerRpcResponseResultByMethod[TransportMethod],
    RunnerError
  > => {
    switch (method) {
      case "host.model_transport.open":
        return openTransport(requestPayload, stream, "processor")
      case "host.model_transport.send":
        return Effect.gen(function* () {
          yield* checkFence
          const payload = yield* decodeTransportPayload(
            "host.model_transport.send",
            requestPayload,
          )
          const state = yield* stateFor(payload.streamId)
          const bytes = bytesFromBase64(payload.frame.data)
          observeRequest(state, bytes)
          if (state.websocket) {
            const ws = state.websocket
            yield* Effect.try({
              try: () =>
                ws.send(
                  payload.binary ? bytes : new TextDecoder().decode(bytes),
                ),
              catch: (cause) =>
                transportError({
                  code: "model_egress_send_refused",
                  message: "The model WebSocket stream is no longer writable.",
                  cause,
                }),
            })
          } else if (state.requestBodyController) {
            const controller = state.requestBodyController
            if (state.terminal || state.abortController.signal.aborted) {
              return yield* Effect.fail(
                transportError({
                  code: "model_egress_send_refused",
                  message: "The model transport stream is already closed.",
                }),
              )
            }
            yield* Effect.try({
              try: () => controller.enqueue(bytes),
              catch: (cause) =>
                transportError({
                  code: "model_egress_send_refused",
                  message: "The model transport request stream is closed.",
                  cause,
                }),
            })
            if (
              (controller.desiredSize ?? 1) <= 0 &&
              !state.terminal &&
              !state.abortController.signal.aborted
            ) {
              yield* Effect.callback<void>((resume) => {
                if (state.terminal || state.abortController.signal.aborted) {
                  resume(Effect.void)
                  return undefined
                }
                const wake = () => resume(Effect.void)
                state.requestBodyDrainWaiters.push(wake)
                return Effect.sync(() => {
                  const index = state.requestBodyDrainWaiters.indexOf(wake)
                  if (index >= 0) state.requestBodyDrainWaiters.splice(index, 1)
                })
              })
            }
          } else {
            return yield* Effect.fail(
              transportError({
                code: "model_egress_send_refused",
                message: "The model transport stream does not accept frames.",
              }),
            )
          }
          return mutationResult(payload.streamId)
        })
      case "host.model_transport.half_close":
        return Effect.gen(function* () {
          yield* checkFence
          const payload = yield* decodeTransportPayload(
            "host.model_transport.half_close",
            requestPayload,
          )
          const state = yield* stateFor(payload.streamId)
          if (!state.requestBodyController) {
            return yield* Effect.fail(
              transportError({
                code: "model_egress_half_close_refused",
                message:
                  "Only a streaming HTTP request body can be half-closed.",
              }),
            )
          }
          const controller = state.requestBodyController
          state.requestBodyController = undefined
          yield* Effect.try({
            try: () => controller.close(),
            catch: (cause) =>
              transportError({
                code: "model_egress_half_close_refused",
                message: "The streaming HTTP request body is already closed.",
                cause,
              }),
          })
          return mutationResult(payload.streamId)
        })
      case "host.model_transport.close":
        return Effect.gen(function* () {
          yield* checkFence
          const payload = yield* decodeTransportPayload(
            "host.model_transport.close",
            requestPayload,
          )
          const state = yield* stateFor(payload.streamId)
          if (state.websocket) {
            const ws = state.websocket
            yield* Effect.try({
              try: () => ws.close(payload.code ?? 1000, payload.reason ?? ""),
              catch: (cause) =>
                transportError({
                  code: "model_egress_websocket_failed",
                  message: "The model WebSocket could not be closed cleanly.",
                  cause,
                }),
            })
          } else if (canCompleteObservedHttpResponse(state, payload.reason)) {
            yield* finalizeState(state, "completed")
            state.abortController.abort("host_observed_terminal_response")
          } else {
            state.abortController.abort(payload.reason ?? "processor_closed")
          }
          return mutationResult(payload.streamId)
        })
      default:
        return Effect.fail(
          transportError({ message: "Unsupported model transport operation." }),
        )
    }
  }

  const handleOperation: AuthorizedModelEgressSession["handleOperation"] = (
    method,
    requestPayload,
    stream,
  ) => handleOperationBoundary(method, requestPayload, stream)

  const handle: AuthorizedModelEgressSession["handle"] = (
    request,
    stream: RunnerHostRpcStreamEmitter,
  ) => {
    if (!isTransportMethod(request.method)) {
      return Effect.fail(
        transportError({ message: "Unsupported model transport operation." }),
      )
    }
    return handleOperationBoundary(request.method, request.payload, stream)
  }

  const settleCalls = (
    settlementInput?: AuthorizedModelEgressSettlementInput,
  ) =>
    Effect.gen(function* () {
      yield* checkCurrentFence(
        input.isSettlementFenceCurrent ?? input.fence?.current,
      )
      const heldAccountingFailure = heldAccountingFailures.values().next().value
      if (heldAccountingFailure !== undefined)
        return yield* Effect.fail(heldAccountingFailure)
      if (budgetState.tokenBudgetExhausted) {
        return yield* Effect.fail(
          transportError({
            code: "model_egress_token_budget_exhausted" satisfies ModelBudgetRefusalCode,
            message: "The host-observed model token budget is exhausted.",
          }),
        )
      }
      if (
        input.requireDurableSettlement &&
        !input.resourceMeter &&
        calls.size > 0
      ) {
        return yield* Effect.fail(
          transportError({
            code: "model_egress_accounting_unavailable",
            message:
              "Authorized model egress cannot settle without resource accounting.",
            retryable: true,
          }),
        )
      }
      yield* Effect.forEach(
        [...states.values()].flatMap((state) =>
          state.finalization === undefined ? [] : [state.finalization],
        ),
        (finalization) => Deferred.await(finalization),
        { discard: true },
      )
      yield* checkCurrentFence(
        input.isSettlementFenceCurrent ?? input.fence?.current,
      )
      if (states.size > 0) {
        return yield* Effect.fail(
          transportError({
            code: "model_egress_stream_unsettled",
            message:
              "Model egress cannot settle while a physical provider stream remains active.",
          }),
        )
      }
      const callReceipts: ModelEgressCallReceipt[] = []
      for (const call of calls.values()) {
        if (call.settled) continue
        const answered = call.attempts.at(-1)
        if (answered === undefined) {
          reconcileSemanticTurn(call, false)
          continue
        }
        const observedUsage = call.attempts
          .flatMap((attempt) => (attempt.usage ? [attempt.usage] : []))
          .reduce<ModelEgressUsageObservation | undefined>((total, usage) => {
            if (!total) return usage
            return {
              extractor: usage.extractor,
              extractorVersion: usage.extractorVersion,
              inputTokens: total.inputTokens + usage.inputTokens,
              outputTokens: total.outputTokens + usage.outputTokens,
              reasoningTokens: total.reasoningTokens + usage.reasoningTokens,
              cacheReadTokens: total.cacheReadTokens + usage.cacheReadTokens,
              cacheWriteTokens: total.cacheWriteTokens + usage.cacheWriteTokens,
              totalTokens: total.totalTokens + usage.totalTokens,
              ...(total.model === undefined && usage.model === undefined
                ? {}
                : { model: usage.model ?? total.model }),
              observedAt: usage.observedAt,
            }
          }, undefined)
        const settledAt = now().toISOString()
        const semanticFailure =
          settlementInput?.failedSemanticRequestIds?.includes(
            call.grant.semanticRequestId,
          ) ?? false
        const outcome = semanticFailure ? "failed" : answered.outcome
        if (
          outcome === "completed" &&
          call.grant.usageExtractor !== "none" &&
          !observedUsage &&
          call.attempts.some((attempt) => attempt.metering !== "unmetered")
        ) {
          yield* Effect.logWarning(
            "A completed model call did not produce host-observed provider usage, so it is recorded without usage.",
          ).pipe(
            Effect.annotateLogs({
              callGrantId: call.grant.callGrantId,
              routeId: call.grant.routeRef.routeId,
            }),
          )
        }
        let receiptDraft: Types.Mutable<ModelEgressCallReceipt> = {
          schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
          receiptId: callReceiptId(call),
          callGrantId: call.grant.callGrantId,
          semanticRequestId: call.grant.semanticRequestId,
          caller: call.grant.caller,
          purpose: call.grant.purpose,
          operation: call.grant.operation,
          routeRef: call.grant.routeRef,
          transport: answered.transport,
          attempts: call.attempts.length,
          status: answered.status,
          request: { bytes: answered.request.bytes },
          response: { bytes: answered.response.bytes },
          debitRefs: call.attempts.flatMap((attempt) => attempt.debitRefs),
          openedAt: call.attempts[0]?.openedAt ?? settledAt,
          firstByteAt: answered.firstByteAt,
          settledAt,
          outcome,
        }
        if (observedUsage !== undefined) {
          receiptDraft = { ...receiptDraft, usage: observedUsage }
          if (observedUsage.model !== undefined)
            receiptDraft = { ...receiptDraft, servedModel: observedUsage.model }
        }
        if (call.usageLimitResetsAt !== undefined)
          receiptDraft = {
            ...receiptDraft,
            usageLimitResetsAt: call.usageLimitResetsAt,
          }
        const callReceipt = yield* decodeModelEgressCallReceipt(
          receiptDraft,
        ).pipe(
          Effect.mapError((cause) =>
            transportError({
              code: "model_egress_receipt_invalid",
              message: "The model call receipt is invalid.",
              cause,
            }),
          ),
        )
        callReceipts.push(callReceipt)
        yield* checkCurrentFence(
          input.isSettlementFenceCurrent ?? input.fence?.current,
        )
        call.settled = true
        reconcileSemanticTurn(call, outcome === "completed")
      }
      yield* checkCurrentFence(
        input.isSettlementFenceCurrent ?? input.fence?.current,
      )
      const allCalls = [...calls.values()]
      const debitRefs = new Set(
        allCalls.flatMap((call) =>
          call.attempts.flatMap((attempt) => attempt.debitRefs),
        ),
      )
      return {
        schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
        receiptIds: allCalls.flatMap((call) =>
          call.settled ? [callReceiptId(call)] : [],
        ),
        evidenceRefs: [],
        debitRefs: [...debitRefs],
        calls: callReceipts,
        ...(chargedConnection.personId === undefined
          ? {}
          : { connectionPersonId: chargedConnection.personId }),
      }
    })

  return {
    handles: isTransportMethod,
    prepare: () => prepareCall(initialSemanticRequestId).pipe(Effect.asVoid),
    handle,
    handleOperation,
    settle: (settlementInput) => settleCalls(settlementInput),
    closeAll: () =>
      Effect.promise(async () => {
        bearerExchange.close()
        const active = [...states.values()]
        for (const state of active) {
          state.abortController.abort("attempt_closed")
          if (state.websocket) {
            try {
              state.websocket.close(1000, "attempt_closed")
            } catch {
              // Socket may already be closed.
            }
          }
        }
        await Promise.allSettled(active.map((state) => state.terminalPromise))
        for (const ticketId of localBudgetReservationTicketIds) {
          const reservation = budgetState.modelTokenReservations.get(ticketId)
          if (!reservation) continue
          budgetState.modelTokenReservations.delete(ticketId)
          budgetState.reservedModelTokens = Math.max(
            0,
            budgetState.reservedModelTokens - reservation.maximumTokens,
          )
        }
        localBudgetReservationTicketIds.clear()
        for (const call of calls.values()) {
          reconcileSemanticTurn(
            call,
            call.attempts.some((attempt) => attempt.outcome === "completed"),
          )
        }
      }),
  }
}
