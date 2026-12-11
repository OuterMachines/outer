import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq, sql } from "drizzle-orm"
import { Effect } from "effect"
import { taskTurnIds } from "#outer/conversation/conversation-reader"
import { queueInput, storeFailure } from "#outer/execution-core/rows"
import { taskRows } from "#outer/execution-core/task-row-schema"

export function queueOpeningTurn(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const task = yield* database.db
      .select({
        spaceId: taskRows.spaceId,
        hasTriggers:
          sql<boolean>`json_type(${taskRows.definitionJson}, '$.triggers') = 'array' AND json_array_length(${taskRows.definitionJson}, '$.triggers') > 0`.mapWith(
            Boolean,
          ),
      })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
      .pipe(
        Effect.mapError(storeFailure("The created Task could not be read.")),
      )
    if (task === undefined || task.hasTriggers) return
    const turns = yield* taskTurnIds({
      database,
      spaceId: task.spaceId,
      taskId,
      restored: undefined,
    }).pipe(
      Effect.mapError(
        storeFailure("The created Task's opening turn could not be read."),
      ),
    )
    const opening = turns[0]
    if (opening === undefined) return
    yield* queueInput({
      taskId,
      input: { kind: "turn", ref: opening.turnId },
      meantFor: null,
    })
  })
}
