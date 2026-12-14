import type { JobItem, JobPage } from "#outer/conversation/job-transcript"
import { Struct } from "effect"
import { withoutHarnessEchoes } from "#outer/conversation/harness-echoes"
import { and, eq, inArray } from "drizzle-orm"
import {
  outerRecords,
  RECORD_PENDING_POSITION,
} from "#outer/lead/records-schema"
import {
  TASK_TRANSCRIPT_PAGE,
  TASK_TRANSCRIPT_SCHEMA_VERSION,
  type TaskTranscript,
  type TaskTranscriptItem,
} from "@outer/gate/contracts/task-transcript"
import { type TaskReader, taskTurnFor } from "@outer/gate/contracts/task"
import { Clock, Data, Effect, Option, Schema, type Types } from "effect"
import { LeadConnections } from "#outer/lead/lead-connections"
import { leadOwnerOfId } from "#outer/lead/lead-owner-of-id"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  type ConversationItem,
  type ConversationPlace,
  ConversationReader,
  orderConversation,
  type ConversationThread,
  conversationItemTaskId,
  type ThreadCursor,
  journalEntryEvidenceRef,
  journalEntryIdOf,
  seenTurnKey,
  shownConversationItem,
  THREAD_WAITING_REF_CHARS,
  THREAD_WAITING_TURNS,
  threadWaitingRef,
  type ThreadMark,
  type ThreadWaitingTurn,
  type ThreadSummary,
} from "#outer/conversation/conversation-reader"
import { isReactionTurn } from "#outer/conversation/reaction-turn"
import {
  journalSnapshotBehind,
  onJournalSubjectForgotten,
} from "#outer/journal/journal-read-cache"
import type { JournalHistoryReader } from "#outer/journal/read"
import {
  notTakenShownTurns,
  outboundTurnItems,
} from "#outer/journal/person-turn-outbound"
import * as Base64Url from "effect/encoding/Base64Url"

type Lookup<V> = Pick<ReadonlyMap<string, V>, "get" | "has">

type Joined = {
  readonly showProgram?: boolean
  readonly turnOfEntry: Lookup<string>
  readonly deliveredAs: Lookup<string>
  readonly quotable: Lookup<string>
  readonly seenTurns: Lookup<string | null>
  readonly sendingTurns: ReadonlySet<string> | undefined
}

function layered<V>(first: Lookup<V>, then: Lookup<V>) {
  return {
    get: (key: string) => (first.has(key) ? first.get(key) : then.get(key)),
    has: (key: string) => first.has(key) || then.has(key),
  } satisfies Lookup<V>
}

function sendKey(taskId: string, toolCallId: string) {
  return JSON.stringify([taskId, toolCallId])
}

const UNJOINED: Joined = {
  turnOfEntry: new Map(),
  deliveredAs: new Map(),
  quotable: new Map(),
  seenTurns: new Map(),
  sendingTurns: undefined,
}

export function transcriptItemOf(
  item: Exclude<ConversationItem, { readonly kind: "delivered" }>,
) {
  return viewItem(item, UNJOINED)
}

function viewItem(
  item: Exclude<ConversationItem, { readonly kind: "delivered" }>,
  joined: Joined,
): TaskTranscriptItem {
  const taskId = conversationItemTaskId(item)
  const entry = {
    entryRef: journalEntryEvidenceRef({
      taskId,
      entryId: item.entry.entryId,
    }),
    taskId,
    authoredAt: item.entry.authoredAt,
    summary: item.summary,
  }
  switch (item.kind) {
    case "turn": {
      const seenKey = seenTurnKey(taskId, item.value.turnId)
      const seenAt = joined.seenTurns.get(seenKey)
      const turn: Types.Mutable<
        Extract<TaskTranscriptItem, { readonly kind: "turn" }>
      > = {
        kind: "turn",
        ...entry,
        turnId: item.value.turnId,
        turn: item.turn,
        seen: joined.seenTurns.has(seenKey),
      }
      if (seenAt) turn.seenAt = seenAt
      if (!turn.seen && joined.sendingTurns?.has(item.entry.entryId) === true)
        turn.delivery = { state: "sending" }
      if (item.entry.author.kind === "person")
        turn.person = item.entry.author.person
      return turn
    }
    case "reaction":
      return {
        ...item.value,
        ...entry,
        kind: "reaction",
        ...(item.entry.author.kind === "person"
          ? { person: item.entry.author.person }
          : {}),
        messageId:
          item.value.destination.kind === "conversation"
            ? journalEntryEvidenceRef({ taskId, entryId: item.value.messageId })
                .evidenceId
            : item.value.messageId,
      }
    case "message":
      return {
        kind: "message",
        ...entry,
        attemptId: item.value.attemptId,
        toolCallId: item.value.toolCallId,
        destination: item.value.destination,
        replyTo:
          item.value.replyTo !== null &&
          item.value.destination.kind === "conversation"
            ? (joined.quotable.get(item.value.replyTo) ?? item.value.replyTo)
            : item.value.replyTo,
        answersTurnId:
          item.entry.causes
            .map((cause) => joined.turnOfEntry.get(cause.factId))
            .find((turnId) => turnId !== undefined) ?? null,
        request: item.value.request,
        files: item.value.files,
        attached: item.files.map((file) => ({
          name: file.name,
          mediaType: file.mediaType,
          sizeBytes: file.sizeBytes,
          sha256: file.sha256,
        })),
        text: item.content?.text ?? null,
        ...(item.content?.links === undefined || item.content.links.length === 0
          ? {}
          : { links: item.content.links }),
        platformMessageId:
          joined.deliveredAs.get(
            sendKey(item.value.taskId, item.value.toolCallId),
          ) ?? null,
      }
    case "model_call":
      return {
        kind: "model_call",
        ...entry,
        attemptId: item.value.attemptId,
        turnIndex: item.value.turnIndex,
        usage: item.value.usage,
        response: item.response,
      }
    case "tool_call":
      return {
        kind: "tool_call",
        ...entry,
        attemptId: item.value.attemptId,
        toolCallId: item.value.toolCallId,
        name: item.value.name,
        status: item.value.status,
        disposition: item.value.disposition,
        durationMs: item.value.durationMs,
        inputs: item.inputs,
        outputs:
          !joined.showProgram && item.outputs?.program
            ? Struct.omit(item.outputs, ["program"])
            : item.outputs,
      }
    case "rewound":
      return {
        kind: "rewound",
        ...entry,
        parentTaskId: item.value.boundary.parentTaskId,
      }
  }
  return item satisfies never
}

const waitingRefsPattern = new RegExp(
  `^(?:[0-9a-f]{${THREAD_WAITING_REF_CHARS}}){0,${THREAD_WAITING_TURNS}}$`,
  "u",
)

const streamCursorFields = {
  streams: Schema.Record(Schema.String, Schema.String),
  marks: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
}

const ThreadCursorSchema = Schema.Struct({
  ...streamCursorFields,
  jobs: Schema.optional(Schema.Struct(streamCursorFields)),
  sent: Schema.NullOr(
    Schema.Struct({ authoredAt: Schema.String, entryId: Schema.String }),
  ),
  unseen: Schema.optional(
    Schema.String.check(Schema.isPattern(waitingRefsPattern)),
  ),
})

function waitingRefsOf(cursor: TranscriptCursor) {
  const packed = cursor.unseen ?? ""
  return Array.from(
    { length: packed.length / THREAD_WAITING_REF_CHARS },
    (_, at) =>
      packed.slice(
        at * THREAD_WAITING_REF_CHARS,
        (at + 1) * THREAD_WAITING_REF_CHARS,
      ),
  )
}

type TranscriptCursor = typeof ThreadCursorSchema.Type

const ThreadCursorJson = Schema.fromJsonString(ThreadCursorSchema)

export class ThreadCursorInvalid extends Data.TaggedError(
  "ThreadCursorInvalid",
)<{ readonly message: string }> {}

const EarlierCursorJson = Schema.fromJsonString(
  Schema.Struct({ before: Schema.String }),
)

function encodeEarlier(entryId: string) {
  return Schema.encodeEffect(EarlierCursorJson)({ before: entryId }).pipe(
    Effect.map(Base64Url.encode),
  )
}

function decodeEarlier(before: string) {
  return Effect.fromResult(Base64Url.decodeString(before)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(EarlierCursorJson)),
    Effect.map((cursor) => cursor.before),
    Effect.mapError(
      () =>
        new ThreadCursorInvalid({
          message:
            "cursor_invalid: before is not a cursor this thread returned.",
        }),
    ),
  )
}

type TranscriptWindow = {
  readonly before: string | undefined
  readonly limit: number
}

const positionsOf = (entryIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (entryIds.length === 0) return new Map<string, number>()
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({
        recordId: outerRecords.recordId,
        position: outerRecords.position,
      })
      .from(outerRecords)
      .where(inArray(outerRecords.recordId, [...new Set(entryIds)]))
      .all()
    return new Map(rows.map((row) => [row.recordId, row.position]))
  })

const streamMarksOf = (streams: Readonly<Record<string, string>>) =>
  positionsOf(Object.values(streams)).pipe(
    Effect.map((positions) =>
      Object.fromEntries(
        Object.entries(streams).flatMap(([subject, entryId]) => {
          const position = positions.get(entryId)
          return position === undefined || position >= RECORD_PENDING_POSITION
            ? []
            : [[subject, position] as const]
        }),
      ),
    ),
  )

const marksStillInPlace = (
  cursor: Pick<TranscriptCursor, "streams" | "marks">,
) =>
  Effect.gen(function* () {
    const marks = Object.entries(cursor.marks ?? {})
    if (marks.length === 0) return yield* Effect.void
    const positions = yield* positionsOf(
      marks.flatMap(([subject]) => {
        const entryId = cursor.streams[subject]
        return entryId === undefined ? [] : [entryId]
      }),
    )
    for (const [subject, mark] of marks) {
      const entryId = cursor.streams[subject]
      if (entryId !== undefined && positions.get(entryId) !== mark)
        return yield* new ThreadCursorInvalid({
          message:
            "cursor_invalid: the thread was put in a new order since this cursor (its lead changed); read it again whole.",
        })
    }
    return yield* Effect.void
  })

const stillInPlace = (cursor: TranscriptCursor) =>
  cursor.jobs === undefined
    ? marksStillInPlace(cursor)
    : marksStillInPlace(cursor).pipe(
        Effect.andThen(marksStillInPlace(cursor.jobs)),
      )

function decodeCursor(after: string) {
  return Effect.fromResult(Base64Url.decodeString(after)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ThreadCursorJson)),
    Effect.mapError(
      () =>
        new ThreadCursorInvalid({
          message:
            "cursor_invalid: after is not a cursor this thread returned.",
        }),
    ),
  )
}

type TurnItem = Extract<ConversationItem, { readonly kind: "turn" }>
type MessageItem = Extract<ConversationItem, { readonly kind: "message" }>

type Revisited = {
  readonly items: ReadonlyArray<TurnItem | MessageItem>
  readonly referenced: ReadonlyArray<ConversationItem>
  readonly taken: ReadonlyMap<string, string | null>
  readonly waiting: ReadonlyArray<ThreadWaitingTurn>
}

type ItemsIndex = {
  readonly shown: ReadonlyArray<ConversationItem>
  readonly shownAt: ReadonlyMap<string, number>
  readonly heads: ReadonlyMap<string, string>
  readonly turnOfEntry: ReadonlyMap<string, string>
  readonly quotable: ReadonlyMap<string, string>
  readonly deliveredAs: ReadonlyMap<string, string>
}

const itemsIndexes = new WeakMap<ReadonlyArray<ConversationItem>, ItemsIndex>()

function itemsIndexOf(items: ReadonlyArray<ConversationItem>): ItemsIndex {
  const known = itemsIndexes.get(items)
  if (known !== undefined) return known
  const shown = withoutHarnessEchoes(items).filter(shownConversationItem)
  const heads = new Map<string, string>()
  const turnOfEntry = new Map<string, string>()
  const quotable = new Map<string, string>()
  const deliveredAs = new Map<string, string>()
  for (const item of items) {
    if (item.entry.group === "conversation")
      heads.set(item.entry.subject, item.entry.entryId)
    if (item.kind === "delivered") {
      deliveredAs.set(
        sendKey(item.value.taskId, item.value.toolCallId),
        item.value.platformMessageId,
      )
      continue
    }
    if (item.kind !== "turn" && item.kind !== "message") continue
    const evidenceId = journalEntryEvidenceRef({
      taskId: conversationItemTaskId(item),
      entryId: item.entry.entryId,
    }).evidenceId
    quotable.set(item.entry.entryId, evidenceId)
    if (item.kind === "turn") {
      turnOfEntry.set(item.entry.entryId, item.value.turnId)
      quotable.set(item.value.turnId, evidenceId)
    }
  }
  const made = {
    shown,
    shownAt: new Map(shown.map((item, at) => [item.entry.entryId, at])),
    heads,
    turnOfEntry,
    quotable,
    deliveredAs,
  }
  itemsIndexes.set(items, made)
  return made
}

type ItemsWaiting = {
  readonly seenTurns: ReadonlyMap<string, string | null>
  readonly seen: ReadonlySet<string>
  readonly unseen: ReadonlyArray<readonly [string, ThreadWaitingTurn]>
  readonly unseenAt: ReadonlyMap<string, number>
}

const itemsWaiting = new WeakMap<
  ReadonlyArray<ConversationItem>,
  ItemsWaiting
>()

function itemsWaitingOf(thread: ConversationThread): ItemsWaiting {
  const known = itemsWaiting.get(thread.items)
  if (known !== undefined && known.seenTurns === thread.seenTurns) return known
  const seen = new Set<string>()
  const unseen: Array<readonly [string, ThreadWaitingTurn]> = []
  const unseenAt = new Map<string, number>()
  for (const item of thread.items)
    if (item.kind === "turn" && !isReactionTurn(item.turn)) {
      const key = seenTurnKey(item.value.taskId, item.value.turnId)
      if (thread.seenTurns.has(key)) {
        seen.add(key)
        continue
      }
      const turn = {
        taskId: item.value.taskId,
        turnId: item.value.turnId,
        entryId: item.entry.entryId,
      }
      const at = unseenAt.get(key)
      if (at === undefined) {
        unseenAt.set(key, unseen.length)
        unseen.push([key, turn])
      } else unseen[at] = [key, turn]
    }
  const made = { seenTurns: thread.seenTurns, seen, unseen, unseenAt }
  itemsWaiting.set(thread.items, made)
  return made
}

function nextCursor(input: {
  readonly thread: ConversationThread
  readonly after: TranscriptCursor | undefined
  readonly revisited: Revisited
}): TranscriptCursor {
  const streams = new Map(Object.entries(input.after?.streams ?? {}))
  const heads = input.thread.streamHeads
  if (heads === undefined) {
    for (const [subject, entryId] of itemsIndexOf(input.thread.items).heads)
      if (input.thread.tasks.includes(subject)) streams.set(subject, entryId)
  } else for (const [subject, entryId] of heads) streams.set(subject, entryId)
  const fromItems = itemsWaitingOf(input.thread)
  const before = new Map(
    input.revisited.waiting.flatMap((turn) => {
      const key = seenTurnKey(turn.taskId, turn.turnId)
      return input.revisited.taken.has(key) ? [] : [[key, turn] as const]
    }),
  )
  for (const turn of input.thread.earlierWaiting ?? [])
    before.set(seenTurnKey(turn.taskId, turn.turnId), turn)
  const newest: Array<ThreadWaitingTurn> = []
  for (
    let at = fromItems.unseen.length - 1;
    at >= 0 && newest.length < THREAD_WAITING_TURNS;
    at -= 1
  ) {
    const [key, turn] = fromItems.unseen[at] ?? []
    if (key !== undefined && turn !== undefined && !before.has(key))
      newest.push(turn)
  }
  const kept = [...before].flatMap(([key, turn]) => {
    if (fromItems.seen.has(key)) return []
    const at = fromItems.unseenAt.get(key)
    return [at === undefined ? turn : (fromItems.unseen[at]?.[1] ?? turn)]
  })
  const unseen = [...kept, ...newest.toReversed()]
    .slice(-THREAD_WAITING_TURNS)
    .map((turn) => threadWaitingRef(turn.entryId))
    .join("")
  return {
    streams: Object.fromEntries(streams),
    sent: input.thread.sent,
    ...(unseen.length === 0 ? {} : { unseen }),
  }
}

function windowOf(
  revisited: ReadonlyArray<ConversationItem>,
  items: ReadonlyArray<ConversationItem>,
  window: TranscriptWindow | undefined,
  olderShown: boolean,
  jobs: ReadonlyArray<JobItem> = [],
) {
  const index =
    revisited.length === 0 && window !== undefined
      ? itemsIndexOf(items)
      : undefined
  const conversation =
    index?.shown ??
    withoutHarnessEchoes([...revisited, ...items]).filter(shownConversationItem)
  const shown =
    jobs.length === 0
      ? conversation
      : orderConversation([...conversation, ...jobs])
  if (window === undefined) return { items: shown, earlier: undefined }
  const end =
    window.before === undefined
      ? shown.length
      : index === undefined || jobs.length > 0
        ? shown.findIndex((item) => item.entry.entryId === window.before)
        : (index.shownAt.get(window.before) ?? -1)
  if (end < 0) return undefined
  const start = Math.max(0, end - window.limit)
  return {
    items: shown.slice(start, end),
    earlier: start > 0 || olderShown ? shown[start]?.entry.entryId : undefined,
  }
}

function taskTranscriptOf(input: {
  readonly showProgram: boolean
  readonly rootId: string
  readonly taskId: string
  readonly thread: ConversationThread
  readonly threads: ReadonlyArray<ThreadSummary>
  readonly revisited: Revisited
  readonly cursor: string
  readonly shown: ReadonlyArray<ConversationItem | JobItem>
  readonly earlier: string | undefined
  readonly sendingTurns: ReadonlySet<string>
}): TaskTranscript {
  const kept = itemsIndexOf(input.thread.items)
  const added = itemsIndexOf([
    ...input.revisited.referenced,
    ...input.revisited.items,
  ])
  const turnOfEntry = layered(kept.turnOfEntry, added.turnOfEntry)
  const quotable = layered(kept.quotable, added.quotable)
  const deliveredAs = layered(kept.deliveredAs, added.deliveredAs)
  const seenTurns = layered(input.revisited.taken, input.thread.seenTurns)
  return {
    schemaVersion: TASK_TRANSCRIPT_SCHEMA_VERSION,
    rootId: input.rootId,
    taskId: input.taskId,
    anchor: input.thread.anchor,
    tasks: input.thread.tasks,
    resolved: input.thread.resolved,
    items: input.shown.flatMap((item) =>
      item.kind === "delivered"
        ? []
        : item.kind === "job"
          ? [
              {
                ...item.value,
                entryRef: journalEntryEvidenceRef({
                  taskId: item.value.taskId,
                  entryId: item.entry.entryId,
                }),
              },
            ]
          : [
              viewItem(item, {
                showProgram: input.showProgram,
                turnOfEntry,
                deliveredAs,
                quotable,
                seenTurns,
                sendingTurns: input.sendingTurns,
              }),
            ],
    ),
    threads: input.threads,
    cursor: input.cursor,
    ...(input.earlier === undefined ? {} : { earlier: input.earlier }),
  }
}

function revisit(input: {
  readonly place: ConversationPlace
  readonly thread: ConversationThread
  readonly after: TranscriptCursor
  readonly reader: JournalHistoryReader
}) {
  return Effect.gen(function* () {
    const conversations = yield* ConversationReader
    const held = new Set(input.thread.items.map((item) => item.entry.entryId))
    const refs = waitingRefsOf(input.after)
    const waiting =
      refs.length === 0
        ? []
        : yield* conversations.waitingTurns({
            place: input.place,
            tasks: input.thread.tasks,
            refs,
          })
    const taken =
      waiting.length === 0
        ? new Map<string, string | null>()
        : yield* conversations.takenTurns({
            tasks: [...new Set(waiting.map((turn) => turn.taskId))],
            turnIds: waiting.map((turn) => turn.turnId),
          })
    const turns = yield* Effect.forEach(
      waiting.filter((turn) =>
        taken.has(seenTurnKey(turn.taskId, turn.turnId)),
      ),
      (turn) => conversations.turn(turn),
    )
    const delivered = yield* Effect.forEach(
      input.thread.items.flatMap((item) =>
        item.kind === "delivered"
          ? [{ taskId: item.value.taskId, toolCallId: item.value.toolCallId }]
          : [],
      ),
      (send) => conversations.messageSent(send),
    )
    const revisited = [...turns, ...delivered].filter(
      (item): item is TurnItem | MessageItem =>
        item !== undefined && !held.has(item.entry.entryId),
    )
    const known = new Set([
      ...held,
      ...revisited.map((item) => item.entry.entryId),
    ])
    const references = [
      ...new Set(
        [...input.thread.items, ...revisited].flatMap((item) =>
          item.kind === "message"
            ? [
                ...item.entry.causes.map((cause) => cause.factId),
                ...(item.value.replyTo === null ? [] : [item.value.replyTo]),
              ]
            : [],
        ),
      ),
    ].filter(
      (entryId) => !known.has(entryId) && journalEntryIdOf(entryId) === null,
    )
    const referenced = (yield* Effect.forEach(references, (entryId) =>
      conversations.entry({ reader: input.reader, entryId }),
    )).filter((item): item is ConversationItem => item !== null)
    const found = new Set([
      ...known,
      ...referenced.map((item) => item.entry.entryId),
    ])
    const quoted = [...input.thread.items, ...revisited].flatMap((item) =>
      item.kind === "message" &&
      item.value.replyTo !== null &&
      !found.has(item.value.replyTo) &&
      journalEntryIdOf(item.value.replyTo) === null
        ? [item.value.replyTo]
        : [],
    )
    const quotedTurns = yield* Effect.forEach(
      [...new Set(quoted)].flatMap((turnId) =>
        input.thread.tasks.map((taskId) => ({ taskId, turnId })),
      ),
      (turn) => conversations.turn(turn),
    )
    return {
      items: revisited,
      referenced: [
        ...referenced,
        ...quotedTurns.filter((item): item is TurnItem => item !== undefined),
      ],
      taken,
      waiting,
    } satisfies Revisited
  })
}

const THREADS_KEPT = 16
const THREAD_ITEMS_KEPT = 65_536
const THREAD_KEPT_MS = 300_000
const THREAD_IDLE_MS = 60_000

type KeptThread = {
  mark: ThreadMark
  readonly keptAt: number
  thread: ConversationThread
  usedAt: number
}

const keptThreads = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Map<string, KeptThread>
>()

onJournalSubjectForgotten((database) => {
  keptThreads.get(database.db)?.clear()
})

function keptThreadsOf(database: SqliteGatewayDatabaseService["db"]) {
  const held = keptThreads.get(database)
  if (held !== undefined) return held
  const made = new Map<string, KeptThread>()
  keptThreads.set(database, made)
  return made
}

function evictThreads(kept: Map<string, KeptThread>, now: number) {
  for (const [key, held] of kept)
    if (
      now - held.keptAt > THREAD_KEPT_MS ||
      now - held.usedAt > THREAD_IDLE_MS
    )
      kept.delete(key)
  let items = 0
  for (const held of kept.values()) items += held.thread.items.length
  for (const [key, held] of kept) {
    if (kept.size <= THREADS_KEPT && items <= THREAD_ITEMS_KEPT) break
    kept.delete(key)
    items -= held.thread.items.length
  }
}

function readerKey(taskId: string, reader: JournalHistoryReader) {
  return JSON.stringify([
    taskId,
    reader.kind,
    reader.kind === "person" ? reader.personId : reader.taskId,
  ])
}

function shownTurnsIn(
  thread: ConversationThread,
  window: TranscriptWindow | undefined,
) {
  if (window === undefined) return []
  const { shown, shownAt } = itemsIndexOf(thread.items)
  const end =
    window.before === undefined
      ? shown.length
      : (shownAt.get(window.before) ?? -1)
  return shown
    .slice(Math.max(0, end - window.limit), Math.max(0, end))
    .flatMap((item) =>
      item.kind === "turn" &&
      !thread.seenTurns.has(seenTurnKey(item.value.taskId, item.value.turnId))
        ? [item.value.turnId]
        : [],
    )
}

function newlyTaken(input: {
  readonly thread: ConversationThread
  readonly tasks: ReadonlyArray<string>
  readonly window: TranscriptWindow | undefined
}) {
  return Effect.gen(function* () {
    const conversations = yield* ConversationReader
    const taken = new Map<string, string | null>()
    const take = (turnIds: ReadonlyArray<string>) =>
      turnIds.length === 0
        ? Effect.void
        : conversations.takenTurns({ tasks: input.tasks, turnIds }).pipe(
            Effect.map((found) => {
              for (const [key, at] of found) taken.set(key, at)
            }),
          )
    yield* take(shownTurnsIn(input.thread, input.window))
    const unseen = itemsWaitingOf(input.thread).unseen
    let confirmed = 0
    for (
      let end = unseen.length;
      end > 0 && confirmed < THREAD_WAITING_TURNS;
      end -= THREAD_WAITING_TURNS
    ) {
      const chunk = unseen.slice(Math.max(0, end - THREAD_WAITING_TURNS), end)
      yield* take(chunk.map(([, turn]) => turn.turnId))
      confirmed += chunk.filter(([key]) => !taken.has(key)).length
    }
    return taken
  })
}

function sameTasks(left: ReadonlyArray<string>, right: ReadonlyArray<string>) {
  return (
    left.length === right.length &&
    left.every((taskId, at) => taskId === right[at])
  )
}

function wholeThread(input: {
  readonly taskId: string
  readonly reader: JournalHistoryReader
  readonly place: ConversationPlace
  readonly window?: TranscriptWindow | undefined
}) {
  return Effect.gen(function* () {
    const conversations = yield* ConversationReader
    const database = yield* SqliteGatewayDatabase
    const behind = yield* journalSnapshotBehind(database)
    const now = yield* Clock.currentTimeMillis
    const kept = keptThreadsOf(database.db)
    evictThreads(kept, now)
    const key = readerKey(input.taskId, input.reader)
    const held = kept.get(key)
    const current =
      behind || held === undefined
        ? undefined
        : yield* conversations.thread(input.taskId)
    const holding =
      held === undefined ||
      current === undefined ||
      !sameTasks(current.tasks, held.thread.tasks)
        ? undefined
        : yield* conversations.threadMarkHolds({
            spaceId: input.place.spaceId,
            tasks: current.tasks,
            mark: held.mark,
          })
    if (held !== undefined && current !== undefined && holding !== undefined) {
      held.mark = holding
      const taken = yield* newlyTaken({
        thread: held.thread,
        tasks: current.tasks,
        window: input.window,
      })
      held.thread = {
        ...held.thread,
        resolved: current.resolved,
        seenTurns:
          taken.size === 0
            ? held.thread.seenTurns
            : new Map([...held.thread.seenTurns, ...taken]),
      }
      held.usedAt = now
      kept.delete(key)
      kept.set(key, held)
      return held.thread
    }
    const tasks = (yield* conversations.thread(input.taskId)).tasks
    const mark = behind
      ? undefined
      : yield* conversations.threadMark({ spaceId: input.place.spaceId, tasks })
    const thread = yield* conversations.threadConversation({
      taskId: input.taskId,
      reader: input.reader,
    })
    if (mark !== undefined && sameTasks(tasks, thread.tasks)) {
      kept.delete(key)
      kept.set(key, { mark, keptAt: now, usedAt: now, thread })
      evictThreads(kept, now)
    }
    return thread
  })
}

function streamCursorOf(
  thread: ConversationThread,
  held: ThreadCursor | undefined,
): ThreadCursor {
  const streams = new Map(Object.entries(held?.streams ?? {}))
  for (const [subject, entryId] of thread.streamHeads ??
    itemsIndexOf(thread.items).heads)
    if (thread.tasks.includes(subject)) streams.set(subject, entryId)
  return { streams: Object.fromEntries(streams), sent: thread.sent }
}

export function threadRead(input: {
  readonly taskId: string
  readonly reader: JournalHistoryReader
}) {
  return Effect.gen(function* () {
    const conversations = yield* ConversationReader
    const place = yield* conversations.placeOfTask(input.taskId)
    const thread = yield* wholeThread({ ...input, place })
    return { place, thread, cursor: streamCursorOf(thread, undefined) }
  })
}

export function threadReadAfter(input: {
  readonly taskId: string
  readonly reader: JournalHistoryReader
  readonly cursor: ThreadCursor
}) {
  return Effect.gen(function* () {
    const conversations = yield* ConversationReader
    const place = yield* conversations.placeOfTask(input.taskId)
    const thread = yield* conversations.threadConversation({
      taskId: input.taskId,
      reader: input.reader,
      after: input.cursor,
    })
    return { place, thread, cursor: streamCursorOf(thread, input.cursor) }
  })
}

export function taskThreads(input: {
  readonly taskId: string
  readonly reader: JournalHistoryReader
  readonly taskIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const conversations = yield* ConversationReader
    const wanted = new Set(input.taskIds)
    return yield* conversations.threadsOf({
      tasks: (yield* conversations.thread(input.taskId)).tasks,
      reader: input.reader,
      only: (head) => wanted.has(head.taskId),
    })
  })
}

function itemFor(
  item: TaskTranscriptItem,
  reader: TaskReader,
): TaskTranscriptItem {
  if (item.kind !== "turn" || item.turn === null) return item
  const turn = taskTurnFor(item.turn, reader)
  return turn === item.turn ? item : { ...item, turn, summary: "" }
}

export function taskTranscript(input: {
  readonly taskId: string
  readonly reader: JournalHistoryReader
  readonly after?: string | undefined
  readonly page?:
    | { readonly before?: string | undefined; readonly limit?: number }
    | undefined
  readonly threads?: ReadonlyArray<string> | undefined
  readonly readFor?: TaskReader
  readonly includeJobs?: boolean
}) {
  return Effect.gen(function* () {
    const conversations = yield* ConversationReader
    if (input.after !== undefined && input.page?.before !== undefined)
      return yield* new ThreadCursorInvalid({
        message:
          "cursor_invalid: a thread is read after one cursor or before another, not both.",
      })
    const after =
      input.after === undefined
        ? undefined
        : yield* decodeCursor(input.after).pipe(Effect.tap(stillInPlace))
    const window: TranscriptWindow | undefined =
      input.page === undefined || after !== undefined
        ? undefined
        : {
            before:
              input.page.before === undefined
                ? undefined
                : yield* decodeEarlier(input.page.before),
            limit: input.page.limit ?? TASK_TRANSCRIPT_PAGE,
          }
    const place = yield* conversations.placeOfTask(input.taskId)
    const tail =
      window === undefined
        ? undefined
        : yield* conversations.threadTail({
            taskId: input.taskId,
            reader: input.reader,
            before: window.before,
            limit: window.limit,
          })
    const thread =
      window === undefined
        ? yield* conversations.threadConversation({
            taskId: input.taskId,
            reader: input.reader,
            after,
          })
        : (tail?.thread ??
          (yield* wholeThread({
            taskId: input.taskId,
            reader: input.reader,
            place,
            window,
          })))
    const revisited: Revisited =
      after === undefined
        ? {
            items: [],
            referenced: tail?.referenced ?? [],
            taken: new Map(),
            waiting: [],
          }
        : yield* revisit({ place, thread, after, reader: input.reader })
    const jobs =
      (input.readFor === "person" || input.includeJobs === true) &&
      input.reader.kind === "person" &&
      place.owner.kind === "context_identity" &&
      place.owner.contextIdentityId === input.reader.personId
        ? yield* conversations.jobPage({
            personId: input.reader.personId,
            tasks: thread.tasks,
            spaceId: place.spaceId,
            after: after?.jobs?.streams,
          })
        : undefined
    const named = input.threads
    const anchoredTo =
      named === undefined
        ? undefined
        : new Set(
            (
              windowOf(
                revisited.items,
                thread.items,
                window,
                tail?.olderShown ?? false,
                jobs?.items,
              )?.items ?? []
            ).flatMap((item) =>
              item.kind === "turn"
                ? [JSON.stringify([item.value.taskId, item.value.turnId])]
                : [],
            ),
          )
    const threads = yield* conversations.threadsOf({
      tasks: thread.tasks,
      reader: input.reader,
      only:
        named === undefined || anchoredTo === undefined
          ? undefined
          : (head) =>
              named.includes(head.taskId) ||
              (head.anchor !== null &&
                anchoredTo.has(
                  JSON.stringify([head.anchor.taskId, head.anchor.turnId]),
                )),
    })
    const read = yield* transcriptOfThread({
      jobs,
      showProgram:
        input.readFor === "person" &&
        input.reader.kind === "person" &&
        place.owner.kind === "context_identity" &&
        place.owner.contextIdentityId === input.reader.personId,
      rootId: place.rootId,
      taskId: input.taskId,
      thread,
      threads,
      revisited,
      after,
      window,
      olderShown: tail?.olderShown ?? false,
    })
    const transcript = {
      ...read,
      items: read.items.map((item) => itemFor(item, input.readFor ?? "person")),
    }
    if (input.reader.kind !== "person" || window?.before !== undefined)
      return transcript
    const shownTurns = new Set(
      transcript.items.flatMap((item) =>
        item.kind === "turn" ? [item.turnId] : [],
      ),
    )
    const outbound = yield* outboundTurnItems({
      personId: input.reader.personId,
      tasks: thread.tasks,
      shownTurns,
    })
    const notTaken = yield* notTakenShownTurns({
      personId: input.reader.personId,
      tasks: thread.tasks,
      shownTurns,
    })
    const items =
      notTaken.size === 0
        ? transcript.items
        : transcript.items.map((item) => {
            if (item.kind !== "turn") return item
            const reason = notTaken.get(item.turnId)
            return reason === undefined
              ? item
              : {
                  ...item,
                  summary: `Not taken: ${reason}`,
                  delivery: { state: "not_sent" as const, reason },
                }
          })
    return outbound.length === 0 && notTaken.size === 0
      ? transcript
      : { ...transcript, items: [...items, ...outbound] }
  })
}

function transcriptOfThread(input: {
  readonly jobs: JobPage | undefined
  readonly showProgram: boolean
  readonly rootId: string
  readonly taskId: string
  readonly thread: ConversationThread
  readonly threads: ReadonlyArray<ThreadSummary>
  readonly revisited: Revisited
  readonly after: TranscriptCursor | undefined
  readonly window: TranscriptWindow | undefined
  readonly olderShown: boolean
}) {
  return Effect.gen(function* () {
    const { thread, revisited } = input
    const next = nextCursor({ thread, after: input.after, revisited })
    const jobHeads = input.jobs?.heads
    const cursor = Base64Url.encode(
      yield* Schema.encodeEffect(ThreadCursorJson)({
        ...next,
        marks: yield* streamMarksOf(next.streams),
        ...(jobHeads && Object.keys(jobHeads).length > 0
          ? {
              jobs: {
                streams: jobHeads,
                marks: yield* streamMarksOf(jobHeads),
              },
            }
          : {}),
      }),
    )
    const shown = windowOf(
      revisited.items,
      thread.items,
      input.window,
      input.olderShown,
      input.jobs?.items,
    )
    if (shown === undefined)
      return yield* new ThreadCursorInvalid({
        message:
          "cursor_invalid: before names no item of this thread, so it is not a cursor this thread returned.",
      })
    const turnEntries = shown.items.flatMap((item) =>
      item.kind === "turn" && item.entry.author.kind === "person"
        ? [item.entry.entryId]
        : [],
    )
    const database = yield* SqliteGatewayDatabase
    const connections = yield* Effect.serviceOption(LeadConnections)
    const pending =
      turnEntries.length === 0 || Option.isNone(connections)
        ? []
        : yield* database.db
            .select({
              recordId: outerRecords.recordId,
              owner: outerRecords.owner,
            })
            .from(outerRecords)
            .where(
              and(
                inArray(outerRecords.recordId, turnEntries),
                eq(outerRecords.state, "pending"),
              ),
            )
            .all()
    const sendingTurns = new Set<string>()
    for (const row of pending) {
      const owner = leadOwnerOfId(row.owner)
      if (
        Option.isSome(owner) &&
        Option.isSome(connections) &&
        !(yield* connections.value.leads(owner.value))
      )
        sendingTurns.add(row.recordId)
    }
    return taskTranscriptOf({
      showProgram: input.showProgram,
      rootId: input.rootId,
      taskId: input.taskId,
      thread,
      threads: input.threads,
      revisited,
      cursor,
      sendingTurns,
      shown: shown.items,
      earlier:
        shown.earlier === undefined
          ? undefined
          : yield* encodeEarlier(shown.earlier),
    })
  })
}
