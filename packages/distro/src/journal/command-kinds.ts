import { Effect, Schema } from "effect"
import { journalRefusal, type JournalEntry } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"

const common = {
  version: 1,
  group: "conversation",
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  fold: () => Effect.void,
  resetFold: () => Effect.void,
} as const

export const CommandRequestedSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  kind: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  payloadDigest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
})

export const commandRequestedKind = defineJournalKind({
  ...common,
  kind: "command.requested",
  consumer:
    "The source commits its command and queues retryable delivery in one transaction.",
  continuity: {
    reader: "command-target",
    why: "The computer holding the Task the command is addressed to admits it from this signed entry while the computer that sent it is asleep.",
  },
  schema: CommandRequestedSchema,
  validate: ({ entry }) =>
    entry.stream !== null && entry.content.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A command requires a seated source and its immutable payload.",
          ),
        ),
  summary: ({ value }) => `Requested ${value.kind}.`,
})

export const commandDeliveredKind = defineJournalKind({
  ...common,
  kind: "command.delivered",
  consumer:
    "The source records accepted delivery before removing its queued command.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the sending Task's seat next knows the command reached its target and does not send it again.",
  },
  schema: Schema.Struct({
    commandId: Schema.NonEmptyString,
    sourceEntryId: Schema.NonEmptyString,
    target: Schema.NonEmptyString,
    outcomeEntryId: Schema.NonEmptyString,
  }),
  validate: ({ entry }) =>
    entry.stream !== null
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A delivery outcome requires its seated source.",
          ),
        ),
  summary: ({ value }) => `Delivered ${value.commandId}.`,
})

const personCommon = {
  version: 1,
  group: "conversation",
  scope: "context",
  disclosure: "private",
  fold: () => Effect.void,
  resetFold: () => Effect.void,
} as const

export const personCommandRequestedKind = defineJournalKind({
  ...personCommon,
  kind: "command.person.requested",
  consumer:
    "A person's command about an object another computer holds is committed with its queued delivery in one transaction, and the holder admits it from this signed entry.",
  continuity: {
    reader: "command-target",
    why: "The computer that holds the object the person's command is about admits it from this signed entry while the computer the person sent it from is asleep.",
  },
  schema: CommandRequestedSchema,
  subject: (value) => Effect.succeed(value.commandId),
  validate: ({ entry, value }) =>
    entry.subject === value.commandId &&
    entry.author.kind === "person" &&
    entry.content.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A person's command names itself, is written by the person and carries only its payload digest.",
          ),
        ),
  summary: ({ value }) => `Requested ${value.kind}.`,
})

export const personCommandDeliveredKind = defineJournalKind({
  ...personCommon,
  version: 2,
  kind: "command.person.delivered",
  consumer:
    "Answers the person's 'did my answer land?': the answering call returns the holder's decision when it arrives at once, and the same answer given again returns the recorded decision once delivery completes, read from the holder's signed outcome this computer keeps, or from the decision recorded here when that outcome was not kept with its answer; the queued command is released only after it is recorded.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers tells them their answer landed with the holder's decision, and answers the same answer given again from it, while the computer they first answered from is asleep.",
  },
  schema: Schema.Struct({
    commandId: Schema.NonEmptyString,
    sourceEntryId: Schema.NonEmptyString,
    target: Schema.NonEmptyString,
    outcomeEntryId: Schema.NonEmptyString,
    result: Schema.optionalKey(Schema.JsonObject),
  }),
  subject: (value) => Effect.succeed(value.commandId),
  validate: ({ entry, value }) =>
    entry.subject === value.commandId
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A delivery outcome names its command.",
          ),
        ),
  summary: ({ value }) => `Delivered ${value.commandId}.`,
})

const computerCommandRequested = {
  version: 1,
  group: "conversation",
  disclosure: "private",
  consumer:
    "A computer's request to another computer (hand over a seat or become a Task author) is committed with its queued delivery in one transaction, and the target admits it from this signed entry; a person asks what this computer asked another to do.",
  continuity: {
    reader: "command-target",
    why: "The computer the request is addressed to admits it from this signed entry while the computer that asked is asleep.",
  },
  schema: CommandRequestedSchema,
  subject: (value: Schema.Schema.Type<typeof CommandRequestedSchema>) =>
    Effect.succeed(value.commandId),
  validate: ({
    entry,
    value,
  }: {
    readonly entry: JournalEntry
    readonly value: Schema.Schema.Type<typeof CommandRequestedSchema>
  }) =>
    entry.subject === value.commandId &&
    entry.author.kind === "runtime" &&
    entry.content.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A computer's command names itself, is written by the runtime and carries only its payload digest.",
          ),
        ),
  summary: ({
    value,
  }: {
    readonly value: Schema.Schema.Type<typeof CommandRequestedSchema>
  }) => `Requested ${value.kind}.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
} as const

export const computerCommandRequestedKind = defineJournalKind({
  ...computerCommandRequested,
  kind: "command.computer.requested",
  scope: "context",
})

export const collectiveComputerCommandRequestedKind = defineJournalKind({
  ...computerCommandRequested,
  kind: "command.computer.collective.requested",
  scope: "collective",
})

const ComputerCommandDeliveredSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  sourceEntryId: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  outcomeEntryId: Schema.NullOr(Schema.NonEmptyString),
  result: Schema.JsonObject,
})

const computerCommandDelivered = {
  version: 1,
  group: "conversation",
  disclosure: "private",
  consumer:
    "Answers 'did this computer's request land, and what did the other computer decide?': the requesting call delivers at once and reports a refusal it receives, a later request after a refusal asks again, and the queued command is released only after its decision is recorded; a request to run a Task that never reached the other computer is recorded with no outcome entry, so the Task's next listed place may take it.",
  schema: ComputerCommandDeliveredSchema,
  subject: (value: Schema.Schema.Type<typeof ComputerCommandDeliveredSchema>) =>
    Effect.succeed(value.commandId),
  validate: ({
    entry,
    value,
  }: {
    readonly entry: JournalEntry
    readonly value: Schema.Schema.Type<typeof ComputerCommandDeliveredSchema>
  }) =>
    entry.subject === value.commandId
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A delivery outcome names its command.",
          ),
        ),
  summary: ({
    value,
  }: {
    readonly value: Schema.Schema.Type<typeof ComputerCommandDeliveredSchema>
  }) => `Delivered ${value.commandId}.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
} as const

export const computerCommandDeliveredKind = defineJournalKind({
  ...computerCommandDelivered,
  kind: "command.computer.delivered",
  scope: "context",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers reads what the other computer decided about this computer's request, or that the request never reached it, while the computer that asked is asleep.",
  },
})

export const collectiveComputerCommandDeliveredKind = defineJournalKind({
  ...computerCommandDelivered,
  kind: "command.computer.collective.delivered",
  scope: "collective",
  continuity: {
    reader: "collective-computers",
    why: "The computers of the collective's members read what the other computer decided about this computer's request, or that the request never reached it, while the computer that asked is asleep.",
  },
})
