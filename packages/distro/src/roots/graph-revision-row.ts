import {
  TaskResponsibilityGraphRevisionSchema,
  type TaskResponsibilityGraphRevision,
} from "@outer/gate/contracts/task-responsibility-graph"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray, sql } from "drizzle-orm"
import { Effect, Option, PubSub, Schema } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { outerRootResponsibilityGraphRevisions } from "#outer/database/task-authority-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { journalReadableRecordSchemaVersions } from "#outer/journal/entry"
import {
  outerRecords,
  recordEntryValuePath,
  recordJsonValue,
} from "#outer/lead/records-schema"
import {
  TASK_GRAPH_REVISED,
  TASK_GRAPH_REVISED_VERSION,
} from "#outer/roots/task-graph-revised"

export const encodeGraphRevision = Schema.encodeSync(
  Schema.fromJsonString(TaskResponsibilityGraphRevisionSchema),
)

const decodeStoredRevision = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskResponsibilityGraphRevisionSchema),
)

const forgottenAdmissionHubs = new WeakMap<object, PubSub.PubSub<string>>()

export const graphAdmissionsForgotten = (
  database: SqliteGatewayDatabaseService,
) =>
  Effect.gen(function* () {
    const existing = forgottenAdmissionHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<string>()
    const raced = forgottenAdmissionHubs.get(database.db)
    if (raced !== undefined) return raced
    forgottenAdmissionHubs.set(database.db, hub)
    return hub
  })

const admittedBy = (revisionJson: string) =>
  Option.match(decodeStoredRevision(revisionJson), {
    onNone: () => [],
    onSome: (revision) =>
      revision.mutations.flatMap((mutation) =>
        mutation.kind === "admit_task" || mutation.kind === "admit_replay_task"
          ? [mutation.goalRef.taskId]
          : [],
      ),
  })

export function graphRevisionRow(revision: TaskResponsibilityGraphRevision) {
  return {
    rootId: revision.rootId,
    revisionId: revision.revisionId,
    revision: revision.revision,
    expectedPriorHeadRevisionId: revision.expectedPriorHeadRevisionId,
    rootGoalRevisionId: revision.rootGoalRef.revisionId,
    proposingTaskId: revision.proposingTaskId,
    proposalId: revision.proposalId,
    receiptId: revision.receiptId,
    commandId: revision.provenance.commandId,
    idempotencyKey: revision.provenance.idempotencyKey,
    contentAddress: revision.contentAddress,
    committedAt: revision.committedAt,
    revisionJson: encodeGraphRevision(revision),
  }
}

export function keepGraphRevision(
  database: SqliteGatewayDatabaseService,
  revision: TaskResponsibilityGraphRevision,
) {
  return database.db
    .insert(outerRootResponsibilityGraphRevisions)
    .values(graphRevisionRow(revision))
    .onConflictDoNothing()
    .run()
}

export function priorRowDiverged(
  database: SqliteGatewayDatabaseService,
  revision: TaskResponsibilityGraphRevision,
) {
  return Effect.gen(function* () {
    const prior = revision.expectedPriorHeadRevisionId
    if (prior === null) return false
    const row = yield* database.db
      .select({
        contentAddress: outerRootResponsibilityGraphRevisions.contentAddress,
      })
      .from(outerRootResponsibilityGraphRevisions)
      .where(
        and(
          eq(outerRootResponsibilityGraphRevisions.rootId, revision.rootId),
          eq(outerRootResponsibilityGraphRevisions.revisionId, prior),
        ),
      )
      .get()
    if (row === undefined) return false
    const confirmed = (yield* graphRevisedRecordsOf(
      database,
      revision.rootId,
    )).filter(
      (record) =>
        record.state === "confirmed" && record.revision.revisionId === prior,
    )
    return (
      confirmed.length > 0 &&
      !confirmed.some(
        (record) => record.revision.contentAddress === row.contentAddress,
      )
    )
  })
}

const revisionKey = (revision: {
  readonly revisionId: string | null
  readonly contentAddress: string | null
}) => JSON.stringify([revision.revisionId, revision.contentAddress])

const RevisedRecordSchema = Schema.Struct({
  revisionId: Schema.String,
  contentAddress: Schema.String,
})
type RevisedRecord = Schema.Schema.Type<typeof RevisedRecordSchema>

const decodeRevisedRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(RevisedRecordSchema),
)

const graphRevisedRecordsOf = (
  database: SqliteGatewayDatabaseService,
  rootId: string,
) =>
  database.db
    .select({
      state: outerRecords.state,
      revision: recordJsonValue(
        outerRecords.recordJson,
        recordEntryValuePath("$.revision"),
      ).mapWith(String),
    })
    .from(outerRecords)
    .where(
      and(
        eq(outerRecords.recordRef, rootId),
        eq(outerRecords.scopeKind, "space"),
        eq(outerRecords.recordFamily, "conversation"),
        inArray(
          outerRecords.recordSchemaVersion,
          journalReadableRecordSchemaVersions(
            TASK_GRAPH_REVISED,
            TASK_GRAPH_REVISED_VERSION,
          ),
        ),
      ),
    )
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap((row) =>
          Option.match(decodeRevisedRecord(row.revision), {
            onNone: () => [],
            onSome: (revision) => [{ state: row.state, revision }],
          }),
        ),
      ),
    )

const setAsideOnly = (
  records: ReadonlyArray<{
    readonly state: string
    readonly revision: RevisedRecord
  }>,
) => {
  const carried = new Set(
    records
      .filter((record) => record.state !== "set_aside")
      .map((record) => revisionKey(record.revision)),
  )
  return records.filter(
    (record) =>
      record.state === "set_aside" &&
      !carried.has(revisionKey(record.revision)),
  )
}

export function forgetSetAsideGraphRevisions(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly rootId: string
    readonly effective: ReadonlyArray<TaskResponsibilityGraphRevision>
  },
) {
  return Effect.gen(function* () {
    const setAside = (yield* graphRevisedRecordsOf(
      database,
      input.rootId,
    )).filter((record) => record.state === "set_aside")
    const kept = new Set(input.effective.map(revisionKey))
    const forget = new Set(
      setAside
        .map((record) => revisionKey(record.revision))
        .filter((key) => !kept.has(key)),
    )
    if (forget.size === 0) return 0
    const rows = yield* database.db
      .select({
        revisionId: outerRootResponsibilityGraphRevisions.revisionId,
        contentAddress: outerRootResponsibilityGraphRevisions.contentAddress,
        prior:
          outerRootResponsibilityGraphRevisions.expectedPriorHeadRevisionId,
        revisionJson: outerRootResponsibilityGraphRevisions.revisionJson,
      })
      .from(outerRootResponsibilityGraphRevisions)
      .where(eq(outerRootResponsibilityGraphRevisions.rootId, input.rootId))
      .orderBy(asc(outerRootResponsibilityGraphRevisions.revision))
      .all()
    const gone = new Set<string>()
    const removed = rows.filter((row) => {
      if (
        !forget.has(revisionKey(row)) &&
        (row.prior === null || !gone.has(row.prior))
      )
        return false
      gone.add(row.revisionId)
      return true
    })
    let forgotten = 0
    for (const row of removed.toReversed()) {
      yield* database.db
        .delete(outerRootResponsibilityGraphRevisions)
        .where(
          and(
            eq(outerRootResponsibilityGraphRevisions.rootId, input.rootId),
            eq(
              outerRootResponsibilityGraphRevisions.revisionId,
              row.revisionId,
            ),
            eq(
              outerRootResponsibilityGraphRevisions.contentAddress,
              row.contentAddress,
            ),
          ),
        )
        .run()
      forgotten += 1
    }
    const admitted = [
      ...new Set(removed.flatMap((row) => admittedBy(row.revisionJson))),
    ]
    const hub = forgottenAdmissionHubs.get(database.db)
    if (hub !== undefined && admitted.length > 0)
      yield* afterSqliteTransactionCommit(
        PubSub.publishAll(hub, admitted).pipe(Effect.asVoid),
        database,
        `graph-admissions-forgotten:${input.rootId}:${admitted.join(",")}`,
      )
    return forgotten
  })
}

export function childInTree(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ rootId: taskRows.rootId, parentId: taskRows.parentId })
    .from(taskRows)
    .where(eq(taskRows.taskId, taskId))
    .get()
    .pipe(
      Effect.map((task) =>
        task === undefined || task.parentId === null || task.rootId === taskId
          ? undefined
          : { taskId, parentTaskId: task.parentId, rootId: task.rootId },
      ),
    )
}

const setAsideOnlyKeys = (
  database: SqliteGatewayDatabaseService,
  rootId: string,
) =>
  Effect.gen(function* () {
    const anySetAside = yield* database.db
      .select({ recordId: outerRecords.recordId })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.recordRef, rootId),
          eq(outerRecords.scopeKind, "space"),
          eq(outerRecords.recordFamily, "conversation"),
          eq(outerRecords.state, "set_aside"),
          inArray(
            outerRecords.recordSchemaVersion,
            journalReadableRecordSchemaVersions(
              TASK_GRAPH_REVISED,
              TASK_GRAPH_REVISED_VERSION,
            ),
          ),
        ),
      )
      .get()
    if (anySetAside === undefined) return new Set<string>()
    return new Set(
      setAsideOnly(yield* graphRevisedRecordsOf(database, rootId)).map(
        (record) => revisionKey(record.revision),
      ),
    )
  })

export function namedByRootGraph(
  database: SqliteGatewayDatabaseService,
  child: { readonly taskId: string; readonly rootId: string },
) {
  return Effect.gen(function* () {
    const admitting = yield* database.db
      .select({
        revisionId: outerRootResponsibilityGraphRevisions.revisionId,
        contentAddress: outerRootResponsibilityGraphRevisions.contentAddress,
      })
      .from(outerRootResponsibilityGraphRevisions)
      .where(
        and(
          eq(outerRootResponsibilityGraphRevisions.rootId, child.rootId),
          sql`exists (select 1 from json_each(${outerRootResponsibilityGraphRevisions.revisionJson}, '$.mutations') as mutation where json_extract(mutation.value, '$.kind') in ('admit_task', 'admit_replay_task') and json_extract(mutation.value, '$.goalRef.taskId') = ${child.taskId})`,
        ),
      )
      .all()
    if (admitting.length === 0) return false
    const left = yield* setAsideOnlyKeys(database, child.rootId)
    return admitting.some((row) => !left.has(revisionKey(row)))
  })
}

export function unnamedByRootGraph(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.gen(function* () {
    const child = yield* childInTree(database, taskId)
    if (child === undefined) return undefined
    return (yield* namedByRootGraph(database, child)) ? undefined : child
  })
}
