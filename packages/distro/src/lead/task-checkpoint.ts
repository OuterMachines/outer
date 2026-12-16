import { createHash } from "node:crypto"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { leadDigest, leadTaskOfHolderKey } from "@outer/gate/contracts/lead"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  like,
  lte,
  max,
  ne,
  or,
  inArray,
  sql,
} from "drizzle-orm"
import { Effect, Schema } from "effect"
import {
  asReadOnlySqliteWork,
  withSqliteReadSnapshot,
} from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { parseJournalRecordSchemaVersion } from "#outer/journal/entry"
import { taskRowKinds } from "#outer/task/persistence/task-row-kinds"
import { TASK_TITLE_SET } from "#outer/roots/task-title-fold"
import { outerLeadBackfill, outerLeadFeed } from "#outer/lead/lead-schema"
import { outerJournalHolds, outerRecords } from "#outer/lead/records-schema"
import { taskCheckpointStates } from "#outer/lead/task-checkpoint-schema"
import {
  taskCheckpointRowColumns,
  taskRowProjectionDigests,
} from "#outer/lead/task-checkpoint-projection"

const digest = (s: string) => leadDigest(s)
const taskLeaf = Schema.Struct({
  task: Schema.String,
  journal: Schema.String,
  projection: Schema.String,
  holder: Schema.NullOr(Schema.String),
})
export const TaskCheckpointManifest = Schema.Array(
  Schema.Struct({
    space: Schema.String,
    digest: Schema.String,
    tasks: Schema.Array(taskLeaf),
  }),
)
type Manifest = typeof TaskCheckpointManifest.Type
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const missingState = digest("no Task row")
const projectedRecord = or(
  and(
    eq(outerRecords.recordFamily, "conversation"),
    or(
      ...[...taskRowKinds].map((kind) =>
        like(outerRecords.recordSchemaVersion, `${kind}.v%`),
      ),
    ),
  ),
  and(
    eq(outerRecords.recordFamily, "task_settings"),
    like(outerRecords.recordSchemaVersion, `${TASK_TITLE_SET}.v%`),
  ),
)

export const checkpointAt = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  revision: number,
  chain: string,
) =>
  asReadOnlySqliteWork(
    withSqliteReadSnapshot(
      Effect.gen(function* () {
        const { db } = database
        const at = yield* db
          .select({ chain: outerLeadFeed.chain })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, owner),
              eq(outerLeadFeed.revision, revision),
            ),
          )
          .get()
        if (at?.chain !== chain) return undefined
        const backfill = yield* db
          .select({ state: outerLeadBackfill.state })
          .from(outerLeadBackfill)
          .where(eq(outerLeadBackfill.owner, owner))
          .get()
        if (backfill?.state === "running") return undefined
        const tasks = new Map<
          string,
          {
            space: string
            journal: ReturnType<typeof createHash>
            projection: string | null
            sharedProjection: string | null
            restricted: boolean
          }
        >()
        let after = 0
        for (;;) {
          const rows = yield* db
            .select({
              revision: outerLeadFeed.revision,
              task: outerLeadFeed.task,
              space: outerLeadFeed.space,
              id: outerRecords.recordId,
              valueRef: outerRecords.valueRef,
              family: outerRecords.recordFamily,
              version: outerRecords.recordSchemaVersion,
              held: outerJournalHolds.heldRecordId,
              applied: outerRecords.revision,
              state: outerRecords.state,
              reason: outerRecords.setAsideReason,
              projection: taskCheckpointStates.after,
              sharedProjection: taskCheckpointStates.afterShared,
              restricted: sql<number>`json_type(${outerRecords.recordJson}, '$.body.value.disclosure.restrictedTo') = 'array'`,
            })
            .from(outerLeadFeed)
            .leftJoin(
              outerRecords,
              eq(outerRecords.recordId, outerLeadFeed.itemId),
            )
            .leftJoin(
              outerJournalHolds,
              eq(outerJournalHolds.heldRecordId, outerRecords.recordId),
            )
            .leftJoin(
              taskCheckpointStates,
              eq(taskCheckpointStates.recordId, outerRecords.recordId),
            )
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                gt(outerLeadFeed.revision, after),
                lte(outerLeadFeed.revision, revision),
                isNotNull(outerLeadFeed.task),
              ),
            )
            .orderBy(asc(outerLeadFeed.revision))
            .limit(512)
            .all()
          for (const row of rows) {
            if (
              row.applied !== row.revision ||
              row.held !== null ||
              row.state === null ||
              row.state === "pending"
            )
              return undefined
            if (row.task === null || row.space === null) continue
            const task = tasks.get(row.task) ?? {
              space: row.space,
              journal: createHash("sha256"),
              projection: null,
              sharedProjection: null,
              restricted: false,
            }
            tasks.set(row.task, task)
            task.journal.update(
              canonicalJson([
                row.revision,
                row.id,
                row.valueRef,
                row.state,
                row.reason,
              ]) + "\n",
            )
            if (row.state === "confirmed") {
              task.restricted ||= !!row.restricted
              if (
                row.projection !== null ||
                (row.family === "conversation" &&
                  row.version !== null &&
                  taskRowKinds.has(
                    parseJournalRecordSchemaVersion(row.version)?.kind ?? "",
                  )) ||
                (row.family === "task_settings" &&
                  row.version !== null &&
                  parseJournalRecordSchemaVersion(row.version)?.kind ===
                    TASK_TITLE_SET)
              ) {
                task.projection = row.projection
                task.sharedProjection = row.sharedProjection
              }
            }
          }
          const last = rows.at(-1)
          if (rows.length < 512 || last === undefined) break
          after = last.revision
        }
        const holderRows = yield* db
          .select({
            key: outerLeadFeed.objectKey,
            version: outerLeadFeed.itemId,
            revision: max(outerLeadFeed.revision),
          })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, owner),
              lte(outerLeadFeed.revision, revision),
              like(outerLeadFeed.objectKey, "task/%/holder"),
            ),
          )
          .groupBy(outerLeadFeed.objectKey)
          .all()
        const holders = new Map(
          holderRows.flatMap((row) => {
            const task =
              row.key === null ? undefined : leadTaskOfHolderKey(row.key)
            return task === undefined ? [] : [[task, row.version] as const]
          }),
        )
        const spaces = new Map<string, Array<typeof taskLeaf.Type>>()
        const ids = [...tasks.keys()]
        for (let offset = 0; offset < ids.length; offset += 128) {
          const page = ids.slice(offset, offset + 128)
          // Current rows are only a baseline for stores that predate per-record digests.
          // A Task already captured at the cut never consults its mutable row.
          const legacy = page.filter((id) => tasks.get(id)?.projection === null)
          const later =
            legacy.length === 0
              ? []
              : yield* db
                  .selectDistinct({ task: outerRecords.recordRef })
                  .from(outerRecords)
                  .where(
                    and(
                      eq(outerRecords.owner, owner),
                      inArray(outerRecords.recordRef, legacy),
                      ne(outerRecords.state, "set_aside"),
                      projectedRecord,
                      gt(outerRecords.position, revision),
                    ),
                  )
                  .all()
          const newer = new Set(later.map(({ task }) => task))
          const currentIds = legacy.filter((id) => !newer.has(id))
          const rows =
            currentIds.length === 0
              ? []
              : yield* db
                  .select(taskCheckpointRowColumns)
                  .from(taskRows)
                  .where(inArray(taskRows.taskId, currentIds))
                  .all()
          const byId = new Map(rows.map((row) => [row.taskId, row]))
          for (const id of page) {
            const task = tasks.get(id)
            if (task === undefined) continue
            let projection = task.restricted
              ? task.sharedProjection
              : task.projection
            if (projection === null && !newer.has(id)) {
              const row = byId.get(id)
              if (row !== undefined) {
                const digests = yield* taskRowProjectionDigests(row)
                projection = task.restricted ? digests.shared : digests.full
              }
            } else if (projection === null) {
              // Only the immediate successor can attest the preceding state. Skipping
              // an older, unversioned record would silently use a later projection.
              const next = yield* db
                .select({
                  captured: taskCheckpointStates.recordId,
                  before: taskCheckpointStates.before,
                  beforeShared: taskCheckpointStates.beforeShared,
                })
                .from(outerRecords)
                .leftJoin(
                  taskCheckpointStates,
                  eq(taskCheckpointStates.recordId, outerRecords.recordId),
                )
                .where(
                  and(
                    eq(outerRecords.owner, owner),
                    eq(outerRecords.recordRef, id),
                    ne(outerRecords.state, "set_aside"),
                    projectedRecord,
                    gt(outerRecords.position, revision),
                  ),
                )
                .orderBy(asc(outerRecords.position))
                .limit(1)
                .get()
              if (next?.captured == null) return undefined
              projection =
                (task.restricted ? next.beforeShared : next.before) ??
                missingState
            }
            const list = spaces.get(task.space) ?? []
            list.push({
              task: id,
              journal: task.journal.digest("hex"),
              projection: projection ?? missingState,
              holder: holders.get(id) ?? null,
            })
            spaces.set(task.space, list)
          }
        }
        return [...spaces]
          .sort(([a], [b]) => cmp(a, b))
          .map(([space, list]) => {
            list.sort((a, b) => cmp(a.task, b.task))
            return { space, digest: digest(canonicalJson(list)), tasks: list }
          })
      }),
      database,
    ),
  )

export const checkpointDifferences = (local: Manifest, peer: Manifest) => {
  const left = new Map(local.map((item) => [item.space, item]))
  const right = new Map(peer.map((item) => [item.space, item]))
  const differences: Array<{
    space: string
    task: string
    fields: readonly string[]
  }> = []
  for (const space of new Set([...left.keys(), ...right.keys()])) {
    const ours = left.get(space),
      theirs = right.get(space)
    if (ours?.digest === theirs?.digest) continue
    const localTasks = new Map(ours?.tasks.map((item) => [item.task, item]))
    const peerTasks = new Map(theirs?.tasks.map((item) => [item.task, item]))
    for (const task of new Set([...localTasks.keys(), ...peerTasks.keys()])) {
      const held = localTasks.get(task)
      const received = peerTasks.get(task)
      const fields =
        held === undefined || received === undefined
          ? ["presence"]
          : (["journal", "projection", "holder"] as const).filter(
              (field) => held[field] !== received[field],
            )
      if (fields.length > 0) differences.push({ space, task, fields })
    }
  }
  return differences.sort((a, b) => cmp(a.task, b.task))
}
