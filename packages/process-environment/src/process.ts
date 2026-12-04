import {
  Brand,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  Schema,
  Stream,
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { Command, CommandOptions } from "effect/process/ChildProcess"
import {
  RuntimeExecutableEnvironmentError,
  projectRuntimeExecutableEnvironment,
  type RuntimeExecutableEnvironmentProjection,
} from "#process-environment/environment"
import {
  type ExplicitProcessEnvironment,
  projectExplicitProcessEnvironment,
  projectHostProcessEnvironment,
  makeHostProcessEnvironment,
  projectWitnessProcessEnvironment,
  type WitnessProcessEnvironment,
  type HostProcessEnvironment,
  EXPLICIT_PROCESS_ENVIRONMENT_SCHEMA_VERSION,
  RUNTIME_PACK_WITNESS_ENVIRONMENT_SCHEMA_VERSION,
} from "#process-environment/host"
import { trackChildExit } from "#process-environment/process-group"
import { RUNTIME_EXECUTABLE_ENVIRONMENT_PROJECTION_SCHEMA_VERSION } from "#process-environment/schemas"

export type ProcessEnvironmentProjection =
  | RuntimeExecutableEnvironmentProjection
  | HostProcessEnvironment
  | WitnessProcessEnvironment
  | ExplicitProcessEnvironment
export type ProjectedCommand = {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly options: ProjectedCommandOptions
} & Brand.Brand<"ProjectedCommand">
export type ProjectedCommandOptions = Omit<
  CommandOptions,
  "env" | "extendEnv"
> & {
  readonly environmentProjection: ProcessEnvironmentProjection
  readonly env?: never
  readonly extendEnv?: never
  readonly inheritEnv?: never
  readonly inheritEnvironment?: never
}
const command = Brand.nominal<ProjectedCommand>()

export function materializeProcessEnvironment(
  projection: ProcessEnvironmentProjection,
) {
  if (typeof projection !== "object" || projection === null)
    return Effect.fail(
      new RuntimeExecutableEnvironmentError({
        code: "invalid_environment",
        message: "A validated process environment projection is required.",
      }),
    )
  if (
    projection.schemaVersion ===
    RUNTIME_EXECUTABLE_ENVIRONMENT_PROJECTION_SCHEMA_VERSION
  )
    return projectRuntimeExecutableEnvironment({ projection })
  if (
    projection.schemaVersion === RUNTIME_PACK_WITNESS_ENVIRONMENT_SCHEMA_VERSION
  )
    return projectWitnessProcessEnvironment(projection)
  if (projection.schemaVersion === EXPLICIT_PROCESS_ENVIRONMENT_SCHEMA_VERSION)
    return projectExplicitProcessEnvironment(projection)
  return projectHostProcessEnvironment(projection)
}

export function makeProjectedCommand(
  executable: string,
  args: ReadonlyArray<string>,
  options: ProjectedCommandOptions,
): ProjectedCommand {
  return command(
    Object.freeze({
      command: executable,
      args: Object.freeze([...args]),
      options: Object.freeze({ ...options }),
    }),
  )
}

export function spawnProjectedCommand(input: ProjectedCommand) {
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    if (
      ["env", "extendEnv", "inheritEnv", "inheritEnvironment"].some((name) =>
        Object.hasOwn(input.options, name),
      )
    )
      return yield* Effect.fail(
        new RuntimeExecutableEnvironmentError({
          code: "invalid_environment",
          message: "Raw process environment options are forbidden.",
        }),
      )
    const env = yield* materializeProcessEnvironment(
      input.options.environmentProjection,
    )
    const { environmentProjection: _, ...options } = input.options
    const handle = yield* spawner.spawn(
      ChildProcess.make(input.command, input.args, {
        ...options,
        env,
        extendEnv: false,
      }),
    )
    return yield* trackChildExit(handle)
  })
}

export const captureProcessSpawner = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(
      effect,
      ChildProcessSpawner.ChildProcessSpawner,
      spawner,
    )
})

export type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"
export type { Command }

export const commandSearchDirectories = (input: {
  readonly searchPath: string
  readonly homeDirectory: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const windows = path.sep === "\\"
    const nodeVersionDirectories = input.homeDirectory
      ? yield* Effect.forEach(
          [
            { versions: ".nvm/versions/node", bin: "bin" },
            {
              versions: "Library/Application Support/fnm/node-versions",
              bin: "installation/bin",
            },
            {
              versions: ".local/share/fnm/node-versions",
              bin: "installation/bin",
            },
          ],
          ({ versions, bin }) => {
            const root = path.join(input.homeDirectory, versions)
            return fs.readDirectory(root).pipe(
              Effect.map((names) =>
                names.map((name) => path.join(root, name, bin)),
              ),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            )
          },
        )
      : []
    return [
      ...new Set([
        ...input.searchPath
          .split(windows ? ";" : ":")
          .filter((directory) => path.isAbsolute(directory)),
        ...(windows ? [] : ["/opt/homebrew/bin", "/usr/local/bin"]),
        ...(input.homeDirectory
          ? [
              ".local/bin",
              ".opencode/bin",
              ".bun/bin",
              ".npm-global/bin",
              ".volta/bin",
              "Library/pnpm",
              ".local/share/pnpm",
            ].map((directory) => path.join(input.homeDirectory, directory))
          : []),
        ...nodeVersionDirectories.flat(),
      ]),
    ]
  })

export const isInstalledCommand = (input: {
  readonly name: string
  readonly searchPath: string
  readonly homeDirectory: string
}) =>
  Effect.gen(function* () {
    if (
      Option.isNone(
        Schema.decodeUnknownOption(
          Schema.String.check(
            Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u),
          ),
        )(input.name),
      )
    )
      return false
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const windows = path.sep === "\\"
    const directories = yield* commandSearchDirectories(input)
    const executable = (file: string) =>
      fs.stat(file).pipe(
        Effect.map(
          (info) =>
            info.type === "File" && (windows || (info.mode & 0o111) !== 0),
        ),
        Effect.orElseSucceed(() => false),
      )
    const miseExecutable = Effect.gen(function* () {
      for (const directory of directories) {
        const candidate = path.join(directory, windows ? "mise.exe" : "mise")
        if (yield* executable(candidate)) return candidate
      }
      return null
    })
    const resolveMise = Effect.scoped(
      Effect.gen(function* () {
        const mise = yield* miseExecutable
        if (mise === null) return false
        const environmentProjection = yield* makeHostProcessEnvironment({
          purpose: "platform_observation",
          launchDeclaration: {
            PATH: input.searchPath,
            HOME: input.homeDirectory,
          },
        })
        const command = yield* spawnProjectedCommand(
          makeProjectedCommand(mise, ["which", input.name], {
            environmentProjection,
            cwd: input.homeDirectory || undefined,
            stdin: "ignore",
          }),
        )
        const output = yield* Stream.mkString(
          Stream.decodeText(command.stdout),
        ).pipe(Effect.forkScoped)
        yield* Stream.runDrain(command.stderr)
        if (Number(yield* command.exitCode) !== 0) return false
        const resolved = (yield* Fiber.join(output)).trim()
        return path.isAbsolute(resolved) && (yield* executable(resolved))
      }),
    ).pipe(
      Effect.timeout("2 seconds"),
      Effect.orElseSucceed(() => false),
    )
    let miseInstalled: boolean | undefined
    for (const directory of directories) {
      for (const extension of windows ? [".exe", ".cmd", ".bat", ""] : [""]) {
        const candidate = path.join(directory, `${input.name}${extension}`)
        if (!(yield* executable(candidate))) continue
        const managed = yield* Effect.scoped(
          Effect.gen(function* () {
            const resolved = yield* fs.realPath(candidate)
            if (["mise", "mise.exe"].includes(path.basename(resolved)))
              return true
            const file = yield* fs.open(candidate)
            const prefix = yield* file.readAlloc(4096)
            const text = Option.isSome(prefix)
              ? new TextDecoder().decode(prefix.value)
              : ""
            return (
              text.startsWith("#!") &&
              /(?:^|\n)\s*(?:exec\s+)?mise\s+(?:use|x|exec)\b/u.test(text)
            )
          }),
        ).pipe(Effect.orElseSucceed(() => null))
        if (managed === null) continue
        if (!managed) return true
        miseInstalled ??= yield* resolveMise
        if (miseInstalled) return true
      }
    }
    return false
  })
