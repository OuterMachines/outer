import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import {
  reviseSpaceProjection,
  type SpaceProjectionChangeScope,
} from "#outer/spaces/services/space-projection-cache"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"

export function reviseProjectionData(scope: SpaceProjectionChangeScope) {
  return Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const revise = Effect.sync(() => {
      reviseSpaceProjection(scope)
    })
    return yield* Option.isSome(database)
      ? afterSqliteTransactionCommit(
          revise,
          database.value,
          JSON.stringify(["space-projection-revision", scope]),
        )
      : revise
  })
}
