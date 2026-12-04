import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task"
import { Schema } from "effect"

export const INTERACTION_CORRELATION_EVIDENCE_BINDING_SCHEMA_VERSION =
  "interaction-correlation-evidence-binding.v1" as const

const InteractionCorrelationBindingIdentifier = Schema.Trim.check(
  Schema.isMinLength(1),
)

export const InteractionCorrelationEvidenceBindingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    INTERACTION_CORRELATION_EVIDENCE_BINDING_SCHEMA_VERSION,
  ),
  correlationRef: InteractionCorrelationBindingIdentifier,
  signalId: InteractionCorrelationBindingIdentifier,
  resolvedInteractionEvidenceRef: TaskEvidenceRefSchema,
  correlationMatchEvidenceRef: TaskEvidenceRefSchema,
}).check(
  Schema.makeFilter((binding) =>
    binding.resolvedInteractionEvidenceRef.taskId ===
    binding.correlationMatchEvidenceRef.taskId
      ? undefined
      : "Interaction resolution and correlation-match Evidence must belong to the same Task.",
  ),
  Schema.makeFilter((binding) =>
    binding.resolvedInteractionEvidenceRef.evidenceId !==
    binding.correlationMatchEvidenceRef.evidenceId
      ? undefined
      : "Interaction resolution and correlation-match Evidence must be distinct.",
  ),
)

export type InteractionCorrelationEvidenceBinding = Schema.Schema.Type<
  typeof InteractionCorrelationEvidenceBindingSchema
>

export const TaskCallableInvocationOutputSchema = Schema.Struct({
  summary: Schema.String,
  body: Schema.optional(Schema.String),
  evidenceRefs: Schema.optional(Schema.Array(TaskEvidenceRefSchema)),
  output: Schema.optional(Schema.Unknown),
})

export type TaskCallableInvocationOutput = Schema.Schema.Type<
  typeof TaskCallableInvocationOutputSchema
>
