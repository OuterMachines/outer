import { Schema } from "effect"
import { PhysicalExecutionReceiptSchema } from "@outer/gate/contracts/execution-host"
import {
  ExecutionSurfaceAttemptBindingSchema,
  ExecutionSurfaceResourceQuantitiesSchema,
} from "@outer/gate/contracts/execution-surface-placement"
import { SpaceIdSchema } from "@outer/gate/contracts/folder-space"
import { PlaceIdSchema } from "@outer/gate/contracts/place"
import { TaskFolderNameSchema } from "@outer/gate/contracts/space-folders"
import {
  DeclaredJobReceiptSchema,
  DeclaredJobRequestSchema,
  DeclaredJobRequirementsSchema,
  JobReceiptLookupSchema,
  SpaceResourceFailureSchema,
} from "@outer/gate/contracts/space-resources"

const capability = Schema.Literal("outer.declared-job.v1")
const name = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9._+-]{0,254}$/u),
)
const actions = Schema.Array(
  Schema.Literals(["list", "read", "stage", "merge", "publish"]),
).check(Schema.isMaxLength(5))
export const JobFileAccessSchema = Schema.Struct({
  aliases: Schema.Record(Schema.NonEmptyString, TaskFolderNameSchema),
  taskActions: actions,
  placeActions: actions,
})
export const JobWorkerEvidenceSchema = Schema.Struct({
  ...JobFileAccessSchema.fields,
  receipt: PhysicalExecutionReceiptSchema,
})
export const DeclaredJobWorkRequestSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: capability,
    kind: Schema.Literal("probe"),
    spaceId: SpaceIdSchema,
    placeId: PlaceIdSchema,
    attempt: ExecutionSurfaceAttemptBindingSchema,
    executable: name,
    require: DeclaredJobRequirementsSchema.fields.require,
  }),
  Schema.Struct({
    schemaVersion: capability,
    kind: Schema.Literal("admit"),
    request: DeclaredJobRequestSchema,
    access: JobFileAccessSchema,
  }),
  Schema.Struct({
    schemaVersion: capability,
    kind: Schema.Literals(["lookup", "cancel"]),
    lookup: JobReceiptLookupSchema,
  }),
])
export const DeclaredJobHandoffRequestSchema = Schema.Struct({
  schemaVersion: capability,
  kind: Schema.Literal("assignment"),
  spaceId: SpaceIdSchema,
  currentSeat: ExecutionSurfaceAttemptBindingSchema.fields.taskSeat,
  receiptId: Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u)),
})
export const JOB_STREAM_BYTES = 4096
const stream = Schema.String.check(
  Schema.makeFilter((value) =>
    new TextEncoder().encode(value).length <= JOB_STREAM_BYTES
      ? undefined
      : "The captured command stream is too long.",
  ),
)
export const JobCommandResultSchema = Schema.Struct({
  stdout: stream,
  stderr: stream,
  exitCode: Schema.NullOr(Schema.Int),
  stdoutTruncated: Schema.Boolean,
  stderrTruncated: Schema.Boolean,
})
export type JobCommandResult = typeof JobCommandResultSchema.Type

export const DeclaredJobResultRequestSchema = Schema.Struct({
  schemaVersion: capability,
  kind: Schema.Literal("result"),
  lookup: JobReceiptLookupSchema,
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
})
export const JobResourceMinimumsSchema = Schema.Struct({
  cpuMillis: Schema.optionalKey(
    ExecutionSurfaceResourceQuantitiesSchema.fields.cpuMillis,
  ),
  memoryBytes: Schema.optionalKey(
    ExecutionSurfaceResourceQuantitiesSchema.fields.memoryBytes,
  ),
}).check(
  Schema.makeFilter((v) =>
    v.cpuMillis !== undefined || v.memoryBytes !== undefined
      ? undefined
      : "Specify CPU in millicores, memory in bytes, or both.",
  ),
)
export const DeclaredJobCapacityRequestSchema = Schema.Struct({
  ...DeclaredJobWorkRequestSchema.members[0].fields,
  kind: Schema.Literal("capacity"),
  resources: JobResourceMinimumsSchema,
})

export const DeclaredJobPeerRequestSchema = Schema.Union([
  DeclaredJobCapacityRequestSchema,
  DeclaredJobResultRequestSchema,
  DeclaredJobWorkRequestSchema,
  DeclaredJobHandoffRequestSchema,
])
export type DeclaredJobPeerRequest = Schema.Schema.Type<
  typeof DeclaredJobPeerRequestSchema
>
const refused = Schema.Struct({
  schemaVersion: capability,
  kind: Schema.Literal("refused"),
  error: SpaceResourceFailureSchema,
})
export const TaskJobCancelRequestSchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  spaceId: SpaceIdSchema,
  receiptId: DeclaredJobHandoffRequestSchema.fields.receiptId,
})
export type TaskJobCancelRequest = typeof TaskJobCancelRequestSchema.Type
export const TaskJobCancelReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("acknowledged"),
    receiptId: DeclaredJobHandoffRequestSchema.fields.receiptId,
    pending: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    error: SpaceResourceFailureSchema,
  }),
])
export type TaskJobCancelReply = typeof TaskJobCancelReplySchema.Type

export const DeclaredJobWorkReplySchema = Schema.Union([
  Schema.Struct({
    schemaVersion: capability,
    kind: Schema.Literal("offer"),
    executable: Schema.Literals(["present", "absent", "unknown"]),
    resources: ExecutionSurfaceResourceQuantitiesSchema,
    availableSlots: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    accelerator: Schema.Boolean,
  }),
  Schema.Struct({
    schemaVersion: capability,
    kind: Schema.Literal("receipt"),
    receipt: DeclaredJobReceiptSchema,
    evidence: Schema.optionalKey(JobWorkerEvidenceSchema),
  }),
  refused,
])
export const DeclaredJobHandoffReplySchema = Schema.Union([
  Schema.Struct({
    schemaVersion: capability,
    kind: Schema.Literal("assignment"),
    request: DeclaredJobRequestSchema,
    access: JobFileAccessSchema,
  }),
  refused,
])
export const DeclaredJobResultReplySchema = Schema.Union([
  Schema.Struct({
    schemaVersion: capability,
    kind: Schema.Literal("result"),
    receiptId: DeclaredJobHandoffRequestSchema.fields.receiptId,
    requestDigest: Schema.String.check(
      Schema.isPattern(/^sha256:[0-9a-f]{64}$/u),
    ),
    revision: DeclaredJobResultRequestSchema.fields.revision,
    result: Schema.optionalKey(JobCommandResultSchema),
  }),
  refused,
])
export const DeclaredJobPeerReplySchema = Schema.Union([
  DeclaredJobResultReplySchema,
  DeclaredJobWorkReplySchema,
  DeclaredJobHandoffReplySchema,
])
export type DeclaredJobPeerReply = Schema.Schema.Type<
  typeof DeclaredJobPeerReplySchema
>
