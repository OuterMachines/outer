import { Effect, Schema } from "effect"
import { RUNTIME_LEASE_TTL_MS } from "../../gateway/http/constants.js"
import type {
  GatewayUserAccessTokenRecord,
  RuntimeAuthTokenRecord,
} from "../../gateway/http/types.js"
import {
  GatewayUserAccessTokenRecordSchema,
  RuntimeAuthTokenRecordSchema,
} from "../../gateway/http/types.js"
import { nowIso } from "../../shared/time.js"

const DEFAULT_USER_ACCESS_TOKEN_NAME = "Desktop Session"
const DEFAULT_RUNTIME_TOKEN_NAME = "Runtime Lease"
const DEFAULT_USER_ACCESS_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

function compactName(rawName: string | undefined, fallback: string): string {
  const compact = rawName?.replace(/\s+/g, " ").trim()
  if (!compact) return fallback
  return compact.length <= 120 ? compact : `${compact.slice(0, 117)}...`
}

function secureRandomId(): string {
  if (typeof crypto?.randomUUID !== "function") {
    throw new Error("Secure random UUID generation is not available.")
  }
  return crypto.randomUUID()
}

function userAccessTokenTtlMsFromEnv(
  raw = process.env.OUTER_USER_TOKEN_TTL,
): number {
  const value = raw?.trim().toLowerCase()
  if (!value) return DEFAULT_USER_ACCESS_TOKEN_TTL_MS
  const match = /^(?<amount>\d+(?:\.\d+)?)(?<unit>ms|s|m|h|d)?$/.exec(value)
  if (!match?.groups) return DEFAULT_USER_ACCESS_TOKEN_TTL_MS
  const amount = Number(match.groups.amount)
  if (!Number.isFinite(amount) || amount < 0) {
    return DEFAULT_USER_ACCESS_TOKEN_TTL_MS
  }
  const unit = match.groups.unit ?? "ms"
  const multiplier =
    unit === "d"
      ? 24 * 60 * 60 * 1000
      : unit === "h"
        ? 60 * 60 * 1000
        : unit === "m"
          ? 60 * 1000
          : unit === "s"
            ? 1000
            : 1
  return Math.floor(amount * multiplier)
}

function createUserAccessTokenId(): string {
  return `uat_${secureRandomId()}`
}

export function createUserAccessTokenSecret(): string {
  return `uat_${secureRandomId().replaceAll("-", "")}${secureRandomId().replaceAll("-", "")}`
}

function createRuntimeTokenId(): string {
  return `rt_${secureRandomId()}`
}

export function createRuntimeTokenSecret(): string {
  return `rt_${secureRandomId()}_${secureRandomId()}`
}

export function hashAuthToken(token: string): Effect.Effect<string> {
  return Effect.promise(async () =>
    bytesToHex(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
    ),
  )
}

export function userAccessTokenResponse(token: GatewayUserAccessTokenRecord) {
  return {
    id: token.id,
    name: token.name,
    status: token.status,
    expiresAt: token.expiresAt,
    createdAt: token.createdAt,
    updatedAt: token.updatedAt,
    revokedAt: token.revokedAt,
    lastUsedAt: token.lastUsedAt,
  }
}

function userAccessTokenExpiresAt(now: string): string {
  return new Date(Date.parse(now) + userAccessTokenTtlMsFromEnv()).toISOString()
}

export function createUserAccessTokenRecord(input: {
  userId: string
  tokenHash: string
  name?: string
  expiresAt?: string | null
  issuedAt?: string
}): GatewayUserAccessTokenRecord {
  const now = input.issuedAt ?? nowIso()
  return Schema.decodeUnknownSync(GatewayUserAccessTokenRecordSchema)({
    id: createUserAccessTokenId(),
    userId: input.userId,
    name: compactName(input.name, DEFAULT_USER_ACCESS_TOKEN_NAME),
    tokenHash: input.tokenHash,
    status: "active",
    expiresAt:
      input.expiresAt === undefined
        ? userAccessTokenExpiresAt(now)
        : input.expiresAt,
    createdAt: now,
    updatedAt: now,
    revokedAt: null,
    lastUsedAt: null,
  })
}

function runtimeTokenExpiresAt(now: string): string {
  return new Date(Date.parse(now) + RUNTIME_LEASE_TTL_MS).toISOString()
}

export function createRuntimeTokenRecord(input: {
  personId: string
  tokenHash: string
  name?: string
  runtimeInstanceId: string
  leasedByTokenId: string | null
}): RuntimeAuthTokenRecord {
  const now = nowIso()
  return Schema.decodeUnknownSync(RuntimeAuthTokenRecordSchema)({
    id: createRuntimeTokenId(),
    personId: input.personId,
    name: compactName(input.name, DEFAULT_RUNTIME_TOKEN_NAME),
    tokenHash: input.tokenHash,
    runtimeInstanceId: input.runtimeInstanceId,
    leasedByTokenId: input.leasedByTokenId,
    status: "active",
    expiresAt: runtimeTokenExpiresAt(now),
    createdAt: now,
    updatedAt: now,
    revokedAt: null,
    lastUsedAt: null,
  })
}
