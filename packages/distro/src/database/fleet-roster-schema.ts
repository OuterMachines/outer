import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"
import { outerContextIdentities } from "#outer/database/context-identity-schema"

/**
 * Durable cache of the latest verified signed roster per Context. Membership
 * remains derived from Context location/device and computer-pairing authorities;
 * this table stores no independently editable membership rows.
 */
export const outerVerifiedFleetRosters = sqliteTable(
  "outer_verified_fleet_rosters",
  {
    contextIdentityId: text("context_identity_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    rosterRevision: integer("roster_revision").notNull(),
    payloadDigest: text("payload_digest").notNull(),
    revocationRevision: integer("revocation_revision").notNull(),
    membershipFrontierId: text("membership_frontier_id").notNull(),
    membershipAdmittedSetDigest: text(
      "membership_admitted_set_digest",
    ).notNull(),
    frontierSourceComputerId: text("frontier_source_computer_id").notNull(),
    sourceFingerprint: text("source_fingerprint"),
    rosterJson: text("roster_json").notNull(),
    verifiedAt: text("verified_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    retainUntil: text("retain_until").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_verified_fleet_rosters_context_fk",
      columns: [table.contextIdentityId],
      foreignColumns: [outerContextIdentities.contextIdentityId],
    }).onDelete("restrict"),
    index("outer_verified_fleet_rosters_retention_idx").on(table.retainUntil),
    check(
      "outer_verified_fleet_rosters_schema_check",
      sql`${table.schemaVersion} = 'verified-fleet-roster-cache.v2'`,
    ),
    check(
      "outer_verified_fleet_rosters_revision_check",
      sql`${table.rosterRevision} >= 1 AND ${table.revocationRevision} >= 0`,
    ),
    check(
      "outer_verified_fleet_rosters_digest_check",
      sql`length(${table.payloadDigest}) = 71 AND substr(${table.payloadDigest}, 1, 7) = 'sha256:' AND substr(${table.payloadDigest}, 8) NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "outer_verified_fleet_rosters_frontier_digest_check",
      sql`length(${table.membershipFrontierId}) = 71 AND substr(${table.membershipFrontierId}, 1, 7) = 'sha256:' AND substr(${table.membershipFrontierId}, 8) NOT GLOB '*[^0-9a-f]*' AND length(${table.membershipAdmittedSetDigest}) = 71 AND substr(${table.membershipAdmittedSetDigest}, 1, 7) = 'sha256:' AND substr(${table.membershipAdmittedSetDigest}, 8) NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "outer_verified_fleet_rosters_lifetime_check",
      sql`${table.retainUntil} >= ${table.expiresAt}`,
    ),
  ],
)

export const fleetRosterCacheTables = { outerVerifiedFleetRosters } as const
