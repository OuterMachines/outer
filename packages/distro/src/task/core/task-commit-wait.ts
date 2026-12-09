import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, PubSub } from "effect"
import { openTaskCommitHub } from "#outer/task/persistence/task-commits"

export const watchTaskCommits = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) =>
  Effect.gen(function* () {
    const commits = yield* PubSub.subscribe(yield* openTaskCommitHub(database))
    return PubSub.take(commits).pipe(
      Effect.repeat({ until: (committed) => committed === taskId }),
      Effect.asVoid,
    )
  })
