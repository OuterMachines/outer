import {
  ContextIdentitySchema,
  personRef,
} from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { managedSharingDenial } from "@outer/gate/contracts/managed-policy"
import {
  formatSharedSpaceInviteLink,
  SHARED_SPACE_INVITE_LIFETIME_MS,
  SHARED_SPACE_INVITE_WRONG_GUESS_LIMIT,
  type SharedSpaceInviteCreated,
  type SharedSpaceInviteCreateInput,
  type SharedSpaceInviteRedeemed,
  type SharedSpaceInviteRedeemInput,
  type SharedSpaceMember,
  type SharedSpaceMemberStatus,
  type SharedSpaceMemberUpdateInput,
  type SharedSpaceRole,
  type SharedSpaceSharingOverview,
} from "@outer/gate/contracts/shared-spaces"
import {
  SPACE_MEMBERSHIP_SCHEMA_VERSION,
  SpaceMembershipSchema,
} from "@outer/gate/contracts/space"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import { and, desc, eq, gt, lt } from "drizzle-orm"
import { Clock, Data, Effect, Option, Schema } from "effect"
import {
  formatAppPairingCode,
  mintAppPairingCode,
  normalizeAppPairingCode,
} from "#outer/apps/pairing-code"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { followContextIdentity } from "#outer/database/context-identity-repository"
import { outerContextIdentities } from "#outer/database/context-identity-schema"
import { outerSharedSpaceInvites } from "#outer/database/shared-space-schema"
import { outerSpaceCurrentMemberships } from "#outer/database/space-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { spacesMatchingRef } from "#outer/spaces/permissions/space-permission-sources"
import {
  convergeDeclarations,
  SpaceRulesService,
} from "#outer/spaces/services/space-rules-service"
import { recordSpaceMemberAccess } from "#outer/spaces/space-member-access"
import { recordSpaceMembership } from "#outer/spaces/space-membership-stream"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  ownerDisplayNameOf,
  ownerFleetAddresses,
  ownerRoomComputers,
  roomComputerTargets,
  spaceDisplayMetaOf,
} from "#outer/spaces/shared-rooms/room-addresses"
import { purgeSharedSpaceSessionsForMember } from "#outer/spaces/shared-rooms/room-sessions"
import {
  getSharedSpaceRoomMember,
  listSharedSpaceRoomMembers,
  recordSharedSpaceRoomMember,
} from "#outer/spaces/shared-rooms/room-stream"

const RETAINED_AFTER_EXPIRY_MS = 7 * 24 * 60 * 60 * 1_000

export class SharedSpaceInviteError extends Data.TaggedError(
  "SharedSpaceInviteError",
)<{
  readonly code:
    | "not_found"
    | "forbidden"
    | "conflict"
    | "managed_policy"
    | "invite_invalid"
    | "invite_expired"
    | "invite_used"
    | "invite_spent"
  readonly message: string
  readonly cause?: unknown
}> {}

function inviteError(code: SharedSpaceInviteError["code"], message: string) {
  return new SharedSpaceInviteError({ code, message })
}

function inviteCodeHash(code: string) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((verifier) =>
      verifier.sha256(
        new TextEncoder().encode(
          canonicalJson({
            schemaVersion: "outer.shared-space-invite-code.v1",
            code: normalizeAppPairingCode(code),
          }),
        ),
      ),
    ),
    Effect.orDie,
  )
}

function resolveOwnedSpace(input: {
  readonly ownerPersonId: string
  readonly spaceRef: string
}) {
  return Effect.gen(function* () {
    const owned = (yield* spacesMatchingRef(input.spaceRef)).filter(
      (space) =>
        space.ownerPrincipalKind === "context_identity" &&
        space.ownerPrincipalId === input.ownerPersonId,
    )
    const space =
      owned.find((candidate) => candidate.slug === input.spaceRef) ??
      owned.find((candidate) => candidate.id === input.spaceRef)
    if (space === undefined) {
      return yield* inviteError(
        "not_found",
        `Space ${input.spaceRef} is not a Space you own.`,
      )
    }
    return space
  })
}

function enableGroupConversationIfDefault(input: {
  readonly ownerPersonId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const rulesStore = yield* Effect.serviceOption(SpaceRulesStore)
    const rulesService = yield* Effect.serviceOption(SpaceRulesService)
    if (Option.isNone(rulesStore) || Option.isNone(rulesService)) return
    const current = yield* rulesStore.value
      .current(input.spaceId)
      .pipe(Effect.orElseSucceed(() => null))
    if (current === null) return
    const plugins = current.file.plugins ?? []
    const coordinatorIndex = plugins.findIndex(
      (plugin) => plugin.id === "coordinator",
    )
    if (coordinatorIndex === -1) return
    const coordinator = plugins[coordinatorIndex]
    if (coordinator === undefined) return
    const existingConversation = coordinator.options?.conversation
    if (existingConversation === "group") return
    const updatedPlugins = plugins.map((plugin, index) =>
      index === coordinatorIndex
        ? {
            ...plugin,
            options: {
              ...plugin.options,
              conversation: "group",
            },
          }
        : plugin,
    )
    yield* rulesService.value
      .commit({
        personId: input.ownerPersonId,
        spaceId: input.spaceId,
        expectedVersionId: current.revision.versionId,
        rules: {
          ...current.file,
          plugins: updatedPlugins,
        },
        author: {
          kind: "system",
          reason: "shared-space:group-conversation",
        },
      })
      .pipe(Effect.ignore)
  })
}

export function createSharedSpaceInvite(input: {
  readonly ownerPersonId: string
  readonly spaceRef: string
  readonly body: SharedSpaceInviteCreateInput
  readonly requestOrigin?: string | null | undefined
}) {
  return Effect.gen(function* () {
    const space = yield* resolveOwnedSpace({
      ownerPersonId: input.ownerPersonId,
      spaceRef: input.spaceRef,
    })
    const managed = yield* Effect.serviceOption(ManagedPolicy)
    if (Option.isSome(managed)) {
      const { policy } = yield* managed.value.forSpaceId(space.id)
      const denied =
        policy === null ? undefined : managedSharingDenial(policy, false)
      if (denied !== undefined) {
        return yield* inviteError("managed_policy", denied)
      }
    }

    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const nowMs = yield* Clock.currentTimeMillis
    const nowIso = new Date(nowMs).toISOString()
    const expiresAt = new Date(
      nowMs + SHARED_SPACE_INVITE_LIFETIME_MS,
    ).toISOString()
    const pruneBefore = new Date(nowMs - RETAINED_AFTER_EXPIRY_MS).toISOString()
    const role: SharedSpaceRole = input.body.role ?? "contributor"
    const label = input.body.label?.trim() || null
    const inviteId = `space-invite:${yield* crypto.randomUUIDv4}`
    const rawCode = yield* mintAppPairingCode
    const formattedCode = formatAppPairingCode(rawCode)
    const codeHash = yield* inviteCodeHash(rawCode)

    yield* withSqliteTransaction(
      Effect.gen(function* () {
        yield* database.db
          .delete(outerSharedSpaceInvites)
          .where(lt(outerSharedSpaceInvites.expiresAt, pruneBefore))
        yield* database.db.insert(outerSharedSpaceInvites).values({
          inviteId,
          spaceId: space.id,
          ownerPersonId: input.ownerPersonId,
          role,
          label,
          codeHash,
          status: "waiting",
          wrongGuesses: 0,
          createdAt: nowIso,
          expiresAt,
          usedAt: null,
          joinedPersonId: null,
        })
      }),
      database,
    )

    const meta = yield* spaceDisplayMetaOf(space.id, space.slug)
    const ownerName = yield* ownerDisplayNameOf(input.ownerPersonId)
    const addresses = yield* ownerFleetAddresses({
      ownerPersonId: input.ownerPersonId,
      requestOrigin: input.requestOrigin,
    })
    const [here] = yield* ownerRoomComputers(input.ownerPersonId)
    const linked = here === undefined ? [] : roomComputerTargets(here)
    const primaryAddress = linked[0]?.url ?? null

    return {
      inviteId,
      spaceId: space.id,
      spaceSlug: space.slug,
      spaceName: meta.name,
      ownerName,
      role,
      code: formattedCode,
      addresses,
      inviteLink:
        primaryAddress === null
          ? null
          : formatSharedSpaceInviteLink({
              address: primaryAddress,
              code: formattedCode,
              alsoAt: linked.slice(1).map((target) => target.url),
              pin: linked.some((target) => target.tls !== undefined)
                ? (here?.certificate?.sha256 ?? null)
                : null,
            }),
      expiresAt,
    } satisfies SharedSpaceInviteCreated
  })
}

export function revokeSharedSpaceInvite(input: {
  readonly ownerPersonId: string
  readonly spaceRef: string
  readonly inviteId: string
}) {
  return Effect.gen(function* () {
    const space = yield* resolveOwnedSpace({
      ownerPersonId: input.ownerPersonId,
      spaceRef: input.spaceRef,
    })
    const database = yield* SqliteGatewayDatabase
    const existing = yield* database.db
      .select()
      .from(outerSharedSpaceInvites)
      .where(
        and(
          eq(outerSharedSpaceInvites.inviteId, input.inviteId),
          eq(outerSharedSpaceInvites.spaceId, space.id),
        ),
      )
      .get()
    if (existing === undefined) {
      return yield* inviteError("not_found", "Invite not found for this Space.")
    }
    yield* database.db
      .update(outerSharedSpaceInvites)
      .set({ status: "revoked" })
      .where(eq(outerSharedSpaceInvites.inviteId, input.inviteId))
    return { inviteId: input.inviteId, revoked: true as const }
  })
}

export function getSharedSpaceSharingOverview(input: {
  readonly ownerPersonId: string
  readonly spaceRef: string
}) {
  return Effect.gen(function* () {
    const space = yield* resolveOwnedSpace({
      ownerPersonId: input.ownerPersonId,
      spaceRef: input.spaceRef,
    })
    const database = yield* SqliteGatewayDatabase
    const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
    const roomMembers = yield* listSharedSpaceRoomMembers(database, space.id)
    const invites = yield* database.db
      .select()
      .from(outerSharedSpaceInvites)
      .where(
        and(
          eq(outerSharedSpaceInvites.spaceId, space.id),
          eq(outerSharedSpaceInvites.status, "waiting"),
          gt(outerSharedSpaceInvites.expiresAt, nowIso),
        ),
      )
      .orderBy(desc(outerSharedSpaceInvites.createdAt))
      .all()
    const meta = yield* spaceDisplayMetaOf(space.id, space.slug)
    const ownerName = yield* ownerDisplayNameOf(input.ownerPersonId)
    return {
      spaceId: space.id,
      spaceSlug: space.slug,
      spaceName: meta.name,
      ownerPersonId: input.ownerPersonId,
      ownerName,
      members: roomMembers.map(
        (member): SharedSpaceMember => ({
          personId: member.personId,
          displayName: member.displayName,
          role: member.role === "viewer" ? "viewer" : "contributor",
          status: member.status === "revoked" ? "revoked" : "active",
          joinedAt: member.joinedAt,
          updatedAt: member.updatedAt,
          roomPublicKeyPresent: member.roomPublicKey.length > 0,
        }),
      ),
      pendingInvites: invites.map((invite) => ({
        inviteId: invite.inviteId,
        role: invite.role === "viewer" ? "viewer" : "contributor",
        label: invite.label,
        createdAt: invite.createdAt,
        expiresAt: invite.expiresAt,
      })),
    } satisfies SharedSpaceSharingOverview
  })
}

export function redeemSharedSpaceInvite(input: {
  readonly body: SharedSpaceInviteRedeemInput
}) {
  return Effect.gen(function* () {
    const verifier = yield* FleetEd25519Verifier
    yield* contextMemberView(input.body.member).pipe(
      Effect.mapError(
        (cause) =>
          new SharedSpaceInviteError({
            code: "forbidden",
            message:
              "The joining person's identity is not validly signed by their first computer.",
            cause,
          }),
      ),
    )

    const database = yield* SqliteGatewayDatabase
    const nowMs = yield* Clock.currentTimeMillis
    const nowIso = new Date(nowMs).toISOString()
    const hash = yield* inviteCodeHash(input.body.code)

    const memberId = input.body.member.contextIdentityId
    const inviteOutcome = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const found = yield* database.db
          .select()
          .from(outerSharedSpaceInvites)
          .where(eq(outerSharedSpaceInvites.codeHash, hash))
          .get()
        if (found === undefined) {
          const liveInvites = yield* database.db
            .select()
            .from(outerSharedSpaceInvites)
            .where(
              and(
                eq(outerSharedSpaceInvites.status, "waiting"),
                gt(outerSharedSpaceInvites.expiresAt, nowIso),
              ),
            )
            .all()
          for (const live of liveInvites) {
            const nextGuesses = live.wrongGuesses + 1
            yield* database.db
              .update(outerSharedSpaceInvites)
              .set({
                wrongGuesses: nextGuesses,
                status:
                  nextGuesses >= SHARED_SPACE_INVITE_WRONG_GUESS_LIMIT
                    ? "spent"
                    : "waiting",
              })
              .where(eq(outerSharedSpaceInvites.inviteId, live.inviteId))
          }
          return {
            kind: "error" as const,
            code: "invite_invalid" as const,
            message: "That shared Space invite code is not valid.",
          }
        }
        if (found.status === "used") {
          return {
            kind: "error" as const,
            code: "invite_used" as const,
            message: "That shared Space invite code has already been used.",
          }
        }
        if (found.status === "spent") {
          return {
            kind: "error" as const,
            code: "invite_spent" as const,
            message:
              "That shared Space invite code was locked after too many wrong tries.",
          }
        }
        if (found.status === "revoked") {
          return {
            kind: "error" as const,
            code: "invite_invalid" as const,
            message: "That shared Space invite code was revoked.",
          }
        }
        if (found.expiresAt <= nowIso) {
          return {
            kind: "error" as const,
            code: "invite_expired" as const,
            message: "That shared Space invite code has expired.",
          }
        }
        if (memberId === found.ownerPersonId) {
          return {
            kind: "error" as const,
            code: "conflict" as const,
            message: "You already own this Space.",
          }
        }
        const claimed = yield* database.db
          .update(outerSharedSpaceInvites)
          .set({
            status: "used",
            usedAt: nowIso,
            joinedPersonId: memberId,
          })
          .where(
            and(
              eq(outerSharedSpaceInvites.inviteId, found.inviteId),
              eq(outerSharedSpaceInvites.status, "waiting"),
            ),
          )
          .returning({ inviteId: outerSharedSpaceInvites.inviteId })
          .get()
        if (claimed === undefined) {
          return {
            kind: "error" as const,
            code: "invite_used" as const,
            message: "That shared Space invite code has already been used.",
          }
        }
        return { kind: "valid" as const, invite: found }
      }),
      database,
    )
    if (inviteOutcome.kind === "error") {
      return yield* inviteError(inviteOutcome.code, inviteOutcome.message)
    }
    const redeemedInvite = inviteOutcome.invite

    const releaseClaimedInvite = database.db
      .update(outerSharedSpaceInvites)
      .set({
        status: "waiting",
        usedAt: null,
        joinedPersonId: null,
      })
      .where(
        and(
          eq(outerSharedSpaceInvites.inviteId, redeemedInvite.inviteId),
          eq(outerSharedSpaceInvites.status, "used"),
          eq(outerSharedSpaceInvites.joinedPersonId, memberId),
        ),
      )
      .pipe(Effect.ignore)

    const managed = yield* Effect.serviceOption(ManagedPolicy)
    if (Option.isSome(managed)) {
      const { policy } = yield* managed.value.forSpaceId(redeemedInvite.spaceId)
      const denied =
        policy === null
          ? undefined
          : managedSharingDenial(
              policy,
              yield* managed.value.isOrganizationMember(memberId),
            )
      if (denied !== undefined) {
        yield* releaseClaimedInvite
        return yield* inviteError("managed_policy", denied)
      }
    }

    const owner = personRef(redeemedInvite.ownerPersonId)
    const memberIdentityRef = personRef(memberId)
    const role: SharedSpaceRole =
      redeemedInvite.role === "viewer" ? "viewer" : "contributor"
    const displayName = input.body.displayName?.trim() || null

    yield* followContextIdentity(database, verifier, input.body.member).pipe(
      Effect.mapError(
        (cause) =>
          new SharedSpaceInviteError({
            code: "conflict",
            message: "Could not store the joining person's identity.",
            cause,
          }),
      ),
    )

    const spaceRepository = yield* SpaceRepository
    const existingMembership = yield* database.db
      .select({
        membershipId: outerSpaceCurrentMemberships.membershipId,
      })
      .from(outerSpaceCurrentMemberships)
      .where(
        and(
          eq(outerSpaceCurrentMemberships.spaceId, redeemedInvite.spaceId),
          eq(outerSpaceCurrentMemberships.principalKind, "context_identity"),
          eq(outerSpaceCurrentMemberships.principalId, memberId),
        ),
      )
      .get()

    if (existingMembership === undefined) {
      const membershipId = `space-membership:${redeemedInvite.spaceId}:${memberId}`
      const membership = yield* Schema.decodeUnknownEffect(
        SpaceMembershipSchema,
      )(
        {
          schemaVersion: SPACE_MEMBERSHIP_SCHEMA_VERSION,
          membershipId,
          space: { spaceId: redeemedInvite.spaceId },
          principal: memberIdentityRef,
          revision: 1,
          status: "active",
          createdAt: nowIso,
          updatedAt: nowIso,
          revokedAt: null,
        },
        { onExcessProperty: "error" },
      )
      yield* withSqliteTransaction(
        Effect.gen(function* () {
          yield* spaceRepository.appendMembership(membership, 0).pipe(
            Effect.mapError(
              (cause) =>
                new SharedSpaceInviteError({
                  code: "conflict",
                  message: cause.message,
                  cause,
                }),
            ),
          )
          yield* recordSpaceMembership({ owner, membership })
        }),
        database,
      )
    } else {
      const loaded = yield* spaceRepository.loadCurrentMembership(
        existingMembership.membershipId,
      )
      if (loaded.status !== "active") {
        yield* releaseClaimedInvite
        return yield* inviteError(
          "conflict",
          "This person's membership of the Space has ended and cannot be made again.",
        )
      }
      yield* recordSpaceMembership({ owner, membership: loaded })
    }

    const existingRoomMember = yield* getSharedSpaceRoomMember(database, {
      spaceId: redeemedInvite.spaceId,
      personId: memberId,
    })
    const nextRevision = (existingRoomMember?.revision ?? 0) + 1
    const joinedAt = existingRoomMember?.joinedAt ?? nowIso

    yield* recordSharedSpaceRoomMember({
      owner,
      spaceId: redeemedInvite.spaceId,
      member: input.body.member,
      displayName: displayName ?? existingRoomMember?.displayName ?? null,
      role,
      status: "active",
      roomPublicKey: input.body.roomPublicKey,
      revision: nextRevision,
      joinedAt,
      updatedAt: nowIso,
    })

    yield* recordSpaceMemberAccess({
      ownerId: redeemedInvite.ownerPersonId,
      spaceId: redeemedInvite.spaceId,
      memberId,
      paused: false,
    })

    yield* enableGroupConversationIfDefault({
      ownerPersonId: redeemedInvite.ownerPersonId,
      spaceId: redeemedInvite.spaceId,
    })
    yield* convergeDeclarations(redeemedInvite.spaceId).pipe(Effect.ignore)

    const spaceRow = yield* resolveOwnedSpace({
      ownerPersonId: redeemedInvite.ownerPersonId,
      spaceRef: redeemedInvite.spaceId,
    })
    const meta = yield* spaceDisplayMetaOf(spaceRow.id, spaceRow.slug)
    const ownerName = yield* ownerDisplayNameOf(redeemedInvite.ownerPersonId)
    const computers = yield* ownerRoomComputers(redeemedInvite.ownerPersonId)
    const computer = yield* (yield* LocalComputerIdentity).current()

    return {
      spaceId: spaceRow.id,
      spaceSlug: spaceRow.slug,
      spaceName: meta.name,
      ownerPersonId: redeemedInvite.ownerPersonId,
      ownerName,
      role,
      computers,
      computerId: computer.computerId,
      joinedAt,
    } satisfies SharedSpaceInviteRedeemed
  })
}

export function updateSharedSpaceMember(input: {
  readonly ownerPersonId: string
  readonly spaceRef: string
  readonly memberPersonId: string
  readonly body: SharedSpaceMemberUpdateInput
}) {
  return Effect.gen(function* () {
    const space = yield* resolveOwnedSpace({
      ownerPersonId: input.ownerPersonId,
      spaceRef: input.spaceRef,
    })
    const database = yield* SqliteGatewayDatabase
    const existing = yield* getSharedSpaceRoomMember(database, {
      spaceId: space.id,
      personId: input.memberPersonId,
    })
    if (existing === undefined) {
      return yield* inviteError(
        "not_found",
        "That person is not a guest member of this Space.",
      )
    }

    const identityRow = yield* database.db
      .select({ identityJson: outerContextIdentities.identityJson })
      .from(outerContextIdentities)
      .where(eq(outerContextIdentities.contextIdentityId, input.memberPersonId))
      .get()
    if (identityRow === undefined) {
      return yield* inviteError(
        "not_found",
        "The member's identity record is not held on this computer.",
      )
    }
    const memberIdentity = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(ContextIdentitySchema),
    )(identityRow.identityJson)

    const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
    const nextRole: SharedSpaceRole =
      input.body.role ?? (existing.role === "viewer" ? "viewer" : "contributor")
    const nextStatus: SharedSpaceMemberStatus =
      input.body.access ??
      (existing.status === "revoked" ? "revoked" : "active")
    if (nextStatus === "active" && existing.status !== "active") {
      const managed = yield* Effect.serviceOption(ManagedPolicy)
      if (Option.isSome(managed)) {
        const { policy } = yield* managed.value.forSpaceId(space.id)
        const denied =
          policy === null
            ? undefined
            : managedSharingDenial(
                policy,
                yield* managed.value.isOrganizationMember(input.memberPersonId),
              )
        if (denied !== undefined) {
          return yield* inviteError("managed_policy", denied)
        }
      }
    }
    const nextRevision = existing.revision + 1

    yield* recordSharedSpaceRoomMember({
      owner: personRef(input.ownerPersonId),
      spaceId: space.id,
      member: memberIdentity,
      displayName: existing.displayName,
      role: nextRole,
      status: nextStatus,
      roomPublicKey: existing.roomPublicKey,
      revision: nextRevision,
      joinedAt: existing.joinedAt,
      updatedAt: nowIso,
    })

    yield* recordSpaceMemberAccess({
      ownerId: input.ownerPersonId,
      spaceId: space.id,
      memberId: input.memberPersonId,
      paused: nextStatus === "revoked",
    })

    if (nextStatus === "revoked") {
      yield* purgeSharedSpaceSessionsForMember({
        spaceId: space.id,
        memberPersonId: input.memberPersonId,
      })
    }

    return {
      personId: input.memberPersonId,
      displayName: existing.displayName,
      role: nextRole,
      status: nextStatus,
      joinedAt: existing.joinedAt,
      updatedAt: nowIso,
      roomPublicKeyPresent: existing.roomPublicKey.length > 0,
    } satisfies SharedSpaceMember
  })
}

export function leaveSharedSpaceRoom(input: {
  readonly spaceId: string
  readonly ownerPersonId: string
  readonly memberPersonId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const existing = yield* getSharedSpaceRoomMember(database, {
      spaceId: input.spaceId,
      personId: input.memberPersonId,
    })
    if (existing !== undefined && existing.status === "active") {
      const identityRow = yield* database.db
        .select({ identityJson: outerContextIdentities.identityJson })
        .from(outerContextIdentities)
        .where(
          eq(outerContextIdentities.contextIdentityId, input.memberPersonId),
        )
        .get()
      if (identityRow !== undefined) {
        const memberIdentity = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(ContextIdentitySchema),
        )(identityRow.identityJson)
        const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
        yield* recordSharedSpaceRoomMember({
          owner: personRef(input.ownerPersonId),
          spaceId: input.spaceId,
          member: memberIdentity,
          displayName: existing.displayName,
          role: existing.role === "viewer" ? "viewer" : "contributor",
          status: "revoked",
          roomPublicKey: existing.roomPublicKey,
          revision: existing.revision + 1,
          joinedAt: existing.joinedAt,
          updatedAt: nowIso,
        }).pipe(Effect.ignore)
        yield* recordSpaceMemberAccess({
          ownerId: input.ownerPersonId,
          spaceId: input.spaceId,
          memberId: input.memberPersonId,
          paused: true,
        }).pipe(Effect.ignore)
      }
    }
    yield* purgeSharedSpaceSessionsForMember({
      spaceId: input.spaceId,
      memberPersonId: input.memberPersonId,
    })
    return { left: true as const }
  })
}
