import { Data, Effect } from "effect"
import {
  Cryo,
  type CryoCompletedResult,
  type CryoErrorDetail,
  type CryoPausedResult,
  type CryoResumeOptions,
  type CryoRunOptions,
} from "#cryo/cryo"
import type { PrivateFault } from "#cryo/host"
import type { ConsoleEntry } from "#cryo/wasm-engine"

export class CryoExecutionError extends Data.TaggedError("CryoExecutionError")<{
  readonly error: CryoErrorDetail
  readonly console: ReadonlyArray<ConsoleEntry>
  readonly activeCpuMs: number
  readonly faults: ReadonlyArray<PrivateFault>
}> {}

export type CryoEffectOutcome = CryoCompletedResult | CryoPausedResult

export function runEffect(
  code: string,
  options: Omit<CryoRunOptions, "signal"> = {},
): Effect.Effect<CryoEffectOutcome, CryoExecutionError> {
  return Effect.tryPromise({
    try: (signal) => Cryo.run(code, { ...options, signal }),
    catch: (cause) =>
      new CryoExecutionError({
        error: {
          name: cause instanceof Error ? cause.name : "Error",
          message: cause instanceof Error ? cause.message : String(cause),
          code: "runtime",
        },
        console: [],
        activeCpuMs: 0,
        faults: [],
      }),
  }).pipe(
    Effect.flatMap((result) =>
      result.status === "error"
        ? Effect.fail(
            new CryoExecutionError({
              error: result.error,
              console: result.console,
              activeCpuMs: result.activeCpuMs,
              faults: result.faults,
            }),
          )
        : Effect.succeed(result),
    ),
  )
}

export function resumeEffect(
  snapshotBytes: Uint8Array,
  options: Omit<CryoResumeOptions, "signal"> = {},
): Effect.Effect<CryoEffectOutcome, CryoExecutionError> {
  return Effect.tryPromise({
    try: (signal) => Cryo.resume(snapshotBytes, { ...options, signal }),
    catch: (cause) =>
      new CryoExecutionError({
        error: {
          name: cause instanceof Error ? cause.name : "Error",
          message: cause instanceof Error ? cause.message : String(cause),
          code: "snapshot",
        },
        console: [],
        activeCpuMs: 0,
        faults: [],
      }),
  }).pipe(
    Effect.flatMap((result) =>
      result.status === "error"
        ? Effect.fail(
            new CryoExecutionError({
              error: result.error,
              console: result.console,
              activeCpuMs: result.activeCpuMs,
              faults: result.faults,
            }),
          )
        : Effect.succeed(result),
    ),
  )
}
