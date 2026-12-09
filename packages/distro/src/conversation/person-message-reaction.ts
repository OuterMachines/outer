import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type ConversationReactionTarget,
  ConversationReactionInputSchema,
} from "@outer/gate/contracts/message-send"
import { Clock, Effect, Option } from "effect"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import {
  type ConversationItem,
  ConversationReader,
  journalEntryIdOf,
} from "#outer/conversation/conversation-reader"
import {
  reactedMessageId,
  reactionTurnSubmission,
} from "#outer/conversation/reaction-turn"
import { taskTranscript } from "#outer/conversation/task-transcript"
import { TurnIntake } from "#outer/task/ingress/turn-intake"

type SaidItem = Extract<ConversationItem, { readonly kind: "turn" | "message" }>

function saidInConversation(
  rootId: string,
): (item: ConversationItem) => item is SaidItem {
  return (item): item is SaidItem =>
    item.kind === "turn" ||
    (item.kind === "message" &&
      item.value.destination.kind === "conversation" &&
      item.value.destination.taskId === rootId)
}

function byPerson(personId: string) {
  return (item: ConversationItem) =>
    item.entry.author.kind === "person" &&
    item.entry.author.person.contextIdentityId === personId
}

function targetKey(target: ConversationReactionTarget | undefined) {
  return target === undefined
    ? "text"
    : target.kind === "images"
      ? "images"
      : `attachment:${target.attachmentId}`
}

function heldEmojis(
  items: ReadonlyArray<ConversationItem>,
  messageId: string,
  target: ConversationReactionTarget | undefined,
  personId: string,
) {
  const held = new Set<string>()
  const mine = byPerson(personId)
  const part = targetKey(target)
  for (const item of items) {
    if (
      item.kind !== "reaction" ||
      item.value.messageId !== messageId ||
      targetKey("target" in item.value ? item.value.target : undefined) !==
        part ||
      !mine(item)
    )
      continue
    if (item.value.action === "add") held.add(item.value.emoji)
    else held.delete(item.value.emoji)
  }
  return held
}

function wakeAuthor(input: {
  readonly personId: string
  readonly message: Extract<SaidItem, { readonly kind: "message" }>
  readonly reaction: typeof ConversationReactionInputSchema.Type
}) {
  return Effect.gen(function* () {
    const requestedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* (yield* TurnIntake).submit({
      key: `person-reaction:${input.personId}:${input.reaction.requestId}`,
      author: personRef(input.personId),
      to: { kind: "task", taskId: input.message.value.taskId },
      origin: { kind: "user", source: "gateway.reactions" },
      sentBy: "person",
      submission: reactionTurnSubmission({
        messageId: input.message.entry.entryId,
        emoji: input.reaction.emoji,
        text: input.message.content?.text,
        target: input.reaction.target,
      }),
      requestedAt,
      start: { kind: "agent" },
    })
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        `The reaction ${input.reaction.emoji} on message ${input.message.entry.entryId} did not reach Task ${input.message.value.taskId}: ${cause.message}`,
      ),
    ),
  )
}

export function reactToConversationMessage(input: {
  readonly rootId: string
  readonly personId: string
  readonly reaction: typeof ConversationReactionInputSchema.Type
}) {
  return Effect.gen(function* () {
    const reader = { kind: "person" as const, personId: input.personId }
    const { items } = yield* (yield* ConversationReader).threadConversation({
      taskId: input.rootId,
      reader,
    })
    const messageId =
      journalEntryIdOf(input.reaction.messageId) ?? input.reaction.messageId
    const said = items.filter(saidInConversation(input.rootId))
    const target = said.find(
      (item) =>
        item.entry.entryId === messageId ||
        (item.kind === "turn" &&
          (item.value.turnId === messageId ||
            `${item.value.taskId}:turn:${item.value.turnId}` === messageId)),
    )
    if (target === undefined) return Option.none()
    const journal = yield* ConversationJournal
    const commit = ({
      target: part,
      ...reaction
    }: typeof ConversationReactionInputSchema.Type) => {
      const value = {
        ...reaction,
        taskId: input.rootId,
        destination: { kind: "conversation" as const, taskId: input.rootId },
        messageId: target.entry.entryId,
      }
      return journal.commitMessageReacted({
        value: part === undefined ? value : { ...value, target: part },
        author: { kind: "person", personId: input.personId },
        targetEntryId: target.entry.entryId,
      })
    }
    const replaced =
      input.reaction.action === "add"
        ? [
            ...heldEmojis(
              items,
              target.entry.entryId,
              input.reaction.target,
              input.personId,
            ),
          ].filter((emoji) => emoji !== input.reaction.emoji)
        : []
    yield* Effect.forEach(
      replaced,
      (emoji) =>
        commit({
          ...input.reaction,
          requestId: `${input.reaction.requestId}:replaces:${emoji}`,
          emoji,
          action: "remove",
        }),
      { discard: true },
    )
    yield* commit(input.reaction)
    const mine = byPerson(input.personId)
    const reactedBefore = items.some(
      (item) =>
        item.kind === "turn" &&
        mine(item) &&
        reactedMessageId(item.turn) === target.entry.entryId,
    )
    if (
      input.reaction.action === "add" &&
      target.kind === "message" &&
      (said.at(-1)?.entry.entryId === target.entry.entryId || reactedBefore)
    )
      yield* wakeAuthor({
        personId: input.personId,
        message: target,
        reaction: input.reaction,
      })
    return Option.some(yield* taskTranscript({ taskId: input.rootId, reader }))
  })
}
