import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import {
  CONTENT_MENTION_SOURCES,
  type ContentMentionSource,
  outerContentMentionChanges,
  outerContentMentions,
} from "#outer/database/content-mention-schema"
import { outerJournalContent } from "#outer/database/fleet-fact-schema"
import { pairedUploads } from "#outer/database/paired-upload-schema"
import {
  asWriterSqliteWork,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { storedMessageFilesIn } from "#outer/conversation/turn-attachments"
import { contentOfRequestsLettingFilesGo } from "#outer/retention/closed-request-files"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { exportJournalContent } from "#outer/journal/content"
import { JOURNAL_TEXTS_MEMBER } from "#outer/journal/texts"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm"
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core"
import { Effect, Option, Schema } from "effect"

const CONTENT_ADDRESS = /sha256:[0-9a-f]{64}/gi
const KEYS_PER_READ = 400
const CHANGES_PER_INDEXING = 512
const TEXT_BYTES_PER_INDEXING = 1_048_576
const MENTIONS_PER_WRITE = 300

const TextRefsSchema = Schema.fromJsonString(
  Schema.Struct({
    [JOURNAL_TEXTS_MEMBER]: Schema.Record(Schema.String, Schema.String),
  }),
)

const decodeTextRefs = Schema.decodeUnknownOption(TextRefsSchema)
const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

function addressesIn(text: string | null) {
  return text === null
    ? []
    : Array.from(text.matchAll(CONTENT_ADDRESS), (match) =>
        match[0].toLowerCase(),
      )
}

function textsNamedBy(json: string, found: ReadonlyArray<string>) {
  if (!json.includes(JSON.stringify(JOURNAL_TEXTS_MEMBER))) return []
  return Option.match(decodeTextRefs(json), {
    onNone: () => found,
    onSome: (refs) => Object.values(refs[JOURNAL_TEXTS_MEMBER]),
  })
}

function inPieces<T>(values: ReadonlyArray<T>, size: number) {
  const pieces: Array<Array<T>> = []
  for (let at = 0; at < values.length; at += size)
    pieces.push(values.slice(at, at + size))
  return pieces
}

function readInPieces<Row, E>(
  keys: ReadonlyArray<string>,
  read: (piece: Array<string>) => Effect.Effect<Array<Row>, E>,
) {
  return Effect.map(
    Effect.forEach(inPieces([...new Set(keys)], KEYS_PER_READ), read),
    (pieces) => pieces.flat(),
  )
}

type Mention = {
  readonly address: string
  readonly source: ContentMentionSource
  readonly holder: string
}

function inMentionKeyOrder(left: Mention, right: Mention) {
  if (left.address !== right.address)
    return left.address < right.address ? -1 : 1
  if (left.holder !== right.holder) return left.holder < right.holder ? -1 : 1
  return 0
}

function mentionsOf(
  source: ContentMentionSource,
  holder: string,
  texts: ReadonlyArray<string | null>,
): ReadonlyArray<Mention> {
  return [...new Set(texts.flatMap(addressesIn))].map((address) => ({
    address,
    source,
    holder,
  }))
}

const taskTexts = {
  taskId: taskRows.taskId,
  definitionJson: taskRows.definitionJson,
  settlementJson: taskRows.settlementJson,
  revisionJson: taskRows.revisionJson,
  initiatingRefsJson: taskRows.initiatingRefsJson,
  forkTurnsJson: taskRows.forkTurnsJson,
  resourcesJson: taskRows.resourcesJson,
  folderBindingsJson: taskRows.folderBindingsJson,
}

type HeldTexts = {
  readonly holder: string
  readonly texts: ReadonlyArray<string | null>
}

function heldTexts(
  database: SqliteGatewayDatabaseService,
  source: ContentMentionSource,
  holders: Array<string>,
) {
  const db = database.db
  if (source === "task")
    return db
      .select(taskTexts)
      .from(taskRows)
      .where(inArray(taskRows.taskId, holders))
      .all()
      .pipe(
        Effect.map((rows) =>
          rows.map(
            (row): HeldTexts => ({
              holder: row.taskId,
              texts: [
                row.definitionJson,
                row.settlementJson,
                row.revisionJson,
                row.initiatingRefsJson,
                row.forkTurnsJson,
                row.resourcesJson,
                row.folderBindingsJson,
              ],
            }),
          ),
        ),
      )
  if (source === "attempt")
    return db
      .select({
        attemptId: executionAttempts.attemptId,
        viewJson: executionAttempts.viewJson,
      })
      .from(executionAttempts)
      .where(inArray(executionAttempts.attemptId, holders))
      .all()
      .pipe(
        Effect.map((rows) =>
          rows.map(
            (row): HeldTexts => ({
              holder: row.attemptId,
              texts: [row.viewJson],
            }),
          ),
        ),
      )
  if (source === "journal_content")
    return db
      .select({
        digest: outerJournalContent.digest,
        valueJson: outerJournalContent.valueJson,
      })
      .from(outerJournalContent)
      .where(inArray(outerJournalContent.digest, holders))
      .all()
      .pipe(
        Effect.map((rows) =>
          rows.map(
            (row): HeldTexts => ({
              holder: row.digest,
              texts: [row.valueJson],
            }),
          ),
        ),
      )
  return db
    .select({
      commandId: outerCommandOutbox.commandId,
      payloadJson: outerCommandOutbox.payloadJson,
    })
    .from(outerCommandOutbox)
    .where(inArray(outerCommandOutbox.commandId, holders))
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.map(
          (row): HeldTexts => ({
            holder: row.commandId,
            texts: [row.payloadJson],
          }),
        ),
      ),
    )
}

const textLength = (column: AnySQLiteColumn) =>
  sql<number | bigint>`coalesce(length(${column}), 0)`

function heldLengths(
  database: SqliteGatewayDatabaseService,
  source: ContentMentionSource,
  holders: Array<string>,
) {
  const db = database.db
  if (source === "task")
    return db
      .select({
        holder: taskRows.taskId,
        length: sql<
          number | bigint
        >`${textLength(taskRows.definitionJson)} + ${textLength(taskRows.settlementJson)} + ${textLength(taskRows.revisionJson)} + ${textLength(taskRows.initiatingRefsJson)} + ${textLength(taskRows.forkTurnsJson)} + ${textLength(taskRows.resourcesJson)} + ${textLength(taskRows.folderBindingsJson)}`,
      })
      .from(taskRows)
      .where(inArray(taskRows.taskId, holders))
      .all()
  if (source === "attempt")
    return db
      .select({
        holder: executionAttempts.attemptId,
        length: textLength(executionAttempts.viewJson),
      })
      .from(executionAttempts)
      .where(inArray(executionAttempts.attemptId, holders))
      .all()
  if (source === "journal_content")
    return db
      .select({
        holder: outerJournalContent.digest,
        length: textLength(outerJournalContent.valueJson),
      })
      .from(outerJournalContent)
      .where(inArray(outerJournalContent.digest, holders))
      .all()
  return db
    .select({
      holder: outerCommandOutbox.commandId,
      length: textLength(outerCommandOutbox.payloadJson),
    })
    .from(outerCommandOutbox)
    .where(inArray(outerCommandOutbox.commandId, holders))
    .all()
}

function indexChangedHolders(
  database: SqliteGatewayDatabaseService,
  ceiling: number,
) {
  const db = database.db
  return withSqliteTransaction(
    Effect.gen(function* () {
      const changes = yield* db
        .select({
          source: outerContentMentionChanges.source,
          holder: outerContentMentionChanges.holder,
        })
        .from(outerContentMentionChanges)
        .where(lte(outerContentMentionChanges.sequence, ceiling))
        .orderBy(asc(outerContentMentionChanges.sequence))
        .limit(CHANGES_PER_INDEXING)
        .all()
      let budget = TEXT_BYTES_PER_INDEXING
      let indexed = 0
      for (const source of CONTENT_MENTION_SOURCES) {
        const marked = changes
          .filter((change) => change.source === source)
          .map((change) => change.holder)
        if (marked.length === 0 || budget <= 0) continue
        const lengths = new Map(
          (yield* heldLengths(database, source, marked)).map(
            (row) => [row.holder, Number(row.length)] as const,
          ),
        )
        const holders: Array<string> = []
        for (const holder of marked) {
          const length = lengths.get(holder)
          if (length !== undefined && holders.length > 0 && budget < length)
            break
          holders.push(holder)
          budget -= length ?? 0
        }
        const mentions = (yield* heldTexts(
          database,
          source,
          holders.filter((holder) => lengths.has(holder)),
        )).flatMap((row) => mentionsOf(source, row.holder, row.texts))
        const mentionKey = (mention: {
          readonly holder: string
          readonly address: string
        }) => `${mention.holder}\n${mention.address}`
        const current = new Set(mentions.map(mentionKey))
        const held = yield* db
          .select({
            holder: outerContentMentions.holder,
            address: outerContentMentions.address,
          })
          .from(outerContentMentions)
          .where(
            and(
              eq(outerContentMentions.source, source),
              inArray(outerContentMentions.holder, holders),
            ),
          )
          .all()
        const kept = new Set(held.map(mentionKey))
        const stale = new Map<string, Array<string>>()
        for (const mention of held)
          if (!current.has(mentionKey(mention)))
            stale.set(mention.holder, [
              ...(stale.get(mention.holder) ?? []),
              mention.address,
            ])
        for (const [holder, addresses] of stale)
          for (const piece of inPieces(addresses, KEYS_PER_READ))
            yield* db
              .delete(outerContentMentions)
              .where(
                and(
                  eq(outerContentMentions.source, source),
                  eq(outerContentMentions.holder, holder),
                  inArray(outerContentMentions.address, piece),
                ),
              )
              .run()
        for (const piece of inPieces(
          mentions
            .filter((mention) => !kept.has(mentionKey(mention)))
            .toSorted(inMentionKeyOrder),
          MENTIONS_PER_WRITE,
        ))
          yield* db
            .insert(outerContentMentions)
            .values(piece)
            .onConflictDoNothing()
            .run()
        yield* db
          .delete(outerContentMentionChanges)
          .where(
            and(
              eq(outerContentMentionChanges.source, source),
              inArray(outerContentMentionChanges.holder, holders),
              lte(outerContentMentionChanges.sequence, ceiling),
            ),
          )
          .run()
        indexed += holders.length
      }
      return indexed
    }),
    database,
  )
}

export function indexContentMentions(database: SqliteGatewayDatabaseService) {
  const through = (
    ceiling: number,
    left: number,
  ): Effect.Effect<
    void,
    Effect.Error<ReturnType<typeof indexChangedHolders>>
  > =>
    left <= 0
      ? Effect.void
      : Effect.flatMap(indexChangedHolders(database, ceiling), (indexed) =>
          indexed === 0 ? Effect.void : through(ceiling, left - indexed),
        )
  return asWriterSqliteWork(
    Effect.flatMap(
      database.db
        .select({
          ceiling: sql<
            number | bigint | null
          >`max(${outerContentMentionChanges.sequence})`,
          marked: sql<number | bigint>`count(*)`,
        })
        .from(outerContentMentionChanges)
        .get(),
      (marks) =>
        marks?.ceiling === null || marks?.ceiling === undefined
          ? Effect.void
          : through(Number(marks.ceiling), Number(marks.marked)),
    ),
  )
}

function mentioning(
  database: SqliteGatewayDatabaseService,
  source: ContentMentionSource,
  addresses: ReadonlyArray<string>,
) {
  return readInPieces(addresses, (piece) =>
    database.db
      .select({
        address: outerContentMentions.address,
        holder: outerContentMentions.holder,
      })
      .from(outerContentMentions)
      .where(
        and(
          eq(outerContentMentions.source, source),
          inArray(outerContentMentions.address, piece),
        ),
      )
      .all(),
  )
}

const holdersOf = (
  mentions: ReadonlyArray<{ readonly holder: string }>,
): ReadonlyArray<string> => [
  ...new Set(mentions.map((mention) => mention.holder)),
]

export function contentAddressesStillNamed(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly addresses: ReadonlyArray<string>
  readonly besidesTaskIds: ReadonlyArray<string>
  readonly byMessages: boolean
}) {
  return Effect.gen(function* () {
    const db = input.database.db
    const wanted = new Set(input.addresses)
    const named = new Set<string>()
    const allNamed = () => named.size === wanted.size
    if (wanted.size === 0) return named
    yield* indexContentMentions(input.database)

    const contentNaming = new Map<string, ReadonlyArray<string>>()
    for (const mention of yield* mentioning(input.database, "journal_content", [
      ...wanted,
    ]))
      contentNaming.set(mention.holder, [
        ...(contentNaming.get(mention.holder) ?? []),
        mention.address,
      ])

    for (const digest of yield* contentOfRequestsLettingFilesGo({
      database: input.database,
      digests: [...contentNaming.keys()],
    }))
      contentNaming.delete(digest)

    const nameFrom = (json: string | null, holdsTexts: boolean) => {
      if (json === null) return
      const found = addressesIn(json)
      for (const address of found) if (wanted.has(address)) named.add(address)
      if (!holdsTexts || !found.some((digest) => contentNaming.has(digest)))
        return
      for (const digest of textsNamedBy(json, found))
        for (const address of contentNaming.get(digest) ?? [])
          named.add(address)
    }

    const naming = [...wanted, ...contentNaming.keys()]
    const besides = new Set(input.besidesTaskIds)
    const otherTaskIds = holdersOf(
      yield* mentioning(input.database, "task", naming),
    ).filter((taskId) => !besides.has(taskId))
    for (const row of yield* readInPieces(otherTaskIds, (piece) =>
      db
        .select(taskTexts)
        .from(taskRows)
        .where(inArray(taskRows.taskId, piece))
        .all(),
    )) {
      nameFrom(row.definitionJson, false)
      nameFrom(row.initiatingRefsJson, false)
      nameFrom(row.forkTurnsJson, false)
      nameFrom(row.resourcesJson, false)
      nameFrom(row.folderBindingsJson, false)
      nameFrom(row.settlementJson, true)
      nameFrom(row.revisionJson, true)
    }
    if (allNamed()) return named

    const attempts = yield* readInPieces(
      holdersOf(yield* mentioning(input.database, "attempt", naming)),
      (piece) =>
        db
          .select({
            taskId: executionAttempts.taskId,
            viewJson: executionAttempts.viewJson,
          })
          .from(executionAttempts)
          .where(inArray(executionAttempts.attemptId, piece))
          .all(),
    )
    const otherTasks = new Set(
      (yield* readInPieces(
        attempts
          .map((attempt) => attempt.taskId)
          .filter((taskId) => !besides.has(taskId)),
        (piece) =>
          db
            .select({ taskId: taskRows.taskId })
            .from(taskRows)
            .where(inArray(taskRows.taskId, piece))
            .all(),
      )).map((row) => row.taskId),
    )
    for (const attempt of attempts)
      if (otherTasks.has(attempt.taskId)) nameFrom(attempt.viewJson, true)
    if (!input.byMessages || allNamed()) return named

    for (const upload of yield* readInPieces(
      [...wanted].flatMap((address) => [
        address,
        address.slice("sha256:".length),
      ]),
      (piece) =>
        db
          .select({ contentSha256: pairedUploads.contentSha256 })
          .from(pairedUploads)
          .where(inArray(pairedUploads.contentSha256, piece))
          .all(),
    ))
      for (const address of wanted)
        if (
          upload.contentSha256 === address ||
          upload.contentSha256 === address.slice("sha256:".length)
        )
          named.add(address)

    const nameMessageFiles = (
      value: Schema.Schema.Type<typeof Schema.Json>,
    ) => {
      for (const file of storedMessageFilesIn(value))
        if (wanted.has(file.sha256)) named.add(file.sha256)
    }
    for (const content of yield* exportJournalContent({
      database: input.database,
      digests: [...contentNaming.keys()],
    }))
      nameMessageFiles(content.value)

    for (const command of yield* readInPieces(
      holdersOf(yield* mentioning(input.database, "command", [...wanted])),
      (piece) =>
        db
          .select({ payloadJson: outerCommandOutbox.payloadJson })
          .from(outerCommandOutbox)
          .where(inArray(outerCommandOutbox.commandId, piece))
          .all(),
    ))
      if (
        addressesIn(command.payloadJson).some((address) => wanted.has(address))
      )
        Option.map(decodeJson(command.payloadJson), nameMessageFiles)
    return named
  })
}
