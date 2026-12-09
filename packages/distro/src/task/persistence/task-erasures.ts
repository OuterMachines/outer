import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, PubSub } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"

const taskErasureHubs = new WeakMap<
  object,
  PubSub.PubSub<ReadonlyArray<string>>
>()

export function openTaskErasureHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = taskErasureHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<ReadonlyArray<string>>()
    const raced = taskErasureHubs.get(database.db)
    if (raced !== undefined) return raced
    taskErasureHubs.set(database.db, hub)
    return hub
  })
}

export function announceTaskErasure(
  database: SqliteGatewayDatabaseService,
  taskIds: ReadonlyArray<string>,
) {
  const hub = taskErasureHubs.get(database.db)
  if (hub === undefined || taskIds.length === 0) return Effect.void
  return afterSqliteTransactionCommit(
    PubSub.publish(hub, taskIds).pipe(Effect.asVoid),
    database,
    `tasks-erased:${taskIds.join(",")}`,
  )
}
