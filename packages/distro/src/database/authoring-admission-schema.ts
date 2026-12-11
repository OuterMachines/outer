import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { SPACE_THREAD_SCHEMA_VERSION } from "@outer/gate/contracts/space-thread"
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
import { taskRetentionErasureAuthorized } from "#outer/database/retention-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"

const nonEmpty = (column: ReturnType<typeof text>) =>
  sql`length(trim(${column})) > 0`

const contentAddress = (column: ReturnType<typeof text>) =>
  sql`length(${column}) = 71 AND substr(${column}, 1, 7) = 'sha256:' AND substr(${column}, 8) NOT GLOB '*[^0-9a-f]*'`

export const outerAuthoringAddresses = sqliteTable(
  "outer_authoring_addresses",
  {
    authoringAddressId: text("authoring_address_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    viewerKind: text("viewer_kind").notNull(),
    viewerId: text("viewer_id").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceRootId: text("source_root_id"),
    rootId: text("root_id").notNull(),
    taskId: text("task_id").notNull(),
    turnId: text("turn_id").notNull(),
    returnPolicy: text("return_policy").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_authoring_addresses_task_root_fk",
      columns: [table.taskId, table.rootId],
      foreignColumns: [taskRows.taskId, taskRows.rootId],
    }).onDelete("restrict"),
    uniqueIndex("outer_authoring_addresses_bound_ref_uidx").on(
      table.authoringAddressId,
      table.rootId,
      table.taskId,
    ),
    uniqueIndex("outer_authoring_addresses_task_ref_uidx").on(
      table.authoringAddressId,
      table.taskId,
    ),
    index("outer_authoring_addresses_task_idx").on(table.taskId),
    check(
      "outer_authoring_addresses_version_check",
      sql`${table.schemaVersion} = ${sql.raw(`'${SPACE_THREAD_SCHEMA_VERSION}'`)}`,
    ),
    check(
      "outer_authoring_addresses_viewer_check",
      sql`${table.viewerKind} IN ('context_identity', 'collective') AND ${nonEmpty(table.viewerId)} AND ${table.viewerId} <> '__global__'`,
    ),
    check(
      "outer_authoring_addresses_return_policy_check",
      sql`${table.returnPolicy} = 'reply_to_authoring_address'`,
    ),
    check(
      "outer_authoring_addresses_source_shape_check",
      sql`${table.sourceKind} = 'root' AND ${table.sourceRootId} = ${table.rootId}`,
    ),
  ],
)

export const outerAuthoringAddressEvidenceRefs = sqliteTable(
  "outer_authoring_address_evidence_refs",
  {
    authoringAddressId: text("authoring_address_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    evidenceKind: text("evidence_kind").notNull(),
    taskId: text("task_id").notNull(),
    evidenceId: text("evidence_id").notNull(),
    contentAddress: text("content_address"),
  },
  (table) => [
    primaryKey({
      name: "outer_authoring_address_evidence_refs_pk",
      columns: [table.authoringAddressId, table.ordinal],
    }),
    foreignKey({
      name: "outer_authoring_address_evidence_refs_address_task_fk",
      columns: [table.authoringAddressId, table.taskId],
      foreignColumns: [
        outerAuthoringAddresses.authoringAddressId,
        outerAuthoringAddresses.taskId,
      ],
    }).onDelete("restrict"),
    uniqueIndex("outer_authoring_address_evidence_refs_identity_uidx").on(
      table.authoringAddressId,
      table.evidenceKind,
      table.taskId,
      table.evidenceId,
    ),
    check(
      "outer_authoring_address_evidence_refs_ordinal_check",
      sql`${table.ordinal} >= 0`,
    ),
    check(
      "outer_authoring_address_evidence_refs_kind_check",
      sql`${table.evidenceKind} IN ('fact', 'artifact', 'receipt', 'diagnostic', 'projection')`,
    ),
    check(
      "outer_authoring_address_evidence_refs_content_check",
      sql`${table.contentAddress} IS NULL OR ${contentAddress(table.contentAddress)}`,
    ),
  ],
)

export const outerAdmissionReceipts = sqliteTable(
  "outer_admission_receipts",
  {
    receiptId: text("receipt_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    ingressId: text("ingress_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    semanticFingerprint: text("semantic_fingerprint").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceSpaceId: text("source_space_id"),
    sourceTreeOwnerKind: text("source_tree_owner_kind"),
    sourceTreeOwnerId: text("source_tree_owner_id"),
    sourceMountId: text("source_mount_id"),
    sourceMountRevision: integer("source_mount_revision"),
    sourceRootId: text("source_root_id"),
    lineageKind: text("lineage_kind").notNull(),
    predecessorReceiptId: text("predecessor_receipt_id"),
    expectedPredecessorFingerprint: text("expected_predecessor_fingerprint"),
    correctionRef: text("correction_ref"),
    outcomeKind: text("outcome_kind").notNull(),
    placementKind: text("placement_kind"),
    placementSpaceId: text("placement_space_id"),
    deliveryKind: text("delivery_kind"),
    cadenceRef: text("cadence_ref"),
    authoringAddressId: text("authoring_address_id"),
    rootId: text("root_id"),
    taskId: text("task_id"),
    sourceAddressId: text("source_address_id"),
    sourceTaskId: text("source_task_id"),
    sourceEvidenceKind: text("source_evidence_kind"),
    sourceEvidenceTaskId: text("source_evidence_task_id"),
    sourceEvidenceId: text("source_evidence_id"),
    sourceEvidenceContentAddress: text("source_evidence_content_address"),
    dedicatedRootId: text("dedicated_root_id"),
    dedicatedTaskId: text("dedicated_task_id"),
    taskDispositionKind: text("task_disposition_kind"),
    taskDispositionTaskId: text("task_disposition_task_id"),
    refusalCode: text("refusal_code"),
    refusalReason: text("refusal_reason"),
    decidedAt: text("decided_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_admission_receipts_ingress_uidx").on(table.ingressId),
    uniqueIndex("outer_admission_receipts_idempotency_uidx").on(
      table.idempotencyKey,
    ),
    index("outer_admission_receipts_task_idx").on(table.taskId),
    index("outer_admission_receipts_dedicated_task_idx").on(
      table.dedicatedTaskId,
    ),
    foreignKey({
      name: "outer_admission_receipts_source_root_fk",
      columns: [table.sourceRootId],
      foreignColumns: [taskRows.taskId],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_admission_receipts_predecessor_fk",
      columns: [table.predecessorReceiptId],
      foreignColumns: [table.receiptId],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_admission_receipts_placement_space_fk",
      columns: [table.placementSpaceId],
      foreignColumns: [outerUserSpaces.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_admission_receipts_task_root_fk",
      columns: [table.taskId, table.rootId],
      foreignColumns: [taskRows.taskId, taskRows.rootId],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_admission_receipts_dedicated_task_root_fk",
      columns: [table.dedicatedTaskId, table.dedicatedRootId],
      foreignColumns: [taskRows.taskId, taskRows.rootId],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_admission_receipts_authoring_address_fk",
      columns: [table.authoringAddressId, table.rootId, table.taskId],
      foreignColumns: [
        outerAuthoringAddresses.authoringAddressId,
        outerAuthoringAddresses.rootId,
        outerAuthoringAddresses.taskId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "outer_admission_receipts_source_address_task_fk",
      columns: [table.sourceAddressId, table.sourceTaskId],
      foreignColumns: [
        outerAuthoringAddresses.authoringAddressId,
        outerAuthoringAddresses.taskId,
      ],
    }).onDelete("restrict"),
    check(
      "outer_admission_receipts_version_check",
      sql`${table.schemaVersion} = ${sql.raw(`'${SPACE_THREAD_SCHEMA_VERSION}'`)}`,
    ),
    check(
      "outer_admission_receipts_fingerprint_check",
      contentAddress(table.semanticFingerprint),
    ),
    check(
      "outer_admission_receipts_source_shape_check",
      sql`(
        ${table.sourceKind} IN ('main', 'space')
        AND ${table.sourceSpaceId} IS NOT NULL
        AND ${table.sourceTreeOwnerKind} IS NOT NULL
        AND ${table.sourceTreeOwnerId} IS NOT NULL
        AND ${table.sourceMountId} IS NOT NULL
        AND ${table.sourceMountRevision} >= 1
        AND ${table.sourceRootId} IS NULL
      ) OR (
        ${table.sourceKind} = 'root'
        AND ${table.sourceSpaceId} IS NULL
        AND ${table.sourceTreeOwnerKind} IS NULL
        AND ${table.sourceTreeOwnerId} IS NULL
        AND ${table.sourceMountId} IS NULL
        AND ${table.sourceMountRevision} IS NULL
        AND ${table.sourceRootId} IS NOT NULL
      )`,
    ),
    check(
      "outer_admission_receipts_lineage_check",
      sql`(
        ${table.lineageKind} = 'original'
        AND ${table.predecessorReceiptId} IS NULL
        AND ${table.expectedPredecessorFingerprint} IS NULL
        AND ${table.correctionRef} IS NULL
      ) OR (
        ${table.lineageKind} = 'successor'
        AND ${table.predecessorReceiptId} IS NOT NULL
        AND ${table.expectedPredecessorFingerprint} IS NOT NULL
        AND ${contentAddress(table.expectedPredecessorFingerprint)}
        AND ${table.correctionRef} IS NOT NULL
      )`,
    ),
    check(
      "outer_admission_receipts_no_consequence_check",
      sql`${table.outcomeKind} <> 'refused' OR (
        ${table.authoringAddressId} IS NULL
        AND ${table.rootId} IS NULL
        AND ${table.taskId} IS NULL
        AND ${table.sourceAddressId} IS NULL
        AND ${table.sourceTaskId} IS NULL
        AND ${table.dedicatedRootId} IS NULL
        AND ${table.dedicatedTaskId} IS NULL
      )`,
    ),
    check(
      "outer_admission_receipts_outcome_shape_check",
      sql`(
        ${table.outcomeKind} = 'task_continuation'
        AND ${table.authoringAddressId} IS NOT NULL
        AND ${table.rootId} IS NOT NULL
        AND ${table.taskDispositionKind} = 'created_related'
        AND ${table.taskDispositionTaskId} IS NOT NULL
      ) OR (
        ${table.outcomeKind} = 'dedicated_root'
        AND ${table.sourceAddressId} IS NOT NULL
        AND ${table.sourceTaskId} IS NOT NULL
        AND ${table.sourceEvidenceKind} IS NOT NULL
        AND ${table.sourceEvidenceTaskId} = ${table.sourceTaskId}
        AND ${table.sourceEvidenceId} IS NOT NULL
        AND ${table.dedicatedRootId} IS NOT NULL
        AND ${table.dedicatedTaskId} IS NOT NULL
      ) OR (
        ${table.outcomeKind} = 'refused'
        AND ${table.refusalCode} IN ('invalid_scope', 'unauthorized_scope', 'forged_address', 'stale_address', 'policy_refused', 'idempotency_conflict', 'admission_failed')
        AND ${table.refusalReason} IS NOT NULL
      )`,
    ),
    check(
      "outer_admission_receipts_accepted_policy_check",
      sql`${table.outcomeKind} = 'refused' OR (
        ${table.placementKind} = 'addressed'
        AND ${table.placementSpaceId} IS NOT NULL
        AND ${table.deliveryKind} IN ('immediate', 'scheduled')
        AND (${table.deliveryKind} = 'immediate' AND ${table.cadenceRef} IS NULL OR ${table.deliveryKind} = 'scheduled' AND ${table.cadenceRef} IS NOT NULL)
      )`,
    ),
  ],
)

export const outerAdmissionReceiptBoundaryRefs = sqliteTable(
  "outer_admission_receipt_boundary_refs",
  {
    receiptId: text("receipt_id")
      .notNull()
      .references(() => outerAdmissionReceipts.receiptId, {
        onDelete: "restrict",
      }),
    family: text("family").notNull(),
    ordinal: integer("ordinal").notNull(),
    boundaryRef: text("boundary_ref").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outer_admission_receipt_boundary_refs_pk",
      columns: [table.receiptId, table.family, table.ordinal],
    }),
    uniqueIndex("outer_admission_receipt_boundary_refs_identity_uidx").on(
      table.receiptId,
      table.family,
      table.boundaryRef,
    ),
    check(
      "outer_admission_receipt_boundary_refs_family_check",
      sql`${table.family} IN ('attempt', 'disclosure')`,
    ),
    check(
      "outer_admission_receipt_boundary_refs_ordinal_check",
      sql`${table.ordinal} >= 0`,
    ),
  ],
)

const tables = [
  outerAuthoringAddresses,
  outerAuthoringAddressEvidenceRefs,
  outerAdmissionReceipts,
  outerAdmissionReceiptBoundaryRefs,
] as const

const drizzleModule = currentSchemaModuleFromDrizzleTables({
  id: "task.authoring-admission",
  owner: "@outer/distro/task/ingress",
  tables,
})

const receiptErasureAuthorized = (receipt: string) =>
  `(${["root_id", "dedicated_root_id", "source_root_id"]
    .map((column) => taskRetentionErasureAuthorized(`${receipt}.${column}`))
    .join(" OR ")}) AND ${["root_id", "dedicated_root_id"]
    .map(
      (column) =>
        `(${receipt}.${column} IS NULL OR ${taskRetentionErasureAuthorized(`${receipt}.${column}`)})`,
    )
    .join(" AND ")}`

const immutableTables = [
  {
    tableName: "outer_authoring_addresses",
    erasureAuthorized: taskRetentionErasureAuthorized("OLD.root_id"),
  },
  {
    tableName: "outer_authoring_address_evidence_refs",
    erasureAuthorized: `EXISTS (SELECT 1 FROM outer_authoring_addresses address WHERE address.authoring_address_id = OLD.authoring_address_id AND ${taskRetentionErasureAuthorized("address.root_id")})`,
  },
  {
    tableName: "outer_admission_receipts",
    erasureAuthorized: receiptErasureAuthorized("OLD"),
  },
  {
    tableName: "outer_admission_receipt_boundary_refs",
    erasureAuthorized: `EXISTS (SELECT 1 FROM outer_admission_receipts receipt WHERE receipt.receipt_id = OLD.receipt_id AND (${receiptErasureAuthorized("receipt")}))`,
  },
] as const

export const authoringAdmissionCurrentSchemaModule: CurrentSchemaModule = {
  ...drizzleModule,
  statements: [
    ...drizzleModule.statements,
    ...immutableTables.flatMap(({ tableName, erasureAuthorized }) =>
      (["update", "delete"] as const).map((operation) => ({
        id: `task.authoring-admission.trigger.${tableName}_immutable_${operation}`,
        object: {
          type: "trigger" as const,
          name: `${tableName}_immutable_${operation}`,
          tableName,
        },
        statement: sql.raw(`CREATE TRIGGER ${tableName}_immutable_${operation}
          BEFORE ${operation.toUpperCase()} ON ${tableName}${operation === "delete" ? ` WHEN NOT (${erasureAuthorized})` : ""}
          BEGIN
            SELECT RAISE(ABORT, 'authoring admission record is immutable');
          END`),
        sqliteExtension: {
          id: `task.authoring-admission.${tableName}.immutable.${operation}`,
        },
      })),
    ),
  ],
}
