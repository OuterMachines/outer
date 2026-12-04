import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type {
  FleetFactRecordFamily,
  FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { sql, type SQL, type SQLWrapper } from "drizzle-orm"
import { Data, Effect, Option, Schema } from "effect"
import {
  outerFleetFactCausalEdges,
  outerFleetFacts,
} from "#outer/database/fleet-fact-schema"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import {
  journalScopeIdentityId,
  journalSeatedStreamId,
  type JournalSeatedFamily,
} from "#outer/journal/entry"
import {
  journalScopeUnsettled,
  journalSnapshotBehind,
} from "#outer/journal/journal-read-cache"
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
  readonly factId: string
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
const TREE_FRONTIER_GAP = 65_536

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
      factId: Schema.String,
      position: Schema.Number,
    }),
  ),
)

const decodeCitations = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      factId: Schema.String,
      position: Schema.Number,
      parent: Schema.String,
    }),
  ),
)

const decodeAppended = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      factId: Schema.String,
      position: Schema.Number,
      subject: Schema.String,
      version: Schema.String,
      rootId: Schema.NullOr(Schema.String),
      streamId: Schema.String,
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

function unindexed(column: SQLWrapper) {
  return sql`+${column}`
}

function factsOf(input: TreeFrontierRead, alias: SQL) {
  return sql`${alias}.scope_kind = ${input.scope.kind} and ${alias}.scope_identity_id = ${journalScopeIdentityId(input.scope)} and ${alias}.record_family = ${input.group}`
}

function citingVersions(input: TreeFrontierRead) {
  return input.versions.filter((version) => input.citing.includes(version))
}

const readTop = (database: SqliteGatewayDatabaseService) =>
  database.db.all(sql`select max(rowid) as top from ${outerFleetFacts}`).pipe(
    Effect.flatMap(decodeTop),
    Effect.map((rows) => rows[0]?.top ?? 0),
    Effect.mapError(unreadable("The Journal's newest position is unreadable.")),
  )

const readNamed = (input: TreeFrontierRead, top: number) => {
  if (input.citing.length === 0)
    return Effect.succeed<ReadonlyArray<string>>([])
  const facts = sql.identifier("named_facts")
  const next = (after: SQL | undefined) =>
    sql`(select ${facts}.record_ref from ${outerFleetFacts} as ${facts} indexed by outer_fleet_facts_task_idx where ${factsOf(input, sql`${facts}`)} and ${facts}.record_schema_version in ${inList(input.citing)} and ${facts}.stream_id = ${journalSeatedStreamId(input.family, "")} || ${facts}.record_ref and ${facts}.root_id = ${input.rootId} and ${facts}.rowid <= ${top}${after === undefined ? sql`` : sql` and ${facts}.record_ref > ${after}`} order by ${facts}.record_ref limit 1)`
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
  const stream = sql.identifier("stream_facts")
  return input.database.db
    .all(
      sql`select requested.value as subject, ${outerFleetFacts.factId} as factId, ${outerFleetFacts}.rowid as position from json_each(${JSON.stringify(subjects)}) as requested cross join ${outerFleetFacts} where ${outerFleetFacts}.rowid = (select ${stream}.rowid from ${outerFleetFacts} as ${stream} indexed by outer_fleet_facts_family_subject_idx where ${factsOf(input, sql`${stream}`)} and ${stream}.record_schema_version in ${inList(input.versions)} and ${stream}.record_ref = requested.value and ${stream}.rowid <= ${top} order by ${stream}.rowid desc limit 1)`,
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
      sql`select citing_facts.fact_id as factId, citing_facts.rowid as position, ${outerFleetFactCausalEdges.parentFactId} as parent from ${source} join ${outerFleetFactCausalEdges} on ${outerFleetFactCausalEdges.factId} = citing_facts.fact_id where ${factsOf(input, sql`citing_facts`)} and citing_facts.record_schema_version in ${inList(versions)} and ${citing} and ${parents} and exists (select 1 from json_each(citing_facts.envelope_json, '$.payload.causalParents') as cause where (case cause.type when 'object' then json_extract(cause.value, '$.factId') else cause.value end) = ${outerFleetFactCausalEdges.parentFactId})`,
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
    const positions = new Map(found.map((head) => [head.factId, head.position]))
    const cited = new Set(
      found.length === 0
        ? []
        : (yield* citationsWhere(
            input,
            sql`${outerFleetFacts} as citing_facts indexed by outer_fleet_facts_record_idx`,
            sql`citing_facts.record_ref in ${inList([...members])} and citing_facts.rowid <= ${top}`,
            sql`${unindexed(outerFleetFactCausalEdges.parentFactId)} in ${inList([...positions.keys()])}`,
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
            factId: head.factId,
            position: head.position,
            cited: cited.has(head.factId),
          },
        ]),
      ),
    } satisfies KeptTreeFrontier
  })

const appendedSince = (input: TreeFrontierRead, through: number, top: number) =>
  input.database.db
    .all(
      sql`select fact_id as factId, rowid as position, record_ref as subject, record_schema_version as version, root_id as rootId, stream_id as streamId from ${outerFleetFacts} not indexed where rowid > ${through} and rowid <= ${top} and ${factsOf(input, sql`${outerFleetFacts}`)} and record_schema_version in ${inList(input.versions)} order by rowid`,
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
          sql`select 1 as found from ${outerFleetFacts} indexed by outer_fleet_facts_family_subject_idx where ${factsOf(input, sql`${outerFleetFacts}`)} and record_schema_version in ${inList(input.versions)} and record_ref in ${inList(subjects)} and rowid <= ${through} limit 1`,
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
    const seatedPrefix = journalSeatedStreamId(input.family, "")
    const named = new Set(kept.named)
    for (const fact of appended)
      if (
        input.citing.includes(fact.version) &&
        fact.rootId === input.rootId &&
        fact.streamId === `${seatedPrefix}${fact.subject}`
      )
        named.add(fact.subject)
    const members = new Set([...input.local, ...named])
    for (const member of kept.members)
      if (!members.has(member)) return yield* build(input)
    const added = [...members].filter((member) => !kept.members.has(member))
    if (yield* heldBefore(input, added, kept.through))
      return yield* build(input)
    const relevant = appended.filter((fact) => members.has(fact.subject))
    if (
      relevant.length === 0 &&
      added.length === 0 &&
      named.size === kept.named.size
    )
      return { ...kept, through: top }
    const versions = citingVersions(input)
    const citingPositions = relevant.flatMap((fact) =>
      versions.includes(fact.version) ? [fact.position] : [],
    )
    const causes = new Map<string, Array<string>>()
    if (citingPositions.length > 0)
      for (const citation of yield* citationsWhere(
        input,
        sql`${outerFleetFacts} as citing_facts not indexed`,
        sql`citing_facts.rowid in (select value from json_each(${JSON.stringify(citingPositions)}))`,
        sql`1 = 1`,
      )) {
        const held = causes.get(citation.factId)
        if (held === undefined) causes.set(citation.factId, [citation.parent])
        else held.push(citation.parent)
      }
    const heads = new Map(kept.heads)
    const subjectOfHead = new Map(
      [...heads].map(([subject, head]) => [head.factId, subject]),
    )
    for (const fact of relevant) {
      const previous = heads.get(fact.subject)
      if (previous !== undefined) subjectOfHead.delete(previous.factId)
      heads.set(fact.subject, {
        factId: fact.factId,
        position: fact.position,
        cited: false,
      })
      subjectOfHead.set(fact.factId, fact.subject)
      for (const parent of causes.get(fact.factId) ?? []) {
        const subject = subjectOfHead.get(parent)
        const head = subject === undefined ? undefined : heads.get(subject)
        if (
          subject !== undefined &&
          head !== undefined &&
          head.position < fact.position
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
        compareCanonicalText(left.factId, right.factId),
    )
    .map((head) => head.factId)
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
