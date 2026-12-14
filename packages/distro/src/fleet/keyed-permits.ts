import { type Duration, Effect, Option, Semaphore } from "effect"

type KeyedPermits = {
  readonly withPermit: <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly withPermitIfAvailable: <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E, R>
  readonly withPermitWithin: <A, E, R>(
    key: string,
    within: Duration.Input,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E, R>
  readonly liveKeys: () => ReadonlyArray<string>
}

type Entry = {
  readonly semaphore: Semaphore.Semaphore
  users: number
}

export const makeKeyedPermits = (): KeyedPermits => {
  const locks = new Map<string, Entry>()
  const using = <A, E, R>(
    key: string,
    use: (semaphore: Semaphore.Semaphore) => Effect.Effect<A, E, R>,
  ) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = locks.get(key) ?? {
          semaphore: Semaphore.makeUnsafe(1),
          users: 0,
        }
        entry.users += 1
        locks.set(key, entry)
        return entry
      }),
      (entry) => use(entry.semaphore),
      (entry) =>
        Effect.sync(() => {
          entry.users -= 1
          if (entry.users === 0 && locks.get(key) === entry) locks.delete(key)
        }),
    )
  return {
    withPermit: (key, effect) =>
      using(key, (semaphore) => semaphore.withPermit(effect)),
    withPermitIfAvailable: (key, effect) =>
      using(key, (semaphore) => semaphore.withPermitsIfAvailable(1)(effect)),
    withPermitWithin: (key, within, effect) =>
      using(key, (semaphore) =>
        Effect.scoped(
          semaphore.takeScoped(1).pipe(
            Effect.timeoutOption(within),
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.succeedNone,
                onSome: () => Effect.map(effect, Option.some),
              }),
            ),
          ),
        ),
      ),
    liveKeys: () => [...locks.keys()],
  }
}
