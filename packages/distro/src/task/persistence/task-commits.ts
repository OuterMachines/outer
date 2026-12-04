import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, PubSub } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"

const taskCommitHubs = new WeakMap<object, PubSub.PubSub<string>>()

export function openTaskCommitHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = taskCommitHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<string>()
    const raced = taskCommitHubs.get(database.db)
    if (raced !== undefined) return raced
    taskCommitHubs.set(database.db, hub)
    return hub
  })
}

export function announceTaskCommit(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  const hub = taskCommitHubs.get(database.db)
  if (hub === undefined) return Effect.void
  return afterSqliteTransactionCommit(
    PubSub.publish(hub, taskId).pipe(Effect.asVoid),
    database,
    `task-committed:${taskId}`,
  )
}
