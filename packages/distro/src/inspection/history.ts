import {
  SqliteGatewayDatabase,
  SqliteReadSnapshot,
} from "@outer/gate-adapters/sqlite"
import {
  TASK_INSPECTION_MAX_BYTES,
  TASK_INSPECTION_VERSION,
  type InspectionJournalItem,
  type TaskInspectionEntry,
  type TaskInspectionHistory,
} from "@outer/gate/contracts/task-inspection"
import { Effect, Option, Result, Schema, type Types } from "effect"
import { and, desc, eq, inArray, or, sql } from "drizzle-orm"
import { FleetFactEnvelopeSchema } from "@outer/gate/contracts/fleet-fact"
import { JournalDisclosureClassSchema } from "@outer/gate/contracts/journal"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { readStoredJournalContentWithin } from "#outer/journal/content"
import {
  decodeJournalEntry,
  decodeJournalEntryHeader,
  journalSpaceScope,
  type JournalEntry,
} from "#outer/journal/entry"
import { JournalReader } from "#outer/journal/read"
import { JournalKinds } from "#outer/journal/registry"
import { taskLateDecisionKind } from "#outer/task/persistence/task-stream"
import { redactBoundaryRecord } from "#outer/redaction/shared"
import {
  InspectionRefused,
  inspectionNotFound,
  inspectionTime,
  readInspectionTask,
} from "#outer/inspection/queries"
import * as Base64Url from "effect/encoding/Base64Url"

const CursorSchema = Schema.Struct({
  version: Schema.Literal(1),
  taskId: Schema.NonEmptyString,
  personId: Schema.NonEmptyString,
  authoredAt: Schema.NonEmptyString,
  entryId: Schema.NonEmptyString,
})

const AttemptSchema = Schema.Struct({ attemptId: Schema.NonEmptyString })

function metadata(entry: JournalEntry): InspectionJournalItem {
  const attempt = Schema.decodeUnknownOption(AttemptSchema)(entry.value)
  return {
    entryId: entry.entryId,
    kind: entry.kind,
    group: entry.group,
    streamId: entry.stream.streamId,
    authoredAt: entry.authoredAt,
    attemptId: Option.isSome(attempt) ? attempt.value.attemptId : null,
  }
}

function decodeCursor(input: {
  readonly taskId: string
  readonly personId: string
  readonly cursor?: string
}) {
  const text = input.cursor
  if (text === undefined) return Effect.succeed(null)
  return Effect.gen(function* () {
    const decoded = Base64Url.decodeString(text)
    if (Result.isFailure(decoded))
      return yield* new InspectionRefused({
        code: "invalid_query",
        message: "Invalid cursor encoding.",
      })
    const encoded = decoded.success
    const cursor = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(CursorSchema),
    )(encoded)
    if (cursor.taskId !== input.taskId || cursor.personId !== input.personId)
      return yield* new InspectionRefused({
        code: "invalid_query",
        message: "The cursor belongs to another selection.",
      })
    return cursor
  }).pipe(
    Effect.mapError(
      () =>
        new InspectionRefused({
          code: "invalid_query",
          message: "Invalid inspection cursor.",
        }),
    ),
  )
}

export function inspectHistory(input: {
  readonly personId: string
  readonly taskId: string
  readonly cursor?: string
  readonly limit: number
}) {
  return Effect.gen(function* () {
    const task = yield* readInspectionTask(input)
    const cursor = yield* decodeCursor(input)
    const database = yield* SqliteGatewayDatabase
    const journal = yield* JournalReader
    const registry = yield* JournalKinds
    const taskKinds = registry.kinds.filter(
      (kind) =>
        kind.scope === "space" &&
        (kind.streams === "author"
          ? kind.kind === taskLateDecisionKind.kind
          : kind.streams.includes("task")),
    )
    const versions = taskKinds.flatMap((kind) => kind.recordSchemaVersions)
    const groups = [...new Set(taskKinds.map((kind) => kind.group))]
    const authoredAt = sql<string>`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.authoredAt')`
    const rows =
      versions.length === 0
        ? []
        : yield* database.db
            .select({
              entryId: outerFleetFacts.factId,
              recordFamily: outerFleetFacts.recordFamily,
              recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
              streamId: outerFleetFacts.streamId,
              authoredAt,
              disclosureJson: sql<string>`json_quote(json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.disclosure'))`,
              attemptId: sql<
                string | null
              >`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.value.attemptId')`,
              dueAt: sql<
                string | null
              >`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.value.dueAt')`,
            })
            .from(outerFleetFacts)
            .where(
              and(
                eq(outerFleetFacts.scopeKind, "space"),
                eq(outerFleetFacts.scopeIdentityId, task.identity.spaceId),
                eq(outerFleetFacts.recordRef, input.taskId),
                inArray(outerFleetFacts.recordFamily, groups),
                cursor === null
                  ? undefined
                  : or(
                      sql`${authoredAt} < ${cursor.authoredAt}`,
                      and(
                        sql`${authoredAt} = ${cursor.authoredAt}`,
                        sql`${outerFleetFacts.factId} < ${cursor.entryId}`,
                      ),
                    ),
              ),
            )
            .orderBy(desc(authoredAt), desc(outerFleetFacts.factId))
            .limit(input.limit + 1)
            .all()
    const items: InspectionJournalItem[] = []
    for (const row of rows) {
      const kind = registry.find(row.recordFamily, row.recordSchemaVersion)
      const group = groups.find((known) => known === row.recordFamily)
      if (
        group === undefined ||
        (kind !== undefined && !versions.includes(kind.recordSchemaVersion))
      )
        continue
      const disclosure = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(JournalDisclosureClassSchema),
      )(row.disclosureJson)
      const readable = yield* journal
        .requireRead({
          reader: { kind: "person", personId: input.personId },
          scope: journalSpaceScope(task.identity.spaceId),
          group,
          subject: input.taskId,
          disclosure,
        })
        .pipe(
          Effect.as(true),
          Effect.catchTag("JournalReadRefused", () => Effect.succeed(false)),
        )
      if (!readable) continue
      const item: Types.Mutable<InspectionJournalItem> = {
        entryId: row.entryId,
        kind: kind?.kind ?? row.recordSchemaVersion,
        group,
        streamId: row.streamId,
        authoredAt: row.authoredAt,
        attemptId: row.attemptId,
      }
      if (row.dueAt !== null) item.dueAt = row.dueAt
      if (kind === undefined) item.heldVersion = row.recordSchemaVersion
      items.push(item)
    }
    const page = items.slice(0, input.limit)
    const last = page.at(-1)
    const history: TaskInspectionHistory = {
      schemaVersion: TASK_INSPECTION_VERSION,
      taskId: input.taskId,
      observedAt: yield* inspectionTime,
      items: page,
      nextCursor:
        rows.length > input.limit && last !== undefined
          ? Base64Url.encode(
              JSON.stringify({
                version: 1,
                taskId: input.taskId,
                personId: input.personId,
                authoredAt: last.authoredAt,
                entryId: last.entryId,
              }),
            )
          : null,
      consistency: "authored_time_pages",
      complete: false,
    }
    return history
  }).pipe(Effect.provideService(SqliteReadSnapshot, true))
}

export function inspectEntry(input: {
  readonly personId: string
  readonly taskId: string
  readonly entryId: string
  readonly token: string
}) {
  return Effect.gen(function* () {
    const task = yield* readInspectionTask(input)
    const database = yield* SqliteGatewayDatabase
    const journal = yield* JournalReader
    const row = yield* database.db
      .select({ envelopeJson: outerFleetFacts.envelopeJson })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.factId, input.entryId),
          eq(outerFleetFacts.scopeKind, "space"),
          eq(outerFleetFacts.scopeIdentityId, task.identity.spaceId),
          eq(outerFleetFacts.recordRef, input.taskId),
        ),
      )
      .get()
    if (row === undefined) return yield* inspectionNotFound()
    const entry = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(FleetFactEnvelopeSchema),
    )(row.envelopeJson).pipe(Effect.flatMap(decodeJournalEntryHeader))
    const registry = yield* JournalKinds
    if (
      registry.find(
        entry.envelope.payload.recordFamily,
        entry.envelope.payload.recordSchemaVersion,
      ) === undefined ||
      entry.subject !== input.taskId ||
      entry.scope.kind !== "space" ||
      entry.scope.space.spaceId !== task.identity.spaceId
    )
      return yield* inspectionNotFound()
    yield* journal.requireRead({
      reader: { kind: "person", personId: input.personId },
      scope: entry.scope,
      group: entry.group,
      subject: entry.subject,
      disclosure: entry.disclosure,
    })
    let remaining = TASK_INSPECTION_MAX_BYTES / 2
    let truncated = entry.content.length > 100
    const content = new Map<string, Schema.Schema.Type<typeof Schema.Json>>()
    const digests = [
      ...new Set([
        ...(entry.valueRef === undefined ? [] : [entry.valueRef]),
        ...entry.content.slice(0, 100),
      ]),
    ]
    for (const digest of digests) {
      const stored = yield* readStoredJournalContentWithin({
        database,
        scope: journalSpaceScope(task.identity.spaceId),
        subject: input.taskId,
        digest,
        budget: remaining,
      })
      if (stored.kind === "over") truncated = true
      if (stored.kind === "read") {
        remaining -= stored.bytes
        content.set(
          digest,
          yield* Schema.decodeUnknownEffect(Schema.Json)(stored.value),
        )
      }
    }
    const source = {
      value:
        entry.valueRef === undefined
          ? entry.value
          : content.has(entry.valueRef)
            ? (yield* decodeJournalEntry(entry.envelope, content)).value
            : null,
      content: entry.content.slice(0, 100).map((digest) => ({
        digest,
        value: content.get(digest) ?? null,
        available: content.has(digest),
      })),
    }
    const redacted = yield* redactBoundaryRecord({
      value: source,
      knownSecretValues: [input.token],
    })
    const payload = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        value: Schema.Json,
        content: Schema.Array(
          Schema.Struct({
            digest: Schema.String,
            value: Schema.NullOr(Schema.Json),
            available: Schema.Boolean,
          }),
        ),
      }),
    )(redacted.value)
    const tooLarge =
      new TextEncoder().encode(JSON.stringify(payload)).byteLength >
      TASK_INSPECTION_MAX_BYTES / 2
    const result: TaskInspectionEntry = {
      schemaVersion: TASK_INSPECTION_VERSION,
      taskId: input.taskId,
      entry: metadata(entry),
      value: tooLarge ? null : payload.value,
      valueRef: entry.valueRef ?? null,
      valueAvailable:
        !tooLarge &&
        (entry.valueRef === undefined || content.has(entry.valueRef)),
      content: tooLarge ? [] : payload.content,
      redacted: true,
      truncated: tooLarge || truncated,
    }
    return result
  }).pipe(
    Effect.catchTag("JournalReadRefused", () =>
      Effect.fail(inspectionNotFound()),
    ),
    Effect.provideService(SqliteReadSnapshot, true),
  )
}
