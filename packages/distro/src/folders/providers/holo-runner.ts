import {
  CommandFailed,
  type CommandInput,
  type CommandOutput,
  type CommandRunnerApi,
} from "@outermachines/holo/command"
import type { ProtocolProviderRuntimePackHostControl } from "@outer/services/protocol"
import { GATEWAY_GIT_FLAGS } from "@outermachines/holo/copy/task-copy-git"
import { Effect, type Layer } from "effect"
import type { FileSystem } from "effect/FileSystem"
import type { Path } from "effect/Path"
import {
  DEFAULT_RUNTIME_PACK_TIMEOUT_MS,
  executeRuntimePackCommand,
} from "#outer/folders/providers/runtime-pack-runner"

const failed = (input: CommandInput, message: string) =>
  new CommandFailed({
    message,
    command: input.cmd,
    exitCode: -1,
    stderr: "",
    stdout: "",
  })

const timeoutOf = (command: CommandInput) =>
  command.timeoutMs === undefined
    ? DEFAULT_RUNTIME_PACK_TIMEOUT_MS
    : command.timeoutMs

const stdinBytes = (stdin: CommandInput["stdin"]) =>
  typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin

export const runtimePackHoloRunner = (input: {
  readonly control: ProtocolProviderRuntimePackHostControl
  readonly grantRef: string
  readonly jjGrantRef?: string | undefined
  readonly platformLayer: Layer.Layer<FileSystem | Path>
}): CommandRunnerApi => {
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

  return {
    run: (command) =>
      Effect.gen(function* () {
        const resolved = yield* resolveCommand(command)
        const result = yield* executeRuntimePackCommand({
          control: input.control,
          platformLayer: input.platformLayer,
          request: {
            grantRef: resolved.grantRef,
            label: resolved.label,
            args: resolved.args,
            workingDirectory: command.cwd,
            environment: { ...command.env },
            credentialBindings: command.credentials,
            sandbox:
              command.confine === undefined
                ? undefined
                : {
                    localHttpPorts: [],
                    readPaths: command.confine.reads,
                    writePaths: command.confine.writes,
                  },
            stdin: stdinBytes(command.stdin),
            timeoutMs: timeoutOf(command),
            maxOutputBytes: command.maxOutputBytes,
          },
        }).pipe(
          Effect.mapError((refusal) =>
            failed(
              command,
              refusal.code === "confinement_unavailable"
                ? `Outer runs ${resolved.label} on a Task's copy only inside a sandbox, and this computer cannot make one. ${refusal.message} Install bubblewrap at /usr/bin/bwrap, then try again.`
                : refusal.message,
            ),
          ),
        )
        if (result.timedOut || result.status === null)
          return yield* Effect.fail(
            failed(
              command,
              `${resolved.name} ${resolved.args.slice(resolved.prefixLength, resolved.prefixLength + 3).join(" ")} was stopped: ${result.stderr.trim() || "it did not finish in time"}`,
            ),
          )
        if (
          command.maxOutputBytes !== undefined &&
          result.stdout.byteLength > command.maxOutputBytes
        )
          return yield* Effect.fail(
            failed(
              command,
              `${resolved.name} wrote more than ${String(command.maxOutputBytes)} bytes and was stopped.`,
            ),
          )
        return {
          exitCode: result.status,
          stdout: new Uint8Array(result.stdout),
          stderr: result.stderr,
        } satisfies CommandOutput
      }),
  }
}
