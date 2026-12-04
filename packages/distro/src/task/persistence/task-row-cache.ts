import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  eq,
  getTableColumns,
  getTableName,
  inArray,
  sql,
  type Column,
  type Table,
} from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import type { TaskRow } from "#outer/execution-core/task-rows"
import {
  lastWrittenAt,
  noteTablesRead,
  pendingWritesReach,
} from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import {
  ATTEMPT_OUTCOMES,
  executionAttempts,
} from "#outer/execution-core/schema"
import {
  type HeldAttemptRow,
  type HeldAttempts,
  type HeldTaskRow,
  keepTaskRow,
  type KeptTaskRow,
  keptTaskRow,
  type TaskRowMark,
  taskRowEpoch,
  type TaskRowReader,
  taskRowReaderOf,
  taskRowRewritten,
  taskRowSeenAt,
  taskRowsChanged,
} from "#outer/task/persistence/task-row-generations"

function qualified(table: Table, column: Column) {
  return sql`${sql.identifier(getTableName(table))}.${sql.identifier(column.name)}`
}

function taskAttemptsColumn() {
  const attempt = (column: Column) => qualified(executionAttempts, column)
  return sql<string>`(SELECT json_group_array(json_array(${attempt(executionAttempts.attemptId)}, ${attempt(executionAttempts.startedAt)}, ${attempt(executionAttempts.outcome)}, ${attempt(executionAttempts.viewJson)}, ${attempt(executionAttempts.number)}) ORDER BY ${attempt(executionAttempts.number)}) FROM ${executionAttempts} WHERE ${attempt(executionAttempts.taskId)} = ${qualified(taskRows, taskRows.taskId)})`
}

export function heldTaskRowColumns() {
  return { ...getTableColumns(taskRows), attempts: taskAttemptsColumn() }
}

export const heldAttemptColumns = {
  attemptId: executionAttempts.attemptId,
  taskId: executionAttempts.taskId,
  number: executionAttempts.number,
  startedAt: executionAttempts.startedAt,
  outcome: executionAttempts.outcome,
  viewJson: executionAttempts.viewJson,
}

const HeldAttemptTuplesJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Tuple([
      Schema.String,
      Schema.String,
      Schema.NullOr(Schema.Literals(ATTEMPT_OUTCOMES)),
      Schema.NullOr(Schema.String),
      Schema.Int,
    ]),
  ),
)

const attemptRowsOfTuples = (
  tuples: typeof HeldAttemptTuplesJson.Type,
): ReadonlyArray<HeldAttemptRow> =>
  tuples.map(([attemptId, startedAt, outcome, viewJson, number]) => ({
    attemptId,
    number,
    startedAt,
    outcome,
    viewJson,
  }))

export function heldAttemptRows(attempts: HeldAttempts) {
  return typeof attempts === "string"
    ? Schema.decodeUnknownEffect(HeldAttemptTuplesJson)(attempts).pipe(
        Effect.map(attemptRowsOfTuples),
      )
    : Effect.succeed(attempts)
}

function withAttemptRow(
  held: HeldTaskRow,
  written: HeldAttemptRow,
): HeldTaskRow | undefined {
  const rows =
    typeof held.attempts === "string"
      ? Option.getOrUndefined(
          Option.map(
            Schema.decodeUnknownOption(HeldAttemptTuplesJson)(held.attempts),
            attemptRowsOfTuples,
          ),
        )
      : held.attempts
  if (rows === undefined) return undefined
  const at = rows.findIndex((row) => row.attemptId === written.attemptId)
  if (at >= 0)
    return rows[at]?.number === written.number
      ? { row: held.row, attempts: rows.with(at, written) }
      : undefined
  const last = rows.at(-1)
  return last === undefined || last.number < written.number
    ? { row: held.row, attempts: [...rows, written] }
    : undefined
}

export function keptTaskRowNow(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.map(
    taskRowReaderOf(database),
    (reader): KeptTaskRow =>
      reader.kind === "snapshot"
        ? { mark: keptTaskRow(database, taskId, reader).mark, value: undefined }
        : keptTaskRow(database, taskId, reader),
  )
}

export function keepWrittenTaskRow(
  database: SqliteGatewayDatabaseService,
  written: TaskRow & { readonly attempts: string },
) {
  return Effect.gen(function* () {
    const { attempts, ...row } = written
    const reader = yield* taskRowReaderOf(database)
    if (reader.kind === "snapshot") return
    const kept = keptTaskRow(database, row.taskId, reader)
    keepTaskRow(database, row.taskId, kept.mark, { row, attempts }, reader)
  })
}

export function taskRowWritten(
  database: SqliteGatewayDatabaseService,
  before: KeptTaskRow,
  row: TaskRow,
) {
  return taskRowRewritten(database, row.taskId, before, (held) => ({
    row,
    attempts: held.attempts,
  }))
}

export function attemptRowsWritten(
  database: SqliteGatewayDatabaseService,
  before: KeptTaskRow,
  taskId: string,
  written: ReadonlyArray<HeldAttemptRow & { readonly taskId: string }>,
) {
  const [only, ...more] = written
  if (only === undefined || more.length > 0 || only.taskId !== taskId)
    return taskRowsChanged(database, [
      ...new Set([taskId, ...written.map((row) => row.taskId)]),
    ])
  const attempt: HeldAttemptRow = {
    attemptId: only.attemptId,
    number: only.number,
    startedAt: only.startedAt,
    outcome: only.outcome,
    viewJson: only.viewJson,
  }
  return taskRowRewritten(database, taskId, before, (held) =>
    withAttemptRow(held, attempt),
  )
}

function readTaskRowNow(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select(heldTaskRowColumns())
    .from(taskRows)
    .where(eq(taskRows.taskId, taskId))
    .get()
    .pipe(
      Effect.map((read): HeldTaskRow | undefined => {
        if (read === undefined) return undefined
        const { attempts, ...row } = read
        return { row, attempts }
      }),
    )
}

const TASK_ROW_TABLES = ["outer_tasks", "outer_execution_attempts"]

export const noteTaskRowsRead = noteTablesRead(TASK_ROW_TABLES)
const TASK_ROW_INSERTS = ["outer_tasks:insert"]
const ABSENT_ROWS_KEPT = 1024

type AbsentRow = { readonly epoch: number; readonly clock: number }

const absentRows = new Map<string, Map<string, AbsentRow>>()

function absentRowsOf(database: SqliteGatewayDatabaseService) {
  const known = absentRows.get(database.path)
  if (known !== undefined) return known
  const made = new Map<string, AbsentRow>()
  absentRows.set(database.path, made)
  return made
}

function insertsSince(database: SqliteGatewayDatabaseService, clock: number) {
  return lastWrittenAt(writeClockOf(database), TASK_ROW_INSERTS) > clock
}

function knownAbsent(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  reader: TaskRowReader,
) {
  const known = absentRowsOf(database).get(taskId)
  if (known === undefined) return false
  if (
    known.epoch !== taskRowEpoch(database) ||
    insertsSince(database, known.clock)
  ) {
    absentRowsOf(database).delete(taskId)
    return false
  }
  if (reader.kind === "write")
    return !pendingWritesReach(database, TASK_ROW_INSERTS)
  if (reader.kind === "snapshot")
    return reader.openedAt !== undefined && reader.openedAt >= known.clock
  return true
}

function readTaskRowRemembering(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  reader: TaskRowReader,
) {
  return Effect.gen(function* () {
    const epoch = taskRowEpoch(database)
    const clock = writeClockOf(database).generation
    const value = yield* readTaskRowNow(database, taskId)
    if (
      value === undefined &&
      reader.kind !== "snapshot" &&
      epoch === taskRowEpoch(database) &&
      !insertsSince(database, clock) &&
      !(
        reader.kind === "write" &&
        pendingWritesReach(database, TASK_ROW_INSERTS)
      )
    ) {
      const absent = absentRowsOf(database)
      absent.delete(taskId)
      absent.set(taskId, { epoch, clock })
      if (absent.size > ABSENT_ROWS_KEPT) {
        const oldest = absent.keys().next()
        if (oldest.done !== true) absent.delete(oldest.value)
      }
    }
    return value
  })
}

function keptRowUsable(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  reader: TaskRowReader,
) {
  return (
    reader.kind !== "snapshot" ||
    taskRowSeenAt(database, taskId, reader.openedAt)
  )
}

export function cachedTaskRow(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.gen(function* () {
    const reader = yield* taskRowReaderOf(database)
    if (knownAbsent(database, taskId, reader)) {
      yield* noteTablesRead(TASK_ROW_INSERTS)
      return undefined
    }
    if (reader.kind === "snapshot") {
      const kept = keptTaskRow(database, taskId, { kind: "none" })
      if (kept.value !== undefined && keptRowUsable(database, taskId, reader)) {
        yield* noteTablesRead(TASK_ROW_TABLES)
        return kept.value
      }
      const value = yield* readTaskRowNow(database, taskId)
      if (value !== undefined && keptRowUsable(database, taskId, reader))
        keepTaskRow(database, taskId, kept.mark, value, { kind: "none" })
      return value
    }
    const kept = keptTaskRow(database, taskId, reader)
    if (kept.value !== undefined) {
      yield* noteTablesRead(TASK_ROW_TABLES)
      return kept.value
    }
    const value = yield* readTaskRowRemembering(database, taskId, reader)
    if (value !== undefined)
      keepTaskRow(database, taskId, kept.mark, value, reader)
    return value
  })
}

function readTaskRowsNow(
  database: SqliteGatewayDatabaseService,
  taskIds: ReadonlyArray<string>,
) {
  return database.db
    .select(heldTaskRowColumns())
    .from(taskRows)
    .where(inArray(taskRows.taskId, [...taskIds]))
    .all()
    .pipe(
      Effect.map((reads) =>
        reads.map(({ attempts, ...row }): HeldTaskRow => ({ row, attempts })),
      ),
    )
}

export function heldTaskRowsWithoutReading(
  database: SqliteGatewayDatabaseService,
  taskIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const reader = yield* taskRowReaderOf(database)
    const keeping =
      reader.kind === "snapshot" ? { kind: "none" as const } : reader
    const found = new Map<string, HeldTaskRow>()
    const unheld: Array<string> = []
    for (const taskId of new Set(taskIds)) {
      const kept = keptTaskRow(database, taskId, keeping)
      if (kept.value !== undefined && keptRowUsable(database, taskId, reader))
        found.set(taskId, kept.value)
      else unheld.push(taskId)
    }
    if (found.size > 0) yield* noteTablesRead(TASK_ROW_TABLES)
    return { found, unheld, keeps: reader.kind !== "snapshot" }
  })
}

export function cachedTaskRows(
  database: SqliteGatewayDatabaseService,
  taskIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const reader = yield* taskRowReaderOf(database)
    const keeping =
      reader.kind === "snapshot" ? { kind: "none" as const } : reader
    const found = new Map<string, HeldTaskRow>()
    const marks = new Map<string, TaskRowMark>()
    for (const taskId of new Set(taskIds)) {
      const kept = keptTaskRow(database, taskId, keeping)
      if (kept.value !== undefined && keptRowUsable(database, taskId, reader))
        found.set(taskId, kept.value)
      else marks.set(taskId, kept.mark)
    }
    if (found.size > 0) yield* noteTablesRead(TASK_ROW_TABLES)
    if (marks.size === 0) return found
    for (const value of yield* readTaskRowsNow(database, [...marks.keys()])) {
      found.set(value.row.taskId, value)
      const mark = marks.get(value.row.taskId)
      if (
        mark !== undefined &&
        keptRowUsable(database, value.row.taskId, reader)
      )
        keepTaskRow(database, value.row.taskId, mark, value, keeping)
    }
    return found
  })
}
