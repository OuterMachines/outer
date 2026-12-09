import { Context, Deferred, type Duration, Effect } from "effect"

const GatewayStarted = Context.Reference<Deferred.Deferred<void>>(
  "@outer/distro/GatewayStarted",
  { defaultValue: () => Deferred.makeUnsafe<void>() },
)

export const markGatewayStarted = Effect.gen(function* () {
  yield* Deferred.succeed(yield* GatewayStarted, undefined)
})

export const afterGatewayStarted = <A, E, R>(
  background: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    yield* Deferred.await(yield* GatewayStarted)
    return yield* background
  })

export const gatewayHasStarted = Effect.gen(function* () {
  return yield* Deferred.isDone(yield* GatewayStarted)
})

export const gatewayStartedWithin = (limit: Duration.Input) =>
  Effect.gen(function* () {
    yield* Deferred.await(yield* GatewayStarted)
  }).pipe(Effect.timeoutOption(limit), Effect.asVoid)

const PluginsActivated = Context.Reference<Deferred.Deferred<void>>(
  "@outer/distro/PluginsActivated",
  { defaultValue: () => Deferred.makeUnsafe<void>() },
)

export const markPluginsActivated = Effect.gen(function* () {
  yield* Deferred.succeed(yield* PluginsActivated, undefined)
})

export const afterPluginsActivated = <A, E, R>(
  background: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    yield* Deferred.await(yield* PluginsActivated)
    return yield* background
  })

const GatewayStopping = Context.Reference<Deferred.Deferred<void>>(
  "@outer/distro/GatewayStopping",
  { defaultValue: () => Deferred.makeUnsafe<void>() },
)

export const GATEWAY_STOPPING_MESSAGE =
  "This Gateway is stopping. Try again when a computer is available."

export const markGatewayStopping = Effect.gen(function* () {
  yield* Deferred.succeed(yield* GatewayStopping, undefined)
})

export const untilGatewayStops = Effect.gen(function* () {
  yield* Deferred.await(yield* GatewayStopping)
})

export const gatewayIsStopping = Effect.gen(function* () {
  return yield* Deferred.isDone(yield* GatewayStopping)
})
