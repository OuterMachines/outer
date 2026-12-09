import { Deferred, Effect, Option } from "effect"

const stopped = Deferred.makeUnsafe<void>()
let reason: { readonly sentence: string } | undefined
export const gatewayStoodDown = () => Option.fromNullishOr(reason)
export const gatewayStandsDown = Deferred.await(stopped)
export const standDown = (sentence: string) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      reason ??= { sentence }
      yield* Deferred.succeed(stopped, undefined)
    }),
  )
