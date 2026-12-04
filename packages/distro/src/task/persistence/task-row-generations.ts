import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import {
  afterSqliteTransactionCommit,
  afterSqliteTransactionRollback,
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import type { TaskRow } from "#outer/execution-core/task-rows"
import { writeClockOf } from "#outer/database/write-clock"
import { makeWeighedCache, type WeighedCache } from "#outer/util/weighed-cache"
import type { AttemptOutcome } from "#outer/execution-core/ports"

const TASK_ROWS_KEPT = 256
const GENERATIONS_KEPT = 16_384

export type HeldAttemptRow = {
  readonly attemptId: string
  readonly number: number
  readonly startedAt: string
  readonly outcome: AttemptOutcome | null
  readonly viewJson: string | null
}

export type HeldAttempts = string | ReadonlyArray<HeldAttemptRow>

export type HeldTaskRow = {
  readonly row: TaskRow
  readonly attempts: HeldAttempts
}

type KeptRow = {
  readonly epoch: number
  readonly generation: number
  readonly value: HeldTaskRow
}

type TaskRowGenerations = {
  epoch: number
  readonly generations: Map<string, number>
  readonly committedAt: Map<string, number>
  committedBefore: number
  readonly unsettled: Set<string>
  unsettledAll: boolean
  readonly rows: Map<string, KeptRow>
}

export type TaskRowMark = {
  readonly epoch: number
  readonly generation: number
}

const held = new Map<string, TaskRowGenerations>()

function generationsOf(database: SqliteGatewayDatabaseService) {
  const known = held.get(database.path)
  if (known !== undefined) return known
  const made: TaskRowGenerations = {
    epoch: 0,
    generations: new Map(),
    committedAt: new Map(),
    committedBefore: 0,
    unsettled: new Set(),
    unsettledAll: false,
    rows: new Map(),
  }
  held.set(database.path, made)
  return made
}

export type TaskRowReader =
  | { readonly kind: "none" }
  | { readonly kind: "snapshot"; readonly openedAt: number | undefined }
  | { readonly kind: "write"; readonly transaction: SqliteTransactionState }

const writtenInTransaction = new WeakMap<
  SqliteTransactionState,
  Map<string, KeptRow>
>()

export const taskRowReaderOf = (database: SqliteGatewayDatabaseService) =>
  Effect.map(
    SqliteTransactionContext,
    (active): TaskRowReader =>
      Option.isNone(active) || active.value.database !== database.db
        ? { kind: "none" }
        : active.value.readOnly === true
          ? { kind: "snapshot", openedAt: active.value.openedAt }
          : { kind: "write", transaction: active.value },
  )

const current = (kept: KeptRow | undefined, mark: TaskRowMark) =>
  kept !== undefined &&
  kept.epoch === mark.epoch &&
  kept.generation === mark.generation
    ? kept.value
    : undefined

export function taskRowEpoch(database: SqliteGatewayDatabaseService) {
  return generationsOf(database).epoch
}

export type KeptTaskRow = {
  readonly mark: TaskRowMark
  readonly value: HeldTaskRow | undefined
}

export function keptTaskRow(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  reader: TaskRowReader,
): KeptTaskRow {
  const cache = generationsOf(database)
  const mark = {
    epoch: cache.epoch,
    generation: cache.generations.get(taskId) ?? 0,
  }
  return {
    mark,
    value:
      (reader.kind === "write"
        ? current(
            writtenInTransaction.get(reader.transaction)?.get(taskId),
            mark,
          )
        : undefined) ?? current(cache.rows.get(taskId), mark),
  }
}

export function keepTaskRow(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  mark: TaskRowMark,
  value: HeldTaskRow,
  reader: TaskRowReader,
) {
  const cache = generationsOf(database)
  if (
    cache.epoch !== mark.epoch ||
    (cache.generations.get(taskId) ?? 0) !== mark.generation
  )
    return
  if (reader.kind === "write") {
    const local =
      writtenInTransaction.get(reader.transaction) ?? new Map<string, KeptRow>()
    writtenInTransaction.set(reader.transaction, local)
    local.set(taskId, { ...mark, value })
  }
  if (cache.unsettledAll || cache.unsettled.has(taskId)) return
  cache.rows.delete(taskId)
  cache.rows.set(taskId, { ...mark, value })
  if (cache.rows.size > TASK_ROWS_KEPT) {
    const oldest = cache.rows.keys().next()
    if (oldest.done !== true) cache.rows.delete(oldest.value)
  }
}

export function taskRowSeenAt(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  openedAt: number | undefined,
) {
  if (openedAt === undefined) return false
  const cache = generationsOf(database)
  return (cache.committedAt.get(taskId) ?? cache.committedBefore) <= openedAt
}

function bump(
  cache: TaskRowGenerations,
  taskIds: ReadonlyArray<string> | null,
  at: number,
) {
  if (taskIds === null || cache.generations.size > GENERATIONS_KEPT) {
    cache.epoch += 1
    cache.rows.clear()
    cache.generations.clear()
    cache.committedAt.clear()
    cache.committedBefore = at
  }
  for (const taskId of taskIds ?? [])
    cache.generations.set(taskId, (cache.generations.get(taskId) ?? 0) + 1)
}

function settledRow(
  cache: TaskRowGenerations,
  taskId: string,
  transaction: SqliteTransactionState,
  at: number,
) {
  const mark = {
    epoch: cache.epoch,
    generation: cache.generations.get(taskId) ?? 0,
  }
  const committed = current(
    writtenInTransaction.get(transaction)?.get(taskId),
    mark,
  )
  bump(cache, [taskId], at)
  cache.committedAt.set(taskId, at)
  cache.unsettled.delete(taskId)
  if (
    committed === undefined ||
    cache.unsettledAll ||
    cache.epoch !== mark.epoch
  )
    return
  cache.rows.delete(taskId)
  cache.rows.set(taskId, {
    epoch: cache.epoch,
    generation: cache.generations.get(taskId) ?? 0,
    value: committed,
  })
  if (cache.rows.size > TASK_ROWS_KEPT) {
    const oldest = cache.rows.keys().next()
    if (oldest.done !== true) cache.rows.delete(oldest.value)
  }
}

export function taskRowsChanged(
  database: SqliteGatewayDatabaseService,
  taskIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    if (taskIds.length === 0) return
    const cache = generationsOf(database)
    const clock = writeClockOf(database)
    bump(cache, taskIds, clock.generation)
    const reader = yield* taskRowReaderOf(database)
    if (reader.kind !== "write") {
      for (const taskId of taskIds)
        cache.committedAt.set(taskId, clock.generation)
      return
    }
    for (const taskId of new Set(taskIds)) {
      cache.unsettled.add(taskId)
      const hook = `task-row-generations:${taskId}`
      yield* afterSqliteTransactionCommit(
        Effect.sync(() =>
          settledRow(cache, taskId, reader.transaction, clock.generation),
        ),
        database,
        hook,
      )
      yield* afterSqliteTransactionRollback(
        Effect.sync(() => {
          bump(cache, [taskId], clock.generation)
          cache.unsettled.delete(taskId)
        }),
        database,
        hook,
      )
    }
  })
}

export function taskRowRewritten(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  before: KeptTaskRow,
  next: (held: HeldTaskRow) => HeldTaskRow | undefined,
) {
  return Effect.gen(function* () {
    const cache = generationsOf(database)
    const unmoved =
      cache.epoch === before.mark.epoch &&
      (cache.generations.get(taskId) ?? 0) === before.mark.generation
    yield* taskRowsChanged(database, [taskId])
    const reader = yield* taskRowReaderOf(database)
    if (!unmoved || before.value === undefined || reader.kind === "snapshot")
      return
    const value = next(before.value)
    if (value === undefined) return
    keepTaskRow(
      database,
      taskId,
      keptTaskRow(database, taskId, reader).mark,
      value,
      reader,
    )
  })
}

export function everyTaskRowChanged(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const cache = generationsOf(database)
    const clock = writeClockOf(database)
    bump(cache, null, clock.generation)
    if ((yield* taskRowReaderOf(database)).kind !== "write") return
    cache.unsettledAll = true
    const settle = Effect.sync(() => {
      bump(cache, null, clock.generation)
      cache.unsettledAll = false
    })
    const hook = "task-row-generations:*"
    yield* afterSqliteTransactionCommit(settle, database, hook)
    yield* afterSqliteTransactionRollback(settle, database, hook)
  })
}

type KeptValue<A> = { readonly mark: TaskRowMark; readonly value: A }

type KeptTaskRowValue<A> = {
  readonly mark: TaskRowMark
  readonly value: A | undefined
}

export function taskRowValueFamily<A>(limits: {
  readonly entries: number
  readonly bytes: number
  readonly weigh: (value: A) => number
}) {
  const families = new Map<
    string,
    {
      readonly epoch: number
      readonly held: WeighedCache<string, KeptValue<A>>
    }
  >()
  const heldOf = (database: SqliteGatewayDatabaseService) => {
    const epoch = generationsOf(database).epoch
    const known = families.get(database.path)
    if (known !== undefined && known.epoch === epoch) return known.held
    const held = makeWeighedCache<string, KeptValue<A>>({
      entries: limits.entries,
      bytes: limits.bytes,
      weigh: (kept) => limits.weigh(kept.value),
    })
    families.set(database.path, { epoch, held })
    return held
  }
  const markOf = (database: SqliteGatewayDatabaseService, taskId: string) => {
    const cache = generationsOf(database)
    return {
      epoch: cache.epoch,
      generation: cache.generations.get(taskId) ?? 0,
    }
  }
  return {
    kept: (
      database: SqliteGatewayDatabaseService,
      taskId: string,
      reader: TaskRowReader,
    ): KeptTaskRowValue<A> => {
      const mark = markOf(database, taskId)
      const kept = heldOf(database).get(taskId)
      return {
        mark,
        value:
          kept !== undefined &&
          kept.mark.epoch === mark.epoch &&
          kept.mark.generation === mark.generation &&
          (reader.kind !== "snapshot" ||
            taskRowSeenAt(database, taskId, reader.openedAt))
            ? kept.value
            : undefined,
      }
    },
    keep: (
      database: SqliteGatewayDatabaseService,
      taskId: string,
      mark: TaskRowMark,
      value: A,
      reader: TaskRowReader,
    ) => {
      const cache = generationsOf(database)
      const now = markOf(database, taskId)
      if (
        reader.kind === "write" ||
        now.epoch !== mark.epoch ||
        now.generation !== mark.generation ||
        cache.unsettledAll ||
        cache.unsettled.has(taskId) ||
        (reader.kind === "snapshot" &&
          !taskRowSeenAt(database, taskId, reader.openedAt))
      )
        return
      heldOf(database).set(taskId, { mark, value })
    },
  }
}
