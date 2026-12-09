import {
  Cause,
  Context,
  Deferred,
  Effect,
  type Fiber,
  FiberSet,
  type Scope,
} from "effect"

export class HostStopping extends Context.Service<
  HostStopping,
  {
    readonly stopping: Effect.Effect<boolean>
    readonly stopped: Effect.Effect<void>
  }
>()("@outer/invocation-kernel/HostStopping") {}

export type AttemptSchedulerMutableRuntimeState<
  SchedulerService,
  LifecycleError,
> = {
  readonly hostStopping: HostStopping["Service"]
  readonly runAttemptProducer: <R>(
    effect: Effect.Effect<void, never, R>,
    options: { readonly startImmediately: boolean },
  ) => Effect.Effect<Fiber.Fiber<void>, never, Exclude<R, HostStopping>>
  readonly clearAttemptProducers: Effect.Effect<void>
  readonly schedulerService: {
    readonly wait: Effect.Effect<SchedulerService>
    readonly publish: (service: SchedulerService) => Effect.Effect<boolean>
  }
  readonly bootstrap: {
    readonly wait: Effect.Effect<void, LifecycleError>
    readonly succeed: Effect.Effect<boolean>
    readonly fail: (cause: Cause.Cause<unknown>) => Effect.Effect<boolean>
  }
  readonly beginShutdown: () => void
}

export function makeAttemptSchedulerMutableRuntimeState<
  SchedulerService,
  LifecycleError,
>(input: {
  readonly makeLifecycleError: (cause: Cause.Cause<unknown>) => LifecycleError
}): Effect.Effect<
  AttemptSchedulerMutableRuntimeState<SchedulerService, LifecycleError>,
  never,
  Scope.Scope
> {
  return Effect.gen(function* () {
    const attemptProducers = yield* FiberSet.make<void, never>()
    const schedulerServiceReady = yield* Deferred.make<SchedulerService>()
    const bootstrap = yield* Deferred.make<void, LifecycleError>()
    let shuttingDown = false
    const hostStopped = yield* Deferred.make<void>()
    const hostStopping = HostStopping.of({
      stopping: Effect.sync(() => shuttingDown),
      stopped: Deferred.await(hostStopped),
    })
    return {
      hostStopping,
      runAttemptProducer: (effect, options) =>
        FiberSet.run(
          attemptProducers,
          Effect.provideService(effect, HostStopping, hostStopping),
          options,
        ),
      clearAttemptProducers: FiberSet.clear(attemptProducers),
      schedulerService: {
        wait: Deferred.await(schedulerServiceReady),
        publish: (service) => Deferred.succeed(schedulerServiceReady, service),
      },
      bootstrap: {
        wait: Deferred.await(bootstrap),
        succeed: Deferred.succeed(bootstrap, undefined),
        fail: (cause) =>
          Deferred.fail(bootstrap, input.makeLifecycleError(cause)),
      },
      beginShutdown: () => {
        shuttingDown = true
        Deferred.doneUnsafe(hostStopped, Effect.void)
      },
    }
  })
}
