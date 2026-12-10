import {
  PasswordCustodyHolderSchema,
  PasswordSiteSchema,
} from "@outer/gate/contracts/passwords"
import { Effect, Schema } from "effect"
import { journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"

export const PASSWORD_USED = "password.used"

const PasswordUsedSchema = Schema.Struct({
  spaceId: Schema.NonEmptyString,
  site: PasswordSiteSchema,
  holder: PasswordCustodyHolderSchema,
  purpose: Schema.Literals(["fill", "use", "enroll"]),
})

export const passwordUsedKind = defineJournalKind({
  kind: PASSWORD_USED,
  version: 1,
  group: "conversation",
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  consumer:
    "The person who asks which of their agents used a saved password, in which Space and on which site, and when: each fill or use of a password by a Task is one entry on that Task's stream.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows which agent used a saved password, on which site and when, while the computer whose Task used it is asleep.",
  },
  schema: PasswordUsedSchema,
  validate: ({ entry }) =>
    entry.stream !== null &&
    entry.content.length === 0 &&
    entry.changes.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A password use names its Space and site on the using Task's own stream and carries nothing else.",
          ),
        ),
  summary: ({ value }) =>
    value.purpose === "fill"
      ? `Filled the saved login for ${value.site}.`
      : `Used the saved password for ${value.site}.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})
