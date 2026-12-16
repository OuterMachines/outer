import {
  PROGRAM_RUN_MAX_TIMEOUT_MS,
  ProgramCommandChildRequest,
  ProgramImageResult,
  type ProgramPlaceCallContext,
  type ProgramPlaceHost,
  ProgramReadRequest,
  ProgramRunRequest,
  ProgramRunResult,
  ProgramToolInPlaceRequest,
  ProgramWriteRequest,
} from "@outer/services/execution-surface/runtime"
import {
  hookInputOf,
  isProgramResourceRead,
  type SandboxRunInput,
  type WorkspaceWriteCommandSandbox,
  workspaceWriteSandboxedCommand,
} from "@outer/services/sandbox"
import type { RunnerHostBridgeApi } from "@outer/invocation-runtime/tools/host-bridge"
import {
  followForegroundProcess,
  type ProgramForeground,
} from "#runner-host/program-foreground"
import type { CoreToolPlace } from "@outer/tools/core"
import {
  type HarnessFolderView,
  insideWorkspace,
  withRefusedFolderWriteMessage,
} from "@outer/invocation-runtime/host/native-harness-runtime"
import { Data, Effect, FileSystem, Option, Path, Result, Schema } from "effect"
import type { PlaceAnswer, PlaceCallRequest } from "@outer/services/place"
import {
  afterHooks,
  beforeHooks,
} from "@outer/invocation-runtime/host/tool-call-hooks"
import { toolCallInputDigest } from "@outer/invocation-runtime/host/tool-run-once"
import {
  createVirtualShellPlace,
  type VirtualShellView,
} from "@outer/invocation-runtime/host/virtual-shell"
import { createLocalCoreToolPlace } from "@outer/tools/core"
import type { RunnerReadOnlyCommandResult } from "@outer/invocation-runtime-protocol"
import type { RunnerReadOnlyCommand } from "#runner-channel"
import * as Base64 from "effect/encoding/Base64"
import * as BunServices from "@outer/utils/bun-services"
import { decodeTextFile, sniffSupportedImageMime } from "@outer/utils/media"
import type { ToolFileStore } from "@outer/invocation-runtime/host/tool-files"

export type ProgramShell = Pick<CoreToolPlace, "exec" | "writeStdin"> & {
  readonly readFolderFileBytes?: (path: string) => Promise<Uint8Array>
  readonly finish?: (beforeWrite: () => Promise<void>) => Promise<void>
  readonly readOnly?: (request: {
    readonly command: string
    readonly cwd: string
  }) => Promise<{
    readonly stdout: string
    readonly stderr: string
    readonly exitCode: number
  }>
}

export type ProgramShells = {
  readonly open: () => ProgramShell
  readonly confines: (command: string) => boolean
  readonly dispose: () => Promise<void>
}

export function programShellEnvironment(input: {
  readonly programShell: SandboxRunInput["programShell"]
  readonly workspaceDirectory: string
  readonly folderViews: ReadonlyArray<VirtualShellView>
  readonly attemptApiEnvironment: Readonly<Record<string, string>>
  readonly commandSandbox: WorkspaceWriteCommandSandbox | undefined
}): ProgramShells {
  if (input.programShell === "virtual")
    return {
      open: () =>
        createVirtualShellPlace({
          root: input.workspaceDirectory,
          views: input.folderViews,
        }),
      confines: () => false,
      dispose: () => Promise.resolve(),
    }
  const local = createLocalCoreToolPlace(input.attemptApiEnvironment)
  const sandbox = input.commandSandbox
  const shell: ProgramShell =
    sandbox === undefined
      ? local
      : {
          exec: (request, cancellation) => {
            const confined = workspaceWriteSandboxedCommand(
              request.command,
              sandbox,
            )
            if (confined === null)
              return Promise.reject(
                new Error(
                  "This command could not be confined to the workspace sandbox.",
                ),
              )
            return local.exec(
              {
                ...request,
                command: confined,
              },
              cancellation,
            )
          },
          writeStdin: (request, cancellation) =>
            local.writeStdin(request, cancellation),
        }
  return {
    open: () => shell,
    confines: (command) =>
      sandbox !== undefined &&
      workspaceWriteSandboxedCommand(command, sandbox) !== null,
    dispose: () => local.dispose(),
  }
}

export class ProgramPlaceRefusal extends Data.TaggedError(
  "ProgramPlaceRefusal",
)<{ readonly message: string; readonly decided?: true }> {}

const COMMAND_POLL_MS = 30_000
const MAX_PROGRAM_READ_BYTES = 16 * 1024 * 1024
const MAX_PROGRAM_STREAM_CHARS = 16 * 1024 * 1024

function clampRunTimeoutMs(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined) return undefined
  return Math.min(
    Math.max(1, Math.trunc(timeoutMs)),
    PROGRAM_RUN_MAX_TIMEOUT_MS,
  )
}

function timedOutRunResult(
  stdout: string,
  stderr: string,
  timeoutMs: number,
): ProgramRunResult {
  const notice = `Command timed out after ${String(timeoutMs)}ms.`
  const trimmed = stderr.trimEnd()
  return {
    stdout,
    stderr: trimmed.includes(notice)
      ? trimmed
      : trimmed
        ? `${trimmed}\n${notice}`
        : notice,
    exitCode: null,
    timedOut: true,
    timeoutMs,
  }
}

function appendBounded(current: string, chunk: string): string {
  if (current.length >= MAX_PROGRAM_STREAM_CHARS) return current
  const remaining = MAX_PROGRAM_STREAM_CHARS - current.length
  return chunk.length <= remaining
    ? current + chunk
    : `${current}${chunk.slice(0, remaining)}\n[output truncated]`
}

export type ProgramOperation = "read" | "run" | "write" | "llm"

function operationOff(operation: ProgramOperation) {
  return new ProgramPlaceRefusal({
    message: `${operation}() is off for this Task: its Space's tool list or the Task's creator turned it off.`,
    decided: true,
  })
}

function placeRefusal(result: {
  readonly code: string
  readonly message: string
}) {
  return new ProgramPlaceRefusal(
    result.code === "refused" || result.code === "unreachable"
      ? { message: result.message, decided: true }
      : { message: result.message },
  )
}

type ProgramExecution = {
  readonly shell: ProgramShell
}

export function makeProgramPlaceHost(input: {
  readonly foreground: ProgramForeground | undefined
  readonly operations: ReadonlyArray<ProgramOperation>
  readonly workspaceDirectory: string
  readonly openShell: () => ProgramShell
  readonly confines: (command: string) => boolean
  readonly toolBoundary: SandboxRunInput["processorToolBoundary"]
  readonly sourceSpace: string
  readonly authorizePermission: RunnerHostBridgeApi["authorizePermission"]
  readonly recordToolIntent: RunnerHostBridgeApi["recordToolIntent"]
  readonly toolCallHook: RunnerHostBridgeApi["toolCallHook"]
  readonly callPlace: RunnerHostBridgeApi["callPlace"]
  readonly listPlaces: RunnerHostBridgeApi["listPlaces"]
  readonly withdrawnTools: RunnerHostBridgeApi["withdrawnTools"]
  readonly waitForChild: RunnerHostBridgeApi["waitForChild"]
  readonly job: RunnerHostBridgeApi["job"]
  readonly command: RunnerHostBridgeApi["command"]
  readonly defaultPlace: () => string | undefined
  readonly folders: ReadonlyArray<HarnessFolderView>
  readonly toolFiles: ToolFileStore
}): ProgramPlaceHost & {
  readonly readOnlyCommand: (
    request: RunnerReadOnlyCommand,
  ) => Promise<RunnerReadOnlyCommandResult>
} {
  const hooked = <I extends { readonly place?: string | undefined }, A>(call: {
    readonly toolName: ProgramOperation
    readonly callId: string | null
    readonly given: I
    readonly request: Schema.Codec<I>
    readonly result: Schema.Codec<A>
    readonly run: (request: I) => Effect.Effect<A, ProgramPlaceRefusal>
  }) =>
    Effect.gen(function* () {
      const given = hookInputOf(call.given)
      const before = yield* beforeHooks({
        hook: input.toolCallHook,
        toolName: call.toolName,
        toolCallId: call.callId,
        input: given,
      })
      if (before.kind === "refused")
        return yield* new ProgramPlaceRefusal({
          message: before.message,
          decided: true,
        })
      const request = before.changed
        ? yield* Schema.decodeUnknownEffect(call.request)(before.input).pipe(
            Effect.mapError(
              () =>
                new ProgramPlaceRefusal({
                  message: `A tool-call hook changed this ${call.toolName}() call into one ${call.toolName}() cannot make, so it was refused.`,
                }),
            ),
          )
        : call.given
      if (request.place !== call.given.place)
        return yield* new ProgramPlaceRefusal({
          message:
            "A hook changed the selected Place. Name the intended Place explicitly in a new call.",
          decided: true,
        })
      const ran = yield* call.run(request)
      if (!before.afterHooks) return ran
      const after = yield* afterHooks({
        hook: input.toolCallHook,
        toolName: call.toolName,
        toolCallId: call.callId,
        input: before.input,
        result: ran,
        acceptTrailers: false,
        required: before.afterHooksRequired,
      })
      if (after.kind === "failed")
        return yield* new ProgramPlaceRefusal({ message: after.message })
      if (after.changedBy === null) return ran
      if (
        call.toolName === "run" &&
        typeof ran === "object" &&
        ran !== null &&
        "taskId" in ran
      )
        return ran
      const changedBy = after.changedBy
      return yield* Schema.decodeUnknownEffect(call.result)(after.result).pipe(
        Effect.mapError(
          () =>
            new ProgramPlaceRefusal({
              message: `Plugin ${changedBy}'s after hook changed this ${call.toolName}() call's result into one ${call.toolName}() cannot return, so it was replaced with this error.`,
            }),
        ),
      )
    })

  const authorizeRead = (path: string) =>
    Effect.tryPromise(() =>
      input.authorizePermission({
        sourceSpace: input.sourceSpace,
        toolName: "read",
        permission: "read",
        patterns: [path],
        metadata: { toolName: "read" },
      }),
    ).pipe(
      Effect.mapError(
        () =>
          new ProgramPlaceRefusal({
            message: "The place could not decide on this read.",
          }),
      ),
      Effect.flatMap((decision) =>
        decision.allowed
          ? Effect.void
          : Effect.fail(
              new ProgramPlaceRefusal({
                message:
                  decision.message ??
                  "The place did not approve reading this file.",
                decided: true,
              }),
            ),
      ),
    )

  const scopes = new Map<string, string>()
  const job: RunnerHostBridgeApi["job"] = (request, signal) => {
    const resourceScope = scopes.get(request.executionId)
    return input.job(
      resourceScope === undefined ? request : { ...request, resourceScope },
      signal,
    )
  }
  const executions = new Map<string, ProgramExecution>()
  const programExecution = (executionId: string) => {
    const current = executions.get(executionId)
    if (current !== undefined) return current
    const opened: ProgramExecution = {
      shell: input.openShell(),
    }
    executions.set(executionId, opened)
    return opened
  }
  const settleProgram = async (executionId: string) => {
    const execution = executions.get(executionId)
    executions.delete(executionId)
    scopes.delete(executionId)
    if (execution === undefined) return
    await execution.shell.finish?.(() => Promise.resolve())
  }

  const readLocalBytes = (path: string, execution: ProgramExecution) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const paths = yield* Path.Path
      const resolved = paths.resolve(input.workspaceDirectory, path)
      if (!(yield* insideWorkspace(input.workspaceDirectory, resolved))) {
        yield* authorizeRead(resolved)
      } else {
        const readThroughShell = execution.shell.readFolderFileBytes
        if (readThroughShell !== undefined) {
          const bytes = yield* Effect.tryPromise({
            try: () =>
              readThroughShell(
                paths.relative(input.workspaceDirectory, resolved),
              ),
            catch: (cause) =>
              new ProgramPlaceRefusal({
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          })
          if (bytes.byteLength > MAX_PROGRAM_READ_BYTES)
            return yield* new ProgramPlaceRefusal({
              message: `The file ${resolved} is larger than the ${String(MAX_PROGRAM_READ_BYTES)}-byte read limit.`,
            })
          return bytes
        }
      }
      const info = yield* fs
        .stat(resolved)
        .pipe(
          Effect.mapError(
            (cause) => new ProgramPlaceRefusal({ message: cause.message }),
          ),
        )
      if (info.type !== "File")
        return yield* new ProgramPlaceRefusal({
          message: `The path ${resolved} is not a regular file.`,
        })
      if (Number(info.size) > MAX_PROGRAM_READ_BYTES)
        return yield* new ProgramPlaceRefusal({
          message: `The file ${resolved} is larger than the ${String(MAX_PROGRAM_READ_BYTES)}-byte read limit.`,
        })
      const bytes = yield* fs
        .readFile(resolved)
        .pipe(
          Effect.mapError(
            (cause) => new ProgramPlaceRefusal({ message: cause.message }),
          ),
        )
      if (bytes.byteLength > MAX_PROGRAM_READ_BYTES)
        return yield* new ProgramPlaceRefusal({
          message: `The file ${resolved} is larger than the ${String(MAX_PROGRAM_READ_BYTES)}-byte read limit.`,
        })
      return bytes
    }).pipe(Effect.provide(BunServices.layer))

  const decodeProgramText = (bytes: Uint8Array, path: string) => {
    const decoded = decodeTextFile(bytes, path)
    if (decoded.ok) return Effect.succeed(decoded.text)
    if (decoded.detected.kind === "image")
      return Effect.fail(
        new ProgramPlaceRefusal({
          message: `The file ${path} is a binary ${decoded.detected.mimeType} image, not text. Call image(${JSON.stringify(path)}) to inspect it or attach it with tools.tasks.sendMessage.`,
        }),
      )
    return Effect.fail(
      new ProgramPlaceRefusal({
        message: `The file ${path} is a binary file (${decoded.detected.description}), not UTF-8 text. Inspect it with run() or attach it with tools.tasks.sendMessage.`,
      }),
    )
  }

  const execute = (
    request: ProgramRunRequest,
    signal: AbortSignal,
    execution: ProgramExecution,
  ) =>
    Effect.tryPromise({
      try: async () => {
        const place = execution.shell
        const timeoutMs = clampRunTimeoutMs(request.timeoutMs)
        const first = await place.exec(
          {
            command: request.command,
            cwd: input.workspaceDirectory,
            stdin: request.stdin ?? "",
            tty: request.tty,
            yieldTimeMs: COMMAND_POLL_MS,
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
          },
          { signal },
        )
        let stdout = appendBounded("", first.stdout)
        let stderr = appendBounded("", first.stderr)
        let timedOut = first.timedOut === true
        let current = first
        while (current.running === true && current.sessionId !== undefined) {
          current = await place.writeStdin(
            { sessionId: current.sessionId, yieldTimeMs: COMMAND_POLL_MS },
            { signal },
          )
          stdout = appendBounded(stdout, current.stdout)
          stderr = appendBounded(stderr, current.stderr)
          if (current.timedOut === true) timedOut = true
        }
        if (timedOut && timeoutMs !== undefined)
          return timedOutRunResult(stdout, stderr, timeoutMs)
        const explained =
          current.exitCode === 0
            ? null
            : withRefusedFolderWriteMessage({
                result: stderr,
                folders: input.folders,
              })
        return {
          stdout,
          stderr: explained ?? stderr,
          exitCode: current.exitCode,
        }
      },
      catch: (cause) =>
        new ProgramPlaceRefusal({
          message: `The command could not run in this Task's place: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    })

  const authorize = (
    request: ProgramRunRequest,
    context: ProgramPlaceCallContext,
    detached = false,
  ) =>
    Effect.tryPromise(async () => {
      const command = request.command
      const inputDigest = await toolCallInputDigest(
        detached ? { ...request, detached } : request,
      )
      context.waitsOutside?.("Waiting for command permission")
      try {
        return await input.authorizePermission({
          sourceSpace: input.sourceSpace,
          toolName: "run",
          permission: "bash",
          patterns: [command],
          ...(detached && request.place !== undefined
            ? { placeId: request.place }
            : {}),
          metadata: {
            toolName: "run",
            decidedByHarness: !detached && input.confines(command),
            ...(detached ? { commandChild: true } : {}),
            programCommand: {
              executionId: context.executionId,
              callId: context.callId,
              inputDigest,
            },
          },
        })
      } finally {
        context.waitsOutside?.(null)
      }
    }).pipe(
      Effect.mapError(
        () =>
          new ProgramPlaceRefusal({
            message: "The place could not decide on this command.",
          }),
      ),
      Effect.flatMap((decision) =>
        decision.allowed
          ? Effect.void
          : Effect.fail(
              new ProgramPlaceRefusal({
                message:
                  decision.message ?? "The place did not approve this command.",
                decided: true,
              }),
            ),
      ),
    )

  const recordResult = (callId: string) =>
    Effect.tryPromise(() =>
      input.recordToolIntent({
        toolCallId: callId,
        toolName: "run",
        phase: "result",
      }),
    )

  const recordRanResult = (
    callId: string,
    result: { readonly exitCode?: number | null },
  ) =>
    recordResult(callId).pipe(
      Effect.mapError(
        () =>
          new ProgramPlaceRefusal({
            message: `interrupted: this command ran (exit code ${result.exitCode ?? "unknown"}), but Outer could not record that it finished, so its output is not returned; it is not run again. Check whether it took effect before relying on it.`,
          }),
      ),
    )

  const CUT_OFF_COMMAND =
    "interrupted: this command was cut off before and may have run, so it is not run again."

  const intend = (
    callId: string,
    request: ProgramRunRequest,
    takesKept: boolean,
  ) =>
    Effect.tryPromise(async () =>
      input.recordToolIntent({
        toolCallId: callId,
        toolName: "run",
        phase: "intent",
        inputDigest: await toolCallInputDigest(request),
      }),
    ).pipe(
      Effect.mapError(
        () =>
          new ProgramPlaceRefusal({
            message:
              "Outer could not record this command before it runs, so it does not run.",
          }),
      ),
      Effect.flatMap(
        (
          recorded,
        ): Effect.Effect<
          Option.Option<ProgramRunResult>,
          ProgramPlaceRefusal
        > =>
          recorded.disposition === "recorded"
            ? Effect.succeed(Option.none())
            : recorded.disposition === "kept" &&
                recorded.kept !== undefined &&
                takesKept
              ? Effect.succeed(Option.some(recorded.kept))
              : Effect.fail(
                  new ProgramPlaceRefusal({
                    message: recorded.message ?? CUT_OFF_COMMAND,
                  }),
                ),
      ),
    )

  const allowed = new Set(input.operations)

  const inPlace = (
    request: PlaceCallRequest,
    signal: AbortSignal,
    waitsOutside: ProgramPlaceCallContext["waitsOutside"],
  ): Effect.Effect<PlaceAnswer | "local", ProgramPlaceRefusal> =>
    Effect.tryPromise({
      try: () =>
        input.callPlace(request, {
          signal,
          ...(waitsOutside === undefined ? {} : { onSetupWait: waitsOutside }),
        }),
      catch: (cause) =>
        new ProgramPlaceRefusal({
          message: `interrupted: the call to ${request.placeId ?? "the Attempt’s Place"} was cut off before its answer came back, so it may have run there; it is not run again. ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    }).pipe(
      Effect.flatMap(
        (result): Effect.Effect<PlaceAnswer | "local", ProgramPlaceRefusal> =>
          result.ok
            ? Effect.succeed(result.answer)
            : result.code === "local" && input.defaultPlace() === undefined
              ? Effect.succeed("local" as const)
              : Effect.fail(placeRefusal(result)),
      ),
    )

  const runInPlace = (
    request: ProgramRunRequest,
    context: ProgramPlaceCallContext,
  ) =>
    Effect.gen(function* () {
      const { callId, signal, waitsOutside } = context
      const timeoutMs = clampRunTimeoutMs(request.timeoutMs)
      const hasStdin = request.stdin !== undefined && request.stdin.length > 0
      const foreground =
        request.place !== undefined &&
        input.defaultPlace() !== undefined &&
        !hasStdin &&
        request.tty !== true
          ? input.foreground
          : undefined
      const usesProcessStream =
        request.place !== undefined &&
        !hasStdin &&
        request.tty !== true &&
        (foreground !== undefined || timeoutMs !== undefined)
      const placeRequest: PlaceCallRequest = {
        placeId: request.place,
        toolCallId: callId,
        toolName: "run",
        inputDigest: yield* Effect.promise(() => toolCallInputDigest(request)),
        operation: usesProcessStream
          ? { kind: "process.start", command: request.command }
          : {
              kind: "run",
              command: request.command,
              stdin: request.stdin,
              tty: request.tty,
            },
      }
      const answer = yield* !usesProcessStream && timeoutMs !== undefined
        ? Effect.suspend(() => {
            const timeoutController = new AbortController()
            let remainingMs = timeoutMs
            let startedAtMs: number | undefined
            let timer: ReturnType<typeof setTimeout> | undefined
            let timedOut = false
            const pauseTimer = () => {
              if (timer !== undefined) {
                clearTimeout(timer)
                timer = undefined
              }
              if (startedAtMs !== undefined) {
                remainingMs = Math.max(
                  0,
                  remainingMs - (Date.now() - startedAtMs),
                )
                startedAtMs = undefined
              }
            }
            const resumeTimer = () => {
              if (timedOut || timer !== undefined || signal.aborted) return
              if (remainingMs <= 0) {
                timedOut = true
                timeoutController.abort()
                return
              }
              startedAtMs = Date.now()
              timer = setTimeout(() => {
                timer = undefined
                startedAtMs = undefined
                timedOut = true
                timeoutController.abort()
              }, remainingMs)
            }
            const guardedWaitsOutside = (statement: string | null) => {
              if (statement !== null && statement.trim().length > 0)
                pauseTimer()
              else resumeTimer()
              waitsOutside?.(statement)
            }
            resumeTimer()
            return inPlace(
              placeRequest,
              AbortSignal.any([signal, timeoutController.signal]),
              guardedWaitsOutside,
            ).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  pauseTimer()
                }),
              ),
              Effect.catch((refusal) =>
                timedOut && !signal.aborted
                  ? Effect.succeed({
                      kind: "timed_out" as const,
                      timeoutMs,
                    })
                  : Effect.fail(refusal),
              ),
            )
          })
        : inPlace(placeRequest, signal, waitsOutside)
      if (answer === "local") return answer
      if (answer.kind === "timed_out")
        return timedOutRunResult("", "", answer.timeoutMs)
      const placeId = request.place
      if (answer.kind === "process.start" && usesProcessStream && placeId) {
        const completed = yield* Effect.tryPromise({
          try: () =>
            foreground
              ? foreground.follow({
                  context,
                  command: request.command,
                  placeId,
                  processId: answer.processId,
                  call: input.callPlace,
                  child: input.command,
                  timeoutMs,
                })
              : followForegroundProcess({
                  context,
                  command: request.command,
                  placeId,
                  processId: answer.processId,
                  call: input.callPlace,
                  timeoutMs,
                }),
          catch: () =>
            new ProgramPlaceRefusal({
              message:
                "interrupted: The workspace command started but its result is unconfirmed. Check work() and the Task's files before trying again.",
            }),
        })
        if ("exceeded" in completed)
          return yield* new ProgramPlaceRefusal({
            message:
              "The workspace command finished with more than 16 MiB on one stream. Inspect its effects before trying again and direct large output to a file.",
          })
        return completed
      }
      if (answer.kind !== "run")
        return yield* new ProgramPlaceRefusal({
          message: `${request.place ?? "The Attempt’s Place"} answered a run() with ${answer.kind}.`,
        })
      return {
        stdout: answer.stdout,
        stderr: answer.stderr,
        exitCode: answer.exitCode,
        ...(answer.cwd === undefined ? {} : { cwd: answer.cwd }),
      }
    })

  const readBytesInPlace = (
    request: ProgramReadRequest,
    callKind: "read" | "read-image",
    signal: AbortSignal,
    waitsOutside: ProgramPlaceCallContext["waitsOutside"],
  ) =>
    Effect.gen(function* () {
      const answer = yield* inPlace(
        {
          placeId: request.place,
          toolCallId: `${callKind}:${yield* Effect.promise(() => toolCallInputDigest(request))}`,
          toolName: "read",
          operation: {
            kind: "file.read",
            path: request.path,
            length: MAX_PROGRAM_READ_BYTES + 1,
          },
        },
        signal,
        waitsOutside,
      )
      if (answer === "local") return undefined
      if (answer.kind !== "file.read")
        return yield* new ProgramPlaceRefusal({
          message: `${request.place ?? "The Attempt’s Place"} answered a read() with ${answer.kind}.`,
        })
      const decoded = Base64.decode(answer.content)
      if (Result.isFailure(decoded))
        return yield* new ProgramPlaceRefusal({
          message: `${request.place ?? "The Attempt’s Place"} returned unreadable bytes for ${request.path}.`,
        })
      const bytes = decoded.success
      if (
        bytes.byteLength > MAX_PROGRAM_READ_BYTES ||
        answer.size > MAX_PROGRAM_READ_BYTES
      )
        return yield* new ProgramPlaceRefusal({
          message: `The file ${request.path} is larger than the ${String(MAX_PROGRAM_READ_BYTES)}-byte read limit.`,
        })
      return bytes
    })

  const readPlaceBytes = (
    request: ProgramReadRequest,
    callKind: "read" | "read-image",
    context: Omit<ProgramPlaceCallContext, "callId">,
  ) =>
    Effect.gen(function* () {
      const place = request.place ?? input.defaultPlace()
      const placed = yield* readBytesInPlace(
        place === undefined ? request : { ...request, place },
        callKind,
        context.signal,
        context.waitsOutside,
      )
      if (placed !== undefined) return placed
      return yield* readLocalBytes(
        request.path,
        programExecution(context.executionId),
      )
    })

  const readOnlyCommand = async (
    request: RunnerReadOnlyCommand,
  ): Promise<RunnerReadOnlyCommandResult> => {
    const shell = [...executions.values()].at(-1)?.shell ?? input.openShell()
    if (shell.readOnly === undefined)
      return {
        kind: "refused",
        message: "This Task's commands do not run in a virtual sandbox.",
      }
    return { kind: "ran", ...(await shell.readOnly(request)) }
  }

  const runHere = (
    request: ProgramRunRequest,
    context: ProgramPlaceCallContext,
    takesKept: boolean,
  ) =>
    Effect.gen(function* () {
      const kept = yield* intend(context.callId, request, takesKept)
      if (Option.isSome(kept)) {
        const result = kept.value
        const explained =
          result.exitCode === 0
            ? null
            : withRefusedFolderWriteMessage({
                result: result.stderr,
                folders: input.folders,
              })
        yield* recordRanResult(context.callId, result)
        return { ...result, stderr: explained ?? result.stderr }
      }
      yield* authorize(request, context).pipe(
        Effect.tapError(() => recordResult(context.callId).pipe(Effect.ignore)),
      )
      const result = yield* execute(
        request,
        context.signal,
        programExecution(context.executionId),
      ).pipe(
        Effect.tapError(() => recordResult(context.callId).pipe(Effect.ignore)),
      )
      yield* recordRanResult(context.callId, result)
      return result
    })

  const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

  const writeFile = (
    request: ProgramWriteRequest,
    context: {
      readonly signal: AbortSignal
      readonly callId: string
      readonly executionId: string
    },
  ) =>
    Effect.gen(function* () {
      const result = yield* Effect.tryPromise({
        try: () =>
          input.callPlace(
            {
              ...((request.place ?? input.defaultPlace()) === undefined
                ? {}
                : { placeId: request.place ?? input.defaultPlace() }),
              toolCallId: context.callId,
              toolName: "write",
              operation: {
                kind: "file.write",
                path: request.path,
                content: Base64.encode(
                  new TextEncoder().encode(request.content),
                ),
              },
            },
            { signal: context.signal },
          ),
        catch: (cause) =>
          new ProgramPlaceRefusal({
            message: `interrupted: the write of ${request.path} was cut off before its answer came back, so it may have been written; it is not written again. ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      })
      if (result.ok) return null
      if (result.code !== "local" || input.defaultPlace() !== undefined)
        return yield* placeRefusal(result)
      const ran = yield* runHere(
        {
          command: `mkdir -p -- "$(dirname -- ${quoted(request.path)})" && cat > ${quoted(request.path)}`,
          stdin: request.content,
        },
        context,
        false,
      )
      if (ran.exitCode !== 0)
        return yield* new ProgramPlaceRefusal({
          message:
            ran.stderr.trim() ||
            `${request.path} could not be written (exit ${String(ran.exitCode)}).`,
        })
      return null
    })

  const toolInPlace = (
    request: ProgramToolInPlaceRequest,
    context: { readonly signal: AbortSignal; readonly callId: string },
  ) =>
    Effect.gen(function* () {
      if (input.toolBoundary === "none")
        return yield* new ProgramPlaceRefusal({
          message: "An Attempt with no tools calls no tools.",
        })
      const result = yield* Effect.tryPromise({
        try: () =>
          input.callPlace(
            {
              placeId: request.place,
              toolCallId: context.callId,
              toolName: request.path,
              operation: {
                kind: "mcp.call",
                server: { tool: request.path },
                name: request.path.split(".").at(-1) ?? request.path,
                ...(request.input === undefined
                  ? {}
                  : { arguments: request.input }),
                callId: context.callId,
              },
            },
            { signal: context.signal },
          ),
        catch: (cause) =>
          new ProgramPlaceRefusal({
            message: `interrupted: the call of ${request.path} in ${request.place} was cut off before its answer came back, so it may have run there; it is not run again. ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      })
      if (!result.ok)
        return yield* result.code === "local"
          ? new ProgramPlaceRefusal({
              message: `${request.place} is this Task's own place, so call ${request.path} without a place.`,
            })
          : placeRefusal(result)
      if (result.answer.kind !== "mcp.call")
        return yield* new ProgramPlaceRefusal({
          message: `${request.place} answered ${request.path} with ${result.answer.kind}.`,
        })
      return result.answer.result
    })

  const sourceReader = (signal: AbortSignal) => {
    const place = input.defaultPlace()
    return async (path: string, remaining: number) => {
      if (!place || place !== input.defaultPlace())
        throw new ProgramPlaceRefusal({
          message:
            "Choose one available Place for this script and its helpers.",
        })
      const source = await Effect.runPromise(
        hooked({
          toolName: "read",
          callId: null,
          given: { path, place },
          request: ProgramReadRequest,
          result: Schema.String,
          run: (request) =>
            Effect.gen(function* () {
              if (request.path !== path)
                return yield* new ProgramPlaceRefusal({
                  message: "A read hook changed the program location.",
                })
              const answer = yield* inPlace(
                {
                  placeId: place,
                  toolCallId: "source:" + crypto.randomUUID(),
                  toolName: "read",
                  operation: {
                    kind: "file.read",
                    taskFile: true,
                    path,
                    length: remaining + 1,
                  },
                },
                signal,
                undefined,
              )
              if (
                answer === "local" ||
                answer.kind !== "file.read" ||
                !answer.revision
              )
                return yield* new ProgramPlaceRefusal({
                  message:
                    "This Place cannot capture a Task file at a verified revision.",
                })
              const bytes = Base64.decode(answer.content)
              if (
                Result.isFailure(bytes) ||
                answer.size !== bytes.success.byteLength ||
                answer.size > remaining
              )
                return yield* new ProgramPlaceRefusal({
                  message: "Incomplete or oversized TypeScript program.",
                })
              return yield* Effect.try({
                try: () =>
                  new TextDecoder("utf-8", {
                    fatal: true,
                    ignoreBOM: true,
                  }).decode(bytes.success),
                catch: () =>
                  new ProgramPlaceRefusal({
                    message: "A TypeScript file must be UTF-8.",
                  }),
              })
            }),
        }),
        { signal },
      )
      return source
    }
  }

  const startCommand = (
    request: ProgramCommandChildRequest,
    context: ProgramPlaceCallContext,
  ) =>
    Effect.runPromise(
      hooked({
        toolName: "run",
        callId: context.callId,
        given: request,
        request: ProgramCommandChildRequest,
        result: Schema.Struct({
          taskId: Schema.NonEmptyString,
          key: Schema.NonEmptyString,
        }),
        run: (checked) =>
          Effect.gen(function* () {
            if (checked.command !== request.command)
              return yield* new ProgramPlaceRefusal({
                message:
                  "A hook changed the command selected for this child. Submit the revised command explicitly.",
                decided: true,
              })
            yield* authorize(checked, context, true)
            const answer = yield* Effect.tryPromise({
              try: () =>
                input.command(
                  {
                    action: "start",
                    toolCallId: context.callId,
                    command: checked.command,
                    placeId: checked.place,
                    title: "Workspace command",
                  },
                  { signal: context.signal },
                ),
              catch: () =>
                new ProgramPlaceRefusal({
                  message:
                    "interrupted: The command child may already have started. Check work() before trying again.",
                }),
            })
            if (!answer.ok)
              return yield* new ProgramPlaceRefusal({ message: answer.message })
            if (!("taskId" in answer))
              return yield* new ProgramPlaceRefusal({
                message:
                  "interrupted: The command child returned no Task handle. Check work() before trying again.",
              })
            return { taskId: answer.taskId, key: "command:" + context.callId }
          }),
      }),
      { signal: context.signal },
    )

  const access: Pick<
    ProgramPlaceHost,
    "sourceReader" | "waitForChild" | "job" | "startCommand" | "selectAccount"
  > = {}
  if (input.toolBoundary !== "none") {
    if (allowed.has("read")) access.sourceReader = sourceReader
    access.selectAccount = async (
      { accountAlias, callableAddress },
      { callId, executionId, signal },
    ) => {
      const result = await job(
        {
          input: { kind: "select_account", accountAlias, callableAddress },
          callId,
          executionId,
        },
        signal,
      )
      if (
        result.ok &&
        "kind" in result &&
        result.kind === "selected_space_account"
      )
        return { kind: result.kind }
      if (!result.ok || !("accountId" in result))
        throw new ProgramPlaceRefusal({
          message: "The chosen account cannot be used with this provider.",
          decided: true,
        })
      return { kind: "account_id", accountId: result.accountId }
    }
    access.waitForChild = input.waitForChild
    if (allowed.has("run")) access.startCommand = startCommand
    if (allowed.has("read") || allowed.has("run"))
      access.job = async (request, context) => {
        const reading = isProgramResourceRead(request)
        if (
          request.kind === "select_account" ||
          !allowed.has(reading ? "read" : "run")
        )
          return {
            ok: false,
            error: {
              _tag: "SpaceResourceFailure",
              code: "denied",
              message: "This program operation is not available to this Task.",
              next: "stop",
            },
          }
        const { signal, callId, executionId, waitsOutside } = context
        waitsOutside?.(
          request.kind === "wait"
            ? "Waiting for the selected worker"
            : reading
              ? "Reading the Folder with the Task holder"
              : "Checking the job with the Task holder",
        )
        try {
          const result = await job(
            { input: request, callId, executionId },
            signal,
          )
          if (
            !result.ok ||
            !("receiptId" in result) ||
            result.state !== "failed" ||
            result.exitCode === undefined ||
            (result.error?.code !== "invalid_request" &&
              result.error?.code !== "interrupted")
          )
            return result
          const interrupted =
            result.error.code === "interrupted" ||
            result.exitCode === null ||
            result.exitCode < 0
          if (!interrupted && result.exitCode === 0) return result
          return {
            ...result,
            error: {
              ...result.error,
              code: interrupted ? "interrupted" : "command_failed",
              next: "stop",
            },
          }
        } finally {
          waitsOutside?.(null)
        }
      }
  }
  return {
    ...access,
    withdrawnTools: input.withdrawnTools,
    currentPlace: input.defaultPlace,
    resourceScope: async (scope) => {
      const current = await input.listPlaces({ resources: true, scope })
      const original = scopes.get(scope.executionId) ?? scope.frozen
      if (original !== undefined && original !== current.scope)
        throw new ProgramPlaceRefusal({
          message:
            "interrupted: The original resource scope cannot be verified. Review prior effects before trying a new program.",
          decided: true,
        })
      if (current.scope !== undefined)
        scopes.set(scope.executionId, current.scope)
      return current
    },
    resources: async () =>
      (await input.listPlaces({ resources: true })).resources,
    planCommand: async (request) => {
      const place = input.defaultPlace()
      if (!place || !allowed.has("run") || input.toolBoundary === "none")
        return undefined
      return (await input.listPlaces({ compute: { ...request, place } }))
        .planned
    },
    readOnlyCommand,
    toolInPlace: (request, context) =>
      Effect.runPromise(toolInPlace(request, context), {
        signal: context.signal,
      }),
    write: (request, context) =>
      Effect.runPromise(
        Effect.gen(function* () {
          if (!allowed.has("run")) return yield* operationOff("write")
          if (input.toolBoundary === "none")
            return yield* new ProgramPlaceRefusal({
              message: "An Attempt with no tools writes no files.",
            })
          return yield* hooked({
            toolName: "write",
            callId: context.callId,
            given: request,
            request: ProgramWriteRequest,
            result: Schema.Null,
            run: (hookedRequest) => writeFile(hookedRequest, context),
          }).pipe(Effect.asVoid)
        }),
        { signal: context.signal },
      ),
    read: (request, context) =>
      Effect.runPromise(
        allowed.has("read")
          ? hooked({
              toolName: "read",
              callId: null,
              given: request,
              request: ProgramReadRequest,
              result: Schema.String,
              run: (hookedRequest) =>
                readPlaceBytes(hookedRequest, "read", context).pipe(
                  Effect.flatMap((bytes) =>
                    decodeProgramText(bytes, hookedRequest.path),
                  ),
                ),
            })
          : Effect.fail(operationOff("read")),
        { signal: context.signal },
      ),
    readImage: (request, context) =>
      Effect.runPromise(
        allowed.has("read")
          ? hooked({
              toolName: "read",
              callId: null,
              given: request,
              request: ProgramReadRequest,
              result: ProgramImageResult,
              run: (hookedRequest) =>
                Effect.gen(function* () {
                  const bytes = yield* readPlaceBytes(
                    hookedRequest,
                    "read-image",
                    context,
                  )
                  const mimeType = sniffSupportedImageMime(bytes)
                  if (mimeType === undefined) {
                    const text = decodeTextFile(bytes, hookedRequest.path)
                    const kind = text.ok
                      ? "a text file"
                      : text.detected.kind === "binary"
                        ? `a ${text.detected.description}`
                        : `a ${text.detected.mimeType} file`
                    return yield* new ProgramPlaceRefusal({
                      message: `The file ${hookedRequest.path} is ${kind}, not a PNG, JPEG, GIF, or WebP image. Use read() for text or attach it with tools.tasks.sendMessage.`,
                    })
                  }
                  const saved = yield* Effect.tryPromise({
                    try: () =>
                      input.toolFiles.saveProgramImage({
                        bytes,
                        mimeType,
                        sourcePath: hookedRequest.path,
                      }),
                    catch: (cause) =>
                      new ProgramPlaceRefusal({
                        message:
                          cause instanceof Error
                            ? cause.message
                            : String(cause),
                      }),
                  })
                  if (!saved.ok)
                    return yield* new ProgramPlaceRefusal({
                      message: saved.message,
                    })
                  return saved.file
                }),
            })
          : Effect.fail(operationOff("read")),
        { signal: context.signal },
      ),
    run: (request, context) =>
      Effect.runPromise(
        Effect.gen(function* () {
          if (!allowed.has("run")) return yield* operationOff("run")
          if (input.toolBoundary === "none")
            return yield* new ProgramPlaceRefusal({
              message: "An Attempt with no tools runs no commands.",
            })
          return yield* hooked({
            toolName: "run",
            callId: context.callId,
            given: request,
            request: ProgramRunRequest,
            result: ProgramRunResult,
            run: (hookedRequest) =>
              Effect.gen(function* () {
                const place = hookedRequest.place ?? input.defaultPlace()
                const placed = yield* runInPlace(
                  place === undefined
                    ? hookedRequest
                    : { ...hookedRequest, place },
                  context,
                )
                if (placed !== "local") return placed
                return yield* runHere(hookedRequest, context, true)
              }),
          })
        }),
        { signal: context.signal },
      ),
    settle: ({ executionId }) => settleProgram(executionId),
  }
}
