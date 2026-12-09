import { Schema } from "effect"

export const TASK_INSPECTION_VERSION = "outer.task-inspection.v1"
export const TASK_INSPECTION_PAGE_LIMIT = 100
export const TASK_INSPECTION_MAX_PAGE = 500
export const TASK_INSPECTION_MAX_BYTES = 1_048_576
export const TASK_INSPECTION_ROUTE =
  /^\/gateway\/v1\/internal\/tasks\/([^/]+)\/inspection(?:\/(history|watch)|\/entries\/([^/]+)|\/artifacts\/([^/]+))?$/u

export function isTaskInspectionPath(pathname: string) {
  return TASK_INSPECTION_ROUTE.test(pathname)
}

export const TASK_INSPECTION_CREDENTIAL_PREFIX = "outer-inspection:"

export function taskInspectionOperation(pathname: string) {
  const match = TASK_INSPECTION_ROUTE.exec(pathname)
  if (!match) return undefined
  if (match[4] !== undefined) return "task.inspection.artifact"
  if (match[3] !== undefined) return "task.inspection.entry"
  if (match[2] === "history") return "task.inspection.history"
  if (match[2] === "watch") return "task.inspection.watch"
  return "task.inspection.get"
}

const Text = Schema.NonEmptyString
const NullableText = Schema.NullOr(Text)
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const InspectionUnavailableSchema = Schema.Struct({
  status: Schema.Literal("unavailable"),
  reason: Schema.Literals([
    "not_observed",
    "not_retained",
    "remote_unavailable",
    "withheld",
    "read_failed",
  ]),
})

export const InspectionAttemptSchema = Schema.Struct({
  attemptId: Text,
  number: Count,
  executorId: NullableText,
  modelId: NullableText,
  placeId: NullableText,
  computerId: Text,
  startedAt: Text,
  endedAt: NullableText,
  outcome: NullableText,
})

export const InspectionModelCallSchema = Schema.Struct({
  callId: Text,
  semanticRequestId: Text,
  providerId: Text,
  routeId: Text,
  settled: Schema.Boolean,
  reservationActive: Schema.Boolean,
  issuedProviderAttempts: Count,
  usedProviderAttempts: Count,
  completedProviderAttempts: Count,
  deadlineAt: NullableText,
  usageLimitResetsAt: NullableText,
})
export type InspectionModelCall = typeof InspectionModelCallSchema.Type

export const InspectionModelCallsSchema = Schema.Struct({
  status: Schema.Literal("available"),
  calls: Schema.Array(InspectionModelCallSchema),
  truncated: Schema.Boolean,
})

export const InspectionJournalItemSchema = Schema.Struct({
  entryId: Text,
  kind: Text,
  group: Text,
  streamId: Text,
  authoredAt: Text,
  attemptId: NullableText,
  dueAt: Schema.optionalKey(Text),
  heldVersion: Schema.optionalKey(Text),
})
export type InspectionJournalItem = typeof InspectionJournalItemSchema.Type

export const TaskInspectionHistorySchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_INSPECTION_VERSION),
  taskId: Text,
  observedAt: Text,
  items: Schema.Array(InspectionJournalItemSchema),
  nextCursor: NullableText,
  consistency: Schema.Literal("feed_order_pages"),
  complete: Schema.Literal(false),
})
export type TaskInspectionHistory = typeof TaskInspectionHistorySchema.Type

export const TaskInspectionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_INSPECTION_VERSION),
  observedAt: Text,
  recordingExclusions: Schema.optional(Schema.Array(Text)),
  task: Schema.Struct({
    taskId: Text,
    rootTaskId: Text,
    spaceId: Text,
    lifecycle: Text,
    outcome: NullableText,
    updatedAt: Text,
  }),
  attempt: Schema.NullOr(InspectionAttemptSchema),
  holder: Schema.optional(
    Schema.Union([
      InspectionUnavailableSchema,
      Schema.Struct({
        status: Schema.Literal("available"),
        computer: NullableText,
      }),
    ]),
  ).annotate({
    description:
      "The computer holding the Task at its lead, or null when the Task is at rest and held by nobody.",
  }),
  setAside: Schema.optional(Count).annotate({
    description:
      "How many records written for this Task its lead set aside because the claim they were written under was no longer current: work a computer did on the Task after another computer took it over. They are kept and take no effect.",
  }),
  setAsideRecords: Schema.optional(
    Schema.Array(
      Schema.Struct({
        kind: Text,
        computer: Text,
        writtenAt: Text,
        reason: Text,
      }),
    ),
  ).annotate({
    description:
      "The newest records of this Task its lead set aside, at most 20: what each was, the computer that wrote it, when, and the lead's reason. They are kept and take no effect.",
  }),
  placement: Schema.Union([
    InspectionUnavailableSchema,
    Schema.Struct({
      status: Schema.Literal("available"),
      waiting: Schema.NullOr(Schema.Struct({ reason: Text, acceptedAt: Text })),
    }),
  ]),
  dependencies: Schema.Struct({
    taskIds: Schema.Array(Text),
    truncated: Schema.Boolean,
  }),
  modelCalls: Schema.Union([
    InspectionUnavailableSchema,
    InspectionModelCallsSchema,
  ]),
  place: Schema.Struct({
    folder: Text,
    instances: Schema.Array(
      Schema.Struct({
        instanceId: Text,
        harness: Text,
        lastUsedAt: Text,
        processes: Schema.Array(
          Schema.Union([
            Schema.Struct({ processId: Schema.Int, birth: Text }),
            Schema.Struct({ guestProcessId: Schema.Int }),
          ]),
        ),
      }),
    ),
    truncated: Schema.Boolean,
    liveness: InspectionUnavailableSchema,
  }),
  coverage: Schema.Struct({
    consistency: Schema.Literal("independent_reads"),
    operationTimings: InspectionUnavailableSchema,
    exactModelRequest: InspectionUnavailableSchema,
    toolLiveness: InspectionUnavailableSchema,
    history: Schema.Literal("on_demand"),
  }),
})
export type TaskInspection = typeof TaskInspectionSchema.Type

export const TaskInspectionEntrySchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_INSPECTION_VERSION),
  taskId: Text,
  entry: InspectionJournalItemSchema,
  content: Schema.Array(
    Schema.Struct({
      digest: Text,
      value: Schema.NullOr(Schema.Json),
      available: Schema.Boolean,
    }),
  ),
  value: Schema.Json,
  valueRef: NullableText,
  valueAvailable: Schema.Boolean,
  redacted: Schema.Literal(true),
  truncated: Schema.Boolean,
})
export type TaskInspectionEntry = typeof TaskInspectionEntrySchema.Type

export const TaskInspectionFrameSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: TaskInspectionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("changed"),
    taskId: Text,
    observedAt: Text,
  }),
  Schema.Struct({
    kind: Schema.Literal("gap"),
    reason: Text,
    observedAt: Text,
  }),
  Schema.Struct({
    kind: Schema.Literal("coverage"),
    observedAt: Text,
    delivery: Schema.Literals([
      "existing_events_may_coalesce_or_drop",
      "explicit_client_polling",
    ]),
    liveFields: Schema.Literal("refresh_on_task_change_or_request"),
  }),
])
export type TaskInspectionFrame = typeof TaskInspectionFrameSchema.Type

export const TaskInspectionArtifactSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_INSPECTION_VERSION),
  observedAt: Text,
  taskId: Text,
  attemptId: Text,
  contentAddress: Text,
  byteLength: Count,
  mediaType: Text,
  content: Schema.Union([
    Schema.Struct({ status: Schema.Literal("available"), sha256: Text }),
    InspectionUnavailableSchema,
  ]),
})
export type TaskInspectionArtifact = typeof TaskInspectionArtifactSchema.Type
