import { Effect, Option } from "effect"
import {
  type ConversationItem,
  type ConversationOrder,
  conversationOrderOf,
  noteOrdered,
  orderedAfter,
  type ThreadCursor,
} from "#outer/conversation/conversation-reader"
import {
  threadRead,
  threadReadAfter,
} from "#outer/conversation/task-transcript"
import type {
  TranscriptReply,
  TranscriptSource,
} from "#outer/conversation/transcript-text"
import { decodeAttemptReply } from "#outer/execution-core/harness-context"
import { type JournalEntry, journalSpaceScope } from "#outer/journal/entry"
import { type JournalHistoryReader, JournalReader } from "#outer/journal/read"
import { taskAttemptedKind } from "#outer/task/persistence/task-stream"

export type TranscriptMark = {
  readonly spaceId: string
  readonly tasks: ReadonlyArray<string>
  readonly cursor: ThreadCursor
  readonly replies: ReadonlyMap<string, string>
  readonly replyContent: Set<string>
  readonly order: ConversationOrder
  readonly last: JournalEntry | undefined
}

function repliesAfter(input: {
  readonly reader: JournalHistoryReader
  readonly spaceId: string
  readonly tasks: ReadonlyArray<string>
  readonly after: ReadonlyMap<string, string>
}) {
  return Effect.gen(function* () {
    const journal = yield* JournalReader
    const replies: Array<TranscriptReply> = []
    const missing: Array<string> = []
    const content: Array<string> = []
    const heads = new Map(input.after)
    for (const taskId of input.tasks) {
      const attempted = yield* journal.history({
        reader: input.reader,
        scope: journalSpaceScope(input.spaceId),
        group: taskAttemptedKind.group,
        subject: taskId,
        kinds: [taskAttemptedKind.kind],
        afterEntryId: input.after.get(taskId),
      })
      const last = attempted.at(-1)
      if (last !== undefined)
        heads.set(
          taskId,
          last.status === "read" ? last.entry.entryId : last.entryId,
        )
      for (const item of attempted) {
        if (item.status !== "read") continue
        content.push(...item.entry.content)
        for (const digest of item.entry.content)
          if (item.content.get(digest) === undefined) missing.push(digest)
        const reply = decodeAttemptReply(
          item.content.get(item.entry.content[0] ?? ""),
        )
        if (Option.isNone(reply)) continue
        replies.push({
          taskId,
          entryId: item.entry.entryId,
          at: item.entry.authoredAt,
          text: reply.value.settlement.terminalOutcome.summary,
        })
      }
    }
    return { replies, heads, missing, content }
  })
}

function personReader(personId: string) {
  return { kind: "person" as const, personId }
}

export function transcriptSourceOf(input: {
  readonly taskId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const reader = personReader(input.personId)
    const read = yield* threadRead({ taskId: input.taskId, reader })
    const { replies } = yield* repliesAfter({
      reader,
      spaceId: read.place.spaceId,
      tasks: read.thread.tasks,
      after: new Map(),
    })
    const source: TranscriptSource = { items: read.thread.items, replies }
    return source
  })
}

export function transcriptMarkedOf(input: {
  readonly taskId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const reader = personReader(input.personId)
    const read = yield* threadRead({ taskId: input.taskId, reader })
    const { replies, heads, missing, content } = yield* repliesAfter({
      reader,
      spaceId: read.place.spaceId,
      tasks: read.thread.tasks,
      after: new Map(),
    })
    const items = read.thread.items
    const order = conversationOrderOf(items, items)
    const source: TranscriptSource = { items, replies }
    const mark: TranscriptMark | undefined =
      order === undefined
        ? undefined
        : {
            spaceId: read.place.spaceId,
            tasks: read.thread.tasks,
            cursor: read.cursor,
            replies: heads,
            replyContent: new Set(content),
            order,
            last: items.at(-1)?.entry,
          }
    return { source, mark, missing }
  })
}

function sameTasks(left: ReadonlyArray<string>, right: ReadonlyArray<string>) {
  return (
    left.length === right.length &&
    left.every((taskId, at) => taskId === right[at])
  )
}

export function transcriptMarkedAfter(input: {
  readonly taskId: string
  readonly personId: string
  readonly mark: TranscriptMark
}) {
  return Effect.gen(function* () {
    const reader = personReader(input.personId)
    const read = yield* threadReadAfter({
      taskId: input.taskId,
      reader,
      cursor: input.mark.cursor,
    })
    if (
      read.place.spaceId !== input.mark.spaceId ||
      !sameTasks(read.thread.tasks, input.mark.tasks)
    )
      return undefined
    const fresh = read.thread.items.filter(
      (item) => !input.mark.order.ids.has(item.entry.entryId),
    )
    const items: ReadonlyArray<ConversationItem> | undefined =
      fresh.length === 0
        ? []
        : orderedAfter(input.mark.order, input.mark.last, fresh)
    if (items === undefined) return undefined
    const { replies, heads, missing, content } = yield* repliesAfter({
      reader,
      spaceId: read.place.spaceId,
      tasks: read.thread.tasks,
      after: input.mark.replies,
    })
    noteOrdered(input.mark.order, items)
    for (const digest of content) input.mark.replyContent.add(digest)
    const source: TranscriptSource = { items, replies }
    const mark: TranscriptMark = {
      ...input.mark,
      cursor: read.cursor,
      replies: heads,
      last: items.at(-1)?.entry ?? input.mark.last,
    }
    return { source, mark, missing }
  })
}
