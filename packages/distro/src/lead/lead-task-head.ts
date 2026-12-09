import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { LeadClaimBasis } from "@outer/gate/contracts/lead"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerLeadBackfill,
  outerLeadFeed,
  outerLeadTaskHeads,
} from "#outer/lead/lead-schema"

type Database = Pick<SqliteGatewayDatabaseService, "db">

// The v4 migration marks only cuts it could not certify. Keep them unproven
// until installation of a v5 manifest atomically replaces the marker.
const unprovenLegacyCut = (owner: string) => sql`exists (
  select 1 from ${outerLeadBackfill} where owner=${owner} and has_task_heads=0
)`

export const legacyTaskHistoryMissing = (database: Database, owner: string) =>
  database.db
    .all<{ missing: number }>(
      sql`select ${unprovenLegacyCut(owner)} as missing`,
    )
    .pipe(Effect.map((rows) => rows[0]?.missing !== 0))

export const taskHead = (database: Database, owner: string, task: string) =>
  database.db
    .all<{ head: number | null }>(sql`
    select case when ${unprovenLegacyCut(owner)}
      then null else max(
        coalesce((select head from ${outerLeadTaskHeads} where owner=${owner} and task=${task}),0),
        coalesce((select max(revision) from ${outerLeadFeed} where owner=${owner} and task=${task}),0)
      ) end as head`)
    .pipe(Effect.map((rows) => rows[0]?.head ?? null))

export const taskBasisAt = (
  database: Database,
  owner: string,
  task: string,
  revision: number,
) =>
  revision === 0
    ? Effect.succeed<LeadClaimBasis | null>({ revision: 0, chain: null })
    : database.db
        .all<{ chain: string }>(sql`
      select chain from ${outerLeadFeed} where owner=${owner} and task=${task} and revision=${revision}
      union all select chain from ${outerLeadTaskHeads} where owner=${owner} and task=${task} and head=${revision}
      limit 1`)
        .pipe(
          Effect.map((rows): LeadClaimBasis | null =>
            rows[0] === undefined ? null : { revision, chain: rows[0].chain },
          ),
        )

// A backfill page can be interrupted, or a peer can itself be sparse. Its
// "done" marker closes pagination; the manifest certifies coverage at the cut.
export const taskHistoryMissing = (
  database: Database,
  owner: string,
  cut: number,
  task?: string,
) =>
  database.db
    .all<{ task: string }>(sql`
    select h.task from ${outerLeadTaskHeads} h
    where h.owner=${owner} and h.cut_revision=${cut}
      ${task === undefined ? sql`` : sql`and h.task=${task}`}
      and (h.records<>(select count(*) from ${outerLeadFeed} f where f.owner=h.owner and f.task=h.task and f.revision<=h.cut_revision)
      or not exists (select 1 from ${outerLeadFeed} f where f.owner=h.owner and f.task=h.task and f.revision=h.head and f.chain=h.chain))
    limit 1`)
    .pipe(Effect.map((rows) => rows.length > 0))
