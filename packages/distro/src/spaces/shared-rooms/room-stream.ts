import {
  ContextIdentitySchema,
  type ContextIdentity,
  type ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import {
  SharedSpaceMemberStatusSchema,
  SharedSpaceRoleSchema,
  type SharedSpaceMemberStatus,
  type SharedSpaceRole,
} from "@outer/gate/contracts/shared-spaces"
import { webCryptoFleetEd25519Verifier } from "@outer/gate/gateway-registry-crypto"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, sql } from "drizzle-orm"
import { Effect, PubSub, Schema } from "effect"
import { followContextIdentity } from "#outer/database/context-identity-repository"
import { outerSharedSpaceRoomMembers } from "#outer/database/shared-space-schema"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  journalPersistence,
  journalReadableRecordSchemaVersions,
  journalSpaceScope,
  type JournalPersistenceError,
  type JournalEntry,
  journalRefusal,
  rejectedJournalEntry,
} from "#outer/journal/entry"
import { readJournalEntriesNow } from "#outer/journal/record-reads"
import { outerRecords } from "#outer/lead/records-schema"
import { Journal } from "#outer/journal/journal"
import { defineJournalKind } from "#outer/journal/registry"
import { readSpaceIdentity } from "#outer/spaces/space-identity"

const SPACE_ROOM_MEMBER_SET = "space.room.member.set"

const SpaceRoomMemberSetSchema = Schema.Struct({
  spaceId: Schema.NonEmptyString,
  member: ContextIdentitySchema,
  displayName: Schema.NullOr(Schema.String),
  role: SharedSpaceRoleSchema,
  status: SharedSpaceMemberStatusSchema,
  roomPublicKey: Schema.NonEmptyString,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  joinedAt: Schema.NonEmptyString,
  updatedAt: Schema.NonEmptyString,
})
type RoomMemberChangeEvent = {
  readonly spaceId: string
  readonly personId: string
  readonly role: SharedSpaceRole
  readonly status: SharedSpaceMemberStatus
  readonly roomPublicKey: string
  readonly revision: number
}

const roomMemberChangeHubs = new WeakMap<
  object,
  PubSub.PubSub<RoomMemberChangeEvent>
>()

export function openRoomMemberChanges(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const held = roomMemberChangeHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<RoomMemberChangeEvent>()
    const raced = roomMemberChangeHubs.get(database.db)
    if (raced !== undefined) return raced
    roomMemberChangeHubs.set(database.db, hub)
    return hub
  })
}

type RoomMemberSet = typeof SpaceRoomMemberSetSchema.Type

const isOwnersMemberChange = (
  entry: JournalEntry,
  ownerId: string,
  value: RoomMemberSet,
) =>
  entry.writtenBy.owner.kind === "context_identity" &&
  entry.writtenBy.owner.contextIdentityId === ownerId &&
  entry.author.kind === "person" &&
  entry.author.person.contextIdentityId === ownerId &&
  value.member.contextIdentityId !== ownerId

// Keep the highest membership revision. Equal revisions retain the first change
// in the lead's order, including after an optimistic local write moves.
function refoldRoomMember(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
  subject: string,
  candidate?: RoomMemberSet,
): Effect.Effect<void, JournalPersistenceError> {
  return Effect.gen(function* () {
    const prefix = "space-room-member:"
    if (!subject.startsWith(prefix)) return
    const personId = subject.slice(prefix.length)
    const space = yield* readSpaceIdentity(database, spaceId)
    if (space?.ownerKind !== "context_identity") return
    const existing = yield* getSharedSpaceRoomMember(database, {
      spaceId,
      personId,
    })
    let winner: RoomMemberSet | undefined
    let joinedAt: string | undefined
    if (
      candidate !== undefined &&
      existing !== undefined &&
      existing.joinedAt === candidate.joinedAt &&
      existing.revision !== candidate.revision
    ) {
      if (existing.revision > candidate.revision) return
      winner = candidate
      joinedAt = existing.joinedAt
    } else {
      const entries = yield* readJournalEntriesNow({
        database,
        scope: journalSpaceScope(spaceId),
        groups: ["configuration"],
        subject,
        recordSchemaVersions: journalReadableRecordSchemaVersions(
          SPACE_ROOM_MEMBER_SET,
          1,
        ),
      })
      for (const entry of entries) {
        const value = yield* Schema.decodeUnknownEffect(
          SpaceRoomMemberSetSchema,
        )(entry.value)
        if (
          value.spaceId !== spaceId ||
          value.member.contextIdentityId !== personId ||
          !isOwnersMemberChange(entry, space.ownerId, value)
        )
          continue
        joinedAt ??= value.joinedAt
        if (winner === undefined || value.revision > winner.revision)
          winner = value
      }
    }
    let change: RoomMemberChangeEvent
    if (winner === undefined || joinedAt === undefined) {
      if (existing === undefined) return
      yield* database.db
        .delete(outerSharedSpaceRoomMembers)
        .where(
          and(
            eq(outerSharedSpaceRoomMembers.spaceId, spaceId),
            eq(outerSharedSpaceRoomMembers.personId, personId),
          ),
        )
        .run()
      change = {
        spaceId,
        personId,
        revision: existing.revision,
        status: "revoked",
        role: yield* Schema.decodeUnknownEffect(SharedSpaceRoleSchema)(
          existing.role,
        ),
        roomPublicKey: existing.roomPublicKey,
      }
    } else {
      const { role, status, revision, roomPublicKey, updatedAt, displayName } =
        winner
      if (
        existing !== undefined &&
        existing.role === role &&
        existing.status === status &&
        existing.revision === revision &&
        existing.roomPublicKey === roomPublicKey &&
        existing.updatedAt === updatedAt &&
        existing.displayName === displayName &&
        existing.joinedAt === joinedAt
      )
        return
      const values = {
        role,
        status,
        revision,
        roomPublicKey,
        updatedAt,
        displayName,
        joinedAt,
      }
      yield* database.db
        .insert(outerSharedSpaceRoomMembers)
        .values({ spaceId, personId, ...values })
        .onConflictDoUpdate({
          target: [
            outerSharedSpaceRoomMembers.spaceId,
            outerSharedSpaceRoomMembers.personId,
          ],
          set: values,
        })
        .run()
      change = { spaceId, personId, role, status, revision, roomPublicKey }
    }
    const hub = yield* openRoomMemberChanges(database)
    yield* afterSqliteTransactionCommit(
      PubSub.publish(hub, change).pipe(Effect.asVoid),
      database,
      `space-room-member:${spaceId}:${personId}`,
    )
  }).pipe(
    Effect.mapError(
      journalPersistence(
        "The Space's room membership history could not be read or applied.",
      ),
    ),
  )
}

// The membership command id is keyed by member and membership revision. Computers
// from before canonical replay may have materialized different attempts at that
// same command. Start with the room members, then seek only their records.
export function repairSharedRoomOrder(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const conflicts = yield* database.db.all<{
      spaceId: string
      subject: string
    }>(sql`
      select m.space_id as spaceId, 'space-room-member:' || m.person_id as subject
      from ${outerSharedSpaceRoomMembers} m
      where exists (
        select 1 from ${outerRecords} r
        where r.scope_kind='space' and r.scope_identity_id=m.space_id
          and r.record_ref='space-room-member:' || m.person_id and r.record_family='configuration'
          and r.record_schema_version=${spaceRoomMemberSetKind.recordSchemaVersion}
        group by r.command_id having count(*)>1
      )`)
    for (const member of conflicts)
      yield* withSqliteTransaction(
        refoldRoomMember(database, member.spaceId, member.subject),
        database,
      )
  }).pipe(
    Effect.mapError(
      journalPersistence(
        "The shared Space's conflicting membership records could not be repaired.",
      ),
    ),
  )
}

export const spaceRoomMemberSetKind = defineJournalKind({
  kind: SPACE_ROOM_MEMBER_SET,
  version: 1,
  group: "configuration",
  scope: "space",
  disclosure: "private",
  consumer:
    "The room membership, role (contributor or viewer), public key and active/revoked status of an external person invited into a shared Space, replicated across the Space owner's computers so any computer in the owner's fleet can authenticate the guest and enforce role and revocation immediately.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding a shared Space enforces the guest's current role, public key and revocation status even when the computer that invited or updated the guest is away.",
  },
  schema: SpaceRoomMemberSetSchema,
  subject: (value) =>
    Effect.succeed(`space-room-member:${value.member.contextIdentityId}`),
  validate: ({ entry, value }) =>
    Effect.gen(function* () {
      if (
        entry.author.kind !== "person" ||
        entry.writtenBy.owner.kind !== "context_identity" ||
        entry.author.person.contextIdentityId !==
          entry.writtenBy.owner.contextIdentityId
      )
        return yield* journalRefusal(
          "domain_refused",
          "Only a Space's owner manages room members of their Space.",
        )
      if (
        entry.scope.kind !== "space" ||
        entry.scope.space.spaceId !== value.spaceId ||
        entry.changes.length !== 0 ||
        entry.content.length !== 0 ||
        entry.stream !== null
      )
        return yield* journalRefusal(
          "invalid_entry",
          "A Space room member record belongs to that Space's own scope and carries nothing else.",
        )
      if (
        value.member.contextIdentityId ===
        entry.writtenBy.owner.contextIdentityId
      )
        return yield* journalRefusal(
          "domain_refused",
          "A Space's owner is not recorded as a guest room member.",
        )
      return yield* contextMemberView(value.member).pipe(
        Effect.asVoid,
        Effect.mapError((cause) =>
          journalRefusal(
            "domain_refused",
            "The room member's identity is not signed from the member's own first computer.",
            cause,
          ),
        ),
      )
    }),
  summary: ({ value }) =>
    value.status === "active"
      ? `Set ${value.displayName ?? value.member.contextIdentityId} as ${value.role} in the shared Space.`
      : `Revoked ${value.displayName ?? value.member.contextIdentityId}'s room access to the shared Space.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const space = yield* readSpaceIdentity(database, value.spaceId).pipe(
        Effect.mapError(
          journalPersistence("The shared Space could not be read."),
        ),
      )
      if (space === undefined)
        return yield* journalRefusal(
          "awaits_record",
          "The room member's Space has not reached this computer.",
        )
      if (
        space.ownerKind !== "context_identity" ||
        !isOwnersMemberChange(entry, space.ownerId, value)
      )
        return yield* rejectedJournalEntry(
          entry.entryId,
          "Only a Space's owner manages room members of their Space.",
        )

      yield* followContextIdentity(
        database,
        webCryptoFleetEd25519Verifier,
        value.member,
      ).pipe(
        Effect.mapError(
          journalPersistence("The room member's identity could not be kept."),
        ),
      )

      return yield* refoldRoomMember(
        database,
        value.spaceId,
        entry.subject,
        value,
      )
    }),
  orderChanged: (database, place) =>
    refoldRoomMember(database, place.scopeIdentityId, place.recordRef),
  resetFold: (database) =>
    database.db
      .delete(outerSharedSpaceRoomMembers)
      .pipe(
        Effect.asVoid,
        Effect.mapError(
          journalPersistence("The Space room members could not be cleared."),
        ),
      ),
})

export function recordSharedSpaceRoomMember(input: {
  readonly owner: ContextIdentityRef
  readonly spaceId: string
  readonly member: ContextIdentity
  readonly displayName: string | null
  readonly role: SharedSpaceRole
  readonly status: SharedSpaceMemberStatus
  readonly roomPublicKey: string
  readonly revision: number
  readonly joinedAt: string
  readonly updatedAt: string
}) {
  return Effect.gen(function* () {
    const value = yield* spaceRoomMemberSetKind.encode({
      spaceId: input.spaceId,
      member: input.member,
      displayName: input.displayName,
      role: input.role,
      status: input.status,
      roomPublicKey: input.roomPublicKey,
      revision: input.revision,
      joinedAt: input.joinedAt,
      updatedAt: input.updatedAt,
    })
    return yield* (yield* Journal).commit({
      owner: input.owner,
      spaceId: input.spaceId,
      kind: SPACE_ROOM_MEMBER_SET,
      subject: `space-room-member:${input.member.contextIdentityId}`,
      idempotencyKey: `revision:${input.revision}`,
      input: value,
      author: { kind: "person", personId: input.owner.contextIdentityId },
      decide: Effect.succeed([
        {
          kind: spaceRoomMemberSetKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}

export function getSharedSpaceRoomMember(
  database: SqliteGatewayDatabaseService,
  input: { readonly spaceId: string; readonly personId: string },
) {
  return database.db
    .select()
    .from(outerSharedSpaceRoomMembers)
    .where(
      and(
        eq(outerSharedSpaceRoomMembers.spaceId, input.spaceId),
        eq(outerSharedSpaceRoomMembers.personId, input.personId),
      ),
    )
    .get()
}

export function listSharedSpaceRoomMembers(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return database.db
    .select()
    .from(outerSharedSpaceRoomMembers)
    .where(eq(outerSharedSpaceRoomMembers.spaceId, spaceId))
    .all()
}

export function isSharedSpaceRoomMember(
  database: SqliteGatewayDatabaseService,
  input: { readonly spaceId: string; readonly personId: string },
) {
  return getSharedSpaceRoomMember(database, input).pipe(
    Effect.map((row) => row !== undefined),
  )
}
