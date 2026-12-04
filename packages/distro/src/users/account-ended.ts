import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { Effect, Schema } from "effect"
import { journalRefusal } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal-service"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import { defineJournalKind } from "#outer/journal/registry"
import {
  ACCOUNT_ENDED,
  ACCOUNT_ENDED_VERSION,
  ACCOUNT_SUBJECT,
} from "#outer/users/account-end"

export const accountEndedKind = defineJournalKind({
  kind: ACCOUNT_ENDED,
  version: ACCOUNT_ENDED_VERSION,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "The Task control check: a Task whose author's account has ended may be stopped or canceled only by its Space's owner, and nobody steers it or adds Tasks to it; a person asks when an account ended.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers refuses to steer or add Tasks under a Task whose author's account has ended, and lets only the Space's owner stop or cancel it, while the computer the account was ended on is away.",
  },
  schema: Schema.Struct({}),
  subject: () => Effect.succeed(ACCOUNT_SUBJECT),
  validate: ({ entry }) =>
    entry.scope.kind === "context" && entry.author.kind === "person"
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "An account's end is recorded by a person on the ended person's own Context stream.",
          ),
        ),
  summary: () => "The account ended.",
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

export function recordAccountEnded(input: {
  readonly person: ContextIdentityRef
  readonly author: JournalAuthorInput
}) {
  return Effect.gen(function* () {
    const value = yield* accountEndedKind.encode({})
    yield* (yield* Journal).commit({
      owner: input.person,
      kind: ACCOUNT_ENDED,
      subject: ACCOUNT_SUBJECT,
      idempotencyKey: `${ACCOUNT_ENDED}:${input.person.contextIdentityId}`,
      input: value,
      author: input.author,
      decide: Effect.succeed([
        {
          kind: accountEndedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}
