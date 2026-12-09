import { Deferred, Effect, Context as EffectContext, Layer } from "effect"

type OuterRuntimeLifecycleReadinessApi = {
  readonly awaitReady: Effect.Effect<void>
  readonly isAttemptRecoveryReady: Effect.Effect<boolean>
  readonly markAttemptRecoveryReady: Effect.Effect<void>
  readonly markReady: Effect.Effect<void>
}

export class OuterRuntimeLifecycleReadiness extends EffectContext.Service<
  OuterRuntimeLifecycleReadiness,
  OuterRuntimeLifecycleReadinessApi
>()("@outer/distro/OuterRuntimeLifecycleReadiness") {}

/**
 * Keeps provider-bearing command delivery behind Gateway startup recovery.
 * The Deferred is scoped to one Gateway runtime and opens exactly once after
 * predecessor runtime cells have been stopped or setup deferral is known.
 */
export const outerRuntimeLifecycleReadinessLayer = Layer.effect(
  OuterRuntimeLifecycleReadiness,
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>()
    const attemptRecoveryReady = yield* Deferred.make<void>()
    return OuterRuntimeLifecycleReadiness.of({
      awaitReady: Deferred.await(ready),
      isAttemptRecoveryReady: Deferred.isDone(attemptRecoveryReady),
      markAttemptRecoveryReady: Deferred.succeed(
        attemptRecoveryReady,
        undefined,
      ).pipe(Effect.asVoid),
      markReady: Deferred.succeed(ready, undefined).pipe(Effect.asVoid),
    })
  }),
)
