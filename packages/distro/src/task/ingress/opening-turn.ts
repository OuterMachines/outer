import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { taskTurnIds } from "#outer/conversation/conversation-reader"
import { queueInput, storeFailure } from "#outer/execution-core/rows"
import { taskRows } from "#outer/execution-core/task-row-schema"

export function queueOpeningTurn(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const task = yield* database.db
      .select({ spaceId: taskRows.spaceId })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
      .pipe(
        Effect.mapError(storeFailure("The created Task could not be read.")),
      )
    if (task === undefined) return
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
