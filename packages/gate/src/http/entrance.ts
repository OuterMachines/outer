import { createHash, timingSafeEqual } from "node:crypto"
import { isIP } from "node:net"
import { Context, Effect, Option, Result, Schema, type Scope } from "effect"
import { Headers, HttpServerRequest, HttpServerResponse } from "effect/http"

export type GatewayEntranceScheme = "http" | "https"

export type GatewayEntrance =
  | { readonly kind: "main" }
  | {
      readonly kind: "front"
      readonly optionId: string
      readonly scheme: GatewayEntranceScheme
    }

export type GatewayFrontTcpBind = {
  readonly hostname: string
  readonly port: number
}

export type GatewayFrontListener =
  | {
      readonly optionId: string
      readonly bind: GatewayFrontTcpBind
      readonly scheme: GatewayEntranceScheme
      readonly tls?: { readonly cert: string; readonly key: string }
    }
  | {
      readonly optionId: string
      readonly bind: { readonly unix: string }
      readonly scheme: GatewayEntranceScheme
      readonly token: string
    }

export const GATEWAY_FRONT_ENTRANCES_ENV = "OUTER_GATEWAY_FRONT_ENTRANCES"
export const GATEWAY_FRONT_TOKEN_ENV = "OUTER_GATEWAY_FRONT_TOKEN"
const STATIC_FRONT_ENTRANCE_OPTION_ID = "static"
const FRONT_TOKEN_HEADER = "outer-front-token"
const FRONT_CALLER_HEADER = "outer-front-caller"
const FRONT_SCHEME_HEADER = "outer-front-scheme"

const FRONT_HEADER_PREFIX = "outer-front-"
const FORWARDED_HEADER_PREFIX = "x-forwarded-"
const FRONT_DROPPED_HEADERS: ReadonlySet<string> = new Set([
  "x-outer-local-bootstrap-secret",
  "x-outer-shutdown-token",
  "x-outer-shutdown-mode",
  "forwarded",
  "x-real-ip",
])
const MAX_STATIC_FRONT_ENTRANCES = 16

const MAIN_ENTRANCE: GatewayEntrance = { kind: "main" }
const entrances = new WeakMap<object, GatewayEntrance>()

export function requestEntrance(
  request: HttpServerRequest.HttpServerRequest,
): GatewayEntrance {
  return entrances.get(request.source) ?? MAIN_ENTRANCE
}

export function isFrontEntranceRequest(
  request: HttpServerRequest.HttpServerRequest,
): boolean {
  return requestEntrance(request).kind === "front"
}

export function carryRequestEntrance(
  from: HttpServerRequest.HttpServerRequest,
  to: HttpServerRequest.HttpServerRequest,
): HttpServerRequest.HttpServerRequest {
  const entrance = entrances.get(from.source)
  if (entrance !== undefined) entrances.set(to.source, entrance)
  return to
}

export function frontListenerAddress(listener: GatewayFrontListener): string {
  return "unix" in listener.bind
    ? `unix:${listener.bind.unix}`
    : `${listener.scheme}://${listener.bind.hostname.includes(":") ? `[${listener.bind.hostname}]` : listener.bind.hostname}:${listener.bind.port}`
}

type GatewayListenersApi = {
  readonly ports: Effect.Effect<ReadonlyArray<number>>
  readonly hold: (port: number) => Effect.Effect<void, never, Scope.Scope>
}

function makeGatewayListeners(): GatewayListenersApi {
  const held = new Map<number, number>()
  return {
    ports: Effect.sync(() => [...held.keys()]),
    hold: (port) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          held.set(port, (held.get(port) ?? 0) + 1)
        }),
        () =>
          Effect.sync(() => {
            const count = (held.get(port) ?? 1) - 1
            if (count > 0) held.set(port, count)
            else held.delete(port)
          }),
      ),
  }
}

export const GatewayListeners = Context.Reference<GatewayListenersApi>(
  "@outer/gate/GatewayListeners",
  { defaultValue: makeGatewayListeners },
)

function secretDigest(input: string): Buffer {
  return createHash("sha256").update(input).digest()
}

function frontTokenMatches(expected: string, presented: string | undefined) {
  return (
    presented !== undefined &&
    timingSafeEqual(secretDigest(expected), secretDigest(presented.trim()))
  )
}

function droppedAtFront(name: string): boolean {
  return (
    FRONT_DROPPED_HEADERS.has(name) ||
    name.startsWith(FRONT_HEADER_PREFIX) ||
    name.startsWith(FORWARDED_HEADER_PREFIX)
  )
}

function frontHeaders(headers: Headers.Headers): Headers.Headers {
  return Object.keys(headers)
    .filter(droppedAtFront)
    .reduce((kept, name) => Headers.remove(kept, name), headers)
}

function statedCaller(value: string | undefined): Option.Option<string> {
  const caller = value?.trim().replace(/^\[(.*)\]$/u, "$1")
  return caller !== undefined && isIP(caller) !== 0
    ? Option.some(caller)
    : Option.none()
}

function statedScheme(
  value: string | undefined,
  fallback: GatewayEntranceScheme,
): Option.Option<GatewayEntranceScheme> {
  const scheme = value?.trim().toLowerCase()
  if (scheme === undefined || scheme === "") return Option.some(fallback)
  return scheme === "http" || scheme === "https"
    ? Option.some(scheme)
    : Option.none()
}

function frontRefusal(
  tag: "OuterForbiddenError" | "OuterBadRequestError",
  message: string,
) {
  return HttpServerResponse.jsonUnsafe(
    { _tag: tag, name: tag, data: { message } },
    { status: tag === "OuterForbiddenError" ? 403 : 400 },
  )
}

type FrontAdmission =
  | {
      readonly admitted: true
      readonly entrance: GatewayEntrance
      readonly request: HttpServerRequest.HttpServerRequest
    }
  | {
      readonly admitted: false
      readonly response: HttpServerResponse.HttpServerResponse
    }

function admitFrontRequest(
  listener: GatewayFrontListener,
  request: HttpServerRequest.HttpServerRequest,
): FrontAdmission {
  const headers = frontHeaders(request.headers)
  if (!("token" in listener))
    return {
      admitted: true,
      entrance: {
        kind: "front",
        optionId: listener.optionId,
        scheme: listener.tls === undefined ? listener.scheme : "https",
      },
      request: request.modify({ headers }),
    }
  if (!frontTokenMatches(listener.token, request.headers[FRONT_TOKEN_HEADER]))
    return {
      admitted: false,
      response: frontRefusal(
        "OuterForbiddenError",
        "This entrance admits only its forwarder, which did not present its token.",
      ),
    }
  const caller = statedCaller(request.headers[FRONT_CALLER_HEADER])
  const scheme = statedScheme(
    request.headers[FRONT_SCHEME_HEADER],
    listener.scheme,
  )
  if (Option.isNone(caller) || Option.isNone(scheme))
    return {
      admitted: false,
      response: frontRefusal(
        "OuterBadRequestError",
        `The forwarder must state the caller's IP address in ${FRONT_CALLER_HEADER} and, when it states one, a scheme of http or https in ${FRONT_SCHEME_HEADER}.`,
      ),
    }
  return {
    admitted: true,
    entrance: {
      kind: "front",
      optionId: listener.optionId,
      scheme: scheme.value,
    },
    request: request.modify({ headers, remoteAddress: caller }),
  }
}

export function frontEntranceMiddleware(listener: GatewayFrontListener) {
  return <E, R>(
    effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
      const admission = admitFrontRequest(listener, request)
      if (!admission.admitted) return Effect.succeed(admission.response)
      entrances.set(request.source, admission.entrance)
      return Effect.provideService(
        effect,
        HttpServerRequest.HttpServerRequest,
        admission.request,
      )
    })
}

const StaticFrontEntranceSchema = Schema.Struct({
  listen: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  scheme: Schema.Literals(["http", "https"]),
})
const StaticFrontEntrancesSchema = Schema.fromJsonString(
  Schema.Array(StaticFrontEntranceSchema).check(
    Schema.isMaxLength(MAX_STATIC_FRONT_ENTRANCES),
  ),
)
const TCP_LISTEN_PATTERN = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/u

export class GatewayFrontEntranceConfigError extends Schema.TaggedError<GatewayFrontEntranceConfigError>()(
  "GatewayFrontEntranceConfigError",
  {
    variable: Schema.Literals([
      GATEWAY_FRONT_ENTRANCES_ENV,
      GATEWAY_FRONT_TOKEN_ENV,
    ]),
    message: Schema.String,
  },
) {}

function entrancesError(message: string) {
  return Result.fail(
    new GatewayFrontEntranceConfigError({
      variable: GATEWAY_FRONT_ENTRANCES_ENV,
      message,
    }),
  )
}

function staticTcpBind(listen: string): Option.Option<GatewayFrontTcpBind> {
  const match = TCP_LISTEN_PATTERN.exec(listen)
  const host = match?.[1]
  const port = Number(match?.[2])
  if (
    host === undefined ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  )
    return Option.none()
  const hostname = host.startsWith("[") ? host.slice(1, -1) : host
  return host.startsWith("[") && isIP(hostname) !== 6
    ? Option.none()
    : Option.some({ hostname, port })
}

export function decodeStaticFrontEntrances(input: {
  readonly entrances: string | undefined
  readonly token: string | undefined
}): Result.Result<
  ReadonlyArray<GatewayFrontListener>,
  GatewayFrontEntranceConfigError
> {
  const text = input.entrances?.trim() ?? ""
  if (text === "") return Result.succeed([])
  const decoded = Schema.decodeUnknownOption(StaticFrontEntrancesSchema)(text)
  if (Option.isNone(decoded))
    return entrancesError(
      `${GATEWAY_FRONT_ENTRANCES_ENV} must be a JSON list of at most ${MAX_STATIC_FRONT_ENTRANCES} entries, each { "listen": "<host>:<port>" or "unix:<absolute path>", "scheme": "http" or "https" }.`,
    )
  const token = input.token?.trim() ?? ""
  const listeners: Array<GatewayFrontListener> = []
  for (const entry of decoded.value) {
    if (entry.listen.startsWith("unix:")) {
      const path = entry.listen.slice("unix:".length)
      if (!path.startsWith("/"))
        return entrancesError(
          `${GATEWAY_FRONT_ENTRANCES_ENV} names the unix socket ${entry.listen}, which is not an absolute path.`,
        )
      if (token === "")
        return Result.fail(
          new GatewayFrontEntranceConfigError({
            variable: GATEWAY_FRONT_TOKEN_ENV,
            message: `${GATEWAY_FRONT_TOKEN_ENV} must be set when ${GATEWAY_FRONT_ENTRANCES_ENV} names a unix socket, since its forwarder presents that token.`,
          }),
        )
      listeners.push({
        optionId: STATIC_FRONT_ENTRANCE_OPTION_ID,
        bind: { unix: path },
        scheme: entry.scheme,
        token,
      })
      continue
    }
    const bind = staticTcpBind(entry.listen)
    if (Option.isNone(bind))
      return entrancesError(
        `${GATEWAY_FRONT_ENTRANCES_ENV} names ${entry.listen}, which is not <host>:<port> with a port from 1 to 65535.`,
      )
    listeners.push({
      optionId: STATIC_FRONT_ENTRANCE_OPTION_ID,
      bind: bind.value,
      scheme: entry.scheme,
    })
  }
  return Result.succeed(listeners)
}
