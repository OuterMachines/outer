import { Clock, Deferred, Effect, Queue } from "effect"
import type { LeadChannelOffer } from "@outer/gate/contracts/lead-channel"

export type Traffic = "control" | "interactive" | "bulk" | "background"
export const trafficOf = (
  offer: LeadChannelOffer,
  bytes: number,
  background = false,
): Traffic =>
  background || offer === "history"
    ? "background"
    : offer === "content" || bytes > 8192
      ? "bulk"
      : "interactive"

type Waiter = {
  peer: string
  bytes: number
  lane: Traffic
  grant: Deferred.Deferred<void>
}

const slots: readonly Traffic[] = [
  "control",
  "interactive",
  "interactive",
  "bulk",
  "interactive",
  "bulk",
  "background",
]
const MiB = 1024 * 1024

export const makeEgress = Effect.gen(function* () {
  const wake = yield* Queue.dropping<true>(1)
  const byLane = new Map<Traffic, Map<string, Set<Waiter>>>()
  const used = new Map<string, number>()
  let total = 0
  let index = 0
  const room = (entry: Waiter) => {
    const extra =
      entry.lane === "control" ? 4 : entry.lane === "interactive" ? 2 : 0
    return (
      total + entry.bytes <= (64 + extra * 4) * MiB &&
      (used.get(entry.peer) ?? 0) + entry.bytes <= (8 + extra) * MiB
    )
  }
  const next = () => {
    for (let n = 0; n < slots.length; n++) {
      const lane = slots[index]
      index = (index + 1) % slots.length
      if (!lane) continue
      const peers = byLane.get(lane)
      if (!peers) continue
      for (const [peer, waiting] of peers) {
        const entry = waiting.values().next().value
        if (!entry || !room(entry)) continue
        waiting.delete(entry)
        peers.delete(peer)
        if (waiting.size) peers.set(peer, waiting)
        total += entry.bytes
        used.set(peer, (used.get(peer) ?? 0) + entry.bytes)
        return entry
      }
    }
    return undefined
  }
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* () {
        yield* Queue.take(wake)
        for (;;) {
          const job = next()
          if (!job) break
          yield* Deferred.succeed(job.grant, undefined)
          yield* Effect.yieldNow
        }
      }),
    ),
  )
  const reserve = <E>(
    peer: string,
    lane: Traffic,
    bytes: number,
    closed?: Deferred.Deferred<void, E>,
  ) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const start = yield* Clock.currentTimeMillis
        const grant = yield* Deferred.make<void>()
        const entry = { peer, lane, bytes, grant }
        const peers = byLane.get(lane) ?? new Map<string, Set<Waiter>>()
        const waiting = peers.get(peer) ?? new Set<Waiter>()
        waiting.add(entry)
        peers.set(peer, waiting)
        byLane.set(lane, peers)
        Queue.offerUnsafe(wake, true)
        let released = false
        const release = () => {
          if (released) return
          released = true
          if (waiting.delete(entry)) {
            if (!waiting.size && peers.get(peer) === waiting) peers.delete(peer)
          } else {
            const left = (used.get(peer) ?? 0) - bytes
            if (left > 0) used.set(peer, left)
            else used.delete(peer)
            total -= bytes
          }
          Queue.offerUnsafe(wake, true)
        }
        const wait = Deferred.await(grant)
        yield* restore(
          closed
            ? Effect.raceFirst(wait, Deferred.await(closed).pipe(Effect.ignore))
            : wait,
        ).pipe(Effect.onInterrupt(() => Effect.sync(release)))
        return {
          release,
          ms: Math.max(0, (yield* Clock.currentTimeMillis) - start),
        }
      }),
    )
  return { reserve }
})
export type ChannelEgress = Effect.Success<typeof makeEgress>
