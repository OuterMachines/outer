import type {
  FleetFactJsonValue,
  FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  max,
  ne,
  sql,
  type SQL,
} from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import {
  outerSearchDocuments,
  outerSearchPostings,
} from "#outer/database/search-index-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { journalScopeIdentityId } from "#outer/journal/entry"

const DOCUMENTS_PER_REMOVAL = 400
const MODEL_CALL_KIND = "conversation.model-call"
const CLEARING_DOCUMENT = "history.earlier-index-clearing"

export type EarlierIndexHit = {
  readonly taskId: string
  readonly source: "journal" | "evidence" | "task"
  readonly kind: string
  readonly entryId: string | null
  readonly contentDigest: string | null
  readonly evidenceId: string | null
}

type EarlierIndexAfter = {
  readonly createdAt: string
  readonly taskId: string
}

export function earlierIndexHits(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceIds: ReadonlyArray<string>
  readonly rootId: string | null
  readonly terms: ReadonlyArray<string>
  readonly after: EarlierIndexAfter | null
  readonly tasks: number
}) {
  const matching = input.database.db
    .select({ documentKey: outerSearchPostings.documentKey })
    .from(outerSearchPostings)
    .where(inArray(outerSearchPostings.term, [...input.terms]))
    .groupBy(outerSearchPostings.documentKey)
    .having(sql`count(*) = ${input.terms.length}`)
  return Effect.gen(function* () {
    const newest = yield* input.database.db
      .select({ taskId: outerSearchDocuments.taskId })
      .from(outerSearchDocuments)
      .innerJoin(taskRows, eq(taskRows.taskId, outerSearchDocuments.taskId))
      .where(
        and(
          inArray(outerSearchDocuments.documentKey, matching),
          inArray(taskRows.spaceId, [...input.spaceIds]),
          input.rootId === null ? undefined : eq(taskRows.rootId, input.rootId),
          input.after === null
            ? undefined
            : sql`(${taskRows.createdAt}, ${taskRows.taskId}) > (${input.after.createdAt}, ${input.after.taskId})`,
        ),
      )
      .groupBy(outerSearchDocuments.taskId)
      .orderBy(desc(max(outerSearchDocuments.at)))
      .limit(input.tasks)
      .all()
    if (newest.length === 0) return []
    return yield* input.database.db
      .select({
        taskId: outerSearchDocuments.taskId,
        source: outerSearchDocuments.source,
        kind: outerSearchDocuments.kind,
        entryId: outerSearchDocuments.entryId,
        contentDigest: outerSearchDocuments.contentDigest,
        evidenceId: outerSearchDocuments.evidenceId,
      })
      .from(outerSearchDocuments)
      .where(
        and(
          inArray(outerSearchDocuments.documentKey, matching),
          inArray(
            outerSearchDocuments.taskId,
            newest.map((row) => row.taskId),
          ),
        ),
      )
      .orderBy(asc(outerSearchDocuments.at))
      .all()
  })
}

type EarlierIndexState = "absent" | "whole" | "clearing"

export function earlierIndexState(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const clearing = yield* database.db
      .select({ documentKey: outerSearchDocuments.documentKey })
      .from(outerSearchDocuments)
      .where(eq(outerSearchDocuments.documentId, CLEARING_DOCUMENT))
      .limit(1)
      .all()
    if (clearing.length > 0) return "clearing" satisfies EarlierIndexState
    const held = yield* database.db
      .select({ documentKey: outerSearchDocuments.documentKey })
      .from(outerSearchDocuments)
      .limit(1)
      .all()
    return held.length > 0
      ? ("whole" satisfies EarlierIndexState)
      : ("absent" satisfies EarlierIndexState)
  })
}

function removeDocuments(
  database: SqliteGatewayDatabaseService,
  where: SQL | undefined,
) {
  return Effect.gen(function* () {
    const documents = yield* database.db
      .select({ documentKey: outerSearchDocuments.documentKey })
      .from(outerSearchDocuments)
      .where(where)
      .all()
    const keys = documents.map((document) => document.documentKey)
    for (let at = 0; at < keys.length; at += DOCUMENTS_PER_REMOVAL)
      yield* removeDocumentKeys(
        database,
        keys.slice(at, at + DOCUMENTS_PER_REMOVAL),
      )
    return keys.length
  })
}

function removeDocumentKeys(
  database: SqliteGatewayDatabaseService,
  keys: ReadonlyArray<number>,
) {
  return Effect.gen(function* () {
    yield* database.db
      .delete(outerSearchPostings)
      .where(inArray(outerSearchPostings.documentKey, [...keys]))
      .run()
    yield* database.db
      .delete(outerSearchDocuments)
      .where(inArray(outerSearchDocuments.documentKey, [...keys]))
      .run()
  })
}

export function removeEarlierIndexOfTasks(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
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

export function removeEarlierIndexContent(input: {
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

export function clearEarlierIndexStep(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly documents: number
  readonly at: string
}) {
  return Effect.gen(function* () {
    yield* input.database.db
      .insert(outerSearchDocuments)
      .values({
        documentId: CLEARING_DOCUMENT,
        source: "task",
        kind: CLEARING_DOCUMENT,
        taskId: "",
        at: input.at,
      })
      .onConflictDoNothing()
      .run()
    const documents = yield* input.database.db
      .select({ documentKey: outerSearchDocuments.documentKey })
      .from(outerSearchDocuments)
      .where(ne(outerSearchDocuments.documentId, CLEARING_DOCUMENT))
      .orderBy(asc(outerSearchDocuments.documentKey))
      .limit(input.documents)
      .all()
    if (documents.length > 0) {
      yield* removeDocumentKeys(
        input.database,
        documents.map((document) => document.documentKey),
      )
      return documents.length
    }
    yield* input.database.db
      .delete(outerSearchDocuments)
      .where(eq(outerSearchDocuments.documentId, CLEARING_DOCUMENT))
      .run()
    return 0
  })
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

export function earlierHitText(kind: string, value: FleetFactJsonValue) {
  if (kind === MODEL_CALL_KIND)
    return (
      Option.getOrUndefined(decodeModelResponseText(value))?.content ?? []
    )
      .flatMap((part) =>
        part.text === undefined || part.text.trim() === "" ? [] : [part.text],
      )
      .join("\n")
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
