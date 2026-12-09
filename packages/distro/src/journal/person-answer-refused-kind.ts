import { Effect, Schema } from "effect"
import { journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"

export const RefusedAnswerSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  requestId: Schema.NonEmptyString,
  requestTaskId: Schema.NonEmptyString,
  message: Schema.NonEmptyString,
  refusedAt: Schema.NonEmptyString,
})

export const personAnswerRefusedKind = defineJournalKind({
  version: 1,
  group: "conversation",
  scope: "context",
  disclosure: "private",
  kind: "command.person.answer.refused",
  consumer:
    "Shows the person, on the card of the question or approval they answered, that the computer holding the request refused their answer for good, with that computer's reason, after the app reads the Space again.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers shows them that their answer was not taken, with its reason, while the computer they answered on is asleep.",
  },
  schema: RefusedAnswerSchema,
  subject: (value) => Effect.succeed(value.requestId),
  validate: ({ entry, value }) =>
    entry.subject === value.requestId && entry.author.kind === "runtime"
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A refused answer names the request it answered and is recorded by the computer that sent it.",
          ),
        ),
  summary: ({ value }) => `Answer not taken: ${value.message}`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})
