import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, PubSub } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"

export type SupersededTurn = {
  readonly taskId: string
  readonly turnId: string
  readonly entryId: string
}

const supersededTurnHubs = new WeakMap<object, PubSub.PubSub<SupersededTurn>>()

export function openSupersededTurnHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = supersededTurnHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<SupersededTurn>()
    const raced = supersededTurnHubs.get(database.db)
    if (raced !== undefined) return raced
    supersededTurnHubs.set(database.db, hub)
    return hub
  })
}

export function announceSupersededTurn(
  database: SqliteGatewayDatabaseService,
  turn: SupersededTurn,
) {
  const hub = supersededTurnHubs.get(database.db)
  if (hub === undefined) return Effect.void
  return afterSqliteTransactionCommit(
    PubSub.publish(hub, turn).pipe(Effect.asVoid),
    database,
    `turn-superseded:${turn.entryId}`,
  )
}
