import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, sql, type SQLWrapper } from "drizzle-orm"
import { Effect } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { latestAttemptOutcome } from "#outer/task/persistence/starting-again"
import { hasChildTasks } from "#outer/task/persistence/task-tree-presence"

const recurringChild =
  sql<boolean>`${taskRows.standing} = 1 AND json_type(${taskRows.definitionJson}, '$.triggers') IS NOT NULL`.mapWith(
    Boolean,
  )

const openOwnedBy = (parentTaskId: string | SQLWrapper) =>
  sql`${taskRows.settlementJson} IS NULL AND json_type(${taskRows.definitionJson}, '$.external') IS NULL AND coalesce(${taskRows.detached}, 0) = 0 AND NOT exists (select 1 from json_each(${taskRows.dependsOnJson}) as gate where json_extract(gate.value, '$.taskId') = ${parentTaskId} and coalesce(json_extract(gate.value, '$.gate'), 'start') = 'start') AND (coalesce(${latestAttemptOutcome}, '') <> 'crashed' OR ${taskRows.status} = 'running') AND ${taskRows.status} <> 'done'`

function openOwnedChildren(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly parentTaskId: string
}) {
  return Effect.gen(function* () {
    if (!(yield* hasChildTasks(input.database, input.parentTaskId))) return []
    return yield* input.database.db
      .select({ taskId: taskRows.taskId, recurring: recurringChild })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.parentId, input.parentTaskId),
          openOwnedBy(input.parentTaskId),
        ),
      )
      .orderBy(taskRows.taskId)
      .all()
  })
}

const holdsItsParent = (parentTaskId: string | SQLWrapper) =>
  sql`${openOwnedBy(parentTaskId)} AND coalesce(json_extract(${taskRows.definitionJson}, '$.place.parentWorkspace'), '') <> ${parentTaskId}`

export function openHoldingChildren(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly parentTaskId: string
}) {
  return Effect.gen(function* () {
    if (!(yield* hasChildTasks(input.database, input.parentTaskId))) return []
    return yield* input.database.db
      .select({ taskId: taskRows.taskId, recurring: recurringChild })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.parentId, input.parentTaskId),
          holdsItsParent(input.parentTaskId),
        ),
      )
      .orderBy(taskRows.taskId)
      .all()
  })
}

export function openOwnedChildrenOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly parentTaskIds: ReadonlyArray<string>
}) {
  return input.database.db
    .select({
      parentId: taskRows.parentId,
      taskId: taskRows.taskId,
      recurring: recurringChild,
    })
    .from(taskRows)
    .where(
      and(
        inArray(taskRows.parentId, [...input.parentTaskIds]),
        holdsItsParent(taskRows.parentId),
      ),
    )
    .orderBy(taskRows.taskId)
    .all()
}

export function openOwnedChildTaskIds(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly parentTaskId: string
}) {
  return openOwnedChildren(input).pipe(
    Effect.map((rows) => rows.map((row) => row.taskId)),
  )
}

export function hasRunningCommandChildren(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly parentTaskId: string
}) {
  return Effect.gen(function* () {
    if (!(yield* hasChildTasks(input.database, input.parentTaskId)))
      return false
    const row = yield* input.database.db
      .select({ taskId: taskRows.taskId })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.parentId, input.parentTaskId),
          inArray(taskRows.status, ["waiting", "running"]),
          sql`${taskRows.settlementJson} IS NULL`,
          sql`json_extract(${taskRows.definitionJson}, '$.executor.kind') = 'program'`,
          sql`json_extract(${taskRows.definitionJson}, '$.executor.language') = 'shell'`,
          sql`json_extract(${taskRows.definitionJson}, '$.place.parentWorkspace') = ${input.parentTaskId}`,
        ),
      )
      .limit(1)
      .get()
    return row !== undefined
  })
}
