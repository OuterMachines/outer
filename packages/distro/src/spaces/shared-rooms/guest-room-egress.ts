import type { AccountAgents } from "@outer/gate/contracts/account-settings"
import {
  OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER,
  OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
} from "@outer/processor"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import * as Crypto from "@outer/utils/crypto"
import { and, eq } from "drizzle-orm"
import { Buffer } from "node:buffer"
import { Effect, Option, type Types } from "effect"
import { ProviderCredentialFreshness } from "#outer/credentials/provider-credential-freshness"
import { outerJoinedRemoteSpaces } from "#outer/database/shared-space-schema"
import type { GatewayProviderAuthCredential } from "#outer/gateway/http/types"
import { AuthorizedModelEgressConnectionPool } from "#outer/model-egress/connection-pool"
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

function isBlockedHost(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/gu, "").toLowerCase()
  if (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:1" ||
    normalized === "0.0.0.0" ||
    normalized.startsWith("127.") ||
    normalized.startsWith("10.") ||
    normalized.startsWith("192.168.") ||
    normalized.startsWith("169.254.") ||
    /^172\.(?:1[6-9]|2\d|3[01])\./u.test(normalized) ||
    /^(?:fc|fd|fe8|fe9|fea|feb)/u.test(normalized) ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal")
  ) {
    return true
  }
  return false
}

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
}) {
  let targetUrl: URL
  try {
    targetUrl = new URL(
      substitutePlaceholders(input.frame.url, input.credential),
    )
  } catch {
    throw new Error("Invalid model egress URL.")
  }
  if (targetUrl.protocol !== "https:" || isBlockedHost(targetUrl.hostname)) {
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
          })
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
