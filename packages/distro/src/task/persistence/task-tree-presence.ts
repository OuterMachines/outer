import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, gt, ne, sql } from "drizzle-orm"
import { Effect } from "effect"
import {
  pendingWritesReach,
  tableReadFamily,
} from "#outer/database/table-read-cache"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { writeClockOf } from "#outer/database/write-clock"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  taskRowEpoch,
  taskRowReaderOf,
} from "#outer/task/persistence/task-row-generations"

const TASK_TABLE = "outer_tasks"
const TREE_WRITES = [
  `${TASK_TABLE}:insert`,
  `${TASK_TABLE}:delete`,
  `${TASK_TABLE}:update:*`,
  `${TASK_TABLE}:update:parent_id`,
  `${TASK_TABLE}:update:root_id`,
]

function watchingTree(columns: ReadonlyArray<string>) {
  return (read: ReadonlySet<string>): ReadonlySet<string> =>
    new Set(
      [...read].flatMap((table) =>
        table === TASK_TABLE
          ? [
              ...TREE_WRITES,
              ...columns.map((column) => `${TASK_TABLE}:update:${column}`),
            ]
          : [table],
      ),
    )
}

const childrenHeld = tableReadFamily<boolean>(1024, watchingTree([]))
const othersHeld = tableReadFamily<boolean>(1024, watchingTree([]))
const requestsHeld = tableReadFamily<boolean>(
  1024,
  watchingTree(["definition_json"]),
)

export function hasChildTasks(
  database: SqliteGatewayDatabaseService,
  parentTaskId: string,
) {
  return childrenHeld(database).read(
    parentTaskId,
    "",
    database.db
      .select({ taskId: taskRows.taskId })
      .from(taskRows)
      .where(eq(taskRows.parentId, parentTaskId))
      .limit(1)
      .get()
      .pipe(Effect.map((row) => row !== undefined)),
  )
}

export function hasOtherTasksInTree(
  database: SqliteGatewayDatabaseService,
  input: { readonly rootId: string; readonly taskId: string },
) {
  return othersHeld(database).read(
    `${input.rootId}\u0000${input.taskId}`,
    "",
    database.db
      .select({ taskId: taskRows.taskId })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.rootId, input.rootId),
          ne(taskRows.taskId, input.taskId),
        ),
      )
      .limit(1)
      .get()
      .pipe(Effect.map((row) => row !== undefined)),
  )
}

export function hasRequestTasksInTree(
  database: SqliteGatewayDatabaseService,
  rootId: string,
) {
  return requestsHeld(database).read(
    rootId,
    "",
    database.db
      .select({ taskId: taskRows.taskId })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.rootId, rootId),
          sql`json_extract(${taskRows.definitionJson}, '$.external.kind') = 'request'`,
        ),
      )
      .limit(1)
      .get()
      .pipe(Effect.map((row) => row !== undefined)),
  )
}

const TREES_KEPT = 64

type KeptTreeTasks = {
  readonly epoch: number
  readonly at: number
  readonly through: number
  readonly taskIds: ReadonlyArray<string>
}

const keptTrees = new Map<string, Map<string, KeptTreeTasks>>()

function keptTreesOf(database: SqliteGatewayDatabaseService) {
  const known = keptTrees.get(database.path)
  if (known !== undefined) return known
  const made = new Map<string, KeptTreeTasks>()
  keptTrees.set(database.path, made)
  return made
}

export function treeTaskIds(
  database: SqliteGatewayDatabaseService,
  rootId: string,
) {
  return Effect.gen(function* () {
    const reader = yield* taskRowReaderOf(database)
    const epoch = taskRowEpoch(database)
    const trees = keptTreesOf(database)
    const held = trees.get(rootId)
    const usable =
      held !== undefined &&
      held.epoch === epoch &&
      (reader.kind !== "snapshot" ||
        (reader.openedAt !== undefined && held.at <= reader.openedAt))
    const through = usable ? held.through : 0
    const added = yield* database.db
      .select({
        taskId: taskRows.taskId,
        position: sql<number | bigint>`${taskRows}.rowid`,
      })
      .from(taskRows)
      .where(
        and(eq(taskRows.rootId, rootId), gt(sql`${taskRows}.rowid`, through)),
      )
      .all()
    const taskIds = [
      ...(usable ? held.taskIds : []),
      ...added.map((row) => row.taskId),
    ]
    const keep = (at: number) => {
      if (taskRowEpoch(database) !== epoch) return
      trees.delete(rootId)
      trees.set(rootId, {
        epoch,
        at,
        through: added.reduce(
          (highest, row) => Math.max(highest, Number(row.position)),
          through,
        ),
        taskIds,
      })
      for (const oldest of trees.keys()) {
        if (trees.size <= TREES_KEPT) break
        trees.delete(oldest)
      }
    }
    if (reader.kind === "write")
      yield* afterSqliteTransactionCommit(
        Effect.sync(() => keep(writeClockOf(database).generation)),
        database,
        `task-tree-ids:${rootId}`,
      )
    else if (
      reader.kind === "none" &&
      !pendingWritesReach(database, [TASK_TABLE])
    )
      keep(writeClockOf(database).generation)
    return taskIds
  })
}
