import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"

const revisions = new WeakMap<object, number>()

export function managedPolicyRevision(database: SqliteGatewayDatabaseService) {
  return revisions.get(database.db) ?? 0
}

export function bumpManagedPolicyRevision(
  database: SqliteGatewayDatabaseService,
) {
  return afterSqliteTransactionCommit(
    Effect.sync(() => {
      revisions.set(database.db, managedPolicyRevision(database) + 1)
    }),
    database,
    "managed-policy-revision",
  )
}
