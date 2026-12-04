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
import { taskRows } from "#outer/execution-core/task-row-schema"
import { journalReadableRecordSchemaVersions } from "#outer/journal/entry"
import { TASK_PURGED, TASK_PURGED_VERSION } from "#outer/roots/task-purged"

/**
 * Retention eligibility state is separate from mutable root Task JSON. `terminal_at`
 * is set exactly once, only after the complete root Task/Task graph becomes terminal.
 */
export const outerRootRetentionStates = sqliteTable(
  "outer_root_retention_states",
  {
    rootId: text("root_id")
      .primaryKey()
      .references(() => taskRows.taskId, { onDelete: "cascade" }),
    terminalAt: text("terminal_at"),
    evaluatedAt: text("evaluated_at").notNull(),
    stale: integer("stale", { mode: "boolean" })
      .notNull()
      .default(sql`1`),
    evaluationJson: text("evaluation_json"),
  },
  (table) => [
    index("outer_root_retention_states_terminal_idx").on(table.terminalAt),
  ],
)

/** Stable owner mapping for telemetry and other append-only streams. */
export const outerRetentionStreamOwners = sqliteTable(
  "outer_retention_stream_owners",
  {
    streamKind: text("stream_kind").notNull(),
    streamId: text("stream_id").notNull(),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    rootId: text("root_id").references(() => taskRows.taskId, {
      onDelete: "cascade",
    }),
    taskId: text("task_id").references(() => taskRows.taskId, {
      onDelete: "cascade",
    }),
    boundAt: text("bound_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.streamKind, table.streamId] }),
    index("outer_retention_stream_owners_space_idx").on(
      table.spaceId,
      table.streamKind,
    ),
    index("outer_retention_stream_owners_task_idx").on(table.rootId),
    check(
      "outer_retention_stream_owners_kind_check",
      sql`length(trim(${table.streamKind})) > 0`,
    ),
  ],
)

/** Short-lived, single-use authorization for policy updates and Space erasure. */
export const outerRetentionPreviews = sqliteTable(
  "outer_retention_previews",
  {
    previewToken: text("preview_token").primaryKey(),
    kind: text("kind").notNull(),
    personId: text("person_id").notNull(),
    spaceId: text("space_id").notNull(),
    declarationHash: text("declaration_hash").notNull(),
    policyHash: text("policy_hash").notNull(),
    inventoryWatermark: text("inventory_watermark").notNull(),
    previewJson: text("preview_json").notNull(),
    proposedPolicyJson: text("proposed_policy_json"),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    consumedAt: text("consumed_at"),
  },
  (table) => [
    index("outer_retention_previews_space_expiry_idx").on(
      table.spaceId,
      table.expiresAt,
    ),
    check(
      "outer_retention_previews_kind_check",
      sql`${table.kind} IN ('policy_update', 'space_deletion')`,
    ),
  ],
)

/** Durable, idempotent workflow state for scheduled and user-triggered erasure. */
export const outerRetentionJobs = sqliteTable(
  "outer_retention_jobs",
  {
    jobId: text("job_id").primaryKey(),
    idempotencyKey: text("idempotency_key").notNull(),
    scopeKind: text("scope_kind").notNull(),
    personId: text("person_id").notNull(),
    spaceId: text("space_id").notNull(),
    rootId: text("root_id"),
    trigger: text("trigger").notNull(),
    status: text("status").notNull(),
    policyHash: text("policy_hash").notNull(),
    inventoryWatermark: text("inventory_watermark").notNull(),
    requestJson: text("request_json").notNull(),
    attempt: integer("attempt").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    nextAttemptAt: text("next_attempt_at"),
    completedAt: text("completed_at"),
    lastErrorJson: text("last_error_json"),
  },
  (table) => [
    uniqueIndex("outer_retention_jobs_idempotency_uidx").on(
      table.idempotencyKey,
    ),
    index("outer_retention_jobs_resume_idx").on(
      table.status,
      table.nextAttemptAt,
    ),
    index("outer_retention_jobs_space_idx").on(table.spaceId, table.createdAt),
    check(
      "outer_retention_jobs_scope_check",
      sql`${table.scopeKind} IN ('task', 'root', 'task_set', 'space', 'user')`,
    ),
    check(
      "outer_retention_jobs_status_check",
      sql`${table.status} IN ('queued', 'rechecking', 'deleting', 'retrying', 'completed', 'failed_terminal')`,
    ),
    check(
      "outer_retention_jobs_trigger_check",
      sql`${table.trigger} IN ('scheduled', 'run_now', 'task_delete', 'space_delete', 'user_delete')`,
    ),
  ],
)

/** One durable receipt per participant and job; retries overwrite no evidence. */
export const outerRetentionParticipantReceipts = sqliteTable(
  "outer_retention_participant_receipts",
  {
    jobId: text("job_id")
      .notNull()
      .references(() => outerRetentionJobs.jobId, { onDelete: "cascade" }),
    participantId: text("participant_id").notNull(),
    participantVersion: text("participant_version").notNull(),
    receiptJson: text("receipt_json").notNull(),
    recordedAt: text("recorded_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.jobId, table.participantId] })],
)

/** Participant-owned idempotency state survives a stop between erasure and receipt publication. */
export const outerRetentionParticipantOperations = sqliteTable(
  "outer_retention_participant_operations",
  {
    jobId: text("job_id")
      .notNull()
      .references(() => outerRetentionJobs.jobId, { onDelete: "cascade" }),
    participantId: text("participant_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").notNull(),
    stateJson: text("state_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.participantId] }),
    uniqueIndex("outer_retention_participant_operations_idempotency_uidx").on(
      table.idempotencyKey,
    ),
    check(
      "outer_retention_participant_operations_status_check",
      sql`${table.status} IN ('prepared', 'completed')`,
    ),
  ],
)

/** Durable managed-object deletion queue owned by generic participants. */
export const outerRetentionManagedObjectDeletions = sqliteTable(
  "outer_retention_managed_object_deletions",
  {
    jobId: text("job_id")
      .notNull()
      .references(() => outerRetentionJobs.jobId, { onDelete: "cascade" }),
    participantId: text("participant_id").notNull(),
    store: text("store").notNull(),
    objectKey: text("object_key").notNull(),
    contentAddress: text("content_address"),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.jobId, table.participantId, table.store, table.objectKey],
    }),
    index("outer_retention_managed_objects_resume_idx").on(
      table.jobId,
      table.participantId,
      table.status,
    ),
    check(
      "outer_retention_managed_objects_status_check",
      sql`${table.status} IN ('staged', 'deleted', 'external_preserved', 'shared_preserved')`,
    ),
  ],
)

/** Content-free 90-day proof that an erasure workflow completed. */
export const outerRetentionDeletionReceipts = sqliteTable(
  "outer_retention_deletion_receipts",
  {
    receiptId: text("receipt_id").primaryKey(),
    jobId: text("job_id").notNull(),
    scopeKind: text("scope_kind").notNull(),
    spaceId: text("space_id").notNull(),
    rootId: text("root_id"),
    receiptJson: text("receipt_json").notNull(),
    deletedAt: text("deleted_at").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_retention_deletion_receipts_job_uidx").on(table.jobId),
    index("outer_retention_deletion_receipts_expiry_idx").on(table.expiresAt),
  ],
)

export const outerRootRetentionErasureAdmissions = sqliteTable(
  "outer_root_retention_erasure_admissions",
  {
    rootId: text("root_id").primaryKey(),
    jobId: text("job_id")
      .notNull()
      .references(() => outerRetentionJobs.jobId, { onDelete: "cascade" }),
    participantId: text("participant_id").notNull(),
    operationIdempotencyKey: text("operation_idempotency_key").notNull(),
    jobIdempotencyKey: text("job_idempotency_key").notNull(),
    personId: text("person_id").notNull(),
    spaceId: text("space_id").notNull(),
    policyHash: text("policy_hash").notNull(),
    inventoryWatermark: text("inventory_watermark").notNull(),
  },
  (table) => [
    check(
      "outer_root_retention_erasure_participant_check",
      sql`${table.participantId} = 'core.execution-authority'`,
    ),
  ],
)

export function taskRetentionErasureAdmissionAuthority(
  admission: string,
): string {
  return `EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = ${admission}.root_id AND root.root_id = root.task_id
    WHERE job.job_id = ${admission}.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = ${admission}.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = ${admission}.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = ${admission}.job_idempotency_key
      AND job.person_id = ${admission}.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = ${admission}.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = ${admission}.policy_hash
      AND job.inventory_watermark = ${admission}.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )`
}

const taskPurgedRecordSchemaVersions = journalReadableRecordSchemaVersions(
  TASK_PURGED,
  TASK_PURGED_VERSION,
)
  .map((version) => `'${version}'`)
  .join(", ")

export function taskRetentionErasureAuthorized(rootId: string): string {
  return `(EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = ${rootId} AND ${taskRetentionErasureAdmissionAuthority("admission")}) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = ${rootId} AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN (${taskPurgedRecordSchemaVersions}) AND purge.record_ref = ${rootId}))`
}
