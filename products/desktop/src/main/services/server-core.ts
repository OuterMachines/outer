import { randomBytes } from "node:crypto"
import { OuterContractUpdateRequired } from "@outer/sdk/gate/client"
import { DEFAULT_LOCAL_SERVER_PROFILE_NAME } from "@outer/utils/constants"
import { type Cause, Effect, Schema } from "effect"
import type {
  ActiveProfileAuthStateInput,
  CreateRemoteServerProfileInput,
  CustomServerUrl,
  DesktopStartupProgressPhase,
  ServerProfile,
  ServerProfileKind,
  ServerState,
  ServerStatus,
  UpdateRemoteServerProfileInput,
} from "@/shared/ipc/server-ipc"
import {
  OUTER_GATEWAY_DEFAULT_PORT,
  plainHttpAllowedHost,
} from "@/shared/network-host"
import {
  normalOuterAddress,
  type OuterAddress,
  OuterAddressSchema,
  outerAddressesInOrder,
  type OuterComputer,
  OuterComputerSchema,
} from "@/shared/outer-addresses"
import type { LogMetadata } from "./log"

type ManagedServer = {
  url: string
  close(options?: { waitForExit?: boolean }): Promise<void>
}

type GatewayPointerDiscovery = {
  url: string
}

export type LostLocalGatewayOutcome =
  | { readonly kind: "restarted" }
  | { readonly kind: "left-to-owner" }
  | { readonly kind: "restart-failed"; readonly error: string }
  | {
      readonly kind: "gave-up"
      readonly exits: number
      readonly windowMinutes: number
    }

export type CurrentUserRuntimeProbeResult =
  | "ready"
  | "not_ready"
  | "unauthorized"

type ServerCoreDeps = {
  settingsPath: string
  fileExists(path: string): boolean
  readFile(path: string): string
  writeFile(path: string, content: string): void
  safeStorage: {
    isAsyncEncryptionAvailable(): Promise<boolean>
    encryptStringAsync(value: string): Promise<Uint8Array>
    decryptStringAsync(value: Buffer): Promise<{
      readonly result: string
      readonly shouldReEncrypt: boolean
    }>
  }
  /** Reads the local gateway pointer document, or null when none is published. */
  readGatewayPointer(): Promise<GatewayPointerDiscovery | null>
  probeReady(url: string): Promise<boolean>
  probeCurrentUserRuntimeReady(input: {
    url: string
    token: string
  }): Promise<CurrentUserRuntimeProbeResult>
  probeCurrentUserRuntimeLease(input: {
    url: string
    token: string
  }): Promise<CurrentUserRuntimeProbeResult>
  refreshRemoteAuthToken(input: {
    url: string
    token: string
  }): Promise<{ token: string; authUserId?: string | null }>
  createLocalAuthToken(input: {
    url: string
    userId: string
    name: string
    localBootstrapSecret: string
  }): Promise<string>
  startServer(options: {
    hostname: string
    port: number
    signal?: AbortSignal
    timeoutMs: number
    serveWebApp: boolean
    localBootstrapSecret: string
  }): Promise<ManagedServer>
  onLocalGatewayReached?(): void
  localGatewayExited(url: string): Promise<boolean>
  onLocalGatewayLost?(outcome: LostLocalGatewayOutcome): void
  onStartupProgress?(
    phase: Extract<
      DesktopStartupProgressPhase,
      "warming_runtime" | "ready" | "error"
    >,
    detail?: string,
  ): void
  logInfo(message: string, data?: LogMetadata): void
  logWarn(message: string, data?: LogMetadata): void
  logError(message: string, data?: LogMetadata): void
}

type StoredServerProfile = {
  id: string
  name: string
  kind: ServerProfileKind
  url: string
  pinned: boolean
  deletable: boolean
  token?: string | null
  authUserId?: string | null
  addresses?: OuterAddress[]
  computer?: OuterComputer | null
}

export type RemoteOuter = {
  readonly id: string
  readonly name: string
  readonly url: string
  readonly addresses: ReadonlyArray<OuterAddress>
  readonly computer: OuterComputer | null
  readonly active: boolean
}

export type SaveRemoteOuterInput = {
  readonly name: string
  readonly url: string
  readonly addresses: ReadonlyArray<OuterAddress>
  readonly computer: OuterComputer | null
}

export type UpdateRemoteOuterInput = {
  readonly id: string
  readonly url?: string
  readonly addresses?: ReadonlyArray<OuterAddress>
  readonly computer?: OuterComputer | null
}

type PersistedServerProfileToken =
  | {
      encrypted: string
    }
  | {
      plaintext: string
      plaintextFallback: true
    }

type ServerSettings = {
  webAppServingEnabled?: boolean
  localPort?: number
  localToken?: string | null
  localAuthMigrationVersion?: number
  serverProfiles?: StoredServerProfile[]
  activeServerID?: string
}

const PersistedServerProfileTokenSchema = Schema.Union([
  Schema.Struct({ encrypted: Schema.String }),
  Schema.Struct({
    plaintext: Schema.String,
    plaintextFallback: Schema.Literal(true),
  }),
])

const RawStoredServerProfileSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["local", "remote"])),
  url: Schema.optional(Schema.String),
  pinned: Schema.optional(Schema.Boolean),
  deletable: Schema.optional(Schema.Boolean),
  token: Schema.optional(
    Schema.Union([
      Schema.String,
      Schema.Null,
      PersistedServerProfileTokenSchema,
    ]),
  ),
  authUserId: Schema.optional(Schema.NullOr(Schema.String)),
  addresses: Schema.optional(Schema.Array(OuterAddressSchema)),
  computer: Schema.optional(Schema.NullOr(OuterComputerSchema)),
})
type RawStoredServerProfile = typeof RawStoredServerProfileSchema.Type

const RawServerSettingsSchema = Schema.Struct({
  developer: Schema.optional(Schema.Json),
  webAppServingEnabled: Schema.optional(Schema.Boolean),
  localPort: Schema.optional(Schema.Number),
  localToken: Schema.optional(Schema.NullOr(Schema.String)),
  localAuthMigrationVersion: Schema.optional(Schema.Number),
  serverProfiles: Schema.optional(Schema.Array(RawStoredServerProfileSchema)),
  activeServerID: Schema.optional(Schema.String),
  menuBarBackgroundModeEnabled: Schema.optional(Schema.Boolean),
  automaticUpdatesEnabled: Schema.optional(Schema.Boolean),
  updateChannel: Schema.optional(Schema.Literals(["latest", "beta", "local"])),
  updateChannelConfiguredByUser: Schema.optional(Schema.Boolean),
  releaseServerAddress: Schema.optional(Schema.String),
})
type RawServerSettings = typeof RawServerSettingsSchema.Type
const decodeRawServerSettingsJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(RawServerSettingsSchema),
)

type DecryptedProfileTokens = ReadonlyMap<string, DecodedRemoteProfileToken>

const noDecryptedProfileTokens: DecryptedProfileTokens = new Map()

interface DecodedRemoteProfileToken {
  readonly token: string | undefined
  readonly needsRewrite: boolean
}

interface NormalizedStoredProfile {
  readonly profile: StoredServerProfile
  readonly needsRemoteTokenRewrite: boolean
}

interface NormalizedProfiles {
  readonly profiles: StoredServerProfile[]
  readonly needsRemoteTokenRewrite: boolean
}

interface NormalizedSettings {
  readonly settings: ServerSettings
  readonly needsRemoteTokenRewrite: boolean
}

type LocalRuntime = {
  managed: boolean
  port: number
  server: ManagedServer
  localBootstrapSecret: string | null
}

const LOCAL_HOSTNAME = "127.0.0.1"
const DEFAULT_LOCAL_PORT = OUTER_GATEWAY_DEFAULT_PORT
const MAX_PORT_ATTEMPTS = 10
const BROWSER_RESTRICTED_PORTS: ReadonlySet<number> = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
])
const START_TIMEOUT_MS = 45_000
const RUNTIME_LEASE_WARMUP_TIMEOUT_MS = 10_000
const RUNTIME_LEASE_WARMUP_RETRY_MS = 250
const LOST_GATEWAY_RESTART_LIMIT = 3
const LOST_GATEWAY_RESTART_WINDOW_MINUTES = 10
const LOST_GATEWAY_RESTART_WINDOW_MS =
  LOST_GATEWAY_RESTART_WINDOW_MINUTES * 60_000
const LOCAL_AUTH_MIGRATION_VERSION = 1
const LOCAL_TOKEN_NAME = "Desktop"
const LOCAL_PROFILE_ID = "local"
const CUSTOM_PROFILE_ID = "custom"

function generateLocalBootstrapSecret(): string {
  return randomBytes(32).toString("base64url")
}

function abortError() {
  const error = new Error("Operation aborted")
  error.name = "AbortError"
  return error
}

async function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw abortError()
  }

  let handleAbort: (() => void) | undefined
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(resolve, ms)
    handleAbort = () => {
      clearTimeout(timeout)
      reject(abortError())
    }

    signal?.addEventListener("abort", handleAbort, { once: true })
    timeout.unref?.()
  }).finally(() => {
    if (handleAbort) {
      signal?.removeEventListener("abort", handleAbort)
    }
  })
}

export const isBrowserRestrictedPort = (port: number) =>
  BROWSER_RESTRICTED_PORTS.has(port)

function isPortInUseError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause)
  return /EADDRINUSE|port (?:\d+ )?is already in use/u.test(message)
}

function normalizeCustomServerUrl(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) {
    throw new Error("Server URL cannot be empty")
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error("Server URL must be a valid URL")
  }

  const protocol = parsed.protocol.toLowerCase()
  if (protocol !== "https:" && protocol !== "http:") {
    throw new Error("Server URL must use http or https")
  }

  if (protocol !== "https:" && !plainHttpAllowedHost(parsed.hostname)) {
    throw new Error(
      "Remote server URLs must use HTTPS, unless they are on this computer or a Tailscale address",
    )
  }

  parsed.hash = ""
  parsed.search = ""
  return parsed.toString().replace(/\/+$/, "")
}

function portFromGatewayUrl(url: string): number | null {
  try {
    const parsed = new URL(url)
    if (parsed.port) {
      const port = Number.parseInt(parsed.port, 10)
      return Number.isFinite(port) && port > 0 ? port : null
    }
    if (parsed.protocol === "http:") return 80
    if (parsed.protocol === "https:") return 443
    return null
  } catch {
    return null
  }
}

type ServerCore = {
  getStatus(): ServerState
  getCachedStatus(): ServerStatus | null
  ensureReady(): Promise<ServerStatus>
  reload(): Promise<ServerStatus>
  refreshActiveAuthToken(): Promise<string>
  refreshLocalAuthToken(): Promise<string>
  setActiveProfileAuthState(input: ActiveProfileAuthStateInput): ServerStatus
  stop(options?: { waitForExit?: boolean }): Promise<void>
  expectLocalGatewayStop(): void
  noticeLocalGatewayUnreachable(origin?: string): Promise<void>
  getCustomServerUrl(): CustomServerUrl
  setCustomServerUrl(url: CustomServerUrl): void
  listProfiles(): ServerProfile[]
  getActiveProfile(): ServerProfile
  setActiveProfile(profileID: string): ServerProfile
  addRemoteProfile(input: CreateRemoteServerProfileInput): ServerProfile
  updateRemoteProfile(input: UpdateRemoteServerProfileInput): ServerProfile
  removeProfile(profileID: string): void
  reorderProfiles(profileIDs: string[]): ServerProfile[]
  remoteOuters(): ReadonlyArray<RemoteOuter>
  saveRemoteOuter(input: SaveRemoteOuterInput): ServerProfile
  updateRemoteOuter(input: UpdateRemoteOuterInput): RemoteOuter
  loadSettings(): Promise<void>
  settingsWritten(): Promise<void>
}

export function createServerCore(deps: ServerCoreDeps): ServerCore {
  let state: ServerState = "idle"
  let starting: Promise<ServerStatus> | undefined
  let startupAbortController: AbortController | undefined
  let stopping: Promise<void> | undefined
  let runtime: LocalRuntime | undefined
  let localGatewayStopExpected = false
  let checkingLostGateway: Promise<void> | undefined
  let lostGatewayRestarts: number[] = []
  let lostGatewayLeftToOwner: LocalRuntime | undefined
  let settingsLoaded = false
  let sealingTokens = false
  let tokensSealed: Promise<void> = Promise.resolve()
  const decryptedByCiphertext = new Map<string, DecodedRemoteProfileToken>()
  const ciphertextByToken = new Map<string, string>()
  const unsealedTokens = new Map<string, string>()

  function getStatus(): ServerState {
    return state
  }

  function getCachedStatus(): ServerStatus | null {
    const settings = readSettings()
    const status = buildStatus(settings)
    const hasCachedAuth =
      Boolean(status.authToken?.trim()) || Boolean(status.authUserId?.trim())
    const hasStoredProfiles = (settings.serverProfiles ?? []).length > 0
    if (!hasCachedAuth && !hasStoredProfiles) {
      return null
    }
    return status
  }

  async function ensureReady(): Promise<ServerStatus> {
    if (state === "ready" && !stopping && !starting)
      return resolveActiveStatus()
    const startedAt = Date.now()
    deps.logInfo("Desktop local server ensure started", {
      state,
      hasRuntime: runtime !== undefined,
      hasStarting: starting !== undefined,
      hasStopping: stopping !== undefined,
    })
    if (stopping) {
      const waitStartedAt = Date.now()
      await stopping
      deps.logInfo("Desktop local server ensure waited for stop", {
        durationMs: Date.now() - waitStartedAt,
      })
    }
    if (starting) return starting
    if (state === "ready") {
      const status = resolveActiveStatus()
      deps.logInfo("Desktop local server ensure reused ready runtime", {
        durationMs: Date.now() - startedAt,
      })
      return status
    }

    const abortController = new AbortController()
    startupAbortController = abortController
    const promise = start({ signal: abortController.signal })
    starting = promise
    state = "starting"

    try {
      const data = await promise
      state = "ready"
      localGatewayStopExpected = false
      deps.onStartupProgress?.("ready")
      deps.logInfo("Desktop local server ensure finished", {
        durationMs: Date.now() - startedAt,
        url: data.url,
      })
      return data
    } catch (error) {
      state = abortController.signal.aborted ? "idle" : "error"
      if (!abortController.signal.aborted) {
        deps.onStartupProgress?.(
          "error",
          error instanceof Error ? error.message : String(error),
        )
      }
      deps.logError("Desktop local server ensure failed", {
        durationMs: Date.now() - startedAt,
        aborted: abortController.signal.aborted,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    } finally {
      if (startupAbortController === abortController) {
        startupAbortController = undefined
      }
      starting = undefined
    }
  }

  async function reload(): Promise<ServerStatus> {
    if (stopping) {
      await stopping
    }
    if (starting) {
      try {
        await starting
      } catch {
        // Keep going and start fresh.
      }
    }

    await stop()
    return ensureReady()
  }

  async function refreshLocalAuthToken(): Promise<string> {
    if (runtime && !runtime.managed) {
      deps.logInfo(
        "detected foreign-managed local Gateway during auth token refresh",
      )
      runtime = undefined
      await ensureLocalRuntime({ attachToRunning: false })
    } else {
      await ensureLocalRuntime()
    }

    const settings = readSettings()
    const localProfile = settings.serverProfiles?.find(
      (item) => item.id === LOCAL_PROFILE_ID,
    )
    const existingToken =
      normalizeToken(localProfile?.token) ?? normalizeToken(settings.localToken)
    const reason = existingToken ? "invalid" : "missing"

    deps.logInfo("re-bootstrapping local auth token", { reason })
    return await bootstrapLocalToken({ force: true, reason })
  }

  async function refreshActiveAuthToken(): Promise<string> {
    const active = resolveActiveProfile(readSettings())
    if (active.kind === "remote") {
      return await refreshRemoteProfileToken(active)
    }
    return await refreshLocalAuthToken()
  }

  function setActiveProfileAuthState(
    input: ActiveProfileAuthStateInput,
  ): ServerStatus {
    const settings = readSettings()
    const active = resolveActiveProfile(settings)
    const nextToken =
      input.token === undefined ? active.token : normalizeToken(input.token)
    const nextAuthUserId =
      input.userId === undefined
        ? active.authUserId
        : normalizeUserId(input.userId)

    const nextProfiles = (settings.serverProfiles ?? []).map((profile) =>
      profile.id === active.id
        ? {
            ...profile,
            token: nextToken,
            authUserId: nextAuthUserId,
          }
        : profile,
    )

    const nextSettings = normalizeSettings({
      input: {
        ...settings,
        localToken:
          active.id === LOCAL_PROFILE_ID
            ? (nextToken ?? null)
            : settings.localToken,
        serverProfiles: nextProfiles,
      },
      decrypted: noDecryptedProfileTokens,
    }).settings

    writeSettings(nextSettings)
    return buildStatus(nextSettings)
  }

  async function stop(options?: { waitForExit?: boolean }): Promise<void> {
    const waitForExit = options?.waitForExit !== false
    if (stopping) {
      if (waitForExit) {
        await stopping
      }
      return
    }

    if (starting) {
      startupAbortController?.abort()
    }

    if (starting && !waitForExit && !runtime) {
      void starting.catch(() => {
        state = "idle"
      })
      return
    }

    stopping = (async () => {
      if (starting) {
        try {
          await starting
        } catch {
          // Startup already failed; nothing left to stop.
        }
      }

      const currentRuntime = runtime
      if (!currentRuntime) {
        state = "idle"
        return
      }

      if (!currentRuntime.managed) {
        runtime = undefined
        state = "idle"
        return
      }

      try {
        await currentRuntime.server.close(options)
      } catch (error) {
        deps.logError("failed to release managed Gateway client handle", {
          error: error instanceof Error ? error.message : String(error),
        })
      } finally {
        if (runtime === currentRuntime) {
          runtime = undefined
        }
        state = "idle"
      }
    })().finally(() => {
      stopping = undefined
    })

    if (waitForExit) {
      await stopping
    }
  }

  function expectLocalGatewayStop(): void {
    localGatewayStopExpected = true
  }

  function lostGatewayIsOurs(origin: string | undefined) {
    if (state !== "ready" || starting || stopping || !runtime) return false
    if (localGatewayStopExpected || runtime === lostGatewayLeftToOwner)
      return false
    return origin === undefined || origin === new URL(runtime.server.url).origin
  }

  async function restartLostLocalGateway(lost: LocalRuntime): Promise<void> {
    const exitedAt = Date.now()
    lostGatewayRestarts = lostGatewayRestarts.filter(
      (at) => exitedAt - at < LOST_GATEWAY_RESTART_WINDOW_MS,
    )
    if (lostGatewayRestarts.length >= LOST_GATEWAY_RESTART_LIMIT) {
      if (runtime === lost) runtime = undefined
      state = "error"
      deps.logError(
        "Desktop local Gateway kept exiting; not starting it again",
        {
          url: lost.server.url,
          restarts: lostGatewayRestarts.length,
          windowMinutes: LOST_GATEWAY_RESTART_WINDOW_MINUTES,
        },
      )
      deps.onLocalGatewayLost?.({
        kind: "gave-up",
        exits: lostGatewayRestarts.length + 1,
        windowMinutes: LOST_GATEWAY_RESTART_WINDOW_MINUTES,
      })
      return
    }
    lostGatewayRestarts.push(exitedAt)
    deps.logWarn("Desktop local Gateway exited without being stopped", {
      url: lost.server.url,
      restart: lostGatewayRestarts.length,
      limit: LOST_GATEWAY_RESTART_LIMIT,
    })
    try {
      const status = await reload()
      deps.logInfo("Desktop local Gateway started again after it exited", {
        url: status.url,
        durationMs: Date.now() - exitedAt,
      })
      deps.onLocalGatewayLost?.({ kind: "restarted" })
    } catch (error) {
      deps.onLocalGatewayLost?.({
        kind: "restart-failed",
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  async function checkLostLocalGateway(origin: string | undefined) {
    const lost = runtime
    if (!lost || !lostGatewayIsOurs(origin)) return
    if (!(await deps.localGatewayExited(lost.server.url))) return
    if (runtime !== lost || !lostGatewayIsOurs(origin)) return
    if (!lost.managed) {
      lostGatewayLeftToOwner = lost
      deps.logInfo("Desktop left the exited local Gateway to its owner", {
        url: lost.server.url,
      })
      deps.onLocalGatewayLost?.({ kind: "left-to-owner" })
      return
    }
    await restartLostLocalGateway(lost)
  }

  function noticeLocalGatewayUnreachable(origin?: string): Promise<void> {
    if (checkingLostGateway) return checkingLostGateway
    if (!lostGatewayIsOurs(origin)) return Promise.resolve()
    const checking = checkLostLocalGateway(origin)
      .catch((error) => {
        deps.logError("Desktop could not check the unreachable local Gateway", {
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        if (checkingLostGateway === checking) checkingLostGateway = undefined
      })
    checkingLostGateway = checking
    return checking
  }

  function getCustomServerUrl(): CustomServerUrl {
    const settings = readSettings()
    const profile = resolveActiveProfile(settings)
    if (profile.kind === "remote") {
      return profile.url
    }
    return null
  }

  function setCustomServerUrl(url: CustomServerUrl): void {
    if (!url) {
      setActiveProfile(LOCAL_PROFILE_ID)
      return
    }

    const normalized = normalizeCustomServerUrl(url)
    const settings = readSettings()
    const existing = settings.serverProfiles?.find(
      (item) => item.id === CUSTOM_PROFILE_ID,
    )
    const urlChanged = existing?.url !== normalized
    const custom: StoredServerProfile = {
      id: CUSTOM_PROFILE_ID,
      name: existing?.name || "Custom Server",
      kind: "remote",
      url: normalized,
      pinned: false,
      deletable: true,
      token: urlChanged ? null : (existing?.token ?? null),
      authUserId: urlChanged ? null : (existing?.authUserId ?? null),
      addresses: urlChanged
        ? [typedAddress(normalized)]
        : (existing?.addresses ?? [typedAddress(normalized)]),
      computer: urlChanged ? null : (existing?.computer ?? null),
    }

    settings.serverProfiles = [
      ...(settings.serverProfiles ?? []).filter(
        (item) => item.id !== CUSTOM_PROFILE_ID,
      ),
      custom,
    ]
    settings.activeServerID = custom.id
    writeSettings(settings)
  }

  function listProfiles(): ServerProfile[] {
    const settings = readSettings()
    return (settings.serverProfiles ?? []).map((profile) =>
      toPublicProfile(profile, settings.activeServerID === profile.id),
    )
  }

  function getActiveProfile(): ServerProfile {
    const settings = readSettings()
    const active = resolveActiveProfile(settings)
    return toPublicProfile(active, true)
  }

  function setActiveProfile(profileID: string): ServerProfile {
    const settings = readSettings()
    const nextActive = settings.serverProfiles?.find(
      (item) => item.id === profileID,
    )
    if (!nextActive) {
      throw new Error(`Server profile ${profileID} not found`)
    }

    settings.activeServerID = nextActive.id
    writeSettings(settings)

    return toPublicProfile(nextActive, true)
  }

  function addRemoteProfile(
    input: CreateRemoteServerProfileInput,
  ): ServerProfile {
    const url = normalizeCustomServerUrl(input.url)
    const token = normalizeToken(input.token)

    const name = input.name?.trim() || displayNameFromUrl(url)
    const settings = readSettings()
    const profile: StoredServerProfile = {
      id: createRemoteProfileID(),
      name,
      kind: "remote",
      url,
      pinned: false,
      deletable: true,
      token,
      addresses: [typedAddress(url)],
      computer: null,
    }

    settings.serverProfiles = [...(settings.serverProfiles ?? []), profile]
    settings.activeServerID = profile.id
    writeSettings(settings)

    return toPublicProfile(profile, true)
  }

  function updateRemoteProfile(
    input: UpdateRemoteServerProfileInput,
  ): ServerProfile {
    const settings = readSettings()
    const profiles = settings.serverProfiles ?? []
    const index = profiles.findIndex((item) => item.id === input.id)
    if (index === -1) {
      throw new Error(`Server profile ${input.id} not found`)
    }

    const current = profiles[index]
    if (current.kind !== "remote") {
      throw new Error("Local profile cannot be updated as remote")
    }

    const nextUrl = input.url
      ? normalizeCustomServerUrl(input.url)
      : current.url
    const nextToken =
      input.token === undefined ? current.token : normalizeToken(input.token)
    const urlChanged = nextUrl !== current.url
    const identityChanged = nextToken !== (current.token ?? null) || urlChanged

    const next: StoredServerProfile = {
      ...current,
      name: input.name?.trim() || current.name,
      url: nextUrl,
      token: nextToken,
      authUserId: identityChanged ? null : (current.authUserId ?? null),
      addresses: urlChanged ? [typedAddress(nextUrl)] : current.addresses,
      computer: urlChanged ? null : (current.computer ?? null),
    }

    profiles[index] = next
    settings.serverProfiles = profiles
    writeSettings(settings)

    return toPublicProfile(next, settings.activeServerID === next.id)
  }

  function removeProfile(profileID: string): void {
    const settings = readSettings()
    const profile = settings.serverProfiles?.find(
      (item) => item.id === profileID,
    )
    if (!profile) {
      throw new Error(`Server profile ${profileID} not found`)
    }

    if (!profile.deletable || profile.id === LOCAL_PROFILE_ID) {
      throw new Error("Local profile cannot be removed")
    }

    settings.serverProfiles = (settings.serverProfiles ?? []).filter(
      (item) => item.id !== profileID,
    )
    if (settings.activeServerID === profileID) {
      settings.activeServerID = LOCAL_PROFILE_ID
    }
    writeSettings(settings)
  }

  function remoteOuters(): ReadonlyArray<RemoteOuter> {
    const settings = readSettings()
    return (settings.serverProfiles ?? []).flatMap((profile) =>
      profile.kind === "remote"
        ? [
            {
              id: profile.id,
              name: profile.name,
              url: profile.url,
              addresses: profile.addresses ?? [],
              computer: profile.computer ?? null,
              active: settings.activeServerID === profile.id,
            },
          ]
        : [],
    )
  }

  function saveRemoteOuter(input: SaveRemoteOuterInput): ServerProfile {
    const settings = readSettings()
    const profiles = settings.serverProfiles ?? []
    const origins = new Set(input.addresses.map((address) => address.url))
    const existing = profiles.find(
      (profile) =>
        profile.kind === "remote" &&
        ((input.computer !== null &&
          profile.computer?.computerId === input.computer.computerId) ||
          (profile.addresses ?? []).some((address) =>
            origins.has(address.url),
          )),
    )
    const profile: StoredServerProfile = {
      id: existing?.id ?? createRemoteProfileID(),
      name: existing?.name ?? input.name,
      kind: "remote",
      url: input.url,
      pinned: false,
      deletable: true,
      token: existing?.token ?? null,
      authUserId: existing?.authUserId ?? null,
      addresses: [...input.addresses],
      computer: input.computer,
    }
    settings.serverProfiles = existing
      ? profiles.map((item) => (item.id === existing.id ? profile : item))
      : [...profiles, profile]
    settings.activeServerID = profile.id
    writeSettings(settings)
    return toPublicProfile(profile, true)
  }

  function updateRemoteOuter(input: UpdateRemoteOuterInput): RemoteOuter {
    const settings = readSettings()
    const profiles = settings.serverProfiles ?? []
    const current = profiles.find(
      (profile) => profile.id === input.id && profile.kind === "remote",
    )
    if (!current) throw new Error(`Server profile ${input.id} not found`)
    const next: StoredServerProfile = {
      ...current,
      url: input.url ?? current.url,
      addresses:
        input.addresses === undefined
          ? current.addresses
          : [...input.addresses],
      computer:
        input.computer === undefined
          ? (current.computer ?? null)
          : input.computer,
    }
    settings.serverProfiles = profiles.map((profile) =>
      profile.id === next.id ? next : profile,
    )
    writeSettings(settings)
    return {
      id: next.id,
      name: next.name,
      url: next.url,
      addresses: next.addresses ?? [],
      computer: next.computer ?? null,
      active: settings.activeServerID === next.id,
    }
  }

  function reorderProfiles(profileIDs: string[]): ServerProfile[] {
    const settings = readSettings()
    const profiles = settings.serverProfiles ?? []
    const byID = new Map(profiles.map((item) => [item.id, item]))
    const ordered: StoredServerProfile[] = []
    const seen = new Set<string>()

    for (const profileID of profileIDs) {
      if (seen.has(profileID)) continue
      const found = byID.get(profileID)
      if (!found) continue
      seen.add(profileID)
      ordered.push(found)
    }

    for (const profile of profiles) {
      if (seen.has(profile.id)) continue
      ordered.push(profile)
    }

    settings.serverProfiles = ordered
    writeSettings(settings)
    return listProfiles()
  }

  async function start(input?: {
    signal?: AbortSignal
  }): Promise<ServerStatus> {
    const startedAt = Date.now()
    const local = await ensureLocalRuntime({ signal: input?.signal })
    deps.logInfo("Desktop local server start stage completed", {
      stage: "ensureLocalRuntime",
      durationMs: Date.now() - startedAt,
      managed: local.managed,
      port: local.port,
      url: local.server.url,
    })
    const settings = readSettings()
    const normalized = syncLocalProfile(settings, local)
    writeSettings(normalized)
    deps.onStartupProgress?.("warming_runtime")
    const warmupStartedAt = Date.now()
    await warmActiveLocalRuntimeLease(normalized, { signal: input?.signal })
    deps.logInfo("Desktop local server start stage completed", {
      stage: "warmActiveLocalRuntimeLease",
      durationMs: Date.now() - warmupStartedAt,
      totalDurationMs: Date.now() - startedAt,
    })
    const readinessStartedAt = Date.now()
    void reconcileActiveAuthState(normalized).catch((error) => {
      deps.logError("Desktop active profile auth reconciliation failed", {
        error: error instanceof Error ? error.message : String(error),
      })
    })
    deps.logInfo("Desktop local server start stage completed", {
      stage: "scheduleActiveLocalUserRuntimeCheck",
      durationMs: Date.now() - readinessStartedAt,
      totalDurationMs: Date.now() - startedAt,
    })
    return buildStatus(normalized)
  }

  async function warmActiveLocalRuntimeLease(
    settings: ServerSettings,
    input?: { signal?: AbortSignal },
  ): Promise<void> {
    const active = resolveActiveProfile(settings)
    const token = normalizeToken(active.token)
    if (active.kind !== "local" || !token) {
      deps.logInfo("Desktop local runtime lease warmup skipped", {
        profileKind: active.kind,
        hasToken: token !== undefined,
      })
      return
    }

    const startedAt = Date.now()
    let attempt = 0
    while (Date.now() - startedAt < RUNTIME_LEASE_WARMUP_TIMEOUT_MS) {
      if (input?.signal?.aborted) {
        throw abortError()
      }

      attempt += 1
      let result: CurrentUserRuntimeProbeResult
      try {
        result = await deps.probeCurrentUserRuntimeLease({
          url: active.url,
          token,
        })
      } catch (error) {
        if (error instanceof OuterContractUpdateRequired) throw error
        result = "not_ready"
        deps.logWarn("Desktop local runtime lease warmup probe failed", {
          attempt,
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
        })
      }

      deps.logInfo("Desktop local runtime lease warmup probe completed", {
        attempt,
        result,
        durationMs: Date.now() - startedAt,
      })

      if (result === "ready" || result === "unauthorized") {
        return
      }

      const remainingMs =
        RUNTIME_LEASE_WARMUP_TIMEOUT_MS - (Date.now() - startedAt)
      if (remainingMs <= 0) {
        break
      }
      await delay(
        Math.min(RUNTIME_LEASE_WARMUP_RETRY_MS, remainingMs),
        input?.signal,
      )
    }

    deps.logWarn("Desktop local runtime lease warmup timed out", {
      durationMs: Date.now() - startedAt,
      timeoutMs: RUNTIME_LEASE_WARMUP_TIMEOUT_MS,
    })
  }

  function resolveActiveStatus(): ServerStatus {
    if (!runtime) {
      throw new Error("Local runtime is unavailable")
    }

    const settings = readSettings()
    const normalized = syncLocalProfile(settings, runtime)
    writeSettings(normalized)
    void reconcileActiveAuthState(normalized).catch((error) => {
      deps.logError("Desktop active profile auth reconciliation failed", {
        error: error instanceof Error ? error.message : String(error),
      })
    })
    return buildStatus(normalized)
  }

  async function ensureLocalRuntime(input?: {
    attachToRunning?: boolean
    signal?: AbortSignal
  }): Promise<LocalRuntime> {
    const startedAt = Date.now()
    if (stopping) {
      await stopping
    }
    if (runtime) {
      deps.logInfo("Desktop local runtime reused", {
        durationMs: Date.now() - startedAt,
        managed: runtime.managed,
        port: runtime.port,
        url: runtime.server.url,
      })
      return runtime
    }

    const attachToRunning = input?.attachToRunning ?? true
    const settings = readSettings()
    const webAppServingEnabled = settings.webAppServingEnabled !== false
    const preferredPort = sanitizePort(settings.localPort) ?? DEFAULT_LOCAL_PORT
    const candidates = candidatePorts(preferredPort)

    if (attachToRunning) {
      // Follow the gateway pointer before probing configured ports.
      const pointerStartedAt = Date.now()
      const pointer = await deps.readGatewayPointer().catch(() => null)
      deps.logInfo("Desktop local runtime gateway pointer read completed", {
        durationMs: Date.now() - pointerStartedAt,
        found: pointer !== null,
        url: pointer?.url,
      })
      const pointerPort = pointer ? portFromGatewayUrl(pointer.url) : null
      if (
        pointer &&
        pointerPort !== null &&
        !BROWSER_RESTRICTED_PORTS.has(pointerPort)
      ) {
        const probeStartedAt = Date.now()
        const pointerReady = await deps.probeReady(pointer.url)
        deps.logInfo("Desktop local runtime gateway pointer probe completed", {
          durationMs: Date.now() - probeStartedAt,
          ready: pointerReady,
          url: pointer.url,
        })
        if (pointerReady) {
          deps.logInfo("attached to running local Gateway", {
            port: pointerPort,
            url: pointer.url,
            discovery: "gateway-pointer",
          })
          const nextRuntime: LocalRuntime = {
            managed: false,
            port: pointerPort,
            server: {
              url: pointer.url,
              async close() {},
            },
            localBootstrapSecret: null,
          }
          runtime = nextRuntime
          writeSettings({
            ...settings,
            localPort: pointerPort,
          })
          deps.logInfo("Desktop local runtime attached", {
            durationMs: Date.now() - startedAt,
            port: pointerPort,
            url: pointer.url,
          })
          deps.onLocalGatewayReached?.()
          return nextRuntime
        }
        deps.logInfo(
          "gateway pointer did not answer; ensuring local Gateway service",
          {
            url: pointer.url,
          },
        )
      }
    }

    const errors: string[] = []
    for (const port of candidates) {
      try {
        const attemptStartedAt = Date.now()
        deps.logInfo("Desktop local Gateway ensure attempt started", {
          port,
          webAppServingEnabled,
        })
        const localBootstrapSecret = generateLocalBootstrapSecret()
        const server = await deps.startServer({
          hostname: LOCAL_HOSTNAME,
          port,
          signal: input?.signal,
          timeoutMs: START_TIMEOUT_MS,
          serveWebApp: webAppServingEnabled,
          localBootstrapSecret,
        })
        deps.logInfo("attached to local Gateway service", {
          port,
          url: server.url,
          durationMs: Date.now() - attemptStartedAt,
          totalDurationMs: Date.now() - startedAt,
        })

        const nextRuntime: LocalRuntime = {
          managed: true,
          port,
          server,
          localBootstrapSecret,
        }
        runtime = nextRuntime
        writeSettings({
          ...settings,
          localPort: port,
        })
        deps.onLocalGatewayReached?.()
        return nextRuntime
      } catch (error) {
        deps.logError("Desktop local Gateway ensure attempt failed", {
          port,
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
        })
        if (isPortInUseError(error)) {
          errors.push(`port ${port} in use`)
          continue
        }

        const message = error instanceof Error ? error.message : String(error)
        throw new Error(
          `Failed to ensure the local Gateway on port ${port}: ${message}`,
          { cause: error },
        )
      }
    }

    throw new Error(`Unable to ensure the local Gateway: ${errors.join(", ")}`)
  }

  async function bootstrapLocalToken(input: {
    force: boolean
    reason: "invalid" | "missing"
  }) {
    const settings = readSettings()
    const localProfile = settings.serverProfiles?.find(
      (item) => item.id === LOCAL_PROFILE_ID,
    )
    const existingToken =
      normalizeToken(localProfile?.token) ?? normalizeToken(settings.localToken)

    if (!input.force && existingToken) {
      return existingToken
    }

    const authUserId = resolveLocalAuthUserId(settings)
    if (!authUserId) {
      throw new Error("No local auth user selected for token refresh")
    }

    const active = resolveActiveProfile(settings)
    const localBootstrapSecret =
      runtime?.managed === true ? runtime.localBootstrapSecret : null
    if (!localBootstrapSecret) {
      throw new Error("Local bootstrap secret is unavailable")
    }
    const token = await deps.createLocalAuthToken({
      url: active.url,
      userId: authUserId,
      name: LOCAL_TOKEN_NAME,
      localBootstrapSecret,
    })

    writeSettings({
      ...settings,
      localToken: token,
      serverProfiles: (settings.serverProfiles ?? []).map((item) =>
        item.id === LOCAL_PROFILE_ID
          ? {
              ...item,
              token,
              authUserId: item.authUserId,
            }
          : item,
      ),
    })
    deps.logInfo("bootstrapped local auth token", { reason: input.reason })
    return token
  }

  function resolveActiveProfile(settings: ServerSettings): StoredServerProfile {
    const profiles = settings.serverProfiles ?? []
    const match = profiles.find((item) => item.id === settings.activeServerID)
    if (match) return match

    const local = profiles.find((item) => item.id === LOCAL_PROFILE_ID)
    if (local) return local

    return defaultLocalProfile(
      buildLocalUrl(settings.localPort ?? DEFAULT_LOCAL_PORT),
    )
  }

  function syncLocalProfile(
    settings: ServerSettings,
    localRuntime: LocalRuntime,
  ): ServerSettings {
    const localURL = localRuntime.server.url
    const profiles = [...(settings.serverProfiles ?? [])]
    const localIndex = profiles.findIndex(
      (item) => item.id === LOCAL_PROFILE_ID,
    )
    const existing = localIndex === -1 ? undefined : profiles[localIndex]

    const local: StoredServerProfile = {
      id: LOCAL_PROFILE_ID,
      name: DEFAULT_LOCAL_SERVER_PROFILE_NAME,
      kind: "local",
      url: localURL,
      pinned: true,
      deletable: false,
      token:
        normalizeToken(existing?.token) ?? normalizeToken(settings.localToken),
      authUserId: normalizeUserId(existing?.authUserId),
    }

    if (localIndex === -1) {
      profiles.unshift(local)
    } else {
      profiles[localIndex] = local
    }

    return {
      ...settings,
      localPort: localRuntime.port,
      localToken: local.token ?? null,
      serverProfiles: profiles,
      activeServerID:
        settings.activeServerID &&
        profiles.some((item) => item.id === settings.activeServerID)
          ? settings.activeServerID
          : LOCAL_PROFILE_ID,
    }
  }

  function buildStatus(settings: ServerSettings): ServerStatus {
    const active = resolveActiveProfile(settings)
    const localURL = runtime?.server.url

    return {
      url: active.kind === "local" ? localURL || active.url : active.url,
      profileID: active.id,
      profileKind: active.kind,
      authToken: normalizeToken(active.token) ?? null,
      authUserId: normalizeUserId(active.authUserId) ?? null,
    }
  }

  function writeLocalAuthState(input: {
    token: string | null
    authUserId?: string | null
  }): ServerSettings {
    const settings = readSettings()
    const nextProfiles = (settings.serverProfiles ?? []).map((profile) =>
      profile.id === LOCAL_PROFILE_ID
        ? {
            ...profile,
            token: normalizeToken(input.token),
            authUserId:
              input.authUserId === undefined
                ? profile.authUserId
                : normalizeUserId(input.authUserId),
          }
        : profile,
    )

    const nextSettings = normalizeSettings({
      input: {
        ...settings,
        localToken: normalizeToken(input.token) ?? null,
        serverProfiles: nextProfiles,
      },
      decrypted: noDecryptedProfileTokens,
    }).settings

    writeSettings(nextSettings)
    return nextSettings
  }

  function writeRemoteProfileAuthState(input: {
    profileID: string
    token: string | null
    authUserId?: string | null
  }): ServerSettings {
    const settings = readSettings()
    const nextProfiles = (settings.serverProfiles ?? []).map((profile) =>
      profile.id === input.profileID && profile.kind === "remote"
        ? {
            ...profile,
            token: normalizeToken(input.token),
            authUserId:
              input.authUserId === undefined
                ? profile.authUserId
                : normalizeUserId(input.authUserId),
          }
        : profile,
    )

    const nextSettings = normalizeSettings({
      input: {
        ...settings,
        serverProfiles: nextProfiles,
      },
      decrypted: noDecryptedProfileTokens,
    }).settings

    writeSettings(nextSettings)
    return nextSettings
  }

  async function refreshRemoteProfileToken(
    profile: StoredServerProfile,
  ): Promise<string> {
    if (profile.kind !== "remote") {
      throw new Error("Remote profile token refresh requires a remote profile")
    }

    const token = normalizeToken(profile.token)
    if (!token) {
      throw new Error("Remote profile token refresh requires a stored token")
    }

    const refreshed = await deps.refreshRemoteAuthToken({
      url: profile.url,
      token,
    })
    const nextToken = normalizeToken(refreshed.token)
    if (!nextToken) {
      throw new Error("Remote profile token refresh returned an empty token")
    }

    writeRemoteProfileAuthState({
      profileID: profile.id,
      token: nextToken,
      authUserId: refreshed.authUserId,
    })
    deps.logInfo("refreshed remote profile auth token", {
      profileID: profile.id,
    })
    return nextToken
  }

  async function reconcileActiveAuthState(
    settings: ServerSettings,
  ): Promise<void> {
    const active = resolveActiveProfile(settings)
    if (active.kind === "remote") {
      await reconcileActiveRemoteAuthState(settings)
      return
    }

    await reconcileActiveLocalAuthState(settings)
  }

  async function reconcileActiveLocalAuthState(
    settings: ServerSettings,
  ): Promise<void> {
    const startedAt = Date.now()
    const active = resolveActiveProfile(settings)
    const token = normalizeToken(active.token)
    const authUserId = normalizeUserId(active.authUserId)

    if (active.kind !== "local" || !token) return

    const probeStartedAt = Date.now()
    const result = await deps.probeCurrentUserRuntimeReady({
      url: active.url,
      token,
    })
    deps.logInfo("Desktop local runtime auth reconciliation probe completed", {
      result,
      durationMs: Date.now() - probeStartedAt,
      totalDurationMs: Date.now() - startedAt,
    })

    if (result !== "unauthorized") {
      return
    }

    if (authUserId) {
      deps.logInfo("re-bootstrapping local auth token after auth probe", {
        reason: "unauthorized",
        userId: authUserId,
      })

      try {
        await bootstrapLocalToken({ force: true, reason: "invalid" })
        return
      } catch (error) {
        deps.logError(
          "failed to re-bootstrap local auth token after auth probe",
          {
            error: error instanceof Error ? error.message : String(error),
            userId: authUserId,
          },
        )
      }
    }

    deps.logInfo("clearing invalid local auth token after auth probe", {
      userId: authUserId ?? null,
    })
    writeLocalAuthState({
      token: null,
      authUserId,
    })
  }

  async function reconcileActiveRemoteAuthState(
    settings: ServerSettings,
  ): Promise<void> {
    const startedAt = Date.now()
    const active = resolveActiveProfile(settings)
    const token = normalizeToken(active.token)

    if (active.kind !== "remote" || !token) {
      deps.logInfo("Desktop remote profile auth reconciliation skipped", {
        durationMs: Date.now() - startedAt,
        profileKind: active.kind,
        hasToken: token !== undefined,
      })
      return
    }

    const probeStartedAt = Date.now()
    const result = await deps.probeCurrentUserRuntimeReady({
      url: active.url,
      token,
    })
    deps.logInfo("Desktop remote profile auth reconciliation probe completed", {
      result,
      durationMs: Date.now() - probeStartedAt,
      totalDurationMs: Date.now() - startedAt,
      profileID: active.id,
    })

    if (result !== "unauthorized") {
      return
    }

    let refreshedToken: string
    try {
      refreshedToken = await refreshRemoteProfileToken(active)
    } catch (error) {
      deps.logError("failed to refresh remote profile auth token", {
        error: error instanceof Error ? error.message : String(error),
        profileID: active.id,
      })
      writeRemoteProfileAuthState({
        profileID: active.id,
        token: null,
        authUserId: null,
      })
      return
    }

    const retryStartedAt = Date.now()
    const retryResult = await deps.probeCurrentUserRuntimeReady({
      url: active.url,
      token: refreshedToken,
    })
    deps.logInfo(
      "Desktop remote profile auth reconciliation retry probe completed",
      {
        result: retryResult,
        durationMs: Date.now() - retryStartedAt,
        totalDurationMs: Date.now() - startedAt,
        profileID: active.id,
      },
    )

    if (retryResult === "unauthorized") {
      deps.logError("refreshed remote profile auth token was unauthorized", {
        profileID: active.id,
      })
      writeRemoteProfileAuthState({
        profileID: active.id,
        token: null,
        authUserId: null,
      })
    }
  }

  function readStoredSettings(): RawServerSettings {
    try {
      if (!deps.fileExists(deps.settingsPath)) return {}
      return decodeRawServerSettingsJson(deps.readFile(deps.settingsPath))
    } catch (error) {
      deps.logError("failed to read desktop settings", {
        error: error instanceof Error ? error.message : String(error),
      })
      return {}
    }
  }

  function rememberCiphertext(ciphertext: string, token: string) {
    decryptedByCiphertext.set(ciphertext, { token, needsRewrite: false })
    ciphertextByToken.set(token, ciphertext)
  }

  const decryptStoredToken = (ciphertext: string) =>
    Effect.tryPromise(() =>
      deps.safeStorage.decryptStringAsync(Buffer.from(ciphertext, "base64")),
    ).pipe(
      Effect.map((decrypted) => {
        const token = normalizeToken(decrypted.result)
        if (token !== undefined && !decrypted.shouldReEncrypt)
          rememberCiphertext(ciphertext, token)
        else
          decryptedByCiphertext.set(ciphertext, {
            token,
            needsRewrite: decrypted.shouldReEncrypt,
          })
      }),
      Effect.catch((error) =>
        Effect.sync(() =>
          deps.logError("failed to decrypt remote server profile token", {
            error: String(error.cause),
          }),
        ),
      ),
    )

  function loadSettings(): Promise<void> {
    return Effect.runPromise(
      Effect.gen(function* () {
        const stored = readStoredSettings()
        yield* Effect.forEach(storedCiphertexts(stored), decryptStoredToken, {
          discard: true,
        })
        settingsLoaded = true
        const normalized = normalizeSettings({
          input: stored,
          decrypted: decryptedByCiphertext,
        })
        if (normalized.needsRemoteTokenRewrite)
          writeSettings(normalized.settings)
      }),
    )
  }

  function withUnsealedTokens(settings: ServerSettings): ServerSettings {
    if (unsealedTokens.size === 0) return settings
    return {
      ...settings,
      serverProfiles: settings.serverProfiles?.map((profile) => {
        const token = unsealedTokens.get(profile.id)
        return profile.kind === "remote" && token !== undefined
          ? { ...profile, token }
          : profile
      }),
    }
  }

  function readSettings(): ServerSettings {
    if (!settingsLoaded)
      deps.logWarn("desktop settings were read before they were loaded")
    return withUnsealedTokens(
      normalizeSettings({
        input: readStoredSettings(),
        decrypted: decryptedByCiphertext,
      }).settings,
    )
  }

  function storedRemoteToken(
    profile: StoredServerProfile,
  ): PersistedServerProfileToken | null {
    const token = normalizeToken(profile.token)
    const ciphertext =
      token === undefined ? undefined : ciphertextByToken.get(token)
    if (token === undefined || ciphertext !== undefined) {
      unsealedTokens.delete(profile.id)
      return ciphertext === undefined ? null : { encrypted: ciphertext }
    }
    unsealedTokens.set(profile.id, token)
    return null
  }

  function writeSettings(settings: ServerSettings) {
    if (!settingsLoaded) {
      deps.logError(
        "desktop settings were not written because they were not loaded yet",
      )
      return
    }
    try {
      const previousStored = readStoredSettings()
      const preservedCiphertexts = new Map<
        string,
        PersistedServerProfileToken
      >()
      for (const existing of previousStored.serverProfiles ?? []) {
        if (
          existing.kind === "remote" &&
          existing.id !== undefined &&
          existing.token !== null &&
          existing.token !== undefined &&
          typeof existing.token === "object" &&
          "encrypted" in existing.token &&
          !decryptedByCiphertext.has(existing.token.encrypted)
        ) {
          preservedCiphertexts.set(existing.id, existing.token)
        }
      }
      const normalized = normalizeSettings({
        input: settings,
        decrypted: noDecryptedProfileTokens,
      }).settings
      deps.writeFile(
        deps.settingsPath,
        JSON.stringify(
          {
            ...normalized,
            serverProfiles: normalized.serverProfiles?.map((profile) => {
              if (profile.kind !== "remote") return profile
              const nextToken = storedRemoteToken(profile)
              return {
                ...profile,
                token:
                  nextToken !== null
                    ? nextToken
                    : (preservedCiphertexts.get(profile.id) ?? null),
              }
            }),
          },
          null,
          2,
        ),
      )
    } catch (error) {
      deps.logError("failed to write desktop settings", {
        error: error instanceof Error ? error.message : String(error),
      })
    }
    if (unsealedTokens.size === 0 || sealingTokens) return
    sealingTokens = true
    tokensSealed = Effect.runPromise(sealTokens(new Map()))
  }

  function settingsWritten(): Promise<void> {
    return tokensSealed
  }

  function sealTokens(attempted: Map<string, string>): Effect.Effect<void> {
    return Effect.suspend(() => {
      const next = [...unsealedTokens].find(
        ([profileID, token]) => attempted.get(profileID) !== token,
      )
      if (next === undefined)
        return Effect.sync(() => {
          sealingTokens = false
        })
      const [profileID, token] = next
      attempted.set(profileID, token)
      return encodeRemoteProfileToken(token).pipe(
        Effect.map((stored) => storeSealedToken(profileID, token, stored)),
        Effect.catch((error) =>
          Effect.sync(() =>
            deps.logError("failed to encrypt remote server profile token", {
              error: String(error.cause),
            }),
          ),
        ),
        Effect.andThen(sealTokens(attempted)),
      )
    })
  }

  function storeSealedToken(
    profileID: string,
    token: string,
    stored: PersistedServerProfileToken,
  ) {
    if (unsealedTokens.get(profileID) !== token) return
    try {
      const current = readStoredSettings()
      deps.writeFile(
        deps.settingsPath,
        JSON.stringify(
          {
            ...current,
            serverProfiles: current.serverProfiles?.map((profile) =>
              profile.id === profileID
                ? { ...profile, token: stored }
                : profile,
            ),
          },
          null,
          2,
        ),
      )
      unsealedTokens.delete(profileID)
    } catch (error) {
      deps.logError("failed to write desktop settings", {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  function encodeRemoteProfileToken(
    token: string,
  ): Effect.Effect<PersistedServerProfileToken, Cause.UnknownError> {
    return Effect.tryPromise(() =>
      deps.safeStorage.isAsyncEncryptionAvailable(),
    ).pipe(
      Effect.flatMap((available) =>
        available
          ? Effect.tryPromise(() =>
              deps.safeStorage.encryptStringAsync(token),
            ).pipe(
              Effect.map((bytes) => {
                const encrypted = Buffer.from(bytes).toString("base64")
                rememberCiphertext(encrypted, token)
                return { encrypted }
              }),
            )
          : Effect.sync((): PersistedServerProfileToken => {
              deps.logWarn(
                "Electron safeStorage unavailable; storing remote server profile token with plaintext fallback",
              )
              return { plaintext: token, plaintextFallback: true }
            }),
      ),
    )
  }

  return {
    getStatus,
    getCachedStatus,
    ensureReady,
    reload,
    refreshActiveAuthToken,
    refreshLocalAuthToken,
    setActiveProfileAuthState,
    stop,
    expectLocalGatewayStop,
    noticeLocalGatewayUnreachable,
    getCustomServerUrl,
    setCustomServerUrl,
    listProfiles,
    getActiveProfile,
    setActiveProfile,
    addRemoteProfile,
    updateRemoteProfile,
    removeProfile,
    reorderProfiles,
    remoteOuters,
    saveRemoteOuter,
    updateRemoteOuter,
    loadSettings,
    settingsWritten,
  }
}

function sanitizePort(port: number | undefined) {
  if (typeof port !== "number") return undefined
  if (!Number.isInteger(port)) return undefined
  if (port < 1 || port > 65535) return undefined
  return port
}

function candidatePorts(preferredPort: number) {
  const result: number[] = []
  const seen = new Set<number>()

  const push = (value: number) => {
    if (seen.has(value) || BROWSER_RESTRICTED_PORTS.has(value)) return
    seen.add(value)
    result.push(value)
  }

  push(preferredPort)
  push(DEFAULT_LOCAL_PORT)

  for (let i = 0; result.length < MAX_PORT_ATTEMPTS; i += 1) {
    push(DEFAULT_LOCAL_PORT + i)
  }

  return result
}

function buildLocalUrl(port: number) {
  return `http://${LOCAL_HOSTNAME}:${port}`
}

function normalizeToken(input: string | null | undefined) {
  const trimmed = input?.trim()
  return trimmed || undefined
}

function normalizeUserId(input: string | null | undefined) {
  const trimmed = input?.trim()
  return trimmed || undefined
}

function resolveLocalAuthUserId(settings: ServerSettings) {
  const localProfile = settings.serverProfiles?.find(
    (item) => item.id === LOCAL_PROFILE_ID,
  )
  return normalizeUserId(localProfile?.authUserId)
}

function defaultLocalProfile(
  url: string,
  token?: string,
  authUserId?: string,
): StoredServerProfile {
  return {
    id: LOCAL_PROFILE_ID,
    name: DEFAULT_LOCAL_SERVER_PROFILE_NAME,
    kind: "local",
    url,
    pinned: true,
    deletable: false,
    token,
    authUserId,
  }
}

function toPublicProfile(
  profile: StoredServerProfile,
  active: boolean,
): ServerProfile {
  return {
    id: profile.id,
    name: profile.name,
    kind: profile.kind,
    url: profile.url,
    pinned: profile.pinned,
    deletable: profile.deletable,
    active,
  }
}

function displayNameFromUrl(url: string) {
  return url.replace(/^https?:\/\//, "")
}

function createRemoteProfileID() {
  return `remote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function typedAddress(url: string): OuterAddress {
  return url.startsWith("https:")
    ? { url, trust: "public-certificate", certificateSha256: null }
    : { url, trust: "none", certificateSha256: null }
}

function normalRemoteAddresses(
  addresses: ReadonlyArray<OuterAddress> | undefined,
) {
  const seen = new Set<string>()
  return (addresses ?? []).flatMap((address) => {
    const normal = normalOuterAddress(address)
    if (normal === undefined || seen.has(normal.url)) return []
    seen.add(normal.url)
    return [normal]
  })
}

function storedCiphertexts(settings: RawServerSettings) {
  return [
    ...new Set(
      (settings.serverProfiles ?? []).flatMap((profile) =>
        profile.token !== null &&
        profile.token !== undefined &&
        !Schema.is(Schema.String)(profile.token) &&
        "encrypted" in profile.token
          ? [profile.token.encrypted]
          : [],
      ),
    ),
  ]
}

function decodeRemoteProfileToken(
  raw: RawStoredServerProfile["token"],
  decrypted: DecryptedProfileTokens,
): DecodedRemoteProfileToken {
  if (Schema.is(Schema.String)(raw)) {
    const token = normalizeToken(raw)
    return { token, needsRewrite: token !== undefined }
  }

  if (raw === null || raw === undefined) {
    return { token: undefined, needsRewrite: false }
  }

  if ("encrypted" in raw) {
    return (
      decrypted.get(raw.encrypted) ?? { token: undefined, needsRewrite: false }
    )
  }

  if (raw.plaintextFallback) {
    return {
      token: normalizeToken(raw.plaintext),
      needsRewrite: false,
    }
  }

  return { token: undefined, needsRewrite: false }
}

function normalizeStoredProfile(
  raw: RawStoredServerProfile,
  decrypted: DecryptedProfileTokens,
): NormalizedStoredProfile | undefined {
  const kind =
    raw.kind === "local"
      ? "local"
      : raw.kind === "remote"
        ? "remote"
        : undefined
  if (!kind) return undefined

  const id = raw.id?.trim() ?? ""
  const name = raw.name?.trim() ?? ""
  const url = raw.url?.trim() ?? ""
  if (!url) return undefined
  const remoteToken =
    kind === "remote"
      ? decodeRemoteProfileToken(raw.token, decrypted)
      : undefined

  return {
    profile: {
      id: id || (kind === "local" ? LOCAL_PROFILE_ID : createRemoteProfileID()),
      name:
        name ||
        (kind === "local"
          ? DEFAULT_LOCAL_SERVER_PROFILE_NAME
          : displayNameFromUrl(url)),
      kind,
      url,
      pinned: raw.pinned ?? kind === "local",
      deletable: raw.deletable ?? kind !== "local",
      token:
        kind === "remote"
          ? remoteToken?.token
          : normalizeToken(
              Schema.is(Schema.String)(raw.token) ? raw.token : undefined,
            ),
      authUserId: normalizeUserId(raw.authUserId ?? undefined),
      ...(kind === "remote"
        ? {
            addresses: raw.addresses === undefined ? [] : [...raw.addresses],
            computer: raw.computer ?? null,
          }
        : {}),
    },
    needsRemoteTokenRewrite: remoteToken?.needsRewrite ?? false,
  }
}

function normalizeProfiles(
  input: ReadonlyArray<RawStoredServerProfile> | undefined,
  localURL: string,
  localToken: string | undefined,
  decrypted: DecryptedProfileTokens,
): NormalizedProfiles {
  const out: StoredServerProfile[] = []
  const seen = new Set<string>()
  let needsRemoteTokenRewrite = false

  if (input !== undefined) {
    for (const raw of input) {
      const normalized = normalizeStoredProfile(raw, decrypted)
      if (!normalized) continue
      const { profile } = normalized
      needsRemoteTokenRewrite ||= normalized.needsRemoteTokenRewrite

      if (profile.kind === "local" || profile.id === LOCAL_PROFILE_ID) {
        if (seen.has(LOCAL_PROFILE_ID)) continue
        seen.add(LOCAL_PROFILE_ID)
        out.push({
          ...defaultLocalProfile(
            localURL,
            profile.token ?? localToken,
            profile.authUserId ?? undefined,
          ),
          name: profile.name || DEFAULT_LOCAL_SERVER_PROFILE_NAME,
        })
        continue
      }

      if (seen.has(profile.id)) continue

      const addresses = normalRemoteAddresses(profile.addresses)
      if (addresses.length === 0) continue
      const url = addresses.some((address) => address.url === profile.url)
        ? profile.url
        : (outerAddressesInOrder(addresses, null)[0]?.url ??
          addresses[0]?.url ??
          profile.url)

      seen.add(profile.id)
      out.push({
        ...profile,
        kind: "remote",
        url,
        pinned: false,
        deletable: true,
        addresses,
        computer: profile.computer ?? null,
      })
    }
  }

  if (!seen.has(LOCAL_PROFILE_ID)) {
    out.unshift(defaultLocalProfile(localURL, localToken))
  }

  return { profiles: out, needsRemoteTokenRewrite }
}

function normalizeSettings(input: {
  input: RawServerSettings | ServerSettings
  decrypted: DecryptedProfileTokens
}): NormalizedSettings {
  const source = input.input
  const webAppServingEnabled = source.webAppServingEnabled !== false
  const localPort = sanitizePort(source.localPort) ?? DEFAULT_LOCAL_PORT
  const localURL = buildLocalUrl(localPort)
  const localAuthMigrationVersion =
    source.localAuthMigrationVersion !== undefined &&
    Number.isFinite(source.localAuthMigrationVersion)
      ? Math.trunc(source.localAuthMigrationVersion)
      : 0
  const nextLocalAuthMigrationVersion = Math.max(
    localAuthMigrationVersion,
    LOCAL_AUTH_MIGRATION_VERSION,
  )
  const localToken = normalizeToken(source.localToken)

  const normalizedProfiles = normalizeProfiles(
    source.serverProfiles,
    localURL,
    localToken,
    input.decrypted,
  )
  const profiles = normalizedProfiles.profiles

  const activeServerID =
    source.activeServerID &&
    profiles.some((item) => item.id === source.activeServerID)
      ? source.activeServerID
      : LOCAL_PROFILE_ID

  const local =
    profiles.find((item) => item.id === LOCAL_PROFILE_ID) ??
    defaultLocalProfile(localURL, localToken)

  return {
    settings: {
      ...source,
      webAppServingEnabled,
      localPort,
      localAuthMigrationVersion: nextLocalAuthMigrationVersion,
      localToken: normalizeToken(local.token) ?? null,
      activeServerID,
      serverProfiles: profiles,
    },
    needsRemoteTokenRewrite: normalizedProfiles.needsRemoteTokenRewrite,
  }
}
