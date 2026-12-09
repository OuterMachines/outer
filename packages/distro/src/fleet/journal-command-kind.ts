import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Effect, Schema } from "effect"
import { JournalCommandOutcomeValueSchema } from "@outer/gate/contracts/journal-command"
import { journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"

export const journalCommandMutationStartedKind = defineJournalKind({
  kind: "command.target.mutation.started",
  version: 1,
  group: "conversation",
  scope: "context",
  disclosure: "private",
  consumer:
    "The receiving computer records its intent before changing a held copy or restarting a place. If it stops before recording a decision, a retry asks the person to check the result.",
  continuity: {
    reader: "command-target",
    why: "The receiving computer must recognize interrupted changes after restart so it cannot apply them twice.",
  },
  schema: Schema.Struct({
    commandId: Schema.NonEmptyString,
    sourceEntryId: Schema.NonEmptyString,
    commandDigest: Schema.NonEmptyString,
    computerId: Schema.NonEmptyString,
  }),
  subject: (value) => Effect.succeed(value.commandId),
  validate: ({ entry, value }) =>
    entry.subject === value.commandId &&
    entry.author.kind === "runtime" &&
    ownerPrincipalRefsEqual(entry.author.for, entry.writtenBy.owner) &&
    entry.writtenBy.computer.computerId === value.computerId
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "Only the target computer can start its command.",
          ),
        ),
  summary: ({ value }) => `Started command ${value.commandId}.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

const common = {
  version: 2,
  group: "conversation",
  disclosure: "private",
  consumer:
    "The command's target records its original accepted or refused decision and returns the signed entry to its source.",
  continuity: {
    reader: "command-target",
    why: "The computer that sent the command keeps the target's signed decision and answers the same command sent again from it while the target is asleep or cut off.",
  },
  schema: JournalCommandOutcomeValueSchema,
} as const

export const journalCommandOutcomeKind = defineJournalKind({
  ...common,
  kind: "command.target.outcome",
  scope: "context",
  subject: (value) => Effect.succeed(value.commandId),
  validate: ({ entry, value }) =>
    entry.subject === value.commandId &&
    entry.writtenBy.computer.computerId === value.target.computer.computerId &&
    ownerPrincipalRefsEqual(entry.writtenBy.owner, value.target.owner)
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A command outcome must belong to its exact target owner and computer.",
          ),
        ),
  summary: ({ value }) => `Decided command ${value.commandId}.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

export const collectiveJournalCommandOutcomeKind = defineJournalKind({
  ...common,
  kind: "command.target.collective.outcome",
  scope: "collective",
  subject: (value) => Effect.succeed(value.commandId),
  validate: ({ entry, value }) =>
    entry.subject === value.commandId &&
    entry.writtenBy.computer.computerId === value.target.computer.computerId &&
    ownerPrincipalRefsEqual(entry.writtenBy.owner, value.target.owner)
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A collective command outcome must retain its target authority.",
          ),
        ),
  summary: ({ value }) => `Decided command ${value.commandId}.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})
