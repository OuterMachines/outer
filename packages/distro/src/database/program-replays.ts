import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { inArray } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerProgramReplayCalls,
  outerProgramReplays,
} from "#outer/database/tool-program-lifecycle-tables"

export function forgetProgramReplays(
  database: SqliteGatewayDatabaseService,
  attemptIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    if (attemptIds.length === 0) return
    const held = yield* database.db
      .delete(outerProgramReplays)
      .where(inArray(outerProgramReplays.attemptId, [...attemptIds]))
      .returning({ taskId: outerProgramReplays.taskId })
      .all()
    if (held.length === 0) return
    yield* database.db
      .delete(outerProgramReplayCalls)
      .where(
        inArray(
          outerProgramReplayCalls.taskId,
          held.map((row) => row.taskId),
        ),
      )
      .run()
  })
}
