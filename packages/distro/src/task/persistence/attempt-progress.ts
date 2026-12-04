import { Schema } from "effect"

const Text = Schema.String.check(Schema.isMinLength(1))

export const TASK_ATTEMPT_PROGRESSED = "task.attempt-progressed"
export const TASK_ATTEMPT_PROGRESSED_VERSION = 2

export const TaskAttemptProgressedSchema = Schema.Struct({
  attemptId: Text,
  place: Schema.NullOr(
    Schema.Struct({
      placeId: Text,
      computerId: Schema.NullOr(Text),
      placeComputerId: Schema.optional(Text).annotate({
        description:
          "The computer the place the Attempt acts in is on, when that is not computerId, the computer that runs the Attempt.",
      }),
      source: Schema.Literals(["chosen", "default"]),
    }),
  ),
  turns: Schema.Array(Text),
})

export type TaskAttemptProgressed = Schema.Schema.Type<
  typeof TaskAttemptProgressedSchema
>
