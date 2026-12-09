import {
  TASK_SCHEMA_VERSION,
  TaskRecordSchema,
} from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq, getTableColumns, type SQL } from "drizzle-orm"
import { Array as Arr, Data, Effect, Option, Schema, Struct } from "effect"
import {
  TASK_DEFINITION_FIELDS,
  TaskDefinitionSchema,
  taskRows,
} from "#outer/execution-core/task-row-schema"
import { schemaIssuePaths } from "#outer/effect/schema-issue-paths"
import { makeWeighedCache } from "#outer/util/weighed-cache"
import { storedParentTaskIdOf } from "#outer/task/core/task-parent"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import {
  heldTaskRowColumns,
  keepWrittenTaskRow,
  keptTaskRowNow,
  taskRowWritten,
} from "#outer/task/persistence/task-row-cache"
import { taskRowsChanged } from "#outer/task/persistence/task-row-generations"
import {
  decodeJournalObject,
  encodeJournalObject,
  journalJsonOf,
  storeJournalTexts,
  taskTextPlace,
} from "#outer/journal/texts"

export type TaskRow = typeof taskRows.$inferSelect

const stored = TaskRecordSchema.fields

export const TaskReadRestrictionSchema = Schema.Array(Schema.NonEmptyString)

export const taskRowJsonColumns = {
  definitionJson: TaskDefinitionSchema,
  settlementJson: stored.settlement,
  revisionJson: stored.currentRevision,
  dependsOnJson: stored.dependsOn,
  initiatingRefsJson: stored.initiatingEvidenceRefs,
  forkTurnsJson: stored.forkTurns,
  resourcesJson: stored.resources,
  folderBindingsJson: stored.folderBindings,
  readRestrictionJson: TaskReadRestrictionSchema,
} as const

const json = taskRowJsonColumns

const decodeRowValues = Schema.decodeUnknownEffect(
  Schema.Struct({
    definitionJson: Schema.fromJsonString(json.definitionJson),
    settlementJson: json.settlementJson,
    revisionJson: Schema.NullOr(json.revisionJson),
    dependsOnJson: Schema.fromJsonString(json.dependsOnJson),
    initiatingRefsJson: Schema.fromJsonString(json.initiatingRefsJson),
    forkTurnsJson: Schema.NullOr(Schema.fromJsonString(json.forkTurnsJson)),
    resourcesJson: Schema.fromJsonString(json.resourcesJson),
    folderBindingsJson: Schema.fromJsonString(json.folderBindingsJson),
  }),
)

export class TaskRowUndecodable extends Data.TaggedError("TaskRowUndecodable")<{
  readonly taskId: string
  readonly message: string
}> {}

const TASKS_KEPT = 16_384
const TASK_TEXT_KEPT = 64 * 1024 * 1024
const rowTextOf = (row: TaskRow) => {
  let length = 0
  for (const value of Object.values(row))
    length += typeof value === "string" ? value.length : 8
  return length
}
const decodedTasks = makeWeighedCache<
  string,
  { readonly row: TaskRow; readonly task: StoredTask }
>({
  entries: TASKS_KEPT,
  bytes: TASK_TEXT_KEPT,
  weigh: (kept) => rowTextOf(kept.row) * 3,
})

const sameRow = (left: TaskRow, right: TaskRow) => {
  const rightColumns: Readonly<Record<string, TaskRow[keyof TaskRow]>> = right
  return Object.entries(left).every(
    ([column, value]) => rightColumns[column] === value,
  )
}

function storedTaskObject(
  database: SqliteGatewayDatabaseService,
  row: TaskRow,
  json: string | null,
) {
  return json === null
    ? Effect.succeed(null)
    : decodeJournalObject(database, json).pipe(
        Effect.mapError(
          (error) =>
            new TaskRowUndecodable({
              taskId: row.taskId,
              message: `Task ${row.taskId}'s stored result does not read back: ${error.message}`,
            }),
        ),
      )
}

function decodeStoredRow(database: SqliteGatewayDatabaseService, row: TaskRow) {
  return Effect.gen(function* () {
    return {
      ...row,
      settlementJson: yield* storedTaskObject(
        database,
        row,
        row.settlementJson,
      ),
      revisionJson: yield* storedTaskObject(database, row, row.revisionJson),
    }
  }).pipe(
    Effect.flatMap((values) =>
      decodeRowValues(values).pipe(
        Effect.mapError(
          (error) =>
            new TaskRowUndecodable({
              taskId: row.taskId,
              message: `Task ${row.taskId}'s stored data does not decode at ${schemaIssuePaths(error.issue).join(", ")}, so it cannot be read.`,
            }),
        ),
      ),
    ),
    Effect.map(
      (values): StoredTask => ({
        ...values.definitionJson,
        schemaVersion: TASK_SCHEMA_VERSION,
        rootRef: { kind: "task", taskId: row.rootId },
        taskId: row.taskId,
        title: row.title ?? undefined,
        identity: { personId: row.personId, spaceId: row.spaceId },
        goalRef: {
          rootId: row.rootId,
          taskId: row.taskId,
          revisionId: row.goalRevisionId,
        },
        standing: row.standing || undefined,
        detached: row.detached || undefined,
        forkTurns: values.forkTurnsJson ?? undefined,
        currentRevision: values.revisionJson ?? undefined,
        dependsOn: values.dependsOnJson,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        initiatingEvidenceRefs: values.initiatingRefsJson,
        currentOutputId: row.currentOutputId,
        withheldRevisionSequence: row.withheldRevisionSequence ?? undefined,
        settlement: values.settlementJson,
        resources: values.resourcesJson,
        folderBindings: values.folderBindingsJson,
      }),
    ),
  )
}

export function storedTaskOfRow(
  database: SqliteGatewayDatabaseService,
  row: TaskRow,
) {
  const kept = decodedTasks.get(row.taskId)
  if (kept !== undefined && sameRow(kept.row, row))
    return Effect.succeed(kept.task)
  return decodeStoredRow(database, row).pipe(
    Effect.tap((task) =>
      Effect.sync(() => {
        decodedTasks.set(row.taskId, { row, task })
      }),
    ),
  )
}

export function storedTasksOfRows(
  database: SqliteGatewayDatabaseService,
  rows: ReadonlyArray<TaskRow>,
) {
  return Effect.forEach(rows, (row) =>
    storedTaskOfRow(database, row).pipe(
      Effect.map(Option.some),
      Effect.catchTag("TaskRowUndecodable", (undecodable) =>
        Effect.logError(undecodable.message, {
          taskId: undecodable.taskId,
        }).pipe(Effect.as(Option.none<StoredTask>())),
      ),
    ),
  ).pipe(Effect.map(Arr.getSomes))
}

export function readStoredTasks(
  database: SqliteGatewayDatabaseService,
  where: SQL | undefined,
) {
  return database.db
    .select()
    .from(taskRows)
    .where(where)
    .all()
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) => storedTaskOfRow(database, row)),
      ),
    )
}

export function readStoredTask(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return readStoredTasks(database, eq(taskRows.taskId, taskId)).pipe(
    Effect.map((tasks) => tasks[0]),
  )
}

export function portableTaskRowColumns(task: StoredTask) {
  return {
    taskId: task.taskId,
    spaceId: task.identity.spaceId,
    rootId: task.rootRef.taskId,
    parentId: storedParentTaskIdOf(task),
    personId: task.identity.personId,
    title: task.title ?? null,
    goalRevisionId: task.goalRef.revisionId,
    standing: task.standing === true,
    detached: task.detached === true,
    declaredKey: task.declaration?.key ?? null,
    declaredMember: task.declaration?.member ?? null,
    definitionJson: JSON.stringify(Struct.pick(task, TASK_DEFINITION_FIELDS)),
    currentOutputId: task.currentOutputId,
    withheldRevisionSequence: task.withheldRevisionSequence ?? null,
    dependsOnJson: JSON.stringify(task.dependsOn),
    initiatingRefsJson: JSON.stringify(task.initiatingEvidenceRefs),
    forkTurnsJson:
      task.forkTurns === undefined ? null : JSON.stringify(task.forkTurns),
    resourcesJson: JSON.stringify(task.resources),
    createdAt: task.createdAt,
  }
}

export function taskRowValues(task: StoredTask) {
  return {
    ...portableTaskRowColumns(task),
    settlementJson:
      task.settlement === null ? null : JSON.stringify(task.settlement),
    revisionJson:
      task.currentRevision === undefined
        ? null
        : JSON.stringify(task.currentRevision),
    folderBindingsJson: JSON.stringify(task.folderBindings),
    updatedAt: task.updatedAt,
  }
}

export type TaskRowPlacement = Partial<
  Pick<
    TaskRow,
    | "goalRevision"
    | "dueAt"
    | "readRestrictionJson"
    | "status"
    | "author"
    | "resultRef"
    | "resultRecordedAt"
    | "resultOutcome"
    | "awaitingApplication"
  >
>

const SETTLEMENT_TEXTS: ReadonlySet<string> = new Set([
  "/terminalOutcome/summary",
])
const REVISION_TEXTS: ReadonlySet<string> = new Set([
  "/settlement/terminalOutcome/summary",
])

type StoredResultColumns = Partial<
  Pick<TaskRow, "settlementJson" | "revisionJson">
>

export function encodeTaskResultColumns(input: {
  readonly task: StoredTask
  readonly columns: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const place = taskTextPlace(input.task.identity.spaceId, input.task.taskId)
    const stored: StoredResultColumns = {}
    const texts = new Map<string, string>()
    if (
      input.columns.includes("settlementJson") &&
      input.task.settlement !== null
    ) {
      const settlement = encodeJournalObject(
        yield* journalJsonOf(input.task.settlement),
        place,
        SETTLEMENT_TEXTS,
      )
      stored.settlementJson = settlement.json
      for (const [digest, text] of settlement.texts) texts.set(digest, text)
    }
    if (
      input.columns.includes("revisionJson") &&
      input.task.currentRevision !== undefined
    ) {
      const revision = encodeJournalObject(
        yield* journalJsonOf(input.task.currentRevision),
        place,
        REVISION_TEXTS,
      )
      stored.revisionJson = revision.json
      for (const [digest, text] of revision.texts) texts.set(digest, text)
    }
    return { stored, place, texts }
  })
}

function storedResultColumns(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly columns: ReadonlyArray<string>
}) {
  return encodeTaskResultColumns(input).pipe(
    Effect.flatMap(({ stored, place, texts }) =>
      storeJournalTexts({ database: input.database, place, texts }).pipe(
        Effect.as(stored),
      ),
    ),
  )
}

export function putTaskRow(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly held: StoredTask | null
  readonly placement?: TaskRowPlacement
}) {
  const next = taskRowValues(input.task)
  const kept = (
    written: ReadonlyArray<TaskRow & { readonly attempts: string }>,
  ) =>
    taskRowsChanged(input.database, [input.task.taskId]).pipe(
      Effect.andThen(
        Effect.forEach(written, (row) =>
          keepWrittenTaskRow(input.database, row),
        ),
      ),
      Effect.asVoid,
    )
  if (input.held === null)
    return storedResultColumns({
      database: input.database,
      task: input.task,
      columns: Struct.keys(next),
    }).pipe(
      Effect.flatMap((stored) =>
        input.database.db
          .insert(taskRows)
          .values({
            ...next,
            ...stored,
            status: "waiting",
            awaitingApplication: false,
            goalRevision: 1,
            ...input.placement,
          })
          .returning(heldTaskRowColumns())
          .all(),
      ),
      Effect.flatMap(kept),
      Effect.as(undefined),
    )
  const held = taskRowValues(input.held)
  const columns = Struct.keys(next).filter(
    (column) => next[column] !== held[column],
  )
  const placement = input.placement ?? {}
  if (columns.length === 0 && Struct.keys(placement).length === 0)
    return Effect.succeed(undefined)
  return Effect.gen(function* () {
    const stored = yield* storedResultColumns({
      database: input.database,
      task: input.task,
      columns,
    })
    const update = input.database.db
      .update(taskRows)
      .set({ ...Struct.pick(next, columns), ...stored, ...placement })
      .where(eq(taskRows.taskId, input.task.taskId))
    const before = yield* keptTaskRowNow(input.database, input.task.taskId)
    if (before.value === undefined) {
      const held = yield* update.returning(heldTaskRowColumns()).all()
      yield* kept(held)
      const [first] = held
      if (first === undefined) return undefined
      const { attempts: _attempts, ...row } = first
      return row
    }
    const [written] = yield* update.returning(getTableColumns(taskRows)).all()
    yield* written === undefined
      ? taskRowsChanged(input.database, [input.task.taskId])
      : taskRowWritten(input.database, before, written)
    return written
  })
}
