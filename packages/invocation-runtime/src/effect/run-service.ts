import { type Effect, Layer, ManagedRuntime } from "effect"

const sharedMemoMap = Layer.makeMemoMapUnsafe()

export function makeRuntime<R, E>(layer: Layer.Layer<R, E>) {
  let runtime: ManagedRuntime.ManagedRuntime<R, E> | undefined

  const getRuntime = () =>
    (runtime ??= ManagedRuntime.make(layer, {
      memoMap: sharedMemoMap,
    }))

  return {
    dispose: () => getRuntime().dispose(),
    runSync: <A, Err>(effect: Effect.Effect<A, Err, R>) =>
      getRuntime().runSync(effect),
    runPromise: <A, Err>(
      effect: Effect.Effect<A, Err, R>,
      options?: Effect.RunOptions,
    ) => getRuntime().runPromise(effect, options),
    runPromiseExit: <A, Err>(
      effect: Effect.Effect<A, Err, R>,
      options?: Effect.RunOptions,
    ) => getRuntime().runPromiseExit(effect, options),
    runFork: <A, Err>(effect: Effect.Effect<A, Err, R>) =>
      getRuntime().runFork(effect),
    runCallback: <A, Err>(effect: Effect.Effect<A, Err, R>) =>
      getRuntime().runCallback(effect),
  }
}
