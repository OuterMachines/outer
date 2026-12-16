import {
  transcriptJobs,
  type JobPage,
  type JobPageRequest,
} from "#outer/conversation/job-transcript"
import { ProgramActivitySchema } from "@outer/gate/contracts/program-activity"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { withoutHarnessEchoes } from "#outer/conversation/harness-echoes"
import {
  type JournalCollectionMark,
  journalCollectionMark,
  type JournalSubjectCounts,
  journalContentCollectedSince,
  journalKindChannel,
  journalSnapshotBehind,
  journalScopeCollections,
  journalSubjectCounts,
  makeJournalReadCache,
  onJournalSubjectForgotten,
} from "#outer/journal/journal-read-cache"
import { makeWeighedCache, type WeighedCache } from "#outer/util/weighed-cache"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { cachedTaskPlace } from "#outer/task/persistence/task-space"
import {
  type MessageFile,
  MessageFileSchema,
  type TurnAttachedFile,
  TurnAttachedFileSchema,
} from "#outer/conversation/turn-attachments"
import {
  type MessageDelivered,
  type ConversationMessageReacted,
  ConversationMessageReactedSchema,
  type PersonMessagePartReacted,
  PersonMessagePartReactedSchema,
  MessageDeliveredSchema,
  type MessageSent,
  type MessageSentContent,
  MessageSentContentSchema,
  MessageSentSchema,
} from "@outer/gate/contracts/message-send"
import {
  FleetEd25519Verifier,
  FleetFactJsonValueSchema,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  type ModelContentPart,
  type ModelJsonObject,
  ModelJsonObjectSchema,
  type ModelToolCall,
  ModelContentPartSchema,
  ModelStopReasonSchema,
  ModelToolCallSchema,
} from "@outer/gate/contracts/model"
import {
  AuthoredSubmissionSchema,
  type TaskRecord,
  type TaskTurn,
  TaskTurnSchema,
} from "@outer/gate/contracts/task"
import { journalDisclosureRestriction } from "@outer/gate/contracts/journal"
import type { TaskEvidenceRef } from "@outer/gate/contracts/task-refs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  directJournalReads,
  type JournalReads,
} from "#outer/journal/journal-reads"
import {
  flushSqliteTransactionBatches,
  SqliteTransactionContext,
} from "#outer/database/sqlite-transaction"
import {
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect"
import {
  outerJournalContent,
  outerRecords,
  RECORD_PENDING_POSITION,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { treeTaskIds } from "#outer/task/persistence/task-tree-presence"
import {
  executionDependencies,
  executionInputs,
} from "#outer/execution-core/schema"
import {
  TASK_THREAD_ANCHOR_KEY,
  type TaskThreadAnchor,
  type TaskThreadForwardedTurn,
  TaskThreadAnchorSchema,
} from "@outer/gate/contracts/task-transcript"
import { FORWARDED_TURN_SOURCE } from "#outer/conversation/turn-text"
import { asWritten } from "#outer/journal/as-written"
import { isReactionTurn } from "#outer/conversation/reaction-turn"
import {
  CONVERSATION_MODEL_CALL,
  CONVERSATION_TOOL_CALL,
  CONVERSATION_TURN,
  conversationTurnKind,
  MESSAGE_DELIVERED,
  MESSAGE_PART_REACTED,
  MESSAGE_REACTED,
  MESSAGE_SENT,
  messagePartReactedKind,
  messageReactedKind,
  conversationModelCallKind,
  messageSentKind,
} from "#outer/conversation/conversation-kinds"
import {
  type ConversationModelCall,
  ConversationModelCallSchema,
  type ConversationToolCall,
  ConversationToolCallSchema,
  type ConversationTurn,
  ConversationTurnSchema,
} from "#outer/conversation/conversation-values"
import { type JournalContent, readJournalContent } from "#outer/journal/content"
import {
  JOURNAL_ENTRY_CAUSES_MAX,
  JOURNAL_ENTRY_REF_PREFIX,
  journalCommandId,
  journalReadableRecordSchemaVersions,
  journalScopeIdentityId,
  journalSpaceScope,
  type JournalEntry,
} from "#outer/journal/entry"
import { executionAttempts } from "#outer/execution-core/schema"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { askComputerStatus } from "#outer/fleet/computer-status"
import { rememberSeenTurns, seenTurnsKnown } from "#outer/fleet/seen-turns"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  JournalEntryUnreadable,
  JournalReader,
  JournalReadRefused,
  type JournalHeldCommands,
  type JournalHistoryItem,
  type JournalHistoryMark,
  type JournalHistoryReader,
  type JournalListingItem,
  journalEntryPosition,
} from "#outer/journal/read"
import {
  keptRewinds,
  TASK_REWIND_SET,
  TASK_REWIND_SET_VERSION,
  taskRewoundOf,
  type TaskRewound,
} from "#outer/roots/task-rewound"

export const JOURNAL_ENTRY_REF_KIND = "fact"

export function journalEntryEvidenceRef(input: {
  readonly taskId: string
  readonly entryId: string
}): TaskEvidenceRef {
  return {
    kind: JOURNAL_ENTRY_REF_KIND,
    taskId: input.taskId,
    evidenceId: `${JOURNAL_ENTRY_REF_PREFIX}${input.entryId}`,
  }
}

export function journalEntryIdOf(evidenceId: string) {
  return evidenceId.startsWith(JOURNAL_ENTRY_REF_PREFIX)
    ? evidenceId.slice(JOURNAL_ENTRY_REF_PREFIX.length)
    : null
}

export class ConversationJournalError extends Data.TaggedError(
  "ConversationJournalError",
)<{
  readonly code:
    | "place_missing"
    | "content_invalid"
    | "turn_missing"
    | "commit_failed"
    | "read_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

export function journalError(
  code: ConversationJournalError["code"],
  message: string,
) {
  return (cause: unknown) =>
    new ConversationJournalError({ code, message, cause })
}

export type ConversationPlace = {
  readonly rootId: string
  readonly spaceId: string
  readonly owner: FleetOwnerRef
}

export const ModelCallResponseSchema = Schema.Struct({
  content: Schema.Array(ModelContentPartSchema),
  toolCalls: Schema.Array(ModelToolCallSchema),
  stopReason: ModelStopReasonSchema,
})
export type ModelCallResponse = Schema.Schema.Type<
  typeof ModelCallResponseSchema
>

export const ToolCallOutputsSchema = Schema.Struct({
  program: Schema.optionalKey(ProgramActivitySchema),
  summary: Schema.String,
  result: Schema.NullOr(FleetFactJsonValueSchema),
  body: Schema.optional(Schema.String),
})
export type ToolCallOutputs = Schema.Schema.Type<typeof ToolCallOutputsSchema>

export type MessageSentStoredFile = MessageFile & { readonly path?: string }

export type ConversationItem =
  | {
      readonly kind: "reaction"
      readonly entry: JournalEntry
      readonly summary: string
      readonly value: ConversationMessageReacted | PersonMessagePartReacted
    }
  | {
      readonly kind: "turn"
      readonly entry: JournalEntry
      readonly summary: string
      readonly value: ConversationTurn
      readonly turn: TaskTurn | null
      readonly attached: ReadonlyArray<TurnAttachedFile>
    }
  | {
      readonly kind: "message"
      readonly entry: JournalEntry
      readonly summary: string
      readonly value: MessageSent
      readonly content: MessageSentContent | null
      readonly files: ReadonlyArray<MessageSentStoredFile>
    }
  | {
      readonly kind: "delivered"
      readonly entry: JournalEntry
      readonly summary: string
      readonly value: MessageDelivered
    }
  | {
      readonly kind: "model_call"
      readonly entry: JournalEntry
      readonly summary: string
      readonly value: ConversationModelCall
      readonly response: ModelCallResponse | null
    }
  | {
      readonly kind: "tool_call"
      readonly entry: JournalEntry
      readonly summary: string
      readonly value: ConversationToolCall
      readonly inputs: ModelJsonObject | null
      readonly outputs: ToolCallOutputs | null
    }
  | {
      readonly kind: "rewound"
      readonly entry: JournalEntry
      readonly summary: string
      readonly value: TaskRewound
    }

export function conversationItemSourceKind(item: ConversationItem) {
  switch (item.kind) {
    case "turn":
    case "rewound":
      return "user" as const
    case "message":
    case "reaction":
    case "delivered":
      return "task" as const
    case "model_call":
      return "model" as const
    case "tool_call":
      return "tool" as const
  }
  return item satisfies never
}

export function conversationItemTaskId(item: ConversationItem) {
  return item.kind === "rewound"
    ? item.value.boundary.parentTaskId
    : item.value.taskId
}

export function jsonValue(value: unknown) {
  return Schema.decodeUnknownEffect(FleetFactJsonValueSchema)(value).pipe(
    Effect.mapError(
      journalError(
        "content_invalid",
        "A conversation value is not plain JSON and cannot be recorded.",
      ),
    ),
  )
}

function decodeContent<A, I>(
  schema: Schema.Codec<A, I>,
  content: JournalContent,
  entry: JournalEntry,
  at = 0,
) {
  const digest = entry.content[at]
  const value = digest === undefined ? undefined : content.get(digest)
  return value === undefined
    ? Effect.succeed(null)
    : Schema.decodeUnknownEffect(schema)(value).pipe(
        Effect.option,
        Effect.map(Option.getOrNull),
      )
}

function decodeWrittenContent<A, I>(
  schema: Schema.Codec<A, I>,
  content: JournalContent,
  entry: JournalEntry,
) {
  const digest = entry.content[0]
  const value = digest === undefined ? undefined : content.get(digest)
  return value === undefined
    ? Effect.succeed(null)
    : asWritten(value).pipe(
        Effect.flatMap((written) =>
          Schema.decodeUnknownEffect(schema)(written).pipe(Effect.option),
        ),
        Effect.map(Option.getOrNull),
      )
}

function decodeValue<A, I>(schema: Schema.Codec<A, I>, entry: JournalEntry) {
  return Schema.decodeUnknownEffect(schema)(entry.value).pipe(
    Effect.mapError(
      journalError(
        "read_failed",
        `Conversation entry ${entry.entryId} is not an exact ${entry.kind} value.`,
      ),
    ),
  )
}

const CONVERSATION_ITEM_KINDS = [
  CONVERSATION_TURN,
  MESSAGE_SENT,
  MESSAGE_REACTED,
  MESSAGE_PART_REACTED,
  MESSAGE_DELIVERED,
  CONVERSATION_MODEL_CALL,
  CONVERSATION_TOOL_CALL,
  TASK_REWIND_SET,
]

const SENT_INTO_RECORD_VERSIONS = [
  ...messageSentKind.recordSchemaVersions,
  ...messageReactedKind.recordSchemaVersions,
  ...messagePartReactedKind.recordSchemaVersions,
]

export function conversationItemOf(
  item: Extract<JournalHistoryItem, { readonly status: "read" }>,
) {
  return Effect.gen(function* () {
    const { entry, content, summary } = item
    switch (entry.kind) {
      case CONVERSATION_TURN: {
        const value = yield* decodeValue(ConversationTurnSchema, entry)
        const submission = yield* decodeWrittenContent(
          AuthoredSubmissionSchema,
          content,
          entry,
        )
        const extras: Schema.Schema.Type<typeof TurnExtrasSchema> | null =
          entry.content.length > 1
            ? yield* decodeContent(TurnExtrasSchema, content, entry, 1)
            : {}
        const turnInput = { ...value.frame, submission }
        if (extras?.metadata !== undefined)
          Object.assign(turnInput, { metadata: extras.metadata })
        if (extras?.originMetadata !== undefined)
          Object.assign(turnInput, {
            origin: {
              ...Option.getOrElse(
                decodeTurnMetadata(value.frame.origin),
                () => ({}),
              ),
              metadata: extras.originMetadata,
            },
          })
        const turn =
          submission === null || extras === null
            ? null
            : yield* Schema.decodeUnknownEffect(TaskTurnSchema)(turnInput).pipe(
                Effect.option,
                Effect.map(Option.getOrNull),
              )
        const attached: Array<TurnAttachedFile> = []
        for (let at = 2; at < 2 + (value.attached?.length ?? 0); at += 1) {
          const file = yield* decodeContent(
            TurnAttachedFileSchema,
            content,
            entry,
            at,
          )
          if (file === null) continue
          const { textRef, ...named } = file
          const text = textRef === undefined ? undefined : content.get(textRef)
          attached.push(Predicate.isString(text) ? { ...named, text } : named)
        }
        return [
          { kind: "turn", entry, summary, value, turn, attached } as const,
        ]
      }
      case MESSAGE_SENT: {
        const value = yield* decodeValue(MessageSentSchema, entry)
        const said = yield* decodeWrittenContent(
          MessageSentContentSchema,
          content,
          entry,
        )
        const files: Array<MessageSentStoredFile> = []
        for (const file of value.files) {
          if ("value" in file || file.ref === undefined) continue
          const stored = yield* decodeContent(
            MessageFileSchema,
            content,
            entry,
            entry.content.indexOf(file.ref),
          )
          if (stored !== null)
            files.push("path" in file ? { ...stored, path: file.path } : stored)
        }
        return [
          {
            kind: "message",
            entry,
            summary,
            value,
            content: said,
            files,
          } as const,
        ]
      }
      case MESSAGE_REACTED: {
        const value = yield* decodeValue(
          ConversationMessageReactedSchema,
          entry,
        )
        return [{ kind: "reaction", entry, summary, value } as const]
      }
      case MESSAGE_PART_REACTED: {
        const value = yield* decodeValue(PersonMessagePartReactedSchema, entry)
        return [{ kind: "reaction", entry, summary, value } as const]
      }
      case MESSAGE_DELIVERED: {
        const value = yield* decodeValue(MessageDeliveredSchema, entry)
        return [{ kind: "delivered", entry, summary, value } as const]
      }
      case CONVERSATION_MODEL_CALL: {
        const value = yield* decodeValue(ConversationModelCallSchema, entry)
        const response = yield* decodeContent(
          ModelCallResponseSchema,
          content,
          entry,
        )
        return [
          { kind: "model_call", entry, summary, value, response } as const,
        ]
      }
      case CONVERSATION_TOOL_CALL: {
        const value = yield* decodeValue(ConversationToolCallSchema, entry)
        const inputs = yield* decodeContent(
          ModelJsonObjectSchema,
          content,
          entry,
          0,
        )
        const outputs = yield* decodeContent(
          ToolCallOutputsSchema,
          content,
          entry,
          1,
        )
        return [
          {
            kind: "tool_call",
            entry,
            summary,
            value,
            inputs,
            outputs,
          } as const,
        ]
      }
      default: {
        const rewinds = yield* taskRewoundOf(entry).pipe(
          Effect.mapError(
            journalError(
              "read_failed",
              `root Task entry ${entry.entryId} is not an exact rewind.`,
            ),
          ),
        )
        return rewinds.map(
          (value) => ({ kind: "rewound", entry, summary, value }) as const,
        )
      }
    }
  }).pipe(Effect.map((items): ReadonlyArray<ConversationItem> => items))
}

function streamOf(entry: JournalEntry) {
  return entry.stream === null
    ? `log\u0000${entry.log.author}\u0000${canonicalJson(entry.writtenBy.owner)}`
    : `${entry.stream.family}\u0000${entry.subject}`
}

function readyOrder(
  left: Pick<JournalEntry, "authoredAt" | "entryId" | "revision" | "log">,
  right: Pick<JournalEntry, "authoredAt" | "entryId" | "revision" | "log">,
) {
  return (
    journalEntryPosition(left) - journalEntryPosition(right) ||
    compareCanonicalText(left.authoredAt, right.authoredAt) ||
    compareCanonicalText(left.entryId, right.entryId)
  )
}

const conversationItems = new WeakMap<
  Extract<JournalHistoryItem, { readonly status: "read" }>,
  ReadonlyArray<ConversationItem>
>()

function heldConversationItemOf(
  item: Extract<JournalHistoryItem, { readonly status: "read" }>,
) {
  const held = conversationItems.get(item)
  return held === undefined
    ? conversationItemOf(item).pipe(
        Effect.tap((items) =>
          Effect.sync(() => {
            conversationItems.set(item, items)
          }),
        ),
      )
    : Effect.succeed(held)
}

export function orderConversation<
  Item extends { readonly entry: JournalEntry },
>(items: ReadonlyArray<Item>): ReadonlyArray<Item> {
  const byId = new Map(items.map((item) => [item.entry.entryId, item]))
  const needs = new Map<string, Set<string>>(
    [...byId.keys()].map((entryId) => [entryId, new Set<string>()]),
  )
  const streams = new Map<string, Array<JournalEntry>>()
  for (const { entry } of byId.values()) {
    for (const cause of entry.causes)
      if (cause.factId !== entry.entryId && byId.has(cause.factId))
        needs.get(entry.entryId)?.add(cause.factId)
    const stream = streams.get(streamOf(entry))
    if (stream === undefined) streams.set(streamOf(entry), [entry])
    else stream.push(entry)
  }
  for (const stream of streams.values()) {
    const ordered = stream.toSorted(readyOrder)
    for (const [index, entry] of ordered.entries()) {
      const previous = ordered[index - 1]
      if (
        previous !== undefined &&
        ((previous.revision !== null && entry.revision !== null) ||
          previous.log.author === entry.log.author)
      )
        needs.get(entry.entryId)?.add(previous.entryId)
    }
  }
  const dependents = new Map<string, Array<string>>()
  for (const [entryId, causes] of needs)
    for (const cause of causes) {
      const held = dependents.get(cause)
      if (held === undefined) dependents.set(cause, [entryId])
      else held.push(entryId)
    }
  const waiting = new Map(
    [...needs].map(([entryId, causes]) => [entryId, causes.size]),
  )
  const emitted = new Set<string>()
  const ready = [...byId.values()]
    .filter((item) => waiting.get(item.entry.entryId) === 0)
    .map((item) => item.entry)
  const ordered: Array<Item> = []
  const emitEntry = (next: JournalEntry) => {
    if (emitted.has(next.entryId)) return
    const item = byId.get(next.entryId)
    if (item === undefined) return
    emitted.add(next.entryId)
    ordered.push(item)
    for (const dependent of dependents.get(next.entryId) ?? []) {
      if (emitted.has(dependent)) continue
      const remaining = (waiting.get(dependent) ?? 1) - 1
      waiting.set(dependent, remaining)
      const candidate = byId.get(dependent)
      if (remaining <= 0 && candidate !== undefined) ready.push(candidate.entry)
    }
  }
  while (ordered.length < byId.size) {
    if (ready.length === 0) {
      let fallback: JournalEntry | undefined
      for (const { entry } of byId.values()) {
        if (emitted.has(entry.entryId)) continue
        if (fallback === undefined || readyOrder(entry, fallback) < 0)
          fallback = entry
      }
      if (fallback === undefined) break
      ready.push(fallback)
    }
    ready.sort(readyOrder)
    const next = ready.shift()
    if (next === undefined) break
    emitEntry(next)
  }
  return ordered
}

export type ConversationOrder = {
  readonly ids: Set<string>
  readonly cited: Set<string>
  readonly digests: Set<string>
  readonly streams: Map<string, JournalEntry>
  newest: JournalEntry | undefined
}

type KeptConversation = {
  readonly rewinds: ReadonlyArray<ConversationItem>
  readonly items: ReadonlyArray<ConversationItem>
  readonly mark: JournalHistoryMark | undefined
  readonly order: ConversationOrder | undefined
  readonly unnoted: ReadonlyArray<ConversationItem>
}

const CONVERSATIONS_KEPT = 256
const CONVERSATION_BYTES = 32 * 1024 * 1024
const CONVERSATION_ITEM_HELD_BYTES = 1024

type HeldConversation = {
  readonly subject: string
  readonly incarnation: number
  readonly appends: number
  readonly rolledBack: number
  readonly collections: JournalCollectionMark
  readonly value: KeptConversation
}

const heldConversations = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  WeighedCache<string, HeldConversation>
>()

onJournalSubjectForgotten((database, subject) =>
  heldConversations
    .get(database.db)
    ?.deleteWhere((held) => held.subject === subject),
)

function heldConversationsOf(database: SqliteGatewayDatabaseService) {
  const held =
    heldConversations.get(database.db) ??
    makeWeighedCache<string, HeldConversation>({
      entries: CONVERSATIONS_KEPT,
      bytes: CONVERSATION_BYTES,
      weigh: (kept) => kept.value.items.length * CONVERSATION_ITEM_HELD_BYTES,
    })
  heldConversations.set(database.db, held)
  return held
}

function contentStillKept(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scopeIdentityId: string
  readonly held: HeldConversation
  readonly collections: JournalCollectionMark
}) {
  const { held, collections } = input
  if (
    held.collections.epoch === collections.epoch &&
    held.collections.collections === collections.collections
  )
    return true
  const order = held.value.order
  const collected = journalContentCollectedSince(
    input.database,
    "space",
    input.scopeIdentityId,
    held.collections,
  )
  return (
    order !== undefined &&
    collected !== undefined &&
    [...collected].every((digest) => !order.digests.has(digest))
  )
}

export function noteOrdered(
  order: ConversationOrder,
  items: ReadonlyArray<ConversationItem>,
) {
  for (const { entry } of items) {
    order.ids.add(entry.entryId)
    for (const digest of entry.content) order.digests.add(digest)
    if (entry.valueRef !== undefined) order.digests.add(entry.valueRef)
    for (const cause of entry.causes)
      if (cause.factId !== entry.entryId) order.cited.add(cause.factId)
    const stream = order.streams.get(streamOf(entry))
    if (stream === undefined || readyOrder(stream, entry) < 0)
      order.streams.set(streamOf(entry), entry)
    if (order.newest === undefined || readyOrder(order.newest, entry) < 0)
      order.newest = entry
  }
}

export function conversationOrderOf(
  listed: ReadonlyArray<ConversationItem>,
  ordered: ReadonlyArray<ConversationItem>,
): ConversationOrder | undefined {
  const ids = new Set(listed.map((item) => item.entry.entryId))
  if (ids.size !== listed.length || ordered.length !== listed.length)
    return undefined
  const order: ConversationOrder = {
    ids,
    cited: new Set(),
    digests: new Set(),
    streams: new Map(),
    newest: undefined,
  }
  noteOrdered(order, listed)
  return order
}

export function orderedAfter(
  order: ConversationOrder,
  last: JournalEntry | undefined,
  fresh: ReadonlyArray<ConversationItem>,
): ReadonlyArray<ConversationItem> | undefined {
  if (new Set(fresh.map((item) => item.entry.entryId)).size !== fresh.length)
    return undefined
  for (const { entry } of fresh) {
    if (order.ids.has(entry.entryId) || order.cited.has(entry.entryId))
      return undefined
    const stream = order.streams.get(streamOf(entry))
    if (stream !== undefined && readyOrder(stream, entry) >= 0) return undefined
  }
  const ordered = orderConversation(fresh)
  if (ordered.length !== fresh.length) return undefined
  const after = new Set(last === undefined ? [] : [last.entryId])
  const streamHeads = new Map<string, string>()
  for (const { entry } of ordered) {
    const previous =
      streamHeads.get(streamOf(entry)) ??
      order.streams.get(streamOf(entry))?.entryId
    streamHeads.set(streamOf(entry), entry.entryId)
    const anchored =
      (previous !== undefined && after.has(previous)) ||
      entry.causes.some((cause) => after.has(cause.factId))
    if (anchored) after.add(entry.entryId)
    else if (order.newest !== undefined && readyOrder(order.newest, entry) >= 0)
      return undefined
  }
  return ordered
}

function rewindsAmong(items: ReadonlyArray<ConversationItem>) {
  return keptRewinds(
    items.filter(
      (item): item is Extract<ConversationItem, { readonly kind: "rewound" }> =>
        item.kind === "rewound",
    ),
  )
}

function sameRewinds(
  held: ReadonlyArray<ConversationItem>,
  read: ReadonlyArray<ConversationItem>,
) {
  return (
    held.length === read.length &&
    held.every((item, at) => {
      const other = read[at]
      return (
        other !== undefined &&
        (item === other ||
          (item.entry.entryId === other.entry.entryId &&
            item.kind === other.kind &&
            item.summary === other.summary &&
            canonicalJson(item.value) === canonicalJson(other.value)))
      )
    })
  )
}

const SENT_INTO_PAGE = 500
const SENT_INTO_KEPT = 64
const SENT_INTO_KEPT_BYTES = 8 * 1024 * 1024
const THREAD_TAIL_FIRST = 256
const THREAD_TAIL_GROWTH = 4
const THREAD_TAIL_MOST = 4096
const TAIL_EXTENDED_MOST = 4
const WAITING_TURNS_READ = 64

type KeptTail = {
  readonly subject: string
  readonly incarnation: number
  readonly appends: number
  readonly rolledBack: number
  readonly collections: JournalCollectionMark
  readonly whole: boolean
  readonly unread:
    | Pick<JournalEntry, "entryId" | "authoredAt" | "revision" | "log">
    | undefined
  readonly mark: JournalHistoryMark | undefined
  readonly items: ReadonlyArray<ConversationItem>
}

const TAILS_KEPT = 256
const TAIL_BYTES = 32 * 1024 * 1024

type KeptSentInto = {
  readonly through: number
  readonly collections: JournalCollectionMark
  readonly value: SentInto
}

function quoted(item: ConversationItem, replyTo: string) {
  return (
    item.entry.entryId === replyTo ||
    (item.kind === "turn" && item.value.turnId === replyTo)
  )
}

const decodeThreadAnchor = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ [TASK_THREAD_ANCHOR_KEY]: TaskThreadAnchorSchema }),
  ),
)

function threadAnchorOf(metadata: string | null) {
  return metadata === null
    ? null
    : Option.getOrNull(
        Option.map(decodeThreadAnchor(metadata), (held) => held.threadAnchor),
      )
}

function historyItems(
  history: ReadonlyArray<JournalHistoryItem>,
): ReadonlyArray<Extract<JournalHistoryItem, { readonly status: "read" }>> {
  return history.flatMap((item) =>
    item.status === "read" &&
    (item.entry.group === "conversation" ||
      item.entry.group === "task_settings")
      ? [item]
      : [],
  )
}

export function taskConversationOfHistory(input: {
  readonly taskId: string
  readonly history: ReadonlyArray<JournalHistoryItem>
}) {
  return Effect.forEach(
    historyItems(input.history),
    heldConversationItemOf,
  ).pipe(
    Effect.map((items) =>
      items
        .flat()
        .filter((item) => conversationItemTaskId(item) === input.taskId),
    ),
  )
}

export function turnFrame(turn: TaskTurn) {
  const {
    submission: _submission,
    metadata: _metadata,
    origin: { metadata: _originMetadata, ...origin },
    ...frame
  } = turn
  return { ...frame, origin }
}

const TurnMetadataSchema = Schema.Record(Schema.String, Schema.Unknown)

const TurnExtrasSchema = Schema.Struct({
  metadata: Schema.optional(TurnMetadataSchema),
  originMetadata: Schema.optional(TurnMetadataSchema),
})

const decodeTurnMetadata = Schema.decodeUnknownOption(TurnMetadataSchema)

export function turnExtras(turn: TaskTurn) {
  if (turn.metadata === undefined && turn.origin.metadata === undefined)
    return undefined
  const extras: Schema.Schema.Type<typeof TurnExtrasSchema> = {}
  if (turn.metadata !== undefined)
    Object.assign(extras, { metadata: turn.metadata })
  if (turn.origin.metadata !== undefined)
    Object.assign(extras, { originMetadata: turn.origin.metadata })
  return extras
}

export function toolCallId(input: {
  readonly attemptId: string
  readonly toolCallId: string
  readonly phase?: "intent" | "database" | "result"
}) {
  const callId = toolCallRerunKey(input.toolCallId)
  const key = [
    input.attemptId,
    callId,
    ...(input.phase === undefined ? [] : [input.phase]),
  ].join(":")
  return key.length <= 256
    ? Effect.succeed(key)
    : journalCommandId({
        kind: "conversation.tool_key",
        subject: input.attemptId,
        idempotencyKey: JSON.stringify([callId, input.phase ?? null]),
      })
}

export const RestoredConversationSchema = Schema.Struct({
  parentTaskId: Schema.String,
  rewindId: Schema.String,
  turns: Schema.Array(
    Schema.Struct({ turnId: Schema.String, entryId: Schema.String }),
  ),
  outputs: Schema.Array(
    Schema.Struct({
      outputId: Schema.String,
      turnId: Schema.String,
      parentOutputId: Schema.String,
    }),
  ),
})
export type RestoredConversation = Schema.Schema.Type<
  typeof RestoredConversationSchema
>

const decodeRestoredConversation = Schema.decodeUnknownOption(
  Schema.Struct({ restoredConversation: RestoredConversationSchema }),
)

export function restoredConversationOf(metadata: TaskRecord["metadata"]) {
  return Option.getOrUndefined(decodeRestoredConversation(metadata))
    ?.restoredConversation
}

export type TaskContentSubject = Pick<
  TaskRecord,
  "identity" | "external" | "executor"
>

export type TaskTurnRow = {
  readonly entryId: string
  readonly turnId: string | null
  readonly commandId: string | null
  readonly attached: number | null
  readonly arrival: number
  readonly position: number
}

const TURN_ROW_HELD_BYTES = 256
const TURN_ROW_READS_KEPT = 256
const TURN_ROW_READ_BYTES = 16 * 1024 * 1024

const cachedTurnRows = makeJournalReadCache<ReadonlyArray<TaskTurnRow>>({
  entries: TURN_ROW_READS_KEPT,
  bytes: TURN_ROW_READ_BYTES,
  weigh: (rows) => rows.length * TURN_ROW_HELD_BYTES,
})

const TASK_CONTENTS_KEPT = 256
const TASK_CONTENT_BYTES = 16 * 1024 * 1024
const KEPT_TURN_OVERHEAD_BYTES = 1024

function keptTurnWeight(turn: TaskTurn) {
  const submission = turn.submission
  return (
    KEPT_TURN_OVERHEAD_BYTES +
    2 *
      submission.parts.reduce(
        (total, part) => total + (part.text?.length ?? 0),
        submission.summary?.length ?? 0,
      )
  )
}

const TURN_ROWS_INDEX = "outer_records_record_position_idx"

const decodeTurnRowsRead = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      subject: Schema.String,
      spaceId: Schema.String,
      entryId: Schema.String,
      turnId: Schema.NullOr(Schema.String),
      commandId: Schema.NullOr(Schema.String),
      attached: Schema.NullOr(Schema.Number),
      arrival: Schema.Number,
      position: Schema.Number,
    }),
  ),
)

const decodeTurnCount = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ turns: Schema.Number })),
)

const decodeLatestTurnSequence = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      sequence: Schema.NullOr(Schema.Number),
    }),
  ),
)

const decodeFirstTurnRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      subject: Schema.String,
      entryId: Schema.String,
      turnId: Schema.NullOr(Schema.String),
    }),
  ),
)

function sharedPrefixLength(
  kept: ReadonlyArray<string>,
  listed: ReadonlyArray<string>,
) {
  const most = Math.min(kept.length, listed.length)
  for (let at = 0; at < most; at += 1) if (kept[at] !== listed[at]) return at
  return most
}

export function readTaskTurnRows(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly tasks: ReadonlyArray<{
    readonly spaceId: string
    readonly taskId: string
  }>
}) {
  const [only, ...more] = input.tasks
  if (only === undefined || more.length > 0) return readTaskTurnRowsNow(input)
  const channel = journalKindChannel(
    only.taskId,
    conversationTurnKind.recordSchemaVersions,
  )
  return cachedTurnRows({
    database: input.database,
    scopeKind: "space",
    scopeIdentityId: only.spaceId,
    subject: channel ?? only.taskId,
    appendsOnly: channel !== undefined,
    key: JSON.stringify(["turns", only.spaceId, only.taskId]),
    read: readTaskTurnRowsNow(input).pipe(
      Effect.map(
        (held): ReadonlyArray<TaskTurnRow> => held.get(only.taskId) ?? [],
      ),
    ),
    extend: (held) => {
      const whole = held.some((row) => row.position >= RECORD_PENDING_POSITION)
      return readTaskTurnRowsNow(
        input,
        whole
          ? undefined
          : held.reduce<number | undefined>(
              (newest, row) =>
                newest === undefined || row.arrival > newest
                  ? row.arrival
                  : newest,
              undefined,
            ),
      ).pipe(
        Effect.map((arrived): ReadonlyArray<TaskTurnRow> => {
          const rows = arrived.get(only.taskId) ?? []
          return whole
            ? rows
            : rows.length === 0
              ? held
              : [...held, ...rows].toSorted(
                  (left, right) => left.position - right.position,
                )
        }),
      )
    },
  }).pipe(
    Effect.map(
      (rows) =>
        new Map<string, ReadonlyArray<TaskTurnRow>>([[only.taskId, rows]]),
    ),
  )
}

function readTaskTurnRowsNow(
  input: {
    readonly database: SqliteGatewayDatabaseService
    readonly tasks: ReadonlyArray<{
      readonly spaceId: string
      readonly taskId: string
    }>
  },
  arrivedAfter?: number,
) {
  return Effect.gen(function* () {
    const held = new Map<string, Array<TaskTurnRow>>()
    if (input.tasks.length === 0) return held
    const spaceOf = new Map(
      input.tasks.map(({ taskId, spaceId }) => [taskId, spaceId]),
    )
    const rows = yield* input.database.db
      .all(
        sql`select ${outerRecords.recordRef} as "subject", ${outerRecords.scopeIdentityId} as "spaceId", ${outerRecords.recordId} as "entryId", json_extract(${outerRecords.recordJson}, '$.body.value.value.turnId') as "turnId", ${outerRecords.commandId} as "commandId", case when json_type(${outerRecords.recordJson}, '$.body.value.value') = 'object' then coalesce(json_array_length(${outerRecords.recordJson}, '$.body.value.value.attached'), 0) end as "attached", rowid as "arrival", ${outerRecords.position} as "position" from ${outerRecords} indexed by ${sql.identifier(TURN_ROWS_INDEX)} where ${and(
          eq(outerRecords.scopeKind, "space"),
          inArray(outerRecords.scopeIdentityId, [...new Set(spaceOf.values())]),
          eq(outerRecords.recordFamily, "conversation"),
          inArray(outerRecords.recordSchemaVersion, [
            ...conversationTurnKind.recordSchemaVersions,
          ]),
          inArray(outerRecords.recordRef, [...spaceOf.keys()]),
          arrivedAfter === undefined ? undefined : sql`rowid > ${arrivedAfter}`,
          recordTakesEffect,
        )} order by ${outerRecords.position}`,
      )
      .pipe(Effect.flatMap(decodeTurnRowsRead))
    for (const { subject, spaceId, ...row } of rows) {
      if (spaceOf.get(subject) !== spaceId) continue
      const turns = held.get(subject)
      if (turns === undefined) held.set(subject, [row])
      else turns.push(row)
    }
    return held
  })
}

function turnsOfRows(input: {
  readonly rows: ReadonlyArray<TaskTurnRow>
  readonly restored: RestoredConversation | undefined
  readonly journal: JournalReads
}) {
  return Effect.gen(function* () {
    const turns: Array<{
      readonly turnId: string
      readonly commandId: string | null
    }> = (input.restored?.turns ?? []).map(({ turnId }) => ({
      turnId,
      commandId: null,
    }))
    const listed = new Set(turns.map((turn) => turn.turnId))
    for (const row of input.rows) {
      const turnId =
        row.turnId ?? (yield* storedTurnId(input.journal, row.entryId))
      if (turnId !== null && !listed.has(turnId)) {
        listed.add(turnId)
        turns.push({ turnId, commandId: row.commandId })
      }
    }
    return turns
  })
}

const turnIdsOfRows = new WeakMap<
  ReadonlyArray<TaskTurnRow>,
  ReadonlyArray<string | null>
>()

const keptTakenTurns = tableReadFamily<ReadonlyMap<string, string | null>>()

const TAKEN_LOOKUPS_MOST = 64

type ListedTurns = ReadonlyArray<{
  readonly turnId: string
  readonly commandId: string | null
}>

const listedTurnsOfRows = new WeakMap<ReadonlyArray<TaskTurnRow>, ListedTurns>()

export function taskTurnIds(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly taskId: string
  readonly restored: RestoredConversation | undefined
}) {
  return readTaskTurnRows({
    database: input.database,
    tasks: [{ spaceId: input.spaceId, taskId: input.taskId }],
  }).pipe(
    Effect.flatMap((held) => {
      const rows = held.get(input.taskId) ?? []
      const listed =
        input.restored === undefined ? listedTurnsOfRows.get(rows) : undefined
      return listed !== undefined
        ? Effect.succeed(listed)
        : turnsOfRows({
            rows,
            restored: input.restored,
            journal: directJournalReads(input.database),
          }).pipe(
            Effect.tap((turns) =>
              Effect.sync(() => {
                if (input.restored === undefined)
                  listedTurnsOfRows.set(rows, turns)
              }),
            ),
          )
    }),
  )
}

function storedTurnId(journal: JournalReads, entryId: string) {
  return journal
    .entry(entryId)
    .pipe(
      Effect.map((entry) =>
        entry === null
          ? null
          : Option.getOrNull(
              Option.map(decodeTurnValue(entry.value), (turn) => turn.turnId),
            ),
      ),
    )
}

const decodeTurnValue = Schema.decodeUnknownOption(ConversationTurnSchema)

export function readFirstTurnIds(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly tasks: ReadonlyArray<{
    readonly spaceId: string
    readonly taskId: string
  }>
}) {
  return Effect.gen(function* () {
    const first = new Map<string, string>()
    if (input.tasks.length === 0) return first
    const unique = [
      ...new Map(
        input.tasks.map((task) => [task.taskId, task] as const),
      ).values(),
    ]
    const payload = JSON.stringify(
      unique.map(({ spaceId, taskId }) => ({ spaceId, taskId })),
    )
    const rows = yield* input.database.db
      .all(
        sql`select
          json_extract(req.value, '$.taskId') as "subject",
          ${outerRecords.recordId} as "entryId",
          json_extract(${outerRecords.recordJson}, '$.body.value.value.turnId') as "turnId"
        from json_each(${payload}) as req
        join ${outerRecords} on ${outerRecords}.rowid = (
          select r.rowid
          from ${outerRecords} as r indexed by ${sql.identifier(TURN_ROWS_INDEX)}
          where r.scope_kind = 'space'
            and r.scope_identity_id = json_extract(req.value, '$.spaceId')
            and r.record_family = 'conversation'
            and r.record_schema_version in ${sql`(${sql.join(
              conversationTurnKind.recordSchemaVersions.map((v) => sql`${v}`),
              sql`, `,
            )})`}
            and r.record_ref = json_extract(req.value, '$.taskId')
            and r.state <> 'set_aside'
          order by r.position asc
          limit 1
        )`,
      )
      .pipe(Effect.flatMap(decodeFirstTurnRows))
    const journal = directJournalReads(input.database)
    for (const row of rows) {
      const turnId = row.turnId ?? (yield* storedTurnId(journal, row.entryId))
      if (turnId !== null) first.set(row.subject, turnId)
    }
    return first
  })
}

export function countTaskTurns(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly taskId: string
}) {
  return input.database.db
    .all(
      sql`select json_extract(${outerRecords.recordJson}, '$.body.value.value.frame.sequence') as "sequence" from ${outerRecords} indexed by ${sql.identifier(TURN_ROWS_INDEX)} where ${and(
        eq(outerRecords.scopeKind, "space"),
        eq(outerRecords.scopeIdentityId, input.spaceId),
        eq(outerRecords.recordFamily, "conversation"),
        inArray(outerRecords.recordSchemaVersion, [
          ...conversationTurnKind.recordSchemaVersions,
        ]),
        eq(outerRecords.recordRef, input.taskId),
        recordTakesEffect,
      )} order by ${outerRecords.position} desc limit 1`,
    )
    .pipe(
      Effect.flatMap(decodeLatestTurnSequence),
      Effect.flatMap((rows) => {
        if (rows.length === 0) return Effect.succeed(0)
        const latest = rows[0]?.sequence
        if (
          typeof latest === "number" &&
          Number.isInteger(latest) &&
          latest >= 0
        )
          return Effect.succeed(latest + 1)
        return input.database.db
          .all(
            sql`select count(*) as "turns" from ${outerRecords} indexed by ${sql.identifier(TURN_ROWS_INDEX)} where ${and(
              eq(outerRecords.scopeKind, "space"),
              eq(outerRecords.scopeIdentityId, input.spaceId),
              eq(outerRecords.recordFamily, "conversation"),
              inArray(outerRecords.recordSchemaVersion, [
                ...conversationTurnKind.recordSchemaVersions,
              ]),
              eq(outerRecords.recordRef, input.taskId),
              recordTakesEffect,
            )}`,
          )
          .pipe(
            Effect.flatMap(decodeTurnCount),
            Effect.map((counted) => counted[0]?.turns ?? 0),
          )
      }),
    )
}

export type ConversationTaskContent = {
  readonly turns: ReadonlyArray<{
    readonly turn: TaskTurn
    readonly ref: TaskEvidenceRef
  }>
  readonly count?: number
}

export type HeldTaskTurns = {
  readonly rows: ReadonlyArray<TaskTurnRow>
  readonly commands: JournalHeldCommands
  readonly journal: JournalReads
}

export type ThreadCursor = {
  readonly streams: Readonly<Record<string, string>>
  readonly sent: {
    readonly authoredAt: string
    readonly entryId: string
  } | null
}

type SentInto = {
  readonly items: ReadonlyArray<ConversationItem>
  readonly sent: ThreadCursor["sent"]
}

export type ThreadWaitingTurn = {
  readonly taskId: string
  readonly turnId: string
  readonly entryId: string
}

export const THREAD_WAITING_REF_CHARS = 12

const ENTRY_ID_DIGEST_PREFIX = "sha256:"

export function threadWaitingRef(entryId: string) {
  return entryId.slice(
    ENTRY_ID_DIGEST_PREFIX.length,
    ENTRY_ID_DIGEST_PREFIX.length + THREAD_WAITING_REF_CHARS,
  )
}

function entryIdsUnderRef(ref: string) {
  return and(
    gte(outerRecords.recordId, `${ENTRY_ID_DIGEST_PREFIX}${ref}`),
    lt(outerRecords.recordId, `${ENTRY_ID_DIGEST_PREFIX}${ref}g`),
  )
}

const decodeWaitingRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      scopeKind: Schema.String,
      spaceId: Schema.String,
      family: Schema.String,
      version: Schema.String,
      subject: Schema.String,
      entryId: Schema.String,
      turnId: Schema.NullOr(Schema.String),
    }),
  ),
)

export type ConversationThread = {
  readonly anchor: TaskThreadAnchor | null
  readonly tasks: ReadonlyArray<string>
  readonly resolved: boolean
  readonly items: ReadonlyArray<ConversationItem>
  readonly sent: ThreadCursor["sent"]
  readonly seenTurns: ReadonlyMap<string, string | null>
  readonly streamHeads?: ReadonlyMap<string, string>
  readonly earlierWaiting?: ReadonlyArray<ThreadWaitingTurn>
}

export type ThreadTail = {
  readonly thread: ConversationThread
  readonly complete: boolean
  readonly olderShown: boolean
  readonly referenced: ReadonlyArray<ConversationItem>
}

export const THREAD_WAITING_TURNS = 64

export type ThreadMark = {
  readonly subjects: ReadonlyArray<
    Pick<JournalSubjectCounts, "incarnation" | "appends" | "rolledBack">
  >
  readonly collections: JournalCollectionMark
  readonly through: number
}

export function shownConversationItem(item: ConversationItem) {
  return !(
    item.kind === "delivered" ||
    (item.kind === "turn" && isReactionTurn(item.turn))
  )
}

function readyOrdered(items: ReadonlyArray<ConversationItem>) {
  return items.every((item, at) => {
    const previous = items[at - 1]
    return previous === undefined || readyOrder(previous.entry, item.entry) < 0
  })
}

function threadMember(tasks: ReadonlyArray<string>, item: ConversationItem) {
  return (
    item.entry.group === "conversation" &&
    tasks.includes(item.entry.subject) &&
    (item.kind === "turn" ||
      (item.kind === "message" &&
        (item.value.destination.kind === "channel" ||
          tasks.includes(item.value.destination.taskId))))
  )
}

export function seenTurnKey(taskId: string, turnId: string) {
  return JSON.stringify([taskId, turnId])
}

export type ThreadHead = {
  readonly taskId: string
  readonly anchor: TaskThreadAnchor | null
  readonly createdAt: string
}

type CountedThreadSubject = {
  readonly incarnation: number
  readonly appends: number
  readonly rolledBack: number
  readonly epoch: number
  readonly collections: number
  readonly through: number
  readonly replies: number
  readonly forwarded: ReadonlyArray<TaskThreadForwardedTurn>
}

const COUNTED_THREAD_SUBJECTS_KEPT = 4096

const countedThreadSubjects = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Map<string, CountedThreadSubject>
>()

function countedThreadSubjectsOf(database: SqliteGatewayDatabaseService) {
  const held = countedThreadSubjects.get(database.db) ?? new Map()
  countedThreadSubjects.set(database.db, held)
  return held
}

function rememberCountedThreadSubject(
  database: SqliteGatewayDatabaseService,
  key: string,
  counted: CountedThreadSubject,
) {
  const held = countedThreadSubjectsOf(database)
  held.delete(key)
  held.set(key, counted)
  const oldest = held.keys().next()
  if (held.size > COUNTED_THREAD_SUBJECTS_KEPT && oldest.done !== true)
    held.delete(oldest.value)
}

export type ThreadSummary = {
  readonly taskId: string
  readonly anchor: TaskThreadAnchor | null
  readonly createdAt: string
  readonly tasks: ReadonlyArray<string>
  readonly replies: number
  readonly forwarded: ReadonlyArray<TaskThreadForwardedTurn>
  readonly resolved: boolean
}

export type ConversationReaderApi = {
  readonly placeOfTask: (
    taskId: string,
  ) => Effect.Effect<ConversationPlace, ConversationJournalError>
  readonly placeOfRoot: (
    rootId: string,
  ) => Effect.Effect<ConversationPlace, ConversationJournalError>
  readonly taskConversation: (input: {
    readonly taskId: string
    readonly reader?: JournalHistoryReader | undefined
    readonly afterEntryId?: string
    readonly limit?: number
  }) => Effect.Effect<ReadonlyArray<ConversationItem>, ConversationJournalError>
  readonly messageTail: (input: {
    readonly taskId: string
    readonly afterEntryId?: string
  }) => Effect.Effect<
    {
      readonly cursor: string | undefined
      readonly messages: ReadonlyArray<
        Extract<ConversationItem, { readonly kind: "message" }>
      >
    },
    ConversationJournalError
  >
  readonly jobPage: (
    input: JobPageRequest,
  ) => Effect.Effect<JobPage, ConversationJournalError>
  readonly threadConversation: (input: {
    readonly taskId: string
    readonly reader: JournalHistoryReader
    readonly after?: ThreadCursor | undefined
  }) => Effect.Effect<ConversationThread, ConversationJournalError>
  readonly thread: (taskId: string) => Effect.Effect<
    {
      readonly tasks: ReadonlyArray<string>
      readonly resolved: boolean
    },
    ConversationJournalError
  >
  readonly threadsOf: (input: {
    readonly tasks: ReadonlyArray<string>
    readonly reader: JournalHistoryReader
    readonly only?: ((thread: ThreadHead) => boolean) | undefined
  }) => Effect.Effect<ReadonlyArray<ThreadSummary>, ConversationJournalError>
  readonly threadMark: (input: {
    readonly spaceId: string
    readonly tasks: ReadonlyArray<string>
  }) => Effect.Effect<ThreadMark | undefined, ConversationJournalError>
  readonly threadMarkHolds: (input: {
    readonly spaceId: string
    readonly tasks: ReadonlyArray<string>
    readonly mark: ThreadMark
  }) => Effect.Effect<ThreadMark | undefined, ConversationJournalError>
  readonly threadTail: (input: {
    readonly taskId: string
    readonly reader: JournalHistoryReader
    readonly before: string | undefined
    readonly limit: number
  }) => Effect.Effect<ThreadTail | undefined, ConversationJournalError>
  readonly takenTurns: (input: {
    readonly tasks: ReadonlyArray<string>
    readonly turnIds: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyMap<string, string | null>,
    ConversationJournalError
  >
  readonly waitingTurns: (input: {
    readonly place: ConversationPlace
    readonly tasks: ReadonlyArray<string>
    readonly refs: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyArray<ThreadWaitingTurn>,
    ConversationJournalError
  >
  readonly turn: (input: {
    readonly taskId: string
    readonly turnId: string
  }) => Effect.Effect<
    Extract<ConversationItem, { readonly kind: "turn" }> | undefined,
    ConversationJournalError
  >
  readonly turns: (input: {
    readonly taskId: string
    readonly turnIds: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyMap<string, Extract<ConversationItem, { readonly kind: "turn" }>>,
    ConversationJournalError
  >
  readonly messageSent: (input: {
    readonly taskId: string
    readonly toolCallId: string
  }) => Effect.Effect<
    Extract<ConversationItem, { readonly kind: "message" }> | undefined,
    ConversationJournalError
  >
  readonly messageDelivered: (input: {
    readonly taskId: string
    readonly toolCallId: string
  }) => Effect.Effect<boolean, ConversationJournalError>
  readonly messageDeliveredEvenSetAside: (input: {
    readonly spaceId: string
    readonly taskId: string
    readonly toolCallId: string
  }) => Effect.Effect<boolean, ConversationJournalError>
  readonly entry: (input: {
    readonly reader: JournalHistoryReader
    readonly entryId: string
  }) => Effect.Effect<ConversationItem | null, ConversationJournalError>
  readonly modelCallRecorded: (input: {
    readonly taskId: string
  }) => Effect.Effect<boolean, ConversationJournalError>
  readonly modelCall: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly turnIndex: number
  }) => Effect.Effect<
    Extract<ConversationItem, { readonly kind: "model_call" }> | undefined,
    ConversationJournalError
  >
  readonly toolCall: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly toolCallId: string
  }) => Effect.Effect<
    Extract<ConversationItem, { readonly kind: "tool_call" }> | undefined,
    ConversationJournalError
  >
  readonly requestingModelCall: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly turnIndex: number
    readonly toolCallId: string
  }) => Effect.Effect<
    Extract<ConversationItem, { readonly kind: "model_call" }> | undefined,
    ConversationJournalError
  >
  readonly keptTurnCommands: (input: {
    readonly taskId: string
    readonly spaceId: string
    readonly rows: ReadonlyArray<TaskTurnRow>
  }) => ReadonlySet<string>
  readonly taskContent: (input: {
    readonly taskId: string
    readonly restored: RestoredConversation | undefined
    readonly reader?: JournalHistoryReader | undefined
    readonly held?: HeldTaskTurns | undefined
    readonly task?: TaskContentSubject | undefined
    readonly newest?: number | undefined
  }) => Effect.Effect<ConversationTaskContent, ConversationJournalError>
  readonly seen: (input: {
    readonly place: ConversationPlace
    readonly reader: Extract<JournalHistoryReader, { readonly kind: "person" }>
  }) => Effect.Effect<ReadonlyArray<string>, ConversationJournalError>
  readonly hasConversation: (input: {
    readonly place: ConversationPlace
    readonly reader: JournalHistoryReader
  }) => Effect.Effect<boolean, ConversationJournalError>
  readonly attachedFiles: (input: {
    readonly taskId: string
  }) => Effect.Effect<ReadonlyArray<TurnAttachedFile>, ConversationJournalError>
  readonly latestTurn: (input: {
    readonly taskId: string
    readonly matching: (
      item: Extract<ConversationItem, { readonly kind: "turn" }>,
    ) => boolean
  }) => Effect.Effect<
    Extract<ConversationItem, { readonly kind: "turn" }> | undefined,
    ConversationJournalError
  >
}

const LATEST_TURN_PAGE = 16

const NewestTurnRowSchema = Schema.Struct({
  entryId: Schema.String,
  commandId: Schema.NullOr(Schema.String),
  position: Schema.Number,
})

type NewestTurnRow = typeof NewestTurnRowSchema.Type

const decodeNewestTurnRows = Schema.decodeUnknownEffect(
  Schema.Array(NewestTurnRowSchema),
)

export class ConversationReader extends EffectContext.Service<
  ConversationReader,
  ConversationReaderApi
>()("@outer/distro/ConversationReader") {}

export const conversationReaderLayer = Layer.effect(
  ConversationReader,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const reader = yield* JournalReader
    const verifier = yield* FleetEd25519Verifier
    const keptContent = makeWeighedCache<
      string,
      {
        readonly collections: string
        readonly keys: ReadonlyArray<string>
        readonly digests: ReadonlyArray<ReadonlyArray<string>>
        readonly open: ReadonlyArray<boolean>
        readonly turns: ReadonlyArray<{
          readonly turn: TaskTurn
          readonly ref: TaskEvidenceRef
        }>
      }
    >({
      entries: TASK_CONTENTS_KEPT,
      bytes: TASK_CONTENT_BYTES,
      weigh: (kept) =>
        kept.turns.reduce((total, { turn }) => total + keptTurnWeight(turn), 0),
    })

    const placeOfRow = (input: {
      readonly row:
        | {
            readonly rootId: string
            readonly spaceId: string
            readonly ownerKind: string
            readonly ownerId: string
          }
        | undefined
      readonly missing: string
    }) =>
      input.row === undefined
        ? Effect.fail(
            new ConversationJournalError({
              code: "place_missing",
              message: input.missing,
            }),
          )
        : Effect.succeed({
            rootId: input.row.rootId,
            spaceId: input.row.spaceId,
            owner:
              input.row.ownerKind === "collective"
                ? {
                    kind: "collective",
                    collectiveContextId: input.row.ownerId,
                  }
                : {
                    kind: "context_identity",
                    contextIdentityId: input.row.ownerId,
                  },
          } satisfies ConversationPlace)

    const placedRow = (taskId: string) =>
      cachedTaskPlace(database, taskId).pipe(
        Effect.flatMap((task) =>
          task === undefined
            ? Effect.succeed(undefined)
            : readSpaceIdentity(database, task.spaceId).pipe(
                Effect.map((space) =>
                  space === undefined
                    ? undefined
                    : {
                        rootId: task.rootId,
                        spaceId: task.spaceId,
                        ownerKind: space.ownerKind,
                        ownerId: space.ownerId,
                      },
                ),
              ),
        ),
        Effect.mapError(
          journalError("place_missing", "The Task could not be read."),
        ),
      )

    const placeOfRoot = (input: { readonly rootId: string }) =>
      placedRow(input.rootId).pipe(
        Effect.flatMap((row) =>
          placeOfRow({
            row: row?.rootId === input.rootId ? row : undefined,
            missing: `root Task ${input.rootId} has no root Task, Space and owner on this computer, so its conversation has no stream.`,
          }),
        ),
      )

    const placeOfTask: ConversationReaderApi["placeOfTask"] = (taskId) =>
      Effect.gen(function* () {
        const written = yield* placedRow(taskId)
        const task =
          written ??
          (yield* flushSqliteTransactionBatches().pipe(
            Effect.mapError(
              journalError(
                "place_missing",
                "Pending Task rows could not be written.",
              ),
            ),
            Effect.andThen(placedRow(taskId)),
          ))
        return yield* placeOfRow({
          row: task,
          missing: `Task ${taskId} is not held on this computer, so its conversation has no stream here.`,
        })
      })

    const readFailed = (message: string) => (cause: unknown) =>
      new ConversationJournalError({
        code: "read_failed",
        message,
        cause,
      })

    const readStream = (input: {
      readonly place: ConversationPlace
      readonly subject: string
      readonly reader: JournalHistoryReader
      readonly group?: "conversation" | "task_settings"
      readonly afterEntryId?: string
      readonly limit?: number
      readonly kinds?: ReadonlyArray<string>
    }) =>
      reader
        .history({
          reader: input.reader,
          scope: journalSpaceScope(input.place.spaceId),
          group: input.group ?? "conversation",
          subject: input.subject,
          afterEntryId: input.afterEntryId,
          limit: input.limit,
          kinds: input.kinds ?? CONVERSATION_ITEM_KINDS,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ConversationJournalError({
                code: "read_failed",
                message: `The conversation could not be read: ${cause.message}`,
                cause,
              }),
          ),
          Effect.flatMap((history) =>
            Effect.forEach(historyItems(history), heldConversationItemOf),
          ),
          Effect.map((items) => items.flat()),
        )

    const conversationOfHistory = (
      history: ReadonlyArray<JournalHistoryItem>,
    ) =>
      Effect.forEach(historyItems(history), heldConversationItemOf).pipe(
        Effect.map((items) => items.flat()),
      )

    const streamUnreadable = (cause: { readonly message: string }) =>
      new ConversationJournalError({
        code: "read_failed",
        message: `The conversation could not be read: ${cause.message}`,
        cause,
      })

    const markedStream = (input: {
      readonly place: ConversationPlace
      readonly subject: string
      readonly reader: JournalHistoryReader
    }) =>
      reader
        .markedHistory({
          reader: input.reader,
          scope: journalSpaceScope(input.place.spaceId),
          group: "conversation",
          subject: input.subject,
          kinds: CONVERSATION_ITEM_KINDS,
        })
        .pipe(
          Effect.mapError(streamUnreadable),
          Effect.flatMap(({ items, mark }) =>
            conversationOfHistory(items).pipe(
              Effect.map((conversation) => ({ items: conversation, mark })),
            ),
          ),
        )

    const streamSince = (input: {
      readonly place: ConversationPlace
      readonly subject: string
      readonly reader: JournalHistoryReader
      readonly mark: JournalHistoryMark
    }) =>
      reader
        .historySince({
          reader: input.reader,
          scope: journalSpaceScope(input.place.spaceId),
          group: "conversation",
          subject: input.subject,
          kinds: CONVERSATION_ITEM_KINDS,
          mark: input.mark,
        })
        .pipe(
          Effect.mapError(streamUnreadable),
          Effect.flatMap((since) =>
            since === undefined
              ? Effect.succeed(undefined)
              : conversationOfHistory(since.items).pipe(
                  Effect.map((items) => ({ items, mark: since.mark })),
                ),
          ),
        )

    const heldStream = (input: {
      readonly place: ConversationPlace
      readonly subject: string
      readonly reader: JournalHistoryReader
    }) =>
      Effect.gen(function* () {
        const scopeIdentityId = journalScopeIdentityId(
          journalSpaceScope(input.place.spaceId),
        )
        const counts = journalSubjectCounts(
          database,
          "space",
          scopeIdentityId,
          input.subject,
        )
        const collections = journalCollectionMark(
          database,
          "space",
          scopeIdentityId,
        )
        const behind = yield* journalSnapshotBehind(database)
        const reads = heldConversationsOf(database)
        const key = JSON.stringify([
          "stream",
          input.place.spaceId,
          input.subject,
          input.reader.kind,
          input.reader.kind === "person"
            ? input.reader.personId
            : input.reader.taskId,
        ])
        const held = behind ? undefined : reads.get(key)
        const heldMark = held?.value.mark
        const usable =
          held !== undefined &&
          held.incarnation === counts.incarnation &&
          held.rolledBack === counts.rolledBack &&
          held.appends <= counts.appends &&
          contentStillKept({ database, scopeIdentityId, held, collections })
        const fullRead = markedStream(input).pipe(
          Effect.map(
            ({ items, mark }): KeptConversation => ({
              rewinds: [],
              items,
              mark,
              order:
                mark === undefined
                  ? undefined
                  : conversationOrderOf(items, items),
              unnoted: [],
            }),
          ),
        )
        const extendedRead = (
          kept: KeptConversation,
          mark: JournalHistoryMark,
        ) =>
          streamSince({ ...input, mark }).pipe(
            Effect.flatMap((since) =>
              since === undefined
                ? fullRead
                : Effect.succeed<KeptConversation>({
                    rewinds: [],
                    items:
                      since.items.length === 0
                        ? kept.items
                        : [...kept.items, ...since.items],
                    mark: since.mark,
                    order: kept.order,
                    unnoted: since.items,
                  }),
            ),
          )
        const value =
          held === undefined || heldMark === undefined || !usable
            ? yield* fullRead
            : held.appends === counts.appends
              ? held.value
              : yield* extendedRead(held.value, heldMark)
        if (!behind && !counts.unsettled && value.mark !== undefined) {
          if (value.order !== undefined) noteOrdered(value.order, value.unnoted)
          reads.set(key, {
            subject: input.subject,
            incarnation: counts.incarnation,
            appends: counts.appends,
            rolledBack: counts.rolledBack,
            collections,
            value: { ...value, unnoted: [] },
          })
        }
        return value.items
      })

    const localTreeTasks = (place: ConversationPlace) =>
      treeTaskIds(database, place.rootId).pipe(
        Effect.mapError(readFailed("The root Task's Tasks could not be read.")),
      )

    const treeTasks = (input: {
      readonly place: ConversationPlace
      readonly reader: JournalHistoryReader
    }) =>
      Effect.gen(function* () {
        const local = yield* localTreeTasks(input.place)
        const named =
          input.reader.kind !== "person"
            ? []
            : yield* reader
                .subjects({
                  reader: input.reader,
                  scope: journalSpaceScope(input.place.spaceId),
                  group: "conversation",
                  recordSchemaVersions:
                    conversationTurnKind.recordSchemaVersions,
                  family: "task",
                  rootId: input.place.rootId,
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new ConversationJournalError({
                        code: "read_failed",
                        message: `The root Task's conversation Tasks could not be read: ${cause.message}`,
                        cause,
                      }),
                  ),
                )
        return [...new Set([...local, ...named])].toSorted(compareCanonicalText)
      })

    const heads = (input: {
      readonly place: ConversationPlace
      readonly reader: JournalHistoryReader
    }) =>
      Effect.gen(function* () {
        const tasks = yield* treeTasks(input).pipe(
          Effect.catchIf(
            (cause) => cause.cause instanceof JournalReadRefused,
            () => Effect.succeed<ReadonlyArray<string>>([]),
          ),
        )
        return yield* reader
          .frontier({
            reader: input.reader,
            scope: journalSpaceScope(input.place.spaceId),
            streams: tasks.map((subject) => ({
              group: "conversation" as const,
              subject,
            })),
          })
          .pipe(
            Effect.catchTag("JournalReadRefused", () =>
              Effect.succeed<ReadonlyArray<string>>([]),
            ),
            Effect.mapError(
              (cause) =>
                new ConversationJournalError({
                  code: "read_failed",
                  message: `The conversation heads could not be read: ${cause.message}`,
                  cause,
                }),
            ),
          )
      })

    const seen: ConversationReaderApi["seen"] = (input) =>
      Effect.gen(function* () {
        const citing = conversationTurnKind.recordSchemaVersions
        const local = yield* localTreeTasks(input.place)
        const frontier = yield* reader
          .treeFrontier({
            reader: input.reader,
            scope: journalSpaceScope(input.place.spaceId),
            group: "conversation",
            citing,
            family: "task",
            rootId: input.place.rootId,
            local,
          })
          .pipe(
            Effect.catchTag("JournalReadRefused", () =>
              Effect.succeed<ReadonlyArray<string>>([]),
            ),
            Effect.mapError(
              (cause) =>
                new ConversationJournalError({
                  code: "read_failed",
                  message: `The conversation heads could not be read: ${cause.message}`,
                  cause,
                }),
            ),
          )
        return frontier.slice(0, JOURNAL_ENTRY_CAUSES_MAX)
      })

    const hasConversation: ConversationReaderApi["hasConversation"] = (input) =>
      heads(input).pipe(Effect.map((found) => found.length > 0))

    const rewindVersions = journalReadableRecordSchemaVersions(
      TASK_REWIND_SET,
      TASK_REWIND_SET_VERSION,
    )

    const rewound = (place: ConversationPlace) =>
      database.db
        .select({ recordId: outerRecords.recordId })
        .from(outerRecords)
        .where(
          and(
            eq(outerRecords.scopeKind, "space"),
            eq(
              outerRecords.scopeIdentityId,
              journalScopeIdentityId(journalSpaceScope(place.spaceId)),
            ),
            eq(outerRecords.recordFamily, "task_settings"),
            eq(outerRecords.recordRef, place.rootId),
            inArray(outerRecords.recordSchemaVersion, [...rewindVersions]),
            recordTakesEffect,
          ),
        )
        .limit(1)
        .get()
        .pipe(
          Effect.map((found) => found !== undefined),
          Effect.mapError(
            readFailed("Whether the root Task was rewound is unreadable."),
          ),
        )

    const rewindsOf = (input: {
      readonly place: ConversationPlace
      readonly reader: JournalHistoryReader
    }) =>
      rewound(input.place).pipe(
        Effect.flatMap((found) =>
          found
            ? readStream({
                place: input.place,
                subject: input.place.rootId,
                reader: input.reader,
                group: "task_settings",
                kinds: [TASK_REWIND_SET],
              }).pipe(
                Effect.map((items) =>
                  keptRewinds(
                    items.filter(
                      (
                        item,
                      ): item is Extract<
                        ConversationItem,
                        { readonly kind: "rewound" }
                      > => item.kind === "rewound",
                    ),
                  ),
                ),
              )
            : Effect.succeed([]),
        ),
      )

    const taskConversation: ConversationReaderApi["taskConversation"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const taskReader = input.reader ?? {
          kind: "task" as const,
          taskId: input.taskId,
        }
        const whole =
          input.afterEntryId === undefined && input.limit === undefined
        const own = (items: ReadonlyArray<ConversationItem>) =>
          items.filter((item) => conversationItemTaskId(item) === input.taskId)
        if (
          !whole ||
          taskReader.kind !== "task" ||
          taskReader.taskId !== input.taskId
        ) {
          const onRoot = whole
            ? yield* rewindsOf({ place, reader: taskReader })
            : []
          const onTask = yield* readStream({
            place,
            subject: input.taskId,
            reader: taskReader,
            afterEntryId: input.afterEntryId,
            limit: input.limit,
          })
          return orderConversation(own([...onRoot, ...onTask]))
        }
        const rewoundHere =
          place.rootId === input.taskId &&
          reader.readsTogether("conversation", "task_settings")
        const onRoot = rewoundHere
          ? undefined
          : yield* rewindsOf({ place, reader: taskReader })
        const stream = { place, subject: input.taskId, reader: taskReader }
        const fullRead = markedStream(stream).pipe(
          Effect.map(({ items: onTask, mark }): KeptConversation => {
            const rewinds = onRoot ?? rewindsAmong(onTask)
            const listed = own([...rewinds, ...onTask])
            const items = orderConversation(listed)
            return {
              rewinds,
              items,
              mark,
              order:
                mark === undefined
                  ? undefined
                  : conversationOrderOf(listed, items),
              unnoted: [],
            }
          }),
        )
        const extendedRead = (held: KeptConversation) => {
          const { mark, order } = held
          return mark === undefined || order === undefined
            ? fullRead
            : streamSince({ ...stream, mark }).pipe(
                Effect.flatMap((since) => {
                  if (
                    since === undefined ||
                    (onRoot === undefined &&
                      since.items.some((item) => item.kind === "rewound"))
                  )
                    return fullRead
                  const fresh = own(since.items)
                  const appended =
                    fresh.length === 0
                      ? []
                      : orderedAfter(order, held.items.at(-1)?.entry, fresh)
                  return appended === undefined
                    ? fullRead
                    : Effect.succeed<KeptConversation>({
                        rewinds: held.rewinds,
                        items:
                          appended.length === 0
                            ? held.items
                            : [...held.items, ...appended],
                        mark: since.mark,
                        order,
                        unnoted: appended,
                      })
                }),
              )
        }
        const scopeIdentityId = journalScopeIdentityId(
          journalSpaceScope(place.spaceId),
        )
        const counts = journalSubjectCounts(
          database,
          "space",
          scopeIdentityId,
          input.taskId,
        )
        const collections = journalCollectionMark(
          database,
          "space",
          scopeIdentityId,
        )
        const behind = yield* journalSnapshotBehind(database)
        const reads = heldConversationsOf(database)
        const key = JSON.stringify([place.spaceId, input.taskId])
        const held = behind ? undefined : reads.get(key)
        const usable =
          held !== undefined &&
          held.incarnation === counts.incarnation &&
          held.rolledBack === counts.rolledBack &&
          held.appends <= counts.appends &&
          (onRoot === undefined || sameRewinds(held.value.rewinds, onRoot)) &&
          contentStillKept({ database, scopeIdentityId, held, collections })
        const value =
          held === undefined || !usable
            ? yield* fullRead
            : held.appends === counts.appends
              ? held.value
              : yield* extendedRead(held.value)
        if (!behind && !counts.unsettled) {
          if (value.order !== undefined) noteOrdered(value.order, value.unnoted)
          reads.set(key, {
            subject: input.taskId,
            incarnation: counts.incarnation,
            appends: counts.appends,
            rolledBack: counts.rolledBack,
            collections,
            value: { ...value, unnoted: [] },
          })
        }
        return value.items
      })

    const attachedFiles: ConversationReaderApi["attachedFiles"] = (input) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const rows = yield* readTaskTurnRows({
          database,
          tasks: [{ spaceId: place.spaceId, taskId: input.taskId }],
        }).pipe(
          Effect.mapError(readFailed("The Task's turns could not be read.")),
        )
        const withFiles = (rows.get(input.taskId) ?? []).filter(
          (row) => row.attached !== 0,
        )
        if (withFiles.length === 0) return []
        const journal = directJournalReads(database)
        const turnIds: Array<string> = []
        for (const row of withFiles) {
          const turnId =
            row.turnId ??
            (yield* storedTurnId(journal, row.entryId).pipe(
              Effect.mapError(
                readFailed("The Task's turn identity could not be read."),
              ),
            ))
          if (turnId !== null) turnIds.push(turnId)
        }
        if (turnIds.length === 0) return []
        const entries = yield* turnEntries({
          taskId: input.taskId,
          turnIds,
        })
        return [...entries.values()].flatMap((item) => item.attached)
      })

    const newestTurnRows = (input: {
      readonly place: ConversationPlace
      readonly taskId: string
      readonly before: number | undefined
    }) => {
      const turns = sql.identifier("newest_turns")
      return database.db
        .all(
          sql`select ${outerRecords.recordId} as entryId, ${outerRecords.commandId} as commandId, ${outerRecords.position} as position from ${outerRecords} where ${outerRecords}.rowid in (select ${turns}.rowid from ${outerRecords} as ${turns} indexed by outer_records_record_position_idx where ${turns}.scope_kind = 'space' and ${turns}.scope_identity_id = ${input.place.spaceId} and ${turns}.record_family = 'conversation' and ${turns}.record_schema_version in (select value from json_each(${JSON.stringify(conversationTurnKind.recordSchemaVersions)})) and ${turns}.record_ref = ${input.taskId} and ${turns}.state <> 'set_aside'${input.before === undefined ? sql`` : sql` and ${turns}.position < ${input.before}`} order by ${turns}.position desc limit ${LATEST_TURN_PAGE}) order by ${outerRecords.position} desc`,
        )
        .pipe(
          Effect.flatMap(decodeNewestTurnRows),
          Effect.mapError(readFailed("The Task's turns could not be read.")),
        )
    }

    const latestTurn: ConversationReaderApi["latestTurn"] = (input) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const taskReader = { kind: "task" as const, taskId: input.taskId }
        let before: number | undefined = undefined
        for (;;) {
          const page: ReadonlyArray<NewestTurnRow> = yield* newestTurnRows({
            place,
            taskId: input.taskId,
            before,
          })
          const oldest = page.at(-1)
          if (oldest === undefined) return undefined
          before = oldest.position
          const commandIds = page.flatMap((row) =>
            row.commandId === null ? [] : [row.commandId],
          )
          const read =
            commandIds.length === 0
              ? []
              : yield* reader
                  .commands({
                    reader: taskReader,
                    scope: journalSpaceScope(place.spaceId),
                    group: "conversation",
                    subject: input.taskId,
                    commandIds,
                  })
                  .pipe(
                    Effect.mapError(
                      readFailed(
                        `The ${CONVERSATION_TURN}s of Task ${input.taskId} could not be read.`,
                      ),
                    ),
                  )
          const byEntry = new Map<
            string,
            Extract<ConversationItem, { readonly kind: "turn" }>
          >()
          for (const result of read) {
            if (Result.isFailure(result)) continue
            for (const item of (yield* Effect.forEach(
              result.success,
              heldConversationItemOf,
            )).flat())
              if (item.kind === "turn" && item.value.taskId === input.taskId)
                byEntry.set(item.entry.entryId, item)
          }
          for (const row of page) {
            const item =
              byEntry.get(row.entryId) ??
              (row.commandId === null
                ? yield* entry({ reader: taskReader, entryId: row.entryId })
                : undefined)
            if (
              item?.kind === "turn" &&
              item.value.taskId === input.taskId &&
              input.matching(item)
            )
              return item
          }
          if (page.length < LATEST_TURN_PAGE) return undefined
        }
      })

    const modelCallRecorded: ConversationReaderApi["modelCallRecorded"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const scope = journalSpaceScope(place.spaceId)
        const found = yield* database.db
          .select({ recordId: outerRecords.recordId })
          .from(outerRecords)
          .where(
            and(
              eq(outerRecords.scopeKind, scope.kind),
              eq(outerRecords.scopeIdentityId, journalScopeIdentityId(scope)),
              eq(outerRecords.recordFamily, conversationModelCallKind.group),
              inArray(outerRecords.recordSchemaVersion, [
                ...conversationModelCallKind.recordSchemaVersions,
              ]),
              eq(outerRecords.recordRef, input.taskId),
              recordTakesEffect,
            ),
          )
          .limit(1)
          .get()
          .pipe(
            Effect.mapError(
              readFailed("The Task's recorded model calls are unreadable."),
            ),
          )
        return found !== undefined
      })

    const messageTail: ConversationReaderApi["messageTail"] = (input) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const scope = journalSpaceScope(place.spaceId)
        const last = yield* database.db
          .select({ recordId: outerRecords.recordId })
          .from(outerRecords)
          .where(
            and(
              eq(outerRecords.scopeKind, scope.kind),
              eq(outerRecords.scopeIdentityId, journalScopeIdentityId(scope)),
              eq(outerRecords.recordFamily, "conversation"),
              eq(outerRecords.recordRef, input.taskId),
              recordTakesEffect,
            ),
          )
          .orderBy(desc(outerRecords.position))
          .limit(1)
          .get()
          .pipe(
            Effect.mapError(
              readFailed("The Task's latest conversation entry is unreadable."),
            ),
          )
        if (last === undefined || last.recordId === input.afterEntryId)
          return { cursor: input.afterEntryId, messages: [] }
        const items = yield* readStream({
          place,
          subject: input.taskId,
          reader: { kind: "task", taskId: input.taskId },
          afterEntryId: input.afterEntryId,
          kinds: [MESSAGE_SENT],
        })
        return {
          cursor: last.recordId,
          messages: orderConversation(items).filter(
            (
              item,
            ): item is Extract<
              ConversationItem,
              { readonly kind: "message" }
            > =>
              item.kind === "message" &&
              conversationItemTaskId(item) === input.taskId,
          ),
        }
      })

    const sentInto = (input: {
      readonly place: ConversationPlace
      readonly reader: JournalHistoryReader
      readonly tasks: ReadonlyArray<string>
      readonly after: ThreadCursor["sent"]
    }) =>
      Effect.gen(function* () {
        const unchanged: SentInto = { items: [], sent: input.after }
        if (input.reader.kind !== "person") return unchanged
        const senders = yield* reader
          .subjects({
            reader: input.reader,
            scope: journalSpaceScope(input.place.spaceId),
            group: "conversation",
            recordSchemaVersions: SENT_INTO_RECORD_VERSIONS,
            family: "task",
          })
          .pipe(
            Effect.catchTag("JournalReadRefused", () =>
              Effect.succeed<ReadonlyArray<string>>([]),
            ),
            Effect.mapError(
              readFailed("The Tasks that sent into the thread are unreadable."),
            ),
          )
        const subjects = senders.filter(
          (subject) => !input.tasks.includes(subject),
        )
        if (subjects.length === 0) return unchanged
        let sent = input.after
        const listed: Array<
          Extract<JournalHistoryItem, { readonly status: "read" }>
        > = []
        let before: {
          readonly authoredAt: string
          readonly entryId: string
        } | null = null
        while (true) {
          const page: ReadonlyArray<JournalListingItem> = yield* reader
            .listing({
              reader: input.reader,
              scope: journalSpaceScope(input.place.spaceId),
              group: "conversation",
              recordSchemaVersions: SENT_INTO_RECORD_VERSIONS,
              subjects,
              destinationTaskIds: input.tasks,
              since: input.after?.authoredAt ?? null,
              until: null,
              before,
              limit: SENT_INTO_PAGE,
            })
            .pipe(
              Effect.catchTag("JournalReadRefused", () =>
                Effect.succeed<ReadonlyArray<JournalListingItem>>([]),
              ),
              Effect.mapError(
                readFailed("The messages sent into the thread are unreadable."),
              ),
            )
          for (const item of page) {
            const position =
              item.status === "read"
                ? {
                    authoredAt: item.entry.authoredAt,
                    entryId: item.entry.entryId,
                  }
                : { authoredAt: item.authoredAt, entryId: item.entryId }
            if (
              sent === null ||
              compareCanonicalText(position.authoredAt, sent.authoredAt) > 0 ||
              (position.authoredAt === sent.authoredAt &&
                compareCanonicalText(position.entryId, sent.entryId) > 0)
            )
              sent = position
            if (item.status === "read") listed.push(item)
          }
          const last: JournalListingItem | undefined = page.at(-1)
          if (page.length < SENT_INTO_PAGE || last === undefined) break
          before = {
            authoredAt:
              last.status === "read" ? last.entry.authoredAt : last.authoredAt,
            entryId: last.status === "read" ? last.entry.entryId : last.entryId,
          }
        }
        const after = input.after
        const items = yield* Effect.forEach(
          listed.filter(
            (item) =>
              after === null ||
              item.entry.authoredAt !== after.authoredAt ||
              compareCanonicalText(item.entry.entryId, after.entryId) > 0,
          ),
          heldConversationItemOf,
        )
        return {
          items: items
            .flat()
            .filter(
              (item) =>
                (item.kind === "message" || item.kind === "reaction") &&
                "destination" in item.value &&
                item.value.destination.kind === "conversation" &&
                input.tasks.includes(item.value.destination.taskId),
            ),
          sent,
        }
      })

    const continuingTasks = (taskIds: ReadonlyArray<string>) =>
      database.db
        .select({
          taskId: taskRows.taskId,
          continues: sql<string>`json_extract(${taskRows.forkTurnsJson}, '$.fromTaskId')`,
        })
        .from(taskRows)
        .where(
          and(
            eq(taskRows.taskId, taskRows.rootId),
            inArray(
              sql`json_extract(${taskRows.forkTurnsJson}, '$.fromTaskId')`,
              [...taskIds],
            ),
            sql`json_extract(${taskRows.definitionJson}, '$.metadata.createdBy') IS NULL`,
          ),
        )
        .orderBy(taskRows.createdAt, taskRows.taskId)
        .all()
        .pipe(
          Effect.mapError(
            readFailed("The Tasks that continue a thread are unreadable."),
          ),
        )

    const threadChains = (heads: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const chains = new Map(
          heads.map((head): [string, Array<string>] => [head, [head]]),
        )
        const headOf = new Map(heads.map((head) => [head, head] as const))
        let newest: ReadonlyArray<string> = heads
        while (newest.length > 0) {
          const found: Array<string> = []
          for (const row of yield* continuingTasks(newest)) {
            const head = headOf.get(row.continues)
            if (head === undefined || headOf.has(row.taskId)) continue
            headOf.set(row.taskId, head)
            chains.get(head)?.push(row.taskId)
            found.push(row.taskId)
          }
          newest = found
        }
        return chains
      })

    const threadTasks = (taskId: string) =>
      threadChains([taskId]).pipe(
        Effect.map((chains) => chains.get(taskId) ?? [taskId]),
      )

    const closedTasks = (taskIds: ReadonlyArray<string>) =>
      database.db
        .select({ taskId: taskRows.taskId })
        .from(taskRows)
        .where(
          and(
            inArray(taskRows.taskId, [...taskIds]),
            inArray(taskRows.status, ["succeeded", "failed", "canceled"]),
          ),
        )
        .all()
        .pipe(
          Effect.map((rows) => new Set(rows.map((row) => row.taskId))),
          Effect.mapError(
            readFailed("Whether a thread's Tasks are closed is unreadable."),
          ),
        )

    const thread: ConversationReaderApi["thread"] = (taskId) =>
      Effect.gen(function* () {
        const tasks = yield* threadTasks(taskId)
        const closed = yield* closedTasks(tasks.slice(-1))
        return { tasks, resolved: closed.size > 0 }
      })

    const takenElsewhere = (input: {
      readonly tasks: ReadonlyArray<string>
      readonly turnIds: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const seen = new Map<string, string | null>()
        if (input.turnIds.length === 0 || input.tasks.length === 0) return seen
        const personId =
          (yield* database.db
            .select({ personId: outerServerSettings.hostOwnerPersonId })
            .from(outerServerSettings)
            .get())?.personId ?? null
        if (personId === null) return seen
        const local = yield* Effect.serviceOption(LocalComputerIdentity)
        const here = Option.isNone(local)
          ? null
          : (yield* local.value.current()).computerId
        const placed = (yield* database.db
          .select({
            taskId: executionAttempts.taskId,
            attemptId: executionAttempts.attemptId,
            computerId: executionAttempts.computerId,
          })
          .from(executionAttempts)
          .where(
            and(
              inArray(executionAttempts.taskId, [...input.tasks]),
              isNull(executionAttempts.outcome),
              isNotNull(executionAttempts.computerId),
              ...(here === null
                ? []
                : [ne(executionAttempts.computerId, here)]),
            ),
          )
          .all()).flatMap(({ computerId, ...at }) =>
          computerId === null ? [] : [{ ...at, computerId }],
        )
        const running = new Set(placed.map(({ attemptId }) => attemptId))
        if (running.size === 0) return seen
        for (const turn of seenTurnsKnown({
          database,
          tasks: input.tasks,
          turnIds: input.turnIds,
          running,
        }))
          seen.set(seenTurnKey(turn.taskId, turn.turnId), turn.at)
        const asks = new Map<
          string,
          Array<{ readonly taskId: string; readonly turnIds: Array<string> }>
        >()
        for (const at of placed) {
          if (!running.has(at.attemptId)) continue
          const unseen = input.turnIds.filter(
            (turnId) => !seen.has(seenTurnKey(at.taskId, turnId)),
          )
          const asked = asks.get(at.computerId) ?? []
          if (
            unseen.length === 0 ||
            asked.some((turns) => turns.taskId === at.taskId)
          )
            continue
          asks.set(at.computerId, [
            ...asked,
            { taskId: at.taskId, turnIds: unseen },
          ])
        }
        const reads = yield* Effect.forEach(
          [...asks],
          ([computerId, turns]) =>
            askComputerStatus({
              personId,
              computerId,
              name: computerId,
              ask: { turns },
            }),
          { concurrency: "unbounded" },
        )
        for (const read of reads) {
          if (read.kind !== "status") continue
          rememberSeenTurns(database, read.status.turns)
          for (const turn of read.status.turns)
            if (turn.attemptId !== null && running.has(turn.attemptId))
              seen.set(seenTurnKey(turn.taskId, turn.turnId), turn.at)
        }
        return seen
      }).pipe(
        Effect.mapError(
          readFailed("The turns other computers took are unreadable."),
        ),
      )

    const takenBy = (taskId: string) =>
      keptTakenTurns(database)
        .read(
          taskId,
          "",
          database.db
            .select({
              turnId: executionInputs.ref,
              consumedAt: executionInputs.consumedAt,
            })
            .from(executionInputs)
            .where(
              and(
                eq(executionInputs.taskId, taskId),
                eq(executionInputs.kind, "turn"),
                eq(executionInputs.state, "consumed"),
              ),
            )
            .all()
            .pipe(
              Effect.map(
                (rows) =>
                  new Map(rows.map((row) => [row.turnId, row.consumedAt])),
              ),
            ),
        )
        .pipe(
          Effect.mapError(
            readFailed("The thread's taken turns are unreadable."),
          ),
        )

    const takenHere: ConversationReaderApi["takenTurns"] = (input) =>
      input.turnIds.length === 0 || input.tasks.length === 0
        ? Effect.succeed(new Map<string, string | null>())
        : input.turnIds.length > TAKEN_LOOKUPS_MOST
          ? Effect.forEach(input.tasks, (taskId) =>
              takenBy(taskId).pipe(
                Effect.map((consumed) =>
                  input.turnIds.flatMap((turnId) =>
                    consumed.has(turnId)
                      ? [
                          [
                            seenTurnKey(taskId, turnId),
                            consumed.get(turnId) ?? null,
                          ] as const,
                        ]
                      : [],
                  ),
                ),
              ),
            ).pipe(Effect.map((found) => new Map(found.flat())))
          : database.db
              .select({
                taskId: executionInputs.taskId,
                turnId: executionInputs.ref,
                consumedAt: executionInputs.consumedAt,
              })
              .from(executionInputs)
              .where(
                and(
                  inArray(executionInputs.taskId, [...input.tasks]),
                  eq(executionInputs.kind, "turn"),
                  sql`+${executionInputs.state} = ${"consumed"}`,
                  inArray(executionInputs.ref, [...input.turnIds]),
                ),
              )
              .all()
              .pipe(
                Effect.map(
                  (rows) =>
                    new Map(
                      rows.map((row) => [
                        seenTurnKey(row.taskId, row.turnId),
                        row.consumedAt,
                      ]),
                    ),
                ),
                Effect.mapError(
                  readFailed("The thread's taken turns are unreadable."),
                ),
              )

    const rowTurnIds = (rows: ReadonlyArray<TaskTurnRow>) => {
      const known = turnIdsOfRows.get(rows)
      return known !== undefined
        ? Effect.succeed(known)
        : Effect.forEach(rows, (row) =>
            row.turnId === null
              ? storedTurnId(directJournalReads(database), row.entryId)
              : Effect.succeed(row.turnId),
          ).pipe(
            Effect.tap((turnIds) =>
              Effect.sync(() => turnIdsOfRows.set(rows, turnIds)),
            ),
            Effect.mapError(readFailed("The thread's turns are unreadable.")),
          )
    }

    const takenTurns: ConversationReaderApi["takenTurns"] = (input) =>
      takenHere(input).pipe(
        Effect.flatMap((here) => {
          const left = input.turnIds.filter((turnId) =>
            input.tasks.every(
              (taskId) => !here.has(seenTurnKey(taskId, turnId)),
            ),
          )
          return left.length === 0
            ? Effect.succeed(here)
            : takenElsewhere({ tasks: input.tasks, turnIds: left }).pipe(
                Effect.map((elsewhere) => new Map([...elsewhere, ...here])),
              )
        }),
      )

    const threadConversation: ConversationReaderApi["threadConversation"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const { tasks, resolved } = yield* thread(input.taskId)
        const onRoot =
          input.after === undefined && place.rootId === input.taskId
            ? yield* rewindsOf({ place, reader: input.reader })
            : []
        const onTasks = yield* Effect.forEach(tasks, (taskId) =>
          input.after === undefined
            ? heldStream({ place, subject: taskId, reader: input.reader })
            : readStream({
                place,
                subject: taskId,
                reader: input.reader,
                afterEntryId: input.after.streams[taskId],
              }),
        )
        const sent = yield* sentInto({
          place,
          reader: input.reader,
          tasks,
          after: input.after?.sent ?? null,
        })
        const own = yield* database.db
          .select({
            metadata: sql<
              string | null
            >`json_extract(${taskRows.definitionJson}, '$.metadata')`,
          })
          .from(taskRows)
          .where(eq(taskRows.taskId, input.taskId))
          .get()
          .pipe(
            Effect.mapError(readFailed("The thread's anchor is unreadable.")),
          )
        const seenTurns = yield* takenTurns({
          tasks,
          turnIds: onTasks
            .flat()
            .flatMap((item) =>
              item.kind === "turn" ? [item.value.turnId] : [],
            ),
        })
        return {
          anchor: threadAnchorOf(own?.metadata ?? null),
          tasks,
          resolved,
          items: orderConversation([
            ...onRoot,
            ...onTasks
              .flat()
              .filter(
                (item) =>
                  item.kind !== "message" ||
                  item.value.destination.kind === "channel" ||
                  tasks.includes(item.value.destination.taskId),
              ),
            ...sent.items,
          ]),
          sent: sent.sent,
          seenTurns,
        }
      })

    const recordsThrough = database.db
      .select({ through: sql<number | null>`max(rowid)` })
      .from(outerRecords)
      .get()
      .pipe(
        Effect.map((row) => row?.through ?? 0),
        Effect.mapError(
          readFailed("The Journal's newest entry is unreadable."),
        ),
      )

    const keepable = Effect.gen(function* () {
      const active = yield* SqliteTransactionContext
      return !Option.exists(
        active,
        (transaction) => transaction.database === database.db,
      )
    })

    const sentSince = (input: {
      readonly spaceId: string
      readonly tasks: ReadonlyArray<string>
      readonly through: number
    }) =>
      database.db
        .all(
          sql`select 1 as "found" from ${outerRecords} not indexed where ${and(
            sql`rowid > ${input.through}`,
            eq(outerRecords.scopeKind, "space"),
            eq(
              outerRecords.scopeIdentityId,
              journalScopeIdentityId(journalSpaceScope(input.spaceId)),
            ),
            eq(outerRecords.recordFamily, "conversation"),
            inArray(outerRecords.recordSchemaVersion, [
              ...SENT_INTO_RECORD_VERSIONS,
            ]),
            inArray(
              sql`json_extract(${outerRecords.recordJson}, '$.body.value.value.destination.taskId')`,
              [...input.tasks],
            ),
            recordTakesEffect,
          )} limit 1`,
        )
        .pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.mapError(
            readFailed("The messages sent into the thread are unreadable."),
          ),
        )

    const subjectMarks = (input: {
      readonly spaceId: string
      readonly tasks: ReadonlyArray<string>
    }) =>
      input.tasks.map((subject) =>
        journalSubjectCounts(
          database,
          "space",
          journalScopeIdentityId(journalSpaceScope(input.spaceId)),
          subject,
        ),
      )

    const threadMark: ConversationReaderApi["threadMark"] = (input) =>
      Effect.gen(function* () {
        const subjects = subjectMarks(input)
        if (subjects.some((counts) => counts.unsettled) || !(yield* keepable))
          return undefined
        const collections = journalCollectionMark(
          database,
          "space",
          journalScopeIdentityId(journalSpaceScope(input.spaceId)),
        )
        return {
          subjects: subjects.map(({ incarnation, appends, rolledBack }) => ({
            incarnation,
            appends,
            rolledBack,
          })),
          collections,
          through: yield* recordsThrough,
        } satisfies ThreadMark
      })

    const threadMarkHolds: ConversationReaderApi["threadMarkHolds"] = (input) =>
      Effect.gen(function* () {
        if (!(yield* keepable)) return undefined
        const subjects = subjectMarks(input)
        const collections = journalCollectionMark(
          database,
          "space",
          journalScopeIdentityId(journalSpaceScope(input.spaceId)),
        )
        if (
          collections.epoch !== input.mark.collections.epoch ||
          collections.collections !== input.mark.collections.collections ||
          subjects.length !== input.mark.subjects.length ||
          subjects.some((counts, at) => {
            const held = input.mark.subjects[at]
            return (
              held === undefined ||
              counts.unsettled ||
              counts.incarnation !== held.incarnation ||
              counts.appends !== held.appends ||
              counts.rolledBack !== held.rolledBack
            )
          })
        )
          return undefined
        const through = yield* recordsThrough
        return (yield* sentSince({
          spaceId: input.spaceId,
          tasks: input.tasks,
          through: input.mark.through,
        }))
          ? undefined
          : { ...input.mark, through }
      })

    const keptTails = makeWeighedCache<string, KeptTail>({
      entries: TAILS_KEPT,
      bytes: TAIL_BYTES,
      weigh: (kept) => kept.items.length * CONVERSATION_ITEM_HELD_BYTES,
    })

    const keptSent = makeWeighedCache<string, KeptSentInto>({
      entries: SENT_INTO_KEPT,
      bytes: SENT_INTO_KEPT_BYTES,
      weigh: (kept) => kept.value.items.length * CONVERSATION_ITEM_HELD_BYTES,
    })

    onJournalSubjectForgotten((forgotten, subject) => {
      if (forgotten.db !== database.db) return
      keptContent.delete(subject)
      keptTails.deleteWhere((kept) => kept.subject === subject)
      keptSent.clear()
    })

    const streamTail = (input: {
      readonly place: ConversationPlace
      readonly subject: string
      readonly reader: JournalHistoryReader
      readonly newest: number
    }) =>
      Effect.gen(function* () {
        const scope = journalSpaceScope(input.place.spaceId)
        const scopeIdentityId = journalScopeIdentityId(scope)
        const counts = journalSubjectCounts(
          database,
          "space",
          scopeIdentityId,
          input.subject,
        )
        const collections = journalCollectionMark(
          database,
          "space",
          scopeIdentityId,
        )
        const behind = yield* journalSnapshotBehind(database)
        const key = JSON.stringify([
          "tail",
          input.place.spaceId,
          input.subject,
          input.reader.kind,
          input.reader.kind === "person"
            ? input.reader.personId
            : input.reader.taskId,
          input.newest,
        ])
        const held = behind ? undefined : keptTails.get(key)
        const fresh = reader
          .tail({
            reader: input.reader,
            scope,
            group: "conversation",
            subject: input.subject,
            kinds: CONVERSATION_ITEM_KINDS,
            newest: input.newest,
          })
          .pipe(
            Effect.mapError(streamUnreadable),
            Effect.flatMap((tail) =>
              conversationOfHistory(tail.items).pipe(
                Effect.map(
                  (items): KeptTail => ({
                    subject: input.subject,
                    incarnation: counts.incarnation,
                    appends: counts.appends,
                    rolledBack: counts.rolledBack,
                    collections,
                    whole: tail.whole,
                    unread: tail.unread,
                    mark: tail.mark,
                    items,
                  }),
                ),
              ),
            ),
          )
        const usable =
          held !== undefined &&
          held.incarnation === counts.incarnation &&
          held.rolledBack === counts.rolledBack &&
          held.appends <= counts.appends &&
          held.collections.epoch === collections.epoch &&
          held.collections.collections === collections.collections
        const extended = (kept: KeptTail, mark: JournalHistoryMark) =>
          reader
            .historySince({
              reader: input.reader,
              scope,
              group: "conversation",
              subject: input.subject,
              kinds: CONVERSATION_ITEM_KINDS,
              mark,
            })
            .pipe(
              Effect.mapError(streamUnreadable),
              Effect.flatMap((since) =>
                since === undefined ||
                kept.items.length + since.items.length >
                  TAIL_EXTENDED_MOST * input.newest
                  ? fresh
                  : conversationOfHistory(since.items).pipe(
                      Effect.map(
                        (items): KeptTail => ({
                          ...kept,
                          appends: counts.appends,
                          mark: since.mark,
                          items:
                            items.length === 0
                              ? kept.items
                              : [...kept.items, ...items],
                        }),
                      ),
                    ),
              ),
            )
        const value =
          held === undefined || !usable
            ? yield* fresh
            : held.appends === counts.appends
              ? held
              : held.mark === undefined
                ? yield* fresh
                : yield* extended(held, held.mark)
        if (!behind && !counts.unsettled) keptTails.set(key, value)
        return value
      })

    const keptSentInto = (input: {
      readonly place: ConversationPlace
      readonly reader: JournalHistoryReader
      readonly tasks: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        if (
          input.reader.kind !== "person" ||
          !(yield* keepable) ||
          (yield* journalSnapshotBehind(database))
        )
          return yield* sentInto({ ...input, after: null })
        const key = JSON.stringify([
          input.place.spaceId,
          input.reader.personId,
          input.tasks,
        ])
        const collections = journalCollectionMark(
          database,
          "space",
          journalScopeIdentityId(journalSpaceScope(input.place.spaceId)),
        )
        const held = keptSent.get(key)
        const through = yield* recordsThrough
        if (
          held !== undefined &&
          held.collections.epoch === collections.epoch &&
          held.collections.collections === collections.collections &&
          !(yield* sentSince({
            spaceId: input.place.spaceId,
            tasks: input.tasks,
            through: held.through,
          }))
        ) {
          if (held.through < through) keptSent.set(key, { ...held, through })
          return held.value
        }
        const value = yield* sentInto({ ...input, after: null })
        keptSent.set(key, { through, collections, value })
        return value
      })

    const olderWaiting = (input: {
      readonly place: ConversationPlace
      readonly tasks: ReadonlyArray<string>
      readonly held: ReadonlySet<string>
      readonly wanted: number
    }) =>
      Effect.gen(function* () {
        const found: Array<
          Extract<ConversationItem, { readonly kind: "turn" }>
        > = []
        for (const taskId of input.tasks.toReversed()) {
          const rows = (yield* readTaskTurnRows({
            database,
            tasks: [{ spaceId: input.place.spaceId, taskId }],
          }).pipe(
            Effect.mapError(readFailed("The thread's turns are unreadable.")),
          )).get(taskId)
          const turnIds = yield* rowTurnIds(rows ?? [])
          const consumed =
            (rows ?? []).length === 0
              ? new Map<string, string | null>()
              : yield* takenBy(taskId)
          const listed = new Set<string>()
          let at = (rows ?? []).length
          while (at > 0 && found.length < input.wanted) {
            const notHere: Array<string> = []
            while (at > 0 && notHere.length < WAITING_TURNS_READ) {
              at -= 1
              const row = rows?.[at]
              const turnId = turnIds[at]
              if (
                row === undefined ||
                turnId === undefined ||
                turnId === null ||
                input.held.has(row.entryId) ||
                consumed.has(turnId) ||
                listed.has(turnId)
              )
                continue
              listed.add(turnId)
              notHere.push(turnId)
            }
            if (notHere.length === 0) break
            const seen = yield* takenElsewhere({
              tasks: input.tasks,
              turnIds: notHere,
            })
            const unseen = notHere.filter(
              (turnId) => !seen.has(seenTurnKey(taskId, turnId)),
            )
            const read = yield* turnEntries({ taskId, turnIds: unseen })
            for (const turnId of unseen) {
              const item = read.get(turnId)
              if (item !== undefined && !isReactionTurn(item.turn))
                found.push(item)
            }
          }
          if (found.length >= input.wanted) break
        }
        return orderConversation(found)
          .slice(-input.wanted)
          .map(
            (item): ThreadWaitingTurn => ({
              taskId: item.value.taskId,
              turnId: item.value.turnId,
              entryId: item.entry.entryId,
            }),
          )
      })

    const waitingTurns: ConversationReaderApi["waitingTurns"] = (input) =>
      Effect.gen(function* () {
        const rows = yield* database.db
          .select({
            scopeKind: outerRecords.scopeKind,
            spaceId: outerRecords.scopeIdentityId,
            family: outerRecords.recordFamily,
            version: outerRecords.recordSchemaVersion,
            subject: outerRecords.recordRef,
            entryId: outerRecords.recordId,
            turnId: sql<
              string | null
            >`json_extract(${outerRecords.recordJson}, '$.body.value.value.turnId')`,
          })
          .from(outerRecords)
          .where(
            and(or(...input.refs.map(entryIdsUnderRef)), recordTakesEffect),
          )
          .all()
          .pipe(
            Effect.flatMap(decodeWaitingRows),
            Effect.mapError(readFailed("The thread's turns are unreadable.")),
          )
        const tasks = new Set(input.tasks)
        const versions = new Set<string>(
          conversationTurnKind.recordSchemaVersions,
        )
        const found = new Map<string, ThreadWaitingTurn>()
        for (const row of rows) {
          if (
            row.scopeKind !== "space" ||
            row.spaceId !== input.place.spaceId ||
            row.family !== "conversation" ||
            !versions.has(row.version) ||
            !tasks.has(row.subject)
          )
            continue
          const turnId =
            row.turnId ??
            (yield* storedTurnId(
              directJournalReads(database),
              row.entryId,
            ).pipe(
              Effect.mapError(readFailed("The thread's turns are unreadable.")),
            ))
          if (turnId !== null)
            found.set(threadWaitingRef(row.entryId), {
              taskId: row.subject,
              turnId,
              entryId: row.entryId,
            })
        }
        return input.refs.flatMap((ref) => {
          const turn = found.get(ref)
          return turn === undefined ? [] : [turn]
        })
      })

    const referencedBy = (input: {
      readonly reader: JournalHistoryReader
      readonly tasks: ReadonlyArray<string>
      readonly suffix: ReadonlyArray<ConversationItem>
      readonly window: ReadonlyArray<ConversationItem>
      readonly sent: ReadonlyArray<ConversationItem>
    }) =>
      Effect.gen(function* () {
        const held = new Set(input.suffix.map((item) => item.entry.entryId))
        const quotable = new Set(
          input.suffix.flatMap((item) =>
            item.kind === "turn"
              ? [item.entry.entryId, item.value.turnId]
              : item.kind === "message"
                ? [item.entry.entryId]
                : [],
          ),
        )
        const sentById = new Map(
          input.sent.map((item) => [item.entry.entryId, item] as const),
        )
        const found = new Map<string, ConversationItem>()
        const byEntry = (entryId: string) =>
          Effect.gen(function* () {
            if (held.has(entryId) || found.has(entryId)) return
            const sentItem = sentById.get(entryId)
            if (sentItem !== undefined) {
              found.set(entryId, sentItem)
              return
            }
            const item = yield* entry({ reader: input.reader, entryId }).pipe(
              Effect.catchIf(
                (cause) =>
                  cause.cause instanceof JournalReadRefused ||
                  cause.cause instanceof JournalEntryUnreadable,
                () => Effect.succeed(null),
              ),
            )
            if (item !== null && threadMember(input.tasks, item))
              found.set(entryId, item)
          })
        const causes = [
          ...new Set(
            input.window.flatMap((item) =>
              item.kind === "message"
                ? item.entry.causes.flatMap((cause) =>
                    cause.factId === item.entry.entryId ||
                    held.has(cause.factId)
                      ? []
                      : [cause.factId],
                  )
                : [],
            ),
          ),
        ]
        const causedTurns =
          causes.length === 0
            ? []
            : yield* database.db
                .select({ recordId: outerRecords.recordId })
                .from(outerRecords)
                .where(
                  and(
                    inArray(outerRecords.recordId, causes),
                    eq(outerRecords.recordFamily, "conversation"),
                    inArray(outerRecords.recordSchemaVersion, [
                      ...conversationTurnKind.recordSchemaVersions,
                    ]),
                    inArray(outerRecords.recordRef, [...input.tasks]),
                    recordTakesEffect,
                  ),
                )
                .all()
                .pipe(
                  Effect.mapError(
                    readFailed(
                      "The turns the thread's messages answer are unreadable.",
                    ),
                  ),
                )
        for (const { recordId } of causedTurns) yield* byEntry(recordId)
        for (const item of input.window) {
          if (item.kind !== "message") continue
          const replyTo = item.value.replyTo
          if (
            replyTo === null ||
            item.value.destination.kind !== "conversation" ||
            quotable.has(replyTo)
          )
            continue
          if (journalEntryIdOf(replyTo) === null) yield* byEntry(replyTo)
          if ([...found.values()].some((known) => quoted(known, replyTo)))
            continue
          for (const taskId of input.tasks) {
            const turn = yield* turnEntries({ taskId, turnIds: [replyTo] })
            const quotedTurn = turn.get(replyTo)
            if (
              quotedTurn !== undefined &&
              !held.has(quotedTurn.entry.entryId) &&
              threadMember(input.tasks, quotedTurn)
            )
              found.set(quotedTurn.entry.entryId, quotedTurn)
          }
        }
        return orderConversation([...found.values()])
      })

    const threadTail: ConversationReaderApi["threadTail"] = (input) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const { tasks, resolved } = yield* thread(input.taskId)
        const onRoot =
          place.rootId === input.taskId
            ? yield* rewindsOf({ place, reader: input.reader })
            : []
        const sent = yield* keptSentInto({
          place,
          reader: input.reader,
          tasks,
        })
        const own = yield* database.db
          .select({
            metadata: sql<
              string | null
            >`json_extract(${taskRows.definitionJson}, '$.metadata')`,
          })
          .from(taskRows)
          .where(eq(taskRows.taskId, input.taskId))
          .get()
          .pipe(
            Effect.mapError(readFailed("The thread's anchor is unreadable.")),
          )
        for (
          let newest = THREAD_TAIL_FIRST;
          newest <= THREAD_TAIL_MOST;
          newest *= THREAD_TAIL_GROWTH
        ) {
          const tails = yield* Effect.forEach(tasks, (subject) =>
            streamTail({ place, subject, reader: input.reader, newest }),
          )
          const before = input.before
          if (
            before !== undefined &&
            tails.some((tail) => !tail.whole) &&
            ![
              ...onRoot,
              ...sent.items,
              ...tails.flatMap((tail) => tail.items),
            ].some((item) => item.entry.entryId === before)
          )
            continue
          const streams = tails.map((tail) => tail.items)
          const kept = (items: ReadonlyArray<ConversationItem>) =>
            items.filter(
              (item) =>
                item.kind !== "message" ||
                item.value.destination.kind === "channel" ||
                tasks.includes(item.value.destination.taskId),
            )
          const listed = [...onRoot, ...kept(streams.flat()), ...sent.items]
          const ordered = orderConversation(listed)
          if (
            ordered.length !==
              new Set(listed.map((item) => item.entry.entryId)).size ||
            !readyOrdered(ordered)
          )
            return undefined
          const oldest = streams.map(
            (items) => items.map((item) => item.entry).toSorted(readyOrder)[0],
          )
          if (
            tails.some((tail, at) => {
              const first = oldest[at]
              return (
                !tail.whole &&
                first !== undefined &&
                (tail.unread === undefined ||
                  readyOrder(tail.unread, first) >= 0)
              )
            })
          )
            return undefined
          if (tails.some((tail, at) => !tail.whole && oldest[at] === undefined))
            continue
          const newestCut = tails
            .flatMap((tail, at) => {
              const first = oldest[at]
              return tail.whole || first === undefined ? [] : [first]
            })
            .toSorted(readyOrder)
            .at(-1)
          const complete = newestCut === undefined
          const from =
            newestCut === undefined
              ? 0
              : ordered.findIndex(
                  (item) => readyOrder(newestCut, item.entry) < 0,
                )
          const suffix = from < 0 ? [] : ordered.slice(from)
          const earlier = from < 0 ? ordered : ordered.slice(0, from)
          const shown = withoutHarnessEchoes(suffix).filter(
            shownConversationItem,
          )
          const end =
            input.before === undefined
              ? shown.length
              : shown.findIndex((item) => item.entry.entryId === input.before)
          if (end < 0) {
            if (complete) return undefined
            continue
          }
          const start = Math.max(0, end - input.limit)
          const olderShown = !complete && earlier.some(shownConversationItem)
          if (
            !complete &&
            (end < input.limit || (end === input.limit && !olderShown))
          )
            continue
          const heads = new Map<string, JournalEntry>()
          for (const item of kept(streams.flat()))
            if (item.entry.group === "conversation") {
              const head = heads.get(item.entry.subject)
              if (head === undefined || readyOrder(head, item.entry) < 0)
                heads.set(item.entry.subject, item.entry)
            }
          if (
            tails.some((tail, at) => !tail.whole && !heads.has(tasks[at] ?? ""))
          )
            continue
          const inSuffix = new Set(suffix.map((item) => item.entry.entryId))
          const seenTurns = yield* takenTurns({
            tasks,
            turnIds: suffix.flatMap((item) =>
              item.kind === "turn" ? [item.value.turnId] : [],
            ),
          })
          const unseen = suffix.filter(
            (item) =>
              item.kind === "turn" &&
              !isReactionTurn(item.turn) &&
              !seenTurns.has(seenTurnKey(item.value.taskId, item.value.turnId)),
          ).length
          const earlierWaiting =
            complete || unseen >= THREAD_WAITING_TURNS
              ? []
              : yield* olderWaiting({
                  place,
                  tasks,
                  held: inSuffix,
                  wanted: THREAD_WAITING_TURNS - unseen,
                })
          const referenced = yield* referencedBy({
            reader: input.reader,
            tasks,
            suffix,
            window: shown.slice(start, end),
            sent: sent.items,
          })
          return {
            thread: {
              anchor: threadAnchorOf(own?.metadata ?? null),
              tasks,
              resolved,
              items: suffix,
              sent: sent.sent,
              seenTurns,
              streamHeads: new Map(
                tasks.flatMap((subject) => {
                  const head = heads.get(subject)
                  return head === undefined ? [] : [[subject, head.entryId]]
                }),
              ),
              earlierWaiting,
            },
            complete,
            olderShown,
            referenced,
          } satisfies ThreadTail
        }
        return undefined
      })

    const threadSummariesIn = (input: {
      readonly spaceId: string
      readonly threads: ReadonlyArray<ThreadHead>
    }) =>
      Effect.gen(function* () {
        const scope = journalSpaceScope(input.spaceId)
        const scopeIdentityId = journalScopeIdentityId(scope)
        const chainOf = yield* threadChains(
          input.threads.map((thread) => thread.taskId),
        )
        const chains = input.threads.map(
          (thread) => chainOf.get(thread.taskId) ?? [thread.taskId],
        )
        const behind = yield* journalSnapshotBehind(database)
        const mark = journalCollectionMark(
          database,
          scope.kind,
          scopeIdentityId,
        )
        const held = countedThreadSubjectsOf(database)
        const keyOf = (subject: string) =>
          JSON.stringify([scopeIdentityId, subject])
        const subjects = [...new Set(chains.flat())].map((subject) => {
          const counts = journalSubjectCounts(
            database,
            scope.kind,
            scopeIdentityId,
            subject,
          )
          const known = held.get(keyOf(subject))
          const reusable =
            !behind &&
            !counts.unsettled &&
            known !== undefined &&
            known.incarnation === counts.incarnation &&
            known.rolledBack === counts.rolledBack &&
            known.epoch === mark.epoch &&
            known.collections === mark.collections &&
            known.appends <= counts.appends
          return {
            subject,
            counts,
            known: reusable ? known : undefined,
          }
        })
        const unread = subjects.filter(
          ({ known, counts }) =>
            known === undefined || known.appends < counts.appends,
        )
        const destination = sql<
          string | null
        >`json_extract(${outerRecords.recordJson}, '$.body.value.value.destination.taskId')`
        const author = sql<
          string | null
        >`json_extract(${outerRecords.recordJson}, '$.body.value.author.kind')`
        const turnSource = sql<
          string | null
        >`json_extract(${outerRecords.recordJson}, '$.body.value.value.frame.origin.source')`
        const position = sql<number>`${outerRecords}.rowid`
        const unreadRanges = (
          bound: (subject: string) => number,
        ): ReadonlyArray<readonly [string, number, number]> =>
          unread.map(({ subject, known }) => [
            subject,
            known?.through ?? 0,
            bound(subject),
          ])
        const unreadIn = (
          ranges: ReadonlyArray<readonly [string, number, number]>,
        ) => sql`json_each(${JSON.stringify(ranges)}) as unread`
        const withinUnread = and(
          sql`${outerRecords.recordRef} = json_extract(unread.value, '$[0]')`,
          sql`${position} > json_extract(unread.value, '$[1]')`,
          sql`${position} <= json_extract(unread.value, '$[2]')`,
        )
        const counted =
          unread.length === 0
            ? []
            : yield* database.db
                .select({
                  subject: outerRecords.recordRef,
                  replies: sql<number>`sum(case when ${or(
                    and(
                      inArray(outerRecords.recordSchemaVersion, [
                        ...conversationTurnKind.recordSchemaVersions,
                      ]),
                      sql`${author} = 'person'`,
                      sql`coalesce(${turnSource}, '') != ${FORWARDED_TURN_SOURCE}`,
                    ),
                    and(
                      inArray(outerRecords.recordSchemaVersion, [
                        ...messageSentKind.recordSchemaVersions,
                      ]),
                      sql`coalesce(${destination}, ${outerRecords.recordRef}) = ${outerRecords.recordRef}`,
                    ),
                  )} then 1 else 0 end)`,
                  through: sql<number>`max(${position})`,
                })
                .from(unreadIn(unreadRanges(() => Number.MAX_SAFE_INTEGER)))
                .crossJoin(outerRecords)
                .where(
                  and(
                    eq(outerRecords.scopeKind, scope.kind),
                    eq(outerRecords.scopeIdentityId, scopeIdentityId),
                    eq(outerRecords.recordFamily, "conversation"),
                    inArray(outerRecords.recordSchemaVersion, [
                      ...conversationTurnKind.recordSchemaVersions,
                      ...messageSentKind.recordSchemaVersions,
                    ]),
                    withinUnread,
                    recordTakesEffect,
                  ),
                )
                .groupBy(outerRecords.recordRef)
                .all()
                .pipe(
                  Effect.mapError(
                    readFailed("The threads' reply counts are unreadable."),
                  ),
                )
        const countedOf = new Map(
          counted.map((row) => [row.subject, row] as const),
        )
        const forwardedFromTask = sql<
          string | null
        >`json_extract(${outerJournalContent.valueJson}, '$.metadata.steering.forwardedFrom.taskId')`
        const forwardedFromTurn = sql<
          string | null
        >`json_extract(${outerJournalContent.valueJson}, '$.metadata.steering.forwardedFrom.turnId')`
        const forwardedEntriesJson = sql<
          string | null
        >`json_extract(${outerJournalContent.valueJson}, '$.metadata.steering.forwarded')`
        const forwardedTurns =
          counted.length === 0
            ? []
            : yield* database.db
                .select({
                  subject: outerRecords.recordRef,
                  taskId: forwardedFromTask,
                  turnId: forwardedFromTurn,
                  forwarded: forwardedEntriesJson,
                })
                .from(
                  unreadIn(
                    unreadRanges(
                      (subject) => countedOf.get(subject)?.through ?? 0,
                    ),
                  ),
                )
                .crossJoin(outerRecords)
                .innerJoin(
                  outerJournalContent,
                  eq(
                    outerJournalContent.digest,
                    sql`json_extract(${outerRecords.recordJson}, '$.body.value.content[1]')`,
                  ),
                )
                .where(
                  and(
                    eq(outerRecords.scopeKind, scope.kind),
                    eq(outerRecords.scopeIdentityId, scopeIdentityId),
                    eq(outerRecords.recordFamily, "conversation"),
                    inArray(outerRecords.recordSchemaVersion, [
                      ...conversationTurnKind.recordSchemaVersions,
                    ]),
                    sql`${turnSource} = ${FORWARDED_TURN_SOURCE}`,
                    withinUnread,
                    recordTakesEffect,
                  ),
                )
                .orderBy(position)
                .all()
                .pipe(
                  Effect.mapError(
                    readFailed("The threads' forwarded turns are unreadable."),
                  ),
                )
        const decodeForwardedList = Schema.decodeUnknownOption(
          Schema.fromJsonString(
            Schema.Array(
              Schema.Struct({
                from: Schema.Struct({
                  taskId: Schema.NonEmptyString,
                  turnId: Schema.NonEmptyString,
                }),
              }),
            ),
          ),
        )
        const forwardedRead = new Map<string, Array<TaskThreadForwardedTurn>>()
        for (const row of forwardedTurns) {
          const listed =
            row.forwarded === null
              ? Option.none()
              : decodeForwardedList(row.forwarded)
          const entries =
            Option.isSome(listed) && listed.value.length > 0
              ? listed.value.map((entry) => entry.from)
              : row.taskId !== null && row.turnId !== null
                ? [{ taskId: row.taskId, turnId: row.turnId }]
                : []
          if (entries.length === 0) continue
          forwardedRead.set(row.subject, [
            ...(forwardedRead.get(row.subject) ?? []),
            ...entries,
          ])
        }
        const replies = new Map<string, number>()
        const forwarded = new Map<
          string,
          ReadonlyArray<TaskThreadForwardedTurn>
        >()
        for (const { subject, counts, known } of subjects) {
          const read = countedOf.get(subject)
          const now: CountedThreadSubject = {
            incarnation: counts.incarnation,
            appends: counts.appends,
            rolledBack: counts.rolledBack,
            epoch: mark.epoch,
            collections: mark.collections,
            through: read?.through ?? known?.through ?? 0,
            replies: (known?.replies ?? 0) + (read?.replies ?? 0),
            forwarded: [
              ...(known?.forwarded ?? []),
              ...(forwardedRead.get(subject) ?? []),
            ],
          }
          replies.set(subject, now.replies)
          forwarded.set(subject, now.forwarded)
          if (!behind && !counts.unsettled)
            rememberCountedThreadSubject(database, keyOf(subject), now)
        }
        const closed = yield* closedTasks(
          chains.flatMap((chain) => chain.slice(-1)),
        )
        return input.threads.map((thread, at) => {
          const chain = chains[at] ?? [thread.taskId]
          return {
            taskId: thread.taskId,
            anchor: thread.anchor,
            createdAt: thread.createdAt,
            tasks: chain,
            replies: chain.reduce(
              (total, taskId) => total + (replies.get(taskId) ?? 0),
              0,
            ),
            forwarded: chain.flatMap((taskId) => forwarded.get(taskId) ?? []),
            resolved: closed.has(chain.at(-1) ?? thread.taskId),
          } satisfies ThreadSummary
        })
      })

    const startedElsewhere = (tasks: ReadonlyArray<string>) => {
      const creator = alias(taskRows, "thread_creator")
      const authoredBy = sql<
        string | null
      >`json_extract(${taskRows.definitionJson}, '$.metadata.authoredFrom.taskRef.taskId')`
      const authoredInTurn = sql<
        string | null
      >`json_extract(${taskRows.definitionJson}, '$.metadata.authoredFrom.turnId')`
      return database.db
        .select({
          taskId: taskRows.taskId,
          spaceId: taskRows.spaceId,
          creatorId: executionDependencies.dependentTaskId,
          turnId: authoredInTurn,
          createdAt: taskRows.createdAt,
        })
        .from(executionDependencies)
        .innerJoin(
          taskRows,
          eq(taskRows.taskId, executionDependencies.sourceTaskId),
        )
        .innerJoin(
          creator,
          eq(creator.taskId, executionDependencies.dependentTaskId),
        )
        .where(
          and(
            inArray(executionDependencies.dependentTaskId, [...tasks]),
            ne(taskRows.spaceId, creator.spaceId),
            sql`${authoredBy} = ${executionDependencies.dependentTaskId}`,
          ),
        )
        .all()
        .pipe(
          Effect.map((rows) =>
            rows.map((row): ThreadHead & { readonly spaceId: string } => ({
              taskId: row.taskId,
              spaceId: row.spaceId,
              anchor:
                row.turnId === null
                  ? null
                  : { taskId: row.creatorId, turnId: row.turnId },
              createdAt: row.createdAt,
            })),
          ),
          Effect.mapError(
            readFailed(
              "The threads a thread started in other Spaces are unreadable.",
            ),
          ),
        )
    }

    const threadsOf: ConversationReaderApi["threadsOf"] = (input) =>
      Effect.gen(function* () {
        if (input.tasks.length === 0) return []
        const children = yield* database.db
          .select({
            taskId: taskRows.taskId,
            spaceId: taskRows.spaceId,
            metadata: sql<
              string | null
            >`json_extract(${taskRows.definitionJson}, '$.metadata')`,
            createdAt: taskRows.createdAt,
          })
          .from(taskRows)
          .where(inArray(taskRows.parentId, [...input.tasks]))
          .orderBy(taskRows.createdAt, taskRows.taskId)
          .all()
          .pipe(
            Effect.mapError(
              readFailed("The threads hanging off a thread are unreadable."),
            ),
          )
        const only = input.only ?? (() => true)
        const heads = children.flatMap((child): ReadonlyArray<ThreadHead> => {
          const head = {
            taskId: child.taskId,
            anchor: threadAnchorOf(child.metadata),
            createdAt: child.createdAt,
          }
          return only(head) ? [head] : []
        })
        const own =
          children[0] === undefined || heads.length === 0
            ? []
            : yield* reader
                .requireRead({
                  reader: input.reader,
                  scope: journalSpaceScope(children[0].spaceId),
                  group: "conversation",
                  subject: input.tasks[0] ?? children[0].spaceId,
                  disclosure: "private",
                })
                .pipe(
                  Effect.mapError(readFailed("The thread is not readable.")),
                  Effect.andThen(
                    threadSummariesIn({
                      spaceId: children[0].spaceId,
                      threads: heads,
                    }),
                  ),
                )
        const elsewhereBySpace = new Map<string, Array<ThreadHead>>()
        for (const thread of (yield* startedElsewhere(input.tasks)).filter(
          only,
        ))
          elsewhereBySpace.set(thread.spaceId, [
            ...(elsewhereBySpace.get(thread.spaceId) ?? []),
            thread,
          ])
        const readableElsewhere = yield* Effect.forEach(
          elsewhereBySpace,
          ([spaceId, threads]) =>
            reader
              .requireRead({
                reader: input.reader,
                scope: journalSpaceScope(spaceId),
                group: "conversation",
                subject: threads[0]?.taskId ?? spaceId,
                disclosure: "private",
              })
              .pipe(
                Effect.as(true),
                Effect.catchTag("JournalReadRefused", () =>
                  Effect.succeed(false),
                ),
                Effect.mapError(
                  readFailed("A thread in another Space is not readable."),
                ),
                Effect.flatMap((readable) =>
                  readable
                    ? threadSummariesIn({ spaceId, threads })
                    : Effect.succeed([]),
                ),
              ),
        )
        return [...own, ...readableElsewhere.flat()].toSorted(
          (left, right) =>
            compareCanonicalText(left.createdAt, right.createdAt) ||
            compareCanonicalText(left.taskId, right.taskId),
        )
      })

    const recorded = (input: {
      readonly place: ConversationPlace
      readonly kind: string
      readonly taskId: string
      readonly idempotencyKey: string
    }) =>
      Effect.gen(function* () {
        const commandId = yield* journalCommandId({
          kind: input.kind,
          subject: input.taskId,
          idempotencyKey: input.idempotencyKey,
        }).pipe(
          Effect.provideService(FleetEd25519Verifier, verifier),
          Effect.mapError(
            readFailed(`The ${input.kind} identity could not be made.`),
          ),
        )
        const items = yield* reader
          .command({
            reader: { kind: "task", taskId: input.taskId },
            scope: journalSpaceScope(input.place.spaceId),
            group: "conversation",
            subject: input.taskId,
            commandId,
          })
          .pipe(
            Effect.mapError(
              readFailed(
                `The ${input.kind} ${input.idempotencyKey} of Task ${input.taskId} could not be read.`,
              ),
            ),
          )
        const decoded = yield* Effect.forEach(items, heldConversationItemOf)
        return decoded.flat()
      })

    const turnEntry = (input: {
      readonly place: ConversationPlace
      readonly taskId: string
      readonly turnId: string
    }) =>
      recorded({
        place: input.place,
        kind: CONVERSATION_TURN,
        taskId: input.taskId,
        idempotencyKey: input.turnId,
      }).pipe(
        Effect.map((items) =>
          items.find(
            (
              item,
            ): item is Extract<ConversationItem, { readonly kind: "turn" }> =>
              item.kind === "turn" &&
              item.value.taskId === input.taskId &&
              item.value.turnId === input.turnId,
          ),
        ),
      )

    const turnEntries: ConversationReaderApi["turns"] = (input) =>
      Effect.gen(function* () {
        const found = new Map<
          string,
          Extract<ConversationItem, { readonly kind: "turn" }>
        >()
        if (input.turnIds.length === 0) return found
        const place = yield* placeOfTask(input.taskId)
        const commandIds = yield* Effect.forEach(input.turnIds, (turnId) =>
          journalCommandId({
            kind: CONVERSATION_TURN,
            subject: input.taskId,
            idempotencyKey: turnId,
          }).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
            Effect.mapError(
              readFailed(
                `The ${CONVERSATION_TURN} identity could not be made.`,
              ),
            ),
          ),
        )
        const read = yield* reader
          .commands({
            reader: { kind: "task", taskId: input.taskId },
            scope: journalSpaceScope(place.spaceId),
            group: "conversation",
            subject: input.taskId,
            commandIds,
          })
          .pipe(
            Effect.mapError(
              readFailed(
                `The ${CONVERSATION_TURN}s of Task ${input.taskId} could not be read.`,
              ),
            ),
          )
        for (const [at, turnId] of input.turnIds.entries()) {
          const result = read[at]
          if (result === undefined || Result.isFailure(result)) continue
          const items = (yield* Effect.forEach(
            result.success,
            heldConversationItemOf,
          )).flat()
          const item = items.find(
            (
              candidate,
            ): candidate is Extract<
              ConversationItem,
              { readonly kind: "turn" }
            > =>
              candidate.kind === "turn" &&
              candidate.value.taskId === input.taskId &&
              candidate.value.turnId === turnId,
          )
          if (item !== undefined) found.set(turnId, item)
        }
        return found
      })

    const messageSent: ConversationReaderApi["messageSent"] = (input) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const items = yield* recorded({
          place,
          kind: MESSAGE_SENT,
          taskId: input.taskId,
          idempotencyKey: input.toolCallId,
        })
        return items.find(
          (
            item,
          ): item is Extract<ConversationItem, { readonly kind: "message" }> =>
            item.kind === "message" &&
            item.value.taskId === input.taskId &&
            item.value.toolCallId === input.toolCallId,
        )
      })

    const messageDelivered: ConversationReaderApi["messageDelivered"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const items = yield* recorded({
          place,
          kind: MESSAGE_DELIVERED,
          taskId: input.taskId,
          idempotencyKey: input.toolCallId,
        })
        return items.some(
          (item) =>
            item.kind === "delivered" &&
            item.value.taskId === input.taskId &&
            item.value.toolCallId === input.toolCallId,
        )
      })

    const messageDeliveredEvenSetAside: ConversationReaderApi["messageDeliveredEvenSetAside"] =
      (input) =>
        Effect.gen(function* () {
          const commandId = yield* journalCommandId({
            kind: MESSAGE_DELIVERED,
            subject: input.taskId,
            idempotencyKey: input.toolCallId,
          }).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
            Effect.mapError(
              readFailed(
                `The ${MESSAGE_DELIVERED} identity could not be made.`,
              ),
            ),
          )
          const rows = yield* database.db
            .select({ recordId: outerRecords.recordId })
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.commandId, commandId),
                eq(outerRecords.scopeKind, "space"),
                eq(outerRecords.scopeIdentityId, input.spaceId),
                eq(outerRecords.recordRef, input.taskId),
              ),
            )
            .limit(1)
            .all()
            .pipe(
              Effect.mapError(
                readFailed("The message's delivery could not be read."),
              ),
            )
          return rows.length > 0
        })

    const entry: ConversationReaderApi["entry"] = (input) =>
      reader.entry(input).pipe(
        Effect.mapError(
          (cause) =>
            new ConversationJournalError({
              code: "read_failed",
              message: `The conversation entry could not be read: ${cause.message}`,
              cause,
            }),
        ),
        Effect.flatMap((item) =>
          item === null
            ? Effect.succeed(null)
            : heldConversationItemOf(item).pipe(
                Effect.map((items) => items[0] ?? null),
              ),
        ),
      )

    const modelCall: ConversationReaderApi["modelCall"] = (input) =>
      placeOfTask(input.taskId).pipe(
        Effect.flatMap((place) =>
          recorded({
            place,
            kind: CONVERSATION_MODEL_CALL,
            taskId: input.taskId,
            idempotencyKey: `${input.attemptId}:${input.turnIndex}`,
          }),
        ),
        Effect.map((items) =>
          items.find(
            (
              item,
            ): item is Extract<
              ConversationItem,
              { readonly kind: "model_call" }
            > => item.kind === "model_call",
          ),
        ),
      )

    const toolCall: ConversationReaderApi["toolCall"] = (input) =>
      placeOfTask(input.taskId).pipe(
        Effect.flatMap((place) =>
          Effect.gen(function* () {
            return yield* recorded({
              place,
              kind: CONVERSATION_TOOL_CALL,
              taskId: input.taskId,
              idempotencyKey: yield* toolCallId(input).pipe(
                Effect.provideService(FleetEd25519Verifier, verifier),
              ),
            })
          }).pipe(
            Effect.mapError(
              readFailed("The tool call identity could not be read."),
            ),
          ),
        ),
        Effect.map((items) =>
          items.find(
            (
              item,
            ): item is Extract<
              ConversationItem,
              { readonly kind: "tool_call" }
            > => item.kind === "tool_call",
          ),
        ),
      )

    const requestingModelCall: ConversationReaderApi["requestingModelCall"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const place = yield* placeOfTask(input.taskId)
        const turns = [input.turnIndex, input.turnIndex - 1].filter(
          (turnIndex) => turnIndex >= 0,
        )
        for (const turnIndex of turns) {
          const items = yield* recorded({
            place,
            kind: CONVERSATION_MODEL_CALL,
            taskId: input.taskId,
            idempotencyKey: `${input.attemptId}:${turnIndex}`,
          })
          const found = items.find(
            (
              item,
            ): item is Extract<
              ConversationItem,
              { readonly kind: "model_call" }
            > =>
              item.kind === "model_call" &&
              (item.response?.toolCalls.some(
                (call) => call.toolCallId === input.toolCallId,
              ) ??
                false),
          )
          if (found !== undefined) return found
        }
        return undefined
      })

    const contentStillHeld = (digests: ReadonlyArray<string>) =>
      digests.length === 0
        ? Effect.succeed(true)
        : readJournalContent({ database, digests }).pipe(
            Effect.map((held) => digests.every((digest) => held.has(digest))),
            Effect.orElseSucceed(() => false),
          )

    const keptTurnCommands: ConversationReaderApi["keptTurnCommands"] = (
      input,
    ) => {
      const kept = keptContent.get(input.taskId)
      const covered = new Set<string>()
      if (
        kept === undefined ||
        kept.collections !==
          journalScopeCollections(database, "space", input.spaceId)
      )
        return covered
      const listed = new Set<string>()
      let at = 0
      for (const row of input.rows) {
        if (row.turnId === null || at >= kept.keys.length) break
        if (listed.has(row.turnId)) continue
        listed.add(row.turnId)
        if (kept.keys[at] !== `${row.turnId}\u0000${row.commandId ?? ""}`) break
        if (row.commandId !== null) covered.add(row.commandId)
        at += 1
      }
      return covered
    }

    const taskContent: ConversationReaderApi["taskContent"] = (input) =>
      Effect.gen(function* () {
        const place =
          input.task === undefined
            ? yield* placeOfTask(input.taskId)
            : { spaceId: input.task.identity.spaceId }
        const ownRead =
          input.held === undefined &&
          input.reader === undefined &&
          input.restored === undefined
        const heldOwnRead =
          input.held !== undefined &&
          input.reader === undefined &&
          input.restored === undefined
        if (
          input.newest === 0 &&
          input.held === undefined &&
          input.restored === undefined
        ) {
          const counted = yield* countTaskTurns({
            database,
            spaceId: place.spaceId,
            taskId: input.taskId,
          }).pipe(
            Effect.mapError(
              readFailed(
                `The turns of Task ${input.taskId} could not be counted.`,
              ),
            ),
          )
          return { turns: [], count: counted }
        }
        const collections = journalScopeCollections(
          database,
          "space",
          place.spaceId,
        )
        const listed = yield* (
          input.held === undefined
            ? taskTurnIds({
                database,
                spaceId: place.spaceId,
                taskId: input.taskId,
                restored: input.restored,
              })
            : turnsOfRows({
                rows: input.held.rows,
                restored: input.restored,
                journal: input.held.journal,
              })
        ).pipe(
          Effect.mapError(
            readFailed(
              `The turns of Task ${input.taskId} could not be listed.`,
            ),
          ),
        )
        if (input.newest === 0) return { turns: [], count: listed.length }
        const taskReader = input.reader ?? {
          kind: "task" as const,
          taskId: input.taskId,
        }
        const restored = input.restored
        const restoredReader = (entryId: string) =>
          restored !== undefined &&
          input.reader === undefined &&
          restored.turns.some((turn) => turn.entryId === entryId)
            ? { kind: "task" as const, taskId: restored.parentTaskId }
            : taskReader
        const restoredTurn = (turnId: string) =>
          restored?.turns.find((turn) => turn.turnId === turnId)
        const turnUnreadable = (turnId: string | undefined) =>
          readFailed(
            `The ${CONVERSATION_TURN} ${turnId} of Task ${input.taskId} could not be read.`,
          )
        const keys = listed.map(
          ({ turnId, commandId }) => `${turnId}\u0000${commandId ?? ""}`,
        )
        const personReader =
          input.held === undefined &&
          input.restored === undefined &&
          input.reader?.kind === "person"
            ? input.reader
            : undefined
        const sharedRead =
          personReader !== undefined &&
          (listed.every(({ commandId }) => commandId === null) ||
            (yield* reader
              .requireRead({
                reader: personReader,
                scope: journalSpaceScope(place.spaceId),
                group: "conversation",
                subject: input.taskId,
                disclosure: "private",
                requested:
                  input.task === undefined
                    ? undefined
                    : {
                        spaceId: input.task.identity.spaceId,
                        record: input.task,
                      },
              })
              .pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              )))
        const known =
          ownRead || heldOwnRead || sharedRead
            ? keptContent.get(input.taskId)
            : undefined
        const kept =
          known === undefined ||
          ownRead ||
          heldOwnRead ||
          known.open.every(Boolean)
            ? known
            : undefined
        const shared =
          kept === undefined ? 0 : sharedPrefixLength(kept.keys, keys)
        const held =
          kept === undefined || shared === 0
            ? 0
            : kept.collections === collections ||
                (yield* contentStillHeld(kept.digests.slice(0, shared).flat()))
              ? shared
              : 0
        const shown = (
          turns: ReadonlyArray<ConversationTaskContent["turns"][number]>,
        ): ConversationTaskContent => ({
          turns:
            input.newest === undefined
              ? [...turns]
              : turns.slice(Math.max(0, turns.length - input.newest)),
          count: listed.length,
        })
        if (
          kept !== undefined &&
          held === keys.length &&
          held === kept.keys.length
        )
          return shown(kept.turns)
        const from =
          input.newest === undefined
            ? held
            : Math.max(held, listed.length - input.newest)
        const contiguous = from === held
        const recorded = listed
          .slice(from)
          .flatMap(({ turnId, commandId }) =>
            commandId === null ? [] : [{ turnId, commandId }],
          )
        const heldCommands = input.held?.commands
        const heldCommandIds = new Set(
          (heldCommands?.rows ?? []).flatMap((row) =>
            row.commandId === null ? [] : [row.commandId],
          ),
        )
        const recordedTurns = yield* Effect.cached(
          Effect.gen(function* () {
            const read = yield* reader
              .commands({
                reader: taskReader,
                scope: journalSpaceScope(place.spaceId),
                group: "conversation",
                subject: input.taskId,
                commandIds: recorded.map((turn) => turn.commandId),
                held: recorded.every((turn) =>
                  heldCommandIds.has(turn.commandId),
                )
                  ? heldCommands
                  : undefined,
                requested:
                  input.task === undefined
                    ? undefined
                    : {
                        spaceId: input.task.identity.spaceId,
                        record: input.task,
                      },
              })
              .pipe(Effect.mapError(turnUnreadable(recorded[0]?.turnId)))
            return new Map(
              recorded.map(({ turnId }, at) => [turnId, read[at]] as const),
            )
          }),
        )
        const recordedTurn = (turnId: string) =>
          Effect.gen(function* () {
            const read = (yield* recordedTurns).get(turnId)
            const items =
              read === undefined
                ? []
                : yield* Effect.fromResult(read).pipe(
                    Effect.mapError(turnUnreadable(turnId)),
                  )
            return (yield* Effect.forEach(
              items,
              heldConversationItemOf,
            )).flat()[0]
          })
        const turns: Array<{
          readonly turn: TaskTurn
          readonly ref: TaskEvidenceRef
        }> = kept === undefined || !contiguous ? [] : kept.turns.slice(0, held)
        const digests: Array<ReadonlyArray<string>> =
          kept === undefined || !contiguous ? [] : kept.digests.slice(0, held)
        const open: Array<boolean> =
          kept === undefined || !contiguous ? [] : kept.open.slice(0, held)
        for (const [sequence, { turnId }] of listed.entries()) {
          if (sequence < from) continue
          const reference = restoredTurn(turnId)
          const item =
            reference === undefined
              ? yield* recordedTurn(turnId)
              : yield* entry({
                  reader: restoredReader(reference.entryId),
                  entryId: reference.entryId,
                })
          if (item?.kind !== "turn" || item.turn === null)
            return yield* Effect.fail(
              new ConversationJournalError({
                code: "turn_missing",
                message: `Turn ${turnId} of Task ${input.taskId} is not on this computer's conversation stream, or its content was purged.`,
              }),
            )
          const turn =
            reference === undefined || restored === undefined
              ? item.turn
              : yield* Schema.decodeUnknownEffect(TaskTurnSchema)({
                  ...item.turn,
                  turnId,
                  taskId: input.taskId,
                  sequence,
                  metadata: {
                    ...item.turn.metadata,
                    parentTaskId: restored.parentTaskId,
                    parentTurnId: item.turn.turnId,
                    rewindId: restored.rewindId,
                  },
                }).pipe(
                  Effect.mapError(
                    readFailed(`Restored turn ${turnId} is not an exact turn.`),
                  ),
                )
          turns.push({
            turn,
            ref: journalEntryEvidenceRef({
              taskId: input.taskId,
              entryId: item.entry.entryId,
            }),
          })
          digests.push(
            item.entry.valueRef === undefined
              ? item.entry.content
              : [...item.entry.content, item.entry.valueRef],
          )
          open.push(
            journalDisclosureRestriction(item.entry.disclosure).length === 0,
          )
        }
        if (
          contiguous &&
          (ownRead || heldOwnRead || (sharedRead && open.every(Boolean)))
        ) {
          keptContent.set(input.taskId, {
            collections,
            keys,
            digests,
            open,
            turns: [...turns],
          })
        }
        return shown(turns)
      })

    return ConversationReader.of({
      placeOfTask,
      placeOfRoot: (rootId) => placeOfRoot({ rootId }),
      taskConversation,
      messageTail,
      thread,
      threadConversation,
      jobPage: (input) =>
        transcriptJobs(database, reader, input).pipe(
          Effect.mapError(readFailed("The Task jobs could not be read.")),
        ),
      threadMark,
      threadMarkHolds,
      threadTail,
      threadsOf,
      takenTurns,
      waitingTurns,
      messageSent,
      messageDelivered,
      messageDeliveredEvenSetAside,
      turn: (input) =>
        placeOfTask(input.taskId).pipe(
          Effect.flatMap((place) => turnEntry({ place, ...input })),
        ),
      turns: turnEntries,
      entry,
      modelCallRecorded,
      modelCall,
      toolCall,
      requestingModelCall,
      keptTurnCommands,
      taskContent,
      seen,
      hasConversation,
      attachedFiles,
      latestTurn,
    })
  }),
)

export function modelCallAssistantMessage(response: ModelCallResponse) {
  return {
    role: "assistant" as const,
    content: [
      ...response.content,
      ...response.toolCalls.map(
        (toolCall: ModelToolCall) =>
          ({
            kind: "tool_call",
            toolCallId: toolCall.toolCallId,
            name: toolCall.name,
            arguments: toolCall.arguments,
          }) satisfies ModelContentPart,
      ),
    ],
  }
}
import { toolCallRerunKey } from "@outer/services/tool"
