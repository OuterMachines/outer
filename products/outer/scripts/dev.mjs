import { prepareDevelopmentRuntimeRelease } from "#outer-product-dev-runtime-release"
import {
  gatewayTraceSettings,
  makeHostProcessEnvironment,
} from "@outer/process-environment/host"
import { spawn } from "@outer/process-environment/native"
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
})
const child = spawn(
  "bun",
  [
    "--conditions=development",
    path.join(repoRoot, "packages/authoring/scripts/develop-product.ts"),
    "products/outer/distribution.json",
    repoRoot,
    "products/outer/src/development-entrypoint.ts",
  ],
  {
    cwd: repoRoot,
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "client_acceptance",
        managedPlatform: process.env,
        launchDeclaration: {
          ...gatewayTraceSettings(process.env),
          ...Object.fromEntries(
            [
              "OUTER_RUNTIME_ROOT",
              "OUTER_GATEWAY_SQLITE_PATH",
              "OUTER_SHARED_DATA_DIR",
              "OUTER_SHARED_STORE_DIR",
              "OUTER_SHARED_WORKSPACES_DIR",
              "OUTER_SECRET_STORE_BACKEND",
              "OUTER_GATEWAY_CORS_ORIGINS",
              "OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET",
              "OUTER_PROCESS_NAME",
              "OUTER_WEB_DEV_GATEWAY_HOST",
              "OUTER_WEB_DEV_GATEWAY_PORT",
              "OUTER_WEB_DEV_PROXY",
              "OUTER_WEB_SHELL_MODE",
            ].map((name) => [name, process.env[name]]),
          ),
          OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: releaseRoot,
        },
      }),
    ),
    stdio: "inherit",
  },
)
const stop = (signal) => child.kill(signal)
process.on("SIGINT", stop)
process.on("SIGTERM", stop)
child.on("error", (error) => {
  throw error
})
child.on("exit", (code) => {
  process.off("SIGINT", stop)
  process.off("SIGTERM", stop)
  process.exitCode = code ?? 1
})
