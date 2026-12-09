import os from "node:os"
import path from "node:path"

export const DESKTOP_STATE_ROOT_ENV = "OUTER_DESKTOP_STATE_ROOT"

export type DesktopBackendChannel = "development" | "production"

export type DesktopBackendRoots = {
  readonly cacheRoot: string
  readonly configRoot: string
  readonly dataRoot: string
  readonly gatewayLifecycleRoot: string
  readonly logRoot: string
  readonly runtimeRoot: string
  readonly stateRoot: string
}

function resolveConfiguredPath(
  configuredPath: string | undefined,
  projectRoot = process.cwd(),
): string | undefined {
  const trimmed = configuredPath?.trim()
  if (!trimmed) {
    return undefined
  }

  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed)
  }

  return path.resolve(projectRoot, trimmed)
}

export function isDesktopTestEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.NODE_ENV === "test" || Boolean(env.VITEST)
}

export function resolveDesktopStateRoot(input: {
  userDataPath: string
  env?: NodeJS.ProcessEnv
}): string {
  const env = input.env ?? process.env
  const configuredRoot = resolveConfiguredPath(env[DESKTOP_STATE_ROOT_ENV])
  if (configuredRoot) {
    return configuredRoot
  }

  if (isDesktopTestEnvironment(env)) {
    return path.resolve(os.tmpdir(), "outer-desktop-vitest")
  }

  return path.resolve(input.userDataPath)
}

export function resolveDesktopRuntimeRoot(input: {
  channel: DesktopBackendChannel
  homePath: string
  env?: NodeJS.ProcessEnv
}): string {
  return resolveDesktopBackendRoots(input).runtimeRoot
}

export function resolveDesktopBackendRoots(input: {
  channel: DesktopBackendChannel
  homePath: string
  env?: NodeJS.ProcessEnv
}): DesktopBackendRoots {
  const env = input.env ?? process.env
  const dataBase =
    resolveConfiguredPath(env.XDG_DATA_HOME) ??
    path.join(input.homePath, ".local", "share")
  const configBase =
    resolveConfiguredPath(env.XDG_CONFIG_HOME) ??
    path.join(input.homePath, ".config")
  const cacheBase =
    resolveConfiguredPath(env.XDG_CACHE_HOME) ??
    path.join(input.homePath, ".cache")
  const stateBase =
    resolveConfiguredPath(env.XDG_STATE_HOME) ??
    path.join(input.homePath, ".local", "state")
  const dataRoot = path.join(dataBase, "outer")
  const channelSuffix = input.channel === "development" ? "-dev" : ""

  return {
    cacheRoot: path.join(cacheBase, "outer"),
    configRoot: path.join(configBase, "outer"),
    dataRoot,
    gatewayLifecycleRoot:
      resolveConfiguredPath(env.OUTER_CLI_STATE_DIR) ??
      path.join(stateBase, "outer", `gateway${channelSuffix}`),
    logRoot:
      resolveConfiguredPath(env.OUTER_LOG_DIR) ?? path.join(dataRoot, "log"),
    runtimeRoot:
      resolveConfiguredPath(env.OUTER_RUNTIME_ROOT) ??
      path.join(dataRoot, `runtime${channelSuffix}`),
    stateRoot: path.join(stateBase, "outer"),
  }
}
