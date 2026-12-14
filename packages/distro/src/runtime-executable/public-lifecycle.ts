import { readFirstAccountSetupCode } from "#outer/gateway/http/first-account-setup-code"
import { spawnBunProcess } from "@outer/process-environment/native"
import {
  gatewayTraceSettings,
  gatewayVolumeSettings,
  makeHostProcessEnvironment,
} from "@outer/process-environment/host"
import { spawn } from "@outer/process-environment/native"

import { randomBytes, randomUUID } from "node:crypto"
import { closeSync, openSync } from "node:fs"
import { rename, unlink, writeFile } from "node:fs/promises"
import { homedir, userInfo } from "node:os"
import { probeGatewayLock, readGatewayPointer } from "@outer/gate/substrate"
import type { GatewayPointerDocument } from "@outer/gate/host"
import type { RuntimeExecutablePublicMode } from "@outer/services/runtime-executable"
import { Clock, Data, Effect, Option, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { currentEmbeddedWebShell } from "#outer/runtime-executable/embedded-web-assets"
import {
  currentRuntimeExecutableIdentity,
  isCompiledRuntimeExecutable,
} from "#outer/runtime-executable/identity"
import { MARKETPLACE_CATALOG_URL_ENV } from "#outer/distribution/hosted-marketplace"
import { currentRuntimeExecutablePath } from "#outer/runtime-executable/platform"
import { DISK_FULL_STATUS, volumeIsNearlyFull } from "#outer/database/disk-full"
import { RUNTIME_ROOT_REMOVED_EXIT_STATUS } from "#outer/gateway/runtime-root-watch"
import { outerAppFolders } from "@outer/cli/gateways"
import { stopLegacyGateway } from "#outer/runtime-executable/legacy-gateway-stop"
import {
  clearGatewayStartFailure,
  GATEWAY_START_FAILURE_FILE_ENV,
  gatewayRefusedItsData,
  readGatewayStartFailure,
} from "#outer/runtime-executable/gateway-start-failure"

const RUNTIME_EXECUTABLE_LIFECYCLE_SCHEMA_VERSION =
  "outer.runtime-executable-lifecycle.v2" as const

const DEFAULT_HOST = "127.0.0.1"
const DEFAULT_PORT = 4040
const DEFAULT_BOOT_TIMEOUT_MS = 45_000
const DEFAULT_SERVICE_LABEL = "computer.outer.gateway"
const DEFAULT_SYSTEMD_UNIT = "outer-gateway.service"
const READY_PROBE_TIMEOUT_MS = 2_500
const NOT_RESPONDING_AFTER_MS = 10_000

const LifecycleStateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_EXECUTABLE_LIFECYCLE_SCHEMA_VERSION),
  runtimeRoot: Schema.Trim.check(Schema.isMinLength(1)),
  logPath: Schema.Trim.check(Schema.isMinLength(1)),
})
type LifecycleState = Schema.Schema.Type<typeof LifecycleStateSchema>

export class RuntimeExecutablePublicLifecycleError extends Data.TaggedError(
  "RuntimeExecutablePublicLifecycleError",
)<{
  readonly code:
    | "public_arguments_invalid"
    | "public_earlier_gateway_running"
    | "public_filesystem_failed"
    | "public_gateway_data_refused"
    | "public_not_responding"
    | "public_process_failed"
    | "public_service_failed"
    | "public_start_failed"
    | "public_stop_failed"
  readonly message: string
  readonly details?: unknown
}> {}

type StartOptions = {
  readonly foreground: boolean
  readonly webApp: boolean
  readonly host: string
  readonly port: number
  readonly runtimeRoot?: string
  readonly timeoutMs: number
}

type InstallOptions = {
  readonly dryRun: boolean
  readonly host: string
  readonly manager: "launchd" | "systemd"
  readonly port: number
  readonly runtimeRoot?: string
  readonly serviceLabel: string
  readonly systemdUnit: string
}

type LifecyclePaths = {
  readonly home: string
  readonly runtimeRoot: string
  readonly marketplaceRoot: string
  readonly servedWebRoot: string
  readonly stateDir: string
  readonly logDir: string
  readonly stateFile: string
  readonly tokenFile: string
  readonly logFile: string
  readonly startFailureFile: string
  readonly passphraseFile: string
}

type TokenRecord = {
  readonly internalToken: string
  readonly shutdownToken: string
  readonly bootstrapSecret: string
}

export function runtimeExecutableLifecycleResourcePolicy(input: {
  readonly compiled: boolean
  readonly embeddedWebShell: boolean
  readonly servedWebOverride?: string
}) {
  if (
    input.compiled &&
    input.embeddedWebShell &&
    input.servedWebOverride?.trim()
  ) {
    throw lifecycleError(
      "public_arguments_invalid",
      "Compiled lifecycle refuses OUTER_SERVED_WEB_APP_ROOT when the web shell is embedded.",
    )
  }
  return {
    useLooseWebShell: !input.embeddedWebShell,
  } as const
}

function lifecycleError(
  code: RuntimeExecutablePublicLifecycleError["code"],
  message: string,
  details?: RuntimeExecutablePublicLifecycleError["details"],
) {
  return new RuntimeExecutablePublicLifecycleError({ code, message, details })
}

function argumentError(message: string): never {
  throw lifecycleError("public_arguments_invalid", message)
}

function valueAfter(argv: ReadonlyArray<string>, index: number, name: string) {
  const value = argv[index + 1]?.trim()
  if (!value || value.startsWith("--")) argumentError(`${name} needs a value.`)
  return value
}

function parsePort(value: string) {
  if (!/^\d+$/.test(value)) argumentError(`Invalid port ${value}.`)
  const port = Number(value)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    argumentError(`Invalid port ${value}.`)
  }
  return port
}

function parseTimeout(value: string) {
  if (!/^\d+$/.test(value)) argumentError(`Invalid timeout ${value}.`)
  const timeoutMs = Number(value)
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000) {
    argumentError("The lifecycle timeout must be at least 1000ms.")
  }
  return timeoutMs
}

const STOP_FOR_RESTART = "--restart"

export function parseRuntimeExecutableStopTimeout(argv: ReadonlyArray<string>) {
  if (argv.length === 0) return DEFAULT_BOOT_TIMEOUT_MS
  if (argv.length === 2 && argv[0] === "--timeout-ms")
    return parseTimeout(argv[1]!)
  if (argv.length === 1 && argv[0]!.startsWith("--timeout-ms="))
    return parseTimeout(argv[0]!.slice("--timeout-ms=".length))
  return argumentError(
    "Stop accepts only --timeout-ms with a bounded duration and --restart, which stops it to start again so its places wait for it.",
  )
}

function defaultManager(): InstallOptions["manager"] {
  if (process.platform === "darwin") return "launchd"
  if (process.platform === "linux") return "systemd"
  return argumentError(
    `Public service installation is unavailable on ${process.platform}.`,
  )
}

export function parseRuntimeExecutableStartOptions(
  argv: ReadonlyArray<string>,
  defaults: { readonly foreground: boolean } = { foreground: false },
): StartOptions {
  let foreground = defaults.foreground
  let webApp = true
  let host = process.env.OUTER_GATEWAY_HOST?.trim() || DEFAULT_HOST
  let port = parsePort(
    process.env.OUTER_GATEWAY_PORT?.trim() || `${DEFAULT_PORT}`,
  )
  let runtimeRoot: string | undefined
  let timeoutMs = DEFAULT_BOOT_TIMEOUT_MS
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!
    if (argument === "--foreground") {
      foreground = true
      continue
    }
    if (argument === "--detach") {
      foreground = false
      continue
    }
    if (argument === "--no-web-app") {
      webApp = false
      continue
    }
    if (argument === "--host") {
      host = valueAfter(argv, index, "--host")
      index += 1
      continue
    }
    if (argument.startsWith("--host=")) {
      host = argument.slice("--host=".length).trim()
      if (!host) argumentError("--host must not be empty.")
      continue
    }
    if (argument === "--port") {
      port = parsePort(valueAfter(argv, index, "--port"))
      index += 1
      continue
    }
    if (argument.startsWith("--port=")) {
      port = parsePort(argument.slice("--port=".length))
      continue
    }
    if (argument === "--runtime-root") {
      runtimeRoot = valueAfter(argv, index, "--runtime-root")
      index += 1
      continue
    }
    if (argument.startsWith("--runtime-root=")) {
      runtimeRoot = argument.slice("--runtime-root=".length).trim()
      if (!runtimeRoot) argumentError("--runtime-root must not be empty.")
      continue
    }
    if (argument === "--timeout-ms") {
      timeoutMs = parseTimeout(valueAfter(argv, index, "--timeout-ms"))
      index += 1
      continue
    }
    if (argument.startsWith("--timeout-ms=")) {
      timeoutMs = parseTimeout(argument.slice("--timeout-ms=".length))
      continue
    }
    argumentError(`Unexpected start argument ${argument}.`)
  }
  return { foreground, webApp, host, port, runtimeRoot, timeoutMs }
}

export function parseRuntimeExecutableInstallOptions(
  argv: ReadonlyArray<string>,
): InstallOptions {
  let dryRun = false
  let host = process.env.OUTER_GATEWAY_HOST?.trim() || DEFAULT_HOST
  let manager: string = defaultManager()
  let port = parsePort(
    process.env.OUTER_GATEWAY_PORT?.trim() || `${DEFAULT_PORT}`,
  )
  let runtimeRoot: string | undefined
  let serviceLabel =
    process.env.OUTER_SERVICE_LABEL?.trim() || DEFAULT_SERVICE_LABEL
  let systemdUnit =
    process.env.OUTER_SYSTEMD_UNIT?.trim() || DEFAULT_SYSTEMD_UNIT
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!
    if (argument === "--dry-run") {
      dryRun = true
      continue
    }
    if (argument === "--manager") {
      manager = Schema.decodeUnknownSync(
        Schema.Literals(["launchd", "systemd"]),
      )(valueAfter(argv, index, "--manager"))
      index += 1
      continue
    }
    if (argument.startsWith("--manager=")) {
      manager = Schema.decodeUnknownSync(
        Schema.Literals(["launchd", "systemd"]),
      )(argument.slice("--manager=".length))
      continue
    }
    if (argument === "--host") {
      host = valueAfter(argv, index, "--host")
      index += 1
      continue
    }
    if (argument.startsWith("--host=")) {
      host = argument.slice("--host=".length).trim()
      continue
    }
    if (argument === "--port") {
      port = parsePort(valueAfter(argv, index, "--port"))
      index += 1
      continue
    }
    if (argument.startsWith("--port=")) {
      port = parsePort(argument.slice("--port=".length))
      continue
    }
    if (argument === "--runtime-root") {
      runtimeRoot = valueAfter(argv, index, "--runtime-root")
      index += 1
      continue
    }
    if (argument.startsWith("--runtime-root=")) {
      runtimeRoot = argument.slice("--runtime-root=".length).trim()
      continue
    }
    if (argument === "--service-label") {
      serviceLabel = valueAfter(argv, index, "--service-label")
      index += 1
      continue
    }
    if (argument.startsWith("--service-label=")) {
      serviceLabel = argument.slice("--service-label=".length).trim()
      continue
    }
    if (argument === "--systemd-unit") {
      systemdUnit = valueAfter(argv, index, "--systemd-unit")
      index += 1
      continue
    }
    if (argument.startsWith("--systemd-unit=")) {
      systemdUnit = argument.slice("--systemd-unit=".length).trim()
      continue
    }
    argumentError(`Unexpected install argument ${argument}.`)
  }
  if (manager !== "launchd" && manager !== "systemd") {
    argumentError("--manager must be launchd or systemd.")
  }
  if (!host) argumentError("--host must not be empty.")
  if (
    !runtimeRoot &&
    argv.some((value) => value.startsWith("--runtime-root"))
  ) {
    argumentError("--runtime-root must not be empty.")
  }
  if (!serviceLabel) argumentError("--service-label must not be empty.")
  if (!/^[A-Za-z0-9._-]+$/u.test(serviceLabel) || serviceLabel.includes(".."))
    argumentError(
      "--service-label may only contain letters, digits, '.', '_' and '-'.",
    )
  if (!systemdUnit) argumentError("--systemd-unit must not be empty.")
  if (!systemdUnit.endsWith(".service")) systemdUnit = `${systemdUnit}.service`
  if (!/^[A-Za-z0-9._-]+$/u.test(systemdUnit) || systemdUnit.includes(".."))
    argumentError(
      "--systemd-unit may only contain letters, digits, '.', '_' and '-'.",
    )
  if (/[\r\n\0]/u.test(host))
    argumentError("--host must not contain control characters.")
  if (runtimeRoot && /[\r\n\0]/u.test(runtimeRoot))
    argumentError("--runtime-root must not contain control characters.")
  return {
    dryRun,
    host,
    manager,
    port,
    runtimeRoot,
    serviceLabel,
    systemdUnit,
  }
}

function parseStatusOptions(argv: ReadonlyArray<string>) {
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== "--json")) {
    argumentError("status accepts only --json.")
  }
  return { json: argv[0] === "--json" }
}

function parseLogsOptions(argv: ReadonlyArray<string>) {
  let pathOnly = false
  let tail = 80
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!
    if (argument === "--path") {
      pathOnly = true
      continue
    }
    if (argument === "--tail") {
      tail = Number(valueAfter(argv, index, "--tail"))
      index += 1
      continue
    }
    if (argument.startsWith("--tail=")) {
      tail = Number(argument.slice("--tail=".length))
      continue
    }
    argumentError(`Unexpected logs argument ${argument}.`)
  }
  if (!Number.isSafeInteger(tail) || tail < 1) {
    argumentError("--tail must be a positive integer.")
  }
  return { pathOnly, tail }
}

function parseEffect<A>(thunk: () => A) {
  return Effect.try({
    try: thunk,
    catch: (cause) =>
      cause instanceof RuntimeExecutablePublicLifecycleError
        ? cause
        : lifecycleError("public_arguments_invalid", String(cause), cause),
  })
}

function installedAppFolders(runtimeRootOverride: string | undefined) {
  return Effect.gen(function* () {
    if (
      process.env.OUTER_INSTALL_ROOT?.trim() ||
      process.env.OUTER_RUNTIME_ROOT?.trim() ||
      process.env.OUTER_CLI_STATE_DIR?.trim() ||
      process.env.OUTER_LOG_DIR?.trim()
    )
      return undefined
    const path = yield* Path
    const fileSystem = yield* FileSystem
    const app = yield* outerAppFolders({
      ...process.env,
      HOME: process.env.HOME?.trim() || homedir(),
    })
    if (app === undefined) return undefined
    if (runtimeRootOverride !== undefined)
      return path.resolve(runtimeRootOverride) === app.runtimeRoot
        ? app
        : undefined
    return (yield* fileSystem
      .exists(app.runtimeRoot)
      .pipe(Effect.orElseSucceed(() => false)))
      ? app
      : undefined
  })
}

function lifecyclePaths(runtimeRootOverride?: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    const home = process.env.HOME?.trim() || homedir()
    const app = yield* installedAppFolders(runtimeRootOverride)
    const installRoot = path.resolve(
      process.env.OUTER_INSTALL_ROOT?.trim() || path.join(home, ".outer"),
    )
    const runtimeRoot = path.resolve(
      runtimeRootOverride ||
        process.env.OUTER_RUNTIME_ROOT?.trim() ||
        app?.runtimeRoot ||
        path.join(installRoot, "runtime"),
    )
    const stateDir = path.resolve(
      process.env.OUTER_CLI_STATE_DIR?.trim() ||
        app?.stateDir ||
        path.join(installRoot, "run"),
    )
    const logDir = path.resolve(
      process.env.OUTER_LOG_DIR?.trim() ||
        app?.logDir ||
        path.join(installRoot, "logs"),
    )
    return {
      home,
      runtimeRoot,
      marketplaceRoot: path.join(runtimeRoot, "marketplace"),
      servedWebRoot: path.join(runtimeRoot, "served-web-contract"),
      stateDir,
      logDir,
      stateFile: path.join(stateDir, "gateway.json"),
      tokenFile: path.join(stateDir, "gateway-tokens.json"),
      logFile: path.join(logDir, "gateway.log"),
      startFailureFile: path.join(stateDir, "gateway-start-failure.json"),
      passphraseFile: path.join(runtimeRoot, "secret-store-wrap.passphrase"),
    } satisfies LifecyclePaths
  })
}

function ensureLifecycleDirectories(paths: LifecyclePaths) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const policy = runtimeExecutableLifecycleResourcePolicy({
      compiled: isCompiledRuntimeExecutable(),
      embeddedWebShell: currentEmbeddedWebShell() !== null,
    })
    const directories = [
      paths.runtimeRoot,
      paths.stateDir,
      paths.logDir,
      paths.marketplaceRoot,
    ]
    if (policy.useLooseWebShell) directories.push(paths.servedWebRoot)
    for (const directory of directories) {
      yield* fileSystem.makeDirectory(directory, { recursive: true })
      yield* fileSystem.chmod(directory, 0o700)
    }
  })
}

function writePrivateJson(path: string, value: LifecycleState | TokenRecord) {
  const tempPath = `${path}.${randomUUID()}.tmp`
  return Effect.tryPromise({
    try: async () => {
      try {
        await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, {
          mode: 0o600,
          flag: "wx",
        })
        await rename(tempPath, path)
      } catch (error) {
        await unlink(tempPath).catch(() => undefined)
        throw error
      }
    },
    catch: (cause) =>
      lifecycleError(
        "public_filesystem_failed",
        `Could not write private lifecycle file ${path}.`,
        cause,
      ),
  })
}

function readJson(path: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    if (!(yield* fileSystem.exists(path))) return null
    return yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Json),
    )(yield* fileSystem.readFileString(path))
  }).pipe(Effect.catch(() => Effect.succeed(null)))
}

function readState(paths: LifecyclePaths) {
  return readJson(paths.stateFile).pipe(
    Effect.map((value) =>
      value === null
        ? null
        : Option.getOrNull(
            Schema.decodeUnknownOption(LifecycleStateSchema)(value),
          ),
    ),
  )
}

function writeState(paths: LifecyclePaths) {
  return writePrivateJson(paths.stateFile, {
    schemaVersion: RUNTIME_EXECUTABLE_LIFECYCLE_SCHEMA_VERSION,
    runtimeRoot: paths.runtimeRoot,
    logPath: paths.logFile,
  })
}

function removeState(paths: LifecyclePaths) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    yield* fileSystem.remove(paths.stateFile, { force: true })
  }).pipe(Effect.ignore)
}

function lastLaunchedPaths() {
  return Effect.gen(function* () {
    const paths = yield* lifecyclePaths()
    const state = yield* readState(paths)
    return {
      paths,
      owned: state ? yield* lifecyclePaths(state.runtimeRoot) : paths,
    }
  })
}

function gatewayLock(paths: LifecyclePaths) {
  return probeGatewayLock({ substrateRoot: paths.runtimeRoot }).pipe(
    Effect.mapError((cause) =>
      lifecycleError(
        "public_filesystem_failed",
        `Could not read the Gateway lock of ${paths.runtimeRoot}.`,
        cause,
      ),
    ),
  )
}

function randomToken(prefix: string) {
  return `${prefix}_${randomBytes(32).toString("base64url")}`
}

function readOrCreateTokens(paths: LifecyclePaths) {
  return Effect.gen(function* () {
    const decoded = Schema.decodeUnknownOption(
      Schema.Struct({
        internalToken: Schema.NonEmptyString,
        shutdownToken: Schema.NonEmptyString,
        bootstrapSecret: Schema.optional(Schema.NonEmptyString),
      }),
    )(yield* readJson(paths.tokenFile))
    const prior = Option.getOrUndefined(decoded)
    if (prior?.bootstrapSecret)
      return { ...prior, bootstrapSecret: prior.bootstrapSecret }
    const tokens: TokenRecord = {
      internalToken: prior?.internalToken ?? randomToken("outer_internal"),
      shutdownToken: prior?.shutdownToken ?? randomToken("outer_shutdown"),
      bootstrapSecret: randomToken("outer_bootstrap"),
    }
    yield* writePrivateJson(paths.tokenFile, tokens)
    return tokens
  })
}

function ensurePassphrase(paths: LifecyclePaths) {
  return Effect.gen(function* () {
    if (process.env.OUTER_SECRET_STORE_WRAP_PASSPHRASE?.trim()) {
      return undefined
    }
    if (process.env.OUTER_SECRET_STORE_WRAP_PASSPHRASE_FILE?.trim()) {
      return process.env.OUTER_SECRET_STORE_WRAP_PASSPHRASE_FILE.trim()
    }
    yield* Effect.tryPromise({
      try: async () => {
        try {
          await writeFile(
            paths.passphraseFile,
            `${randomToken("outer_wrap")}\n`,
            { mode: 0o600, flag: "wx" },
          )
        } catch (error) {
          if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "EEXIST"
          )
            return
          throw error
        }
      },
      catch: (cause) =>
        lifecycleError(
          "public_filesystem_failed",
          `Could not create secret store passphrase file ${paths.passphraseFile}.`,
          cause,
        ),
    })
    return paths.passphraseFile
  })
}

const GATEWAY_PROFILE_ENV = "OUTER_GATEWAY_PROFILE"
const GATEWAY_PROFILE_FLAGS = {
  cpu: ["--cpu-prof", "--cpu-prof-dir"],
  heap: ["--heap-prof", "--heap-prof-dir"],
} as const

function gatewayProfileOptions(paths: LifecyclePaths) {
  return Effect.gen(function* () {
    const asked = process.env[GATEWAY_PROFILE_ENV]?.trim()
    if (!asked) return undefined
    if (asked !== "cpu" && asked !== "heap")
      return yield* Effect.fail(
        lifecycleError(
          "public_arguments_invalid",
          `${GATEWAY_PROFILE_ENV} is cpu or heap, not ${asked}.`,
        ),
      )
    const path = yield* Path
    const fileSystem = yield* FileSystem
    const folder = path.join(paths.logDir, "profiles")
    yield* fileSystem
      .makeDirectory(folder, { recursive: true })
      .pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "public_process_failed",
            `The Gateway's profile folder ${folder} could not be made.`,
            cause,
          ),
        ),
      )
    const placed = /\s/u.test(folder)
      ? path.relative(paths.runtimeRoot, folder)
      : folder
    if (/\s/u.test(placed))
      return yield* Effect.fail(
        lifecycleError(
          "public_process_failed",
          `Bun cannot write a profile to ${folder}, since its path has a space; set OUTER_LOG_DIR to a folder without one.`,
        ),
      )
    const [profile, directory] = GATEWAY_PROFILE_FLAGS[asked]
    return `${profile} ${directory}=${placed}`
  })
}

function folderHolds(path: Path, folder: string, entry: string): boolean {
  const relative = path.relative(folder, entry)
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  )
}

function enclosingRepository(working: string, home: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    const fileSystem = yield* FileSystem
    let folder = working
    while (!folderHolds(path, folder, home)) {
      const marked = yield* fileSystem
        .exists(path.join(folder, ".git"))
        .pipe(Effect.orElseSucceed(() => false))
      if (marked) return Option.some(folder)
      const parent = path.dirname(folder)
      if (parent === folder) return Option.none<string>()
      folder = parent
    }
    return Option.none<string>()
  })
}

function gatewayCommandPath(inherited: string | undefined) {
  return Effect.gen(function* () {
    if (inherited === undefined) return undefined
    const path = yield* Path
    const working = path.resolve(process.cwd())
    const home = path.resolve(homedir())
    const project = yield* enclosingRepository(working, home)
    const excluded = [working, ...Option.toArray(project)].filter(
      (folder) => !folderHolds(path, folder, home),
    )
    return inherited
      .split(":")
      .filter(
        (entry) =>
          path.isAbsolute(entry) &&
          !excluded.some((folder) =>
            folderHolds(path, folder, path.resolve(entry)),
          ),
      )
      .join(":")
  })
}

function gatewayEnvironment(input: {
  readonly paths: LifecyclePaths
  readonly host: string
  readonly lifetimeKind: "foreground" | "service"
  readonly port: number
  readonly webApp: boolean
  readonly tokens: TokenRecord
  readonly passphraseFile?: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const compiled = isCompiledRuntimeExecutable()
    const embeddedWebShell = currentEmbeddedWebShell() !== null
    const policy = yield* parseEffect(() =>
      runtimeExecutableLifecycleResourcePolicy({
        compiled,
        embeddedWebShell,
        servedWebOverride: process.env.OUTER_SERVED_WEB_APP_ROOT,
      }),
    )
    const baseEnvironment = {
      PATH: yield* gatewayCommandPath(process.env.PATH),
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      LANG: process.env.LANG,
      LC_ALL: process.env.LC_ALL,
      USER: process.env.USER,
      LOGNAME: process.env.LOGNAME,
      SHELL: process.env.SHELL,
      TZ: process.env.TZ,
      XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    }
    const environment: NodeJS.ProcessEnv = {
      ...baseEnvironment,
      ...gatewayVolumeSettings(process.env),
      ...gatewayTraceSettings(process.env),
      OUTER_BOOT_ENV_CONTRACT: "self-host",
      OUTER_GATEWAY_HOST: input.host,
      OUTER_GATEWAY_HOST_LIFETIME: input.lifetimeKind,
      OUTER_GATEWAY_PORT: `${input.port}`,
      OUTER_GATEWAY_INTERNAL_TOKEN: input.tokens.internalToken,
      OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET: input.tokens.bootstrapSecret,
      OUTER_GATEWAY_SHUTDOWN_TOKEN: input.tokens.shutdownToken,
      OUTER_GATEWAY_SQLITE_PATH: path.join(
        input.paths.runtimeRoot,
        "gateway.sqlite",
      ),
      OUTER_LAUNCH_SOURCE: "runtime-executable",
      OUTER_LOG_DIR: path.dirname(input.paths.logFile),
      OUTER_LOG_STREAM_REF: input.paths.logFile,
      ...(process.env.LOG_LEVEL ? { LOG_LEVEL: process.env.LOG_LEVEL } : {}),
      [GATEWAY_START_FAILURE_FILE_ENV]: input.paths.startFailureFile,
      OUTER_PROCESS_NAME: "Outer Gateway",
      OUTER_RUNTIME_ROOT: input.paths.runtimeRoot,
      OUTER_SECRET_STORE_BACKEND: "wrapped-encrypted-file",
      OUTER_SHARED_DATA_DIR: path.join(input.paths.runtimeRoot, "data"),
      OUTER_SHARED_STORE_DIR: path.join(input.paths.runtimeRoot, "store"),
      OUTER_SHARED_WORKSPACES_DIR: path.join(
        input.paths.runtimeRoot,
        "workspaces",
      ),
    }
    environment.OUTER_MARKETPLACE_ROOT = input.paths.marketplaceRoot
    const marketplaceCatalog = process.env[MARKETPLACE_CATALOG_URL_ENV]?.trim()
    if (marketplaceCatalog)
      environment[MARKETPLACE_CATALOG_URL_ENV] = marketplaceCatalog
    if (!input.webApp) environment.OUTER_SERVE_WEB_APP = "false"
    else if (policy.useLooseWebShell)
      environment.OUTER_SERVED_WEB_APP_ROOT = input.paths.servedWebRoot
    if (input.passphraseFile)
      environment.OUTER_SECRET_STORE_WRAP_PASSPHRASE_FILE = input.passphraseFile
    const profile = yield* gatewayProfileOptions(input.paths)
    if (profile !== undefined) environment.BUN_OPTIONS = profile
    return environment
  })
}

type ReadyProbe = "ready" | "answering" | "absent" | "silent"

function probeReady(baseUrl: string): Effect.Effect<ReadyProbe> {
  return Effect.tryPromise({
    try: async () => {
      const response = await fetch(`${baseUrl}/gateway/ready`, {
        signal: AbortSignal.timeout(READY_PROBE_TIMEOUT_MS),
      })
      await response.arrayBuffer()
      return response.ok ? ("ready" as const) : ("answering" as const)
    },
    catch: (cause) =>
      Predicate.hasProperty(cause, "name") && cause.name === "TimeoutError"
        ? ("silent" as const)
        : ("absent" as const),
  }).pipe(Effect.catch((probe) => Effect.succeed(probe)))
}

function readPublishedPointer(paths: LifecyclePaths) {
  return readGatewayPointer({ substrateRoot: paths.runtimeRoot }).pipe(
    Effect.mapError((cause) =>
      lifecycleError(
        "public_start_failed",
        "The published Gateway registration is unreadable.",
        cause,
      ),
    ),
  )
}

function pointerMatchesCurrentExecutable(pointer: GatewayPointerDocument) {
  const current = currentRuntimeExecutableIdentity()
  return (
    pointer.identity.releaseVersion === current.releaseVersion &&
    pointer.identity.sourceRevision === current.sourceRevision &&
    pointer.identity.gatewayContractVersion ===
      current.gatewayContractVersion &&
    pointer.identity.executableSha256 === current.sha256
  )
}

function admitRunningPointer(pointer: GatewayPointerDocument) {
  if (!pointerMatchesCurrentExecutable(pointer)) {
    return Effect.fail(
      lifecycleError(
        "public_start_failed",
        "The running Gateway belongs to an incompatible release or executable digest.",
      ),
    )
  }
  if (pointer.lifetime.relationship !== "owned") {
    return Effect.fail(
      lifecycleError(
        "public_start_failed",
        "The running Gateway is foreign-managed and cannot be adopted by this lifecycle.",
      ),
    )
  }
  return Effect.succeed(pointer)
}

function notResponding(message: string) {
  return lifecycleError(
    "public_not_responding",
    `Outer isn't responding: ${message}`,
  )
}

type RunningGateway =
  | { readonly kind: "running"; readonly pointer: GatewayPointerDocument }
  | { readonly kind: "free" }

function waitForRunningGateway(input: {
  readonly paths: LifecyclePaths
  readonly deadline: number
}) {
  return Effect.gen(function* () {
    let silentSince: number | undefined
    while (true) {
      const now = yield* Clock.currentTimeMillis
      const pointer = yield* readPublishedPointer(input.paths)
      if (pointer && pointer.readiness !== "terminated") {
        const probe = yield* probeReady(pointer.url)
        if (probe === "ready") {
          return {
            kind: "running",
            pointer: yield* admitRunningPointer(pointer),
          } satisfies RunningGateway
        }
        silentSince = probe === "silent" ? (silentSince ?? now) : undefined
        if (
          silentSince !== undefined &&
          now - silentSince >= NOT_RESPONDING_AFTER_MS
        ) {
          return yield* Effect.fail(
            notResponding(
              `the Gateway at ${pointer.url} (process ${pointer.pid}) holds ${input.paths.runtimeRoot} but has not answered for ${Math.round((now - silentSince) / 1_000)} s.`,
            ),
          )
        }
      }
      if ((yield* gatewayLock(input.paths)) === "free") {
        return { kind: "free" } satisfies RunningGateway
      }
      if (now >= input.deadline) {
        return yield* Effect.fail(
          notResponding(
            `a Gateway holds ${input.paths.runtimeRoot} but did not become ready before the start deadline. Its log is at ${input.paths.logFile}.`,
          ),
        )
      }
      yield* Effect.sleep("100 millis")
    }
  })
}

type SpawnedGateway = {
  readonly pid: number
  readonly exitCode: () => number | null | undefined
}

function spawnBackground(input: {
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly logPath: string
}) {
  return Effect.try({
    try: (): SpawnedGateway => {
      const descriptor = openSync(input.logPath, "a", 0o600)
      try {
        const child = spawn(currentRuntimeExecutablePath(), ["run-gateway"], {
          cwd: input.cwd,
          detached: true,
          env: Effect.runSync(
            makeHostProcessEnvironment({
              purpose: "gateway_host",
              launchDeclaration: input.env,
            }),
          ),
          stdio: ["ignore", descriptor, descriptor],
        })
        let exited: number | null | undefined
        child.once("exit", (code) => {
          exited = code
        })
        child.unref()
        if (!child.pid) throw new Error("The gateway did not expose a PID.")
        return { pid: child.pid, exitCode: () => exited }
      } finally {
        closeSync(descriptor)
      }
    },
    catch: (cause) =>
      lifecycleError(
        "public_process_failed",
        "Could not spawn the compiled gateway.",
        cause,
      ),
  })
}

type StartedGateway =
  | { readonly kind: "started"; readonly pointer: GatewayPointerDocument }
  | { readonly kind: "exited"; readonly code: number | null }

function waitForChildGateway(input: {
  readonly paths: LifecyclePaths
  readonly child: SpawnedGateway
  readonly deadline: number
}) {
  return Effect.gen(function* () {
    while ((yield* Clock.currentTimeMillis) < input.deadline) {
      const code = input.child.exitCode()
      if (code !== undefined) {
        return { kind: "exited", code } satisfies StartedGateway
      }
      const pointer = yield* readPublishedPointer(input.paths)
      if (
        pointer?.pid === input.child.pid &&
        pointer.readiness === "ready" &&
        (yield* probeReady(pointer.url)) === "ready"
      ) {
        return {
          kind: "started",
          pointer: yield* admitRunningPointer(pointer),
        } satisfies StartedGateway
      }
      yield* Effect.sleep("50 millis")
    }
    return yield* Effect.fail(
      lifecycleError(
        "public_start_failed",
        `The Gateway (process ${input.child.pid}) did not become ready before the start deadline. It keeps starting, and a later start waits for it. Its log is at ${input.paths.logFile}.`,
      ),
    )
  })
}

type PublicLifecycleOutput = {
  readonly status:
    | "started"
    | "already_running"
    | "ready"
    | "starting"
    | "not_responding"
    | "stopped"
    | "installed"
    | "failed"
  readonly code?: RuntimeExecutablePublicLifecycleError["code"]
  readonly message?: string
  readonly gatewayCode?: string
  readonly gatewayMessage?: string
  readonly url?: string
  readonly identity?: GatewayPointerDocument["identity"]
  readonly instanceId?: string
  readonly epoch?: number
  readonly pid?: number
  readonly lifetime?: GatewayPointerDocument["lifetime"]
  readonly runtimeRoot?: string
  readonly logPath?: string
  readonly manager?: InstallOptions["manager"]
  readonly serviceFile?: string
  readonly diskFull?: true
}

function printJson(value: PublicLifecycleOutput) {
  return Effect.sync(() => {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
  })
}

function activateGateway<E>(
  options: StartOptions,
  runServe: Effect.Effect<void, E>,
) {
  return Effect.gen(function* () {
    const paths = yield* lifecyclePaths(options.runtimeRoot)
    yield* ensureLifecycleDirectories(paths)
    const deadline = (yield* Clock.currentTimeMillis) + options.timeoutMs
    let spawned = 0
    while (true) {
      if ((yield* gatewayLock(paths)) === "held") {
        const running = yield* waitForRunningGateway({ paths, deadline })
        if (running.kind === "running") {
          return {
            status: "already_running" as const,
            pointer: running.pointer,
            paths,
          }
        }
        continue
      }
      if (spawned > 0) {
        return yield* Effect.fail(
          Option.match(yield* readGatewayStartFailure(paths.startFailureFile), {
            onNone: () =>
              lifecycleError(
                "public_start_failed",
                `The gateway exited before it became ready. Its log is at ${paths.logFile}.`,
              ),
            onSome: (failure) =>
              lifecycleError(
                gatewayRefusedItsData(failure)
                  ? "public_gateway_data_refused"
                  : "public_start_failed",
                `The Gateway stopped before it became ready. ${failure.message} Its log is at ${paths.logFile}.`,
                { gatewayCode: failure.code, gatewayMessage: failure.message },
              ),
          }),
        )
      }
      yield* stopLegacyGateway({
        runtimeRoot: paths.runtimeRoot,
        stateFile: paths.stateFile,
        tokenFile: paths.tokenFile,
      }).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "public_earlier_gateway_running",
            cause.message,
            cause,
          ),
        ),
      )
      const tokens = yield* readOrCreateTokens(paths)
      const passphraseFile = yield* ensurePassphrase(paths)
      const env = yield* gatewayEnvironment({
        paths,
        host: options.host,
        lifetimeKind:
          process.env.OUTER_GATEWAY_HOST_LIFETIME?.trim() === "service" ||
          !options.foreground
            ? "service"
            : "foreground",
        port: options.port,
        webApp: options.webApp,
        tokens,
        ...(passphraseFile ? { passphraseFile } : {}),
      })
      yield* writeState(paths)
      if (options.foreground) {
        const previous = new Map<string, string | undefined>()
        for (const [name, value] of Object.entries(env)) {
          previous.set(name, process.env[name])
          if (value !== undefined) process.env[name] = value
        }
        yield* runServe.pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              yield* removeState(paths)
              for (const [name, value] of previous) {
                if (value === undefined) delete process.env[name]
                else process.env[name] = value
              }
            }),
          ),
        )
        return undefined
      }
      yield* clearGatewayStartFailure(paths.startFailureFile)
      const child = yield* spawnBackground({
        cwd: paths.runtimeRoot,
        env,
        logPath: paths.logFile,
      })
      spawned += 1
      const started = yield* waitForChildGateway({ paths, child, deadline })
      if (started.kind === "started") {
        return { status: "started" as const, pointer: started.pointer, paths }
      }
    }
  })
}

const GatewayStartFailureDetailsSchema = Schema.Struct({
  gatewayCode: Schema.String,
  gatewayMessage: Schema.String,
})

function activateGatewayReportingFailure<E>(
  options: StartOptions,
  runServe: Effect.Effect<void, E>,
) {
  return activateGateway(options, runServe).pipe(
    Effect.tapError((error) =>
      error instanceof RuntimeExecutablePublicLifecycleError
        ? printJson({
            status: "failed",
            code: error.code,
            message: error.message,
            ...Option.getOrElse(
              Schema.decodeUnknownOption(GatewayStartFailureDetailsSchema)(
                error.details,
              ),
              () => ({}),
            ),
          })
        : Effect.void,
    ),
  )
}

function startGateway<E>(
  argv: ReadonlyArray<string>,
  runServe: Effect.Effect<void, E>,
  defaults: { readonly foreground: boolean } = { foreground: false },
) {
  return Effect.gen(function* () {
    const options = yield* parseEffect(() =>
      parseRuntimeExecutableStartOptions(argv, defaults),
    )
    const result = yield* activateGatewayReportingFailure(options, runServe)
    if (!result) return
    yield* printJson({
      status: result.status,
      url: result.pointer.url,
      identity: result.pointer.identity,
      instanceId: result.pointer.instanceId,
      epoch: result.pointer.epoch,
      pid: result.pointer.pid,
      lifetime: result.pointer.lifetime,
      ...(result.status === "started"
        ? {
            runtimeRoot: result.paths.runtimeRoot,
            logPath: result.paths.logFile,
          }
        : {}),
    })
    const setupCode = yield* readFirstAccountSetupCode(
      result.status === "started"
        ? result.paths.runtimeRoot
        : options.runtimeRoot,
    )
    if (setupCode !== null)
      yield* Effect.sync(() =>
        process.stderr.write(
          `No account yet. Open ${result.pointer.url} and enter setup code ${setupCode} to create the first account.\n`,
        ),
      )
  })
}

function serveGateway<E>(
  argv: ReadonlyArray<string>,
  runServe: Effect.Effect<void, E>,
) {
  return startGateway(argv, runServe, { foreground: true })
}

function awaitsFirstAccount(url: string) {
  return Effect.tryPromise({
    try: async () => {
      const response = await fetch(`${url}/gateway/v1/auth/setup`, {
        signal: AbortSignal.timeout(2_000),
      })
      const body: unknown = await response.json()
      return !(
        response.ok &&
        Predicate.hasProperty(body, "data") &&
        Predicate.hasProperty(body.data, "setupRequired") &&
        body.data.setupRequired === false
      )
    },
    catch: () => true,
  }).pipe(Effect.orElseSucceed(() => true))
}

function servesWebApp(url: string) {
  return Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) })
      await response.arrayBuffer()
      return (
        response.ok &&
        (response.headers.get("content-type") ?? "").includes("text/html")
      )
    },
    catch: () => false,
  }).pipe(Effect.orElseSucceed(() => false))
}

function canOpenBrowser() {
  return (
    process.platform === "darwin" &&
    !process.env.SSH_CONNECTION?.trim() &&
    !process.env.SSH_TTY?.trim()
  )
}

function openInBrowser(url: string) {
  return Effect.gen(function* () {
    const env = yield* makeHostProcessEnvironment({
      purpose: "platform_observation",
      managedPlatform: process.env,
    })
    return yield* Effect.try({
      try: () => {
        const child = spawn("open", [url], {
          env,
          detached: true,
          stdio: "ignore",
        })
        child.unref()
        return true
      },
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false))
  })
}

export function openOuter<E>(
  argv: ReadonlyArray<string>,
  runServe: Effect.Effect<void, E>,
) {
  return Effect.gen(function* () {
    const noOpen = argv.includes("--no-open")
    const options = yield* parseEffect(() =>
      parseRuntimeExecutableStartOptions(
        argv.filter((argument) => argument !== "--no-open"),
      ),
    )
    if (options.foreground)
      yield* Effect.fail(
        lifecycleError(
          "public_arguments_invalid",
          "Use outer serve to run Outer in this terminal.",
        ),
      )
    const result = yield* activateGatewayReportingFailure(options, runServe)
    if (!result) return
    const url = result.pointer.url
    const paths = yield* lifecyclePaths(options.runtimeRoot)
    const setupCode = (yield* awaitsFirstAccount(url))
      ? yield* readFirstAccountSetupCode(
          result.status === "started"
            ? result.paths.runtimeRoot
            : paths.runtimeRoot,
        )
      : null
    yield* Effect.sync(() =>
      process.stdout.write(
        `Outer is ${result.status === "started" ? "running" : "already running"} at ${url}\n`,
      ),
    )
    if (setupCode !== null)
      yield* Effect.sync(() =>
        process.stdout.write(
          `No account yet: enter setup code ${setupCode} in the page to create the first one.\n`,
        ),
      )
    if (!(yield* servesWebApp(url))) {
      yield* Effect.sync(() =>
        process.stdout.write(
          "This Gateway is not serving the web app. Turn on Serve web app under Settings, Network, or open the Outer app.\n",
        ),
      )
      return
    }
    if (noOpen || !canOpenBrowser()) return
    if (yield* openInBrowser(url))
      yield* Effect.sync(() =>
        process.stdout.write("Opened it in your browser.\n"),
      )
  })
}

function statusGateway(argv: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const options = yield* parseEffect(() => parseStatusOptions(argv))
    const { paths, owned } = yield* lastLaunchedPaths()
    const held = (yield* gatewayLock(owned)) === "held"
    const pointer = held ? yield* readPublishedPointer(owned) : undefined
    const current =
      pointer && pointer.readiness !== "terminated" ? pointer : undefined
    const probe = current ? yield* probeReady(current.url) : undefined
    const diskFull = yield* volumeIsNearlyFull(owned.runtimeRoot)
    const state: PublicLifecycleOutput = !held
      ? { status: "stopped" }
      : current
        ? {
            status:
              probe === "ready"
                ? "ready"
                : probe === "silent"
                  ? "not_responding"
                  : "starting",
            url: current.url,
            identity: current.identity,
            instanceId: current.instanceId,
            epoch: current.epoch,
            pid: current.pid,
            lifetime: current.lifetime,
            runtimeRoot: owned.runtimeRoot,
            logPath: paths.logFile,
          }
        : {
            status: "starting",
            runtimeRoot: owned.runtimeRoot,
            logPath: paths.logFile,
          }
    const payload: PublicLifecycleOutput = diskFull
      ? { ...state, diskFull: true }
      : state
    if (options.json) return yield* printJson(payload)
    return yield* Effect.sync(() => {
      process.stdout.write(
        payload.status === "stopped"
          ? "Outer Gateway stopped\n"
          : `Outer Gateway ${payload.status}\nURL: ${payload.url ?? "not yet published"}\nRuntime root: ${payload.runtimeRoot}\nLog: ${payload.logPath}\n`,
      )
      if (diskFull) process.stdout.write(`${DISK_FULL_STATUS}\n`)
    })
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(`${error.message}\n`)
        process.exitCode = 1
      }),
    ),
  )
}

function readShutdownToken(paths: LifecyclePaths) {
  return readJson(paths.tokenFile).pipe(
    Effect.map((value) =>
      Option.getOrUndefined(
        Schema.decodeUnknownOption(
          Schema.Struct({ shutdownToken: Schema.NonEmptyString }),
        )(value),
      ),
    ),
    Effect.map((tokens) => tokens?.shutdownToken ?? ""),
  )
}

type ShutdownAnswer = "accepted" | "answering" | "absent" | "silent"

function requestShutdown(input: {
  readonly url: string
  readonly shutdownToken: string
  readonly restart: boolean
}): Effect.Effect<ShutdownAnswer> {
  return Effect.tryPromise({
    try: async () => {
      const response = await fetch(`${input.url}/__outer/server/shutdown`, {
        method: "POST",
        headers: {
          connection: "close",
          "x-outer-shutdown-token": input.shutdownToken,
          ...(input.restart ? { "x-outer-shutdown-intent": "restart" } : {}),
        },
        signal: AbortSignal.timeout(2_000),
      })
      await response.arrayBuffer()
      return response.ok ? ("accepted" as const) : ("answering" as const)
    },
    catch: (cause) =>
      Predicate.hasProperty(cause, "name") && cause.name === "TimeoutError"
        ? ("silent" as const)
        : ("absent" as const),
  }).pipe(Effect.catch((answer) => Effect.succeed(answer)))
}

function waitForRelease(paths: LifecyclePaths, timeoutMs: number) {
  return Effect.gen(function* () {
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
    while ((yield* Clock.currentTimeMillis) < deadline) {
      if ((yield* gatewayLock(paths)) === "free") return true
      yield* Effect.sleep("150 millis")
    }
    return (yield* gatewayLock(paths)) === "free"
  })
}

function stopGateway(argv: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const restart = argv.includes(STOP_FOR_RESTART)
    const timeoutMs = yield* parseEffect(() =>
      parseRuntimeExecutableStopTimeout(
        argv.filter((argument) => argument !== STOP_FOR_RESTART),
      ),
    )
    const { paths, owned } = yield* lastLaunchedPaths()
    if ((yield* gatewayLock(owned)) === "free") {
      yield* removeState(paths)
      return yield* Effect.sync(() => {
        process.stdout.write("Outer Gateway is not running.\n")
      })
    }
    const pointer = yield* readPublishedPointer(owned)
    if (!pointer || pointer.readiness === "terminated") {
      return yield* Effect.fail(
        lifecycleError(
          "public_stop_failed",
          "The running Gateway has not published its registration yet; refusing PID-based fallback.",
        ),
      )
    }
    const shutdownToken =
      (yield* readShutdownToken(owned)) ?? (yield* readShutdownToken(paths))
    const answer = yield* requestShutdown({
      url: pointer.url,
      shutdownToken,
      restart,
    })
    if (answer === "absent") {
      return yield* Effect.fail(
        lifecycleError(
          "public_stop_failed",
          `The running Gateway has not opened ${pointer.url} yet; refusing PID-based fallback.`,
        ),
      )
    }
    const requested = answer === "accepted"
    if (!(yield* waitForRelease(owned, requested ? timeoutMs : 1_000))) {
      yield* Effect.try({
        try: () => process.kill(pointer.pid, "SIGTERM"),
        catch: (cause) =>
          lifecycleError(
            "public_stop_failed",
            `Could not signal gateway PID ${pointer.pid}.`,
            cause,
          ),
      })
      if (!(yield* waitForRelease(owned, requested ? 10_000 : timeoutMs))) {
        return yield* Effect.fail(
          lifecycleError(
            "public_stop_failed",
            `Gateway PID ${pointer.pid} did not stop after SIGTERM.`,
          ),
        )
      }
    }
    yield* removeState(paths)
    return yield* Effect.sync(() => {
      process.stdout.write(
        `Outer Gateway stopped${requested ? "." : " with SIGTERM."}\n`,
      )
    })
  })
}

function logsGateway(argv: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const options = yield* parseEffect(() => parseLogsOptions(argv))
    const fileSystem = yield* FileSystem
    const paths = yield* lifecyclePaths()
    const state = yield* readState(paths)
    const logPath = state?.logPath ?? paths.logFile
    if (options.pathOnly) {
      return yield* Effect.sync(() => {
        process.stdout.write(`${logPath}\n`)
      })
    }
    if (!(yield* fileSystem.exists(logPath))) {
      return yield* Effect.sync(() => {
        process.stdout.write(`No gateway log at ${logPath}\n`)
      })
    }
    const source = yield* fileSystem.readFileString(logPath)
    const output = source.split(/\r?\n/).slice(-options.tail).join("\n")
    return yield* Effect.sync(() => {
      if (output) process.stdout.write(`${output}\n`)
    })
  })
}

function xmlEscape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

function rejectServiceControlChars(name: string, value: string) {
  if (/[\r\n\0]/u.test(value))
    throw new Error(`${name} must not contain control characters.`)
}

function systemdQuote(value: string) {
  rejectServiceControlChars("systemd argument", value)
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
  if (/^[A-Za-z0-9_/:=.,@+-]+$/u.test(value)) return escaped
  return `"${escaped}"`
}

export function renderRuntimeExecutableService(input: {
  readonly executablePath: string
  readonly manager: InstallOptions["manager"]
  readonly host: string
  readonly port: number
  readonly runtimeRoot: string
  readonly stateDir: string
  readonly logDir: string
  readonly serviceLabel: string
}) {
  const args = [
    input.executablePath,
    "serve",
    "--host",
    input.host,
    "--port",
    `${input.port}`,
    "--runtime-root",
    input.runtimeRoot,
  ]
  if (input.manager === "launchd") {
    const values = args
      .map((value) => `    <string>${xmlEscape(value)}</string>`)
      .join("\n")
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(input.serviceLabel)}</string>
  <key>ProgramArguments</key>
  <array>
${values}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>OUTER_CLI_STATE_DIR</key>
    <string>${xmlEscape(input.stateDir)}</string>
    <key>OUTER_GATEWAY_HOST_LIFETIME</key>
    <string>service</string>
    <key>OUTER_LOG_DIR</key>
    <string>${xmlEscape(input.logDir)}</string>
    <key>OUTER_RUNTIME_ROOT</key>
    <string>${xmlEscape(input.runtimeRoot)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>PathState</key>
    <dict>
      <key>${xmlEscape(input.runtimeRoot)}</key>
      <true/>
    </dict>
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(`${input.logDir}/gateway.log`)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(`${input.logDir}/gateway.log`)}</string>
</dict>
</plist>
`
  }
  const escapeEnvironment = (value: string) => {
    rejectServiceControlChars("systemd environment value", value)
    return value
      .replaceAll("\\", "\\\\")
      .replaceAll('"', '\\"')
      .replaceAll("%", "%%")
  }
  return `[Unit]
Description=Outer Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment="OUTER_CLI_STATE_DIR=${escapeEnvironment(input.stateDir)}"
Environment="OUTER_GATEWAY_HOST_LIFETIME=service"
Environment="OUTER_LOG_DIR=${escapeEnvironment(input.logDir)}"
Environment="OUTER_RUNTIME_ROOT=${escapeEnvironment(input.runtimeRoot)}"
ExecStart=${args.map(systemdQuote).join(" ")}
Restart=on-failure
RestartSec=5
RestartPreventExitStatus=${RUNTIME_ROOT_REMOVED_EXIT_STATUS}

[Install]
WantedBy=default.target
`
}

function runServiceCommand(argv: ReadonlyArray<string>) {
  return Effect.tryPromise({
    try: async () => {
      const child = spawnBunProcess({
        cmd: [...argv],
        env: Effect.runSync(
          makeHostProcessEnvironment({
            purpose: "gateway_host",
            launchDeclaration: {
              PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            },
          }),
        ),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      })
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      if (exitCode !== 0) {
        throw new Error(
          `${argv.join(" ")} exited ${exitCode}: ${stderr || stdout}`,
        )
      }
    },
    catch: (cause) =>
      lifecycleError(
        "public_service_failed",
        `Service command ${argv.join(" ")} failed.`,
        cause,
      ),
  })
}

function installGateway(argv: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const options = yield* parseEffect(() =>
      parseRuntimeExecutableInstallOptions(argv),
    )
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const paths = yield* lifecyclePaths(options.runtimeRoot)
    yield* ensureLifecycleDirectories(paths)
    const source = renderRuntimeExecutableService({
      executablePath: currentRuntimeExecutablePath(),
      manager: options.manager,
      host: options.host,
      port: options.port,
      runtimeRoot: paths.runtimeRoot,
      stateDir: paths.stateDir,
      logDir: paths.logDir,
      serviceLabel: options.serviceLabel,
    })
    if (options.dryRun) {
      return yield* Effect.sync(() => {
        process.stdout.write(source)
      })
    }
    const serviceFile =
      options.manager === "launchd"
        ? path.join(
            paths.home,
            "Library",
            "LaunchAgents",
            `${options.serviceLabel}.plist`,
          )
        : path.join(
            paths.home,
            ".config",
            "systemd",
            "user",
            options.systemdUnit,
          )
    yield* fileSystem.makeDirectory(path.dirname(serviceFile), {
      recursive: true,
    })
    yield* fileSystem.writeFileString(serviceFile, source)
    yield* fileSystem.chmod(serviceFile, 0o644)
    if (options.manager === "launchd") {
      const domain = `gui/${process.getuid?.() ?? userInfo().uid}`
      yield* runServiceCommand([
        "launchctl",
        "bootout",
        domain,
        serviceFile,
      ]).pipe(Effect.ignore)
      yield* runServiceCommand(["launchctl", "bootstrap", domain, serviceFile])
      yield* runServiceCommand([
        "launchctl",
        "enable",
        `${domain}/${options.serviceLabel}`,
      ]).pipe(Effect.ignore)
    } else {
      yield* runServiceCommand(["systemctl", "--user", "daemon-reload"])
      yield* runServiceCommand([
        "systemctl",
        "--user",
        "enable",
        "--now",
        options.systemdUnit,
      ])
    }
    return yield* printJson({
      status: "installed",
      manager: options.manager,
      serviceFile,
      runtimeRoot: paths.runtimeRoot,
    })
  })
}

export function runRuntimeExecutablePublicLifecycle(input: {
  readonly mode: Extract<
    RuntimeExecutablePublicMode,
    | "install"
    | "start"
    | "serve"
    | "status"
    | "stop"
    | "kill"
    | "logs"
    | "api"
    | "run-gateway"
    | "version"
  >
  readonly args: ReadonlyArray<string>
  readonly runServe: Effect.Effect<void, unknown>
}) {
  switch (input.mode) {
    case "install":
      return installGateway(input.args)
    case "serve":
      return serveGateway(input.args, input.runServe)
    case "start":
      return startGateway(input.args, input.runServe)
    case "status":
      return statusGateway(input.args)
    case "kill":
    case "stop":
      return stopGateway(input.args)
    case "logs":
      return logsGateway(input.args)
    case "api":
    case "run-gateway":
    case "version":
      return Effect.fail(
        lifecycleError(
          "public_arguments_invalid",
          `${input.mode} is dispatched directly by the executable.`,
        ),
      )
  }
  return input.mode satisfies never
}
