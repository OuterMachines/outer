import { SpaceRefSchema } from "@outer/gate/contracts/space-refs"
import { RootIdWireSchema } from "@outer/gate/contracts/task-refs"
import {
  TaskAuthorityIdSchema,
  TaskAuthorityTimestampSchema,
  RootGoalRefSchema,
  TaskGoalRefSchema,
  RootRevisionNumberSchema,
} from "@outer/gate/contracts/root-goal"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"

export const TASK_SNAPSHOT_ROOT_SCHEMA_VERSION =
  "task-snapshot-root.v1" as const
export const TASK_VIEWER_STATE_SCHEMA_VERSION = "task-viewer-state.v1" as const

export const TaskControlHeadsSchema = Schema.Struct({
  result: Schema.NullOr(TaskAuthorityIdSchema),
  retention: Schema.NullOr(TaskAuthorityIdSchema),
})

export const TaskClosureSchema = Schema.Struct({
  outcome: Schema.Literals(["settled", "failed", "canceled"]),
  commandId: TaskAuthorityIdSchema,
  reason: TaskAuthorityIdSchema,
  closedAt: TaskAuthorityTimestampSchema,
}).annotate({ identifier: "TaskClosure" })
export type TaskClosure = Schema.Schema.Type<typeof TaskClosureSchema>

const TaskBirthFields = {
  schemaVersion: Schema.Literal(TASK_SNAPSHOT_ROOT_SCHEMA_VERSION),
  rootId: RootIdWireSchema,
  createdAt: TaskAuthorityTimestampSchema,
  originEvidenceRef: TaskEvidenceRefSchema,
  admissionDecisionId: TaskAuthorityIdSchema,
  spaceRef: SpaceRefSchema,
}

export const TaskSnapshotRootSchema = Schema.Union([
  Schema.Struct({
    ...TaskBirthFields,
    kind: Schema.Literal("ordinary"),
    title: Schema.NullOr(TaskAuthorityIdSchema),
    titleRevision: RootRevisionNumberSchema,
    goalHead: RootGoalRefSchema,
    graphHeadRevisionId: Schema.NullOr(TaskAuthorityIdSchema),
    controlHeads: TaskControlHeadsSchema,
    closed: Schema.NullOr(TaskClosureSchema),
  }).check(
    Schema.makeFilter((value) =>
      value.goalHead.rootId === value.rootId
        ? undefined
        : "A root Task Goal head belongs to its root Task.",
    ),
  ),
]).annotate({ identifier: "TaskSnapshotRoot" })
export type TaskSnapshotRoot = Schema.Schema.Type<typeof TaskSnapshotRootSchema>

export const AdmissionDestinationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("new_root"),
    spaceRef: SpaceRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("existing_root"),
    rootId: RootIdWireSchema,
  }),
])

export const TaskViewerStateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_VIEWER_STATE_SCHEMA_VERSION),
  rootId: RootIdWireSchema,
  viewerPrincipalId: TaskAuthorityIdSchema,
  revision: RootRevisionNumberSchema,
  unread: Schema.Boolean,
  viewedThroughEvidenceRef: Schema.NullOr(TaskEvidenceRefSchema),
  selectedTaskGoalRef: Schema.NullOr(TaskGoalRefSchema),
  inboxSettled: Schema.Boolean,
  pinned: Schema.Boolean,
  snoozedUntil: Schema.NullOr(TaskAuthorityTimestampSchema),
  archived: Schema.Boolean,
  hidden: Schema.Boolean,
  updatedAt: TaskAuthorityTimestampSchema,
})
  .check(
    Schema.makeFilter((state) =>
      state.selectedTaskGoalRef !== null &&
      state.selectedTaskGoalRef.rootId !== state.rootId
        ? "A viewer selection must belong to its root Task."
        : undefined,
    ),
  )
  .annotate({ identifier: "TaskViewerState" })
export type TaskViewerState = Schema.Schema.Type<typeof TaskViewerStateSchema>

export const RootAuthorityContextSchema = Schema.Struct({
  rootId: RootIdWireSchema,
  folderScopeRevisionId: TaskAuthorityIdSchema,
})
