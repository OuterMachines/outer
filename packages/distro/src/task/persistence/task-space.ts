import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import {
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  taskRowEpoch,
  taskRowReaderOf,
} from "#outer/task/persistence/task-row-generations"

const TASK_SPACE_CACHE_SIZE = 4_096

type TaskPlace = {
  readonly spaceId: string
  readonly rootId: string
}

const taskPlaces = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Map<string, TaskPlace>
>()

const placesInWrites = new WeakMap<
  SqliteTransactionState,
  Map<string, TaskPlace>
>()

function placesInWrite(state: SqliteTransactionState) {
  const held = placesInWrites.get(state)
  if (held !== undefined) return held
  const made = new Map<string, TaskPlace>()
  placesInWrites.set(state, made)
  return made
}

function taskPlacesOf(database: SqliteGatewayDatabaseService) {
  const held = taskPlaces.get(database.db)
  if (held !== undefined) return held
  const made = new Map<string, TaskPlace>()
  taskPlaces.set(database.db, made)
  return made
}

type RootOwner = {
  readonly rootId: string
  readonly ownerKind: string
  readonly ownerId: string
}

const rootOwners = new Map<
  string,
  Map<string, { readonly epoch: number; readonly owner: RootOwner }>
>()

function rootOwnersOf(database: SqliteGatewayDatabaseService) {
  const held = rootOwners.get(database.path)
  if (held !== undefined) return held
  const made = new Map<
    string,
    { readonly epoch: number; readonly owner: RootOwner }
  >()
  rootOwners.set(database.path, made)
  return made
}

export function forgetTaskSpaces(database: SqliteGatewayDatabaseService) {
  taskPlacesOf(database).clear()
  rootOwnersOf(database).clear()
}

export function cachedRootOwner<E>(
  database: SqliteGatewayDatabaseService,
  rootId: string,
  read: Effect.Effect<RootOwner | undefined, E>,
) {
  return Effect.gen(function* () {
    const known = rootOwnersOf(database)
    const epoch = taskRowEpoch(database)
    const held = known.get(rootId)
    if (held !== undefined && held.epoch === epoch) return held.owner
    const owner = yield* read
    if (owner === undefined || taskRowEpoch(database) !== epoch) return owner
    if ((yield* taskRowReaderOf(database)).kind !== "none") return owner
    if (known.size >= TASK_SPACE_CACHE_SIZE) known.clear()
    known.set(rootId, { epoch, owner })
    return owner
  })
}

export function cachedTaskPlace(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.gen(function* () {
    const known = taskPlacesOf(database)
    const held = known.get(taskId)
    if (held !== undefined) return held
    const active = yield* SqliteTransactionContext
    const writing =
      Option.isSome(active) &&
      active.value.database === database.db &&
      !active.value.readOnly
        ? placesInWrite(active.value)
        : undefined
    const written = writing?.get(taskId)
    if (written !== undefined) return written
    const row = yield* database.db
      .select({ spaceId: taskRows.spaceId, rootId: taskRows.rootId })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
    if (row === undefined) return undefined
    if (writing !== undefined) {
      writing.set(taskId, row)
      return row
    }
    if (known.size >= TASK_SPACE_CACHE_SIZE) known.clear()
    known.set(taskId, row)
    return row
  })
}

export function rememberTaskPlaces(
  database: SqliteGatewayDatabaseService,
  places: ReadonlyArray<TaskPlace & { readonly taskId: string }>,
) {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    if (
      Option.isSome(active) &&
      active.value.database === database.db &&
      !active.value.readOnly
    )
      return
    const known = taskPlacesOf(database)
    for (const { taskId, spaceId, rootId } of places) {
      if (known.size >= TASK_SPACE_CACHE_SIZE) known.clear()
      known.set(taskId, { spaceId, rootId })
    }
  })
}

export function cachedTaskSpaceId(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.map(
    cachedTaskPlace(database, taskId),
    (place) => place?.spaceId,
  )
}
