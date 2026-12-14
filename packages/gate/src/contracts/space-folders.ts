import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import {
  ExecutionPreparationRecipesSchema,
  ExecutionPreparationResumeSchema,
} from "@outer/gate/contracts/effort"
import {
  ExecutionConfinementClassSchema,
  ExecutionConfinementRequirementSchema,
  PhysicalExecutionReceiptSchema,
} from "@outer/gate/contracts/execution-host"
import {
  PlaceIdSchema,
  TaskPlaceBindingSchema,
} from "@outer/gate/contracts/place"
import {
  ComputerIdSchema,
  ComputerIdentityRefSchema,
} from "@outer/gate/contracts/computer-identity"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import {
  TaskRefSchema,
  TaskRefSchema as TaskTaskRefSchema,
} from "@outer/gate/contracts/record-refs"
import {
  Effect,
  Context as EffectContext,
  Schema,
  type Scope,
  type Stream,
} from "effect"
import type { GatewayServiceEffect, GatewayUnknownValue } from "./common.js"
import {
  GatewayContentAddressSchema,
  GatewayJsonObjectSchema,
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
} from "./common.js"
import {
  FolderDescriptorSchemaVersionSchema,
  FolderDescriptorValueSchema,
  FolderFamilySchema,
  FolderKindAvailabilitySchema,
  FolderKindIdSchema,
  FolderKindMetadataSchema,
  FolderProviderArtifactFingerprintSchema,
  FolderProviderAttestationSchema,
  FolderProviderOpaqueValueSchema,
  FolderProviderProtocolVersionSchema,
} from "./folder-kind-provider.js"
import {
  SpaceRegistrationIdSchema,
  FolderSpaceRegistrationSchema,
} from "./folder-space.js"

export const INVOCATION_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION_V2 =
  "invocation-resource-authority-snapshot.v2" as const
export const FOLDER_PREPARATION_AUTHORITY_SCHEMA_VERSION =
  "folder-preparation-authority.v1" as const
export const FOLDER_SETTLED_DIFF_SCHEMA_VERSION =
  "folder-settled-diff.v1" as const
export const FOLDER_CAPTURE_SCHEMA_VERSION = "folder-capture.v1" as const
const INVOCATION_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION_V3 =
  "invocation-resource-authority-snapshot.v3" as const
export const FOLDER_LOGICAL_MATERIALIZATION_SCHEMA_VERSION =
  "folder-logical-materialization.v1" as const

export const SPACE_FOLDER_SCHEMA_VERSION = "space-folder.v2" as const
export const SPACE_FOLDER_VERSION_SCHEMA_VERSION =
  "space-folder-version.v2" as const
export const TASK_FOLDER_SCOPE_SCHEMA_VERSION = "task-folder-scope.v1" as const
export const TASK_FOLDER_BINDING_SCHEMA_VERSION =
  "task-folder-binding.v3" as const
export const FOLDER_WORKSPACE_SCHEMA_VERSION = "folder-workspace.v2" as const
export const MANAGED_FILE_TREE_SCHEMA_VERSION = "managed-file-tree.v2" as const
export const SPACE_FOLDER_RECEIPT_SCHEMA_VERSION =
  "space-folder-receipt.v1" as const
export const FOLDER_SETTLEMENT_RECEIPT_SCHEMA_VERSION =
  "folder-settlement-receipt.v1" as const
export const FOLDER_FETCH_GRANT_SCHEMA_VERSION =
  "folder-fetch-grant.v6" as const
export const ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION =
  "invocation-resource-authority-snapshot.v4" as const

const IsoTimestampSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "Expected a canonical UTC ISO instant."
  }),
)

const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const FolderVersionProviderRefSchema = FolderProviderOpaqueValueSchema
const ResourceAttemptIdSchema = GatewayNonEmptyStringSchema
const FolderMountIdSchema = GatewayNonEmptyStringSchema
const FolderReviewRefSchema = GatewayNonEmptyStringSchema
const FolderCommitItemIdSchema = GatewayNonEmptyStringSchema
const FolderPreparationIdSchema = GatewayNonEmptyStringSchema
const FolderFinalReviewRefSchema = GatewayNonEmptyStringSchema

export const SpaceFolderIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceFolderId"),
)
export type SpaceFolderId = Schema.Schema.Type<typeof SpaceFolderIdSchema>

export const SpaceFolderSpaceIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceFolderSpaceId"),
)
export type SpaceFolderSpaceId = Schema.Schema.Type<
  typeof SpaceFolderSpaceIdSchema
>

export const SpaceFolderVersionIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceFolderVersionId"),
)
export type SpaceFolderVersionId = Schema.Schema.Type<
  typeof SpaceFolderVersionIdSchema
>

export const SpaceFolderReceiptIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceFolderReceiptId"),
)
export type SpaceFolderReceiptId = Schema.Schema.Type<
  typeof SpaceFolderReceiptIdSchema
>

export const SpaceFolderRestrictionIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceFolderRestrictionId"),
)
export type SpaceFolderRestrictionId = Schema.Schema.Type<
  typeof SpaceFolderRestrictionIdSchema
>

export const FolderCredentialBindingIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("FolderCredentialBindingId"),
)
export type FolderCredentialBindingId = Schema.Schema.Type<
  typeof FolderCredentialBindingIdSchema
>

export const TaskFolderScopeRevisionIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("TaskFolderScopeRevisionId"),
)
export type TaskFolderScopeRevisionId = Schema.Schema.Type<
  typeof TaskFolderScopeRevisionIdSchema
>

export const TaskFolderBindingIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("TaskFolderBindingId"),
)
export type TaskFolderBindingId = Schema.Schema.Type<
  typeof TaskFolderBindingIdSchema
>

export const TaskFolderBindingInitiatorSchema = Schema.Literals([
  "user",
  "worker",
]).annotate({ identifier: "TaskFolderBindingInitiator" })
export type TaskFolderBindingInitiator = Schema.Schema.Type<
  typeof TaskFolderBindingInitiatorSchema
>

export const TaskFolderBindingPhaseSchema = Schema.Literals([
  "admission",
  "append",
]).annotate({ identifier: "TaskFolderBindingPhase" })
export type TaskFolderBindingPhase = Schema.Schema.Type<
  typeof TaskFolderBindingPhaseSchema
>

export const FolderWorkspaceIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("FolderWorkspaceId"),
)
export type FolderWorkspaceId = Schema.Schema.Type<
  typeof FolderWorkspaceIdSchema
>

export const FolderWorkspaceLeaseIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("FolderWorkspaceLeaseId"),
)
export type FolderWorkspaceLeaseId = Schema.Schema.Type<
  typeof FolderWorkspaceLeaseIdSchema
>

export const FolderCommitOperationIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("FolderCommitOperationId"),
)
export type FolderCommitOperationId = Schema.Schema.Type<
  typeof FolderCommitOperationIdSchema
>

export const FolderCustodyIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("FolderCustodyId"),
)
export type FolderCustodyId = Schema.Schema.Type<typeof FolderCustodyIdSchema>

export const FolderFetchGrantIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("FolderFetchGrantId"),
)
export type FolderFetchGrantId = Schema.Schema.Type<
  typeof FolderFetchGrantIdSchema
>

export const SpaceFolderEvidenceIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceFolderEvidenceId"),
)
export type SpaceFolderEvidenceId = Schema.Schema.Type<
  typeof SpaceFolderEvidenceIdSchema
>

export const SpaceFolderMemberIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceFolderMemberId"),
)
export type SpaceFolderMemberId = Schema.Schema.Type<
  typeof SpaceFolderMemberIdSchema
>

export const FolderProviderRefSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("FolderProviderRef"),
)
export type FolderProviderRef = Schema.Schema.Type<
  typeof FolderProviderRefSchema
>

export const SpaceFolderArtifactIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceFolderArtifactId"),
)
export type SpaceFolderArtifactId = Schema.Schema.Type<
  typeof SpaceFolderArtifactIdSchema
>

export const SpaceFolderAttemptIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceFolderAttemptId"),
)
export type SpaceFolderAttemptId = Schema.Schema.Type<
  typeof SpaceFolderAttemptIdSchema
>

export const SpaceFolderDecisionSubjectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("space"),
    spaceId: SpaceFolderSpaceIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder"),
    folderId: SpaceFolderIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("root"),
    rootRef: TaskRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskRef: TaskTaskRefSchema,
  }),
]).annotate({ identifier: "SpaceFolderDecisionSubject" })
export type SpaceFolderDecisionSubject = Schema.Schema.Type<
  typeof SpaceFolderDecisionSubjectSchema
>

export const SpaceFolderGenerationSchema = NonNegativeIntegerSchema
export type SpaceFolderGeneration = Schema.Schema.Type<
  typeof SpaceFolderGenerationSchema
>

export const SpaceFolderVersionOrdinalSchema = NonNegativeIntegerSchema
export type SpaceFolderVersionOrdinal = Schema.Schema.Type<
  typeof SpaceFolderVersionOrdinalSchema
>

export const SpaceFolderMentionHandleSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*$/u),
)
  .pipe(Schema.brand("SpaceFolderMentionHandle"))
  .annotate({ identifier: "SpaceFolderMentionHandle" })
export type SpaceFolderMentionHandle = Schema.Schema.Type<
  typeof SpaceFolderMentionHandleSchema
>

export const TaskFolderNameSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*$/u),
).annotate({
  identifier: "TaskFolderName",
  description:
    "The name of a Folder's folder in the Task folder: the Folder's mention handle in the Task's Space, kept unique within the Task.",
})

export const FolderCredentialBindingRefSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("secret_binding"),
    bindingId: FolderCredentialBindingIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("app_connection"),
    bindingId: FolderCredentialBindingIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("external_session"),
    bindingId: FolderCredentialBindingIdSchema,
    custody: Schema.Literal("external_application"),
  }),
]).annotate({ identifier: "FolderCredentialBindingRef" })
export type FolderCredentialBindingRef = Schema.Schema.Type<
  typeof FolderCredentialBindingRefSchema
>

export const SpaceFolderReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_FOLDER_RECEIPT_SCHEMA_VERSION),
  receiptId: SpaceFolderReceiptIdSchema,
  spaceId: SpaceFolderSpaceIdSchema,
  subject: SpaceFolderDecisionSubjectSchema,
  action: Schema.Literals([
    "folder_registered",
    "folder_space_granted",
    "folder_space_registered",
    "folder_space_accessed",
    "folder_mention_renamed",
    "folder_revoked",
    "folder_restricted",
    "folder_restriction_lifted",
    "root_scope_declared",
    "root_scope_expansion_decided",
    "task_head_refreshed",
    "task_head_forked",
    "task_folder_bound",
    "folder_settled",
    "folder_published",
    "folder_version_restored",
    "custody_fetched",
    "recovery_snapshotted",
  ]),
  disposition: Schema.Literals(["completed", "refused", "failed"]),
  actor: OwnerPrincipalRefSchema,
  folderId: Schema.NullOr(SpaceFolderIdSchema),
  taskRef: Schema.NullOr(TaskTaskRefSchema),
  attemptId: Schema.NullOr(SpaceFolderAttemptIdSchema),
  credentialBinding: Schema.NullOr(FolderCredentialBindingRefSchema),
  details: GatewayRecordSchema,
  occurredAt: IsoTimestampSchema,
}).annotate({ identifier: "SpaceFolderReceipt" })
export type SpaceFolderReceipt = Schema.Schema.Type<
  typeof SpaceFolderReceiptSchema
>

export const SpaceFolderReceiptListInputSchema = Schema.Struct({
  spaceId: SpaceFolderSpaceIdSchema,
  folderId: Schema.optional(SpaceFolderIdSchema),
  taskRef: Schema.optional(TaskTaskRefSchema),
}).annotate({ identifier: "SpaceFolderReceiptListInput" })
export type SpaceFolderReceiptListInput = Schema.Schema.Type<
  typeof SpaceFolderReceiptListInputSchema
>

export const SpaceFolderReceiptListResultSchema = Schema.Struct({
  receipts: Schema.Array(SpaceFolderReceiptSchema).check(
    Schema.isMaxLength(1_000),
  ),
}).annotate({ identifier: "SpaceFolderReceiptListResult" })
export type SpaceFolderReceiptListResult = Schema.Schema.Type<
  typeof SpaceFolderReceiptListResultSchema
>

export const ManagedFileTreeInitialStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("empty") }),
  Schema.Struct({
    kind: Schema.Literal("imported"),
    importEvidenceId: SpaceFolderEvidenceIdSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("owner_folder") }),
]).annotate({ identifier: "ManagedFileTreeInitialState" })
export type ManagedFileTreeInitialState = Schema.Schema.Type<
  typeof ManagedFileTreeInitialStateSchema
>

export const ManagedFileTreeFolderDescriptorSchema = Schema.Struct({
  initialState: Schema.optional(ManagedFileTreeInitialStateSchema).pipe(
    Schema.withDecodingDefault(Effect.succeed({ kind: "empty" } as const)),
  ),
}).annotate({ identifier: "ManagedFileTreeFolderDescriptor" })
export type ManagedFileTreeFolderDescriptor = Schema.Schema.Type<
  typeof ManagedFileTreeFolderDescriptorSchema
>

const SpaceFolderCommonFields = {
  schemaVersion: Schema.Literal(SPACE_FOLDER_SCHEMA_VERSION),
  folderId: SpaceFolderIdSchema,
  spaceId: SpaceFolderSpaceIdSchema,
  displayName: GatewayNonEmptyStringSchema,
  mentionHandle: SpaceFolderMentionHandleSchema,
  boundaryRequirement: Schema.NullOr(ExecutionConfinementRequirementSchema),
  status: Schema.Literals(["active", "revoked"]),
  generation: SpaceFolderGenerationSchema,
  registeredBy: OwnerPrincipalRefSchema,
  registeredAt: IsoTimestampSchema,
  registrationReceiptId: SpaceFolderReceiptIdSchema,
  revokedAt: Schema.NullOr(IsoTimestampSchema),
  revocationReceiptId: Schema.NullOr(SpaceFolderReceiptIdSchema),
} as const

export const FolderCaptureSourceSchema = Schema.Struct({
  computerId: GatewayNonEmptyStringSchema,
  path: GatewayNonEmptyStringSchema,
}).annotate({
  description:
    "The persistent local folder bound to the Folder on its named computer. Folder edits enter Folder versions and accepted Folder changes are written back through the provider's synchronization and conflict handling. This path is never resolved on another computer.",
})
export type FolderCaptureSource = Schema.Schema.Type<
  typeof FolderCaptureSourceSchema
>

export const FolderAuthoritySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("lead"),
  }),
  Schema.Struct({
    kind: Schema.Literal("computer"),
    computerId: ComputerIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("remote"),
  }),
]).annotate({
  identifier: "FolderAuthority",
  description:
    "Where canonical merges serialize and where durable Folder truth lives: lead (Synced across computers, default), computer (Direct on one computer), or remote (external Git remote).",
})
export type FolderAuthority = Schema.Schema.Type<typeof FolderAuthoritySchema>

export const FolderLeadBundleRefSchema = Schema.Struct({
  address: GatewayContentAddressSchema,
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  kind: Schema.Literals(["snapshot", "delta"]),
  baseVersionId: Schema.NullOr(SpaceFolderVersionIdSchema),
  snapshotVersionId: SpaceFolderVersionIdSchema,
  chainDepth: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}).annotate({
  identifier: "FolderLeadBundleRef",
  description:
    "Reference to a VCS version bundle held in LeadContent so any computer can hydrate and merge the Folder while other computers are offline.",
})
export type FolderLeadBundleRef = Schema.Schema.Type<
  typeof FolderLeadBundleRefSchema
>

export const FolderRemoteRefSchema = Schema.Struct({
  name: GatewayNonEmptyStringSchema,
  url: GatewayNonEmptyStringSchema,
}).annotate({
  identifier: "FolderRemoteRef",
  description:
    "A sanitized hosted VCS remote URL (https or ssh, without credentials or local paths) carried with a synced Folder so Tasks on any computer keep origin configured.",
})
export type FolderRemoteRef = Schema.Schema.Type<typeof FolderRemoteRefSchema>

export const FolderLocalMirrorSyncStateSchema = Schema.Literals([
  "in_sync",
  "syncing",
  "ahead_local",
  "behind_lead",
  "dirty_conflict",
  "diverged_conflict",
  "missing_path",
  "paused",
  "error",
]).annotate({ identifier: "FolderLocalMirrorSyncState" })
export type FolderLocalMirrorSyncState = Schema.Schema.Type<
  typeof FolderLocalMirrorSyncStateSchema
>

export const FolderVcsDivergencePolicySchema = Schema.Literals([
  "smart_rebase",
  "merge_commit",
  "ask",
]).annotate({ identifier: "FolderVcsDivergencePolicy" })
export type FolderVcsDivergencePolicy = Schema.Schema.Type<
  typeof FolderVcsDivergencePolicySchema
>

export const FolderLocalMirrorSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  computerId: ComputerIdSchema,
  localPath: GatewayNonEmptyStringSchema,
  syncPolicy: Schema.Literals(["auto", "paused"]),
  vcsDivergencePolicy: FolderVcsDivergencePolicySchema,
  lastSyncedVersionId: Schema.NullOr(SpaceFolderVersionIdSchema),
  lastSyncedAt: Schema.NullOr(IsoTimestampSchema),
  syncState: FolderLocalMirrorSyncStateSchema,
  stateDetail: Schema.NullOr(Schema.String),
  conflictPaths: Schema.Array(Schema.String),
  missingSince: Schema.NullOr(IsoTimestampSchema),
  updatedAt: IsoTimestampSchema,
}).annotate({ identifier: "FolderLocalMirror" })
export type FolderLocalMirror = Schema.Schema.Type<
  typeof FolderLocalMirrorSchema
>

export const FolderComputerMirrorSummarySchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  computerId: ComputerIdSchema,
  computerName: Schema.optional(GatewayNonEmptyStringSchema),
  localPath: GatewayNonEmptyStringSchema,
  syncPolicy: Schema.Literals(["auto", "paused"]),
  syncState: FolderLocalMirrorSyncStateSchema,
  stateDetail: Schema.NullOr(Schema.String),
  conflictPaths: Schema.Array(Schema.String),
  lastSyncedVersionId: Schema.NullOr(SpaceFolderVersionIdSchema),
  lastSyncedAt: Schema.NullOr(IsoTimestampSchema),
  updatedAt: IsoTimestampSchema,
}).annotate({ identifier: "FolderComputerMirrorSummary" })
export type FolderComputerMirrorSummary = Schema.Schema.Type<
  typeof FolderComputerMirrorSummarySchema
>

export const FolderMirrorInspectInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  computerId: Schema.optional(ComputerIdSchema),
  localPath: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "FolderMirrorInspectInput" })
export type FolderMirrorInspectInput = Schema.Schema.Type<
  typeof FolderMirrorInspectInputSchema
>

export const FolderMirrorInspectResultSchema = Schema.Struct({
  status: Schema.Literals([
    "empty_or_new",
    "existing_matching_repo",
    "existing_plain_folder",
    "refused",
  ]),
  resolvedPath: Schema.String,
  message: Schema.String,
  fileCount: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  estimatedBytes: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
}).annotate({ identifier: "FolderMirrorInspectResult" })
export type FolderMirrorInspectResult = Schema.Schema.Type<
  typeof FolderMirrorInspectResultSchema
>

export const FolderMirrorBindInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  computerId: Schema.optional(ComputerIdSchema),
  localPath: GatewayNonEmptyStringSchema,
  vcsDivergencePolicy: Schema.optional(FolderVcsDivergencePolicySchema),
  allowNonEmptyPlain: Schema.optional(Schema.Boolean),
}).annotate({ identifier: "FolderMirrorBindInput" })
export type FolderMirrorBindInput = Schema.Schema.Type<
  typeof FolderMirrorBindInputSchema
>

export const FolderMirrorBindResultSchema = Schema.Struct({
  mirror: FolderLocalMirrorSchema,
}).annotate({ identifier: "FolderMirrorBindResult" })
export type FolderMirrorBindResult = Schema.Schema.Type<
  typeof FolderMirrorBindResultSchema
>

export const FolderMirrorUnbindInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  computerId: Schema.optional(ComputerIdSchema),
}).annotate({ identifier: "FolderMirrorUnbindInput" })
export type FolderMirrorUnbindInput = Schema.Schema.Type<
  typeof FolderMirrorUnbindInputSchema
>

export const FolderMirrorUnbindResultSchema = Schema.Struct({
  unbound: Schema.Boolean,
}).annotate({ identifier: "FolderMirrorUnbindResult" })
export type FolderMirrorUnbindResult = Schema.Schema.Type<
  typeof FolderMirrorUnbindResultSchema
>

export const FolderMirrorUpdateInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  computerId: Schema.optional(ComputerIdSchema),
  syncPolicy: Schema.optional(Schema.Literals(["auto", "paused"])),
  vcsDivergencePolicy: Schema.optional(FolderVcsDivergencePolicySchema),
}).annotate({ identifier: "FolderMirrorUpdateInput" })
export type FolderMirrorUpdateInput = Schema.Schema.Type<
  typeof FolderMirrorUpdateInputSchema
>

export const FolderMirrorUpdateResultSchema = Schema.Struct({
  mirror: FolderLocalMirrorSchema,
}).annotate({ identifier: "FolderMirrorUpdateResult" })
export type FolderMirrorUpdateResult = Schema.Schema.Type<
  typeof FolderMirrorUpdateResultSchema
>

export const FolderMirrorSyncInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  computerId: Schema.optional(ComputerIdSchema),
  confirmMassDelete: Schema.optional(Schema.Boolean),
}).annotate({ identifier: "FolderMirrorSyncInput" })
export type FolderMirrorSyncInput = Schema.Schema.Type<
  typeof FolderMirrorSyncInputSchema
>

export const FolderMirrorSyncResultSchema = Schema.Struct({
  mirror: FolderLocalMirrorSchema,
}).annotate({ identifier: "FolderMirrorSyncResult" })
export type FolderMirrorSyncResult = Schema.Schema.Type<
  typeof FolderMirrorSyncResultSchema
>

export const FolderMirrorsListInputSchema = Schema.Struct({
  folderId: Schema.optional(SpaceFolderIdSchema),
}).annotate({ identifier: "FolderMirrorsListInput" })
export type FolderMirrorsListInput = Schema.Schema.Type<
  typeof FolderMirrorsListInputSchema
>

export const FolderMirrorsListResultSchema = Schema.Struct({
  localComputerId: ComputerIdSchema,
  mirrors: Schema.Array(FolderComputerMirrorSummarySchema),
}).annotate({ identifier: "FolderMirrorsListResult" })
export type FolderMirrorsListResult = Schema.Schema.Type<
  typeof FolderMirrorsListResultSchema
>

export type FolderCopySource = {
  readonly reviewVersion?: string
  readonly pendingFrom?: string
  readonly pendingVersion?: string
}

export const appendFolderCopy = (
  query: URLSearchParams,
  copy: FolderCopySource,
) => {
  if (copy.reviewVersion !== undefined)
    query.set("reviewVersion", copy.reviewVersion)
  if (copy.pendingFrom !== undefined) query.set("pendingFrom", copy.pendingFrom)
  if (copy.pendingVersion !== undefined)
    query.set("pendingVersion", copy.pendingVersion)
}

export const FOLDER_FILE_MAX_READ_BYTES = 64 * 1024 * 1024

const VolumeRevisionSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const volumeFilePrecondition = {
  expected: Schema.optional(Schema.NullOr(VolumeRevisionSchema)),
  commitId: Schema.optional(VolumeRevisionSchema),
}

export const FolderFileEntrySchema = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["dir", "file"]),
  sizeBytes: NonNegativeIntegerSchema,
  modifiedAt: Schema.optional(IsoTimestampSchema).annotate({
    description: "Absent for Volume files, which do not record a date.",
  }),
  revision: Schema.optional(VolumeRevisionSchema),
  mediaType: Schema.optional(Schema.String),
  itemCount: Schema.optional(NonNegativeIntegerSchema),
  producerTaskId: Schema.optional(GatewayNonEmptyStringSchema),
}).annotate({ identifier: "FolderFileEntry" })
export type FolderFileEntry = Schema.Schema.Type<typeof FolderFileEntrySchema>

export const FolderFilesListResultSchema = Schema.Struct({
  waitingForSync: Schema.optional(Schema.Boolean).annotate({
    description:
      "The current Folder has local changes awaiting acceptance by the host.",
  }),
  pendingVersions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        writer: GatewayNonEmptyStringSchema,
        versionId: GatewayNonEmptyStringSchema,
        parentVersionId: GatewayNonEmptyStringSchema,
        createdAt: Schema.String,
      }),
    ),
  ).annotate({
    description:
      "Read-only versions held by authorized offline writers, awaiting acceptance by the lead.",
  }),
  folderId: SpaceFolderIdSchema,
  path: Schema.String,
  writable: Schema.Boolean,
  generation: Schema.optional(PositiveIntegerSchema),
  conflicts: Schema.optional(
    Schema.Array(
      Schema.Struct({
        savedVersion: GatewayNonEmptyStringSchema,
        acceptedVersion: GatewayNonEmptyStringSchema,
        savedAt: Schema.String,
      }),
    ),
  ).annotate({
    description:
      "Versions kept on this computer after conflicting edits. The Folder owner can review either copy read-only.",
  }),
  offlineComputer: Schema.optional(GatewayNonEmptyStringSchema),
  truncated: Schema.Boolean,
  entries: Schema.Array(FolderFileEntrySchema),
}).annotate({ identifier: "FolderFilesListResult" })
export type FolderFilesListResult = Schema.Schema.Type<
  typeof FolderFilesListResultSchema
>

export const FolderFilesUploadItemSchema = Schema.Struct({
  relativePath: GatewayNonEmptyStringSchema,
  dataBase64: Schema.String,
  ...volumeFilePrecondition,
}).annotate({ identifier: "FolderFilesUploadItem" })
export type FolderFilesUploadItem = Schema.Schema.Type<
  typeof FolderFilesUploadItemSchema
>

export const FolderFilesMutateInputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("mkdir"),
    path: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("rename"),
    path: GatewayNonEmptyStringSchema,
    newName: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("move"),
    path: GatewayNonEmptyStringSchema,
    targetDir: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("delete"),
    generation: Schema.optional(PositiveIntegerSchema),
    expected: Schema.optional(VolumeRevisionSchema),
    operationId: Schema.optional(VolumeRevisionSchema),
    path: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("upload"),
    generation: Schema.optional(PositiveIntegerSchema),
    targetDir: Schema.String,
    files: Schema.Array(FolderFilesUploadItemSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("copy_from_message_file"),
    generation: Schema.optional(PositiveIntegerSchema),
    ...volumeFilePrecondition,
    targetDir: Schema.String,
    taskId: GatewayNonEmptyStringSchema,
    sha256: GatewayNonEmptyStringSchema,
    name: GatewayNonEmptyStringSchema,
  }),
]).annotate({ identifier: "FolderFilesMutateInput" })
export type FolderFilesMutateInput = Schema.Schema.Type<
  typeof FolderFilesMutateInputSchema
>

export const FolderFilesMutateResultSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  versionId: Schema.optional(SpaceFolderVersionIdSchema),
  paths: Schema.Array(Schema.String),
}).annotate({ identifier: "FolderFilesMutateResult" })
export type FolderFilesMutateResult = Schema.Schema.Type<
  typeof FolderFilesMutateResultSchema
>

export const SpaceFolderRoleSchema = Schema.Literals([
  "space_folder",
  "owner_folder",
]).annotate({
  identifier: "SpaceFolderRole",
  description:
    "What a Folder is to the Space it was made in: space_folder is the Space's own folder and owner_folder the folder its owner works in. Each stays with its Space and cannot be detached from it.",
})
export type SpaceFolderRole = Schema.Schema.Type<typeof SpaceFolderRoleSchema>

export const SpaceFolderSchema = Schema.Struct({
  ...SpaceFolderCommonFields,
  role: Schema.NullOr(SpaceFolderRoleSchema).annotate({
    description:
      "The Folder's role in the Space it was made in, or null for any other Folder, which a person may detach from that Space like any Space it is attached to.",
  }),
  family: FolderFamilySchema,
  kindId: FolderKindIdSchema,
  descriptorSchemaVersion: FolderDescriptorSchemaVersionSchema,
  descriptor: FolderDescriptorValueSchema,
  credentialBinding: Schema.NullOr(FolderCredentialBindingRefSchema),
  providerProtocolVersion: FolderProviderProtocolVersionSchema,
  providerArtifactFingerprint: FolderProviderArtifactFingerprintSchema,
  providerRefFormatVersion: GatewayNonEmptyStringSchema,
  writerPolicy: FolderKindMetadataSchema.fields.writerPolicy,
  authority: Schema.optional(FolderAuthoritySchema),
  remotes: Schema.optional(Schema.Array(FolderRemoteRefSchema)),
})
  .check(
    Schema.makeFilter((folder) => {
      if (
        folder.status !== "revoked" &&
        (folder.revokedAt !== null || folder.revocationReceiptId !== null)
      ) {
        return "Non-revoked folders cannot contain revocation state."
      }
      return folder.status === "revoked" &&
        (folder.revokedAt === null || folder.revocationReceiptId === null)
        ? "Revoked folders require a timestamp and receipt."
        : undefined
    }),
  )
  .annotate({ identifier: "SpaceFolder" })
export type SpaceFolder = Schema.Schema.Type<typeof SpaceFolderSchema>

export const FolderAuthoritySetInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  authority: FolderAuthoritySchema,
  localPath: Schema.optional(GatewayNonEmptyStringSchema),
}).annotate({ identifier: "FolderAuthoritySetInput" })
export type FolderAuthoritySetInput = Schema.Schema.Type<
  typeof FolderAuthoritySetInputSchema
>

export const FolderAuthoritySetResultSchema = Schema.Struct({
  folder: SpaceFolderSchema,
  localMirror: Schema.NullOr(FolderLocalMirrorSchema),
}).annotate({ identifier: "FolderAuthoritySetResult" })
export type FolderAuthoritySetResult = Schema.Schema.Type<
  typeof FolderAuthoritySetResultSchema
>

const SpaceFolderRegistrationCommonFields = {
  spaceId: SpaceFolderSpaceIdSchema,
  displayName: GatewayNonEmptyStringSchema,
  mentionHandle: SpaceFolderMentionHandleSchema,
  boundaryRequirement: Schema.NullOr(ExecutionConfinementRequirementSchema),
} as const

export const SpaceFolderRegistrationInputSchema = Schema.Struct({
  ...SpaceFolderRegistrationCommonFields,
  family: FolderFamilySchema,
  kindId: FolderKindIdSchema,
  descriptorSchemaVersion: FolderDescriptorSchemaVersionSchema,
  descriptor: FolderDescriptorValueSchema,
  credentialBinding: Schema.NullOr(FolderCredentialBindingRefSchema),
  authority: Schema.optional(FolderAuthoritySchema),
}).annotate({ identifier: "SpaceFolderRegistrationInput" })
export type SpaceFolderRegistrationInput = Schema.Schema.Type<
  typeof SpaceFolderRegistrationInputSchema
>

export const SpaceFolderRevocationInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  expectedGeneration: SpaceFolderGenerationSchema,
  reason: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "SpaceFolderRevocationInput" })
export type SpaceFolderRevocationInput = Schema.Schema.Type<
  typeof SpaceFolderRevocationInputSchema
>

export const SpaceFolderMentionRenameInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  mentionHandle: SpaceFolderMentionHandleSchema,
}).annotate({ identifier: "SpaceFolderMentionRenameInput" })
export type SpaceFolderMentionRenameInput = Schema.Schema.Type<
  typeof SpaceFolderMentionRenameInputSchema
>

export const SpaceFolderMemberAccessSchema = Schema.Literals([
  "read_only",
  "can_edit",
]).annotate({ identifier: "SpaceFolderMemberAccess" })

export const SpaceFolderAttachmentInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  spaceId: SpaceFolderSpaceIdSchema,
}).annotate({ identifier: "SpaceFolderAttachmentInput" })
export type SpaceFolderAttachmentInput = Schema.Schema.Type<
  typeof SpaceFolderAttachmentInputSchema
>

export const SpaceFolderSharingSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  spaceId: SpaceFolderSpaceIdSchema,
  owner: OwnerPrincipalRefSchema,
  attachments: Schema.Array(
    Schema.Struct({
      spaceId: SpaceFolderSpaceIdSchema,
      attachedBy: OwnerPrincipalRefSchema,
    }),
  ),
}).annotate({ identifier: "SpaceFolderSharing" })
export type SpaceFolderSharing = Schema.Schema.Type<
  typeof SpaceFolderSharingSchema
>

export const SpaceFolderListInputSchema = Schema.Struct({
  spaceId: SpaceFolderSpaceIdSchema,
  includeRevoked: Schema.optional(Schema.Boolean),
}).annotate({ identifier: "SpaceFolderListInput" })
export type SpaceFolderListInput = Schema.Schema.Type<
  typeof SpaceFolderListInputSchema
>

export const SpaceFolderPrewarmPlaceSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  computerId: ComputerIdSchema,
  computerName: GatewayNonEmptyStringSchema,
  displayName: GatewayNonEmptyStringSchema,
  confinement: ExecutionConfinementClassSchema,
  prewarm: Schema.Boolean,
}).annotate({ identifier: "SpaceFolderPrewarmPlace" })
export type SpaceFolderPrewarmPlace = Schema.Schema.Type<
  typeof SpaceFolderPrewarmPlaceSchema
>

export const SpaceFolderPrewarmPlacesSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  places: Schema.Array(SpaceFolderPrewarmPlaceSchema).check(
    Schema.isMaxLength(100),
  ),
}).annotate({ identifier: "SpaceFolderPrewarmPlaces" })
export type SpaceFolderPrewarmPlaces = Schema.Schema.Type<
  typeof SpaceFolderPrewarmPlacesSchema
>

export const SpaceFolderListResultSchema = Schema.Struct({
  folders: Schema.Array(SpaceFolderSchema).check(Schema.isMaxLength(1_000)),
  prewarmed: Schema.optional(
    Schema.Array(SpaceFolderIdSchema)
      .check(Schema.isMaxLength(1_000))
      .annotate({
        description:
          "The listed Folders the Space puts into its VMs ahead of its Tasks, so a checkout there sends only what changed since. A Folder attached by hand starts on and the Space's own folder starts off; configure_folder_prewarm changes it. A Gateway from before 2026-11-20 leaves it out.",
      }),
  ),
  prewarmPlaces: Schema.optional(
    Schema.Array(SpaceFolderPrewarmPlacesSchema)
      .check(Schema.isMaxLength(1_000))
      .annotate({
        description:
          "Per-place prewarm state for each listed Folder across the Space's eligible attached places. Confined places (VMs and sandboxed local computer) start on when the Folder starts on; unconfined places start off until enabled with configure_folder_prewarm.",
      }),
  ),
}).annotate({ identifier: "SpaceFolderListResult" })
export type SpaceFolderListResult = Schema.Schema.Type<
  typeof SpaceFolderListResultSchema
>

export const SpaceFolderKindListResultSchema = Schema.Struct({
  kinds: Schema.Array(
    Schema.Struct({
      metadata: FolderKindMetadataSchema,
      availability: FolderKindAvailabilitySchema,
    }),
  ),
}).annotate({ identifier: "SpaceFolderKindListResult" })
export type SpaceFolderKindListResult = Schema.Schema.Type<
  typeof SpaceFolderKindListResultSchema
>

export const SpaceFolderRestrictionSubjectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("principal"),
    principal: OwnerPrincipalRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space_member"),
    memberId: SpaceFolderMemberIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("grant_class"),
    grantClass: Schema.Literals([
      "space_owner",
      "context_identity",
      "collective",
    ]),
  }),
]).annotate({ identifier: "SpaceFolderRestrictionSubject" })
export type SpaceFolderRestrictionSubject = Schema.Schema.Type<
  typeof SpaceFolderRestrictionSubjectSchema
>

export const SpaceFolderRestrictionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_FOLDER_SCHEMA_VERSION),
  restrictionId: SpaceFolderRestrictionIdSchema,
  spaceId: SpaceFolderSpaceIdSchema,
  folderId: SpaceFolderIdSchema,
  effect: Schema.Literal("deny"),
  subject: SpaceFolderRestrictionSubjectSchema,
  status: Schema.Literals(["active", "revoked"]),
  receiptId: SpaceFolderReceiptIdSchema,
  createdAt: IsoTimestampSchema,
  revokedAt: Schema.NullOr(IsoTimestampSchema),
})
  .check(
    Schema.makeFilter((restriction) =>
      restriction.status === "active" && restriction.revokedAt !== null
        ? "Active restrictions cannot contain revocation state."
        : restriction.status === "revoked" && restriction.revokedAt === null
          ? "Revoked restrictions require a timestamp."
          : undefined,
    ),
  )
  .annotate({ identifier: "SpaceFolderRestriction" })
export type SpaceFolderRestriction = Schema.Schema.Type<
  typeof SpaceFolderRestrictionSchema
>

export const SpaceFolderRestrictionInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  subject: SpaceFolderRestrictionSubjectSchema,
}).annotate({ identifier: "SpaceFolderRestrictionInput" })
export type SpaceFolderRestrictionInput = Schema.Schema.Type<
  typeof SpaceFolderRestrictionInputSchema
>

export const FOLDER_CAPTURE_PEER_PATH = "/gateway/v1/computers/folder-capture"

export const FolderCapturePeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_CAPTURE_SCHEMA_VERSION),
  folderId: SpaceFolderIdSchema,
}).annotate({ identifier: "FolderCapturePeerRequest" })

export const FolderCapturePeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("captured"),
    headOrdinal: SpaceFolderVersionOrdinalSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("not_held") }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Schema.String }),
]).annotate({ identifier: "FolderCapturePeerReply" })

const SpaceFolderVersionRefCommonFields = {
  folderId: SpaceFolderIdSchema,
  versionId: SpaceFolderVersionIdSchema,
  ordinal: SpaceFolderVersionOrdinalSchema,
  folderGeneration: SpaceFolderGenerationSchema,
  descriptorSchemaVersion: FolderDescriptorSchemaVersionSchema,
  providerProtocolVersion: FolderProviderProtocolVersionSchema,
  providerArtifactFingerprint: FolderProviderArtifactFingerprintSchema,
  providerRefFormatVersion: GatewayNonEmptyStringSchema,
  providerRefDigest: GatewayContentAddressSchema,
  providerAttestation: FolderProviderAttestationSchema,
} as const

export const SpaceFolderVersionRefSchema = Schema.Struct({
  ...SpaceFolderVersionRefCommonFields,
  kindId: FolderKindIdSchema,
  providerRef: FolderVersionProviderRefSchema,
}).annotate({ identifier: "SpaceFolderVersionRef" })
export type SpaceFolderVersionRef = Schema.Schema.Type<
  typeof SpaceFolderVersionRefSchema
>

export const SpaceFolderVersionStateSchema = Schema.Literals([
  "prepared",
  "committed_pending_finalize",
  "available",
  "failed",
]).annotate({ identifier: "SpaceFolderVersionState" })
export type SpaceFolderVersionState = Schema.Schema.Type<
  typeof SpaceFolderVersionStateSchema
>

export const SpaceFolderVersionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_FOLDER_VERSION_SCHEMA_VERSION),
  ref: SpaceFolderVersionRefSchema,
  parentVersionRef: Schema.NullOr(SpaceFolderVersionRefSchema),
  producerTaskRef: Schema.NullOr(TaskTaskRefSchema),
  settlementReceiptId: SpaceFolderReceiptIdSchema,
  restoredFromVersionRef: Schema.NullOr(SpaceFolderVersionRefSchema),
  state: SpaceFolderVersionStateSchema,
  createdAt: IsoTimestampSchema,
})
  .check(
    Schema.makeFilter((version) => {
      if (
        version.parentVersionRef !== null &&
        version.parentVersionRef.folderId !== version.ref.folderId
      ) {
        return "A version parent must belong to the same folder."
      }
      return version.restoredFromVersionRef !== null &&
        version.restoredFromVersionRef.folderId !== version.ref.folderId
        ? "A restored version must reference the same folder."
        : undefined
    }),
  )
  .annotate({ identifier: "SpaceFolderVersion" })
export type SpaceFolderVersion = Schema.Schema.Type<
  typeof SpaceFolderVersionSchema
>

/**
 * Head scope names which head a read or settlement addresses. An unqualified
 * Folder head read means canonical; root Task scope additionally requires exact
 * root Task authority and is never selected implicitly.
 */
export const FolderHeadScopeSchema = Schema.Union([
  Schema.Struct({ scope: Schema.Literal("canonical") }),
  Schema.Struct({
    scope: Schema.Literal("root"),
    rootRef: TaskRefSchema,
  }),
]).annotate({ identifier: "FolderHeadScope" })
export type FolderHeadScope = Schema.Schema.Type<typeof FolderHeadScopeSchema>

export const TASK_FOLDER_HEAD_SCHEMA_VERSION = "task-folder-head.v1" as const

/**
 * Provenance of the current root Task head pointer. Every transition names the
 * exact immutable version it came from; a root Task head never copies another
 * root Task's mutable pointer.
 */
export const TaskFolderHeadOriginSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("seeded_from_registration"),
    registrationId: SpaceRegistrationIdSchema,
    registrationRevision: PositiveIntegerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("forked_from_root"),
    sourceRootRef: TaskRefSchema,
    sourceHeadRevision: PositiveIntegerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refreshed_to_canonical"),
    previousVersionRef: SpaceFolderVersionRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("task_settlement"),
    operationId: FolderCommitOperationIdSchema,
    taskRef: TaskTaskRefSchema,
  }),
]).annotate({ identifier: "TaskFolderHeadOrigin" })
export type TaskFolderHeadOrigin = Schema.Schema.Type<
  typeof TaskFolderHeadOriginSchema
>

/**
 * One root Task's independent head for one Folder. `headRevision` is root Task-local
 * and is the compare-and-swap coordinate for ordinary Task settlement; it is
 * not a canonical ordinal and not a global version identity.
 */
export const TaskFolderHeadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_FOLDER_HEAD_SCHEMA_VERSION),
  rootRef: TaskRefSchema,
  folderId: SpaceFolderIdSchema,
  versionRef: SpaceFolderVersionRefSchema,
  headRevision: PositiveIntegerSchema,
  folderGeneration: SpaceFolderGenerationSchema,
  seededFromVersionRef: SpaceFolderVersionRefSchema,
  origin: TaskFolderHeadOriginSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
})
  .check(
    Schema.makeFilter((head) =>
      head.folderId === head.versionRef.folderId &&
      head.folderId === head.seededFromVersionRef.folderId
        ? undefined
        : "A root Task Folder head must identify one Folder.",
    ),
  )
  .annotate({ identifier: "TaskFolderHead" })
export type TaskFolderHead = Schema.Schema.Type<typeof TaskFolderHeadSchema>

export const TaskFolderHeadQuerySchema = Schema.Struct({
  rootRef: TaskRefSchema,
  folderId: SpaceFolderIdSchema,
}).annotate({ identifier: "TaskFolderHeadQuery" })
export type TaskFolderHeadQuery = Schema.Schema.Type<
  typeof TaskFolderHeadQuerySchema
>

const RestrictedTaskFolderIdsSchema = Schema.NonEmptyArray(
  SpaceFolderIdSchema,
).check(
  Schema.isMaxLength(256),
  Schema.makeFilter((folderIds) => {
    if (new Set(folderIds).size !== folderIds.length) {
      return "Restricted root Task folder IDs must be unique."
    }
    const sorted = [...folderIds].sort()
    return folderIds.some((folderId, index) => folderId !== sorted[index])
      ? "Restricted root Task folder IDs must be canonically sorted."
      : undefined
  }),
)

export const TaskFolderScopeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("space_wide") }),
  Schema.Struct({
    kind: Schema.Literal("restricted"),
    folderIds: RestrictedTaskFolderIdsSchema,
  }),
]).annotate({ identifier: "TaskFolderScope" })
export type TaskFolderScope = Schema.Schema.Type<typeof TaskFolderScopeSchema>

export const SPACE_WIDE_TASK_FOLDER_SCOPE = Schema.decodeUnknownSync(
  TaskFolderScopeSchema,
)({ kind: "space_wide" })

export const TaskFolderScopeRevisionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_FOLDER_SCOPE_SCHEMA_VERSION),
  revisionId: TaskFolderScopeRevisionIdSchema,
  rootRef: TaskRefSchema,
  sequence: PositiveIntegerSchema,
  scope: TaskFolderScopeSchema,
  actor: OwnerPrincipalRefSchema,
  receiptId: SpaceFolderReceiptIdSchema,
  createdAt: IsoTimestampSchema,
}).annotate({ identifier: "TaskFolderScopeRevision" })
export type TaskFolderScopeRevision = Schema.Schema.Type<
  typeof TaskFolderScopeRevisionSchema
>

export const WorkspaceFolderAccessSchema = Schema.Literals([
  "read_only",
  "read_write",
]).annotate({ identifier: "WorkspaceFolderAccess" })
export type WorkspaceFolderAccess = Schema.Schema.Type<
  typeof WorkspaceFolderAccessSchema
>

const TaskFolderBindingCommonFields = {
  schemaVersion: Schema.Literal(TASK_FOLDER_BINDING_SCHEMA_VERSION),
  bindingId: TaskFolderBindingIdSchema,
  taskRef: TaskTaskRefSchema,
  folderId: SpaceFolderIdSchema,
  registration: FolderSpaceRegistrationSchema,
  rootScopeRevisionId: TaskFolderScopeRevisionIdSchema,
  initiator: TaskFolderBindingInitiatorSchema,
  phase: TaskFolderBindingPhaseSchema,
  status: Schema.Literals(["active", "released", "revoked", "refused"]),
  grantReceiptId: SpaceFolderReceiptIdSchema,
  createdAt: IsoTimestampSchema,
} as const

export const WorkspaceTaskFolderBindingSchema = Schema.Struct({
  ...TaskFolderBindingCommonFields,
  kind: Schema.Literal("workspace"),
  access: WorkspaceFolderAccessSchema,
  baseVersionRef: SpaceFolderVersionRefSchema,
  folderName: TaskFolderNameSchema,
}).check(
  Schema.makeFilter((binding) =>
    binding.folderId === binding.baseVersionRef.folderId
      ? undefined
      : "A workspace binding and base version must identify one folder.",
  ),
)

export type WorkspaceTaskFolderBinding = Schema.Schema.Type<
  typeof WorkspaceTaskFolderBindingSchema
>

export const TaskFolderBindingSchema =
  WorkspaceTaskFolderBindingSchema.annotate({
    identifier: "TaskFolderBinding",
  })
export type TaskFolderBinding = Schema.Schema.Type<
  typeof TaskFolderBindingSchema
>

export const TaskFolderBindingSetSchema = Schema.Struct({
  revision: PositiveIntegerSchema,
  bindings: Schema.Array(TaskFolderBindingSchema).check(
    Schema.isMaxLength(256),
  ),
  primaryFolderId: Schema.NullOr(SpaceFolderIdSchema),
})
  .check(
    Schema.makeFilter((set) => {
      const bindingIds = set.bindings.map((binding) => binding.bindingId)
      if (new Set(bindingIds).size !== bindingIds.length) {
        return "Task folder binding IDs must be unique."
      }
      const folderIds = set.bindings.map((binding) => binding.folderId)
      if (new Set(folderIds).size !== folderIds.length) {
        return "A Task may bind a Folder only once."
      }
      const folderNames = set.bindings.flatMap((binding) =>
        binding.kind === "workspace" ? [binding.folderName] : [],
      )
      if (new Set(folderNames).size !== folderNames.length) {
        return "Each Folder a Task binds has a folder name of its own."
      }
      const activeWorkspaceBindings = set.bindings.filter(
        (binding) =>
          binding.kind === "workspace" && binding.status === "active",
      )
      if (activeWorkspaceBindings.length === 0) {
        return set.primaryFolderId === null
          ? undefined
          : "A Task without active workspace bindings cannot have a primary Folder."
      }
      if (set.primaryFolderId === null) {
        return "A Task with an active workspace binding requires a primary Folder."
      }
      return activeWorkspaceBindings.some(
        (binding) => binding.folderId === set.primaryFolderId,
      )
        ? undefined
        : "The primary folder must identify an active workspace binding."
    }),
  )
  .annotate({ identifier: "TaskFolderBindingSet" })
export type TaskFolderBindingSet = Schema.Schema.Type<
  typeof TaskFolderBindingSetSchema
>

export const PersonTaskFolderBindingSchema = Schema.Struct({
  bindingId: TaskFolderBindingIdSchema,
  folderId: SpaceFolderIdSchema,
  kind: Schema.Literal("workspace"),
  status: TaskFolderBindingCommonFields.status,
  phase: TaskFolderBindingPhaseSchema,
  access: Schema.optional(WorkspaceFolderAccessSchema),
  folderName: Schema.optional(TaskFolderNameSchema),
}).annotate({ identifier: "PersonTaskFolderBinding" })

export const PersonTaskFolderBindingSetSchema = Schema.Struct({
  revision: PositiveIntegerSchema,
  bindings: Schema.Array(PersonTaskFolderBindingSchema),
  primaryFolderId: Schema.NullOr(SpaceFolderIdSchema),
}).annotate({
  identifier: "PersonTaskFolderBindingSet",
  description:
    "The Folders a Task binds, as a person's client reads them: each binding's Folder, kind and status, a workspace binding's access and folder name, and the primary Folder. The registration and base version each binding holds stay on the Gateway.",
})
export type PersonTaskFolderBindingSet = Schema.Codec.Encoded<
  typeof PersonTaskFolderBindingSetSchema
>

export function personTaskFolderBindings(
  set: Schema.Codec.Encoded<typeof TaskFolderBindingSetSchema>,
): PersonTaskFolderBindingSet {
  return {
    revision: set.revision,
    primaryFolderId: set.primaryFolderId,
    bindings: set.bindings.map((binding) =>
      binding.kind === "workspace"
        ? {
            bindingId: binding.bindingId,
            folderId: binding.folderId,
            kind: binding.kind,
            status: binding.status,
            phase: binding.phase,
            access: binding.access,
            folderName: binding.folderName,
          }
        : {
            bindingId: binding.bindingId,
            folderId: binding.folderId,
            kind: binding.kind,
            status: binding.status,
            phase: binding.phase,
          },
    ),
  }
}

export const AttemptResourceWorkspacePlanSchema = Schema.Struct({
  bindingId: TaskFolderBindingIdSchema,
  folderId: SpaceFolderIdSchema,
  workspaceId: FolderWorkspaceIdSchema,
  leaseId: FolderWorkspaceLeaseIdSchema,
  baseVersionRef: SpaceFolderVersionRefSchema,
  settlementVersionRef: SpaceFolderVersionRefSchema,
  access: WorkspaceFolderAccessSchema,
  targetPath: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "AttemptResourceWorkspacePlan" })

/**
 * Immutable Folder authority carried across every Invocation provider
 * boundary. Gate owns the wire schema; Distro owns deterministic construction
 * of its host-private workspace and lease identities.
 */
export const FolderWorkspaceContinuationRefSchema = Schema.Struct({
  workspaceId: FolderWorkspaceIdSchema,
  generation: PositiveIntegerSchema,
  taskPlaceBinding: TaskPlaceBindingSchema,
  settlementDigest: GatewayContentAddressSchema,
}).annotate({ identifier: "FolderWorkspaceContinuationRef" })
export type FolderWorkspaceContinuationRef = Schema.Schema.Type<
  typeof FolderWorkspaceContinuationRefSchema
>

export const FolderWorkspaceContinuationBindingSchema = Schema.Struct({
  bindingId: TaskFolderBindingIdSchema,
  predecessor: FolderWorkspaceContinuationRefSchema,
}).annotate({ identifier: "FolderWorkspaceContinuationBinding" })
export type FolderWorkspaceContinuationBinding = Schema.Schema.Type<
  typeof FolderWorkspaceContinuationBindingSchema
>

export const FolderPreparationAuthoritySchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_PREPARATION_AUTHORITY_SCHEMA_VERSION),
  personId: GatewayNonEmptyStringSchema,
  spaceId: GatewayNonEmptyStringSchema,
  runtimeGraphFingerprint: GatewayContentAddressSchema,
  spaceProjectionRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  configurationDigest: GatewayContentAddressSchema,
  recipesDigest: GatewayContentAddressSchema,
  recipes: ExecutionPreparationRecipesSchema.check(Schema.isMaxLength(256)),
  digest: GatewayContentAddressSchema,
}).annotate({ identifier: "FolderPreparationAuthority" })
export type FolderPreparationAuthority = Schema.Schema.Type<
  typeof FolderPreparationAuthoritySchema
>

export const HistoricalAttemptResourceAuthoritySnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    INVOCATION_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION_V2,
  ),
  taskId: GatewayNonEmptyStringSchema,
  attemptId: GatewayNonEmptyStringSchema,
  bindingRevision: PositiveIntegerSchema,
  bindingSet: TaskFolderBindingSetSchema,
  workspacePlans: Schema.Array(AttemptResourceWorkspacePlanSchema).check(
    Schema.isMaxLength(256),
  ),
}).check(
  Schema.makeFilter((snapshot) => {
    if (snapshot.bindingSet.revision !== snapshot.bindingRevision) {
      return "Invocation Folder authority revision does not match its binding set."
    }
    if (
      snapshot.bindingSet.bindings.some(
        (binding) => binding.taskRef.taskId !== snapshot.taskId,
      )
    ) {
      return "Invocation Folder authority bindings must identify the snapshot Task."
    }
    const active = snapshot.bindingSet.bindings.filter(
      (binding) => binding.kind === "workspace" && binding.status === "active",
    )
    if (active.length !== snapshot.workspacePlans.length) {
      return "Invocation Folder authority must plan every active workspace binding exactly once."
    }
    return active.every((binding, index) => {
      const plan = snapshot.workspacePlans[index]
      return (
        binding.kind === "workspace" &&
        plan?.bindingId === binding.bindingId &&
        plan.folderId === binding.folderId &&
        plan.baseVersionRef.folderId === binding.folderId &&
        plan.settlementVersionRef.folderId === binding.folderId &&
        plan.access === binding.access
      )
    })
      ? undefined
      : "Invocation Folder workspace plans must preserve binding order, identity, base, and access."
  }),
)
export const PreviousAttemptResourceAuthoritySnapshotSchema = Schema.Struct({
  ...HistoricalAttemptResourceAuthoritySnapshotSchema.fields,
  schemaVersion: Schema.Literal(
    INVOCATION_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION_V3,
  ),
  taskPlaceBinding: Schema.NullOr(TaskPlaceBindingSchema),
  workspaceContinuations: Schema.Array(
    FolderWorkspaceContinuationBindingSchema,
  ).check(Schema.isMaxLength(256)),
}).check(
  Schema.makeFilter((snapshot) => {
    const historical = {
      schemaVersion: INVOCATION_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION_V2,
      taskId: snapshot.taskId,
      attemptId: snapshot.attemptId,
      bindingRevision: snapshot.bindingRevision,
      bindingSet: snapshot.bindingSet,
      workspacePlans: snapshot.workspacePlans,
    }
    if (
      !Schema.is(HistoricalAttemptResourceAuthoritySnapshotSchema)(historical)
    )
      return "Folder authority must preserve the exact Task binding plan."
    if (
      snapshot.workspacePlans.length > 0 &&
      snapshot.taskPlaceBinding === null
    )
      return "Private Folder workspace plans require an admitted place binding."
    if (
      snapshot.taskPlaceBinding !== null &&
      snapshot.taskPlaceBinding.taskId !== snapshot.taskId
    )
      return "Folder workspace place belongs to another Task."
    const bindings = new Set(
      snapshot.workspacePlans.map((plan) => plan.bindingId),
    )
    const selected = new Set<string>()
    for (const continuation of snapshot.workspaceContinuations) {
      if (
        !bindings.has(continuation.bindingId) ||
        selected.has(continuation.bindingId) ||
        continuation.predecessor.taskPlaceBinding.taskId !== snapshot.taskId
      )
        return "Folder continuation must name one exact bound predecessor per workspace."
      const place = snapshot.taskPlaceBinding
      const previous = continuation.predecessor.taskPlaceBinding
      if (
        place === null ||
        previous.workspaceIsolationOwner !== place.workspaceIsolationOwner ||
        previous.placeId === place.placeId ||
        previous.generation >= place.generation
      )
        return "Folder continuation requires an earlier place generation of the same kind."
      selected.add(continuation.bindingId)
    }
    return undefined
  }),
)

export const CurrentAttemptResourceAuthoritySnapshotSchema = Schema.Struct({
  ...PreviousAttemptResourceAuthoritySnapshotSchema.fields,
  schemaVersion: Schema.Literal(
    ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION,
  ),
  preparationAuthority: Schema.NullOr(FolderPreparationAuthoritySchema),
  resourceUsage: Schema.optional(Schema.Literal("none")),
}).check(
  Schema.makeFilter((snapshot) => {
    if (
      snapshot.bindingSet.bindings.some(
        (binding) => binding.taskRef.taskId !== snapshot.taskId,
      )
    )
      return "Invocation Folder authority bindings must identify the snapshot Task."
    const validationSnapshot =
      snapshot.resourceUsage === "none"
        ? {
            ...snapshot,
            bindingSet: {
              ...snapshot.bindingSet,
              primaryFolderId: null,
              bindings: [],
            },
          }
        : snapshot
    if (
      !Schema.is(PreviousAttemptResourceAuthoritySnapshotSchema)({
        ...validationSnapshot,
        schemaVersion: INVOCATION_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION_V3,
      })
    )
      return "Folder authority must preserve its admitted place and continuation."
    return snapshot.workspacePlans.length > 0 &&
      snapshot.preparationAuthority === null
      ? "Folder workspaces require frozen Space preparation authority."
      : undefined
  }),
)

export const AttemptResourceAuthoritySnapshotSchema = Schema.Union([
  HistoricalAttemptResourceAuthoritySnapshotSchema,
  PreviousAttemptResourceAuthoritySnapshotSchema,
  CurrentAttemptResourceAuthoritySnapshotSchema,
])
export type AttemptResourceAuthoritySnapshot = Schema.Schema.Type<
  typeof AttemptResourceAuthoritySnapshotSchema
>

export const EMPTY_TASK_FOLDER_BINDING_SET = Schema.decodeUnknownSync(
  TaskFolderBindingSetSchema,
)({ revision: 1, bindings: [], primaryFolderId: null })

export const TaskFolderBindingRequestSchema = Schema.Struct({
  taskRef: TaskTaskRefSchema,
  rootRef: TaskRefSchema,
  rootScopeRevisionId: TaskFolderScopeRevisionIdSchema,
  selections: Schema.NonEmptyArray(
    Schema.Struct({
      registrationId: SpaceRegistrationIdSchema,
      registrationRevision: PositiveIntegerSchema,
      requestedAccess: Schema.NullOr(WorkspaceFolderAccessSchema),
    }),
  ).check(
    Schema.isMaxLength(256),
    Schema.makeFilter((selections) => {
      const registrationIds = selections.map(
        (selection) => selection.registrationId,
      )
      return new Set(registrationIds).size === registrationIds.length
        ? undefined
        : "A binding request may select each Folder registration only once."
    }),
  ),
  primaryRegistrationId: Schema.NullOr(SpaceRegistrationIdSchema),
  initiator: TaskFolderBindingInitiatorSchema,
  reason: GatewayNonEmptyStringSchema,
  idempotencyKey: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "TaskFolderBindingRequest" })
export type TaskFolderBindingRequest = Schema.Schema.Type<
  typeof TaskFolderBindingRequestSchema
>

export const FolderSpaceRegistrationInputSchema = Schema.Struct({
  registrationId: SpaceRegistrationIdSchema,
  destinationSpaceId: SpaceFolderSpaceIdSchema,
  folderId: SpaceFolderIdSchema,
  mentionHandle: SpaceFolderMentionHandleSchema,
}).annotate({ identifier: "FolderSpaceRegistrationInput" })
export type FolderSpaceRegistrationInput = Schema.Schema.Type<
  typeof FolderSpaceRegistrationInputSchema
>

export const TaskFolderBindingProposalSchema = Schema.Struct({
  taskRef: TaskTaskRefSchema,
  rootRef: TaskRefSchema,
  rootScopeRevisionId: TaskFolderScopeRevisionIdSchema,
  selections: Schema.NonEmptyArray(
    Schema.Struct({
      mentionHandle: SpaceFolderMentionHandleSchema,
      requestedAccess: Schema.NullOr(WorkspaceFolderAccessSchema),
    }),
  ).check(
    Schema.isMaxLength(256),
    Schema.makeFilter((selections) => {
      const handles = selections.map((selection) => selection.mentionHandle)
      return new Set(handles).size === handles.length
        ? undefined
        : "A binding proposal may name each Folder handle only once."
    }),
  ),
  primaryMentionHandle: Schema.NullOr(SpaceFolderMentionHandleSchema),
  initiator: Schema.Literal("worker"),
  reason: GatewayNonEmptyStringSchema,
  idempotencyKey: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "TaskFolderBindingProposal" })
export type TaskFolderBindingProposal = Schema.Schema.Type<
  typeof TaskFolderBindingProposalSchema
>

export const TaskFolderExecutionContextSchema = Schema.Struct({
  taskRef: TaskTaskRefSchema,
  attemptId: SpaceFolderAttemptIdSchema,
  taskPlaceBinding: TaskPlaceBindingSchema,
  physicalReceipt: PhysicalExecutionReceiptSchema,
  recordedAt: IsoTimestampSchema,
})
  .check(
    Schema.makeFilter((context) => {
      const identity = context.physicalReceipt.executionIdentity
      const place = context.taskPlaceBinding
      return place.taskId !== context.taskRef.taskId ||
        context.physicalReceipt.cellId !== place.placeId ||
        context.physicalReceipt.provider.providerId !== place.providerId ||
        context.physicalReceipt.profileId !== place.profileId ||
        identity.identityClass !== "task" ||
        identity.taskId !== context.taskRef.taskId ||
        identity.attemptId !== context.attemptId
        ? "A Task execution context must bind the exact Task, Task place, Invocation attempt, and physical cell."
        : undefined
    }),
  )
  .annotate({ identifier: "TaskFolderExecutionContext" })
export type TaskFolderExecutionContext = Schema.Schema.Type<
  typeof TaskFolderExecutionContextSchema
>

export const FolderPreparedCacheMountSchema = Schema.Struct({
  cacheKey: GatewayNonEmptyStringSchema,
  mountId: FolderMountIdSchema,
  targetPath: GatewayNonEmptyStringSchema,
  resume: Schema.optional(
    Schema.Struct({
      ...ExecutionPreparationResumeSchema.fields,
      contentDigest: GatewayContentAddressSchema,
    }),
  ),
}).annotate({ identifier: "FolderPreparedCacheMount" })
export type FolderPreparedCacheMount = Schema.Schema.Type<
  typeof FolderPreparedCacheMountSchema
>

export const FOLDER_LOGICAL_MATERIALIZATION_PAGE_ENTRIES = 4_000

const MAXIMUM_SYMBOLIC_LINK_EXPANSIONS = 40

export type FolderTreeSymbolicLinkRefusal = {
  readonly path: string
  readonly reason:
    | "outside_root"
    | "unresolvable"
    | "beneath_link"
    | "folded_collision"
}

const treePathFoldKey = (path: string) => path.normalize("NFC").toLowerCase()

const isPlainTreePath = (path: string) =>
  !path.includes("\u0000") &&
  path
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..")

const symbolicLinkResolution = (
  path: string,
  target: string,
  links: ReadonlyMap<string, string>,
  spell: (segment: string) => string,
): FolderTreeSymbolicLinkRefusal | undefined => {
  const resolved: string[] = []
  const pending = [
    ...target.split("/").reverse(),
    ...path.split("/").slice(0, -1).reverse(),
  ]
  let expansions = 0
  while (pending.length > 0) {
    const segment = pending.pop()!
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      if (resolved.length === 0) return { path, reason: "outside_root" }
      resolved.pop()
      continue
    }
    resolved.push(spell(segment))
    const next = links.get(resolved.join("/"))
    if (next === undefined) continue
    expansions += 1
    if (expansions > MAXIMUM_SYMBOLIC_LINK_EXPANSIONS)
      return { path, reason: "unresolvable" }
    if (next.startsWith("/")) return { path, reason: "outside_root" }
    resolved.pop()
    pending.push(...next.split("/").reverse())
  }
  return undefined
}

export function folderTreeSymbolicLinkRefusal(
  entries: ReadonlyArray<
    | { readonly kind: "directory" | "file"; readonly path: string }
    | {
        readonly kind: "symlink"
        readonly path: string
        readonly target: string
      }
  >,
): FolderTreeSymbolicLinkRefusal | undefined {
  const links = new Map<string, string>()
  const foldedLinks = new Map<string, string>()
  for (const entry of entries)
    if (entry.kind === "symlink") {
      const folded = treePathFoldKey(entry.path)
      const earlier = foldedLinks.get(folded)
      if (earlier !== undefined && earlier !== entry.target)
        return { path: entry.path, reason: "folded_collision" }
      links.set(entry.path, entry.target)
      foldedLinks.set(folded, entry.target)
    }
  const outside = (path: string) => ({ path, reason: "outside_root" as const })
  for (const entry of entries) {
    if (!isPlainTreePath(entry.path)) return outside(entry.path)
    const segments = treePathFoldKey(entry.path).split("/")
    for (let depth = 1; depth < segments.length; depth += 1)
      if (foldedLinks.has(segments.slice(0, depth).join("/")))
        return { path: entry.path, reason: "beneath_link" }
  }
  for (const [path, target] of links) {
    if (
      target.startsWith("/") ||
      target.includes("\\") ||
      target.includes("\u0000")
    )
      return outside(path)
    const refusal =
      symbolicLinkResolution(path, target, links, (segment) => segment) ??
      symbolicLinkResolution(path, target, foldedLinks, treePathFoldKey)
    if (refusal !== undefined) return refusal
  }
  return undefined
}

export function folderTreeSymbolicLinkRefusalMessage(
  refusal: FolderTreeSymbolicLinkRefusal,
) {
  return refusal.reason === "outside_root"
    ? `Symbolic link ${refusal.path} resolves outside its tree root.`
    : refusal.reason === "folded_collision"
      ? `Symbolic link ${refusal.path} differs from another link only by letter case or Unicode normalization and points elsewhere; case-insensitive volumes cannot hold both.`
      : refusal.reason === "beneath_link"
        ? `Folder tree entry ${refusal.path} sits beneath a symbolic link; every parent of an entry must be a directory.`
        : `Symbolic link ${refusal.path} never resolves: it loops or nests more than ${String(MAXIMUM_SYMBOLIC_LINK_EXPANSIONS)} links.`
}

export const FolderSymbolicLinkTargetSchema =
  GatewayNonEmptyStringSchema.annotate({
    identifier: "FolderSymbolicLinkTarget",
  })

export const FolderLogicalMaterializationEntrySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("directory"),
    path: GatewayNonEmptyStringSchema,
    mode: NonNegativeIntegerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    path: GatewayNonEmptyStringSchema,
    mode: NonNegativeIntegerSchema,
    contentDigest: GatewayContentAddressSchema,
    byteLength: NonNegativeIntegerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("symlink"),
    path: GatewayNonEmptyStringSchema,
    target: FolderSymbolicLinkTargetSchema,
  }),
]).annotate({
  ...KEPT_EXACT_CONTRACT_BODY,
  identifier: "FolderLogicalMaterializationEntry",
})
export type FolderLogicalMaterializationEntry = Schema.Schema.Type<
  typeof FolderLogicalMaterializationEntrySchema
>

export const FolderLogicalMaterializationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_LOGICAL_MATERIALIZATION_SCHEMA_VERSION),
  logicalTarget: GatewayNonEmptyStringSchema,
  entries: Schema.Array(FolderLogicalMaterializationEntrySchema),
  totalBytes: NonNegativeIntegerSchema,
  treeFingerprint: GatewayContentAddressSchema,
})
  .annotate(KEPT_EXACT_CONTRACT_BODY)
  .check(
    Schema.makeFilter((value) => {
      const paths = value.entries.map((entry) => entry.path)
      return new Set(paths).size === paths.length
        ? undefined
        : "A logical Folder materialization requires unique paths."
    }),
    Schema.makeFilter((value) =>
      value.entries
        .filter(
          (
            entry,
          ): entry is Extract<
            FolderLogicalMaterializationEntry,
            { readonly kind: "file" }
          > => entry.kind === "file",
        )
        .reduce((total, entry) => total + entry.byteLength, 0) ===
      value.totalBytes
        ? undefined
        : "A logical Folder materialization byte total must match its files.",
    ),
  )
  .annotate({ identifier: "FolderLogicalMaterialization" })
export type FolderLogicalMaterialization = Schema.Schema.Type<
  typeof FolderLogicalMaterializationSchema
>

export const FolderLogicalMaterializationSetSchema = Schema.NonEmptyArray(
  FolderLogicalMaterializationSchema,
)
  .check(
    Schema.makeFilter((materializations) => {
      const target = materializations[0].logicalTarget
      return materializations.every(
        (materialization) => materialization.logicalTarget === target,
      )
        ? undefined
        : "Logical Folder materialization chunks require one exact target."
    }),
    Schema.makeFilter((materializations) => {
      const paths = materializations.flatMap((materialization) =>
        materialization.entries.map((entry) => entry.path),
      )
      return paths.every(
        (path, index) => index === 0 || paths[index - 1]! < path,
      )
        ? undefined
        : "Logical Folder materialization chunks require one strictly ordered path set."
    }),
    Schema.makeFilter((materializations) => {
      const refusal = folderTreeSymbolicLinkRefusal(
        materializations.flatMap((materialization) => materialization.entries),
      )
      return refusal === undefined
        ? undefined
        : folderTreeSymbolicLinkRefusalMessage(refusal)
    }),
  )
  .annotate({ identifier: "FolderLogicalMaterializationSet" })
export type FolderLogicalMaterializationSet = Schema.Schema.Type<
  typeof FolderLogicalMaterializationSetSchema
>

export const FolderPlaceOwnedIsolationSchema = Schema.Struct({
  owner: Schema.Literal("place_owned"),
  logicalInputs: FolderLogicalMaterializationSetSchema,
  preparedCacheInputs: Schema.optional(
    Schema.Array(FolderLogicalMaterializationSetSchema).check(
      Schema.isMaxLength(256),
    ),
  ),
  logicalSettlement: Schema.NullOr(FolderLogicalMaterializationSetSchema),
}).annotate({ identifier: "FolderPlaceOwnedIsolation" })

function preparedCacheInputIssue(input: {
  readonly isolation: Schema.Schema.Type<typeof FolderPlaceOwnedIsolationSchema>
  readonly preparedCacheMounts: ReadonlyArray<
    Schema.Schema.Type<typeof FolderPreparedCacheMountSchema>
  >
  readonly targetPath: string
}) {
  const targets = (input.isolation.preparedCacheInputs ?? []).map(
    (pages) => pages[0].logicalTarget,
  )
  const mounts = input.preparedCacheMounts
  return targets.length === mounts.length &&
    new Set(targets).size === targets.length &&
    new Set(mounts.map((mount) => mount.targetPath)).size === mounts.length &&
    new Set(mounts.map((mount) => mount.mountId)).size === mounts.length &&
    mounts.every(
      (mount) =>
        mount.targetPath.startsWith(`${input.targetPath}/`) &&
        targets.includes(mount.targetPath),
    )
    ? undefined
    : "Prepared Folder inputs require their exact distinct cache mount identities."
}

export const TASK_FOLDER_TARGET_PATH = "/folders" as const

export const FolderOnDiskExecutionMountSchema = Schema.Struct({
  placement: Schema.Literal("on_disk"),
  folderId: SpaceFolderIdSchema,
  bindingId: TaskFolderBindingIdSchema,
  versionRef: SpaceFolderVersionRefSchema,
  access: WorkspaceFolderAccessSchema,
  folderName: TaskFolderNameSchema,
  targetPath: GatewayNonEmptyStringSchema,
  readView: GatewayNonEmptyStringSchema,
  sharedReadPaths: Schema.optionalKey(
    Schema.Array(GatewayNonEmptyStringSchema).check(Schema.isMaxLength(64)),
  ),
  sharedWritePaths: Schema.Array(GatewayNonEmptyStringSchema).check(
    Schema.isMaxLength(64),
  ),
  taskFolder: GatewayNonEmptyStringSchema,
  ownFiles: Schema.optionalKey(GatewayNonEmptyStringSchema),
  accountFiles: Schema.optionalKey(GatewayNonEmptyStringSchema),
}).annotate({
  identifier: "FolderOnDiskExecutionMount",
  description:
    "A Folder on this computer's disk at folderName in the Task folder, a real folder checkout makes there: the Task's own copy, or for a read_only Folder a copy the Task cannot write, which is readView. ownFiles holds the Task's own files until a checkout moves them to .outer/files in the Task folder; accountFiles is the person's account files, read-only.",
})

export const FolderCopiedInExecutionMountSchema = Schema.Struct({
  placement: Schema.Literal("copied_in"),
  folderId: SpaceFolderIdSchema,
  bindingId: TaskFolderBindingIdSchema,
  workspaceId: FolderWorkspaceIdSchema,
  workspaceGeneration: PositiveIntegerSchema,
  versionRef: SpaceFolderVersionRefSchema,
  materializationReceiptId: SpaceFolderReceiptIdSchema,
  custodyId: FolderCustodyIdSchema,
  materializationBaseKey: GatewayNonEmptyStringSchema,
  preparedCacheMounts: Schema.Array(FolderPreparedCacheMountSchema).check(
    Schema.isMaxLength(256),
  ),
  taskPlaceBinding: TaskPlaceBindingSchema,
  isolation: FolderPlaceOwnedIsolationSchema,
  access: WorkspaceFolderAccessSchema,
  folderName: TaskFolderNameSchema,
  targetPath: GatewayNonEmptyStringSchema,
})
  .check(Schema.makeFilter(preparedCacheInputIssue))
  .annotate({
    identifier: "FolderCopiedInExecutionMount",
    description: "A Folder copied into a place that holds only its own copies.",
  })

export const FolderExecutionMountSchema = Schema.Union([
  FolderOnDiskExecutionMountSchema,
  FolderCopiedInExecutionMountSchema,
]).annotate({ identifier: "FolderExecutionMount" })
export type FolderExecutionMount = Schema.Schema.Type<
  typeof FolderExecutionMountSchema
>

export const TaskWithFolderSchema = Schema.Struct({
  taskId: GatewayNonEmptyStringSchema,
  access: WorkspaceFolderAccessSchema,
  folder: Schema.optionalKey(GatewayNonEmptyStringSchema),
  readPaths: Schema.Array(GatewayNonEmptyStringSchema).check(
    Schema.isMaxLength(64),
  ),
}).annotate({
  identifier: "TaskWithFolder",
  description:
    "The Task this one runs with: its folder in the instance when this computer holds it, the read-only checkouts in it, and whether this Task may write there. A read_only Task writes nothing but its own scratch.",
})
export type TaskWithFolder = Schema.Schema.Type<typeof TaskWithFolderSchema>

export const TaskFolderExecutionDirectorySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ephemeral_scratch"),
    taskRef: TaskTaskRefSchema,
    bindingRevision: PositiveIntegerSchema,
    cwd: GatewayNonEmptyStringSchema,
    mounts: Schema.Array(FolderExecutionMountSchema).check(
      Schema.isMaxLength(0),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("task_folder"),
    taskRef: TaskTaskRefSchema,
    bindingRevision: PositiveIntegerSchema,
    cwd: Schema.Literal(TASK_FOLDER_TARGET_PATH),
    taskFolder: GatewayNonEmptyStringSchema,
    ownFiles: Schema.optionalKey(GatewayNonEmptyStringSchema),
    mounts: Schema.Array(FolderExecutionMountSchema).check(
      Schema.isMaxLength(0),
    ),
    withTask: Schema.optionalKey(TaskWithFolderSchema),
  }).annotate({
    description:
      "A Task whose runner holds none of its Folders, on this computer's disk: it starts in its Task folder, which holds temporary/ and, after a checkout, .outer/files; ownFiles holds the Task's own files until then. A read_only withTask writes only in temporary/.",
  }),
  Schema.Struct({
    kind: Schema.Literal("folder_workspace"),
    taskRef: TaskTaskRefSchema,
    bindingRevision: PositiveIntegerSchema,
    primaryFolderId: SpaceFolderIdSchema,
    cwd: GatewayNonEmptyStringSchema,
    mounts: Schema.NonEmptyArray(FolderExecutionMountSchema).check(
      Schema.isMaxLength(256),
    ),
    withTask: Schema.optionalKey(TaskWithFolderSchema),
  }).check(
    Schema.makeFilter((directory) => {
      const mountTargets = directory.mounts.map((mount) => mount.targetPath)
      if (new Set(mountTargets).size !== mountTargets.length) {
        return "A Task execution mount table must have unique target paths."
      }
      const folderNames = directory.mounts.map((mount) => mount.folderName)
      if (new Set(folderNames).size !== folderNames.length) {
        return "Each Folder in a Task's execution mount table has a folder name of its own."
      }
      const primary = directory.mounts.find(
        (mount) => mount.folderId === directory.primaryFolderId,
      )
      return primary !== undefined &&
        (primary.targetPath === directory.cwd ||
          directory.cwd.startsWith(`${primary.targetPath}/`) ||
          (primary.placement === "on_disk" &&
            directory.cwd === TASK_FOLDER_TARGET_PATH))
        ? undefined
        : "The Task cwd must be the Task folder, the primary Folder mount target or a directory inside it."
    }),
  ),
]).annotate({ identifier: "TaskFolderExecutionDirectory" })
export type TaskFolderExecutionDirectory = Schema.Schema.Type<
  typeof TaskFolderExecutionDirectorySchema
>

export function executionTaskFolderOf(
  directory: TaskFolderExecutionDirectory | undefined,
) {
  if (directory?.kind === "task_folder")
    return { taskFolder: directory.taskFolder, ownFiles: directory.ownFiles }
  if (directory?.kind !== "folder_workspace") return undefined
  const mount = directory.mounts.find(
    (candidate) => candidate.placement === "on_disk",
  )
  return mount?.placement === "on_disk"
    ? { taskFolder: mount.taskFolder, ownFiles: mount.ownFiles }
    : undefined
}

export const TASK_WORKSPACE = "workspace" as const
export const TASK_PROCESSOR = "processor" as const
export const TASK_EXTRA = "extra" as const
export const BEFORE_CHECKOUT_SUFFIX = ".before-checkout" as const

export function spaceFolderMountTargetPath(folderId: SpaceFolderId) {
  return `${TASK_FOLDER_TARGET_PATH}/${encodeURIComponent(folderId)}`
}

export const ManagedFileTreePathSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((path) => {
    if (path.startsWith("/") || path.startsWith("\\")) {
      return "Managed tree paths must be relative."
    }
    const segments = path.split(/[\\/]/u)
    return segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === "..",
    )
      ? "Managed tree paths must be canonical and traversal-free."
      : undefined
  }),
)
  .annotate({ identifier: "AttemptResourceAuthoritySnapshot" })
  .pipe(Schema.brand("ManagedFileTreePath"))
  .annotate({
    identifier: "ManagedFileTreePath",
  })
export type ManagedFileTreePath = Schema.Schema.Type<
  typeof ManagedFileTreePathSchema
>

const ManagedFileModeSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(0o777),
)

export const ManagedFileTreeNameSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((name) =>
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\u0000")
      ? "A managed tree entry name is one path segment."
      : undefined,
  ),
).annotate({ identifier: "ManagedFileTreeName" })

export const ManagedFileTreeComputerEntrySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("file"),
    name: ManagedFileTreeNameSchema,
    blobAddress: GatewayContentAddressSchema,
    byteLength: NonNegativeIntegerSchema,
    mode: ManagedFileModeSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("directory"),
    name: ManagedFileTreeNameSchema,
    mode: ManagedFileModeSchema,
    tree: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("symlink"),
    name: ManagedFileTreeNameSchema,
    target: FolderSymbolicLinkTargetSchema,
  }),
]).annotate({ identifier: "ManagedFileTreeNodeEntry" })
export type ManagedFileTreeNodeEntry = Schema.Schema.Type<
  typeof ManagedFileTreeComputerEntrySchema
>

type ManagedFileTreeComputerOfKind<
  Kind extends ManagedFileTreeNodeEntry["kind"],
> = Omit<Extract<ManagedFileTreeNodeEntry, { readonly kind: Kind }>, "name"> & {
  readonly path: string
}

export type ManagedFileTreeEntry =
  | ManagedFileTreeComputerOfKind<"file">
  | Omit<ManagedFileTreeComputerOfKind<"directory">, "tree">
  | ManagedFileTreeComputerOfKind<"symlink">

export const ManagedFileTreeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(MANAGED_FILE_TREE_SCHEMA_VERSION),
  entries: Schema.Array(ManagedFileTreeComputerEntrySchema),
})
  .check(
    Schema.makeFilter((tree) =>
      tree.entries.some(
        (entry, index) =>
          index > 0 && tree.entries[index - 1]!.name >= entry.name,
      )
        ? "A managed tree's entries are unique and sorted by name."
        : undefined,
    ),
  )
  .annotate({
    identifier: "ManagedFileTree",
    description:
      "One directory of a managed folder version: each entry's name, kind and mode, with a file's content address and a directory's own tree address. A version is its root tree's address.",
  })
export type ManagedFileTree = Schema.Schema.Type<typeof ManagedFileTreeSchema>

export const ManagedTreeEditsSchema = Schema.Array(
  Schema.Struct({
    name: ManagedFileTreeNameSchema,
    entry: Schema.NullOr(ManagedFileTreeComputerEntrySchema),
  }).check(
    Schema.makeFilter((edit) =>
      edit.entry === null || edit.entry.name === edit.name
        ? undefined
        : "A tree edit names the entry it sets.",
    ),
  ),
).annotate({
  identifier: "ManagedTreeEdits",
  description:
    "The entries that differ between a directory's tree and the tree the receiving computer holds at the same path: each name with its new entry, or null for a name that is gone. The receiver applies them to its tree and keeps the result only when it has the sent address.",
})
export type ManagedTreeEdits = Schema.Schema.Type<typeof ManagedTreeEditsSchema>

export const FolderChangePathSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
).annotate({
  identifier: "FolderChangePath",
  description:
    "A path as the folder names it, exactly: a name that begins or ends with a space keeps it.",
})

export const FolderFileChangeSchema = Schema.Struct({
  path: FolderChangePathSchema,
  status: Schema.Literals(["added", "modified", "deleted"]),
  previousByteLength: Schema.NullOr(NonNegativeIntegerSchema),
  nextByteLength: Schema.NullOr(NonNegativeIntegerSchema),
}).annotate({ identifier: "FolderFileChange" })
export type FolderFileChange = Schema.Schema.Type<typeof FolderFileChangeSchema>

export const FolderTextDiffSchema = Schema.Struct({
  path: FolderChangePathSchema,
  disposition: Schema.Literals([
    "rendered",
    "binary",
    "oversized",
    "redacted",
    "failed",
  ]),
  beforeText: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_048_576))),
  afterText: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_048_576))),
  unifiedDiff: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(2_097_152)),
  ),
  fullDiffArtifactId: Schema.NullOr(SpaceFolderArtifactIdSchema),
}).annotate({ identifier: "FolderTextDiff" })
export type FolderTextDiff = Schema.Schema.Type<typeof FolderTextDiffSchema>

export const FOLDER_SETTLEMENT_MAX_HISTORY_COMMITS = 200
export const FOLDER_PATH_LIST_ARTIFACTS_MAX = 256
export const FOLDER_SETTLEMENT_MAX_EARLIER_ONLY_PATHS = 500

export const FolderSettlementCommitSchema = Schema.Struct({
  commit: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(128)),
  subject: Schema.String.check(Schema.isMaxLength(4096)),
}).annotate({ identifier: "FolderSettlementCommit" })
export type FolderSettlementCommit = Schema.Schema.Type<
  typeof FolderSettlementCommitSchema
>

export const FolderSettlementHeldBackReasonSchema = Schema.Literals([
  "too_big",
  "left_out_folders",
  "unlistable_paths",
]).annotate({
  identifier: "FolderSettlementHeldBackReason",
  description:
    'Why a change that carried commits lands as one commit: "too_big", more commits or earlier-only paths than a change set shows; "left_out_folders", one of its commits touched a folder the Task\'s checkout left out; "unlistable_paths", one of its commits held a path a change set cannot name exactly, such as one that begins or ends with a space.',
})
export type FolderSettlementHeldBackReason = Schema.Schema.Type<
  typeof FolderSettlementHeldBackReasonSchema
>

export const FolderSettlementHistorySchema = Schema.Struct({
  landsAs: Schema.Literals(["commits", "commits_if_rebased", "one_commit"]),
  heldBackReason: Schema.optional(FolderSettlementHeldBackReasonSchema),
  commitCount: NonNegativeIntegerSchema,
  commits: Schema.Array(FolderSettlementCommitSchema).check(
    Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_HISTORY_COMMITS),
  ),
  earlierOnlyCount: Schema.NullOr(NonNegativeIntegerSchema),
  earlierOnly: Schema.Array(FolderFileChangeSchema).check(
    Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_EARLIER_ONLY_PATHS),
  ),
  earlierOnlyTextDiffs: Schema.Array(FolderTextDiffSchema).check(
    Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_EARLIER_ONLY_PATHS),
  ),
}).annotate({
  identifier: "FolderSettlementHistory",
  description:
    'The commits a change carries into a folder\'s history and every path whose content in one of them differs from both the version before and the version after: "commits" lands those commits, "commits_if_rebased" lands them only when merged with the rebased option, and "one_commit" lands one commit with the final files, for the heldBackReason given.',
})
export type FolderSettlementHistory = Schema.Schema.Type<
  typeof FolderSettlementHistorySchema
>

export const FolderMergePreviewHistorySchema = Schema.Struct({
  landsAs: FolderSettlementHistorySchema.fields.landsAs,
  heldBackReason: Schema.optional(FolderSettlementHeldBackReasonSchema),
  commitCount: NonNegativeIntegerSchema,
  earlierOnly: Schema.Array(FolderChangePathSchema).check(
    Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_EARLIER_ONLY_PATHS),
  ),
}).annotate({ identifier: "FolderMergePreviewHistory" })
export type FolderMergePreviewHistory = Schema.Schema.Type<
  typeof FolderMergePreviewHistorySchema
>

type FolderMergePreviewHistoryDraft = {
  -readonly [Key in keyof FolderMergePreviewHistory]: FolderMergePreviewHistory[Key]
}

export function folderMergePreviewHistory(
  history: FolderSettlementHistory,
): FolderMergePreviewHistory {
  const preview: FolderMergePreviewHistoryDraft = {
    landsAs: history.landsAs,
    commitCount: history.commitCount,
    earlierOnly: history.earlierOnly.map((change) => change.path),
  }
  if (history.heldBackReason !== undefined)
    preview.heldBackReason = history.heldBackReason
  return preview
}

export const FolderSettlementChangeSetSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  previousVersionRef: SpaceFolderVersionRefSchema,
  nextVersionRef: SpaceFolderVersionRefSchema,
  changes: Schema.Array(FolderFileChangeSchema).check(
    Schema.isMaxLength(2_000),
  ),
  textDiffs: Schema.Array(FolderTextDiffSchema).check(
    Schema.isMaxLength(2_000),
  ),
  truncated: Schema.Boolean,
  fullDiffArtifactId: Schema.NullOr(SpaceFolderArtifactIdSchema),
  reviewRef: Schema.NullOr(FolderReviewRefSchema),
  providerEvidence: GatewayJsonObjectSchema,
  history: Schema.optional(FolderSettlementHistorySchema),
  pathCount: Schema.optional(NonNegativeIntegerSchema).annotate({
    description:
      "How many paths the change touches, when it touches more than changes lists.",
  }),
  pathListArtifactIds: Schema.optional(
    Schema.Array(SpaceFolderArtifactIdSchema).check(
      Schema.isMaxLength(FOLDER_PATH_LIST_ARTIFACTS_MAX),
    ),
  ).annotate({
    description:
      "Every path the change touches with its status, as JSON lists in artifacts of at most 8 MiB each, in order, when it touches more than changes lists.",
  }),
}).annotate({ identifier: "FolderSettlementChangeSet" })
export type FolderSettlementChangeSet = Schema.Schema.Type<
  typeof FolderSettlementChangeSetSchema
>

export const FolderSettlementReceiptItemSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  workspaceId: Schema.NullOr(FolderWorkspaceIdSchema),
  expectedHead: SpaceFolderVersionRefSchema,
  outputVersionRef: SpaceFolderVersionRefSchema,
  preparationId: Schema.NullOr(FolderPreparationIdSchema),
  finalReviewRef: Schema.NullOr(FolderFinalReviewRefSchema),
  changeSummary: Schema.Struct({
    fileChangeCount: NonNegativeIntegerSchema,
    textDiffCount: NonNegativeIntegerSchema,
    truncated: Schema.Boolean,
    fullDiffArtifactId: Schema.NullOr(SpaceFolderArtifactIdSchema),
  }),
  verification: Schema.Struct({
    state: Schema.Literal("passed"),
    providerAttestation: FolderProviderAttestationSchema,
    providerEvidence: GatewayJsonObjectSchema,
  }),
})
  .check(
    Schema.makeFilter((item) =>
      item.folderId === item.expectedHead.folderId &&
      item.folderId === item.outputVersionRef.folderId
        ? undefined
        : "A settlement receipt item must identify one Folder.",
    ),
  )
  .annotate({ identifier: "FolderSettlementReceiptItem" })
export type FolderSettlementReceiptItem = Schema.Schema.Type<
  typeof FolderSettlementReceiptItemSchema
>

export const FolderSettlementReceiptDetailsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_SETTLEMENT_RECEIPT_SCHEMA_VERSION),
  operationId: FolderCommitOperationIdSchema,
  taskRef: TaskTaskRefSchema,
  idempotencyKey: GatewayNonEmptyStringSchema,
  headScope: FolderHeadScopeSchema,
  headOutcome: Schema.Literals(["advanced", "conflicted"]),
  verificationState: Schema.Literal("passed"),
  items: Schema.NonEmptyArray(FolderSettlementReceiptItemSchema).check(
    Schema.isMaxLength(256),
  ),
})
  .check(
    Schema.makeFilter((details) => {
      const folderIds = details.items.map((item) => item.folderId)
      return new Set(folderIds).size === folderIds.length
        ? undefined
        : "A canonical settlement receipt may identify each Folder once."
    }),
  )
  .annotate({ identifier: "FolderSettlementReceiptDetails" })
export type FolderSettlementReceiptDetails = Schema.Schema.Type<
  typeof FolderSettlementReceiptDetailsSchema
>

export const FolderDiffArtifactInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  artifactId: SpaceFolderArtifactIdSchema,
}).annotate({ identifier: "FolderDiffArtifactInput" })
export type FolderDiffArtifactInput = Schema.Schema.Type<
  typeof FolderDiffArtifactInputSchema
>

export const FolderDiffArtifactResultSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  artifactId: SpaceFolderArtifactIdSchema,
  content: Schema.String.check(Schema.isMaxLength(16_777_216)),
  mediaType: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "FolderDiffArtifactResult" })
export type FolderDiffArtifactResult = Schema.Schema.Type<
  typeof FolderDiffArtifactResultSchema
>

export const FolderCommitOperationItemSchema = Schema.Struct({
  itemId: FolderCommitItemIdSchema,
  operationId: FolderCommitOperationIdSchema,
  folderId: SpaceFolderIdSchema,
  kindId: FolderKindIdSchema,
  expectedHead: SpaceFolderVersionRefSchema,
  preparedVersion: SpaceFolderVersionSchema,
  workspaceId: Schema.NullOr(FolderWorkspaceIdSchema),
  preparationId: Schema.NullOr(FolderPreparationIdSchema),
  status: Schema.Literals([
    "prepared",
    "cas_committed",
    "finalizing",
    "finalized",
    "failed",
  ]),
  changeSet: FolderSettlementChangeSetSchema,
  settlementReceipt: SpaceFolderReceiptSchema,
  finalReviewRef: Schema.NullOr(FolderFinalReviewRefSchema),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
})
  .check(
    Schema.makeFilter((item) =>
      item.folderId === item.expectedHead.folderId &&
      item.folderId === item.preparedVersion.ref.folderId &&
      item.folderId === item.changeSet.folderId &&
      item.settlementReceipt.folderId === null &&
      item.settlementReceipt.taskRef?.taskId ===
        item.preparedVersion.producerTaskRef?.taskId
        ? undefined
        : "A Folder commit item must describe one Folder within one canonical Task receipt.",
    ),
  )
  .annotate({ identifier: "FolderCommitOperationItem" })
export type FolderCommitOperationItem = Schema.Schema.Type<
  typeof FolderCommitOperationItemSchema
>

export const FolderHeadAdvancementOutcomeSchema = Schema.Literals([
  "pending",
  "advanced",
  "conflicted",
]).annotate({ identifier: "FolderHeadAdvancementOutcome" })
export type FolderHeadAdvancementOutcome = Schema.Schema.Type<
  typeof FolderHeadAdvancementOutcomeSchema
>

export const FolderCommitOperationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_WORKSPACE_SCHEMA_VERSION),
  operationId: FolderCommitOperationIdSchema,
  taskRef: TaskTaskRefSchema,
  /** Which heads this settlement may advance; ordinary Task selects root Task scope. */
  headScope: FolderHeadScopeSchema,
  /**
   * Whether the selected heads advanced. A `conflicted` operation still
   * persists and finalizes its prepared versions as exact recovery inputs.
   */
  headOutcome: FolderHeadAdvancementOutcomeSchema,
  expectedHeads: Schema.Array(SpaceFolderVersionRefSchema).check(
    Schema.isMaxLength(256),
  ),
  preparedVersions: Schema.Array(SpaceFolderVersionSchema).check(
    Schema.isMaxLength(256),
  ),
  status: Schema.Literals([
    "preparing",
    "prepared",
    "cas_committed",
    "finalizing",
    "conflicted",
    "recovery_required",
    "cleanup_pending",
    "completed",
  ]),
  idempotencyKey: GatewayNonEmptyStringSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
}).annotate({ identifier: "FolderCommitOperation" })
export type FolderCommitOperation = Schema.Schema.Type<
  typeof FolderCommitOperationSchema
>

export const PreparedFolderSettlementSchema = Schema.Struct({
  operation: FolderCommitOperationSchema,
  items: Schema.Array(FolderCommitOperationItemSchema).check(
    Schema.isMaxLength(256),
  ),
})
  .check(
    Schema.makeFilter((settlement) => {
      const taskId = settlement.operation.taskRef.taskId
      if (
        settlement.operation.preparedVersions.some(
          (version) => version.producerTaskRef?.taskId !== taskId,
        ) ||
        settlement.items.some(
          (item) => item.settlementReceipt.taskRef?.taskId !== taskId,
        )
      ) {
        return "A prepared folder settlement must belong to one Task."
      }
      const folderIds = settlement.operation.preparedVersions.map(
        (version) => version.ref.folderId,
      )
      if (new Set(folderIds).size !== folderIds.length) {
        return "A prepared folder settlement may advance each folder once."
      }
      const itemIds = settlement.items.map((item) => item.folderId)
      return itemIds.length === folderIds.length &&
        itemIds.every((folderId) => folderIds.includes(folderId))
        ? undefined
        : "Every prepared Folder version requires one durable commit item."
    }),
  )
  .annotate({ identifier: "PreparedFolderSettlement" })
export type PreparedFolderSettlement = Schema.Schema.Type<
  typeof PreparedFolderSettlementSchema
>

export const FolderCustodyFetchOperationSchema = Schema.Literals([
  "advertise",
  "upload_pack",
]).annotate({ identifier: "FolderCustodyFetchOperation" })
export type FolderCustodyFetchOperation = Schema.Schema.Type<
  typeof FolderCustodyFetchOperationSchema
>

export const FolderCustodyFetchInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  grantToken: GatewayNonEmptyStringSchema,
  operation: FolderCustodyFetchOperationSchema,
}).annotate({
  identifier: "FolderCustodyFetchInput",
  description:
    "One custody fetch exchange. Its request and response bodies are streamed through an exchange spool on the volume that holds the Space's Folders, so the exchange is refused only when that volume lacks the room.",
})
export type FolderCustodyFetchInput = Schema.Schema.Type<
  typeof FolderCustodyFetchInputSchema
>

export type FolderCustodyFetchSpool = {
  readonly requestPath: string
  readonly responsePath: string
  readonly append: (bytes: Uint8Array) => Effect.Effect<void, SpaceFolderError>
  readonly requestBytes: Effect.Effect<number>
  readonly read: (offset: number) => Effect.Effect<Uint8Array, SpaceFolderError>
  readonly response: Stream.Stream<Uint8Array, SpaceFolderError>
}

export const FolderCustodyFetchResultSchema = Schema.Struct({
  contentType: GatewayNonEmptyStringSchema,
  byteLength: NonNegativeIntegerSchema,
}).annotate({
  identifier: "FolderCustodyFetchResult",
  description:
    "A served custody fetch exchange: the response body is the exchange spool's response, byteLength bytes long.",
})
export type FolderCustodyFetchResult = Schema.Schema.Type<
  typeof FolderCustodyFetchResultSchema
>

export const FolderFetchGrantSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_FETCH_GRANT_SCHEMA_VERSION),
  grantId: FolderFetchGrantIdSchema,
  folderId: SpaceFolderIdSchema,
  folderGeneration: SpaceFolderGenerationSchema,
  folderVersionId: SpaceFolderVersionIdSchema,
  spaceId: SpaceFolderSpaceIdSchema,
  principal: OwnerPrincipalRefSchema,
  computer: ComputerIdentityRefSchema,
  taskRef: Schema.NullOr(TaskTaskRefSchema),
  bindingId: Schema.NullOr(TaskFolderBindingIdSchema),
  allowedRefs: Schema.NonEmptyArray(
    GatewayNonEmptyStringSchema.check(Schema.isMaxLength(1_024)),
  ).check(Schema.isMaxLength(1)),
  allowedOperations: Schema.NonEmptyArray(
    FolderCustodyFetchOperationSchema,
  ).check(Schema.isMaxLength(2)),
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  revokedAt: Schema.NullOr(IsoTimestampSchema),
})
  .check(
    Schema.makeFilter((grant) =>
      (grant.taskRef === null) !== (grant.bindingId === null)
        ? "Invocation Folder fetch grants require paired Task and binding authority."
        : undefined,
    ),
  )
  .annotate({ identifier: "FolderFetchGrant" })
export type FolderFetchGrant = Schema.Schema.Type<typeof FolderFetchGrantSchema>

export const IssueFolderFetchGrantInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  computer: ComputerIdentityRefSchema,
}).annotate({ identifier: "IssueFolderFetchGrantInput" })
export type IssueFolderFetchGrantInput = Schema.Schema.Type<
  typeof IssueFolderFetchGrantInputSchema
>

export const IssueFolderFetchGrantResultSchema = Schema.Struct({
  grant: FolderFetchGrantSchema,
  token: GatewayNonEmptyStringSchema,
  endpoint: GatewayNonEmptyStringSchema,
  fetchRefspec: GatewayNonEmptyStringSchema,
  availableOrdinal: NonNegativeIntegerSchema,
}).annotate({ identifier: "IssueFolderFetchGrantResult" })
export type IssueFolderFetchGrantResult = Schema.Schema.Type<
  typeof IssueFolderFetchGrantResultSchema
>

export const FOLDER_LIVE_DIFF_SCHEMA_VERSION = "folder-live-diff.v3" as const
export const FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS = 500
export const FOLDER_LIVE_DIFF_MAX_FRAME_BYTES = 256 * 1024
export const FOLDER_LIVE_DIFF_MAX_SNAPSHOT_BYTES = 1024 * 1024

const encodedJsonByteLength = (value: GatewayUnknownValue) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength

export const ResourceLiveDiffBudgetSchema = Schema.Struct({
  debounceMs: PositiveIntegerSchema,
  maxRecomputesPerSecond: PositiveIntegerSchema,
  maxFrameBytes: PositiveIntegerSchema,
  maxSnapshotBytes: PositiveIntegerSchema,
  maxChangedPaths: PositiveIntegerSchema,
  ringBufferFrames: PositiveIntegerSchema,
}).annotate({ identifier: "ResourceLiveDiffBudget" })
export type ResourceLiveDiffBudget = Schema.Schema.Type<
  typeof ResourceLiveDiffBudgetSchema
>

export const DEFAULT_RESOURCE_LIVE_DIFF_BUDGET: ResourceLiveDiffBudget = {
  debounceMs: 250,
  maxRecomputesPerSecond: 4,
  maxFrameBytes: FOLDER_LIVE_DIFF_MAX_FRAME_BYTES,
  maxSnapshotBytes: FOLDER_LIVE_DIFF_MAX_SNAPSHOT_BYTES,
  maxChangedPaths: FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS,
  ringBufferFrames: 64,
}

export const FolderLiveDiffCursorSchema = Schema.Struct({
  attemptId: ResourceAttemptIdSchema,
  workspaceId: FolderWorkspaceIdSchema,
  workspaceGeneration: PositiveIntegerSchema,
  bindingRevision: NonNegativeIntegerSchema,
  epoch: GatewayNonEmptyStringSchema,
  sequence: NonNegativeIntegerSchema,
}).annotate({ identifier: "FolderLiveDiffCursor" })
export type FolderLiveDiffCursor = Schema.Schema.Type<
  typeof FolderLiveDiffCursorSchema
>

export const FolderLiveDiffChangeSetSchema = Schema.Struct({
  changes: Schema.Array(FolderFileChangeSchema).check(
    Schema.isMaxLength(FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS),
  ),
  textDiffs: Schema.Array(FolderTextDiffSchema).check(
    Schema.isMaxLength(FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS),
  ),
  truncated: Schema.Boolean,
  fullDiffArtifactId: Schema.NullOr(SpaceFolderArtifactIdSchema),
})
  .check(
    Schema.makeFilter((value) => {
      const changePaths = value.changes.map((change) => change.path)
      const textDiffPaths = value.textDiffs.map((diff) => diff.path)
      return new Set(changePaths).size === changePaths.length &&
        new Set(textDiffPaths).size === textDiffPaths.length &&
        new Set([...changePaths, ...textDiffPaths]).size <=
          FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS
        ? undefined
        : "Folder live-diff snapshots require unique, bounded paths."
    }),
    Schema.makeFilter((value) =>
      encodedJsonByteLength(value) <= FOLDER_LIVE_DIFF_MAX_SNAPSHOT_BYTES
        ? undefined
        : `Folder live-diff snapshot exceeds ${FOLDER_LIVE_DIFF_MAX_SNAPSHOT_BYTES} encoded bytes.`,
    ),
  )
  .annotate({ identifier: "FolderLiveDiffChangeSet" })
export type FolderLiveDiffChangeSet = Schema.Schema.Type<
  typeof FolderLiveDiffChangeSetSchema
>

export const FolderLiveDiffDeltaSchema = Schema.Struct({
  upsertChanges: Schema.Array(FolderFileChangeSchema).check(
    Schema.isMaxLength(FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS),
  ),
  removedChangePaths: Schema.Array(FolderChangePathSchema).check(
    Schema.isMaxLength(FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS),
  ),
  upsertTextDiffs: Schema.Array(FolderTextDiffSchema).check(
    Schema.isMaxLength(FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS),
  ),
  removedTextDiffPaths: Schema.Array(FolderChangePathSchema).check(
    Schema.isMaxLength(FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS),
  ),
  truncated: Schema.Boolean,
  fullDiffArtifactId: Schema.NullOr(SpaceFolderArtifactIdSchema),
})
  .check(
    Schema.makeFilter((value) => {
      const changeUpserts = value.upsertChanges.map((change) => change.path)
      const textUpserts = value.upsertTextDiffs.map((diff) => diff.path)
      const allPaths = [
        ...changeUpserts,
        ...value.removedChangePaths,
        ...textUpserts,
        ...value.removedTextDiffPaths,
      ]
      const contradictoryChangePaths = changeUpserts.some((path) =>
        value.removedChangePaths.includes(path),
      )
      const contradictoryTextPaths = textUpserts.some((path) =>
        value.removedTextDiffPaths.includes(path),
      )
      return !contradictoryChangePaths &&
        !contradictoryTextPaths &&
        new Set(changeUpserts).size === changeUpserts.length &&
        new Set(value.removedChangePaths).size ===
          value.removedChangePaths.length &&
        new Set(textUpserts).size === textUpserts.length &&
        new Set(value.removedTextDiffPaths).size ===
          value.removedTextDiffPaths.length &&
        new Set(allPaths).size <= FOLDER_LIVE_DIFF_MAX_CHANGED_PATHS
        ? undefined
        : "Folder live-diff deltas require unique, non-contradictory, bounded paths."
    }),
    Schema.makeFilter((value) =>
      encodedJsonByteLength(value) <= FOLDER_LIVE_DIFF_MAX_SNAPSHOT_BYTES
        ? undefined
        : `Folder live-diff delta exceeds ${FOLDER_LIVE_DIFF_MAX_SNAPSHOT_BYTES} encoded bytes.`,
    ),
  )
  .annotate({ identifier: "FolderLiveDiffDelta" })
export type FolderLiveDiffDelta = Schema.Schema.Type<
  typeof FolderLiveDiffDeltaSchema
>

const FolderLiveDiffFrameCommonFields = {
  schemaVersion: Schema.Literal(FOLDER_LIVE_DIFF_SCHEMA_VERSION),
  state: Schema.Literal("provisional"),
  taskRef: TaskTaskRefSchema,
  attemptId: SpaceFolderAttemptIdSchema,
  folderId: SpaceFolderIdSchema,
  workspaceId: FolderWorkspaceIdSchema,
  workspaceGeneration: PositiveIntegerSchema,
  bindingRevision: NonNegativeIntegerSchema,
  baseVersionRef: SpaceFolderVersionRefSchema,
  cursor: FolderLiveDiffCursorSchema,
  observedAt: IsoTimestampSchema,
} as const

export const FolderLiveDiffSnapshotFrameSchema = Schema.Struct({
  ...FolderLiveDiffFrameCommonFields,
  kind: Schema.Literal("snapshot"),
  changeSet: FolderLiveDiffChangeSetSchema,
}).annotate({ identifier: "FolderLiveDiffSnapshotFrame" })

export const FolderLiveDiffResetFrameSchema = Schema.Struct({
  ...FolderLiveDiffFrameCommonFields,
  kind: Schema.Literal("reset"),
  changeSet: FolderLiveDiffChangeSetSchema,
}).annotate({ identifier: "FolderLiveDiffResetFrame" })

export const FolderLiveDiffDeltaFrameSchema = Schema.Struct({
  ...FolderLiveDiffFrameCommonFields,
  kind: Schema.Literal("delta"),
  delta: FolderLiveDiffDeltaSchema,
}).annotate({ identifier: "FolderLiveDiffDeltaFrame" })

export const FolderLiveDiffGapFrameSchema = Schema.Struct({
  ...FolderLiveDiffFrameCommonFields,
  kind: Schema.Literal("gap"),
  expectedSequence: NonNegativeIntegerSchema,
  receivedSequence: NonNegativeIntegerSchema,
}).annotate({ identifier: "FolderLiveDiffGapFrame" })

export const FolderLiveDiffUnavailableFrameSchema = Schema.Struct({
  ...FolderLiveDiffFrameCommonFields,
  kind: Schema.Literal("unavailable"),
  reason: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "FolderLiveDiffUnavailableFrame" })

export const FolderLiveDiffFrameSchema = Schema.Union([
  FolderLiveDiffSnapshotFrameSchema,
  FolderLiveDiffResetFrameSchema,
  FolderLiveDiffDeltaFrameSchema,
  FolderLiveDiffGapFrameSchema,
  FolderLiveDiffUnavailableFrameSchema,
])
  .check(
    Schema.makeFilter((value) =>
      encodedJsonByteLength(value) <= FOLDER_LIVE_DIFF_MAX_FRAME_BYTES
        ? undefined
        : `Folder live-diff frame exceeds ${FOLDER_LIVE_DIFF_MAX_FRAME_BYTES} encoded bytes.`,
    ),
  )
  .annotate({ identifier: "FolderLiveDiffFrame" })
export type FolderLiveDiffFrame = Schema.Schema.Type<
  typeof FolderLiveDiffFrameSchema
>

export const FolderSettledDiffFrameSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_SETTLED_DIFF_SCHEMA_VERSION),
  state: Schema.Literal("settled"),
  taskRef: TaskTaskRefSchema,
  folderId: SpaceFolderIdSchema,
  settlementReceiptId: SpaceFolderReceiptIdSchema,
  changeSet: FolderSettlementChangeSetSchema,
  settledAt: IsoTimestampSchema,
}).annotate({ identifier: "FolderSettledDiffFrame" })
export type FolderSettledDiffFrame = Schema.Schema.Type<
  typeof FolderSettledDiffFrameSchema
>

export const SpaceFolderMentionLookupInputSchema = Schema.Struct({
  handles: Schema.Array(SpaceFolderMentionHandleSchema).check(
    Schema.isMaxLength(256),
  ),
  spaceIds: Schema.optional(
    Schema.Array(SpaceFolderSpaceIdSchema).check(Schema.isMaxLength(256)),
  ),
}).annotate({ identifier: "SpaceFolderMentionLookupInput" })
export type SpaceFolderMentionLookupInput = Schema.Schema.Type<
  typeof SpaceFolderMentionLookupInputSchema
>

export const SpaceFolderMentionLookupResultSchema = Schema.Struct({
  matches: Schema.Array(
    Schema.Struct({
      handle: SpaceFolderMentionHandleSchema,
      folderId: SpaceFolderIdSchema,
      spaceId: SpaceFolderSpaceIdSchema,
      family: FolderFamilySchema,
      kindId: FolderKindIdSchema,
    }),
  ),
}).annotate({ identifier: "SpaceFolderMentionLookupResult" })
export type SpaceFolderMentionLookupResult = Schema.Schema.Type<
  typeof SpaceFolderMentionLookupResultSchema
>

export class SpaceFolderError extends Schema.TaggedError<SpaceFolderError>()(
  "SpaceFolderError",
  {
    code: Schema.Literals([
      "folder_missing",
      "folder_revoked",
      "folder_generation_stale",
      "cross_space_folder",
      "folder_restricted",
      "root_scope_refused",
      "root_scope_expansion_required",
      "root_scope_revision_stale",
      "binding_missing",
      "binding_revoked",
      "binding_generation_stale",
      "folder_writer_unavailable",
      "workspace_generation_stale",
      "workspace_continue_refused",
      "unregistered_workspace_refused",
      "readonly_not_proved",
      "provider_unavailable",
      "kind_unavailable",
      "kind_identifier_collision",
      "descriptor_invalid",
      "provider_protocol_incompatible",
      "provider_version_incompatible",
      "confinement_conflict",
      "requires_new_task",
      "ambiguous_primary_folder",
      "primary_folder_fixed",
      "folder_head_conflict",
      "manifest_invalid",
      "managed_path_missing",
      "storage_insufficient",
      "credential_binding_unavailable",
      "settlement_commit_failed",
      "provider_settlement_conflict",
      "folder_settlement_finalizing",
      "provider_finalization_required",
      "folder_action_consent_required",
      "folder_action_unavailable",
      "folder_action_stale_subject",
      "folder_authorization_denied",
      "verification_required",
      "publication_blocked",
      "retryable_outward_failure",
      "custody_fetch_unauthorized",
      "custody_push_refused",
      "local_clone_consent_required",
      "local_clone_identity_mismatch",
      "remote_name_collision",
      "live_diff_unavailable",
      "recovery_required",
      "space_folder_fixed",
    ]),
    message: GatewayNonEmptyStringSchema,
    folderId: Schema.optional(SpaceFolderIdSchema),
    requestedFolderIds: Schema.optional(
      Schema.NonEmptyArray(SpaceFolderIdSchema),
    ),
    bindingId: Schema.optional(TaskFolderBindingIdSchema),
    workspaceId: Schema.optional(FolderWorkspaceIdSchema),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export type SpaceFolderServiceApi = {
  readonly listKinds: (
    actor: OwnerPrincipalRef,
  ) => GatewayServiceEffect<SpaceFolderKindListResult, SpaceFolderError>
  readonly list: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderListInput,
  ) => GatewayServiceEffect<SpaceFolderListResult, SpaceFolderError>
  readonly get: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => GatewayServiceEffect<SpaceFolder, SpaceFolderError>
  readonly head: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => GatewayServiceEffect<SpaceFolderVersion, SpaceFolderError>
  readonly taskHead: (
    actor: OwnerPrincipalRef,
    query: TaskFolderHeadQuery,
  ) => GatewayServiceEffect<TaskFolderHead, SpaceFolderError>
  readonly getVersion: (
    actor: OwnerPrincipalRef,
    versionId: SpaceFolderVersionId,
  ) => GatewayServiceEffect<SpaceFolderVersion, SpaceFolderError>
  readonly register: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRegistrationInput,
  ) => GatewayServiceEffect<SpaceFolder, SpaceFolderError>
  readonly sharing: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => GatewayServiceEffect<SpaceFolderSharing, SpaceFolderError>
  readonly attach: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderAttachmentInput,
  ) => GatewayServiceEffect<SpaceFolderSharing, SpaceFolderError>
  readonly detach: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderAttachmentInput,
  ) => GatewayServiceEffect<SpaceFolderSharing, SpaceFolderError>
  readonly revoke: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRevocationInput,
  ) => GatewayServiceEffect<SpaceFolder, SpaceFolderError>
  readonly restrict: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRestrictionInput,
  ) => GatewayServiceEffect<SpaceFolderRestriction, SpaceFolderError>
  readonly liftRestriction: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRestrictionInput,
  ) => GatewayServiceEffect<SpaceFolderRestriction, SpaceFolderError>
  readonly lookupMentions: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderMentionLookupInput,
  ) => GatewayServiceEffect<SpaceFolderMentionLookupResult, SpaceFolderError>
  readonly listReceipts: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderReceiptListInput,
  ) => GatewayServiceEffect<SpaceFolderReceiptListResult, SpaceFolderError>
  readonly bindTask: (
    actor: OwnerPrincipalRef,
    input: TaskFolderBindingRequest,
  ) => GatewayServiceEffect<TaskFolderBindingSet, SpaceFolderError>
  readonly proposeTaskBindings: (
    actor: OwnerPrincipalRef,
    input: TaskFolderBindingProposal,
  ) => GatewayServiceEffect<TaskFolderBindingSet, SpaceFolderError>
  readonly renameMention: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderMentionRenameInput,
  ) => GatewayServiceEffect<SpaceFolder, SpaceFolderError>
  readonly getDiffArtifact: (
    actor: OwnerPrincipalRef,
    input: FolderDiffArtifactInput,
  ) => GatewayServiceEffect<FolderDiffArtifactResult, SpaceFolderError>
  readonly issueFetchGrant: (
    actor: OwnerPrincipalRef,
    input: IssueFolderFetchGrantInput,
  ) => GatewayServiceEffect<IssueFolderFetchGrantResult, SpaceFolderError>
  readonly openFetchExchange: GatewayServiceEffect<
    FolderCustodyFetchSpool,
    SpaceFolderError,
    Scope.Scope
  >
  readonly authorizeFetch: (
    actor: OwnerPrincipalRef,
    input: FolderCustodyFetchInput,
  ) => GatewayServiceEffect<void, SpaceFolderError>
  readonly authorizeComputerFetch: (
    computerId: string,
    input: FolderCustodyFetchInput,
  ) => GatewayServiceEffect<void, SpaceFolderError>
  readonly serveFetch: (
    actor: OwnerPrincipalRef,
    input: FolderCustodyFetchInput,
    spool: FolderCustodyFetchSpool,
  ) => GatewayServiceEffect<FolderCustodyFetchResult, SpaceFolderError>
  readonly serveComputerFetch: (
    computerId: string,
    input: FolderCustodyFetchInput,
    spool: FolderCustodyFetchSpool,
  ) => GatewayServiceEffect<FolderCustodyFetchResult, SpaceFolderError>
}

export class SpaceFolderService extends EffectContext.Service<
  SpaceFolderService,
  SpaceFolderServiceApi
>()("@outer/gate/SpaceFolderService") {}

export const decodeSpaceFolder = Schema.decodeUnknownSync(SpaceFolderSchema)
export const decodeSpaceFolderRestriction = Schema.decodeUnknownSync(
  SpaceFolderRestrictionSchema,
)
export const decodeSpaceFolderReceipt = Schema.decodeUnknownSync(
  SpaceFolderReceiptSchema,
)
export const decodeSpaceFolderVersion = Schema.decodeUnknownSync(
  SpaceFolderVersionSchema,
)
export const decodeTaskFolderScopeRevision = Schema.decodeUnknownSync(
  TaskFolderScopeRevisionSchema,
)
export const decodeTaskFolderBinding = Schema.decodeUnknownSync(
  TaskFolderBindingSchema,
)
export const decodeTaskFolderExecutionDirectory = Schema.decodeUnknownSync(
  TaskFolderExecutionDirectorySchema,
  { onExcessProperty: "error" },
)
export const decodeManagedFileTree = Schema.decodeUnknownSync(
  ManagedFileTreeSchema,
)
export const decodePreparedFolderSettlement = Schema.decodeUnknownSync(
  PreparedFolderSettlementSchema,
)
export const decodeFolderCommitOperation = Schema.decodeUnknownSync(
  FolderCommitOperationSchema,
)
export const decodeFolderCommitOperationItem = Schema.decodeUnknownSync(
  FolderCommitOperationItemSchema,
)
export const decodeFolderSettlementReceiptDetails = Schema.decodeUnknownSync(
  FolderSettlementReceiptDetailsSchema,
  { onExcessProperty: "error" },
)

export function folderRefSegment(identity: string): string {
  const value = Schema.decodeUnknownSync(Schema.NonEmptyString)(identity)
  return Array.from(value, (character) =>
    /^[A-Za-z0-9._]$/u.test(character)
      ? character
      : character === "-"
        ? "--"
        : `-${Schema.decodeUnknownSync(Schema.Int)(character.codePointAt(0)).toString(16)}-`,
  ).join("")
}

export function folderReviewRef(folderId: string, taskId: string): string {
  return `refs/heads/outer/review/${folderRefSegment(folderId)}/task/${folderRefSegment(taskId)}`
}

export function folderRegistrationReviewRef(
  folderId: string,
  versionId: string,
): string {
  return `refs/heads/outer/review/${folderRefSegment(folderId)}/registration-${folderRefSegment(versionId)}`
}
