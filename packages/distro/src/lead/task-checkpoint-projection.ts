import { Effect, Schema, Struct } from "effect"
import { leadDigest } from "@outer/gate/contracts/lead"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { getTableColumns } from "drizzle-orm"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  encodeTaskResultColumns,
  portableTaskRowColumns,
  type TaskRow,
} from "#outer/execution-core/task-rows"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import { taskCheckpointStates } from "#outer/lead/task-checkpoint-schema"

// Workspace Folder leases and their local update timestamp are not part of the
// replicated projection. Journal entries attest the declared Folder scope.
const scalars = [
  "taskId",
  "spaceId",
  "rootId",
  "parentId",
  "personId",
  "title",
  "goalRevisionId",
  "standing",
  "detached",
  "declaredKey",
  "declaredMember",
  "currentOutputId",
  "withheldRevisionSequence",
  "createdAt",
] as const
const structuralJson = Schema.fromJsonString(Schema.Json)
const rowFields = Schema.Struct({
  definitionJson: structuralJson,
  dependsOnJson: structuralJson,
  initiatingRefsJson: structuralJson,
  forkTurnsJson: Schema.NullOr(structuralJson),
  resourcesJson: structuralJson,
  settlementJson: Schema.NullOr(structuralJson),
  revisionJson: Schema.NullOr(structuralJson),
})
const decodeRowFields = Schema.decodeUnknownEffect(rowFields)
export const taskCheckpointRowColumns = Struct.pick(getTableColumns(taskRows), [
  ...scalars,
  ...Struct.keys(rowFields.fields),
])
type ProjectionRow = Pick<TaskRow, keyof typeof taskCheckpointRowColumns>
const sharedSettlement = Schema.Struct({
  lifecycle: Schema.String,
  terminalOutcome: Schema.NullOr(Schema.Struct({ kind: Schema.String })),
  sequence: Schema.Number,
})
const sharedRevision = Schema.Struct({
  settlement: Schema.Struct({ sequence: Schema.Number }),
})
const decodeShared = Schema.decodeUnknownEffect(
  Schema.Struct({
    settlementJson: Schema.NullOr(sharedSettlement),
    revisionJson: Schema.NullOr(sharedRevision),
  }),
)

// A stored result already carries its Journal text addresses. Neither path
// expands them or opens an attachment while building a checkpoint.
export const taskRowProjectionDigests = (row: ProjectionRow) =>
  Effect.gen(function* () {
    const fields = yield* decodeRowFields(row)
    const { settlementJson: settlement, revisionJson: revision } =
      yield* decodeShared(fields)
    return {
      full: leadDigest(
        canonicalJson({ ...Struct.pick(row, scalars), ...fields }),
      ),
      shared: leadDigest(
        canonicalJson({
          root: row.rootId,
          standing: row.standing,
          dependsOn: fields.dependsOnJson,
          settlement:
            settlement === null
              ? null
              : {
                  lifecycle: settlement.lifecycle,
                  outcome: settlement.terminalOutcome?.kind ?? null,
                  sequence: settlement.sequence,
                },
          publishedRevision:
            revision?.settlement.sequence ?? row.withheldRevisionSequence ?? 0,
        }),
      ),
    }
  })

const known = new WeakMap<StoredTask, { full: string; shared: string }>()
const taskDigests = (task: StoredTask) =>
  Effect.gen(function* () {
    const held = known.get(task)
    if (held !== undefined) return held
    const { stored } = yield* encodeTaskResultColumns({
      task,
      columns: ["settlementJson", "revisionJson"],
    })
    const made = yield* taskRowProjectionDigests({
      ...portableTaskRowColumns(task),
      settlementJson: stored.settlementJson ?? null,
      revisionJson: stored.revisionJson ?? null,
    })
    known.set(task, made)
    return made
  })

const writeTaskProjectionDigests = (
  database: SqliteGatewayDatabaseService,
  recordId: string,
  previous: { readonly full: string; readonly shared: string } | null,
  next: { readonly full: string; readonly shared: string },
  replayed: boolean,
) => {
  const fields = {
    before: previous?.full ?? null,
    after: next.full,
    beforeShared: previous?.shared ?? null,
    afterShared: next.shared,
  }
  const insert = database.db
    .insert(taskCheckpointStates)
    .values({ recordId, ...fields })
  return replayed
    ? insert.onConflictDoUpdate({
        target: taskCheckpointStates.recordId,
        set: fields,
      })
    : insert.onConflictDoNothing()
}

export const rememberTaskProjection = (
  database: SqliteGatewayDatabaseService,
  recordId: string,
  before: StoredTask | null,
  after: StoredTask,
  replayed: boolean,
) =>
  Effect.gen(function* () {
    const previous = before === null ? null : yield* taskDigests(before)
    const next = yield* taskDigests(after)
    yield* writeTaskProjectionDigests(
      database,
      recordId,
      previous,
      next,
      replayed,
    )
  })

export const rememberTaskRowProjection = (
  database: SqliteGatewayDatabaseService,
  recordId: string,
  before: ProjectionRow | null,
  after: ProjectionRow,
  replayed: boolean,
) =>
  Effect.gen(function* () {
    const previous =
      before === null ? null : yield* taskRowProjectionDigests(before)
    const next = yield* taskRowProjectionDigests(after)
    yield* writeTaskProjectionDigests(
      database,
      recordId,
      previous,
      next,
      replayed,
    )
  })
