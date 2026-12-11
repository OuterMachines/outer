import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  LeadContentAddressSchema,
  LeadRevisionSchema,
} from "@outer/gate/contracts/lead"
import {
  and,
  eq,
  gte,
  inArray,
  isNull,
  like,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { forgetJournalSubjectReads } from "#outer/journal/journal-read-cache"
import { announceLeadLinked } from "#outer/lead/lead-intake-signals"
import { outerLeadFeed } from "#outer/lead/lead-schema"
import { outerJournalHolds, outerRecords } from "#outer/lead/records-schema"
import {
  taskCheckpointChecks as checks,
  taskCheckpointStates,
} from "#outer/lead/task-checkpoint-schema"

export const TASK_CHECKPOINT_FOLD_VERSION = 2

export const CheckpointObject = Schema.Struct({
  schema: Schema.Literal("task-checkpoint.v1"),
  revision: LeadRevisionSchema,
  chain: LeadContentAddressSchema,
  digest: LeadContentAddressSchema,
  foldVersion: Schema.optional(Schema.Int),
})
export const checkpointKey = (computer: string, revision: number) =>
  `computer/${computer}/checkpoint-${revision}`
type CheckpointCut = {
  readonly revision: number
  readonly chain: string
}
export const queueCheckpoint = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  cut: CheckpointCut,
  computer: string,
  digest: string | null,
) =>
  database.db
    .insert(checks)
    .values({
      owner,
      revision: cut.revision,
      chain: cut.chain,
      computer,
      digest,
      state: "waiting",
    })
    .onConflictDoNothing()
    .pipe(Effect.asVoid)

const requeueCheckpoint = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  cut: CheckpointCut,
  computer: string,
  digest: string,
) =>
  database.db
    .insert(checks)
    .values({
      owner,
      revision: cut.revision,
      chain: cut.chain,
      computer,
      digest,
      state: "waiting",
      tasksJson: null,
      lastChecked: 0,
    })
    .onConflictDoUpdate({
      target: [checks.owner, checks.revision, checks.chain, checks.computer],
      set: {
        digest,
        state: "waiting",
        tasksJson: null,
        lastChecked: 0,
      },
    })
    .pipe(Effect.asVoid)

export const resumeUnresolvedCheckpoints = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  database.db
    .update(checks)
    .set({ state: "healing", lastChecked: 0 })
    .where(and(eq(checks.owner, owner), eq(checks.state, "mismatch")))
    .pipe(Effect.asVoid)

export const releaseStaleJournalHolds = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  cutoffIso: string,
  taskIds?: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    if (taskIds !== undefined && taskIds.length === 0) return 0
    const released = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const rows = yield* database.db
          .select({
            recordId: outerJournalHolds.heldRecordId,
            taskId: outerRecords.recordRef,
          })
          .from(outerJournalHolds)
          .innerJoin(
            outerRecords,
            eq(outerRecords.recordId, outerJournalHolds.heldRecordId),
          )
          .innerJoin(
            outerLeadFeed,
            and(
              eq(outerLeadFeed.owner, outerRecords.owner),
              eq(outerLeadFeed.itemId, outerRecords.recordId),
              eq(outerLeadFeed.kind, "record"),
            ),
          )
          .where(
            and(
              eq(outerRecords.owner, owner),
              lte(outerJournalHolds.heldAt, cutoffIso),
              taskIds === undefined
                ? undefined
                : inArray(outerRecords.recordRef, [...taskIds]),
            ),
          )
          .limit(64)
          .all()
        if (rows.length === 0) return []
        const ids = rows.map((row) => row.recordId)
        yield* database.db
          .delete(outerJournalHolds)
          .where(inArray(outerJournalHolds.heldRecordId, ids))
          .run()
        yield* database.db
          .delete(taskCheckpointStates)
          .where(inArray(taskCheckpointStates.recordId, ids))
          .run()
        yield* database.db
          .delete(outerRecords)
          .where(inArray(outerRecords.recordId, ids))
          .run()
        return rows
      }),
      database,
    )
    if (released.length === 0) return 0
    for (const taskId of new Set(released.map((row) => row.taskId)))
      yield* forgetJournalSubjectReads(database, taskId)
    yield* announceLeadLinked(database, owner)
    return released.length
  })

const decodeCheckpointObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(CheckpointObject),
)

export const discoverCheckpointReports = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  from: number,
) =>
  Effect.gen(function* () {
    const feed = outerLeadFeed
    const revision = sql<number>`json_extract(${feed.entryJson}, '$.item.write.body.value.revision')`
    const chain = sql<string>`json_extract(${feed.entryJson}, '$.item.write.body.value.chain')`
    const digest = sql<string>`json_extract(${feed.entryJson}, '$.item.write.body.value.digest')`
    const reports = yield* database.db
      .select({
        author: feed.author,
        key: feed.objectKey,
        fields: sql<string>`json_extract(${feed.entryJson}, '$.item.write.body.value')`,
        existingState: checks.state,
        existingDigest: checks.digest,
      })
      .from(feed)
      .leftJoin(
        checks,
        and(
          eq(checks.owner, feed.owner),
          eq(checks.revision, revision),
          eq(checks.chain, chain),
          eq(checks.computer, feed.author),
        ),
      )
      .where(
        and(
          eq(feed.owner, owner),
          eq(feed.kind, "write"),
          gte(feed.objectKey, "computer/"),
          lt(feed.objectKey, "computer0"),
          like(feed.objectKey, "computer/%/checkpoint-%"),
          sql`${revision} >= ${from}`,
          sql`json_extract(${feed.entryJson}, '$.item.write.body.value.schema') = 'task-checkpoint.v1'`,
          sql`${feed.revision} = (select max(latest.revision) from ${feed} latest where latest.owner = ${feed.owner} and latest.kind = 'write' and latest.object_key = ${feed.objectKey})`,
          or(
            isNull(checks.owner),
            and(
              inArray(checks.state, ["healing", "mismatch"]),
              or(isNull(checks.digest), sql`${checks.digest} <> ${digest}`),
            ),
          ),
        ),
      )
      .limit(32)
      .all()
    for (const row of reports) {
      const decoded = decodeCheckpointObject(row.fields)
      if (
        row.author !== null &&
        Option.isSome(decoded) &&
        row.key === checkpointKey(row.author, decoded.value.revision)
      ) {
        if (row.existingState === null)
          yield* queueCheckpoint(
            database,
            owner,
            decoded.value,
            row.author,
            decoded.value.digest,
          )
        else if (row.existingDigest !== decoded.value.digest)
          yield* requeueCheckpoint(
            database,
            owner,
            decoded.value,
            row.author,
            decoded.value.digest,
          )
      }
    }
  })
