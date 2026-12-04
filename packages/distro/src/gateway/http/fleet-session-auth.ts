import type { GatewayAuthContext } from "@outer/gate"
import { Effect, Option } from "effect"
import {
  FleetSessionVerificationService,
  type FleetSessionAuthorizationResult,
  type FleetSessionRefusal,
} from "#outer/fleet/session-verification-service"
import { visibleSpaceRefs } from "#outer/spaces/visible-spaces"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import type { HttpServerRequest } from "effect/http"
import { jsonResponse } from "#outer/gateway/http/responses"
import type {
  GatewayAppConnectionRecord,
  GatewayHttpServerOptions,
} from "#outer/gateway/http/types"

export function isFleetSessionToken(token: string): boolean {
  return (
    token.startsWith("fleet_session_") || token.startsWith("managed_session_")
  )
}

export function fleetSessionAuthContext(
  result: Extract<
    FleetSessionAuthorizationResult,
    { readonly kind: "authorized" }
  >,
) {
  return Effect.gen(function* () {
    const context = spaceOperationContextForPerson(result.personId)
    if (
      result.signedSession.payload.principalKind === "fleet_device" &&
      context.actingPrincipal.contextIdentityId !==
        result.signedSession.payload.context.contextIdentityId
    )
      return yield* Effect.fail(
        new Error(
          "Fleet session Context binding changed before app projection",
        ),
      )
    const visible = yield* visibleSpaceRefs(context)
    const approvedIds = new Set(
      result.everySpace
        ? visible.map((space) => space.id)
        : result.approvedSpaces.map((space) => space.spaceId),
    )
    const approved = visible.filter((space) => approvedIds.has(space.id))
    const payload = result.signedSession.payload
    return {
      ...(payload.principalKind === "managed_workload" &&
      payload.credential.payload.apiGrant
        ? { apiGrant: payload.credential.payload.apiGrant }
        : {}),
      personId: result.personId,
      tokenId: payload.sessionId,
      authPrincipal: "app_token",
      tokenPrefix:
        result.principalKind === "fleet_device"
          ? "fleet_session"
          : "managed_session",
      expiresAt: payload.expiresAt,
      appConnectionId: result.appConnectionId,
      appConnectionName: result.appId,
      appScopes: result.scopes,
      appPairedDevice: result.principalKind === "fleet_device",
      appEverySpace: result.everySpace,
      appSpaceIds: [...approvedIds],
      appSpaceSlugs: approved.map((space) => space.slug),
      appSpacesToMake: [],
      fleetSession: {
        principalKind: result.principalKind,
        sessionId: payload.sessionId,
        appId: result.appId,
        issuerComputerId: payload.issuerComputer.computerId,
        tokenDigest: payload.tokenDigest,
        approvedSpaceIds: [...approvedIds],
        issuedAt: payload.issuedAt,
        expiresAt: payload.expiresAt,
      },
    } satisfies GatewayAuthContext
  })
}

const unavailableSessionAuth = (): FleetSessionRefusal => ({
  kind: "refused",
  error: { code: "runtime_unavailable", retryable: true },
})

export function fleetSessionHttpRefusalResponse(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  refusal: FleetSessionRefusal,
) {
  return jsonResponse(
    request,
    options,
    {
      ok: false,
      error: {
        ...refusal.error,
        message: `Fleet session authentication refused: ${refusal.error.code}`,
      },
    },
    401,
  )
}

export function resolveFleetSessionHttpAuth(input: {
  readonly token: string
  readonly pathname: string
  readonly now: string
}) {
  return Effect.gen(function* () {
    const service = yield* Effect.serviceOption(FleetSessionVerificationService)
    if (Option.isNone(service)) return unavailableSessionAuth()
    const socketTicketRoute =
      input.pathname === "/gateway/v1/apps/runtime/lease"
    const result = yield* service.value.authorizeSession({
      token: input.token,
      transportClass: socketTicketRoute ? "socket" : "http",
      requiredScope: null,
      targetSpace: null,
      now: input.now,
    })
    return result.kind === "authorized"
      ? {
          kind: "authorized" as const,
          auth: yield* fleetSessionAuthContext(result),
        }
      : result
  }).pipe(Effect.catch(() => Effect.succeed(unavailableSessionAuth())))
}

export function fleetSessionAppConnection(
  auth: GatewayAuthContext,
): GatewayAppConnectionRecord | null {
  const session = auth.fleetSession
  if (!session || !auth.appConnectionId) return null
  return {
    id: auth.appConnectionId,
    personId: auth.personId,
    tenantId: null,
    appId: session.appId,
    name: auth.appConnectionName ?? session.appId,
    appVersion: null,
    deviceName: null,
    scopes: auth.appScopes ?? [],
    spaceIds: auth.appSpaceIds ?? [],
    spacesToMake: [],
    reach: {
      spaceIds: auth.appSpaceIds ?? [],
      spaceSlugs: auth.appSpaceSlugs ?? [],
    },
    status: "active",
    createdAt: session.issuedAt,
    updatedAt: session.issuedAt,
    revokedAt: null,
    lastUsedAt: null,
    token: "",
    pairedDevice: session.principalKind === "fleet_device",
    fleetSession: session,
  }
}
