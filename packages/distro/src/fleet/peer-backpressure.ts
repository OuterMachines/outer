import { Clock, Data, Effect, Option, Predicate, Schema } from "effect"

export class FleetPeerBackpressureError extends Data.TaggedError(
  "FleetPeerBackpressureError",
)<{
  readonly message: string
  readonly retryAfterMillis: number
}> {}

function fleetPeerBackpressureInCause(error: unknown) {
  if (!Predicate.isObject(error))
    return Option.none<FleetPeerBackpressureError>()
  let cause: unknown = error
  for (let depth = 0; depth < 8; depth++) {
    if (cause instanceof FleetPeerBackpressureError) return Option.some(cause)
    const nested = Schema.decodeUnknownOption(
      Schema.Struct({ cause: Schema.Unknown }),
    )(cause)
    if (Option.isNone(nested)) return Option.none<FleetPeerBackpressureError>()
    cause = nested.value.cause
  }
  return Option.none<FleetPeerBackpressureError>()
}

export const fleetPeerBackpressure = (retryAfter: string | undefined) =>
  Schema.decodeUnknownEffect(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(86_400),
    ),
  )(Number(retryAfter)).pipe(
    Effect.flatMap((seconds) =>
      Effect.fail(
        new FleetPeerBackpressureError({
          message:
            "The authenticated peer rate budget is exhausted; retained prefixes remain resumable after the advertised delay.",
          retryAfterMillis: seconds * 1_000,
        }),
      ),
    ),
  )

export const retryFleetPeerBackpressure = <A, E, R>(
  operation: Effect.Effect<A, E, R>,
  options: { readonly budgetMillis?: number } = {},
) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    return yield* operation.pipe(
      Effect.catch((cause) =>
        Effect.gen(function* () {
          const backpressure = fleetPeerBackpressureInCause(cause)
          if (Option.isNone(backpressure)) return yield* Effect.fail(cause)
          const at = yield* Clock.currentTimeMillis
          const budget = Math.min(options.budgetMillis ?? 25000, 65000)
          if (
            !Number.isFinite(budget) ||
            at - startedAt + backpressure.value.retryAfterMillis > budget
          )
            return yield* Effect.fail(cause)
          yield* Effect.sleep(backpressure.value.retryAfterMillis)
          return yield* operation
        }),
      ),
    )
  })
