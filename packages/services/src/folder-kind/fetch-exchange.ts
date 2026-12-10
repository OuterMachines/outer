import { Clock, Effect, Fiber, Predicate, Schema, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { Scope } from "effect/Scope"
import {
  isNoSpacePlatformError,
  requireVolumeSpace,
} from "#services/object-store/volume"
import type { ProtocolProviderRuntimePackHostControl } from "#services/protocol/index"

export const FETCH_EXCHANGE_CHUNK_BYTES = 1024 * 1024

const STDERR_TAIL_BYTES = 64 * 1024

export class FetchExchangeError extends Schema.TaggedError<FetchExchangeError>()(
  "FetchExchangeError",
  {
    code: Schema.Literals([
      "storage_insufficient",
      "spool_unavailable",
      "command_not_run",
      "command_failed",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export function openFetchExchangeWriter(path: string): Effect.Effect<
  {
    readonly write: (
      bytes: Uint8Array,
    ) => Effect.Effect<void, FetchExchangeError>
    readonly written: Effect.Effect<number>
  },
  FetchExchangeError,
  FileSystem | Path | Scope
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const paths = yield* Path
    const file = yield* fileSystem.open(path, { flag: "a" }).pipe(
      Effect.mapError(
        (cause) =>
          new FetchExchangeError({
            code: isNoSpacePlatformError(cause)
              ? "storage_insufficient"
              : "spool_unavailable",
            message: `The fetch exchange file ${path} could not be opened.`,
            cause,
          }),
      ),
    )
    let written = 0
    return {
      write: (bytes: Uint8Array) =>
        bytes.byteLength === 0
          ? Effect.void
          : requireVolumeSpace({
              path,
              bytes: bytes.byteLength,
              purpose: "A Folder fetch exchange",
            }).pipe(
              Effect.provideService(FileSystem, fileSystem),
              Effect.provideService(Path, paths),
              Effect.mapError(
                (cause) =>
                  new FetchExchangeError({
                    code:
                      cause.code === "storage_insufficient"
                        ? "storage_insufficient"
                        : "spool_unavailable",
                    message: cause.message,
                    cause,
                  }),
              ),
              Effect.andThen(
                file.writeAll(bytes).pipe(
                  Effect.mapError(
                    (cause) =>
                      new FetchExchangeError({
                        code: isNoSpacePlatformError(cause)
                          ? "storage_insufficient"
                          : "spool_unavailable",
                        message: isNoSpacePlatformError(cause)
                          ? `The volume holding ${path} has no room left for this Folder fetch exchange.`
                          : `The fetch exchange file ${path} could not be written.`,
                        cause,
                      }),
                  ),
                ),
              ),
              Effect.andThen(
                Effect.sync(() => {
                  written += bytes.byteLength
                }),
              ),
            ),
      written: Effect.sync(() => written),
    }
  })
}

type RuntimePackSessions = Required<
  Pick<
    ProtocolProviderRuntimePackHostControl,
    "openSession" | "writeSession" | "pollSession" | "closeSession"
  >
>

export function runtimePackSessions(
  control: ProtocolProviderRuntimePackHostControl | undefined,
): RuntimePackSessions | null {
  return control?.openSession &&
    control.writeSession &&
    control.pollSession &&
    control.closeSession
    ? {
        openSession: control.openSession,
        writeSession: control.writeSession,
        pollSession: control.pollSession,
        closeSession: control.closeSession,
      }
    : null
}

function commandNotRun(cause: unknown) {
  return new FetchExchangeError({
    code: "command_not_run",
    message:
      Predicate.isError(cause) && cause.message.trim()
        ? cause.message
        : "The host did not run the runtime-pack command.",
    cause,
  })
}

const STREAMED_COMMAND_SILENCE_LIMIT_MS = 600_000

export function streamRuntimePackCommand(input: {
  readonly sessions: RuntimePackSessions
  readonly command: Parameters<RuntimePackSessions["openSession"]>[0]
  readonly stdinPath: string | null
  readonly stdoutPath: string
  readonly acceptedExitCodes?: ReadonlyArray<number> | "any"
  readonly maxOutputBytes?: number
}): Effect.Effect<
  {
    readonly byteLength: number
    readonly exitCode: number
    readonly stderr: string
  },
  FetchExchangeError,
  FileSystem | Path
> {
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const output = yield* openFetchExchangeWriter(input.stdoutPath)
      const session = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => input.sessions.openSession(input.command),
          catch: commandNotRun,
        }),
        (opened) =>
          Effect.promise(() =>
            input.sessions
              .closeSession({ sessionId: opened.sessionId })
              .catch(() => undefined),
          ),
      )
      const taken = (bytes: Uint8Array, end: boolean) =>
        Effect.tryPromise(() =>
          input.sessions.writeSession({
            sessionId: session.sessionId,
            payloadBase64: Buffer.from(bytes).toString("base64"),
            ...(end ? { end: true } : {}),
          }),
        ).pipe(
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        )
      const requestPath = input.stdinPath
      const requestInput = { refused: false, ended: false, taken: 0 }
      const requestRead = yield* (
        requestPath === null
          ? taken(new Uint8Array(0), true).pipe(Effect.asVoid)
          : Effect.gen(function* () {
              yield* fileSystem
                .stream(requestPath, {
                  chunkSize: FETCH_EXCHANGE_CHUNK_BYTES,
                })
                .pipe(
                  Stream.mapError(
                    (cause) =>
                      new FetchExchangeError({
                        code: "spool_unavailable",
                        message: `The fetch exchange request ${requestPath} could not be read.`,
                        cause,
                      }),
                  ),
                  Stream.runForEachWhile((chunk) =>
                    taken(chunk, false).pipe(
                      Effect.tap((took) =>
                        Effect.sync(() => {
                          requestInput.refused = !took
                          if (took) requestInput.taken += 1
                        }),
                      ),
                    ),
                  ),
                )
              if (!requestInput.refused) yield* taken(new Uint8Array(0), true)
            })
      ).pipe(Effect.result, Effect.forkScoped)
      const acceptedExit = (exitCode: number) =>
        input.acceptedExitCodes === "any"
          ? true
          : (input.acceptedExitCodes ?? [0]).includes(exitCode)
      let heardAt = yield* Clock.currentTimeMillis
      let inputTakenWhenHeard = 0
      let afterSequence = -1
      let stderr = Buffer.alloc(0)
      let stdoutBytes = 0
      let idleMs = 1
      while (true) {
        const polled = yield* Effect.tryPromise({
          try: () =>
            input.sessions.pollSession({
              sessionId: session.sessionId,
              afterSequence,
            }),
          catch: commandNotRun,
        })
        for (const frame of polled.frames) {
          if (frame.sequence <= afterSequence) continue
          afterSequence = frame.sequence
          const bytes = Buffer.from(frame.payloadBase64, "base64")
          if (frame.stream === "stdout") {
            stdoutBytes += bytes.byteLength
            if (
              input.maxOutputBytes !== undefined &&
              stdoutBytes > input.maxOutputBytes
            )
              return yield* Effect.fail(
                new FetchExchangeError({
                  code: "command_failed",
                  message: `The runtime-pack command output exceeded the ${input.maxOutputBytes}-byte limit.`,
                }),
              )
            yield* output.write(bytes)
          } else
            stderr = Buffer.concat([stderr, bytes]).subarray(-STDERR_TAIL_BYTES)
        }
        if (polled.status !== "running") {
          const read = yield* Fiber.join(requestRead)
          const stderrText = stderr.toString("utf8")
          if (
            polled.status === "exited" &&
            polled.exitCode !== null &&
            acceptedExit(polled.exitCode)
          ) {
            if (read._tag === "Failure") return yield* Effect.fail(read.failure)
            return {
              byteLength: yield* output.written,
              exitCode: polled.exitCode,
              stderr: stderrText,
            }
          }
          return yield* Effect.fail(
            new FetchExchangeError({
              code: "command_failed",
              message: stderrText.trim() || "The runtime-pack command failed.",
            }),
          )
        }
        if (requestInput.refused && !requestInput.ended) {
          requestInput.ended = true
          yield* taken(new Uint8Array(0), true)
        }
        const polledAt = yield* Clock.currentTimeMillis
        if (
          polled.frames.length > 0 ||
          requestInput.taken !== inputTakenWhenHeard
        ) {
          heardAt = polledAt
          inputTakenWhenHeard = requestInput.taken
        } else if (polledAt - heardAt > STREAMED_COMMAND_SILENCE_LIMIT_MS)
          return yield* Effect.fail(
            new FetchExchangeError({
              code: "command_failed",
              message:
                "The runtime-pack command was still running after ten minutes with no output and no input taken.",
            }),
          )
        if (polled.frames.length === 0) {
          yield* Effect.sleep(`${idleMs} millis`)
          idleMs = Math.min(idleMs * 2, 32)
        } else idleMs = 1
      }
    }),
  )
}
