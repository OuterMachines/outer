import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const outerFleetDeviceProofNonces = sqliteTable(
  "outer_fleet_device_proof_nonces",
  {
    nonceDigest: text("nonce_digest").primaryKey(),
    contextIdentityId: text("context_identity_id").notNull(),
    grantId: text("grant_id").notNull(),
    grantGeneration: integer("grant_generation").notNull(),
    deviceId: text("device_id").notNull(),
    deviceKeyId: text("device_key_id").notNull(),
    entryComputerId: text("entry_computer_id").notNull(),
    proofId: text("proof_id").notNull(),
    issuedAt: text("issued_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    consumedAt: text("consumed_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_fleet_device_proof_identity_unique").on(
      table.contextIdentityId,
      table.deviceId,
      table.deviceKeyId,
      table.proofId,
    ),
    index("outer_fleet_device_proof_expiry_idx").on(table.expiresAt),
    check(
      "outer_fleet_device_proof_generation_check",
      sql`${table.grantGeneration} >= 1`,
    ),
    check(
      "outer_fleet_device_proof_digest_check",
      sql`${table.nonceDigest} GLOB 'sha256:*' AND length(${table.nonceDigest}) = 71`,
    ),
  ],
)

export const outerFleetLocalSessionSlots = sqliteTable(
  "outer_fleet_local_session_slots",
  {
    slotKey: text("slot_key").primaryKey(),
    generation: integer("generation").notNull(),
    sourceGeneration: integer("source_generation").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "outer_fleet_local_session_slot_generation_check",
      sql`${table.generation} >= 1`,
    ),
    check(
      "outer_fleet_local_session_slot_source_generation_check",
      sql`${table.sourceGeneration} >= 0`,
    ),
  ],
)

export const outerFleetLocalSessions = sqliteTable(
  "outer_fleet_local_sessions",
  {
    sessionId: text("session_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    slotKey: text("slot_key").notNull(),
    tokenDigest: text("token_digest").notNull(),
    principalKind: text("principal_kind").notNull(),
    transportClass: text("transport_class").notNull(),
    issuerComputerId: text("issuer_computer_id").notNull(),
    appId: text("app_id").notNull(),
    appConnectionId: text("app_connection_id").notNull(),
    sourceGeneration: integer("source_generation").notNull(),
    sessionGeneration: integer("session_generation").notNull(),
    signedSessionJson: text("signed_session_json").notNull(),
    bootId: text("boot_id").notNull(),
    status: text("status").notNull(),
    issuedAt: text("issued_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    disposedAt: text("disposed_at"),
  },
  (table) => [
    uniqueIndex("outer_fleet_local_sessions_token_unique").on(
      table.tokenDigest,
    ),
    uniqueIndex("outer_fleet_local_sessions_slot_generation_unique").on(
      table.slotKey,
      table.sessionGeneration,
    ),
    index("outer_fleet_local_sessions_connection_idx").on(
      table.appConnectionId,
      table.status,
    ),
    index("outer_fleet_local_sessions_slot_status_idx").on(
      table.slotKey,
      table.status,
    ),
    index("outer_fleet_local_sessions_slot_source_generation_idx").on(
      table.slotKey,
      table.sourceGeneration,
    ),
    index("outer_fleet_local_sessions_expiry_idx").on(
      table.status,
      table.expiresAt,
    ),
    index("outer_fleet_local_sessions_disposed_idx").on(
      table.status,
      table.disposedAt,
    ),
    check(
      "outer_fleet_local_sessions_schema_check",
      sql`${table.schemaVersion} = 'fleet-local-session-record.v1'`,
    ),
    check(
      "outer_fleet_local_sessions_principal_check",
      sql`${table.principalKind} IN ('fleet_device', 'managed_workload')`,
    ),
    check(
      "outer_fleet_local_sessions_transport_check",
      sql`${table.transportClass} IN ('http', 'socket')`,
    ),
    check(
      "outer_fleet_local_sessions_status_check",
      sql`${table.status} IN ('active', 'disposed')`,
    ),
    check(
      "outer_fleet_local_sessions_generation_check",
      sql`${table.sourceGeneration} >= 1 AND ${table.sessionGeneration} >= 1`,
    ),
    check(
      "outer_fleet_local_sessions_token_digest_check",
      sql`${table.tokenDigest} GLOB 'sha256:*' AND length(${table.tokenDigest}) = 71`,
    ),
  ],
)

export const outerFleetLocalSocketTickets = sqliteTable(
  "outer_fleet_local_socket_tickets",
  {
    ticketDigest: text("ticket_digest").primaryKey(),
    sessionId: text("session_id").notNull(),
    issuerComputerId: text("issuer_computer_id").notNull(),
    bootId: text("boot_id").notNull(),
    issuedAt: text("issued_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    consumedAt: text("consumed_at"),
    disposedAt: text("disposed_at"),
  },
  (table) => [
    index("outer_fleet_local_socket_tickets_session_idx").on(table.sessionId),
    index("outer_fleet_local_socket_tickets_expiry_idx").on(table.expiresAt),
    check(
      "outer_fleet_local_socket_tickets_digest_check",
      sql`${table.ticketDigest} GLOB 'sha256:*' AND length(${table.ticketDigest}) = 71`,
    ),
  ],
)

export const fleetLocalSessionTables = {
  outerFleetDeviceProofNonces,
  outerFleetLocalSessionSlots,
  outerFleetLocalSessions,
  outerFleetLocalSocketTickets,
} as const
