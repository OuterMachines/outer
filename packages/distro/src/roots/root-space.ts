import { decodeSpaceRef } from "@outer/gate/contracts/space-refs"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Data, Effect } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import {
  cachedTaskPlace,
  cachedTaskSpaceId,
} from "#outer/task/persistence/task-space"
import { outerTaskErasures } from "#outer/database/task-erasure-schema"

export const rootRowWhere = (rootId: string) =>
  and(eq(taskRows.taskId, rootId), eq(taskRows.rootId, rootId))

export const isRootRow = eq(taskRows.taskId, taskRows.rootId)

export function subtreeOf(
  rows: ReadonlyArray<{
    readonly taskId: string
    readonly parentId: string | null
  }>,
  input: { readonly rootId: string; readonly taskId: string },
) {
  if (input.taskId === input.rootId)
    return new Set(rows.map((row) => row.taskId))
  const children = new Map<string, Array<string>>()
  for (const row of rows)
    if (row.parentId !== null)
      children.set(row.parentId, [
        ...(children.get(row.parentId) ?? []),
        row.taskId,
      ])
  const subtree = new Set<string>()
  const pending = rows.some((row) => row.taskId === input.taskId)
    ? [input.taskId]
    : []
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (subtree.has(next)) continue
    subtree.add(next)
    pending.push(...(children.get(next) ?? []))
  }
  return subtree
}

export const subtreeTaskIds = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
  readonly taskId: string
}) =>
  input.database.db
    .select({ taskId: taskRows.taskId, parentId: taskRows.parentId })
    .from(taskRows)
    .where(eq(taskRows.rootId, input.rootId))
    .all()
    .pipe(Effect.map((rows) => subtreeOf(rows, input)))

export const erasedTaskIds = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
}) =>
  input.database.db
    .select({ taskId: outerTaskErasures.taskId })
    .from(outerTaskErasures)
    .where(eq(outerTaskErasures.rootId, input.rootId))
    .all()
    .pipe(Effect.map((rows) => new Set(rows.map((row) => row.taskId))))

export const readTaskPlace = (taskId: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select({
        taskId: taskRows.taskId,
        rootId: taskRows.rootId,
        spaceId: taskRows.spaceId,
      })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
  })

export class RootSpaceMissingError extends Data.TaggedError(
  "RootSpaceMissingError",
)<{
  readonly rootId: string
  readonly message: string
}> {}

export const readRootSpaceId = (rootId: string) =>
  Effect.gen(function* () {
    const held = yield* cachedTaskRow(yield* SqliteGatewayDatabase, rootId)
    return held === undefined || held.row.rootId !== rootId
      ? undefined
      : { spaceId: held.row.spaceId }
  })

export const requireRootSpace = (rootId: string) =>
  Effect.gen(function* () {
    const row = yield* readRootSpaceId(rootId)
    if (!row)
      return yield* Effect.fail(
        new RootSpaceMissingError({
          rootId,
          message: `root Task ${rootId} is not recorded, so it has no Space.`,
        }),
      )
    return decodeSpaceRef({ spaceId: row.spaceId })
  })

export const readTaskSpaceId = (input: {
  readonly taskId: string
  readonly rootId?: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    if (input.rootId === undefined) {
      const spaceId = yield* cachedTaskSpaceId(database, input.taskId)
      return spaceId === undefined ? undefined : { spaceId }
    }
    const place = yield* cachedTaskPlace(database, input.taskId)
    return place?.rootId === input.rootId
      ? { spaceId: place.spaceId }
      : undefined
  })

export class TaskSpaceMissingError extends Data.TaggedError(
  "TaskSpaceMissingError",
)<{
  readonly taskId: string
  readonly message: string
}> {}

export const requireTaskSpace = (taskId: string) =>
  Effect.gen(function* () {
    const row = yield* readTaskSpaceId({ taskId })
    if (!row)
      return yield* new TaskSpaceMissingError({
        taskId,
        message: `Task ${taskId} is not recorded, so it has no Space.`,
      })
    return decodeSpaceRef({ spaceId: row.spaceId })
  })
