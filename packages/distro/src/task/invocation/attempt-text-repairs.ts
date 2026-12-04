import { Effect } from "effect"

export type TextRepairOrigin = "harness" | "api" | "plugin"

export type AttemptTextRepairs = Readonly<Record<TextRepairOrigin, number>>

const ATTEMPTS_KEPT = 256
const NONE = { harness: 0, api: 0, plugin: 0 } satisfies AttemptTextRepairs
const repairs = new Map<string, AttemptTextRepairs>()

export function noteAttemptTextRepaired(
  attemptId: string,
  origin: TextRepairOrigin,
  characters: number,
) {
  return Effect.sync(() => {
    if (characters <= 0) return
    const held = repairs.get(attemptId) ?? NONE
    repairs.delete(attemptId)
    repairs.set(attemptId, { ...held, [origin]: held[origin] + characters })
    if (repairs.size <= ATTEMPTS_KEPT) return
    const oldest = repairs.keys().next()
    if (oldest.done !== true) repairs.delete(oldest.value)
  })
}

export function attemptTextRepairs(attemptId: string): AttemptTextRepairs {
  return repairs.get(attemptId) ?? NONE
}

export function forgetAttemptTextRepairs(attemptId: string) {
  return Effect.sync(() => {
    repairs.delete(attemptId)
  })
}
