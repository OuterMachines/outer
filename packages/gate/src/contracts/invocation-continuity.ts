import {
  type TaskAttemptContinuity,
  TaskAttemptContinuitySchema,
  TaskAttemptInfrastructureContinuitySchema,
} from "@outer/gate/contracts/task"
import { Schema } from "effect"

/**
 * Durable cause for replacing an interrupted execution process with a later
 * logical Invocation. It identifies only Task-owned records and contains no
 * Processor or transport-lease identity.
 */
export const AttemptInfrastructureReentryReasonSchema =
  TaskAttemptInfrastructureContinuitySchema
export type AttemptInfrastructureReentryReason = Schema.Codec.Encoded<
  typeof AttemptInfrastructureReentryReasonSchema
>

export const decodeAttemptInfrastructureReentryReason =
  Schema.decodeUnknownSync(AttemptInfrastructureReentryReasonSchema, {
    onExcessProperty: "error",
  })

export const AttemptContinuitySchema = TaskAttemptContinuitySchema
export type AttemptContinuity = TaskAttemptContinuity

export const decodeAttemptContinuity = Schema.decodeUnknownSync(
  AttemptContinuitySchema,
  { onExcessProperty: "error" },
)
