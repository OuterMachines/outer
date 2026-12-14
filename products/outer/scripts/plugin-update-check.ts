import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { BunRuntime } from "@effect/platform-bun"
import { Config, Effect, FileSystem, Option, Path, Result } from "effect"
import * as BunServices from "@outer/utils/bun-services"

const MARKER = "plugin-update-check-newer-build"
const JOURNEYS = [
  { unit: "plugin-updates-with-the-app", template: "plugin-updates-template" },
  {
    unit: "long-plugin-id-moves-with-the-app",
    template: "long-plugin-id-moves-template",
  },
] as const
const CHANGED_SKILLS = [
  "capabilities/plugins/workflows/skills/skill/SKILL.md",
  "capabilities/plugins/tailscale-for-agents/skills/tailscale-for-agents/SKILL.md",
] as const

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
    Config.String("OUTER_PLUGIN_UPDATE_CHECK_ROOT"),
  )
  const checkRoot = Option.isSome(configuredRoot)
    ? path.resolve(configuredRoot.value)
    : yield* fs.makeTempDirectory({ prefix: "plugin-update-check-" })
  const newerRoot = path.join(checkRoot, "newer")
  const unitsRoot = path.join(checkRoot, "units")
  if (yield* fs.exists(newerRoot))
    yield* Effect.fail(
      new Error(`${newerRoot} already exists; give the check an empty root.`),
    )
  yield* fs.makeDirectory(unitsRoot, { recursive: true })

  const archive = yield* fs.makeTempFileScoped({ directory: checkRoot })
  yield* run(
    "newer source",
    "artifact_builder",
    "git",
    ["archive", "--format=tar", `--output=${archive}`, "HEAD"],
    repositoryRoot,
  )
  yield* Effect.acquireRelease(fs.makeDirectory(newerRoot), () =>
    fs.remove(newerRoot, { recursive: true, force: true }).pipe(Effect.orDie),
  )
  yield* run(
    "newer checkout",
    "artifact_builder",
    "tar",
    ["-xf", archive, "-C", newerRoot],
    repositoryRoot,
  )
  for (const changed of CHANGED_SKILLS) {
    const skill = path.join(newerRoot, changed)
    yield* fs.writeFileString(
      skill,
      `${yield* fs.readFileString(skill)}\n${MARKER}\n`,
    )
  }
  yield* run("install", "artifact_builder", "bun", ["install"], newerRoot)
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

  const failed: Array<string> = []
  for (const journey of JOURNEYS) {
    yield* fs.copyFile(
      path.join(
        repositoryRoot,
        `products/outer/scenarios/plugin-updates/${journey.template}.json`,
      ),
      path.join(unitsRoot, `${journey.template}.json`),
    )
    const unitFile = path.join(unitsRoot, `${journey.unit}.json`)
    yield* fs.writeFileString(
      unitFile,
      `${JSON.stringify(
        {
          id: journey.unit,
          template: journey.template,
          substitutions: {
            marker: MARKER,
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
    const outcome = yield* Effect.result(
      run(
        journey.unit,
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
      ),
    )
    if (Result.isFailure(outcome)) failed.push(journey.unit)
  }
  yield* Effect.log(`Evidence: ${path.join(checkRoot, "evidence")}`)
  if (failed.length > 0)
    yield* Effect.fail(new Error(`${failed.join(" and ")} did not pass.`))
})

BunRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(BunServices.layer)))
