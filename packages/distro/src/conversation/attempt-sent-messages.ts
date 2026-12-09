import {
  type MessageDestination,
  MessageSentContentSchema,
  MessageSentSchema,
} from "@outer/gate/contracts/message-send"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, sql } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import {
  CONVERSATION_TURN,
  conversationTurnKind,
  MESSAGE_SENT,
} from "#outer/conversation/conversation-kinds"
import type { ConversationReaderApi } from "#outer/conversation/conversation-reader"
import { asWritten } from "#outer/journal/as-written"
import { readJournalContent, resolveJournalEntry } from "#outer/journal/content"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import { outerRecords } from "#outer/lead/records-schema"

type AttemptSentMessage = {
  readonly messageId: string
  readonly destination: MessageDestination
  readonly text: string
}

const SENT_TEXT_SHOWN = 300

export function messagesSentByAttempts(
  reader: Pick<ConversationReaderApi, "messageTail">,
  input: {
    readonly taskId: string
    readonly attemptIds: ReadonlyArray<string>
  },
) {
  return Effect.gen(function* () {
    if (input.attemptIds.length === 0) return []
    const attempts = new Set(input.attemptIds)
    const { messages } = yield* reader.messageTail({ taskId: input.taskId })
    return messages.flatMap(
      (message): ReadonlyArray<AttemptSentMessage> =>
        attempts.has(message.value.attemptId) && message.content !== null
          ? [
              {
                messageId: message.entry.entryId,
                destination: message.value.destination,
                text: message.content.text,
              },
            ]
          : [],
    )
  })
}

export function sameDestination(
  left: MessageDestination,
  right: MessageDestination,
) {
  return left.kind === "conversation"
    ? right.kind === "conversation" && right.taskId === left.taskId
    : right.kind === "channel" &&
        right.channel === left.channel &&
        right.thread === left.thread
}

function destinationName(destination: MessageDestination, taskId: string) {
  if (destination.kind === "channel")
    return `the person in ${destination.channel}`
  return destination.taskId === taskId
    ? "this conversation"
    : `Task ${destination.taskId}'s thread`
}

function shownText(text: string) {
  const flat = text.replace(/\s+/gu, " ").trim()
  return flat.length <= SENT_TEXT_SHOWN
    ? flat
    : `${flat.slice(0, SENT_TEXT_SHOWN)}…`
}

export function sentBeforeItEnded(input: {
  readonly taskId: string
  readonly sent: ReadonlyArray<AttemptSentMessage>
}) {
  if (input.sent.length === 0)
    return "Outer's record holds no message it sent: carry its turn on from where Outer's record of it ends."
  return [
    "Before it ended it sent these messages, which reached where they went and are not sent again:",
    ...input.sent.map(
      (message) =>
        `- to ${destinationName(message.destination, input.taskId)}: "${shownText(message.text)}"`,
    ),
    "If they answered its turn, end the turn without answering again; otherwise carry it on from where Outer's record of it ends.",
  ].join("\n")
}

type SetAsideSentMessage = AttemptSentMessage & {
  readonly attemptId: string
  readonly author: string
  readonly writtenAt: string
}

const TASK_ATTEMPTED = "task.attempted"

const decodeAttemptEnded = Schema.decodeUnknownOption(
  Schema.Struct({ attemptId: Schema.String, ended: Schema.Unknown }),
)

const decodeTurnsTaken = Schema.decodeUnknownOption(
  Schema.Struct({
    turnsTaken: Schema.optional(
      Schema.Array(Schema.Struct({ ref: Schema.String })),
    ),
  }),
)

const decodeTurnId = Schema.decodeUnknownOption(
  Schema.Struct({ turnId: Schema.String }),
)

const resolvedRows = (
  database: SqliteGatewayDatabaseService,
  rows: ReadonlyArray<{
    readonly recordJson: string
    readonly revision: number | null
    readonly writtenAt: string
    readonly author?: string
  }>,
) =>
  Effect.forEach(rows, (row) =>
    decodeStoredRecord(row.recordJson).pipe(
      Effect.flatMap((record) =>
        resolveJournalEntry({ record, revision: row.revision }, database),
      ),
      Effect.map((entry) =>
        Option.some({
          entry,
          writtenAt: row.writtenAt,
          author: row.author ?? "",
        }),
      ),
      Effect.orElseSucceed(() => Option.none()),
    ),
  ).pipe(Effect.map((resolved) => resolved.flatMap(Option.toArray)))

function turnsTakenBySetAsideAttempts(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly spaceId: string
    readonly taskId: string
    readonly attemptIds: ReadonlySet<string>
  },
) {
  return Effect.gen(function* () {
    const found = new Map<string, ReadonlySet<string>>()
    if (input.attemptIds.size === 0) return found
    const rows = yield* database.db
      .select({
        recordJson: outerRecords.recordJson,
        revision: outerRecords.revision,
        writtenAt: outerRecords.writtenAt,
      })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, "space"),
          eq(outerRecords.scopeIdentityId, input.spaceId),
          eq(outerRecords.recordRef, input.taskId),
          sql`${outerRecords.state} = 'set_aside'`,
        ),
      )
      .all()
    for (const { entry } of yield* resolvedRows(database, rows)) {
      if (entry.kind !== TASK_ATTEMPTED) continue
      const value = decodeAttemptEnded(entry.value)
      const digest = entry.content[0]
      if (
        Option.isNone(value) ||
        value.value.ended === null ||
        !input.attemptIds.has(value.value.attemptId) ||
        digest === undefined
      )
        continue
      const content = yield* readJournalContent({
        database,
        digests: [digest],
      }).pipe(Effect.option)
      const held = Option.flatMap(content, (read) =>
        Option.fromUndefinedOr(read.get(digest)),
      )
      if (Option.isNone(held)) continue
      const plain = yield* asWritten(held.value).pipe(Effect.option)
      const taken = Option.flatMap(plain, decodeTurnsTaken)
      if (Option.isNone(taken)) continue
      found.set(
        value.value.attemptId,
        new Set((taken.value.turnsTaken ?? []).map((turn) => turn.ref)),
      )
    }
    return found
  })
}

function turnWriters(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly spaceId: string
    readonly taskId: string
    readonly turnIds: ReadonlySet<string>
  },
) {
  return Effect.gen(function* () {
    const found = new Map<
      string,
      { readonly author: string; readonly writtenAt: string }
    >()
    if (input.turnIds.size === 0) return found
    const rows = yield* database.db
      .select({
        recordJson: outerRecords.recordJson,
        revision: outerRecords.revision,
        writtenAt: outerRecords.writtenAt,
        author: outerRecords.authorComputerId,
      })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, "space"),
          eq(outerRecords.scopeIdentityId, input.spaceId),
          eq(outerRecords.recordFamily, "conversation"),
          inArray(outerRecords.recordSchemaVersion, [
            ...conversationTurnKind.recordSchemaVersions,
          ]),
          eq(outerRecords.recordRef, input.taskId),
        ),
      )
      .all()
    for (const { entry, writtenAt, author } of yield* resolvedRows(
      database,
      rows,
    )) {
      if (entry.kind !== CONVERSATION_TURN) continue
      const turn = decodeTurnId(entry.value)
      if (Option.isSome(turn) && input.turnIds.has(turn.value.turnId))
        found.set(turn.value.turnId, { author, writtenAt })
    }
    return found
  })
}

type DeliveredLookup = (
  toolCallId: string,
) => ReturnType<ConversationReaderApi["messageDeliveredEvenSetAside"]>

function setAsideSentMessages(
  database: SqliteGatewayDatabaseService,
  delivered: DeliveredLookup,
  input: { readonly spaceId: string; readonly taskId: string },
) {
  return Effect.gen(function* () {
    const rows = yield* database.db
      .select({
        recordJson: outerRecords.recordJson,
        revision: outerRecords.revision,
        writtenAt: outerRecords.writtenAt,
        author: outerRecords.authorComputerId,
      })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, "space"),
          eq(outerRecords.scopeIdentityId, input.spaceId),
          eq(outerRecords.recordRef, input.taskId),
          sql`${outerRecords.state} = 'set_aside'`,
        ),
      )
      .all()
    if (rows.length === 0) return []
    const candidates = (yield* resolvedRows(database, rows)).flatMap(
      ({ entry, writtenAt, author }) => {
        if (entry.kind !== MESSAGE_SENT) return []
        const value = Schema.decodeUnknownOption(MessageSentSchema)(entry.value)
        const digest = entry.content[0]
        return Option.isSome(value) &&
          value.value.destination.kind === "channel" &&
          digest !== undefined
          ? [
              {
                entryId: entry.entryId,
                value: value.value,
                digest,
                writtenAt,
                author,
              },
            ]
          : []
      },
    )
    if (candidates.length === 0) return []
    const sent: Array<SetAsideSentMessage> = []
    for (const candidate of candidates) {
      if (!(yield* delivered(candidate.value.toolCallId))) continue
      const content = yield* readJournalContent({
        database,
        digests: [candidate.digest],
      }).pipe(Effect.option)
      const written = Option.flatMap(content, (held) =>
        Option.fromUndefinedOr(held.get(candidate.digest)),
      )
      if (Option.isNone(written)) continue
      const said = yield* asWritten(written.value).pipe(
        Effect.flatMap((plain) =>
          Schema.decodeUnknownEffect(MessageSentContentSchema)(plain),
        ),
        Effect.option,
      )
      if (Option.isNone(said)) continue
      sent.push({
        messageId: candidate.entryId,
        attemptId: candidate.value.attemptId,
        destination: candidate.value.destination,
        text: said.value.text,
        author: candidate.author,
        writtenAt: candidate.writtenAt,
      })
    }
    return sent
  })
}

export function keptTurnTold(input: {
  readonly taskId: string
  readonly sent: ReadonlyArray<AttemptSentMessage>
}) {
  return `This message was answered by an Attempt on another computer while the two computers were apart; that Attempt was set aside when they met, so the message is answered again here.\n\n${sentBeforeItEnded(input)}`
}

export function setAsideAnswersTo<E, R>(
  database: SqliteGatewayDatabaseService,
  delivered: DeliveredLookup,
  input: {
    readonly spaceId: string
    readonly taskId: string
    readonly turns: Effect.Effect<ReadonlySet<string>, E, R>
  },
) {
  return Effect.gen(function* () {
    const sent = yield* setAsideSentMessages(database, delivered, input)
    if (sent.length === 0) return []
    const turnIds = yield* input.turns
    if (turnIds.size === 0) return []
    const answered = yield* turnsTakenBySetAsideAttempts(database, {
      spaceId: input.spaceId,
      taskId: input.taskId,
      attemptIds: new Set(sent.map((message) => message.attemptId)),
    })
    const writers = sent.every((message) => answered.has(message.attemptId))
      ? new Map<
          string,
          { readonly author: string; readonly writtenAt: string }
        >()
      : yield* turnWriters(database, {
          spaceId: input.spaceId,
          taskId: input.taskId,
          turnIds,
        })
    const turns = [...turnIds]
    return sent.filter((message) => {
      const took = answered.get(message.attemptId)
      if (took !== undefined) return turns.some((turn) => took.has(turn))
      return turns.some((turn) => {
        const writer = writers.get(turn)
        return (
          writer !== undefined &&
          writer.author === message.author &&
          message.writtenAt >= writer.writtenAt
        )
      })
    })
  })
}
