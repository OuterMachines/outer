import { Schema } from "effect"
import { EvidenceRecordSchema } from "@outer/gate/contracts/evidence"
import { TaskToolCallReadSchema } from "@outer/gate/contracts/evidence"
import {
  GatewayTaskCommandResponseSchema,
  GatewayTaskResponseSchema,
} from "@outer/gate/contracts/gateway-api-operation-schemas"
import { gatewayApiComponentBindings } from "@outer/gate/contracts/gateway-api-schema-bindings"
import {
  TaskArtifactListingSchema,
  TaskViewSchema,
  TASK_VIEWS_READ_MOST,
} from "@outer/gate/contracts/task"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import { TaskThreadSchema } from "@outer/gate/contracts/task-transcript"
import { TaskSpaceViewSchema } from "@outer/gate/contracts/space-view"
import {
  RootResponseRecordSchema,
  TaskRewindInputSchema,
  TaskRewindResultSchema,
  TaskTimelineSchema,
  TASK_TREE_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-tree"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const TaskRouteMetadataSchema = Schema.Record(Schema.String, Schema.Unknown)

export const GatewayTaskForkInputSchema = Schema.Struct({
  taskId: NonEmptyTrimmedString,
  outputId: Schema.optional(NonEmptyTrimmedString),
  title: Schema.optional(NonEmptyTrimmedString),
  idempotencyKey: Schema.optional(NonEmptyTrimmedString),
  requestedAt: Schema.optional(NonEmptyTrimmedString),
  metadata: Schema.optional(TaskRouteMetadataSchema),
})

export const GatewayTaskRewindInputSchema = Schema.Struct({
  commandId: TaskRewindInputSchema.fields.commandId,
  idempotencyKey: TaskRewindInputSchema.fields.idempotencyKey,
  expectedGraphHeadRevisionId:
    TaskRewindInputSchema.fields.expectedGraphHeadRevisionId,
  expectedTaskGoalRevisionId:
    TaskRewindInputSchema.fields.expectedTaskGoalRevisionId,
  taskId: TaskRewindInputSchema.fields.taskId,
  revertTurnId: TaskRewindInputSchema.fields.revertTurnId,
  reason: Schema.optional(NonEmptyTrimmedString),
  metadata: Schema.optional(TaskRouteMetadataSchema),
})

export const GatewayTaskForkResponseSchema = Schema.Struct({
  ...GatewayTaskCommandResponseSchema.fields,
  turn: Schema.Struct({
    kind: Schema.String,
    spaceId: Schema.String,
    rootId: Schema.String,
    taskId: Schema.String,
  }),
})

export const GatewayTaskViewsInputSchema = Schema.Struct({
  taskIds: Schema.Array(NonEmptyTrimmedString).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(TASK_VIEWS_READ_MOST),
  ),
  view: Schema.optional(Schema.Literals(["task", "space"])).annotate({
    description:
      "task, the default, answers each Task as task.get does; space answers each with only the parts a Space view reads, its record's parts and its content.",
  }),
}).annotate({
  description: `The ids of the Tasks to read, from 1 through ${TASK_VIEWS_READ_MOST}; a short id is not taken here.`,
})

export const GatewayTaskSpaceViewResponseSchema = Schema.Struct({
  taskId: Schema.String,
  task: TaskSpaceViewSchema,
}).annotate({
  description: "A Task as a Space view reads it, when view is space.",
})

export const TASK_THREADS_READ_MOST = 500

export const GatewayTaskThreadsInputSchema = Schema.Struct({
  taskIds: Schema.Array(NonEmptyTrimmedString).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(TASK_THREADS_READ_MOST),
  ),
}).annotate({
  description: `The ids of the child Tasks whose threads to read, from 1 through ${TASK_THREADS_READ_MOST}.`,
})

export const GatewayTaskThreadsResponseSchema = Schema.Struct({
  threads: Schema.Array(TaskThreadSchema),
}).annotate({
  description:
    "Each named Task's thread that hangs off this thread, as task.transcript lists it; a named Task whose thread does not hang off it is left out.",
})

export const GatewayTaskViewsResponseSchema = Schema.Struct({
  tasks: Schema.Array(
    Schema.Union([
      GatewayTaskResponseSchema,
      GatewayTaskSpaceViewResponseSchema,
    ]),
  ),
  missing: Schema.Array(Schema.String),
}).annotate({
  description:
    "Each named Task the person may read, in the order named, as task.get answers it or, when view is space, with only the parts a Space view reads; and the ids of the named Tasks that do not exist or that the person may not read.",
})

export const GatewayTaskResponsesResponseSchema = Schema.Struct({
  rootId: Schema.String,
  responses: Schema.Array(RootResponseRecordSchema),
})

export const GatewayTaskTreeListResponseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TREE_SCHEMA_VERSION),
  rootId: Schema.String,
  rootRef: TaskRefSchema,
  timeline: TaskTimelineSchema,
  limit: Schema.Number,
  task: Schema.Array(TaskViewSchema),
  omittedTaskIds: Schema.Array(Schema.String),
})

export const GatewayEvidenceRecordResponseSchema = Schema.Struct({
  evidence: EvidenceRecordSchema,
})

export const GatewayEvidenceArtifactListResponseSchema = Schema.Struct({
  artifacts: Schema.Array(TaskArtifactListingSchema),
})

export const GatewayEvidenceArtifactResponseSchema = Schema.Struct({
  artifact: TaskArtifactListingSchema,
})

export const GATEWAY_API_TASKS_COMPONENT_SCHEMAS = gatewayApiComponentBindings({
  GatewayTaskForkInput: GatewayTaskForkInputSchema,
  GatewayTaskForkResponse: GatewayTaskForkResponseSchema,
  GatewayTaskRewindInput: GatewayTaskRewindInputSchema,
  TaskRewindResult: TaskRewindResultSchema,
  GatewayTaskResponsesResponse: GatewayTaskResponsesResponseSchema,
  GatewayTaskViewsInput: GatewayTaskViewsInputSchema,
  GatewayTaskThreadsInput: GatewayTaskThreadsInputSchema,
  GatewayTaskThreadsResponse: GatewayTaskThreadsResponseSchema,
  GatewayTaskViewsResponse: GatewayTaskViewsResponseSchema,
  GatewayTaskTreeListResponse: GatewayTaskTreeListResponseSchema,
  TaskToolCallRead: TaskToolCallReadSchema,
  GatewayEvidenceRecordResponse: GatewayEvidenceRecordResponseSchema,
  GatewayEvidenceArtifactListResponse:
    GatewayEvidenceArtifactListResponseSchema,
  GatewayEvidenceArtifactResponse: GatewayEvidenceArtifactResponseSchema,
})
