import { BunRuntime } from "@effect/platform-bun"
import { spawnSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect, Path } from "effect"
import { resolveLocalReleaseRoot } from "#outer-local-releases"
import * as BunServices from "@outer/utils/bun-services"

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const passed = process.argv.slice(2).filter((argument) => argument !== "--")
  const root = passed.includes("--root")
    ? []
    : ["--root", yield* resolveLocalReleaseRoot]
  const result = spawnSync(
    "bun",
    [
      "run",
      "--cwd",
      "products/outer",
      "publish:plugins",
      "--",
      ...root,
      ...passed,
    ],
    {
      cwd: repoRoot,
      env: yield* makeHostProcessEnvironment({
        purpose: "artifact_builder",
        managedPlatform: process.env,
      }),
      stdio: "inherit",
    },
  )
  if (result.error) yield* Effect.fail(result.error)
  if (result.status !== 0)
    yield* Effect.fail(
      new Error(`Publishing plugins failed with exit code ${result.status}.`),
    )
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
