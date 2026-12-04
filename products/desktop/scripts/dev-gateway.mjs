import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import { spawn } from "@outer/process-environment/native"
import path from "node:path"
import {
  mirrorChildLifecycle,
  namedBunExecutable,
  productRoot,
  repoRoot,
  resolveDesktopDevEnvironment,
  waitForWorkspaceGateway,
} from "./dev-environment.mjs"
import { createStartupProgressCoordinator } from "./startup-progress.mjs"
import { prepareDesktopRuntimeRelease } from "./dev-runtime-release.mjs"

const childEnvironment = (environment) =>
  Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "desktop_development",
      managedPlatform: environment,
      launchDeclaration: {
        BUN_JSC_forceMiniVMMode: environment.BUN_JSC_forceMiniVMMode,
        OUTER_CLI_STATE_DIR: environment.OUTER_CLI_STATE_DIR,
        OUTER_DESKTOP_STATE_ROOT: environment.OUTER_DESKTOP_STATE_ROOT,
        OUTER_GATEWAY_HOST: environment.OUTER_GATEWAY_HOST,
        OUTER_GATEWAY_HOST_LIFETIME: environment.OUTER_GATEWAY_HOST_LIFETIME,
        OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET:
          environment.OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET,
        OUTER_GATEWAY_INTERNAL_TOKEN: environment.OUTER_GATEWAY_INTERNAL_TOKEN,
        OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
          environment.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT,
        OUTER_GATEWAY_PORT: environment.OUTER_GATEWAY_PORT,
        OUTER_LOG_DIR: environment.OUTER_LOG_DIR,
        OUTER_RUNTIME_ROOT: environment.OUTER_RUNTIME_ROOT,
        OUTER_SECRET_STORE_BACKEND: environment.OUTER_SECRET_STORE_BACKEND,
        OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET:
          environment.OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET,
        OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET:
          environment.OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET,
        OUTER_DESKTOP_STARTUP_RUN_ID: environment.OUTER_DESKTOP_STARTUP_RUN_ID,
        OUTER_GATEWAY_PARENT_PID: environment.OUTER_GATEWAY_PARENT_PID,
        OUTER_PRODUCT_DISTRIBUTION_FILE:
          environment.OUTER_PRODUCT_DISTRIBUTION_FILE,
        OUTER_PRODUCT_DISTRIBUTION_ROOT:
          environment.OUTER_PRODUCT_DISTRIBUTION_ROOT,
        OUTER_RUNTIME_SOURCE_ENTRYPOINT:
          environment.OUTER_RUNTIME_SOURCE_ENTRYPOINT,
        OUTER_DESKTOP_DEV_APP_BUNDLE_PATH:
          environment.OUTER_DESKTOP_DEV_APP_BUNDLE_PATH,
        ELECTRON_EXEC_PATH: environment.ELECTRON_EXEC_PATH,
      },
    }),
  )

const productDistributionPath = path.join(productRoot, "distribution.json")
const dev = resolveDesktopDevEnvironment({ gatewayParentPid: process.pid })
const startupProgress = createStartupProgressCoordinator({
  runId: dev.startupProgressRunId,
  socketPath: dev.startupProgressSocketPath,
})
try {
  await startupProgress.listen()
} catch (error) {
  console.warn(
    `[gateway:dev] Startup progress UI unavailable: ${error instanceof Error ? error.message : String(error)}`,
  )
}
startupProgress.publish("launching_desktop")

try {
  let gateway
  if (process.env.OUTER_DESKTOP_BACKEND_MODE === "staged") {
    const releaseRoot = dev.environment.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT
    if (!releaseRoot)
      throw new Error(
        "Start the staged backend with bun run dev:desktop from the repository root.",
      )
    const environment = { ...dev.environment }
    delete environment.OUTER_PRODUCT_DISTRIBUTION_FILE
    delete environment.OUTER_PRODUCT_DISTRIBUTION_ROOT
    delete environment.OUTER_RUNTIME_SOURCE_ENTRYPOINT
    startupProgress.publish("starting_gateway")
    console.log(
      `[gateway:dev] Running the staged Gateway from ${releaseRoot}; backend and plugin source edits take effect after dev:desktop:rebuild and a restart.`,
    )
    gateway = spawn(
      path.join(
        releaseRoot,
        "targets",
        `bun-${process.platform}-${process.arch}`,
        "bin",
        "outer",
      ),
      ["run-gateway"],
      { cwd: repoRoot, stdio: "inherit", env: childEnvironment(environment) },
    )
  } else {
    const releaseRoot = await prepareDesktopRuntimeRelease({
      repoRoot,
      onBuild: () => startupProgress.publish("building_gateway"),
      environment: childEnvironment(dev.environment),
      releaseRootOverride:
        dev.environment.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT,
    })
    const runtimeSourceEntrypoint = path.join(
      productRoot,
      "src",
      "development-entrypoint.ts",
    )
    const prepareEnvironment = {
      ...dev.environment,
      OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: releaseRoot,
      OUTER_PRODUCT_DISTRIBUTION_FILE: productDistributionPath,
      OUTER_PRODUCT_DISTRIBUTION_ROOT: repoRoot,
      OUTER_RUNTIME_SOURCE_ENTRYPOINT: runtimeSourceEntrypoint,
    }
    startupProgress.publish("starting_gateway")
    console.log(
      `[gateway:dev] Starting the source Gateway with isolated state ${dev.stateRoot}`,
    )
    gateway = spawn(
      "bun",
      [
        "--conditions=development",
        path.join(repoRoot, "packages/authoring/scripts/develop-product.ts"),
        productDistributionPath,
        repoRoot,
        runtimeSourceEntrypoint,
        "",
        namedBunExecutable({
          runtimeRoot: dev.runtimeRoot,
          name: "Outer Gateway",
        }),
        "desktop",
      ],
      {
        cwd: repoRoot,
        stdio: "inherit",
        env: childEnvironment(prepareEnvironment),
      },
    )
  }
  gateway.once("error", (error) => {
    startupProgress.publish("error", { detail: error.message })
    console.error(
      `[gateway:dev] Failed to start workspace Gateway: ${error.message}`,
    )
  })
  void waitForWorkspaceGateway({
    expectedUrl: dev.gatewayUrl,
    runtimeRoot: dev.runtimeRoot,
  })
    .then(() => startupProgress.publish("ready"))
    .catch((error) =>
      startupProgress.publish("error", {
        detail: error instanceof Error ? error.message : String(error),
      }),
    )
  await mirrorChildLifecycle(gateway)
} catch (error) {
  startupProgress.publish("error", {
    detail: error instanceof Error ? error.message : String(error),
  })
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  throw error
} finally {
  await startupProgress.close()
}
