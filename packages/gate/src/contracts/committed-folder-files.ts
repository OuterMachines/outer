import {
  VolumeManifestSchema,
  VolumeProofSchema,
} from "@outer/gate/contracts/volume"
import {
  FolderByteRangeSchema,
  FolderFilePageSchema,
  FolderFileTargetSchema,
  FolderListRequestSchema,
  LibraryResourceDescriptorSchema,
  ResolvedFolderFileSchema,
  SpaceResourceFailureSchema,
} from "@outer/gate/contracts/space-resources"
import { Schema } from "effect"

const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
export const CommittedFolderFilesInputSchema = Schema.Union([
  Schema.Struct({ action: Schema.Literal("describe") }),
  Schema.Struct({
    action: Schema.Literal("manifest"),
    resolved: ResolvedFolderFileSchema,
  }),
  Schema.Struct({
    action: Schema.Literal("piece"),
    resolved: ResolvedFolderFileSchema,
    index,
  }),
  Schema.Struct({
    action: Schema.Literal("list"),
    prefix: FolderListRequestSchema.fields.prefix,
    limit: FolderListRequestSchema.fields.limit,
    cursor: FolderListRequestSchema.fields.cursor,
  }),
  Schema.Struct({
    action: Schema.Literal("resolve"),
    path: FolderFileTargetSchema.fields.path,
  }),
  Schema.Struct({
    action: Schema.Literal("read"),
    resolved: ResolvedFolderFileSchema,
    range: FolderByteRangeSchema,
  }),
]).annotate({ identifier: "CommittedFolderFilesInput" })

export const CommittedFolderFilesResultSchema = Schema.Union([
  LibraryResourceDescriptorSchema,
  FolderFilePageSchema,
  ResolvedFolderFileSchema,
  Schema.Struct({ manifest: VolumeManifestSchema }),
  Schema.Struct({
    index,
    dataBase64: Schema.String.check(Schema.isMaxLength(349528)),
    proof: Schema.optionalKey(VolumeProofSchema),
  }),
  Schema.Struct({ dataBase64: Schema.String }),
  SpaceResourceFailureSchema,
]).annotate({ identifier: "CommittedFolderFilesResult" })
