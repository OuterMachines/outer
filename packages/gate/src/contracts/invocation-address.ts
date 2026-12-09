import type { GatewayUnknownValue } from "@outer/gate/contracts/common"

import {
  ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
  AttemptResourceGrantSchema,
  attemptResourceGrantBindingIssue,
} from "@outer/gate/contracts/invocation-resource-grant"
import {
  assertSupportedSchemaVersion,
  decodeUnknownSyncWithVersionGuard,
} from "@outer/gate/contracts/schema-version"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import {
  ArtifactRefSchema as RecordArtifactRefSchema,
  AttemptRefSchema as RecordAttemptRefSchema,
  EvidenceRefSchema as RecordEvidenceRefSchema,
  TaskRefSchema as RecordTaskRefSchema,
} from "@outer/gate/contracts/record-refs"
import { Schema } from "effect"

export const ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION =
  "invocation-execution.v1" as const

const AttemptAddressNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const AttemptAddressTimestampSchema = AttemptAddressNonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    Number.isNaN(Date.parse(value))
      ? "Expected an ISO-compatible invocation timestamp."
      : undefined,
  ),
)
const AttemptAddressCancellationRefSchema = AttemptAddressNonEmptyStringSchema
const AttemptAddressAuthorityRefSchema = AttemptAddressNonEmptyStringSchema
const AttemptChildTaskAdmissionIdSchema = AttemptAddressNonEmptyStringSchema

export const AttemptAddressRefSchema = RecordAttemptRefSchema
export type AttemptAddressRef = Schema.Schema.Type<
  typeof AttemptAddressRefSchema
>

const AttemptParentRefFields = {
  rootRef: TaskRefSchema,
  taskRef: RecordTaskRefSchema,
  attemptRef: RecordAttemptRefSchema,
} as const

export const AttemptParentRefSchema = Schema.Struct(
  AttemptParentRefFields,
).check(
  Schema.makeFilter((parent) => {
    return parent.attemptRef.taskId !== parent.taskRef.taskId
      ? {
          path: ["attemptRef", "taskId"],
          issue: "Parent Invocation must belong to the parent Task.",
        }
      : undefined
  }),
)
export type AttemptParentRef = Schema.Schema.Type<typeof AttemptParentRefSchema>

export const AttemptChildTaskAdmissionRefSchema = Schema.Struct({
  kind: Schema.Literal("child_task_admission"),
  admissionId: AttemptChildTaskAdmissionIdSchema,
  rootRef: TaskRefSchema,
  parentTaskRef: RecordTaskRefSchema,
  childTaskRef: RecordTaskRefSchema,
  evidenceRefs: Schema.Array(RecordEvidenceRefSchema),
  admittedAt: AttemptAddressTimestampSchema,
})
export type AttemptChildTaskAdmissionRef = Schema.Schema.Type<
  typeof AttemptChildTaskAdmissionRefSchema
>

const AttemptAdmissionEnvelopeFields = {
  schemaVersion: Schema.Literal(ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION),
  rootRef: TaskRefSchema,
  taskRef: RecordTaskRefSchema,
  parentAttemptRef: Schema.optional(AttemptParentRefSchema),
  childTaskAdmissionRef: Schema.optional(AttemptChildTaskAdmissionRefSchema),
  idempotencyKey: AttemptAddressNonEmptyStringSchema,
  deadlineAt: Schema.NullOr(AttemptAddressTimestampSchema),
  cancellationRef: AttemptAddressCancellationRefSchema,
  authorityRefs: Schema.Array(AttemptAddressAuthorityRefSchema),
  inputEvidenceRefs: Schema.Array(RecordEvidenceRefSchema),
  artifactRefs: Schema.Array(RecordArtifactRefSchema),
} as const

function attemptAdmissionEnvelopeIssue(input: {
  readonly rootRef: { readonly taskId: string }
  readonly taskRef: { readonly taskId: string }
  readonly parentAttemptRef?: {
    readonly rootRef: { readonly taskId: string }
    readonly taskRef: { readonly taskId: string }
  }
  readonly childTaskAdmissionRef?: {
    readonly rootRef: { readonly taskId: string }
    readonly parentTaskRef: { readonly taskId: string }
    readonly childTaskRef: { readonly taskId: string }
  }
}) {
  const parent = input.parentAttemptRef
  const admission = input.childTaskAdmissionRef
  if (!parent) {
    return admission
      ? {
          path: ["childTaskAdmissionRef"],
          issue: "Child-Task admission requires an explicit parent Invocation.",
        }
      : undefined
  }
  if (parent.rootRef.taskId !== input.rootRef.taskId) {
    return {
      path: ["parentAttemptRef", "rootRef"],
      issue: "Nested Invocations cannot cross root Task ownership.",
    }
  }

  const crossesTask = parent.taskRef.taskId !== input.taskRef.taskId
  if (!crossesTask) {
    return admission
      ? {
          path: ["childTaskAdmissionRef"],
          issue:
            "Same-Task nested Invocations must not claim a child-Task admission.",
        }
      : undefined
  }
  if (!admission) {
    return {
      path: ["childTaskAdmissionRef"],
      issue:
        "Cross-Task nested Invocations require a prior child-Task admission.",
    }
  }
  if (admission.rootRef.taskId !== input.rootRef.taskId) {
    return {
      path: ["childTaskAdmissionRef", "rootRef"],
      issue:
        "Child-Task admission must belong to the nested Invocation root Task.",
    }
  }
  if (admission.parentTaskRef.taskId !== parent.taskRef.taskId) {
    return {
      path: ["childTaskAdmissionRef", "parentTaskRef"],
      issue: "Child-Task admission does not match the parent Invocation Task.",
    }
  }
  return admission.childTaskRef.taskId !== input.taskRef.taskId
    ? {
        path: ["childTaskAdmissionRef", "childTaskRef"],
        issue:
          "Child-Task admission does not match the nested Invocation Task.",
      }
    : undefined
}

export const AttemptAdmissionEnvelopeSchema = Schema.Struct(
  AttemptAdmissionEnvelopeFields,
).check(Schema.makeFilter(attemptAdmissionEnvelopeIssue))
export type AttemptAdmissionEnvelope = Schema.Schema.Type<
  typeof AttemptAdmissionEnvelopeSchema
>

export const AttemptExecutionEnvelopeSchema = Schema.Struct({
  ...AttemptAdmissionEnvelopeFields,
  attemptRef: RecordAttemptRefSchema,
  attemptGrant: AttemptResourceGrantSchema,
}).check(
  Schema.makeFilter((execution) => {
    const admissionIssue = attemptAdmissionEnvelopeIssue(execution)
    if (admissionIssue) return admissionIssue
    if (execution.attemptRef.taskId !== execution.taskRef.taskId) {
      return {
        path: ["attemptRef", "taskId"],
        issue: "Invocation reference must belong to the addressed Task.",
      }
    }
    if (execution.attemptRef.taskId !== execution.taskRef.taskId) {
      return {
        path: ["attemptRef", "taskId"],
        issue: "Attempt reference must belong to the addressed Task.",
      }
    }
    if (
      execution.deadlineAt !== execution.attemptGrant.deadlineAt ||
      execution.cancellationRef !== execution.attemptGrant.cancellationRef
    ) {
      return {
        path: ["attemptGrant"],
        issue:
          "Invocation deadline and cancellation must come from its host resource grant.",
      }
    }
    const {
      attemptGrant: grant,
      rootRef,
      taskRef,
      attemptRef,
      authorityRefs,
    } = execution
    return attemptResourceGrantBindingIssue({
      grant,
      rootRef,
      taskRef,
      attemptRef,
      authorityRefs,
    })
  }),
)
export type AttemptExecutionEnvelope = Schema.Schema.Type<
  typeof AttemptExecutionEnvelopeSchema
>

export function attemptProjectionIssue(input: {
  readonly attemptId: string
  readonly taskId: string
  readonly execution: AttemptExecutionEnvelope
}) {
  const execution = input.execution
  if (execution.taskRef.taskId !== input.taskId) {
    return {
      path: ["execution", "taskRef", "taskId"],
      issue: "Attempt execution Task must match the Attempt record.",
    }
  }
  return execution.attemptRef.attemptId !== input.attemptId
    ? {
        path: ["execution", "attemptRef", "attemptId"],
        issue:
          "An Attempt has one identity: its execution address is its Attempt id.",
      }
    : undefined
}

export const decodeAttemptAdmissionEnvelope = decodeUnknownSyncWithVersionGuard(
  {
    schemaName: "AttemptAdmissionEnvelope",
    supportedVersion: ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION,
    schema: AttemptAdmissionEnvelopeSchema,
  },
)

const decodeAttemptExecutionEnvelopeSchema = Schema.decodeUnknownSync(
  AttemptExecutionEnvelopeSchema,
)
export const decodeAttemptExecutionEnvelope = (value: GatewayUnknownValue) => {
  assertSupportedSchemaVersion({
    schemaName: "AttemptExecutionEnvelope",
    supportedVersion: ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION,
    value,
  })
  assertSupportedSchemaVersion({
    schemaName: "AttemptExecutionEnvelope.attemptGrant",
    supportedVersion: ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
    value,
    versionPath: ["attemptGrant"],
  })
  return decodeAttemptExecutionEnvelopeSchema(value, {
    onExcessProperty: "error",
  })
}
