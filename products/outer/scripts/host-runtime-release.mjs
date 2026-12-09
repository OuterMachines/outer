import { prepareDevelopmentRuntimeRelease } from "#outer-product-dev-runtime-release"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
)
const environment = Effect.runSync(
  makeHostProcessEnvironment({
    purpose: "artifact_builder",
    managedPlatform: process.env,
  }),
)
const releaseRoot = await prepareDevelopmentRuntimeRelease({
  repoRoot,
  environment,
  releaseRootOverride: process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT,
  holder: process.ppid,
})
process.stdout.write(`${releaseRoot}\n`)
