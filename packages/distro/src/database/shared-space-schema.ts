import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"

export const outerSharedSpaceInvites = sqliteTable(
  "outer_shared_space_invites",
  {
    inviteId: text("invite_id").primaryKey(),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    ownerPersonId: text("owner_person_id").notNull(),
    role: text("role").notNull(),
    label: text("label"),
    codeHash: text("code_hash").notNull(),
    status: text("status").notNull(),
    wrongGuesses: integer("wrong_guesses").notNull().default(0),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
    joinedPersonId: text("joined_person_id"),
  },
  (table) => [
    uniqueIndex("outer_shared_space_invites_code_hash_uidx").on(table.codeHash),
    index("outer_shared_space_invites_space_status_idx").on(
      table.spaceId,
      table.status,
    ),
    check(
      "outer_shared_space_invites_role_check",
      sql`${table.role} IN ('contributor', 'viewer')`,
    ),
    check(
      "outer_shared_space_invites_status_check",
      sql`${table.status} IN ('waiting', 'used', 'revoked', 'spent')`,
    ),
    check(
      "outer_shared_space_invites_wrong_guesses_check",
      sql`${table.wrongGuesses} >= 0`,
    ),
  ],
)

export const outerSharedSpaceRoomMembers = sqliteTable(
  "outer_shared_space_room_members",
  {
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    personId: text("person_id").notNull(),
    displayName: text("display_name"),
    role: text("role").notNull(),
    status: text("status").notNull(),
    roomPublicKey: text("room_public_key").notNull(),
    revision: integer("revision").notNull(),
    joinedAt: text("joined_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outer_shared_space_room_members_pk",
      columns: [table.spaceId, table.personId],
    }),
    index("outer_shared_space_room_members_person_idx").on(
      table.personId,
      table.status,
    ),
    check(
      "outer_shared_space_room_members_role_check",
      sql`${table.role} IN ('contributor', 'viewer')`,
    ),
    check(
      "outer_shared_space_room_members_status_check",
      sql`${table.status} IN ('active', 'revoked')`,
    ),
    check(
      "outer_shared_space_room_members_revision_check",
      sql`${table.revision} >= 1`,
    ),
  ],
)

export const outerSharedSpaceSessions = sqliteTable(
  "outer_shared_space_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    kind: text("kind").notNull(),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    ownerPersonId: text("owner_person_id").notNull(),
    memberPersonId: text("member_person_id").notNull(),
    roomPublicKey: text("room_public_key").notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    consumedAt: text("consumed_at"),
  },
  (table) => [
    index("outer_shared_space_sessions_member_idx").on(
      table.spaceId,
      table.memberPersonId,
    ),
    index("outer_shared_space_sessions_expiry_idx").on(table.expiresAt),
    check(
      "outer_shared_space_sessions_kind_check",
      sql`${table.kind} IN ('http', 'socket_ticket')`,
    ),
  ],
)

export const outerSharedSpaceProofNonces = sqliteTable(
  "outer_shared_space_proof_nonces",
  {
    roomPublicKey: text("room_public_key").notNull(),
    nonce: text("nonce").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outer_shared_space_proof_nonces_pk",
      columns: [table.roomPublicKey, table.nonce],
    }),
    index("outer_shared_space_proof_nonces_expiry_idx").on(table.expiresAt),
  ],
)

export const outerJoinedRemoteSpaces = sqliteTable(
  "outer_joined_remote_spaces",
  {
    personId: text("person_id").notNull(),
    spaceId: text("space_id").notNull(),
    localSlug: text("local_slug").notNull(),
    remoteSlug: text("remote_slug").notNull(),
    name: text("name").notNull(),
    ownerPersonId: text("owner_person_id").notNull(),
    ownerName: text("owner_name"),
    role: text("role").notNull(),
    status: text("status").notNull(),
    addressesJson: text("addresses_json").notNull(),
    roomPublicKey: text("room_public_key").notNull(),
    roomPrivateKey: text("room_private_key").notNull(),
    joinedAt: text("joined_at").notNull(),
    lastSyncedAt: text("last_synced_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outer_joined_remote_spaces_pk",
      columns: [table.personId, table.spaceId],
    }),
    uniqueIndex("outer_joined_remote_spaces_person_slug_uidx").on(
      table.personId,
      table.localSlug,
    ),
    check(
      "outer_joined_remote_spaces_role_check",
      sql`${table.role} IN ('contributor', 'viewer')`,
    ),
    check(
      "outer_joined_remote_spaces_status_check",
      sql`${table.status} IN ('connected', 'offline', 'revoked')`,
    ),
  ],
)

export const sharedSpaceTables = {
  outerSharedSpaceInvites,
  outerSharedSpaceRoomMembers,
  outerSharedSpaceSessions,
  outerSharedSpaceProofNonces,
  outerJoinedRemoteSpaces,
} as const
