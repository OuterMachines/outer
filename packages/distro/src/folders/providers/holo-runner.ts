import {
  CommandFailed,
  type CommandInput,
  type CommandOutput,
  type CommandRunnerApi,
} from "@outermachines/holo/command"
import type { ProtocolProviderRuntimePackHostControl } from "@outer/services/protocol"
import {
  runtimePackSessions,
  streamRuntimePackCommand,
} from "@outer/services/folder-kind"
import { GATEWAY_GIT_FLAGS } from "@outermachines/holo/copy/task-copy-git"
import { Effect, type Layer, Predicate } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

const DEFAULT_TIMEOUT_MS = 120_000

const refusalCode = (refusal: unknown) => {
  const data = Predicate.hasProperty(refusal, "data") ? refusal.data : null
  return Predicate.hasProperty(data, "code") && Predicate.isString(data.code)
    ? data.code
    : null
}

const refusalText = (refusal: unknown, tool: string) =>
  Predicate.isError(refusal) && refusal.message.trim() !== ""
    ? refusal.message.trim()
    : `The host did not run the ${tool} runtime-pack command.`

const failed = (input: CommandInput, message: string) =>
  new CommandFailed({
    message,
    command: input.cmd,
    exitCode: -1,
    stderr: "",
    stdout: "",
  })

const timeoutOf = (command: CommandInput) =>
  command.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : command.timeoutMs

const stdinBytes = (stdin: CommandInput["stdin"]) =>
  typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin

export const runtimePackHoloRunner = (input: {
  readonly control: ProtocolProviderRuntimePackHostControl
  readonly grantRef: string
  readonly jjGrantRef?: string | undefined
  readonly platformLayer: Layer.Layer<FileSystem | Path>
}): CommandRunnerApi => {
  const sessions = runtimePackSessions(input.control)

  const resolveCommand = (command: CommandInput) => {
    const program = command.cmd[0]
    if (program === "git") {
      return Effect.succeed({
        grantRef: input.grantRef,
        args: [...GATEWAY_GIT_FLAGS, ...command.cmd.slice(1)],
        prefixLength: GATEWAY_GIT_FLAGS.length,
        label: "Git",
        name: "git",
      })
    }
    if (program === "jj" && input.jjGrantRef !== undefined) {
      return Effect.succeed({
        grantRef: input.jjGrantRef,
        args: command.cmd.slice(1),
        prefixLength: 0,
        label: "Jujutsu",
        name: "jj",
      })
    }
    return Effect.fail(
      failed(
        command,
        `Outer does not run ${program ?? "nothing"} through this Folder runner.`,
      ),
    )
  }

  const environmentOf = (command: CommandInput) => ({ ...command.env })

  const streamed = (
    command: CommandInput,
    resolved: {
      readonly grantRef: string
      readonly args: ReadonlyArray<string>
      readonly label: string
    },
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path
        const gitDir = resolved.args[resolved.args.indexOf("--git-dir") + 1]
        if (
          sessions === null ||
          !resolved.args.includes("--git-dir") ||
          !gitDir
        )
          return yield* Effect.fail(
            failed(
              command,
              `${resolved.label} command output exceeded its bound, and this computer cannot stream it.`,
            ),
          )
        const fileSystem = yield* FileSystem
        const folder = yield* fileSystem.makeTempDirectoryScoped({
          directory: path.dirname(gitDir),
          prefix: "holo-output-",
        })
        const stdout = path.join(folder, "stdout")
        const given = stdinBytes(command.stdin)
        const stdinPath =
          given === undefined ? null : path.join(folder, "stdin")
        if (stdinPath !== null && given !== undefined)
          yield* fileSystem.writeFile(stdinPath, given)
        const request = {
          grantRef: resolved.grantRef,
          args: resolved.args,
          environment: environmentOf(command),
        }
        if (command.cwd !== undefined)
          Object.assign(request, { workingDirectory: command.cwd })
        const timeoutMs = timeoutOf(command)
        if (timeoutMs !== null) Object.assign(request, { timeoutMs })
        const outcome = yield* streamRuntimePackCommand({
          sessions,
          command: request,
          stdinPath,
          stdoutPath: stdout,
        }).pipe(Effect.result)
        if (outcome._tag === "Failure") {
          if (outcome.failure.code !== "command_failed")
            return yield* Effect.fail(failed(command, outcome.failure.message))
          return {
            exitCode: 1,
            stdout: new Uint8Array(0),
            stderr: outcome.failure.message,
          } satisfies CommandOutput
        }
        return {
          exitCode: 0,
          stdout: yield* fileSystem.readFile(stdout),
          stderr: "",
        } satisfies CommandOutput
      }),
    ).pipe(
      Effect.provide(input.platformLayer),
      Effect.mapError((cause) =>
        Predicate.isTagged(cause, "CommandFailed")
          ? cause
          : failed(
              command,
              `${resolved.label}'s output could not be kept: ${cause.message}`,
            ),
      ),
    )

  const executed = (
    command: CommandInput,
    resolved: {
      readonly grantRef: string
      readonly args: ReadonlyArray<string>
    },
  ) => {
    const given = stdinBytes(command.stdin)
    const request = {
      grantRef: resolved.grantRef,
      args: resolved.args,
      environment: environmentOf(command),
    }
    if (command.cwd !== undefined)
      Object.assign(request, { workingDirectory: command.cwd })
    const timeoutMs = timeoutOf(command)
    if (timeoutMs !== null) Object.assign(request, { timeoutMs })
    if (command.credentials !== undefined && command.credentials.length > 0)
      Object.assign(request, { credentialBindings: [...command.credentials] })
    if (command.confine !== undefined)
      Object.assign(request, {
        sandbox: {
          localHttpPorts: [],
          readPaths: command.confine.reads,
          writePaths: command.confine.writes,
        },
      })
    if (given !== undefined)
      Object.assign(request, {
        stdinBase64: Buffer.from(given).toString("base64"),
      })
    return Effect.tryPromise({
      try: () => input.control.execute(request),
      catch: (refusal) => refusal,
    })
  }

  return {
    run: (command) =>
      Effect.gen(function* () {
        const resolved = yield* resolveCommand(command)
        const answered = yield* executed(command, resolved).pipe(Effect.result)
        if (answered._tag === "Failure") {
          const code = refusalCode(answered.failure)
          if (code === "output_limit" && command.confine === undefined)
            return yield* streamed(command, resolved)
          return yield* Effect.fail(
            failed(
              command,
              code === "confinement_unavailable"
                ? `Outer runs ${resolved.label} on a Task's copy only inside a sandbox, and this computer cannot make one. ${refusalText(answered.failure, resolved.label)} Install bubblewrap at /usr/bin/bwrap, then try again.`
                : refusalText(answered.failure, resolved.label),
            ),
          )
        }
        const result = answered.success
        if (result.timedOut || result.status === null)
          return yield* Effect.fail(
            failed(
              command,
              `${resolved.name} ${resolved.args.slice(resolved.prefixLength, resolved.prefixLength + 3).join(" ")} was stopped: ${result.stderr.trim() || "it did not finish in time"}`,
            ),
          )
        const stdout = Buffer.from(result.stdoutBase64, "base64")
        if (
          command.maxOutputBytes !== undefined &&
          stdout.byteLength > command.maxOutputBytes
        )
          return yield* Effect.fail(
            failed(
              command,
              `${resolved.name} wrote more than ${String(command.maxOutputBytes)} bytes and was stopped.`,
            ),
          )
        return {
          exitCode: result.status,
          stdout: new Uint8Array(stdout),
          stderr: result.stderr,
        } satisfies CommandOutput
      }),
  }
}
