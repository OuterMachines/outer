import { spawn as spawnNode } from "node:child_process"
import { Readable, Writable } from "node:stream"
import {
  Data,
  type Duration,
  Effect,
  Pull,
  Schema,
  type Scope,
  Sink,
  Stream,
} from "effect"
import type { NonEmptyReadonlyArray } from "effect/Array"
import * as PlatformError from "effect/PlatformError"
import type { CommandInput, CommandOutput } from "effect/process/ChildProcess"
import {
  type ChildProcessHandle,
  ExitCode,
  makeHandle,
  ProcessId,
} from "effect/process/ChildProcessSpawner"
import {
  type ChildExit,
  childExitCode,
  childExitOf,
  endProcessGroup,
  registerChildExit,
  signalProcessGroup,
} from "#process-environment/process-group"
import {
  materializeProcessEnvironment,
  type ProcessEnvironmentProjection,
} from "#process-environment/process"

export class ChildSpawnFailed extends Data.TaggedError("ChildSpawnFailed")<{
  readonly stage: "spawn" | "control"
  readonly message: string
  readonly cause?: unknown
}> {}

function platformError(method: string, cause: unknown) {
  return PlatformError.systemError({
    _tag: "Unknown",
    module: "ChildProcess",
    method,
    cause,
    description: cause instanceof Error ? cause.message : String(cause),
  })
}

function writeNodeStream(stream: Writable, chunk: Uint8Array) {
  return new Promise<void>((resolve, reject) => {
    const onError = (cause: Error) => {
      cleanup()
      reject(cause)
    }
    const onClose = () => {
      cleanup()
      reject(new Error("The child's input closed during a write."))
    }
    const onDrain = () => {
      cleanup()
      resolve()
    }
    const cleanup = () => {
      stream.off("error", onError)
      stream.off("close", onClose)
      stream.off("drain", onDrain)
    }
    stream.once("error", onError)
    stream.once("close", onClose)
    stream.once("drain", onDrain)
    if (stream.write(chunk)) {
      cleanup()
      resolve()
    }
  })
}

function endNodeStream(stream: Writable) {
  return new Promise<void>((resolve, reject) => {
    const onError = (cause: Error) => {
      stream.off("error", onError)
      reject(cause)
    }
    stream.once("error", onError)
    stream.end(() => {
      stream.off("error", onError)
      resolve()
    })
  })
}

function nativeOutputStream(
  stream: Readable | null,
  descriptor: "stdout" | "stderr",
) {
  if (stream === null) return Stream.empty
  const webStream = Readable.toWeb(stream, {
    strategy: {
      highWaterMark: stream.readableHighWaterMark,
      size: (chunk: Uint8Array) => chunk.byteLength,
    },
  })
  return Stream.unwrap(
    Effect.gen(function* () {
      const reader = yield* Effect.acquireRelease(
        Effect.try({
          try: () => webStream.getReader(),
          catch: (cause) => platformError(descriptor, cause),
        }),
        (reader) =>
          Effect.tryPromise({
            try: () => reader.cancel(),
            catch: (cause) => platformError(descriptor, cause),
          }).pipe(Effect.ignore),
      )
      return Stream.unfold(reader, (reader) =>
        Effect.gen(function* () {
          const next = yield* Effect.tryPromise({
            try: () => reader.read(),
            catch: (cause) => platformError(descriptor, cause),
          })
          if (next.done) return undefined
          const chunk: unknown = next.value
          const bytes = yield* Schema.decodeUnknownEffect(Schema.Uint8Array)(
            chunk,
          ).pipe(Effect.mapError((cause) => platformError(descriptor, cause)))
          return [bytes, reader] as const
        }),
      )
    }),
  )
}

type NativeStdio = "pipe" | "inherit" | "ignore"

export function isNativeStdio(
  value: CommandInput | CommandOutput | undefined,
): value is NativeStdio | undefined {
  return (
    value === undefined ||
    value === "pipe" ||
    value === "inherit" ||
    value === "ignore"
  )
}

export type NativeChildSpec = {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string
  readonly environmentProjection: ProcessEnvironmentProjection
  readonly stdin?: NativeStdio
  readonly stdout?: NativeStdio
  readonly stderr?: NativeStdio
  readonly controlFrame?: {
    readonly descriptor: number
    readonly frame: Uint8Array
    readonly deadline: Duration.Input
  }
}

export function spawnNativeChild(
  spec: NativeChildSpec,
): Effect.Effect<ChildProcessHandle, ChildSpawnFailed, Scope.Scope> {
  return Effect.gen(function* () {
    const env = yield* materializeProcessEnvironment(
      spec.environmentProjection,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new ChildSpawnFailed({
            stage: "spawn",
            message: cause.message,
            cause,
          }),
      ),
    )
    const control = spec.controlFrame
    let stopRequested = false
    let unrefed = false
    const { child, stdout, stderr, exited } = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          const spawned = spawnNode(spec.command, [...spec.args], {
            ...(spec.cwd ? { cwd: spec.cwd } : {}),
            env,
            detached: true,
            stdio: [
              spec.stdin ?? "pipe",
              spec.stdout ?? "pipe",
              spec.stderr ?? "pipe",
              ...(control === undefined
                ? []
                : Array.from({ length: control.descriptor - 2 }, (_, index) =>
                    index === control.descriptor - 3 ? "pipe" : "ignore",
                  )),
            ],
          })
          const stdout = nativeOutputStream(spawned.stdout, "stdout")
          const stderr = nativeOutputStream(spawned.stderr, "stderr")
          const exited = new Promise<ChildExit>((resolve) => {
            spawned.once("error", () => resolve({ kind: "lost", signal: null }))
            spawned.once("exit", (code, signal) =>
              resolve(
                childExitOf({
                  code,
                  signal,
                  stopRequested,
                }),
              ),
            )
          })
          await new Promise<void>((resolve, reject) => {
            spawned.once("spawn", resolve)
            spawned.once("error", reject)
          })
          return { child: spawned, stdout, stderr, exited }
        },
        catch: (cause) =>
          new ChildSpawnFailed({
            stage: "spawn",
            message: `The child process could not start: ${String(cause)}`,
            cause,
          }),
      }),
      ({ child, exited }) =>
        Effect.gen(function* () {
          stopRequested = true
          child.stdin?.destroy()
          child.stdout?.destroy()
          child.stderr?.destroy()
          if (control !== undefined) child.stdio[control.descriptor]?.destroy()
          if (
            !unrefed &&
            child.exitCode === null &&
            child.signalCode === null
          ) {
            const pid = child.pid
            if (pid !== undefined && pid > 1) {
              yield* signalProcessGroup(pid, "SIGTERM").pipe(
                Effect.catch(() =>
                  Effect.sync(() => {
                    child.kill("SIGTERM")
                  }),
                ),
              )
              yield* Effect.raceFirst(
                Effect.promise(() => exited).pipe(Effect.asVoid),
                Effect.sleep("1 second").pipe(
                  Effect.andThen(endProcessGroup(pid)),
                  Effect.andThen(
                    Effect.sync(() => {
                      child.kill("SIGKILL")
                    }),
                  ),
                ),
              )
            } else {
              child.kill("SIGKILL")
            }
          }
        }),
    )
    const childPid = child.pid
    if (childPid === undefined) {
      child.kill("SIGTERM")
      return yield* new ChildSpawnFailed({
        stage: "spawn",
        message: "The child process did not expose a process id.",
      })
    }
    child.once("exit", () => {
      if (control !== undefined) child.stdio[control.descriptor]?.destroy()
      Effect.runSync(endProcessGroup(childPid))
    })
    if (control !== undefined) {
      const controlStream = child.stdio[control.descriptor]
      if (!(controlStream instanceof Writable)) {
        child.kill("SIGTERM")
        return yield* new ChildSpawnFailed({
          stage: "control",
          message:
            "The child process did not expose a writable control stream.",
        })
      }
      controlStream.on("error", () => undefined)
      yield* Effect.tryPromise({
        try: () => writeNodeStream(controlStream, control.frame),
        catch: (cause) =>
          new ChildSpawnFailed({
            stage: "control",
            message: `The child process did not accept its control frame: ${String(cause)}`,
            cause,
          }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: control.deadline,
          orElse: () =>
            Effect.fail(
              new ChildSpawnFailed({
                stage: "control",
                message:
                  "The child process did not accept its control frame before its deadline.",
              }),
            ),
        }),
        Effect.onError(() =>
          signalProcessGroup(childPid, "SIGTERM").pipe(
            Effect.catch(() =>
              Effect.sync(() => {
                child.kill("SIGTERM")
              }),
            ),
          ),
        ),
      )
    }
    const childStdin = child.stdin instanceof Writable ? child.stdin : undefined
    const stdin = childStdin
      ? Sink.fromTransform(
          (upstream: Pull.Pull<NonEmptyReadonlyArray<Uint8Array>>) =>
            upstream.pipe(
              Effect.flatMap((chunks) =>
                Effect.forEach(
                  chunks,
                  (chunk) =>
                    Effect.tryPromise({
                      try: () => writeNodeStream(childStdin, chunk),
                      catch: (cause) => platformError("stdin", cause),
                    }),
                  { discard: true },
                ),
              ),
              Effect.forever({ disableYield: true }),
              Pull.catchDone(() =>
                Effect.tryPromise({
                  try: () => endNodeStream(childStdin),
                  catch: (cause) => platformError("stdin.end", cause),
                }).pipe(Effect.as([void 0] as const)),
              ),
            ),
        )
      : Sink.drain
    const exit = Effect.tryPromise({
      try: () => exited,
      catch: (cause) => cause,
    }).pipe(
      Effect.catch(() =>
        Effect.succeed<ChildExit>({ kind: "lost", signal: null }),
      ),
    )
    const handle = makeHandle({
      pid: ProcessId(childPid),
      exitCode: exit.pipe(
        Effect.map((ended) => ExitCode(childExitCode(ended))),
      ),
      isRunning: Effect.sync(() => {
        if (child.exitCode !== null || child.signalCode !== null) return false
        try {
          process.kill(childPid, 0)
          return true
        } catch (cause) {
          return !(
            cause instanceof Error &&
            "code" in cause &&
            cause.code === "ESRCH"
          )
        }
      }),
      kill: (options) =>
        Effect.suspend(() => {
          stopRequested = true
          const signal = options?.killSignal ?? "SIGTERM"
          const waitForExit =
            options?.forceKillAfter !== undefined
              ? Effect.raceFirst(
                  exit,
                  Effect.sleep(options.forceKillAfter).pipe(
                    Effect.andThen(endProcessGroup(childPid)),
                    Effect.andThen(
                      Effect.sync(() => {
                        child.kill("SIGKILL")
                      }),
                    ),
                    Effect.andThen(exit),
                  ),
                )
              : exit
          return signalProcessGroup(childPid, signal).pipe(
            Effect.catch(() =>
              Effect.sync(() => {
                child.kill(signal)
              }),
            ),
            Effect.andThen(waitForExit),
            Effect.asVoid,
          )
        }),
      stdin,
      stdout,
      stderr,
      all: Stream.merge(stdout, stderr),
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      unref: Effect.sync(() => {
        unrefed = true
        child.unref()
        return Effect.sync(() => {
          unrefed = false
          child.ref()
        })
      }),
    })
    registerChildExit(handle, exit)
    return handle
  })
}
