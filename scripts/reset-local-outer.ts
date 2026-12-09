#!/usr/bin/env bun

import os from "node:os"
import { spawnBunProcessSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  DESKTOP_BUNDLE_IDENTIFIER,
  DESKTOP_DEV_BUNDLE_IDENTIFIER,
} from "#outer-desktop-branding"
import { resolveDesktopBackendRoots } from "#outer-desktop-server-paths"
import {
  deviceIdentitiesRoot,
  deviceIdentityFolder,
} from "#outer-device-identity-folder"

const LocalOuterResetScopeSchema = Schema.Literals(["all", "release", "dev"])
export type LocalOuterResetScope = typeof LocalOuterResetScopeSchema.Type

const CliOptionsSchema = Schema.Struct({
  confirmed: Schema.Boolean,
  dryRun: Schema.Boolean,
  force: Schema.Boolean,
  scope: LocalOuterResetScopeSchema,
})

export type LocalOuterResetTarget = {
  readonly kind:
    | "cli_login"
    | "data"
    | "desktop_cache"
    | "desktop_state"
    | "state"
  readonly path: string
}

export type LocalOuterCliLogin = {
  readonly folder: string
  readonly entryComputerId: string | undefined
}

export type LocalOuterResetEntry = LocalOuterResetTarget & {
  readonly existed: boolean
  readonly removed: boolean
}

export type LocalOuterResetReport = {
  readonly dryRun: boolean
  readonly scope: LocalOuterResetScope
  readonly entries: ReadonlyArray<LocalOuterResetEntry>
  readonly keptDeviceIdentities: ReadonlyArray<string>
  readonly leftRunning: ReadonlyArray<RunningOuterProcess>
  readonly stoppingOnTheirOwn: ReadonlyArray<RunningOuterProcess>
}

export type RunningOuterProcess = {
  readonly pid: number
  readonly command: string
}

type LocalOuterResetPlatform = "darwin" | "linux"

const CLI_LOGIN_FILENAMES = ["client.json", "credential.json"] as const
const CLI_PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u

const ComputerIdentityFileSchema = Schema.fromJsonString(
  Schema.Struct({ computerId: Schema.NonEmptyString }),
)
const GatewayPointerFileSchema = Schema.fromJsonString(
  Schema.Struct({ pid: Schema.Int }),
)
const CliConnectionFileSchema = Schema.fromJsonString(
  Schema.Struct({
    entryComputer: Schema.Struct({ computerId: Schema.NonEmptyString }),
  }),
)

function resetError(message: string) {
  return new Error(`Outer local reset refused: ${message}`)
}

function parseCliOptions(arguments_: ReadonlyArray<string>) {
  let confirmed = false
  let explicitDryRun = false
  let force = false
  let scope = "all"

  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index] ?? ""
    if (argument === "--") continue
    if (argument === "--confirm") {
      confirmed = true
      continue
    }
    if (argument === "--dry-run") {
      explicitDryRun = true
      continue
    }
    if (argument === "--force") {
      force = true
      continue
    }
    if (argument === "--target") {
      scope = arguments_[index + 1] ?? ""
      index += 1
      continue
    }
    if (argument.startsWith("--target=")) {
      scope = argument.slice("--target=".length)
      continue
    }
    throw resetError(`unknown option ${argument}`)
  }

  if (confirmed && explicitDryRun) {
    throw resetError("--confirm and --dry-run cannot be used together")
  }
  if (!Schema.is(LocalOuterResetScopeSchema)(scope)) {
    throw resetError(`--target must be release, dev or all, not ${scope}`)
  }

  return Schema.decodeUnknownSync(CliOptionsSchema)({
    confirmed,
    dryRun: !confirmed,
    force,
    scope,
  })
}

function isDesktopApplicationEntry(entry: string) {
  return (
    entry === DESKTOP_BUNDLE_IDENTIFIER ||
    entry.startsWith(`${DESKTOP_BUNDLE_IDENTIFIER}.`)
  )
}

function isDevelopmentDesktopEntry(entry: string) {
  return (
    entry === DESKTOP_DEV_BUNDLE_IDENTIFIER ||
    entry.startsWith(`${DESKTOP_DEV_BUNDLE_IDENTIFIER}.`)
  )
}

function isScopedDesktopEntry(scope: LocalOuterResetScope, entry: string) {
  if (!isDesktopApplicationEntry(entry)) return false
  if (scope === "all") return true
  return scope === "dev"
    ? isDevelopmentDesktopEntry(entry)
    : !isDevelopmentDesktopEntry(entry)
}

function assertSafeHome(path: Path, homePath: string) {
  const home = path.resolve(homePath)
  if (!path.isAbsolute(homePath) || path.dirname(home) === home) {
    throw resetError(`home path is not a safe absolute directory: ${homePath}`)
  }
  return home
}

function assertExactChild(input: {
  readonly path: Path
  readonly parent: string
  readonly child: string
  readonly expectedName: string
}) {
  const relative = input.path.relative(input.parent, input.child)
  if (
    relative !== input.expectedName ||
    input.path.isAbsolute(relative) ||
    relative.includes(input.path.sep)
  ) {
    throw resetError(`target escaped its expected parent: ${input.child}`)
  }
}

function assertSafeOuterStorageTarget(path: Path, target: string) {
  const parent = path.dirname(target)
  if (path.dirname(parent) === parent) {
    throw resetError(`storage target has an unsafe parent: ${target}`)
  }
  assertExactChild({
    path,
    parent,
    child: target,
    expectedName: "outer",
  })
}

function desktopStateDirectory(input: {
  readonly path: Path
  readonly platform: LocalOuterResetPlatform
  readonly homePath: string
  readonly environment: NodeJS.ProcessEnv
}) {
  if (input.platform === "darwin")
    return input.path.join(input.homePath, "Library", "Application Support")
  const roots = resolveDesktopBackendRoots({
    channel: "development",
    homePath: input.homePath,
    env: input.environment,
  })
  return input.path.dirname(roots.configRoot)
}

function desktopCacheDirectory(input: {
  readonly path: Path
  readonly platform: LocalOuterResetPlatform
  readonly homePath: string
  readonly environment: NodeJS.ProcessEnv
}) {
  if (input.platform === "darwin")
    return input.path.join(input.homePath, "Library", "Caches")
  const roots = resolveDesktopBackendRoots({
    channel: "development",
    homePath: input.homePath,
    env: input.environment,
  })
  return input.path.dirname(roots.cacheRoot)
}

function channelRuntimeRoot(input: {
  readonly channel: "development" | "production"
  readonly homePath: string
  readonly environment: NodeJS.ProcessEnv
}) {
  return resolveDesktopBackendRoots({
    channel: input.channel,
    homePath: input.homePath,
    env: {
      XDG_DATA_HOME: input.environment.XDG_DATA_HOME,
      XDG_STATE_HOME: input.environment.XDG_STATE_HOME,
      XDG_CONFIG_HOME: input.environment.XDG_CONFIG_HOME,
      XDG_CACHE_HOME: input.environment.XDG_CACHE_HOME,
    },
  }).runtimeRoot
}

function scopedRuntimeRoot(input: {
  readonly scope: LocalOuterResetScope
  readonly homePath: string
  readonly environment: NodeJS.ProcessEnv
}) {
  if (input.scope === "all") return undefined
  return channelRuntimeRoot({
    ...input,
    channel: input.scope === "dev" ? "development" : "production",
  })
}

function removedRuntimeRoots(input: {
  readonly scope: LocalOuterResetScope
  readonly homePath: string
  readonly environment: NodeJS.ProcessEnv
}) {
  const channels =
    input.scope === "all"
      ? (["production", "development"] as const)
      : ([input.scope === "dev" ? "development" : "production"] as const)
  return channels.map((channel) => channelRuntimeRoot({ ...input, channel }))
}

function cliConfigRoot(input: {
  readonly path: Path
  readonly homePath: string
  readonly environment: NodeJS.ProcessEnv
}) {
  const configRoot = resolveDesktopBackendRoots({
    channel: "development",
    homePath: input.homePath,
    env: input.environment,
  }).configRoot
  assertSafeOuterStorageTarget(input.path, configRoot)
  return configRoot
}

function cliLoginTargets(input: {
  readonly path: Path
  readonly scope: LocalOuterResetScope
  readonly homePath: string
  readonly environment: NodeJS.ProcessEnv
  readonly cliLogins: ReadonlyArray<LocalOuterCliLogin>
  readonly scopedComputerId: string | undefined
}): ReadonlyArray<LocalOuterResetTarget> {
  const configRoot = cliConfigRoot(input)
  if (input.scope === "all") return [{ kind: "cli_login", path: configRoot }]
  if (input.scopedComputerId === undefined) return []
  const profilesRoot = input.path.join(configRoot, "profiles")
  return input.cliLogins
    .filter((login) => login.entryComputerId === input.scopedComputerId)
    .map((login) => input.path.resolve(login.folder))
    .sort((left, right) => left.localeCompare(right))
    .flatMap((folder) => {
      if (folder !== configRoot)
        assertExactChild({
          path: input.path,
          parent: profilesRoot,
          child: folder,
          expectedName: input.path.basename(folder),
        })
      return CLI_LOGIN_FILENAMES.map((filename) => {
        const target = input.path.join(folder, filename)
        assertExactChild({
          path: input.path,
          parent: folder,
          child: target,
          expectedName: filename,
        })
        return { kind: "cli_login" as const, path: target }
      })
    })
}

function scopedDesktopEntryTargets(input: {
  readonly path: Path
  readonly kind: "desktop_cache" | "desktop_state"
  readonly scope: LocalOuterResetScope
  readonly parent: string
  readonly entries: ReadonlyArray<string>
}): ReadonlyArray<LocalOuterResetTarget> {
  return [
    ...new Set(
      input.entries.filter((entry) => isScopedDesktopEntry(input.scope, entry)),
    ),
  ]
    .sort((left, right) => left.localeCompare(right))
    .map((entry) => {
      const target = input.path.join(input.parent, entry)
      assertExactChild({
        path: input.path,
        parent: input.parent,
        child: target,
        expectedName: entry,
      })
      return { kind: input.kind, path: target }
    })
}

function scopedStorageTargets(input: {
  readonly path: Path
  readonly scope: LocalOuterResetScope
  readonly homePath: string
  readonly environment: NodeJS.ProcessEnv
}): ReadonlyArray<LocalOuterResetTarget> {
  const storageRoots = resolveDesktopBackendRoots({
    channel: "development",
    homePath: input.homePath,
    env: input.environment,
  })
  assertSafeOuterStorageTarget(input.path, storageRoots.dataRoot)
  assertSafeOuterStorageTarget(input.path, storageRoots.stateRoot)
  if (input.scope === "all")
    return [
      { kind: "data", path: storageRoots.dataRoot },
      { kind: "state", path: storageRoots.stateRoot },
    ]
  const scopedRoots = resolveDesktopBackendRoots({
    channel: input.scope === "dev" ? "development" : "production",
    homePath: input.homePath,
    env: {
      XDG_DATA_HOME: input.environment.XDG_DATA_HOME,
      XDG_STATE_HOME: input.environment.XDG_STATE_HOME,
      XDG_CONFIG_HOME: input.environment.XDG_CONFIG_HOME,
      XDG_CACHE_HOME: input.environment.XDG_CACHE_HOME,
    },
  })
  const suffix = input.scope === "dev" ? "-dev" : ""
  const targets: ReadonlyArray<LocalOuterResetTarget> = [
    { kind: "data", path: scopedRoots.runtimeRoot },
    { kind: "state", path: scopedRoots.gatewayLifecycleRoot },
  ]
  assertExactChild({
    path: input.path,
    parent: storageRoots.dataRoot,
    child: scopedRoots.runtimeRoot,
    expectedName: `runtime${suffix}`,
  })
  assertExactChild({
    path: input.path,
    parent: storageRoots.stateRoot,
    child: scopedRoots.gatewayLifecycleRoot,
    expectedName: `gateway${suffix}`,
  })
  return targets
}

export function planLocalOuterReset(input: {
  readonly path: Path
  readonly platform: LocalOuterResetPlatform
  readonly homePath: string
  readonly scope?: LocalOuterResetScope
  readonly environment?: NodeJS.ProcessEnv
  readonly desktopStateEntries: ReadonlyArray<string>
  readonly desktopCacheEntries?: ReadonlyArray<string>
  readonly cliLogins?: ReadonlyArray<LocalOuterCliLogin>
  readonly scopedComputerId?: string
}): ReadonlyArray<LocalOuterResetTarget> {
  const home = assertSafeHome(input.path, input.homePath)
  const scope = input.scope ?? "all"
  const storageTargets = scopedStorageTargets({
    path: input.path,
    scope,
    homePath: home,
    environment: input.environment ?? {},
  })

  const directories = {
    path: input.path,
    platform: input.platform,
    homePath: home,
    environment: input.environment ?? {},
  }
  const desktopStateTargets = scopedDesktopEntryTargets({
    path: input.path,
    kind: "desktop_state",
    scope,
    parent: desktopStateDirectory(directories),
    entries: input.desktopStateEntries,
  })
  const desktopCacheTargets = scopedDesktopEntryTargets({
    path: input.path,
    kind: "desktop_cache",
    scope,
    parent: desktopCacheDirectory(directories),
    entries: input.desktopCacheEntries ?? [],
  })
  const loginTargets = cliLoginTargets({
    path: input.path,
    scope,
    homePath: home,
    environment: input.environment ?? {},
    cliLogins: input.cliLogins ?? [],
    scopedComputerId: input.scopedComputerId,
  })

  return [
    ...storageTargets,
    ...desktopStateTargets,
    ...desktopCacheTargets,
    ...loginTargets,
  ]
}

function readDirectoryEntries(directory: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    return (yield* fileSystem.exists(directory))
      ? yield* fileSystem.readDirectory(directory)
      : []
  })
}

function readJsonFile<A>(
  file: string,
  schema: Schema.Codec<A, string>,
): Effect.Effect<A | undefined, never, FileSystem> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const text = yield* fileSystem.readFileString(file)
    return yield* Schema.decodeUnknownEffect(schema)(text)
  }).pipe(Effect.orElseSucceed(() => undefined))
}

function readScopedComputerId(runtimeRoot: string | undefined) {
  return Effect.gen(function* () {
    if (runtimeRoot === undefined) return undefined
    const path = yield* Path
    const identity = yield* readJsonFile(
      path.join(runtimeRoot, "data", "computer.identity.json"),
      ComputerIdentityFileSchema,
    )
    return identity?.computerId
  })
}

function readRuntimeRootHolders(runtimeRoots: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const path = yield* Path
    const holders = new Set<number>()
    for (const runtimeRoot of runtimeRoots) {
      const pointer = yield* readJsonFile(
        path.join(runtimeRoot, "gateway.pointer"),
        GatewayPointerFileSchema,
      )
      if (pointer !== undefined) holders.add(pointer.pid)
    }
    return holders
  })
}

function readCliLogins(configRoot: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    const profilesRoot = path.join(configRoot, "profiles")
    const profileFolders = (yield* readDirectoryEntries(profilesRoot))
      .filter((entry) => CLI_PROFILE_NAME_PATTERN.test(entry))
      .map((entry) => path.join(profilesRoot, entry))
    const logins: LocalOuterCliLogin[] = []
    for (const folder of [configRoot, ...profileFolders]) {
      const connection = yield* readJsonFile(
        path.join(folder, "client.json"),
        CliConnectionFileSchema,
      )
      logins.push({
        folder,
        entryComputerId: connection?.entryComputer.computerId,
      })
    }
    return logins
  })
}

const OUTER_PROCESS_PATTERNS = [
  /^(?:\S*\/)?(?:bun|node)(?:\s+--conditions(?:=|\s+)\S+)*\s+(?:\S*\/)?dev-runner\.mjs dev:desktop(?::source)?(?:\s|$)/u,
  /^(?:\S*\/)?(?:bun|node)(?:\s+--conditions(?:=|\s+)\S+)*\s+(?:\S*\/)?(?:dev-gateway|dev-web)\.mjs(?:\s|$)/u,
  /^(?:(?:\S*\/)?(?:bun|node)(?:\s+--conditions(?:=|\s+)\S+)*\s+)?\S*\/electron-vite(?:\/bin\/electron-vite\.js)? dev(?:\s|$)/u,
  /^(?:\S*\/)?Outer Gateway(?:\s|$)/u,
  /^(?:\S*\/)?Outer\.app\/Contents\/MacOS\/Outer(?:\s|$)/u,
  /^(?:\S*\/)?Outer(?: Dev)?\.app\/Contents\/MacOS\/Outer(?: Dev)?(?:\s|$)/u,
  /^(?:\S*\/)?(?:outer|outer|Outer)(?:\s|$)/u,
  /^(?:\S*\/)?(?:Outer|Outer)(?:[-\w.]+)?\.AppImage(?:\s|$)/u,
] as const

export function findRunningOuterProcesses(
  processTable: string,
): ReadonlyArray<RunningOuterProcess> {
  return processTable
    .split(/\r?\n/u)
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(.+)$/u.exec(line)
      if (!match) return []
      const pid = Number.parseInt(match[1] ?? "", 10)
      const command = match[2]?.trim() ?? ""
      if (
        !Number.isSafeInteger(pid) ||
        pid < 1 ||
        !OUTER_PROCESS_PATTERNS.some((pattern) => pattern.test(command))
      ) {
        return []
      }
      return [{ pid, command }]
    })
    .sort((left, right) => left.pid - right.pid)
}

function readRunningOuterProcesses() {
  return Effect.try({
    try: () => {
      const result = spawnBunProcessSync({
        cmd: ["ps", "-axo", "pid=,command="],
        env: Effect.runSync(
          makeHostProcessEnvironment({
            purpose: "platform_observation",
            managedPlatform: process.env,
          }),
        ),
        stdout: "pipe",
        stderr: "pipe",
      })
      if (result.exitCode !== 0) {
        throw new Error(result.stderr.toString().trim() || "ps failed")
      }
      return findRunningOuterProcesses(result.stdout.toString())
    },
    catch: (cause) =>
      resetError(`could not inspect running processes: ${String(cause)}`),
  })
}

function openLocalOuterResetTree(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const directories = [root]
    while (directories.length > 0) {
      const target = directories.pop()
      if (target === undefined) break
      const link = yield* fileSystem.readLink(target).pipe(Effect.option)
      if (Option.isSome(link)) continue
      const info = yield* fileSystem
        .stat(target)
        .pipe(
          Effect.catchReason("PlatformError", "NotFound", () =>
            Effect.succeed(null),
          ),
        )
      if (info === null || info.type !== "Directory") continue
      if ((info.mode & 0o700) !== 0o700)
        yield* fileSystem.chmod(target, (info.mode & 0o7777) | 0o700)
      for (const entry of yield* fileSystem.readDirectory(target))
        directories.push(path.join(target, entry))
    }
  })
}

function removeLocalOuterResetTree(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const remove = fileSystem.remove(root, { recursive: true, force: true })
    yield* remove.pipe(
      Effect.catchTag("PlatformError", () =>
        openLocalOuterResetTree(root).pipe(Effect.andThen(remove)),
      ),
    )
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(
        resetError(
          `cannot remove ${root}: ${error.message}. Check that this location is owned by your user and its parent is writable.`,
        ),
      ),
    ),
  )
}

export function executeLocalOuterReset(input: {
  readonly homePath: string
  readonly platform: NodeJS.Platform
  readonly dryRun: boolean
  readonly confirmed: boolean
  readonly force?: boolean
  readonly scope?: LocalOuterResetScope
  readonly environment?: NodeJS.ProcessEnv
  readonly runningProcesses?: ReadonlyArray<RunningOuterProcess>
}) {
  return Effect.gen(function* () {
    const platform = input.platform
    if (platform !== "darwin" && platform !== "linux") {
      return yield* Effect.fail(
        resetError("this command only supports macOS and Linux local layouts"),
      )
    }
    if (!input.dryRun && !input.confirmed) {
      return yield* Effect.fail(
        resetError("destructive execution requires --confirm"),
      )
    }

    const fileSystem = yield* FileSystem
    const path = yield* Path
    const home = yield* Effect.try(() => assertSafeHome(path, input.homePath))
    const environment = input.environment ?? process.env
    const directories = { path, platform, homePath: home, environment }
    const desktopStateEntries = yield* readDirectoryEntries(
      desktopStateDirectory(directories),
    )
    const desktopCacheEntries = yield* readDirectoryEntries(
      desktopCacheDirectory(directories),
    )
    const scope = input.scope ?? "all"
    const configRoot = yield* Effect.try(() => cliConfigRoot(directories))
    const cliLogins = yield* readCliLogins(configRoot)
    const scopedComputerId = yield* readScopedComputerId(
      scopedRuntimeRoot({ scope, homePath: home, environment }),
    )
    const targets = yield* Effect.try(() =>
      planLocalOuterReset({
        path,
        platform,
        homePath: home,
        scope,
        environment,
        desktopStateEntries,
        desktopCacheEntries,
        cliLogins,
        scopedComputerId,
      }),
    )

    const runningProcesses = input.dryRun
      ? []
      : (input.runningProcesses ?? (yield* readRunningOuterProcesses()))
    if (runningProcesses.length > 0 && input.force !== true) {
      return yield* Effect.fail(
        resetError(
          `stop Outer before resetting, or pass --force to reset with it running; active process IDs: ${runningProcesses.map((process) => process.pid).join(", ")}`,
        ),
      )
    }

    const holders = yield* readRuntimeRootHolders(
      removedRuntimeRoots({ scope, homePath: home, environment }),
    )
    const entries: LocalOuterResetEntry[] = []
    for (const target of targets) {
      const existed = yield* fileSystem.exists(target.path)
      if (existed && !input.dryRun) {
        yield* removeLocalOuterResetTree(target.path)
      }
      entries.push({
        ...target,
        existed,
        removed: existed && !input.dryRun,
      })
    }

    const identitiesRoot = deviceIdentitiesRoot({
      path,
      platform,
      home,
      xdgStateHome: environment.XDG_STATE_HOME ?? "",
    })
    const keptDeviceIdentities: Array<string> = []
    for (const runtimeRoot of removedRuntimeRoots({
      scope,
      homePath: home,
      environment,
    })) {
      const folder = deviceIdentityFolder({ path, identitiesRoot, runtimeRoot })
      if (yield* fileSystem.exists(folder)) keptDeviceIdentities.push(folder)
    }
    return {
      dryRun: input.dryRun,
      scope,
      entries,
      keptDeviceIdentities,
      leftRunning: runningProcesses.filter(
        (running) => !holders.has(running.pid),
      ),
      stoppingOnTheirOwn: runningProcesses.filter((running) =>
        holders.has(running.pid),
      ),
    } satisfies LocalOuterResetReport
  })
}

function renderReport(report: LocalOuterResetReport) {
  const heading = report.dryRun
    ? `Outer local reset dry run (${report.scope})`
    : `Outer local reset complete (${report.scope})`
  const lines = [heading]
  for (const entry of report.entries) {
    const status = report.dryRun
      ? entry.existed
        ? "would remove"
        : "not found"
      : entry.removed
        ? "removed"
        : "not found"
    lines.push(`- ${status}: ${entry.path}`)
  }
  for (const folder of report.keptDeviceIdentities) {
    lines.push(
      `- ${report.dryRun ? "would keep" : "kept"}: ${folder} (this computer's Tailscale device and its certificate, so signing in again brings back the same device; delete it to make the next sign-in a new device)`,
    )
  }
  for (const process of report.leftRunning) {
    lines.push(`- left running: ${process.pid} ${process.command}`)
  }
  for (const process of report.stoppingOnTheirOwn) {
    lines.push(
      `- stops on its own because its data folder is gone: ${process.pid} ${process.command}`,
    )
  }
  if (report.dryRun) {
    lines.push("")
    lines.push(
      `Run \`bun run reset:local --target ${report.scope} --confirm\` to remove these locations.`,
    )
  }
  return lines.join("\n")
}

function main() {
  return Effect.gen(function* () {
    const options = yield* Effect.try({
      try: () => parseCliOptions(process.argv.slice(2)),
      catch: (cause) =>
        cause instanceof Error ? cause : resetError(String(cause)),
    })
    const report = yield* executeLocalOuterReset({
      homePath: os.homedir(),
      platform: process.platform,
      ...options,
    })
    yield* Effect.sync(() => console.log(renderReport(report)))
  })
}

if (import.meta.main) {
  Effect.runPromise(
    main().pipe(
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
    ),
  ).catch((cause) => {
    console.error(cause instanceof Error ? cause.message : String(cause))
    process.exitCode = 1
  })
}
