import { Deferred, Effect, Ref } from "effect"

export function makeIdleShutdownGate() {
  return Effect.gen(function* () {
    const state = yield* Ref.make({
      active: 0,
      closed: false,
      reopened: yield* Deferred.make<void>(),
    })
    const enter: Effect.Effect<void> = Effect.suspend(() =>
      Ref.modify(state, (current) =>
        current.closed
          ? [current.reopened, current]
          : [null, { ...current, active: current.active + 1 }],
      ).pipe(
        Effect.flatMap((waiting) =>
          waiting === null
            ? Effect.void
            : Deferred.await(waiting).pipe(
                Effect.interruptible,
                Effect.andThen(enter),
              ),
        ),
      ),
    )
    const withAttempt = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        enter,
        () => effect,
        () =>
          Ref.update(state, (current) => ({
            ...current,
            active: current.active - 1,
          })),
      )
    const tryClose = <E, R>(isBusy: Effect.Effect<boolean, E, R>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const claimed = yield* Ref.modify(state, (current) =>
            current.closed || current.active > 0
              ? [false, current]
              : [true, { ...current, closed: true }],
          )
          if (!claimed) return false
          let keepClosed = false
          return yield* restore(isBusy).pipe(
            Effect.map((busy) => {
              keepClosed = !busy
              return !busy
            }),
            Effect.ensuring(
              Effect.gen(function* () {
                if (keepClosed) return
                const next = yield* Deferred.make<void>()
                const waiting = yield* Ref.modify(state, (current) => [
                  current.reopened,
                  { ...current, closed: false, reopened: next },
                ])
                yield* Deferred.succeed(waiting, undefined)
              }),
            ),
          )
        }),
      )
    return { withAttempt, tryClose }
  })
}
