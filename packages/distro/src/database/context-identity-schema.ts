import { outerUsers } from "#outer/database/sign-in-schema"
import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const outerContextIdentities = sqliteTable(
  "outer_context_identities",
  {
    contextIdentityId: text("context_identity_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    contextKind: text("context_kind").notNull(),
    identityJson: text("identity_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "outer_context_identities_schema_version_check",
      sql`${table.schemaVersion} = 'context-identity.v2'`,
    ),
    check(
      "outer_context_identities_kind_check",
      sql`${table.contextKind} = 'person_context'`,
    ),
    check(
      "outer_context_identities_id_check",
      sql`length(${table.contextIdentityId}) = 56 AND substr(${table.contextIdentityId}, 1, 4) = 'ctx_' AND substr(${table.contextIdentityId}, 5) NOT GLOB '*[^a-z2-7]*'`,
    ),
  ],
)

export const outerLocalAuthContextBindings = sqliteTable(
  "outer_local_auth_context_bindings",
  {
    localAuthBindingRef: text("local_auth_binding_ref").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    localAuthUserId: text("local_auth_user_id").notNull(),
    contextIdentityId: text("context_identity_id").notNull(),
    generation: integer("generation").notNull(),
    status: text("status").notNull(),
    previousLocalAuthBindingRef: text("previous_local_auth_binding_ref"),
    bindingJson: text("binding_json").notNull(),
    boundAt: text("bound_at").notNull(),
    endedAt: text("ended_at"),
  },
  (table) => [
    foreignKey({
      name: "outer_local_auth_context_bindings_user_fk",
      columns: [table.localAuthUserId],
      foreignColumns: [outerUsers.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_local_auth_context_bindings_identity_fk",
      columns: [table.contextIdentityId],
      foreignColumns: [outerContextIdentities.contextIdentityId],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_local_auth_context_bindings_previous_fk",
      columns: [table.previousLocalAuthBindingRef],
      foreignColumns: [table.localAuthBindingRef],
    }).onDelete("restrict"),
    uniqueIndex("outer_local_auth_context_bindings_user_generation_uidx").on(
      table.localAuthUserId,
      table.generation,
    ),
    uniqueIndex("outer_local_auth_context_bindings_active_user_uidx")
      .on(table.localAuthUserId)
      .where(sql`${table.status} = 'active'`),
    index("outer_local_auth_context_bindings_identity_status_idx").on(
      table.contextIdentityId,
      table.status,
    ),
    check(
      "outer_local_auth_context_bindings_schema_version_check",
      sql`${table.schemaVersion} = 'local-auth-context-binding.v1'`,
    ),
    check(
      "outer_local_auth_context_bindings_generation_check",
      sql`${table.generation} >= 1`,
    ),
    check(
      "outer_local_auth_context_bindings_status_check",
      sql`${table.status} IN ('active', 'superseded', 'revoked')`,
    ),
    check(
      "outer_local_auth_context_bindings_lifecycle_check",
      sql`(
        (${table.status} = 'active' AND ${table.endedAt} IS NULL)
        OR (${table.status} IN ('superseded', 'revoked') AND ${table.endedAt} IS NOT NULL)
      )`,
    ),
    check(
      "outer_local_auth_context_bindings_predecessor_check",
      sql`(
        (${table.generation} = 1 AND ${table.previousLocalAuthBindingRef} IS NULL)
        OR (${table.generation} > 1 AND ${table.previousLocalAuthBindingRef} IS NOT NULL)
      )`,
    ),
  ],
)

export const outerIdentityLocationBindings = sqliteTable(
  "outer_identity_location_bindings",
  {
    bindingId: text("binding_id").primaryKey(),
    contextIdentityId: text("context_identity_id").notNull(),
    schemaVersion: text("schema_version").notNull(),
    generation: integer("generation").notNull(),
    locationKind: text("location_kind").notNull(),
    localAuthBindingRef: text("local_auth_binding_ref"),
    status: text("status").notNull(),
    previousBindingId: text("previous_binding_id"),
    bindingJson: text("binding_json").notNull(),
    boundAt: text("bound_at").notNull(),
    authoritativeAt: text("authoritative_at"),
    endedAt: text("ended_at"),
  },
  (table) => [
    foreignKey({
      name: "outer_identity_location_bindings_identity_fk",
      columns: [table.contextIdentityId],
      foreignColumns: [outerContextIdentities.contextIdentityId],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_identity_location_bindings_local_auth_binding_fk",
      columns: [table.localAuthBindingRef],
      foreignColumns: [outerLocalAuthContextBindings.localAuthBindingRef],
    }).onDelete("restrict"),
    uniqueIndex("outer_identity_location_bindings_identity_generation_uidx").on(
      table.contextIdentityId,
      table.generation,
    ),
    uniqueIndex("outer_identity_location_bindings_authoritative_uidx")
      .on(table.contextIdentityId)
      .where(sql`${table.status} = 'authoritative'`),
    uniqueIndex("outer_identity_location_bindings_pending_uidx")
      .on(table.contextIdentityId)
      .where(sql`${table.status} = 'pending'`),
    index("outer_identity_location_bindings_identity_generation_idx").on(
      table.contextIdentityId,
      table.generation,
    ),
    check(
      "outer_identity_location_bindings_schema_version_check",
      sql`${table.schemaVersion} = 'identity-location-binding.v1'`,
    ),
    check(
      "outer_identity_location_bindings_generation_check",
      sql`${table.generation} >= 1`,
    ),
    check(
      "outer_identity_location_bindings_location_kind_check",
      sql`${table.locationKind} IN ('local', 'remote')`,
    ),
    check(
      "outer_identity_location_bindings_local_auth_ref_check",
      sql`(
        (${table.locationKind} = 'local' AND ${table.localAuthBindingRef} IS NOT NULL)
        OR (${table.locationKind} = 'remote' AND ${table.localAuthBindingRef} IS NULL)
      )`,
    ),
    check(
      "outer_identity_location_bindings_status_check",
      sql`${table.status} IN ('pending', 'authoritative', 'superseded', 'revoked', 'compromised')`,
    ),
    check(
      "outer_identity_location_bindings_lifecycle_check",
      sql`(
        (${table.status} = 'pending' AND ${table.authoritativeAt} IS NULL AND ${table.endedAt} IS NULL)
        OR (${table.status} = 'authoritative' AND ${table.authoritativeAt} IS NOT NULL AND ${table.endedAt} IS NULL)
        OR (${table.status} IN ('superseded', 'revoked', 'compromised') AND ${table.endedAt} IS NOT NULL)
      )`,
    ),
  ],
)

export const outerRemoteTransportCredentials = sqliteTable(
  "outer_remote_transport_credentials",
  {
    credentialId: text("credential_id").primaryKey(),
    bindingId: text("binding_id").notNull(),
    contextIdentityId: text("context_identity_id").notNull(),
    inboundCredentialHash: text("inbound_credential_hash").notNull(),
    outboundCredentialSecretRef: text(
      "outbound_credential_secret_ref",
    ).notNull(),
    createdAt: text("created_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    foreignKey({
      name: "outer_remote_transport_credentials_binding_fk",
      columns: [table.bindingId],
      foreignColumns: [outerIdentityLocationBindings.bindingId],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_remote_transport_credentials_identity_fk",
      columns: [table.contextIdentityId],
      foreignColumns: [outerContextIdentities.contextIdentityId],
    }).onDelete("restrict"),
    uniqueIndex("outer_remote_transport_credentials_binding_uidx").on(
      table.bindingId,
    ),
    uniqueIndex("outer_remote_transport_credentials_inbound_hash_uidx").on(
      table.inboundCredentialHash,
    ),
    uniqueIndex("outer_remote_transport_credentials_outbound_ref_uidx").on(
      table.outboundCredentialSecretRef,
    ),
    check(
      "outer_remote_transport_credentials_hash_check",
      sql`length(${table.inboundCredentialHash}) = 71 AND substr(${table.inboundCredentialHash}, 1, 7) = 'sha256:' AND substr(${table.inboundCredentialHash}, 8) NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "outer_remote_transport_credentials_secret_ref_check",
      sql`length(trim(${table.outboundCredentialSecretRef})) > 0`,
    ),
  ],
)
