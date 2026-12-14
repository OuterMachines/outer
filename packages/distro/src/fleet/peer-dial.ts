import { BlockList, isIP } from "node:net"
import {
  COMPUTER_TLS_SERVER_NAME,
  type ComputerAddressTrust,
  type SignedComputerAddresses,
} from "@outer/gate/contracts/computer-addresses"
import {
  GATEWAY_READINESS_HEADER,
  type GatewayAnswerReadiness,
  GatewayAnswerReadinessSchema,
} from "@outer/gate/contracts/computer-pairing"
import type {
  NetworkOptionDial,
  NetworkOptionReach,
} from "@outer/services/network-option"
import { Clock, Context, Data, Duration, Effect, Option, Schema } from "effect"
import {
  FetchHttpClient,
  type HttpClient,
  HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http"
import { pem } from "#outer/crypto/x509"
import { gatewayStoodDown } from "#outer/fleet/gateway-instance"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import { isLoopbackHostname } from "#outer/computers/network-address"
import {
  fetchWatched,
  PEER_LINK_ANSWERS_WITHIN_MILLIS,
  PeerCallStalled,
  type PeerCallUnanswered,
  type PeerCallWatch,
  watchPeerCall,
} from "#outer/fleet/peer-call-watch"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import {
  answersOnUpdateProbation,
  gatewayUpdateProbation,
  UPDATE_PROBATION_EXCHANGE_MESSAGE,
} from "#outer/gateway/update-probation"

const SUSPECT_FOR_MS = 60_000
const CUT_OFF_COUNTS_AFTER_MS = 5_000
const UNANSWERED_FOR_MS = 30_000
const UNANSWERED_CUT_OFFS = 2
const UNREACHABLE_LOG_EVERY_MS = 60_000
const RECOVER_EVERY_MS = 20_000

export type PeerRecovery =
  | { readonly kind: "held"; readonly addresses: SignedComputerAddresses }
  | {
      readonly kind: "refused"
      readonly origin: string
      readonly reason: string
    }
  | { readonly kind: "unchanged" }
  | { readonly kind: "unreached" }

export type PeerRecover = (input: {
  readonly pairId: string
  readonly origins: ReadonlyArray<string>
}) => Effect.Effect<PeerRecovery>

export type PeerRefused = (pairId: string) => Effect.Effect<void>

export type PeerReadinessListener = (computerId: string) => Effect.Effect<void>

export type PeerStandingHooks = {
  readonly refused: PeerRefused
  readonly recognized: PeerRefused
}

export type PeerNotReady = {
  readonly readiness: GatewayAnswerReadiness
  readonly since: number
}

export type PeerStanding = {
  readonly answeredAt: number | null
  readonly refusedSince: number | null
  readonly unreachableSince: number | null
  readonly unreachableMessage: string | null
  readonly failedAt: number | null
  readonly notReady: PeerNotReady | null
}

type AnsweredReadiness = GatewayAnswerReadiness | "ready" | "unread"

const decodeAnswerReadiness = Schema.decodeUnknownOption(
  GatewayAnswerReadinessSchema,
)

function answerReadiness(
  response: HttpClientResponse.HttpClientResponse,
): AnsweredReadiness {
  return Option.getOrElse(
    decodeAnswerReadiness(response.headers[GATEWAY_READINESS_HEADER]),
    (): AnsweredReadiness => "ready",
  )
}

function notReadyAfter(
  prior: PeerNotReady | null,
  readiness: AnsweredReadiness,
  now: number,
): PeerNotReady | null {
  if (readiness === "unread") return prior
  if (readiness === "ready") return null
  return prior?.readiness === readiness ? prior : { readiness, since: now }
}

export type PeerTls = {
  readonly ca: string
  readonly serverName: string
}

export type PeerProxy = {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
}

export type PeerRoute = {
  readonly via: string | null
  readonly proxy: PeerProxy | undefined
}

export type PeerTarget = PeerRoute & {
  readonly origin: string
  readonly optionId: string | null
  readonly trust: ComputerAddressTrust
  readonly tls: PeerTls | undefined
}

export type PeerDialPair = Pick<
  GatewayPairedComputer,
  "pairId" | "peer" | "peerGatewayUrl" | "peerAddresses"
>

export class PeerTransportFailed extends Data.TaggedError(
  "PeerTransportFailed",
)<{ readonly reason: string }> {}

export class PeerUnreachable extends Data.TaggedError("PeerUnreachable")<{
  readonly message: string
  readonly tried: ReadonlyArray<{
    readonly origin: string
    readonly reason: string
  }>
}> {}

export class PeerRouteUnanswered extends Data.TaggedError(
  "PeerRouteUnanswered",
)<{ readonly message: string }> {}

export type PeerDialLimits =
  | { readonly eachRouteWithin: Duration.Input }
  | { readonly whileAnswering: PeerCallWatch }

const ROUTE_ANSWERS_WITHIN_AT_LEAST_MILLIS = 2_000
const ROUTE_SILENT_CHECK_AFTER_MILLIS = 1_000
const ROUTE_SILENT_CHECK_WITHIN_MILLIS = 2_000
export const PEER_ROUTE_CHECK_PATH = "/gateway/v1/computers/pair/info"

export function peerUnreachableInCause(cause: unknown) {
  let current = cause
  for (let depth = 0; depth < 8; depth++) {
    if (current instanceof PeerUnreachable) return Option.some(current)
    if (!(current instanceof Error)) return Option.none<PeerUnreachable>()
    current = current.cause
  }
  return Option.none<PeerUnreachable>()
}

export type PeerDialApi = {
  readonly known: (pair: PeerDialPair) => boolean
  readonly lastWorked: (pairId: string) => string | null
  readonly execute: (
    http: HttpClient.HttpClient,
    pair: PeerDialPair,
    request: HttpClientRequest.HttpClientRequest,
    limits?: PeerDialLimits,
  ) => Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  >
  readonly executeFirstContact: (
    http: HttpClient.HttpClient,
    pair: PeerDialPair,
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  >
  readonly executeAccepted: <A>(
    http: HttpClient.HttpClient,
    pair: PeerDialPair,
    request: HttpClientRequest.HttpClientRequest,
    accept: (
      response: HttpClientResponse.HttpClientResponse,
    ) => Effect.Effect<Option.Option<A>>,
  ) => Effect.Effect<
    { readonly accepted: Option.Option<A>; readonly declined: number },
    HttpClientError.HttpClientError
  >
  readonly executeAddress: (
    http: HttpClient.HttpClient,
    address: { readonly url: string; readonly optionId: string | null },
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  >
  readonly firstContactRoutes: (url: string) => ReadonlyArray<PeerRoute>
  readonly proxyTo: (url: string) => PeerProxy | undefined
  readonly attempt: <A, E, R>(
    pair: PeerDialPair,
    use: (target: PeerTarget) => Effect.Effect<A, E | PeerTransportFailed, R>,
  ) => Effect.Effect<A, E | PeerUnreachable, R>
  readonly attemptToLead: <A, E, R>(
    pair: PeerDialPair,
    use: (target: PeerTarget) => Effect.Effect<A, E | PeerTransportFailed, R>,
  ) => Effect.Effect<A, E | PeerUnreachable, R>
  readonly setOptionDial: (
    optionId: string,
    dial: NetworkOptionDial | null,
  ) => Effect.Effect<void>
  readonly directTargets: (
    document: SignedComputerAddresses,
  ) => ReadonlyArray<PeerTarget>
  readonly optionDials: Effect.Effect<ReadonlyMap<string, NetworkOptionDial>>
  readonly setRecover: (recover: PeerRecover | null) => Effect.Effect<void>
  readonly setStandingHooks: (
    hooks: PeerStandingHooks | null,
  ) => Effect.Effect<void>
  readonly setReadinessListener: (
    listener: PeerReadinessListener | null,
  ) => Effect.Effect<void>
  readonly standing: (pairId: string) => PeerStanding
  readonly computerStanding: (computerId: string) => PeerStanding | null
  readonly heardOnLink: (
    pair: Pick<PeerDialPair, "pairId">,
  ) => Effect.Effect<void>
  readonly refusing: (computerId: string) => boolean
  readonly failing: (computerId: string) => boolean
  readonly failedSince: (computerId: string, at: number) => boolean
}

const TRUST_RANK = {
  "pinned-certificate": 0,
  "public-certificate": 2,
  none: 4,
} satisfies Record<ComputerAddressTrust, number>

const FailureCodeSchema = Schema.Struct({ code: Schema.String })
const decodeFailureCode = Schema.decodeUnknownOption(FailureCodeSchema)

function transportReason(cause: unknown) {
  return Option.match(decodeFailureCode(cause), {
    onNone: () => messageFromUnknown(cause),
    onSome: ({ code }) => code,
  })
}

const CONNECT_FAILURES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_FAIL",
  "EAI_NODATA",
  "EAI_NONAME",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
  "ETIMEDOUT",
  "ERR_PROXY_TUNNEL",
  "ConnectionRefused",
  "FailedToOpenSocket",
])

function peerConnectFailed(cause: unknown) {
  return Option.match(decodeFailureCode(cause), {
    onNone: () => false,
    onSome: ({ code }) => CONNECT_FAILURES.has(code),
  })
}

function hostOf(origin: string) {
  return URL.canParse(origin) ? new URL(origin).hostname : ""
}

function bareHost(hostname: string) {
  return hostname
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.$/u, "")
}

function networksOf(reach: NetworkOptionReach) {
  const networks = new BlockList()
  for (const network of reach.networks) {
    const [address = "", prefix = ""] = network.split("/")
    const family = isIP(address)
    const bits = Number(prefix)
    if (
      family !== 0 &&
      Number.isInteger(bits) &&
      bits >= 0 &&
      bits <= (family === 4 ? 32 : 128)
    )
      networks.addSubnet(address, bits, family === 4 ? "ipv4" : "ipv6")
  }
  return networks
}

function reaches(reach: NetworkOptionReach | undefined, host: string) {
  if (reach === undefined) return false
  const family = isIP(host)
  if (family !== 0)
    return networksOf(reach).check(host, family === 4 ? "ipv4" : "ipv6")
  return reach.domains.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  )
}

const DIRECT: PeerRoute = { via: null, proxy: undefined }

function peerRouteKey(target: PeerTarget) {
  return target.via === null ? target.origin : `${target.origin}|${target.via}`
}

function routeText(target: PeerTarget) {
  return target.via === null
    ? target.origin
    : `${target.origin} through ${target.via}`
}

type Tried = {
  readonly origin: string
  readonly reason: string
  readonly unconnected: boolean
}

function schemeFits(origin: string, trust: ComputerAddressTrust) {
  if (!URL.canParse(origin)) return false
  const { protocol } = new URL(origin)
  return trust === "none" ? protocol === "http:" : protocol === "https:"
}

function peerTargetUrl(origin: string, requested: string) {
  const relative = URL.canParse(requested)
    ? `${new URL(requested).pathname}${new URL(requested).search}`
    : requested
  return new URL(relative, origin).toString()
}

export type PeerConnectOptions = {
  tls?: PeerTls
  proxy?: PeerProxy
}

export function peerConnectOptions(target: PeerTarget): PeerConnectOptions {
  const options: PeerConnectOptions = {}
  if (target.tls !== undefined) options.tls = target.tls
  if (target.proxy !== undefined) options.proxy = target.proxy
  return options
}

function proxyOf(dial: NetworkOptionDial | undefined): PeerProxy | undefined {
  return dial?.kind === "http-proxy"
    ? { url: dial.url, headers: { "proxy-authorization": dial.authorization } }
    : undefined
}

function routeReason(route: PeerRoute, cause: unknown) {
  const reason = transportReason(cause)
  return route.via === null ? reason : `${reason} through ${route.via}`
}

const unansweredRoute = (
  request: HttpClientRequest.HttpClientRequest,
  message: string,
) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      cause: new PeerRouteUnanswered({ message }),
      description: message,
    }),
  })

const answeredWithin = <R>(
  within: Duration.Input,
  request: HttpClientRequest.HttpClientRequest,
  dial: Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError,
    R
  >,
) =>
  dial.pipe(
    Effect.timeoutOrElse({
      duration: within,
      orElse: () =>
        Effect.fail(
          unansweredRoute(
            request,
            `no answer within ${Duration.format(Duration.fromInputUnsafe(within))}`,
          ),
        ),
    }),
  )

const unlessUnanswered =
  (request: HttpClientRequest.HttpClientRequest) =>
  (failure: PeerCallUnanswered | PeerCallStalled) =>
    failure instanceof PeerCallStalled
      ? new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            cause: failure,
          }),
        })
      : unansweredRoute(request, failure.message)

type RoutedRequest = {
  readonly http: HttpClient.HttpClient
  readonly request: HttpClientRequest.HttpClientRequest
  readonly init: RequestInit
  readonly route: PeerRoute
  readonly rest: ReadonlyArray<PeerRoute>
  readonly tried?: ReadonlyArray<string>
}

const executeRoutes = (
  input: RoutedRequest,
): Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  HttpClientError.HttpClientError
> =>
  input.http.execute(input.request).pipe(
    Effect.provideService(
      FetchHttpClient.RequestInit,
      input.route.proxy === undefined
        ? input.init
        : { ...input.init, proxy: input.route.proxy },
    ),
    Effect.catch((failure) => {
      if (
        failure.reason._tag !== "TransportError" ||
        !peerConnectFailed(failure.reason.cause)
      )
        return Effect.fail(failure)
      const tried = [
        ...(input.tried ?? []),
        routeReason(input.route, failure.reason.cause),
      ]
      const [next, ...after] = input.rest
      if (next !== undefined)
        return executeRoutes({ ...input, route: next, rest: after, tried })
      return Effect.fail(
        tried.length === 1
          ? failure
          : new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request: input.request,
                cause: failure.reason.cause,
                description: `${new URL(input.request.url).origin} could not be reached: ${tried.join(", ")}.`,
              }),
            }),
      )
    }),
  )

function makePeerDialIgnoringProbation(): Omit<PeerDialApi, "attemptToLead"> {
  const dials = new Map<string, NetworkOptionDial>()
  const worked = new Map<
    string,
    { readonly key: string; readonly origin: string; readonly text: string }
  >()
  const suspect = new Map<string, number>()
  const certificates = new Map<string, string>()
  const warned = new Map<string, number>()
  const recoveredAt = new Map<string, number>()
  const standings = new Map<string, PeerStanding>()
  let recover: PeerRecover | null = null
  const pairComputers = new Map<string, string>()
  const heard = new Map<string, number>()
  const cutOffs = new Map<
    string,
    { readonly since: number; readonly count: number }
  >()
  const unreachableByCutOff = new Set<string>()
  let hooks: PeerStandingHooks | null = null
  let readinessListener: PeerReadinessListener | null = null
  const readinessMoved = (computerId: string) =>
    Effect.suspend(() =>
      readinessListener === null ? Effect.void : readinessListener(computerId),
    )
  const standingOf = (pairId: string): PeerStanding =>
    standings.get(pairId) ?? {
      answeredAt: null,
      refusedSince: null,
      unreachableSince: null,
      unreachableMessage: null,
      failedAt: null,
      notReady: null,
    }
  const answered = (
    pair: PeerDialPair,
    status: number,
    readiness: AnsweredReadiness,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const prior = standingOf(pair.pairId)
      pairComputers.set(pair.pairId, pair.peer.computerId)
      heard.set(pair.pairId, now)
      cutOffs.delete(pair.pairId)
      unreachableByCutOff.delete(pair.pairId)
      if (status !== 401) {
        const notReady = notReadyAfter(prior.notReady, readiness, now)
        standings.set(pair.pairId, {
          answeredAt: now,
          refusedSince: null,
          unreachableSince: null,
          unreachableMessage: null,
          failedAt: prior.failedAt,
          notReady,
        })
        if (
          notReady?.readiness !== prior.notReady?.readiness ||
          prior.unreachableSince !== null
        )
          yield* readinessMoved(pair.peer.computerId)
        if (
          (prior.refusedSince !== null || prior.unreachableSince !== null) &&
          hooks !== null
        )
          yield* hooks.recognized(pair.pairId)
        return
      }
      standings.set(pair.pairId, {
        answeredAt: prior.answeredAt,
        refusedSince: prior.refusedSince ?? now,
        unreachableSince: null,
        unreachableMessage: null,
        failedAt: now,
        notReady: prior.notReady,
      })
      if (prior.refusedSince === null && hooks !== null)
        yield* hooks.refused(pair.pairId)
    })
  const certificateOf = (document: SignedComputerAddresses) => {
    const certificate = document.payload.certificate
    if (certificate === null) return undefined
    const held = certificates.get(certificate.sha256)
    if (held !== undefined) return held
    const made = pem("CERTIFICATE", Buffer.from(certificate.der, "base64"))
    certificates.set(certificate.sha256, made)
    return made
  }
  const coveringRoutes = (url: string): ReadonlyArray<PeerRoute> => {
    const host = bareHost(hostOf(url))
    return [...dials].flatMap(([optionId, dial]) =>
      dial.kind === "http-proxy" && reaches(dial.reaches, host)
        ? [{ via: optionId, proxy: proxyOf(dial) }]
        : [],
    )
  }
  const listedRoutes = (
    optionId: string,
    url: string,
  ): ReadonlyArray<PeerRoute> => {
    const own = proxyOf(dials.get(optionId))
    return own === undefined
      ? [DIRECT, ...coveringRoutes(url)]
      : [{ via: optionId, proxy: own }]
  }
  const documentTargets = (document: SignedComputerAddresses) => {
    const ca = certificateOf(document)
    const listed = document.payload.addresses.flatMap(
      (entry): ReadonlyArray<PeerTarget> => {
        if (!schemeFits(entry.url, entry.trust)) return []
        if (entry.trust === "pinned-certificate" && ca === undefined) return []
        const origin = new URL(entry.url).origin
        const tls =
          entry.trust === "pinned-certificate" && ca !== undefined
            ? { ca, serverName: COMPUTER_TLS_SERVER_NAME }
            : undefined
        return listedRoutes(entry.optionId, origin).map((route) => ({
          ...route,
          origin,
          optionId: entry.optionId,
          trust: entry.trust,
          tls,
        }))
      },
    )
    const encrypted = listed.some((target) => target.trust !== "none")
    return listed
      .filter(
        (target) =>
          target.trust !== "none" ||
          (!encrypted && isLoopbackHostname(hostOf(target.origin))),
      )
      .map((target, index) => ({
        target,
        rank: TRUST_RANK[target.trust] + (target.proxy === undefined ? 0 : 1),
        index,
      }))
      .toSorted(
        (left, right) => left.rank - right.rank || left.index - right.index,
      )
      .map(({ target }) => target)
  }
  const ordered = (pair: PeerDialPair, now: number) => {
    const document = pair.peerAddresses ?? null
    if (document === null) return []
    const listed = documentTargets(document)
    const isSuspect = (target: PeerTarget) =>
      (suspect.get(`${pair.pairId}|${peerRouteKey(target)}`) ?? 0) > now
    const remembered = worked.get(pair.pairId)?.key
    const last = listed.some(
      (target) => peerRouteKey(target) === remembered && !isSuspect(target),
    )
      ? remembered
      : undefined
    return [
      ...listed.filter((target) => peerRouteKey(target) === last),
      ...listed.filter(
        (target) => peerRouteKey(target) !== last && !isSuspect(target),
      ),
      ...listed.filter(
        (target) => peerRouteKey(target) !== last && isSuspect(target),
      ),
    ]
  }
  const routesTo = (url: string): ReadonlyArray<PeerRoute> => {
    if (!URL.canParse(url) || new URL(url).protocol !== "https:")
      return [DIRECT]
    const host = bareHost(new URL(url).hostname)
    const options = [...dials].flatMap(([optionId, dial]) =>
      dial.kind === "http-proxy"
        ? [
            {
              route: {
                via: optionId,
                proxy: proxyOf(dial),
              } satisfies PeerRoute,
              covers: reaches(dial.reaches, host),
            },
          ]
        : [],
    )
    return [
      ...options.filter((option) => option.covers).map(({ route }) => route),
      DIRECT,
      ...options.filter((option) => !option.covers).map(({ route }) => route),
    ]
  }
  const firstContact = (pair: PeerDialPair): ReadonlyArray<PeerTarget> => {
    const url = pair.peerGatewayUrl
    if (url === null || !URL.canParse(url)) return []
    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return []
    return routesTo(parsed.origin).map((route) => ({
      ...route,
      origin: parsed.origin,
      optionId: null,
      trust: parsed.protocol === "https:" ? "public-certificate" : "none",
      tls: undefined,
    }))
  }
  const remember = (pair: PeerDialPair, target: PeerTarget) =>
    Effect.gen(function* () {
      const key = peerRouteKey(target)
      suspect.delete(`${pair.pairId}|${key}`)
      if (target.optionId === null) return
      const prior = worked.get(pair.pairId)
      if (prior?.key === key) return
      const at = routeText(target)
      worked.set(pair.pairId, { key, origin: target.origin, text: at })
      yield* Effect.logInfo(
        prior === undefined
          ? `Outer reaches ${pair.peer.displayName} at ${at}.`
          : `Outer reaches ${pair.peer.displayName} at ${at} now, where it reached it at ${prior.text}.`,
      ).pipe(
        Effect.annotateLogs({
          event: "peer.dial_address",
          pairId: pair.pairId,
          origin: target.origin,
          via: target.via,
          prior: prior?.origin ?? null,
        }),
      )
    })
  const demote = (pair: PeerDialPair, target: PeerTarget) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      suspect.set(
        `${pair.pairId}|${peerRouteKey(target)}`,
        now + SUSPECT_FOR_MS,
      )
    })
  const unreachable = (pair: PeerDialPair, tried: ReadonlyArray<Tried>) =>
    Effect.gen(function* () {
      const name = pair.peer.displayName
      const listed = tried
        .map(({ origin, reason }) => `${origin} (${reason})`)
        .join(", ")
      const message =
        tried.length === 0
          ? `${name} has told this computer no address it can reach.`
          : tried.every((entry) => entry.unconnected)
            ? `This computer could not open a connection to ${name} at ${listed}. A firewall on ${name} or on the network between the two computers can cause that.`
            : `${name} could not be reached at any of its addresses: ${listed}.`
      const now = yield* Clock.currentTimeMillis
      unreachableByCutOff.delete(pair.pairId)
      yield* markUnreachable(pair, message, now, now)
      return new PeerUnreachable({
        message,
        tried: tried.map(({ origin, reason }) => ({ origin, reason })),
      })
    })
  const markUnreachable = (
    pair: PeerDialPair,
    message: string,
    since: number,
    now: number,
  ) =>
    Effect.gen(function* () {
      const standing = standingOf(pair.pairId)
      pairComputers.set(pair.pairId, pair.peer.computerId)
      standings.set(pair.pairId, {
        ...standing,
        unreachableSince: standing.unreachableSince ?? since,
        unreachableMessage: message,
        failedAt: now,
      })
      const newlyUnreachable = standing.unreachableSince === null
      if (newlyUnreachable) yield* readinessMoved(pair.peer.computerId)
      if (newlyUnreachable && (warned.get(pair.pairId) ?? 0) <= now) {
        warned.set(pair.pairId, now + UNREACHABLE_LOG_EVERY_MS)
        yield* Effect.logWarning(message).pipe(
          Effect.annotateLogs({
            event: "peer.dial_unreachable",
            pairId: pair.pairId,
          }),
        )
      } else {
        yield* Effect.logDebug(message).pipe(
          Effect.annotateLogs({
            event: "peer.dial_unreachable",
            pairId: pair.pairId,
          }),
        )
      }
    })
  const cutOff = (pair: PeerDialPair, startedAt: number) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      if (
        now - startedAt < CUT_OFF_COUNTS_AFTER_MS ||
        (heard.get(pair.pairId) ?? Number.NEGATIVE_INFINITY) >= startedAt
      )
        return
      const prior = cutOffs.get(pair.pairId)
      const since = Math.min(prior?.since ?? startedAt, startedAt)
      const count = (prior?.count ?? 0) + 1
      cutOffs.set(pair.pairId, { since, count })
      if (count < UNANSWERED_CUT_OFFS || now - since < UNANSWERED_FOR_MS) return
      if (standingOf(pair.pairId).unreachableSince === null)
        unreachableByCutOff.add(pair.pairId)
      yield* markUnreachable(
        pair,
        `${pair.peer.displayName} has not answered this computer for ${Math.round((now - since) / 1000)} seconds.`,
        since,
        now,
      )
    })
  const recoverFrom = (
    pair: PeerDialPair,
    failed: ReadonlyArray<PeerTarget>,
    tried: Array<Tried>,
  ) =>
    Effect.gen(function* () {
      const origins = [
        ...new Set(
          failed
            .filter((target) => target.trust === "pinned-certificate")
            .map((target) => target.origin),
        ),
      ]
      if (recover === null || origins.length === 0) return null
      const now = yield* Clock.currentTimeMillis
      if ((recoveredAt.get(pair.pairId) ?? 0) > now) return null
      recoveredAt.set(pair.pairId, now + RECOVER_EVERY_MS)
      const recovery = yield* recover({ pairId: pair.pairId, origins })
      if (recovery.kind === "held" || recovery.kind === "unreached")
        recoveredAt.delete(pair.pairId)
      if (recovery.kind === "held")
        return { ...pair, peerAddresses: recovery.addresses }
      if (recovery.kind === "refused") {
        const index = tried.findIndex(
          (entry) => entry.origin === recovery.origin,
        )
        const entry = {
          origin: recovery.origin,
          reason: recovery.reason,
          unconnected: false,
        }
        if (index < 0) tried.push(entry)
        else tried[index] = entry
      }
      return null
    })
  const executeOver = (
    http: HttpClient.HttpClient,
    pair: PeerDialPair,
    request: HttpClientRequest.HttpClientRequest,
    targets: ReadonlyArray<PeerTarget>,
    mode: "listed" | "recovering" | "first-contact",
    limits?: PeerDialLimits,
  ): Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  > =>
    Effect.gen(function* () {
      const init = Option.getOrElse(
        yield* Effect.serviceOption(FetchHttpClient.RequestInit),
        () => ({}),
      )
      const tried: Array<Tried> = []
      const failed: Array<PeerTarget> = []
      const over = (
        target: PeerTarget,
        outgoing: HttpClientRequest.HttpClientRequest,
      ) =>
        http.execute(outgoing).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, {
            ...init,
            redirect: "manual",
            ...peerConnectOptions(target),
          }),
        )
      const routeAnswers = (target: PeerTarget, withinMillis: number) => {
        const check = HttpClientRequest.get(
          peerTargetUrl(target.origin, PEER_ROUTE_CHECK_PATH),
        )
        return over(target, check).pipe(
          Effect.flatMap((answer) => answer.text),
          Effect.timeout(Duration.millis(withinMillis)),
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      }
      const isRouteCheck = (outgoing: HttpClientRequest.HttpClientRequest) =>
        URL.canParse(outgoing.url) &&
        new URL(outgoing.url).pathname === PEER_ROUTE_CHECK_PATH
      const overUnlessRouteSilent = (
        target: PeerTarget,
        outgoing: HttpClientRequest.HttpClientRequest,
      ) =>
        isRouteCheck(outgoing)
          ? answeredWithin(
              Duration.millis(
                ROUTE_SILENT_CHECK_AFTER_MILLIS +
                  ROUTE_SILENT_CHECK_WITHIN_MILLIS,
              ),
              outgoing,
              over(target, outgoing),
            )
          : Effect.raceFirst(
              over(target, outgoing),
              Effect.sleep(
                Duration.millis(ROUTE_SILENT_CHECK_AFTER_MILLIS),
              ).pipe(
                Effect.andThen(
                  routeAnswers(target, ROUTE_SILENT_CHECK_WITHIN_MILLIS),
                ),
                Effect.flatMap((ok) =>
                  ok
                    ? Effect.never
                    : Effect.fail(
                        unansweredRoute(
                          outgoing,
                          `no answer within ${Math.round((ROUTE_SILENT_CHECK_AFTER_MILLIS + ROUTE_SILENT_CHECK_WITHIN_MILLIS) / 1000)}s`,
                        ),
                      ),
                ),
              ),
            )
      const watched = (
        watch: PeerCallWatch,
        target: PeerTarget,
        outgoing: HttpClientRequest.HttpClientRequest,
        onlyRouteLeft: boolean,
      ) =>
        Effect.gen(function* () {
          const { progress } = watch
          progress.movedAt = yield* Clock.currentTimeMillis
          const fetched = yield* FetchHttpClient.Fetch
          const answers = Effect.gen(function* () {
            const askedAt = yield* Clock.currentTimeMillis
            const link = yield* watch.link
            if (link.kind === "silent") return false
            if (link.kind === "answered")
              return (
                onlyRouteLeft ||
                link.route === peerRouteKey(target) ||
                (yield* routeAnswers(target, PEER_LINK_ANSWERS_WITHIN_MILLIS))
              )
            const waited = (yield* Clock.currentTimeMillis) - askedAt
            return yield* routeAnswers(
              target,
              Math.max(
                ROUTE_ANSWERS_WITHIN_AT_LEAST_MILLIS,
                PEER_LINK_ANSWERS_WITHIN_MILLIS - waited,
              ),
            )
          })
          return yield* Effect.raceFirst(
            over(target, outgoing).pipe(
              Effect.provideService(
                FetchHttpClient.Fetch,
                fetchWatched(fetched, progress),
              ),
            ),
            watchPeerCall(watch, "carrying", answers).pipe(
              Effect.mapError(unlessUnanswered(outgoing)),
            ),
          )
        })
      for (const [index, target] of targets.entries()) {
        const outgoing = HttpClientRequest.setUrl(
          request,
          peerTargetUrl(target.origin, request.url),
        )
        const startedAt = yield* Clock.currentTimeMillis
        const outcome = yield* (
          limits === undefined
            ? index < targets.length - 1
              ? overUnlessRouteSilent(target, outgoing)
              : over(target, outgoing)
            : "eachRouteWithin" in limits
              ? answeredWithin(
                  limits.eachRouteWithin,
                  outgoing,
                  over(target, outgoing),
                )
              : watched(
                  limits.whileAnswering,
                  target,
                  outgoing,
                  index === targets.length - 1,
                )
        ).pipe(
          Effect.onInterrupt(() =>
            demote(pair, target).pipe(Effect.andThen(cutOff(pair, startedAt))),
          ),
          Effect.result,
        )
        if (outcome._tag === "Success") {
          yield* remember(pair, target).pipe(
            Effect.andThen(
              answered(
                pair,
                outcome.success.status,
                answerReadiness(outcome.success),
              ),
            ),
            Effect.uninterruptible,
          )
          return outcome.success
        }
        if (outcome.failure.reason._tag !== "TransportError")
          return yield* outcome.failure
        const cause = outcome.failure.reason.cause
        if (cause instanceof PeerCallStalled) {
          yield* demote(pair, target)
          return yield* outcome.failure
        }
        tried.push({
          origin: target.origin,
          reason: routeReason(target, cause),
          unconnected: peerConnectFailed(cause),
        })
        failed.push(target)
        yield* demote(pair, target)
        if (mode === "first-contact" && !peerConnectFailed(cause)) break
      }
      const recovered =
        mode === "recovering" ? null : yield* recoverFrom(pair, failed, tried)
      if (recovered !== null)
        return yield* executeOver(
          http,
          recovered,
          request,
          ordered(recovered, yield* Clock.currentTimeMillis),
          "recovering",
          limits,
        )
      const refused = yield* unreachable(pair, tried)
      return yield* new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({
          request,
          cause: refused,
          description: refused.message,
        }),
      })
    })
  return {
    directTargets: documentTargets,
    known: (pair) => ordered(pair, 0).length > 0,
    lastWorked: (pairId) => worked.get(pairId)?.origin ?? null,
    execute: (http, pair, request, limits) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          executeOver(
            http,
            pair,
            request,
            ordered(pair, now),
            "listed",
            limits,
          ),
        ),
      ),
    executeFirstContact: (http, pair, request) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          (pair.peerAddresses ?? null) === null
            ? executeOver(
                http,
                pair,
                request,
                firstContact(pair),
                "first-contact",
              )
            : executeOver(http, pair, request, ordered(pair, now), "listed"),
        ),
      ),
    executeAccepted: (http, pair, request, accept) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const targets =
          (pair.peerAddresses ?? null) === null
            ? firstContact(pair)
            : ordered(pair, now)
        const init = Option.getOrElse(
          yield* Effect.serviceOption(FetchHttpClient.RequestInit),
          () => ({}),
        )
        const tried: Array<Tried> = []
        let declined = 0
        const over = (
          target: PeerTarget,
          outgoing: HttpClientRequest.HttpClientRequest,
        ) =>
          http.execute(outgoing).pipe(
            Effect.provideService(FetchHttpClient.RequestInit, {
              ...init,
              redirect: "manual",
              ...peerConnectOptions(target),
            }),
          )
        const routeAnswers = (target: PeerTarget, withinMillis: number) => {
          const check = HttpClientRequest.get(
            peerTargetUrl(target.origin, PEER_ROUTE_CHECK_PATH),
          )
          return over(target, check).pipe(
            Effect.flatMap((answer) => answer.text),
            Effect.timeout(Duration.millis(withinMillis)),
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          )
        }
        for (const [index, target] of targets.entries()) {
          const outgoing = HttpClientRequest.setUrl(
            request,
            peerTargetUrl(target.origin, request.url),
          )
          const isRouteCheck =
            URL.canParse(outgoing.url) &&
            new URL(outgoing.url).pathname === PEER_ROUTE_CHECK_PATH
          const dialed =
            index < targets.length - 1
              ? isRouteCheck
                ? answeredWithin(
                    Duration.millis(
                      ROUTE_SILENT_CHECK_AFTER_MILLIS +
                        ROUTE_SILENT_CHECK_WITHIN_MILLIS,
                    ),
                    outgoing,
                    over(target, outgoing),
                  )
                : Effect.raceFirst(
                    over(target, outgoing),
                    Effect.sleep(
                      Duration.millis(ROUTE_SILENT_CHECK_AFTER_MILLIS),
                    ).pipe(
                      Effect.andThen(
                        routeAnswers(target, ROUTE_SILENT_CHECK_WITHIN_MILLIS),
                      ),
                      Effect.flatMap((ok) =>
                        ok
                          ? Effect.never
                          : Effect.fail(
                              unansweredRoute(
                                outgoing,
                                `no answer within ${Math.round((ROUTE_SILENT_CHECK_AFTER_MILLIS + ROUTE_SILENT_CHECK_WITHIN_MILLIS) / 1000)}s`,
                              ),
                            ),
                      ),
                    ),
                  )
              : over(target, outgoing)
          const outcome = yield* dialed.pipe(Effect.result)
          if (outcome._tag === "Success") {
            const accepted = yield* accept(outcome.success)
            if (Option.isSome(accepted)) {
              yield* remember(pair, target)
              yield* answered(
                pair,
                outcome.success.status,
                answerReadiness(outcome.success),
              )
              return { accepted, declined }
            }
            declined += 1
            yield* demote(pair, target)
            continue
          }
          if (outcome.failure.reason._tag !== "TransportError")
            return yield* outcome.failure
          const cause = outcome.failure.reason.cause
          tried.push({
            origin: target.origin,
            reason: routeReason(target, cause),
            unconnected: peerConnectFailed(cause),
          })
          yield* demote(pair, target)
        }
        if (declined > 0) return { accepted: Option.none(), declined }
        const refused = yield* unreachable(pair, tried)
        return yield* new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            cause: refused,
            description: refused.message,
          }),
        })
      }),
    executeAddress: (http, address, request) =>
      Effect.gen(function* () {
        const init = Option.getOrElse(
          yield* Effect.serviceOption(FetchHttpClient.RequestInit),
          () => ({}),
        )
        const [route = DIRECT, ...rest] =
          address.optionId === null
            ? routesTo(address.url)
            : listedRoutes(address.optionId, address.url)
        return yield* executeRoutes({
          http,
          request,
          init: { ...init, redirect: "manual" },
          route,
          rest,
        })
      }),
    firstContactRoutes: routesTo,
    proxyTo: (url) => {
      if (!URL.canParse(url)) return undefined
      const host = bareHost(new URL(url).hostname)
      for (const dial of dials.values())
        if (dial.kind === "http-proxy" && reaches(dial.reaches, host))
          return proxyOf(dial)
      return undefined
    },
    attempt: (pair, use) =>
      Effect.gen(function* () {
        const tried: Array<Tried> = []
        let current = pair
        for (let pass = 0; pass < 2; pass += 1) {
          const failed: Array<PeerTarget> = []
          for (const target of ordered(
            current,
            yield* Clock.currentTimeMillis,
          )) {
            const outcome = yield* use(target).pipe(
              Effect.onInterrupt(() => demote(current, target)),
              Effect.result,
            )
            if (outcome._tag === "Success") {
              yield* remember(current, target).pipe(
                Effect.andThen(answered(current, 200, "unread")),
                Effect.uninterruptible,
              )
              return outcome.success
            }
            const failure = outcome.failure
            if (!(failure instanceof PeerTransportFailed)) {
              yield* remember(current, target).pipe(Effect.uninterruptible)
              return yield* Effect.fail(failure)
            }
            tried.push({
              origin: target.origin,
              reason: failure.reason,
              unconnected: false,
            })
            failed.push(target)
            yield* demote(current, target)
          }
          const recovered =
            pass === 0 ? yield* recoverFrom(current, failed, tried) : null
          if (recovered === null) break
          current = recovered
        }
        return yield* Effect.fail(yield* unreachable(pair, tried))
      }),
    setOptionDial: (optionId, dial) =>
      Effect.sync(() => {
        if (dial === null) dials.delete(optionId)
        else dials.set(optionId, dial)
      }),
    optionDials: Effect.sync(() => new Map(dials)),
    setRecover: (next) =>
      Effect.sync(() => {
        recover = next
      }),
    setStandingHooks: (next) =>
      Effect.sync(() => {
        hooks = next
      }),
    setReadinessListener: (next) =>
      Effect.sync(() => {
        readinessListener = next
      }),
    standing: standingOf,
    computerStanding: (computerId) =>
      [...pairComputers]
        .filter(([, peerComputerId]) => peerComputerId === computerId)
        .map(([pairId]) => standingOf(pairId))
        .reduce<PeerStanding | null>(
          (latest, standing) =>
            latest === null ||
            Math.max(standing.answeredAt ?? 0, standing.failedAt ?? 0) >
              Math.max(latest.answeredAt ?? 0, latest.failedAt ?? 0)
              ? standing
              : latest,
          null,
        ),
    heardOnLink: (pair) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        heard.set(pair.pairId, now)
        cutOffs.delete(pair.pairId)
        if (!unreachableByCutOff.delete(pair.pairId)) return
        const prior = standingOf(pair.pairId)
        if (prior.unreachableSince === null) return
        standings.set(pair.pairId, {
          ...prior,
          unreachableSince: null,
          unreachableMessage: null,
        })
        const computerId = pairComputers.get(pair.pairId)
        if (computerId !== undefined) yield* readinessMoved(computerId)
        if (prior.refusedSince === null && hooks !== null)
          yield* hooks.recognized(pair.pairId)
      }),
    refusing: (computerId) => {
      const latest = [...pairComputers]
        .filter(([, peerComputerId]) => peerComputerId === computerId)
        .map(([pairId]) => standingOf(pairId))
        .reduce<PeerStanding | null>(
          (best, standing) =>
            best === null ||
            Math.max(standing.answeredAt ?? 0, standing.failedAt ?? 0) >
              Math.max(best.answeredAt ?? 0, best.failedAt ?? 0)
              ? standing
              : best,
          null,
        )
      return latest !== null && latest.refusedSince !== null
    },
    failedSince: (computerId, at) => {
      const latest = [...pairComputers]
        .filter(([, peerComputerId]) => peerComputerId === computerId)
        .map(([pairId]) => standingOf(pairId))
        .reduce<PeerStanding | null>(
          (best, standing) =>
            best === null ||
            Math.max(standing.answeredAt ?? 0, standing.failedAt ?? 0) >
              Math.max(best.answeredAt ?? 0, best.failedAt ?? 0)
              ? standing
              : best,
          null,
        )
      return (
        latest !== null &&
        latest.failedAt !== null &&
        latest.failedAt >= at &&
        (latest.answeredAt ?? Number.NEGATIVE_INFINITY) < latest.failedAt
      )
    },
    failing: (computerId) => {
      const latest = [...pairComputers]
        .filter(([, peerComputerId]) => peerComputerId === computerId)
        .map(([pairId]) => standingOf(pairId))
        .reduce<PeerStanding | null>(
          (best, standing) =>
            best === null ||
            Math.max(standing.answeredAt ?? 0, standing.failedAt ?? 0) >
              Math.max(best.answeredAt ?? 0, best.failedAt ?? 0)
              ? standing
              : best,
          null,
        )
      return (
        latest !== null &&
        (latest.refusedSince !== null || latest.unreachableSince !== null)
      )
    },
  }
}

const checksOnUpdateProbation = (
  request: HttpClientRequest.HttpClientRequest,
) =>
  URL.canParse(request.url, "http://peer.invalid") &&
  answersOnUpdateProbation({
    method: request.method,
    pathname: new URL(request.url, "http://peer.invalid").pathname,
  })

const exchangeRefusal = gatewayUpdateProbation.pipe(
  Effect.map((probation) =>
    probation
      ? Option.some(UPDATE_PROBATION_EXCHANGE_MESSAGE)
      : Option.map(gatewayStoodDown(), (stoodDown) => stoodDown.sentence),
  ),
)

const unlessOnUpdateProbation = <A, E, R>(
  refusal: (message: string) => E,
  dial: Effect.Effect<A, E, R>,
) =>
  exchangeRefusal.pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => dial,
        onSome: (message) => Effect.fail(refusal(message)),
      }),
    ),
  )

const dialUnlessOnUpdateProbation = <A, R>(
  request: HttpClientRequest.HttpClientRequest,
  dial: Effect.Effect<A, HttpClientError.HttpClientError, R>,
) =>
  checksOnUpdateProbation(request)
    ? dial
    : unlessOnUpdateProbation(
        (message) =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              description: message,
            }),
          }),
        dial,
      )

function makePeerDial(): PeerDialApi {
  const dial = makePeerDialIgnoringProbation()
  return {
    ...dial,
    attemptToLead: dial.attempt,
    execute: (http, pair, request, limits) =>
      dialUnlessOnUpdateProbation(
        request,
        dial.execute(http, pair, request, limits),
      ),
    executeFirstContact: (http, pair, request) =>
      dialUnlessOnUpdateProbation(
        request,
        dial.executeFirstContact(http, pair, request),
      ),
    executeAddress: (http, address, request) =>
      dialUnlessOnUpdateProbation(
        request,
        dial.executeAddress(http, address, request),
      ),
    attempt: (pair, use) =>
      unlessOnUpdateProbation(
        (message) =>
          new PeerUnreachable({
            message,
            tried: [],
          }),
        dial.attempt(pair, use),
      ),
  }
}

export const PeerDial = Context.Reference<PeerDialApi>(
  "@outer/distro/PeerDial",
  { defaultValue: makePeerDial },
)
