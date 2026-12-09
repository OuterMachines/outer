import { cachedTaskPlace } from "#outer/task/persistence/task-space"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { makeJournalReadCache } from "#outer/journal/journal-read-cache"
import {
  JOURNAL_READ_CACHE_BYTES,
  journalRowsWeight,
} from "#outer/journal/journal-read-weights"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import {
  type JournalPersistenceError,
  JournalRefusal,
} from "#outer/journal/entry"
import { resolveJournalEntry } from "#outer/journal/content"
import { schemaIssuePaths } from "#outer/effect/schema-issue-paths"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type FleetFactJsonValue,
  type FleetFactRecordFamily,
  type FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  journalDisclosureRestriction,
  type JournalDisclosureClass,
} from "@outer/gate/contracts/journal"
import { ExternalTaskSchema } from "@outer/gate/contracts/task-external"
import { TaskExecutorSchema } from "@outer/gate/contracts/task-execution"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import {
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Result,
  Schema,
} from "effect"

import {
  CONVERSATION_PROJECTION_INDEX,
  outerJournalHolds,
  outerRecords,
  RECORD_PENDING_POSITION,
  recordEntryValuePath,
  recordJsonValue,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import {
  outerDeletedSpaceReaders,
  outerUserSpaces,
} from "#outer/database/space-ownership-schema"
import { readJournalContent, type JournalContent } from "#outer/journal/content"
import {
  journalScopeIdentityId,
  type JournalEntry,
  type JournalSeatedFamily,
} from "#outer/journal/entry"
import {
  isSeatedKind,
  type JournalKind,
  JournalKinds,
} from "#outer/journal/registry"
import { storedEntryHeader } from "#outer/journal/record-reads"
import { requirePersonSpaceStanding } from "#outer/runtime/person-space-standing"
import { spaceStanders } from "#outer/spaces/space-standing"
import { readTaskReadRestriction } from "#outer/task/core/read-restriction-record"
import { readTreeFrontier } from "#outer/journal/tree-frontier"

export class JournalReadRefused extends Data.TaggedError("JournalReadRefused")<{
  readonly code: "reader_not_entitled"
  readonly message: string
}> {}

export class JournalReadFailure extends Data.TaggedError("JournalReadFailure")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class JournalEntryUnreadable extends Data.TaggedError(
  "JournalEntryUnreadable",
)<{
  readonly entryId: string
  readonly recordSchemaVersion: string
  readonly message: string
}> {}

type StoredEntryFailure =
  | JournalRefusal
  | JournalPersistenceError
  | JournalReadFailure
  | Schema.SchemaError

function isUndecodable(
  failure: StoredEntryFailure,
): failure is JournalRefusal | Schema.SchemaError {
  return (
    Schema.isSchemaError(failure) ||
    (failure instanceof JournalRefusal && failure.code === "invalid_entry")
  )
}

function entryUnreadable(
  row: { readonly recordId: string; readonly recordSchemaVersion: string },
  failure: JournalRefusal | Schema.SchemaError,
) {
  const cause = failure._tag === "SchemaError" ? failure : failure.cause
  const paths = Schema.isSchemaError(cause) ? schemaIssuePaths(cause.issue) : []
  return new JournalEntryUnreadable({
    entryId: row.recordId,
    recordSchemaVersion: row.recordSchemaVersion,
    message: `Journal entry ${row.recordId} (${row.recordSchemaVersion}) does not decode${paths.length === 0 ? "" : ` at ${paths.join(", ")}`}, so it cannot be read.`,
  })
}

export type StoredEntryRow = {
  readonly recordId: string
  readonly recordJson: string
  readonly revision: number | null
  readonly recordFamily: string
  readonly recordSchemaVersion: string
}

export type RequestedTask = {
  readonly spaceId: string
  readonly record: {
    readonly external?:
      | Schema.Schema.Type<typeof ExternalTaskSchema>
      | undefined
    readonly executor?:
      | Schema.Schema.Type<typeof TaskExecutorSchema>
      | undefined
  }
}

export type JournalHeldCommands = {
  readonly requested: RequestedTask
  readonly rows: ReadonlyArray<
    StoredEntryRow & { readonly commandId: string | null }
  >
  readonly content: JournalContent
}

const decodeRequestedTaskRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      external: Schema.optional(ExternalTaskSchema),
      executor: Schema.optional(TaskExecutorSchema),
    }),
  ),
)

function logUnreadable(unreadable: JournalEntryUnreadable) {
  return Effect.logError(unreadable.message, {
    entryId: unreadable.entryId,
    recordSchemaVersion: unreadable.recordSchemaVersion,
  })
}

export class JournalInterpretationHeld extends Data.TaggedError(
  "JournalInterpretationHeld",
)<{
  readonly subject: string
  readonly heldEntryId: string
  readonly recordSchemaVersion: string
  readonly message: string
}> {}

export type JournalHistoryItem =
  | {
      readonly status: "read"
      readonly entry: JournalEntry
      readonly content: JournalContent
      readonly summary: string
    }
  | {
      readonly status: "held"
      readonly entryId: string
      readonly recordSchemaVersion: string
      readonly authoredAt: string
    }
  | JournalUnreadableItem
  | JournalWithheldItem

export type JournalUnreadableItem = {
  readonly status: "unreadable"
  readonly entryId: string
  readonly recordSchemaVersion: string
  readonly message: string
}

export type JournalWithheldItem = {
  readonly status: "withheld"
  readonly entryId: string
  readonly kind: string
  readonly subject: string
  readonly authoredAt: string
}

type ParsedRow =
  | {
      readonly status: "held"
      readonly entryId: string
      readonly recordSchemaVersion: string
      readonly authoredAt: string
    }
  | JournalUnreadableItem
  | {
      readonly status: "read" | "withheld"
      readonly entry: JournalEntry
      readonly kind: JournalKind
      readonly row: StoredEntryRow
    }

export type JournalPositionedItem = {
  readonly position: number
  readonly order: number
  readonly item: JournalHistoryItem
}

export type JournalPositionRange = {
  readonly after?: number | undefined
  readonly through?: number | undefined
}

const inRange = (range: JournalPositionRange | undefined) =>
  and(
    range?.after === undefined ? undefined : sql`rowid > ${range.after}`,
    range?.through === undefined ? undefined : sql`rowid <= ${range.through}`,
  )

export type JournalProjectedRow = {
  readonly position: number
  readonly order: number
  readonly recordSchemaVersion: string
  readonly values: ReadonlyArray<string | number | null>
}

const ENTRY_VALUE_PATH = /^\$(\.[A-Za-z]+)+$/u
const isEntryValuePath = (path: string): path is `$.${string}` =>
  ENTRY_VALUE_PATH.test(path)
const RECORD_INDEX = "outer_records_record_idx"

const PROJECTED_VALUES_LIMIT = 8

type ProjectedValue = string | number | null

type ProjectedColumns = {
  readonly position: number
  readonly order: number
  readonly recordSchemaVersion: string
  readonly v0?: ProjectedValue
  readonly v1?: ProjectedValue
  readonly v2?: ProjectedValue
  readonly v3?: ProjectedValue
  readonly v4?: ProjectedValue
  readonly v5?: ProjectedValue
  readonly v6?: ProjectedValue
  readonly v7?: ProjectedValue
}

export type JournalReadItem = Extract<
  JournalHistoryItem,
  { readonly status: "read" }
>

export type JournalListingItem = JournalReadItem | JournalWithheldItem

export type JournalHistoryReader =
  | { readonly kind: "person"; readonly personId: string }
  | { readonly kind: "task"; readonly taskId: string }

export type JournalHistoryMark = {
  readonly arrived: number | undefined
}

export type JournalTail = {
  readonly items: ReadonlyArray<JournalHistoryItem>
  readonly whole: boolean
  readonly unread:
    | Pick<JournalEntry, "entryId" | "authoredAt" | "revision" | "log">
    | undefined
  readonly mark: JournalHistoryMark | undefined
}

export function journalEntryPosition(
  entry: Pick<JournalEntry, "revision" | "log">,
) {
  return entry.revision ?? RECORD_PENDING_POSITION + entry.log.sequence
}

const TAIL_ROWS_INDEX = "outer_records_subject_idx"

const decodeTailRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ recordId: Schema.String, arrival: Schema.Number }),
  ),
)

export type JournalReaderApi = {
  readonly requireRead: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
    readonly disclosure: JournalDisclosureClass
    readonly requested?: RequestedTask | undefined
  }) => Effect.Effect<void, JournalReadRefused | JournalReadFailure>
  readonly history: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
    readonly afterEntryId?: string
    readonly limit?: number
    readonly kinds?: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyArray<JournalHistoryItem>,
    JournalReadRefused | JournalReadFailure
  >
  readonly markedHistory: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
    readonly kinds?: ReadonlyArray<string>
  }) => Effect.Effect<
    {
      readonly items: ReadonlyArray<JournalHistoryItem>
      readonly mark: JournalHistoryMark | undefined
    },
    JournalReadRefused | JournalReadFailure
  >
  readonly historySince: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
    readonly kinds?: ReadonlyArray<string>
    readonly mark: JournalHistoryMark
  }) => Effect.Effect<
    | {
        readonly items: ReadonlyArray<JournalHistoryItem>
        readonly mark: JournalHistoryMark
      }
    | undefined,
    JournalReadRefused | JournalReadFailure
  >
  readonly tail: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
    readonly kinds?: ReadonlyArray<string>
    readonly newest: number
  }) => Effect.Effect<JournalTail, JournalReadRefused | JournalReadFailure>
  readonly newestPosition: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
  }) => Effect.Effect<number, JournalReadRefused | JournalReadFailure>
  readonly linearProjection: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
    readonly afterEntryId?: string | undefined
    readonly positions?: JournalPositionRange | undefined
    readonly recordSchemaVersions: ReadonlyArray<string>
    readonly values: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyArray<JournalProjectedRow> | undefined,
    JournalReadRefused | JournalReadFailure
  >
  readonly entriesAt: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
    readonly afterEntryId?: string | undefined
    readonly recordSchemaVersions?: ReadonlyArray<string>
    readonly positions?: ReadonlyArray<number>
    readonly range?: JournalPositionRange | undefined
  }) => Effect.Effect<
    ReadonlyArray<JournalPositionedItem>,
    JournalReadRefused | JournalReadFailure
  >
  readonly command: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
    readonly commandId: string
  }) => Effect.Effect<
    ReadonlyArray<JournalReadItem>,
    JournalReadRefused | JournalReadFailure
  >
  readonly commands: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
    readonly commandIds: ReadonlyArray<string>
    readonly held?: JournalHeldCommands | undefined
    readonly requested?: RequestedTask | undefined
  }) => Effect.Effect<
    ReadonlyArray<
      Result.Result<ReadonlyArray<JournalReadItem>, JournalReadFailure>
    >,
    JournalReadRefused | JournalReadFailure
  >
  readonly subjects: (input: {
    readonly reader: Extract<JournalHistoryReader, { readonly kind: "person" }>
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly recordSchemaVersions: ReadonlyArray<string>
    readonly family: JournalSeatedFamily
    readonly rootId?: string
  }) => Effect.Effect<
    ReadonlyArray<string>,
    JournalReadRefused | JournalReadFailure
  >
  readonly frontier: (input: {
    readonly reader: JournalHistoryReader
    readonly scope: FleetFactScope
    readonly streams: ReadonlyArray<{
      readonly group: FleetFactRecordFamily
      readonly subject: string
    }>
  }) => Effect.Effect<
    ReadonlyArray<string>,
    JournalReadRefused | JournalReadFailure
  >
  readonly treeFrontier: (input: {
    readonly reader: Extract<JournalHistoryReader, { readonly kind: "person" }>
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly citing: ReadonlyArray<string>
    readonly family: JournalSeatedFamily
    readonly rootId: string
    readonly local: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyArray<string>,
    JournalReadRefused | JournalReadFailure
  >
  readonly listing: (input: {
    readonly reader: Extract<JournalHistoryReader, { readonly kind: "person" }>
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly recordSchemaVersions: ReadonlyArray<string>
    readonly subjects: ReadonlyArray<string>
    readonly destinationTaskIds?: ReadonlyArray<string>
    readonly since: string | null
    readonly until: string | null
    readonly before: {
      readonly authoredAt: string
      readonly entryId: string
    } | null
    readonly limit: number
  }) => Effect.Effect<
    ReadonlyArray<JournalListingItem>,
    JournalReadRefused | JournalReadFailure
  >
  readonly entry: (input: {
    readonly reader: JournalHistoryReader
    readonly entryId: string
  }) => Effect.Effect<
    Extract<JournalHistoryItem, { readonly status: "read" }> | null,
    JournalReadRefused | JournalReadFailure | JournalEntryUnreadable
  >
  readonly readsTogether: (
    left: FleetFactRecordFamily,
    right: FleetFactRecordFamily,
  ) => boolean
  readonly requireInterpreted: (input: {
    readonly scope: FleetFactScope
    readonly group: FleetFactRecordFamily
    readonly subject: string
  }) => Effect.Effect<void, JournalInterpretationHeld | JournalReadFailure>
  readonly spaceReaders: (
    spaceId: string,
  ) => Effect.Effect<ReadonlyArray<ContextIdentityRef>, JournalReadFailure>
}

export class JournalReader extends EffectContext.Service<
  JournalReader,
  JournalReaderApi
>()("@outer/distro/JournalReader") {}

const decodeSubjects = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ subject: Schema.String })),
)

const decodeCommandRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      recordId: Schema.String,
      recordJson: Schema.String,
      revision: Schema.NullOr(Schema.Number),
      recordFamily: Schema.String,
      recordSchemaVersion: Schema.String,
      commandId: Schema.NullOr(Schema.String),
    }),
  ),
)

const decodePositionedRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      position: Schema.Number,
      order: Schema.Number,
      recordId: Schema.String,
      recordJson: Schema.String,
      revision: Schema.NullOr(Schema.Number),
      recordFamily: Schema.String,
      recordSchemaVersion: Schema.String,
    }),
  ),
)

const decodeHeads = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ head: Schema.String, position: Schema.Number })),
)

function readFailure(message: string) {
  return (cause: unknown) => new JournalReadFailure({ message, cause })
}

function entryContentOf(
  entry: Pick<JournalEntry, "content">,
  held: JournalContent,
): JournalContent {
  return new Map(
    entry.content.flatMap((digest) => {
      const value = held.get(digest)
      return value === undefined ? [] : [[digest, value] as const]
    }),
  )
}

const JOURNAL_READS_KEPT = 256
const JOURNAL_SUFFIX_READS_KEPT = 64
const JOURNAL_SUFFIX_READ_BYTES = 2 * 1024 * 1024

const cachedCommandRows = makeJournalReadCache<
  ReadonlyArray<StoredEntryRow & { readonly commandId: string | null }>
>({
  entries: JOURNAL_READS_KEPT,
  bytes: JOURNAL_READ_CACHE_BYTES,
  weigh: journalRowsWeight,
})

const cachedSubjectRecords = makeJournalReadCache<
  ReadonlyArray<SubjectRecordRow>
>({
  entries: JOURNAL_READS_KEPT,
  bytes: JOURNAL_READ_CACHE_BYTES,
  weigh: journalRowsWeight,
})

const cachedSubjectSuffixes = makeJournalReadCache<
  ReadonlyArray<SubjectRecordRow>
>({
  entries: JOURNAL_SUFFIX_READS_KEPT,
  bytes: JOURNAL_SUFFIX_READ_BYTES,
  weigh: journalRowsWeight,
})

const summarizedItems = new WeakMap<
  JournalEntry,
  {
    readonly kind: JournalKind
    readonly values: ReadonlyArray<FleetFactJsonValue | undefined>
    readonly item: JournalReadItem
  }
>()

function sameValues(
  left: ReadonlyArray<FleetFactJsonValue | undefined>,
  right: ReadonlyArray<FleetFactJsonValue | undefined>,
) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  )
}

const storedEntryColumns = {
  recordId: outerRecords.recordId,
  recordJson: outerRecords.recordJson,
  revision: outerRecords.revision,
  recordFamily: outerRecords.recordFamily,
  recordSchemaVersion: outerRecords.recordSchemaVersion,
}

type SubjectRecordRow = StoredEntryRow & {
  readonly arrival: number
  readonly position: number
}

const subjectRecordColumns = {
  ...storedEntryColumns,
  arrival: sql<number>`${outerRecords}.rowid`,
  position: outerRecords.position,
}

const positionOf = (database: SqliteGatewayDatabaseService, recordId: string) =>
  database.db
    .select({ position: outerRecords.position })
    .from(outerRecords)
    .where(eq(outerRecords.recordId, recordId))

function newestArrival(rows: ReadonlyArray<{ readonly arrival: number }>) {
  return rows.reduce<number | undefined>(
    (newest, row) =>
      newest === undefined || row.arrival > newest ? row.arrival : newest,
    undefined,
  )
}

type SubjectRecordsRead = {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly subject: string | { readonly startsWith: string }
  readonly afterEntryId?: string | undefined
  readonly arrivedAfter?: number | undefined
  readonly limit?: number | undefined
}

export function readJournalSubjectRecords(input: SubjectRecordsRead) {
  const subject = input.subject
  if (typeof subject !== "string") return readJournalSubjectRecordsNow(input)
  const whole =
    input.afterEntryId === undefined && input.arrivedAfter === undefined
  const cached = whole ? cachedSubjectRecords : cachedSubjectSuffixes
  return cached({
    database: input.database,
    scopeKind: input.scope.kind,
    scopeIdentityId: journalScopeIdentityId(input.scope),
    subject,
    key: JSON.stringify([
      "subject-records",
      input.scope.kind,
      journalScopeIdentityId(input.scope),
      input.groups,
      subject,
      input.afterEntryId ?? null,
      input.arrivedAfter ?? null,
      input.limit ?? null,
    ]),
    read: readJournalSubjectRecordsNow(input),
    extend:
      whole && input.limit === undefined
        ? (held) => {
            const newest = newestArrival(held)
            return newest === undefined ||
              held.some((row) => row.revision === null)
              ? readJournalSubjectRecordsNow(input)
              : readJournalSubjectRecordsNow({
                  ...input,
                  arrivedAfter: newest,
                }).pipe(
                  Effect.map((arrived) =>
                    arrived.length === 0
                      ? held
                      : [...held, ...arrived].toSorted(
                          (left, right) => left.position - right.position,
                        ),
                  ),
                )
          }
        : undefined,
  })
}

function readJournalSubjectRecordsNow(input: SubjectRecordsRead) {
  return input.database.db
    .select(subjectRecordColumns)
    .from(outerRecords)
    .where(
      and(
        eq(outerRecords.scopeKind, input.scope.kind),
        eq(outerRecords.scopeIdentityId, journalScopeIdentityId(input.scope)),
        inArray(outerRecords.recordFamily, [...input.groups]),
        typeof input.subject === "string"
          ? eq(outerRecords.recordRef, input.subject)
          : like(outerRecords.recordRef, `${input.subject.startsWith}%`),
        input.afterEntryId === undefined
          ? undefined
          : sql`${outerRecords.position} > (${positionOf(input.database, input.afterEntryId)})`,
        input.arrivedAfter === undefined
          ? undefined
          : sql`${outerRecords}.rowid > ${input.arrivedAfter}`,
        recordTakesEffect,
      ),
    )
    .orderBy(asc(outerRecords.position))
    .limit(input.limit ?? -1)
    .all()
    .pipe(Effect.mapError(readFailure("Journal entries are unreadable.")))
}

function readCollectiveReaders(
  database: SqliteGatewayDatabaseService,
  collectiveContextId: string,
) {
  return currentCollectiveMembers(database, collectiveContextId).pipe(
    Effect.map((rows) =>
      rows.map(
        (row): ContextIdentityRef => ({
          kind: "context_identity",
          contextIdentityId: row.contextIdentityId,
        }),
      ),
    ),
    Effect.mapError(
      readFailure("The collective's current members are unreadable."),
    ),
  )
}

export function readSpaceReaders(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return spaceStanders(database, spaceId).pipe(
    Effect.mapError(readFailure("The Space's readers are unreadable.")),
  )
}

const keptHeldSpaceReaders = tableReadFamily<ReadonlySet<string> | null>()

export function readHeldSpaceReaders(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return keptHeldSpaceReaders(database).read(
    spaceId,
    "",
    readHeldSpaceReadersNow(database, spaceId),
  )
}

function readHeldSpaceReadersNow(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return Effect.gen(function* () {
    const held = yield* database.db
      .select({ id: outerUserSpaces.id })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, spaceId))
      .get()
      .pipe(Effect.mapError(readFailure("The Space is unreadable.")))
    const readers: ReadonlySet<string> = new Set(
      held === undefined
        ? (yield* database.db
            .select({ id: outerDeletedSpaceReaders.contextIdentityId })
            .from(outerDeletedSpaceReaders)
            .where(eq(outerDeletedSpaceReaders.spaceId, spaceId))
            .all()
            .pipe(
              Effect.mapError(
                readFailure("The deleted Space's readers are unreadable."),
              ),
            )).map((reader) => reader.id)
        : (yield* readSpaceReaders(database, spaceId)).map(
            (reader) => reader.contextIdentityId,
          ),
    )
    return readers.size === 0 ? null : readers
  })
}

export function personReadsSpaces(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly contextIdentityId: string
    readonly spaceIds: ReadonlyArray<string>
  },
) {
  return Effect.gen(function* () {
    for (const spaceId of input.spaceIds) {
      const readers = yield* readHeldSpaceReaders(database, spaceId)
      if (readers === null || !readers.has(input.contextIdentityId))
        return false
    }
    return true
  })
}

export const journalReaderLayer = Layer.effect(
  JournalReader,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const registry = yield* JournalKinds

    const refused = (message: string) =>
      Effect.fail(
        new JournalReadRefused({ code: "reader_not_entitled", message }),
      )

    const collectiveMembers = (collectiveContextId: string) =>
      readCollectiveReaders(database, collectiveContextId)

    const spaceReaders = (spaceId: string) =>
      readSpaceReaders(database, spaceId)

    const spaceMember = (input: {
      readonly reader: ContextIdentityRef
      readonly spaceId: string
    }) =>
      spaceReaders(input.spaceId).pipe(
        Effect.map((readers) =>
          readers.some(
            (reader) =>
              reader.contextIdentityId === input.reader.contextIdentityId,
          ),
        ),
      )

    const collectiveMember = (input: {
      readonly reader: ContextIdentityRef
      readonly collectiveContextId: string
    }) =>
      collectiveMembers(input.collectiveContextId).pipe(
        Effect.map((members) =>
          members.some(
            (member) =>
              member.contextIdentityId === input.reader.contextIdentityId,
          ),
        ),
      )

    const seatedGroups = [
      ...new Set(registry.kinds.filter(isSeatedKind).map((kind) => kind.group)),
    ].sort()

    const taskReads = (input: {
      readonly taskId: string
      readonly scope: FleetFactScope
      readonly group: FleetFactRecordFamily
      readonly subject: string
    }) =>
      Effect.gen(function* () {
        if (
          input.scope.kind !== "space" ||
          !(
            seatedGroups.includes(input.group) ||
            input.group === "task_settings"
          )
        )
          return false
        const task = yield* cachedTaskPlace(database, input.taskId).pipe(
          Effect.mapError(readFailure("The reading Task is unreadable.")),
        )
        return (
          task !== undefined &&
          (task.rootId === input.subject || input.taskId === input.subject) &&
          task.spaceId === input.scope.space.spaceId
        )
      })

    const disclosureEntitled = (input: {
      readonly reader: JournalHistoryReader
      readonly subject: string
      readonly disclosure: JournalDisclosureClass
    }) =>
      Effect.gen(function* () {
        const restriction = journalDisclosureRestriction(input.disclosure)
        if (restriction.length === 0) return true
        if (input.reader.kind === "task") {
          if (input.reader.taskId === input.subject) return true
          const held = new Set(
            yield* readTaskReadRestriction(database, input.reader.taskId).pipe(
              Effect.mapError(
                readFailure(
                  "The reading Task's read restriction is unreadable.",
                ),
              ),
            ),
          )
          return restriction.every((spaceId) => held.has(spaceId))
        }
        return yield* personReadsSpaces(database, {
          contextIdentityId: input.reader.personId,
          spaceIds: restriction,
        })
      })

    const requireDisclosure = (input: {
      readonly reader: JournalHistoryReader
      readonly subject: string
      readonly disclosure: JournalDisclosureClass
    }) =>
      disclosureEntitled(input).pipe(
        Effect.flatMap((entitled) =>
          entitled
            ? Effect.void
            : refused(
                "The reader cannot read every Space this entry's Task read.",
              ),
        ),
      )

    const authorize = (input: {
      readonly reader: JournalHistoryReader
      readonly scope: FleetFactScope
      readonly group: FleetFactRecordFamily
      readonly subject: string
      readonly disclosure: JournalDisclosureClass
      readonly requested?: RequestedTask | undefined
    }) => authorizeScope(input).pipe(Effect.andThen(requireDisclosure(input)))

    const requestedTask = (subject: string) =>
      Effect.gen(function* () {
        const requested = yield* cachedTaskRow(database, subject).pipe(
          Effect.mapError(readFailure("The requested Task is unreadable.")),
        )
        if (requested === undefined) return undefined
        const record = yield* decodeRequestedTaskRecord(
          requested.row.definitionJson,
        ).pipe(
          Effect.mapError(readFailure("The requested Task is undecodable.")),
        )
        return {
          spaceId: requested.row.spaceId,
          record,
        } satisfies RequestedTask
      })

    const authorizeScope = (input: {
      readonly reader: JournalHistoryReader
      readonly scope: FleetFactScope
      readonly group: FleetFactRecordFamily
      readonly subject: string
      readonly requested?: RequestedTask | undefined
    }) =>
      Effect.gen(function* () {
        const requested =
          input.requested ?? (yield* requestedTask(input.subject))
        if (requested !== undefined) {
          const { record } = requested
          if (record.external?.kind === "request") {
            const request = record.external
            const addressed = record.executor
            if (
              input.scope.kind !== "space" ||
              input.scope.space.spaceId !== requested.spaceId
            )
              return yield* refused(
                "The request is read only in its exact root Task Space.",
              )
            if (input.reader.kind === "task") {
              if (
                input.reader.taskId !== request.askingTaskId &&
                input.reader.taskId !== input.subject
              )
                return yield* refused(
                  "Only the asking Task reads its request's private body.",
                )
              return yield* Effect.void
            }
            const id = input.reader.personId
            if (
              id !== request.author.contextIdentityId &&
              (addressed?.kind !== "person" ||
                id !== addressed.person.contextIdentityId)
            )
              return yield* refused(
                "Only the addressed person and asking author read this request's body.",
              )
            yield* requirePersonSpaceStanding({
              space: { spaceId: requested.spaceId },
              principal: personRef(id),
            }).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.mapError(
                () =>
                  new JournalReadRefused({
                    code: "reader_not_entitled",
                    message:
                      "The request reader no longer has standing in its Space.",
                  }),
              ),
            )
            return yield* Effect.void
          }
        }
        if (input.reader.kind === "task") {
          if (
            !(yield* taskReads({
              taskId: input.reader.taskId,
              scope: input.scope,
              group: input.group,
              subject: input.subject,
            }))
          )
            return yield* refused(
              "A Task reads only its own stream and the stream of its own root Task, in that root Task's Space.",
            )
          return yield* Effect.void
        }
        const reader = personRef(input.reader.personId)
        if (input.scope.kind === "context") {
          if (
            reader.contextIdentityId !== input.scope.context.contextIdentityId
          )
            return yield* refused(
              "The reader is not a current member of the entry's Context.",
            )
          return yield* Effect.void
        }
        if (input.scope.kind === "collective") {
          if (
            !(yield* collectiveMember({
              reader,
              collectiveContextId: input.scope.collective.collectiveContextId,
            }))
          )
            return yield* refused(
              "The reader is not a current member of the entry's collective.",
            )
          return yield* Effect.void
        }
        if (
          !(yield* spaceMember({
            reader,
            spaceId: input.scope.space.spaceId,
          }))
        )
          return yield* refused(
            "The reader is not the current owner or an active member of the entry's Space.",
          )
        return yield* Effect.void
      })

    const commandRows = (input: {
      readonly scope: FleetFactScope
      readonly group: FleetFactRecordFamily
      readonly subject: string
      readonly commandIds: ReadonlyArray<string>
    }) =>
      cachedCommandRows({
        database,
        scopeKind: input.scope.kind,
        scopeIdentityId: journalScopeIdentityId(input.scope),
        subject: input.subject,
        key: JSON.stringify([
          input.scope.kind,
          journalScopeIdentityId(input.scope),
          input.group,
          input.subject,
          input.commandIds,
        ]),
        family:
          input.commandIds.length > 1
            ? JSON.stringify([
                input.scope.kind,
                journalScopeIdentityId(input.scope),
                input.group,
                input.subject,
              ])
            : undefined,
        read: commandRowsNow(input),
      })

    const commandRowsNow = (input: {
      readonly scope: FleetFactScope
      readonly group: FleetFactRecordFamily
      readonly subject: string
      readonly commandIds: ReadonlyArray<string>
    }) =>
      database.db
        .all(
          sql`select record_id as recordId, record_json as recordJson, revision, record_family as recordFamily, record_schema_version as recordSchemaVersion, command_id as commandId from ${outerRecords} indexed by outer_records_command_idx where command_id in (select value from json_each(${JSON.stringify(input.commandIds)})) and scope_kind = ${input.scope.kind} and scope_identity_id = ${journalScopeIdentityId(input.scope)} and record_ref = ${input.subject} and state <> 'set_aside' order by position`,
        )
        .pipe(
          Effect.flatMap(decodeCommandRows),
          Effect.map((rows) =>
            rows.filter((row) => row.recordFamily === input.group),
          ),
          Effect.mapError(readFailure("Journal entries are unreadable.")),
        )

    const unreadableOr =
      (row: StoredEntryRow, message: string) => (failure: StoredEntryFailure) =>
        isUndecodable(failure)
          ? entryUnreadable(row, failure)
          : failure instanceof JournalReadFailure
            ? failure
            : new JournalReadFailure({ message, cause: failure })

    const storedEntry = (row: StoredEntryRow) =>
      storedEntryHeader(row).pipe(
        Effect.mapError(unreadableOr(row, "A Journal entry is undecodable.")),
      )

    const summarizedEntry = (input: {
      readonly row: StoredEntryRow
      readonly kind: JournalKind
      readonly entry: JournalEntry
      readonly held?: JournalContent | undefined
      readonly content: (
        entry: JournalEntry,
      ) => Effect.Effect<JournalContent, JournalReadFailure>
    }) =>
      Effect.gen(function* () {
        const entry =
          input.entry.valueRef === undefined
            ? input.entry
            : yield* resolveJournalEntry(
                { record: input.entry.record, revision: input.entry.revision },
                database,
                input.held,
              )
        const content = yield* input.content(entry)
        return {
          status: "read" as const,
          entry,
          content,
          summary: yield* input.kind.summarize(entry, content),
        }
      }).pipe(
        Effect.mapError(
          unreadableOr(input.row, "The Journal entry value is unavailable."),
        ),
      )

    const entitledEntry = (input: {
      readonly reader: JournalHistoryReader
      readonly row: StoredEntryRow
    }) =>
      Effect.gen(function* () {
        const kind = registry.find(
          input.row.recordFamily,
          input.row.recordSchemaVersion,
        )
        if (kind === undefined) return undefined
        const entry = yield* storedEntry(input.row)
        return (yield* disclosureEntitled({
          reader: input.reader,
          subject: entry.subject,
          disclosure: entry.disclosure,
        }))
          ? { kind, entry, row: input.row }
          : undefined
      })

    const readEntitled = (input: {
      readonly kind: JournalKind
      readonly entry: JournalEntry
      readonly row: StoredEntryRow
      readonly held: JournalContent | undefined
    }) => {
      const held = input.held
      const values =
        held === undefined || input.entry.valueRef !== undefined
          ? undefined
          : input.entry.content.map((digest) => held.get(digest))
      const summarized =
        values === undefined ? undefined : summarizedItems.get(input.entry)
      if (
        values !== undefined &&
        summarized !== undefined &&
        summarized.kind === input.kind &&
        sameValues(summarized.values, values)
      )
        return Effect.succeed(summarized.item)
      return summarizedEntry({
        row: input.row,
        kind: input.kind,
        entry: input.entry,
        held,
        content: (entry) =>
          held === undefined
            ? readJournalContent({
                database,
                digests: entry.content,
              }).pipe(
                Effect.mapError(readFailure("Journal content is unreadable.")),
              )
            : Effect.succeed(entryContentOf(entry, held)),
      }).pipe(
        Effect.tap((item) =>
          Effect.sync(() => {
            if (values !== undefined)
              summarizedItems.set(input.entry, {
                kind: input.kind,
                values,
                item,
              })
          }),
        ),
      )
    }

    const readOrSkip = <A>(
      read: Effect.Effect<A, JournalReadFailure | JournalEntryUnreadable>,
    ): Effect.Effect<A | undefined, JournalReadFailure> =>
      read.pipe(
        Effect.catchTag("JournalEntryUnreadable", (unreadable) =>
          logUnreadable(unreadable).pipe(Effect.as(undefined)),
        ),
      )

    type HistoryInput = Parameters<JournalReaderApi["history"]>[0]

    const suffixAnchor = (input: HistoryInput, afterEntryId: string) =>
      Effect.gen(function* () {
        const anchor = yield* database.db
          .select(storedEntryColumns)
          .from(outerRecords)
          .where(
            and(
              eq(outerRecords.recordId, afterEntryId),
              eq(outerRecords.scopeKind, input.scope.kind),
              eq(
                outerRecords.scopeIdentityId,
                journalScopeIdentityId(input.scope),
              ),
              eq(outerRecords.recordRef, input.subject),
            ),
          )
          .get()
          .pipe(
            Effect.mapError(
              readFailure("The Journal suffix's predecessor is unreadable."),
            ),
          )
        if (anchor === undefined)
          return yield* Effect.fail(
            new JournalReadFailure({
              message: "The Journal suffix's predecessor is unavailable.",
            }),
          )
        return yield* storedEntryHeader(anchor).pipe(
          Effect.mapError(
            readFailure("The Journal suffix's predecessor is invalid."),
          ),
        )
      })

    const readRows = (input: {
      readonly reader: JournalHistoryReader
      readonly kinds?: ReadonlyArray<string> | undefined
      readonly rows: ReadonlyArray<StoredEntryRow>
    }) =>
      Effect.gen(function* () {
        const parsed: Array<ParsedRow> = []
        const unreadableItem = (unreadable: JournalEntryUnreadable) =>
          logUnreadable(unreadable).pipe(
            Effect.as({
              status: "unreadable" as const,
              entryId: unreadable.entryId,
              recordSchemaVersion: unreadable.recordSchemaVersion,
              message: unreadable.message,
            }),
          )
        for (const row of input.rows) {
          const kind = registry.find(row.recordFamily, row.recordSchemaVersion)
          if (kind === undefined) {
            const record = yield* decodeStoredRecord(row.recordJson).pipe(
              Effect.result,
            )
            parsed.push(
              Result.isSuccess(record)
                ? {
                    status: "held",
                    entryId: record.success.id,
                    recordSchemaVersion: row.recordSchemaVersion,
                    authoredAt: record.success.body.writtenAt,
                  }
                : yield* unreadableItem(entryUnreadable(row, record.failure)),
            )
            continue
          }
          const decoded = yield* storedEntry(row).pipe(
            Effect.map(Result.succeed),
            Effect.catchTag("JournalEntryUnreadable", (unreadable) =>
              unreadableItem(unreadable).pipe(Effect.map(Result.fail)),
            ),
          )
          if (Result.isFailure(decoded)) {
            parsed.push(decoded.failure)
            continue
          }
          const entry = decoded.success
          parsed.push({
            status: (yield* disclosureEntitled({
              reader: input.reader,
              subject: entry.subject,
              disclosure: entry.disclosure,
            }))
              ? "read"
              : "withheld",
            entry,
            kind,
            row,
          })
        }
        const kinds = input.kinds
        const wanted = parsed.filter(
          (item) =>
            kinds === undefined ||
            (item.status !== "held" &&
              item.status !== "unreadable" &&
              kinds.includes(item.entry.kind)),
        )
        const content = yield* readJournalContent({
          database,
          digests: wanted.flatMap((item) =>
            item.status === "read" ? item.entry.content : [],
          ),
        }).pipe(Effect.mapError(readFailure("Journal content is unreadable.")))
        const items: Array<JournalHistoryItem> = []
        for (const item of wanted) {
          if (item.status === "held" || item.status === "unreadable") {
            items.push(item)
            continue
          }
          if (item.status === "withheld") {
            items.push({
              status: "withheld",
              entryId: item.entry.entryId,
              kind: item.entry.kind,
              subject: item.entry.subject,
              authoredAt: item.entry.authoredAt,
            })
            continue
          }
          const values = item.entry.content.map((digest) => content.get(digest))
          const summarized =
            item.entry.valueRef === undefined
              ? summarizedItems.get(item.entry)
              : undefined
          if (
            summarized !== undefined &&
            summarized.kind === item.kind &&
            sameValues(summarized.values, values)
          ) {
            items.push(summarized.item)
            continue
          }
          const read = yield* summarizedEntry({
            row: item.row,
            kind: item.kind,
            entry: item.entry,
            content: (entry) => Effect.succeed(entryContentOf(entry, content)),
          }).pipe(Effect.catchTag("JournalEntryUnreadable", unreadableItem))
          if (item.entry.valueRef === undefined && read.status === "read")
            summarizedItems.set(item.entry, {
              kind: item.kind,
              values,
              item: read,
            })
          items.push(read)
        }
        return { parsed, items }
      })

    const suffixPosition = (afterEntryId: string | undefined) =>
      afterEntryId === undefined
        ? undefined
        : sql`rowid > (${database.db
            .select({ position: sql<number>`rowid` })
            .from(outerRecords)
            .where(eq(outerRecords.recordId, afterEntryId))})`

    const historyOfRows = (input: {
      readonly history: HistoryInput
      readonly rows: ReadonlyArray<StoredEntryRow>
    }) =>
      Effect.gen(function* () {
        const { parsed, items } = yield* readRows({
          reader: input.history.reader,
          kinds: input.history.kinds,
          rows: input.rows,
        })
        return {
          items,
          complete: items.every(
            (item) =>
              item.status === "read" &&
              item.entry.content.every((digest) => item.content.has(digest)),
          ),
          unrestricted: parsed.every(
            (item) =>
              !("entry" in item) ||
              journalDisclosureRestriction(item.entry.disclosure).length === 0,
          ),
        }
      })

    const groupsRead = (input: {
      readonly group: FleetFactRecordFamily
      readonly kinds?: ReadonlyArray<string> | undefined
    }) => {
      const read = [...new Set([input.group, ...seatedGroups])]
      const kinds = input.kinds
      if (kinds === undefined) return read
      const asked = registry.kinds.filter((kind) => kinds.includes(kind.kind))
      if (asked.some(isSeatedKind)) return read
      const narrowed = read.filter((group) =>
        asked.some((kind) => kind.group === group),
      )
      return narrowed.length === 0 ? read : narrowed
    }

    const ownStream = (input: HistoryInput) =>
      input.reader.kind === "task" && input.reader.taskId === input.subject

    const markedReader = (input: HistoryInput) =>
      ownStream(input) || input.reader.kind === "person"

    const markOf = (input: {
      readonly history: HistoryInput
      readonly rows: ReadonlyArray<SubjectRecordRow>
      readonly read: Effect.Success<ReturnType<typeof historyOfRows>>
      readonly previous: JournalHistoryMark | undefined
    }): JournalHistoryMark | undefined =>
      markedReader(input.history) &&
      (ownStream(input.history) || input.read.unrestricted) &&
      input.read.complete
        ? {
            arrived: newestArrival([
              ...input.rows,
              ...(input.previous?.arrived === undefined
                ? []
                : [{ arrival: input.previous.arrived }]),
            ]),
          }
        : undefined

    return JournalReader.of({
      requireRead: authorize,
      spaceReaders,
      readsTogether: (left, right) =>
        seatedGroups.includes(left) && seatedGroups.includes(right),
      history: (input) =>
        Effect.gen(function* () {
          yield* authorize({ ...input, disclosure: "private" })
          const rows = yield* readJournalSubjectRecords({
            database,
            scope: input.scope,
            groups: groupsRead(input),
            subject: input.subject,
            afterEntryId: input.afterEntryId,
            limit: input.limit,
          })
          const read = yield* historyOfRows({ history: input, rows })
          return read.items
        }),
      markedHistory: (input) =>
        Effect.gen(function* () {
          yield* authorize({ ...input, disclosure: "private" })
          const rows = yield* readJournalSubjectRecords({
            database,
            scope: input.scope,
            groups: groupsRead(input),
            subject: input.subject,
          })
          const read = yield* historyOfRows({ history: input, rows })
          return {
            items: read.items,
            mark: markOf({ history: input, rows, read, previous: undefined }),
          }
        }),
      historySince: (input) =>
        Effect.gen(function* () {
          if (!markedReader(input)) return undefined
          yield* authorize({ ...input, disclosure: "private" })
          const rows = yield* readJournalSubjectRecords({
            database,
            scope: input.scope,
            groups: groupsRead(input),
            subject: input.subject,
            arrivedAfter: input.mark.arrived,
          })
          if (rows.length === 0) return { items: [], mark: input.mark }
          const read = yield* historyOfRows({ history: input, rows })
          const mark = markOf({
            history: input,
            rows,
            read,
            previous: input.mark,
          })
          return mark === undefined ? undefined : { items: read.items, mark }
        }),
      tail: (input) =>
        Effect.gen(function* () {
          yield* authorize({ ...input, disclosure: "private" })
          const groups = groupsRead(input)
          const newest = yield* database.db
            .all(
              sql`select ${outerRecords.recordId} as "recordId", ${outerRecords}.rowid as "arrival" from ${outerRecords} indexed by ${sql.identifier(TAIL_ROWS_INDEX)} where ${and(
                eq(outerRecords.scopeKind, input.scope.kind),
                eq(
                  outerRecords.scopeIdentityId,
                  journalScopeIdentityId(input.scope),
                ),
                eq(outerRecords.recordRef, input.subject),
                inArray(outerRecords.recordFamily, groups),
                recordTakesEffect,
              )} order by ${outerRecords.position} desc limit 1 offset ${input.newest}`,
            )
            .pipe(
              Effect.flatMap(decodeTailRows),
              Effect.mapError(
                readFailure("The newest Journal entries are unreadable."),
              ),
            )
          const anchor = newest[0]
          if (anchor === undefined) {
            const rows = yield* readJournalSubjectRecords({
              database,
              scope: input.scope,
              groups,
              subject: input.subject,
            })
            const read = yield* historyOfRows({ history: input, rows })
            return {
              items: read.items,
              whole: true,
              unread: undefined,
              mark: markOf({ history: input, rows, read, previous: undefined }),
            } satisfies JournalTail
          }
          const after = yield* suffixAnchor(input, anchor.recordId)
          const rows = yield* readJournalSubjectRecords({
            database,
            scope: input.scope,
            groups,
            subject: input.subject,
            afterEntryId: anchor.recordId,
          })
          const read = yield* historyOfRows({ history: input, rows })
          return {
            items: read.items,
            whole: false,
            unread: {
              entryId: after.entryId,
              authoredAt: after.authoredAt,
              revision: after.revision,
              log: after.log,
            },
            mark: markOf({
              history: input,
              rows,
              read,
              previous: { arrived: anchor.arrival },
            }),
          } satisfies JournalTail
        }),
      newestPosition: (input) =>
        Effect.gen(function* () {
          yield* authorize({ ...input, disclosure: "private" })
          const newest = yield* database.db
            .select({ position: sql<number | null>`max(rowid)` })
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.scopeKind, input.scope.kind),
                eq(
                  outerRecords.scopeIdentityId,
                  journalScopeIdentityId(input.scope),
                ),
                eq(outerRecords.recordFamily, input.group),
                eq(outerRecords.recordRef, input.subject),
              ),
            )
            .get()
            .pipe(
              Effect.mapError(
                readFailure("The Journal stream's newest entry is unreadable."),
              ),
            )
          return newest?.position ?? 0
        }),
      linearProjection: (input) =>
        Effect.gen(function* () {
          yield* authorize({ ...input, disclosure: "private" })
          if (
            input.values.length > PROJECTED_VALUES_LIMIT ||
            !input.values.every(isEntryValuePath)
          )
            return yield* Effect.fail(
              new JournalReadFailure({
                message:
                  "A Journal projection names a value path it cannot read.",
              }),
            )
          const scopeIdentityId = journalScopeIdentityId(input.scope)
          const groups = groupsRead(input)
          const since = suffixPosition(input.afterEntryId)
          const inScope = and(
            eq(outerRecords.scopeKind, input.scope.kind),
            eq(outerRecords.scopeIdentityId, scopeIdentityId),
            recordTakesEffect,
          )
          const known = registry.kinds.flatMap((kind) =>
            groups.includes(kind.group) ? kind.recordSchemaVersions : [],
          )
          const counted = (versions: ReadonlyArray<string> | undefined) =>
            database.db
              .select({ rows: sql<number>`count(*)` })
              .from(outerRecords)
              .where(
                and(
                  inScope,
                  inArray(outerRecords.recordFamily, groups),
                  versions === undefined
                    ? undefined
                    : inArray(outerRecords.recordSchemaVersion, [...versions]),
                  eq(outerRecords.recordRef, input.subject),
                  since,
                ),
              )
              .get()
              .pipe(
                Effect.map((row) => row?.rows ?? 0),
                Effect.mapError(
                  readFailure("The Journal stream's kinds are unreadable."),
                ),
              )
          if ((yield* counted(undefined)) !== (yield* counted(known)))
            return undefined
          const projectsConversation = input.group === "conversation"
          const projected = and(
            inScope,
            projectsConversation
              ? sql`${outerRecords.recordFamily} = 'conversation'`
              : eq(outerRecords.recordFamily, input.group),
            inArray(outerRecords.recordSchemaVersion, [
              ...input.recordSchemaVersions,
            ]),
            eq(outerRecords.recordRef, input.subject),
            since,
            inRange(input.positions),
          )
          const referenced = yield* database.db
            .select({ recordId: outerRecords.recordId })
            .from(outerRecords)
            .where(and(projected, isNotNull(outerRecords.valueRef)))
            .limit(1)
            .all()
            .pipe(
              Effect.mapError(
                readFailure("The Journal stream's values are unreadable."),
              ),
            )
          if (referenced.length > 0) return undefined
          const rows = yield* database.db
            .all<ProjectedColumns>(
              sql`select rowid as "position", ${outerRecords.position} as "order", ${outerRecords.recordSchemaVersion} as "recordSchemaVersion", ${sql.join(
                input.values
                  .filter(isEntryValuePath)
                  .map(
                    (path, at) =>
                      sql`${recordJsonValue(outerRecords.recordJson, recordEntryValuePath(path))} as ${sql.identifier(`v${at}`)}`,
                  ),
                sql`, `,
              )} from ${outerRecords}${projectsConversation ? sql` indexed by ${sql.identifier(CONVERSATION_PROJECTION_INDEX)}` : sql``} where ${and(
                projected,
                isNull(outerRecords.valueRef),
              )} order by ${outerRecords.position}, rowid`,
            )
            .pipe(
              Effect.mapError(
                readFailure("The Journal stream's projection is unreadable."),
              ),
            )
          return rows.map((row): JournalProjectedRow => {
            const columns = [
              row.v0,
              row.v1,
              row.v2,
              row.v3,
              row.v4,
              row.v5,
              row.v6,
              row.v7,
            ]
            return {
              position: row.position,
              order: row.order,
              recordSchemaVersion: row.recordSchemaVersion,
              values: input.values.map((_, at) => columns[at] ?? null),
            }
          })
        }),
      entriesAt: (input) =>
        Effect.gen(function* () {
          yield* authorize({ ...input, disclosure: "private" })
          const rows = yield* database.db
            .all(
              sql`select rowid as "position", ${outerRecords.position} as "order", ${outerRecords.recordId} as "recordId", ${outerRecords.recordJson} as "recordJson", ${outerRecords.revision} as "revision", ${outerRecords.recordFamily} as "recordFamily", ${outerRecords.recordSchemaVersion} as "recordSchemaVersion" from ${outerRecords}${input.recordSchemaVersions === undefined ? sql`` : sql` indexed by ${sql.identifier(RECORD_INDEX)}`} where ${and(
                eq(outerRecords.scopeKind, input.scope.kind),
                eq(
                  outerRecords.scopeIdentityId,
                  journalScopeIdentityId(input.scope),
                ),
                eq(outerRecords.recordFamily, input.group),
                input.recordSchemaVersions === undefined
                  ? undefined
                  : inArray(outerRecords.recordSchemaVersion, [
                      ...input.recordSchemaVersions,
                    ]),
                eq(outerRecords.recordRef, input.subject),
                input.positions === undefined
                  ? undefined
                  : inArray(sql`rowid`, [...input.positions]),
                suffixPosition(input.afterEntryId),
                inRange(input.range),
                recordTakesEffect,
              )} order by ${outerRecords.position}, rowid`,
            )
            .pipe(
              Effect.flatMap(decodePositionedRows),
              Effect.mapError(readFailure("Journal entries are unreadable.")),
            )
          const { items } = yield* readRows({ reader: input.reader, rows })
          return items.flatMap((item, index) => {
            const row = rows[index]
            return row === undefined
              ? []
              : [{ position: row.position, order: row.order, item }]
          })
        }),
      command: (input) =>
        Effect.gen(function* () {
          yield* authorize({ ...input, disclosure: "private" })
          const items: Array<JournalReadItem> = []
          for (const row of yield* commandRows({
            ...input,
            commandIds: [input.commandId],
          })) {
            const found = yield* readOrSkip(
              entitledEntry({ reader: input.reader, row }),
            )
            const item =
              found === undefined
                ? undefined
                : yield* readOrSkip(readEntitled({ ...found, held: undefined }))
            if (item !== undefined) items.push(item)
          }
          return items
        }),
      commands: (input) =>
        Effect.gen(function* () {
          if (input.commandIds.length === 0) return []
          yield* authorize({
            ...input,
            disclosure: "private",
            requested: input.requested ?? input.held?.requested,
          })
          const asked = new Set(input.commandIds)
          const rows = yield* Effect.forEach(
            input.held === undefined
              ? yield* commandRows(input)
              : input.held.rows.filter(
                  (row) => row.commandId !== null && asked.has(row.commandId),
                ),
            (row) =>
              readOrSkip(entitledEntry({ reader: input.reader, row })).pipe(
                Effect.result,
                Effect.map((found) => ({ commandId: row.commandId, found })),
              ),
          )
          const held =
            input.held?.content ??
            (yield* readJournalContent({
              database,
              digests: rows.flatMap(({ found }) =>
                Result.isSuccess(found) && found.success !== undefined
                  ? found.success.entry.content
                  : [],
              ),
            }).pipe(Effect.option, Effect.map(Option.getOrUndefined)))
          const byCommand = new Map<string | null, typeof rows>()
          for (const row of rows)
            byCommand.set(row.commandId, [
              ...(byCommand.get(row.commandId) ?? []),
              row,
            ])
          return yield* Effect.forEach(input.commandIds, (commandId) =>
            Effect.gen(function* () {
              const items: Array<JournalReadItem> = []
              for (const row of byCommand.get(commandId) ?? []) {
                const found = yield* Effect.fromResult(row.found)
                const item =
                  found === undefined
                    ? undefined
                    : yield* readOrSkip(readEntitled({ ...found, held }))
                if (item !== undefined) items.push(item)
              }
              return items
            }).pipe(Effect.result),
          )
        }),
      subjects: (input) =>
        Effect.gen(function* () {
          yield* authorize({
            reader: input.reader,
            scope: input.scope,
            group: input.group,
            subject: input.scope.kind,
            disclosure: "private",
          })
          if (input.recordSchemaVersions.length === 0) return []
          const index = sql.identifier(
            input.rootId === undefined
              ? "outer_records_record_idx"
              : "outer_records_task_idx",
          )
          const next = (after: SQL | undefined) =>
            sql`(select ${outerRecords.recordRef} from ${outerRecords} indexed by ${index} where ${and(
              eq(outerRecords.scopeKind, input.scope.kind),
              eq(
                outerRecords.scopeIdentityId,
                journalScopeIdentityId(input.scope),
              ),
              eq(outerRecords.recordFamily, input.group),
              inArray(outerRecords.recordSchemaVersion, [
                ...input.recordSchemaVersions,
              ]),
              eq(outerRecords.stream, input.family),
              input.rootId === undefined
                ? undefined
                : eq(outerRecords.rootId, input.rootId),
              after === undefined
                ? undefined
                : sql`${outerRecords.recordRef} > ${after}`,
              recordTakesEffect,
            )} order by ${outerRecords.recordRef} limit 1)`
          const rows = yield* database.db
            .all(
              sql`with recursive named(subject) as (select ${next(undefined)} union all select ${next(sql`named.subject`)} from named where named.subject is not null) select subject from named where subject is not null`,
            )
            .pipe(
              Effect.flatMap(decodeSubjects),
              Effect.mapError(readFailure("Journal subjects are unreadable.")),
            )
          return rows.map((row) => row.subject)
        }),
      frontier: (input) =>
        Effect.gen(function* () {
          if (input.streams.length === 0) return []
          const groups = new Set(input.streams.map(({ group }) => group))
          if (input.reader.kind === "person")
            for (const group of groups)
              yield* authorize({
                reader: input.reader,
                scope: input.scope,
                group,
                subject: input.scope.kind,
                disclosure: "private",
              })
          else
            for (const stream of input.streams)
              yield* authorize({
                reader: input.reader,
                scope: input.scope,
                group: stream.group,
                subject: stream.subject,
                disclosure: "private",
              })
          const versions = registry.kinds
            .filter((kind) => groups.has(kind.group))
            .flatMap((kind) => kind.recordSchemaVersions)
          const streams = [
            ...new Map(
              input.streams.map(({ group, subject }) => [
                `${group}\u0000${subject}`,
                { group, subject },
              ]),
            ).values(),
          ]
          const stream = alias(outerRecords, "stream_records")
          const head = database.db
            .select({ recordId: stream.recordId })
            .from(stream)
            .where(
              and(
                eq(stream.scopeKind, input.scope.kind),
                eq(stream.scopeIdentityId, journalScopeIdentityId(input.scope)),
                sql`${stream.recordFamily} = json_extract(requested.value, '$.group')`,
                inArray(stream.recordSchemaVersion, versions),
                sql`${stream.recordRef} = json_extract(requested.value, '$.subject')`,
                ne(stream.state, "set_aside"),
              ),
            )
            .orderBy(desc(stream.position))
            .limit(1)
          const positioned = yield* database.db
            .all(
              sql`select ${outerRecords.recordId} as head, ${outerRecords.position} as position from json_each(${JSON.stringify(streams)}) as requested cross join ${outerRecords} where ${outerRecords.recordId} = ${head}`,
            )
            .pipe(
              Effect.flatMap(decodeHeads),
              Effect.mapError(
                readFailure("Journal stream heads are unreadable."),
              ),
            )
          return positioned
            .toSorted(
              (left, right) =>
                right.position - left.position ||
                compareCanonicalText(left.head, right.head),
            )
            .map((row) => row.head)
        }),
      treeFrontier: (input) =>
        Effect.gen(function* () {
          yield* authorize({
            reader: input.reader,
            scope: input.scope,
            group: input.group,
            subject: input.scope.kind,
            disclosure: "private",
          })
          return yield* readTreeFrontier({
            database,
            scope: input.scope,
            group: input.group,
            versions: registry.kinds
              .filter((kind) => kind.group === input.group)
              .flatMap((kind) => kind.recordSchemaVersions),
            citing: input.citing,
            family: input.family,
            rootId: input.rootId,
            local: input.local,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new JournalReadFailure({ message: cause.message, cause }),
            ),
          )
        }),
      listing: (input) =>
        Effect.gen(function* () {
          yield* authorize({
            reader: input.reader,
            scope: input.scope,
            group: input.group,
            subject: input.scope.kind,
            disclosure: "private",
          })
          if (
            input.recordSchemaVersions.length === 0 ||
            input.subjects.length === 0 ||
            input.limit <= 0
          )
            return []
          const rows = yield* database.db
            .select(storedEntryColumns)
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.scopeKind, input.scope.kind),
                eq(
                  outerRecords.scopeIdentityId,
                  journalScopeIdentityId(input.scope),
                ),
                eq(outerRecords.recordFamily, input.group),
                inArray(outerRecords.recordSchemaVersion, [
                  ...input.recordSchemaVersions,
                ]),
                inArray(outerRecords.recordRef, [...input.subjects]),
                ...(input.destinationTaskIds === undefined
                  ? []
                  : [
                      inArray(
                        recordJsonValue(
                          outerRecords.recordJson,
                          recordEntryValuePath("$.destination.taskId"),
                        ),
                        [...input.destinationTaskIds],
                      ),
                    ]),
                ...(input.since === null
                  ? []
                  : [sql`${outerRecords.writtenAt} >= ${input.since}`]),
                ...(input.until === null
                  ? []
                  : [sql`${outerRecords.writtenAt} <= ${input.until}`]),
                ...(input.before === null
                  ? []
                  : [
                      or(
                        sql`${outerRecords.position} < (${positionOf(database, input.before.entryId)})`,
                        and(
                          sql`not exists (${positionOf(database, input.before.entryId)})`,
                          sql`${outerRecords.writtenAt} < ${input.before.authoredAt}`,
                        ),
                      ),
                    ]),
                recordTakesEffect,
              ),
            )
            .orderBy(desc(outerRecords.position))
            .limit(input.limit)
            .all()
            .pipe(
              Effect.mapError(readFailure("Journal entries are unreadable.")),
            )
          const items: Array<JournalListingItem> = []
          for (const row of rows) {
            const kind = registry.find(
              row.recordFamily,
              row.recordSchemaVersion,
            )
            if (kind === undefined) continue
            const entry = yield* readOrSkip(storedEntry(row))
            if (entry === undefined) continue
            const entitled = yield* authorize({
              reader: input.reader,
              scope: entry.scope,
              group: entry.group,
              subject: entry.subject,
              disclosure: entry.disclosure,
            }).pipe(
              Effect.as(true),
              Effect.catchTag("JournalReadRefused", () =>
                Effect.succeed(false),
              ),
            )
            if (!entitled) {
              items.push({
                status: "withheld",
                entryId: entry.entryId,
                kind: entry.kind,
                subject: entry.subject,
                authoredAt: entry.authoredAt,
              })
              continue
            }
            const item = yield* readOrSkip(
              readEntitled({ kind, entry, row, held: undefined }),
            )
            if (item !== undefined) items.push(item)
          }
          return items
        }),
      entry: (input) =>
        Effect.gen(function* () {
          const row = yield* database.db
            .select(storedEntryColumns)
            .from(outerRecords)
            .where(
              and(eq(outerRecords.recordId, input.entryId), recordTakesEffect),
            )
            .get()
            .pipe(
              Effect.mapError(readFailure("The Journal entry is unreadable.")),
            )
          const kind =
            row === undefined
              ? undefined
              : registry.find(row.recordFamily, row.recordSchemaVersion)
          if (row === undefined || kind === undefined) return null
          const entry = yield* storedEntry(row)
          yield* authorize({
            reader: input.reader,
            scope: entry.scope,
            group: entry.group,
            subject: entry.subject,
            disclosure: entry.disclosure,
          })
          return yield* readEntitled({ kind, entry, row, held: undefined })
        }),
      requireInterpreted: (input) =>
        Effect.gen(function* () {
          const held = yield* database.db
            .select({
              heldRecordId: outerJournalHolds.heldRecordId,
              recordSchemaVersion: outerJournalHolds.recordSchemaVersion,
            })
            .from(outerJournalHolds)
            .innerJoin(
              outerRecords,
              eq(outerRecords.recordId, outerJournalHolds.heldRecordId),
            )
            .where(
              and(
                eq(outerRecords.scopeKind, input.scope.kind),
                eq(
                  outerRecords.scopeIdentityId,
                  journalScopeIdentityId(input.scope),
                ),
                eq(outerRecords.recordFamily, input.group),
                eq(outerRecords.recordRef, input.subject),
              ),
            )
            .limit(1)
            .get()
            .pipe(Effect.mapError(readFailure("Journal holds are unreadable.")))
          if (held !== undefined)
            return yield* Effect.fail(
              new JournalInterpretationHeld({
                subject: input.subject,
                heldEntryId: held.heldRecordId,
                recordSchemaVersion: held.recordSchemaVersion,
                message: `Decisions about ${input.subject} wait until this computer can read ${held.recordSchemaVersion}.`,
              }),
            )
          return yield* Effect.void
        }),
    })
  }),
)
