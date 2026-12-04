import { Schema } from "effect"
import type { HttpServerRequest } from "effect/http"
import {
  MAX_FRAME_BYTES,
  RUNTIME_LEASE_TTL_MS,
  RUNTIME_SOCKET_PATH,
} from "./constants.js"
import { requestUrl } from "./fields.js"
import { jsonResponseWithoutCors, ok } from "./responses.js"
import {
  type RuntimeLeaseRequest,
  type RuntimeLeaseResponsePayload,
  RuntimeLeaseResponseSchema,
  runtimeLeaseTransportMode,
} from "./schemas.js"
import type { GatewayHttpServerOptions } from "./types.js"

const RUNTIME_LEASE_BEARER_SUBPROTOCOL_PREFIX = "outer.bearer.v1."
const decodeRuntimeLeaseResponse = Schema.decodeUnknownSync(
  RuntimeLeaseResponseSchema,
)

type RuntimeNetworkLeaseBinding = {
  readonly leaseId: string
  readonly authPersonId: string
  readonly runtimeInstanceId: string | null
  readonly clientKind: string
  readonly expiresAt: string
}

const runtimeNetworkLeaseBindings = new Map<
  string,
  RuntimeNetworkLeaseBinding
>()

function pruneExpiredRuntimeNetworkLeases(now = Date.now()) {
  for (const [leaseId, binding] of runtimeNetworkLeaseBindings) {
    if (Date.parse(binding.expiresAt) <= now) {
      runtimeNetworkLeaseBindings.delete(leaseId)
    }
  }
}

export function runtimeNetworkLeaseBinding(
  leaseId: string | null | undefined,
): RuntimeNetworkLeaseBinding | null {
  const normalized = leaseId?.trim()
  if (!normalized) return null
  pruneExpiredRuntimeNetworkLeases()
  return runtimeNetworkLeaseBindings.get(normalized) ?? null
}

function registerRuntimeNetworkLeaseBinding(
  binding: RuntimeNetworkLeaseBinding,
) {
  pruneExpiredRuntimeNetworkLeases()
  runtimeNetworkLeaseBindings.set(binding.leaseId, binding)
}

function runtimeLeaseSocketUrl(input: {
  readonly request: HttpServerRequest.HttpServerRequest
  readonly clientKind: string
  readonly leaseId: string
  readonly transportMode: ReturnType<typeof runtimeLeaseTransportMode>
}) {
  const url = requestUrl(input.request)
  const host = input.request.headers.host ?? url.host
  const socketProtocol =
    input.transportMode === "network" || url.protocol === "https:"
      ? "wss"
      : "ws"
  const socketUrl = new URL(`${socketProtocol}://${host}${RUNTIME_SOCKET_PATH}`)
  socketUrl.searchParams.set("client", input.clientKind)
  if (input.transportMode === "network") {
    socketUrl.searchParams.set("lease", input.leaseId)
  }
  return socketUrl.toString()
}

export function createRuntimeLeasePayload(input: {
  readonly request: HttpServerRequest.HttpServerRequest
  readonly leaseRequest: RuntimeLeaseRequest
  readonly authPersonId: string
  readonly authToken: string
  readonly runtimeInstanceId: string | null
}): RuntimeLeaseResponsePayload {
  const transportMode = runtimeLeaseTransportMode(input.leaseRequest)
  const leaseId = `lease:${crypto.randomUUID()}`
  const expiresAt = new Date(Date.now() + RUNTIME_LEASE_TTL_MS).toISOString()
  const base = {
    leaseId,
    authPersonId: input.authPersonId,
    runtimeInstanceId: input.runtimeInstanceId,
    transportMode,
    socketUrl: runtimeLeaseSocketUrl({
      request: input.request,
      clientKind: input.leaseRequest.clientKind,
      leaseId,
      transportMode,
    }),
    token: input.authToken,
    expiresAt,
    capabilities: {
      commandSocket: true as const,
      uploads: true,
    },
    maxFrameBytes: MAX_FRAME_BYTES,
  }
  const lease = decodeRuntimeLeaseResponse(
    transportMode === "network"
      ? {
          ...base,
          computerAuth: {
            kind: "computer_principal",
            principal: "computer_token",
            bearerHeader: "authorization",
            webSocketSubprotocolPrefix: RUNTIME_LEASE_BEARER_SUBPROTOCOL_PREFIX,
          },
        }
      : base,
  )
  if (lease.transportMode === "network") {
    registerRuntimeNetworkLeaseBinding({
      leaseId: lease.leaseId,
      authPersonId: lease.authPersonId,
      runtimeInstanceId: lease.runtimeInstanceId,
      clientKind: input.leaseRequest.clientKind,
      expiresAt: lease.expiresAt,
    })
  }
  return lease
}

export function createRuntimeLease(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  input: RuntimeLeaseRequest,
  authPersonId: string,
  authToken: string,
  runtimeInstanceId: string | null,
) {
  return ok(
    request,
    options,
    createRuntimeLeasePayload({
      request,
      leaseRequest: input,
      authPersonId,
      authToken,
      runtimeInstanceId,
    }),
  )
}

export function webBootstrap(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  authUserId: string,
  authToken: string,
) {
  return webBootstrapResponse(request, options, { authUserId, authToken })
}

function webBootstrapResponse(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  auth: {
    readonly authUserId: string
    readonly authToken: string
  } | null,
) {
  const url = requestUrl(request)
  const origin = `${url.protocol}//${request.headers.host ?? url.host}`
  const shellMode =
    options.webShellMode === "attached" ? "web-attached" : "web-detached"

  const body = {
    mode: shellMode,
    allowServerManagement: true,
    allowLocalRuntimeControl: true,
    allowNativeServiceControl: false,
    fixedServer: origin,
    profiles: [
      {
        id: "local",
        name: "Local Outer",
        kind: "local",
        url: origin,
        pinned: true,
        deletable: false,
        active: true,
        ...(auth
          ? {
              token: auth.authToken,
              authUserId: auth.authUserId,
            }
          : {}),
      },
    ],
    endpoints: {
      refreshLocalAuthToken: "/__outer/web/local-token/refresh",
    },
  }

  return jsonResponseWithoutCors(body)
}
