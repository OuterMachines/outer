import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { legacyTaskHistoryMissing, taskHead } from "#outer/lead/lead-task-head"
import { getTableName, sql } from "drizzle-orm"
import { Effect } from "effect"
import {
  LEAD_FEED_SETTLED_ITEM_INDEX,
  outerLeadBackfill,
  outerLeadFeed,
  outerLeadTaskHeads,
  leadSettledRow,
} from "#outer/lead/lead-schema"
import {
  outerJournalHolds,
  outerRecords,
  RECORD_RECEIPT_INDEX,
} from "#outer/lead/records-schema"

import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  asReadOnlySqliteWork,
  withSqliteReadSnapshot,
} from "#outer/database/sqlite-transaction"

type Database = Pick<SqliteGatewayDatabaseService, "db">

type Progress = {
  task: string
  head: number
  takenThrough: number
  processed: number
}

const TASK_PROGRESS_YIELD_EVERY = 4

const taskProgressOne = (database: Database, owner: string, task: string) =>
  database.db
    .all<Progress>(sql`
    with coverage as materialized (
      select ${task} as task, coalesce(m.head,0) as snapshotHead, m.chain as snapshotChain, coalesce(m.records,0) as expected,
        coalesce(m.cut_revision,0) as cut
      from (select 1) left join ${outerLeadTaskHeads} m on m.owner=${owner} and m.task=${task}
    ),
    ordered as (
      select f.revision, f.chain, f.previous_task_revision as predecessor,
        lag(f.revision,1,0) over(order by f.revision) as prior,
        case when r.revision=f.revision and h.held_record_id is null then 1 else 0 end as applied
      from ${outerLeadFeed} f
      left join ${outerRecords} as r indexed by ${sql.identifier(RECORD_RECEIPT_INDEX)} on r.record_id=f.item_id
      left join ${outerJournalHolds} h on h.held_record_id=f.item_id
      where f.owner=${owner} and f.task=${task}
    ),
    progress as (
      select count(case when o.revision<=c.cut then 1 end) as present,
        min(case when o.applied=0 or (o.revision<=c.cut and o.predecessor is null)
          or (o.predecessor is not null and o.predecessor<>o.prior) then o.prior end) as beforeGap,
        max(case when o.revision=c.snapshotHead and o.chain=c.snapshotChain then 1 else 0 end) as hasSnapshotHead,
        max(case when o.revision<c.snapshotHead then o.revision else 0 end) as beforeSnapshotHead,
        max(o.revision) as newest, sum(o.applied) as processed
      from ordered o cross join coverage c
    )
    select c.task, max(c.snapshotHead, coalesce(p.newest,0)) as head,
      coalesce(p.processed,0) as processed,
      min(coalesce(p.beforeGap,p.newest,0),
          case when p.newest is not null and p.present=c.expected and (c.cut=0 or p.hasSnapshotHead=1) then p.newest else coalesce(p.beforeSnapshotHead,0) end) as takenThrough
    from coverage c cross join progress p`)
    .pipe(Effect.map((rows) => rows[0]))

export const taskProgressFor = (
  database: Database,
  owner: string,
  tasks: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const rows: Array<Progress> = []
    if (tasks.length === 0) return rows
    for (let index = 0; index < tasks.length; index += 1) {
      if (index > 0 && index % TASK_PROGRESS_YIELD_EVERY === 0)
        yield* Effect.yieldNow
      const task = tasks[index]
      if (task === undefined) continue
      const row = yield* taskProgressOne(database, owner, task)
      if (row !== undefined) rows.push(row)
    }
    return rows
  }).pipe(
    Effect.withSpan("lead.task_heads.progress", {
      attributes: { tasks: tasks.length },
    }),
  )

export const explainTaskGap = (
  database: Database,
  owner: string,
  task: string,
) =>
  database.db
    .all<Record<string, number | string | null>>(sql`
    with manifest as (
      select head, records, cut_revision as cut from ${outerLeadTaskHeads} where owner=${owner} and task=${task}
    ), receipts as (
      select f.revision, f.previous_task_revision as predecessor,
        lag(f.revision,1,0) over(order by f.revision) as prior,
        r.revision as receiptRevision, r.state, h.held_record_id is not null as held
      from ${outerLeadFeed} f left join ${outerRecords} as r indexed by ${sql.identifier(RECORD_RECEIPT_INDEX)} on r.record_id=f.item_id
      left join ${outerJournalHolds} h on h.held_record_id=f.item_id
      where f.owner=${owner} and f.task=${task}
    ), firstGap as (
      select * from receipts where receiptRevision is not revision or held
        or (revision<=coalesce((select cut from manifest),0) and predecessor is null)
        or (predecessor is not null and predecessor<>prior) order by revision limit 1
    ) select (select head from manifest) as snapshotHead, (select cut from manifest) as cut,
        (select records from manifest) as expected, (select count(*) from receipts where revision<=(select cut from manifest)) as present,
        (select count(*) from receipts where revision=receiptRevision and not held) as processed,
        firstGap.* from (select 1) left join firstGap on true`)
    .pipe(Effect.map((rows) => rows[0]))

export const previousTaskRevision = (
  database: Database,
  owner: string,
  task: string,
  revision: number,
) =>
  database.db
    .all<{ previous: number | null }>(sql`
    select coalesce(f.previous_task_revision,
      case when f.revision > coalesce(m.cut_revision, 0) then max(
        coalesce(m.head, 0),
        coalesce((select max(p.revision) from ${outerLeadFeed} p
          where p.owner=f.owner and p.task=f.task and p.revision<f.revision), 0)
      ) end) as previous
    from ${outerLeadFeed} f left join ${outerLeadTaskHeads} m on m.owner=f.owner and m.task=f.task
    where f.owner=${owner} and f.task=${task} and f.revision=${revision}`)
    .pipe(Effect.map((rows) => rows[0]?.previous ?? null))

export const taskTakenThrough = (
  database: Database,
  owner: string,
  task: string,
) =>
  Effect.gen(function* () {
    if ((yield* taskHead(database, owner, task)) === null) return null
    return (
      (yield* taskProgressFor(database, owner, [task]))[0]?.takenThrough ?? 0
    )
  })

const readOpenProgress = (database: Database, owner: string) =>
  Effect.gen(function* () {
    const open = yield* database.db.all<{ task: string }>(sql`
      with recursive recorded(task) as (
        select min(task) from ${outerLeadFeed} where owner=${owner} and task is not null
        union all
        select (select min(f.task) from ${outerLeadFeed} f where f.owner=${owner} and f.task>recorded.task)
        from recorded where task is not null
      ),
      candidates(task) as materialized (
        select task from recorded where task is not null
        union select task from ${outerLeadTaskHeads} where owner=${owner} and settled=0
      )
      select c.task from candidates c
      where not exists (
        select 1 from ${outerLeadTaskHeads} m where m.owner=${owner} and m.settled=1 and m.task=c.task
      )
      and not exists (
        select 1 from ${outerLeadFeed} as f indexed by ${sql.identifier(LEAD_FEED_SETTLED_ITEM_INDEX)}
        where f.owner=${owner} and f.task=c.task and ${leadSettledRow(outerLeadFeed)}
          and exists (
            select 1 from ${outerRecords} as r indexed by ${sql.identifier(RECORD_RECEIPT_INDEX)}
            where r.record_id=f.item_id and r.revision=f.revision and r.state='confirmed'
              and not exists (select 1 from ${outerJournalHolds} h where h.held_record_id=r.record_id)
          )
      )
    `)
    if (open.length > 0) yield* Effect.yieldNow
    const lag: Progress[] = []
    if (open.length > 0) {
      const progress = yield* taskProgressFor(
        database,
        owner,
        open.map((r) => r.task),
      )
      for (const row of progress) if (row.takenThrough < row.head) lag.push(row)
    }
    const whole =
      lag.length === 0 && !(yield* legacyTaskHistoryMissing(database, owner))
    return { lag, whole }
  }).pipe(Effect.withSpan("lead.task_heads.open_progress"))

const lagTables = new Set([
  getTableName(outerLeadFeed),
  getTableName(outerLeadBackfill),
  getTableName(outerLeadTaskHeads),
  getTableName(outerRecords),
  getTableName(outerJournalHolds),
])
const cachedProgress = tableReadFamily<{ lag: Progress[]; whole: boolean }>(
  64,
  () => lagTables,
)

const openProgress = (database: SqliteGatewayDatabaseService, owner: string) =>
  cachedProgress(database).read(
    owner,
    "",
    asReadOnlySqliteWork(
      withSqliteReadSnapshot(readOpenProgress(database, owner), database),
    ),
  )

export const openTaskLag = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) => openProgress(database, owner).pipe(Effect.map((progress) => progress.lag))

export const openTasksWhole = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  openProgress(database, owner).pipe(Effect.map((progress) => progress.whole))
