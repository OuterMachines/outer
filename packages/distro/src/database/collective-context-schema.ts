import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const outerCollectiveContexts = sqliteTable(
  "outer_collective_contexts",
  {
    collectiveContextId: text("collective_context_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    status: text("status").notNull(),
    contextJson: text("context_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "outer_collective_contexts_schema_check",
      sql`${table.schemaVersion} = 'collective-context.v1'`,
    ),
    check(
      "outer_collective_contexts_id_check",
      sql`length(${table.collectiveContextId}) = 56 AND substr(${table.collectiveContextId}, 1, 4) = 'col_' AND substr(${table.collectiveContextId}, 5) NOT GLOB '*[^a-z2-7]*'`,
    ),
    check(
      "outer_collective_contexts_status_check",
      sql`${table.status} IN ('active', 'suspended', 'revoked')`,
    ),
  ],
)

export const outerCollectiveGateways = sqliteTable(
  "outer_collective_gateways",
  {
    collectiveContextId: text("collective_context_id").notNull(),
    computerId: text("computer_id").notNull(),
    adminEnrolled: integer("admin_enrolled", { mode: "boolean" }),
    adminSignedAt: text("admin_signed_at"),
    adminSignature: text("admin_signature"),
    gatewayEnrolled: integer("gateway_enrolled", { mode: "boolean" }),
    gatewaySignedAt: text("gateway_signed_at"),
    gatewaySignature: text("gateway_signature"),
    ownedSince: text("owned_since"),
    endedAt: text("ended_at"),
  },
  (table) => [
    primaryKey({
      name: "outer_collective_gateways_pk",
      columns: [table.collectiveContextId, table.computerId],
    }),
    foreignKey({
      name: "outer_collective_gateways_collective_fk",
      columns: [table.collectiveContextId],
      foreignColumns: [outerCollectiveContexts.collectiveContextId],
    }).onDelete("restrict"),
  ],
)

export const outerCollectivePolicies = sqliteTable(
  "outer_collective_policies",
  {
    collectiveContextId: text("collective_context_id").notNull(),
    policyJson: text("policy_json").notNull(),
    signedAt: text("signed_at").notNull(),
    signature: text("signature").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outer_collective_policies_pk",
      columns: [table.collectiveContextId],
    }),
    foreignKey({
      name: "outer_collective_policies_collective_fk",
      columns: [table.collectiveContextId],
      foreignColumns: [outerCollectiveContexts.collectiveContextId],
    }).onDelete("restrict"),
  ],
)

export const outerCollectiveMemberships = sqliteTable(
  "outer_collective_memberships",
  {
    membershipId: text("membership_id").primaryKey(),
    collectiveContextId: text("collective_context_id").notNull(),
    memberContextIdentityId: text("member_context_identity_id").notNull(),
    status: text("status").notNull(),
    admin: integer("admin", { mode: "boolean" }).notNull(),
    joinedAt: text("joined_at").notNull(),
    leftAt: text("left_at"),
  },
  (table) => [
    foreignKey({
      name: "outer_collective_memberships_collective_fk",
      columns: [table.collectiveContextId],
      foreignColumns: [outerCollectiveContexts.collectiveContextId],
    }).onDelete("restrict"),
    uniqueIndex("outer_collective_memberships_joined_member_uidx")
      .on(table.collectiveContextId, table.memberContextIdentityId)
      .where(sql`${table.status} = 'joined'`),
    uniqueIndex("outer_collective_memberships_membership_collective_uidx").on(
      table.membershipId,
      table.collectiveContextId,
    ),
    index("outer_collective_memberships_member_idx").on(
      table.memberContextIdentityId,
      table.status,
    ),
    check(
      "outer_collective_memberships_status_check",
      sql`${table.status} IN ('joined', 'left')`,
    ),
    check(
      "outer_collective_memberships_lifecycle_check",
      sql`(${table.status} = 'joined' AND ${table.leftAt} IS NULL) OR (${table.status} = 'left' AND ${table.leftAt} IS NOT NULL AND ${table.admin} = 0)`,
    ),
  ],
)

export const outerCollectiveInvites = sqliteTable(
  "outer_collective_invites",
  {
    inviteId: text("invite_id").primaryKey(),
    collectiveContextId: text("collective_context_id").notNull(),
    inviteeContextIdentityId: text("invitee_context_identity_id").notNull(),
    inviterContextIdentityId: text("inviter_context_identity_id").notNull(),
    recordJson: text("record_json").notNull(),
    invitedAt: text("invited_at").notNull(),
    issuedEntryId: text("issued_entry_id").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_collective_invites_collective_fk",
      columns: [table.collectiveContextId],
      foreignColumns: [outerCollectiveContexts.collectiveContextId],
    }).onDelete("restrict"),
    index("outer_collective_invites_invitee_idx").on(
      table.inviteeContextIdentityId,
    ),
    index("outer_collective_invites_collective_idx").on(
      table.collectiveContextId,
    ),
  ],
)
