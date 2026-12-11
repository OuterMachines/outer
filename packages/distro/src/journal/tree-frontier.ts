import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type {
  FleetFactRecordFamily,
  FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { sql, type SQL } from "drizzle-orm"
import { Data, Effect, Option, Schema } from "effect"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import {
  journalScopeIdentityId,
  type JournalSeatedFamily,
} from "#outer/journal/entry"
import {
  journalScopeUnsettled,
  journalSnapshotBehind,
} from "#outer/journal/journal-read-cache"
import { outerRecords } from "#outer/lead/records-schema"
import { makeWeighedCache, type WeighedCache } from "#outer/util/weighed-cache"

export class TreeFrontierUnreadable extends Data.TaggedError(
  "TreeFrontierUnreadable",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type TreeFrontierRead = {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly group: FleetFactRecordFamily
  readonly versions: ReadonlyArray<string>
  readonly citing: ReadonlyArray<string>
  readonly family: JournalSeatedFamily
  readonly rootId: string
  readonly local: ReadonlyArray<string>
}

type StreamHead = {
  readonly recordId: string
  readonly position: number
  readonly cited: boolean
}

type KeptTreeFrontier = {
  readonly through: number
  readonly named: ReadonlySet<string>
  readonly members: ReadonlySet<string>
  readonly heads: ReadonlyMap<string, StreamHead>
}

const TREE_FRONTIERS_KEPT = 256
const TREE_FRONTIER_BYTES = 32 * 1024 * 1024
const TREE_FRONTIER_HEAD_BYTES = 192
const TREE_FRONTIER_GAP = 1_000_000

const keptFrontiers = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  WeighedCache<string, KeptTreeFrontier>
>()

const pendingFrontiers = new WeakMap<
  SqliteTransactionState,
  Map<string, KeptTreeFrontier>
>()

function keptFrontiersOf(database: SqliteGatewayDatabaseService) {
  const held =
    keptFrontiers.get(database.db) ??
    makeWeighedCache<string, KeptTreeFrontier>({
      entries: TREE_FRONTIERS_KEPT,
      bytes: TREE_FRONTIER_BYTES,
      weigh: (kept) =>
        (kept.heads.size + kept.members.size) * TREE_FRONTIER_HEAD_BYTES,
    })
  keptFrontiers.set(database.db, held)
  return held
}

export const forgetKeptTreeFrontiers = (
  database: SqliteGatewayDatabaseService,
) =>
  Effect.sync(() => {
    keptFrontiers.delete(database.db)
  })

function pendingFrontiersOf(state: SqliteTransactionState) {
  const held = pendingFrontiers.get(state) ?? new Map()
  pendingFrontiers.set(state, held)
  return held
}

const decodeTop = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ top: Schema.NullOr(Schema.Number) })),
)

const decodeSubjects = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ subject: Schema.String })),
)

const decodeHeads = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      subject: Schema.String,
      recordId: Schema.String,
      position: Schema.Number,
    }),
  ),
)

const decodeCitations = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      recordId: Schema.String,
      position: Schema.Number,
      parent: Schema.String,
    }),
  ),
)

const decodeAppended = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      recordId: Schema.String,
      position: Schema.Number,
      subject: Schema.String,
      version: Schema.String,
      rootId: Schema.NullOr(Schema.String),
      stream: Schema.NullOr(Schema.String),
    }),
  ),
)

const decodeFound = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ found: Schema.Number })),
)

function unreadable(message: string) {
  return (cause: unknown) => new TreeFrontierUnreadable({ message, cause })
}

function inList(values: ReadonlyArray<string>) {
  return sql`(select value from json_each(${JSON.stringify(values)}))`
}

function recordsOf(input: TreeFrontierRead, alias: SQL) {
  return sql`${alias}.scope_kind = ${input.scope.kind} and ${alias}.scope_identity_id = ${journalScopeIdentityId(input.scope)} and ${alias}.record_family = ${input.group} and ${alias}.state <> 'set_aside'`
}

function citingVersions(input: TreeFrontierRead) {
  return input.versions.filter((version) => input.citing.includes(version))
}

const readTop = (database: SqliteGatewayDatabaseService) =>
  database.db.all(sql`select max(rowid) as top from ${outerRecords}`).pipe(
    Effect.flatMap(decodeTop),
    Effect.map((rows) => rows[0]?.top ?? 0),
    Effect.mapError(unreadable("The Journal's newest position is unreadable.")),
  )

const readNamed = (input: TreeFrontierRead, top: number) => {
  if (input.citing.length === 0)
    return Effect.succeed<ReadonlyArray<string>>([])
  const records = sql.identifier("named_records")
  const next = (after: SQL | undefined) =>
    sql`(select ${records}.record_ref from ${outerRecords} as ${records} indexed by outer_records_task_idx where ${recordsOf(input, sql`${records}`)} and ${records}.record_schema_version in ${inList(input.citing)} and ${records}.stream = ${input.family} and ${records}.root_id = ${input.rootId} and ${records}.rowid <= ${top}${after === undefined ? sql`` : sql` and ${records}.record_ref > ${after}`} order by ${records}.record_ref limit 1)`
  return input.database.db
    .all(
      sql`with recursive named(subject) as (select ${next(undefined)} union all select ${next(sql`named.subject`)} from named where named.subject is not null) select subject from named where subject is not null`,
    )
    .pipe(
      Effect.flatMap(decodeSubjects),
      Effect.map((rows) => rows.map((row) => row.subject)),
      Effect.mapError(
        unreadable("The root Task's conversation Tasks are unreadable."),
      ),
    )
}

const readHeads = (
  input: TreeFrontierRead,
  subjects: ReadonlyArray<string>,
  top: number,
) => {
  if (subjects.length === 0 || input.versions.length === 0)
    return Effect.succeed([])
  const stream = sql.identifier("stream_records")
  return input.database.db
    .all(
      sql`select requested.value as subject, ${outerRecords.recordId} as recordId, ${outerRecords}.rowid as position from json_each(${JSON.stringify(subjects)}) as requested cross join ${outerRecords} where ${outerRecords}.rowid = (select ${stream}.rowid from ${outerRecords} as ${stream} indexed by outer_records_family_subject_idx where ${recordsOf(input, sql`${stream}`)} and ${stream}.record_schema_version in ${inList(input.versions)} and ${stream}.record_ref = requested.value and ${stream}.rowid <= ${top} order by ${stream}.rowid desc limit 1)`,
    )
    .pipe(
      Effect.flatMap(decodeHeads),
      Effect.mapError(unreadable("The conversation heads are unreadable.")),
    )
}

const citationsWhere = (
  input: TreeFrontierRead,
  source: SQL,
  citing: SQL,
  parents: SQL,
) => {
  const versions = citingVersions(input)
  if (versions.length === 0) return Effect.succeed([])
  return input.database.db
    .all(
      sql`select citing_records.record_id as recordId, citing_records.rowid as position, cite.value as parent from ${source} cross join json_each(citing_records.record_json, '$.body.cites') as cite where ${recordsOf(input, sql`citing_records`)} and citing_records.record_schema_version in ${inList(versions)} and ${citing} and ${parents}`,
    )
    .pipe(
      Effect.flatMap(decodeCitations),
      Effect.mapError(unreadable("The conversation's causes are unreadable.")),
    )
}

const build = (input: TreeFrontierRead) =>
  Effect.gen(function* () {
    const top = yield* readTop(input.database)
    const named = new Set(yield* readNamed(input, top))
    const members = new Set([...input.local, ...named])
    const found = yield* readHeads(input, [...members], top)
    const positions = new Map(
      found.map((head) => [head.recordId, head.position]),
    )
    const cited = new Set(
      found.length === 0
        ? []
        : (yield* citationsWhere(
            input,
            sql`${outerRecords} as citing_records indexed by outer_records_record_idx`,
            sql`citing_records.record_ref in ${inList([...members])} and citing_records.rowid <= ${top}`,
            sql`cite.value in ${inList([...positions.keys()])}`,
          )).flatMap((citation) => {
            const position = positions.get(citation.parent)
            return position !== undefined && citation.position > position
              ? [citation.parent]
              : []
          }),
    )
    return {
      through: top,
      named,
      members,
      heads: new Map(
        found.map((head) => [
          head.subject,
          {
            recordId: head.recordId,
            position: head.position,
            cited: cited.has(head.recordId),
          },
        ]),
      ),
    } satisfies KeptTreeFrontier
  })

const appendedSince = (input: TreeFrontierRead, through: number, top: number) =>
  input.database.db
    .all(
      sql`select record_id as recordId, rowid as position, record_ref as subject, record_schema_version as version, root_id as rootId, stream from ${outerRecords} indexed by outer_records_scope_family_version_idx where ${recordsOf(input, sql`${outerRecords}`)} and record_schema_version in ${inList(input.versions)} and rowid > ${through} and rowid <= ${top} order by rowid`,
    )
    .pipe(
      Effect.flatMap(decodeAppended),
      Effect.mapError(
        unreadable("The conversation's new entries are unreadable."),
      ),
    )

const heldBefore = (
  input: TreeFrontierRead,
  subjects: ReadonlyArray<string>,
  through: number,
) =>
  subjects.length === 0
    ? Effect.succeed(false)
    : input.database.db
        .all(
          sql`select 1 as found from ${outerRecords} indexed by outer_records_family_subject_idx where ${recordsOf(input, sql`${outerRecords}`)} and record_schema_version in ${inList(input.versions)} and record_ref in ${inList(subjects)} and rowid <= ${through} limit 1`,
        )
        .pipe(
          Effect.flatMap(decodeFound),
          Effect.map((rows) => rows.length > 0),
          Effect.mapError(
            unreadable("The conversation's earlier entries are unreadable."),
          ),
        )

const extend = (input: TreeFrontierRead, kept: KeptTreeFrontier) =>
  Effect.gen(function* () {
    const top = yield* readTop(input.database)
    if (top < kept.through || top - kept.through > TREE_FRONTIER_GAP)
      return yield* build(input)
    const appended =
      top === kept.through ? [] : yield* appendedSince(input, kept.through, top)
    const named = new Set(kept.named)
    for (const record of appended)
      if (
        input.citing.includes(record.version) &&
        record.rootId === input.rootId &&
        record.stream === input.family
      )
        named.add(record.subject)
    const members = new Set([...input.local, ...named])
    for (const member of kept.members)
      if (!members.has(member)) return yield* build(input)
    const added = [...members].filter((member) => !kept.members.has(member))
    if (yield* heldBefore(input, added, kept.through))
      return yield* build(input)
    const relevant = appended.filter((record) => members.has(record.subject))
    if (
      relevant.length === 0 &&
      added.length === 0 &&
      named.size === kept.named.size
    )
      return { ...kept, through: top }
    const versions = citingVersions(input)
    const citingPositions = relevant.flatMap((record) =>
      versions.includes(record.version) ? [record.position] : [],
    )
    const causes = new Map<string, Array<string>>()
    if (citingPositions.length > 0)
      for (const citation of yield* citationsWhere(
        input,
        sql`${outerRecords} as citing_records not indexed`,
        sql`citing_records.rowid in (select value from json_each(${JSON.stringify(citingPositions)}))`,
        sql`1 = 1`,
      )) {
        const held = causes.get(citation.recordId)
        if (held === undefined) causes.set(citation.recordId, [citation.parent])
        else held.push(citation.parent)
      }
    const heads = new Map(kept.heads)
    const subjectOfHead = new Map(
      [...heads].map(([subject, head]) => [head.recordId, subject]),
    )
    for (const record of relevant) {
      const previous = heads.get(record.subject)
      if (previous !== undefined) subjectOfHead.delete(previous.recordId)
      heads.set(record.subject, {
        recordId: record.recordId,
        position: record.position,
        cited: false,
      })
      subjectOfHead.set(record.recordId, record.subject)
      for (const parent of causes.get(record.recordId) ?? []) {
        const subject = subjectOfHead.get(parent)
        const head = subject === undefined ? undefined : heads.get(subject)
        if (
          subject !== undefined &&
          head !== undefined &&
          head.position < record.position
        )
          heads.set(subject, { ...head, cited: true })
      }
    }
    return { through: top, named, members, heads } satisfies KeptTreeFrontier
  })

function frontierOf(kept: KeptTreeFrontier) {
  return [...kept.heads.values()]
    .filter((head) => !head.cited)
    .toSorted(
      (left, right) =>
        right.position - left.position ||
        compareCanonicalText(left.recordId, right.recordId),
    )
    .map((head) => head.recordId)
}

export function readTreeFrontier(input: TreeFrontierRead) {
  return Effect.gen(function* () {
    const scopeIdentityId = journalScopeIdentityId(input.scope)
    const key = JSON.stringify([
      input.scope.kind,
      scopeIdentityId,
      input.group,
      input.family,
      input.rootId,
    ])
    const transaction = yield* SqliteTransactionContext
    const active =
      Option.isSome(transaction) &&
      transaction.value.database === input.database.db
        ? transaction.value
        : undefined
    if (yield* journalSnapshotBehind(input.database))
      return frontierOf(yield* build(input))
    const writing = active !== undefined && active.readOnly !== true
    const shared = keptFrontiersOf(input.database)
    const pending = writing ? pendingFrontiersOf(active) : undefined
    const held = pending?.get(key) ?? shared.get(key)
    const kept =
      held === undefined ? yield* build(input) : yield* extend(input, held)
    const unsettled = journalScopeUnsettled(
      input.database,
      input.scope.kind,
      scopeIdentityId,
    )
    if (!unsettled) {
      pending?.delete(key)
      shared.set(key, kept)
    } else if (pending !== undefined) {
      pending.set(key, kept)
      yield* afterSqliteTransactionCommit(
        Effect.sync(() => {
          const now = shared.get(key)
          if (now === undefined || now.through <= kept.through)
            shared.set(key, kept)
        }),
        input.database,
        `journal:tree-frontier:${key}`,
      )
    }
    return frontierOf(kept)
  })
}
