import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import {
  FOLDER_KIND_PROVIDER_PROTOCOL_ID,
  VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION,
  VolumeFolderFamilySchema,
} from "@outer/gate/contracts/folder-kind-provider"
import {
  SpaceFolderIdSchema,
  TaskFolderNameSchema,
} from "@outer/gate/contracts/space-folders"
import {
  FolderByteCountSchema,
  FolderFilePageSchema,
  FolderTransferRequestSchema,
  ResourceBindingStampSchema,
  FolderFileTargetSchema,
  FolderReadFileSchema,
  LibraryFolderRefSchema,
  LibraryResourceDescriptorSchema,
  ResolvedFolderFileSchema,
  TaskFileMutationSchema,
  SpaceResourceFailureSchema,
} from "@outer/gate/contracts/space-resources"
import { Schema } from "effect"

export const VOLUME_CHUNK_BYTES = 262144
export const VOLUME_PROVIDER = "outer.native.volume"
const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const bytes = FolderByteCountSchema
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))
const dataBase64 = Schema.String.check(Schema.isMaxLength(349528))
const name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120))
const path = FolderFileTargetSchema.fields.path
const generation = Schema.Int.check(Schema.isGreaterThan(0))
const protocol = Schema.Literal(1)
const precondition = Schema.NullOr(digest)
export const VolumeProofSchema = Schema.Array(
  Schema.Array(digest).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
).check(Schema.isMinLength(1), Schema.isMaxLength(10))
export type VolumeProof = typeof VolumeProofSchema.Type
export const VolumeManifestSchema = Schema.Struct({
  chunkBytes: Schema.Literal(VOLUME_CHUNK_BYTES),
  bytes,
  chunks: Schema.Array(digest).check(Schema.isMaxLength(2048)),
  tree: Schema.optionalKey(
    Schema.Struct({
      version: Schema.Literal(1),
      fanout: Schema.Literal(64),
      root: digest,
    }),
  ),
}).check(
  Schema.makeFilter((m) => {
    const size = BigInt(m.bytes)
    const unit = BigInt(m.chunkBytes)
    const chunks = (size + unit - 1n) / unit
    if (chunks > BigInt(Number.MAX_SAFE_INTEGER))
      return "The chunk index cannot be represented."
    if (m.tree)
      return chunks > 2048n && m.chunks.length === 0
        ? undefined
        : "A tree replaces the complete chunk list on large files."
    return BigInt(m.chunks.length) === chunks
      ? undefined
      : "The manifest must cover every chunk exactly."
  }),
)
export type VolumeManifest = typeof VolumeManifestSchema.Type
const upload = {
  commitId: digest,
  path,
  expected: precondition,
  generation,
  source: Schema.optionalKey(Schema.Struct({ path, revision: digest })),
}
export const VolumeEntrySchema = Schema.Struct({
  ...upload,
  removedBy: Schema.optionalKey(digest),
  bytes,
  manifestDigest: digest,
  status: Schema.Literals([
    "receiving",
    "accepted",
    "published",
    "conflict",
    "canceled",
  ]),
})
export type VolumeEntry = typeof VolumeEntrySchema.Type
const move = {
  operationId: digest,
  source: ComputerIdSchema,
  destination: ComputerIdSchema,
  generation,
}
const moveState = Schema.Struct({
  ...move,
  state: Schema.Literals([
    "copying",
    "ready",
    "switching",
    "confirmed",
    "canceled",
  ]),
})
const management = {
  operationId: digest,
  expectedVersion: digest,
}
export const VolumeCatalogSchema = Schema.Struct({
  protocol,
  family: VolumeFolderFamilySchema,
  resource: LibraryFolderRefSchema,
  displayName: name,
  registrationSource: ComputerIdSchema,
  writer: ComputerIdSchema,
  generation,
  management: Schema.optionalKey(
    Schema.Struct({
      ...management,
      action: Schema.Literals(["rename", "revoke"]),
    }),
  ),
  entries: Schema.Array(VolumeEntrySchema),
  index: Schema.optionalKey(
    Schema.Struct({
      root: Schema.NullOr(digest),
      bytes,
      pending: index,
    }),
  ),
  moves: Schema.Array(moveState),
}).check(
  Schema.makeFilter((catalog) => {
    if (catalog.index && catalog.entries.length !== 0)
      return "A paged catalog must not carry an inline file list."
    if (
      catalog.management?.action === "revoke" &&
      (catalog.index || catalog.entries.length || catalog.moves.length)
    )
      return "A revoked Volume cannot have live files or replicas."
    return undefined
  }),
)
export type VolumeCatalog = typeof VolumeCatalogSchema.Type
const page = {
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
  prefix: Schema.optional(path),
  cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(150))),
}
export const VolumeListSchema = Schema.Struct({
  volumes: Schema.Array(
    Schema.Struct({
      catalogVersion: digest,
      resource: LibraryFolderRefSchema,
      displayName: name,
      generation,
      registrationSource: ComputerIdSchema,
      writer: ComputerIdSchema,
      locations: LibraryResourceDescriptorSchema.fields.locations,
      bytes,
    }),
  ),
}).annotate({ identifier: "VolumeList" })
export type VolumeList = typeof VolumeListSchema.Type
const revision = { revision: digest }
const command = { protocol, commitId: digest, generation }
const removeFile = Schema.Struct({
  protocol,
  action: Schema.Literal("delete"),
  path,
  generation,
  expected: digest,
  operationId: digest,
})
const beginFile = Schema.Struct({
  protocol,
  action: Schema.Literal("begin"),
  ...upload,
  manifest: VolumeManifestSchema,
})
const putPart = Schema.Struct({
  ...command,
  action: Schema.Literal("put"),
  index,
  dataBase64,
  proof: Schema.optionalKey(VolumeProofSchema),
})
const settleFile = Schema.Struct({
  ...command,
  action: Schema.Literals(["accept", "commit", "cancel", "progress"]),
  start: Schema.optionalKey(index),
}).check(
  Schema.makeFilter((input) =>
    input.start !== undefined && input.action !== "progress"
      ? "Only progress accepts a start index."
      : undefined,
  ),
)
export const VolumeOwnerMutationSchema = Schema.Union([
  removeFile,
  beginFile,
  putPart,
  settleFile,
])
const ownerTarget = {
  destination: ComputerIdSchema,
  mutation: VolumeOwnerMutationSchema,
}
export const VolumeOwnerRequestSchema = Schema.Struct({
  protocol: Schema.Literal("outer.volume-owner.v1"),
  folderId: SpaceFolderIdSchema,
  ...ownerTarget,
})
export type VolumeOwnerRequest = typeof VolumeOwnerRequestSchema.Type
const registerVolume = Schema.Struct({
  protocol,
  action: Schema.Literal("register"),
  displayName: name,
  destination: Schema.optionalKey(ComputerIdSchema),
})
const replicateVolume = Schema.Struct({
  protocol,
  action: Schema.Literal("replicate"),
  generation,
  operationId: digest,
  destination: ComputerIdSchema,
})
const changeReplica = Schema.Struct({
  protocol,
  action: Schema.Literals(["advance", "move", "abort"]),
  generation,
  operationId: digest,
})
export const VolumeMoveCommandSchema = Schema.Union([
  replicateVolume,
  changeReplica,
])
export type VolumeMoveCommand = typeof VolumeMoveCommandSchema.Type
export const VolumeMoveRequestSchema = Schema.Struct({
  protocol: Schema.Literal("outer.volume-move.v1"),
  folderId: SpaceFolderIdSchema,
  computer: ComputerIdSchema,
  command: Schema.Union([
    Schema.Struct({ protocol, action: Schema.Literal("admit") }),
    replicateVolume,
    changeReplica,
  ]),
})
export type VolumeMoveRequest = typeof VolumeMoveRequestSchema.Type
const metadata = { protocol, generation, ...management }
const renameVolume = Schema.Struct({
  ...metadata,
  action: Schema.Literal("rename"),
  displayName: name,
})
const revokeVolume = Schema.Struct({
  ...metadata,
  action: Schema.Literal("revoke"),
})
export const VOLUME_CONTROL_PROTOCOL = "outer.volume-control.v1" as const
const control = {
  protocol: Schema.Literal(VOLUME_CONTROL_PROTOCOL),
  destination: ComputerIdSchema,
}
export const VolumeControlRequestSchema = Schema.Union([
  Schema.Struct({ ...control, kind: Schema.Literal("support") }),
  Schema.Struct({
    ...control,
    kind: Schema.Literal("control"),
    folderId: SpaceFolderIdSchema,
    mutation: Schema.Union([
      registerVolume,
      replicateVolume,
      changeReplica,
      renameVolume,
      revokeVolume,
    ]),
  }),
])
export type VolumeControlRequest = typeof VolumeControlRequestSchema.Type
const candidate = { commitId: digest, digest }
const pendingLimit = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 32 }),
)
const pendingEntry = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("upload"), entry: VolumeEntrySchema }),
  Schema.Struct({
    kind: Schema.Literal("candidate"),
    ...candidate,
    source: Schema.Literals(["file", "job"]),
    state: Schema.Literals(["accepted", "conflict"]),
    taskId: Schema.NonEmptyString,
    alias: TaskFolderNameSchema,
    path,
    bytes,
    manifestDigest: digest,
  }),
  Schema.Struct({ kind: Schema.Literal("restricted"), ...candidate }),
  Schema.Struct({
    kind: Schema.Literal("busy"),
    reason: Schema.Literals(["task", "job", "authority"]),
  }),
])
export const VolumeInputSchema = Schema.Union([
  Schema.Struct({
    protocol,
    action: Schema.Literal("pending"),
    generation,
    limit: pendingLimit,
    cursor: page.cursor,
  }),
  Schema.Struct({
    protocol,
    action: Schema.Literal("review"),
    generation,
    ...candidate,
    index: Schema.optionalKey(index),
  }),
  Schema.Struct({
    protocol,
    action: Schema.Literal("discard"),
    generation,
    ...candidate,
  }),
  removeFile,
  registerVolume,
  renameVolume,
  revokeVolume,
  Schema.Struct({ protocol, action: Schema.Literal("describe") }),
  Schema.Struct({ protocol, action: Schema.Literal("list"), ...page }),
  Schema.Struct({ protocol, action: Schema.Literal("resolve"), path }),
  Schema.Struct({ protocol, action: Schema.Literal("manifest"), ...revision }),
  Schema.Struct({
    protocol,
    action: Schema.Literal("read"),
    ...revision,
    index,
  }),
  beginFile,
  putPart,
  settleFile,
  Schema.Struct({
    protocol,
    action: Schema.Literal("getCommit"),
    commitId: digest,
  }),
  replicateVolume,
  changeReplica,
  Schema.Struct({
    protocol,
    action: Schema.Literal("moveAt"),
    computer: ComputerIdSchema,
    command: VolumeMoveCommandSchema,
  }),
  Schema.Struct({
    protocol,
    action: Schema.Literal("writeAtHost"),
    ...ownerTarget,
  }),
]).annotate({ identifier: "VolumeInput" })
export type VolumeInput = typeof VolumeInputSchema.Type
export const VolumePieceRequestSchema = Schema.Struct({
  protocol,
  folderId: SpaceFolderIdSchema,
  generation,
  ...revision,
  index: Schema.NullOr(index),
  destination: ComputerIdSchema,
  operationId: Schema.NullOr(digest),
})
export const VolumePieceReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("manifest"),
    manifest: VolumeManifestSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("piece"),
    index,
    dataBase64,
    proof: Schema.optionalKey(VolumeProofSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("unavailable") }),
])
const removedFile = Schema.Struct({
  kind: Schema.Literal("removed"),
  operationId: digest,
})
const stagedFile = Schema.Struct({
  kind: Schema.Literal("stage"),
  entry: VolumeEntrySchema,
  missing: Schema.Array(index).check(Schema.isMaxLength(2048)),
  nextIndex: Schema.optionalKey(index),
})
const publishedFile = Schema.Struct({
  kind: Schema.Literal("published"),
  file: FolderReadFileSchema,
})
const verifiedPart = Schema.Struct({
  kind: Schema.Literal("verified"),
  index,
  digest,
})
export const VolumeOwnerReplySchema = Schema.Union([
  removedFile,
  stagedFile,
  publishedFile,
  verifiedPart,
  SpaceResourceFailureSchema,
])
const volumeDescription = Schema.Struct({
  catalogVersion: digest,
  protocol,
  family: VolumeFolderFamilySchema,
  resource: LibraryFolderRefSchema,
  displayName: name,
  writer: ComputerIdSchema,
  registrationSource: ComputerIdSchema,
  generation,
  here: ComputerIdSchema,
  locations: Schema.Array(ComputerIdSchema),
  moves: Schema.Array(moveState),
})
const replicaResult = Schema.Struct({
  kind: Schema.Literal("replication"),
  move: moveState,
  transferred: bytes,
})
const revokedVolume = Schema.Struct({
  kind: Schema.Literal("revoked"),
  operationId: digest,
  generation,
  catalogVersion: digest,
})
export const VolumeControlReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("supported"),
    protocol: Schema.Literal(VOLUME_CONTROL_PROTOCOL),
  }),
  revokedVolume,
  volumeDescription,
  replicaResult,
  SpaceResourceFailureSchema,
])
export const VolumeMoveReplySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("admitted") }),
  replicaResult,
  SpaceResourceFailureSchema,
])
export const VolumeResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("pending"),
    entries: Schema.Array(pendingEntry).check(Schema.isMaxLength(32)),
    nextCursor: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(150)),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("discarded"), ...candidate }),
  removedFile,
  revokedVolume,
  Schema.Struct({
    ...volumeDescription.fields,
    acceptsMoves: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ kind: Schema.Literal("absent") }),
  stagedFile,
  publishedFile,
  replicaResult,
  verifiedPart,
  FolderFilePageSchema,
  ResolvedFolderFileSchema,
  VolumePieceReplySchema,
  SpaceResourceFailureSchema,
]).annotate({ identifier: "VolumeResult" })
export type VolumeResult = typeof VolumeResultSchema.Type

export const VolumeBoundRequestSchema = Schema.Struct({
  kind: Schema.Literal("bound"),
  version: Schema.Literal(VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION),
  binding: ResourceBindingStampSchema,
  alias: TaskFolderNameSchema,
  generation,
  transfer: FolderTransferRequestSchema,
  index: Schema.NullOr(index),
})
export type VolumeBoundRequest = typeof VolumeBoundRequestSchema.Type
export const VolumeProviderRequestSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("support"),
    version: Schema.Literal(VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION),
  }),
  VolumeBoundRequestSchema,
  Schema.Struct({
    kind: Schema.Literal("switch"),
    version: Schema.Literal(VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION),
    folderId: SpaceFolderIdSchema,
    generation,
    operationId: digest,
  }),
])
export type VolumeProviderRequest = typeof VolumeProviderRequestSchema.Type
export const VolumeProviderReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("supported"),
    protocol: Schema.Literal(FOLDER_KIND_PROVIDER_PROTOCOL_ID),
    version: Schema.Literal(VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION),
    family: VolumeFolderFamilySchema,
    providerId: Schema.Literal(VOLUME_PROVIDER),
  }),
  Schema.Struct({
    kind: Schema.Literal("switching"),
    generation,
    operationId: digest,
    authorityVersion: digest,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    error: SpaceResourceFailureSchema,
  }),
  VolumePieceReplySchema,
])
export type VolumeProviderReply = typeof VolumeProviderReplySchema.Type

export const TaskVolumePieceRequestSchema = Schema.Union([
  Schema.Struct({ protocol, kind: Schema.Literal("support") }),
  Schema.Struct({
    protocol,
    kind: Schema.Literal("read"),
    approvalId: digest,
    rulesRevision: TaskFileMutationSchema.fields.rulesRevision,
    receipt: TaskFileMutationSchema.fields.receipt,
    request: VolumeBoundRequestSchema,
  }).check(
    Schema.makeFilter(({ request }) =>
      request.transfer.scope.kind === "task" &&
      "file" in request.transfer.object &&
      request.transfer.object.file.revision.mode === "volume"
        ? undefined
        : "Select a committed Volume revision within a Task.",
    ),
  ),
])
export type TaskVolumePieceRequest = typeof TaskVolumePieceRequestSchema.Type
export const TaskVolumePieceReplySchema = Schema.Union([
  Schema.Struct({ protocol, kind: Schema.Literal("supported") }),
  Schema.Struct({
    protocol,
    kind: Schema.Literal("read"),
    approvalId: digest,
    part: VolumePieceReplySchema,
  }),
  SpaceResourceFailureSchema,
])
export type TaskVolumePieceReply = typeof TaskVolumePieceReplySchema.Type
