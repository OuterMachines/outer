import { Clock, Effect } from "effect"

const DARWIN_CLOCK_MONOTONIC_RAW = 4

export const continuousTimeNanos = Effect.gen(function* () {
  if (process.platform !== "darwin") return Clock.monotonicTimeNanos
  const read = yield* Effect.tryPromise(() => import("bun:ffi")).pipe(
    Effect.flatMap(({ dlopen, FFIType }) =>
      Effect.try(
        () =>
          dlopen("/usr/lib/libSystem.B.dylib", {
            clock_gettime_nsec_np: {
              args: [FFIType.u32],
              returns: FFIType.u64,
            },
          }).symbols.clock_gettime_nsec_np,
      ),
    ),
    Effect.option,
  )
  if (read._tag === "None") {
    yield* Effect.logWarning(
      "The clock that counts sleep could not be opened; a take-over waits out the time this computer sleeps.",
    )
    return Clock.monotonicTimeNanos
  }
  const nanos = read.value
  return Effect.sync(() => nanos(DARWIN_CLOCK_MONOTONIC_RAW))
})
