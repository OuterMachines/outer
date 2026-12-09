import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { Schema } from "effect"

export const TASK_BRANCH_PEER_PATH = "/gateway/v1/computers/task-branch"

export const TASK_BRANCH_SCHEMA_VERSION = "task-branch.v1" as const

const TaskBranchLineFields = {
  key: Schema.Literals(["branch", "bookmark"]),
  name: Schema.NonEmptyString,
} as const

export const TaskBranchPeerActionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("line"),
    taskId: Schema.NonEmptyString,
    folderId: SpaceFolderIdSchema,
    ...TaskBranchLineFields,
  }),
  Schema.Struct({
    kind: Schema.Literal("tip"),
    taskId: Schema.NonEmptyString,
    folderId: SpaceFolderIdSchema,
    askingTaskId: Schema.NonEmptyString,
    startedAt: Schema.NullOr(Schema.NonEmptyString),
    version: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  }),
  Schema.Struct({
    kind: Schema.Literal("arrive"),
    taskId: Schema.NonEmptyString,
    folderId: SpaceFolderIdSchema,
    childTaskId: Schema.NonEmptyString,
    startedAt: Schema.NonEmptyString,
    originalVersionId: Schema.NonEmptyString,
    proposalVersionId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("delete_line"),
    taskId: Schema.NonEmptyString,
    folderId: SpaceFolderIdSchema,
    confirmed: Schema.NullOr(Schema.NonEmptyString),
    ...TaskBranchLineFields,
  }),
])
export type TaskBranchPeerAction = typeof TaskBranchPeerActionSchema.Type

export const TaskBranchPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_BRANCH_SCHEMA_VERSION),
  action: TaskBranchPeerActionSchema.annotate(KEPT_EXACT_CONTRACT_BODY),
}).annotate({
  identifier: "TaskBranchPeerRequest",
  description:
    "What a Task on another computer needs from the computer that keeps a Folder, to read or delete a named line of it, or from the computer that keeps another Task's branch, to start from that branch or to merge into it.",
})

export const TaskBranchPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("version"),
    versionId: Schema.NonEmptyString,
    ownLine: Schema.Boolean,
    readAt: Schema.NonEmptyString,
    startedFrom: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("arrived"),
    versionId: Schema.NonEmptyString,
    changed: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("conflict"),
    paths: Schema.Array(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("moved_on"),
    why: Schema.Literals(["merged", "closed"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("deleted"),
    revision: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("unmerged"),
    revision: Schema.NonEmptyString,
    into: Schema.NonEmptyString,
    commitCount: Schema.Int,
    commits: Schema.Array(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals(["waits", "missing", "unsupported"]),
    message: Schema.NonEmptyString,
  }),
]).annotate({ identifier: "TaskBranchPeerReply" })
export type TaskBranchPeerReply = typeof TaskBranchPeerReplySchema.Type
