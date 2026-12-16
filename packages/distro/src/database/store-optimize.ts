import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"

const STORE_OPTIMIZE_INTERVAL = "4 hours"

export const startStoreOptimize = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  if (database.path === ":memory:" || database.path === "") return
  yield* database.db
    .run(sql`PRAGMA optimize = 0x10002`)
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "The Gateway's SQLite query statistics could not be initialized.",
          { databasePath: database.path, cause },
        ),
      ),
    )
  yield* Effect.sleep(STORE_OPTIMIZE_INTERVAL).pipe(
    Effect.andThen(
      database.db
        .run(sql`PRAGMA optimize`)
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "The Gateway's SQLite query statistics could not be refreshed.",
              { databasePath: database.path, cause },
            ),
          ),
        ),
    ),
    Effect.forever,
  )
}).pipe(afterGatewayStarted, Effect.forkScoped)
