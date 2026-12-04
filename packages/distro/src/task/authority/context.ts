import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task"
import { Schema } from "effect"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

const TaskAuthoritySubjectSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("task"), taskId: NonEmptyStringSchema }),
  Schema.Struct({
    kind: Schema.Literal("attempt"),
    taskId: NonEmptyStringSchema,
    attemptId: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    spaceId: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("callable"),
    callableId: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("provider_code"),
    providerId: NonEmptyStringSchema,
  }),
])

export const TaskAuthorityContextSchema = Schema.Struct({
  taskId: NonEmptyStringSchema,
  attemptId: Schema.optional(NonEmptyStringSchema),
  subjects: Schema.Array(TaskAuthoritySubjectSchema),
  grantRefs: Schema.Array(TaskEvidenceRefSchema),
})

export type TaskAuthorityContext = Schema.Schema.Type<
  typeof TaskAuthorityContextSchema
>
