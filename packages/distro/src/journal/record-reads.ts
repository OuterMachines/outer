import type {
  FleetFactRecordFamily,
  FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm"
import { Effect } from "effect"
import { taskKindHolderOnly } from "#outer/journal/task-stream-writers"
import { resolveJournalEntry } from "#outer/journal/content"
import {
  cachedJournalEntries,
  journalKindChannel,
} from "#outer/journal/journal-read-cache"
import {
  decodeJournalEntryHeader,
  journalPersistence,
  journalRefusal,
  journalScopeIdentityId,
  type JournalEntry,
  type JournalPersistenceError,
  type JournalRefusal,
} from "#outer/journal/entry"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import {
  outerRecords,
  RECORD_PENDING_POSITION,
  recordTakesEffect,
} from "#outer/lead/records-schema"

export const TASK_STREAM_CLOSING_KIND = "task.settled"

type Readable = (recordFamily: string, recordSchemaVersion: string) => boolean

const HEADERS_KEPT = 4_096

const entryHeaders = new Map<
  string,
  { readonly recordJson: string; readonly entry: JournalEntry }
>()

export function storedEntryHeader(row: {
  readonly recordId: string
  readonly recordJson: string
  readonly revision: number | null
}): Effect.Effect<JournalEntry, JournalRefusal> {
  return Effect.gen(function* () {
    const known = entryHeaders.get(row.recordId)
    if (
      known !== undefined &&
      known.recordJson === row.recordJson &&
      known.entry.revision === row.revision
    )
      return known.entry
    const record = yield* decodeStoredRecord(row.recordJson).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "A stored record does not read.",
          cause,
        ),
      ),
    )
    const entry = yield* decodeJournalEntryHeader({
      record,
      revision: row.revision,
    })
    entryHeaders.set(row.recordId, { recordJson: row.recordJson, entry })
    if (entryHeaders.size > HEADERS_KEPT) {
      const oldest = entryHeaders.keys().next()
      if (oldest.done !== true) entryHeaders.delete(oldest.value)
    }
    return entry
  })
}

const recordColumns = {
  recordId: outerRecords.recordId,
  recordJson: outerRecords.recordJson,
  revision: outerRecords.revision,
  recordFamily: outerRecords.recordFamily,
  recordSchemaVersion: outerRecords.recordSchemaVersion,
}

type RecordRow = {
  readonly recordId: string
  readonly recordJson: string
  readonly revision: number | null
  readonly recordFamily: string
  readonly recordSchemaVersion: string
}

const entriesOf = (
  database: SqliteGatewayDatabaseService,
  rows: ReadonlyArray<RecordRow>,
  readable: Readable | undefined,
) =>
  Effect.forEach(
    rows.filter(
      (row) =>
        readable === undefined ||
        readable(row.recordFamily, row.recordSchemaVersion),
    ),
    (row) =>
      Effect.gen(function* () {
        const record = yield* decodeStoredRecord(row.recordJson).pipe(
          Effect.mapError((cause) =>
            journalRefusal(
              "invalid_entry",
              "A stored record does not read.",
              cause,
            ),
          ),
        )
        return yield* resolveJournalEntry(
          { record, revision: row.revision },
          database,
        )
      }),
  )

const arrivedAfter = (afterEntryId: string) =>
  sql`${outerRecords}.rowid > (select rowid from ${outerRecords} where ${outerRecords.recordId} = ${afterEntryId})`

const arrivedThrough = new WeakMap<ReadonlyArray<JournalEntry>, number>()
const pendingEntryIds = new WeakMap<
  ReadonlyArray<JournalEntry>,
  ReadonlyArray<string>
>()

const positionOfEntry = (entry: JournalEntry) =>
  entry.revision ?? RECORD_PENDING_POSITION + entry.log.sequence

const isSortedAscending = (entries: ReadonlyArray<JournalEntry>) => {
  for (let i = 1; i < entries.length; i += 1) {
    const prev = entries[i - 1]
    const curr = entries[i]
    if (
      prev !== undefined &&
      curr !== undefined &&
      positionOfEntry(curr) < positionOfEntry(prev)
    )
      return false
  }
  return true
}

const byPosition = (
  held: ReadonlyArray<JournalEntry>,
  arrived: ReadonlyArray<JournalEntry>,
  removed?: ReadonlySet<string>,
) => {
  const hasRemoved = removed !== undefined && removed.size > 0
  if (arrived.length === 0 && !hasRemoved) return held
  if (!hasRemoved && arrived.length > 0 && isSortedAscending(arrived)) {
    const lastHeld = held.at(-1)
    const firstArrived = arrived[0]
    if (
      lastHeld === undefined ||
      (firstArrived !== undefined &&
        positionOfEntry(firstArrived) > positionOfEntry(lastHeld))
    ) {
      return held.length === 0 ? arrived : [...held, ...arrived]
    }
  }
  const replaced = new Set(arrived.map((entry) => entry.entryId))
  return [
    ...held.filter(
      (entry) =>
        !replaced.has(entry.entryId) && !(removed?.has(entry.entryId) ?? false),
    ),
    ...arrived,
  ].toSorted((left, right) => positionOfEntry(left) - positionOfEntry(right))
}

function trackJournalEntries(
  entries: ReadonlyArray<JournalEntry>,
  through: number,
  pending: ReadonlyArray<string>,
) {
  arrivedThrough.set(entries, through)
  pendingEntryIds.set(entries, pending)
  return entries
}

function readPendingUpdates(
  input: JournalEntriesQuery,
  pendingIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    if (pendingIds.length === 0) {
      const updated: ReadonlyArray<JournalEntry> = []
      return {
        updated,
        removed: new Set<string>(),
      }
    }
    const rows = yield* input.database.db
      .select(recordColumns)
      .from(outerRecords)
      .where(
        and(inArray(outerRecords.recordId, [...pendingIds]), recordTakesEffect),
      )
      .all()
      .pipe(
        Effect.mapError(journalPersistence("Journal entries are unreadable.")),
      )
    const present = new Set(rows.map((row) => row.recordId))
    const removed = new Set(pendingIds.filter((id) => !present.has(id)))
    const changedRows = rows.filter((row) => row.revision !== null)
    const updated =
      changedRows.length === 0
        ? []
        : yield* entriesOf(input.database, changedRows, input.readable)
    return { updated, removed }
  })
}

type JournalEntriesQuery = {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly subject?: string
  readonly afterEntryId?: string | undefined
  readonly commandId?: string | undefined
  readonly rootId?: string
  readonly recordSchemaVersions?: ReadonlyArray<string>
  readonly readable?: Readable
}

export function readJournalEntries(
  input: JournalEntriesQuery,
): Effect.Effect<
  ReadonlyArray<JournalEntry>,
  JournalRefusal | JournalPersistenceError
> {
  if (input.groups.length === 0) return Effect.succeed([])
  if (input.readable !== undefined || input.afterEntryId !== undefined)
    return readJournalEntriesNow(input, input.afterEntryId)
  const scopeIdentityId = journalScopeIdentityId(input.scope)
  const channel =
    input.subject === undefined || input.recordSchemaVersions === undefined
      ? undefined
      : journalKindChannel(input.subject, input.recordSchemaVersions)
  return cachedJournalEntries({
    database: input.database,
    scopeKind: input.scope.kind,
    scopeIdentityId,
    subject: channel ?? input.subject,
    appendsOnly: channel !== undefined,
    key: JSON.stringify([
      "records",
      input.scope.kind,
      scopeIdentityId,
      input.groups,
      input.subject ?? null,
      input.commandId ?? null,
      input.rootId ?? null,
      input.recordSchemaVersions ?? null,
    ]),
    read: readJournalEntriesNow(input),
    extend:
      input.subject === undefined
        ? undefined
        : (held) => {
            const through = arrivedThrough.get(held)
            if (through === undefined) return readJournalEntriesNow(input)
            const pending =
              pendingEntryIds.get(held) ??
              held
                .filter((entry) => entry.revision === null)
                .map((entry) => entry.entryId)
            return Effect.all([
              readJournalEntriesNow(input, undefined, through),
              readPendingUpdates(input, pending),
            ]).pipe(
              Effect.map(([arrived, { updated, removed }]) => {
                const incoming =
                  updated.length === 0 ? arrived : [...updated, ...arrived]
                const merged = byPosition(held, incoming, removed)
                const nextThrough = Math.max(
                  through,
                  arrivedThrough.get(arrived) ?? through,
                )
                const resolvedIds = new Set(
                  updated.map((entry) => entry.entryId),
                )
                const nextPending = [
                  ...pending.filter(
                    (id) => !removed.has(id) && !resolvedIds.has(id),
                  ),
                  ...arrived
                    .filter((entry) => entry.revision === null)
                    .map((entry) => entry.entryId),
                ]
                return trackJournalEntries(merged, nextThrough, nextPending)
              }),
            )
          },
  })
}

export function readJournalEntriesNow(
  input: JournalEntriesQuery,
  afterEntryId?: string,
  afterRowid?: number,
) {
  return Effect.gen(function* () {
    const rows = yield* input.database.db
      .select({ ...recordColumns, arrival: sql<number>`${outerRecords}.rowid` })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, input.scope.kind),
          eq(outerRecords.scopeIdentityId, journalScopeIdentityId(input.scope)),
          inArray(outerRecords.recordFamily, [...input.groups]),
          input.subject === undefined
            ? undefined
            : eq(outerRecords.recordRef, input.subject),
          input.commandId === undefined
            ? undefined
            : eq(outerRecords.commandId, input.commandId),
          input.rootId === undefined
            ? undefined
            : eq(outerRecords.rootId, input.rootId),
          input.recordSchemaVersions === undefined
            ? undefined
            : inArray(outerRecords.recordSchemaVersion, [
                ...input.recordSchemaVersions,
              ]),
          afterEntryId === undefined ? undefined : arrivedAfter(afterEntryId),
          afterRowid === undefined
            ? undefined
            : sql`${outerRecords}.rowid > ${afterRowid}`,
          recordTakesEffect,
        ),
      )
      .orderBy(asc(outerRecords.position), asc(outerRecords.recordId))
      .all()
      .pipe(
        Effect.mapError(journalPersistence("Journal entries are unreadable.")),
      )
    const entries = yield* entriesOf(input.database, rows, input.readable)
    return trackJournalEntries(
      entries,
      rows.reduce((top, row) => Math.max(top, row.arrival), afterRowid ?? 0),
      entries
        .filter((entry) => entry.revision === null)
        .map((entry) => entry.entryId),
    )
  })
}

export function readJournalEntry(input: {
  readonly confirmedOnly?: boolean
  readonly database: SqliteGatewayDatabaseService
  readonly entryId: string
}): Effect.Effect<
  JournalEntry | null,
  JournalRefusal | JournalPersistenceError
> {
  return Effect.gen(function* () {
    const row = yield* input.database.db
      .select(recordColumns)
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.recordId, input.entryId),
          input.confirmedOnly ? eq(outerRecords.state, "confirmed") : undefined,
        ),
      )
      .get()
      .pipe(
        Effect.mapError(journalPersistence("A Journal entry is unreadable.")),
      )
    if (row === undefined) return null
    const [entry] = yield* entriesOf(input.database, [row], undefined)
    return entry ?? null
  })
}

export function readStreamBirthAuthors(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subjects: ReadonlyArray<string>
}): Effect.Effect<ReadonlyMap<string, string>, JournalPersistenceError> {
  return Effect.gen(function* () {
    if (input.subjects.length === 0) return new Map<string, string>()
    const rows = yield* input.database.db
      .select({
        subject: outerRecords.recordRef,
        authorComputerId: outerRecords.authorComputerId,
      })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, input.scope.kind),
          eq(outerRecords.scopeIdentityId, journalScopeIdentityId(input.scope)),
          inArray(outerRecords.recordRef, [...new Set(input.subjects)]),
          eq(outerRecords.stream, "task"),
          recordTakesEffect,
        ),
      )
      .orderBy(asc(outerRecords.position))
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("The Tasks' first entries are unreadable."),
        ),
      )
    const first = new Map<string, string>()
    for (const row of rows)
      if (!first.has(row.subject)) first.set(row.subject, row.authorComputerId)
    return first
  })
}

export function readObjectStream(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly subject: string
  readonly readable?: Readable
}): Effect.Effect<
  ReadonlyArray<JournalEntry>,
  JournalRefusal | JournalPersistenceError
> {
  return Effect.gen(function* () {
    if (input.groups.length === 0) return []
    const rows = yield* input.database.db
      .select(recordColumns)
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, input.scope.kind),
          eq(outerRecords.scopeIdentityId, journalScopeIdentityId(input.scope)),
          eq(outerRecords.recordRef, input.subject),
          inArray(outerRecords.recordFamily, [...input.groups]),
          isNotNull(outerRecords.stream),
          recordTakesEffect,
        ),
      )
      .orderBy(asc(outerRecords.position))
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("A Task's or folder's entries are unreadable."),
        ),
      )
    return (yield* entriesOf(input.database, rows, input.readable)).filter(
      (entry) =>
        entry.stream?.family !== "task" ||
        entry.claim !== null ||
        !taskKindHolderOnly(entry.kind),
    )
  })
}

export function readObjectStreamHead(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly subject: string
  readonly readable?: Readable
}) {
  return readObjectStream(input).pipe(Effect.map((stream) => stream.at(-1)))
}

export function readAuthorEntries(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly group: FleetFactRecordFamily
  readonly recordSchemaVersions: ReadonlyArray<string>
  readonly subject: string
}): Effect.Effect<
  ReadonlyArray<JournalEntry>,
  JournalRefusal | JournalPersistenceError
> {
  return Effect.gen(function* () {
    if (input.recordSchemaVersions.length === 0) return []
    const rows = yield* input.database.db
      .select(recordColumns)
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, input.scope.kind),
          eq(outerRecords.scopeIdentityId, journalScopeIdentityId(input.scope)),
          eq(outerRecords.recordFamily, input.group),
          inArray(outerRecords.recordSchemaVersion, [
            ...input.recordSchemaVersions,
          ]),
          eq(outerRecords.recordRef, input.subject),
          isNull(outerRecords.stream),
          recordTakesEffect,
        ),
      )
      .orderBy(asc(outerRecords.position))
      .all()
      .pipe(
        Effect.mapError(journalPersistence("Journal entries are unreadable.")),
      )
    return yield* entriesOf(input.database, rows, undefined)
  })
}
