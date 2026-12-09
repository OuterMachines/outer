import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import { Effect, PubSub } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"

type HistoryStale = {
  readonly taskIds: ReadonlyArray<string>
  readonly content: ReadonlyArray<string> | "all"
}

const staleHubs = new WeakMap<object, PubSub.PubSub<HistoryStale>>()

export function openHistoryStaleHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = staleHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<HistoryStale>()
    const raced = staleHubs.get(database.db)
    if (raced !== undefined) return raced
    staleHubs.set(database.db, hub)
    return hub
  })
}

export function announceHistoryStale(
  database: SqliteGatewayDatabaseService,
  stale: HistoryStale,
) {
  const hub = staleHubs.get(database.db)
  if (hub === undefined || stale.taskIds.length === 0) return Effect.void
  return afterSqliteTransactionCommit(
    PubSub.publish(hub, stale).pipe(Effect.asVoid),
    database,
    `history-stale:${stale.taskIds.join(",")}:${stale.content === "all" ? "all" : stale.content.join(",")}`,
  )
}

function historyRefsOf(task: StoredTask) {
  return canonicalJson({
    goalRef: task.goalRef,
    metadata: task.metadata ?? null,
  })
}

export function taskHistoryChanged(held: StoredTask, next: StoredTask) {
  return (
    (held.title ?? null) !== (next.title ?? null) ||
    (held.settlement?.terminalOutcome?.summary ?? null) !==
      (next.settlement?.terminalOutcome?.summary ?? null) ||
    (held.currentRevision?.settlement.terminalOutcome?.summary ?? null) !==
      (next.currentRevision?.settlement.terminalOutcome?.summary ?? null) ||
    (held.currentOutputId ?? null) !== (next.currentOutputId ?? null) ||
    historyRefsOf(held) !== historyRefsOf(next)
  )
}
