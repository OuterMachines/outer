import { createHash } from "node:crypto"
import type { FleetFactScope } from "@outer/gate/contracts/fleet-fact"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, sql, type SQL } from "drizzle-orm"
import { Context as EffectContext, Data, Effect, Option } from "effect"
import {
  afterSqliteTransactionRollback,
  SqliteTransactionContext,
} from "#outer/database/sqlite-transaction"
import {
  outerSearchDocuments,
  outerSearchPostings,
} from "#outer/database/search-index-schema"
import { journalScopeIdentityId } from "#outer/journal/entry"
import type { StoredTask } from "#outer/task/persistence/task-attempts"

const WORD_PATTERN = /[\p{L}\p{N}]+/gu
const DOCUMENTS_PER_REMOVAL = 400
const POSTINGS_PER_INSERT = 500
const INDEXED_DOCUMENTS_KEPT = 1024

const postingTermNames = Array.from(
  { length: POSTINGS_PER_INSERT },
  (_, at) => `term${at}`,
)

function preparedPostingsInsert(database: SqliteGatewayDatabaseService) {
  return database.db
    .insert(outerSearchPostings)
    .values(
      postingTermNames.map((name) => ({
        term: sql.placeholder(name),
        documentKey: sql.placeholder("documentKey"),
      })),
    )
    .prepare()
}

const postingsInserts = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  ReturnType<typeof preparedPostingsInsert>
>()

function postingsInsertOf(database: SqliteGatewayDatabaseService) {
  const held = postingsInserts.get(database.db)
  if (held !== undefined) return held
  const made = preparedPostingsInsert(database)
  postingsInserts.set(database.db, made)
  return made
}

function insertPostings(
  database: SqliteGatewayDatabaseService,
  documentKey: number,
  terms: ReadonlyArray<string>,
) {
  if (terms.length < POSTINGS_PER_INSERT)
    return database.db
      .insert(outerSearchPostings)
      .values(terms.map((term) => ({ term, documentKey })))
      .run()
  return postingsInsertOf(database).run({
    documentKey,
    ...Object.fromEntries(
      postingTermNames.map((name, at) => [name, terms[at]] as const),
    ),
  })
}

export type PendingTaskSearchState = {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly attempts?: TaskRecord["attempts"]
}

export const PendingTaskSearchStates = EffectContext.Service<
  Map<string, PendingTaskSearchState>
>("outer_search_documents:task.state")

const indexedDocuments = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Map<string, string>
>()

function indexedOf(database: SqliteGatewayDatabaseService) {
  const held = indexedDocuments.get(database.db)
  if (held !== undefined) return held
  const made = new Map<string, string>()
  indexedDocuments.set(database.db, made)
  return made
}

export function searchDocumentIndexed(
  database: SqliteGatewayDatabaseService,
  document: SearchDocument,
) {
  return indexedOf(database).has(searchDocumentId(document))
}

function rememberIndexed(
  database: SqliteGatewayDatabaseService,
  documentId: string,
  stamp: string,
) {
  return Effect.gen(function* () {
    const held = indexedOf(database)
    held.delete(documentId)
    held.set(documentId, stamp)
    for (const oldest of held.keys()) {
      if (held.size <= INDEXED_DOCUMENTS_KEPT) break
      held.delete(oldest)
    }
    const active = yield* SqliteTransactionContext
    if (
      Option.isSome(active) &&
      active.value.readOnly !== true &&
      active.value.database === database.db
    )
      yield* afterSqliteTransactionRollback(
        Effect.sync(() => held.delete(documentId)),
        database,
        `search-indexed:${documentId}`,
      )
  })
}

export class SearchIndexError extends Data.TaggedError("SearchIndexError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

type SearchDocument =
  | {
      readonly source: "task"
      readonly kind: "task.state"
      readonly taskId: string
      readonly at: string
    }
  | {
      readonly source: "journal"
      readonly kind: string
      readonly taskId: string
      readonly entryId: string
      readonly scope: FleetFactScope
      readonly subject: string
      readonly contentDigest: string
      readonly at: string
    }
  | {
      readonly source: "evidence"
      readonly kind: string
      readonly taskId: string
      readonly evidenceId: string
      readonly at: string
    }

export function searchTermsOf(text: string) {
  return [
    ...new Set(
      text.normalize("NFKC").toLocaleLowerCase("und").match(WORD_PATTERN) ?? [],
    ),
  ]
}

export function searchDocumentId(document: SearchDocument) {
  return document.source === "journal"
    ? `journal:${document.entryId}:${document.contentDigest}`
    : document.source === "evidence"
      ? `evidence:${document.taskId}:${document.evidenceId}`
      : `task:${document.taskId}`
}

function failed(message: string) {
  return (cause: unknown) => new SearchIndexError({ message, cause })
}

function removeDocuments(
  database: SqliteGatewayDatabaseService,
  where: SQL | undefined,
) {
  return Effect.gen(function* () {
    const documents = yield* database.db
      .select({ documentId: outerSearchDocuments.documentId })
      .from(outerSearchDocuments)
      .where(where)
      .all()
      .pipe(Effect.mapError(failed("The search index is unreadable.")))
    const ids = documents.map((document) => document.documentId)
    const held = indexedOf(database)
    for (const id of ids) held.delete(id)
    for (let at = 0; at < ids.length; at += DOCUMENTS_PER_REMOVAL) {
      const chunk = ids.slice(at, at + DOCUMENTS_PER_REMOVAL)
      yield* database.db
        .delete(outerSearchDocuments)
        .where(inArray(outerSearchDocuments.documentId, chunk))
        .run()
        .pipe(Effect.mapError(failed("Search documents could not be removed.")))
    }
    return ids.length
  })
}

function indexedTextDigest(stamp: string) {
  return stamp.slice(stamp.indexOf("\n") + 1)
}

function textDigest(text: string) {
  return createHash("sha256").update(text).digest("base64")
}

function removeDocument(
  database: SqliteGatewayDatabaseService,
  documentId: string,
) {
  return Effect.gen(function* () {
    indexedOf(database).delete(documentId)
    yield* database.db
      .delete(outerSearchDocuments)
      .where(eq(outerSearchDocuments.documentId, documentId))
      .run()
      .pipe(Effect.mapError(failed("Search documents could not be removed.")))
  })
}

export function indexSearchDocument(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly document: SearchDocument
  readonly text: string
}) {
  return Effect.gen(function* () {
    const documentId = searchDocumentId(input.document)
    const digest = textDigest(input.text)
    const stamp = `${input.document.at}\n${digest}`
    const held = indexedOf(input.database).get(documentId)
    if (held === stamp) return
    const terms = searchTermsOf(input.text)
    if (
      held !== undefined &&
      terms.length > 0 &&
      indexedTextDigest(held) === digest
    ) {
      yield* input.database.db
        .update(outerSearchDocuments)
        .set({ at: input.document.at })
        .where(eq(outerSearchDocuments.documentId, documentId))
        .run()
        .pipe(Effect.mapError(failed("A search document could not be dated.")))
      yield* rememberIndexed(input.database, documentId, stamp)
      return
    }
    const document = input.document
    const fresh = document.source === "journal" && held === undefined
    if (held !== undefined) yield* removeDocument(input.database, documentId)
    else if (!fresh)
      yield* removeDocuments(
        input.database,
        eq(outerSearchDocuments.documentId, documentId),
      )
    if (terms.length === 0) return
    const stored = yield* input.database.db
      .insert(outerSearchDocuments)
      .values(
        document.source === "journal"
          ? {
              documentId,
              source: "journal",
              kind: document.kind,
              taskId: document.taskId,
              entryId: document.entryId,
              scopeKind: document.scope.kind,
              scopeIdentityId: journalScopeIdentityId(document.scope),
              subject: document.subject,
              contentDigest: document.contentDigest,
              at: document.at,
            }
          : document.source === "evidence"
            ? {
                documentId,
                source: "evidence",
                kind: document.kind,
                taskId: document.taskId,
                evidenceId: document.evidenceId,
                at: document.at,
              }
            : {
                documentId,
                source: "task",
                kind: document.kind,
                taskId: document.taskId,
                at: document.at,
              },
      )
      .onConflictDoNothing()
      .returning({ documentKey: outerSearchDocuments.documentKey })
      .all()
      .pipe(Effect.mapError(failed("A search document could not be stored.")))
    const documentKey = stored[0]?.documentKey
    if (documentKey === undefined) {
      if (!fresh)
        yield* Effect.fail(
          new SearchIndexError({
            message: "A search document could not be stored.",
          }),
        )
      yield* rememberIndexed(input.database, documentId, stamp)
      return
    }
    for (let at = 0; at < terms.length; at += POSTINGS_PER_INSERT)
      yield* insertPostings(
        input.database,
        documentKey,
        terms.slice(at, at + POSTINGS_PER_INSERT),
      ).pipe(Effect.mapError(failed("Search terms could not be stored.")))
    yield* rememberIndexed(input.database, documentId, stamp)
  })
}

export function removeJournalSearchContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subject: string
  readonly digests?: ReadonlyArray<string>
}) {
  return removeDocuments(
    input.database,
    and(
      eq(outerSearchDocuments.source, "journal"),
      eq(outerSearchDocuments.scopeKind, input.scope.kind),
      eq(
        outerSearchDocuments.scopeIdentityId,
        journalScopeIdentityId(input.scope),
      ),
      eq(outerSearchDocuments.subject, input.subject),
      input.digests === undefined
        ? undefined
        : inArray(outerSearchDocuments.contentDigest, [...input.digests]),
    ),
  )
}

export function removeSearchContentDigests(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly digests: ReadonlyArray<string>
}) {
  return input.digests.length === 0
    ? Effect.succeed(0)
    : removeDocuments(
        input.database,
        inArray(outerSearchDocuments.contentDigest, [...input.digests]),
      )
}

export function removeEvidenceSearchDocument(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly evidenceId: string
}) {
  return removeDocuments(
    input.database,
    and(
      eq(outerSearchDocuments.source, "evidence"),
      eq(outerSearchDocuments.taskId, input.taskId),
      eq(outerSearchDocuments.evidenceId, input.evidenceId),
    ),
  )
}

export function removeSearchDocumentsOfKind(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly source: SearchDocument["source"]
  readonly kind: string
}) {
  return removeDocuments(
    input.database,
    and(
      eq(outerSearchDocuments.source, input.source),
      eq(outerSearchDocuments.kind, input.kind),
    ),
  )
}

export function removeSearchDocumentsOfTasks(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    const pending = Option.flatMap(active, (transaction) =>
      EffectContext.getOption(transaction.batches, PendingTaskSearchStates),
    )
    if (Option.isSome(pending))
      for (const taskId of input.taskIds) pending.value.delete(taskId)
    let removed = 0
    for (let at = 0; at < input.taskIds.length; at += DOCUMENTS_PER_REMOVAL)
      removed += yield* removeDocuments(
        input.database,
        inArray(
          outerSearchDocuments.taskId,
          input.taskIds.slice(at, at + DOCUMENTS_PER_REMOVAL),
        ),
      )
    return removed
  })
}
