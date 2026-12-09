import { SettlementFailureClassSchema } from "@outer/settlement"
import {
  AddressRefSchema as RecordAddressRef,
  EvidenceRefSchema as RecordEvidenceRef,
  TaskRefSchema as RecordTaskRef,
} from "@outer/gate/contracts/record-refs"
import { Schema } from "effect"

export const TaskAddressRefSchema = RecordAddressRef.annotate({
  identifier: "TaskAddressRef",
})
export type TaskAddressRef = Schema.Schema.Type<typeof TaskAddressRefSchema>

export const TaskRefSchema = RecordTaskRef
export type TaskRef = Schema.Schema.Type<typeof TaskRefSchema>

export const decodeTaskRef = Schema.decodeUnknownSync(TaskRefSchema)

export function taskRefsEqual(left: TaskRef, right: TaskRef): boolean {
  return left.taskId === right.taskId
}

export const TaskEvidenceRefSchema = RecordEvidenceRef.annotate({
  identifier: "TaskEvidenceRef",
})
export type TaskEvidenceRef = Schema.Schema.Type<typeof TaskEvidenceRefSchema>

export const TaskOutputIdSchema = Schema.Trim.check(Schema.isMinLength(1)).pipe(
  Schema.brand("TaskOutputId"),
)
export type TaskOutputId = Schema.Schema.Type<typeof TaskOutputIdSchema>
export const TaskOutputIdWireSchema = Schema.toEncoded(TaskOutputIdSchema)

const TaskNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
export const RootIdWireSchema = TaskNonEmptyStringSchema
const TaskIsoTimestampSchema = TaskNonEmptyStringSchema
const TaskNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
export const TaskIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskId"),
)
export type TaskId = Schema.Schema.Type<typeof TaskIdSchema>

export const AttemptIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("AttemptId"),
)
export type AttemptId = Schema.Schema.Type<typeof AttemptIdSchema>

const TaskIdWireSchema = Schema.toEncoded(TaskIdSchema)
const AttemptIdWireSchema = Schema.toEncoded(AttemptIdSchema)

export const AttemptTaskSchema = Schema.Struct({
  attemptId: AttemptIdWireSchema,
  taskId: TaskIdWireSchema,
}).annotate({
  identifier: "AttemptTask",
  description: "The Task an Attempt belongs to.",
})
export type AttemptTask = Schema.Schema.Type<typeof AttemptTaskSchema>

export const TaskAttemptStatusSchema = Schema.Literals([
  "planned",
  "queued",
  "running",
  "waiting",
  "blocked",
  "completed",
  "failed",
  "canceled",
])
export type TaskAttemptStatus = Schema.Schema.Type<
  typeof TaskAttemptStatusSchema
>

export const TaskPriorAttemptRefSchema = Schema.Struct({
  rootRef: TaskRefSchema,
  taskId: TaskIdWireSchema,
  attemptId: AttemptIdWireSchema,
  status: Schema.optional(TaskAttemptStatusSchema),
  startedAt: Schema.optional(TaskIsoTimestampSchema),
  completedAt: Schema.optional(TaskIsoTimestampSchema),
  durationMs: Schema.optional(TaskNonNegativeIntegerSchema),
  summary: Schema.optional(TaskNonEmptyStringSchema),
  failureClass: Schema.optional(SettlementFailureClassSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  retryReason: Schema.optional(TaskNonEmptyStringSchema),
})
export type TaskPriorAttemptRef = Schema.Codec.Encoded<
  typeof TaskPriorAttemptRefSchema
>
