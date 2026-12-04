import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import { detachedText } from "#outer/util/detached-text"
import { journalDisclosureRestriction } from "@outer/gate/contracts/journal"
import {
  MessageDeliveredSchema,
  ConversationMessageReactedSchema,
  PersonMessagePartReactedSchema,
  MessageSentContentSchema,
  MessageSentSchema,
} from "@outer/gate/contracts/message-send"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Predicate, Schema } from "effect"
import { enqueueCommand } from "#outer/journal/command-outbox"
import { type JournalContent, readJournalContent } from "#outer/journal/content"
import {
  journalPersistence,
  journalRefusal,
  type JournalEntry,
} from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"
import { type TurnFrom, TurnFromSchema } from "@outer/gate/contracts/turn-from"
import { announceSupersededTurn } from "#outer/conversation/superseded-turns"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import {
  ConversationHarnessHeadSchema,
  ConversationModelCallSchema,
  ConversationToolCallHookSchema,
  ConversationToolCallSchema,
  ConversationToolIntentSchema,
  ConversationTurnSchema,
} from "#outer/conversation/conversation-values"
import { answersDeliveryHeldElsewhere } from "#outer/task/composition/task-delivery"
import {
  indexSearchDocument,
  removeSearchDocumentsOfKind,
} from "#outer/search/search-index"
import {
  refreshTaskSearchState,
  taskStateIndexed,
} from "#outer/search/task-state"

const Text = Schema.String.check(Schema.isMinLength(1))

export const CONVERSATION_TURN = "conversation.turn"
export const MESSAGE_REACTED = "message.reacted"
export const MESSAGE_PART_REACTED = "message.part.reacted"
export const MESSAGE_SENT = "message.sent"
export const CHANNEL_SEND_COMMAND = "message.channel_send"

const RECORDED_AGAIN = "recorded-again:"

export function recordedAgainKey(entryId: string) {
  return `${RECORDED_AGAIN}${entryId}`
}

function recordedAgain(entry: JournalEntry) {
  return entry.command.idempotencyKey.startsWith(RECORDED_AGAIN)
}

export function channelSendCommandId(input: {
  readonly taskId: string
  readonly toolCallId: string
}) {
  return `${CHANNEL_SEND_COMMAND}:${encodeURIComponent(input.taskId)}/${encodeURIComponent(input.toolCallId)}`
}
export const MESSAGE_DELIVERED = "message.delivered"
export const CONVERSATION_MODEL_CALL = "conversation.model-call"
export const CONVERSATION_TOOL_CALL = "conversation.tool-call"
export const CONVERSATION_TOOL_INTENT = "conversation.tool-intent"
const CONVERSATION_HARNESS_HEAD = "conversation.harness-head"
export const CONVERSATION_TOOL_CALL_HOOK = "conversation.tool-call-hook"

const refuse = (message: string) =>
  Effect.fail(journalRefusal("domain_refused", message))

type ConversationFoldInput = {
  readonly entry: JournalEntry
  readonly database: SqliteGatewayDatabaseService
  readonly localComputerId: string | null
}

const announceReceived = ({
  entry,
  database,
  localComputerId,
}: ConversationFoldInput) =>
  entry.admittedBy.computer.computerId === localComputerId
    ? Effect.void
    : announceTaskCommit(database, entry.subject)

const conversationKind = {
  version: 1,
  group: "conversation",
  scope: "space",
  disclosure: "private",
  fold: announceReceived,
  extend: announceReceived,
  resetFold: (_database: SqliteGatewayDatabaseService) => Effect.void,
} as const

function contentValue(content: JournalContent, entry: JournalEntry, at = 0) {
  const digest = entry.content[at]
  return digest === undefined ? undefined : content.get(digest)
}

function excerpt(value: FleetFactJsonValue | undefined) {
  const text =
    value === undefined || value === null
      ? ""
      : Predicate.isString(value)
        ? value
        : JSON.stringify(value)
  const trimmed = text.replace(/\s+/gu, " ").trim()
  return trimmed.length <= 160
    ? detachedText(trimmed)
    : `${detachedText(trimmed.slice(0, 159))}…`
}

const decodeSummarySource = Schema.decodeUnknownOption(
  Schema.Struct({
    summary: Schema.optional(Schema.String),
    parts: Schema.optional(
      Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
    ),
    content: Schema.optional(
      Schema.Struct({ summary: Schema.optional(Schema.String) }),
    ),
  }),
)

function summaryOf(value: FleetFactJsonValue | undefined) {
  const source = Option.getOrUndefined(decodeSummarySource(value))
  const text = (source?.parts ?? [])
    .flatMap((part) => (part.text?.trim() ? [part.text.trim()] : []))
    .join(" ")
  const summary =
    source?.summary ?? (text.length > 0 ? text : source?.content?.summary)
  return summary?.trim() ? summary : undefined
}

const decodeSearchTextSource = Schema.decodeUnknownOption(
  Schema.Struct({
    summary: Schema.optional(Schema.String),
    parts: Schema.optional(
      Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
    ),
    content: Schema.optional(
      Schema.Struct({
        summary: Schema.optional(Schema.String),
        body: Schema.optional(Schema.String),
      }),
    ),
  }),
)
const decodeModelResponseText = Schema.decodeUnknownOption(
  Schema.Struct({
    content: Schema.Array(
      Schema.Struct({ text: Schema.optional(Schema.String) }),
    ),
  }),
)
const decodeEntryTask = Schema.decodeUnknownOption(
  Schema.Struct({ taskId: Text }),
)

export function conversationSearchText(value: FleetFactJsonValue) {
  const source = Option.getOrUndefined(decodeSearchTextSource(value))
  return [
    source?.summary,
    ...(source?.parts ?? []).map((part) => part.text),
    source?.content?.summary,
    source?.content?.body,
  ]
    .filter((text): text is string => text !== undefined && text.trim() !== "")
    .join("\n")
}

function messageSentSearchText(value: FleetFactJsonValue) {
  const said = Schema.decodeUnknownOption(MessageSentContentSchema)(value)
  return Option.isSome(said) ? said.value.text : ""
}

export function modelCallSearchText(value: FleetFactJsonValue) {
  return (Option.getOrUndefined(decodeModelResponseText(value))?.content ?? [])
    .flatMap((part) =>
      part.text === undefined || part.text.trim() === "" ? [] : [part.text],
    )
    .join("\n")
}

function indexConversationSearch(input: {
  readonly kind: string
  readonly textOf: (value: FleetFactJsonValue) => string
  readonly entries: ReadonlyArray<JournalEntry>
  readonly database: SqliteGatewayDatabaseService
}) {
  return Effect.gen(function* () {
    const entries = input.entries.filter((entry) => entry.kind === input.kind)
    const content = yield* readJournalContent({
      database: input.database,
      digests: entries.flatMap((entry) => entry.content.slice(0, 1)),
    })
    for (const entry of entries) {
      const digest = entry.content[0]
      const said = digest === undefined ? undefined : content.get(digest)
      const task = Option.getOrUndefined(decodeEntryTask(entry.value))
      if (digest === undefined || said === undefined || task === undefined)
        continue
      yield* indexSearchDocument({
        database: input.database,
        document: {
          source: "journal",
          kind: input.kind,
          taskId: task.taskId,
          entryId: entry.entryId,
          scope: entry.scope,
          subject: entry.subject,
          contentDigest: digest,
          at: entry.authoredAt,
        },
        text: input.textOf(said),
      }).pipe(
        Effect.mapError(
          journalPersistence("What was said could not be indexed for search."),
        ),
      )
      if (
        input.kind === CONVERSATION_TURN &&
        !(yield* taskStateIndexed({
          database: input.database,
          taskId: task.taskId,
        }))
      )
        yield* refreshTaskSearchState({
          database: input.database,
          taskId: task.taskId,
        })
    }
  })
}

function searchedConversationKind(
  kind: string,
  textOf: (value: FleetFactJsonValue) => string,
) {
  return {
    fold: (
      input: ConversationFoldInput & {
        readonly stream: ReadonlyArray<JournalEntry>
      },
    ) =>
      indexConversationSearch({
        kind,
        textOf,
        entries: input.stream.length === 0 ? [input.entry] : input.stream,
        database: input.database,
      }).pipe(Effect.andThen(announceReceived(input))),
    extend: (input: ConversationFoldInput) =>
      indexConversationSearch({
        kind,
        textOf,
        entries: [input.entry],
        database: input.database,
      }).pipe(Effect.andThen(announceReceived(input))),
    resetFold: (database: SqliteGatewayDatabaseService) =>
      removeSearchDocumentsOfKind({ database, source: "journal", kind }).pipe(
        Effect.asVoid,
        Effect.mapError(
          journalPersistence(
            "The conversation search index could not be reset.",
          ),
        ),
      ),
  }
}

const decodeTurnFrom = Schema.decodeUnknownOption(
  Schema.Struct({ origin: Schema.Struct({ from: TurnFromSchema }) }),
)

function authorNames(entry: JournalEntry, personId: string) {
  const author = entry.author
  const named = author.kind === "person" ? author.person : author.for
  return (
    named.kind === "context_identity" && named.contextIdentityId === personId
  )
}

function turnFromMatchesAuthor(entry: JournalEntry, from: TurnFrom) {
  if (from.kind === "person") return authorNames(entry, from.personId)
  if (from.kind === "task") return entry.author.kind === "runtime"
  return true
}

export const conversationTurnKind = defineJournalKind({
  ...conversationKind,
  version: 2,
  kind: CONVERSATION_TURN,
  ...searchedConversationKind(CONVERSATION_TURN, conversationSearchText),
  streams: ["task"],
  consumer:
    "The Task's turns in its view and in the processor context every later model call of the Task is folded from, the root Task's conversation (found through the root Task the turn names, and ordered after the conversation heads its author had seen, named as its causes), search over what the person said, and the person who asks what they asked and when.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next folds its next model call from these turns, and every computer holding the Space shows what the person said while the computer that took the turn is asleep.",
  },
  schema: ConversationTurnSchema,
  validate: ({ entry, value }) => {
    const attached = value.attached ?? []
    const from = decodeTurnFrom(value.frame)
    if (Option.isNone(from))
      return refuse(
        "A turn names who it is from in its frame's origin: a person, a Task, a channel, a trigger or Outer.",
      )
    if (!turnFromMatchesAuthor(entry, from.value.origin.from))
      return refuse(
        "A turn from a person is authored by or for that person, and a turn from a Task is authored by the runtime.",
      )
    return entry.content.length >= 1 &&
      entry.changes.length === 0 &&
      (attached.length === 0
        ? entry.content.length <= 2
        : entry.content.length >= 2 + attached.length &&
          entry.content.length <= 2 + 2 * attached.length &&
          attached.every((digest, at) => entry.content[2 + at] === digest))
      ? Effect.void
      : refuse(
          "A person's turn carries its authored input as its first content object, any turn and origin metadata as its second, one record for each file attached to it after those, each named by its digest in the turn's value, then the text inlined from each attached text file, named by its file's record, and moves no ref.",
        )
  },
  summary: ({ entry, content }) => {
    const value = contentValue(content, entry)
    return value === undefined
      ? "Said something (content purged)."
      : `Said: ${excerpt(summaryOf(value) ?? value)}`
  },
  closedOver: ({ entry, value, database }) =>
    announceSupersededTurn(database, {
      taskId: value.taskId,
      turnId: value.turnId,
      entryId: entry.entryId,
    }),
})

export const messageReactedKind = defineJournalKind({
  ...conversationKind,
  kind: MESSAGE_REACTED,
  streams: ["task"],
  consumer:
    "The conversation displays each person's and Task's current emoji reactions on each message.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows each person's and Task's reactions on the conversation's messages while the computer that recorded them is asleep.",
  },
  schema: ConversationMessageReactedSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse(
          "A reaction carries its target and emoji in its value and moves no ref.",
        ),
  summary: ({ value }) =>
    `${value.action === "add" ? "Added" : "Removed"} ${value.emoji} on message ${value.messageId}.`,
})

export const messagePartReactedKind = defineJournalKind({
  ...conversationKind,
  kind: MESSAGE_PART_REACTED,
  streams: ["task"],
  consumer:
    "The conversation displays each person's current emoji reactions on a message's images and on each of its attached files.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows each person's reactions on a message's images and files while the computer that recorded them is asleep.",
  },
  schema: PersonMessagePartReactedSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse(
          "A reaction carries its target and emoji in its value and moves no ref.",
        ),
  summary: ({ value }) =>
    `${value.action === "add" ? "Added" : "Removed"} ${value.emoji} on ${value.target.kind === "images" ? "the images" : "a file"} of message ${value.messageId}.`,
})

export const messageSentKind = defineJournalKind({
  ...conversationKind,
  kind: MESSAGE_SENT,
  ...searchedConversationKind(MESSAGE_SENT, messageSentSearchText),
  streams: ["task"],
  consumer:
    "The conversation a person reads, which is their turns plus the messages sent into it; the marks on a child's result saying whether its subtree spoke to its root's conversation and whether its last act was a send; delivery of the message to its outside channel; search over what was said; and the person who asks what a Task told them, where and when.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows what the Task told the person, where and when, while the computer that ran it is asleep.",
  },
  schema: MessageSentSchema,
  validate: ({ entry, value }) => {
    const stored = value.files.flatMap((file) =>
      file.ref === undefined ? [] : [file.ref],
    )
    return entry.content.length === 1 + stored.length &&
      entry.changes.length === 0 &&
      stored.every((ref, at) => entry.content[1 + at] === ref)
      ? Effect.void
      : refuse(
          "A sent message carries its text as its first content object, then one content object for each stored value and each file whose bytes it stored, in the order its value names them, and moves no ref.",
        )
  },
  summary: ({ entry, content }) => {
    const said = Schema.decodeUnknownOption(MessageSentContentSchema)(
      contentValue(content, entry),
    )
    return `Sent: ${Option.isSome(said) ? excerpt(said.value.text) : "(content purged)"}`
  },
  admitted: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const destination = value.destination
      if (
        destination.kind !== "channel" ||
        recordedAgain(entry) ||
        (yield* answersDeliveryHeldElsewhere({
          database,
          taskId: value.taskId,
          channel: destination.channel,
          thread: destination.thread,
        }).pipe(Effect.orElseSucceed(() => false)))
      )
        return
      yield* enqueueCommand(database, {
        commandId: channelSendCommandId(value),
        kind: CHANNEL_SEND_COMMAND,
        sourceEntryId: entry.entryId,
        sourceTaskId: value.taskId,
        target: value.taskId,
        payload: { taskId: value.taskId, toolCallId: value.toolCallId },
      })
    }).pipe(
      Effect.mapError(
        journalPersistence(
          "The channel send could not be queued with its sent entry.",
        ),
      ),
    ),
})

export const messageDeliveredKind = defineJournalKind({
  ...conversationKind,
  kind: MESSAGE_DELIVERED,
  streams: ["task"],
  consumer:
    "The conversation a person reads, where a message sent to a channel shows the channel's own id for the message it became, and the person who asks which message on the channel a Task sent.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows which message on the channel a sent message became while the computer that delivered it is asleep.",
  },
  schema: MessageDeliveredSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse(
          "A delivered message names the send and the channel's id for it, carries no content and moves no ref.",
        ),
  summary: ({ value }) =>
    `Delivered to ${value.channel} as message ${value.platformMessageId}.`,
})

export const conversationModelCallKind = defineJournalKind({
  ...conversationKind,
  kind: CONVERSATION_MODEL_CALL,
  ...searchedConversationKind(CONVERSATION_MODEL_CALL, modelCallSearchText),
  streams: ["task"],
  consumer:
    "The processor context of the Task's later Attempts (the assistant turn and the tool calls it asked for), the output a succeeded Attempt's result is read from, the context-window calibration that measures request units against the provider's input tokens, and the person who asks what the model saw (the entries its context was folded from, named as its causes), what it answered and what it cost, and search over what the model answered.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next folds its later Attempts' context and reads a finished Attempt's output from these calls, and every computer holding the Space shows what the model saw, answered and cost while the one that called it is asleep.",
  },
  schema: ConversationModelCallSchema,
  validate: ({ entry }) =>
    entry.content.length === 1 && entry.changes.length === 0
      ? Effect.void
      : refuse(
          "A model call carries its response as its one content object and moves no ref.",
        ),
  summary: ({ value }) =>
    `Model call ${value.turnIndex} of Attempt ${value.attemptId} used ${value.usage.totalTokens} tokens.`,
})

export const conversationToolCallKind = defineJournalKind({
  ...conversationKind,
  kind: CONVERSATION_TOOL_CALL,
  streams: ["task"],
  consumer:
    "The Task's Tools facet and its tool-call read, recurrence detection over the tools a Task used, the processor context of the Task's later Attempts, and the person who asks which tool ran, on what, and how it ended.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next folds its later Attempts' context from these tool calls, and every computer holding the Space shows which tools ran and how they ended while the one that ran them is asleep.",
  },
  schema: ConversationToolCallSchema,
  validate: ({ entry, value }) =>
    entry.content.length === 2 &&
    entry.changes.length === 0 &&
    (journalDisclosureRestriction(entry.disclosure).length === 0 ||
      value.result.digest === entry.content[1])
      ? Effect.void
      : refuse(
          "A tool call carries its inputs and its outputs as its two content objects, names its outputs content object as its result digest when its Task is restricted, and moves no ref.",
        ),
  summary: ({ value }) =>
    `Called ${value.name}: ${value.status === "completed" ? "completed" : "failed"} in ${value.durationMs} ms.`,
})

export const conversationHarnessHeadKind = defineJournalKind({
  ...conversationKind,
  kind: CONVERSATION_HARNESS_HEAD,
  streams: ["task"],
  consumer:
    "The harness rebuild starts from its newest committed compaction summary and retained native context, then reads only the Journal suffix after this head.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next rebuilds the harness from this summary and retained context and reads only the entries after it.",
  },
  schema: ConversationHarnessHeadSchema,
  validate: ({ entry }) =>
    entry.changes.length === 0
      ? Effect.void
      : refuse("A harness head moves no ref."),
  summary: ({ value }) =>
    `Compacted ${value.harness}'s context for Attempt ${value.attemptId}.`,
})

export const conversationToolIntentKind = defineJournalKind({
  ...conversationKind,
  version: 2,
  kind: CONVERSATION_TOOL_INTENT,
  streams: ["task"],
  consumer:
    "Whether a call to a tool that is not idempotent may run, and what the model is told when it may not: a call whose intent was recorded is never run again after a crash; one with a result is reported as having run, and one with an intent and no result as cut off and possibly run.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next never runs a tool call again once its intent was recorded, and tells the model that a call with no result was cut off and may have run.",
  },
  schema: ConversationToolIntentSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse(
          "A tool call's intent or result names the call and carries no content.",
        ),
  summary: ({ value }) =>
    value.phase === "intent"
      ? `About to run ${value.toolName}.`
      : `${value.toolName} returned.`,
})

export const conversationToolCallHookKind = defineJournalKind({
  ...conversationKind,
  kind: CONVERSATION_TOOL_CALL_HOOK,
  streams: ["task"],
  consumer:
    "The Task's history read, for the person who asks which plugin changed or refused one of the Task's tool calls, with which hook, what the hook was given and what it left in its place.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows which plugin changed or refused one of the Task's tool calls while the computer that ran the call is asleep.",
  },
  schema: ConversationToolCallHookSchema,
  validate: ({ entry }) =>
    entry.content.length === 2 && entry.changes.length === 0
      ? Effect.void
      : refuse(
          "A hook's change or refusal carries what the hook was given and what it left (the changed input or result, or the refusal's reason) as its two content objects, and moves no ref.",
        ),
  summary: ({ value }) =>
    value.outcome === "refused"
      ? `${value.pluginId}'s before hook refused the ${value.toolName} call.`
      : value.hook === "before"
        ? `${value.pluginId}'s before hook changed the ${value.toolName} call's input.`
        : `${value.pluginId}'s after hook changed the ${value.toolName} call's result.`,
})

export const conversationSearchKinds = [
  conversationTurnKind,
  messageSentKind,
  conversationModelCallKind,
] as const

export function mergesAcrossTakeOver(entry: { readonly kind: string }) {
  return conversationSearchKinds.some((kind) => kind.kind === entry.kind)
}

export const conversationKinds = [
  messageReactedKind,
  messagePartReactedKind,
  conversationTurnKind,
  messageSentKind,
  messageDeliveredKind,
  conversationModelCallKind,
  conversationToolCallKind,
  conversationToolIntentKind,
  conversationHarnessHeadKind,
  conversationToolCallHookKind,
] as const
