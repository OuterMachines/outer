import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { PhysicalExecutionReceiptSchema } from "@outer/gate/contracts/execution-host"
import { TaskFolderNameSchema } from "@outer/gate/contracts/space-folders"
import { Schema } from "effect"
import {
  Digest,
  Id,
  SpaceResourceFailureSchema,
} from "#space-resources/common.js"
import {
  FolderByteCountSchema,
  FolderFileTargetSchema,
  FolderPublishFileSchema,
  FolderReadFileSchema,
  TaskFolderCallScopeSchema,
} from "#space-resources/files.js"

const target = {
  alias: TaskFolderNameSchema,
  path: FolderFileTargetSchema.fields.path,
}
export const ProgramJobFileSchema = Schema.Struct({
  mode: Schema.optionalKey(Schema.Literals(["versioned", "volume"])),
  ...target,
})
export const ProgramJobInputFileSchema = Schema.Struct({
  ...ProgramJobFileSchema.fields,
  revision: Schema.optionalKey(FolderReadFileSchema.fields.revision),
})
export const ProgramJobOutputFileSchema = Schema.Struct({
  ...ProgramJobFileSchema.fields,
  expected: Schema.optionalKey(FolderPublishFileSchema.fields.expected),
})
export const TASK_FILE_INLINE_BYTES = 12 * 1024
export const TaskFileStageSchema = Schema.Struct({
  kind: Schema.Literal("folder_stage"),
  ...target,
  contentBase64: Schema.String.check(
    Schema.isMaxLength((4 * TASK_FILE_INLINE_BYTES) / 3),
    Schema.isPattern(
      /^(?:[a-zA-Z0-9+/]{4})*(?:[a-zA-Z0-9+/]{2}==|[a-zA-Z0-9+/]{3}=)?$/u,
    ),
  ),
  expected: Schema.optionalKey(FolderPublishFileSchema.fields.expected),
})
export const TaskFileFinishSchema = Schema.Struct({
  kind: Schema.Literals(["folder_merge", "folder_publish"]),
  ...target,
  stageId: Digest,
})
export const TaskFileResultSchema = Schema.Struct({
  stageId: Digest,
  ...target,
  mode: Schema.Literals(["versioned", "volume"]),
  bytes: FolderByteCountSchema,
  manifestDigest: Digest,
  status: Schema.Literals(["staged", "merged", "published"]),
  versionId: Schema.optionalKey(Id),
  revision: Schema.optionalKey(FolderReadFileSchema.fields.revision),
})
export type TaskFileResult = typeof TaskFileResultSchema.Type
export const TaskFileMutationSchema = Schema.Struct({
  custodian: ComputerIdSchema,
  scope: TaskFolderCallScopeSchema,
  rulesRevision: Id,
  receipt: PhysicalExecutionReceiptSchema,
  operation: Schema.Union([TaskFileStageSchema, TaskFileFinishSchema]),
})
export type TaskFileMutation = typeof TaskFileMutationSchema.Type

const protocol = Schema.Literal(1)
export const TaskFilePeerRequestSchema = Schema.Union([
  Schema.Struct({ protocol, kind: Schema.Literal("support") }),
  Schema.Struct({
    protocol,
    kind: Schema.Literal("confirm"),
    approvalId: Digest,
  }),
  Schema.Struct({
    protocol,
    kind: Schema.Literal("apply"),
    approvalId: Digest,
    mutation: TaskFileMutationSchema,
  }),
])
export type TaskFilePeerRequest = typeof TaskFilePeerRequestSchema.Type
export const TaskFilePeerReplySchema = Schema.Union([
  Schema.Struct({ protocol, kind: Schema.Literal("supported") }),
  Schema.Struct({
    protocol,
    kind: Schema.Literal("confirmed"),
    approvalId: Digest,
  }),
  Schema.Struct({
    protocol,
    kind: Schema.Literal("applied"),
    approvalId: Digest,
    file: TaskFileResultSchema,
  }),
  SpaceResourceFailureSchema,
])
export type TaskFilePeerReply = typeof TaskFilePeerReplySchema.Type
