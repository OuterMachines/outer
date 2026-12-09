import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  LeadFeedEntrySchema,
  leadOwnerId,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  LEAD_ADMISSION_KIND,
  LEAD_SETTLED_KIND,
  LeadHolderClearSchema,
  LeadTaskAdmissionClearSchema,
  LeadTaskSettlementClearSchema,
} from "@outer/gate/contracts/lead-clear"
import {
  LEAD_MAX_WATCH_ENTRIES,
  type LeadTaskHead,
} from "@outer/gate/contracts/lead-verbs"
import { Effect, Option, Schema } from "effect"
import { and, asc, eq, inArray, lte, or, sql } from "drizzle-orm"
import type { LeadOpenTasksHere } from "#outer/lead/lead-ports"
import {
  outerLeadFeed,
  outerLeadObjects,
  outerLeadTaskHeads,
} from "#outer/lead/lead-schema"

const decodeEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadFeedEntrySchema),
)
const decodeAdmission = Schema.decodeUnknownOption(LeadTaskAdmissionClearSchema)
const decodeSettlement = Schema.decodeUnknownOption(
  LeadTaskSettlementClearSchema,
)
const decodeHolder = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadHolderClearSchema),
)
type StateRow = {
  task: string
  records: number
  head: number
  chain: string
  space: string | null
  rootId: string | null
  settled: number
  cut: number
  stateKnown: number
  outcome: LeadTaskHead["outcome"]
  holder: string | null
  holderJson: string | null
}
export const tipTaskHeads = (
  db: SqliteGatewayDatabaseService["db"],
  feed: LeadOwner,
  cut: number,
  after: string,
  local: Option.Option<LeadOpenTasksHere["Service"]>,
) =>
  Effect.gen(function* () {
    const owner = leadOwnerId(feed)
    // A promoted replica can carry a sparse prefix. Its saved count is exact at
    // the old cut; only count later records. Page both indexes before merging.
    const rows = yield* db.all<StateRow>(sql`
    with tasks as (
      select task from (
        select * from (select task from ${outerLeadTaskHeads} where owner=${owner} and cut_revision<=${cut} and task>${after} order by task limit ${LEAD_MAX_WATCH_ENTRIES})
        union select * from (select task from ${outerLeadFeed} where owner=${owner} and revision<=${cut} and task>${after} group by task order by task limit ${LEAD_MAX_WATCH_ENTRIES})
      ) order by task limit ${LEAD_MAX_WATCH_ENTRIES}
    ), counts as (
      select w.task,coalesce(m.records,0)+count(f.revision) as records,
        coalesce(max(f.revision),m.head) as head, coalesce(f.chain,m.chain) as chain,m.space as space,
        coalesce(m.cut_revision,0) as cut, m.root_id as rootId,coalesce(m.settled,0) as settled,coalesce(m.state_known,0) as stateKnown,m.outcome,m.holder
      from tasks w left join ${outerLeadTaskHeads} m on m.owner=${owner} and m.task=w.task and m.cut_revision<=${cut}
      left join ${outerLeadFeed} f on f.owner=${owner} and f.task=w.task and f.revision>coalesce(m.cut_revision,0) and f.revision<=${cut} group by w.task
    ) select c.*, obj.value_json as holderJson
    from counts c left join ${outerLeadObjects} obj on obj.owner=${owner}
      and obj.key='task/'||c.task||'/holder' and obj.revision>c.cut and obj.revision<=${cut}
    order by c.task`)
    if (rows.length === 0) return []
    const bounds = and(
      eq(outerLeadFeed.owner, owner),
      inArray(
        outerLeadFeed.task,
        rows.map((r) => r.task),
      ),
      lte(outerLeadFeed.revision, cut),
    )
    const recordKind = sql<string>`json_extract(${outerLeadFeed.entryJson}, '$.item.record.body.kind')`
    const events = yield* db
      .select({
        task: outerLeadFeed.task,
        id: outerLeadFeed.itemId,
        json: outerLeadFeed.entryJson,
        revision: outerLeadFeed.revision,
        kind: recordKind,
      })
      .from(outerLeadFeed)
      .where(
        and(
          bounds,
          eq(outerLeadFeed.kind, "record"),
          or(
            sql`${recordKind} glob 'conversation/task.admitted.*'`,
            sql`${recordKind} glob 'conversation/task.settled.*'`,
          ),
        ),
      )
      .orderBy(asc(outerLeadFeed.revision))
      .all()
    const dispositions = Option.isSome(local)
      ? yield* local.value.taskDispositions(
          feed,
          events.flatMap((event) => (event.id === null ? [] : [event.id])),
          cut,
        )
      : new Map<string, "confirmed" | "set_aside">()
    const byTask = new Map<string, typeof events>()
    for (const event of events) {
      if (
        event.task === null ||
        event.id === null ||
        dispositions.get(event.id) === "set_aside"
      )
        continue
      const list = byTask.get(event.task)
      if (list === undefined) byTask.set(event.task, [event])
      else list.push(event)
    }
    const heads: LeadTaskHead[] = []
    for (const row of rows) {
      let space = row.space
      let rootId = row.rootId
      let settled = Boolean(row.settled)
      let stateKnown = Boolean(row.stateKnown)
      let outcome = row.outcome
      let holder = row.holder
      for (const event of byTask.get(row.task) ?? []) {
        if (event.id === null || (row.stateKnown && event.revision <= row.cut))
          continue
        const admission = event.kind === LEAD_ADMISSION_KIND
        if (!admission && event.kind !== LEAD_SETTLED_KIND) {
          stateKnown = false
          settled = false
          outcome = null
          continue
        }
        if (settled || (admission && rootId !== null && stateKnown)) continue
        const confirmed = dispositions.get(event.id) === "confirmed"
        const { item } = yield* decodeEntry(event.json)
        if (item.kind !== "record") continue
        if (admission) {
          const entry = decodeAdmission(item.record.body.value)
          if (Option.isSome(entry)) {
            if (rootId === null) {
              // Only the admission chooses the Task's Space. Later records can
              // be set aside even though their envelopes still enter the feed.
              rootId = entry.value.value.rootId
              space = item.record.body.space
            }
            stateKnown ||= confirmed
          }
        } else {
          const entry = decodeSettlement(item.record.body.value)
          if (confirmed && Option.isSome(entry)) {
            settled = true
            stateKnown = true
            outcome = entry.value.value.outcome
          } else stateKnown = false
        }
      }
      if (row.holderJson !== null)
        holder = Option.getOrNull(
          Option.map(decodeHolder(row.holderJson), (value) => value.computer),
        )
      heads.push({
        task: row.task,
        head: row.head,
        records: row.records,
        chain: row.chain,
        space,
        rootId,
        settled,
        outcome,
        holder,
        stateKnown,
      })
    }
    return heads
  })
