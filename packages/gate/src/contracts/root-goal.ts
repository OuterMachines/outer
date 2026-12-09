import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { RootIdWireSchema } from "@outer/gate/contracts/task-refs"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"

export const TASK_GOAL_SCHEMA_VERSION = "task-goal.v2" as const

export const TaskAuthorityIdSchema = Schema.Trim.check(Schema.isMinLength(1))
export const TaskAuthorityTimestampSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
      ? undefined
      : "Expected a canonical UTC timestamp.",
  ),
)
export const RootRevisionNumberSchema = Schema.Int.check(
  Schema.isGreaterThan(0),
)

export const RootGoalRefSchema = Schema.Struct({
  rootId: RootIdWireSchema,
  revisionId: TaskAuthorityIdSchema,
}).annotate({ identifier: "RootGoalRef" })
export type RootGoalRef = Schema.Schema.Type<typeof RootGoalRefSchema>

export const TaskGoalRefSchema = Schema.Struct({
  rootId: RootIdWireSchema,
  taskId: TaskAuthorityIdSchema,
  revisionId: TaskAuthorityIdSchema,
}).annotate({ identifier: "TaskGoalRef" })
export type TaskGoalRef = Schema.Schema.Type<typeof TaskGoalRefSchema>

export const GoalContentSchema = Schema.Struct({
  statement: TaskAuthorityIdSchema,
  details: Schema.NullOr(TaskAuthorityIdSchema),
}).annotate({ identifier: "GoalContent" })
export type GoalContent = Schema.Schema.Type<typeof GoalContentSchema>

export function goalContentText(goal: GoalContent) {
  return goal.details === null
    ? goal.statement
    : `${goal.statement}\n\n${goal.details}`
}

export const TaskMutationProvenanceSchema = Schema.Struct({
  commandId: TaskAuthorityIdSchema,
  idempotencyKey: TaskAuthorityIdSchema,
  author: OwnerPrincipalRefSchema,
  authorityEvidenceRef: TaskEvidenceRefSchema,
  sourceEvidenceRefs: Schema.Array(TaskEvidenceRefSchema).check(
    Schema.isMinLength(1),
  ),
  admissionDecisionId: TaskAuthorityIdSchema,
  reason: TaskAuthorityIdSchema,
  recordedAt: TaskAuthorityTimestampSchema,
}).annotate({ identifier: "TaskMutationProvenance" })
export type TaskMutationProvenance = Schema.Schema.Type<
  typeof TaskMutationProvenanceSchema
>

export const TaskGoalRevisionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_GOAL_SCHEMA_VERSION),
  ref: TaskGoalRefSchema,
  revision: RootRevisionNumberSchema,
  parentRevisionId: Schema.NullOr(TaskAuthorityIdSchema),
  rootGoalRef: Schema.NullOr(RootGoalRefSchema),
  goal: GoalContentSchema,
  provenance: TaskMutationProvenanceSchema,
  contentAddress: GatewayContentAddressSchema,
})
  .check(
    Schema.makeFilter((value) => {
      if ((value.revision === 1) !== (value.parentRevisionId === null)) {
        return "Only the initial Task Goal revision has no parent."
      }
      if (value.ref.revisionId === value.parentRevisionId) {
        return "A Task Goal revision cannot replace itself."
      }
      return value.rootGoalRef !== null &&
        value.rootGoalRef.rootId !== value.ref.rootId
        ? "A Task Goal must bind an exact Goal revision of its owning root Task."
        : undefined
    }),
  )
  .annotate({ identifier: "TaskGoalRevision" })
export type TaskGoalRevision = Schema.Schema.Type<typeof TaskGoalRevisionSchema>

export const decodeTaskGoalRevision = Schema.decodeUnknownEffect(
  TaskGoalRevisionSchema,
  {
    onExcessProperty: "error",
  },
)
