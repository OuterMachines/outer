import { spawn } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { releaseSourceRevision } from "#outer-product-dev-runtime-release"
import { DEFAULT_PRODUCT_RUNTIME_TARGETS } from "#outer-product-runtime-targets"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const productRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const repositoryRoot = path.resolve(productRoot, "../..")
const packageDocument = JSON.parse(
  fs.readFileSync(path.join(productRoot, "package.json"), "utf8"),
)
const forwarded = process.argv.slice(2)

function hasOption(name) {
  return forwarded.includes(name)
}

function defaultOutputRoot() {
  const configured = process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT?.trim()
  return configured || path.join(productRoot, "dist", "gateway-release")
}

const args = [
  "--conditions=development",
  path.join(
    repositoryRoot,
    "packages/distro/src/runtime-executable/build-cli.ts",
  ),
  ...(hasOption("--runtime-targets")
    ? []
    : ["--runtime-targets", DEFAULT_PRODUCT_RUNTIME_TARGETS.join(",")]),
  ...(hasOption("--trusted-boundary-module")
    ? []
    : [
        "--trusted-boundary-module",
        path.join(productRoot, "src/execution-host-boundaries.ts"),
      ]),
  ...(hasOption("--release-version")
    ? []
    : ["--release-version", packageDocument.version]),
  ...(hasOption("--source-revision")
    ? []
    : ["--source-revision", releaseSourceRevision(repositoryRoot)]),
  ...(hasOption("--output-root") ? [] : ["--output-root", defaultOutputRoot()]),
  ...(hasOption("--distribution")
    ? []
    : ["--distribution", path.join(productRoot, "distribution.json")]),
  ...(hasOption("--distribution-root")
    ? []
    : ["--distribution-root", repositoryRoot]),
  ...(hasOption("--targets") ||
  !process.env.OUTER_GATEWAY_EXECUTABLE_TARGETS?.trim()
    ? []
    : ["--targets", process.env.OUTER_GATEWAY_EXECUTABLE_TARGETS.trim()]),
  ...forwarded,
]

const child = spawn("bun", args, {
  cwd: productRoot,
  env: Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    }),
  ),
  stdio: "inherit",
})

const forwardSignal = (signal) => {
  if (!child.killed) child.kill(signal)
}
process.on("SIGINT", forwardSignal)
process.on("SIGTERM", forwardSignal)

try {
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", (code, signal) => {
      if (signal) resolve(1)
      else resolve(code ?? 1)
    })
  })
  process.exitCode = exitCode
} finally {
  process.off("SIGINT", forwardSignal)
  process.off("SIGTERM", forwardSignal)
}
