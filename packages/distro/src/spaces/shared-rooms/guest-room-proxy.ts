import {
  GatewayJsonValueSchema,
  type GatewayJsonValue,
} from "@outer/gate/contracts/common"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  JoinedSharedSpaceSchema,
  parseSharedSpaceInviteLink,
  SharedSpaceInviteRedeemedSchema,
  SharedSpaceRoomSummarySchema,
  SharedSpaceOwnerComputerSchema,
  SharedSpaceSessionExchangeResponseSchema,
  type JoinedSharedSpace,
  type JoinedSharedSpaceJoinInput,
  type SharedSpaceConnectionStatus,
  type SharedSpaceOwnerComputer,
  type SharedSpaceRole,
  type SharedSpaceRoomSummary,
} from "@outer/gate/contracts/shared-spaces"
import type { SpaceSummary } from "@outer/gate/contracts/spaces"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import * as Crypto from "@outer/utils/crypto"
import { and, eq, or } from "drizzle-orm"
import { Clock, Data, Effect, Option, Predicate, Schema } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"
import { isLoopbackHostname } from "#outer/computers/network-address"
import { resolveFirstContact } from "#outer/computers/first-contact"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { outerJoinedRemoteSpaces } from "#outer/database/shared-space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import type { PeerTls } from "#outer/fleet/peer-dial"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import {
  ownerDisplayNameOf,
  roomComputerTargets,
  type RoomComputerTarget,
} from "#outer/spaces/shared-rooms/room-addresses"
import { sharedSpaceSessionProofBytes } from "#outer/spaces/shared-rooms/room-sessions"

type JoinedRemoteSpaceRow = typeof outerJoinedRemoteSpaces.$inferSelect

export class GuestRoomProxyError extends Data.TaggedError(
  "GuestRoomProxyError",
)<{
  readonly code:
    | "invalid_input"
    | "not_found"
    | "offline"
    | "revoked"
    | "forbidden"
    | "refused"
  readonly status: number
  readonly message: string
  readonly cause?: unknown
}> {}

type RoomDialTarget = {
  readonly url: string
  readonly tls: PeerTls | undefined
}

type CachedRoomToken = {
  readonly target: RoomDialTarget
  readonly sessionToken: string
  readonly expiresAtMs: number
  readonly role: SharedSpaceRole
}

type JsonErrorSummary = {
  readonly code: string | undefined
  readonly message: string | undefined
}

const OwnerComputersJsonSchema = Schema.fromJsonString(
  Schema.Array(SharedSpaceOwnerComputerSchema),
)
const JsonBodySchema = Schema.fromJsonString(GatewayJsonValueSchema)
const ErrorBodySchema = Schema.Struct({
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  error: Schema.optional(
    Schema.Union([
      Schema.String,
      Schema.Struct({
        code: Schema.optional(Schema.String),
        message: Schema.optional(Schema.String),
      }),
    ]),
  ),
})
const DataEnvelopeSchema = Schema.Struct({
  data: Schema.optional(GatewayJsonValueSchema),
})

const roomTokenCache = new Map<string, CachedRoomToken>()
const remoteTaskIndex = new Map<string, string>()

const cacheKey = (personId: string, spaceId: string) =>
  `${personId}::${spaceId}`
const taskKey = (personId: string, taskId: string) => `${personId}::${taskId}`

function rememberRemoteTaskSpace(
  personId: string,
  taskId: string,
  spaceId: string,
) {
  if (taskId.length === 0 || spaceId.length === 0) return
  const key = taskKey(personId, taskId)
  const existing = remoteTaskIndex.get(key)
  if (existing !== undefined && existing !== spaceId) return
  if (remoteTaskIndex.size > 10_000) {
    const first = remoteTaskIndex.keys().next().value
    if (first !== undefined) remoteTaskIndex.delete(first)
  }
  remoteTaskIndex.set(key, spaceId)
}

function forgetRemoteTasksForSpace(personId: string, spaceId: string) {
  const prefix = `${personId}::`
  for (const [key, mappedSpaceId] of remoteTaskIndex) {
    if (mappedSpaceId === spaceId && key.startsWith(prefix)) {
      remoteTaskIndex.delete(key)
    }
  }
}

const REMOTE_TASK_CONTAINER_KEYS = new Set([
  "data",
  "outcome",
  "task",
  "tasks",
  "root",
  "rootRef",
  "taskRef",
  "groupConversation",
  "thread",
  "threads",
  "items",
  "entries",
])

function rememberRemoteTasksFromPayload(
  personId: string,
  spaceId: string,
  value: GatewayJsonValue,
  depth = 0,
) {
  if (depth > 3 || value === null) return
  if (Array.isArray(value)) {
    for (const item of value) {
      rememberRemoteTasksFromPayload(personId, spaceId, item, depth + 1)
    }
    return
  }
  if (!Predicate.isObject(value)) return
  for (const [key, nested] of Object.entries(value)) {
    if (
      (key === "taskId" || key === "rootId" || key === "activeThreadId") &&
      Predicate.isString(nested) &&
      nested.length > 0
    ) {
      rememberRemoteTaskSpace(personId, nested, spaceId)
    } else if (
      REMOTE_TASK_CONTAINER_KEYS.has(key) &&
      nested !== null &&
      (Array.isArray(nested) || Predicate.isObject(nested))
    ) {
      rememberRemoteTasksFromPayload(personId, spaceId, nested, depth + 1)
    }
  }
}

export function lookupRememberedRemoteTaskSpace(
  personId: string,
  taskId: string,
): string | null {
  return remoteTaskIndex.get(taskKey(personId, taskId)) ?? null
}

function parseOwnerComputers(
  addressesJson: string,
): ReadonlyArray<SharedSpaceOwnerComputer> {
  return Option.getOrElse(
    Schema.decodeUnknownOption(OwnerComputersJsonSchema)(addressesJson),
    () => [],
  )
}

function ownerComputerUrls(
  computers: ReadonlyArray<SharedSpaceOwnerComputer>,
): Array<string> {
  return [
    ...new Set(
      computers.flatMap((computer) =>
        computer.addresses.map((entry) => entry.url),
      ),
    ),
  ]
}

function ownerComputerTargets(
  computers: ReadonlyArray<SharedSpaceOwnerComputer>,
): ReadonlyArray<RoomComputerTarget> {
  return computers.flatMap(roomComputerTargets)
}

function toJoinedSharedSpace(row: JoinedRemoteSpaceRow): JoinedSharedSpace {
  const role: SharedSpaceRole = row.role === "viewer" ? "viewer" : "contributor"
  const status: SharedSpaceConnectionStatus =
    row.status === "connected"
      ? "connected"
      : row.status === "revoked"
        ? "revoked"
        : "offline"
  return {
    spaceId: row.spaceId,
    localSlug: row.localSlug,
    remoteSlug: row.remoteSlug,
    name: row.name,
    ownerPersonId: row.ownerPersonId,
    ownerName: row.ownerName,
    role,
    status,
    addresses: ownerComputerUrls(parseOwnerComputers(row.addressesJson)),
    joinedAt: row.joinedAt,
    lastSyncedAt: row.lastSyncedAt,
  }
}

function originOf(raw: string): URL | null {
  const trimmed = raw.trim().replace(/\/+$/u, "")
  if (trimmed.length === 0 || !URL.canParse(trimmed)) return null
  const url = new URL(trimmed)
  return url.protocol === "http:" || url.protocol === "https:" ? url : null
}

function isPlainRemoteAddress(url: URL) {
  return url.protocol === "http:" && !isLoopbackHostname(url.hostname)
}

const DIRECT_ROUTE = { via: null, proxy: undefined }

function joinTarget(url: URL, pin: string | null) {
  if (url.protocol === "http:")
    return Effect.succeed<RoomDialTarget | null>(
      isLoopbackHostname(url.hostname)
        ? { url: url.origin, tls: undefined }
        : null,
    )
  if (pin === null)
    return Effect.succeed<RoomDialTarget | null>({
      url: url.origin,
      tls: undefined,
    })
  return resolveFirstContact({ kind: "pinned", url: url.origin, pin }, [
    DIRECT_ROUTE,
  ]).pipe(
    Effect.map((resolved): RoomDialTarget | null =>
      resolved.kind === "target"
        ? { url: resolved.target.url, tls: resolved.target.tls }
        : null,
    ),
  )
}

function readJsonError(body: GatewayJsonValue): JsonErrorSummary {
  const decoded = Schema.decodeUnknownOption(ErrorBodySchema)(body)
  if (Option.isNone(decoded)) {
    return { code: undefined, message: undefined }
  }
  const value = decoded.value
  const nestedError =
    value.error !== undefined && !Predicate.isString(value.error)
      ? value.error
      : undefined
  const errorString = Predicate.isString(value.error) ? value.error : undefined
  return {
    code: value.code ?? nestedError?.code,
    message: value.message ?? errorString ?? nestedError?.message,
  }
}

export function unwrapDataEnvelope(body: GatewayJsonValue): GatewayJsonValue {
  const envelope = Schema.decodeUnknownOption(DataEnvelopeSchema)(body)
  if (Option.isSome(envelope) && envelope.value.data !== undefined) {
    return envelope.value.data
  }
  return body
}

async function responseText(response: Response, maximum: number | undefined) {
  if (maximum === undefined) return response.text()
  if (!response.body) return ""
  const reader = response.body.getReader()
  const decode = new TextDecoder("utf-8", { fatal: true })
  let length = 0
  let text = ""
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) return text + decode.decode()
      length += part.value.byteLength
      if (length > maximum)
        throw new Error("The shared Space response is too large.")
      text += decode.decode(part.value, { stream: true })
    }
  } finally {
    await reader.cancel()
  }
}

async function fetchJsonWithTimeout(input: {
  readonly maxResponseBytes?: number | undefined
  readonly url: string
  readonly tls: PeerTls | undefined
  readonly method: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: unknown
  readonly timeoutMs: number
}): Promise<
  | {
      readonly kind: "response"
      readonly status: number
      readonly body: GatewayJsonValue
    }
  | { readonly kind: "network_error"; readonly cause: unknown }
> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs)
  try {
    const headers: Record<string, string> = {}
    if (input.body !== undefined) headers["content-type"] = "application/json"
    if (input.headers !== undefined) {
      for (const [key, value] of Object.entries(input.headers)) {
        headers[key] = value
      }
    }
    const init: RequestInit & { tls?: PeerTls } = {
      method: input.method,
      headers,
      redirect: "error",
      signal: controller.signal,
    }
    if (input.tls !== undefined) init.tls = input.tls
    if (input.body !== undefined) init.body = JSON.stringify(input.body)
    const response = await fetch(input.url, init)
    const text = await responseText(response, input.maxResponseBytes)
    let parsed: GatewayJsonValue = null
    if (text.length > 0) {
      const decoded = Schema.decodeUnknownOption(JsonBodySchema)(text)
      parsed = Option.isSome(decoded) ? decoded.value : { message: text }
    }
    return { kind: "response", status: response.status, body: parsed }
  } catch (cause) {
    return { kind: "network_error", cause }
  } finally {
    clearTimeout(timer)
  }
}

const ADDRESS_PROBE_TIMEOUT_MS = 4_000

const OuterGatewayHealthSchema = Schema.Struct({
  uptimeSeconds: Schema.Number,
  ready: Schema.Boolean,
})

class AddressNotAnOuterGateway extends Data.TaggedError(
  "AddressNotAnOuterGateway",
) {}

function answersAsOuterGateway(candidate: RoomDialTarget) {
  return Effect.promise(() =>
    fetchJsonWithTimeout({
      url: `${candidate.url}/gateway/health`,
      tls: candidate.tls,
      method: "GET",
      timeoutMs: ADDRESS_PROBE_TIMEOUT_MS,
    }),
  ).pipe(
    Effect.flatMap((probe) =>
      probe.kind === "response" &&
      probe.status === 200 &&
      Option.isSome(
        Schema.decodeUnknownOption(OuterGatewayHealthSchema)(
          unwrapDataEnvelope(probe.body),
        ),
      )
        ? Effect.succeed(candidate)
        : Effect.fail(new AddressNotAnOuterGateway()),
    ),
  )
}

function firstAnsweringAddress(candidates: ReadonlyArray<RoomDialTarget>) {
  const distinct = [
    ...new Map(candidates.map((target) => [target.url, target])).values(),
  ]
  const [first] = distinct
  if (first === undefined) return Effect.succeed(null)
  if (distinct.length === 1) return Effect.succeed(first)
  return Effect.raceAll(distinct.map(answersAsOuterGateway)).pipe(
    Effect.orElseSucceed(() => first),
  )
}

function chooseLocalSlug(input: {
  readonly personId: string
  readonly spaceId: string
  readonly preferredSlug: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const existingRemote = yield* database.db
      .select({ localSlug: outerJoinedRemoteSpaces.localSlug })
      .from(outerJoinedRemoteSpaces)
      .where(
        and(
          eq(outerJoinedRemoteSpaces.personId, input.personId),
          eq(outerJoinedRemoteSpaces.spaceId, input.spaceId),
        ),
      )
      .get()
    if (existingRemote !== undefined) return existingRemote.localSlug

    const ownedSlugs = new Set(
      (yield* database.db
        .select({ slug: outerUserSpaces.slug })
        .from(outerUserSpaces)
        .where(eq(outerUserSpaces.ownerPrincipalId, input.personId))
        .all()).map((row) => row.slug),
    )
    const joinedSlugs = new Set(
      (yield* database.db
        .select({ slug: outerJoinedRemoteSpaces.localSlug })
        .from(outerJoinedRemoteSpaces)
        .where(eq(outerJoinedRemoteSpaces.personId, input.personId))
        .all()).map((row) => row.slug),
    )
    const taken = (candidate: string) =>
      ownedSlugs.has(candidate) || joinedSlugs.has(candidate)

    const base =
      input.preferredSlug
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/gu, "-")
        .replace(/^-+|-+$/gu, "") || "shared-space"
    if (!taken(base)) return base
    const sharedBase = `${base}-shared`
    if (!taken(sharedBase)) return sharedBase
    for (let index = 2; index <= 999; index += 1) {
      const candidate = `${sharedBase}-${index}`
      if (!taken(candidate)) return candidate
    }
    return `${base}-${input.spaceId.slice(0, 8)}`
  })
}

export function listJoinedSharedSpaces(personId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(outerJoinedRemoteSpaces)
      .where(eq(outerJoinedRemoteSpaces.personId, personId))
      .all()
    return rows.map(toJoinedSharedSpace)
  })
}

export function findJoinedRemoteSpaceRow(personId: string, spaceRef: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(outerJoinedRemoteSpaces)
      .where(
        and(
          eq(outerJoinedRemoteSpaces.personId, personId),
          or(
            eq(outerJoinedRemoteSpaces.spaceId, spaceRef),
            eq(outerJoinedRemoteSpaces.localSlug, spaceRef),
            eq(outerJoinedRemoteSpaces.remoteSlug, spaceRef),
          ),
        ),
      )
      .get()
    return row ?? null
  })
}

export function joinSharedSpace(input: {
  readonly personId: string
  readonly body: JoinedSharedSpaceJoinInput
}) {
  return Effect.gen(function* () {
    let rawAddress = input.body.address?.trim() ?? ""
    let code = input.body.code?.trim() ?? ""
    let alsoAt: ReadonlyArray<string> = []
    let pin: string | null = null
    if (input.body.inviteLink) {
      const parsed = parseSharedSpaceInviteLink(input.body.inviteLink)
      if (parsed === null) {
        return yield* new GuestRoomProxyError({
          code: "invalid_input",
          status: 400,
          message:
            "That does not look like a valid shared Space invite link. Paste the full invite link or enter the address and code separately.",
        })
      }
      rawAddress = parsed.address
      code = parsed.code
      alsoAt = parsed.alsoAt
      pin = parsed.pin
    }
    const givenUrl = originOf(rawAddress)
    const offered = [
      ...(givenUrl === null ? [] : [givenUrl]),
      ...alsoAt.map(originOf).filter((item): item is URL => item !== null),
    ]
    const dialable = (yield* Effect.forEach(
      offered,
      (url) => joinTarget(url, pin),
      { concurrency: "unbounded" },
    )).filter((target): target is RoomDialTarget => target !== null)
    if (
      givenUrl !== null &&
      dialable.length === 0 &&
      offered.every(isPlainRemoteAddress)
    ) {
      return yield* new GuestRoomProxyError({
        code: "invalid_input",
        status: 400,
        message: `Outer joins a shared Space only over an encrypted address or on this computer, and ${givenUrl.origin} is plain http. Ask the Space's owner for a new invite link.`,
      })
    }
    const baseTarget = yield* firstAnsweringAddress(dialable)
    if (baseTarget === null || code.length === 0) {
      return yield* new GuestRoomProxyError({
        code: "invalid_input",
        status: 400,
        message:
          "Joining a shared Space requires both the owner's Outer address and an invite code.",
      })
    }

    const identityRepo = yield* ContextIdentityPersistenceRepository
    const memberIdentity = yield* identityRepo
      .getIdentity(personRef(input.personId))
      .pipe(Effect.orElseSucceed(() => null))
    if (memberIdentity === null) {
      return yield* new GuestRoomProxyError({
        code: "invalid_input",
        status: 409,
        message: "Your Outer identity is not ready on this computer yet.",
      })
    }
    const displayName = yield* ownerDisplayNameOf(input.personId)
    const rosterCrypto = yield* FleetRosterCrypto
    const keyPair = yield* rosterCrypto.generateEd25519KeyPair().pipe(
      Effect.mapError(
        (cause) =>
          new GuestRoomProxyError({
            code: "refused",
            status: 500,
            message: "Could not generate a room keypair.",
            cause,
          }),
      ),
    )

    const baseUrl = baseTarget.url
    const response = yield* Effect.promise(() =>
      fetchJsonWithTimeout({
        url: `${baseUrl}/gateway/v1/spaces/invites/redeem`,
        tls: baseTarget.tls,
        method: "POST",
        body: {
          code,
          member: memberIdentity,
          displayName,
          roomPublicKey: keyPair.publicKeyMultibase,
        },
        timeoutMs: 15_000,
      }),
    )

    if (response.kind === "network_error") {
      return yield* new GuestRoomProxyError({
        code: "offline",
        status: 503,
        message: `Could not reach ${baseUrl}. Make sure the Space owner's computer is online and reachable.`,
        cause: response.cause,
      })
    }
    if (response.status < 200 || response.status >= 300) {
      const err = readJsonError(response.body)
      return yield* new GuestRoomProxyError({
        code: response.status === 403 ? "forbidden" : "refused",
        status: response.status,
        message:
          err.message ??
          `The Space owner's computer refused the invite (HTTP ${response.status}).`,
      })
    }

    const redeemed = yield* Schema.decodeUnknownEffect(
      SharedSpaceInviteRedeemedSchema,
    )(unwrapDataEnvelope(response.body)).pipe(
      Effect.mapError(
        (cause) =>
          new GuestRoomProxyError({
            code: "refused",
            status: 502,
            message:
              "The Space owner's computer returned an unexpected invite reply.",
            cause,
          }),
      ),
    )

    const addresses = ownerComputerUrls(redeemed.computers)
    const addressesJson = JSON.stringify(redeemed.computers)

    const localSlug = yield* chooseLocalSlug({
      personId: input.personId,
      spaceId: redeemed.spaceId,
      preferredSlug: redeemed.spaceSlug,
    })

    const database = yield* SqliteGatewayDatabase
    const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
    const existing = yield* database.db
      .select()
      .from(outerJoinedRemoteSpaces)
      .where(
        and(
          eq(outerJoinedRemoteSpaces.personId, input.personId),
          eq(outerJoinedRemoteSpaces.spaceId, redeemed.spaceId),
        ),
      )
      .get()

    if (existing === undefined) {
      yield* database.db.insert(outerJoinedRemoteSpaces).values({
        personId: input.personId,
        spaceId: redeemed.spaceId,
        localSlug,
        remoteSlug: redeemed.spaceSlug,
        name: redeemed.spaceName,
        ownerPersonId: redeemed.ownerPersonId,
        ownerName: redeemed.ownerName,
        role: redeemed.role,
        status: "connected",
        addressesJson,
        roomPublicKey: keyPair.publicKeyMultibase,
        roomPrivateKey: keyPair.privateKeyPkcs8Base64Url,
        joinedAt: redeemed.joinedAt,
        lastSyncedAt: nowIso,
        updatedAt: nowIso,
      })
    } else {
      yield* database.db
        .update(outerJoinedRemoteSpaces)
        .set({
          remoteSlug: redeemed.spaceSlug,
          name: redeemed.spaceName,
          ownerPersonId: redeemed.ownerPersonId,
          ownerName: redeemed.ownerName,
          role: redeemed.role,
          status: "connected",
          addressesJson,
          roomPublicKey: keyPair.publicKeyMultibase,
          roomPrivateKey: keyPair.privateKeyPkcs8Base64Url,
          lastSyncedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(outerJoinedRemoteSpaces.personId, input.personId),
            eq(outerJoinedRemoteSpaces.spaceId, redeemed.spaceId),
          ),
        )
    }

    roomTokenCache.delete(cacheKey(input.personId, redeemed.spaceId))

    return yield* Schema.decodeUnknownEffect(JoinedSharedSpaceSchema)({
      spaceId: redeemed.spaceId,
      localSlug,
      remoteSlug: redeemed.spaceSlug,
      name: redeemed.spaceName,
      ownerPersonId: redeemed.ownerPersonId,
      ownerName: redeemed.ownerName,
      role: redeemed.role,
      status: "connected",
      addresses,
      joinedAt: redeemed.joinedAt,
      lastSyncedAt: nowIso,
    })
  })
}

function signedRoomProof(input: {
  readonly row: JoinedRemoteSpaceRow
  readonly computerId: string
  readonly wantSocketTicket: boolean
}) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const rosterCrypto = yield* FleetRosterCrypto
    const issuedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const nonce = Base64Url.encode(
      yield* crypto.randomBytes(16).pipe(Effect.orDie),
    )
    const signature = yield* rosterCrypto
      .signEd25519({
        payload: sharedSpaceSessionProofBytes({
          computerId: input.computerId,
          spaceId: input.row.spaceId,
          memberPersonId: input.row.personId,
          roomPublicKey: input.row.roomPublicKey,
          issuedAt,
          nonce,
        }),
        privateKeyPkcs8Base64Url: input.row.roomPrivateKey,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new GuestRoomProxyError({
              code: "refused",
              status: 500,
              message: "Could not sign the shared Space session proof.",
              cause,
            }),
        ),
      )
    return {
      computerId: input.computerId,
      spaceId: input.row.spaceId,
      memberPersonId: input.row.personId,
      roomPublicKey: input.row.roomPublicKey,
      issuedAt,
      nonce,
      signature,
      ...(input.wantSocketTicket ? { wantSocketTicket: true } : {}),
    }
  })
}

export function exchangeRemoteRoomSession(input: {
  readonly row: JoinedRemoteSpaceRow
  readonly wantSocketTicket?: boolean | undefined
  readonly timeoutMs?: number | undefined
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const nowMs = yield* Clock.currentTimeMillis
    const issuedAt = new Date(nowMs).toISOString()
    const computers = parseOwnerComputers(input.row.addressesJson)
    let lastNetworkCause: unknown = undefined

    for (const target of ownerComputerTargets(computers)) {
      const exchangeBody = yield* signedRoomProof({
        row: input.row,
        computerId: target.computerId,
        wantSocketTicket: input.wantSocketTicket === true,
      })
      const response = yield* Effect.promise(() =>
        fetchJsonWithTimeout({
          url: `${target.url}/gateway/v1/rooms/session/exchange`,
          tls: target.tls,
          method: "POST",
          body: exchangeBody,
          timeoutMs: input.timeoutMs ?? 8_000,
        }),
      )

      if (response.kind === "network_error") {
        lastNetworkCause = response.cause
        continue
      }

      if (response.status === 409) continue

      if (response.status === 403 || response.status === 404) {
        const err = readJsonError(response.body)
        const revoked =
          err.code === "revoked" ||
          err.code === "unauthorized" ||
          response.status === 403
        if (revoked) {
          roomTokenCache.delete(cacheKey(input.row.personId, input.row.spaceId))
          yield* database.db
            .update(outerJoinedRemoteSpaces)
            .set({ status: "revoked", updatedAt: issuedAt })
            .where(
              and(
                eq(outerJoinedRemoteSpaces.personId, input.row.personId),
                eq(outerJoinedRemoteSpaces.spaceId, input.row.spaceId),
              ),
            )
            .pipe(Effect.orDie)
          return yield* new GuestRoomProxyError({
            code: "revoked",
            status: 403,
            message:
              err.message ??
              "Your access to this shared Space was revoked by its owner.",
          })
        }
        continue
      }

      if (response.status < 200 || response.status >= 300) {
        const err = readJsonError(response.body)
        return yield* new GuestRoomProxyError({
          code: "refused",
          status: response.status,
          message:
            err.message ??
            `Could not open a shared Space session (HTTP ${response.status}).`,
        })
      }

      const exchanged = yield* Schema.decodeUnknownEffect(
        SharedSpaceSessionExchangeResponseSchema,
      )(unwrapDataEnvelope(response.body)).pipe(
        Effect.mapError(
          (cause) =>
            new GuestRoomProxyError({
              code: "refused",
              status: 502,
              message: "Invalid shared Space session response.",
              cause,
            }),
        ),
      )

      const dialed: RoomDialTarget = { url: target.url, tls: target.tls }
      const expiresAtMs = Date.parse(exchanged.expiresAt)
      roomTokenCache.set(cacheKey(input.row.personId, input.row.spaceId), {
        target: dialed,
        sessionToken: exchanged.sessionToken,
        expiresAtMs: Number.isFinite(expiresAtMs)
          ? expiresAtMs
          : nowMs + 10 * 60 * 1_000,
        role: exchanged.role,
      })

      yield* database.db
        .update(outerJoinedRemoteSpaces)
        .set({
          remoteSlug: exchanged.spaceSlug,
          name: exchanged.spaceName,
          ownerName: exchanged.ownerName,
          role: exchanged.role,
          status: "connected",
          addressesJson: JSON.stringify(
            exchanged.computers.length > 0 ? exchanged.computers : computers,
          ),
          lastSyncedAt: issuedAt,
          updatedAt: issuedAt,
        })
        .where(
          and(
            eq(outerJoinedRemoteSpaces.personId, input.row.personId),
            eq(outerJoinedRemoteSpaces.spaceId, input.row.spaceId),
          ),
        )
        .pipe(Effect.orDie)

      return { target: dialed, exchanged }
    }

    roomTokenCache.delete(cacheKey(input.row.personId, input.row.spaceId))
    yield* database.db
      .update(outerJoinedRemoteSpaces)
      .set({ status: "offline", updatedAt: issuedAt })
      .where(
        and(
          eq(outerJoinedRemoteSpaces.personId, input.row.personId),
          eq(outerJoinedRemoteSpaces.spaceId, input.row.spaceId),
        ),
      )
      .pipe(Effect.orDie)

    return yield* new GuestRoomProxyError({
      code: "offline",
      status: 503,
      message:
        "This shared Space is closed while its owner's computers are off.",
      cause: lastNetworkCause,
    })
  })
}

export function callRemoteRoom(input: {
  readonly maxResponseBytes?: number | undefined
  readonly personId: string
  readonly spaceRef: string
  readonly method: string
  readonly path: string
  readonly body?: unknown
  readonly timeoutMs?: number | undefined
}) {
  return Effect.gen(function* () {
    const row = yield* findJoinedRemoteSpaceRow(input.personId, input.spaceRef)
    if (row === null) {
      return yield* new GuestRoomProxyError({
        code: "not_found",
        status: 404,
        message: "Shared Space not found.",
      })
    }
    const key = cacheKey(row.personId, row.spaceId)
    const nowMs = yield* Clock.currentTimeMillis
    const getToken = () =>
      Effect.gen(function* () {
        const cached = roomTokenCache.get(key)
        if (cached !== undefined && cached.expiresAtMs - nowMs > 60_000) {
          return {
            target: cached.target,
            sessionToken: cached.sessionToken,
          }
        }
        const fresh = yield* exchangeRemoteRoomSession({
          row,
          timeoutMs: input.timeoutMs,
        })
        return {
          target: fresh.target,
          sessionToken: fresh.exchanged.sessionToken,
        }
      })

    const attempt = (
      allowRetry: boolean,
    ): Effect.Effect<
      {
        readonly status: number
        readonly body: GatewayJsonValue
        readonly row: JoinedRemoteSpaceRow
      },
      GuestRoomProxyError,
      SqliteGatewayDatabase | Crypto.Crypto | FleetRosterCrypto
    > =>
      Effect.gen(function* () {
        const token = yield* getToken()
        const url = `${token.target.url}/gateway/v1/rooms/${encodeURIComponent(row.spaceId)}${input.path}`
        const result = yield* Effect.promise(() =>
          fetchJsonWithTimeout({
            url,
            tls: token.target.tls,
            method: input.method,
            headers: {
              authorization: `Bearer ${token.sessionToken}`,
            },
            body: input.body,
            timeoutMs: input.timeoutMs ?? 20_000,
            maxResponseBytes: input.maxResponseBytes,
          }),
        )
        if (result.kind === "network_error") {
          roomTokenCache.delete(key)
          if (allowRetry) return yield* attempt(false)
          const database = yield* SqliteGatewayDatabase
          const at = new Date(yield* Clock.currentTimeMillis).toISOString()
          yield* database.db
            .update(outerJoinedRemoteSpaces)
            .set({ status: "offline", updatedAt: at })
            .where(
              and(
                eq(outerJoinedRemoteSpaces.personId, row.personId),
                eq(outerJoinedRemoteSpaces.spaceId, row.spaceId),
              ),
            )
            .pipe(Effect.orDie)
          return yield* new GuestRoomProxyError({
            code: "offline",
            status: 503,
            message:
              "This shared Space is closed while its owner's computers are off.",
            cause: result.cause,
          })
        }
        if (result.status === 401 && allowRetry) {
          roomTokenCache.delete(key)
          return yield* attempt(false)
        }
        if (result.status === 403) {
          roomTokenCache.delete(key)
          forgetRemoteTasksForSpace(row.personId, row.spaceId)
        }
        if (result.status >= 200 && result.status < 300) {
          rememberRemoteTasksFromPayload(row.personId, row.spaceId, result.body)
        }
        return { status: result.status, body: result.body, row }
      })

    return yield* attempt(true)
  })
}

export function leaveJoinedSharedSpace(input: {
  readonly personId: string
  readonly spaceRef: string
}) {
  return Effect.gen(function* () {
    const row = yield* findJoinedRemoteSpaceRow(input.personId, input.spaceRef)
    if (row === null) {
      return yield* new GuestRoomProxyError({
        code: "not_found",
        status: 404,
        message: "Shared Space not found.",
      })
    }
    yield* callRemoteRoom({
      personId: input.personId,
      spaceRef: row.spaceId,
      method: "POST",
      path: "/leave",
      body: {},
      timeoutMs: 5_000,
    }).pipe(Effect.ignore)

    roomTokenCache.delete(cacheKey(row.personId, row.spaceId))
    forgetRemoteTasksForSpace(row.personId, row.spaceId)
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(outerJoinedRemoteSpaces)
      .where(
        and(
          eq(outerJoinedRemoteSpaces.personId, row.personId),
          eq(outerJoinedRemoteSpaces.spaceId, row.spaceId),
        ),
      )
    return { spaceId: row.spaceId, left: true as const }
  })
}

export function fetchRemoteSpaceSummary(input: {
  readonly row: JoinedRemoteSpaceRow
  readonly timeoutMs?: number | undefined
}) {
  return Effect.gen(function* () {
    const called = yield* callRemoteRoom({
      personId: input.row.personId,
      spaceRef: input.row.spaceId,
      method: "GET",
      path: "/summary",
      timeoutMs: input.timeoutMs ?? 2_500,
    })
    if (called.status === 403 || called.status === 401 || called.status === 404)
      return yield* new GuestRoomProxyError({
        code: "forbidden",
        status: 403,
        message: "You no longer have access to this shared Space.",
      })
    if (called.status !== 200) return null
    const decoded = yield* Schema.decodeUnknownEffect(
      SharedSpaceRoomSummarySchema,
    )(unwrapDataEnvelope(called.body)).pipe(Effect.orElseSucceed(() => null))
    if (decoded !== null) {
      const database = yield* SqliteGatewayDatabase
      const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
      yield* database.db
        .update(outerJoinedRemoteSpaces)
        .set({
          remoteSlug: decoded.spaceSlug,
          name: decoded.spaceName,
          ownerName: decoded.ownerName,
          role: decoded.role,
          status: "connected",
          lastSyncedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(outerJoinedRemoteSpaces.personId, input.row.personId),
            eq(outerJoinedRemoteSpaces.spaceId, input.row.spaceId),
          ),
        )
        .pipe(Effect.ignore)
    }
    return decoded
  })
}

export function joinedRemoteSpaceSummariesForPerson(personId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(outerJoinedRemoteSpaces)
      .where(eq(outerJoinedRemoteSpaces.personId, personId))
      .all()
    if (rows.length === 0) {
      const empty: ReadonlyArray<SpaceSummary> = []
      return empty
    }

    return yield* Effect.forEach(
      rows,
      (row) =>
        Effect.gen(function* () {
          const live: SharedSpaceRoomSummary | null =
            yield* fetchRemoteSpaceSummary({ row, timeoutMs: 2_000 }).pipe(
              Effect.catchTag("GuestRoomProxyError", () =>
                Effect.succeed(null),
              ),
            )
          const refreshedRow =
            (yield* findJoinedRemoteSpaceRow(personId, row.spaceId)) ?? row
          const status: SharedSpaceConnectionStatus =
            live !== null
              ? "connected"
              : refreshedRow.status === "revoked"
                ? "revoked"
                : "offline"
          const role: SharedSpaceRole =
            live?.role ??
            (refreshedRow.role === "viewer" ? "viewer" : "contributor")
          const summary: SpaceSummary = {
            id: refreshedRow.spaceId,
            ownerPrincipal: personRef(refreshedRow.ownerPersonId),
            slug: refreshedRow.localSlug,
            displayName: live?.spaceName ?? refreshedRow.name,
            description: live?.description ?? null,
            spaceAvatar: live?.spaceAvatar ?? null,
            spaceColor: live?.spaceColor ?? null,
            workspaceMode: "managed",
            createdAt: live?.createdAt ?? refreshedRow.joinedAt,
            updatedAt: live?.updatedAt ?? refreshedRow.updatedAt,
            activeThreadId: live?.activeThreadId ?? null,
            workspace: { kind: "managed" as const },
            sandbox: {
              status: status === "connected" ? "ready" : "unavailable",
              reason:
                status === "connected"
                  ? null
                  : status === "revoked"
                    ? "Your access to this shared Space was revoked by its owner."
                    : "This shared Space is closed while its owner's computers are off.",
            },
            sharedRoom: {
              remote: true,
              ownerPersonId: refreshedRow.ownerPersonId,
              ownerName: live?.ownerName ?? refreshedRow.ownerName,
              role,
              status,
              remoteSlug: live?.spaceSlug ?? refreshedRow.remoteSlug,
            },
          }
          return summary
        }),
      { concurrency: 4 },
    )
  })
}
