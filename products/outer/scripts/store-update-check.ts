import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { BunRuntime } from "@effect/platform-bun"
import { Config, Effect, FileSystem, Option, Path } from "effect"
import * as BunServices from "@outer/utils/bun-services"

const UNIT = "data-survives-an-update"
const TEMPLATE = "data-survives-an-update-template"
const TASK_ROW_SCHEMA = "packages/distro/src/execution-core/task-row-schema.ts"
const MIGRATIONS = "packages/distro/src/database/current-schema/migrations"
const COLUMN_ANCHOR = '    dueAt: text("due_at"),\n'
const NEWER_COLUMN =
  '    storeUpdateCheck: text("store_update_check").notNull().default("journey"),\n'

const run = (
  label: string,
  purpose: "artifact_builder" | "test_coordinator",
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
) =>
  Effect.gen(function* () {
    yield* Effect.log(`${label}: ${command} ${args.join(" ")}`)
    const environment = yield* makeHostProcessEnvironment({
      purpose,
      managedPlatform: process.env,
    })
    const child = yield* spawnProjectedCommand(
      makeProjectedCommand(command, args, {
        environmentProjection: environment,
        cwd,
        stdout: "inherit",
        stderr: "inherit",
      }),
    )
    const exitCode = yield* child.exitCode
    if (exitCode !== 0)
      yield* Effect.fail(new Error(`${label} exited with code ${exitCode}.`))
  }).pipe(Effect.scoped)

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repositoryRoot = path.resolve(import.meta.dirname, "../../..")
  const configuredRoot = yield* Config.option(
    Config.String("OUTER_STORE_UPDATE_CHECK_ROOT"),
  )
  const checkRoot = Option.isSome(configuredRoot)
    ? path.resolve(configuredRoot.value)
    : yield* fs.makeTempDirectory({ prefix: "store-update-check-" })
  const newerRoot = path.join(checkRoot, "newer")
  const unitsRoot = path.join(checkRoot, "units")
  if (yield* fs.exists(newerRoot))
    yield* Effect.fail(
      new Error(`${newerRoot} already exists; give the check an empty root.`),
    )
  yield* fs.makeDirectory(unitsRoot, { recursive: true })

  const archive = path.join(checkRoot, "newer.tar")
  yield* Effect.acquireRelease(
    Effect.gen(function* () {
      yield* run(
        "newer source",
        "artifact_builder",
        "git",
        ["archive", "--format=tar", `--output=${archive}`, "HEAD"],
        repositoryRoot,
      )
      yield* fs.makeDirectory(newerRoot)
      yield* run(
        "newer checkout",
        "artifact_builder",
        "tar",
        ["-xf", archive, "-C", newerRoot],
        repositoryRoot,
      )
    }),
    () =>
      Effect.all([
        fs.remove(newerRoot, { recursive: true, force: true }),
        fs.remove(archive, { force: true }),
      ]).pipe(Effect.ignore),
  )
  yield* run("install", "artifact_builder", "bun", ["install"], newerRoot)
  if (!(yield* fs.exists(path.join(newerRoot, MIGRATIONS))))
    yield* run(
      "seal the store as the release would",
      "artifact_builder",
      "bun",
      ["run", "--cwd", "packages/distro", "seal:current-schema-roster"],
      newerRoot,
    )
  const schema = path.join(newerRoot, TASK_ROW_SCHEMA)
  const source = yield* fs.readFileString(schema)
  if (!source.includes(COLUMN_ANCHOR))
    yield* Effect.fail(
      new Error(
        `${TASK_ROW_SCHEMA} no longer has the line the newer build adds its column after: ${COLUMN_ANCHOR.trim()}`,
      ),
    )
  yield* fs.writeFileString(
    schema,
    source.replace(COLUMN_ANCHOR, `${COLUMN_ANCHOR}${NEWER_COLUMN}`),
  )
  yield* run(
    "store migration",
    "artifact_builder",
    "bun",
    [
      "run",
      "--cwd",
      "packages/distro",
      "generate:current-schema-roster",
      "--",
      "--name",
      "store_update_check",
    ],
    newerRoot,
  )
  yield* run(
    "build",
    "artifact_builder",
    "bunx",
    ["--bun", "turbo", "run", "build", "--filter=@outer/product-outer..."],
    newerRoot,
  )
  yield* run(
    "prepare plugins",
    "artifact_builder",
    "bun",
    ["run", "--cwd", "products/outer", "prepare:plugins"],
    newerRoot,
  )

  yield* fs.copyFile(
    path.join(
      repositoryRoot,
      `products/outer/scenarios/store-updates/${TEMPLATE}.json`,
    ),
    path.join(unitsRoot, `${TEMPLATE}.json`),
  )
  const unitFile = path.join(unitsRoot, `${UNIT}.json`)
  yield* fs.writeFileString(
    unitFile,
    `${JSON.stringify(
      {
        id: UNIT,
        template: TEMPLATE,
        substitutions: {
          newer_distribution_file: path.join(
            newerRoot,
            ".cache/outer/prepared-products/products/outer/distribution.json",
          ),
          newer_distribution_root: newerRoot,
        },
      },
      null,
      2,
    )}\n`,
  )
  yield* run(
    UNIT,
    "test_coordinator",
    "bun",
    [
      "run",
      "--cwd",
      "products/outer",
      "scenarios",
      "--",
      "--unit-file",
      unitFile,
      "--harness",
      "pi",
      "--max-load",
      "1000",
      "--root",
      path.join(checkRoot, "roots"),
      "--evidence",
      path.join(checkRoot, "evidence"),
      ...process.argv.slice(2).filter((argument) => argument !== "--"),
    ],
    repositoryRoot,
  )
  yield* Effect.log(`Evidence: ${path.join(checkRoot, "evidence")}`)
})

BunRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(BunServices.layer)))
