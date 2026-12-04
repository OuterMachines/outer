import { Effect, Schema } from "effect"
import { journalPersistence, journalRefusal } from "#outer/journal/entry"
import { makeOutboxTargetDue } from "#outer/journal/command-outbox"
import { defineJournalKind } from "#outer/journal/registry"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"

export const SentAnswerSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  requestId: Schema.NonEmptyString,
  requestTaskId: Schema.NonEmptyString,
  askingTaskId: Schema.NonEmptyString,
  holderComputerId: Schema.NonEmptyString,
  holderName: Schema.optionalKey(Schema.NonEmptyString),
  response: Schema.JsonObject,
  sentAt: Schema.NonEmptyString,
})

export const personAnswerSentKind = defineJournalKind({
  version: 1,
  group: "conversation",
  scope: "context",
  disclosure: "private",
  kind: "command.person.answer.sent",
  consumer:
    "Shows the person, on every one of their computers, that they answered a question or approval on one of them and that the answer waits for the computer holding the request; turns away a different answer given afterwards on any of them; and, when two different answers were sent before either computer heard of the other, lets each computer pick the same one, so the computer that sent the other withdraws it before it reaches the holder.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers shows the answer as given, and refuses a different one, while the computer they answered on and the computer holding the request are asleep.",
  },
  schema: SentAnswerSchema,
  subject: (value) => Effect.succeed(value.requestId),
  validate: ({ entry, value }) =>
    entry.subject === value.requestId && entry.author.kind === "person"
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A sent answer names the request it answers and is written by the person who answered.",
          ),
        ),
  summary: () => "Answer sent.",
  fold: ({ entry, value, database, localComputerId }) =>
    Effect.gen(function* () {
      yield* announceTaskCommit(database, value.askingTaskId)
      if (entry.admittedBy.computer.computerId !== localComputerId)
        yield* makeOutboxTargetDue(database, value.requestTaskId).pipe(
          Effect.mapError(
            journalPersistence(
              "The answers this computer queued for the request could not be made due again.",
            ),
          ),
        )
    }),
  resetFold: () => Effect.void,
})
