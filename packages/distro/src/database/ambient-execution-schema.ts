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

export const outerSpaceVmSetupStatuses = sqliteTable(
  "outer_space_vm_setup_statuses",
  {
    spaceId: text("space_id").notNull(),
    placeId: text("place_id").notNull(),
    state: text("state").notNull(),
    planDigest: text("plan_digest"),
    assembledDigest: text("assembled_digest"),
    bootDigest: text("boot_digest"),
    sectionsJson: text("sections_json").notNull(),
    failedSectionJson: text("failed_section_json"),
    log: text("log").notNull(),
    logTruncated: integer("log_truncated", { mode: "boolean" }).notNull(),
    egressReceiptsJson: text("egress_receipts_json").notNull(),
    launchContextJson: text("launch_context_json"),
    builtAt: text("built_at"),
    snapshotRef: text("snapshot_ref"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.spaceId, table.placeId] }),
    check(
      "outer_space_vm_setup_statuses_state_check",
      sql`${table.state} IN ('none', 'building', 'ready', 'failed', 'expired')`,
    ),
    check(
      "outer_space_vm_setup_statuses_log_check",
      sql`length(CAST(${table.log} AS BLOB)) <= 65536`,
    ),
  ],
)

export const outerVmSetupArtifactResolutions = sqliteTable(
  "outer_vm_setup_artifact_resolutions",
  {
    resolutionKey: text("resolution_key").primaryKey(),
    artifactJson: text("artifact_json").notNull(),
    resolvedAt: text("resolved_at").notNull(),
  },
)

export const outerExecutionEgressDecisions = sqliteTable(
  "outer_execution_egress_decisions",
  {
    decisionId: text("decision_id").primaryKey(),
    egressAttemptId: text("egress_attempt_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    cellId: text("cell_id").notNull(),
    policyId: text("policy_id").notNull(),
    policyVersion: integer("policy_version").notNull(),
    decision: text("decision").notNull(),
    recordJson: text("record_json").notNull(),
    decidedAt: text("decided_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_execution_egress_decisions_attempt_unique").on(
      table.egressAttemptId,
    ),
    index("outer_execution_egress_decisions_attempt_time_idx").on(
      table.attemptId,
      table.decidedAt,
    ),
    check(
      "outer_execution_egress_decisions_decision_check",
      sql`${table.decision} IN ('allow', 'deny')`,
    ),
  ],
)

export const outerExecutionEgressReceipts = sqliteTable(
  "outer_execution_egress_receipts",
  {
    receiptId: text("receipt_id").primaryKey(),
    egressAttemptId: text("egress_attempt_id").notNull(),
    decisionId: text("decision_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    cellId: text("cell_id").notNull(),
    outcome: text("outcome").notNull(),
    recordJson: text("record_json").notNull(),
    completedAt: text("completed_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_execution_egress_receipts_attempt_unique").on(
      table.egressAttemptId,
    ),
    uniqueIndex("outer_execution_egress_receipts_decision_unique").on(
      table.decisionId,
    ),
    index("outer_execution_egress_receipts_attempt_time_idx").on(
      table.attemptId,
      table.completedAt,
    ),
  ],
)

export const outerLegacyAuthRemediations = sqliteTable(
  "outer_legacy_auth_remediations",
  {
    remediationId: text("remediation_id").primaryKey(),
    sourceFingerprint: text("source_fingerprint").notNull(),
    sourceClass: text("source_class").notNull(),
    disposition: text("disposition").notNull(),
    recordJson: text("record_json").notNull(),
    remediatedAt: text("remediated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_legacy_auth_remediations_source_unique").on(
      table.sourceFingerprint,
    ),
    check(
      "outer_legacy_auth_remediations_disposition_check",
      sql`${table.disposition} IN ('removed', 'rotation_required', 'reference_migrated', 'refused')`,
    ),
  ],
)

export const ambientExecutionTables = {
  outerSpaceVmSetupStatuses,
  outerVmSetupArtifactResolutions,
  outerExecutionEgressDecisions,
  outerExecutionEgressReceipts,
  outerLegacyAuthRemediations,
} as const
