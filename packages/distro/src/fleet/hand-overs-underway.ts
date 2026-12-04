import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Clock, Deferred, Effect, Exit } from "effect"

const HAND_OVER_WAIT_MILLIS = 5_000

type HandOver = {
  readonly probed: Deferred.Deferred<void>
  readonly admitted: Deferred.Deferred<void>
  readonly until: number
}

const handOversByDatabase = new WeakMap<object, Map<string, HandOver>>()

function settle(handOver: HandOver) {
  Deferred.doneUnsafe(handOver.probed, Exit.void)
  Deferred.doneUnsafe(handOver.admitted, Exit.void)
}

function handOversOf(database: SqliteGatewayDatabaseService, now: number) {
  const held =
    handOversByDatabase.get(database.db) ?? new Map<string, HandOver>()
  for (const [taskId, handOver] of held)
    if (handOver.until <= now) {
      held.delete(taskId)
      settle(handOver)
    }
  handOversByDatabase.set(database.db, held)
  return held
}

function handOverOf(
  held: Map<string, HandOver>,
  taskId: string,
  until: number,
) {
  const prior = held.get(taskId)
  const handOver = {
    probed: prior?.probed ?? Deferred.makeUnsafe<void>(),
    admitted: prior?.admitted ?? Deferred.makeUnsafe<void>(),
    until: Math.max(prior?.until ?? 0, until),
  }
  held.set(taskId, handOver)
  return handOver
}

export function handOverExpected(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const handOver = handOverOf(
        handOversOf(database, now),
        taskId,
        now + HAND_OVER_WAIT_MILLIS,
      )
      Deferred.doneUnsafe(handOver.probed, Exit.void)
    }),
  )
}

export function handOverAdmitted(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.sync(() => {
    const held = handOversByDatabase.get(database.db)
    const handOver = held?.get(taskId)
    if (handOver === undefined) return
    held?.delete(taskId)
    settle(handOver)
  })
}
