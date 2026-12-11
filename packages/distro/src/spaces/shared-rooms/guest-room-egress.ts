import {
  managedDestinationDenial,
  managedModelEndpoint,
  managedProviderDenial,
} from "@outer/gate/contracts/managed-policy"
import type { AccountAgents } from "@outer/gate/contracts/account-settings"
import {
  OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER,
  OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
} from "@outer/processor"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import * as Crypto from "@outer/utils/crypto"
import { and, eq } from "drizzle-orm"
import { Buffer } from "node:buffer"
import { lookup as dnsLookup } from "node:dns/promises"
import { isIP } from "node:net"
import { Effect, Option, Schema, type Types } from "effect"
import { ProviderCredentialFreshness } from "#outer/credentials/provider-credential-freshness"
import { outerJoinedRemoteSpaces } from "#outer/database/shared-space-schema"
import type { GatewayProviderAuthCredential } from "#outer/gateway/http/types"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { AuthorizedModelEgressConnectionPool } from "#outer/model-egress/connection-pool"
import { OuterModelGraphRepository } from "#outer/model-graph/repository"
import type {
  RoomCapabilitiesProvider,
  RoomClientCapabilitiesFrame,
  RoomClientFrame,
  RoomServerEgressOpenFrame,
} from "#outer/spaces/shared-rooms/room-member-bridge"
import { AccountSettingsReader } from "#outer/users/account-files"
import { OuterUsersRepository } from "#outer/users/repository"

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
])

const CREDENTIAL_HEADER_PATTERN =
  /^(?:authorization|proxy-authorization|x-api-key|api-key|x-goog-api-key|chatgpt-account-id)$/iu

const ALLOWED_METHODS = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
])

function isBlockedIpv4(address: string): boolean {
  const parts = address.split(".").map((part) => Number(part))
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true
  }
  const a = parts[0]
  const b = parts[1]
  const c = parts[2]
  const d = parts[3]
  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined
  ) {
    return true
  }
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 168 && b === 63 && c === 129 && d === 16) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

function embeddedIpv4FromIpv6(normalized: string): string | undefined {
  const dotted =
    /^(?:::ffff:|::|64:ff9b::|64:ff9b:1:[^:]*::)(\d+\.\d+\.\d+\.\d+)$/u.exec(
      normalized,
    )
  if (dotted?.[1]) return dotted[1]
  const hexPair =
    /^(?:::ffff:|::|64:ff9b::|2002:)([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/u.exec(
      normalized,
    )
  if (hexPair?.[1] && hexPair[2]) {
    const high = Number.parseInt(hexPair[1], 16)
    const low = Number.parseInt(hexPair[2], 16)
    return `${(high >> 8) & 255}.${high & 255}.${(low >> 8) & 255}.${low & 255}`
  }
  return undefined
}

function isBlockedHost(hostname: string): boolean {
  const normalized = hostname
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/gu, "")
    .toLowerCase()
  if (
    normalized.length === 0 ||
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "::" ||
    normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:0" ||
    normalized === "0:0:0:0:0:0:0:1" ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal")
  ) {
    return true
  }
  const family = isIP(normalized)
  if (family === 4) return isBlockedIpv4(normalized)
  if (family === 6) {
    const embedded = embeddedIpv4FromIpv6(normalized)
    if (embedded !== undefined) return isBlockedIpv4(embedded)
    const firstHextet = normalized.split(":")[0] ?? ""
    if (
      /^(?:fc|fd|fe8|fe9|fea|feb|ff)/u.test(firstHextet) ||
      normalized.startsWith("2001:0:") ||
      normalized.startsWith("2001:db8:") ||
      normalized.startsWith("100::")
    ) {
      return true
    }
  }
  return false
}

async function assertPublicDnsResolution(hostname: string): Promise<void> {
  const normalized = hostname.replace(/^\[|\]$/gu, "")
  if (isBlockedHost(normalized)) {
    throw new Error(
      "Refused model egress URL: only public HTTPS model endpoints are allowed.",
    )
  }
  if (isIP(normalized) !== 0) return
  const resolved = await dnsLookup(normalized, { all: true, verbatim: true })
  if (resolved.length === 0) {
    throw new Error("Refused model egress URL: hostname did not resolve.")
  }
  for (const entry of resolved) {
    if (isBlockedHost(entry.address)) {
      throw new Error(
        "Refused model egress URL: hostname resolves to a non-public address.",
      )
    }
  }
}

const RouteMetadataFieldsSchema = Schema.Struct({
  credentialProviderId: Schema.optional(Schema.String),
  baseUrl: Schema.optional(Schema.String),
})

function credentialSecret(credential: GatewayProviderAuthCredential): string {
  return credential.type === "api_key" ? credential.key : credential.access
}

function substitutePlaceholders(
  value: string,
  credential: GatewayProviderAuthCredential,
): string {
  const secret = credentialSecret(credential)
  const accountId =
    credential.type === "oauth" ? credential.accountId : undefined
  let next = value
    .replaceAll(OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER, secret)
    .replaceAll(
      encodeURIComponent(OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER),
      encodeURIComponent(secret),
    )
  if (next.includes(OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER)) {
    if (!accountId?.trim()) {
      throw new Error(
        "The contributor's selected model account has no OAuth account id.",
      )
    }
    next = next
      .replaceAll(OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER, accountId)
      .replaceAll(
        encodeURIComponent(OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER),
        encodeURIComponent(accountId),
      )
  }
  return next
}

function sanitizeAgentsForBridge(
  agents: AccountAgents | undefined,
): AccountAgents | undefined {
  if (agents === undefined) return undefined
  const sanitized: Record<string, AccountAgents[string]> = {}
  for (const [id, agent] of Object.entries(agents)) {
    sanitized[id] = {
      ...agent,
      harnesses: agent.harnesses.map((harness) => {
        const copy = { ...harness }
        delete copy.accounts
        return copy
      }),
    }
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined
}

export function buildLocalRoomCapabilities(personId: string) {
  return Effect.gen(function* () {
    const users = yield* Effect.serviceOption(OuterUsersRepository)
    const accounts = yield* Effect.serviceOption(AccountSettingsReader)
    const providers: Array<RoomCapabilitiesProvider> = []
    if (Option.isSome(users)) {
      const records = yield* users.value
        .listProviderAuth(personId)
        .pipe(Effect.orElseSucceed(() => []))
      for (const record of records) {
        if (!record.connected) continue
        const credentialType: "api_key" | "oauth" =
          record.credentialType === "oauth" ? "oauth" : "api_key"
        providers.push({
          providerId: record.providerId,
          credentialType,
          label: record.providerId,
        })
      }
    }
    const settings = Option.isSome(accounts)
      ? yield* accounts.value
          .settingsFor(personId)
          .pipe(Effect.orElseSucceed(() => null))
      : null
    const frame: Types.Mutable<RoomClientCapabilitiesFrame> = {
      type: "room.capabilities",
      providers,
    }
    if (settings?.defaults !== undefined) frame.defaults = settings.defaults
    const agents = sanitizeAgentsForBridge(settings?.agents)
    if (agents !== undefined) frame.agents = agents
    return frame
  })
}

function buildAuthorizedGuestRequest(input: {
  readonly frame: RoomServerEgressOpenFrame
  readonly credential: GatewayProviderAuthCredential
  readonly allowedOrigins: ReadonlySet<string>
}) {
  let rawUrl: URL
  try {
    rawUrl = new URL(input.frame.url)
  } catch {
    throw new Error("Invalid model egress URL.")
  }
  if (
    rawUrl.protocol !== "https:" ||
    rawUrl.username.length > 0 ||
    rawUrl.password.length > 0 ||
    isBlockedHost(rawUrl.hostname)
  ) {
    throw new Error(
      "Refused model egress URL: only public HTTPS model endpoints are allowed.",
    )
  }
  if (
    rawUrl.origin.includes(OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER) ||
    rawUrl.origin.includes(OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER) ||
    !input.allowedOrigins.has(rawUrl.origin)
  ) {
    throw new Error(
      `Refused model egress URL: origin "${rawUrl.origin}" is not an authorized endpoint for provider "${input.frame.providerId}".`,
    )
  }
  let targetUrl: URL
  try {
    targetUrl = new URL(
      substitutePlaceholders(input.frame.url, input.credential),
    )
  } catch {
    throw new Error("Invalid model egress URL.")
  }
  if (
    targetUrl.protocol !== "https:" ||
    targetUrl.username.length > 0 ||
    targetUrl.password.length > 0 ||
    targetUrl.origin !== rawUrl.origin ||
    isBlockedHost(targetUrl.hostname)
  ) {
    throw new Error(
      "Refused model egress URL: only public HTTPS model endpoints are allowed.",
    )
  }
  const method = input.frame.method.toUpperCase()
  if (!ALLOWED_METHODS.has(method)) {
    throw new Error(`Refused unsupported HTTP method: ${method}`)
  }
  const headers = new Headers()
  for (const [name, value] of Object.entries(input.frame.headers)) {
    const normalized = name.toLowerCase()
    if (
      HOP_BY_HOP_HEADERS.has(normalized) ||
      normalized.startsWith("proxy-") ||
      normalized.startsWith("sec-websocket-")
    ) {
      continue
    }
    if (CREDENTIAL_HEADER_PATTERN.test(normalized)) {
      const hasPlaceholder =
        value.includes(OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER) ||
        value.includes(OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER)
      if (!hasPlaceholder) continue
    }
    headers.set(name, substitutePlaceholders(value, input.credential))
  }
  const body =
    input.frame.bodyBase64 !== undefined
      ? new Uint8Array(Buffer.from(input.frame.bodyBase64, "base64"))
      : undefined
  return { targetUrl, method, headers, body }
}

function redactSecretFromMessage(
  message: string,
  credential: GatewayProviderAuthCredential | null,
): string {
  if (credential === null) return message
  const secret = credentialSecret(credential)
  return secret.length > 0 ? message.replaceAll(secret, "[redacted]") : message
}

export function executeGuestRoomEgressCall(input: {
  readonly personId: string
  readonly spaceId: string
  readonly frame: RoomServerEgressOpenFrame
  readonly sendFrame: (frame: RoomClientFrame) => void
  readonly signal: AbortSignal
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const users = yield* Effect.serviceOption(OuterUsersRepository)
    const freshness = yield* Effect.serviceOption(ProviderCredentialFreshness)
    const connectionPool = yield* Effect.serviceOption(
      AuthorizedModelEgressConnectionPool,
    )
    const modelGraph = yield* Effect.serviceOption(OuterModelGraphRepository)
    const managedPolicyService = yield* Effect.serviceOption(ManagedPolicy)
    const crypto = yield* Effect.serviceOption(Crypto.Crypto)

    if (Option.isNone(users) || Option.isNone(connectionPool)) {
      input.sendFrame({
        type: "room.egress.error",
        callId: input.frame.callId,
        message: "This Outer computer cannot proxy model calls right now.",
        status: 503,
      })
      return
    }

    if (input.frame.spaceId !== input.spaceId) {
      input.sendFrame({
        type: "room.egress.error",
        callId: input.frame.callId,
        message: "Refused model egress request for a different shared Space.",
        status: 403,
      })
      return
    }

    const row = yield* database.db
      .select()
      .from(outerJoinedRemoteSpaces)
      .where(
        and(
          eq(outerJoinedRemoteSpaces.personId, input.personId),
          eq(outerJoinedRemoteSpaces.spaceId, input.spaceId),
        ),
      )
      .get()
      .pipe(Effect.orElseSucceed(() => undefined))

    if (
      row === undefined ||
      row.role !== "contributor" ||
      row.status === "revoked"
    ) {
      input.sendFrame({
        type: "room.egress.error",
        callId: input.frame.callId,
        message:
          "This Outer is not an active contributor in that shared Space.",
        status: 403,
      })
      return
    }

    const activePolicy = Option.isSome(managedPolicyService)
      ? (yield* managedPolicyService.value.forGateway).policy
      : null
    if (activePolicy !== null) {
      const providerDenied = managedProviderDenial(
        activePolicy,
        input.frame.providerId,
      )
      if (providerDenied !== undefined) {
        input.sendFrame({
          type: "room.egress.error",
          callId: input.frame.callId,
          message: providerDenied,
          status: 403,
        })
        return
      }
    }

    const allowedOrigins = new Set<string>()
    const managedEndpoint =
      activePolicy === null
        ? undefined
        : managedModelEndpoint(activePolicy, input.frame.providerId)
    if (managedEndpoint !== undefined) {
      try {
        allowedOrigins.add(new URL(managedEndpoint).origin)
      } catch {
        // Ignore invalid managed endpoint URL; fail closed below.
      }
    } else if (Option.isSome(modelGraph)) {
      const graph = yield* modelGraph.value
        .getActiveGraph()
        .pipe(Effect.orElseSucceed(() => null))
      if (graph !== null) {
        for (const route of graph.routes) {
          const decodedMeta = Schema.decodeUnknownOption(
            RouteMetadataFieldsSchema,
          )(route.metadata)
          const routeMeta = Option.isSome(decodedMeta)
            ? decodedMeta.value
            : undefined
          const credentialProviderId = routeMeta?.credentialProviderId?.trim()
          if (
            credentialProviderId !== input.frame.providerId &&
            route.modelRouteRef.accessProviderId !== input.frame.providerId
          ) {
            continue
          }
          const baseUrl = routeMeta?.baseUrl?.trim()
          if (baseUrl === undefined || baseUrl.length === 0) continue
          try {
            const parsed = new URL(baseUrl)
            if (parsed.protocol === "https:") {
              allowedOrigins.add(parsed.origin)
            }
          } catch {
            // Skip malformed baseUrl.
          }
        }
      }
    }
    if (allowedOrigins.size === 0) {
      input.sendFrame({
        type: "room.egress.error",
        callId: input.frame.callId,
        message: `No authorized HTTPS model endpoint is configured for provider "${input.frame.providerId}".`,
        status: 403,
      })
      return
    }

    if (activePolicy !== null) {
      let candidateHost: string | null = null
      try {
        candidateHost = new URL(input.frame.url).hostname
      } catch {
        candidateHost = null
      }
      if (candidateHost !== null) {
        const destinationDenied = managedDestinationDenial(
          activePolicy,
          candidateHost,
        )
        if (destinationDenied !== undefined) {
          input.sendFrame({
            type: "room.egress.error",
            callId: input.frame.callId,
            message: destinationDenied,
            status: 403,
          })
          return
        }
      }
    }

    const loadCredential = (rejectedAccess?: string) =>
      Effect.gen(function* () {
        if (Option.isSome(freshness)) {
          yield* (
            rejectedAccess === undefined
              ? freshness.value.ensureFresh({
                  personId: input.personId,
                  providerId: input.frame.providerId,
                })
              : freshness.value.refreshAfterUnauthorized({
                  personId: input.personId,
                  providerId: input.frame.providerId,
                  rejectedAccess,
                })
          ).pipe(Effect.ignore)
        }
        const read = users.value.listProviderAuthCredentials({
          personId: input.personId,
          providerIds: new Set([input.frame.providerId]),
        })
        const records = Option.isSome(crypto)
          ? yield* read.pipe(
              Effect.provideService(Crypto.Crypto, crypto.value),
              Effect.orElseSucceed(() => []),
            )
          : []
        return (
          records.find(
            (candidate) => candidate.providerId === input.frame.providerId,
          )?.credential ?? null
        )
      })

    let credential = yield* loadCredential()
    if (credential === null) {
      input.sendFrame({
        type: "room.egress.error",
        callId: input.frame.callId,
        message: `Your Outer has no connected ${input.frame.providerId} account.`,
        status: 401,
      })
      return
    }

    const dispatchOnce = (activeCredential: GatewayProviderAuthCredential) =>
      Effect.tryPromise({
        try: async () => {
          const built = buildAuthorizedGuestRequest({
            frame: input.frame,
            credential: activeCredential,
            allowedOrigins,
          })
          await assertPublicDnsResolution(built.targetUrl.hostname)
          const init: RequestInit = {
            method: built.method,
            headers: built.headers,
            redirect: "manual",
            signal: input.signal,
          }
          if (built.body !== undefined) {
            init.body = built.body
          }
          return await connectionPool.value.fetch(built.targetUrl, init, {
            partitionKey: `shared-room:${input.spaceId}:${input.personId}:${input.frame.providerId}`,
          })
        },
        catch: (cause) =>
          cause instanceof Error ? cause : new Error(String(cause)),
      })

    let response = yield* dispatchOnce(credential).pipe(Effect.result)
    if (
      response._tag === "Success" &&
      response.success.status === 401 &&
      credential.type === "oauth" &&
      !input.signal.aborted
    ) {
      const staleBody = response.success.body
      if (staleBody !== null) {
        yield* Effect.promise(() => staleBody.cancel().catch(() => undefined))
      }
      const refreshed = yield* loadCredential(credential.access)
      if (refreshed !== null) {
        credential = refreshed
        response = yield* dispatchOnce(credential).pipe(Effect.result)
      }
    }

    if (response._tag === "Failure") {
      if (!input.signal.aborted) {
        input.sendFrame({
          type: "room.egress.error",
          callId: input.frame.callId,
          message: redactSecretFromMessage(
            response.failure.message,
            credential,
          ),
          status: 502,
        })
      }
      return
    }

    const upstream = response.success
    const safeHeaders: Record<string, string> = {}
    upstream.headers.forEach((value, name) => {
      const normalized = name.toLowerCase()
      if (!HOP_BY_HOP_HEADERS.has(normalized)) {
        safeHeaders[name] = value
      }
    })
    input.sendFrame({
      type: "room.egress.head",
      callId: input.frame.callId,
      status: upstream.status,
      statusText: upstream.statusText,
      headers: safeHeaders,
    })

    if (upstream.body === null) {
      input.sendFrame({
        type: "room.egress.end",
        callId: input.frame.callId,
      })
      return
    }

    const streamResult = yield* Effect.tryPromise({
      try: async () => {
        const reader = upstream.body!.getReader()
        try {
          for (;;) {
            if (input.signal.aborted) {
              await reader.cancel().catch(() => undefined)
              return
            }
            const chunk = await reader.read()
            if (chunk.done) break
            if (chunk.value && chunk.value.byteLength > 0) {
              input.sendFrame({
                type: "room.egress.chunk",
                callId: input.frame.callId,
                dataBase64: Buffer.from(chunk.value).toString("base64"),
              })
            }
          }
          if (!input.signal.aborted) {
            input.sendFrame({
              type: "room.egress.end",
              callId: input.frame.callId,
            })
          }
        } finally {
          reader.releaseLock()
        }
      },
      catch: (cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
    }).pipe(Effect.result)

    if (streamResult._tag === "Failure" && !input.signal.aborted) {
      input.sendFrame({
        type: "room.egress.error",
        callId: input.frame.callId,
        message: redactSecretFromMessage(
          streamResult.failure.message,
          credential,
        ),
        status: 502,
      })
    }
  })
}
