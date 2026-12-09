import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { Schema } from "effect"

export const SPACE_RETENTION_POLICY_SCHEMA_VERSION =
  "space-retention-policy.v1" as const
export const SPACE_RETENTION_PREVIEW_SCHEMA_VERSION =
  "space-retention-preview.v1" as const
export const SPACE_RETENTION_JOB_SCHEMA_VERSION =
  "space-retention-job.v1" as const
export const SPACE_RETENTION_RECEIPT_SCHEMA_VERSION =
  "space-retention-receipt.v1" as const

export const SpaceRetentionDaysSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(3_650),
)

export const TerminalTaskRetentionPolicySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("keep_forever"),
  }),
  Schema.Struct({
    kind: Schema.Literal("delete_after"),
    days: SpaceRetentionDaysSchema,
  }),
])

export const TelemetryRetentionPolicySchema = Schema.Struct({
  kind: Schema.Literal("delete_after"),
  days: SpaceRetentionDaysSchema,
})

export const SpaceRetentionPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_RETENTION_POLICY_SCHEMA_VERSION),
  terminalTask: TerminalTaskRetentionPolicySchema,
  telemetry: TelemetryRetentionPolicySchema,
})

export type SpaceRetentionPolicy = Schema.Schema.Type<
  typeof SpaceRetentionPolicySchema
>

export const DEFAULT_SPACE_RETENTION_POLICY = Schema.decodeUnknownSync(
  SpaceRetentionPolicySchema,
)({
  schemaVersion: SPACE_RETENTION_POLICY_SCHEMA_VERSION,
  terminalTask: { kind: "keep_forever" },
  telemetry: { kind: "delete_after", days: 30 },
})

export const SpaceRetentionAdministratorLimitsSchema = Schema.Struct({
  maximumTerminalTaskDays: Schema.optional(SpaceRetentionDaysSchema),
  maximumTelemetryDays: Schema.optional(SpaceRetentionDaysSchema),
  backupMaximumAgeDays: Schema.optional(SpaceRetentionDaysSchema),
})
export type SpaceRetentionAdministratorLimits = Schema.Schema.Type<
  typeof SpaceRetentionAdministratorLimitsSchema
>

export const EffectiveSpaceRetentionPolicySchema = Schema.Struct({
  requested: SpaceRetentionPolicySchema,
  effective: SpaceRetentionPolicySchema,
  limits: SpaceRetentionAdministratorLimitsSchema,
})
export type EffectiveSpaceRetentionPolicy = Schema.Schema.Type<
  typeof EffectiveSpaceRetentionPolicySchema
>

export const RetentionNonNegativeCountSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const RetentionStorageEstimateSchema = Schema.Struct({
  bytes: RetentionNonNegativeCountSchema,
  accuracy: Schema.Literals(["exact", "estimated"]),
})
export type RetentionStorageEstimate = Schema.Schema.Type<
  typeof RetentionStorageEstimateSchema
>

export const RetentionInventoryCountsSchema = Schema.Struct({
  taskTrees: RetentionNonNegativeCountSchema,
  taskItems: RetentionNonNegativeCountSchema,
  artifacts: RetentionNonNegativeCountSchema,
  artifactObjects: RetentionNonNegativeCountSchema,
  telemetryRows: RetentionNonNegativeCountSchema,
})
export type RetentionInventoryCounts = Schema.Schema.Type<
  typeof RetentionInventoryCountsSchema
>
const RetentionOptionalParticipantIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const RetentionOptionalRootIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const RetentionOptionalTaskIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)

export const RetentionBlockerSchema = Schema.Struct({
  code: GatewayNonEmptyStringSchema,
  message: GatewayNonEmptyStringSchema,
  participantId: RetentionOptionalParticipantIdSchema,
  rootId: RetentionOptionalRootIdSchema,
  taskId: RetentionOptionalTaskIdSchema,
  details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
export type RetentionBlocker = Schema.Schema.Type<typeof RetentionBlockerSchema>
const RetentionArrayTaskIdsSchema = Schema.Array(GatewayNonEmptyStringSchema)
const RetentionRootIdSchema = GatewayNonEmptyStringSchema

export const RetentionCandidateSchema = Schema.Struct({
  rootId: RetentionRootIdSchema,
  terminalAt: GatewayNonEmptyStringSchema,
  eligibleAt: GatewayNonEmptyStringSchema,
  taskIds: RetentionArrayTaskIdsSchema,
  counts: RetentionInventoryCountsSchema,
  storage: RetentionStorageEstimateSchema,
  blockers: Schema.Array(RetentionBlockerSchema),
})
export type RetentionCandidate = Schema.Schema.Type<
  typeof RetentionCandidateSchema
>
const RetentionSpaceIdSchema = GatewayNonEmptyStringSchema
const RetentionSpaceSlugSchema = GatewayNonEmptyStringSchema

export const SpaceRetentionInventorySchema = Schema.Struct({
  spaceId: RetentionSpaceIdSchema,
  spaceSlug: RetentionSpaceSlugSchema,
  generatedAt: GatewayNonEmptyStringSchema,
  policy: EffectiveSpaceRetentionPolicySchema,
  counts: RetentionInventoryCountsSchema,
  storage: RetentionStorageEstimateSchema,
  oldestTerminalAt: Schema.optional(GatewayNonEmptyStringSchema),
  newestTerminalAt: Schema.optional(GatewayNonEmptyStringSchema),
  nextEligibleAt: Schema.optional(GatewayNonEmptyStringSchema),
  candidates: Schema.Array(RetentionCandidateSchema),
  blockers: Schema.Array(RetentionBlockerSchema),
})
export type SpaceRetentionInventory = Schema.Schema.Type<
  typeof SpaceRetentionInventorySchema
>

export const SpaceRetentionPreviewSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_RETENTION_PREVIEW_SCHEMA_VERSION),
  previewToken: GatewayNonEmptyStringSchema,
  expiresAt: GatewayNonEmptyStringSchema,
  declarationHash: GatewayNonEmptyStringSchema,
  policyHash: GatewayNonEmptyStringSchema,
  inventoryWatermark: GatewayNonEmptyStringSchema,
  inventory: SpaceRetentionInventorySchema,
})
export type SpaceRetentionPreview = Schema.Schema.Type<
  typeof SpaceRetentionPreviewSchema
>

export const SpaceRetentionUpdateInputSchema = Schema.Struct({
  policy: SpaceRetentionPolicySchema,
  expectedDeclarationHash: GatewayNonEmptyStringSchema,
  previewToken: GatewayNonEmptyStringSchema,
})
export type SpaceRetentionUpdateInput = Schema.Schema.Type<
  typeof SpaceRetentionUpdateInputSchema
>
const RetentionArrayRootIdsSchema = Schema.Array(GatewayNonEmptyStringSchema)
const RetentionPersonIdSchema = GatewayNonEmptyStringSchema
const RetentionTaskIdSchema = GatewayNonEmptyStringSchema

export const RetentionScopeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("task"),
    spaceId: RetentionSpaceIdSchema,
    rootId: RetentionRootIdSchema,
    taskId: RetentionTaskIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("root"),
    spaceId: RetentionSpaceIdSchema,
    rootId: RetentionRootIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("task_set"),
    spaceId: RetentionSpaceIdSchema,
    rootIds: RetentionArrayRootIdsSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    spaceId: RetentionSpaceIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("user"),
    personId: RetentionPersonIdSchema,
  }),
])
export type RetentionScope = Schema.Schema.Type<typeof RetentionScopeSchema>

export const RetentionDataClassSchema = Schema.Literals([
  "terminal_task",
  "telemetry",
  "space_delete",
  "task_delete",
  "user_delete",
])
export type RetentionDataClass = Schema.Schema.Type<
  typeof RetentionDataClassSchema
>
const RetentionParticipantIdSchema = GatewayNonEmptyStringSchema

export const RetentionParticipantDescriptorSchema = Schema.Struct({
  participantId: RetentionParticipantIdSchema,
  participantVersion: GatewayNonEmptyStringSchema,
  namespaces: Schema.Array(GatewayNonEmptyStringSchema),
  retentionClasses: Schema.Array(
    Schema.Literals(["authority", "evidence", "projection", "telemetry"]),
  ),
  storageKinds: Schema.Array(
    Schema.Literals(["database", "managed_object", "external"]),
  ),
})
export type RetentionParticipantDescriptor = Schema.Schema.Type<
  typeof RetentionParticipantDescriptorSchema
>

export const RetentionParticipantInventoryRequestSchema = Schema.Struct({
  scope: RetentionScopeSchema,
  dataClass: RetentionDataClassSchema,
  cutoffAt: Schema.optional(GatewayNonEmptyStringSchema),
})
export type RetentionParticipantInventoryRequest = Schema.Schema.Type<
  typeof RetentionParticipantInventoryRequestSchema
>

export const RetentionParticipantInventorySchema = Schema.Struct({
  participant: RetentionParticipantDescriptorSchema,
  counts: RetentionInventoryCountsSchema,
  storage: RetentionStorageEstimateSchema,
  blockers: Schema.Array(RetentionBlockerSchema),
})
export type RetentionParticipantInventory = Schema.Schema.Type<
  typeof RetentionParticipantInventorySchema
>
const RetentionJobIdSchema = GatewayNonEmptyStringSchema

export const RetentionParticipantEraseRequestSchema = Schema.Struct({
  jobId: RetentionJobIdSchema,
  scope: RetentionScopeSchema,
  dataClass: RetentionDataClassSchema,
  cutoffAt: Schema.optional(GatewayNonEmptyStringSchema),
  idempotencyKey: GatewayNonEmptyStringSchema,
})
export type RetentionParticipantEraseRequest = Schema.Schema.Type<
  typeof RetentionParticipantEraseRequestSchema
>

export const RetentionParticipantReceiptSchema = Schema.Struct({
  participantId: RetentionParticipantIdSchema,
  idempotencyKey: GatewayNonEmptyStringSchema,
  completedAt: GatewayNonEmptyStringSchema,
  deletedCounts: RetentionInventoryCountsSchema,
  deletedStorage: RetentionStorageEstimateSchema,
  details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
export type RetentionParticipantReceipt = Schema.Schema.Type<
  typeof RetentionParticipantReceiptSchema
>

export const RetentionJobStatusSchema = Schema.Literals([
  "queued",
  "rechecking",
  "deleting",
  "retrying",
  "completed",
  "failed_terminal",
])
export type RetentionJobStatus = Schema.Schema.Type<
  typeof RetentionJobStatusSchema
>

export const RetentionJobTriggerSchema = Schema.Literals([
  "scheduled",
  "run_now",
  "task_delete",
  "space_delete",
  "user_delete",
])
export type RetentionJobTrigger = Schema.Schema.Type<
  typeof RetentionJobTriggerSchema
>

export const RetentionJobSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_RETENTION_JOB_SCHEMA_VERSION),
  jobId: RetentionJobIdSchema,
  scope: RetentionScopeSchema,
  trigger: RetentionJobTriggerSchema,
  status: RetentionJobStatusSchema,
  policyHash: Schema.optional(GatewayNonEmptyStringSchema),
  attempt: RetentionNonNegativeCountSchema,
  createdAt: GatewayNonEmptyStringSchema,
  updatedAt: GatewayNonEmptyStringSchema,
  retryAt: Schema.optional(GatewayNonEmptyStringSchema),
  completedAt: Schema.optional(GatewayNonEmptyStringSchema),
  blockers: Schema.Array(RetentionBlockerSchema),
  participantReceipts: Schema.Array(RetentionParticipantReceiptSchema),
})
export type RetentionJob = Schema.Schema.Type<typeof RetentionJobSchema>

export const RetentionDeletionPreviewInputSchema = Schema.Struct({
  expectedDeclarationHash: GatewayNonEmptyStringSchema,
})
export type RetentionDeletionPreviewInput = Schema.Schema.Type<
  typeof RetentionDeletionPreviewInputSchema
>

export const RetentionDeleteSpaceInputSchema = Schema.Struct({
  previewToken: GatewayNonEmptyStringSchema,
  confirmation: GatewayNonEmptyStringSchema,
})
export type RetentionDeleteSpaceInput = Schema.Schema.Type<
  typeof RetentionDeleteSpaceInputSchema
>
const RetentionReceiptIdSchema = GatewayNonEmptyStringSchema

export const RetentionDeletionReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_RETENTION_RECEIPT_SCHEMA_VERSION),
  receiptId: RetentionReceiptIdSchema,
  jobId: RetentionJobIdSchema,
  scopeHash: GatewayNonEmptyStringSchema,
  policyHash: Schema.optional(GatewayNonEmptyStringSchema),
  completedAt: GatewayNonEmptyStringSchema,
  expiresAt: GatewayNonEmptyStringSchema,
  deletedCounts: RetentionInventoryCountsSchema,
  deletedStorage: RetentionStorageEstimateSchema,
  participantReceipts: Schema.Array(RetentionParticipantReceiptSchema),
})
export type RetentionDeletionReceipt = Schema.Schema.Type<
  typeof RetentionDeletionReceiptSchema
>

export const SpaceRetentionStatusSchema = Schema.Struct({
  spaceId: RetentionSpaceIdSchema,
  spaceSlug: RetentionSpaceSlugSchema,
  declarationHash: GatewayNonEmptyStringSchema,
  policy: EffectiveSpaceRetentionPolicySchema,
  inventory: SpaceRetentionInventorySchema,
  nextScheduledAt: Schema.optional(GatewayNonEmptyStringSchema),
  lastCompletedAt: Schema.optional(GatewayNonEmptyStringSchema),
  jobs: Schema.Array(RetentionJobSchema),
  receipts: Schema.Array(RetentionDeletionReceiptSchema),
})
export type SpaceRetentionStatus = Schema.Schema.Type<
  typeof SpaceRetentionStatusSchema
>

export class RetentionContractError extends Schema.TaggedError<RetentionContractError>()(
  "RetentionContractError",
  {
    code: GatewayNonEmptyStringSchema,
    message: GatewayNonEmptyStringSchema,
    details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  },
) {}
