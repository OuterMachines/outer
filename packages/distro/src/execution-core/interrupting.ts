import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import {
  grantIsLive,
  onGrantLivenessChange,
} from "#outer/execution-core/record"

const interrupting = new Set<string>()
const interruptsEnded = new Set<() => void>()

const INTERRUPT_HAND_OFF_MILLIS = 250

export function whileInterrupting<A, E, R>(
  attemptId: string,
  interrupt: Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => interrupting.add(attemptId)),
    () => interrupt,
    () =>
      Effect.sync(() => {
        interrupting.delete(attemptId)
        for (const wake of interruptsEnded) wake()
      }),
  )
}

export function holdsLogin(attemptId: string) {
  return Effect.suspend(() =>
    interrupting.has(attemptId) ? Effect.succeed(true) : grantIsLive(attemptId),
  )
}

export function onLoginChange(
  database: SqliteGatewayDatabaseService,
  wake: () => void,
) {
  let handOff: ReturnType<typeof setTimeout> | undefined
  const afterHandOff = () => {
    if (handOff !== undefined) return
    handOff = setTimeout(() => {
      handOff = undefined
      wake()
    }, INTERRUPT_HAND_OFF_MILLIS)
    handOff.unref?.()
  }
  interruptsEnded.add(wake)
  const stopGrants = onGrantLivenessChange(database, afterHandOff)
  return () => {
    interruptsEnded.delete(wake)
    stopGrants()
    if (handOff !== undefined) clearTimeout(handOff)
  }
}
