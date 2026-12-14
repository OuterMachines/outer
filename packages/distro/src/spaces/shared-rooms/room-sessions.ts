import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  SHARED_SPACE_SESSION_LIFETIME_MS,
  SHARED_SPACE_SESSION_PROOF_SCHEMA_VERSION,
  SHARED_SPACE_SOCKET_TICKET_LIFETIME_MS,
  type SharedSpaceRole,
  type SharedSpaceSessionExchangeInput,
  type SharedSpaceSessionExchangeResponse,
} from "@outer/gate/contracts/shared-spaces"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import { and, eq, isNull, lt } from "drizzle-orm"
import { Clock, Data, Effect } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  outerSharedSpaceProofNonces,
  outerSharedSpaceSessions,
} from "#outer/database/shared-space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { memberAccessRevoked } from "#outer/spaces/space-member-access"
import {
  ownerDisplayNameOf,
  ownerRoomComputers,
  spaceDisplayMetaOf,
} from "#outer/spaces/shared-rooms/room-addresses"
import { getSharedSpaceRoomMember } from "#outer/spaces/shared-rooms/room-stream"

const SHARED_SPACE_HTTP_TOKEN_PREFIX = "srm_" as const
const SHARED_SPACE_SOCKET_TICKET_PREFIX = "srm_ticket_" as const
const MAX_PROOF_SKEW_MS = 5 * 60 * 1_000

export class SharedSpaceSessionError extends Data.TaggedError(
  "SharedSpaceSessionError",
)<{
  readonly code:
    | "invalid_proof"
    | "not_found"
    | "revoked"
    | "expired"
    | "unauthorized"
    | "wrong_computer"
    | "replayed"
  readonly message: string
  readonly cause?: unknown
}> {}

export function isSharedSpaceRoomToken(token: string): boolean {
  return token.startsWith(SHARED_SPACE_HTTP_TOKEN_PREFIX)
}

function isSharedSpaceSocketTicket(token: string): boolean {
  return token.startsWith(SHARED_SPACE_SOCKET_TICKET_PREFIX)
}

export function sharedSpaceSessionProofBytes(input: {
  readonly computerId: string
  readonly spaceId: string
  readonly memberPersonId: string
  readonly roomPublicKey: string
  readonly issuedAt: string
  readonly nonce: string
}): Uint8Array {
  return new TextEncoder().encode(
    canonicalJson({
      schemaVersion: SHARED_SPACE_SESSION_PROOF_SCHEMA_VERSION,
      computerId: input.computerId,
      spaceId: input.spaceId,
      memberPersonId: input.memberPersonId,
      roomPublicKey: input.roomPublicKey,
      issuedAt: input.issuedAt,
      nonce: input.nonce,
    }),
  )
}

function hashRoomToken(token: string) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((verifier) =>
      verifier.sha256(new TextEncoder().encode(token)),
    ),
    Effect.orDie,
  )
}

function mintToken(prefix: string) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const bytes = yield* crypto.randomBytes(32)
    return `${prefix}${Base64Url.encode(bytes)}`
  })
}

function verifyRoomMemberAuthority(input: {
  readonly spaceId: string
  readonly memberPersonId: string
  readonly roomPublicKey: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const space = yield* database.db
      .select({
        id: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
        ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, input.spaceId))
      .get()
    if (
      space === undefined ||
      space.ownerPrincipalKind !== "context_identity"
    ) {
      return yield* new SharedSpaceSessionError({
        code: "not_found",
        message: "This shared Space is no longer available on this computer.",
      })
    }
    const member = yield* getSharedSpaceRoomMember(database, {
      spaceId: input.spaceId,
      personId: input.memberPersonId,
    })
    if (member === undefined) {
      return yield* new SharedSpaceSessionError({
        code: "not_found",
        message: "You are not a member of this shared Space.",
      })
    }
    if (
      member.status !== "active" ||
      (yield* memberAccessRevoked(database, {
        spaceId: input.spaceId,
        memberId: input.memberPersonId,
      }))
    ) {
      return yield* new SharedSpaceSessionError({
        code: "revoked",
        message: "Your access to this shared Space was revoked by its owner.",
      })
    }
    if (member.roomPublicKey !== input.roomPublicKey) {
      return yield* new SharedSpaceSessionError({
        code: "unauthorized",
        message: "This room key is no longer authorized for this shared Space.",
      })
    }
    const role: SharedSpaceRole =
      member.role === "viewer" ? "viewer" : "contributor"
    return {
      spaceId: space.id,
      spaceSlug: space.slug,
      ownerPersonId: space.ownerPrincipalId,
      memberPersonId: input.memberPersonId,
      role,
      roomPublicKey: member.roomPublicKey,
      displayName: member.displayName,
    }
  })
}

export function exchangeSharedSpaceSession(input: {
  readonly body: SharedSpaceSessionExchangeInput
}) {
  return Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis
    const issuedMs = Date.parse(input.body.issuedAt)
    if (
      !Number.isFinite(issuedMs) ||
      Math.abs(nowMs - issuedMs) > MAX_PROOF_SKEW_MS
    ) {
      return yield* new SharedSpaceSessionError({
        code: "invalid_proof",
        message: "The shared Space session proof timestamp is out of range.",
      })
    }

    const verifier = yield* FleetEd25519Verifier
    const payload = sharedSpaceSessionProofBytes({
      computerId: input.body.computerId,
      spaceId: input.body.spaceId,
      memberPersonId: input.body.memberPersonId,
      roomPublicKey: input.body.roomPublicKey,
      issuedAt: input.body.issuedAt,
      nonce: input.body.nonce,
    })
    const valid = yield* verifier
      .verifyEd25519({
        payload,
        publicKeyMultibase: input.body.roomPublicKey,
        signature: input.body.signature,
      })
      .pipe(Effect.orElseSucceed(() => false))
    if (!valid) {
      return yield* new SharedSpaceSessionError({
        code: "invalid_proof",
        message: "The shared Space session proof signature is invalid.",
      })
    }

    const here = yield* (yield* LocalComputerIdentity).current().pipe(
      Effect.mapError(
        (cause) =>
          new SharedSpaceSessionError({
            code: "not_found",
            message: "This computer could not read its own identity.",
            cause,
          }),
      ),
    )
    if (input.body.computerId !== here.computerId) {
      return yield* new SharedSpaceSessionError({
        code: "wrong_computer",
        message:
          "This shared Space session proof was made for another computer.",
      })
    }

    const verified = yield* verifyRoomMemberAuthority({
      spaceId: input.body.spaceId,
      memberPersonId: input.body.memberPersonId,
      roomPublicKey: input.body.roomPublicKey,
    })

    const database = yield* SqliteGatewayDatabase
    const nowIso = new Date(nowMs).toISOString()
    const expiresAt = new Date(
      nowMs + SHARED_SPACE_SESSION_LIFETIME_MS,
    ).toISOString()
    const sessionToken = yield* mintToken(SHARED_SPACE_HTTP_TOKEN_PREFIX)
    const sessionHash = yield* hashRoomToken(sessionToken)

    let socketTicket: string | undefined
    let ticketHash: string | undefined
    let ticketExpiresAt: string | undefined
    if (input.body.wantSocketTicket) {
      socketTicket = yield* mintToken(SHARED_SPACE_SOCKET_TICKET_PREFIX)
      ticketHash = yield* hashRoomToken(socketTicket)
      ticketExpiresAt = new Date(
        nowMs + SHARED_SPACE_SOCKET_TICKET_LIFETIME_MS,
      ).toISOString()
    }

    const nonceExpiresAt = new Date(issuedMs + MAX_PROOF_SKEW_MS).toISOString()

    yield* withSqliteTransaction(
      Effect.gen(function* () {
        yield* database.db
          .delete(outerSharedSpaceProofNonces)
          .where(lt(outerSharedSpaceProofNonces.expiresAt, nowIso))
        const recorded = yield* database.db
          .insert(outerSharedSpaceProofNonces)
          .values({
            roomPublicKey: verified.roomPublicKey,
            nonce: input.body.nonce,
            expiresAt: nonceExpiresAt,
          })
          .onConflictDoNothing()
          .returning({ nonce: outerSharedSpaceProofNonces.nonce })
        if (recorded.length === 0)
          yield* new SharedSpaceSessionError({
            code: "replayed",
            message: "This shared Space session proof was already used.",
          })
        yield* database.db
          .delete(outerSharedSpaceSessions)
          .where(lt(outerSharedSpaceSessions.expiresAt, nowIso))
        yield* database.db.insert(outerSharedSpaceSessions).values({
          tokenHash: sessionHash,
          kind: "http",
          spaceId: verified.spaceId,
          ownerPersonId: verified.ownerPersonId,
          memberPersonId: verified.memberPersonId,
          roomPublicKey: verified.roomPublicKey,
          createdAt: nowIso,
          expiresAt,
          consumedAt: null,
        })
        if (ticketHash !== undefined && ticketExpiresAt !== undefined) {
          yield* database.db.insert(outerSharedSpaceSessions).values({
            tokenHash: ticketHash,
            kind: "socket_ticket",
            spaceId: verified.spaceId,
            ownerPersonId: verified.ownerPersonId,
            memberPersonId: verified.memberPersonId,
            roomPublicKey: verified.roomPublicKey,
            createdAt: nowIso,
            expiresAt: ticketExpiresAt,
            consumedAt: null,
          })
        }
      }),
      database,
    )

    const meta = yield* spaceDisplayMetaOf(verified.spaceId, verified.spaceSlug)
    const ownerName = yield* ownerDisplayNameOf(verified.ownerPersonId)
    const computers = yield* ownerRoomComputers(verified.ownerPersonId)

    return {
      sessionToken,
      expiresAt,
      ...(socketTicket !== undefined ? { socketTicket } : {}),
      spaceId: verified.spaceId,
      spaceSlug: verified.spaceSlug,
      spaceName: meta.name,
      ownerPersonId: verified.ownerPersonId,
      ownerName,
      role: verified.role,
      computers,
    } satisfies SharedSpaceSessionExchangeResponse
  })
}

function currentRoomSession(tokenHash: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
    const row = yield* database.db
      .select()
      .from(outerSharedSpaceSessions)
      .where(
        and(
          eq(outerSharedSpaceSessions.tokenHash, tokenHash),
          eq(outerSharedSpaceSessions.kind, "http"),
        ),
      )
      .get()
    if (row === undefined || row.expiresAt <= nowIso) return null

    const verified = yield* verifyRoomMemberAuthority({
      spaceId: row.spaceId,
      memberPersonId: row.memberPersonId,
      roomPublicKey: row.roomPublicKey,
    }).pipe(Effect.orElseSucceed(() => null))
    if (verified === null) return null

    return {
      personId: verified.memberPersonId,
      tokenId: tokenHash,
      authPrincipal: "room_token" as const,
      expiresAt: row.expiresAt,
      roomSession: {
        spaceId: verified.spaceId,
        ownerPersonId: verified.ownerPersonId,
        role: verified.role,
        roomPublicKey: verified.roomPublicKey,
      },
    }
  })
}

export function resolveSharedSpaceRoomToken(token: string) {
  return Effect.gen(function* () {
    if (!isSharedSpaceRoomToken(token)) return null
    const session = yield* currentRoomSession(yield* hashRoomToken(token))
    return session === null
      ? null
      : ({
          ...session,
          tokenPrefix: token.slice(0, 12),
        } satisfies GatewayAuthContext)
  })
}

export function isCurrentRoomSession(auth: GatewayAuthContext) {
  return Effect.gen(function* () {
    if (
      auth.authPrincipal !== "room_token" ||
      !auth.roomSession ||
      !auth.tokenId
    )
      return false
    const current = yield* currentRoomSession(auth.tokenId)
    return (
      current !== null &&
      current.personId === auth.personId &&
      canonicalJson(auth.roomSession) === canonicalJson(current.roomSession)
    )
  })
}

export function consumeSharedSpaceSocketTicket(ticket: string) {
  return Effect.gen(function* () {
    if (!isSharedSpaceSocketTicket(ticket)) {
      return yield* new SharedSpaceSessionError({
        code: "unauthorized",
        message: "A valid shared Space socket ticket is required.",
      })
    }
    const database = yield* SqliteGatewayDatabase
    const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
    const tokenHash = yield* hashRoomToken(ticket)

    const consumed = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const row = yield* database.db
          .select()
          .from(outerSharedSpaceSessions)
          .where(
            and(
              eq(outerSharedSpaceSessions.tokenHash, tokenHash),
              eq(outerSharedSpaceSessions.kind, "socket_ticket"),
              isNull(outerSharedSpaceSessions.consumedAt),
            ),
          )
          .get()
        if (row === undefined) return null
        yield* database.db
          .update(outerSharedSpaceSessions)
          .set({ consumedAt: nowIso })
          .where(eq(outerSharedSpaceSessions.tokenHash, tokenHash))
        return row
      }),
      database,
    )

    if (consumed === null || consumed.expiresAt <= nowIso) {
      return yield* new SharedSpaceSessionError({
        code: "expired",
        message:
          "The shared Space socket ticket has expired or was already used.",
      })
    }

    const verified = yield* verifyRoomMemberAuthority({
      spaceId: consumed.spaceId,
      memberPersonId: consumed.memberPersonId,
      roomPublicKey: consumed.roomPublicKey,
    })

    return {
      personId: verified.memberPersonId,
      tokenId: tokenHash,
      authPrincipal: "room_token" as const,
      tokenPrefix: ticket.slice(0, 14),
      expiresAt: consumed.expiresAt,
      roomSession: {
        spaceId: verified.spaceId,
        ownerPersonId: verified.ownerPersonId,
        role: verified.role,
        roomPublicKey: verified.roomPublicKey,
      },
    } satisfies GatewayAuthContext
  })
}

export function purgeSharedSpaceSessionsForMember(input: {
  readonly spaceId: string
  readonly memberPersonId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(outerSharedSpaceSessions)
      .where(
        and(
          eq(outerSharedSpaceSessions.spaceId, input.spaceId),
          eq(outerSharedSpaceSessions.memberPersonId, input.memberPersonId),
        ),
      )
  })
}
