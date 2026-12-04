import {
  GatewayJsonObjectSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import {
  CommitIdentitySchema,
  FolderCommitSettingsSchema,
  FolderCommitsMadeSchema,
} from "@outer/gate/contracts/folder-commits"
import { RuntimePackCredentialBindingRefSchema } from "@outer/gate/contracts/runtime-packs"

import {
  FolderDescriptorSchemaVersionSchema,
  FolderDescriptorValueSchema,
  FolderKindIdSchema,
  FolderProviderArtifactFingerprintSchema,
  FolderProviderAttestationSchema,
  FolderProviderOpaqueValueSchema,
  FOLDER_KIND_PROVIDER_PROTOCOL_ID as GATE_FOLDER_KIND_PROVIDER_PROTOCOL_ID,
  FOLDER_KIND_PROVIDER_PROTOCOL_VERSION as GATE_FOLDER_KIND_PROVIDER_PROTOCOL_VERSION,
  FolderProviderProtocolVersionSchema,
} from "@outer/gate/contracts/folder-kind-provider"
import {
  FolderCloneRemoteNameSchema,
  FOLDER_PATH_LIST_ARTIFACTS_MAX,
  FOLDER_SETTLEMENT_MAX_EARLIER_ONLY_PATHS,
  FOLDER_SETTLEMENT_MAX_HISTORY_COMMITS,
  FolderChangePathSchema,
  FolderCommitOperationIdSchema,
  FolderSettlementCommitSchema,
  FolderSettlementHeldBackReasonSchema,
  FolderWorkspaceIdSchema,
  SpaceFolderArtifactIdSchema,
  SpaceFolderIdSchema,
  SpaceFolderReceiptIdSchema,
  SpaceFolderVersionIdSchema,
  SpaceFolderVersionRefSchema,
} from "@outer/gate/contracts/space-folders"
import { Schema } from "effect"

export const FOLDER_KIND_PROVIDER_PROTOCOL_ID =
  GATE_FOLDER_KIND_PROVIDER_PROTOCOL_ID
export const FOLDER_KIND_PROVIDER_PROTOCOL_VERSION =
  GATE_FOLDER_KIND_PROVIDER_PROTOCOL_VERSION

const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
export const FOLDER_SETTLEMENT_MAX_CHANGED_PATHS = 500
export const FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES = 1024 * 1024
export const FOLDER_CHANGED_PATHS_MAX_BYTES = 16 * 1024 * 1024
export const FOLDER_SETTLEMENT_MAX_FULL_DIFF_BYTES = 16 * 1024 * 1024

const encodedJsonByteLength = (value: Schema.Json) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength

const settlementSummary = (value: {
  readonly changes: ReadonlyArray<Schema.Json>
  readonly textDiffs: ReadonlyArray<Schema.JsonObject>
  readonly truncated: boolean
  readonly fullDiffArtifactId: Schema.Json
}) => ({
  changes: value.changes,
  textDiffs: value.textDiffs.map(
    ({ fullDiffContent: _content, ...diff }) => diff,
  ),
  truncated: value.truncated,
  fullDiffArtifactId: value.fullDiffArtifactId,
})

const LONGEST_DIFF_ARTIFACT_ID = `sha256:${"0".repeat(64)}`

const oversizedTextDiff = (path: string) => ({
  path,
  disposition: "oversized",
  beforeText: null,
  afterText: null,
  unifiedDiff: null,
  fullDiffArtifactId: LONGEST_DIFF_ARTIFACT_ID,
})

export function settlementSummaryBudget(input: {
  readonly changes: ReadonlyArray<Schema.JsonObject & { readonly path: string }>
  readonly maxBytes: number
}) {
  let summaryBytes = encodedJsonByteLength(
    settlementSummary({
      changes: input.changes,
      textDiffs: input.changes.map((change) => oversizedTextDiff(change.path)),
      truncated: false,
      fullDiffArtifactId: LONGEST_DIFF_ARTIFACT_ID,
    }),
  )
  return {
    admits: (diff: Schema.JsonObject & { readonly path: string }) => {
      const grown =
        summaryBytes +
        encodedJsonByteLength(diff) -
        encodedJsonByteLength(oversizedTextDiff(diff.path))
      if (grown > input.maxBytes) return false
      summaryBytes = grown
      return true
    },
  }
}
const TaskTaskRefSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  taskId: GatewayNonEmptyStringSchema,
})

export const FolderKindProviderContextSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  kindId: FolderKindIdSchema,
  descriptorSchemaVersion: FolderDescriptorSchemaVersionSchema,
  descriptor: FolderDescriptorValueSchema,
  providerProtocolVersion: FolderProviderProtocolVersionSchema,
  providerArtifactFingerprint: FolderProviderArtifactFingerprintSchema,
}).annotate({ identifier: "FolderKindProviderContext" })
export type FolderKindProviderContext = Schema.Schema.Type<
  typeof FolderKindProviderContextSchema
>

export const FolderProviderMountGrantSchema = Schema.Struct({
  grantId: GatewayNonEmptyStringSchema,
  mountPath: GatewayNonEmptyStringSchema,
  access: Schema.Literals(["read_only", "read_write"]),
}).annotate({ identifier: "FolderProviderMountGrant" })
export type FolderProviderMountGrant = Schema.Schema.Type<
  typeof FolderProviderMountGrantSchema
>

export const ValidateFolderDescriptorRequestSchema = Schema.Struct({
  kindId: FolderKindIdSchema,
  descriptorSchemaVersion: FolderDescriptorSchemaVersionSchema,
  descriptor: FolderDescriptorValueSchema,
  credentialBindingPresent: Schema.Boolean,
}).annotate({ identifier: "ValidateFolderDescriptorRequest" })

export const ValidateFolderDescriptorResponseSchema = Schema.Struct({
  normalizedDescriptor: FolderDescriptorValueSchema,
  providerRefFormatVersion: GatewayNonEmptyStringSchema,
  boundaryRequirementFloor: Schema.NullOr(GatewayJsonObjectSchema),
}).annotate({ identifier: "ValidateFolderDescriptorResponse" })

export const PrepareFolderRegistrationRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  staging: FolderProviderMountGrantSchema,
  credentialBindingRef: Schema.NullOr(GatewayJsonObjectSchema),
  versionId: SpaceFolderVersionIdSchema,
  folderGeneration: NonNegativeIntegerSchema,
  settlementReceiptId: SpaceFolderReceiptIdSchema,
  occurredAt: GatewayNonEmptyStringSchema,
  folder: Schema.optionalKey(FolderProviderMountGrantSchema),
  remoteRelays: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        origin: GatewayNonEmptyStringSchema,
        url: GatewayNonEmptyStringSchema,
      }),
    ).annotate({
      description:
        "Loopback addresses through which the Gateway's own outbound connection reaches a git host with the Space's account: a remote under origin is fetched through url instead.",
    }),
  ),
}).annotate({ identifier: "PrepareFolderRegistrationRequest" })

export type FolderProviderAttestation = Schema.Schema.Type<
  typeof FolderProviderAttestationSchema
>

export const PreparedFolderVersionSchema = Schema.Struct({
  providerRef: FolderProviderOpaqueValueSchema,
  providerRefDigest: GatewayNonEmptyStringSchema.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  attestation: FolderProviderAttestationSchema,
}).annotate({ identifier: "PreparedFolderVersion" })
export type PreparedFolderVersion = Schema.Schema.Type<
  typeof PreparedFolderVersionSchema
>

export const PrepareFolderRegistrationResponseSchema = Schema.Struct({
  preparationId: GatewayNonEmptyStringSchema,
  baseline: PreparedFolderVersionSchema,
}).annotate({ identifier: "PrepareFolderRegistrationResponse" })

export const FinalizeFolderRegistrationRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  preparationId: GatewayNonEmptyStringSchema,
  versionId: SpaceFolderVersionIdSchema,
}).annotate({ identifier: "FinalizeFolderRegistrationRequest" })

export const FinalizeFolderRegistrationResponseSchema = Schema.Struct({
  finalized: Schema.Boolean,
}).annotate({ identifier: "FinalizeFolderRegistrationResponse" })

export const PopulateFolderBaseRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  versionId: SpaceFolderVersionIdSchema,
  providerRef: FolderProviderOpaqueValueSchema,
  custody: FolderProviderMountGrantSchema,
  target: FolderProviderMountGrantSchema,
}).annotate({ identifier: "PopulateFolderBaseRequest" })

export const RefreshFolderBaseRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  fromVersionId: SpaceFolderVersionIdSchema,
  fromProviderRef: FolderProviderOpaqueValueSchema,
  toVersionId: SpaceFolderVersionIdSchema,
  toProviderRef: FolderProviderOpaqueValueSchema,
  custody: FolderProviderMountGrantSchema,
  source: FolderProviderMountGrantSchema,
  target: FolderProviderMountGrantSchema,
  sealed: Schema.Boolean,
}).annotate({ identifier: "RefreshFolderBaseRequest" })

export const PopulateFolderBaseResponseSchema = Schema.Struct({
  populated: Schema.Boolean,
  contentFingerprint: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "PopulateFolderBaseResponse" })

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
  beforeText: Schema.NullOr(
    Schema.String.check(
      Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES),
    ),
  ),
  afterText: Schema.NullOr(
    Schema.String.check(
      Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES),
    ),
  ),
  unifiedDiff: Schema.NullOr(
    Schema.String.check(
      Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES),
    ),
  ),
  fullDiffArtifactId: Schema.NullOr(SpaceFolderArtifactIdSchema),
  fullDiffContent: Schema.optional(
    Schema.NullOr(
      Schema.String.check(
        Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_FULL_DIFF_BYTES),
      ),
    ),
  ),
}).annotate({ identifier: "FolderTextDiff" })
export type FolderTextDiff = Schema.Schema.Type<typeof FolderTextDiffSchema>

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
}).annotate({ identifier: "FolderSettlementHistory" })
export type FolderSettlementHistory = Schema.Schema.Type<
  typeof FolderSettlementHistorySchema
>

export const FolderSettlementChangeSetSchema = Schema.Struct({
  changes: Schema.Array(FolderFileChangeSchema).check(
    Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_CHANGED_PATHS),
  ),
  textDiffs: Schema.Array(FolderTextDiffSchema).check(
    Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_CHANGED_PATHS),
  ),
  truncated: Schema.Boolean,
  fullDiffArtifactId: Schema.NullOr(SpaceFolderArtifactIdSchema),
  fullDiffContent: Schema.optional(
    Schema.NullOr(
      Schema.String.check(
        Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_FULL_DIFF_BYTES),
      ),
    ),
  ),
  history: Schema.optional(FolderSettlementHistorySchema),
  pathCount: Schema.optional(NonNegativeIntegerSchema),
  pathListFiles: Schema.optional(
    Schema.Array(
      Schema.String.check(
        Schema.isPattern(/^path-lists\/[0-9a-f]{64}-\d{1,6}\.json$/u),
      ),
    ).check(Schema.isMaxLength(FOLDER_PATH_LIST_ARTIFACTS_MAX)),
  ),
})
  .check(
    Schema.makeFilter((value) => {
      const changePaths = value.changes.map((change) => change.path)
      const textDiffPaths = value.textDiffs.map((diff) => diff.path)
      return new Set(changePaths).size === changePaths.length &&
        new Set(textDiffPaths).size === textDiffPaths.length &&
        new Set([...changePaths, ...textDiffPaths]).size <=
          FOLDER_SETTLEMENT_MAX_CHANGED_PATHS
        ? undefined
        : "Folder settlement summaries require unique, bounded paths."
    }),
    Schema.makeFilter((value) =>
      encodedJsonByteLength(settlementSummary(value)) <=
      FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES
        ? undefined
        : `Folder settlement summary exceeds ${FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES} encoded bytes.`,
    ),
    Schema.makeFilter((value) =>
      encodedJsonByteLength(value) <= FOLDER_SETTLEMENT_MAX_FULL_DIFF_BYTES
        ? undefined
        : `Folder settlement response exceeds ${FOLDER_SETTLEMENT_MAX_FULL_DIFF_BYTES} encoded bytes.`,
    ),
  )
  .annotate({ identifier: "FolderSettlementChangeSet" })
export type FolderSettlementChangeSet = Schema.Schema.Type<
  typeof FolderSettlementChangeSetSchema
>

export const FolderSettlementMaxPathsSchema = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(FOLDER_SETTLEMENT_MAX_CHANGED_PATHS),
)

export const FolderSettlementMaxBytesSchema = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES),
)

export const FolderSettlementInputSchema = Schema.Struct({
  owner: Schema.Literals(["folder_owned", "place_owned"]),
  workspace: FolderProviderMountGrantSchema,
}).annotate({ identifier: "FolderSettlementInput" })
export type FolderSettlementInput = Schema.Schema.Type<
  typeof FolderSettlementInputSchema
>

export const PrepareFolderIntegrationRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  operationId: FolderCommitOperationIdSchema,
  taskRef: TaskTaskRefSchema,
  custody: FolderProviderMountGrantSchema,
  original: SpaceFolderVersionRefSchema,
  proposal: SpaceFolderVersionRefSchema,
  canonical: SpaceFolderVersionRefSchema,
  nextVersionId: SpaceFolderVersionIdSchema,
  settlementReceiptId: SpaceFolderReceiptIdSchema,
  maxPaths: FolderSettlementMaxPathsSchema,
  maxBytes: FolderSettlementMaxBytesSchema,
  occurredAt: GatewayNonEmptyStringSchema,
  committer: Schema.optionalKey(CommitIdentitySchema),
  author: Schema.optionalKey(CommitIdentitySchema),
  committers: Schema.optionalKey(FolderCommitsMadeSchema.fields.committers),
  startedElsewhere: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether the proposal's copy started on another line than the canonical one, so commits of the Task's own land as made only when the canonical version already holds where they start.",
    }),
  ),
  options: Schema.optional(GatewayJsonObjectSchema),
  resolutions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        path: GatewayNonEmptyStringSchema,
        take: Schema.Literals(["proposal", "canonical"]),
      }),
    ).check(Schema.isMaxLength(500)),
  ),
})
  .check(
    Schema.makeFilter((request) =>
      [request.original, request.proposal, request.canonical].every(
        (version) =>
          version.folderId === request.context.folderId &&
          version.folderGeneration === request.canonical.folderGeneration,
      )
        ? undefined
        : "Integration requires three exact versions of one Folder generation.",
    ),
  )
  .annotate({ identifier: "PrepareFolderIntegrationRequest" })

export const PrepareFolderIntegrationResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("prepared"),
    preparationId: GatewayNonEmptyStringSchema,
    version: PreparedFolderVersionSchema,
    changeSet: Schema.NullOr(FolderSettlementChangeSetSchema),
    proposedReviewRef: Schema.NullOr(GatewayNonEmptyStringSchema),
  }),
  Schema.Struct({
    outcome: Schema.Literal("content_conflict"),
    paths: Schema.Array(GatewayNonEmptyStringSchema).check(
      Schema.isMaxLength(500),
    ),
    message: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    outcome: Schema.Literal("unsupported"),
    message: GatewayNonEmptyStringSchema,
  }),
]).annotate({ identifier: "PrepareFolderIntegrationResponse" })

export const MergeFolderOntoRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  folder: FolderProviderMountGrantSchema,
  taskRef: TaskTaskRefSchema,
  original: SpaceFolderVersionRefSchema,
  proposal: SpaceFolderVersionRefSchema,
  landedBefore: Schema.optionalKey(
    Schema.Struct({
      version: SpaceFolderVersionRefSchema,
      revision: GatewayNonEmptyStringSchema,
    }).annotate({
      description:
        "The version the same copy last put onto this line from the same base and the revision that made, so only what is new since then lands while the line still holds that revision.",
    }),
  ),
  onlyExisting: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether the copy started on this line, so a line that is gone is answered gone and not made again.",
    }),
  ),
  options: GatewayJsonObjectSchema,
  committer: Schema.optionalKey(CommitIdentitySchema),
  author: Schema.optionalKey(CommitIdentitySchema),
  maxPaths: FolderSettlementMaxPathsSchema,
  occurredAt: GatewayNonEmptyStringSchema,
  preview: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether the merge is only tried: the answer says what it would do and nothing is written.",
    }),
  ),
})
  .check(
    Schema.makeFilter((request) =>
      request.original.folderId === request.context.folderId &&
      request.proposal.folderId === request.context.folderId
        ? undefined
        : "A merge onto a named line takes two versions of its own Folder.",
    ),
  )
  .annotate({ identifier: "MergeFolderOntoRequest" })

export const MergeFolderOntoResponseSchema = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("not_onto") }),
  Schema.Struct({
    outcome: Schema.Literal("merged"),
    onto: GatewayNonEmptyStringSchema,
    revision: GatewayNonEmptyStringSchema,
    paths: Schema.Array(GatewayNonEmptyStringSchema).check(
      Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_CHANGED_PATHS),
    ),
    said: Schema.optional(GatewayNonEmptyStringSchema),
  }),
  Schema.Struct({
    outcome: Schema.Literal("content_conflict"),
    onto: GatewayNonEmptyStringSchema,
    paths: Schema.Array(GatewayNonEmptyStringSchema).check(
      Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_CHANGED_PATHS),
    ),
    message: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    outcome: Schema.Literal("moved"),
    onto: GatewayNonEmptyStringSchema,
    message: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    outcome: Schema.Literal("gone"),
    onto: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    outcome: Schema.Literal("unsupported"),
    message: GatewayNonEmptyStringSchema,
  }),
]).annotate({ identifier: "MergeFolderOntoResponse" })

export const CheckFolderMergeOptionsRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  options: GatewayJsonObjectSchema,
}).annotate({
  identifier: "CheckFolderMergeOptionsRequest",
  description:
    "Options a merge was called with, for the Folder's kind to say whether it takes them, reading and changing nothing.",
})

export const CheckFolderMergeOptionsResponseSchema = Schema.Struct({
  takes: Schema.Boolean,
  message: GatewayNonEmptyStringSchema,
}).annotate({
  identifier: "CheckFolderMergeOptionsResponse",
  description:
    "Whether the kind takes the options, and the sentence that says which options its merges take.",
})

export const FinalizeFolderSettlementRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  operationId: FolderCommitOperationIdSchema,
  taskRef: TaskTaskRefSchema,
  preparationId: GatewayNonEmptyStringSchema,
  versionId: SpaceFolderVersionIdSchema,
  providerRef: FolderProviderOpaqueValueSchema,
  reviewRef: Schema.NullOr(GatewayNonEmptyStringSchema),
  custody: FolderProviderMountGrantSchema,
}).annotate({ identifier: "FinalizeFolderSettlementRequest" })

export const FinalizeFolderSettlementResponseSchema = Schema.Struct({
  finalized: Schema.Boolean,
  reviewRef: Schema.NullOr(GatewayNonEmptyStringSchema),
}).annotate({ identifier: "FinalizeFolderSettlementResponse" })

export const RecoverFolderSettlementRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  operationId: FolderCommitOperationIdSchema,
  taskRef: TaskTaskRefSchema,
  preparationId: GatewayNonEmptyStringSchema,
  versionId: SpaceFolderVersionIdSchema,
  reviewRef: Schema.NullOr(GatewayNonEmptyStringSchema),
  custody: FolderProviderMountGrantSchema,
}).annotate({ identifier: "RecoverFolderSettlementRequest" })

export const ComputeFolderLiveDiffRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  workspaceId: FolderWorkspaceIdSchema,
  custody: FolderProviderMountGrantSchema,
  settlementInput: FolderSettlementInputSchema,
  baseVersionId: SpaceFolderVersionIdSchema,
  baseProviderRef: FolderProviderOpaqueValueSchema,
  copiedAt: Schema.optionalKey(GatewayNonEmptyStringSchema),
  maxPaths: Schema.Int.check(Schema.isGreaterThan(0)),
  maxBytes: Schema.Int.check(Schema.isGreaterThan(0)),
}).annotate({ identifier: "ComputeFolderLiveDiffRequest" })

export const ComputeFolderLiveDiffResponseSchema = Schema.Struct({
  changeSet: FolderSettlementChangeSetSchema,
}).annotate({ identifier: "ComputeFolderLiveDiffResponse" })

export const RestoreFolderVersionRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  currentVersionRef: SpaceFolderVersionRefSchema,
  sourceVersionRef: SpaceFolderVersionRefSchema,
  nextVersionId: SpaceFolderVersionIdSchema,
  nextReceiptId: SpaceFolderReceiptIdSchema,
  maxPaths: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(FOLDER_SETTLEMENT_MAX_CHANGED_PATHS),
  ),
  maxBytes: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES),
  ),
  occurredAt: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "RestoreFolderVersionRequest" })

export const RestoreFolderVersionResponseSchema = Schema.Struct({
  preparedVersion: PreparedFolderVersionSchema,
  changeSet: FolderSettlementChangeSetSchema,
  restoredFromVersionId: SpaceFolderVersionIdSchema,
}).annotate({ identifier: "RestoreFolderVersionResponse" })

export const ServeFolderFetchRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  operation: Schema.Literals(["advertise", "upload_pack"]),
  custody: FolderProviderMountGrantSchema,
  request: Schema.NullOr(FolderProviderMountGrantSchema),
  response: FolderProviderMountGrantSchema,
  allowedReviewRefs: Schema.Array(GatewayNonEmptyStringSchema),
}).annotate({
  identifier: "ServeFolderFetchRequest",
  description:
    "One fetch exchange: the request body is the file the request grant names, when there is one, and the provider writes the response body to the file the response grant names.",
})

export const ServeFolderFetchResponseSchema = Schema.Struct({
  contentType: GatewayNonEmptyStringSchema,
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}).annotate({ identifier: "ServeFolderFetchResponse" })

export const ConfigureFolderCloneAdapterRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  clone: FolderProviderMountGrantSchema,
  remoteName: FolderCloneRemoteNameSchema,
  endpoint: GatewayNonEmptyStringSchema,
  fetchRefspec: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "ConfigureFolderCloneAdapterRequest" })

export const ConfigureFolderCloneAdapterResponseSchema = Schema.Struct({
  adapterId: GatewayNonEmptyStringSchema,
  cloneIdentity: GatewayNonEmptyStringSchema,
  disposition: Schema.Literals(["configured", "already_configured"]),
}).annotate({ identifier: "ConfigureFolderCloneAdapterResponse" })

export const FetchFolderCloneAdapterRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  clone: FolderProviderMountGrantSchema,
  cloneIdentity: GatewayNonEmptyStringSchema,
  remoteName: FolderCloneRemoteNameSchema,
  endpoint: GatewayNonEmptyStringSchema,
  fetchRefspec: GatewayNonEmptyStringSchema,
  authorization: RuntimePackCredentialBindingRefSchema,
}).annotate({ identifier: "FetchFolderCloneAdapterRequest" })

export const FetchFolderCloneAdapterResponseSchema = Schema.Struct({
  verified: Schema.Boolean,
}).annotate({ identifier: "FetchFolderCloneAdapterResponse" })

export const RemoveFolderCloneAdapterRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  clone: FolderProviderMountGrantSchema,
  cloneIdentity: GatewayNonEmptyStringSchema,
  remoteName: FolderCloneRemoteNameSchema,
  endpoint: GatewayNonEmptyStringSchema,
  fetchRefspec: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "RemoveFolderCloneAdapterRequest" })

export const RemoveFolderCloneAdapterResponseSchema = Schema.Struct({
  removed: Schema.Boolean,
}).annotate({ identifier: "RemoveFolderCloneAdapterResponse" })

/**
 * Computer-local action execution is contributed by the Folder provider. The
 * selected path exists only inside this provider protocol call and is never
 * persisted or projected through Gateway Folder APIs.
 */
export const ReleaseFolderProviderStagingRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  preparationId: GatewayNonEmptyStringSchema,
  staging: FolderProviderMountGrantSchema,
}).annotate({ identifier: "ReleaseFolderProviderStagingRequest" })

export const ReleaseFolderProviderStagingResponseSchema = Schema.Struct({
  released: Schema.Boolean,
}).annotate({ identifier: "ReleaseFolderProviderStagingResponse" })

export const InspectFolderRequestSchema = Schema.Struct({
  kindId: FolderKindIdSchema,
  folder: FolderProviderMountGrantSchema,
  commits: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Asks only what the folder says about commits made in it: the answer's descriptor is null and its commits are set, the folder's own settings first and its owner's after, so a folder this kind does not hold answers its owner's. A kind that makes no commits leaves commits out.",
    }),
  ),
}).annotate({ identifier: "InspectFolderRequest" })

export const InspectFolderResponseSchema = Schema.Struct({
  descriptor: Schema.NullOr(FolderDescriptorValueSchema),
  commits: Schema.optionalKey(FolderCommitSettingsSchema),
}).annotate({ identifier: "InspectFolderResponse" })

export const CaptureFolderRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  folder: FolderProviderMountGrantSchema,
  baseVersionRef: SpaceFolderVersionRefSchema,
  folderVersionRef: SpaceFolderVersionRefSchema,
  nextVersionId: SpaceFolderVersionIdSchema,
  nextOrdinal: NonNegativeIntegerSchema,
  folderGeneration: NonNegativeIntegerSchema,
  settlementReceiptId: SpaceFolderReceiptIdSchema,
  occurredAt: GatewayNonEmptyStringSchema,
  committer: Schema.optionalKey(CommitIdentitySchema),
  author: Schema.optionalKey(CommitIdentitySchema),
  beforeMerge: Schema.Boolean.annotate({
    description:
      "Whether this capture runs for a merge about to land, so it may also read the folder's uncommitted state; otherwise it leaves the owner's repository untouched.",
  }),
  paths: Schema.optionalKey(
    Schema.Array(GatewayNonEmptyStringSchema).annotate({
      description:
        "The folder paths a merge changes. When present, only these paths are read from the folder; a change elsewhere stays in the folder for the next whole recording.",
    }),
  ),
})
  .check(
    Schema.makeFilter((request) =>
      request.baseVersionRef.folderId === request.context.folderId &&
      request.folderVersionRef.folderId === request.context.folderId
        ? undefined
        : "A folder capture starts from versions of its own Folder.",
    ),
  )
  .annotate({ identifier: "CaptureFolderRequest" })

export const FolderUnpinnedSchema = Schema.Struct({
  outcome: Schema.Literal("unpinned"),
  message: GatewayNonEmptyStringSchema,
  candidates: Schema.Array(
    Schema.Struct({
      label: GatewayNonEmptyStringSchema,
      descriptor: FolderDescriptorValueSchema,
    }),
  ),
}).annotate({
  identifier: "FolderUnpinned",
  description:
    "The destination the folder's registration pins is gone, such as a deleted Git branch or a Jujutsu working copy with several parents: nothing was read from or written into the folder, and each candidate is a descriptor the person may pin the folder to instead.",
})

export const CaptureFolderResponseSchema = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("unchanged") }),
  Schema.Struct({
    outcome: Schema.Literal("captured"),
    version: PreparedFolderVersionSchema,
    keptFromFolder: Schema.Array(GatewayNonEmptyStringSchema).check(
      Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_CHANGED_PATHS),
    ),
  }),
  FolderUnpinnedSchema,
]).annotate({ identifier: "CaptureFolderResponse" })

export const PublishFolderRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  folder: FolderProviderMountGrantSchema,
  operationId: GatewayNonEmptyStringSchema,
  base: SpaceFolderVersionRefSchema,
  target: SpaceFolderVersionRefSchema,
})
  .check(
    Schema.makeFilter((request) =>
      request.base.folderId === request.context.folderId &&
      request.target.folderId === request.context.folderId
        ? undefined
        : "A folder publication moves its own Folder's folder between two of its versions.",
    ),
  )
  .annotate({ identifier: "PublishFolderRequest" })

export const PublishFolderResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("published"),
    said: Schema.optional(GatewayNonEmptyStringSchema),
  }),
  Schema.Struct({
    outcome: Schema.Literal("conflict"),
    paths: Schema.Array(GatewayNonEmptyStringSchema).check(
      Schema.isMaxLength(FOLDER_SETTLEMENT_MAX_CHANGED_PATHS),
    ),
    message: GatewayNonEmptyStringSchema,
  }),
  FolderUnpinnedSchema,
]).annotate({ identifier: "PublishFolderResponse" })

export const ReadFolderChangeSetRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  copy: Schema.optional(FolderProviderMountGrantSchema),
  before: SpaceFolderVersionRefSchema,
  after: SpaceFolderVersionRefSchema,
  maxPaths: FolderSettlementMaxPathsSchema,
  maxBytes: FolderSettlementMaxBytesSchema,
  history: Schema.optional(Schema.Boolean),
}).annotate({ identifier: "ReadFolderChangeSetRequest" })

export const ReadFolderChangeSetResponseSchema = Schema.Struct({
  changeSet: FolderSettlementChangeSetSchema,
}).annotate({ identifier: "ReadFolderChangeSetResponse" })

export const ListFolderChangedPathsRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  before: SpaceFolderVersionRefSchema,
  beforeBaseVersion: Schema.optionalKey(FolderProviderOpaqueValueSchema),
  after: SpaceFolderVersionRefSchema,
})
  .check(
    Schema.makeFilter((request) =>
      request.before.folderId === request.context.folderId &&
      request.after.folderId === request.context.folderId
        ? undefined
        : "Changed paths are listed between two versions of one Folder.",
    ),
  )
  .annotate({
    identifier: "ListFolderChangedPathsRequest",
    description:
      "Two versions of a Folder whose provider lists the paths that differ between them, names only, however many there are. With beforeBaseVersion, the base its provider answered when it made or rebased a copy of before, the paths differ from that base instead.",
  })

export const ListFolderChangedPathsResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("listed"),
    paths: Schema.Array(FolderChangePathSchema),
  }),
  Schema.Struct({
    outcome: Schema.Literal("unsupported"),
    message: GatewayNonEmptyStringSchema,
  }),
]).annotate({
  identifier: "ListFolderChangedPathsResponse",
  description:
    "Every path that differs between the two versions, or unsupported from a kind that cannot list them or when their names together pass FOLDER_CHANGED_PATHS_MAX_BYTES; Outer then compares the two versions' files itself.",
})

export const ReadFolderEditsRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  folder: FolderProviderMountGrantSchema,
  before: SpaceFolderVersionRefSchema,
  after: SpaceFolderVersionRefSchema,
}).annotate({ identifier: "ReadFolderEditsRequest" })

export const ReadFolderEditsResponseSchema = Schema.Struct({
  paths: Schema.Array(GatewayNonEmptyStringSchema),
}).annotate({ identifier: "ReadFolderEditsResponse" })

export const FOLDER_VERSION_BUNDLE_FILE = "version.bundle"

export const ExportFolderVersionRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  version: SpaceFolderVersionRefSchema,
  held: Schema.NullOr(SpaceFolderVersionRefSchema),
  output: FolderProviderMountGrantSchema,
})
  .check(
    Schema.makeFilter((request) =>
      request.version.folderId === request.context.folderId &&
      (request.held === null ||
        request.held.folderId === request.context.folderId)
        ? undefined
        : "A version export names versions of its own Folder.",
    ),
  )
  .annotate({ identifier: "ExportFolderVersionRequest" })

export const ExportFolderVersionResponseSchema = Schema.Struct({
  outcome: Schema.Literal("exported"),
}).annotate({ identifier: "ExportFolderVersionResponse" })

export const ImportFolderVersionRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  version: SpaceFolderVersionRefSchema,
  bundle: Schema.NullOr(FolderProviderMountGrantSchema),
})
  .check(
    Schema.makeFilter((request) =>
      request.version.folderId === request.context.folderId
        ? undefined
        : "A version import names a version of its own Folder.",
    ),
  )
  .annotate({ identifier: "ImportFolderVersionRequest" })

export const ImportFolderVersionResponseSchema = Schema.Struct({
  outcome: Schema.Literals(["held", "missing"]),
}).annotate({ identifier: "ImportFolderVersionResponse" })

export const ReadFolderViewRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  version: SpaceFolderVersionRefSchema,
  folder: Schema.optionalKey(FolderProviderMountGrantSchema),
})
  .check(
    Schema.makeFilter((request) =>
      request.version.folderId === request.context.folderId
        ? undefined
        : "A read view shows a version of its own Folder.",
    ),
  )
  .annotate({ identifier: "ReadFolderViewRequest" })

export const ReadFolderViewResponseSchema = Schema.Struct({
  path: GatewayNonEmptyStringSchema,
  sharedReadPaths: Schema.optionalKey(
    Schema.Array(GatewayNonEmptyStringSchema),
  ),
  sharedWritePaths: Schema.Array(GatewayNonEmptyStringSchema),
}).annotate({
  identifier: "ReadFolderViewResponse",
  description:
    "The version on disk now, read where it already is, with any additional metadata paths needed for reading and explicitly shared writable paths. Git and JJ keep writable metadata inside their edit copies.",
})

export const FOLDER_CHECKOUT_LEFT_OUT_MAX = 64

export const FolderCheckoutLeftOutSchema = Schema.Array(
  GatewayNonEmptyStringSchema,
)
  .check(Schema.isMaxLength(FOLDER_CHECKOUT_LEFT_OUT_MAX))
  .annotate({
    identifier: "FolderCheckoutLeftOut",
    description:
      "Folders, relative to the Folder's root, that the Task's checkout leaves out: an edit copy is made without them, and a seal keeps the base's entries for them whatever the copy holds there.",
  })

export const MakeFolderEditCopyRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  version: SpaceFolderVersionRefSchema,
  folder: Schema.optionalKey(FolderProviderMountGrantSchema),
  staging: FolderProviderMountGrantSchema,
  target: FolderProviderMountGrantSchema,
  leftOutOfCheckout: Schema.optionalKey(FolderCheckoutLeftOutSchema),
  committer: Schema.optionalKey(CommitIdentitySchema),
  author: Schema.optionalKey(CommitIdentitySchema),
  startsAtVersion: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether the copy starts at the version itself, as a named line or another Task's branch, and not at what the owner's folder shows now.",
    }),
  ),
})
  .check(
    Schema.makeFilter((request) =>
      request.version.folderId === request.context.folderId
        ? undefined
        : "An edit copy is taken from a version of its own Folder.",
    ),
    Schema.makeFilter((request) =>
      request.staging.access === "read_write" &&
      request.target.access === "read_write" &&
      request.staging.mountPath !== request.target.mountPath
        ? undefined
        : "An edit copy is made in its own writable staging place and renamed to its writable target.",
    ),
  )
  .annotate({
    identifier: "MakeFolderEditCopyRequest",
    description:
      "Make a fresh edit copy at the target: whatever is at the staging place or the target is discarded first, the copy is made at the staging place and renamed into the target, so a crash leaves nothing or a whole copy.",
  })

export const MakeFolderEditCopyResponseSchema = Schema.Struct({
  path: GatewayNonEmptyStringSchema,
  baseVersion: FolderProviderOpaqueValueSchema,
  leftOutOfCheckout: Schema.optionalKey(FolderCheckoutLeftOutSchema),
}).annotate({ identifier: "MakeFolderEditCopyResponse" })

export const ResumeFolderEditCopyRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  base: SpaceFolderVersionRefSchema,
  sealed: SpaceFolderVersionRefSchema,
  staging: FolderProviderMountGrantSchema,
  target: FolderProviderMountGrantSchema,
  leftOutOfCheckout: Schema.optionalKey(FolderCheckoutLeftOutSchema),
})
  .check(
    Schema.makeFilter((request) =>
      request.base.folderId === request.context.folderId &&
      request.sealed.folderId === request.context.folderId
        ? undefined
        : "An edit copy is taken up from versions of its own Folder.",
    ),
    Schema.makeFilter((request) =>
      request.staging.access === "read_write" &&
      request.target.access === "read_write" &&
      request.staging.mountPath !== request.target.mountPath
        ? undefined
        : "An edit copy is made in its own writable staging place and renamed to its writable target.",
    ),
  )
  .annotate({
    identifier: "ResumeFolderEditCopyRequest",
    description:
      "Make a Task's edit copy again from the version it is based on and the version that sealed it, on a computer whose custody holds both: whatever is at the staging place or the target is discarded first, the copy is made at the staging place and renamed into the target.",
  })

export const ResumeFolderEditCopyResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("made"),
    path: GatewayNonEmptyStringSchema,
    baseVersion: FolderProviderOpaqueValueSchema,
    leftOutOfCheckout: Schema.optionalKey(FolderCheckoutLeftOutSchema),
    copiedAt: Schema.optionalKey(
      GatewayNonEmptyStringSchema.annotate({
        description:
          "When the copy held its base and nothing else, for a kind whose seal reads a file again only when it changed after the copy was made.",
      }),
    ),
  }),
  Schema.Struct({
    outcome: Schema.Literal("unsupported"),
    message: GatewayNonEmptyStringSchema,
  }),
]).annotate({ identifier: "ResumeFolderEditCopyResponse" })

export const ReleaseFolderEditCopyRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  folder: Schema.optionalKey(FolderProviderMountGrantSchema),
  target: FolderProviderMountGrantSchema,
  baseVersion: FolderProviderOpaqueValueSchema,
})
  .check(
    Schema.makeFilter((request) =>
      request.target.access === "read_write"
        ? undefined
        : "An edit copy is released through a writable grant to it.",
    ),
  )
  .annotate({
    identifier: "ReleaseFolderEditCopyRequest",
    description:
      "An edit copy a Task no longer holds, with the version it was copied from, so its provider removes what records it, such as a worktree registration or a kept base, before Outer removes its files.",
  })

export const ReleaseFolderEditCopyResponseSchema = Schema.Struct({
  released: Schema.Boolean,
}).annotate({ identifier: "ReleaseFolderEditCopyResponse" })

export const RebaseFolderEditCopyRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  copy: FolderProviderMountGrantSchema,
  base: SpaceFolderVersionRefSchema,
  baseVersion: FolderProviderOpaqueValueSchema,
  version: SpaceFolderVersionRefSchema,
  leftOutOfCheckout: Schema.optionalKey(FolderCheckoutLeftOutSchema),
  committer: Schema.optionalKey(CommitIdentitySchema),
  author: Schema.optionalKey(CommitIdentitySchema),
  probe: Schema.optionalKey(Schema.Literal(true)),
})
  .check(
    Schema.makeFilter((request) =>
      request.copy.access === "read_write"
        ? undefined
        : "An edit copy is rebased through a writable grant to it.",
    ),
  )
  .annotate({
    identifier: "RebaseFolderEditCopyRequest",
    description:
      "An edit copy whose files Outer has just brought up to a newer version of its Folder, keeping the Task's own changes, so its provider makes that version the copy's base without changing the copy's files. With probe the provider changes nothing and answers whether it could: rebased, with the base the copy would have, whether the copy's own commits already sit on that version, and the provider's own data inside the copy that moving the base replaces; or own_commits, when the copy holds commits of its own on an older version.",
  })

export const RebaseFolderEditCopyResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("rebased"),
    baseVersion: FolderProviderOpaqueValueSchema,
    holds: Schema.optionalKey(Schema.Boolean),
    replaces: Schema.optionalKey(Schema.Array(GatewayNonEmptyStringSchema)),
  }),
  Schema.Struct({
    outcome: Schema.Literal("own_commits"),
    message: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    outcome: Schema.Literal("kept"),
    message: GatewayNonEmptyStringSchema,
  }),
]).annotate({ identifier: "RebaseFolderEditCopyResponse" })

export const FetchIntoFolderEditCopyRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  copy: FolderProviderMountGrantSchema,
  folder: Schema.optionalKey(FolderProviderMountGrantSchema),
  base: SpaceFolderVersionRefSchema,
  baseVersion: FolderProviderOpaqueValueSchema,
  version: Schema.optionalKey(SpaceFolderVersionRefSchema),
  options: Schema.optionalKey(GatewayJsonObjectSchema),
  name: GatewayNonEmptyStringSchema,
})
  .check(
    Schema.makeFilter((request) =>
      request.copy.access === "read_write"
        ? undefined
        : "A commit is fetched into an edit copy through a writable grant to it.",
    ),
    Schema.makeFilter((request) =>
      (request.version === undefined) !== (request.options === undefined)
        ? undefined
        : "A fetch names either a version or a line in the owner's folder.",
    ),
  )
  .annotate({
    identifier: "FetchIntoFolderEditCopyRequest",
    description:
      "An edit copy and either a version of its Folder or options naming a line in the owner's folder, such as a branch or a bookmark, so its provider brings that commit into the copy's own repository under the given name, as a remote's, changing no file of the copy and nothing the Task's own tools show of its working files.",
  })

export const FetchIntoFolderEditCopyResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("fetched"),
    revision: GatewayNonEmptyStringSchema,
    named: GatewayNonEmptyStringSchema,
    paths: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    outcome: Schema.Literal("unsupported"),
    message: GatewayNonEmptyStringSchema,
  }),
]).annotate({ identifier: "FetchIntoFolderEditCopyResponse" })

export const LayOutFolderCopyChangesRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  copy: FolderProviderMountGrantSchema,
  base: SpaceFolderVersionRefSchema,
  baseVersion: FolderProviderOpaqueValueSchema,
  version: SpaceFolderVersionRefSchema,
  before: FolderProviderMountGrantSchema,
  after: FolderProviderMountGrantSchema,
})
  .check(
    Schema.makeFilter((request) =>
      request.copy.access === "read_write" &&
      request.before.access === "read_write" &&
      request.after.access === "read_write" &&
      request.before.mountPath !== request.after.mountPath
        ? undefined
        : "A copy's changes are laid out in two separate writable folders.",
    ),
    Schema.makeFilter((request) =>
      request.base.folderId === request.context.folderId &&
      request.version.folderId === request.context.folderId
        ? undefined
        : "A copy's changes are laid out between two versions of its own Folder.",
    ),
  )
  .annotate({
    identifier: "LayOutFolderCopyChangesRequest",
    description:
      "A Task's edit copy, the version and provider base it was made from, and a version sealed from it, so its provider lays out every path that version changes since the base: as the path is in the base in before and as it is in the version in after, two empty folders, changing nothing else.",
  })

export const LayOutFolderCopyChangesResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("laid_out"),
    ownCommits: Schema.Boolean.annotate({
      description:
        "Whether the copy holds commits the Task made itself, or stands on another commit than its base.",
    }),
  }),
  Schema.Struct({
    outcome: Schema.Literal("unsupported"),
    message: GatewayNonEmptyStringSchema,
  }),
]).annotate({ identifier: "LayOutFolderCopyChangesResponse" })

export const ResetFolderEditCopyRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  copy: FolderProviderMountGrantSchema,
  base: SpaceFolderVersionRefSchema,
  baseVersion: FolderProviderOpaqueValueSchema,
  leftOutOfCheckout: Schema.optionalKey(FolderCheckoutLeftOutSchema),
})
  .check(
    Schema.makeFilter((request) =>
      request.copy.access === "read_write"
        ? undefined
        : "An edit copy is reset through a writable grant to it.",
    ),
  )
  .annotate({
    identifier: "ResetFolderEditCopyRequest",
    description:
      "An edit copy whose files Outer has just put back as its base holds them, so its provider puts the copy's own repository back there too: what is checked out, and nothing half done, such as a merge or a rebase.",
  })

export const ResetFolderEditCopyResponseSchema = Schema.Struct({
  reset: Schema.Boolean,
}).annotate({ identifier: "ResetFolderEditCopyResponse" })

export const PullFolderLineChangesRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  folder: FolderProviderMountGrantSchema,
  copy: FolderProviderMountGrantSchema,
  base: SpaceFolderVersionRefSchema,
  baseVersion: FolderProviderOpaqueValueSchema,
  options: GatewayJsonObjectSchema,
  fork: FolderProviderMountGrantSchema,
  tip: FolderProviderMountGrantSchema,
})
  .check(
    Schema.makeFilter((request) =>
      request.base.folderId === request.context.folderId
        ? undefined
        : "A pull from a named line starts from a version of its own Folder.",
    ),
    Schema.makeFilter((request) =>
      request.fork.access === "read_write" &&
      request.tip.access === "read_write" &&
      request.fork.mountPath !== request.tip.mountPath
        ? undefined
        : "A named line's changes are laid out in two separate writable folders.",
    ),
  )
  .annotate({
    identifier: "PullFolderLineChangesRequest",
    description:
      "A Task's edit copy, the version and provider base it was made from, and options naming a line in the owner's folder, such as a branch or a bookmark, so its provider lays out every path that line changed since it forked from the copy's base: as the path is at the fork in fork and as it is at the line's tip in tip, two empty folders, changing nothing else.",
  })

export const PullFolderLineChangesResponseSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("laid_out"),
    revision: GatewayNonEmptyStringSchema,
    forkedAt: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    outcome: Schema.Literal("unsupported"),
    message: GatewayNonEmptyStringSchema,
  }),
]).annotate({ identifier: "PullFolderLineChangesResponse" })

export const WidenFolderEditCopyRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  version: SpaceFolderVersionRefSchema,
  baseVersion: Schema.optionalKey(FolderProviderOpaqueValueSchema),
  copy: FolderProviderMountGrantSchema,
  copyId: GatewayNonEmptyStringSchema,
  taskFolder: GatewayNonEmptyStringSchema,
  folders: FolderCheckoutLeftOutSchema.check(Schema.isMinLength(1)),
  leftOutOfCheckout: Schema.optionalKey(FolderCheckoutLeftOutSchema),
  heldAside: Schema.optionalKey(FolderProviderMountGrantSchema),
})
  .check(
    Schema.makeFilter((request) =>
      request.copy.access === "read_write" &&
      request.version.folderId === request.context.folderId
        ? undefined
        : "An edit copy is widened from a version of its own Folder through a writable grant to it.",
    ),
  )
  .annotate({
    identifier: "WidenFolderEditCopyRequest",
    description:
      "Bring folders its checkout left out into a Task's edit copy, as they are in the copy's base, the baseVersion its provider answered when it made or rebased the copy, and stop leaving them out; a provider not given baseVersion brings them from the version. The copy sits directly in taskFolder, and copyId names it.",
  })

export const WidenFolderEditCopyResponseSchema = Schema.Struct({
  widened: Schema.Boolean,
}).annotate({ identifier: "WidenFolderEditCopyResponse" })

export const ReleaseFolderReadViewsRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  held: Schema.Array(Schema.NonEmptyString),
})
  .check(
    Schema.makeFilter((request) =>
      request.custody.access === "read_write"
        ? undefined
        : "Read views are released through a writable grant to custody.",
    ),
  )
  .annotate({
    identifier: "ReleaseFolderReadViewsRequest",
    description:
      "The read views of a Folder's versions that Tasks on this computer still hold, so its provider removes the other versions it shows on disk, keeping its newest.",
  })

export const ReleaseFolderReadViewsResponseSchema = Schema.Struct({
  removed: NonNegativeIntegerSchema,
  held: NonNegativeIntegerSchema,
}).annotate({ identifier: "ReleaseFolderReadViewsResponse" })

export const ReadFolderEditCopyNotesRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  copy: FolderProviderMountGrantSchema,
}).annotate({ identifier: "ReadFolderEditCopyNotesRequest" })

export const ReadFolderEditCopyNotesResponseSchema = Schema.Struct({
  notes: Schema.Array(Schema.String.check(Schema.isMaxLength(2000))).check(
    Schema.isMaxLength(8),
  ),
}).annotate({
  identifier: "ReadFolderEditCopyNotesResponse",
  description:
    "What the Task should know about its edit copy before it merges, such as files its kind will leave out of the seal.",
})

export const SealFolderEditCopyRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  folder: Schema.optionalKey(FolderProviderMountGrantSchema),
  copy: FolderProviderMountGrantSchema,
  copiedAt: GatewayNonEmptyStringSchema,
  base: SpaceFolderVersionRefSchema,
  baseVersion: FolderProviderOpaqueValueSchema,
  taskRef: TaskTaskRefSchema,
  title: GatewayNonEmptyStringSchema,
  versionId: SpaceFolderVersionIdSchema,
  settlementReceiptId: SpaceFolderReceiptIdSchema,
  leaveOut: Schema.Array(GatewayNonEmptyStringSchema).check(
    Schema.isMaxLength(16),
  ),
  leftOutOfCheckout: Schema.optionalKey(FolderCheckoutLeftOutSchema),
  maxPaths: FolderSettlementMaxPathsSchema,
  maxBytes: FolderSettlementMaxBytesSchema,
  occurredAt: GatewayNonEmptyStringSchema,
  committer: Schema.optionalKey(CommitIdentitySchema),
  author: Schema.optionalKey(CommitIdentitySchema),
  committers: Schema.optionalKey(FolderCommitsMadeSchema.fields.committers),
  mergeFollows: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether a merge into the owner's folder follows, so the provider may read that folder for the merge while it seals.",
    }),
  ),
})
  .check(
    Schema.makeFilter((request) =>
      request.base.folderId === request.context.folderId
        ? undefined
        : "An edit copy is sealed against a version of its own Folder.",
    ),
    Schema.makeFilter((request) =>
      request.copy.access === "read_write"
        ? undefined
        : "An edit copy is sealed through a writable grant to it.",
    ),
  )
  .annotate({
    identifier: "SealFolderEditCopyRequest",
    description:
      "An edit copy to seal as it is now into an immutable version, with the Folder version it was copied from, the base its provider recorded when it made the copy, the Task's title that names the version, and the Task's own paths inside it that the version leaves out.",
  })

export const SealFolderEditCopyResponseSchema = Schema.Struct({
  changed: Schema.Boolean,
  version: PreparedFolderVersionSchema,
  changeSet: Schema.NullOr(FolderSettlementChangeSetSchema),
  paths: Schema.optionalKey(
    Schema.Array(FolderChangePathSchema).annotate({
      description:
        "The paths the sealed version changes, when the change set is null and they number no more than the request's maxPaths, so a merge of the version reads only these paths from the owner's folder.",
    }),
  ),
}).annotate({
  identifier: "SealFolderEditCopyResponse",
  description:
    "The sealed version the copy holds now, whether it differs from the version it was copied from, and what changed; a kind that reads what changed after the landing answers null, serves readChangeSet and may name the changed paths.",
})

const FolderCommitIdentitySchema = Schema.Struct({
  name: GatewayNonEmptyStringSchema,
  email: GatewayNonEmptyStringSchema,
})

export const CommitFolderFilesRequestSchema = Schema.Struct({
  context: FolderKindProviderContextSchema,
  custody: FolderProviderMountGrantSchema,
  base: SpaceFolderVersionRefSchema,
  parent: SpaceFolderVersionRefSchema,
  parentBaseVersion: Schema.optionalKey(FolderProviderOpaqueValueSchema),
  changes: FolderProviderMountGrantSchema,
  written: Schema.Array(
    Schema.Struct({
      path: FolderChangePathSchema,
      executable: Schema.Boolean,
    }),
  ),
  removed: Schema.Array(FolderChangePathSchema),
  taskRef: TaskTaskRefSchema,
  title: GatewayNonEmptyStringSchema,
  versionId: SpaceFolderVersionIdSchema,
  settlementReceiptId: SpaceFolderReceiptIdSchema,
  maxPaths: FolderSettlementMaxPathsSchema,
  maxBytes: FolderSettlementMaxBytesSchema,
  occurredAt: GatewayNonEmptyStringSchema,
  author: Schema.optionalKey(FolderCommitIdentitySchema),
  committer: Schema.optionalKey(FolderCommitIdentitySchema),
})
  .check(
    Schema.makeFilter((request) =>
      [request.base, request.parent].every(
        (version) => version.folderId === request.context.folderId,
      )
        ? undefined
        : "Files are committed over versions of their own Folder.",
    ),
    Schema.makeFilter((request) =>
      request.changes.access === "read_only"
        ? undefined
        : "The files to commit are read through a read-only grant.",
    ),
  )
  .annotate({
    identifier: "CommitFolderFilesRequest",
    description:
      "A version to make with no working copy: the files of base, with each written path as it is in the changes folder and each removed path and everything below it gone, committed on parent, the version the change is merged from. The base is the parent itself or a version sealed over it; parentBaseVersion, when given, is the base its provider recorded for an edit copy of parent, which then stands for parent, and for base when the two are one version. The request says which files to commit, ignored ones too.",
  })
