#!/usr/bin/env bun

import { spawn } from "@outer/process-environment/native"
import {
  gatewayTraceSettings,
  makeHostProcessEnvironment,
} from "@outer/process-environment/host"
import { Effect } from "effect"
import crypto from "node:crypto"
import { createRequire } from "node:module"
import { selectDevGatewayPort } from "#outer-dev-environment"

const require = createRequire(import.meta.url)

const MODE_ARGS = {
  "dev:desktop": ["run", "dev", "--ui=tui", "--filter=desktop"],
  "dev:desktop:source": ["run", "dev", "--ui=tui", "--filter=desktop"],
}

function printUsage() {
  const supportedModes = Object.keys(MODE_ARGS)
    .map((mode) => `  - ${mode}`)
    .join("\n")

  console.error(
    [
      "Usage: bun scripts/dev-runner.mjs <mode> [-- <turbo-args...>]",
      "",
      "Supported modes:",
      supportedModes,
    ].join("\n"),
  )
}

function resolveTurboBin() {
  const turboRequire = createRequire(require.resolve("turbo/package.json"))
  const platform = process.platform === "win32" ? "windows" : process.platform
  const arch = process.arch === "x64" ? "64" : process.arch
  const extension = platform === "windows" ? ".exe" : ""
  return turboRequire.resolve(
    `@turbo/${platform}-${arch}/bin/turbo${extension}`,
  )
}

const [, , mode, ...turboArgs] = process.argv

if (!mode || !(mode in MODE_ARGS)) {
  printUsage()
  process.exit(1)
}

const turboBin = resolveTurboBin()
const backendMode = mode === "dev:desktop:source" ? "source" : "staged"
const releaseRoot = process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT
if (backendMode === "staged" && !releaseRoot) {
  console.error("Workspace preparation is required; run bun run dev:desktop")
  process.exit(1)
}
if (backendMode === "staged") {
  console.log(`[dev-runner] Staged backend: ${releaseRoot}`)
}
const desktopStartupRunId = crypto.randomUUID()
const localBootstrapSecret = crypto.randomBytes(32).toString("base64url")
const internalToken =
  process.env.OUTER_GATEWAY_INTERNAL_TOKEN?.trim() ||
  crypto.randomBytes(32).toString("base64url")
const gateway = await selectDevGatewayPort(process.env)
if (gateway.relocated) {
  console.log(
    `[dev-runner] Gateway port ${process.env.OUTER_GATEWAY_PORT?.trim() || "4040"} is in use; using ${gateway.port} for this run.`,
  )
}
const child = spawn(turboBin, [...MODE_ARGS[mode], ...turboArgs], {
  stdio: "inherit",
  env: Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "desktop_development",
      managedPlatform: process.env,
      launchDeclaration: {
        ...gatewayTraceSettings(process.env),
        OUTER_TRACE_ENVIRONMENT:
          Object.keys(gatewayTraceSettings(process.env)).length > 0 ||
          process.env.OTEL_SDK_DISABLED?.trim().toLowerCase() === "true" ||
          process.env.OTEL_TRACES_EXPORTER?.trim() === "none"
            ? "true"
            : undefined,
        OUTER_DESKTOP_BACKEND_MODE: backendMode,
        OUTER_GATEWAY_HOST: gateway.host,
        OUTER_GATEWAY_PORT: `${gateway.port}`,
        OUTER_DESKTOP_STARTUP_RUN_ID: desktopStartupRunId,
        OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET: localBootstrapSecret,
        OUTER_GATEWAY_INTERNAL_TOKEN: internalToken,
        OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: releaseRoot,
        OUTER_CLI_STATE_DIR: process.env.OUTER_CLI_STATE_DIR,
        OUTER_DESKTOP_STATE_ROOT: process.env.OUTER_DESKTOP_STATE_ROOT,
        OUTER_DESKTOP_WEB_DEV_PORT: process.env.OUTER_DESKTOP_WEB_DEV_PORT,
        OUTER_LOG_DIR: process.env.OUTER_LOG_DIR,
        OUTER_RUNTIME_ROOT: process.env.OUTER_RUNTIME_ROOT,
        OUTER_SECRET_STORE_BACKEND: process.env.OUTER_SECRET_STORE_BACKEND,
        OUTER_RUNTIME_SOURCE_ENTRYPOINT:
          process.env.OUTER_RUNTIME_SOURCE_ENTRYPOINT,
        OUTER_PRODUCT_DISTRIBUTION_FILE:
          process.env.OUTER_PRODUCT_DISTRIBUTION_FILE,
        OUTER_PRODUCT_DISTRIBUTION_ROOT:
          process.env.OUTER_PRODUCT_DISTRIBUTION_ROOT,
      },
    }),
  ),
  detached: false,
  shell: process.platform === "win32",
})

const forwardSignal = (signal) => {
  if (child.exitCode === null && child.signalCode === null) child.kill(signal)
}
process.on("SIGINT", forwardSignal)
process.on("SIGTERM", forwardSignal)

child.on("exit", (code, signal) => {
  process.off("SIGINT", forwardSignal)
  process.off("SIGTERM", forwardSignal)
  if (signal) {
    process.kill(process.pid, signal)
    return
  }

  process.exit(code ?? 0)
})

child.on("error", (error) => {
  console.error(`[dev-runner] Failed to start Turbo: ${error.message}`)
  process.exit(1)
})
