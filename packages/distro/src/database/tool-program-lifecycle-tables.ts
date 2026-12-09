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

export const outerToolProgramExecutions = sqliteTable(
  "outer_tool_program_executions",
  {
    executionId: text("execution_id").primaryKey(),
    taskId: text("task_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    controllerToolCallId: text("controller_tool_call_id").notNull(),
    surfaceId: text("surface_id").notNull(),
    status: text("status").notNull(),
    runtimeAbi: text("runtime_abi").notNull(),
    manifestFingerprint: text("manifest_fingerprint").notNull(),
    activeTimeMs: integer("active_time_ms").notNull().default(0),
    activeStartedAt: text("active_started_at"),
    pauseId: text("pause_id"),
    pauseLeaseExpiresAt: text("pause_lease_expires_at"),
    pausedChildToolCallId: text("paused_child_tool_call_id"),
    pausedToolPath: text("paused_tool_path"),
    pausedActionDigest: text("paused_action_digest"),
    ownerAddress: text("owner_address").notNull(),
    runtimeLeaseId: text("runtime_lease_id"),
    runtimeLeaseEpoch: integer("runtime_lease_epoch"),
    runtimeLeaseAcquiredAt: text("runtime_lease_acquired_at"),
    runtimeLeaseRenewedAt: text("runtime_lease_renewed_at"),
    runtimeLeaseExpiresAt: text("runtime_lease_expires_at"),
    publicTraceRef: text("public_trace_ref"),
    reconciliationReason: text("reconciliation_reason"),
    limitsJson: text("limits_json").notNull(),
    startedAt: text("started_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    terminalAt: text("terminal_at"),
    retentionExpiresAt: text("retention_expires_at"),
  },
  (table) => [
    index("outer_tool_program_executions_attempt_idx").on(
      table.taskId,
      table.attemptId,
    ),
    index("outer_tool_program_executions_live_lease_idx").on(
      table.status,
      table.runtimeLeaseExpiresAt,
    ),
    index("outer_tool_program_executions_pause_lease_idx").on(
      table.status,
      table.pauseLeaseExpiresAt,
    ),
    index("outer_tool_program_executions_retention_idx").on(
      table.retentionExpiresAt,
    ),
    index("outer_tool_program_executions_status_retention_idx").on(
      table.status,
      table.retentionExpiresAt,
    ),
    check(
      "outer_tool_program_executions_status_check",
      sql`${table.status} IN ('pending', 'running', 'paused', 'completed', 'failed', 'terminated', 'lost', 'expired')`,
    ),
    check(
      "outer_tool_program_executions_active_time_check",
      sql`${table.activeTimeMs} >= 0`,
    ),
    check(
      "outer_tool_program_executions_runtime_lease_check",
      sql`(
        ${table.runtimeLeaseId} IS NULL
        AND ${table.runtimeLeaseEpoch} IS NULL
        AND ${table.runtimeLeaseAcquiredAt} IS NULL
        AND ${table.runtimeLeaseRenewedAt} IS NULL
        AND ${table.runtimeLeaseExpiresAt} IS NULL
      ) OR (
        ${table.runtimeLeaseId} IS NOT NULL
        AND ${table.runtimeLeaseEpoch} >= 1
        AND ${table.runtimeLeaseAcquiredAt} IS NOT NULL
        AND ${table.runtimeLeaseRenewedAt} IS NOT NULL
        AND ${table.runtimeLeaseExpiresAt} IS NOT NULL
      )`,
    ),
    check(
      "outer_tool_program_executions_pause_check",
      sql`(
        ${table.status} = 'paused'
        AND ${table.pauseId} IS NOT NULL
        AND ${table.pauseLeaseExpiresAt} IS NOT NULL
        AND ${table.pausedChildToolCallId} IS NOT NULL
        AND ${table.pausedToolPath} IS NOT NULL
        AND ${table.pausedActionDigest} IS NOT NULL
        AND ${table.activeStartedAt} IS NULL
      ) OR (
        ${table.status} <> 'paused'
        AND ${table.pauseId} IS NULL
        AND ${table.pauseLeaseExpiresAt} IS NULL
        AND ${table.pausedChildToolCallId} IS NULL
        AND ${table.pausedToolPath} IS NULL
        AND ${table.pausedActionDigest} IS NULL
      )`,
    ),
    check(
      "outer_tool_program_executions_terminal_check",
      sql`(
        ${table.status} IN ('completed', 'failed', 'terminated', 'lost', 'expired')
        AND ${table.terminalAt} IS NOT NULL
        AND ${table.activeStartedAt} IS NULL
      ) OR (
        ${table.status} NOT IN ('completed', 'failed', 'terminated', 'lost', 'expired')
        AND ${table.terminalAt} IS NULL
      )`,
    ),
  ],
)

/**
 * Adapter-local durable delivery inbox for public Tool Program trace frames.
 * It owns no lifecycle decision: delivery always re-enters the Task Evidence
 * recorder and the canonical Attempt adapter before acknowledgement.
 */
export const outerToolProgramPublicTraceIntents = sqliteTable(
  "outer_tool_program_public_trace_intents",
  {
    eventId: text("event_id").primaryKey(),
    executionId: text("execution_id").notNull(),
    publicTraceRef: text("public_trace_ref").notNull(),
    frameDigest: text("frame_digest").notNull(),
    frameJson: text("frame_json").notNull(),
    deliveryState: text("delivery_state").notNull(),
    admittedAt: text("admitted_at").notNull(),
    appliedAt: text("applied_at"),
  },
  (table) => [
    uniqueIndex("outer_tool_program_public_trace_intents_ref_unique").on(
      table.publicTraceRef,
    ),
    index("outer_tool_program_public_trace_intents_pending_idx").on(
      table.deliveryState,
      table.admittedAt,
      table.eventId,
    ),
    check(
      "outer_tool_program_public_trace_intents_delivery_check",
      sql`${table.deliveryState} IN ('pending', 'applied')`,
    ),
    check(
      "outer_tool_program_public_trace_intents_applied_check",
      sql`(${table.deliveryState} = 'pending' AND ${table.appliedAt} IS NULL) OR (${table.deliveryState} = 'applied' AND ${table.appliedAt} IS NOT NULL)`,
    ),
    check(
      "outer_tool_program_public_trace_intents_json_check",
      sql`json_valid(${table.frameJson}) AND json_extract(${table.frameJson}, '$.schemaVersion') = 'tool-program-runner-lifecycle.v1' AND json_extract(${table.frameJson}, '$.eventId') = ${table.eventId} AND json_extract(${table.frameJson}, '$.executionId') = ${table.executionId} AND json_extract(${table.frameJson}, '$.publicTraceRef') = ${table.publicTraceRef}`,
    ),
  ],
)

export const outerProgramReplays = sqliteTable(
  "outer_program_replays",
  {
    taskId: text("task_id").primaryKey(),
    attemptId: text("attempt_id").notNull(),
    valuesJson: text("values_json").notNull(),
    snapshotJson: text("snapshot_json"),
    openedAt: text("opened_at").notNull(),
  },
  (table) => [
    index("outer_program_replays_attempt_idx").on(table.attemptId),
    check(
      "outer_program_replays_values_check",
      sql`json_valid(${table.valuesJson}) AND json_type(${table.valuesJson}) = 'object'`,
    ),
    check(
      "outer_program_replays_snapshot_check",
      sql`${table.snapshotJson} IS NULL OR (json_valid(${table.snapshotJson}) AND json_type(${table.snapshotJson}) = 'object')`,
    ),
  ],
)

export const outerProgramReplayCalls = sqliteTable(
  "outer_program_replay_calls",
  {
    taskId: text("task_id").notNull(),
    callIndex: integer("call_index").notNull(),
    path: text("path").notNull(),
    inputDigest: text("input_digest").notNull(),
    readingsJson: text("readings_json").notNull(),
    outcomeJson: text("outcome_json"),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.callIndex] }),
    check(
      "outer_program_replay_calls_index_check",
      sql`${table.callIndex} > 0`,
    ),
    check(
      "outer_program_replay_calls_json_check",
      sql`json_valid(${table.readingsJson}) AND (${table.outcomeJson} IS NULL OR json_valid(${table.outcomeJson}))`,
    ),
  ],
)
