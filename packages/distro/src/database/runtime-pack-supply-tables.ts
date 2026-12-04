import { RuntimePackEnvironmentSchema } from "@outer/services/runtime-executable"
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

export const outerRuntimePackProvisionRevisions = sqliteTable(
  "outer_runtime_pack_provision_revisions",
  {
    provisionRevisionId: text("provision_revision_id").primaryKey(),
    packId: text("pack_id").notNull(),
    version: text("version").notNull(),
    providerId: text("provider_id").notNull(),
    providerArtifactFingerprint: text(
      "provider_artifact_fingerprint",
    ).notNull(),
    provisionFingerprint: text("provision_fingerprint").notNull(),
    compositionFingerprint: text("composition_fingerprint").notNull(),
    revision: integer("revision").notNull(),
    payloadJson: text("payload_json").notNull(),
    revoked: integer("revoked", { mode: "boolean" }).notNull().default(false),
    admittedAt: text("admitted_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_provision_fingerprint_unique").on(
      table.provisionFingerprint,
    ),
    uniqueIndex("outer_runtime_pack_provision_revision_unique").on(
      table.packId,
      table.revision,
    ),
    index("outer_runtime_pack_provision_provider_idx").on(
      table.providerId,
      table.revoked,
    ),
    check(
      "outer_runtime_pack_provision_revision_check",
      sql`${table.revision} >= 1`,
    ),
  ],
)

export const outerRuntimePackPolicyRevisions = sqliteTable(
  "outer_runtime_pack_policy_revisions",
  {
    policyRevisionId: text("policy_revision_id").primaryKey(),
    scopeKind: text("scope_kind").notNull(),
    scopeId: text("scope_id").notNull(),
    policyId: text("policy_id").notNull(),
    revision: integer("revision").notNull(),
    policyFingerprint: text("policy_fingerprint").notNull(),
    payloadJson: text("payload_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_policy_scope_revision_unique").on(
      table.scopeKind,
      table.scopeId,
      table.policyId,
      table.revision,
    ),
    uniqueIndex("outer_runtime_pack_policy_fingerprint_unique").on(
      table.policyFingerprint,
    ),
    check(
      "outer_runtime_pack_policy_scope_check",
      sql`${table.scopeKind} IN ('product', 'host')`,
    ),
    check(
      "outer_runtime_pack_policy_revision_check",
      sql`${table.revision} >= 1`,
    ),
  ],
)

export const outerRuntimePackConvergenceOperations = sqliteTable(
  "outer_runtime_pack_convergence_operations",
  {
    operationId: text("operation_id").primaryKey(),
    selectedComputerId: text("selected_computer_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    scopeKind: text("scope_kind").notNull(),
    scopeId: text("scope_id").notNull(),
    compositionFingerprint: text("composition_fingerprint").notNull(),
    productPolicyRevisionId: text("product_policy_revision_id")
      .notNull()
      .references(() => outerRuntimePackPolicyRevisions.policyRevisionId, {
        onDelete: "restrict",
      }),
    hostPolicyRevisionId: text("host_policy_revision_id")
      .notNull()
      .references(() => outerRuntimePackPolicyRevisions.policyRevisionId, {
        onDelete: "restrict",
      }),
    targetKey: text("target_key").notNull(),
    convergenceRevision: integer("convergence_revision").notNull(),
    state: text("state").notNull(),
    resolutionSetFingerprint: text("resolution_set_fingerprint"),
    failureJson: text("failure_json"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_convergence_idempotency_unique").on(
      table.selectedComputerId,
      table.idempotencyKey,
    ),
    uniqueIndex("outer_runtime_pack_convergence_scope_revision_unique").on(
      table.selectedComputerId,
      table.scopeKind,
      table.scopeId,
      table.convergenceRevision,
    ),
    index("outer_runtime_pack_convergence_state_idx").on(
      table.selectedComputerId,
      table.state,
      table.updatedAt,
    ),
    check(
      "outer_runtime_pack_convergence_revision_check",
      sql`${table.convergenceRevision} >= 1`,
    ),
    check(
      "outer_runtime_pack_convergence_state_check",
      sql`${table.state} IN ('available', 'acquisition_required', 'acquiring', 'manual_install_required', 'offline', 'incompatible', 'unwitnessable', 'corrupt', 'revoked', 'unavailable')`,
    ),
  ],
)

export const outerRuntimePackComputerRequests = sqliteTable(
  "outer_runtime_pack_computer_requests",
  {
    requestId: text("request_id").primaryKey(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestDigest: text("request_digest").notNull(),
    requestJson: text("request_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_computer_request_idempotency_unique").on(
      table.idempotencyKey,
    ),
  ],
)

export const outerRuntimePackRealizations = sqliteTable(
  "outer_runtime_pack_realizations",
  {
    realizationId: text("realization_id").primaryKey(),
    selectedComputerId: text("selected_computer_id").notNull(),
    packId: text("pack_id").notNull(),
    provisionFingerprint: text("provision_fingerprint")
      .notNull()
      .references(
        () => outerRuntimePackProvisionRevisions.provisionFingerprint,
        { onDelete: "restrict" },
      ),
    mode: text("mode").notNull(),
    targetKey: text("target_key").notNull(),
    generationFingerprint: text("generation_fingerprint").notNull(),
    treeFingerprint: text("tree_fingerprint").notNull(),
    entrypointFingerprint: text("entrypoint_fingerprint").notNull(),
    resolvedVersion: text("resolved_version"),
    resolvedAssetUrl: text("resolved_asset_url"),
    resolvedAssetBytes: integer("resolved_asset_bytes"),
    resolvedAssetSha256: text("resolved_asset_sha256"),
    resolvedDigestDocumentUrl: text("resolved_digest_document_url"),
    resolvedDigestDocumentSha256: text("resolved_digest_document_sha256"),
    state: text("state").notNull(),
    active: integer("active", { mode: "boolean" }).notNull().default(false),
    previousRealizationId: text("previous_realization_id"),
    verifiedAt: text("verified_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_runtime_pack_realization_previous_fk",
      columns: [table.previousRealizationId],
      foreignColumns: [table.realizationId],
    }).onDelete("restrict"),
    uniqueIndex("outer_runtime_pack_realization_generation_unique").on(
      table.selectedComputerId,
      table.packId,
      table.generationFingerprint,
    ),
    index("outer_runtime_pack_realization_active_idx").on(
      table.selectedComputerId,
      table.packId,
      table.active,
      table.state,
    ),
    check(
      "outer_runtime_pack_realization_mode_check",
      sql`${table.mode} = 'managed'`,
    ),
    check(
      "outer_runtime_pack_realization_state_check",
      sql`${table.state} IN ('staging', 'verified', 'active', 'rollback', 'quarantined', 'retired')`,
    ),
    check(
      "outer_runtime_pack_realization_resolved_release_check",
      sql`(${table.resolvedVersion} IS NULL AND ${table.resolvedAssetUrl} IS NULL AND ${table.resolvedAssetBytes} IS NULL AND ${table.resolvedAssetSha256} IS NULL AND ${table.resolvedDigestDocumentUrl} IS NULL AND ${table.resolvedDigestDocumentSha256} IS NULL) OR (${table.resolvedVersion} IS NOT NULL AND ${table.resolvedAssetUrl} IS NOT NULL AND ${table.resolvedAssetSha256} IS NOT NULL AND ${table.resolvedDigestDocumentUrl} IS NOT NULL AND ${table.resolvedDigestDocumentSha256} IS NOT NULL AND (${table.resolvedAssetBytes} IS NULL OR ${table.resolvedAssetBytes} > 0))`,
    ),
  ],
)

export const outerRuntimePackAmbientWitnesses = sqliteTable(
  "outer_runtime_pack_ambient_witnesses",
  {
    witnessId: text("witness_id").primaryKey(),
    selectedComputerId: text("selected_computer_id").notNull(),
    packId: text("pack_id").notNull(),
    provisionFingerprint: text("provision_fingerprint")
      .notNull()
      .references(
        () => outerRuntimePackProvisionRevisions.provisionFingerprint,
        { onDelete: "restrict" },
      ),
    witnessSpecId: text("witness_spec_id").notNull(),
    witnessFingerprint: text("witness_fingerprint").notNull(),
    closureFingerprint: text("closure_fingerprint").notNull(),
    state: text("state").notNull(),
    summaryJson: text("summary_json").notNull(),
    privatePayloadJson: text("private_payload_json").notNull(),
    observedAt: text("observed_at").notNull(),
    validatedAt: text("validated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_ambient_witness_fingerprint_unique").on(
      table.selectedComputerId,
      table.witnessFingerprint,
    ),
    index("outer_runtime_pack_ambient_witness_pack_idx").on(
      table.selectedComputerId,
      table.packId,
      table.state,
    ),
    check(
      "outer_runtime_pack_ambient_witness_state_check",
      sql`${table.state} IN ('valid', 'changed', 'unsafe', 'incompatible', 'missing', 'revoked')`,
    ),
  ],
)

export const outerRuntimePackResolutionSets = sqliteTable(
  "outer_runtime_pack_resolution_sets",
  {
    resolutionSetId: text("resolution_set_id").primaryKey(),
    selectedComputerId: text("selected_computer_id").notNull(),
    operationId: text("operation_id")
      .notNull()
      .references(() => outerRuntimePackConvergenceOperations.operationId, {
        onDelete: "restrict",
      }),
    compositionFingerprint: text("composition_fingerprint").notNull(),
    productPolicyRevisionId: text("product_policy_revision_id")
      .notNull()
      .references(() => outerRuntimePackPolicyRevisions.policyRevisionId, {
        onDelete: "restrict",
      }),
    hostPolicyRevisionId: text("host_policy_revision_id")
      .notNull()
      .references(() => outerRuntimePackPolicyRevisions.policyRevisionId, {
        onDelete: "restrict",
      }),
    convergenceRevision: integer("convergence_revision").notNull(),
    resolutionSetFingerprint: text("resolution_set_fingerprint").notNull(),
    state: text("state").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_resolution_set_fingerprint_unique").on(
      table.resolutionSetFingerprint,
    ),
    uniqueIndex(
      "outer_runtime_pack_resolution_set_operation_revision_unique",
    ).on(table.operationId, table.convergenceRevision),
    check(
      "outer_runtime_pack_resolution_set_state_check",
      sql`${table.state} IN ('available', 'frozen', 'draining', 'revoked', 'released')`,
    ),
  ],
)

export const outerRuntimePackResolutionMembers = sqliteTable(
  "outer_runtime_pack_resolution_members",
  {
    resolutionMemberId: text("resolution_member_id").primaryKey(),
    resolutionSetId: text("resolution_set_id")
      .notNull()
      .references(() => outerRuntimePackResolutionSets.resolutionSetId, {
        onDelete: "restrict",
      }),
    ordinal: integer("ordinal").notNull(),
    packId: text("pack_id").notNull(),
    version: text("version").notNull(),
    provisionFingerprint: text("provision_fingerprint")
      .notNull()
      .references(
        () => outerRuntimePackProvisionRevisions.provisionFingerprint,
        { onDelete: "restrict" },
      ),
    mode: text("mode").notNull(),
    privateRealizationRef: text("private_realization_ref").notNull(),
    witnessFingerprint: text("witness_fingerprint").notNull(),
    entrypointsJson: text("entrypoints_json").notNull(),
    dependencyFingerprint: text("dependency_fingerprint").notNull(),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_resolution_member_pack_unique").on(
      table.resolutionSetId,
      table.packId,
    ),
    uniqueIndex("outer_runtime_pack_resolution_member_ordinal_unique").on(
      table.resolutionSetId,
      table.ordinal,
    ),
    check(
      "outer_runtime_pack_resolution_member_mode_check",
      sql`${table.mode} IN ('managed', 'ambient')`,
    ),
    check(
      "outer_runtime_pack_resolution_member_ordinal_check",
      sql`${table.ordinal} >= 0`,
    ),
  ],
)

export const outerRuntimePackOperationRoots = sqliteTable(
  "outer_runtime_pack_operation_roots",
  {
    operationRootId: text("operation_root_id").primaryKey(),
    operationKind: text("operation_kind").notNull(),
    operationId: text("operation_id").notNull(),
    selectedComputerId: text("selected_computer_id").notNull(),
    resolutionSetId: text("resolution_set_id")
      .notNull()
      .references(() => outerRuntimePackResolutionSets.resolutionSetId, {
        onDelete: "restrict",
      }),
    state: text("state").notNull(),
    createdAt: text("created_at").notNull(),
    releasedAt: text("released_at"),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_operation_root_owner_unique").on(
      table.operationKind,
      table.operationId,
    ),
    index("outer_runtime_pack_operation_root_state_idx").on(
      table.selectedComputerId,
      table.state,
    ),
    check(
      "outer_runtime_pack_operation_root_state_check",
      sql`${table.state} IN ('live', 'recovery', 'released', 'revoked')`,
    ),
  ],
)

export const outerRuntimePackRevocations = sqliteTable(
  "outer_runtime_pack_revocations",
  {
    revocationId: text("revocation_id").primaryKey(),
    scopeKind: text("scope_kind").notNull(),
    scopeRef: text("scope_ref").notNull(),
    revision: integer("revision").notNull(),
    reason: text("reason").notNull(),
    securityCritical: integer("security_critical", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_revocation_scope_revision_unique").on(
      table.scopeKind,
      table.scopeRef,
      table.revision,
    ),
    check(
      "outer_runtime_pack_revocation_scope_check",
      sql`${table.scopeKind} IN ('provider', 'provision', 'realization', 'witness', 'resolution-set', 'grant')`,
    ),
    check(
      "outer_runtime_pack_revocation_revision_check",
      sql`${table.revision} >= 1`,
    ),
  ],
)

export const outerRuntimePackSupplySelections = sqliteTable(
  "outer_runtime_pack_supply_selections",
  {
    selectionId: text("selection_id").primaryKey(),
    selectedComputerId: text("selected_computer_id").notNull(),
    packId: text("pack_id").notNull(),
    targetKey: text("target_key").notNull(),
    targetJson: text("target_json").notNull(),
    environment: text("environment").notNull(),
    capabilityKind: text("capability_kind").notNull(),
    capabilityId: text("capability_id").notNull(),
    capabilityLabel: text("capability_label").notNull(),
    entrypoint: text("entrypoint").notNull(),
    versionRange: text("version_range").notNull(),
    reason: text("reason").notNull(),
    selectedAt: text("selected_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    lastOutcomeState: text("last_outcome_state"),
    lastOutcomeTrigger: text("last_outcome_trigger"),
    lastResolvedVersion: text("last_resolved_version"),
    lastFailureCode: text("last_failure_code"),
    lastFailureMessage: text("last_failure_message"),
    lastOutcomeAt: text("last_outcome_at"),
    releasedAt: text("released_at"),
  },
  (table) => [
    uniqueIndex("outer_runtime_pack_supply_selection_target_unique").on(
      table.selectedComputerId,
      table.packId,
      table.targetKey,
    ),
    check(
      "outer_runtime_pack_supply_selection_environment_check",
      sql`${table.environment} IN (${sql.raw(
        RuntimePackEnvironmentSchema.literals
          .map((environment) => `'${environment}'`)
          .join(", "),
      )})`,
    ),
    check(
      "outer_runtime_pack_supply_selection_capability_check",
      sql`${table.capabilityKind} IN ('product', 'plugin')`,
    ),
    check(
      "outer_runtime_pack_supply_selection_reason_check",
      sql`${table.reason} IN ('user-action', 'plugin-enabled', 'plugin-active')`,
    ),
    check(
      "outer_runtime_pack_supply_selection_outcome_check",
      sql`(${table.lastOutcomeState} IS NULL AND ${table.lastOutcomeTrigger} IS NULL AND ${table.lastResolvedVersion} IS NULL AND ${table.lastFailureCode} IS NULL AND ${table.lastFailureMessage} IS NULL AND ${table.lastOutcomeAt} IS NULL) OR (${table.lastOutcomeState} IN ('activated', 'retained', 'failed') AND ${table.lastOutcomeTrigger} IN ('user-selection', 'update-check') AND ${table.lastOutcomeAt} IS NOT NULL AND (${table.lastFailureCode} IS NULL) = (${table.lastFailureMessage} IS NULL) AND (${table.lastOutcomeState} = 'activated') = (${table.lastFailureCode} IS NULL))`,
    ),
  ],
)

export const runtimePackSupplyTables = {
  outerRuntimePackProvisionRevisions,
  outerRuntimePackPolicyRevisions,
  outerRuntimePackConvergenceOperations,
  outerRuntimePackComputerRequests,
  outerRuntimePackRealizations,
  outerRuntimePackAmbientWitnesses,
  outerRuntimePackResolutionSets,
  outerRuntimePackResolutionMembers,
  outerRuntimePackOperationRoots,
  outerRuntimePackRevocations,
  outerRuntimePackSupplySelections,
} as const
