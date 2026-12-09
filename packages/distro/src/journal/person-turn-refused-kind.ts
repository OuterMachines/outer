import { Effect, Schema } from "effect"
import { journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"

export const RefusedTurnSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  turnId: Schema.NonEmptyString,
  message: Schema.NonEmptyString,
  requestedAt: Schema.NonEmptyString,
  submission: Schema.JsonObject,
})

export const personTurnRefusedKind = defineJournalKind({
  version: 1,
  group: "conversation",
  scope: "context",
  disclosure: "private",
  kind: "command.person.refused",
  consumer:
    "Shows the person, in the thread of the Task they wrote to, a message the computer holding that Task refused for good, as not sent with that computer's reason, after the app reads the thread again.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers shows them the message that was not sent, with its reason, while the computer they sent it from is asleep.",
  },
  schema: RefusedTurnSchema,
  subject: (value) => Effect.succeed(value.target),
  validate: ({ entry, value }) =>
    entry.subject === value.target && entry.author.kind === "runtime"
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A refused message names the Task it was written to and is recorded by the computer that sent it.",
          ),
        ),
  summary: ({ value }) => `Not sent: ${value.message}`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})
