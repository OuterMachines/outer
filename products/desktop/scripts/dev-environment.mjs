import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { DESKTOP_DEV_BUNDLE_IDENTIFIER } from "#desktop-branding"

export const desktopPackageRoot = path.resolve(import.meta.dirname, "..")
export const repoRoot = path.resolve(desktopPackageRoot, "../..")
export const productRoot = path.join(repoRoot, "products", "outer")

const DEFAULT_DEV_GATEWAY_HOST = "127.0.0.1"
const WILDCARD_DEV_GATEWAY_HOST = "0.0.0.0"
const DEFAULT_DEV_GATEWAY_PORT = 4040
const DEV_GATEWAY_START_TIMEOUT_MS = 120_000
const GATEWAY_POINTER_FILENAME = "gateway.pointer"

export function resolveDesktopStartupProgress(input) {
  const runId =
    input.environment.OUTER_DESKTOP_STARTUP_RUN_ID?.trim() ||
    `direct-${process.pid}`
  const socketSuffix = crypto
    .createHash("sha256")
    .update(runId)
    .digest("hex")
    .slice(0, 16)
  return {
    runId,
    socketPath: path.join(
      input.runtimeRoot,
      `.desktop-startup-${socketSuffix}.sock`,
    ),
  }
}

export function namedBunExecutable(input) {
  const executablePath =
    input.executablePath ??
    execFileSync("bun", ["-e", "process.stdout.write(process.execPath)"], {
      env: Effect.runSync(
        makeHostProcessEnvironment({
          purpose: "artifact_builder",
          managedPlatform: process.env,
        }),
      ),
      encoding: "utf8",
    }).trim()
  const executableDigest = crypto
    .createHash("sha256")
    .update(fs.readFileSync(executablePath))
    .digest("hex")
  const aliasRoot = path.join(
    input.runtimeRoot,
    "process-executables",
    executableDigest,
  )
  const canonicalPath = path.join(aliasRoot, ".runtime")
  const aliasPath = path.join(aliasRoot, input.name)
  fs.mkdirSync(aliasRoot, { recursive: true })

  if (!fs.existsSync(canonicalPath)) {
    const stagingPath = path.join(
      aliasRoot,
      `.runtime-${process.pid}-${crypto.randomUUID()}.staging`,
    )
    try {
      fs.copyFileSync(
        executablePath,
        stagingPath,
        fs.constants.COPYFILE_FICLONE,
      )
      fs.chmodSync(stagingPath, fs.statSync(executablePath).mode & 0o777)
      const stagingDigest = crypto
        .createHash("sha256")
        .update(fs.readFileSync(stagingPath))
        .digest("hex")
      if (stagingDigest !== executableDigest) {
        throw new Error(
          `Process executable staging copy ${stagingPath} does not match ${executablePath}.`,
        )
      }
      try {
        fs.linkSync(stagingPath, canonicalPath)
      } catch (error) {
        if (error?.code !== "EEXIST") throw error
      }
    } finally {
      fs.rmSync(stagingPath, { force: true })
    }
  }
  const canonicalEntry = fs.lstatSync(canonicalPath)
  const canonicalDigest = crypto
    .createHash("sha256")
    .update(fs.readFileSync(canonicalPath))
    .digest("hex")
  if (
    !canonicalEntry.isFile() ||
    canonicalEntry.size !== fs.statSync(executablePath).size ||
    canonicalDigest !== executableDigest
  ) {
    throw new Error(
      `Process executable copy ${canonicalPath} does not match ${executablePath}.`,
    )
  }

  let aliasEntry
  try {
    aliasEntry = fs.lstatSync(aliasPath)
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
  if (aliasEntry) {
    if (
      !aliasEntry.isFile() ||
      aliasEntry.dev !== canonicalEntry.dev ||
      aliasEntry.ino !== canonicalEntry.ino
    ) {
      throw new Error(
        `Process executable alias ${aliasPath} is not linked to the expected executable.`,
      )
    }
  } else {
    fs.linkSync(canonicalPath, aliasPath)
  }
  return aliasPath
}

function resolveDevGatewayPort(environment = process.env) {
  const rawPort = environment.OUTER_GATEWAY_PORT?.trim()
  if (!rawPort) return DEFAULT_DEV_GATEWAY_PORT
  if (!/^\d+$/u.test(rawPort)) {
    throw new Error(
      `OUTER_GATEWAY_PORT must be a valid port; received ${rawPort}.`,
    )
  }
  const port = Number(rawPort)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error(
      `OUTER_GATEWAY_PORT must be a valid port; received ${rawPort}.`,
    )
  }
  return port
}

function listen(host, port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    const onError = (error) => {
      server.removeListener("listening", onListening)
      reject(error)
    }
    const onListening = () => {
      server.removeListener("error", onError)
      resolve(server)
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen({ host, port, exclusive: true })
  })
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
}

async function reserveAvailablePort(host, port) {
  const server = await listen(host, port)
  const address = server.address()
  if (!address || typeof address === "string") {
    await close(server)
    throw new Error(
      `Unable to resolve the development Gateway port on ${host}.`,
    )
  }
  await close(server)
  return address.port
}

export function devGatewayHost(environment = process.env) {
  return environment.OUTER_GATEWAY_HOST?.trim() || DEFAULT_DEV_GATEWAY_HOST
}

export async function selectDevGatewayPort(environment = process.env) {
  const host = devGatewayHost(environment)
  const preferredPort = resolveDevGatewayPort(environment)

  try {
    await reserveAvailablePort(host, preferredPort)
    return { host, port: preferredPort, relocated: false }
  } catch (error) {
    if (error?.code !== "EADDRINUSE") throw error
  }

  const port = await reserveAvailablePort(host, 0)
  return { host, port, relocated: true }
}

function defaultDesktopAppDataRoot(input) {
  if (input.platform === "darwin") {
    return path.join(input.homePath, "Library", "Application Support")
  }
  if (input.platform === "win32") {
    return (
      input.environment.APPDATA?.trim() ||
      path.join(input.homePath, "AppData", "Roaming")
    )
  }
  return (
    input.environment.XDG_CONFIG_HOME?.trim() ||
    path.join(input.homePath, ".config")
  )
}

function defaultXdgRoot(input, variable, ...fallbackSegments) {
  return (
    input.environment[variable]?.trim() ||
    path.join(input.homePath, ...fallbackSegments)
  )
}

export function resolveDesktopDevStorageRoots(input = {}) {
  const environment = input.environment ?? process.env
  const homePath = input.homePath ?? os.homedir()
  const platform = input.platform ?? process.platform
  const appDataRoot = defaultDesktopAppDataRoot({
    environment,
    homePath,
    platform,
  })
  const dataRoot = path.join(
    defaultXdgRoot(
      { environment, homePath },
      "XDG_DATA_HOME",
      ".local",
      "share",
    ),
    "outer",
  )
  const stateRoot = path.join(
    defaultXdgRoot(
      { environment, homePath },
      "XDG_STATE_HOME",
      ".local",
      "state",
    ),
    "outer",
  )

  return {
    desktopStateRoot: path.resolve(
      environment.OUTER_DESKTOP_STATE_ROOT?.trim() ||
        path.join(appDataRoot, DESKTOP_DEV_BUNDLE_IDENTIFIER),
    ),
    gatewayLifecycleRoot: path.resolve(
      environment.OUTER_CLI_STATE_DIR?.trim() ||
        path.join(stateRoot, "gateway-dev"),
    ),
    logRoot: path.resolve(
      environment.OUTER_LOG_DIR?.trim() || path.join(dataRoot, "log"),
    ),
    runtimeRoot: path.resolve(
      environment.OUTER_RUNTIME_ROOT?.trim() ||
        path.join(dataRoot, "runtime-dev"),
    ),
  }
}

export function resolveDesktopDevEnvironment(input = {}) {
  const sourceEnvironment = input.environment ?? process.env
  const roots = resolveDesktopDevStorageRoots(input)
  const stateRoot = roots.desktopStateRoot
  const runtimeRoot = roots.runtimeRoot
  const gatewayLifecycleRoot = roots.gatewayLifecycleRoot
  const logRoot = roots.logRoot
  const gatewayHost = devGatewayHost(sourceEnvironment)
  const gatewayPort = resolveDevGatewayPort(sourceEnvironment)
  const gatewayUrl = `http://${gatewayHost === WILDCARD_DEV_GATEWAY_HOST ? DEFAULT_DEV_GATEWAY_HOST : gatewayHost}:${gatewayPort}`
  const startupProgress = resolveDesktopStartupProgress({
    environment: sourceEnvironment,
    runtimeRoot,
  })
  const environment = {
    ...sourceEnvironment,
    OUTER_CLI_STATE_DIR: gatewayLifecycleRoot,
    OUTER_DESKTOP_STATE_ROOT: stateRoot,
    OUTER_GATEWAY_HOST: gatewayHost,
    OUTER_GATEWAY_HOST_LIFETIME: "foreground",
    OUTER_GATEWAY_PORT: `${gatewayPort}`,
    OUTER_LOG_DIR: logRoot,
    OUTER_RUNTIME_ROOT: runtimeRoot,
    OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET: path.join(
      runtimeRoot,
      "computer-local-bridge.sock",
    ),
    OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET: startupProgress.socketPath,
    OUTER_DESKTOP_STARTUP_RUN_ID: startupProgress.runId,
    ...(input.gatewayParentPid
      ? { OUTER_GATEWAY_PARENT_PID: `${input.gatewayParentPid}` }
      : {}),
  }
  delete environment.OUTER_DESKTOP_GATEWAY_ROOT
  delete environment.BUN_JSC_forceMiniVMMode
  const gatewayEnvironment = { ...environment }

  for (const directory of [
    stateRoot,
    runtimeRoot,
    gatewayLifecycleRoot,
    logRoot,
  ]) {
    fs.mkdirSync(directory, { recursive: true })
  }

  return {
    environment,
    gatewayEnvironment,
    gatewayHost,
    gatewayLifecycleRoot,
    gatewayPort,
    gatewayUrl,
    logRoot,
    runtimeRoot,
    startupProgressRunId: startupProgress.runId,
    startupProgressSocketPath: startupProgress.socketPath,
    stateRoot,
  }
}

function readGatewayPointer(runtimeRoot) {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(runtimeRoot, GATEWAY_POINTER_FILENAME), "utf8"),
    )
  } catch {
    return null
  }
}

async function probeGatewayReady(url) {
  try {
    const response = await fetch(`${url}/gateway/ready`, {
      signal: AbortSignal.timeout(1_000),
    })
    return response.ok
  } catch {
    return false
  }
}

export async function waitForWorkspaceGateway(input) {
  const timeoutMs = input.timeoutMs ?? DEV_GATEWAY_START_TIMEOUT_MS
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    const pointer = readGatewayPointer(input.runtimeRoot)
    if (
      pointer?.readiness === "ready" &&
      pointer.url === input.expectedUrl &&
      (await probeGatewayReady(pointer.url))
    ) {
      return pointer
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  throw new Error(
    `Workspace Gateway did not become ready at ${input.expectedUrl} within ${timeoutMs}ms.`,
  )
}

function childExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode })
  }
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }))
  })
}

export async function mirrorChildLifecycle(child) {
  const forwardSignal = (signal) => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill(signal)
    }
  }
  const onSigint = () => forwardSignal("SIGINT")
  const onSigterm = () => forwardSignal("SIGTERM")
  process.once("SIGINT", onSigint)
  process.once("SIGTERM", onSigterm)

  const outcome = await childExit(child)
  process.removeListener("SIGINT", onSigint)
  process.removeListener("SIGTERM", onSigterm)
  if (outcome.signal) {
    process.kill(process.pid, outcome.signal)
    return
  }
  process.exit(outcome.code ?? 1)
}
