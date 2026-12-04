import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import {
  AttemptIdSchema,
  TaskEvidenceRefSchema,
  TaskIdSchema,
} from "@outer/gate/contracts/task"
import { Schema } from "effect"

export const TASK_CONTEXT_SCHEMA_VERSION = "task-context.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const IsoTimestampSchema = NonEmptyStringSchema
const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

export const TaskContextLineageIdSchema = NonEmptyStringSchema.pipe(
  Schema.brand("TaskContextLineageId"),
)
export type TaskContextLineageId = Schema.Schema.Type<
  typeof TaskContextLineageIdSchema
>

export const TaskContextCheckpointIdSchema = NonEmptyStringSchema.pipe(
  Schema.brand("TaskContextCheckpointId"),
)
export type TaskContextCheckpointId = Schema.Schema.Type<
  typeof TaskContextCheckpointIdSchema
>

export const AttemptInputCommitIdSchema = NonEmptyStringSchema.pipe(
  Schema.brand("AttemptInputCommitId"),
)
export type AttemptInputCommitId = Schema.Schema.Type<
  typeof AttemptInputCommitIdSchema
>

export const TaskContextTargetSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("root") }),
  Schema.Struct({ kind: Schema.Literal("task"), taskId: TaskIdSchema }),
])
export type TaskContextTarget = Schema.Schema.Type<
  typeof TaskContextTargetSchema
>

export const TaskContextScopeSchema = Schema.Struct({
  rootRef: TaskRefSchema,
  lineageId: TaskContextLineageIdSchema,
  goalRevisionId: NonEmptyStringSchema,
  target: TaskContextTargetSchema,
})
export type TaskContextScope = Schema.Schema.Type<typeof TaskContextScopeSchema>

/**
 * The immutable admitted-source frontier used by warming and dispatch fencing.
 * A frontier is authority-neutral: it identifies exactly what was observed but
 * does not duplicate mutable root Task or Task state.
 */
export const TaskContextEvidenceFrontierSchema = Schema.Struct({
  frontierHash: Sha256Schema,
  sourceRefs: Schema.Array(TaskEvidenceRefSchema),
  observedAt: IsoTimestampSchema,
})
export type TaskContextEvidenceFrontier = Schema.Schema.Type<
  typeof TaskContextEvidenceFrontierSchema
>

export const TaskContextCheckpointRefSchema = Schema.Struct({
  checkpointId: TaskContextCheckpointIdSchema,
  checkpointHash: Sha256Schema,
  taskContextEpoch: PositiveIntegerSchema,
})
export type TaskContextCheckpointRef = Schema.Schema.Type<
  typeof TaskContextCheckpointRefSchema
>

export const ProcessorCompactionTriggerSchema = Schema.Literals([
  "window_pressure",
  "processor_policy",
  "provider_policy",
  "manual",
  "unknown",
])
export type ProcessorCompactionTrigger = Schema.Schema.Type<
  typeof ProcessorCompactionTriggerSchema
>

/**
 * A durable observation of disposable Processor state. The shape deliberately
 * contains no root Task checkpoint id or root Task context epoch.
 */
export const ProcessorCompactionEventSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_CONTEXT_SCHEMA_VERSION),
  eventId: NonEmptyStringSchema,
  rootRef: TaskRefSchema,
  taskId: TaskIdSchema,
  attemptId: AttemptIdSchema,
  processorId: NonEmptyStringSchema,
  providerId: Schema.optional(NonEmptyStringSchema),
  modelId: Schema.optional(NonEmptyStringSchema),
  processorSessionId: Schema.optional(NonEmptyStringSchema),
  previousProcessorSessionEpoch: NonNegativeIntegerSchema,
  nextProcessorSessionEpoch: PositiveIntegerSchema,
  contextWindowTokens: Schema.optional(PositiveIntegerSchema),
  tokensBefore: Schema.optional(NonNegativeIntegerSchema),
  tokensAfter: Schema.optional(NonNegativeIntegerSchema),
  trigger: ProcessorCompactionTriggerSchema,
  summary: NonEmptyStringSchema,
  sourceRefs: Schema.Array(TaskEvidenceRefSchema),
  occurredAt: IsoTimestampSchema,
  durationMs: Schema.optional(NonNegativeIntegerSchema),
}).check(
  Schema.makeFilter((event) =>
    event.nextProcessorSessionEpoch > event.previousProcessorSessionEpoch
      ? undefined
      : {
          path: ["nextProcessorSessionEpoch"],
          issue: "Processor session epochs must increase monotonically.",
        },
  ),
)
export type ProcessorCompactionEvent = Schema.Schema.Type<
  typeof ProcessorCompactionEventSchema
>

export const TaskContextPreviewStateSchema = Schema.Literals([
  "current",
  "warming",
  "checkpoint_required",
  "failed",
  "unavailable",
])
export type TaskContextPreviewState = Schema.Schema.Type<
  typeof TaskContextPreviewStateSchema
>

export const TaskContextPreviewSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_CONTEXT_SCHEMA_VERSION),
  scope: TaskContextScopeSchema,
  frontier: TaskContextEvidenceFrontierSchema,
  state: TaskContextPreviewStateSchema,
  precision: Schema.Literals(["exact", "estimated", "unavailable"]),
  resolvedModel: Schema.NullOr(
    Schema.Struct({
      providerId: NonEmptyStringSchema,
      modelId: NonEmptyStringSchema,
    }),
  ),
  inputTokens: Schema.NullOr(NonNegativeIntegerSchema),
  contextWindowTokens: Schema.NullOr(PositiveIntegerSchema),
  outputReserveTokens: Schema.NullOr(NonNegativeIntegerSchema),
  usagePercent: Schema.NullOr(NonNegativeIntegerSchema),
  checkpointRef: Schema.NullOr(TaskContextCheckpointRefSchema),
  failureReason: Schema.NullOr(NonEmptyStringSchema),
  calculatedAt: IsoTimestampSchema,
}).check(
  Schema.makeFilter((preview) =>
    preview.precision === "unavailable" &&
    (preview.inputTokens !== null || preview.usagePercent !== null)
      ? {
          path: ["inputTokens"],
          issue: "Unavailable context previews cannot claim token usage.",
        }
      : undefined,
  ),
)
export type TaskContextPreview = Schema.Schema.Type<
  typeof TaskContextPreviewSchema
>

export const decodeProcessorCompactionEvent = Schema.decodeUnknownSync(
  ProcessorCompactionEventSchema,
  { onExcessProperty: "error" },
)
export const decodeTaskContextPreview = Schema.decodeUnknownSync(
  TaskContextPreviewSchema,
  { onExcessProperty: "error" },
)
