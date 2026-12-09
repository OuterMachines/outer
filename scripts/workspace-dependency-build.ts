import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { execFileText, spawn } from "@outer/process-environment/native"
import { Effect, FileSystem, Option, Path, Schema } from "effect"

export const commandText = (
  repoRoot: string,
  command: string,
  args: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const environment = yield* makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    })
    return (yield* Effect.tryPromise(() =>
      execFileText(command === "bun" ? process.execPath : command, args, {
        cwd: repoRoot,
        env: environment,
        maxBuffer: 32 * 1024 * 1024,
      }),
    )).stdout
  })

const Task = Schema.Struct({
  taskId: Schema.String,
  hash: Schema.String,
  directory: Schema.String,
  command: Schema.String,
  outputs: Schema.Array(Schema.String),
})
const Plan = Schema.fromJsonString(Schema.Struct({ tasks: Schema.Array(Task) }))
const Receipt = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal("outer.dev-workspace-build.v1"),
    fingerprint: Schema.String,
    files: Schema.Array(
      Schema.Struct({ path: Schema.String, stamp: Schema.String }),
    ),
  }),
)

const buildArgs = [
  "x",
  "--bun",
  "turbo",
  "run",
  "build",
  "--filter=desktop^...",
  "--filter=@outer/web^...",
  "--filter=@outer/product-outer^...",
]

const workspaceBuildPlan = (repoRoot: string) =>
  commandText(repoRoot, "bun", [...buildArgs, "--dry=json"]).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Plan)),
    Effect.map((plan) =>
      plan.tasks.filter((task) => task.command !== "<NONEXISTENT>"),
    ),
  )

const planFingerprint = (
  tasks: ReadonlyArray<Schema.Schema.Type<typeof Task>>,
) =>
  JSON.stringify([Bun.version, tasks.map((task) => [task.taskId, task.hash])])

const outputStamp = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const info = yield* fs.stat(file)
    return JSON.stringify([
      info.size.toString(),
      info.mode,
      Option.getOrNull(Option.map(info.ino, (ino) => ino.toString())),
      Option.getOrNull(Option.map(info.mtime, (date) => date.getTime())),
      Option.getOrNull(Option.map(info.birthtime, (date) => date.getTime())),
    ])
  })

const outputFiles = (
  repoRoot: string,
  tasks: ReadonlyArray<Schema.Schema.Type<typeof Task>>,
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const files = new Set<string>()
    for (const task of tasks) {
      for (const output of task.outputs.filter(
        (output) => !output.startsWith("!"),
      )) {
        const matches = yield* Effect.tryPromise(() =>
          Array.fromAsync(
            new Bun.Glob(output).scan({
              cwd: path.join(repoRoot, task.directory),
              onlyFiles: true,
            }),
          ),
        )
        for (const file of matches) {
          if (!file.endsWith(".map") && !/\.d\.[cm]?ts$/.test(file))
            files.add(path.join(task.directory, file))
        }
      }
    }
    return [...files].sort()
  })

export const ensureWorkspaceDependencies = (repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const receiptFile = path.join(
      repoRoot,
      ".cache/outer/dev-workspace-build.json",
    )
    const tasks = yield* workspaceBuildPlan(repoRoot)
    const fingerprint = planFingerprint(tasks)
    const receipt = yield* fs
      .readFileString(receiptFile)
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Receipt)), Effect.option)
    if (receipt._tag === "Some" && receipt.value.fingerprint === fingerprint) {
      const current = yield* Effect.forEach(
        receipt.value.files,
        (file) =>
          outputStamp(path.join(repoRoot, file.path)).pipe(
            Effect.map((stamp) => stamp === file.stamp),
            Effect.orElseSucceed(() => false),
          ),
        { concurrency: 32 },
      )
      if (current.every(Boolean)) return
    }
    yield* runBuildCommand({
      name: "Workspace dependency build",
      recoveryCommand: "bun run build",
      repoRoot,
      args: [...buildArgs, "--output-logs=new-only"],
    })
    const builtTasks = yield* workspaceBuildPlan(repoRoot)
    if (planFingerprint(builtTasks) !== fingerprint)
      yield* Effect.fail(
        new Error("Workspace changed during the build; rerun the dev command"),
      )
    yield* fs.makeDirectory(path.dirname(receiptFile), { recursive: true })
    const temporary = `${receiptFile}.${process.pid}.tmp`
    yield* fs.writeFileString(
      temporary,
      yield* Schema.encodeEffect(Receipt)({
        schemaVersion: "outer.dev-workspace-build.v1",
        fingerprint: planFingerprint(builtTasks),
        files: yield* Effect.forEach(
          yield* outputFiles(repoRoot, builtTasks),
          (file) =>
            outputStamp(path.join(repoRoot, file)).pipe(
              Effect.map((stamp) => ({ path: file, stamp })),
            ),
          { concurrency: 32 },
        ),
      }),
    )
    yield* fs.rename(temporary, receiptFile)
  })

export const runBuildCommand = (input: {
  readonly name: string
  readonly args: ReadonlyArray<string>
  readonly repoRoot: string
  readonly recoveryCommand: string
}) =>
  Effect.gen(function* () {
    const environment = yield* makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    })
    yield* Effect.callback<void, Error>((resume) => {
      const child = spawn(process.execPath, input.args, {
        cwd: input.repoRoot,
        env: environment,
        stdio: "inherit",
      })
      child.once("error", () =>
        resume(
          Effect.fail(
            new Error(
              `${input.name} could not start; run ${input.recoveryCommand}`,
            ),
          ),
        ),
      )
      child.once("exit", (code, signal) =>
        resume(
          code === 0
            ? Effect.void
            : Effect.fail(
                new Error(
                  `${input.name} exited ${signal ?? code}; run ${input.recoveryCommand}`,
                ),
              ),
        ),
      )
      return Effect.sync(() => {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGTERM")
      })
    })
  })
