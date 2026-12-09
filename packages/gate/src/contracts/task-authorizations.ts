import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import { SettlementConsequenceClassSchema } from "@outer/settlement"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import { Data, Effect, Schema } from "effect"

export const TASK_AUTHORIZATIONS_SCHEMA_VERSION =
  "task-authorizations.v1" as const

const Label = Schema.String.check(Schema.isMaxLength(256))
const Ask = Schema.String.check(Schema.isMaxLength(4096))
const Count = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const TaskAuthorizationCursorSchema = Schema.Struct({
  offset: Count,
  revision: Schema.NonEmptyString,
})

export const TaskAuthorizationQuerySchema = Schema.Struct({
  limit: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(100),
  ),
  cursor: Schema.NullOr(TaskAuthorizationCursorSchema),
})

export const TaskAuthorizationResolutionSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Label,
  action: Schema.Literals(["approve", "reject", "answer", "choose", "cancel"]),
  command: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("permission"),
      requestId: Schema.NonEmptyString,
      optionId: Schema.NonEmptyString,
    }),
    Schema.Struct({
      kind: Schema.Literal("elicitation"),
      requestId: Schema.NonEmptyString,
      decision: Schema.Literals(["submit", "decline", "cancel"]),
    }),
    Schema.Struct({
      requestId: Schema.NonEmptyString,
      optionId: Schema.NonEmptyString,
    }),
  ]),
})

export const TaskAuthorizationReferenceSchema = Schema.Union([
  Schema.Struct({ visibility: Schema.Literal("withheld") }),
  Schema.Struct({
    visibility: Schema.Literal("visible"),
    ref: TaskEvidenceRefSchema,
  }),
])

export const TaskAuthorizationSchema = Schema.Struct({
  visibility: Schema.Literal("visible"),
  requestId: Schema.NonEmptyString,
  kind: Schema.Literals(["pending_approval", "pending_question"]),
  rootId: Schema.NonEmptyString,
  taskId: Schema.NonEmptyString,
  attemptId: Schema.NullOr(Schema.NonEmptyString),
  requestingTask: Label,
  ask: Ask,
  askTruncated: Schema.Boolean,
  escalation: Schema.Struct({
    kind: Schema.Literal("host_interaction_request"),
    requestTaskId: Schema.NonEmptyString,
    issuedAt: Schema.NonEmptyString,
    consequenceClass: Schema.NullOr(SettlementConsequenceClassSchema),
  }),
  references: Schema.Array(TaskAuthorizationReferenceSchema).check(
    Schema.isMaxLength(32),
  ),
  referencesTruncated: Schema.Boolean,
  resolutions: Schema.Array(TaskAuthorizationResolutionSchema).check(
    Schema.isMaxLength(32),
  ),
  openRoot: Schema.Struct({ rootId: Schema.NonEmptyString }),
}).check(
  Schema.makeFilter((item) =>
    item.openRoot.rootId !== item.rootId ||
    item.resolutions.some(
      (resolution) => resolution.command.requestId !== item.requestId,
    )
      ? "Authorization actions must retain their exact root Task and interaction."
      : undefined,
  ),
)

export const TaskAuthorizationPageSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_AUTHORIZATIONS_SCHEMA_VERSION),
  rootId: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  pendingCount: Count,
  filingAllowed: Schema.Boolean,
  items: Schema.Array(
    Schema.Union([
      TaskAuthorizationSchema,
      Schema.Struct({ visibility: Schema.Literal("withheld") }),
    ]),
  ).check(Schema.isMaxLength(100)),
  nextCursor: Schema.NullOr(TaskAuthorizationCursorSchema),
})

export type TaskAuthorization = Schema.Schema.Type<
  typeof TaskAuthorizationSchema
>
export type TaskAuthorizationPage = Schema.Schema.Type<
  typeof TaskAuthorizationPageSchema
>
export type TaskAuthorizationQuery = Schema.Schema.Type<
  typeof TaskAuthorizationQuerySchema
>

export class TaskAuthorizationReplyError extends Data.TaggedError(
  "TaskAuthorizationReplyError",
)<{
  readonly message: string
}> {}

export function makeTaskAuthorizationReply(input: {
  readonly authorization: TaskAuthorization
  readonly resolutionId: string
  readonly note?: string
  readonly content?: Schema.Schema.Type<typeof GatewayRecordSchema>
}) {
  return Effect.gen(function* () {
    const item = yield* Schema.decodeUnknownEffect(TaskAuthorizationSchema, {
      onExcessProperty: "error",
    })(input.authorization)
    const resolution = item.resolutions.find(
      (candidate) => candidate.id === input.resolutionId,
    )
    if (!resolution || (resolution.action === "reject" && !input.note?.trim()))
      return yield* Effect.fail(
        new TaskAuthorizationReplyError({
          message:
            "Choose a projected resolution and include a note when rejecting.",
        }),
      )
    if (input.note !== undefined && input.note.length > 4096)
      return yield* Effect.fail(
        new TaskAuthorizationReplyError({
          message: "The rejection note exceeds 4096 characters.",
        }),
      )
    if (input.content !== undefined && resolution.action !== "answer")
      return yield* Effect.fail(
        new TaskAuthorizationReplyError({
          message: "Only a question answer accepts structured content.",
        }),
      )
    const reply: typeof resolution.command & {
      message?: string
      content?: Schema.Schema.Type<typeof GatewayRecordSchema>
    } = {
      ...resolution.command,
    }
    if (input.note !== undefined) reply.message = input.note
    if (input.content !== undefined) reply.content = input.content
    return reply
  })
}
