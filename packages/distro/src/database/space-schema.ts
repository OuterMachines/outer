import { spaceTableRetentionErasureAuthorized } from "#outer/database/space-retention-authority"
import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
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
import { outerUserSpaces } from "#outer/database/space-ownership-schema"

const contentAddressCheck = (column: ReturnType<typeof text>) =>
  sql`length(${column}) = 71 AND substr(${column}, 1, 7) = 'sha256:' AND substr(${column}, 8) NOT GLOB '*[^0-9a-f]*'`

export const outerSpaceMembershipRevisions = sqliteTable(
  "outer_space_membership_revisions",
  {
    membershipRevisionId: text("membership_revision_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    membershipId: text("membership_id").notNull(),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    principalKind: text("principal_kind").notNull(),
    principalId: text("principal_id").notNull(),
    revision: integer("revision").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    uniqueIndex("outer_space_membership_revision_uidx").on(
      table.membershipId,
      table.revision,
    ),
    uniqueIndex("outer_space_membership_pointer_uidx").on(
      table.membershipRevisionId,
      table.membershipId,
      table.spaceId,
      table.revision,
    ),
    uniqueIndex("outer_space_membership_principal_revision_uidx").on(
      table.spaceId,
      table.principalKind,
      table.principalId,
      table.revision,
    ),
    index("outer_space_membership_space_status_idx").on(
      table.spaceId,
      table.status,
    ),
    check(
      "outer_space_membership_version_check",
      sql`${table.schemaVersion} = 'space-membership.v1'`,
    ),
    check(
      "outer_space_membership_principal_kind_check",
      sql`${table.principalKind} = 'context_identity'`,
    ),
    check(
      "outer_space_membership_principal_check",
      sql`length(trim(${table.principalId})) > 0 AND ${table.principalId} <> '__global__'`,
    ),
    check("outer_space_membership_revision_check", sql`${table.revision} >= 1`),
    check(
      "outer_space_membership_status_check",
      sql`${table.status} IN ('active', 'revoked')`,
    ),
    check(
      "outer_space_membership_revocation_check",
      sql`(${table.status} = 'active' AND ${table.revokedAt} IS NULL) OR (${table.status} = 'revoked' AND ${table.revokedAt} IS NOT NULL)`,
    ),
    check(
      "outer_space_membership_time_check",
      sql`${table.updatedAt} >= ${table.createdAt} AND (${table.revokedAt} IS NULL OR ${table.revokedAt} >= ${table.createdAt})`,
    ),
  ],
)

export const outerSpaceCurrentMemberships = sqliteTable(
  "outer_space_current_memberships",
  {
    membershipId: text("membership_id").primaryKey(),
    membershipRevisionId: text("membership_revision_id").notNull(),
    spaceId: text("space_id").notNull(),
    principalKind: text("principal_kind").notNull(),
    principalId: text("principal_id").notNull(),
    revision: integer("revision").notNull(),
    fence: integer("fence").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_space_current_membership_revision_fk",
      columns: [
        table.membershipRevisionId,
        table.membershipId,
        table.spaceId,
        table.revision,
      ],
      foreignColumns: [
        outerSpaceMembershipRevisions.membershipRevisionId,
        outerSpaceMembershipRevisions.membershipId,
        outerSpaceMembershipRevisions.spaceId,
        outerSpaceMembershipRevisions.revision,
      ],
    }).onDelete("cascade"),
    uniqueIndex("outer_space_current_membership_principal_uidx").on(
      table.spaceId,
      table.principalKind,
      table.principalId,
    ),
    check(
      "outer_space_current_membership_fence_check",
      sql`${table.fence} >= 1`,
    ),
  ],
)

export const outerSpaceRegistrationRevisions = sqliteTable(
  "outer_space_registration_revisions",
  {
    registrationRevisionId: text("registration_revision_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    registrationId: text("registration_id").notNull(),
    destinationSpaceId: text("destination_space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    custodySpaceId: text("custody_space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "restrict" }),
    family: text("family").notNull(),
    revision: integer("revision").notNull(),
    restrictionFingerprint: text("restriction_fingerprint").notNull(),
    visibility: text("visibility").notNull(),
    status: text("status").notNull(),
    folderFamily: text("folder_family"),
    folderMentionHandle: text("folder_mention_handle"),
    folderSourceSpaceId: text("folder_source_space_id"),
    folderId: text("folder_id"),
    folderGeneration: integer("folder_generation"),
    folderKindId: text("folder_kind_id"),
    folderDescriptorSchemaVersion: text("folder_descriptor_schema_version"),
    folderVersionId: text("folder_version_id"),
    folderCustodyId: text("folder_custody_id"),
    folderDescriptorFingerprint: text("folder_descriptor_fingerprint"),
    folderProviderId: text("folder_provider_id"),
    folderProviderProtocolVersion: text("folder_provider_protocol_version"),
    folderProviderArtifactFingerprint: text(
      "folder_provider_artifact_fingerprint",
    ),
    folderProviderRefFormatVersion: text("folder_provider_ref_format_version"),
    folderProviderRefDigest: text("folder_provider_ref_digest"),
    folderProviderAttestationDigest: text("folder_provider_attestation_digest"),
    folderVersionPolicy: text("folder_version_policy"),
    folderGrantReceiptId: text("folder_grant_receipt_id"),
    folderApprovalReceiptId: text("folder_approval_receipt_id"),
    folderExpiresAt: text("folder_expires_at"),
    folderRevocationReceiptId: text("folder_revocation_receipt_id"),
    folderFingerprint: text("folder_fingerprint"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    uniqueIndex("outer_space_registration_revision_uidx").on(
      table.registrationId,
      table.revision,
    ),
    uniqueIndex("outer_space_registration_folder_binding_uidx").on(
      table.registrationId,
      table.destinationSpaceId,
      table.revision,
    ),
    uniqueIndex("outer_space_registration_pointer_uidx").on(
      table.registrationRevisionId,
      table.registrationId,
      table.destinationSpaceId,
      table.revision,
    ),
    index("outer_space_registration_destination_status_idx").on(
      table.destinationSpaceId,
      table.status,
      table.family,
    ),
    check(
      "outer_space_registration_version_check",
      sql`${table.schemaVersion} = 'space-registration.v1'`,
    ),
    check(
      "outer_space_registration_family_check",
      sql`${table.family} = 'folder'`,
    ),
    check(
      "outer_space_registration_revision_check",
      sql`${table.revision} >= 1`,
    ),
    check(
      "outer_space_registration_restriction_check",
      contentAddressCheck(table.restrictionFingerprint),
    ),
    check(
      "outer_space_registration_visibility_check",
      sql`${table.visibility} IN ('private', 'task', 'space', 'shared', 'administrator')`,
    ),
    check(
      "outer_space_registration_status_check",
      sql`${table.status} IN ('active', 'revoked')`,
    ),
    check(
      "outer_space_registration_revocation_check",
      sql`(${table.status} = 'active' AND ${table.revokedAt} IS NULL) OR (${table.status} = 'revoked' AND ${table.revokedAt} IS NOT NULL)`,
    ),
    check(
      "outer_space_registration_time_check",
      sql`${table.updatedAt} >= ${table.createdAt} AND (${table.revokedAt} IS NULL OR ${table.revokedAt} >= ${table.createdAt})`,
    ),
    check(
      "outer_space_registration_source_stamp_check",
      sql`(
        ${table.family} = 'folder'
        AND ${table.folderFamily} = 'materializable_file_tree'
        AND ${table.folderMentionHandle} IS NOT NULL
        AND ${table.folderSourceSpaceId} = ${table.custodySpaceId}
        AND ${table.folderId} IS NOT NULL
        AND ${table.folderGeneration} IS NOT NULL AND ${table.folderGeneration} >= 0
        AND ${table.folderKindId} IS NOT NULL
        AND ${table.folderDescriptorSchemaVersion} IS NOT NULL
        AND ${table.folderDescriptorFingerprint} IS NOT NULL
        AND ${table.folderProviderId} IS NOT NULL
        AND ${table.folderProviderProtocolVersion} IS NOT NULL
        AND ${table.folderProviderArtifactFingerprint} IS NOT NULL
        AND ${table.folderProviderRefFormatVersion} IS NOT NULL
        AND ${table.folderVersionPolicy} IN ('exact_version', 'head_at_registration')
        AND ${table.folderGrantReceiptId} IS NOT NULL
        AND ${table.folderApprovalReceiptId} IS NOT NULL
        AND ${table.folderFingerprint} IS NOT NULL
        AND ${table.folderVersionId} IS NOT NULL
        AND ${table.folderCustodyId} IS NOT NULL
        AND ${table.folderProviderRefDigest} IS NOT NULL
        AND ${table.folderProviderAttestationDigest} IS NOT NULL
        AND ((${table.status} = 'active' AND ${table.folderRevocationReceiptId} IS NULL)
          OR (${table.status} = 'revoked' AND ${table.folderRevocationReceiptId} IS NOT NULL))
      )`,
    ),
    check(
      "outer_space_registration_folder_fingerprint_check",
      sql`${table.folderDescriptorFingerprint} IS NULL OR (${contentAddressCheck(table.folderDescriptorFingerprint)})`,
    ),
    check(
      "outer_space_registration_folder_provider_fingerprint_check",
      sql`${table.folderProviderArtifactFingerprint} IS NULL OR (${contentAddressCheck(table.folderProviderArtifactFingerprint)})`,
    ),
    check(
      "outer_space_registration_folder_ref_digest_check",
      sql`${table.folderProviderRefDigest} IS NULL OR (${contentAddressCheck(table.folderProviderRefDigest)})`,
    ),
    check(
      "outer_space_registration_folder_attestation_check",
      sql`${table.folderProviderAttestationDigest} IS NULL OR (${contentAddressCheck(table.folderProviderAttestationDigest)})`,
    ),
    check(
      "outer_space_registration_folder_registration_fingerprint_check",
      sql`${table.folderFingerprint} IS NULL OR (${contentAddressCheck(table.folderFingerprint)})`,
    ),
  ],
)

export const outerSpaceCurrentRegistrations = sqliteTable(
  "outer_space_current_registrations",
  {
    registrationId: text("registration_id").primaryKey(),
    registrationRevisionId: text("registration_revision_id").notNull(),
    destinationSpaceId: text("destination_space_id").notNull(),
    revision: integer("revision").notNull(),
    fence: integer("fence").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_space_current_registration_revision_fk",
      columns: [
        table.registrationRevisionId,
        table.registrationId,
        table.destinationSpaceId,
        table.revision,
      ],
      foreignColumns: [
        outerSpaceRegistrationRevisions.registrationRevisionId,
        outerSpaceRegistrationRevisions.registrationId,
        outerSpaceRegistrationRevisions.destinationSpaceId,
        outerSpaceRegistrationRevisions.revision,
      ],
    }).onDelete("cascade"),
    index("outer_space_current_registration_destination_idx").on(
      table.destinationSpaceId,
      table.registrationId,
    ),
    check(
      "outer_space_current_registration_fence_check",
      sql`${table.fence} >= 1`,
    ),
  ],
)

const spaceTables = {
  outerSpaceMembershipRevisions,
  outerSpaceCurrentMemberships,
  outerSpaceRegistrationRevisions,
  outerSpaceCurrentRegistrations,
} as const

const spaceDrizzleModule = currentSchemaModuleFromDrizzleTables({
  id: "space.space",
  owner: "@outer/distro/space",
  tables: Object.values(spaceTables),
})

const immutableTriggers = [
  "outer_space_membership_revisions",
  "outer_space_registration_revisions",
] as const

const spaceTriggerStatements: CurrentSchemaModule["statements"] = [
  ...immutableTriggers.flatMap((tableName) =>
    (["UPDATE", "DELETE"] as const).map((operation) => {
      const suffix = operation.toLowerCase()
      const erasureAuthority =
        operation === "DELETE"
          ? spaceTableRetentionErasureAuthorized(tableName)
          : undefined
      return {
        id: `space.space.trigger.${tableName}_immutable_${suffix}`,
        object: {
          type: "trigger" as const,
          name: `${tableName}_immutable_${suffix}`,
          tableName,
        },
        statement: sql.raw(`CREATE TRIGGER ${tableName}_immutable_${suffix}
          BEFORE ${operation} ON ${tableName}
          ${erasureAuthority === undefined ? "" : `WHEN NOT ${erasureAuthority}`}
          BEGIN
            SELECT RAISE(ABORT, 'space historical record is immutable');
          END`),
        sqliteExtension: {
          id: `space.space.${tableName}.immutable.${suffix}`,
        },
      }
    }),
  ),
  ...[
    {
      tableName: "outer_space_current_memberships",
      identity:
        "OLD.membership_id = NEW.membership_id AND OLD.space_id = NEW.space_id AND OLD.principal_kind = NEW.principal_kind AND OLD.principal_id = NEW.principal_id",
    },
    {
      tableName: "outer_space_current_registrations",
      identity:
        "OLD.registration_id = NEW.registration_id AND OLD.destination_space_id = NEW.destination_space_id",
    },
  ].map(({ tableName, identity }) => ({
    id: `space.space.trigger.${tableName}_monotonic`,
    object: {
      type: "trigger" as const,
      name: `${tableName}_monotonic`,
      tableName,
    },
    statement: sql.raw(`CREATE TRIGGER ${tableName}_monotonic
      BEFORE UPDATE ON ${tableName}
      WHEN NOT (
        ${identity}
        AND NEW.revision = OLD.revision + 1
        AND NEW.fence = OLD.fence + 1
      )
      BEGIN
        SELECT RAISE(ABORT, 'space current pointer must advance monotonically');
      END`),
    sqliteExtension: { id: `space.space.${tableName}.monotonic` },
  })),
  {
    id: "space.space.trigger.membership_no_reactivation",
    object: {
      type: "trigger",
      name: "outer_space_membership_no_reactivation",
      tableName: "outer_space_membership_revisions",
    },
    statement: sql.raw(`CREATE TRIGGER outer_space_membership_no_reactivation
      BEFORE INSERT ON outer_space_membership_revisions
      WHEN NEW.status = 'active' AND EXISTS (
        SELECT 1 FROM outer_space_membership_revisions prior
        WHERE prior.membership_id = NEW.membership_id AND prior.status = 'revoked'
      )
      BEGIN
        SELECT RAISE(ABORT, 'space membership revocation is monotonic');
      END`),
    sqliteExtension: { id: "space.space.membership.no-reactivation" },
  },
  {
    id: "space.space.trigger.registration_no_reactivation",
    object: {
      type: "trigger",
      name: "outer_space_registration_no_reactivation",
      tableName: "outer_space_registration_revisions",
    },
    statement: sql.raw(`CREATE TRIGGER outer_space_registration_no_reactivation
      BEFORE INSERT ON outer_space_registration_revisions
      WHEN NEW.status = 'active' AND EXISTS (
        SELECT 1 FROM outer_space_registration_revisions prior
        WHERE prior.registration_id = NEW.registration_id AND prior.status = 'revoked'
      )
      BEGIN
        SELECT RAISE(ABORT, 'space registration revocation is monotonic');
      END`),
    sqliteExtension: { id: "space.space.registration.no-reactivation" },
  },
]

export const spaceCurrentSchemaModule: CurrentSchemaModule = {
  ...spaceDrizzleModule,
  statements: [...spaceDrizzleModule.statements, ...spaceTriggerStatements],
}
