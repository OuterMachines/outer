import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { outerSpaceRegistrationRevisions } from "#outer/database/space-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"

export const outerSpaceFolders = sqliteTable(
  "outer_space_folders",
  {
    folderId: text("folder_id").primaryKey(),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    family: text("family").notNull(),
    kindId: text("kind_id").notNull(),
    mentionHandle: text("mention_handle").notNull(),
    displayName: text("display_name").notNull(),
    descriptorJson: text("descriptor_json").notNull(),
    descriptorSchemaVersion: text("descriptor_schema_version").notNull(),
    providerProtocolVersion: text("provider_protocol_version").notNull(),
    providerArtifactFingerprint: text(
      "provider_artifact_fingerprint",
    ).notNull(),
    providerRefFormatVersion: text("provider_ref_format_version").notNull(),
    writerPolicy: text("writer_policy").notNull(),
    boundaryRequirementJson: text("boundary_requirement_json"),
    status: text("status").notNull(),
    generation: integer("generation").notNull(),
    registeredByJson: text("registered_by_json").notNull(),
    registrationReceiptId: text("registration_receipt_id").notNull(),
    registeredAt: text("registered_at").notNull(),
    revocationReceiptId: text("revocation_receipt_id"),
    revokedAt: text("revoked_at"),
    role: text("role"),
    authorityKind: text("authority_kind"),
    authorityComputerId: text("authority_computer_id"),
    remotesJson: text("remotes_json"),
  },
  (table) => [
    index("outer_space_folders_space_handle_idx").on(
      table.spaceId,
      table.mentionHandle,
    ),
    uniqueIndex("outer_space_folders_space_role_uidx")
      .on(table.spaceId, table.role)
      .where(sql`${table.status} = 'active'`),
    index("outer_space_folders_space_status_idx").on(
      table.spaceId,
      table.status,
      table.kindId,
    ),
    check(
      "outer_space_folders_family_check",
      sql`${table.family} = 'materializable_file_tree' OR (${table.family} = 'volume' AND ${table.kindId} = 'outer.native.volume' AND ${table.providerProtocolVersion} = '16.0.0' AND ${table.writerPolicy} = 'optimistic_cas' AND ${table.role} IS NULL)`,
    ),
    check(
      "outer_space_folders_status_check",
      sql`${table.status} IN ('active', 'revoked')`,
    ),
    check(
      "outer_space_folders_writer_policy_check",
      sql`${table.writerPolicy} IN ('none', 'serial', 'optimistic_cas')`,
    ),
    check(
      "outer_space_folders_generation_check",
      sql`${table.generation} >= 0`,
    ),
    check(
      "outer_space_folders_revocation_check",
      sql`(${table.status} = 'active' AND ${table.revokedAt} IS NULL AND ${table.revocationReceiptId} IS NULL) OR (${table.status} = 'revoked' AND ${table.revokedAt} IS NOT NULL AND ${table.revocationReceiptId} IS NOT NULL)`,
    ),
  ],
)

export const outerSpaceFolderRestrictions = sqliteTable(
  "outer_space_folder_restrictions",
  {
    restrictionId: text("restriction_id").primaryKey(),
    folderId: text("folder_id")
      .notNull()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "cascade",
      }),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    subjectKind: text("subject_kind").notNull(),
    subjectKey: text("subject_key").notNull(),
    effect: text("effect").notNull(),
    status: text("status").notNull(),
    receiptId: text("receipt_id").notNull(),
    restrictionJson: text("restriction_json").notNull(),
    createdAt: text("created_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    uniqueIndex("outer_space_folder_restrictions_active_subject_uidx")
      .on(table.folderId, table.subjectKind, table.subjectKey)
      .where(sql`${table.status} = 'active'`),
    index("outer_space_folder_restrictions_space_idx").on(
      table.spaceId,
      table.status,
    ),
    check(
      "outer_space_folder_restrictions_effect_check",
      sql`${table.effect} = 'deny'`,
    ),
    check(
      "outer_space_folder_restrictions_subject_check",
      sql`${table.subjectKind} IN ('principal', 'space_member', 'grant_class')`,
    ),
    check(
      "outer_space_folder_restrictions_status_check",
      sql`${table.status} IN ('active', 'revoked')`,
    ),
  ],
)

export const outerSpaceFolderCredentialBindings = sqliteTable(
  "outer_space_folder_credential_bindings",
  {
    bindingId: text("binding_id").primaryKey(),
    folderId: text("folder_id")
      .notNull()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "cascade",
      }),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    bindingKind: text("binding_kind").notNull(),
    opaqueRefJson: text("opaque_ref_json").notNull(),
    hostCredentialTargetJson: text("host_credential_target_json"),
    status: text("status").notNull(),
    generation: integer("generation").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    uniqueIndex("outer_space_folder_credentials_folder_uidx")
      .on(table.folderId)
      .where(sql`${table.status} = 'active'`),
    check(
      "outer_space_folder_credentials_kind_check",
      sql`${table.bindingKind} IN ('secret_binding', 'app_connection', 'external_session')`,
    ),
    check(
      "outer_space_folder_credentials_status_check",
      sql`${table.status} IN ('active', 'revoked', 'rebind_required')`,
    ),
    check(
      "outer_space_folder_credentials_generation_check",
      sql`${table.generation} >= 0`,
    ),
  ],
)

export const outerSpaceFolderReceipts = sqliteTable(
  "outer_space_folder_receipts",
  {
    receiptId: text("receipt_id").primaryKey(),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    folderId: text("folder_id").references(() => outerSpaceFolders.folderId, {
      onDelete: "set null",
    }),
    taskId: text("task_id").references(() => taskRows.taskId, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    disposition: text("disposition").notNull(),
    receiptJson: text("receipt_json").notNull(),
    occurredAt: text("occurred_at").notNull(),
  },
  (table) => [
    index("outer_space_folder_receipts_space_time_idx").on(
      table.spaceId,
      table.occurredAt,
    ),
    index("outer_space_folder_receipts_folder_time_idx").on(
      table.folderId,
      table.occurredAt,
    ),
    index("outer_space_folder_receipts_task_time_idx").on(
      table.taskId,
      table.occurredAt,
    ),
    check(
      "outer_space_folder_receipts_disposition_check",
      sql`${table.disposition} IN ('completed', 'refused', 'failed')`,
    ),
  ],
)

export const outerSpaceFolderVersions = sqliteTable(
  "outer_space_folder_versions",
  {
    versionId: text("version_id").primaryKey(),
    folderId: text("folder_id")
      .notNull()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "restrict",
      }),
    ordinal: integer("ordinal").notNull(),
    folderGeneration: integer("folder_generation").notNull(),
    parentVersionId: text("parent_version_id"),
    kindId: text("kind_id").notNull(),
    descriptorSchemaVersion: text("descriptor_schema_version").notNull(),
    providerProtocolVersion: text("provider_protocol_version").notNull(),
    providerArtifactFingerprint: text(
      "provider_artifact_fingerprint",
    ).notNull(),
    providerRefFormatVersion: text("provider_ref_format_version").notNull(),
    providerRefDigest: text("provider_ref_digest").notNull(),
    providerRefJson: text("provider_ref_json").notNull(),
    providerAttestationJson: text("provider_attestation_json").notNull(),
    producerTaskId: text("producer_task_id"),
    producerRootId: text("producer_root_id"),
    settlementReceiptId: text("settlement_receipt_id").notNull(),
    restoredFromVersionId: text("restored_from_version_id"),
    conflictWith: text("conflict_with"),
    rulesDigest: text("rules_digest"),
    rulesRevision: integer("rules_revision"),
    rulesText: text("rules_text"),
    leadBundleJson: text("lead_bundle_json"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_space_folder_versions_parent_fk",
      columns: [table.parentVersionId],
      foreignColumns: [table.versionId],
    }).onDelete("restrict"),
    // `ordinal` is lineage depth (parent ordinal + 1), not branch order: several
    // root Task lineages may hold the same depth, so it is deliberately not unique.
    index("outer_space_folder_versions_folder_parent_idx").on(
      table.folderId,
      table.parentVersionId,
    ),
    index("outer_space_folder_versions_folder_task_idx").on(
      table.folderId,
      table.producerRootId,
    ),
    index("outer_space_folder_versions_folder_created_idx").on(
      table.folderId,
      table.createdAt,
    ),
    check(
      "outer_space_folder_versions_ordinal_check",
      sql`${table.ordinal} >= 0`,
    ),
  ],
)

export const outerSpaceFolderHeads = sqliteTable(
  "outer_space_folder_heads",
  {
    folderId: text("folder_id")
      .primaryKey()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "cascade",
      }),
    versionId: text("version_id")
      .notNull()
      .references(() => outerSpaceFolderVersions.versionId, {
        onDelete: "restrict",
      }),
    generation: integer("generation").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "outer_space_folder_heads_generation_check",
      sql`${table.generation} >= 0`,
    ),
  ],
)

/**
 * One independent head per (root Task, Folder). Ordinary Task settlement
 * compare-and-swaps this row by `version_id` and bumps `head_revision`; the
 * canonical head in `outer_space_folder_heads` is untouched by it.
 */
export const outerRootFolderHeads = sqliteTable(
  "outer_root_folder_heads",
  {
    rootId: text("root_id")
      .notNull()
      .references(() => taskRows.taskId, { onDelete: "restrict" }),
    folderId: text("folder_id")
      .notNull()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "restrict",
      }),
    versionId: text("version_id")
      .notNull()
      .references(() => outerSpaceFolderVersions.versionId, {
        onDelete: "restrict",
      }),
    headRevision: integer("head_revision").notNull(),
    folderGeneration: integer("folder_generation").notNull(),
    seededFromVersionId: text("seeded_from_version_id")
      .notNull()
      .references(() => outerSpaceFolderVersions.versionId, {
        onDelete: "restrict",
      }),
    originJson: text("origin_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outer_root_folder_heads_pk",
      columns: [table.rootId, table.folderId],
    }),
    index("outer_root_folder_heads_folder_idx").on(
      table.folderId,
      table.versionId,
    ),
    check(
      "outer_root_folder_heads_revision_check",
      sql`${table.headRevision} >= 1`,
    ),
    check(
      "outer_root_folder_heads_generation_check",
      sql`${table.folderGeneration} >= 0`,
    ),
  ],
)

export const outerFolderWriterLeases = sqliteTable(
  "outer_folder_writer_leases",
  {
    leaseId: text("lease_id").primaryKey(),
    folderId: text("folder_id")
      .notNull()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "cascade",
      }),
    taskId: text("task_id")
      .notNull()
      .references(() => taskRows.taskId, { onDelete: "cascade" }),
    access: text("access").notNull(),
    generation: integer("generation").notNull(),
    status: text("status").notNull(),
    acquiredAt: text("acquired_at").notNull(),
    heartbeatAt: text("heartbeat_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    releasedAt: text("released_at"),
  },
  (table) => [
    uniqueIndex("outer_folder_writer_leases_active_task_folder_uidx")
      .on(table.taskId, table.folderId)
      .where(
        sql`${table.status} = 'active' AND ${table.access} = 'read_write'`,
      ),
    index("outer_folder_writer_leases_task_idx").on(table.taskId, table.status),
    check(
      "outer_folder_writer_leases_access_check",
      sql`${table.access} IN ('read_only', 'read_write')`,
    ),
    check(
      "outer_folder_writer_leases_status_check",
      sql`${table.status} IN ('active', 'released', 'expired', 'revoked')`,
    ),
  ],
)

export const outerRootFolderScopeRevisions = sqliteTable(
  "outer_root_folder_scope_revisions",
  {
    revisionId: text("revision_id").primaryKey(),
    rootId: text("root_id")
      .notNull()
      .references(() => taskRows.taskId, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    scopeKind: text("scope_kind").notNull(),
    actorJson: text("actor_json").notNull(),
    receiptId: text("receipt_id").notNull(),
    sourceKey: text("source_key"),
    revisionJson: text("revision_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_root_folder_scope_root_sequence_uidx").on(
      table.rootId,
      table.sequence,
    ),
    uniqueIndex("outer_root_folder_scope_root_source_uidx").on(
      table.rootId,
      table.sourceKey,
    ),
    check(
      "outer_root_folder_scope_kind_check",
      sql`${table.scopeKind} IN ('space_wide', 'restricted')`,
    ),
    check(
      "outer_root_folder_scope_sequence_check",
      sql`${table.sequence} >= 1`,
    ),
  ],
)

export const outerTaskFolderBindings = sqliteTable(
  "outer_task_folder_bindings",
  {
    bindingId: text("binding_id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => taskRows.taskId, { onDelete: "cascade" }),
    rootId: text("root_id")
      .notNull()
      .references(() => taskRows.taskId, { onDelete: "cascade" }),
    folderId: text("folder_id")
      .notNull()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "restrict",
      }),
    registrationId: text("registration_id").notNull(),
    registrationRevision: integer("registration_revision").notNull(),
    registrationDestinationSpaceId: text(
      "registration_destination_space_id",
    ).notNull(),
    registrationSourceSpaceId: text("registration_source_space_id").notNull(),
    registrationFingerprint: text("registration_fingerprint").notNull(),
    rootScopeRevisionId: text("root_scope_revision_id")
      .notNull()
      .references(() => outerRootFolderScopeRevisions.revisionId, {
        onDelete: "restrict",
      }),
    kind: text("kind").notNull(),
    access: text("access"),
    baseVersionId: text("base_version_id").references(
      () => outerSpaceFolderVersions.versionId,
      { onDelete: "restrict" },
    ),
    folderGeneration: integer("folder_generation"),
    status: text("status").notNull(),
    grantReceiptId: text("grant_receipt_id").notNull(),
    bindingJson: text("binding_json").notNull(),
    createdAt: text("created_at").notNull(),
    releasedAt: text("released_at"),
  },
  (table) => [
    foreignKey({
      name: "outer_task_folder_binding_registration_fk",
      columns: [
        table.registrationId,
        table.registrationDestinationSpaceId,
        table.registrationRevision,
      ],
      foreignColumns: [
        outerSpaceRegistrationRevisions.registrationId,
        outerSpaceRegistrationRevisions.destinationSpaceId,
        outerSpaceRegistrationRevisions.revision,
      ],
    }).onDelete("restrict"),
    uniqueIndex("outer_task_folder_bindings_task_folder_uidx").on(
      table.taskId,
      table.folderId,
    ),
    index("outer_task_folder_bindings_folder_status_idx").on(
      table.folderId,
      table.status,
    ),
    check(
      "outer_task_folder_bindings_kind_check",
      sql`${table.kind} = 'workspace'`,
    ),
    check(
      "outer_task_folder_bindings_status_check",
      sql`${table.status} IN ('active', 'released', 'revoked', 'refused')`,
    ),
    check(
      "outer_task_folder_bindings_registration_revision_check",
      sql`${table.registrationRevision} >= 1`,
    ),
    check(
      "outer_task_folder_bindings_registration_fingerprint_check",
      sql`length(${table.registrationFingerprint}) = 71 AND substr(${table.registrationFingerprint}, 1, 7) = 'sha256:' AND substr(${table.registrationFingerprint}, 8) NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "outer_task_folder_bindings_shape_check",
      sql`${table.kind} = 'workspace' AND ${table.access} IN ('read_only', 'read_write') AND ${table.baseVersionId} IS NOT NULL AND ${table.folderGeneration} IS NULL`,
    ),
  ],
)

export const outerTaskFolderExecutionContexts = sqliteTable(
  "outer_task_folder_execution_contexts",
  {
    receiptId: text("receipt_id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => taskRows.taskId, { onDelete: "cascade" }),
    attemptId: text("attempt_id").notNull(),
    contextJson: text("context_json").notNull(),
    recordedAt: text("recorded_at").notNull(),
  },
  (table) => [
    index("outer_task_folder_execution_contexts_attempt_idx").on(
      table.taskId,
      table.attemptId,
    ),
    index("outer_task_folder_execution_contexts_task_time_idx").on(
      table.taskId,
      table.recordedAt,
    ),
  ],
)

export const outerFolderCommitOperations = sqliteTable(
  "outer_folder_commit_operations",
  {
    operationId: text("operation_id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => taskRows.taskId, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").notNull(),
    operationJson: text("operation_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_folder_commit_task_idempotency_uidx").on(
      table.taskId,
      table.idempotencyKey,
    ),
    index("outer_folder_commit_status_idx").on(table.status, table.updatedAt),
    check(
      "outer_folder_commit_status_check",
      sql`${table.status} IN ('preparing', 'prepared', 'cas_committed', 'finalizing', 'conflicted', 'recovery_required', 'cleanup_pending', 'completed')`,
    ),
  ],
)

export const outerFolderCommitOperationItems = sqliteTable(
  "outer_folder_commit_operation_items",
  {
    itemId: text("item_id").primaryKey(),
    operationId: text("operation_id")
      .notNull()
      .references(() => outerFolderCommitOperations.operationId, {
        onDelete: "cascade",
      }),
    folderId: text("folder_id")
      .notNull()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "restrict",
      }),
    kindId: text("kind_id").notNull(),
    expectedHeadVersionId: text("expected_head_version_id")
      .notNull()
      .references(() => outerSpaceFolderVersions.versionId, {
        onDelete: "restrict",
      }),
    preparedVersionId: text("prepared_version_id").notNull(),
    preparationId: text("preparation_id"),
    status: text("status").notNull(),
    changeSetJson: text("change_set_json").notNull(),
    settlementReceiptJson: text("settlement_receipt_json").notNull(),
    finalReviewRef: text("final_review_ref"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_folder_commit_items_operation_folder_uidx").on(
      table.operationId,
      table.folderId,
    ),
    index("outer_folder_commit_items_status_idx").on(
      table.status,
      table.updatedAt,
    ),
    check(
      "outer_folder_commit_items_status_check",
      sql`${table.status} IN ('prepared', 'cas_committed', 'finalizing', 'finalized', 'failed')`,
    ),
  ],
)

export const outerFolderCustodies = sqliteTable(
  "outer_folder_custodies",
  {
    custodyId: text("custody_id").primaryKey(),
    folderId: text("folder_id")
      .notNull()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "restrict",
      }),
    kindId: text("kind_id").notNull(),
    providerId: text("provider_id").notNull(),
    custodyRoot: text("custody_root").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_folder_custodies_folder_uidx").on(table.folderId),
    index("outer_folder_custodies_provider_idx").on(
      table.providerId,
      table.status,
    ),
    check(
      "outer_folder_custodies_status_check",
      sql`${table.status} IN ('preparing', 'ready', 'unavailable', 'revoked')`,
    ),
  ],
)

export const outerFolderProviderPreparations = sqliteTable(
  "outer_folder_provider_preparations",
  {
    preparationId: text("preparation_id").primaryKey(),
    folderId: text("folder_id").references(() => outerSpaceFolders.folderId, {
      onDelete: "restrict",
    }),
    operationId: text("operation_id").references(
      () => outerFolderCommitOperations.operationId,
      { onDelete: "restrict" },
    ),
    kindId: text("kind_id").notNull(),
    providerId: text("provider_id").notNull(),
    operation: text("operation").notNull(),
    status: text("status").notNull(),
    preparationJson: text("preparation_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("outer_folder_provider_preparations_status_idx").on(
      table.status,
      table.updatedAt,
    ),
    check(
      "outer_folder_provider_preparations_operation_check",
      sql`${table.operation} IN ('registration', 'settlement', 'action')`,
    ),
    check(
      "outer_folder_provider_preparations_status_check",
      sql`${table.status} IN ('prepared', 'cas_committed', 'finalizing', 'completed', 'aborted', 'recovery_required')`,
    ),
  ],
)

export const outerFolderFetchGrants = sqliteTable(
  "outer_folder_fetch_grants",
  {
    grantId: text("grant_id").primaryKey(),
    tokenDigest: text("token_digest").notNull(),
    folderId: text("folder_id")
      .notNull()
      .references(() => outerSpaceFolders.folderId, {
        onDelete: "cascade",
      }),
    folderGeneration: integer("folder_generation").notNull(),
    folderVersionId: text("folder_version_id").notNull(),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    principalJson: text("principal_json").notNull(),
    computerId: text("computer_id").notNull(),
    taskId: text("task_id").references(() => taskRows.taskId, {
      onDelete: "restrict",
    }),
    bindingId: text("binding_id").references(
      () => outerTaskFolderBindings.bindingId,
      { onDelete: "restrict" },
    ),
    allowedRefsJson: text("allowed_refs_json").notNull(),
    allowedOperationsJson: text("allowed_operations_json").notNull(),
    status: text("status").notNull(),
    issuedAt: text("issued_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    uniqueIndex("outer_folder_fetch_grants_token_uidx").on(table.tokenDigest),
    index("outer_folder_fetch_grants_folder_status_idx").on(
      table.folderId,
      table.status,
      table.expiresAt,
    ),
    check(
      "outer_folder_fetch_grants_status_check",
      sql`${table.status} IN ('active', 'revoked', 'expired')`,
    ),
    check(
      "outer_folder_fetch_grants_generation_check",
      sql`${table.folderGeneration} >= 0`,
    ),
    check(
      "outer_folder_fetch_grants_task_binding_check",
      sql`(${table.taskId} IS NULL AND ${table.bindingId} IS NULL) OR (${table.taskId} IS NOT NULL AND ${table.bindingId} IS NOT NULL)`,
    ),
  ],
)

export const outerAccountFolderPreparations = sqliteTable(
  "outer_account_folder_preparations",
  {
    folderId: text("folder_id").primaryKey(),
    ownerJson: text("owner_json").notNull(),
    definitionJson: text("definition_json").notNull(),
    state: text("state").notNull(),
    message: text("message"),
    startedAt: text("started_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("outer_account_folder_preparations_state_idx").on(table.state),
    check(
      "outer_account_folder_preparations_state_check",
      sql`${table.state} IN ('preparing', 'failed')`,
    ),
  ],
)

export const outerFolderCommitSettings = sqliteTable(
  "outer_folder_commit_settings",
  {
    folderId: text("folder_id").primaryKey(),
    settingsJson: text("settings_json").notNull(),
    personId: text("person_id"),
    readAt: text("read_at").notNull(),
  },
)

export const outerFolderLocalMirrors = sqliteTable(
  "outer_folder_local_mirrors",
  {
    folderId: text("folder_id")
      .primaryKey()
      .references(() => outerSpaceFolders.folderId, { onDelete: "cascade" }),
    localPath: text("local_path").notNull(),
    syncPolicy: text("sync_policy").notNull(),
    vcsDivergencePolicy: text("vcs_divergence_policy").notNull(),
    lastSyncedVersionId: text("last_synced_version_id"),
    lastSyncedTreeDigest: text("last_synced_tree_digest"),
    lastSyncedAt: text("last_synced_at"),
    syncState: text("sync_state").notNull(),
    stateDetail: text("state_detail"),
    conflictPathsJson: text("conflict_paths_json").notNull(),
    sentinelId: text("sentinel_id"),
    missingSince: text("missing_since"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_folder_local_mirrors_path_uidx").on(table.localPath),
    check(
      "outer_folder_local_mirrors_policy_check",
      sql`${table.syncPolicy} IN ('auto', 'paused')`,
    ),
    check(
      "outer_folder_local_mirrors_vcs_policy_check",
      sql`${table.vcsDivergencePolicy} IN ('smart_rebase', 'merge_commit', 'ask')`,
    ),
    check(
      "outer_folder_local_mirrors_state_check",
      sql`${table.syncState} IN ('in_sync', 'syncing', 'ahead_local', 'behind_lead', 'dirty_conflict', 'diverged_conflict', 'missing_path', 'paused', 'error')`,
    ),
  ],
)

const spaceFolderTables = {
  outerSpaceFolders,
  outerSpaceFolderRestrictions,
  outerSpaceFolderCredentialBindings,
  outerSpaceFolderReceipts,
  outerSpaceFolderVersions,
  outerSpaceFolderHeads,
  outerRootFolderHeads,
  outerFolderWriterLeases,
  outerRootFolderScopeRevisions,
  outerTaskFolderBindings,
  outerTaskFolderExecutionContexts,
  outerFolderCommitOperations,
  outerFolderCommitOperationItems,
  outerFolderCustodies,
  outerFolderProviderPreparations,
  outerFolderFetchGrants,
  outerAccountFolderPreparations,
  outerFolderCommitSettings,
  outerFolderLocalMirrors,
} as const

export const spaceFolderCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "space.folders",
    owner: "@outer/distro/space",
    tables: Object.values(spaceFolderTables),
  })
