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
import { outerContextIdentities } from "#outer/database/context-identity-schema"

/**
 * Durable state for the device ceremony. Signed grants and rosters are
 * immutable delivery evidence; the local bearer value is handed to the device
 * once and only its hash is kept, on the app connection.
 */
export const outerFleetDevicePairings = sqliteTable(
  "outer_fleet_device_pairings",
  {
    pairingId: text("pairing_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    appId: text("app_id").notNull(),
    deviceId: text("device_id").notNull(),
    deviceKeyId: text("device_key_id").notNull(),
    devicePublicKeyJson: text("device_public_key_json").notNull(),
    contextIdentityId: text("context_identity_id"),
    issuerComputerId: text("issuer_computer_id"),
    connectionId: text("connection_id"),
    trustPresentationJson: text("trust_presentation_json"),
    signedGrantJson: text("signed_grant_json"),
    signedRosterJson: text("signed_roster_json"),
    deliveryId: text("delivery_id"),
    deliveryDigest: text("delivery_digest"),
    grantGeneration: integer("grant_generation").notNull(),
    revocationRevision: integer("revocation_revision").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    issuedAt: text("issued_at"),
    expiresAt: text("expires_at"),
    revokedAt: text("revoked_at"),
    disposedAt: text("disposed_at"),
  },
  (table) => [
    foreignKey({
      name: "outer_fleet_device_pairings_context_fk",
      columns: [table.contextIdentityId],
      foreignColumns: [outerContextIdentities.contextIdentityId],
    }).onDelete("restrict"),
    index("outer_fleet_device_pairings_connection_idx").on(table.connectionId),
    index("outer_fleet_device_pairings_device_idx").on(
      table.contextIdentityId,
      table.appId,
      table.deviceId,
    ),
    uniqueIndex("outer_fleet_device_pairings_grant_generation_unique").on(
      table.contextIdentityId,
      table.appId,
      table.deviceId,
      table.grantGeneration,
    ),
    check(
      "outer_fleet_device_pairings_schema_check",
      sql`${table.schemaVersion} = 'fleet-device-pairing-record.v1'`,
    ),
    check(
      "outer_fleet_device_pairings_generation_check",
      sql`${table.grantGeneration} >= 0 AND ${table.revocationRevision} >= 0`,
    ),
    check(
      "outer_fleet_device_pairings_status_check",
      sql`${table.status} IN ('requested', 'approved', 'revoked', 'disposed')`,
    ),
    check(
      "outer_fleet_device_pairings_delivery_check",
      sql`(${table.status} IN ('requested', 'disposed') AND ${table.contextIdentityId} IS NULL AND ${table.connectionId} IS NULL AND ${table.signedGrantJson} IS NULL AND ${table.signedRosterJson} IS NULL AND ${table.grantGeneration} = 0) OR (${table.status} NOT IN ('requested', 'disposed') AND ${table.contextIdentityId} IS NOT NULL AND ${table.issuerComputerId} IS NOT NULL AND ${table.connectionId} IS NOT NULL AND ${table.trustPresentationJson} IS NOT NULL AND ${table.signedGrantJson} IS NOT NULL AND ${table.signedRosterJson} IS NOT NULL AND ${table.deliveryId} IS NOT NULL AND ${table.deliveryDigest} IS NOT NULL AND ${table.grantGeneration} >= 1 AND ${table.issuedAt} IS NOT NULL AND ${table.expiresAt} IS NOT NULL)`,
    ),
  ],
)

export const fleetDevicePairingTables = { outerFleetDevicePairings } as const
