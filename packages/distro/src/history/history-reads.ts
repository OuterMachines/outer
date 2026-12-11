import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { inArray, sql } from "drizzle-orm"
import { Effect } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  inheritedReadRestriction,
  recordTaskRead,
  taskReadRestriction,
} from "#outer/task/core/read-restriction"
import { combineReadRestrictions } from "#outer/task/core/read-restriction-record"

type HistoryReader = {
  readonly taskId: string
  readonly identity: { readonly spaceId: string }
}

export function recordHistoryTasksRead(input: {
  readonly reader: HistoryReader
  readonly taskIds: ReadonlyArray<string>
  readonly processorId?: string
}) {
  return Effect.gen(function* () {
    if (input.taskIds.length === 0) return
    const { added } = yield* inheritedReadRestriction({
      taskId: input.reader.taskId,
      spaceId: input.reader.identity.spaceId,
      fromTaskIds: input.taskIds,
    })
    yield* recordTaskRead({
      taskId: input.reader.taskId,
      spaceIds: added,
      ...(input.processorId === undefined
        ? {}
        : { processorId: input.processorId }),
    })
  })
}

export function recordHistorySpacesRead(input: {
  readonly reader: HistoryReader
  readonly spaceIds: ReadonlyArray<string>
  readonly processorId?: string
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const carried = yield* db
      .selectDistinct({
        spaceId: sql<string>`restricted.value`,
      })
      .from(
        sql`${taskRows}, json_each(${taskRows.readRestrictionJson}) AS restricted`,
      )
      .where(inArray(taskRows.spaceId, [...input.spaceIds]))
      .all()
    const held = new Set([
      input.reader.identity.spaceId,
      ...(yield* taskReadRestriction(input.reader.taskId)),
    ])
    const added = combineReadRestrictions(
      input.spaceIds,
      carried.map((row) => row.spaceId),
    ).filter((spaceId) => !held.has(spaceId))
    yield* recordTaskRead({
      taskId: input.reader.taskId,
      spaceIds: added,
      ...(input.processorId === undefined
        ? {}
        : { processorId: input.processorId }),
    })
  })
}
