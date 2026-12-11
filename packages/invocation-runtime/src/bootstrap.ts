import { Cause, Effect } from "effect"
import { makeRuntime } from "#runner-effect-runtime"
import { RunnerTransportService } from "#runner-channel"
import { RunnerTransportLayer } from "#runner-services/transport"

export const main = () =>
  Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.sync(() => makeRuntime(RunnerTransportLayer)),
      (runtime) =>
        Effect.gen(function* () {
          yield* Effect.tryPromise(() =>
            runtime.runPromise(RunnerTransportService),
          )
          const runner = yield* Effect.promise(() => import("#runner-main"))
          yield* Effect.promise(() => runner.main())
        }),
      (runtime) =>
        Effect.promise(() => runtime.dispose()).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("The runner's runtime did not dispose.", {
                  cause,
                }),
          ),
        ),
    ),
  )
