import { TaskSnapshotSchema } from "@outer/gate/contracts/task-commands"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import {
  TaskRefSchema,
  RootIdWireSchema,
} from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"

import {
  TaskEvidenceRefSchema,
  TaskIdSchema,
  AuthoredSubmissionSchema,
  TaskOutputIdSchema,
  TaskOutputSchema,
  TaskOutputStatusSchema,
  TaskRevisionIdSchema,
  TaskShortIdSchema,
  TaskTurnIdSchema,
  TaskViewSchema,
} from "./task.js"

export const TASK_TREE_SCHEMA_VERSION = "task-tree.v5" as const

export {
  decodeTaskRef,
  type TaskRef,
  TaskRefSchema,
  type TaskId,
  TaskIdSchema,
  RootIdWireSchema,
  taskRefsEqual,
} from "@outer/gate/contracts/task-refs"

const TaskNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const RootMetadataSchema = Schema.Record(Schema.String, Schema.Unknown)
const TaskIsoTimestampSchema = TaskNonEmptyStringSchema
const TaskRewindIdSchema = TaskNonEmptyStringSchema
const TaskIdWireSchema = Schema.toEncoded(TaskIdSchema)
const TreeTaskOutputIdWireSchema = Schema.toEncoded(TaskOutputIdSchema)
const TreeTaskRevisionIdWireSchema = Schema.toEncoded(TaskRevisionIdSchema)
const TreeTaskTurnIdWireSchema = Schema.toEncoded(TaskTurnIdSchema)

export const RootStatusSchema = Schema.Literals([
  "open",
  "running",
  "waiting",
  "blocked",
  "completed",
  "failed",
  "canceled",
])
export type RootStatus = Schema.Schema.Type<typeof RootStatusSchema>

export const RootResponseRecordSchema = Schema.Struct({
  rootId: RootIdWireSchema,
  taskId: TaskIdWireSchema,
  outputId: TreeTaskOutputIdWireSchema,
  revisionId: Schema.optional(TreeTaskRevisionIdWireSchema),
  title: Schema.optional(TaskNonEmptyStringSchema),
  summary: TaskNonEmptyStringSchema,
  recordedAt: TaskIsoTimestampSchema,
  status: TaskOutputStatusSchema,
  isCurrent: Schema.Boolean,
  taskShortId: TaskShortIdSchema,
  taskTitle: Schema.optional(TaskNonEmptyStringSchema),
  output: TaskOutputSchema,
})
export type RootResponseRecord = Schema.Codec.Encoded<
  typeof RootResponseRecordSchema
>

export const TaskDependencyTargetSchema = Schema.Struct({
  rootId: RootIdWireSchema,
})
export type TaskDependencyTarget = Schema.Schema.Type<
  typeof TaskDependencyTargetSchema
>

export const TaskTimelineSchema = Schema.Struct({
  rootId: RootIdWireSchema,
  graph: TaskSnapshotSchema.fields.graph,
  tasks: TaskSnapshotSchema.fields.tasks,
})
export type TaskTimeline = Schema.Codec.Encoded<typeof TaskTimelineSchema>

export const TaskRewindInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TREE_SCHEMA_VERSION),
  commandId: TaskNonEmptyStringSchema,
  idempotencyKey: TaskNonEmptyStringSchema,
  expectedGraphHeadRevisionId: TaskNonEmptyStringSchema,
  expectedTaskGoalRevisionId: TaskNonEmptyStringSchema,
  rootId: RootIdWireSchema,
  taskId: TaskIdWireSchema,
  revertTurnId: TreeTaskTurnIdWireSchema,
  reason: Schema.optional(TaskNonEmptyStringSchema),
  metadata: Schema.optional(RootMetadataSchema),
})
export type TaskRewindInput = Schema.Codec.Encoded<typeof TaskRewindInputSchema>

export const TaskRewindBoundarySchema = Schema.Struct({
  rewindId: TaskRewindIdSchema,
  parentTaskId: TaskIdWireSchema,
  revertTurnId: TreeTaskTurnIdWireSchema,
  cutTurnId: TreeTaskTurnIdWireSchema,
  survivingThroughTurnId: Schema.NullOr(TreeTaskTurnIdWireSchema),
  survivingTurnIds: Schema.Array(TreeTaskTurnIdWireSchema),
  restoredTurnRef: Schema.Struct({
    kind: Schema.Literal("task_turn"),
    taskId: TaskIdWireSchema,
    turnId: TreeTaskTurnIdWireSchema,
  }),
  sourceEvidenceRef: TaskEvidenceRefSchema,
  createdAt: TaskIsoTimestampSchema,
}).check(
  Schema.makeFilter((boundary) => {
    if (
      boundary.restoredTurnRef.taskId !== boundary.parentTaskId ||
      boundary.sourceEvidenceRef.taskId !== boundary.parentTaskId
    )
      return "The restored turn and its Evidence must belong to the parent Task."
    if (
      boundary.cutTurnId !== boundary.revertTurnId ||
      boundary.restoredTurnRef.turnId !== boundary.cutTurnId
    )
      return "The rewind cut must identify the exact restored turn."
    if (
      new Set(boundary.survivingTurnIds).size !==
        boundary.survivingTurnIds.length ||
      boundary.survivingTurnIds.includes(boundary.cutTurnId)
    )
      return "Surviving turns must be unique and exclude the rewind cut."
    if (
      (boundary.survivingTurnIds.at(-1) ?? null) !==
      boundary.survivingThroughTurnId
    )
      return "The surviving frontier must be the final retained turn."
    return undefined
  }),
)
export type TaskRewindBoundary = Schema.Codec.Encoded<
  typeof TaskRewindBoundarySchema
>

export const TaskRewindResultSchema = Schema.Struct({
  status: Schema.Literal("rewound"),
  rootId: RootIdWireSchema,
  rewindId: TaskRewindIdSchema,
  parentTaskId: TaskIdWireSchema,
  taskId: Schema.optional(TaskIdWireSchema),
  taskTree: TaskSnapshotSchema,
  task: Schema.optional(TaskViewSchema),
  timeline: TaskTimelineSchema,
  restoredSubmission: AuthoredSubmissionSchema,
  boundary: TaskRewindBoundarySchema,
}).check(
  Schema.makeFilter((result) => {
    if (
      result.rootId !== result.taskTree.root.rootId ||
      result.rootId !== result.timeline.rootId ||
      result.rewindId !== result.boundary.rewindId ||
      result.parentTaskId !== result.boundary.parentTaskId
    )
      return "The rewind result must bind one root Task, parent Task, and boundary."
    if ((result.taskId === undefined) !== (result.task === undefined))
      return "A replay Task must include its exact projection."
    if (
      result.task &&
      (result.taskId !== result.task.taskId ||
        result.task.rootRef.taskId !== result.rootId ||
        result.task.taskId === result.parentTaskId ||
        !result.taskTree.tasks.some((task) => task.taskId === result.taskId))
    )
      return "The replay Task must be a distinct admitted member of the root Task."
    return undefined
  }),
)
export type TaskRewindResult = Schema.Codec.Encoded<
  typeof TaskRewindResultSchema
>

export const TaskDependencyActionSchema = Schema.Literals(["approve", "amend"])
export type TreeTaskDependencyAction = Schema.Schema.Type<
  typeof TaskDependencyActionSchema
>

export const TaskDependencyActionInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TREE_SCHEMA_VERSION),
  rootId: RootIdWireSchema,
  taskId: TaskIdWireSchema,
  targetTaskId: TaskIdWireSchema,
  action: TaskDependencyActionSchema,
  metadata: Schema.optional(RootMetadataSchema),
})
export type TaskDependencyActionInput = Schema.Codec.Encoded<
  typeof TaskDependencyActionInputSchema
>

export const TaskDependencyActionDependentSchema = Schema.Struct({
  taskId: TaskIdWireSchema,
  reason: TaskNonEmptyStringSchema,
  changedRefs: Schema.Array(TaskEvidenceRefSchema),
})
export type TaskDependencyActionDependent = Schema.Codec.Encoded<
  typeof TaskDependencyActionDependentSchema
>

export const TaskDependencyActionResultSchema = Schema.Struct({
  status: Schema.Literal("applied"),
  rootId: RootIdWireSchema,
  taskId: TaskIdWireSchema,
  targetTaskId: TaskIdWireSchema,
  action: TaskDependencyActionSchema,
  dependents: Schema.Array(TaskDependencyActionDependentSchema),
  taskTree: TaskSnapshotSchema,
  task: Schema.optional(TaskViewSchema),
  timeline: TaskTimelineSchema,
})
export type TaskDependencyActionResult = Schema.Codec.Encoded<
  typeof TaskDependencyActionResultSchema
>

/**
 * A root Task-scoped Task read. The root Task read projects one current Task; a root Task that
 * carries branches, forks, rewinds and child Tasks needs every Task it
 * owns in one Context-scoped read, so cross-Task surfaces name each Task rather
 * than approximating from the current one.
 *
 * The read is bounded rather than unbounded: `limit` states the cap it was
 * served under and `omittedTaskIds` names the ids the cap dropped, so a truncated
 * read is visible instead of silent. Every omitted id is one the root Task read
 * already publishes, and an id is omitted for the cap alone — Task outside the
 * caller's Context is simply absent from `task`, so an absence never
 * distinguishes "outside your Context" from "does not exist".
 */
export const TASK_LIST_DEFAULT_LIMIT = 50
export const TASK_LIST_MAX_LIMIT = 200

const TaskListLimitSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(TASK_LIST_MAX_LIMIT),
)

export const TaskListSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TREE_SCHEMA_VERSION),
  rootId: RootIdWireSchema,
  rootRef: TaskRefSchema,
  timeline: TaskTimelineSchema,
  limit: TaskListLimitSchema,
  task: Schema.Array(TaskViewSchema),
  omittedTaskIds: Schema.Array(TaskIdWireSchema),
}).check(
  Schema.makeFilter((list) => {
    if (list.rootRef.taskId !== list.rootId) {
      return {
        path: ["rootRef", "taskId"],
        issue: "A root Task's Task list must address its own root Task.",
      }
    }
    if (list.timeline.rootId !== list.rootId) {
      return {
        path: ["timeline", "rootId"],
        issue:
          "A root Task's Task list timeline must belong to its own root Task.",
      }
    }
    if (list.task.length > list.limit) {
      return {
        path: ["task"],
        issue:
          "A root Task's Task list must not exceed the limit it was served under.",
      }
    }
    const owned = new Map(
      list.timeline.tasks.map((task) => [task.taskId, task]),
    )
    if (
      owned.size !== list.timeline.tasks.length ||
      list.timeline.tasks.some(
        (task) =>
          task.goal.ref.rootId !== list.rootId ||
          task.goal.ref.taskId !== task.taskId,
      )
    )
      return "root Task's Task timeline must retain each exact owned Task Goal once."
    if (
      list.task.length + list.omittedTaskIds.length !== owned.size ||
      list.omittedTaskIds.some((taskId) => !owned.has(taskId)) ||
      list.task.some((task) => {
        const projection = owned.get(task.taskId)
        return (
          !projection ||
          projection.goal.ref.revisionId !== task.goalRef.revisionId ||
          projection.goal.contentAddress !== task.goal.contentAddress
        )
      })
    )
      return "Returned and omitted Tasks must partition the exact root Task timeline and retain its Task Goal heads."
    const seen = new Set<string>()
    const mismatchedIndex = list.task.findIndex((task) => {
      if (task.rootRef.taskId !== list.rootId) return true
      if (seen.has(task.taskId)) return true
      seen.add(task.taskId)
      return false
    })
    if (mismatchedIndex >= 0) {
      return {
        path: ["task", mismatchedIndex, "taskId"],
        issue:
          "A root Task's Task list must carry each owned Task once and never another root Task's Task.",
      }
    }
    const omittedSeen = new Set<string>()
    const conflictIndex = list.omittedTaskIds.findIndex((taskId) => {
      if (seen.has(taskId)) return true
      if (omittedSeen.has(taskId)) return true
      omittedSeen.add(taskId)
      return false
    })
    if (conflictIndex >= 0) {
      return {
        path: ["omittedTaskIds", conflictIndex],
        issue:
          "An omitted Task id must be reported once and never alongside its returned Task.",
      }
    }
    return undefined
  }),
)
export type TreeTaskList = Schema.Codec.Encoded<typeof TaskListSchema>

function decodeVersionedRootSchema<
  S extends Schema.Decoder<GatewayUnknownValue>,
>(schemaName: string, schema: S) {
  return decodeUnknownSyncWithVersionGuard({
    schema,
    schemaName,
    supportedVersion: TASK_TREE_SCHEMA_VERSION,
  })
}
export const decodeTaskTimeline = Schema.decodeUnknownSync(TaskTimelineSchema)
export const decodeTaskRewindInput = decodeVersionedRootSchema(
  "TaskRewindInput",
  TaskRewindInputSchema,
)
export const decodeTaskRewindBoundary = Schema.decodeUnknownSync(
  TaskRewindBoundarySchema,
)
export const decodeTaskRewindResult = Schema.decodeUnknownSync(
  TaskRewindResultSchema,
)
export const decodeTaskDependencyActionInput = decodeVersionedRootSchema(
  "TaskDependencyActionInput",
  TaskDependencyActionInputSchema,
)
export const decodeTaskDependencyActionResult = Schema.decodeUnknownSync(
  TaskDependencyActionResultSchema,
)
export const decodeTaskList = decodeVersionedRootSchema(
  "TreeTaskList",
  TaskListSchema,
)
