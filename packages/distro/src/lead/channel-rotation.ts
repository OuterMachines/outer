import { Clock, Effect, Exit, Scope } from "effect"
import type {
  LeadChannel,
  LeadChannelEndpoint,
} from "#outer/lead/lead-channel-end"

const rank = (channel: LeadChannel) => {
  const view = channel.snapshot()
  if (view.transport === "direct") return view.route === "local" ? 0 : 1
  return view.transport === "relay" ? 2 : 3
}

export const channelRotation = <
  Link extends {
    readonly channel: LeadChannel
    readonly scope: Scope.Closeable
  },
>(
  endpoint: LeadChannelEndpoint["Service"],
  links: Map<string, Link>,
  retired: Set<Link>,
  scope: Scope.Scope,
) => {
  const attempts = new WeakMap<
    Link,
    {
      revision: number
      rank: number
      at: number
      interval: number
    }
  >()
  const pending = new Set<string>()
  return <E>(key: string, link: Link, replacement: Effect.Effect<Link, E>) =>
    Effect.gen(function* () {
      const before = rank(link.channel)
      if (before === 3 || pending.has(key)) return
      const now = yield* Clock.currentTimeMillis
      const revision = endpoint.networkRevision()
      const last = attempts.get(link)
      const same = last && revision === last.revision && before === last.rank
      if (same && now - last.at < last.interval) return
      const interval =
        before === 2 ? Math.min(15000, same ? last.interval * 3 : 1500) : 15000
      const release = endpoint.probe(link.channel, now)
      if (!release) return
      attempts.set(link, { revision, rank: before, at: now, interval })
      pending.add(key)
      yield* link.channel.canImprove.pipe(
        Effect.flatMap((allowed) => (allowed ? replacement : Effect.interrupt)),
        Effect.flatMap((fresh) =>
          Effect.gen(function* () {
            if (
              links.get(key) !== link ||
              rank(fresh.channel) === 3 ||
              link.channel.snapshot().route ===
                fresh.channel.snapshot().route ||
              (rank(link.channel) !== 2 &&
                endpoint.rank(fresh.channel) >=
                  0.8 * endpoint.rank(link.channel))
            ) {
              yield* Scope.close(fresh.scope, Exit.void)
              return
            }
            attempts.set(fresh, {
              revision,
              rank: rank(fresh.channel),
              at: now,
              interval: 15000,
            })
            links.set(key, fresh)
            retired.add(link)
          }),
        ),
        Effect.ignore,
        Effect.ensuring(
          Effect.sync(() => {
            pending.delete(key)
            release()
          }),
        ),
        Effect.forkIn(scope),
      )
    })
}
