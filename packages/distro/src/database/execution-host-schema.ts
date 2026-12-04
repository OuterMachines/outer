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

const outerPhysicalExecutionReceipts = sqliteTable(
  "outer_physical_execution_receipts",
  {
    receiptId: text("receipt_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    launchId: text("launch_id").notNull(),
    cellId: text("cell_id").notNull(),
    providerId: text("provider_id").notNull(),
    custody: text("custody").notNull(),
    recordJson: text("record_json").notNull(),
    validatedAt: text("validated_at").notNull(),
  },
  (table) => [
    index("outer_physical_execution_receipts_cell_time_idx").on(
      table.cellId,
      table.validatedAt,
    ),
    index("outer_physical_execution_receipts_launch_idx").on(table.launchId),
    check(
      "outer_physical_execution_receipts_version_check",
      sql`${table.schemaVersion} = 'physical-execution-receipt.v2'`,
    ),
    check(
      "outer_physical_execution_receipts_custody_check",
      sql`${table.custody} = 'validator_constructed'`,
    ),
  ],
)

export const outerTaskPlaces = sqliteTable(
  "outer_task_places",
  {
    placeId: text("place_id").primaryKey(),
    taskId: text("task_id").notNull(),
    generation: integer("generation").notNull(),
    fence: integer("fence").notNull(),
    workspaceIsolationOwner: text("workspace_isolation_owner").notNull(),
    providerId: text("provider_id").notNull(),
    profileId: text("profile_id").notNull(),
    state: text("state").notNull(),
    bindingFingerprint: text("binding_fingerprint").notNull(),
    activeAttemptId: text("active_attempt_id"),
    recoveryHandleJson: text("recovery_handle_json"),
    recordJson: text("record_json").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_task_places_task_generation_uidx").on(
      table.taskId,
      table.generation,
    ),
    index("outer_task_places_state_time_idx").on(table.state, table.updatedAt),
    index("outer_task_places_task_state_idx").on(table.taskId, table.state),
    check(
      "outer_task_places_state_check",
      sql`${table.state} IN ('allocating', 'ready', 'active', 'recovery_pending', 'releasing', 'released')`,
    ),
    check(
      "outer_task_places_owner_check",
      sql`${table.workspaceIsolationOwner} IN ('place_owned', 'folder_owned')`,
    ),
  ],
)

export const outerExecutionSurfaceOfferFences = sqliteTable(
  "outer_execution_surface_offer_fences",
  {
    offerId: text("offer_id").primaryKey(),
    targetComputerId: text("target_computer_id").notNull(),
    generation: integer("generation").notNull(),
    payloadSha256: text("payload_sha256").notNull(),
    capacityObservationContentAddress: text(
      "capacity_observation_content_address",
    ).notNull(),
    lawFrontierDigest: text("law_frontier_digest").notNull(),
    attempts: integer("attempts"),
    maximumAttemptDurationMs: integer("maximum_attempt_duration_ms").notNull(),
    offerJson: text("offer_json").notNull(),
    issuedAt: text("issued_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_execution_surface_offer_fences_target_offer_uidx").on(
      table.targetComputerId,
      table.offerId,
    ),
    index("outer_execution_surface_offer_fences_target_expiry_idx").on(
      table.targetComputerId,
      table.expiresAt,
    ),
    index("outer_execution_surface_offer_fences_target_place_expiry_idx").on(
      table.targetComputerId,
      sql`json_extract(${sql.identifier(table.offerJson.name)}, '$.profile.place.placeId')`,
      table.expiresAt,
    ),
    check(
      "outer_execution_surface_offer_fences_generation_check",
      sql`${table.generation} > 0`,
    ),
    check(
      "outer_execution_surface_offer_fences_capacity_check",
      sql`(${table.attempts} IS NULL OR ${table.attempts} >= 0) AND ${table.maximumAttemptDurationMs} > 0`,
    ),
  ],
)

export const outerExecutionSurfaceGatewayGenerations = sqliteTable(
  "outer_execution_surface_gateway_generations",
  {
    authorityId: text("authority_id").primaryKey(),
    runtimeId: text("runtime_id").notNull(),
    generation: integer("generation").notNull(),
    startedAt: text("started_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    offerGenerationFloor: integer("offer_generation_floor")
      .notNull()
      .default(0),
  },
  (table) => [
    check(
      "outer_execution_surface_gateway_generations_generation_check",
      sql`${table.generation} > 0`,
    ),
  ],
)

export const outerExecutionSurfaceOfferLifecycles = sqliteTable(
  "outer_execution_surface_offer_lifecycles",
  {
    offerId: text("offer_id").primaryKey(),
    authorityId: text("authority_id").notNull(),
    targetComputerId: text("target_computer_id").notNull(),
    gatewayGeneration: integer("gateway_generation").notNull(),
    currentOfferGeneration: integer("current_offer_generation").notNull(),
    status: text("status").notNull(),
    observationExpiresAt: text("observation_expires_at").notNull(),
    presenceExpiresAt: text("presence_expires_at").notNull(),
    withdrawalContentAddress: text("withdrawal_content_address"),
    withdrawalReason: text("withdrawal_reason"),
    withdrawnAt: text("withdrawn_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_execution_surface_offer_lifecycles_authority_fk",
      columns: [table.authorityId],
      foreignColumns: [outerExecutionSurfaceGatewayGenerations.authorityId],
    }).onDelete("restrict"),
    uniqueIndex(
      "outer_execution_surface_offer_lifecycles_target_offer_uidx",
    ).on(table.targetComputerId, table.offerId),
    index("outer_execution_surface_offer_lifecycles_status_expiry_idx").on(
      table.status,
      table.observationExpiresAt,
      table.presenceExpiresAt,
    ),
    check(
      "outer_execution_surface_offer_lifecycles_generation_check",
      sql`${table.gatewayGeneration} > 0 AND ${table.currentOfferGeneration} > 0`,
    ),
    check(
      "outer_execution_surface_offer_lifecycles_status_check",
      sql`${table.status} IN ('active', 'withdrawn')`,
    ),
    check(
      "outer_execution_surface_offer_lifecycles_withdrawal_check",
      sql`(
        ${table.status} = 'active'
        AND ${table.withdrawalContentAddress} IS NULL
        AND ${table.withdrawalReason} IS NULL
        AND ${table.withdrawnAt} IS NULL
      ) OR (
        ${table.status} = 'withdrawn'
        AND ${table.withdrawalContentAddress} IS NOT NULL
        AND ${table.withdrawalReason} IS NOT NULL
        AND ${table.withdrawnAt} IS NOT NULL
      )`,
    ),
  ],
)

export const outerExecutionSurfaceReservations = sqliteTable(
  "outer_execution_surface_reservations",
  {
    reservationId: text("reservation_id").primaryKey(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestContentAddress: text("request_content_address").notNull(),
    receiptContentAddress: text("receipt_content_address").notNull(),
    proposalContentAddress: text("proposal_content_address").notNull(),
    bindingContentAddress: text("binding_content_address").notNull(),
    targetComputerId: text("target_computer_id").notNull(),
    offerId: text("offer_id").notNull(),
    offerGeneration: integer("offer_generation").notNull(),
    offerPayloadSha256: text("offer_payload_sha256").notNull(),
    confinementClass: text("confinement_class"),
    operationHash: text("operation_hash").notNull(),
    attemptId: text("attempt_id").notNull(),
    taskSeatId: text("task_seat_id").notNull(),
    taskSeatEpoch: integer("task_seat_epoch").notNull(),
    lawFrontierDigest: text("law_frontier_digest").notNull(),
    cpuMillis: integer("cpu_millis").notNull(),
    memoryBytes: integer("memory_bytes").notNull(),
    storageBytes: integer("storage_bytes").notNull(),
    concurrentAttempts: integer("concurrent_attempts").notNull(),
    maximumDurationMs: integer("maximum_duration_ms").notNull(),
    status: text("status").notNull(),
    requestJson: text("request_json").notNull(),
    receiptJson: text("receipt_json").notNull(),
    issuedAt: text("issued_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_execution_surface_reservations_offer_fk",
      columns: [table.offerId],
      foreignColumns: [outerExecutionSurfaceOfferFences.offerId],
    }).onDelete("restrict"),
    uniqueIndex("outer_execution_surface_reservations_idempotency_uidx").on(
      table.idempotencyKey,
    ),
    index("outer_execution_surface_reservations_offer_state_expiry_idx").on(
      table.offerId,
      table.status,
      table.expiresAt,
    ),
    index("outer_execution_surface_reservations_operation_idx").on(
      table.operationHash,
      table.attemptId,
      table.status,
    ),
    check(
      "outer_execution_surface_reservations_generation_check",
      sql`${table.offerGeneration} > 0`,
    ),
    check(
      "outer_execution_surface_reservations_seat_check",
      sql`${table.taskSeatEpoch} > 0`,
    ),
    check(
      "outer_execution_surface_reservations_resource_check",
      sql`${table.cpuMillis} > 0 AND ${table.memoryBytes} > 0 AND ${table.storageBytes} > 0 AND ${table.concurrentAttempts} > 0 AND ${table.maximumDurationMs} > 0`,
    ),
    check(
      "outer_execution_surface_reservations_status_check",
      sql`${table.status} IN ('active', 'released', 'expired')`,
    ),
    check(
      "outer_execution_surface_reservations_confinement_check",
      sql`${table.confinementClass} IS NULL OR ${table.confinementClass} IN ('unconfined', 'kernel_confined', 'container_confined', 'vm_confined')`,
    ),
  ],
)

export const outerExecutionSurfaceSeatResources = sqliteTable(
  "outer_execution_surface_seat_resources",
  {
    taskSeatId: text("task_seat_id").notNull().primaryKey(),
    taskId: text("task_id").notNull(),
    cpuMillis: integer("cpu_millis").notNull(),
    memoryBytes: integer("memory_bytes").notNull(),
    storageBytes: integer("storage_bytes").notNull(),
    concurrentAttempts: integer("concurrent_attempts").notNull(),
    recordedAt: text("recorded_at").notNull(),
  },
  (table) => [
    check(
      "outer_execution_surface_seat_resources_resource_check",
      sql`${table.cpuMillis} > 0 AND ${table.memoryBytes} > 0 AND ${table.storageBytes} > 0 AND ${table.concurrentAttempts} > 0`,
    ),
  ],
)

export const executionHostTables = {
  outerPhysicalExecutionReceipts,
  outerTaskPlaces,
  outerExecutionSurfaceOfferFences,
  outerExecutionSurfaceGatewayGenerations,
  outerExecutionSurfaceOfferLifecycles,
  outerExecutionSurfaceReservations,
  outerExecutionSurfaceSeatResources,
} as const
