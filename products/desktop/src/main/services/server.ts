import { desktopTraceEnvironment } from "@main/services/developer-settings"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import type { GatewayHostExpectedIdentity } from "@outer/gate/host"
import { gatewayHostError } from "@outer/gate/host"
import { loadGatewayPointer } from "@outer/gate/substrate"
import {
  OuterContractUpdateRequired,
  createOuterGatewayFetch,
} from "@outer/sdk/gate/client"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Effect, Option, Predicate, Schema } from "effect"
import { app, safeStorage } from "electron"
import { stopDesktopGatewayForUpdate } from "@main/services/desktop-gateway-host"
import {
  DesktopGatewayDataRefused,
  gatewayDataRefusalFromOutput,
} from "@main/services/gateway-data-refusal"
import { desktopManagedWebAppReason } from "@main/services/machine-policy"
import { NetworkOptionProxySchema } from "@main/services/network-option-routes"
import { makeDesktopNetworkOptions } from "@main/services/network-options"
import { signInCookieToken } from "@main/services/sign-in-token"
import { outerFetch } from "@main/services/session-fetch"
import type { DesktopNetworkStatus } from "@/shared/ipc/desktop-settings-ipc"
import { releaseServerMarketplaceCatalog } from "@/shared/local-update-feed"
import { isLocalDesktopVersion } from "@/shared/update-config"
import type {
  ActiveProfileAuthStateInput,
  CreateRemoteServerProfileInput,
  CustomServerUrl,
  DesktopStartupProgress,
  ServerProfile,
  ServerState,
  ServerStatus,
  UpdateRemoteServerProfileInput,
} from "@/shared/ipc/server-ipc"
import {
  decodeDesktopGatewayHostTargetManifest,
  makeDesktopGatewayHost,
} from "./desktop-gateway-host"
import { DesktopSettings } from "./desktop-settings"
import { Log } from "./log"
import {
  type CurrentUserRuntimeProbeResult,
  createServerCore,
  isBrowserRestrictedPort,
  type LostLocalGatewayOutcome,
} from "./server-core"
import { writeFileEnsuringParentDir } from "./server-files"
import type {
  RemoteOuter,
  SaveRemoteOuterInput,
  UpdateRemoteOuterInput,
} from "@main/services/server-core"
import {
  resolveDesktopBackendRoots,
  resolveDesktopStateRoot,
} from "./server-paths"
import { createDesktopStartupProgress } from "./startup-progress"

export interface DesktopServerDependencies {
  readonly app?: Pick<typeof app, "getPath" | "getVersion" | "isPackaged">
  readonly safeStorage?: Pick<
    typeof safeStorage,
    "decryptStringAsync" | "encryptStringAsync" | "isAsyncEncryptionAvailable"
  >
  readonly spawn?: typeof spawn
  readonly loadGatewayPointer?: typeof loadGatewayPointer
  readonly log?: Pick<
    ReturnType<typeof Log.create>,
    "debug" | "error" | "info" | "warn"
  >
  readonly createServerCore?: typeof createServerCore
  readonly writeFileEnsuringParentDir?: typeof writeFileEnsuringParentDir
  readonly resolveDesktopBackendRoots?: typeof resolveDesktopBackendRoots
  readonly resolveDesktopStateRoot?: typeof resolveDesktopStateRoot
}

declare global {
  var __OUTER_DESKTOP_SERVER_DEPENDENCIES__:
    | DesktopServerDependencies
    | undefined
}

const dependencies = globalThis.__OUTER_DESKTOP_SERVER_DEPENDENCIES__ ?? {}
const desktopApp = dependencies.app ?? app
const desktopSafeStorage = dependencies.safeStorage ?? safeStorage
const spawnGateway = dependencies.spawn ?? spawn
const loadDesktopGatewayPointer =
  dependencies.loadGatewayPointer ?? loadGatewayPointer
const makeServerCore = dependencies.createServerCore ?? createServerCore
const writeServerFile =
  dependencies.writeFileEnsuringParentDir ?? writeFileEnsuringParentDir
const resolveBackendRoots =
  dependencies.resolveDesktopBackendRoots ?? resolveDesktopBackendRoots
const resolveStateRoot =
  dependencies.resolveDesktopStateRoot ?? resolveDesktopStateRoot
const log = dependencies.log ?? Log.create({ service: "server" })

const STATE_ROOT = resolveStateRoot({
  userDataPath: desktopApp.getPath("userData"),
})
const SETTINGS_FILE = path.join(STATE_ROOT, "settings.json")
const GATEWAY_TARGET_VERIFIED_FILE = path.join(
  STATE_ROOT,
  "gateway-target-verified",
)
const BACKEND_ROOTS = resolveBackendRoots({
  channel: desktopApp.isPackaged ? "production" : "development",
  homePath: desktopApp.getPath("home"),
})
const RUNTIME_ROOT = BACKEND_ROOTS.runtimeRoot
const COMPUTER_LOCAL_BRIDGE_SOCKET =
  process.env.OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET?.trim() ||
  path.join(RUNTIME_ROOT, "computer-local-bridge.sock")
process.env.OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET = COMPUTER_LOCAL_BRIDGE_SOCKET
const STARTUP_PROGRESS_RUN_ID =
  process.env.OUTER_DESKTOP_STARTUP_RUN_ID?.trim() || `desktop-${process.pid}`
const startupProgress = createDesktopStartupProgress({
  runId: STARTUP_PROGRESS_RUN_ID,
  socketPath:
    process.env.OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET?.trim() || undefined,
})

const READINESS_TIMEOUT_MS = 1_500
const DEVELOPMENT_GATEWAY_WAIT_INACTIVITY_TIMEOUT_MS = 120_000
const DEVELOPMENT_GATEWAY_WAIT_ABSOLUTE_TIMEOUT_MS = 600_000
const DEVELOPMENT_GATEWAY_WAIT_RETRY_MS = 100
const LOCAL_BOOTSTRAP_SECRET_ENV = "OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET"
const LOCAL_BOOTSTRAP_SECRET_HEADER = "x-outer-local-bootstrap-secret"
const GatewayLifecycleTokensSchema = Schema.Struct({
  bootstrapSecret: Schema.optional(Schema.NonEmptyString),
})
const LOCAL_PROFILE_ID = "local"
const RemoteTokenRefreshPayloadSchema = Schema.Struct({
  data: Schema.optional(
    Schema.Struct({
      token: Schema.optional(Schema.String),
      tokenInfo: Schema.optional(
        Schema.Struct({
          userId: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    }),
  ),
  token: Schema.optional(Schema.String),
  authUserId: Schema.optional(Schema.NullOr(Schema.String)),
})
const LocalTokenRefreshPayloadSchema = Schema.Struct({
  token: Schema.optional(Schema.String),
  authUserId: Schema.optional(Schema.NullOr(Schema.String)),
})
const gatewayFetch = createOuterGatewayFetch({})
const activeOuterFetch = createOuterGatewayFetch({ fetch: outerFetch })

async function probeReady(url: string) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), READINESS_TIMEOUT_MS)

  try {
    const response = await gatewayFetch(`${url}/gateway/ready`, {
      signal: controller.signal,
    })
    return response.ok
  } catch (error) {
    return error instanceof OuterContractUpdateRequired
  } finally {
    clearTimeout(timeout)
  }
}

async function waitForDevelopmentGatewayPointer() {
  const startedAt = Date.now()
  let lastProgressAt = startedAt
  let lastProgressEventId: string | undefined
  while (
    Date.now() - startedAt <
    DEVELOPMENT_GATEWAY_WAIT_ABSOLUTE_TIMEOUT_MS
  ) {
    const progress = startupProgress.getSnapshot()
    if (progress.phase === "error") {
      throw new Error(progress.detail || "Workspace Gateway startup failed.")
    }
    if (progress.eventId && progress.eventId !== lastProgressEventId) {
      lastProgressEventId = progress.eventId
      lastProgressAt = Date.now()
    }
    if (
      Date.now() - lastProgressAt >=
      DEVELOPMENT_GATEWAY_WAIT_INACTIVITY_TIMEOUT_MS
    ) {
      throw new Error(
        `Workspace Gateway startup made no progress for ${DEVELOPMENT_GATEWAY_WAIT_INACTIVITY_TIMEOUT_MS}ms.`,
      )
    }

    try {
      const pointer = await loadDesktopGatewayPointer(RUNTIME_ROOT)
      if (pointer && (await probeReady(pointer.url))) return pointer
    } catch {
      // The coordinator can be between atomic pointer publication steps.
    }

    await new Promise((resolve) =>
      setTimeout(resolve, DEVELOPMENT_GATEWAY_WAIT_RETRY_MS),
    )
  }

  throw new Error(
    `Workspace Gateway did not become ready within ${DEVELOPMENT_GATEWAY_WAIT_ABSOLUTE_TIMEOUT_MS}ms.`,
  )
}

async function probeCurrentUserRuntimeReady(input: {
  url: string
  token: string
}): Promise<CurrentUserRuntimeProbeResult> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), READINESS_TIMEOUT_MS)

  try {
    const response = await activeOuterFetch(
      `${input.url}/gateway/v1/internal/users/me/runtime/ready`,
      {
        headers: {
          authorization: `Bearer ${input.token}`,
        },
        signal: controller.signal,
      },
    )

    if (response.ok) {
      return "ready"
    }

    if (response.status === 401) {
      return "unauthorized"
    }

    return "not_ready"
  } catch (error) {
    if (error instanceof OuterContractUpdateRequired) throw error
    return "not_ready"
  } finally {
    clearTimeout(timeout)
  }
}

async function probeCurrentUserRuntimeLease(input: {
  url: string
  token: string
}): Promise<CurrentUserRuntimeProbeResult> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), READINESS_TIMEOUT_MS)

  try {
    const response = await gatewayFetch(
      `${input.url}/gateway/v1/internal/users/me/runtime/lease`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${input.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          clientKind: "desktop",
          profileKind: "local",
          shellMode: "desktop",
        }),
        signal: controller.signal,
      },
    )

    if (response.ok) {
      return "ready"
    }

    if (response.status === 401 || response.status === 403) {
      return "unauthorized"
    }

    return "not_ready"
  } catch (error) {
    if (error instanceof OuterContractUpdateRequired) throw error
    return "not_ready"
  } finally {
    clearTimeout(timeout)
  }
}

async function refreshRemoteAuthToken(input: {
  url: string
  token: string
}): Promise<{ token: string; authUserId?: string | null }> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), READINESS_TIMEOUT_MS)

  try {
    const response = await activeOuterFetch(
      `${input.url}/gateway/v1/internal/users/me/auth/tokens/refresh`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${input.token}`,
        },
        signal: controller.signal,
      },
    )

    if (!response.ok) {
      throw new Error(`Remote auth token refresh failed: ${response.status}`)
    }

    const payload = Schema.decodeUnknownSync(RemoteTokenRefreshPayloadSchema)(
      await response.json(),
    )
    const token = (payload.data?.token ?? payload.token)?.trim()
    if (!token) {
      throw new Error(
        "Gateway auth did not return a refreshed user access token",
      )
    }

    return {
      token,
      authUserId: payload.data?.tokenInfo?.userId ?? payload.authUserId,
    }
  } finally {
    clearTimeout(timeout)
  }
}

async function requestLocalToken(url: string, localBootstrapSecret: string) {
  const response = await gatewayFetch(
    `${url}/__outer/web/local-token/refresh`,
    {
      method: "POST",
      headers: {
        [LOCAL_BOOTSTRAP_SECRET_HEADER]: localBootstrapSecret,
      },
    },
  )
  if (!response.ok) {
    throw new Error(`Local auth token refresh failed: ${response.status}`)
  }
  const payload = Schema.decodeUnknownSync(LocalTokenRefreshPayloadSchema)(
    await response.json(),
  )
  const token = payload.token?.trim()
  if (!token) {
    throw new Error("Gateway auth did not return a user access token")
  }
  return { token, authUserId: payload.authUserId?.trim() ?? null }
}

function readLocalBootstrapSecret(): string | null {
  const tokenFile = path.join(
    BACKEND_ROOTS.gatewayLifecycleRoot,
    "gateway-tokens.json",
  )
  if (!fs.existsSync(tokenFile)) return null
  return Schema.decodeUnknownOption(
    Schema.fromJsonString(GatewayLifecycleTokensSchema),
  )(fs.readFileSync(tokenFile, "utf-8")).pipe(
    Option.match({
      onNone: () => null,
      onSome: (tokens) => tokens.bootstrapSecret ?? null,
    }),
  )
}

const thisComputersGateway = Effect.tryPromise(() =>
  loadDesktopGatewayPointer(RUNTIME_ROOT),
).pipe(
  Effect.map((pointer) =>
    pointer === null || pointer.readiness !== "ready"
      ? null
      : { url: pointer.url, computerId: pointer.computerId },
  ),
  Effect.orElseSucceed(() => null),
)

const thisComputersOwnerToken = (url: string) =>
  Effect.gen(function* () {
    const secret = readLocalBootstrapSecret()
    if (secret !== null) {
      const minted = yield* Effect.tryPromise(() =>
        requestLocalToken(url, secret),
      ).pipe(Effect.option)
      if (Option.isSome(minted)) return minted.value.token
    }
    return (yield* signInCookieToken(url)) ?? null
  })

const networkOptions = Effect.runSync(
  makeDesktopNetworkOptions({
    gateway: thisComputersGateway,
    ownerToken: thisComputersOwnerToken,
    fetch: gatewayFetch,
    logWarn: (message, data) => log.warn(message, data),
  }),
)

function sha256Address(filePath: string) {
  return `sha256:${createHash("sha256").update(fs.readFileSync(filePath)).digest("hex")}`
}

function desktopGatewayTargetFiles(gatewayRoot: string) {
  const files: Array<{
    path: string
    bytes: number
    mode: number
    sha256: string
  }> = []
  const visit = (directory: string) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => compareCanonicalText(left.name, right.name))) {
      const entryPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(entryPath)
        continue
      }
      if (!entry.isFile()) {
        throw new Error(
          `Desktop Gateway target contains unsupported entry ${entryPath}.`,
        )
      }
      const relativePath = path
        .relative(gatewayRoot, entryPath)
        .replaceAll("\\", "/")
      if (
        !relativePath ||
        relativePath === ".." ||
        relativePath.startsWith("../") ||
        path.isAbsolute(relativePath)
      ) {
        throw new Error("Desktop Gateway target contains an escaping path.")
      }
      if (relativePath === "manifest/host-target.json") continue
      const stat = fs.statSync(entryPath)
      files.push({
        path: relativePath,
        bytes: stat.size,
        mode: stat.mode & 0o777,
        sha256: sha256Address(entryPath),
      })
    }
  }
  visit(gatewayRoot)
  return files
}

function verifyDesktopGatewayTargetRoster(input: {
  gatewayRoot: string
  manifest: ReturnType<typeof decodeDesktopGatewayHostTargetManifest>
}) {
  const actualFiles = desktopGatewayTargetFiles(input.gatewayRoot)
  const logicalBytes = actualFiles.reduce(
    (total, file) => total + file.bytes,
    0,
  )
  const rosterSha256 = `sha256:${createHash("sha256")
    .update(canonicalJson(actualFiles))
    .digest("hex")}`
  if (
    input.manifest.fileCount !== actualFiles.length ||
    input.manifest.logicalBytes !== logicalBytes ||
    input.manifest.rosterSha256 !== rosterSha256 ||
    canonicalJson(input.manifest.files) !== canonicalJson(actualFiles)
  ) {
    throw new Error(
      "Desktop Gateway target resource roster does not match its host target manifest.",
    )
  }
  for (const relativeRoot of input.manifest.requiredExternalResourceRoots) {
    const resolved = path.resolve(input.gatewayRoot, relativeRoot)
    const relative = path.relative(input.gatewayRoot, resolved)
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative) ||
      !fs.statSync(resolved).isDirectory()
    ) {
      throw new Error(
        `Desktop Gateway required resource root ${relativeRoot} is invalid.`,
      )
    }
  }
}

function resolveDesktopGatewayRoot() {
  if (!desktopApp.isPackaged) {
    throw new Error(
      "Compiled Gateway targets are available only to packaged Desktop builds.",
    )
  }
  return path.join(process.resourcesPath, "gateway")
}

function desktopGatewayTargetStamp(gatewayRoot: string) {
  const stamp = createHash("sha256")
  const visit = (directory: string) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => compareCanonicalText(left.name, right.name))) {
      const entryPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(entryPath)
        continue
      }
      const info = fs.lstatSync(entryPath)
      stamp.update(
        `${path.relative(gatewayRoot, entryPath)}:${info.size}:${info.mtimeMs}:${info.mode}\n`,
      )
    }
  }
  visit(gatewayRoot)
  return stamp.digest("hex")
}

function desktopGatewayTargetWasVerified(stamp: string) {
  try {
    return fs.readFileSync(GATEWAY_TARGET_VERIFIED_FILE, "utf8") === stamp
  } catch {
    return false
  }
}

function recordDesktopGatewayTargetVerified(stamp: string) {
  try {
    writeServerFile(GATEWAY_TARGET_VERIFIED_FILE, stamp)
  } catch (error) {
    log.warn("the verified Gateway target could not be remembered", {
      error: String(error),
    })
  }
}

function resolveDesktopGatewayLaunchTarget() {
  const gatewayRoot = resolveDesktopGatewayRoot()
  const manifestPath = path.join(gatewayRoot, "manifest", "host-target.json")
  const manifest = decodeDesktopGatewayHostTargetManifest(
    JSON.parse(fs.readFileSync(manifestPath, "utf8")),
  )
  if (
    manifest.platform !== process.platform ||
    manifest.architecture !== process.arch
  ) {
    throw new Error(
      `Desktop Gateway target ${manifest.platform}/${manifest.architecture} does not match ${process.platform}/${process.arch}.`,
    )
  }
  const executablePath = path.join(gatewayRoot, manifest.executableRelativePath)
  const stamp = desktopGatewayTargetStamp(gatewayRoot)
  if (!desktopGatewayTargetWasVerified(stamp)) {
    if (sha256Address(executablePath) !== manifest.executableSha256) {
      throw new Error(
        "Desktop Gateway executable does not match its host target manifest.",
      )
    }
    for (const [relativePath, expected, label] of [
      [
        manifest.releaseManifestRelativePath,
        manifest.releaseManifestSha256,
        "release manifest",
      ],
      [
        manifest.releaseCatalogRelativePath,
        manifest.releaseCatalogSha256,
        "release catalog",
      ],
    ] as const) {
      if (sha256Address(path.join(gatewayRoot, relativePath)) !== expected) {
        throw new Error(
          `Desktop Gateway ${label} does not match its host target manifest.`,
        )
      }
    }
    verifyDesktopGatewayTargetRoster({ gatewayRoot, manifest })
    recordDesktopGatewayTargetVerified(stamp)
  }
  return {
    gatewayRoot,
    executablePath,
    manifest,
    expected: {
      releaseVersion: manifest.releaseVersion,
      gatewayContractVersion: manifest.gatewayContractVersion,
      executableSha256: manifest.executableSha256,
    } satisfies GatewayHostExpectedIdentity,
  }
}

export function _resolveDesktopGatewayLaunchTargetForTests() {
  return resolveDesktopGatewayLaunchTarget()
}

function portAcceptsListener(host: string, port: number) {
  return new Promise<boolean>((resolve) => {
    const probe = net.createServer()
    probe.once("error", () => resolve(false))
    probe.listen({ host, port, exclusive: true }, () =>
      probe.close(() => resolve(true)),
    )
  })
}

function ensurePortIsFree(port: number) {
  return Effect.promise(async () =>
    (await portAcceptsListener("0.0.0.0", port))
      ? await portAcceptsListener("127.0.0.1", port)
      : false,
  ).pipe(
    Effect.flatMap((free) =>
      free
        ? Effect.void
        : Effect.fail(
            gatewayHostError(
              "automatic_activation_failed",
              `Desktop could not start its Gateway: port ${port} is already in use.`,
              { port },
            ),
          ),
    ),
  )
}

function runCompiledGatewayCommand(input: {
  readonly command: "start" | "stop"
  readonly restart?: boolean
  readonly executablePath: string
  readonly hostname: string
  readonly serveWebApp: boolean
  readonly port: number
  readonly timeoutMs: number
  readonly localBootstrapSecret: string
}) {
  return (
    input.command === "start" ? ensurePortIsFree(input.port) : Effect.void
  ).pipe(
    Effect.andThen(
      input.command === "start" ? desktopTraceEnvironment : Effect.succeed({}),
    ),
    Effect.flatMap((tracing) =>
      spawnCompiledGatewayCommand({ ...input, tracing }),
    ),
  )
}

const stopGatewayOnRestrictedPort = Effect.gen(function* () {
  const pointer = yield* Effect.tryPromise(() =>
    loadDesktopGatewayPointer(RUNTIME_ROOT),
  )
  if (!pointer || pointer.readiness === "terminated") return
  const url = yield* Effect.try(() => new URL(pointer.url))
  const port = Number(url.port || 80)
  if (!isBrowserRestrictedPort(port)) return
  const target = yield* Effect.try(() => resolveDesktopGatewayLaunchTarget())
  log.info("stopping the local Gateway on a port browsers refuse", { port })
  yield* stopDesktopGatewayForUpdate({
    registration: pointer,
    expected: target.expected,
    stop: runCompiledGatewayCommand({
      command: "stop",
      restart: true,
      executablePath: target.executablePath,
      hostname: url.hostname,
      serveWebApp: false,
      port,
      timeoutMs: 45_000,
      localBootstrapSecret: "",
    }),
  })
})

function spawnCompiledGatewayCommand(input: {
  readonly tracing: Readonly<Record<string, string | undefined>>
  readonly command: "start" | "stop"
  readonly restart?: boolean
  readonly executablePath: string
  readonly hostname: string
  readonly serveWebApp: boolean
  readonly port: number
  readonly timeoutMs: number
  readonly localBootstrapSecret: string
}) {
  return Effect.tryPromise({
    try: () =>
      new Promise<void>((resolve, reject) => {
        const result = spawnGateway(
          input.executablePath,
          input.command === "stop"
            ? [
                "kill",
                "--timeout-ms",
                `${input.timeoutMs}`,
                ...(input.restart === true ? ["--restart"] : []),
              ]
            : [
                "serve",
                "--detach",
                "--host",
                input.hostname,
                "--port",
                `${input.port}`,
                "--runtime-root",
                RUNTIME_ROOT,
                "--timeout-ms",
                `${input.timeoutMs}`,
                ...(input.serveWebApp ? [] : ["--no-web-app"]),
              ],
          {
            env: {
              PATH: process.env.PATH,
              HOME: desktopApp.getPath("home"),
              TMPDIR: desktopApp.getPath("temp"),
              LANG: process.env.LANG,
              LC_ALL: process.env.LC_ALL,
              USER: process.env.USER,
              LOGNAME: process.env.LOGNAME,
              SHELL: process.env.SHELL,
              TZ: process.env.TZ,
              XDG_STATE_HOME: process.env.XDG_STATE_HOME,
              OUTER_CLI_STATE_DIR: BACKEND_ROOTS.gatewayLifecycleRoot,
              OUTER_DESKTOP_RESOURCES_PATH: process.resourcesPath,
              OUTER_LAUNCH_SOURCE: "desktop",
              OUTER_LOG_DIR: BACKEND_ROOTS.logRoot,
              OUTER_RUNTIME_ROOT: RUNTIME_ROOT,
              OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET: COMPUTER_LOCAL_BRIDGE_SOCKET,
              OUTER_GATEWAY_PROFILE: process.env.OUTER_GATEWAY_PROFILE,
              ...input.tracing,
              [LOCAL_BOOTSTRAP_SECRET_ENV]: input.localBootstrapSecret,
              ...(isLocalDesktopVersion(desktopApp.getVersion())
                ? {
                    OUTER_MARKETPLACE_CATALOG_URL:
                      releaseServerMarketplaceCatalog(
                        DesktopSettings.getReleaseServerAddress(),
                      ),
                  }
                : {}),
            },
          },
        )
        const MAX_CAPTURED_OUTPUT_CHARS = 128 * 1024
        let stdout = ""
        let stderr = ""
        const appendTail = (current: string, text: string) => {
          const next = current + text
          return next.length > MAX_CAPTURED_OUTPUT_CHARS
            ? next.slice(-MAX_CAPTURED_OUTPUT_CHARS)
            : next
        }
        result.stdout?.on("data", (chunk) => {
          stdout = appendTail(stdout, chunk.toString())
        })
        result.stderr?.on("data", (chunk) => {
          stderr = appendTail(stderr, chunk.toString())
        })
        let forceKillTimer: ReturnType<typeof setTimeout> | undefined
        const clearTimers = () => {
          clearTimeout(timeout)
          if (forceKillTimer !== undefined) {
            clearTimeout(forceKillTimer)
            forceKillTimer = undefined
          }
        }
        const timeout = setTimeout(() => {
          result.kill("SIGTERM")
          forceKillTimer = setTimeout(() => {
            try {
              result.kill("SIGKILL")
            } catch {
              // ignore if already exited
            }
          }, 5_000)
          forceKillTimer.unref()
          reject(new Error("Compiled Gateway service activation timed out."))
        }, input.timeoutMs + 5_000)
        result.once("error", (error) => {
          clearTimers()
          reject(error)
        })
        result.once("close", (code) => {
          clearTimers()
          if (code === 0) {
            resolve()
            return
          }
          const refusal = gatewayDataRefusalFromOutput(stdout)
          if (Option.isSome(refusal)) {
            reject(refusal.value)
            return
          }
          reject(
            new Error(
              stderr.trim() ||
                `Compiled Gateway service activation exited ${code ?? "unknown"}.`,
            ),
          )
        })
      }),
    catch: (cause) =>
      gatewayHostError(
        "automatic_activation_failed",
        `Desktop could not ${input.command} the compiled Gateway platform service: ${cause instanceof DesktopGatewayDataRefused ? cause.message : String(cause)}`,
        cause instanceof DesktopGatewayDataRefused
          ? { cause: cause.message, dataRefusedReason: cause.message }
          : { cause: String(cause) },
      ),
  })
}

function desktopGatewayHost(input: {
  readonly hostname: string
  readonly serveWebApp: boolean
  readonly port: number
  readonly timeoutMs: number
  readonly localBootstrapSecret: string
}) {
  const target = resolveDesktopGatewayLaunchTarget()
  return makeDesktopGatewayHost({
    loadRegistration: () =>
      Effect.tryPromise({
        try: () => loadDesktopGatewayPointer(RUNTIME_ROOT),
        catch: (cause) =>
          gatewayHostError(
            "gateway_pointer_stale",
            "Desktop could not decode the shared Gateway registration.",
            { cause: String(cause) },
          ),
      }),
    activateService: (expected) =>
      expected.executableSha256 === target.expected.executableSha256 &&
      expected.releaseVersion === target.expected.releaseVersion &&
      expected.gatewayContractVersion === target.expected.gatewayContractVersion
        ? runCompiledGatewayCommand({
            command: "start",
            executablePath: target.executablePath,
            hostname: input.hostname,
            serveWebApp: input.serveWebApp,
            port: input.port,
            timeoutMs: input.timeoutMs,
            localBootstrapSecret: input.localBootstrapSecret,
          })
        : Effect.fail(
            gatewayHostError(
              "digest_skew",
              "Desktop activation input does not match the staged compiled Gateway target.",
            ),
          ),
    probeReady: (url) => Effect.promise(() => probeReady(url)),
    readinessTimeoutMs: input.timeoutMs,
  }).pipe(Effect.map((host) => ({ host, target })))
}

function resolveHostedWebPort(url: string | null): number | null {
  if (!url) return null

  try {
    const parsed = new URL(url)
    const nextPort = Number.parseInt(parsed.port, 10)
    return Number.isFinite(nextPort) && nextPort > 0 ? nextPort : null
  } catch {
    return null
  }
}

function resolveHostedWebLocalUrl(): string | null {
  const localProfile = server
    .listProfiles()
    .find(
      (profile) => profile.id === LOCAL_PROFILE_ID && profile.kind === "local",
    )

  return localProfile?.url ?? null
}

const lostLocalGatewayListeners = new Set<
  (outcome: LostLocalGatewayOutcome) => void
>()

const processRunning = (pid: number) =>
  Effect.try({
    try: () => process.kill(pid, 0),
    catch: (cause) => cause,
  }).pipe(
    Effect.as(true),
    Effect.catch((cause) =>
      Effect.succeed(
        Predicate.hasProperty(cause, "code") && cause.code === "EPERM",
      ),
    ),
  )

const localGatewayExited = (url: string) =>
  Effect.gen(function* () {
    if (yield* Effect.promise(() => probeReady(url))) return false
    const pointer = yield* Effect.tryPromise(() =>
      loadDesktopGatewayPointer(RUNTIME_ROOT),
    ).pipe(Effect.orElseSucceed(() => null))
    if (pointer === null || pointer.readiness === "terminated") return true
    return !(yield* processRunning(pointer.pid))
  })

const server = makeServerCore({
  settingsPath: SETTINGS_FILE,
  fileExists: fs.existsSync,
  readFile: (filePath) => fs.readFileSync(filePath, "utf-8"),
  writeFile: (filePath, content) => {
    writeServerFile(filePath, content)
  },
  safeStorage: desktopSafeStorage,
  // Client discovery follows the gateway pointer before probing ports.
  readGatewayPointer: async () => {
    if (!desktopApp.isPackaged) {
      const pointer = await waitForDevelopmentGatewayPointer()
      return { url: pointer.url }
    }

    try {
      const pointer = await loadDesktopGatewayPointer(RUNTIME_ROOT)
      if (!pointer) return null
      const localHost = await Effect.runPromise(
        desktopGatewayHost({
          hostname: "127.0.0.1",
          serveWebApp: false,
          port: new URL(pointer.url).port
            ? Number.parseInt(new URL(pointer.url).port, 10)
            : 80,
          timeoutMs: 45_000,
          localBootstrapSecret: "unused-existing-service-attachment",
        }),
      )
      const handle = await Effect.runPromise(
        localHost.host.attach({
          target: { kind: "explicit", url: pointer.url },
          expected: localHost.target.expected,
        }),
      )
      return { url: handle.registration.url }
    } catch (error) {
      log.debug("gateway pointer unreadable", {
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  },
  probeReady,
  probeCurrentUserRuntimeReady,
  probeCurrentUserRuntimeLease,
  refreshRemoteAuthToken,
  createLocalAuthToken: async ({ url, userId, localBootstrapSecret }) => {
    const local = await requestLocalToken(url, localBootstrapSecret)
    if (local.authUserId !== userId) {
      throw new Error("Gateway auth returned a token for a different user")
    }
    return local.token
  },
  startServer: async ({
    hostname,
    port,
    signal,
    timeoutMs,
    serveWebApp,
    localBootstrapSecret,
  }) => {
    if (signal?.aborted) {
      const error = new Error("Operation aborted")
      error.name = "AbortError"
      throw error
    }
    if (!desktopApp.isPackaged) {
      throw new Error(
        "The live workspace Gateway is not ready. Start Desktop development with bun run dev:desktop.",
      )
    }
    const startedAt = Date.now()
    log.info("Desktop compiled Gateway ensure started", {
      hostname,
      port,
      timeoutMs,
      embeddedWebShell: serveWebApp,
    })
    await Effect.runPromise(
      stopGatewayOnRestrictedPort.pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            log.warn("failed to stop the local Gateway on a restricted port", {
              error,
            }),
          ),
        ),
      ),
    )
    const localHost = await Effect.runPromise(
      desktopGatewayHost({
        hostname,
        serveWebApp,
        port,
        timeoutMs,
        localBootstrapSecret,
      }),
    )
    const handle = await Effect.runPromise(
      localHost.host.ensure({ expected: localHost.target.expected }).pipe(
        Effect.mapError((error) =>
          typeof error.details?.dataRefusedReason === "string"
            ? new DesktopGatewayDataRefused({
                message: error.details.dataRefusedReason,
              })
            : error,
        ),
      ),
    )
    const transport = await Effect.runPromise(
      localHost.host.acquireTransport({
        handle,
        expected: localHost.target.expected,
      }),
    )
    log.info("Desktop compiled Gateway ensure completed", {
      durationMs: Date.now() - startedAt,
      url: transport.baseUrl,
      releaseVersion: transport.identity.releaseVersion,
      executableSha256: transport.identity.executableSha256,
      lifetime: handle.registration.lifetime,
    })

    return {
      url: transport.baseUrl,
      async close() {
        // Desktop is a client of the durable platform service. Releasing a
        // client handle never stops the Gateway or its running task.
        await Effect.runPromise(localHost.host.release(handle))
      },
    }
  },
  logInfo: (message, data) => log.info(message, data),
  logWarn: (message, data) => log.warn(message, data),
  logError: (message, data) => log.error(message, data),
  onLocalGatewayReached: () => {
    void Effect.runPromise(
      tellGatewayToServeWebApp(DesktopSettings.getWebAppServingEnabled()),
    )
  },
  localGatewayExited: (url) => Effect.runPromise(localGatewayExited(url)),
  onLocalGatewayLost: (outcome) => {
    for (const listener of lostLocalGatewayListeners) listener(outcome)
  },
  onStartupProgress: (phase, detail) => {
    startupProgress.publish(phase, detail ? { detail } : {})
  },
})

const ReleaseReportAnswerSchema = Schema.Struct({
  data: Schema.Struct({
    updateRequested: Schema.Boolean,
    checkRequested: Schema.Boolean,
  }),
})

const ServedWebAppAnswerSchema = Schema.Struct({
  data: Schema.Struct({ serving: Schema.Boolean }),
})

const NetworkOptionProxiesAnswerSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({ proxies: Schema.Array(NetworkOptionProxySchema) }),
})

const readNetworkOptionProxiesFromGateway = Effect.gen(function* () {
  const pointer = yield* Effect.tryPromise(() =>
    loadDesktopGatewayPointer(RUNTIME_ROOT),
  )
  const secret = readLocalBootstrapSecret()
  if (!pointer || pointer.readiness !== "ready" || secret === null) return []
  const response = yield* Effect.tryPromise((signal) =>
    gatewayFetch(`${pointer.url}/__outer/desktop/network-option-proxies`, {
      headers: { [LOCAL_BOOTSTRAP_SECRET_HEADER]: secret },
      redirect: "error",
      cache: "no-store",
      signal,
    }),
  )
  if (!response.ok) return []
  const payload: unknown = yield* Effect.tryPromise(() => response.json())
  const answer = yield* Schema.decodeUnknownEffect(
    NetworkOptionProxiesAnswerSchema,
  )(payload)
  return answer.data.proxies
}).pipe(
  Effect.timeout("3 seconds"),
  Effect.orElseSucceed(() => null),
)

const tellGatewayToServeWebApp = (serving: boolean) =>
  Effect.gen(function* () {
    const pointer = yield* Effect.tryPromise(() =>
      loadDesktopGatewayPointer(RUNTIME_ROOT),
    )
    const secret = readLocalBootstrapSecret()
    if (!pointer || pointer.readiness === "terminated" || secret === null)
      return
    const response = yield* Effect.tryPromise((signal) =>
      gatewayFetch(`${pointer.url}/__outer/desktop/served-web-app`, {
        method: "POST",
        headers: {
          [LOCAL_BOOTSTRAP_SECRET_HEADER]: secret,
          "content-type": "application/json",
        },
        body: JSON.stringify({ serving }),
        redirect: "error",
        signal,
      }),
    )
    const payload: unknown = yield* Effect.tryPromise(() => response.json())
    if (!response.ok) {
      log.warn("the Gateway refused to change serving the web app", {
        status: response.status,
        answer: JSON.stringify(payload),
      })
      return
    }
    const answer = yield* Schema.decodeUnknownEffect(ServedWebAppAnswerSchema)(
      payload,
    )
    log.info("the Gateway changed serving the web app", answer.data)
  }).pipe(
    Effect.timeout("5 seconds"),
    Effect.catch((error) =>
      Effect.sync(() =>
        log.warn("the Gateway could not be told whether to serve the web app", {
          error: String(error),
        }),
      ),
    ),
  )

const ClaimsAnswerSchema = Schema.Struct({ ok: Schema.Literal(true) })

const askGatewayAboutClaims = (path: string, what: string) =>
  Effect.gen(function* () {
    const pointer = yield* Effect.tryPromise(() =>
      loadDesktopGatewayPointer(RUNTIME_ROOT),
    )
    const secret = readLocalBootstrapSecret()
    if (!pointer || pointer.readiness !== "ready" || secret === null) return
    const response = yield* Effect.tryPromise((signal) =>
      gatewayFetch(`${pointer.url}${path}`, {
        method: "POST",
        headers: { [LOCAL_BOOTSTRAP_SECRET_HEADER]: secret },
        redirect: "error",
        cache: "no-store",
        signal,
      }),
    )
    const payload: unknown = yield* Effect.tryPromise(() => response.json())
    yield* Schema.decodeUnknownEffect(ClaimsAnswerSchema)(payload)
    log.info(`the Gateway ${what}`, { answer: JSON.stringify(payload) })
  }).pipe(
    Effect.timeout("6 seconds"),
    Effect.catch((error) =>
      Effect.sync(() =>
        log.warn(`the Gateway could not be asked to ${what}`, {
          error: String(error),
        }),
      ),
    ),
  )

export namespace OuterServer {
  export const releaseClaimsBeforeSleep = () =>
    askGatewayAboutClaims(
      "/__outer/desktop/claims-release",
      "stopped its running turns and released its claims before sleep",
    )

  export const comeBackAfterWake = () =>
    askGatewayAboutClaims(
      "/__outer/desktop/claims-back",
      "carried on the turns it stopped after waking",
    )

  export async function reportRelease(release: {
    readonly version: string
    readonly update?: {
      readonly status: string
      readonly availableVersion?: string
      readonly downloadPercent?: number
    }
  }): Promise<{
    readonly updateRequested: boolean
    readonly checkRequested: boolean
  } | null> {
    const pointer = await loadDesktopGatewayPointer(RUNTIME_ROOT)
    const secret = localBootstrapSecret()
    if (!pointer || pointer.readiness === "terminated" || secret === null)
      return null
    const response = await gatewayFetch(
      `${pointer.url}/gateway/v1/computers/pair/release`,
      {
        method: "POST",
        headers: {
          [LOCAL_BOOTSTRAP_SECRET_HEADER]: secret,
          "content-type": "application/json",
        },
        body: JSON.stringify(release),
        signal: AbortSignal.timeout(READINESS_TIMEOUT_MS),
      },
    )
    if (!response.ok) return null
    return Schema.decodeUnknownSync(ReleaseReportAnswerSchema)(
      await response.json(),
    ).data
  }

  const stopOwnedGateway = Effect.gen(function* () {
    const pointer = yield* Effect.tryPromise(() =>
      loadDesktopGatewayPointer(RUNTIME_ROOT),
    )
    if (!pointer || pointer.readiness === "terminated") return false
    const target = yield* Effect.try(() => resolveDesktopGatewayLaunchTarget())
    const url = yield* Effect.try(() => new URL(pointer.url))
    server.expectLocalGatewayStop()
    return yield* stopDesktopGatewayForUpdate({
      registration: pointer,
      expected: target.expected,
      stop: runCompiledGatewayCommand({
        command: "stop",
        restart: true,
        executablePath: target.executablePath,
        hostname: url.hostname,
        serveWebApp: false,
        port: Number(url.port || 80),
        timeoutMs: 45_000,
        localBootstrapSecret: "",
      }),
    })
  })

  export const prepareForUpdate = () => stopOwnedGateway.pipe(Effect.asVoid)

  export const restoreAfterFailedUpdate = () =>
    Effect.tryPromise(() => server.reload()).pipe(Effect.asVoid)

  export const restartForSettings = () =>
    desktopApp.isPackaged
      ? stopOwnedGateway.pipe(
          Effect.andThen(Effect.tryPromise(() => server.reload())),
          Effect.asVoid,
        )
      : Effect.void

  export const stopForQuit = () =>
    Effect.gen(function* () {
      const pointer = yield* Effect.tryPromise(() =>
        loadDesktopGatewayPointer(RUNTIME_ROOT),
      )
      if (
        !pointer ||
        pointer.readiness === "terminated" ||
        pointer.lifetime.relationship !== "owned"
      )
        return
      const target = yield* Effect.try(() =>
        resolveDesktopGatewayLaunchTarget(),
      )
      const url = yield* Effect.try(() => new URL(pointer.url))
      server.expectLocalGatewayStop()
      yield* runCompiledGatewayCommand({
        command: "stop",
        executablePath: target.executablePath,
        hostname: url.hostname,
        serveWebApp: false,
        port: Number(url.port || 80),
        timeoutMs: 15_000,
        localBootstrapSecret: "",
      })
    })

  export const loadSettings = () => server.loadSettings()

  export const settingsWritten = () => server.settingsWritten()

  export const noticeLocalGatewayUnreachable = (origin?: string) =>
    server.noticeLocalGatewayUnreachable(origin)

  export const onLocalGatewayLost = (
    listener: (outcome: LostLocalGatewayOutcome) => void,
  ) => {
    lostLocalGatewayListeners.add(listener)
    return () => {
      lostLocalGatewayListeners.delete(listener)
    }
  }

  export async function ensureReady(): Promise<ServerStatus> {
    if (
      desktopApp.isPackaged &&
      (server.getStatus() === "idle" || server.getStatus() === "error")
    ) {
      startupProgress.publish("starting_gateway")
    }
    return await server.ensureReady()
  }

  export function getStartupProgress(): DesktopStartupProgress {
    return startupProgress.getSnapshot()
  }

  export function subscribeStartupProgress(
    listener: (progress: DesktopStartupProgress) => void,
  ): () => void {
    return startupProgress.subscribe(listener)
  }

  export function startStartupProgressBridge(): void {
    startupProgress.startExternalBridge()
  }

  export function stopStartupProgressBridge(): void {
    startupProgress.stopExternalBridge()
  }

  export async function release(options?: {
    waitForExit?: boolean
  }): Promise<void> {
    await server.stop(options)
  }

  export async function reload(): Promise<ServerStatus> {
    return await server.reload()
  }

  export function getStatus(): ServerState {
    return server.getStatus()
  }

  export function getCachedStatus(): ServerStatus | null {
    return server.getCachedStatus()
  }

  export function localBootstrapSecret(): string | null {
    return readLocalBootstrapSecret()
  }

  export function getCustomServerUrl(): CustomServerUrl {
    return server.getCustomServerUrl()
  }

  export function setCustomServerUrl(url: CustomServerUrl): void {
    server.setCustomServerUrl(url)
  }

  export function listProfiles(): ServerProfile[] {
    return server.listProfiles()
  }

  export function getActiveProfile(): ServerProfile {
    return server.getActiveProfile()
  }

  export function setActiveProfile(profileID: string): ServerProfile {
    return server.setActiveProfile(profileID)
  }

  export function addRemoteProfile(
    input: CreateRemoteServerProfileInput,
  ): ServerProfile {
    return server.addRemoteProfile(input)
  }

  export function updateRemoteProfile(
    input: UpdateRemoteServerProfileInput,
  ): ServerProfile {
    return server.updateRemoteProfile(input)
  }

  export function removeProfile(profileID: string): void {
    server.removeProfile(profileID)
  }

  export function reorderProfiles(profileIDs: string[]): ServerProfile[] {
    return server.reorderProfiles(profileIDs)
  }

  export function remoteOuters(): ReadonlyArray<RemoteOuter> {
    return server.remoteOuters()
  }

  export function saveRemoteOuter(input: SaveRemoteOuterInput): ServerProfile {
    return server.saveRemoteOuter(input)
  }

  export function updateRemoteOuter(
    input: UpdateRemoteOuterInput,
  ): RemoteOuter {
    return server.updateRemoteOuter(input)
  }

  export async function refreshLocalAuthToken(): Promise<string> {
    return await server.refreshLocalAuthToken()
  }

  export async function refreshActiveAuthToken(): Promise<string> {
    return await server.refreshActiveAuthToken()
  }

  export async function setWebAppServingEnabled(
    enabled: boolean,
  ): Promise<boolean> {
    const next = DesktopSettings.setWebAppServingEnabled(enabled)
    await Effect.runPromise(
      tellGatewayToServeWebApp(DesktopSettings.getWebAppServingEnabled()),
    )
    return next
  }

  export function getNetworkStatus(): DesktopNetworkStatus {
    const localUrl = resolveHostedWebLocalUrl()

    return {
      webAppServing: DesktopSettings.getWebAppServingEnabled(),
      webAppLocked: desktopManagedWebAppReason(),
      running: server.getStatus() === "ready",
      port: resolveHostedWebPort(localUrl),
      localUrl,
      networkOptions: networkOptions.current(),
    }
  }

  export const readNetworkOptions = () => networkOptions.read

  export const readNetworkOptionProxies = readNetworkOptionProxiesFromGateway

  export const setNetworkOptionOn = (optionId: string, on: boolean) =>
    networkOptions.change(optionId, { on })

  export const subscribeNetworkOptions = (listener: () => void) =>
    networkOptions.subscribe(listener)

  export function setActiveProfileAuthState(
    input: ActiveProfileAuthStateInput,
  ): ServerStatus {
    return server.setActiveProfileAuthState(input)
  }
}
