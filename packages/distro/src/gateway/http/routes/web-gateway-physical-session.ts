import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  WebGatewayPhysicalSessionIdSchema,
  WEB_GATEWAY_PHYSICAL_SESSION_KEEP_ALIVE_QUERY,
  WEB_GATEWAY_PHYSICAL_SESSION_ROUTE_PREFIX,
} from "@outer/gate/contracts/web-gateway-physical-session"
import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import { AuthLoginInputSchema } from "@outer/gate/contracts/users-auth"
import { PairingSignInInputSchema } from "@outer/gate/contracts/device-pairing"
import { Clock, Duration, Effect, Schedule, Stream } from "effect"
import { HttpServerResponse } from "effect/http"
import {
  GatewayPhysicalSessionSelectionError,
  resolveGatewayPhysicalSessionSelection,
} from "#outer/gateway/http/gateway-physical-session-selection"
import {
  WebGatewayPhysicalSessionError,
  WebGatewayPhysicalSessionService,
} from "#outer/gateway/http/web-gateway-physical-session-service"
import { readJsonBody } from "#outer/gateway/http/responses"
import {
  PasswordOnOtherComputers,
  passwordOnOtherComputers,
} from "#outer/fleet/password-on-other-computers"
import { PairingCodeRefused } from "#outer/pairing/device-pairings"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
  GatewayRouteHandler,
  GatewayRouteServices,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { routeParameter } from "#outer/gateway/http/routes/context"
import { requestShellOrigin, requestUrl } from "#outer/gateway/http/fields"
import { isAcceptedOrigin } from "#outer/gateway/http/accepted-sources"
import { isLoopbackHostname } from "#outer/computers/network-address"
import type { WebGatewayPhysicalSessionSelectedGateway } from "@outer/gate/contracts/web-gateway-physical-session"

const sseEncoder = new TextEncoder()
const keepAliveComment = sseEncoder.encode(": keep-alive\n\n")
const keepAlivePollInterval = Duration.millis(250)
const keepAliveAfterFrameMillis = 5_000
const keepAliveIdleMillis = 15_000
export const WEB_GATEWAY_PHYSICAL_SESSION_REMEMBER_COOKIE = "outer_web_sign_in"
const rememberCookieMaxAge = Duration.days(30)

function rememberCookieOptions(request: GatewayRouteContext["request"]) {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    path: WEB_GATEWAY_PHYSICAL_SESSION_ROUTE_PREFIX,
    secure: requestUrl(request).protocol === "https:",
  }
}

function sessionOriginAllowed(context: GatewayRouteContext) {
  const origin = context.request.headers.origin?.trim()
  if (!origin) return true
  if (origin === requestShellOrigin(context.request)) return true
  return isAcceptedOrigin(context.options, origin)
}

function reachedGateway(
  request: GatewayRouteContext["request"],
  selected: WebGatewayPhysicalSessionSelectedGateway,
): WebGatewayPhysicalSessionSelectedGateway {
  const origin = requestShellOrigin(request)
  return request.headers.origin?.trim() === origin &&
    !isLoopbackHostname(new URL(origin).hostname)
    ? {
        ...selected,
        registration: { ...selected.registration, url: origin },
      }
    : selected
}

function rememberedToken(request: GatewayRouteContext["request"]) {
  const value =
    request.cookies[WEB_GATEWAY_PHYSICAL_SESSION_REMEMBER_COOKIE]?.trim()
  return value ? value : null
}

function privateJson(body: GatewayJsonValue, status = 200) {
  return HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { "cache-control": "no-store" },
  })
}

function errorResponse(error: WebGatewayPhysicalSessionError) {
  return privateJson(
    {
      _tag: "WebGatewayPhysicalSessionError",
      data: { code: error.code, message: error.message },
    },
    error.code === "session_not_found"
      ? 404
      : error.code === "session_released"
        ? 410
        : 409,
  )
}

function exactSessionId(input: GatewayRouteInput) {
  return decodeRequest(WebGatewayPhysicalSessionIdSchema)(
    routeParameter(input, "sessionId"),
  )
}

const webGatewayPhysicalSessionSelection =
  resolveGatewayPhysicalSessionSelection

const resolveSelectedGateway = webGatewayPhysicalSessionSelection.pipe(
  Effect.mapError((error) =>
    error instanceof GatewayPhysicalSessionSelectionError
      ? new WebGatewayPhysicalSessionError({
          code:
            error.code === "gateway_pointer_unavailable"
              ? "session_not_found"
              : "authentication_failed",
          message: error.message,
        })
      : error,
  ),
)

function withKeepAlive(frames: Stream.Stream<Uint8Array>) {
  return Stream.suspend(() => {
    let lastFrameAt = 0
    let lastWriteAt = 0
    const tracked = frames.pipe(
      Stream.tap(() =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          lastFrameAt = now
          lastWriteAt = now
        }),
      ),
    )
    const keepAlives = Stream.fromSchedule(
      Schedule.spaced(keepAlivePollInterval),
    ).pipe(
      Stream.mapEffect(() => Clock.currentTimeMillis),
      Stream.filter(
        (now) =>
          now - lastFrameAt <= keepAliveAfterFrameMillis ||
          now - lastWriteAt >= keepAliveIdleMillis,
      ),
      Stream.map((now) => {
        lastWriteAt = now
        return keepAliveComment
      }),
    )
    return Stream.merge(tracked, keepAlives, { haltStrategy: "left" })
  })
}

function eventStreamResponse(
  stream: Stream.Stream<{
    readonly kind: string
  }>,
  keepAlive: boolean,
) {
  const frames = stream.pipe(
    Stream.map((frame) =>
      sseEncoder.encode(
        `event: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`,
      ),
    ),
  )
  return HttpServerResponse.stream(keepAlive ? withKeepAlive(frames) : frames, {
    status: 200,
    headers: {
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
    contentType: "text/event-stream; charset=utf-8",
  })
}

function webSessionRoute<E, R extends GatewayRouteServices>(
  operation: (
    input: GatewayRouteInput,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): GatewayRouteHandler {
  return (input) => {
    if (!sessionOriginAllowed(input))
      return Effect.succeed(
        privateJson(
          { error: "Origin is not allowed for the web session" },
          403,
        ),
      )
    return operation(input).pipe(
      Effect.catch((error) =>
        error instanceof WebGatewayPhysicalSessionError
          ? Effect.succeed(errorResponse(error))
          : error instanceof PairingCodeRefused
            ? Effect.succeed(
                privateJson(
                  {
                    _tag: "PairingCodeRefused",
                    data: { code: error.code, message: error.message },
                  },
                  error.code === "pairing_code_invalid" ? 403 : 409,
                ),
              )
            : Effect.fail(error),
      ),
    )
  }
}

function rememberSignIn(
  request: GatewayRouteContext["request"],
  token: string,
) {
  return HttpServerResponse.setCookie(
    privateJson({ ok: true }),
    WEB_GATEWAY_PHYSICAL_SESSION_REMEMBER_COOKIE,
    token,
    {
      ...rememberCookieOptions(request),
      maxAge: rememberCookieMaxAge,
    },
  ).pipe(Effect.orDie)
}

export const webGatewayPhysicalSessionNonApiRoutes = {
  "web.clientLive.sessions.open": webSessionRoute(({ request }) =>
    Effect.gen(function* () {
      const service = yield* WebGatewayPhysicalSessionService
      const opened = yield* service.open(
        reachedGateway(request, yield* resolveSelectedGateway),
        rememberedToken(request),
      )
      return privateJson({ ok: true, data: opened }, 201)
    }),
  ),
  "web.clientLive.sessions.events": webSessionRoute((input) =>
    Effect.gen(function* () {
      const service = yield* WebGatewayPhysicalSessionService
      const sessionId = yield* exactSessionId(input)
      return eventStreamResponse(
        yield* service.observe(sessionId),
        requestUrl(input.request).searchParams.has(
          WEB_GATEWAY_PHYSICAL_SESSION_KEEP_ALIVE_QUERY,
        ),
      )
    }),
  ),
  "web.clientLive.sessions.login": webSessionRoute((input) =>
    Effect.gen(function* () {
      const service = yield* WebGatewayPhysicalSessionService
      const sessionId = yield* exactSessionId(input)
      const body = yield* decodeRequest(AuthLoginInputSchema)(
        yield* readJsonBody(input.request),
      )
      const token = yield* service
        .login(sessionId, body)
        .pipe(
          Effect.provideServiceEffect(
            PasswordOnOtherComputers,
            passwordOnOtherComputers,
          ),
        )
      return yield* rememberSignIn(input.request, token)
    }),
  ),
  "web.clientLive.sessions.pair": webSessionRoute((input) =>
    Effect.gen(function* () {
      const service = yield* WebGatewayPhysicalSessionService
      const sessionId = yield* exactSessionId(input)
      const body = yield* decodeRequest(PairingSignInInputSchema, {
        onExcessProperty: "error",
      })(yield* readJsonBody(input.request))
      const token = yield* service.pairSignIn(sessionId, body)
      return yield* rememberSignIn(input.request, token)
    }),
  ),
  "web.clientLive.sessions.logout": webSessionRoute((input) =>
    Effect.gen(function* () {
      const service = yield* WebGatewayPhysicalSessionService
      const sessionId = yield* exactSessionId(input)
      yield* service.logout(sessionId)
      return yield* HttpServerResponse.expireCookie(
        privateJson({ ok: true }),
        WEB_GATEWAY_PHYSICAL_SESSION_REMEMBER_COOKIE,
        rememberCookieOptions(input.request),
      ).pipe(Effect.orDie)
    }),
  ),
  "web.clientLive.sessions.release": webSessionRoute((input) =>
    Effect.gen(function* () {
      const service = yield* WebGatewayPhysicalSessionService
      const sessionId = yield* exactSessionId(input)
      yield* service.release(sessionId)
      return privateJson({ ok: true })
    }),
  ),
} satisfies GatewayNonApiHandlers
