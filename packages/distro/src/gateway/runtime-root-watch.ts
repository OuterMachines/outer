import { BunFileSystem } from "@effect/platform-bun"
import { Data, Duration, Effect, Latch, Option, Runtime } from "effect"
import { FileSystem } from "effect/FileSystem"
import * as EffectLogger from "#outer/effect/logger"

export const RUNTIME_ROOT_REMOVED_EXIT_STATUS = 74

const RUNTIME_ROOT_CHECK_SPACING = Duration.seconds(10)

export class RuntimeRootRemovedError extends Data.TaggedError(
  "RuntimeRootRemovedError",
)<{ readonly runtimeRoot: string; readonly message: string }> {
  override readonly [Runtime.errorExitCode] = RUNTIME_ROOT_REMOVED_EXIT_STATUS
  override readonly [Runtime.errorReported] = false
}

const runtimeRootWake = { latch: Option.none<Latch.Latch>() }

export const checkRuntimeRootNow = Effect.sync(() => {
  if (Option.isSome(runtimeRootWake.latch))
    runtimeRootWake.latch.value.openUnsafe()
})

const runtimeRootIdentity = (runtimeRoot: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    return yield* fileSystem.stat(runtimeRoot).pipe(
      Effect.map((info) =>
        Option.some(`${info.dev}:${Option.getOrElse(info.ino, () => 0)}`),
      ),
      Effect.catchReason("PlatformError", "NotFound", () =>
        Effect.succeed(Option.none<string>()),
      ),
    )
  })

export function watchRuntimeRoot(runtimeRoot: string) {
  return Effect.gen(function* () {
    const wake = yield* Latch.make(false)
    runtimeRootWake.latch = Option.some(wake)
    const nextLook = Effect.raceFirst(
      Effect.sleep(RUNTIME_ROOT_CHECK_SPACING),
      wake.await,
    ).pipe(Effect.andThen(wake.close))
    const look = runtimeRootIdentity(runtimeRoot).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    )
    let started = yield* look
    while (Option.isNone(started)) {
      yield* nextLook
      started = yield* look
    }
    for (;;) {
      yield* nextLook
      const current = yield* runtimeRootIdentity(runtimeRoot).pipe(
        Effect.orElseSucceed(() => started),
      )
      if (Option.isSome(current) && current.value === started.value) continue
      const message = `Outer's data folder ${runtimeRoot} is gone, so this Gateway is stopping.`
      yield* Effect.logError(message)
      return yield* Effect.fail(
        new RuntimeRootRemovedError({ runtimeRoot, message }),
      )
    }
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        runtimeRootWake.latch = Option.none()
      }),
    ),
    Effect.provide(BunFileSystem.layer),
    Effect.provide(EffectLogger.layer),
  )
}
