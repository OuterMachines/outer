import type { SpaceFolderVersionRef } from "@outer/gate/contracts/space-folders"
import type {
  TaskBranchPeerAction,
  TaskBranchPeerReply,
} from "@outer/gate/contracts/task-branch"
import { Data, type Effect, type Option } from "effect"
import type { BranchHead, TaskPullHead } from "#outer/folders/branches/pulls"
import type { LineDeleted } from "#outer/folders/branches/runtime"
import type { BranchLine, BranchStart } from "#outer/folders/branches/start"
import type { EditCopy } from "#outer/folders/copy-on-edit/copies"
import type { CopyStart } from "#outer/folders/copy-on-edit/first-edit"

export class TaskBranchRefused extends Data.TaggedError("TaskBranchRefused")<{
  readonly code: "waits" | "missing" | "unsupported" | "conflict"
  readonly message: string
  readonly paths?: ReadonlyArray<string>
  readonly cause?: unknown
}> {}

export type AskedStart =
  | ({ readonly kind: "line" } & BranchLine)
  | {
      readonly kind: "task"
      readonly taskId: string
      readonly version?: number | undefined
    }

export type BranchLanded =
  | {
      readonly kind: "arrived"
      readonly taskId: string
      readonly said: string
      readonly versionId: string
      readonly changed: boolean
      readonly told: ReadonlyArray<string>
    }
  | {
      readonly kind: "retargeted"
      readonly start: BranchStart | null
      readonly told: ReadonlyArray<string>
    }

export type TaskBranchesApi = {
  readonly start: (input: {
    readonly taskId: string
    readonly folderId: string
    readonly asked: AskedStart
  }) => Effect.Effect<CopyStart | null, TaskBranchRefused>
  readonly land: (input: {
    readonly taskId: string
    readonly copy: EditCopy
    readonly original: SpaceFolderVersionRef
    readonly proposal: SpaceFolderVersionRef
  }) => Effect.Effect<BranchLanded, TaskBranchRefused>
  readonly headOf: (
    copy: EditCopy,
  ) => Effect.Effect<Option.Option<BranchHead>, TaskBranchRefused>
  readonly pullHeads: (
    taskId: string,
    folderIds?: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, TaskPullHead>, TaskBranchRefused>
  readonly deleteLine: (input: {
    readonly taskId: string
    readonly folderId: string
    readonly line: BranchLine
    readonly confirmed: string | null
  }) => Effect.Effect<LineDeleted, TaskBranchRefused>
  readonly answer: (input: {
    readonly action: TaskBranchPeerAction
    readonly computerId: string
  }) => Effect.Effect<TaskBranchPeerReply>
}
