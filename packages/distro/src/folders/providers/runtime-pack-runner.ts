import {
  runtimePackSessions,
  streamRuntimePackCommand,
} from "@outer/services/folder-kind"
import type {
  ProtocolProviderRuntimePackCredentialBinding,
  ProtocolProviderRuntimePackHostControl,
  ProtocolProviderRuntimePackSandbox,
} from "@outer/services/protocol"
import { Effect, type Layer, Predicate } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { hostRefusalCode } from "#outer/folders/providers/provider-common"

export const DEFAULT_RUNTIME_PACK_TIMEOUT_MS = 120_000

const MAXIMUM_INLINE_STDIN_BYTES = 3 * 1024 * 1024

type RuntimePackCommandRequest = {
  readonly grantRef: string
  readonly label: string
  readonly args: ReadonlyArray<string>
  readonly workingDirectory?: string | undefined
  readonly environment: Readonly<Record<string, string>>
  readonly credentialBindings?:
    | ReadonlyArray<ProtocolProviderRuntimePackCredentialBinding>
    | undefined
  readonly sandbox?: ProtocolProviderRuntimePackSandbox | undefined
  readonly stdin?: Uint8Array | undefined
  readonly timeoutMs?: number | null | undefined
  readonly maxOutputBytes?: number | undefined
}

type RuntimePackCommandResult = {
  readonly status: number | null
  readonly stdout: Buffer
  readonly stderr: string
  readonly timedOut: boolean
}

class RuntimePackCommandRefused {
  readonly _tag = "RuntimePackCommandRefused"
  readonly code: string | null
  readonly message: string
  readonly cause: unknown
  constructor(input: {
    readonly code: string | null
    readonly message: string
    readonly cause?: unknown
  }) {
    this.code = input.code
    this.message = input.message
    this.cause = input.cause
  }
}

const refusalMessage = (refusal: unknown, label: string) =>
  Predicate.isError(refusal) && refusal.message.trim() !== ""
    ? refusal.message.trim()
    : `The host did not run the ${label} runtime-pack command.`

const DEFAULT_STREAMED_MAX_OUTPUT_BYTES = 64 * 1024 * 1024

function spoolParentOf(request: RuntimePackCommandRequest, path: Path) {
  if (request.sandbox !== undefined) return undefined
  const gitDirIndex = request.args.indexOf("--git-dir")
  const gitDir = gitDirIndex === -1 ? undefined : request.args[gitDirIndex + 1]
  if (gitDir === undefined || gitDir === "" || path.basename(gitDir) === ".git")
    return undefined
  return path.dirname(gitDir)
}

function sessionCommandOf(request: RuntimePackCommandRequest) {
  const command: Parameters<
    NonNullable<ProtocolProviderRuntimePackHostControl["openSession"]>
  >[0] = {
    grantRef: request.grantRef,
    args: request.args,
    environment: request.environment,
  }
  if (request.workingDirectory !== undefined)
    Object.assign(command, { workingDirectory: request.workingDirectory })
  if (
    request.credentialBindings !== undefined &&
    request.credentialBindings.length > 0
  )
    Object.assign(command, {
      credentialBindings: [...request.credentialBindings],
    })
  if (request.sandbox !== undefined)
    Object.assign(command, { sandbox: request.sandbox })
  if (request.timeoutMs !== undefined && request.timeoutMs !== null)
    Object.assign(command, { timeoutMs: request.timeoutMs })
  return command
}

function runStreamed(input: {
  readonly control: ProtocolProviderRuntimePackHostControl
  readonly request: RuntimePackCommandRequest
  readonly platformLayer: Layer.Layer<FileSystem | Path>
  readonly reason: "output_limit" | "large_stdin"
}) {
  const { control, request } = input
  const sessions = runtimePackSessions(control)
  if (sessions === null)
    return Effect.fail(
      new RuntimePackCommandRefused({
        code:
          input.reason === "output_limit" ? "output_limit" : "invalid_request",
        message:
          input.reason === "output_limit"
            ? `${request.label} command output exceeded its bound, and this computer cannot stream it.`
            : `${request.label} command input exceeded its inline bound, and this computer cannot stream it.`,
      }),
    )
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const spoolParent = spoolParentOf(request, path)
      const folder = yield* spoolParent === undefined
        ? fileSystem.makeTempDirectoryScoped({ prefix: "outer-rp-stream-" })
        : fileSystem.makeTempDirectoryScoped({
            directory: spoolParent,
            prefix: "outer-rp-stream-",
          })
      const stdoutPath = path.join(folder, "stdout")
      const stdinPath =
        request.stdin === undefined ? null : path.join(folder, "stdin")
      if (stdinPath !== null && request.stdin !== undefined)
        yield* fileSystem.writeFile(stdinPath, request.stdin)
      const streamInput: Parameters<typeof streamRuntimePackCommand>[0] = {
        sessions,
        command: sessionCommandOf(request),
        stdinPath,
        stdoutPath,
        acceptedExitCodes: "any",
        maxOutputBytes:
          request.maxOutputBytes ?? DEFAULT_STREAMED_MAX_OUTPUT_BYTES,
      }
      const outcome = yield* streamRuntimePackCommand(streamInput).pipe(
        Effect.result,
      )
      if (outcome._tag === "Failure") {
        const failure = outcome.failure
        const code =
          failure.code === "command_not_run"
            ? hostRefusalCode(failure.cause)
            : failure.code
        return yield* Effect.fail(
          new RuntimePackCommandRefused({
            code,
            message: failure.message,
            cause: failure,
          }),
        )
      }
      const bytes = yield* fileSystem.readFile(stdoutPath)
      return {
        status: outcome.success.exitCode,
        stdout: Buffer.from(bytes),
        stderr: outcome.success.stderr,
        timedOut: false,
      } satisfies RuntimePackCommandResult
    }),
  ).pipe(
    Effect.provide(input.platformLayer),
    Effect.mapError((cause) =>
      cause instanceof RuntimePackCommandRefused
        ? cause
        : new RuntimePackCommandRefused({
            code: null,
            message: `${request.label}'s streamed output could not be kept: ${Predicate.isError(cause) ? cause.message : String(cause)}`,
            cause,
          }),
    ),
  )
}

export function executeRuntimePackCommand(input: {
  readonly control: ProtocolProviderRuntimePackHostControl
  readonly request: RuntimePackCommandRequest
  readonly platformLayer: Layer.Layer<FileSystem | Path>
}): Effect.Effect<RuntimePackCommandResult, RuntimePackCommandRefused> {
  const { control, platformLayer, request } = input
  if (
    request.stdin !== undefined &&
    request.stdin.byteLength > MAXIMUM_INLINE_STDIN_BYTES
  )
    return runStreamed({
      control,
      request,
      platformLayer,
      reason: "large_stdin",
    })
  const executeRequest: Parameters<
    ProtocolProviderRuntimePackHostControl["execute"]
  >[0] = sessionCommandOf(request)
  if (request.stdin !== undefined)
    Object.assign(executeRequest, {
      stdinBase64: Buffer.from(request.stdin).toString("base64"),
    })
  return Effect.tryPromise({
    try: () => control.execute(executeRequest),
    catch: (refusal) => refusal,
  }).pipe(
    Effect.matchEffect({
      onSuccess: (result) =>
        Effect.succeed({
          status: result.status,
          stdout: Buffer.from(result.stdoutBase64, "base64"),
          stderr: result.stderr,
          timedOut: result.timedOut,
        } satisfies RuntimePackCommandResult),
      onFailure: (refusal) => {
        const code = hostRefusalCode(refusal)
        if (code === "output_limit")
          return runStreamed({
            control,
            request,
            platformLayer,
            reason: "output_limit",
          })
        return Effect.fail(
          new RuntimePackCommandRefused({
            code,
            message: refusalMessage(refusal, request.label),
            cause: refusal,
          }),
        )
      },
    }),
  )
}
