import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { legacyTaskHistoryMissing, taskHead } from "#outer/lead/lead-task-head"
import { getTableName, sql } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerLeadBackfill,
  outerLeadFeed,
  outerLeadTaskHeads,
  leadSettledRow,
} from "#outer/lead/lead-schema"
import { outerJournalHolds, outerRecords } from "#outer/lead/records-schema"

import { tableReadFamily } from "#outer/database/table-read-cache"
import { withSqliteReadSnapshot } from "#outer/database/sqlite-transaction"

type Database = Pick<SqliteGatewayDatabaseService, "db">

type Progress = {
  task: string
  head: number
  takenThrough: number
  processed: number
}

// A normal watch contains every Task record. A sparse snapshot or backfill entry
// carries its previous Task revision, so a scattered suffix cannot pass for a prefix.
export const taskProgressFor = (
  database: Database,
  owner: string,
  tasks: ReadonlyArray<string>,
) => {
  if (tasks.length === 0) return Effect.succeed<Progress[]>([])
  const values = sql.join(
    tasks.map((task) => sql`(${task})`),
    sql`,`,
  )
  return database.db
    .all<Progress>(sql`
    with wanted(task) as (values ${values}),
    coverage as (
      select w.task, coalesce(m.head,0) as snapshotHead, m.chain as snapshotChain, coalesce(m.records,0) as expected,
        coalesce(m.cut_revision,0) as cut
      from wanted w left join ${outerLeadTaskHeads} m on m.owner=${owner} and m.task=w.task
    ),
    receipts as (
      select c.*, f.revision, f.chain, f.previous_task_revision as predecessor,
        lag(f.revision,1,0) over(partition by c.task order by f.revision) as prior,
        case when r.revision=f.revision and h.held_record_id is null then 1 else 0 end as applied
      from coverage c join ${outerLeadFeed} f on f.owner=${owner} and f.task=c.task
      left join ${outerRecords} r on r.record_id=f.item_id
      left join ${outerJournalHolds} h on h.held_record_id=f.item_id
    ),
    progress as (
      select task, count(case when revision<=cut then 1 end) as present,
        min(case when applied=0 or (revision<=cut and predecessor is null)
          or (predecessor is not null and predecessor<>prior) then prior end) as beforeGap,
        max(case when revision=snapshotHead and chain=snapshotChain then 1 else 0 end) as hasSnapshotHead,
        max(case when revision<snapshotHead then revision else 0 end) as beforeSnapshotHead,
        max(revision) as newest, sum(applied) as processed
      from receipts group by task
    )
    select c.task, max(c.snapshotHead, coalesce(p.newest,0)) as head,
      coalesce(p.processed,0) as processed,
      min(coalesce(p.beforeGap,p.newest,0),
          case when p.present=c.expected and (c.cut=0 or p.hasSnapshotHead=1) then p.newest else coalesce(p.beforeSnapshotHead,0) end) as takenThrough
    from coverage c left join progress p on p.task=c.task`)
    .pipe(Effect.map((rows) => rows))
}

// Called when a claim's on-demand catch-up timed out. Read only the named
// Task, and report metadata without logging its signed records or their text.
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
      from ${outerLeadFeed} f left join ${outerRecords} r on r.record_id=f.item_id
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
    // Seek to the next distinct Task in the (owner, task, revision) index.
    // A single open Task may have many thousands of historical entries.
    const open = yield* database.db.all<{ task: string }>(sql`
      with recursive recorded(task) as (
        select min(task) from ${outerLeadFeed} where owner=${owner} and task is not null
        union all
        select (select min(f.task) from ${outerLeadFeed} f where f.owner=${owner} and f.task>recorded.task)
        from recorded where task is not null
      )
      select task from (
        select task from recorded where task is not null
        union select task from ${outerLeadTaskHeads} where owner=${owner} and settled=0
      ) where task not in (select task from ${outerLeadTaskHeads} where owner=${owner} and settled=1)
        and task not in (select task from ${outerLeadFeed} where owner=${owner} and task is not null and ${leadSettledRow(outerLeadFeed)}
           and exists (select 1 from ${outerRecords} r where r.record_id=${outerLeadFeed.itemId} and r.revision=${outerLeadFeed.revision} and r.state='confirmed'
             and not exists (select 1 from ${outerJournalHolds} h where h.held_record_id=r.record_id)))
    `)
    const lag: Progress[] = []
    for (let at = 0; at < open.length; at += 256) {
      const progress = yield* taskProgressFor(
        database,
        owner,
        open.slice(at, at + 256).map((r) => r.task),
      )
      for (const row of progress) if (row.takenThrough < row.head) lag.push(row)
    }
    const whole =
      lag.length === 0 && !(yield* legacyTaskHistoryMissing(database, owner))
    return { lag, whole }
  })

// Both the Computers page and the scheduler read this between feed changes.
// The SQL uses raw CTEs, so name all of their table dependencies explicitly.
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
    withSqliteReadSnapshot(readOpenProgress(database, owner), database),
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
