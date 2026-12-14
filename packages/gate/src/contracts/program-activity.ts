import { Schema } from "effect"

export const PROGRAM_ACTIVITY_OPERATION_LIMIT = 256

const label = Schema.NonEmptyString.check(Schema.isMaxLength(512))
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const operation = Schema.Struct({
  id: label,
  name: label,
  status: Schema.Literals([
    "queued",
    "running",
    "cancelling",
    "completed",
    "cancelled",
    "failed",
    "needs_review",
    "cancel_pending",
  ]),
  placeId: Schema.optionalKey(label),
  computerId: Schema.optionalKey(label),
  receiptId: Schema.optionalKey(label),
  revision: Schema.optionalKey(count),
})

export const ProgramActivitySchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.program-activity.v1"),
  executionId: label,
  status: Schema.Literals([
    "running",
    "paused",
    "completed",
    "failed",
    "terminated",
    "expired",
    "lost",
  ]),
  file: Schema.optionalKey(
    Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  ),
  operations: Schema.Array(operation).check(
    Schema.isMaxLength(PROGRAM_ACTIVITY_OPERATION_LIMIT),
  ),
  omitted: count,
}).annotate({ parseOptions: { onExcessProperty: "error" } })
export type ProgramActivity = typeof ProgramActivitySchema.Type
