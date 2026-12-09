import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Deferred, Effect } from "effect"

const completions = new WeakMap<object, Deferred.Deferred<void>>()

export const serverSetupCompletedOf = (
  database: SqliteGatewayDatabaseService,
) =>
  Effect.sync(() => {
    const held = completions.get(database.db)
    if (held !== undefined) return held
    const completed = Deferred.makeUnsafe<void>()
    completions.set(database.db, completed)
    return completed
  })

export const announceServerSetupCompleted = (
  database: SqliteGatewayDatabaseService,
) =>
  serverSetupCompletedOf(database).pipe(
    Effect.flatMap((completed) => Deferred.succeed(completed, undefined)),
    Effect.asVoid,
  )
