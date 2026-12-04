const PEER_RETRY_FIRST_MILLIS = 30_000
const PEER_RETRY_LAST_MILLIS = 600_000

type PeerRetryHeld = {
  readonly since: number
  readonly failedAt: number
  readonly retryAt: number
  readonly gap: number
}

type PeerRetryFailure = PeerRetryHeld & { readonly widened: boolean }

export function makePeerRetries() {
  const held = new Map<string, PeerRetryHeld>()
  return {
    due: (pairId: string, now: number, answeredAt: number | null) => {
      const prior = held.get(pairId)
      return (
        prior === undefined ||
        prior.retryAt <= now ||
        (answeredAt ?? Number.NEGATIVE_INFINITY) > prior.failedAt
      )
    },
    failed: (pairId: string, now: number): PeerRetryFailure => {
      const prior = held.get(pairId)
      const gap =
        prior === undefined
          ? PEER_RETRY_FIRST_MILLIS
          : Math.min(prior.gap * 2, PEER_RETRY_LAST_MILLIS)
      const next = {
        since: prior?.since ?? now,
        failedAt: now,
        retryAt: now + gap,
        gap,
      }
      held.set(pairId, next)
      return { ...next, widened: prior?.gap !== gap }
    },
    succeeded: (pairId: string) => held.delete(pairId),
    held: (pairId: string) => held.get(pairId),
    waiting: (now: number, answeredAt: (pairId: string) => number | null) =>
      [...held].flatMap(([pairId, prior]) =>
        prior.retryAt > now &&
        (answeredAt(pairId) ?? Number.NEGATIVE_INFINITY) <= prior.failedAt
          ? [pairId]
          : [],
      ),
    keepOnly: (pairIds: ReadonlySet<string>) => {
      for (const pairId of held.keys())
        if (!pairIds.has(pairId)) held.delete(pairId)
    },
    dueAt: () => {
      const due = Math.min(...[...held.values()].map((prior) => prior.retryAt))
      return Number.isFinite(due) ? due : null
    },
  }
}

export type PeerRetries = ReturnType<typeof makePeerRetries>
