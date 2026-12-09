import {
  gatewayIsStopping,
  GATEWAY_STOPPING_MESSAGE,
} from "#outer/runtime/gateway-started"
import {
  PEER_PROTOCOL_HEADER,
  PEER_PROTOCOL_RANGE_HEADER,
} from "@outer/gate/contracts/computer-pairing"
import { PEER_PROTOCOL_ANSWERED_RANGE } from "#outer/fleet/peer-protocol"
import { SERVED_PORT_RESOLVE_PATH } from "@outer/gate/contracts/served-port"
import { managedPhoneDenial } from "@outer/gate/contracts/managed-policy"
import { asReadOnlySqliteWork } from "#outer/database/sqlite-transaction"
import { withPersonReadArrivalDeadline } from "#outer/folders/folder-arrival-deadline"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { urlNamingSpaceBySlug } from "#outer/gateway/http/space-named-url"
import { isTaskInspectionPath } from "@outer/gate/contracts/task-inspection"
import { taskInspectionMethodRefused } from "#outer/gateway/http/routes/task-inspection"
import {
  authorizeAttemptApiRequest,
  recordAttemptApiResponse,
} from "#outer/gateway/http/attempt-api-auth"
import {
  answersOnUpdateProbation,
  gatewayUpdateProbation,
  UPDATE_PROBATION_MESSAGE,
} from "#outer/gateway/update-probation"
import { withAnswerReadiness } from "#outer/gateway/answer-readiness"
import { heldAsOpenGatewayRequest } from "#outer/gateway/http/open-requests"
import {
  isFleetSessionToken,
  resolveFleetSessionHttpAuth,
  fleetSessionHttpRefusalResponse,
} from "#outer/gateway/http/fleet-session-auth"
import {
  isSharedSpaceRoomToken,
  resolveSharedSpaceRoomToken,
} from "#outer/spaces/shared-rooms/room-sessions"
import {
  GatewayRequestAuth,
  type GatewayRuntimePlan,
  getBearerToken,
  UsersAuthService,
} from "@outer/gate"
import { Cause, Clock, Effect, Option, Predicate, Schema } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import * as EffectLogger from "#outer/effect/logger"
import { schemaIssuePaths } from "#outer/effect/schema-issue-paths"
import { requestShellOrigin, requestUrl } from "#outer/gateway/http/fields"
import {
  RateLimiterService,
  type RateLimitPolicy,
  rateLimitClientKeys,
  rateLimitExceededResponse,
} from "#outer/gateway/http/rate-limiter"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import {
  forbidden,
  forbiddenWithoutCors,
  headersFor,
  internalError,
  methodNotAllowed,
  notFound,
  notReady,
  peerCallUnknownResponse,
  refusal,
  requestUndecodable,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  domainRefusal,
  NOT_ON_THIS_COMPUTER_YET,
} from "#outer/gateway/http/domain-refusals"
import { GatewayRequestUndecodable } from "#outer/gateway/http/request-decode"
import type {
  GatewayRouteContext,
  GatewayRouteParams,
} from "#outer/gateway/http/routes/context"
import {
  isLocalTokenRoutePath,
  localTokenOriginError,
} from "#outer/gateway/http/routes/core"
import { appRouteAccessResponse } from "#outer/gateway/http/routes/public-apps"
import {
  type GatewayRateLimitBucket,
  isUnauthenticatedGatewayHttpRoute,
  rateLimitBucketForRequest,
} from "#outer/gateway/http/route-policy"
import { GATEWAY_ROUTER } from "#outer/gateway/http/gateway-route-table"
import type { GatewayHttpServerOptions } from "#outer/gateway/http/types"
import { refusedMemberPeer } from "#outer/gateway/http/routes/fleet-journal-command"
import { withSocketSeq } from "#outer/gateway/http/socket-seq"
import {
  isAcceptedHost,
  isAcceptedOrigin,
} from "#outer/gateway/http/accepted-sources"

const log = EffectLogger.create({ service: "gateway" })

const GatewayFailureCauseSchema = Schema.Struct({
  _tag: Schema.optional(Schema.Unknown),
  name: Schema.optional(Schema.Unknown),
  code: Schema.optional(Schema.Unknown),
  message: Schema.optional(Schema.Unknown),
  cause: Schema.optional(Schema.Unknown),
})

type GatewayFailureDiagnostic = {
  failureType?: string
  failureCode?: string
  failureMessage?: string
  failureSchemaIssues?: ReadonlyArray<string>
  cause1Type?: string
  cause1Code?: string
  cause1Message?: string
  cause1SchemaIssues?: ReadonlyArray<string>
  cause2Type?: string
  cause2Code?: string
  cause2Message?: string
  cause2SchemaIssues?: ReadonlyArray<string>
}

function gatewayFailureDiagnostic(
  cause: Cause.Cause<unknown>,
): GatewayFailureDiagnostic {
  const diagnostic: GatewayFailureDiagnostic = {}
  let current: unknown = Cause.squash(cause)

  for (const prefix of ["failure", "cause1", "cause2"] as const) {
    const decoded = Schema.decodeUnknownOption(GatewayFailureCauseSchema)(
      current,
    )
    if (Option.isNone(decoded)) break
    const record = decoded.value
    const tag = Predicate.isString(record._tag) ? record._tag : undefined
    const name = Predicate.isString(record.name) ? record.name : undefined
    const code = Predicate.isString(record.code) ? record.code : undefined
    const type =
      tag ??
      name ??
      (Predicate.isObject(current) ? current.constructor?.name : undefined)

    if (type) diagnostic[`${prefix}Type`] = type
    if (code) diagnostic[`${prefix}Code`] = code
    if (Schema.isSchemaError(current)) {
      diagnostic[`${prefix}SchemaIssues`] = schemaIssuePaths(current.issue)
    }

    const mayContainDecodedInput =
      type === "ParseError" ||
      tag === "ParseError" ||
      type === "SchemaError" ||
      tag === "SchemaError"
    const message = current instanceof Error ? current.message : record.message
    if (!mayContainDecodedInput && Predicate.isString(message)) {
      diagnostic[`${prefix}Message`] = message.slice(0, 500)
    }
    if (type === "ResolveMessage") {
      diagnostic[`${prefix}Message`] = String(current).slice(0, 500)
    }
    current = record.cause
  }

  return diagnostic
}

const DEFAULT_RATE_LIMIT_POLICIES = {
  "auth-login": { windowMs: 60_000, maxRequests: 10 },
  "auth-management": { windowMs: 60_000, maxRequests: 30 },
  "computer-addresses": { windowMs: 60_000, maxRequests: 30 },
  "local-bootstrap": { windowMs: 60_000, maxRequests: 60 },
  "pair-handover": { windowMs: 60_000, maxRequests: 30 },
  "runtime-lease": { windowMs: 60_000, maxRequests: 60 },
  "token-create-refresh": { windowMs: 60_000, maxRequests: 20 },
  "app-pairing": { windowMs: 60_000, maxRequests: 10 },
  "connectivity-handshake": { windowMs: 60_000, maxRequests: 240 },
  "shared-space-invite": { windowMs: 60_000, maxRequests: 10 },
  "shared-space-session": { windowMs: 60_000, maxRequests: 120 },
  shutdown: { windowMs: 60_000, maxRequests: 10 },
} satisfies Record<GatewayRateLimitBucket, RateLimitPolicy>

function envKeyForBucket(
  bucket: GatewayRateLimitBucket,
  suffix: "MAX_REQUESTS" | "WINDOW_MS",
): string {
  return `OUTER_GATEWAY_RATE_LIMIT_${bucket.replaceAll("-", "_").toUpperCase()}_${suffix}`
}

function positiveIntegerFromEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]?.trim())
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

function rateLimitPolicyForBucket(
  bucket: GatewayRateLimitBucket,
): RateLimitPolicy {
  const policy = DEFAULT_RATE_LIMIT_POLICIES[bucket]
  return {
    windowMs: positiveIntegerFromEnv(
      envKeyForBucket(bucket, "WINDOW_MS"),
      policy.windowMs,
    ),
    maxRequests: positiveIntegerFromEnv(
      envKeyForBucket(bucket, "MAX_REQUESTS"),
      policy.maxRequests,
    ),
  }
}

function requestIdFromHeaders(
  request: HttpServerRequest.HttpServerRequest,
): string {
  return request.headers["x-request-id"]?.trim() || `gw_${crypto.randomUUID()}`
}

function redactedGatewayLogPath(path: string): string {
  const match = path.match(/^\/gateway\/v1\/webhooks\/([^/]+)\/([^/]+)$/)
  if (!match) return path
  return `/gateway/v1/webhooks/${match[1] ?? "[endpoint]"}/[secret]`
}

function shouldLogGatewayRequestAtDebug(input: {
  readonly method: string
  readonly path: string
  readonly statusCode: number
}): boolean {
  if (input.statusCode >= 400) return false
  if (input.method === "OPTIONS") return true
  if (
    input.path.startsWith("/gateway/v1/internal/") &&
    input.path.endsWith("/status")
  ) {
    return true
  }
  if (input.method !== "GET") return false
  if (
    input.path === "/gateway/health" ||
    input.path === "/gateway/ready" ||
    input.path === "/runtime/ready" ||
    input.path === "/gateway/v1/apps/runtime/ready" ||
    input.path === "/gateway/v1/internal/users/me/runtime/ready"
  ) {
    return true
  }
  return false
}

function logGatewayRequest(input: {
  readonly requestId: string
  readonly method: string
  readonly path: string
  readonly statusCode: number
  readonly durationMs: number
}): Effect.Effect<void> {
  const payload = {
    requestId: input.requestId,
    method: input.method,
    path: input.path,
    statusCode: input.statusCode,
    durationMs: input.durationMs,
  }
  if (shouldLogGatewayRequestAtDebug(input)) {
    return log.debug("Gateway request", payload)
  }
  return log.info("Gateway request", payload)
}

function requiresBearerAuth(method: string, pathname: string): boolean {
  return !isUnauthenticatedGatewayHttpRoute({ method, pathname })
}

function appTokenMayAccessPath(pathname: string): boolean {
  return (
    pathname === "/gateway/v1/apps" ||
    pathname.startsWith("/gateway/v1/apps/") ||
    pathname === SERVED_PORT_RESOLVE_PATH
  )
}

function roomTokenMayAccessPath(pathname: string, spaceId: string): boolean {
  const encoded = `/gateway/v1/rooms/${encodeURIComponent(spaceId)}/`
  const raw = `/gateway/v1/rooms/${spaceId}/`
  return pathname.startsWith(encoded) || pathname.startsWith(raw)
}

function isSourceGuardedUnauthenticatedRoute(input: {
  readonly method: string
  readonly pathname: string
}): boolean {
  const method = input.method.toUpperCase()
  return (
    (method === "GET" && input.pathname === "/__outer/web/bootstrap") ||
    (method === "POST" &&
      (input.pathname === "/__outer/web/local-token/refresh" ||
        input.pathname === "/gateway/v1/auth/login" ||
        input.pathname === "/gateway/v1/auth/signup" ||
        input.pathname === "/gateway/v1/auth/setup/admin" ||
        input.pathname === "/gateway/v1/apps/pair" ||
        input.pathname === "/gateway/v1/computers/pair/accept" ||
        input.pathname === "/gateway/v1/computers/pair/join" ||
        input.pathname === "/gateway/v1/computers/pair/join/status" ||
        input.pathname === "/gateway/v1/connectivity/handshake"))
  )
}

function validatePublicSource(input: {
  readonly options: GatewayHttpServerOptions
  readonly request: HttpServerRequest.HttpServerRequest
  readonly url: URL
}): string | null {
  if (
    !isSourceGuardedUnauthenticatedRoute({
      method: input.request.method,
      pathname: input.url.pathname,
    })
  ) {
    return null
  }
  if (!isAcceptedHost(input.options, input.request, input.url)) {
    return "Host is not allowed for this unauthenticated gateway route"
  }
  if (isLocalTokenRoutePath(input.url.pathname)) {
    return localTokenOriginError(input.request)
  }
  const origin = input.request.headers.origin?.trim()
  if (
    origin &&
    origin !== requestShellOrigin(input.request) &&
    !isAcceptedOrigin(input.options, origin)
  ) {
    return "Origin is not allowed for this unauthenticated gateway route"
  }
  return null
}

function failureAnswer(
  options: GatewayHttpServerOptions,
  request: HttpServerRequest.HttpServerRequest,
  requestId: string,
) {
  return (cause: Cause.Cause<unknown>) => {
    const url = requestUrl(request)
    const {
      failureSchemaIssues,
      cause1SchemaIssues,
      cause2SchemaIssues,
      ...diagnostic
    } = gatewayFailureDiagnostic(cause)
    const failure = Cause.squash(cause)
    const undecodable =
      failure instanceof GatewayRequestUndecodable
        ? failure.issues
        : failure instanceof URIError ||
            (failure instanceof Error && failure.cause instanceof URIError)
          ? ['["path"]']
          : undefined
    const refused =
      undecodable === undefined ? domainRefusal(failure) : undefined
    const answered =
      refused !== undefined &&
      (refused.status < 500 || refused.code === NOT_ON_THIS_COMPUTER_YET)
    return (answered ? log.info : log.error)(
      answered ? "Gateway request refused" : "Gateway request failed",
      {
        requestId,
        method: request.method,
        path: redactedGatewayLogPath(url.pathname),
        ...diagnostic,
        failureSchemaIssues: (failureSchemaIssues ?? undecodable)?.join(","),
        cause1SchemaIssues: cause1SchemaIssues?.join(","),
        cause2SchemaIssues: cause2SchemaIssues?.join(","),
      },
    ).pipe(
      Effect.as(
        undecodable !== undefined
          ? requestUndecodable(request, options, undecodable)
          : refused !== undefined
            ? refusal(request, options, refused)
            : internalError(request, options, requestId),
      ),
    )
  }
}

function decodedRouteParams(params: GatewayRouteParams) {
  return Effect.try({
    try: () =>
      Object.fromEntries(
        Object.entries(params).map(([name, value]) => [
          name,
          decodeURIComponent(value),
        ]),
      ),
    catch: (cause) =>
      cause instanceof URIError ? cause : new URIError(String(cause)),
  })
}

function routeRequest(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const matched = GATEWAY_ROUTER.match(
      context.request.method,
      context.pathname,
    )
    if (matched === undefined) return undefined
    if (
      matched.target.kind === "operation" &&
      matched.target.operation.consequenceClass !== "read" &&
      context.auth !== null &&
      PERSON_PRINCIPALS.has(context.auth.authPrincipal) &&
      (yield* gatewayIsStopping)
    )
      return notReady(context.request, context.options, {
        message: GATEWAY_STOPPING_MESSAGE,
        details: { reason: "gateway_stopping" },
      })
    const params = yield* decodedRouteParams(matched.params)
    const answered = withSocketSeq(
      context,
      matched.handler({ ...context, params }),
    ).pipe(
      Effect.provideService(
        GatewayRequestAuth,
        GatewayRequestAuth.of({ auth: context.auth }),
      ),
    )
    const personRead =
      context.request.method === "GET" &&
      matched.target.kind === "operation" &&
      matched.target.operation.consequenceClass === "read" &&
      context.auth !== null &&
      PERSON_PRINCIPALS.has(context.auth.authPrincipal)
    return yield* personRead
      ? withPersonReadArrivalDeadline(answered)
      : answered
  })
}

const PERSON_PRINCIPALS: ReadonlySet<string> = new Set([
  "user_access_token",
  "app_token",
  "admin_env",
])

function peerCallUnknown(context: GatewayRouteContext, url: URL) {
  return peerCallUnknownResponse(
    context.request,
    context.options,
    `${context.request.method} ${url.pathname}`,
  )
}

function peerCallUnknownAfterProtocol(context: GatewayRouteContext, url: URL) {
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A call")
    return checked.refused ?? peerCallUnknown(context, url)
  })
}

function unrouted(context: GatewayRouteContext, url: URL) {
  return context.auth?.authPrincipal === "computer_token" &&
    GATEWAY_ROUTER.allowedMethods(context.pathname).length === 0
    ? peerCallUnknownAfterProtocol(context, url)
    : Effect.succeed(unroutedResponse(context, url))
}

function unroutedResponse(context: GatewayRouteContext, url: URL) {
  const allowed = GATEWAY_ROUTER.allowedMethods(context.pathname)
  if (
    allowed.length > 0 &&
    !allowed.includes(context.request.method.toUpperCase())
  )
    return methodNotAllowed(context.request, context.options, allowed)
  return notFound(
    context.request,
    context.options,
    `No gateway route is registered for ${context.request.method} ${url.pathname}.`,
  )
}

function routeTaskInspection(context: GatewayRouteContext) {
  if (context.request.method !== "GET")
    return Effect.succeed(taskInspectionMethodRefused(context))
  return routeRequest(context).pipe(
    Effect.flatMap((response) =>
      response === undefined
        ? unrouted(context, context.url)
        : Effect.succeed(response),
    ),
  )
}

function declaredRead(request: HttpServerRequest.HttpServerRequest) {
  if (request.method !== "GET") return false
  const matched = GATEWAY_ROUTER.match(
    request.method,
    requestUrl(request).pathname,
  )
  return (
    matched?.target.kind === "operation" &&
    matched.target.operation.consequenceClass === "read"
  )
}

export function handleGatewayHttpRequest(
  options: GatewayHttpServerOptions,
  request: HttpServerRequest.HttpServerRequest,
  plan: GatewayRuntimePlan,
) {
  const answered = answerGatewayHttpRequest(options, request, plan)
  return declaredRead(request) ? asReadOnlySqliteWork(answered) : answered
}

function answerGatewayHttpRequest(
  options: GatewayHttpServerOptions,
  request: HttpServerRequest.HttpServerRequest,
  plan: GatewayRuntimePlan,
) {
  const startedAt = Date.now()
  const requestId = requestIdFromHeaders(request)
  const inspectionUrl = requestUrl(request)
  if (isTaskInspectionPath(inspectionUrl.pathname))
    return gatewayUpdateProbation.pipe(
      Effect.flatMap((probation) =>
        probation
          ? Effect.succeed(
              notReady(request, options, {
                message: UPDATE_PROBATION_MESSAGE,
                details: { reason: "update_probation" },
              }),
            )
          : routeTaskInspection({
              options,
              request,
              plan,
              url: inspectionUrl,
              pathname: inspectionUrl.pathname,
              auth: null,
            }),
      ),
      Effect.catchCause(failureAnswer(options, request, requestId)),
      Effect.map((response) =>
        HttpServerResponse.setHeader(response, "x-request-id", requestId),
      ),
      Effect.flatMap(withAnswerReadiness),
    )
  return Effect.gen(function* () {
    const url = inspectionUrl
    if (request.method === "OPTIONS") {
      return HttpServerResponse.empty({
        status: 204,
        headers: isLocalTokenRoutePath(url.pathname)
          ? {}
          : headersFor(request, options),
      })
    }

    const publicSourceError = validatePublicSource({ options, request, url })
    if (publicSourceError) {
      return isLocalTokenRoutePath(url.pathname)
        ? forbiddenWithoutCors(publicSourceError)
        : forbidden(request, options, publicSourceError)
    }

    const auth = yield* UsersAuthService
    const bearerToken = getBearerToken(request.headers.authorization)
    const fleetAuth =
      bearerToken && isFleetSessionToken(bearerToken)
        ? yield* resolveFleetSessionHttpAuth({
            token: bearerToken,
            pathname: url.pathname,
            now: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
        : null
    const resolvedAuth =
      fleetAuth !== null
        ? fleetAuth.kind === "authorized"
          ? fleetAuth.auth
          : null
        : bearerToken && isSharedSpaceRoomToken(bearerToken)
          ? yield* resolveSharedSpaceRoomToken(bearerToken)
          : bearerToken
            ? yield* auth.resolveBearerToken(bearerToken)
            : null
    const rateLimitBucket = rateLimitBucketForRequest(
      request.method,
      url.pathname,
    )
    if (rateLimitBucket) {
      const rateLimiter = yield* RateLimiterService
      const policy = rateLimitPolicyForBucket(rateLimitBucket)
      for (const clientKey of rateLimitClientKeys({
        request,
        auth: resolvedAuth,
      })) {
        const decision = yield* rateLimiter.check({
          bucket: rateLimitBucket,
          clientKey,
          policy,
        })
        if (!decision.allowed) {
          return rateLimitExceededResponse({
            request,
            options,
            decision,
          })
        }
      }
    }
    if (
      (yield* gatewayUpdateProbation) &&
      !answersOnUpdateProbation({
        method: request.method,
        pathname: url.pathname,
      })
    )
      return notReady(request, options, {
        message: UPDATE_PROBATION_MESSAGE,
        details: { reason: "update_probation" },
      })
    if (requiresBearerAuth(request.method, url.pathname) && !resolvedAuth) {
      if (fleetAuth?.kind === "refused")
        return fleetSessionHttpRefusalResponse(request, options, fleetAuth)
      const refusedMember = yield* refusedMemberPeer({
        request,
        options,
        pathname: url.pathname,
      })
      if (Option.isSome(refusedMember)) return refusedMember.value
      return unauthorized(
        request,
        options,
        bearerToken ? "Invalid bearer token" : "Missing bearer token",
      )
    }
    const routedUrl = yield* urlNamingSpaceBySlug({
      url,
      personId: resolvedAuth?.personId,
    })
    const context: GatewayRouteContext = {
      options,
      request,
      url: routedUrl,
      pathname: routedUrl.pathname,
      auth: resolvedAuth,
      plan,
    }
    if (
      resolvedAuth?.authPrincipal === "app_token" &&
      !resolvedAuth.apiGrant &&
      !appTokenMayAccessPath(url.pathname)
    ) {
      return forbidden(
        request,
        options,
        "App bearer tokens may access only the public paired-app namespace",
      )
    }
    if (
      resolvedAuth?.authPrincipal === "room_token" &&
      (resolvedAuth.roomSession === undefined ||
        !roomTokenMayAccessPath(url.pathname, resolvedAuth.roomSession.spaceId))
    ) {
      return forbidden(
        request,
        options,
        "Shared Space room tokens may access only that shared Space.",
      )
    }

    const apiAdmission = yield* authorizeAttemptApiRequest(context).pipe(
      Effect.result,
    )
    if (apiAdmission._tag === "Failure")
      return forbidden(
        request,
        options,
        "The committed Attempt API grant refused this operation",
      )
    const apiInvocation = apiAdmission.success
    const requestAuth =
      resolvedAuth && apiInvocation
        ? { ...resolvedAuth, apiInvocation }
        : resolvedAuth
    const authorizedContext = { ...context, auth: requestAuth }
    if (requestAuth?.authPrincipal === "app_token") {
      const managed = yield* Effect.serviceOption(ManagedPolicy)
      if (Option.isSome(managed)) {
        const { policy } = yield* managed.value.forGateway
        const denied = policy === null ? undefined : managedPhoneDenial(policy)
        if (denied !== undefined)
          return forbidden(context.request, context.options, denied)
      }
    }
    const response =
      appRouteAccessResponse(authorizedContext) ??
      (yield* routeRequest(authorizedContext))
    if (response === undefined) return yield* unrouted(authorizedContext, url)
    if (apiInvocation)
      yield* recordAttemptApiResponse({ context: apiInvocation, response })
    return response
  }).pipe(
    Effect.catchCause(failureAnswer(options, request, requestId)),
    Effect.tap((response) => {
      const url = requestUrl(request)
      return logGatewayRequest({
        requestId,
        method: request.method,
        path: redactedGatewayLogPath(url.pathname),
        statusCode: response.status,
        durationMs: Date.now() - startedAt,
      })
    }),
    Effect.map((response) => {
      const responseWithRequestId = HttpServerResponse.setHeader(
        response,
        "x-request-id",
        requestId,
      )
      return request.headers[PEER_PROTOCOL_HEADER] === undefined
        ? responseWithRequestId
        : HttpServerResponse.setHeader(
            responseWithRequestId,
            PEER_PROTOCOL_RANGE_HEADER,
            PEER_PROTOCOL_ANSWERED_RANGE,
          )
    }),
    Effect.flatMap(withAnswerReadiness),
    Effect.onInterrupt(() =>
      log.info("Gateway request ended before its answer", {
        requestId,
        method: request.method,
        path: redactedGatewayLogPath(requestUrl(request).pathname),
        durationMs: Date.now() - startedAt,
      }),
    ),
    heldAsOpenGatewayRequest({
      requestId,
      method: request.method,
      path: redactedGatewayLogPath(requestUrl(request).pathname),
      startedAt,
    }),
    Effect.withSpan("gateway.http.request", {
      attributes: {
        "request.id": requestId,
        "http.method": request.method,
        "http.received_at": startedAt,
        "http.path": redactedGatewayLogPath(requestUrl(request).pathname),
      },
    }),
  )
}
