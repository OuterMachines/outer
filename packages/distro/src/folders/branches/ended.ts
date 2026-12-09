import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { carryArrivals, dropArrivalsOf } from "#outer/folders/branches/arrivals"
import { dropLandingsOf } from "#outer/folders/branches/landings"
import { taskBranchLandings } from "#outer/folders/branches/schema"

export function dropTaskBranches(taskId: string) {
  return dropArrivalsOf(taskId).pipe(Effect.andThen(dropLandingsOf(taskId)))
}

export function carryTaskBranches(input: {
  readonly from: string
  readonly to: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* carryArrivals(input)
    yield* database.db
      .update(taskBranchLandings)
      .set({ taskId: input.to })
      .where(eq(taskBranchLandings.taskId, input.from))
      .run()
  })
}
