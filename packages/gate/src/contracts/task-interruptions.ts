import { TaskAuthorizationQuerySchema } from "@outer/gate/contracts/task-authorizations"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"

export const TASK_INTERRUPTIONS_SCHEMA_VERSION =
  "task-interruptions.v1" as const

export const TaskInterruptionQuerySchema = TaskAuthorizationQuerySchema

export const TaskInterruptionSchema = Schema.Struct({
  visibility: Schema.Literal("visible"),
  kind: Schema.Literals(["parked", "uncertain", "ask", "owner_interruption"]),
  rootId: Schema.NonEmptyString,
  taskId: Schema.NonEmptyString,
  attemptId: Schema.NullOr(Schema.NonEmptyString),
  evidenceRef: TaskEvidenceRefSchema,
  recordedAt: Schema.NonEmptyString,
  summary: Schema.String.check(Schema.isMaxLength(4096)),
  summaryTruncated: Schema.Boolean,
  interaction: Schema.NullOr(
    Schema.Struct({
      requestId: Schema.NonEmptyString,
      status: Schema.Literals(["pending", "resolved", "expired"]),
    }),
  ),
  openRoot: Schema.Struct({ rootId: Schema.NonEmptyString }),
}).check(
  Schema.makeFilter((item) =>
    item.taskId !== item.evidenceRef.taskId ||
    item.rootId !== item.openRoot.rootId ||
    (item.kind === "ask") !== (item.interaction !== null)
      ? "An interruption must retain its exact root Task, Task, Evidence, and ask identity."
      : undefined,
  ),
)

export const TaskInterruptionPageSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_INTERRUPTIONS_SCHEMA_VERSION),
  rootId: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  completeHistoryVisible: Schema.Boolean,
  items: Schema.Array(
    Schema.Union([
      TaskInterruptionSchema,
      Schema.Struct({ visibility: Schema.Literal("withheld") }),
    ]),
  ).check(Schema.isMaxLength(100)),
  nextCursor: TaskInterruptionQuerySchema.fields.cursor,
}).check(
  Schema.makeFilter((page) =>
    page.items.some(
      (item) => item.visibility === "visible" && item.rootId !== page.rootId,
    ) ||
    (page.nextCursor !== null && page.nextCursor.revision !== page.revision)
      ? "Interruption rows and cursors must belong to this root Task page."
      : undefined,
  ),
)

export type TaskInterruption = Schema.Schema.Type<typeof TaskInterruptionSchema>
export type TaskInterruptionPage = Schema.Schema.Type<
  typeof TaskInterruptionPageSchema
>
export type TaskInterruptionQuery = Schema.Schema.Type<
  typeof TaskInterruptionQuerySchema
>
