import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import { TaskPlaceRequestSchema } from "@outer/gate/contracts/place"
import { AuthoredSubmissionSchema } from "@outer/gate/contracts/task"
import { TaskWhenBusySchema } from "@outer/gate/contracts/task-intake"
import { Schema } from "effect"

const TurnNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const TurnIsoTimestampSchema = TurnNonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "A turn's requestedAt is a canonical UTC ISO instant."
  }),
)

export const TurnAddressSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("main") }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    spaceId: TurnNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: TurnNonEmptyStringSchema,
  }),
]).annotate({ identifier: "TurnAddress" })
export type TurnAddress = Schema.Schema.Type<typeof TurnAddressSchema>

export function turnPromptTextIssue(input: {
  readonly submission: Schema.Schema.Type<typeof AuthoredSubmissionSchema>
}) {
  if (input.submission.kind !== "prompt") return undefined
  return input.submission.summary !== undefined ||
    input.submission.parts.some(
      (part) => part.kind === "text" && part.text?.trim(),
    )
    ? undefined
    : "A prompt turn carries authored text; attachments and dictation ride beside it."
}

const TurnFields = {
  idempotencyKey: TurnNonEmptyStringSchema,
  to: TurnAddressSchema,
  submission: AuthoredSubmissionSchema,
  requestedAt: TurnIsoTimestampSchema,
  executionSelection: Schema.optional(ExecutionSelectionTupleSchema),
  call: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "Start a voice call on the Space's default voice model. A call turn names no execution selection; without a voice model the turn is refused as voice_off.",
  }),
  place: Schema.optional(TaskPlaceRequestSchema),
  whenBusy: Schema.optional(TaskWhenBusySchema),
} as const

export const TurnSchema = Schema.Struct(TurnFields)
  .check(Schema.makeFilter(turnPromptTextIssue))
  .annotate({ identifier: "Turn" })
export type Turn = Schema.Codec.Encoded<typeof TurnSchema>

export const TurnOutcomeSchema = Schema.Struct({
  kind: Schema.Literals(["task_created", "task_steered"]),
  spaceId: TurnNonEmptyStringSchema,
  rootId: TurnNonEmptyStringSchema,
  taskId: TurnNonEmptyStringSchema,
}).annotate({ identifier: "TurnOutcome" })
export type TurnOutcome = Schema.Schema.Type<typeof TurnOutcomeSchema>

export const turnFields = TurnFields
