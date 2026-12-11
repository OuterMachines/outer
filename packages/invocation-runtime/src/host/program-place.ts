import {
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
  type SandboxRunInput,
  type WorkspaceWriteCommandSandbox,
  workspaceWriteSandboxedCommand,
} from "@outer/services/sandbox"
import type { RunnerHostBridgeApi } from "@outer/invocation-runtime/tools/host-bridge"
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

export type ProgramShell = Pick<CoreToolPlace, "exec" | "writeStdin"> & {
  readonly readFolderFile?: (path: string) => Promise<string>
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
  readonly defaultPlace: () => string | undefined
  readonly folders: ReadonlyArray<HarnessFolderView>
}): ProgramPlaceHost & {
  readonly readOnlyCommand: (
    request: RunnerReadOnlyCommand,
  ) => Promise<RunnerReadOnlyCommandResult>
} {
  const hooked = <I, A>(call: {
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
      const ran = yield* call.run(request)
      if (!before.afterHooks) return ran
      const after = yield* afterHooks({
        hook: input.toolCallHook,
        toolName: call.toolName,
        toolCallId: call.callId,
        input: before.input,
        result: ran,
        acceptTrailers: false,
      })
      if (after.kind === "failed")
        return yield* new ProgramPlaceRefusal({ message: after.message })
      if (after.changedBy === null) return ran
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
    if (execution === undefined) return
    await execution.shell.finish?.(() => Promise.resolve())
  }

  const read = (path: string, execution: ProgramExecution) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const paths = yield* Path.Path
      const resolved = paths.resolve(input.workspaceDirectory, path)
      if (!(yield* insideWorkspace(input.workspaceDirectory, resolved))) {
        yield* authorizeRead(resolved)
      } else {
        const readThroughShell = execution.shell.readFolderFile
        if (readThroughShell !== undefined)
          return yield* Effect.tryPromise({
            try: () =>
              readThroughShell(
                paths.relative(input.workspaceDirectory, resolved),
              ),
            catch: (cause) =>
              new ProgramPlaceRefusal({
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          })
      }
      const info = yield* fs
        .stat(resolved)
        .pipe(
          Effect.mapError(
            (cause) => new ProgramPlaceRefusal({ message: cause.message }),
          ),
        )
      if (Number(info.size) > MAX_PROGRAM_READ_BYTES)
        return yield* new ProgramPlaceRefusal({
          message: `The file ${resolved} is larger than the ${String(MAX_PROGRAM_READ_BYTES)}-byte read limit.`,
        })
      return yield* fs
        .readFileString(resolved)
        .pipe(
          Effect.mapError(
            (cause) => new ProgramPlaceRefusal({ message: cause.message }),
          ),
        )
    }).pipe(Effect.provide(BunServices.layer))

  const execute = (
    request: ProgramRunRequest,
    signal: AbortSignal,
    execution: ProgramExecution,
  ) =>
    Effect.tryPromise({
      try: async () => {
        const place = execution.shell
        const first = await place.exec(
          {
            command: request.command,
            cwd: input.workspaceDirectory,
            stdin: request.stdin ?? "",
            tty: request.tty,
            yieldTimeMs: COMMAND_POLL_MS,
          },
          { signal },
        )
        let stdout = appendBounded("", first.stdout)
        let stderr = appendBounded("", first.stderr)
        let current = first
        while (current.running === true && current.sessionId !== undefined) {
          current = await place.writeStdin(
            { sessionId: current.sessionId, yieldTimeMs: COMMAND_POLL_MS },
            { signal },
          )
          stdout = appendBounded(stdout, current.stdout)
          stderr = appendBounded(stderr, current.stderr)
        }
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

  const authorize = (command: string) =>
    Effect.tryPromise(() =>
      input.authorizePermission({
        sourceSpace: input.sourceSpace,
        toolName: "run",
        permission: "bash",
        patterns: [command],
        metadata: input.confines(command)
          ? { toolName: "run", decidedByHarness: true }
          : { toolName: "run" },
      }),
    ).pipe(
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

  let localPlace: string | undefined

  const inPlace = (
    request: PlaceCallRequest,
    signal: AbortSignal,
    waitsOutside: ProgramPlaceCallContext["waitsOutside"],
  ): Effect.Effect<PlaceAnswer | "local", ProgramPlaceRefusal> =>
    request.placeId === localPlace
      ? Effect.succeed("local")
      : Effect.tryPromise({
          try: () =>
            input.callPlace(request, {
              signal,
              ...(waitsOutside === undefined
                ? {}
                : { onSetupWait: waitsOutside }),
            }),
          catch: (cause) =>
            new ProgramPlaceRefusal({
              message: `interrupted: the call to ${request.placeId} was cut off before its answer came back, so it may have run there; it is not run again. ${cause instanceof Error ? cause.message : String(cause)}`,
            }),
        }).pipe(
          Effect.flatMap(
            (
              result,
            ): Effect.Effect<PlaceAnswer | "local", ProgramPlaceRefusal> =>
              result.ok
                ? Effect.succeed(result.answer)
                : result.code === "local" && input.defaultPlace() === undefined
                  ? Effect.sync(() => {
                      localPlace = request.placeId
                      return "local" as const
                    })
                  : Effect.fail(placeRefusal(result)),
          ),
        )

  const runInPlace = (
    request: ProgramRunRequest & { readonly place: string },
    callId: string,
    signal: AbortSignal,
    waitsOutside: ProgramPlaceCallContext["waitsOutside"],
  ) =>
    Effect.gen(function* () {
      const answer = yield* inPlace(
        {
          placeId: request.place,
          toolCallId: callId,
          toolName: "run",
          inputDigest: yield* Effect.promise(() =>
            toolCallInputDigest(request),
          ),
          operation: {
            kind: "run",
            command: request.command,
            stdin: request.stdin,
            tty: request.tty,
          },
        },
        signal,
        waitsOutside,
      )
      if (answer === "local") return answer
      if (answer.kind !== "run")
        return yield* new ProgramPlaceRefusal({
          message: `${request.place} answered a run() with ${answer.kind}.`,
        })
      return {
        stdout: answer.stdout,
        stderr: answer.stderr,
        exitCode: answer.exitCode,
      }
    })

  const readInPlace = (
    request: ProgramReadRequest & { readonly place: string },
    signal: AbortSignal,
    waitsOutside: ProgramPlaceCallContext["waitsOutside"],
  ) =>
    Effect.gen(function* () {
      const answer = yield* inPlace(
        {
          placeId: request.place,
          toolCallId: `read:${yield* Effect.promise(() => toolCallInputDigest(request))}`,
          toolName: "read",
          operation: { kind: "file.read", path: request.path },
        },
        signal,
        waitsOutside,
      )
      if (answer === "local") return answer
      if (answer.kind !== "file.read")
        return yield* new ProgramPlaceRefusal({
          message: `${request.place} answered a read() with ${answer.kind}.`,
        })
      return new TextDecoder().decode(
        Base64.decode(answer.content).pipe(
          Result.getOrElse(() => new Uint8Array()),
        ),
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
    context: {
      readonly signal: AbortSignal
      readonly callId: string
      readonly executionId: string
    },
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
      yield* authorize(request.command).pipe(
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
      if (request.place !== undefined) localPlace = request.place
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

  return {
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
                Effect.gen(function* () {
                  const place = hookedRequest.place ?? input.defaultPlace()
                  if (place !== undefined) {
                    const placed = yield* readInPlace(
                      { ...hookedRequest, place },
                      context.signal,
                      context.waitsOutside,
                    )
                    if (placed !== "local") return placed
                  }
                  return yield* read(
                    hookedRequest.path,
                    programExecution(context.executionId),
                  )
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
                if (place !== undefined) {
                  const placed = yield* runInPlace(
                    { ...hookedRequest, place },
                    context.callId,
                    context.signal,
                    context.waitsOutside,
                  )
                  if (placed !== "local") return placed
                }
                return yield* runHere(hookedRequest, context, true)
              }),
          })
        }),
        { signal: context.signal },
      ),
    settle: ({ executionId }) => settleProgram(executionId),
  }
}
