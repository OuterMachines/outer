import { constants } from "node:os"
import { Effect, type Scope } from "effect"
import type { PlatformError } from "effect/PlatformError"
import {
  type ChildProcessHandle,
  makeHandle,
} from "effect/process/ChildProcessSpawner"

export type ProcessSignal = NodeJS.Signals

export type ChildExit =
  | { readonly kind: "exited"; readonly code: number }
  | { readonly kind: "stopped"; readonly signal: ProcessSignal }
  | { readonly kind: "lost"; readonly signal: ProcessSignal | null }

const SIGNAL_EXIT_CODES = new Map<ProcessSignal, number>([
  ["SIGINT", 130],
  ["SIGKILL", 137],
  ["SIGTERM", 143],
])

export function childExitOf(input: {
  readonly code: number | null
  readonly signal: ProcessSignal | null
  readonly stopRequested: boolean
}): ChildExit {
  if (input.code !== null) return { kind: "exited", code: input.code }
  return input.stopRequested && input.signal !== null
    ? { kind: "stopped", signal: input.signal }
    : { kind: "lost", signal: input.signal }
}

export function childExitCode(exit: ChildExit) {
  if (exit.kind === "exited") return exit.code
  return exit.signal === null
    ? 128
    : (SIGNAL_EXIT_CODES.get(exit.signal) ?? 128)
}

export function describeChildExit(exit: ChildExit) {
  if (exit.kind === "exited") return `exited with code ${exit.code}`
  if (exit.kind === "stopped") return `was stopped with ${exit.signal}`
  return exit.signal === null
    ? "was lost without an exit status"
    : `was lost to ${exit.signal}, which Outer did not send`
}

export function signalProcessGroup(pid: number, signal: ProcessSignal) {
  if (!Number.isInteger(pid) || pid <= 1) {
    return Effect.fail(
      new RangeError(`Refusing to signal invalid process group ${pid}.`),
    )
  }
  return Effect.try({
    try: () => {
      process.kill(-pid, signal)
    },
    catch: (cause) => cause,
  })
}

export function endProcessGroup(pid: number) {
  return signalProcessGroup(pid, "SIGKILL").pipe(Effect.ignore)
}

const exits = new WeakMap<ChildProcessHandle, Effect.Effect<ChildExit>>()

const SIGNAL_EXIT = /receipt of signal: '(SIG[A-Z0-9]+)'/u

function isProcessSignal(name: string): name is ProcessSignal {
  return Object.hasOwn(constants.signals, name)
}

function signalOf(cause: PlatformError): ProcessSignal | null {
  const name = SIGNAL_EXIT.exec(cause.message)?.[1]
  return name !== undefined && isProcessSignal(name) ? name : null
}

export function childExit(
  handle: ChildProcessHandle,
): Effect.Effect<ChildExit> {
  return (
    exits.get(handle) ??
    handle.exitCode.pipe(
      Effect.map((code): ChildExit => ({ kind: "exited", code: Number(code) })),
      Effect.catch((cause) =>
        Effect.succeed<ChildExit>({ kind: "lost", signal: signalOf(cause) }),
      ),
    )
  )
}

export function trackChildExit(
  handle: ChildProcessHandle,
): Effect.Effect<ChildProcessHandle, never, Scope.Scope> {
  return Effect.gen(function* () {
    let stopRequested = false
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stopRequested = true
      }),
    )
    const tracked = makeHandle({
      pid: handle.pid,
      exitCode: handle.exitCode,
      isRunning: handle.isRunning,
      kill: (options) =>
        Effect.suspend(() => {
          stopRequested = true
          return handle.kill(options)
        }),
      stdin: handle.stdin,
      stdout: handle.stdout,
      stderr: handle.stderr,
      all: handle.all,
      getInputFd: handle.getInputFd,
      getOutputFd: handle.getOutputFd,
      unref: handle.unref,
    })
    const exit = yield* Effect.cached(
      handle.exitCode.pipe(
        Effect.map(
          (code): ChildExit => ({ kind: "exited", code: Number(code) }),
        ),
        Effect.catch((cause) =>
          Effect.sync(() =>
            childExitOf({
              code: null,
              signal: signalOf(cause),
              stopRequested,
            }),
          ),
        ),
      ),
    )
    exits.set(tracked, exit)
    return tracked
  })
}

export function registerChildExit(
  handle: ChildProcessHandle,
  exit: Effect.Effect<ChildExit>,
) {
  exits.set(handle, exit)
}
