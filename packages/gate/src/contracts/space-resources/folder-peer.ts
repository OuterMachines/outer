import { Schema } from "effect"
import {
  DeclaredCommandJobRequestSchema,
  DeclaredJobRequestSchema,
  FolderCommitStatusSchema,
  FolderFileTargetSchema,
  FolderStageHandoffSchema,
  FolderTransferRequestSchema,
  JobReceiptLookupSchema,
  SpaceResourceFailureSchema,
  StagedFolderFileSchema,
} from "@outer/gate/contracts/space-resources"
import { JobWorkerEvidenceSchema } from "@outer/gate/contracts/space-resources/job-peer"
import {
  VolumeManifestSchema,
  VolumeProofSchema,
} from "@outer/gate/contracts/volume"

const version = Schema.Literal("outer.folder-stage.v1")
const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const output = {
  lookup: JobReceiptLookupSchema,
  source: StagedFolderFileSchema,
}
const transfer = {
  transfer: FolderTransferRequestSchema,
  index: Schema.NullOr(index),
}
export const JobFolderPeerRequestSchema = Schema.Struct({
  schemaVersion: version,
  request: DeclaredJobRequestSchema,
  evidence: JobWorkerEvidenceSchema,
  key: FolderFileTargetSchema.fields.path,
  action: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("input"), ...transfer }),
    Schema.Struct({
      kind: Schema.Literal("piece"),
      lookup: JobReceiptLookupSchema,
      ...transfer,
    }),
    Schema.Struct({
      kind: Schema.Literals([
        "receive",
        "status",
        "commit",
        "abandon",
        "release",
        "discard",
      ]),
      ...output,
    }),
    Schema.Struct({
      kind: Schema.Literal("merge"),
      lookup: JobReceiptLookupSchema,
    }),
  ]),
})
export type JobFolderPeerRequest = typeof JobFolderPeerRequestSchema.Type
export const CommandFolderPeerRequestSchema = Schema.Struct({
  ...JobFolderPeerRequestSchema.fields,
  request: DeclaredCommandJobRequestSchema,
})
export const JobFolderPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("manifest"),
    manifest: VolumeManifestSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("piece"),
    index,
    dataBase64: Schema.String.check(Schema.isMaxLength(349528)),
    proof: Schema.optionalKey(VolumeProofSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("handoff"),
    handoff: FolderStageHandoffSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("status"),
    status: FolderCommitStatusSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("merged"),
    versionId: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("released") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    error: SpaceResourceFailureSchema,
  }),
])
export type JobFolderPeerReply = typeof JobFolderPeerReplySchema.Type
