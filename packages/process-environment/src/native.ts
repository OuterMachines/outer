import type { Readable } from "node:stream"
import {
  execFile as nativeExecFile,
  execFileSync as nativeExecFileSync,
  spawn as nativeSpawn,
  spawnSync as nativeSpawnSync,
} from "node:child_process"
import type {
  ChildProcessByStdio,
  ChildProcess,
  ChildProcessWithoutNullStreams,
  ExecFileOptions,
  ExecFileSyncOptionsWithStringEncoding,
  SpawnOptions,
  SpawnSyncOptions,
  SpawnSyncOptionsWithBufferEncoding,
  SpawnSyncOptionsWithStringEncoding,
  SpawnSyncReturns,
} from "node:child_process"
import { Effect } from "effect"
import { RuntimeExecutableEnvironmentError } from "#process-environment/environment"
import {
  materializeProcessEnvironment,
  type ProcessEnvironmentProjection,
} from "#process-environment/process"

type ClosedOptions<T> = Omit<T, "env"> & {
  readonly env: ProcessEnvironmentProjection
  readonly extendEnv?: never
  readonly inheritEnv?: never
  readonly inheritEnvironment?: never
}
const environment = (options: { readonly env: ProcessEnvironmentProjection }) =>
  Effect.runSync(
    Effect.gen(function* () {
      if (
        ["extendEnv", "inheritEnv", "inheritEnvironment"].some((name) =>
          Object.hasOwn(options, name),
        )
      )
        return yield* Effect.fail(
          new RuntimeExecutableEnvironmentError({
            code: "invalid_environment",
            message: "Native environment inheritance options are forbidden.",
          }),
        )
      return yield* materializeProcessEnvironment(options.env)
    }),
  )

export function spawn(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<SpawnOptions> & {
    readonly stdio: ["pipe", "pipe", "pipe"]
  },
): ChildProcessWithoutNullStreams
export function spawn(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<SpawnOptions> & {
    readonly stdio: ["ignore", "pipe", "pipe"]
  },
): ChildProcessByStdio<null, Readable, Readable>
export function spawn(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<SpawnOptions>,
): ChildProcess
export function spawn(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<SpawnOptions>,
): ChildProcess {
  return nativeSpawn(command, [...args], {
    ...options,
    env: environment(options),
  })
}

export function spawnSync(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<SpawnSyncOptionsWithStringEncoding>,
): SpawnSyncReturns<string>
export function spawnSync(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<SpawnSyncOptionsWithBufferEncoding>,
): SpawnSyncReturns<NonSharedBuffer>
export function spawnSync(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<SpawnSyncOptions>,
) {
  return nativeSpawnSync(command, [...args], {
    ...options,
    env: environment(options),
  })
}

export function execFile(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<ExecFileOptions> & { readonly encoding: "utf8" },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
): ChildProcess {
  return nativeExecFile(
    command,
    [...args],
    { ...options, env: environment(options) },
    callback,
  )
}

export function execFileSync(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<ExecFileSyncOptionsWithStringEncoding>,
): string {
  return nativeExecFileSync(command, [...args], {
    ...options,
    env: environment(options),
  })
}

export function execFileText(
  command: string,
  args: ReadonlyArray<string>,
  options: ClosedOptions<ExecFileOptions>,
) {
  return Effect.runPromise(
    Effect.callback<
      { readonly stdout: string; readonly stderr: string },
      Error
    >((resume) => {
      const child = execFile(
        command,
        args,
        { ...options, encoding: "utf8" },
        (error, stdout, stderr) =>
          resume(
            error ? Effect.fail(error) : Effect.succeed({ stdout, stderr }),
          ),
      )
      return Effect.sync(() => {
        if (child.exitCode === null) child.kill()
      })
    }),
  )
}

export function spawnBunProcess<
  In extends Bun.SpawnOptions.Writable = "ignore",
  Out extends Bun.SpawnOptions.Readable = "pipe",
  Err extends Bun.SpawnOptions.Readable = "inherit",
>(
  options: ClosedOptions<Bun.SpawnOptions.SpawnOptions<In, Out, Err>> & {
    readonly cmd: ReadonlyArray<string>
  },
) {
  return Bun.spawn<In, Out, Err>({
    ...options,
    cmd: [...options.cmd],
    env: environment(options),
  })
}

export function spawnBunProcessSync(
  options: ClosedOptions<
    Omit<Bun.SpawnOptions.SpawnSyncOptions<"ignore", "pipe", "pipe">, "onExit">
  > & { readonly cmd: ReadonlyArray<string> },
) {
  return Bun.spawnSync<"ignore", "pipe", "pipe">({
    ...options,
    cmd: [...options.cmd],
    env: environment(options),
  })
}
