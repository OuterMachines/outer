import {
  getBearerToken,
  type GatewayAuthContext,
  UsersAuthService,
} from "@outer/gate"
import { Effect, Option } from "effect"
import type { HttpServerRequest } from "effect/http"
import {
  FLEET_RUNTIME_SOCKET_TICKET_PREFIX,
  FleetSessionVerificationService,
} from "#outer/fleet/session-verification-service"
import { consumeFleetRuntimeSocketTicket } from "#outer/gateway/http/fleet-runtime-session"
import {
  fleetSessionAppConnection,
  fleetSessionAuthContext,
} from "#outer/gateway/http/fleet-session-auth"
import { runtimeNetworkLeaseBinding } from "#outer/gateway/http/lease"
import type { GatewayAppConnectionRecord } from "#outer/gateway/http/types"
import { nowIso } from "#outer/shared/time"
import { OuterUsersRepository } from "#outer/users/repository"

const SOCKET_BEARER_SUBPROTOCOL_PREFIX = "outer.bearer.v1."
const SOCKET_APP_TICKET_SUBPROTOCOL_PREFIX = "outer.app-ticket.v1."
const APP_SOCKET_TICKET_PREFIX = "fleet_socket_ticket_"

export type ExtractedSocketBearer = {
  readonly token: string
  readonly acceptedSubprotocol?: string
}

function subprotocols(header: string | undefined): ReadonlyArray<string> {
  return (header ?? "")
    .split(",")
    .map((protocol) => protocol.trim())
    .filter(Boolean)
}

function extractSocketSubprotocolToken(
  request: HttpServerRequest.HttpServerRequest,
  prefix: string,
): ExtractedSocketBearer {
  const acceptedSubprotocol = subprotocols(
    request.headers["sec-websocket-protocol"],
  ).find((protocol) => protocol.startsWith(prefix))
  if (!acceptedSubprotocol) return { token: "" }

  const token = acceptedSubprotocol.slice(prefix.length).trim()
  return token ? { token, acceptedSubprotocol } : { token: "" }
}

function extractSocketBearer(
  request: HttpServerRequest.HttpServerRequest,
): ExtractedSocketBearer {
  const bearerToken = getBearerToken(request.headers.authorization)?.trim()
  if (bearerToken) return { token: bearerToken }

  return extractSocketSubprotocolToken(
    request,
    SOCKET_BEARER_SUBPROTOCOL_PREFIX,
  )
}

type SocketUpgradeResponse = {
  readonly status: 101
  readonly headers?: { readonly "sec-websocket-protocol": string }
}

export function socketUpgradeResponse(input: {
  readonly acceptedSubprotocol?: string
}): SocketUpgradeResponse {
  return {
    status: 101,
    ...(input.acceptedSubprotocol
      ? {
          headers: {
            "sec-websocket-protocol": input.acceptedSubprotocol,
          },
        }
      : {}),
  }
}

export type RuntimeSocketAuthBinding = {
  readonly auth: GatewayAuthContext
  readonly runtimeInstanceId: string | null
  readonly transportMode: "direct" | "network"
}

export type SocketCredential =
  | {
      readonly kind: "runtime"
      readonly presented: ExtractedSocketBearer
      readonly binding: RuntimeSocketAuthBinding
      readonly clientKind: string | null
    }
  | {
      readonly kind: "app"
      readonly presented: ExtractedSocketBearer
      readonly appConnection: GatewayAppConnectionRecord
    }

function socketClientKind(value: string | null): string | null {
  const normalized = value?.trim().toLowerCase() ?? ""
  return /^[a-z0-9][a-z0-9._:-]{0,63}$/.test(normalized) ? normalized : null
}

function presentedCredential(request: HttpServerRequest.HttpServerRequest) {
  const appTicket = extractSocketSubprotocolToken(
    request,
    SOCKET_APP_TICKET_SUBPROTOCOL_PREFIX,
  )
  if (appTicket.token) {
    try {
      return { ...appTicket, token: decodeURIComponent(appTicket.token) }
    } catch {
      return { ...appTicket, token: "" }
    }
  }
  return extractSocketBearer(request)
}

function resolveAppTicket(presented: ExtractedSocketBearer) {
  return Effect.gen(function* () {
    const fleetSessions = yield* Effect.serviceOption(
      FleetSessionVerificationService,
    )
    if (Option.isNone(fleetSessions)) return null
    const authorization = yield* fleetSessions.value
      .consumeSocketTicket({
        ticket: presented.token,
        requiredScope: null,
        targetSpace: null,
        now: nowIso(),
      })
      .pipe(Effect.option)
    if (
      Option.isNone(authorization) ||
      authorization.value.kind !== "authorized"
    )
      return null
    const fleetAuth = yield* fleetSessionAuthContext(authorization.value).pipe(
      Effect.option,
    )
    const appConnection = Option.isSome(fleetAuth)
      ? fleetSessionAppConnection(fleetAuth.value)
      : null
    if (appConnection === null) return null
    const login = yield* (yield* OuterUsersRepository).loginOfPerson(
      appConnection.personId,
    )
    if (login?.status !== "active") return null
    return { kind: "app" as const, presented, appConnection }
  })
}

function resolveRuntimeCredential(presented: ExtractedSocketBearer, url: URL) {
  return Effect.gen(function* () {
    const clientKind = socketClientKind(url.searchParams.get("client"))
    const networkLeaseId = url.searchParams.get("lease")
    const isFleetRuntimeTicket = presented.token.startsWith(
      FLEET_RUNTIME_SOCKET_TICKET_PREFIX,
    )
    if (isFleetRuntimeTicket && (clientKind === "runtime" || networkLeaseId))
      return null
    const fleetBinding = isFleetRuntimeTicket
      ? yield* consumeFleetRuntimeSocketTicket(presented.token)
      : null
    const resolvedAuth =
      fleetBinding?.auth ??
      (presented.token &&
      !isFleetRuntimeTicket &&
      !presented.token.startsWith("fleet_session_") &&
      !presented.token.startsWith("managed_session_") &&
      !presented.token.startsWith(APP_SOCKET_TICKET_PREFIX)
        ? yield* (yield* UsersAuthService).resolveBearerToken(presented.token)
        : null)
    const networkLease = runtimeNetworkLeaseBinding(networkLeaseId)
    if (
      networkLeaseId &&
      (clientKind === "runtime" ||
        networkLease?.clientKind === "runtime" ||
        (networkLease !== null &&
          clientKind !== null &&
          clientKind !== networkLease.clientKind))
    )
      return null
    if (
      !networkLeaseId &&
      clientKind === "runtime" &&
      resolvedAuth?.authPrincipal === "runtime"
    ) {
      const tokenRecord =
        resolvedAuth.tokenId === null
          ? null
          : yield* (yield* OuterUsersRepository).getRuntimeAuthToken(
              resolvedAuth.tokenId,
            )
      if (
        tokenRecord === null ||
        tokenRecord.leasedByTokenId !== null ||
        tokenRecord.name === "Web Runtime Lease"
      )
        return null
    }
    const binding: RuntimeSocketAuthBinding | null =
      fleetBinding ??
      (networkLeaseId
        ? networkLease &&
          resolvedAuth?.authPrincipal === "computer_token" &&
          resolvedAuth.personId === networkLease.authPersonId
          ? {
              auth: resolvedAuth,
              runtimeInstanceId: networkLease.runtimeInstanceId,
              transportMode: "network",
            }
          : null
        : resolvedAuth?.authPrincipal === "runtime"
          ? {
              auth: resolvedAuth,
              runtimeInstanceId: resolvedAuth.runtimeInstanceId ?? null,
              transportMode: "direct",
            }
          : null)
    return binding === null
      ? null
      : { kind: "runtime" as const, presented, binding, clientKind }
  })
}

export function resolveSocketCredential(
  request: HttpServerRequest.HttpServerRequest,
  url: URL,
) {
  const presented = presentedCredential(request)
  return presented.token.startsWith(APP_SOCKET_TICKET_PREFIX)
    ? resolveAppTicket(presented)
    : resolveRuntimeCredential(presented, url)
}
