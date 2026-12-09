import { Effect, Option, Semaphore } from "effect"

export type LiveApiAttempt = {
  readonly attemptId: string
}

type HeldApiGrant = {
  readonly grant: { readonly attemptId: string; readonly expiresAt: string }
}

export function liveAttemptApiGrants<
  Held extends HeldApiGrant,
  E,
  R,
  E2,
  R2,
>(input: {
  readonly live: Effect.Effect<Option.Option<LiveApiAttempt>, E, R>
  readonly mint: (
    live: LiveApiAttempt,
    at: string,
  ) => Effect.Effect<Held | undefined, E2, R2>
  readonly dispose: (held: Held) => Effect.Effect<void>
}) {
  return Effect.gen(function* () {
    const permit = yield* Semaphore.make(1)
    let held: Held | undefined
    const release = Effect.suspend(() => {
      const prior = held
      held = undefined
      return prior === undefined ? Effect.void : input.dispose(prior)
    })
    const current = (at: string) =>
      Semaphore.withPermit(
        permit,
        Effect.gen(function* () {
          const live = yield* input.live
          if (Option.isNone(live)) {
            yield* release
            return undefined
          }
          if (
            held !== undefined &&
            held.grant.attemptId === live.value.attemptId &&
            held.grant.expiresAt > at
          )
            return held
          yield* release
          held = yield* input.mint(live.value, at)
          return held
        }),
      )
    const existing = (at: string) =>
      Semaphore.withPermit(
        permit,
        Effect.gen(function* () {
          const live = yield* input.live
          return Option.isSome(live) &&
            held !== undefined &&
            held.grant.attemptId === live.value.attemptId &&
            held.grant.expiresAt > at
            ? held
            : undefined
        }),
      )
    return { current, existing, close: Semaphore.withPermit(permit, release) }
  })
}
