import { isTaskInspectionPath } from "@outer/gate/contracts/task-inspection"
import { VM_SETUP_FETCH_TIMEOUT_SECONDS } from "@outer/services/place"
import type { AttemptApiEgressRoute } from "#outer/egress/attempt-api-egress"
import { RepositoryRouteCredentialAuthority } from "#outer/folders/repository-route-grant-credentials"
import { closeDescriptor } from "#outer/local-places/descriptor-handover"
import { timingSafeEqual } from "node:crypto"
import http, { type IncomingMessage, type ServerResponse } from "node:http"
import https from "node:https"
import net from "node:net"
import type { Duplex, Readable } from "node:stream"
import tls from "node:tls"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { ExecutionCredentialScopeSchema } from "@outer/gate/contracts/execution-credentials"
import {
  type ExecutionDestinationDecision,
  ExecutionDestinationPolicySchema,
  ExecutionInternalDestinationGrantSchema,
  EXECUTION_EGRESS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-egress"
import {
  Cause,
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schema,
  Scope,
} from "effect"
import { HostCredentialAuthority } from "#outer/credentials/host-credential-authority"
import { SpaceCredentialAttemptAuthority } from "#outer/credentials/space-credential-attempt-authority"
import {
  type CellTrustAuthority,
  createInstanceCellTrustAuthorities,
  type HeldCellTrustAuthority,
  type KeptCellTrustAuthority,
  restoreCellTrustAuthority,
} from "#outer/egress/cell-trust-authority"
import {
  keepHeldForwardersRunning,
  keptAuthorityHeld,
  readKeptAuthority,
  refreshHeldTrust,
  sweepUnheldAuthorities,
  taskHoldsEgress,
  writeKeptAuthority,
} from "#outer/egress/held-egress"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  CellEgressPublicDialer,
  type CellEgressPublicRoute,
  ExecutionDestinationPolicyService,
  directPublicRoute,
} from "#outer/egress/destination-policy"
import {
  bindCellAuthorization,
  classifyRepositoryRequest,
  githubGraphqlRepository,
  repositoryRouteMatchesOrigin,
  outboundAuthorization,
  redactRequestPath,
} from "#outer/egress/git-http-authentication"
import {
  HostHttpFetch,
  HostHttpFetchError,
  type HostHttpFetchRequest,
} from "#outer/egress/host-http-fetch"
import {
  type RepositoryRouteGrant,
  RepositoryRouteGrantRepository,
  type RepositoryRouteLaunchBinding,
  repositoryRouteCoversHost,
  repositoryRoutePlaceholder,
  repositoryRouteCredentialVersion,
  repositoryRouteUrl,
} from "#outer/egress/repository-route-grant"
import { responseContainsCredential } from "#outer/egress/credential-response"
import {
  passwordMethodMatches,
  passwordPathMatches,
  passwordSiteIsLocal,
  passwordSiteMatches,
} from "@outer/gate/contracts/passwords"
import {
  type CarriedSecret,
  carriedSecrets,
  CellEgressSecretSwaps,
  swappedHeaders,
} from "#outer/egress/cell-egress-secret-swaps"
import {
  CellEgressRemoteMcp,
  REMOTE_MCP_GRANT_HEADER,
  remoteMcpEndpointMatches,
} from "#outer/egress/cell-egress-remote-mcp"
import {
  decodeVmPackageRequest,
  VmPackageCache,
  VmPackageCacheError,
  VM_PACKAGE_CACHE_ORIGIN,
  VM_PACKAGE_MAXIMUM_BYTES,
} from "#outer/egress/vm-package-cache"
import {
  PrivateNetworks,
  type PrivateNetworkSession,
} from "#outer/private-network/service"
import type { PrivateNetworkConfiguration } from "@outer/gate/contracts/private-network"
import { ComputerServices } from "#outer/private-network/computer-services"
import { RepositoryAccounts } from "#outer/plugins/repository-accounts"
import {
  McpServerSecrets,
  type McpServerSecretSwap,
} from "#outer/egress/mcp-server-secrets"
import { privateNetworkRelay } from "#outer/private-network/relay"
import {
  egressCallMeter,
  egressResponse,
  egressTunnel,
  revealScopedCredential,
} from "#outer/egress/egress-call"
import * as Crypto from "@outer/utils/crypto"

/**
 * Cell-facing credential egress broker (architecture sections 5.5 and 5.8).
 *
 * One listener per cell launch. Ordinary `git`/`gh` inside the cell speak
 * plain HTTP proxying or CONNECT to this listener with launch-bound proxy
 * credentials and the launch CA as their only extra trust. The broker
 * terminates TLS with a launch-issued leaf, matches every request to an
 * exact Space/repository route grant, answers Basic challenges itself, binds
 * the presented placeholder, releases the credential through the host
 * credential authority at the terminal boundary, and forwards through the
 * host HTTP fetch authority (destination policy, peer validation, limits,
 * semantic receipts). Every request leaves a redacted observed receipt.
 *
 * Provider policy (protected branches, force-push, token scope) is delegated:
 * the broker reports observed transport/HTTP outcomes and never invents a ref
 * update or merge result.
 */

function hostRoutesFirst(
  left: RepositoryRouteGrant,
  right: RepositoryRouteGrant,
) {
  return (
    Number(repositoryRouteCoversHost(right.repository)) -
    Number(repositoryRouteCoversHost(left.repository))
  )
}

function githubCliEnvironment(
  grants: ReadonlyArray<RepositoryRouteGrant>,
): Readonly<Record<string, string>> {
  const candidates = grants.filter(
    (grant) =>
      grant.operations.some(
        (operation) => operation === "api_read" || operation === "api_write",
      ) &&
      grant.credential.schemes.some(
        (scheme) => scheme === "bearer" || scheme === "token",
      ),
  )
  const hostWide = candidates.filter((candidate) =>
    repositoryRouteCoversHost(candidate.repository),
  )
  const chosen = hostWide.length > 0 ? hostWide : candidates
  if (chosen.length !== 1) return {}
  const grant = chosen[0]
  if (!grant) return {}
  const host = grant.repository.hostname
  const placeholder = repositoryRoutePlaceholder(grant)
  return host === "github.com" || host === "api.github.com"
    ? { GH_TOKEN: placeholder, GH_HOST: "github.com" }
    : {
        GH_ENTERPRISE_TOKEN: placeholder,
        GH_HOST:
          grant.repository.port === 443
            ? host
            : `${host}:${grant.repository.port}`,
      }
}

const CELL_EGRESS_BROKER_RECEIPT_SCHEMA_VERSION =
  "cell-egress-broker-receipt.v1" as const

const PROXY_REALM = "outer-cell-broker"
const PROXY_USERNAME = "outer-cell"

export function cellProxyGitCredentialReset(proxyUrl: string) {
  const proxy = new URL(proxyUrl)
  return {
    key: `credential.${proxy.protocol}//${proxy.host}.helper`,
    value: "",
  }
}
const MAXIMUM_TUNNELS = 32
const RECEIPTS_KEPT = 256
const OPEN_MAXIMUM_TUNNELS = 64
const NETWORK_CARD_MAXIMUM_TUNNELS = 256
const OPEN_MAXIMUM_BYTES = 8_589_934_592
const OPEN_CONNECT_TIMEOUT_MILLISECONDS = 30_000
const OPEN_MAXIMUM_ADDRESS_ATTEMPTS = 4
const MAXIMUM_HEADER_BYTES = 32 * 1024
const API_SOCKET_REQUEST_BASE = "http://api.socket.invalid"
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
])
const CELL_DROPPED_REQUEST_HEADERS = new Set([
  ...HOP_BY_HOP_HEADERS,
  "accept-encoding",
  "authorization",
  "content-length",
  "cookie",
  "expect",
  "host",
])
const RELAY_DROPPED_RESPONSE_HEADERS = new Set([
  ...HOP_BY_HOP_HEADERS,
  "content-length",
  "set-cookie",
])

const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)

export const CellEgressBrokerReceiptOutcomeSchema = Schema.Literals([
  "proxy_authentication_refused",
  "destination_refused",
  "operation_refused",
  "challenge_issued",
  "credential_refused",
  "http_observed",
  "tunnel_observed",
  "transport_failed",
  "limit_exceeded",
  "cancelled",
  "outcome_unknown",
])
export type CellEgressBrokerReceiptOutcome = Schema.Schema.Type<
  typeof CellEgressBrokerReceiptOutcomeSchema
>

export const CellEgressBrokerReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(CELL_EGRESS_BROKER_RECEIPT_SCHEMA_VERSION),
  receiptId: GatewayNonEmptyStringSchema,
  launchId: GatewayNonEmptyStringSchema,
  cellId: GatewayNonEmptyStringSchema,
  egressAttemptId: GatewayNonEmptyStringSchema,
  attemptId: GatewayNonEmptyStringSchema,
  taskId: GatewayNonEmptyStringSchema,
  routeGrantId: Schema.NullOr(GatewayNonEmptyStringSchema),
  credentialGrantIds: Schema.Array(GatewayNonEmptyStringSchema),
  semanticReceiptIds: Schema.Array(GatewayNonEmptyStringSchema),
  destination: Schema.NullOr(
    Schema.Struct({
      scheme: Schema.Literals(["http", "https", "tcp"]),
      hostname: GatewayNonEmptyStringSchema,
      port: Schema.Int.check(
        Schema.isGreaterThan(0),
        Schema.isLessThanOrEqualTo(65_535),
      ),
    }),
  ),
  method: Schema.NullOr(GatewayNonEmptyStringSchema),
  /** Pathname retained; query values redacted at record time. */
  redactedPath: Schema.NullOr(GatewayNonEmptyStringSchema),
  pathRedaction: Schema.Literal("query_values_redacted"),
  observed: Schema.Struct({
    requestBytes: NonNegativeIntegerSchema,
    responseBytes: NonNegativeIntegerSchema,
    durationMilliseconds: NonNegativeIntegerSchema,
  }),
  outcome: CellEgressBrokerReceiptOutcomeSchema,
  /** Observed upstream HTTP status; null when nothing was observed. */
  httpStatus: Schema.NullOr(NonNegativeIntegerSchema),
  refusalReason: Schema.NullOr(GatewayNonEmptyStringSchema),
  /** Branch, ref, merge, and token-scope decisions belong to the remote provider. */
  providerPolicy: Schema.Literal("delegated"),
  enforcement: Schema.Literals(["cooperative", "enforced"]),
  startedAt: GatewayNonEmptyStringSchema,
  completedAt: GatewayNonEmptyStringSchema,
}).check(
  Schema.makeFilter((receipt) =>
    receipt.outcome === "http_observed" && receipt.httpStatus === null
      ? "An observed HTTP outcome records its status."
      : receipt.outcome !== "http_observed" && receipt.httpStatus !== null
        ? "Only an observed HTTP outcome records a status."
        : undefined,
  ),
)
export type CellEgressBrokerReceipt = Schema.Schema.Type<
  typeof CellEgressBrokerReceiptSchema
>

const decodeReceipt = Schema.decodeUnknownSync(CellEgressBrokerReceiptSchema, {
  onExcessProperty: "error",
})

export class CellEgressBrokerError extends Data.TaggedError(
  "CellEgressBrokerError",
)<{
  readonly code: "listen_failed" | "closed" | "invalid_launch"
  readonly message: string
  readonly cause?: unknown
}> {}

export type CellEgressBrokerBindInput = RepositoryRouteLaunchBinding & {
  readonly packageCache?: boolean
  readonly apiRoute?: AttemptApiEgressRoute
  readonly apiSocket?: string
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
  readonly enforcement: "cooperative" | "enforced"
  readonly networkPosture?: CellEgressNetworkPosture
  readonly mcpServers?: {
    readonly networkPosture: () => CellEgressNetworkPosture
  }
  readonly networkCard?: {
    readonly networkPosture: () => CellEgressNetworkPosture
  }
  readonly lockedByDeclaredEffects?: boolean
  readonly controlPlaneHostnames?: ReadonlyArray<string>
  readonly limits?: {
    readonly maximumTunnels?: number
    readonly maximumBytes?: number
  }
  readonly upstreamTrust?: {
    readonly certificateAuthorities: ReadonlyArray<string>
  }
  readonly trustRenewed?: (
    renewed: CellEgressRenewedAuthority,
  ) => Effect.Effect<void>
}

export type CellEgressRenewedAuthority = {
  readonly certificateAuthorityPem: string
  readonly certificateAuthorityFingerprint: string
}

export type CellEgressBrokerEnvironmentInput = {
  readonly certificateAuthorityPath: string
  readonly trustBundlePath?: string
  readonly proxyEndpoint?: { readonly address: string; readonly port: number }
  readonly noProxy?: string
}

export type CellEgressNetworkPosture = "open" | "locked" | "direct" | "off"

const POSTURE_REACH = {
  off: 0,
  locked: 1,
  open: 2,
  direct: 3,
} as const satisfies Readonly<Record<CellEgressNetworkPosture, number>>

const narrowestPosture = (
  postures: ReadonlyArray<CellEgressNetworkPosture>,
): CellEgressNetworkPosture =>
  postures.reduce<CellEgressNetworkPosture | undefined>(
    (narrowest, posture) =>
      narrowest === undefined ||
      POSTURE_REACH[posture] < POSTURE_REACH[narrowest]
        ? posture
        : narrowest,
    undefined,
  ) ?? "off"

const WEB_ACCESS_OFF = "web_access_off"
const WEB_ACCESS_OFF_MESSAGE =
  "Web access is off for this place, so its commands do not reach the network. Turn on web access for the place to give them the network."
const NETWORK_LOCKED = "network_locked"
const NETWORK_LOCKED_MESSAGE =
  "This Space's network is locked, so its commands reach only what the Space grants, such as its repositories and MCP servers. Set the Space's network to open to give them the web."
const DECLARED_EFFECTS_LOCKED = "declared_effects_locked"
const DECLARED_EFFECTS_LOCKED_MESSAGE =
  "This Task declares the outward effects it may have, so its commands reach only what the Space grants, such as its repositories and MCP servers, and not the web."

export type UnboundCellEgressLaunch = {
  readonly proxyUrl: string
  readonly certificateAuthorityPem: string
  readonly certificateAuthorityFingerprint: string
  readonly outboundEndpoint: { readonly address: string; readonly port: number }
  readonly environment: (
    input: CellEgressBrokerEnvironmentInput,
  ) => Readonly<Record<string, string>>
  readonly bind: (
    input: CellEgressBrokerBindInput,
  ) => Effect.Effect<CellEgressBrokerLaunch, CellEgressBrokerError>
  readonly relayed?: RelayedCellEgressLaunchMaterial
}

export type RelayedCellEgressLaunchMaterial = {
  readonly launchId: string
  readonly launchSecret: string
  readonly authority: KeptCellTrustAuthority
}

export type CellEgressBrokerLaunch = Omit<UnboundCellEgressLaunch, "bind"> & {
  readonly apiClient?: Pick<AttemptApiEgressRoute, "grant" | "endpoint">
  readonly apiSocket?: string
  readonly cellId: string
  readonly egressAttemptId: string
  readonly attemptId: string
  readonly networkPosture: CellEgressNetworkPosture
  readonly routeConfiguration: () => Effect.Effect<{
    readonly repositories: ReadonlyArray<string>
    readonly privateDestinations: PrivateNetworkConfiguration["allowedDestinations"]
    readonly git: ReadonlyArray<{
      readonly key: string
      readonly value: string
    }>
    readonly githubCli: Readonly<Record<string, string>>
  }>
  readonly listReceipts: () => Effect.Effect<
    ReadonlyArray<CellEgressBrokerReceipt>
  >
}

type ListenedLaunch = {
  readonly launchId: string
  readonly trust: CellTrustAuthority
  readonly expectedProxyAuthorization: string
  readonly closed: () => boolean
}

type ListenerLaunch = {
  readonly launchId: string
  readonly expectedProxyAuthorization: string
  bound: BoundHandlers | undefined
}

type OpenedListener = {
  readonly address: string
  readonly port: number
  readonly relayed: boolean
  readonly apiSocket: string | undefined
  readonly hold: () => HeldCellTrustAuthority
  readonly closed: () => boolean
  readonly add: (launch: ListenerLaunch) => void
  readonly remove: (launchId: string) => void
  readonly postures: () => ReadonlyArray<CellEgressNetworkPosture>
}

type BoundHandlers = {
  readonly request: (request: IncomingMessage, response: ServerResponse) => void
  readonly api: (request: IncomingMessage, response: ServerResponse) => void
  readonly connect: (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => void
  readonly posture: () => CellEgressNetworkPosture
  readonly card: boolean
  readonly release: Effect.Effect<void>
}

export type CellEgressCardInput = {
  readonly cellId: string
  readonly spaceId: string
  readonly personId: string
}

export type CellEgressCard = {
  readonly proxyUrl: string
}

export type SharedCellEgressListener = {
  readonly outboundEndpoint: { readonly address: string; readonly port: number }
  readonly listen: Effect.Effect<
    UnboundCellEgressLaunch,
    CellEgressBrokerError,
    Scope.Scope
  >
  readonly listenWithSecret: (
    launchSecret: string,
  ) => Effect.Effect<
    UnboundCellEgressLaunch,
    CellEgressBrokerError,
    Scope.Scope
  >
  readonly restore: (
    material: RelayedCellEgressLaunchMaterial,
  ) => Effect.Effect<
    UnboundCellEgressLaunch,
    CellEgressBrokerError,
    Scope.Scope
  >
  readonly card: (
    input: CellEgressCardInput,
  ) => Effect.Effect<CellEgressCard, CellEgressBrokerError, Scope.Scope>
}

type KeptTrust = {
  readonly trust: CellTrustAuthority
  readonly owned: boolean
  holders: number
}

const KEPT_AUTHORITY_CHECK_EVERY = Duration.seconds(15)

export type CellEgressBrokerKeptAuthority = {
  readonly certificateAuthorities: ReadonlyArray<string>
}

export type RelayedCellEgressDescriptors = {
  readonly egress: number | undefined
  readonly api: number | undefined
}

export type RelayedCellEgressListener = SharedCellEgressListener & {
  readonly accept: (socket: Duplex) => void
  readonly acceptApi: (socket: Duplex) => void
  readonly adopt: (
    descriptors: RelayedCellEgressDescriptors,
  ) => Effect.Effect<void, CellEgressBrokerError>
  readonly release: Effect.Effect<void>
}

export type CellEgressBrokerApi = {
  readonly keepAuthority: (launch: {
    readonly taskId: string
    readonly proxyAuthorization: string
  }) => Effect.Effect<Option.Option<CellEgressBrokerKeptAuthority>>
  readonly listen: Effect.Effect<
    UnboundCellEgressLaunch,
    CellEgressBrokerError,
    Scope.Scope
  >
  readonly share: Effect.Effect<
    SharedCellEgressListener,
    CellEgressBrokerError,
    Scope.Scope
  >
  readonly relay: (input: {
    readonly port: number
    readonly apiSocket: string | undefined
  }) => Effect.Effect<
    RelayedCellEgressListener,
    CellEgressBrokerError,
    Scope.Scope
  >
}

export class CellEgressBroker extends Context.Service<
  CellEgressBroker,
  CellEgressBrokerApi
>()("@outer/distro/CellEgressBroker") {}

export type Target = {
  readonly scheme: "http" | "https"
  readonly hostname: string
  readonly port: number
}

type ReceiptDestination = {
  readonly scheme: "http" | "https" | "tcp"
  readonly hostname: string
  readonly port: number
}

export type ReceiptDraft = {
  readonly startedAt: number
  readonly routeGrantId?: string | null
  readonly credentialGrantIds?: ReadonlyArray<string>
  readonly semanticReceiptIds?: ReadonlyArray<string>
  readonly destination?: ReceiptDestination | null
  readonly method?: string | null
  readonly redactedPath?: string | null
  readonly requestBytes?: number
  readonly responseBytes?: number
  readonly outcome: CellEgressBrokerReceiptOutcome
  readonly httpStatus?: number | null
  readonly refusalReason?: string | null
}

function constantTimeEquals(left: string, right: string) {
  const leftBuffer = Buffer.from(left, "utf8")
  const rightBuffer = Buffer.from(right, "utf8")
  return (
    leftBuffer.byteLength === rightBuffer.byteLength &&
    timingSafeEqual(leftBuffer, rightBuffer)
  )
}

function parseConnectTarget(raw: string | undefined): Target | null {
  const match =
    raw?.match(/^([A-Za-z0-9.-]+):(\d{1,5})$/u) ??
    raw?.match(/^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/u)
  if (!match) return null
  const port = Number(match[2])
  if (port <= 0 || port > 65_535) return null
  const hostname = match[1]!.toLowerCase()
  if (hostname.includes(":") && !net.isIPv6(hostname)) return null
  return { scheme: "https", hostname, port }
}

function targetAuthority(target: Target) {
  return `${target.hostname.includes(":") ? `[${target.hostname}]` : target.hostname}:${target.port}`
}

function cellRequestHeaders(headers: IncomingMessage["headers"]) {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    const normalized = name.toLowerCase()
    if (value === undefined || CELL_DROPPED_REQUEST_HEADERS.has(normalized)) {
      continue
    }
    result[normalized] = Array.isArray(value) ? value.join(", ") : value
  }
  return result
}

const PUBLIC_DROPPED_REQUEST_HEADERS = new Set([
  ...HOP_BY_HOP_HEADERS,
  "host",
  REMOTE_MCP_GRANT_HEADER,
])
const REMOTE_MCP_MAXIMUM_REQUEST_BYTES = 16_777_216
const PLACEHOLDER_INSPECTED_REQUEST_BYTES = 67_108_864

function insufficientScope(headers: Readonly<Record<string, string>>) {
  const challenge = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === "www-authenticate",
  )?.[1]
  if (challenge === undefined || !/error="?insufficient_scope/u.test(challenge))
    return undefined
  return { scope: /scope="([^"]*)"/u.exec(challenge)?.[1] }
}

function publicRequestHeaders(headers: IncomingMessage["headers"]) {
  const result: Record<string, string | ReadonlyArray<string>> = {}
  for (const [name, value] of Object.entries(headers)) {
    const normalized = name.toLowerCase()
    if (value === undefined || PUBLIC_DROPPED_REQUEST_HEADERS.has(normalized))
      continue
    result[normalized] = value
  }
  result.connection = "close"
  return result
}

function relayResponseHeaders(headers: Readonly<Record<string, string>>) {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !RELAY_DROPPED_RESPONSE_HEADERS.has(name.toLowerCase()),
    ),
  )
}

class RequestBodyClosed extends Data.TaggedError("RequestBodyClosed") {}

function readBody(request: IncomingMessage, limit: number) {
  return new Promise<{ readonly body: Buffer; readonly overflow: boolean }>(
    (resolve, reject) => {
      const chunks: Buffer[] = []
      let received = 0
      let overflow = false
      request.on("data", (chunk: Buffer | string) => {
        if (overflow) return
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        received += buffer.byteLength
        if (received > limit) {
          overflow = true
          chunks.length = 0
          request.resume()
          return
        }
        chunks.push(buffer)
      })
      request.on("end", () =>
        resolve({ body: Buffer.concat(chunks), overflow }),
      )
      request.on("error", reject)
      const closedEarly = () => {
        if (!request.complete) reject(new RequestBodyClosed())
      }
      if (request.destroyed) closedEarly()
      else request.on("close", closedEarly)
    },
  )
}

function credentialValue(credential: {
  readonly type: "api_key" | "oauth"
  readonly key?: string
  readonly access?: string
}) {
  const value =
    credential.type === "api_key" ? credential.key : credential.access
  if (!value) {
    throw new TypeError("The granted credential has no usable request value.")
  }
  return value
}

function fetchFailureOutcome(
  code: HostHttpFetchError["code"],
): CellEgressBrokerReceiptOutcome {
  const outcomes = {
    cancelled: "cancelled",
    limit_exceeded: "limit_exceeded",
    destination_denied: "destination_refused",
    redirect_denied: "destination_refused",
    peer_refused: "destination_refused",
    transport_failed: "transport_failed",
    content_encoding_denied: "transport_failed",
    invalid_request: "transport_failed",
    authority_failed: "outcome_unknown",
    receipt_failed: "outcome_unknown",
  } satisfies Record<HostHttpFetchError["code"], CellEgressBrokerReceiptOutcome>
  return outcomes[code]
}

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** True when the placeholder appears anywhere outside the Authorization header. */
function carriesPlaceholder(url: URL, placeholder: string) {
  if (url.pathname.includes(placeholder) || url.search.includes(placeholder)) {
    return true
  }
  if (safeDecode(url.pathname).includes(placeholder)) return true
  for (const [key, value] of url.searchParams) {
    if (key.includes(placeholder) || value.includes(placeholder)) return true
  }
  return false
}

function writeRaw(
  socket: Duplex,
  status: number,
  reason: string,
  headers: ReadonlyArray<string>,
) {
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\n${headers.map((header) => `${header}\r\n`).join("")}Content-Length: 0\r\nConnection: close\r\n\r\n`,
  )
}

function refuse(
  response: ServerResponse,
  status: number,
  reason: string,
  headers: Readonly<Record<string, string>> = {},
  code?: string,
  message?: string,
) {
  const body = Buffer.from(
    JSON.stringify({
      refusal: reason,
      code,
      ...(message === undefined ? {} : { data: { message } }),
    }),
    "utf8",
  )
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(body.byteLength),
    "x-outer-broker-refusal": reason,
    connection: "close",
    ...headers,
  })
  response.end(body)
}

function serveApiSocket(path: string, handle: BoundHandlers["api"]) {
  return Effect.acquireRelease(
    Effect.callback<
      { readonly server: http.Server; readonly sockets: Set<Duplex> },
      CellEgressBrokerError
    >((resume) => {
      const sockets = new Set<Duplex>()
      const server = http.createServer(
        { maxHeaderSize: MAXIMUM_HEADER_BYTES },
        handle,
      )
      server.on("connection", (socket) => {
        sockets.add(socket)
        socket.once("close", () => sockets.delete(socket))
      })
      server.on("clientError", (_cause, socket) => socket.destroy())
      server.once("error", (cause) =>
        resume(
          Effect.fail(
            new CellEgressBrokerError({
              code: "listen_failed",
              message: "Cell egress broker could not open its API socket.",
              cause,
            }),
          ),
        ),
      )
      server.listen(path, () => resume(Effect.succeed({ server, sockets })))
    }),
    ({ server, sockets }) =>
      Effect.sync(() => {
        server.close()
        for (const socket of sockets) socket.destroy()
      }),
  ).pipe(Effect.as(path))
}

export const cellEgressBrokerLayer = Layer.effect(
  CellEgressBroker,
  Effect.gen(function* () {
    const folderCredentials = yield* Effect.serviceOption(
      RepositoryRouteCredentialAuthority,
    )
    const routes = yield* RepositoryRouteGrantRepository
    const credentials = yield* HostCredentialAuthority
    const spaceCredentials = yield* Effect.serviceOption(
      SpaceCredentialAttemptAuthority,
    )
    const hostHttp = yield* HostHttpFetch
    const packageCache = yield* Effect.serviceOption(VmPackageCache)
    const destinations = yield* ExecutionDestinationPolicyService
    const publicDialer = yield* Effect.serviceOption(CellEgressPublicDialer)
    const publicRoute = Option.isSome(publicDialer)
      ? publicDialer.value.route
      : directPublicRoute
    const opensTunnel =
      Option.isSome(publicDialer) && publicDialer.value.opensTunnel
        ? publicDialer.value.opensTunnel
        : () => false
    const effectCrypto = yield* Crypto.Crypto
    const keptFiles = yield* Effect.context<FileSystem | Path>()
    const boundTrusts = new Map<
      string,
      {
        readonly taskId: string
        readonly trust: CellTrustAuthority
        readonly renewed:
          | ((renewed: CellEgressRenewedAuthority) => Effect.Effect<void>)
          | undefined
      }
    >()
    const keptTrusts = new Map<string, KeptTrust>()
    const renewDue = (taskId: string, kept: KeptTrust) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        if (now < kept.trust.renewsAt() || !kept.trust.renew(new Date(now)))
          return
        const keeping = kept.trust.kept()
        if (keeping !== undefined && (yield* taskHoldsEgress(taskId)))
          yield* writeKeptAuthority(taskId, keeping)
        const renewed: CellEgressRenewedAuthority = {
          certificateAuthorityPem: kept.trust.certificateAuthorityPem,
          certificateAuthorityFingerprint:
            kept.trust.certificateAuthorityFingerprint,
        }
        const heldFolders = yield* refreshHeldTrust(taskId, renewed)
        let launches = 0
        for (const bound of boundTrusts.values())
          if (bound.trust === kept.trust && bound.renewed !== undefined) {
            yield* bound.renewed(renewed)
            launches += 1
          }
        yield* Effect.logInfo(
          "A Task's kept certificate authority was renewed with its own key before it expired, so the processes that trust it keep reaching the network.",
          {
            taskId,
            notAfter: kept.trust.notAfter,
            heldFolders,
            launches,
          },
        )
      }).pipe(
        Effect.provide(keptFiles),
        Effect.catch((cause) =>
          Effect.logWarning(
            "A Task's kept certificate authority could not be renewed.",
            { taskId, cause: String(cause) },
          ),
        ),
      )
    const forgetUnkept = (taskId: string, kept: KeptTrust) =>
      Effect.gen(function* () {
        if (keptTrusts.get(taskId) !== kept || kept.holders > 0) return
        if (!kept.trust.disposed() && (yield* keptAuthorityHeld(taskId))) return
        keptTrusts.delete(taskId)
        if (kept.owned) kept.trust.dispose()
      }).pipe(Effect.provide(keptFiles))
    const keepHeldEgress = Effect.gen(function* () {
      for (const started of yield* keepHeldForwardersRunning)
        yield* Effect.logInfo(
          "A held egress forwarder was not running, so a new one took back its port for the Task's terminals.",
          started,
        )
      const swept = yield* sweepUnheldAuthorities
      if (swept.length > 0)
        yield* Effect.logInfo(
          "Certificate authorities kept on disk for Tasks that no longer hold egress were removed.",
          { taskIds: swept },
        )
    }).pipe(
      Effect.provide(keptFiles),
      Effect.catch((cause) =>
        Effect.logWarning(
          "The held egress forwarders and kept certificate authorities could not all be checked.",
          { cause: String(cause) },
        ),
      ),
    )
    yield* Effect.gen(function* () {
      for (const [taskId, kept] of keptTrusts) {
        yield* forgetUnkept(taskId, kept)
        if (keptTrusts.get(taskId) === kept && !kept.trust.disposed())
          yield* renewDue(taskId, kept)
      }
      yield* keepHeldEgress
    }).pipe(
      Effect.andThen(Effect.sleep(KEPT_AUTHORITY_CHECK_EVERY)),
      Effect.forever,
      Effect.forkScoped,
    )
    const secretSwaps = yield* CellEgressSecretSwaps
    const remoteMcp = yield* Effect.serviceOption(CellEgressRemoteMcp)
    const privateNetworks = yield* Effect.serviceOption(PrivateNetworks)
    const mcpServerSecrets = yield* Effect.serviceOption(McpServerSecrets)
    const computerServices = yield* Effect.serviceOption(ComputerServices)
    const repositoryAccounts = yield* Effect.serviceOption(RepositoryAccounts)

    const bindLaunch = (
      listened: ListenedLaunch,
      input: CellEgressBrokerBindInput,
    ) =>
      Effect.gen(function* () {
        const { launchId, trust, expectedProxyAuthorization } = listened
        const privateDestinations = Option.isSome(privateNetworks)
          ? yield* privateNetworks.value
              .destinations(input.spaceId)
              .pipe(Effect.orElseSucceed(() => []))
          : null
        const privateSession =
          Option.isSome(privateNetworks) &&
          privateDestinations !== null &&
          input.mcpServers === undefined &&
          input.networkCard === undefined
            ? yield* privateNetworks.value.attach({
                taskId: input.taskId,
                spaceId: input.spaceId,
                placeId: `${input.cellId}:${launchId}`,
              })
            : null
        if (privateSession !== null)
          yield* Effect.addFinalizer(() => privateSession.close)
        const binding: RepositoryRouteLaunchBinding = {
          cellId: input.cellId,
          egressAttemptId: input.egressAttemptId,
          attemptId: input.attemptId,
        }
        const receipts: CellEgressBrokerReceipt[] = []
        const spaceTokens = new Map<
          string,
          Effect.Success<
            ReturnType<
              Context.Service.Shape<
                typeof SpaceCredentialAttemptAuthority
              >["issueForRoute"]
            >
          >
        >()
        const uninspectedStreams = new Set<Readable>()
        const swaps = yield* secretSwaps.attach({
          launchId,
          taskId: input.taskId,
          closeUninspected: Effect.sync(() => {
            for (const stream of uninspectedStreams) stream.destroy()
            uninspectedStreams.clear()
          }),
        })
        yield* Effect.addFinalizer(() => secretSwaps.detach(launchId))
        const swapsHost = (hostname: string) =>
          [...swaps.values()].some((swap) =>
            passwordSiteMatches(hostname, swap.site),
          )
        const uninspected = (stream: Readable) => {
          uninspectedStreams.add(stream)
          const searched = () => uninspectedStreams.delete(stream)
          stream.once("end", searched)
          stream.once("close", searched)
        }
        const placeholderRefusal = (
          target: Target,
          url: URL,
          method: string,
          carried: ReadonlyArray<CarriedSecret>,
          plain: boolean,
        ) => {
          const elsewhere = carried.find(
            ({ swap }) => !passwordSiteMatches(target.hostname, swap.site),
          )
          const refusal =
            elsewhere !== undefined
              ? "secret_placeholder_site_mismatch"
              : target.scheme !== "https" && !plain
                ? "secret_placeholder_requires_https"
                : carried.some(
                      ({ swap }) =>
                        !passwordPathMatches(url.pathname, swap.paths),
                    )
                  ? "secret_placeholder_path_mismatch"
                  : carried.some(
                        ({ swap }) =>
                          !passwordMethodMatches(method, swap.methods),
                      )
                    ? "secret_placeholder_method_mismatch"
                    : null
          return refusal === null
            ? null
            : {
                refusal,
                message:
                  elsewhere === undefined
                    ? undefined
                    : `This request carries the placeholder of a saved password for ${elsewhere.swap.site}, which is sent only to ${elsewhere.swap.site} and its subdomains, so nothing was sent to ${target.hostname}.`,
              }
        }
        const serverSwaps: Effect.Effect<ReadonlyArray<McpServerSecretSwap>> =
          input.mcpServers !== undefined && Option.isSome(mcpServerSecrets)
            ? mcpServerSecrets.value.swaps({
                personId: input.personId,
                spaceId: input.spaceId,
              })
            : Effect.succeed([])
        const serverSwapIn = (
          request: IncomingMessage,
          url: URL,
          target: Target,
          swaps: ReadonlyArray<McpServerSecretSwap>,
        ):
          | { readonly refusal: string; readonly message: string }
          | {
              readonly headers: Readonly<Record<string, string>>
              readonly secrets: ReadonlyArray<string>
            }
          | undefined => {
          const headers = Object.entries(request.headers).flatMap(
            ([name, value]) =>
              value === undefined ||
              HOP_BY_HOP_HEADERS.has(name.toLowerCase()) ||
              name.toLowerCase() === "host"
                ? []
                : [
                    [
                      name.toLowerCase(),
                      Array.isArray(value) ? value.join(", ") : value,
                    ] as const,
                  ],
          )
          const carried = swaps.filter(
            (swap) =>
              carriesPlaceholder(url, swap.placeholder) ||
              headers.some(([, value]) => value.includes(swap.placeholder)),
          )
          if (carried.length === 0) return undefined
          const misplaced = carried.find((swap) =>
            carriesPlaceholder(url, swap.placeholder),
          )
          if (misplaced !== undefined)
            return {
              refusal: "mcp_server_secret_outside_headers",
              message: `MCP server ${misplaced.serverId} sent its secret ${misplaced.name} outside a request header, and the proxy swaps it only in headers.`,
            }
          const elsewhere = carried.find(
            (swap) =>
              target.scheme !== "https" ||
              !swap.hosts.includes(target.hostname.toLowerCase()),
          )
          if (elsewhere !== undefined)
            return {
              refusal: "mcp_server_secret_host_mismatch",
              message: `MCP server ${elsewhere.serverId}'s secret ${elsewhere.name} is sent only over https to ${elsewhere.hosts.join(", ")}, not to ${target.scheme}://${target.hostname}.`,
            }
          return {
            headers: Object.fromEntries(
              headers.flatMap(([name, value]) => {
                const swapped = carried.reduce(
                  (text, swap) =>
                    text
                      .split(swap.placeholder)
                      .join(Redacted.value(swap.secret)),
                  value,
                )
                return swapped === value ? [] : [[name, swapped] as const]
              }),
            ),
            secrets: carried.map((swap) => Redacted.value(swap.secret)),
          }
        }
        const remoteMcpServers = Option.isSome(remoteMcp)
          ? remoteMcp.value.granted(input.taskId)
          : Effect.succeed([])
        const tunnels = new WeakMap<Duplex, Target>()
        let tunnelCount = 0
        let requestSequence = 0

        const runEffect = <A, E>(effect: Effect.Effect<A, E, Crypto.Crypto>) =>
          Effect.runPromise(
            effect.pipe(Effect.provideService(Crypto.Crypto, effectCrypto)),
          )

        const record = (draft: ReceiptDraft) => {
          requestSequence += 1
          const completedAt = Date.now()
          const receipt = decodeReceipt({
            schemaVersion: CELL_EGRESS_BROKER_RECEIPT_SCHEMA_VERSION,
            receiptId: `cell-egress-receipt:${launchId}:${requestSequence}`,
            launchId,
            cellId: input.cellId,
            egressAttemptId: input.egressAttemptId,
            attemptId: input.attemptId,
            taskId: input.taskId,
            routeGrantId: draft.routeGrantId ?? null,
            credentialGrantIds: [...(draft.credentialGrantIds ?? [])],
            semanticReceiptIds: [...(draft.semanticReceiptIds ?? [])],
            destination: draft.destination ?? null,
            method: draft.method ?? null,
            redactedPath: draft.redactedPath ?? null,
            pathRedaction: "query_values_redacted",
            observed: {
              requestBytes: draft.requestBytes ?? 0,
              responseBytes: draft.responseBytes ?? 0,
              durationMilliseconds: Math.max(0, completedAt - draft.startedAt),
            },
            outcome: draft.outcome,
            httpStatus: draft.httpStatus ?? null,
            refusalReason: draft.refusalReason ?? null,
            providerPolicy: "delegated",
            enforcement: input.enforcement,
            startedAt: new Date(draft.startedAt).toISOString(),
            completedAt: new Date(completedAt).toISOString(),
          })
          receipts.push(receipt)
          if (receipts.length > RECEIPTS_KEPT) receipts.shift()
          return receipt
        }

        const networkPosture = input.networkPosture ?? "locked"
        const postureNow = () =>
          input.mcpServers?.networkPosture() ??
          input.networkCard?.networkPosture() ??
          networkPosture
        const publicReachable = () =>
          postureNow() === "open" || postureNow() === "direct"
        const lockedRefusal =
          input.lockedByDeclaredEffects === true
            ? DECLARED_EFFECTS_LOCKED
            : NETWORK_LOCKED
        const lockedMessage =
          input.lockedByDeclaredEffects === true
            ? DECLARED_EFFECTS_LOCKED_MESSAGE
            : NETWORK_LOCKED_MESSAGE
        const lockedReason =
          input.lockedByDeclaredEffects === true
            ? "This Task's declared effects keep its commands off the web"
            : "This Space's network is locked"
        const maximumTunnels =
          input.limits?.maximumTunnels ??
          (networkPosture === "direct"
            ? Number.POSITIVE_INFINITY
            : networkPosture === "open"
              ? OPEN_MAXIMUM_TUNNELS
              : MAXIMUM_TUNNELS)
        const maximumBytes =
          input.limits?.maximumBytes ??
          (networkPosture === "direct"
            ? Number.POSITIVE_INFINITY
            : OPEN_MAXIMUM_BYTES)
        const controlPlaneHostnames = [
          ...new Set([
            ...(input.controlPlaneHostnames ?? []).map((hostname) =>
              hostname.toLowerCase(),
            ),
            ...(input.apiRoute
              ? [new URL(input.apiRoute.endpoint).hostname.toLowerCase()]
              : []),
          ]),
        ]
        const upstreamSockets = new Set<Duplex>()
        let transferredBytes = 0
        let openSequence = 0
        let packageSequence = 0
        const account = (bytes: number) => {
          transferredBytes += bytes
          return transferredBytes <= maximumBytes
        }
        const relaySession: PrivateNetworkSession | null =
          input.mcpServers !== undefined || input.networkCard !== undefined
            ? null
            : Option.isNone(computerServices)
              ? privateSession
              : {
                  route: (hostname, port, reserve) =>
                    computerServices.value
                      .route({
                        spaceId: input.spaceId,
                        taskId: input.taskId,
                        hostname,
                        port,
                        ...(reserve === undefined ? {} : { reserve }),
                      })
                      .pipe(
                        Effect.flatMap((routed) =>
                          Option.isSome(routed) || privateSession === null
                            ? Effect.succeed(routed)
                            : privateSession.route(hostname, port, reserve),
                        ),
                      ),
                  close: privateSession?.close ?? Effect.void,
                }
        const privateRelay =
          relaySession === null
            ? null
            : privateNetworkRelay({
                session: relaySession,
                controlPlaneHostnames,
                record,
                account,
                reserve: () => {
                  if (
                    listened.closed() ||
                    tunnelCount >= maximumTunnels ||
                    transferredBytes >= maximumBytes
                  )
                    return false
                  tunnelCount += 1
                  return true
                },
                release: () => {
                  tunnelCount -= 1
                },
              })
        const openPolicy = (scheme: "http" | "https", port: number) =>
          Schema.decodeUnknownSync(ExecutionDestinationPolicySchema)({
            schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
            policyId: `destination-policy:cell-egress-open:${input.cellId}`,
            version: 1,
            publicDestinations: "allow",
            allowedSchemes: [scheme],
            allowedPorts: [port],
            controlPlaneHostnames,
            mixedAddressSets: "deny",
            redirectLimit: 0,
          })
        const authorizePublic = async (
          url: string,
          target: Target,
          method: string,
          swapping: boolean,
        ): Promise<
          | {
              readonly ok: true
              readonly decision: ExecutionDestinationDecision | null
              readonly routes: ReadonlyArray<CellEgressPublicRoute>
            }
          | { readonly ok: false; readonly reason: string }
        > => {
          const { scheme, port } = target
          if (postureNow() === "direct" && !swapping)
            return {
              ok: true,
              decision: null,
              routes: [publicRoute({ address: target.hostname, port })],
            }
          openSequence += 1
          const authorized = await runEffect(
            destinations
              .authorize({
                egressAttemptId: `egress-open:${launchId}:${openSequence}`,
                attemptId: input.attemptId,
                cellId: input.cellId,
                url,
                method,
                policy: openPolicy(scheme, port),
                internalGrant: null,
              })
              .pipe(Effect.result),
          )
          if (authorized._tag === "Failure")
            return {
              ok: false,
              reason: `destination_${authorized.failure.code}`,
            }
          const decision = authorized.success
          const addresses = decision.destination.resolvedAddresses.slice(
            0,
            OPEN_MAXIMUM_ADDRESS_ATTEMPTS,
          )
          if (decision.decision !== "allow" || addresses.length === 0)
            return { ok: false, reason: decision.reason }
          return {
            ok: true,
            decision,
            routes: addresses.map((selected) =>
              publicRoute({ address: selected.address, port }),
            ),
          }
        }
        const peerAccepted = (
          decision: ExecutionDestinationDecision | null,
          connectedAddress: string | null,
        ) =>
          decision === null
            ? Promise.resolve(null)
            : runEffect(
                destinations.validatePeer({
                  decision,
                  attemptId: input.attemptId,
                  cellId: input.cellId,
                  connectedAddress,
                }),
              ).then((validation) =>
                validation.outcome === "accepted" ? null : validation.reason,
              )

        const tunnelPublic = async (
          socket: Duplex,
          head: Buffer,
          target: Target,
          startedAt: number,
        ) => {
          const destination = {
            scheme: "tcp" as const,
            hostname: target.hostname,
            port: target.port,
          }
          const refuseTunnel = (
            status: number,
            reason: string,
            outcome: CellEgressBrokerReceiptOutcome,
          ) => {
            writeRaw(socket, status, "Destination Refused", [
              `X-Outer-Broker-Refusal: ${reason}`,
            ])
            socket.end()
            record({
              startedAt,
              destination,
              method: "CONNECT",
              outcome,
              refusalReason: reason,
            })
          }
          if (transferredBytes >= maximumBytes) {
            refuseTunnel(429, "launch_bytes_exceeded", "limit_exceeded")
            return
          }
          if (tunnelCount >= maximumTunnels) {
            refuseTunnel(429, "tunnel_limit", "limit_exceeded")
            return
          }
          tunnelCount += 1
          let released = false
          const release = () => {
            if (released) return
            released = true
            tunnelCount -= 1
          }
          const authorized = await authorizePublic(
            `https://${targetAuthority(target)}/`,
            target,
            "CONNECT",
            false,
          )
          if (!authorized.ok) {
            release()
            refuseTunnel(403, authorized.reason, "destination_refused")
            return
          }
          const dial = (route: CellEgressPublicRoute) => {
            const candidate = net.connect({
              host: route.host,
              port: route.port,
            })
            upstreamSockets.add(candidate)
            return new Promise<{
              readonly socket: net.Socket
              readonly outcome: string | null
            }>((resolve) => {
              const timer = setTimeout(
                () =>
                  resolve({ socket: candidate, outcome: "connect_timeout" }),
                OPEN_CONNECT_TIMEOUT_MILLISECONDS,
              )
              candidate.once("connect", () => {
                clearTimeout(timer)
                void peerAccepted(
                  authorized.decision,
                  route.observedPeer(candidate.remoteAddress ?? null),
                ).then(
                  (outcome) => resolve({ socket: candidate, outcome }),
                  () =>
                    resolve({
                      socket: candidate,
                      outcome: "peer_validation_failed",
                    }),
                )
              })
              candidate.once("error", () => {
                clearTimeout(timer)
                resolve({ socket: candidate, outcome: "connect_failed" })
              })
            })
          }
          let dialed = await dial(authorized.routes[0]!)
          for (const route of authorized.routes.slice(1)) {
            if (
              (dialed.outcome !== "connect_failed" &&
                dialed.outcome !== "connect_timeout") ||
              listened.closed() ||
              socket.destroyed
            )
              break
            dialed.socket.destroy()
            upstreamSockets.delete(dialed.socket)
            dialed = await dial(route)
          }
          const upstream = dialed.socket
          const connected = dialed.outcome
          if (connected !== null || listened.closed() || socket.destroyed) {
            upstream.destroy()
            upstreamSockets.delete(upstream)
            release()
            if (!socket.destroyed)
              refuseTunnel(
                connected === "connect_failed" ||
                  connected === "connect_timeout"
                  ? 502
                  : 403,
                connected ?? "launch_closed",
                connected === "connect_failed" ||
                  connected === "connect_timeout"
                  ? "transport_failed"
                  : "destination_refused",
              )
            return
          }
          const meter = egressCallMeter({ account })
          socket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
          egressTunnel({
            client: socket,
            upstream,
            opening: head,
            meter,
            finish: (ending) => {
              release()
              upstreamSockets.delete(upstream)
              record({
                startedAt,
                destination,
                method: "CONNECT",
                requestBytes: meter.requestBytes(),
                responseBytes: meter.responseBytes(),
                outcome:
                  ending === "limit" ? "limit_exceeded" : "tunnel_observed",
                refusalReason:
                  ending === "limit" ? "launch_bytes_exceeded" : null,
              })
            },
          })
        }

        const forwardPublic = (input2: {
          readonly request: IncomingMessage
          readonly response: ServerResponse
          readonly target: Target
          readonly url: URL
          readonly method: string
          readonly startedAt: number
          readonly redactedPath: string
          readonly body?: Buffer | undefined
          readonly credential?: {
            readonly headers: Readonly<Record<string, string>>
            readonly secrets: ReadonlyArray<string>
            readonly answered?: (
              status: number,
              headers: Readonly<Record<string, string>>,
            ) => Promise<void>
          }
        }) =>
          new Promise<void>((resolve) => {
            const { request, response, target, url, method } = input2
            const base = {
              startedAt: input2.startedAt,
              destination: target,
              method,
              redactedPath: input2.redactedPath,
            }
            if (
              transferredBytes >= maximumBytes ||
              tunnelCount >= maximumTunnels
            ) {
              const reason =
                transferredBytes >= maximumBytes
                  ? "launch_bytes_exceeded"
                  : "tunnel_limit"
              request.resume()
              refuse(response, 429, reason)
              record({
                ...base,
                outcome: "limit_exceeded",
                refusalReason: reason,
              })
              resolve()
              return
            }
            tunnelCount += 1
            const meter = egressCallMeter({ account })
            let settled = false
            const settle = (
              draft: Pick<
                ReceiptDraft,
                "outcome" | "httpStatus" | "refusalReason"
              >,
            ) => {
              if (settled) return
              settled = true
              tunnelCount -= 1
              record({
                ...base,
                requestBytes: meter.requestBytes(),
                responseBytes: meter.responseBytes(),
                ...draft,
              })
              resolve()
            }
            void authorizePublic(
              url.toString(),
              target,
              method,
              input2.credential !== undefined,
            ).then((authorized) => {
              if (!authorized.ok) {
                request.resume()
                refuse(response, 403, authorized.reason)
                settle({
                  outcome: "destination_refused",
                  refusalReason: authorized.reason,
                })
                return
              }
              const transport = target.scheme === "https" ? https : http
              let upstream: http.ClientRequest
              const fail = (
                status: number,
                reason: string,
                outcome: CellEgressBrokerReceiptOutcome,
              ) => {
                upstream.destroy()
                if (!response.headersSent && !response.destroyed)
                  refuse(response, status, reason)
                else if (!response.destroyed) response.destroy()
                settle({ outcome, refusalReason: reason })
              }
              const dial = (index: number) => {
                const route = authorized.routes[index]!
                let connected = false
                let abandoned = false
                const fallback = (
                  status: number,
                  reason: string,
                  outcome: CellEgressBrokerReceiptOutcome,
                ) => {
                  if (abandoned) return
                  if (
                    !connected &&
                    !settled &&
                    index + 1 < authorized.routes.length
                  ) {
                    abandoned = true
                    candidate.destroy()
                    dial(index + 1)
                    return
                  }
                  if (upstream === candidate) fail(status, reason, outcome)
                }
                const candidate = transport.request({
                  protocol: `${target.scheme}:`,
                  hostname: route.host,
                  port: route.port,
                  path: `${url.pathname}${url.search}`,
                  method,
                  headers: {
                    ...publicRequestHeaders(request.headers),
                    host: url.host,
                    ...input2.credential?.headers,
                  },
                  agent: false,
                  ...(target.scheme === "https"
                    ? {
                        servername: net.isIP(url.hostname) ? "" : url.hostname,
                        ...(input.upstreamTrust
                          ? {
                              ca: [
                                ...tls.rootCertificates,
                                ...input.upstreamTrust.certificateAuthorities,
                              ],
                            }
                          : {}),
                      }
                    : {}),
                })
                upstream = candidate
                candidate.on("error", () =>
                  fallback(
                    502,
                    "upstream_transport_failed",
                    "transport_failed",
                  ),
                )
                candidate.setTimeout(OPEN_CONNECT_TIMEOUT_MILLISECONDS, () =>
                  fallback(504, "upstream_timeout", "transport_failed"),
                )
                candidate.once("socket", (socket) => {
                  socket.once("connect", () => {
                    connected = true
                  })
                  const validate = () =>
                    void peerAccepted(
                      authorized.decision,
                      route.observedPeer(socket.remoteAddress ?? null),
                    ).then(
                      (refusal) => {
                        if (refusal !== null)
                          return fail(403, refusal, "destination_refused")
                        const body = input2.body
                        if (body !== undefined) {
                          if (!meter.sent(body))
                            return fail(
                              413,
                              "launch_bytes_exceeded",
                              "limit_exceeded",
                            )
                          candidate.end(body)
                          return
                        }
                        request.on("data", (chunk: Buffer) => {
                          if (!meter.sent(chunk))
                            fail(413, "launch_bytes_exceeded", "limit_exceeded")
                        })
                        request.pipe(candidate)
                      },
                      () =>
                        fail(
                          403,
                          "peer_validation_failed",
                          "destination_refused",
                        ),
                    )
                  if (target.scheme === "https")
                    socket.once("secureConnect", validate)
                  else socket.once("connect", validate)
                })
                candidate.once("response", (upstreamResponse) =>
                  relay(upstreamResponse),
                )
              }
              const relay = (upstreamResponse: IncomingMessage) => {
                const status = upstreamResponse.statusCode ?? 502
                egressResponse({
                  upstream: upstreamResponse,
                  response,
                  status,
                  headers: Object.fromEntries(
                    Object.entries(upstreamResponse.headers).flatMap(
                      ([name, value]) =>
                        value === undefined ||
                        HOP_BY_HOP_HEADERS.has(name.toLowerCase())
                          ? []
                          : [[name, value]],
                    ),
                  ),
                  meter,
                  ...(input2.credential === undefined
                    ? {}
                    : { credential: input2.credential }),
                  finish: (ending) => {
                    if (ending === "complete")
                      return settle({
                        outcome: "http_observed",
                        httpStatus: status,
                      })
                    if (ending === "limit")
                      return fail(
                        502,
                        "launch_bytes_exceeded",
                        "limit_exceeded",
                      )
                    if (ending === "upstream_failed")
                      return fail(
                        502,
                        "upstream_transport_failed",
                        "transport_failed",
                      )
                    if (!response.headersSent && !response.destroyed)
                      refuse(
                        response,
                        502,
                        "upstream_credential_reflection_refused",
                      )
                    else if (!response.destroyed) response.destroy()
                    settle({
                      outcome: "credential_refused",
                      refusalReason: "upstream_credential_reflection_refused",
                    })
                  },
                })
              }
              dial(0)
              response.once("close", () => {
                if (!settled) fail(499, "cell_disconnected", "cancelled")
              })
            })
          })

        const proxyAuthorized = (request: IncomingMessage) => {
          const presented = request.headers["proxy-authorization"]
          return (
            typeof presented === "string" &&
            constantTimeEquals(presented, expectedProxyAuthorization)
          )
        }

        const forward = async (input2: {
          readonly request: IncomingMessage
          readonly response: ServerResponse
          readonly target: Target
          readonly path: string
          readonly startedAt: number
        }) => {
          const { request, response, target, startedAt } = input2
          const method = (request.method ?? "GET").toUpperCase()
          let url: URL
          try {
            url = new URL(
              `${target.scheme}://${target.hostname}:${target.port}${input2.path}`,
            )
          } catch {
            request.resume()
            refuse(response, 400, "invalid_request_target")
            record({
              startedAt,
              destination: target,
              method,
              outcome: "destination_refused",
              refusalReason: "invalid_request_target",
            })
            return
          }
          const redactedPath = redactRequestPath({
            pathname: url.pathname,
            searchParams: url.searchParams,
          })
          const base = {
            startedAt,
            destination: target,
            method,
            redactedPath,
          }
          const inspecting = swaps.size > 0
          if (!inspecting) uninspected(request)
          const held = inspecting
            ? await readBody(request, PLACEHOLDER_INSPECTED_REQUEST_BYTES)
            : undefined
          if (held?.overflow === true) {
            refuse(response, 413, "request_bytes_exceeded")
            record({
              ...base,
              outcome: "limit_exceeded",
              refusalReason: "request_bytes_exceeded",
            })
            return
          }
          const bodyWithin = (limit: number) =>
            held === undefined
              ? readBody(request, limit)
              : Promise.resolve({
                  body: held.body,
                  overflow: held.body.byteLength > limit,
                })
          const carried = carriedSecrets({
            swaps,
            url,
            headers: request.headers,
            body: held?.body,
          })
          if (carried.length > 0) {
            const local = carried.every(({ swap }) =>
              passwordSiteIsLocal(swap.site),
            )
            const refused = placeholderRefusal(
              target,
              url,
              method,
              carried,
              local && privateRelay !== null,
            )
            if (refused !== null) {
              request.resume()
              refuse(
                response,
                403,
                refused.refusal,
                {},
                undefined,
                refused.message,
              )
              record({
                ...base,
                outcome: "credential_refused",
                refusalReason: refused.refusal,
              })
              return
            }
            const headers = swappedHeaders(request.headers, carried)
            const credential = {
              headers,
              secrets: [
                ...carried.map(({ swap }) => Redacted.value(swap.secret)),
                ...Object.values(headers),
              ],
            }
            if (
              local &&
              privateRelay !== null &&
              (await runEffect(
                privateRelay.forward(
                  request,
                  response,
                  target,
                  url,
                  startedAt,
                  redactedPath,
                  credential,
                  held?.body,
                ),
              ))
            )
              return
            if (target.scheme !== "https") {
              request.resume()
              refuse(response, 403, "secret_placeholder_requires_https")
              record({
                ...base,
                outcome: "credential_refused",
                refusalReason: "secret_placeholder_requires_https",
              })
              return
            }
            await forwardPublic({
              request,
              response,
              target,
              url,
              method,
              startedAt,
              redactedPath,
              credential,
              body: held?.body,
            })
            return
          }
          if (url.origin === VM_PACKAGE_CACHE_ORIGIN) {
            request.resume()
            if (
              !input.packageCache ||
              Option.isNone(packageCache) ||
              method !== "GET"
            ) {
              refuse(response, 403, "package_cache_unavailable")
              record({
                ...base,
                outcome: "destination_refused",
                refusalReason: "package_cache_unavailable",
              })
              return
            }
            const cache = packageCache.value
            packageSequence += 1
            const packageBinding = {
              ...binding,
              egressAttemptId: `egress-attempt:${launchId}:package:${packageSequence}`,
            }
            let semanticReceiptIds: ReadonlyArray<string> = []
            const controller = new AbortController()
            const disconnect = () => {
              if (!response.writableFinished) controller.abort()
            }
            response.once("close", disconnect)
            const policy = { ...openPolicy("https", 443), redirectLimit: 8 }
            const result = await runEffect(
              Effect.gen(function* () {
                const artifact = yield* decodeVmPackageRequest(url)
                const decision = yield* destinations.authorize({
                  ...packageBinding,
                  url: artifact.url,
                  method: "GET",
                  policy,
                })
                if (decision.decision !== "allow")
                  return yield* Effect.fail(
                    new VmPackageCacheError({
                      message: "The VM package destination was refused.",
                    }),
                  )
                return yield* cache.get({
                  owner: input.personId,
                  sha256: artifact.sha256,
                  download: hostHttp
                    .fetch({
                      ...packageBinding,
                      taskId: input.taskId,
                      url: artifact.url,
                      method: "GET",
                      policy,
                      enforcement: input.enforcement,
                      upstreamTrust: input.upstreamTrust,
                      limits: {
                        requestBytes: 1,
                        responseBytes: VM_PACKAGE_MAXIMUM_BYTES,
                        durationMilliseconds:
                          VM_SETUP_FETCH_TIMEOUT_SECONDS * 1_000,
                      },
                      signal: controller.signal,
                    })
                    .pipe(
                      Effect.tap((download) =>
                        Effect.sync(() => {
                          semanticReceiptIds = download.receiptIds
                        }),
                      ),
                      Effect.tapError((cause) =>
                        Effect.sync(() => {
                          semanticReceiptIds = cause.receiptIds
                        }),
                      ),
                      Effect.flatMap((download) =>
                        download.status === 200
                          ? Effect.succeed(download.body)
                          : Effect.fail(
                              new VmPackageCacheError({
                                message:
                                  "The VM package download returned an unsuccessful status.",
                              }),
                            ),
                      ),
                      Effect.mapError(
                        (cause) =>
                          new VmPackageCacheError({
                            message: "The VM package could not be downloaded.",
                            cause,
                          }),
                      ),
                    ),
                })
              }).pipe(Effect.result),
            )
            response.off("close", disconnect)
            if (result._tag === "Failure") {
              refuse(response, 502, "package_cache_download_failed")
              record({
                ...base,
                outcome: "transport_failed",
                refusalReason: "package_cache_download_failed",
                semanticReceiptIds,
              })
              return
            }
            if (!account(result.success.bytes.byteLength)) {
              refuse(response, 413, "response_bytes_exceeded")
              record({
                ...base,
                outcome: "limit_exceeded",
                refusalReason: "response_bytes_exceeded",
              })
              return
            }
            response.writeHead(200, {
              "content-type": "application/octet-stream",
              "content-length": String(result.success.bytes.byteLength),
              "x-outer-package-cache": result.success.hit ? "hit" : "miss",
            })
            response.end(result.success.bytes)
            record({
              ...base,
              outcome: "http_observed",
              httpStatus: 200,
              responseBytes: result.success.bytes.byteLength,
              semanticReceiptIds,
            })
            return
          }
          if (input.apiRoute && url.origin === input.apiRoute.endpoint) {
            const inspection = isTaskInspectionPath(url.pathname)
            const requestId = request.headers["x-request-id"]
            const correlationHeaders = Object.fromEntries(
              typeof requestId === "string" &&
                /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(requestId)
                ? [["x-request-id", requestId]]
                : [],
            )
            const { body, overflow } = await bodyWithin(1_048_576)
            if (overflow) {
              refuse(
                response,
                413,
                "request_bytes_exceeded",
                correlationHeaders,
              )
              if (!inspection)
                record({
                  ...base,
                  outcome: "limit_exceeded",
                  refusalReason: "request_bytes_exceeded",
                })
              return
            }
            const departed = new AbortController()
            response.once("close", () => {
              if (!response.writableEnded) departed.abort()
            })
            const result = await runEffect(
              input.apiRoute
                .fetch({
                  url,
                  method,
                  headers: cellRequestHeaders(request.headers),
                  authorization:
                    typeof request.headers.authorization === "string"
                      ? request.headers.authorization
                      : undefined,
                  body: new Uint8Array(body),
                  enforcement: input.enforcement,
                  signal: departed.signal,
                })
                .pipe(Effect.result),
            )
            if (result._tag === "Failure") {
              refuse(
                response,
                403,
                "attempt_api_refused",
                correlationHeaders,
                result.failure.code,
                result.failure.code === "approval_refused" ||
                  result.failure.code === "person_only_setting"
                  ? result.failure.message
                  : undefined,
              )
              if (!inspection)
                record({
                  ...base,
                  routeGrantId: input.apiRoute.grant.grantId,
                  outcome: "credential_refused",
                  refusalReason: result.failure.reason ?? result.failure.code,
                })
              return
            }
            const observed = result.success
            const headers = Object.fromEntries(
              Object.entries(observed.headers).filter(
                ([name]) => !RELAY_DROPPED_RESPONSE_HEADERS.has(name),
              ),
            )
            response.writeHead(observed.status, headers)
            response.end(observed.body)
            if (!inspection)
              record({
                ...base,
                routeGrantId: input.apiRoute.grant.grantId,
                credentialGrantIds: [input.apiRoute.grant.grantId],
                semanticReceiptIds: observed.receiptIds,
                requestBytes: body.byteLength,
                responseBytes: observed.body.byteLength,
                outcome: "http_observed",
                httpStatus: observed.status,
                refusalReason: null,
              })
            return
          }
          if (
            privateRelay !== null &&
            (await runEffect(
              privateRelay.forward(
                request,
                response,
                target,
                url,
                startedAt,
                redactedPath,
                undefined,
                held?.body,
              ),
            ))
          )
            return
          if (
            Option.isSome(remoteMcp) &&
            (await runEffect(remoteMcpServers)).some((server) =>
              remoteMcpEndpointMatches(server.url, url),
            )
          ) {
            const refused = (refusal: string, message?: string) => {
              refuse(response, 403, refusal, {}, undefined, message)
              record({
                ...base,
                outcome: "credential_refused",
                refusalReason: refusal,
              })
            }
            if (target.scheme !== "https") {
              request.resume()
              refused("remote_mcp_requires_https")
              return
            }
            const { body, overflow } = await bodyWithin(
              REMOTE_MCP_MAXIMUM_REQUEST_BYTES,
            )
            if (overflow) {
              refuse(response, 413, "request_bytes_exceeded")
              record({
                ...base,
                requestBytes: REMOTE_MCP_MAXIMUM_REQUEST_BYTES,
                outcome: "limit_exceeded",
                refusalReason: "request_bytes_exceeded",
              })
              return
            }
            const presented = request.headers[REMOTE_MCP_GRANT_HEADER]
            const admission = await runEffect(
              remoteMcp.value.admit({
                taskId: input.taskId,
                url,
                grant: typeof presented === "string" ? presented : undefined,
                httpMethod: method,
                body,
              }),
            )
            if (Option.isNone(admission)) {
              refused("remote_mcp_call_not_granted")
              return
            }
            const remoteServer = admission.value.server
            const credential = await runEffect(remoteServer.credential)
            if (credential.kind === "refused") {
              refused(credential.refusal, credential.message)
              return
            }
            await forwardPublic({
              request,
              body,
              response,
              target,
              url,
              method,
              startedAt,
              redactedPath,
              credential: {
                headers: Object.fromEntries(
                  Object.entries(credential.headers).map(([name, value]) => [
                    name.toLowerCase(),
                    value,
                  ]),
                ),
                secrets: credential.secrets,
                answered: (status, headers) => {
                  const challenged =
                    status === 403 ? insufficientScope(headers) : undefined
                  return runEffect(
                    Effect.all(
                      [
                        admission.value.answered(status),
                        status === 401
                          ? remoteServer.rejected
                          : challenged === undefined
                            ? Effect.void
                            : remoteServer.stepUp(challenged.scope),
                      ],
                      { discard: true },
                    ),
                  )
                },
              },
            })
            return
          }
          const serverSwapped = serverSwapIn(
            request,
            url,
            target,
            await runEffect(serverSwaps),
          )
          if (serverSwapped !== undefined && "refusal" in serverSwapped) {
            request.resume()
            refuse(
              response,
              403,
              serverSwapped.refusal,
              {},
              undefined,
              serverSwapped.message,
            )
            record({
              ...base,
              outcome: "credential_refused",
              refusalReason: serverSwapped.refusal,
            })
            return
          }
          if (serverSwapped !== undefined) {
            await forwardPublic({
              request,
              response,
              target,
              url,
              method,
              startedAt,
              redactedPath,
              credential: serverSwapped,
              body: held?.body,
            })
            return
          }
          const now = new Date()
          const active = await runEffect(
            routes.listActiveForLaunch(binding, now.toISOString()),
          )
          const candidates = active
            .filter((candidate) =>
              repositoryRouteMatchesOrigin(candidate.repository, target),
            )
            .toSorted((left, right) => hostRoutesFirst(right, left))
            .flatMap((candidate) => {
              const classified = classifyRepositoryRequest({
                repository: candidate.repository,
                target,
                method,
                pathname: url.pathname,
                searchParams: url.searchParams,
              })
              return classified ? [{ grant: candidate, classified }] : []
            })
          const presented = request.headers.authorization
          const signed = typeof presented === "string" && presented.length > 0
          const matched =
            (signed
              ? candidates.find(
                  ({ grant }) =>
                    bindCellAuthorization({ header: presented, grant }).ok,
                )
              : undefined) ??
            candidates[0] ??
            null
          const anonymousOnHost =
            matched !== null &&
            !signed &&
            repositoryRouteCoversHost(matched.grant.repository)
          if ((!matched || anonymousOnHost) && publicReachable()) {
            await forwardPublic({
              request,
              response,
              target,
              url,
              method,
              startedAt,
              redactedPath,
              body: held?.body,
            })
            return
          }
          if (!matched) {
            const refusal = swapsHost(target.hostname)
              ? "secret_placeholder_required"
              : postureNow() === "off"
                ? WEB_ACCESS_OFF
                : lockedRefusal
            request.resume()
            refuse(
              response,
              403,
              refusal,
              {},
              undefined,
              refusal === WEB_ACCESS_OFF
                ? WEB_ACCESS_OFF_MESSAGE
                : refusal === lockedRefusal
                  ? lockedMessage
                  : undefined,
            )
            record({
              ...base,
              outcome: "destination_refused",
              refusalReason: refusal,
            })
            return
          }
          const { grant, classified } = matched
          if (!grant.operations.includes(classified.operation)) {
            request.resume()
            const graphqlRepository = githubGraphqlRepository({
              repository: grant.repository,
              target,
              pathname: url.pathname,
            })
            const accountRefusal =
              grant.credential.ref.kind === "plugin_account"
                ? grant.credential.ref.pushRefusal
                : null
            refuse(
              response,
              403,
              "operation_not_granted",
              {},
              undefined,
              accountRefusal ??
                (graphqlRepository === null
                  ? undefined
                  : `GitHub's GraphQL needs write access to ${graphqlRepository}, since the proxy can't tell a query from a change.`),
            )
            record({
              ...base,
              routeGrantId: grant.grantId,
              outcome: "operation_refused",
              refusalReason: `operation_not_granted:${classified.operation}`,
            })
            return
          }
          const authorization = request.headers.authorization
          if (typeof authorization !== "string" || authorization.length === 0) {
            request.resume()
            const challenge = grant.credential.schemes.includes("basic")
              ? `Basic realm="${PROXY_REALM}"`
              : `Bearer realm="${PROXY_REALM}"`
            refuse(response, 401, "authentication_required", {
              "www-authenticate": challenge,
            })
            record({
              ...base,
              routeGrantId: grant.grantId,
              outcome: "challenge_issued",
              refusalReason: null,
            })
            return
          }
          const bound = bindCellAuthorization({ header: authorization, grant })
          if (!bound.ok) {
            request.resume()
            refuse(response, 403, bound.refusal)
            record({
              ...base,
              routeGrantId: grant.grantId,
              outcome: "credential_refused",
              refusalReason: bound.refusal,
            })
            return
          }
          const placeholder = repositoryRoutePlaceholder(grant)
          const publicHeaders = cellRequestHeaders(request.headers)
          if (
            carriesPlaceholder(url, placeholder) ||
            Object.values(publicHeaders).some((value) =>
              value.includes(placeholder),
            )
          ) {
            request.resume()
            refuse(response, 403, "placeholder_outside_authorization")
            record({
              ...base,
              routeGrantId: grant.grantId,
              outcome: "credential_refused",
              refusalReason: "placeholder_outside_authorization",
            })
            return
          }
          const { body, overflow } = await bodyWithin(grant.limits.requestBytes)
          if (overflow) {
            refuse(response, 413, "request_bytes_exceeded")
            record({
              ...base,
              routeGrantId: grant.grantId,
              requestBytes: grant.limits.requestBytes,
              outcome: "limit_exceeded",
              refusalReason: "request_bytes_exceeded",
            })
            return
          }
          const released = await runEffect(
            Effect.gen(function* () {
              if (grant.sourceBinding) {
                if (Option.isNone(folderCredentials))
                  return yield* Effect.fail(
                    new Error(
                      "Folder credential binding authority is unavailable.",
                    ),
                  )
                yield* folderCredentials.value.validateGrant(grant)
              }
              const consumed = yield* routes.consume({
                grantId: grant.grantId,
                binding,
                credentialVersionId: repositoryRouteCredentialVersion(
                  grant.credential,
                ),
                now: now.toISOString(),
              })
              const useOrdinal = consumed.consumedUses
              const expiresAt = new Date(
                Math.min(
                  Date.parse(grant.expiresAt),
                  now.getTime() + grant.limits.durationMilliseconds,
                ),
              ).toISOString()
              if (grant.credential.ref.kind === "plugin_account") {
                const ref = grant.credential.ref
                const account = (
                  Option.isSome(repositoryAccounts)
                    ? yield* repositoryAccounts.value.forTask(grant.taskId)
                    : []
                ).find(
                  (candidate) =>
                    candidate.pluginId === ref.pluginId &&
                    candidate.accountId === ref.accountId,
                )
                if (account === undefined)
                  return yield* Effect.fail(
                    new Error(
                      "The Space's account is not granted to this Task.",
                    ),
                  )
                const token = yield* account.token
                if (Option.isNone(token))
                  return yield* Effect.fail(
                    new Error("The Space's account could not be used."),
                  )
                const secret = Redacted.value(token.value)
                const header = outboundAuthorization({
                  bound: bound.bound,
                  secret,
                })
                return {
                  kind: "host" as const,
                  header,
                  responseContainsCredential: (
                    body: Uint8Array,
                    headers: Readonly<Record<string, string>>,
                  ) =>
                    responseContainsCredential({
                      body,
                      headers,
                      credentials: [secret, header],
                    }),
                  credentialGrantId: grant.grantId,
                  slotId: grant.grantId,
                  expiresAt,
                }
              }
              if (grant.credential.ref.kind === "space_credential_ref") {
                if (Option.isNone(spaceCredentials) || !grant.sourceBinding)
                  return yield* Effect.fail(
                    new Error("Space credential authority is unavailable."),
                  )
                const authority = spaceCredentials.value
                const tokenKey = `${grant.grantId}:${url.origin}`
                const token =
                  spaceTokens.get(tokenKey) ??
                  (yield* authority.issueForRoute(grant, url.origin))
                spaceTokens.set(tokenKey, token)
                if (listened.closed()) {
                  yield* authority.revoke(token.tokenId)
                  return yield* Effect.fail(new Error("Cell launch is closed."))
                }
                const validateSpaceRoute = (
                  receiptIds: ReadonlyArray<string> = [],
                ) =>
                  Effect.gen(function* () {
                    if (Option.isNone(folderCredentials))
                      return yield* Effect.fail(
                        new Error("Folder authority is unavailable."),
                      )
                    yield* folderCredentials.value.validateGrant(grant)
                    const current = yield* routes.get(grant.grantId)
                    if (
                      current === null ||
                      current.state === "revoked" ||
                      current.state === "expired" ||
                      Date.parse(current.expiresAt) <= Date.now()
                    )
                      return yield* Effect.fail(
                        new Error("Repository route is no longer valid."),
                      )
                    return yield* Effect.void
                  }).pipe(
                    Effect.mapError(
                      () =>
                        new HostHttpFetchError({
                          code: "authority_failed",
                          message:
                            "The exact Folder and repository route are no longer valid.",
                          receiptIds,
                        }),
                    ),
                  )
                return {
                  kind: "space" as const,
                  token,
                  credentialGrantId: token.tokenId,
                  slotId: token.tokenId,
                  expiresAt:
                    token.expiresAt < expiresAt ? token.expiresAt : expiresAt,
                  fetch: (
                    request: Omit<
                      HostHttpFetchRequest,
                      | "credentialHeaders"
                      | "credentialed"
                      | "credentialSlotIds"
                      | "credentialGrantIds"
                    >,
                  ) =>
                    validateSpaceRoute().pipe(
                      Effect.andThen(
                        authority
                          .executeBroker({
                            tokenId: token.tokenId,
                            binding: token.binding,
                            grant,
                            authorization: bound.bound,
                            request,
                          })
                          .pipe(Effect.provideService(HostHttpFetch, hostHttp)),
                      ),
                      Effect.tap((result) =>
                        validateSpaceRoute(result.receiptIds),
                      ),
                    ),
                }
              }
              const spent = {
                commandId: `credential-command:cell-egress:${grant.grantId}:${useOrdinal}`,
                idempotencyKey: `cell-egress:mint:${grant.grantId}:${useOrdinal}`,
                grantId: `credential-grant:cell-egress:${grant.grantId}:${useOrdinal}`,
                personId: grant.personId,
                spaceId: grant.spaceId,
                taskId: grant.taskId,
                attemptId: grant.attemptId,
                cellId: grant.cellId,
                credentialRef: grant.credential.ref,
                slotId: `slot:cell-egress:${grant.grantId}:${useOrdinal}`,
                scope: Schema.decodeUnknownSync(ExecutionCredentialScopeSchema)(
                  {
                    kind: "http_request",
                    destinationId: `repository-route:${grant.grantId}`,
                    scheme: target.scheme,
                    hostname: target.hostname,
                    port: target.port,
                    method,
                    path: url.pathname,
                    location: "authorization_header",
                    locationName: "authorization",
                  },
                ),
                issuedAt: now.toISOString(),
                expiresAt,
              }
              const authorization = yield* revealScopedCredential({
                authority: credentials,
                grants: [spent],
                use: (credential) =>
                  (grant.sourceBinding && Option.isSome(folderCredentials)
                    ? folderCredentials.value.validateGrant(grant)
                    : Effect.void
                  ).pipe(
                    Effect.andThen(
                      Effect.try({
                        try: () => {
                          const secret = credentialValue(credential)
                          const header = outboundAuthorization({
                            bound: bound.bound,
                            secret,
                          })
                          return {
                            header,
                            responseContainsCredential: (
                              body: Uint8Array,
                              headers: Readonly<Record<string, string>>,
                            ) => {
                              return responseContainsCredential({
                                body,
                                headers,
                                credentials: [secret, header],
                              })
                            },
                          }
                        },
                        catch: (cause) =>
                          cause instanceof Error
                            ? cause
                            : new TypeError("Credential could not be bound."),
                      }),
                    ),
                  ),
              })
              return {
                kind: "host" as const,
                ...authorization,
                credentialGrantId: spent.grantId,
                slotId: spent.slotId,
                expiresAt,
              }
            }).pipe(
              Effect.map((value) => ({ ok: true as const, value })),
              Effect.catch((cause) =>
                Effect.succeed({
                  ok: false as const,
                  reason:
                    cause instanceof Error && "code" in cause
                      ? `credential_release_refused:${String(cause.code)}`
                      : "credential_release_refused",
                }),
              ),
            ),
          )
          if (!released.ok) {
            refuse(response, 403, released.reason)
            record({
              ...base,
              routeGrantId: grant.grantId,
              requestBytes: body.byteLength,
              outcome: "credential_refused",
              refusalReason: released.reason,
            })
            return
          }
          const abort = new AbortController()
          const onClose = () => {
            if (!response.writableFinished) abort.abort()
          }
          request.socket.once("close", onClose)
          const egressAttemptId = `egress-attempt:${launchId}:${requestSequence + 1}`
          const policy = Schema.decodeUnknownSync(
            ExecutionDestinationPolicySchema,
          )({
            schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
            policyId: `destination-policy:cell-egress-broker:${grant.grantId}`,
            version: 1,
            publicDestinations: "allow",
            allowedSchemes: [target.scheme],
            allowedPorts: [target.port],
            controlPlaneHostnames: [],
            mixedAddressSets: "deny",
            redirectLimit: 0,
          })
          const internalGrant =
            grant.repository.destinationClass === "internal"
              ? Schema.decodeUnknownSync(
                  ExecutionInternalDestinationGrantSchema,
                )({
                  schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
                  grantId: `internal-destination-grant:${grant.grantId}:${egressAttemptId}`,
                  attemptId: input.attemptId,
                  cellId: input.cellId,
                  hostname: target.hostname,
                  port: target.port,
                  scheme: target.scheme,
                  method,
                  normalizedPath: url.pathname,
                  expiresAt: released.value.expiresAt,
                })
              : null
          const fetchRequest = {
            taskId: input.taskId,
            attemptId: input.attemptId,
            cellId: input.cellId,
            egressAttemptId,
            url: url.toString(),
            method,
            headers: publicHeaders,
            body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
            policy,
            internalGrant,
            upstreamTrust: input.upstreamTrust,
            enforcement: input.enforcement,
            limits: {
              requestBytes: grant.limits.requestBytes,
              responseBytes: grant.limits.responseBytes,
              durationMilliseconds: grant.limits.durationMilliseconds,
            },
            signal: abort.signal,
          }
          const exit = await runEffect(
            (released.value.kind === "space"
              ? released.value.fetch(fetchRequest)
              : hostHttp.fetch({
                  ...fetchRequest,
                  credentialHeaders: { authorization: released.value.header },
                  credentialed: true,
                  credentialSlotIds: [released.value.slotId],
                  credentialGrantIds: [released.value.credentialGrantId],
                })
            ).pipe(Effect.exit),
          )
          request.socket.off("close", onClose)
          if (exit._tag === "Success") {
            const result = exit.value
            if (
              released.value.kind === "host" &&
              released.value.responseContainsCredential(
                result.body,
                result.headers,
              )
            ) {
              if (!response.destroyed)
                refuse(response, 502, "upstream_credential_reflection_refused")
              record({
                ...base,
                routeGrantId: grant.grantId,
                credentialGrantIds: [released.value.credentialGrantId],
                semanticReceiptIds: result.receiptIds,
                requestBytes: result.observed.requestBytes,
                responseBytes: result.observed.responseBytes,
                outcome: "credential_refused",
                refusalReason: "upstream_credential_reflection_refused",
              })
              return
            }
            const responseBody = Buffer.from(result.body)
            if (!response.destroyed) {
              response.writeHead(result.status, {
                ...relayResponseHeaders(result.headers),
                "content-length": String(responseBody.byteLength),
              })
              response.end(responseBody)
            }
            record({
              ...base,
              routeGrantId: grant.grantId,
              credentialGrantIds: [released.value.credentialGrantId],
              semanticReceiptIds: result.receiptIds,
              requestBytes: result.observed.requestBytes,
              responseBytes: result.observed.responseBytes,
              outcome: "http_observed",
              httpStatus: result.status,
            })
            return
          }
          const failure = Option.getOrNull(Cause.findErrorOption(exit.cause))
          const code: HostHttpFetchError["code"] = failure
            ? failure.code
            : "receipt_failed"
          const receiptIds: ReadonlyArray<string> = failure
            ? failure.receiptIds
            : []
          if (!response.destroyed) {
            refuse(
              response,
              code === "cancelled" ? 499 : 502,
              `upstream_${code}`,
            )
          }
          record({
            ...base,
            routeGrantId: grant.grantId,
            credentialGrantIds: [released.value.credentialGrantId],
            semanticReceiptIds: receiptIds,
            requestBytes: body.byteLength,
            outcome: fetchFailureOutcome(code),
            refusalReason: `upstream_${code}`,
          })
        }

        const guard = (
          task: () => Promise<void>,
          response: ServerResponse,
          startedAt: number,
        ) => {
          void task().catch((cause: unknown) => {
            if (!response.headersSent && !response.destroyed) {
              refuse(response, 502, "broker_failure")
            } else if (!response.destroyed) {
              response.destroy()
            }
            record({
              startedAt,
              outcome: "outcome_unknown",
              refusalReason: `broker_failure:${cause instanceof Error ? cause.name : "unknown"}`,
            })
          })
        }

        const inner = http.createServer(
          { maxHeaderSize: MAXIMUM_HEADER_BYTES },
          (request, response) => {
            const startedAt = Date.now()
            const target = tunnels.get(request.socket)
            if (!target) {
              request.resume()
              refuse(response, 400, "tunnel_unbound")
              return
            }
            if (!request.url?.startsWith("/")) {
              request.resume()
              refuse(response, 400, "invalid_request_target")
              record({
                startedAt,
                destination: target,
                method: request.method ?? null,
                outcome: "destination_refused",
                refusalReason: "invalid_request_target",
              })
              return
            }
            guard(
              () =>
                forward({
                  request,
                  response,
                  target,
                  path: request.url!,
                  startedAt,
                }),
              response,
              startedAt,
            )
          },
        )
        inner.on("clientError", (_cause, socket) => socket.destroy())

        const upgrade = async (
          request: IncomingMessage,
          socket: Duplex,
          head: Buffer,
        ) => {
          const startedAt = Date.now()
          const target = tunnels.get(request.socket)
          if (!target) {
            socket.destroy()
            return
          }
          const method = (request.method ?? "GET").toUpperCase()
          const raw = `${target.scheme}://${targetAuthority(target)}${request.url ?? ""}`
          const url =
            request.url?.startsWith("/") && URL.canParse(raw)
              ? new URL(raw)
              : null
          const base = {
            startedAt,
            destination: target,
            method,
            redactedPath:
              url === null
                ? null
                : redactRequestPath({
                    pathname: url.pathname,
                    searchParams: url.searchParams,
                  }),
          }
          const refuseUpgrade = (
            status: number,
            reason: string,
            outcome: CellEgressBrokerReceiptOutcome,
          ) => {
            writeRaw(socket, status, "Upgrade Refused", [
              `X-Outer-Broker-Refusal: ${reason}`,
            ])
            socket.end()
            record({ ...base, outcome, refusalReason: reason })
          }
          if (url === null)
            return refuseUpgrade(
              400,
              "invalid_request_target",
              "destination_refused",
            )
          const serverSwapped = serverSwapIn(
            request,
            url,
            target,
            await runEffect(serverSwaps),
          )
          if (serverSwapped !== undefined && "refusal" in serverSwapped)
            return refuseUpgrade(
              403,
              serverSwapped.refusal,
              "credential_refused",
            )
          const carried = carriedSecrets({
            swaps,
            url,
            headers: request.headers,
            body: undefined,
          })
          const swapRefused =
            carried.length === 0
              ? null
              : placeholderRefusal(target, url, method, carried, false)
          if (swapRefused !== null)
            return refuseUpgrade(403, swapRefused.refusal, "credential_refused")
          if (swaps.size > 0 && !swapsHost(target.hostname))
            return refuseUpgrade(
              403,
              "secret_placeholder_upgrade_elsewhere",
              "credential_refused",
            )
          const headers = swappedHeaders(request.headers, carried)
          const credential =
            serverSwapped ??
            (carried.length === 0
              ? undefined
              : {
                  headers,
                  secrets: [
                    ...carried.map(({ swap }) => Redacted.value(swap.secret)),
                    ...Object.values(headers),
                  ],
                })
          if (credential === undefined && !publicReachable())
            return refuseUpgrade(
              403,
              swapsHost(target.hostname)
                ? "secret_placeholder_required"
                : postureNow() === "off"
                  ? WEB_ACCESS_OFF
                  : "destination_not_granted",
              "destination_refused",
            )
          if (transferredBytes >= maximumBytes)
            return refuseUpgrade(429, "launch_bytes_exceeded", "limit_exceeded")
          if (tunnelCount >= maximumTunnels)
            return refuseUpgrade(429, "tunnel_limit", "limit_exceeded")
          uninspected(socket)
          tunnelCount += 1
          let released = false
          const release = () => {
            if (released) return
            released = true
            tunnelCount -= 1
          }
          const authorized = await authorizePublic(
            url.toString(),
            target,
            method,
            credential !== undefined,
          )
          if (!authorized.ok) {
            release()
            return refuseUpgrade(403, authorized.reason, "destination_refused")
          }
          const hostname = target.hostname
          const dial = (route: CellEgressPublicRoute) =>
            new Promise<{
              readonly upstream: Duplex
              readonly outcome: string | null
            }>((resolve) => {
              const connection = net.connect({
                host: route.host,
                port: route.port,
              })
              const upstream =
                target.scheme === "https"
                  ? tls.connect({
                      socket: connection,
                      servername: net.isIP(hostname) ? "" : hostname,
                      ...(input.upstreamTrust
                        ? {
                            ca: [
                              ...tls.rootCertificates,
                              ...input.upstreamTrust.certificateAuthorities,
                            ],
                          }
                        : {}),
                    })
                  : connection
              upstreamSockets.add(upstream)
              const timer = setTimeout(
                () => resolve({ upstream, outcome: "connect_timeout" }),
                OPEN_CONNECT_TIMEOUT_MILLISECONDS,
              )
              upstream.once(
                target.scheme === "https" ? "secureConnect" : "connect",
                () => {
                  clearTimeout(timer)
                  void peerAccepted(
                    authorized.decision,
                    route.observedPeer(connection.remoteAddress ?? null),
                  ).then(
                    (outcome) => resolve({ upstream, outcome }),
                    () =>
                      resolve({ upstream, outcome: "peer_validation_failed" }),
                  )
                },
              )
              upstream.once("error", () => {
                clearTimeout(timer)
                resolve({ upstream, outcome: "connect_failed" })
              })
            })
          let dialed = await dial(authorized.routes[0]!)
          for (const route of authorized.routes.slice(1)) {
            if (
              (dialed.outcome !== "connect_failed" &&
                dialed.outcome !== "connect_timeout") ||
              listened.closed() ||
              socket.destroyed
            )
              break
            dialed.upstream.destroy()
            upstreamSockets.delete(dialed.upstream)
            dialed = await dial(route)
          }
          const upstream = dialed.upstream
          if (
            dialed.outcome !== null ||
            listened.closed() ||
            socket.destroyed
          ) {
            upstream.destroy()
            upstreamSockets.delete(upstream)
            release()
            const failed =
              dialed.outcome === "connect_failed" ||
              dialed.outcome === "connect_timeout"
            if (!socket.destroyed)
              refuseUpgrade(
                failed ? 502 : 403,
                dialed.outcome ?? "launch_closed",
                failed ? "transport_failed" : "destination_refused",
              )
            return
          }
          const forwarded = Object.entries(request.headers).flatMap(
            ([name, value]) => {
              const lower = name.toLowerCase()
              if (
                value === undefined ||
                lower === "host" ||
                (credential !== undefined &&
                  lower === "sec-websocket-extensions") ||
                (HOP_BY_HOP_HEADERS.has(lower) &&
                  lower !== "connection" &&
                  lower !== "upgrade")
              )
                return []
              const own = credential?.headers[lower]
              return (
                own === undefined
                  ? Array.isArray(value)
                    ? value
                    : [value]
                  : [own]
              ).map((entry) => `${name}: ${entry}\r\n`)
            },
          )
          const requestHead = Buffer.from(
            `${method} ${url.pathname}${url.search} HTTP/1.1\r\nhost: ${url.host}\r\n${forwarded.join("")}\r\n`,
            "utf8",
          )
          const meter = egressCallMeter({ account })
          egressTunnel({
            client: socket,
            upstream,
            opening: Buffer.concat([requestHead, head]),
            meter,
            secrets: credential?.secrets ?? [],
            finish: (ending) => {
              release()
              upstreamSockets.delete(upstream)
              record({
                ...base,
                requestBytes: meter.requestBytes(),
                responseBytes: meter.responseBytes(),
                outcome:
                  ending === "limit"
                    ? "limit_exceeded"
                    : ending === "reflection"
                      ? "credential_refused"
                      : "tunnel_observed",
                refusalReason:
                  ending === "limit"
                    ? "launch_bytes_exceeded"
                    : ending === "reflection"
                      ? "upstream_credential_reflection_refused"
                      : null,
              })
            },
          })
        }
        inner.on("upgrade", (request, socket, head) => {
          void upgrade(request, socket, head).catch(() => socket.destroy())
        })

        const refuseProxyAuthentication = (
          request: IncomingMessage,
          response: ServerResponse,
          startedAt: number,
        ) => {
          request.resume()
          refuse(response, 407, "proxy_authentication_required", {
            "proxy-authenticate": `Basic realm="${PROXY_REALM}"`,
          })
          record({
            startedAt,
            method: request.method ?? null,
            outcome: "proxy_authentication_refused",
            refusalReason: "proxy_authentication_required",
          })
        }
        const handleApi = (
          request: IncomingMessage,
          response: ServerResponse,
        ) => {
          const startedAt = Date.now()
          if (listened.closed()) {
            request.resume()
            refuse(response, 503, "launch_closed")
            return
          }
          if (!proxyAuthorized(request)) {
            refuseProxyAuthentication(request, response, startedAt)
            return
          }
          const endpoint = input.apiRoute && new URL(input.apiRoute.endpoint)
          const requested =
            request.url !== undefined &&
            URL.canParse(request.url, API_SOCKET_REQUEST_BASE)
              ? new URL(request.url, API_SOCKET_REQUEST_BASE)
              : undefined
          if (!endpoint || !requested) {
            request.resume()
            refuse(response, 400, "invalid_request_target")
            record({
              startedAt,
              method: request.method ?? null,
              outcome: "destination_refused",
              refusalReason: "invalid_request_target",
            })
            return
          }
          const scheme = endpoint.protocol === "https:" ? "https" : "http"
          guard(
            () =>
              forward({
                request,
                response,
                target: {
                  scheme,
                  hostname: endpoint.hostname.toLowerCase(),
                  port: endpoint.port
                    ? Number(endpoint.port)
                    : scheme === "https"
                      ? 443
                      : 80,
                },
                path: `${requested.pathname}${requested.search}`,
                startedAt,
              }),
            response,
            startedAt,
          )
        }
        const handleRequest = (
          request: IncomingMessage,
          response: ServerResponse,
        ) => {
          const startedAt = Date.now()
          if (listened.closed()) {
            request.resume()
            refuse(response, 503, "launch_closed")
            return
          }
          if (!proxyAuthorized(request)) {
            refuseProxyAuthentication(request, response, startedAt)
            return
          }
          let parsed: URL | null = null
          try {
            parsed = request.url?.startsWith("http://")
              ? new URL(request.url)
              : null
          } catch {
            parsed = null
          }
          if (!parsed) {
            request.resume()
            refuse(response, 400, "absolute_http_target_required")
            record({
              startedAt,
              method: request.method ?? null,
              outcome: "destination_refused",
              refusalReason: "absolute_http_target_required",
            })
            return
          }
          guard(
            () =>
              forward({
                request,
                response,
                target: {
                  scheme: "http",
                  hostname: parsed.hostname.toLowerCase(),
                  port: parsed.port ? Number(parsed.port) : 80,
                },
                path: `${parsed.pathname}${parsed.search}`,
                startedAt,
              }),
            response,
            startedAt,
          )
        }
        const handleConnect = (
          request: IncomingMessage,
          socket: Duplex,
          head: Buffer,
        ) => {
          const startedAt = Date.now()
          const finish = (
            status: number,
            reason: string,
            outcome: CellEgressBrokerReceiptOutcome,
            headers: ReadonlyArray<string> = [],
            target: Target | null = null,
          ) => {
            writeRaw(socket, status, reason, headers)
            socket.end()
            record({
              startedAt,
              destination: target,
              method: "CONNECT",
              outcome,
              refusalReason: reason.toLowerCase().replaceAll(" ", "_"),
            })
          }
          if (listened.closed()) {
            finish(503, "Launch Closed", "destination_refused")
            return
          }
          if (!proxyAuthorized(request)) {
            finish(
              407,
              "Proxy Authentication Required",
              "proxy_authentication_refused",
              [`Proxy-Authenticate: Basic realm="${PROXY_REALM}"`],
            )
            return
          }
          const target = parseConnectTarget(request.url)
          if (!target) {
            finish(400, "Invalid Connect Target", "destination_refused")
            return
          }
          if (tunnelCount >= maximumTunnels) {
            finish(429, "Tunnel Limit", "limit_exceeded", [], target)
            return
          }
          const opened = opensTunnel(target)
          const inspecting = swaps.size > 0 || opened
          if (!inspecting && privateRelay !== null) uninspected(socket)
          void runEffect(
            (privateRelay === null || inspecting
              ? Effect.succeed(false)
              : privateRelay.connect(socket, head, target, startedAt)
            ).pipe(
              Effect.flatMap((handled) =>
                handled
                  ? Effect.succeed(null)
                  : Effect.all([
                      routes.listActiveForLaunch(binding),
                      remoteMcpServers,
                      serverSwaps,
                    ]),
              ),
            ),
          ).then(
            (listed) => {
              if (listed === null) return
              const [active, remoteServers, heldServerSwaps] = listed
              const granted =
                remoteServers.some(
                  (server) =>
                    server.url.protocol === "https:" &&
                    server.url.hostname.toLowerCase() === target.hostname &&
                    Number(server.url.port || 443) === target.port,
                ) ||
                (input.packageCache === true &&
                  new URL(`https://${targetAuthority(target)}`).origin ===
                    VM_PACKAGE_CACHE_ORIGIN) ||
                (input.apiRoute !== undefined &&
                  new URL(`${target.scheme}://${targetAuthority(target)}`)
                    .origin === input.apiRoute.endpoint) ||
                active.some((grant) =>
                  repositoryRouteMatchesOrigin(grant.repository, target),
                )
              uninspectedStreams.delete(socket)
              const swapping =
                swaps.size > 0 || heldServerSwaps.length > 0 || opened
              if (!granted && publicReachable() && !swapping) {
                uninspected(socket)
                void tunnelPublic(socket, head, target, startedAt).catch(() =>
                  socket.destroy(),
                )
                return
              }
              if (!granted && !swapping && postureNow() === "off") {
                writeRaw(socket, 403, "Web access is off for this place", [
                  `X-Outer-Broker-Refusal: ${WEB_ACCESS_OFF}`,
                ])
                socket.end()
                record({
                  startedAt,
                  destination: target,
                  method: "CONNECT",
                  outcome: "destination_refused",
                  refusalReason: WEB_ACCESS_OFF,
                })
                return
              }
              if (!granted && !swapping) {
                writeRaw(socket, 403, lockedReason, [
                  `X-Outer-Broker-Refusal: ${lockedRefusal}`,
                ])
                socket.end()
                record({
                  startedAt,
                  destination: target,
                  method: "CONNECT",
                  outcome: "destination_refused",
                  refusalReason: lockedRefusal,
                })
                return
              }
              let context: tls.SecureContext
              try {
                context = trust.secureContextFor(target.hostname)
              } catch {
                finish(502, "Trust Unavailable", "outcome_unknown", [], target)
                return
              }
              socket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
              const secure = new tls.TLSSocket(socket, {
                isServer: true,
                secureContext: context,
              })
              tunnelCount += 1
              secure.once("close", () => {
                tunnelCount -= 1
              })
              secure.on("error", () => secure.destroy())
              if (head.length > 0) secure.unshift(head)
              tunnels.set(secure, target)
              inner.emit("connection", secure)
            },
            () => finish(502, "Broker Failure", "outcome_unknown", [], target),
          )
        }

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            inner.close()
            for (const socket of upstreamSockets) socket.destroy()
            upstreamSockets.clear()
          }).pipe(
            Effect.andThen(() => input.apiRoute?.close ?? Effect.void),
            Effect.andThen(() => routes.revokeForLaunch(binding)),
            Effect.andThen(() =>
              Option.isSome(spaceCredentials)
                ? Effect.forEach(
                    [...spaceTokens.values()],
                    (token) =>
                      spaceCredentials.value
                        .revoke(token.tokenId)
                        .pipe(Effect.orDie),
                    { discard: true },
                  )
                : Effect.void,
            ),
            Effect.asVoid,
            Effect.tap(() => Effect.sync(() => spaceTokens.clear())),
          ),
        )

        const routeConfiguration = () =>
          routes.listActiveForLaunch(binding).pipe(
            Effect.map((granted) => granted.toSorted(hostRoutesFirst)),
            Effect.map((active) => ({
              privateDestinations: privateDestinations ?? [],
              repositories: active.map((grant: RepositoryRouteGrant) =>
                repositoryRouteUrl(grant.repository),
              ),
              git: active.flatMap((grant: RepositoryRouteGrant) => {
                const url = repositoryRouteUrl(grant.repository)
                const placeholder = repositoryRoutePlaceholder(grant)
                return [
                  { key: `credential.${url}.helper`, value: "" },
                  { key: `credential.${url}.useHttpPath`, value: "true" },
                  {
                    key: `credential.${url}.username`,
                    value: grant.credential.username,
                  },
                  {
                    key: `credential.${url}.helper`,
                    value: `!f() { printf 'password=%s\\n' '${placeholder}'; }; f`,
                  },
                ]
              }),
              githubCli: githubCliEnvironment(active),
            })),
          )

        return {
          request: handleRequest,
          api: handleApi,
          connect: handleConnect,
          posture: postureNow,
          card: input.networkCard !== undefined,
          launch: {
            ...(input.apiRoute
              ? {
                  apiClient: {
                    grant: input.apiRoute.grant,
                    endpoint: input.apiRoute.endpoint,
                  },
                }
              : {}),
            cellId: input.cellId,
            egressAttemptId: input.egressAttemptId,
            attemptId: input.attemptId,
            networkPosture,
            routeConfiguration,
            listReceipts: () => Effect.sync(() => [...receipts]),
          },
        }
      })

    const openListener = (relay?: {
      readonly port: number
      readonly apiSocket: string | undefined
    }) =>
      Effect.gen(function* () {
        const bindAddress = "127.0.0.1"
        const launches = new Map<string, ListenerLaunch>()
        const sockets = new Set<Duplex>()
        let closed = false
        const launchOf = (request: IncomingMessage) => {
          if (launches.size === 1) return launches.values().next().value
          const presented = request.headers["proxy-authorization"]
          return typeof presented === "string"
            ? [...launches.values()].find((launch) =>
                constantTimeEquals(
                  presented,
                  launch.expectedProxyAuthorization,
                ),
              )
            : undefined
        }
        const listener = http.createServer(
          { maxHeaderSize: MAXIMUM_HEADER_BYTES },
          (request, response) => {
            const launch = launchOf(request)
            if (launch?.bound !== undefined)
              return launch.bound.request(request, response)
            request.resume()
            if (launch === undefined)
              refuse(response, 407, "proxy_authentication_refused", {
                "proxy-authenticate": `Basic realm="${PROXY_REALM}"`,
              })
            else refuse(response, 403, "launch_unbound")
          },
        )
        listener.on("connection", (socket) => {
          sockets.add(socket)
          socket.once("close", () => sockets.delete(socket))
        })
        listener.on("clientError", (_cause, socket) => socket.destroy())
        listener.on("connect", (request, socket, head) => {
          const launch = launchOf(request)
          if (launch?.bound !== undefined)
            return launch.bound.connect(request, socket, head)
          if (launch === undefined)
            writeRaw(socket, 407, "Proxy Authentication Required", [
              `Proxy-Authenticate: Basic realm="${PROXY_REALM}"`,
            ])
          else writeRaw(socket, 403, "Launch Not Bound", [])
          socket.end()
        })
        const apiListener = http.createServer(
          { maxHeaderSize: MAXIMUM_HEADER_BYTES },
          (request, response) => {
            const launch = launchOf(request)
            if (launch?.bound !== undefined)
              return launch.bound.api(request, response)
            request.resume()
            refuse(response, 407, "proxy_authentication_required", {
              "proxy-authenticate": `Basic realm="${PROXY_REALM}"`,
            })
          },
        )
        apiListener.on("connection", (socket) => {
          sockets.add(socket)
          socket.once("close", () => sockets.delete(socket))
        })
        apiListener.on("clientError", (_cause, socket) => socket.destroy())
        const listenOn = (port: number) =>
          Effect.callback<void, CellEgressBrokerError>((resume) => {
            listener.once("error", (cause) =>
              resume(
                Effect.fail(
                  new CellEgressBrokerError({
                    code: "listen_failed",
                    message: "Cell egress broker could not bind its listener.",
                    cause,
                  }),
                ),
              ),
            )
            listener.listen(port, bindAddress, () => resume(Effect.void))
          })
        const fronts: Array<net.Server> = []
        const releaseFronts = () => {
          for (const front of fronts.splice(0)) front.close()
        }
        const serveOn = (server: http.Server, descriptor: number) =>
          Effect.callback<void, CellEgressBrokerError>((resume) => {
            const front = net.createServer((socket) => {
              if (closed) {
                socket.destroy()
                return
              }
              server.emit("connection", socket)
            })
            front.once("error", (cause) =>
              resume(
                Effect.fail(
                  new CellEgressBrokerError({
                    code: "listen_failed",
                    message:
                      "Cell egress broker could not accept on the listener its place handed it.",
                    cause,
                  }),
                ),
              ),
            )
            front.listen({ fd: descriptor }, () => {
              fronts.push(front)
              resume(Effect.void)
            })
          })
        if (relay === undefined) yield* listenOn(0)
        const boundAddress =
          relay === undefined ? listener.address() : { port: relay.port }
        if (boundAddress === null || Predicate.isString(boundAddress)) {
          listener.close()
          return yield* Effect.fail(
            new CellEgressBrokerError({
              code: "listen_failed",
              message: "Cell egress broker listener has no TCP address.",
            }),
          )
        }
        const authorities = createInstanceCellTrustAuthorities({
          instanceId: `cell-instance:${yield* effectCrypto.randomUUIDv4.pipe(Effect.orDie)}`,
        })
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            closed = true
            if (listener.listening) listener.close()
            releaseFronts()
            for (const socket of sockets) socket.destroy()
            sockets.clear()
            authorities.dispose()
          }),
        )
        const opened: OpenedListener = {
          address: bindAddress,
          port: boundAddress.port,
          relayed: relay !== undefined,
          apiSocket: relay?.apiSocket,
          hold: authorities.hold,
          closed: () => closed,
          add: (launch) => launches.set(launch.launchId, launch),
          remove: (launchId) => launches.delete(launchId),
          postures: () =>
            [...launches.values()].flatMap((launch) =>
              launch.bound === undefined || launch.bound.card
                ? []
                : [launch.bound.posture()],
            ),
        }
        const accepted = (server: http.Server) => (socket: Duplex) => {
          if (closed) {
            socket.destroy()
            return
          }
          server.emit("connection", socket)
          socket.resume()
        }
        return {
          opened,
          accept: accepted(listener),
          acceptApi: accepted(apiListener),
          adopt: (descriptors: RelayedCellEgressDescriptors) =>
            Effect.gen(function* () {
              releaseFronts()
              if (closed) {
                if (descriptors.egress !== undefined)
                  closeDescriptor(descriptors.egress)
                if (descriptors.api !== undefined)
                  closeDescriptor(descriptors.api)
                return
              }
              if (descriptors.egress !== undefined)
                yield* serveOn(listener, descriptors.egress)
              if (descriptors.api !== undefined)
                yield* serveOn(apiListener, descriptors.api)
            }),
          release: Effect.sync(releaseFronts),
        }
      })

    const launchOn = (
      opened: OpenedListener,
      restored?: Partial<RelayedCellEgressLaunchMaterial> &
        Pick<RelayedCellEgressLaunchMaterial, "launchSecret">,
    ) =>
      Effect.gen(function* () {
        const launchId =
          restored?.launchId ??
          `cell-launch:${yield* effectCrypto.randomUUIDv4.pipe(Effect.orDie)}`
        const launchSecret =
          restored?.launchSecret ??
          Array.from(
            yield* effectCrypto.randomBytes(24).pipe(Effect.orDie),
            (byte) => byte.toString(16).padStart(2, "0"),
          ).join("")
        const expectedProxyAuthorization = `Basic ${Buffer.from(`${PROXY_USERNAME}:${launchSecret}`, "utf8").toString("base64")}`
        if (opened.closed())
          return yield* Effect.fail(
            new CellEgressBrokerError({
              code: "closed",
              message:
                "The place instance this session joins has stopped, so its egress takes no new session.",
            }),
          )
        const keptAuthority = restored?.authority
        const held: HeldCellTrustAuthority =
          keptAuthority === undefined
            ? opened.hold()
            : yield* Effect.sync(() => {
                const own = restoreCellTrustAuthority(keptAuthority)
                return { trust: own, release: () => own.dispose() }
              })
        const trust: CellTrustAuthority = held.trust
        let closed = false
        let bindStarted = false
        const registered: ListenerLaunch = {
          launchId,
          expectedProxyAuthorization,
          bound: undefined,
        }
        opened.add(registered)
        const { address: bindAddress, port } = opened
        const proxyUrl = `http://${PROXY_USERNAME}:${launchSecret}@${bindAddress}:${port}`
        const close = Effect.suspend(() => {
          if (closed) return Effect.void
          closed = true
          opened.remove(launchId)
          held.release()
          return registered.bound?.release ?? Effect.void
        })
        yield* Effect.addFinalizer(() => close)
        const environment = ({
          certificateAuthorityPath,
          proxyEndpoint,
          trustBundlePath = certificateAuthorityPath,
          noProxy,
        }: CellEgressBrokerEnvironmentInput) => {
          const cellProxyUrl = proxyEndpoint
            ? `http://${PROXY_USERNAME}:${launchSecret}@${proxyEndpoint.address}:${proxyEndpoint.port}`
            : proxyUrl
          return {
            https_proxy: cellProxyUrl,
            HTTPS_PROXY: cellProxyUrl,
            http_proxy: cellProxyUrl,
            HTTP_PROXY: cellProxyUrl,
            no_proxy: noProxy ?? "",
            NO_PROXY: noProxy ?? "",
            GIT_SSL_CAINFO: trustBundlePath,
            SSL_CERT_FILE: trustBundlePath,
            CURL_CA_BUNDLE: trustBundlePath,
            REQUESTS_CA_BUNDLE: trustBundlePath,
            NODE_EXTRA_CA_CERTS: certificateAuthorityPath,
            NODE_USE_ENV_PROXY: "1",
            GIT_TERMINAL_PROMPT: "0",
          }
        }
        const bind: UnboundCellEgressLaunch["bind"] = (input) =>
          Effect.suspend(() => {
            if (bindStarted || closed || opened.closed())
              return Effect.fail(
                new CellEgressBrokerError({
                  code: "invalid_launch",
                  message: "A cell egress launch binds once.",
                }),
              )
            bindStarted = true
            return Effect.gen(function* () {
              const bindScope = yield* Scope.make()
              const known = keptTrusts.get(input.taskId)
              let kept =
                known === undefined || known.trust.disposed()
                  ? undefined
                  : known
              if (kept === undefined) {
                const onDisk = yield* readKeptAuthority(input.taskId).pipe(
                  Effect.provide(keptFiles),
                )
                if (Option.isSome(onDisk)) {
                  kept = {
                    trust: restoreCellTrustAuthority(onDisk.value),
                    owned: true,
                    holders: 0,
                  }
                  keptTrusts.set(input.taskId, kept)
                }
              }
              if (kept !== undefined) {
                const holding = kept
                holding.holders += 1
                yield* Scope.addFinalizer(
                  bindScope,
                  Effect.suspend(() => {
                    holding.holders -= 1
                    return forgetUnkept(input.taskId, holding)
                  }).pipe(Effect.ignore),
                )
                yield* renewDue(input.taskId, holding)
              }
              const boundTrust = kept?.trust ?? trust
              const bound = {
                taskId: input.taskId,
                trust: boundTrust,
                renewed: input.trustRenewed,
              }
              boundTrusts.set(expectedProxyAuthorization, bound)
              yield* Scope.addFinalizer(
                bindScope,
                Effect.sync(() => {
                  if (boundTrusts.get(expectedProxyAuthorization) === bound)
                    boundTrusts.delete(expectedProxyAuthorization)
                }),
              )
              const handlers = yield* bindLaunch(
                {
                  launchId,
                  trust: boundTrust,
                  expectedProxyAuthorization,
                  closed: () => closed || opened.closed(),
                },
                input,
              ).pipe(
                Scope.provide(bindScope),
                Effect.onError(() => Scope.close(bindScope, Exit.void)),
              )
              const apiSocket =
                input.apiRoute === undefined
                  ? undefined
                  : opened.relayed
                    ? opened.apiSocket
                    : input.apiSocket === undefined
                      ? undefined
                      : yield* serveApiSocket(
                          input.apiSocket,
                          handlers.api,
                        ).pipe(
                          Scope.provide(bindScope),
                          Effect.onError(() =>
                            Scope.close(bindScope, Exit.void),
                          ),
                        )
              if (closed) {
                yield* Scope.close(bindScope, Exit.void)
                return yield* Effect.fail(
                  new CellEgressBrokerError({
                    code: "closed",
                    message: "The cell egress launch closed while binding.",
                  }),
                )
              }
              registered.bound = {
                ...handlers,
                release: Scope.close(bindScope, Exit.void),
              }
              const launch: CellEgressBrokerLaunch = {
                ...handlers.launch,
                ...unbound,
                certificateAuthorityPem: boundTrust.certificateAuthorityPem,
                certificateAuthorityFingerprint:
                  boundTrust.certificateAuthorityFingerprint,
                ...(apiSocket === undefined ? {} : { apiSocket }),
              }
              return launch
            })
          })
        const unbound: Omit<UnboundCellEgressLaunch, "bind"> = {
          proxyUrl,
          certificateAuthorityPem: trust.certificateAuthorityPem,
          certificateAuthorityFingerprint:
            trust.certificateAuthorityFingerprint,
          outboundEndpoint: { address: bindAddress, port },
          environment,
        }
        if (!opened.relayed && restored === undefined)
          return { ...unbound, bind }
        const authority = trust.kept()
        if (authority === undefined)
          return yield* Effect.fail(
            new CellEgressBrokerError({
              code: "closed",
              message:
                "The place instance's certificate authority was disposed with it, so its egress takes no new session.",
            }),
          )
        const launch: UnboundCellEgressLaunch = {
          ...unbound,
          bind,
          relayed: { launchId, launchSecret, authority },
        }
        return launch
      })

    const listen: CellEgressBrokerApi["listen"] = openListener().pipe(
      Effect.flatMap(({ opened }) => launchOn(opened)),
    )

    const cardOn = (opened: OpenedListener) => (input: CellEgressCardInput) =>
      Effect.gen(function* () {
        const unbound = yield* launchOn(opened)
        const identity = `place-card:${input.cellId}:${yield* effectCrypto.randomUUIDv4.pipe(Effect.orDie)}`
        const launch = yield* unbound.bind({
          cellId: input.cellId,
          egressAttemptId: identity,
          attemptId: identity,
          taskId: identity,
          spaceId: input.spaceId,
          personId: input.personId,
          enforcement: "enforced",
          networkPosture: "off",
          limits: { maximumTunnels: NETWORK_CARD_MAXIMUM_TUNNELS },
          networkCard: {
            networkPosture: () => narrowestPosture(opened.postures()),
          },
        })
        return { proxyUrl: launch.proxyUrl }
      })

    const share: CellEgressBrokerApi["share"] = openListener().pipe(
      Effect.map(({ opened }) => ({
        outboundEndpoint: { address: opened.address, port: opened.port },
        listen: launchOn(opened),
        listenWithSecret: (launchSecret: string) =>
          launchOn(opened, { launchSecret }),
        restore: (material: RelayedCellEgressLaunchMaterial) =>
          launchOn(opened, material),
        card: cardOn(opened),
      })),
    )

    const keepAuthority: CellEgressBrokerApi["keepAuthority"] = (launch) =>
      Effect.gen(function* () {
        const bound = [...boundTrusts.entries()].find(([authorization]) =>
          constantTimeEquals(authorization, launch.proxyAuthorization),
        )?.[1]
        if (bound === undefined || bound.taskId !== launch.taskId)
          return Option.none<CellEgressBrokerKeptAuthority>()
        const known = keptTrusts.get(launch.taskId)
        const kept: KeptTrust =
          known !== undefined && !known.trust.disposed()
            ? known
            : { trust: bound.trust, owned: false, holders: 0 }
        if (!(yield* keptAuthorityHeld(launch.taskId))) {
          const keeping = kept.trust.kept()
          if (keeping === undefined)
            return Option.none<CellEgressBrokerKeptAuthority>()
          yield* writeKeptAuthority(launch.taskId, keeping)
        }
        keptTrusts.set(launch.taskId, kept)
        return Option.some({
          certificateAuthorities: [
            ...new Set([
              kept.trust.certificateAuthorityPem,
              bound.trust.certificateAuthorityPem,
            ]),
          ],
        })
      }).pipe(
        Effect.provide(keptFiles),
        Effect.catch((cause) =>
          Effect.logWarning(
            "A place session's certificate authority could not be kept on disk for the next Gateway.",
            { taskId: launch.taskId, cause: String(cause) },
          ).pipe(Effect.as(Option.none<CellEgressBrokerKeptAuthority>())),
        ),
      )

    const relay: CellEgressBrokerApi["relay"] = (input) =>
      openListener(input).pipe(
        Effect.map(({ opened, accept, acceptApi, adopt, release }) => ({
          outboundEndpoint: { address: opened.address, port: opened.port },
          listen: launchOn(opened),
          listenWithSecret: (launchSecret: string) =>
            launchOn(opened, { launchSecret }),
          accept,
          acceptApi,
          adopt,
          release,
          restore: (material: RelayedCellEgressLaunchMaterial) =>
            launchOn(opened, material),
          card: cardOn(opened),
        })),
      )

    return CellEgressBroker.of({ keepAuthority, listen, share, relay })
  }),
)
