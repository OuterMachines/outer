import { desktopMachinePolicy } from "@main/services/machine-policy"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { registerIpcHandlers as registerIpcHandlersLive } from "@main/ipc"
import {
  DESKTOP_DEV_PRODUCT_NAME,
  DESKTOP_PRODUCT_NAME,
} from "@main/services/branding"
import { makeDesktopClientRouteDirectives } from "@main/services/client-route-directives"
import { makeDesktopClientAppearanceEnvironment as makeDesktopClientAppearanceEnvironmentLive } from "@main/services/client-appearance-environment"
import { makeDesktopClientWindowEnvironment as makeDesktopClientWindowEnvironmentLive } from "@main/services/client-window-environment"
import {
  ensureDesktopClientDefaultAppearance,
  makeDesktopClientLocalStateHost as makeDesktopClientLocalStateHostLive,
} from "@main/services/client-local-state-host"
import { makeDesktopClientAppearanceTransferHost as makeDesktopClientAppearanceTransferHostLive } from "@main/services/client-appearance-transfer-host"
import { parseOuterDeepLink } from "@main/services/deep-links"
import { registerLinuxUrlHandler } from "@main/services/linux-desktop-integration"
import { DesktopSettings as DesktopSettingsLive } from "@main/services/desktop-settings"
import {
  DesktopAppUnavailable,
  makeDesktopWindowService,
} from "@main/services/desktop-windows"
import { findGatewayDataRefusal } from "@main/services/gateway-data-refusal"
import { Log as LogLive } from "@main/services/log"
import {
  buildBackgroundApplicationMenuTemplate as buildBackgroundApplicationMenuTemplateLive,
  buildStandardApplicationMenuTemplate as buildStandardApplicationMenuTemplateLive,
  createMenuBarController as createMenuBarControllerLive,
} from "@main/services/menu-bar"
import {
  loadMenuBarRoots as loadMenuBarTasksLive,
  type MenuBarRoot,
} from "@main/services/menu-bar-roots"
import { OuterServer as OuterServerLive } from "@main/services/server"
import { OuterUpdater } from "@main/services/update"
import { DesktopQuitConfirmation } from "@main/services/quit-confirmation"
import type {
  DesktopUpdateChannel,
  DesktopUpdateState,
} from "@/shared/ipc/platform-ipc"
import {
  desktopUpdateChannels,
  isLocalDesktopVersion,
} from "@/shared/update-config"
import type { ComputerReleaseReportInput } from "@outer/gate/contracts/computer-pairing"
import { registerClientAppSettings } from "@main/ipc/client-app-settings"
import { registerClientCreationFolder } from "@main/ipc/client-creation"
import { registerClientMediaMenu } from "@main/ipc/client-media-menu"
import { registerDesktopBrowserPreviewIpc } from "@main/ipc/desktop-browser-preview"
import { registerStartupAccent } from "@main/ipc/startup-accent"
import { makeStartupAccentStore } from "@main/services/startup-accent"
import { makeDesktopAppSettings } from "@main/services/client-app-settings"
import { makeDesktopCommandLine } from "@main/services/command-line"
import {
  makeDesktopDataReset,
  resolveDesktopResetDataPaths,
} from "@main/services/reset-data"
import { resolveDesktopBackendRoots } from "@main/services/server-paths"
import { registerDesktopOuterConnection } from "@main/ipc/outer-connection"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { builtOnTailnetAddress } from "@main/services/built-on-tailnet"
import {
  makeOuterConnection,
  SIGN_IN_COOKIE,
  SIGN_IN_COOKIE_DAYS,
  SIGN_IN_COOKIE_PATH,
} from "@main/services/outer-connection"
import {
  type CertificatePin,
  installCertificatePins,
} from "@main/services/certificate-pins"
import { makeNetworkOptionRoutes } from "@main/services/network-option-routes"
import { makeRemoteOuter } from "@main/services/remote-outer"
import {
  outerFetch,
  useOuterSession,
  useProxyRoutes,
} from "@main/services/session-fetch"
import { signInCookieToken } from "@main/services/sign-in-token"
import type { MenuBarMenuItem } from "@main/services/menu-bar"
import { Cause, Effect, Exit, Layer, Option, Scope, type Types } from "effect"
import { Path } from "effect/Path"
import {
  app as electronApp,
  BrowserWindow as ElectronBrowserWindow,
  dialog,
  Menu as ElectronMenu,
  nativeTheme as electronNativeTheme,
  powerMonitor,
  session as electronSession,
  shell as electronShell,
} from "electron"
import { defaultAppRoute } from "@/shared/desktop-window"
import { ServerIpc } from "@/shared/ipc/server-ipc"

export interface DesktopMainDependencies {
  readonly app?: {
    readonly isPackaged: boolean
    readonly dock?: {
      readonly hide: () => void
      readonly show: () => void | Promise<void>
    }
    readonly getAppPath: () => string
    readonly getPath: (name: string) => string
    readonly getVersion: () => string
    readonly on: (event: string, listener: (...args: any[]) => void) => void
    readonly removeListener: (
      event: "browser-window-created",
      listener: (event: Electron.Event, window: ElectronBrowserWindow) => void,
    ) => void
    readonly quit: () => void
    readonly requestSingleInstanceLock: () => boolean
    readonly setAsDefaultProtocolClient: (...args: any[]) => boolean
    readonly setName: (name: string) => void
    readonly getLoginItemSettings: () => { readonly openAtLogin: boolean }
    readonly setLoginItemSettings: (settings: {
      readonly openAtLogin: boolean
    }) => void
  }
  readonly BrowserWindow?: {
    readonly getAllWindows: () => any[]
  }
  readonly Menu?: {
    readonly buildFromTemplate: (template: any) => any
    readonly setApplicationMenu: (menu: any) => void
  }
  readonly nativeTheme?: Parameters<
    typeof makeDesktopClientAppearanceEnvironmentLive
  >[0]["nativeTheme"]
  readonly registerIpcHandlers?: typeof registerIpcHandlersLive
  readonly makeDesktopClientAppearanceEnvironment?: typeof makeDesktopClientAppearanceEnvironmentLive
  readonly makeDesktopClientWindowEnvironment?: typeof makeDesktopClientWindowEnvironmentLive
  readonly makeDesktopClientLocalStateHost?: typeof makeDesktopClientLocalStateHostLive
  readonly makeDesktopClientAppearanceTransferHost?: typeof makeDesktopClientAppearanceTransferHostLive
  readonly desktopWindowRuntime?: Omit<
    NonNullable<Parameters<typeof makeDesktopWindowService>[0]["runtime"]>,
    "createWindow"
  > & {
    readonly createWindow: (
      options: Parameters<
        NonNullable<
          NonNullable<
            Parameters<typeof makeDesktopWindowService>[0]["runtime"]
          >["createWindow"]
        >
      >[0],
    ) => any
  }
  readonly closeFocusedDesktopWindow?: () => Effect.Effect<void>
  readonly Log?: {
    readonly init: (options: { readonly print: boolean }) => void
    readonly create: (options: { readonly service: string }) => {
      readonly info: (message: string, metadata?: any) => void
      readonly warn: (message: string, metadata?: any) => void
    }
  }
  readonly OuterServer?: Pick<
    typeof OuterServerLive,
    | "addRemoteProfile"
    | "ensureReady"
    | "getNetworkStatus"
    | "getCachedStatus"
    | "getStatus"
    | "listProfiles"
    | "localBootstrapSecret"
    | "noticeLocalGatewayUnreachable"
    | "onLocalGatewayLost"
    | "release"
    | "reportRelease"
    | "setActiveProfile"
    | "readNetworkOptions"
    | "readNetworkOptionProxies"
    | "remoteOuters"
    | "saveRemoteOuter"
    | "updateRemoteOuter"
    | "setNetworkOptionOn"
    | "subscribeNetworkOptions"
    | "setWebAppServingEnabled"
    | "restartForSettings"
    | "startStartupProgressBridge"
    | "prepareForUpdate"
    | "restoreAfterFailedUpdate"
    | "stopForQuit"
    | "stopStartupProgressBridge"
    | "releaseClaimsBeforeSleep"
    | "comeBackAfterWake"
    | "loadSettings"
    | "settingsWritten"
  >
  readonly DesktopSettings?: Pick<
    typeof DesktopSettingsLive,
    | "getMenuBarBackgroundModeEnabled"
    | "setMenuBarBackgroundModeEnabled"
    | "getUpdateChannel"
    | "getReleaseServerAddress"
    | "subscribe"
  >
  readonly buildBackgroundApplicationMenuTemplate?: typeof buildBackgroundApplicationMenuTemplateLive
  readonly buildStandardApplicationMenuTemplate?: typeof buildStandardApplicationMenuTemplateLive
  readonly createMenuBarController?: typeof createMenuBarControllerLive
  readonly loadMenuBarRoots?: typeof loadMenuBarTasksLive
}

declare global {
  var __OUTER_DESKTOP_MAIN_DEPENDENCIES__: DesktopMainDependencies | undefined
}

const UPDATE_CHANNEL_MENU_LABEL = {
  latest: "Stable",
  beta: "Nightly",
  local: "Local",
} satisfies Readonly<Record<DesktopUpdateChannel, string>>

if (process.platform !== "win32") process.umask(process.umask() | 0o022)

const dependencies = globalThis.__OUTER_DESKTOP_MAIN_DEPENDENCIES__ ?? {}
const app: NonNullable<DesktopMainDependencies["app"]> =
  dependencies.app ?? electronApp
const BrowserWindow = dependencies.BrowserWindow ?? ElectronBrowserWindow
const Menu = dependencies.Menu ?? ElectronMenu
const nativeTheme = dependencies.nativeTheme ?? electronNativeTheme
const registerIpcHandlers =
  dependencies.registerIpcHandlers ?? registerIpcHandlersLive
const makeDesktopClientAppearanceEnvironment =
  dependencies.makeDesktopClientAppearanceEnvironment ??
  makeDesktopClientAppearanceEnvironmentLive
const makeDesktopClientWindowEnvironment =
  dependencies.makeDesktopClientWindowEnvironment ??
  makeDesktopClientWindowEnvironmentLive
const makeDesktopClientLocalStateHost =
  dependencies.makeDesktopClientLocalStateHost ??
  makeDesktopClientLocalStateHostLive
const makeDesktopClientAppearanceTransferHost =
  dependencies.makeDesktopClientAppearanceTransferHost ??
  makeDesktopClientAppearanceTransferHostLive
const Log = dependencies.Log ?? LogLive
const OuterServer = dependencies.OuterServer ?? OuterServerLive
const DesktopSettings = dependencies.DesktopSettings ?? DesktopSettingsLive
const buildBackgroundApplicationMenuTemplate =
  dependencies.buildBackgroundApplicationMenuTemplate ??
  buildBackgroundApplicationMenuTemplateLive
const buildStandardApplicationMenuTemplate =
  dependencies.buildStandardApplicationMenuTemplate ??
  buildStandardApplicationMenuTemplateLive
const createMenuBarController =
  dependencies.createMenuBarController ?? createMenuBarControllerLive
const loadMenuBarRoots = dependencies.loadMenuBarRoots ?? loadMenuBarTasksLive

const desktopProductName = app.isPackaged
  ? DESKTOP_PRODUCT_NAME
  : DESKTOP_DEV_PRODUCT_NAME
applyDesktopBranding()

Log.init({ print: !app.isPackaged })

const log = Log.create({ service: "desktop-main" })
const desktopMainStartedAtMs = Date.now()

let menuBarController: ReturnType<typeof createMenuBarController> = null
let appReady = false
let appQuitInProgress = false
let quitShutdownRequested = false
let localStateShutdown: Promise<void> | undefined
let guardedQuitReady = false
let quitConfirmed = false
const pendingDeepLinks: string[] = []
const singleInstanceLockAcquired = app.requestSingleInstanceLock()

if (!singleInstanceLockAcquired) {
  app.quit()
}

const startupMachinePolicy = desktopMachinePolicy()
if (startupMachinePolicy.kind === "refused") {
  void electronApp.whenReady().then(() => {
    dialog.showErrorBox("Outer cannot start", startupMachinePolicy.message)
    electronApp.exit(1)
  })
}

function firstOuterDeepLink(argv: readonly string[]): string | undefined {
  return argv.find((value) => value.startsWith("outer://"))
}

const initialDeepLink = firstOuterDeepLink(process.argv)
if (initialDeepLink) {
  pendingDeepLinks.push(initialDeepLink)
}

function desktopStartupElapsedMs() {
  return Date.now() - desktopMainStartedAtMs
}

const desktopPaths = Effect.runSync(
  Effect.gen(function* () {
    const path = yield* Path
    const desktopApplicationRoot = app.getAppPath()
    return {
      webPreloadPath: path.join(desktopApplicationRoot, "out/preload/web.js"),
      browserPreviewGuestPreloadPath: path.join(
        desktopApplicationRoot,
        "out/preload/browser-preview-guest.js",
      ),
    }
  }).pipe(Effect.provide(NodePath.layer)),
)

const clientRouteDirectives = Effect.runSync(
  makeDesktopClientRouteDirectives({
    windowFromWebContents: (sender) =>
      BrowserWindow.getAllWindows().find(
        (window) => window.webContents === sender,
      ) ?? null,
  }),
)

const clientLocalStateScope = Effect.runSync(Scope.make("sequential"))
const clientAppearanceEnvironment = Effect.runSync(
  Scope.provide(clientLocalStateScope)(
    makeDesktopClientAppearanceEnvironment({ nativeTheme }),
  ),
)
const clientWindowEnvironment = Effect.runSync(
  Scope.provide(clientLocalStateScope)(makeDesktopClientWindowEnvironment),
)
const clientLocalStateHost = Effect.runSync(
  Scope.provide(clientLocalStateScope)(
    makeDesktopClientLocalStateHost({
      rootDirectory: app.getPath("userData"),
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))),
)
const clientAppearanceTransferHost = Effect.runSync(
  Scope.provide(clientLocalStateScope)(
    makeDesktopClientAppearanceTransferHost(),
  ).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))),
)

let acceptingBrowserWindowCreation = true
const onBrowserWindowCreated = (
  _event: Electron.Event,
  window: ElectronBrowserWindow,
) => {
  if (!acceptingBrowserWindowCreation) return
  const replacement = Effect.runSyncExit(
    clientWindowEnvironment.replaceWindow(window),
  )
  if (Exit.isFailure(replacement)) {
    log.warn("Desktop window environment replacement failed", {
      cause: replacement.cause,
    })
  }
}

app.on("browser-window-created", onBrowserWindowCreated)

const closeDesktopPhysicalScope = Effect.uninterruptible(
  Effect.gen(function* () {
    acceptingBrowserWindowCreation = false
    const removed = yield* Effect.exit(
      Effect.sync(() =>
        app.removeListener("browser-window-created", onBrowserWindowCreated),
      ),
    )
    const closed = yield* Effect.exit(
      Scope.close(clientLocalStateScope, Exit.void),
    )
    if (Exit.isFailure(removed) && Exit.isFailure(closed)) {
      return yield* Effect.failCause(Cause.combine(removed.cause, closed.cause))
    }
    if (Exit.isFailure(removed)) return yield* Effect.failCause(removed.cause)
    if (Exit.isFailure(closed)) return yield* Effect.failCause(closed.cause)
    return undefined
  }),
)

function isMac() {
  return process.platform === "darwin"
}

function isBackgroundModeEnabled() {
  return isMac() && DesktopSettings.getMenuBarBackgroundModeEnabled()
}

function runDesktopEffect<A>(effect: Effect.Effect<A>): Promise<A> {
  return Effect.runPromise(effect)
}

function refreshMenuBar() {
  menuBarController?.refresh()
}

function showDock() {
  if (!isMac()) return
  void app.dock?.show()
}

const LOCAL_BOOTSTRAP_SECRET_HEADER = "x-outer-local-bootstrap-secret"
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"])
const FIRST_ACCOUNT_SETUP_PATH = "/gateway/v1/auth/setup/admin"
const SERVED_WEB_APP_PATH = /^\/(?:$|assets\/|s\/)/u
let localGatewayProofOrigin: string | null = null

const provesWindowToLocalGateway = (method: string, pathname: string) =>
  pathname === FIRST_ACCOUNT_SETUP_PATH ||
  (method === "GET" && SERVED_WEB_APP_PATH.test(pathname))

function proveWindowToLocalGateway(appUrl: string) {
  if (OuterServer.localBootstrapSecret() === null || !URL.canParse(appUrl))
    return false
  const app = new URL(appUrl)
  if (!LOOPBACK_HOSTNAMES.has(app.hostname)) return false
  if (localGatewayProofOrigin === app.origin) return true
  localGatewayProofOrigin = app.origin
  const base = `${app.protocol}//${app.hostname}`
  electronSession.defaultSession.webRequest.onBeforeSendHeaders(
    {
      urls: [
        `${base}${FIRST_ACCOUNT_SETUP_PATH}`,
        `${base}/`,
        `${base}/?*`,
        `${base}/assets/*`,
        `${base}/s/*`,
      ],
    },
    (details, callback) => {
      const request = URL.canParse(details.url) ? new URL(details.url) : null
      const secret =
        request?.origin === app.origin &&
        provesWindowToLocalGateway(details.method, request.pathname)
          ? OuterServer.localBootstrapSecret()
          : null
      callback({
        requestHeaders:
          secret === null
            ? details.requestHeaders
            : {
                ...details.requestHeaders,
                [LOCAL_BOOTSTRAP_SECRET_HEADER]: secret,
              },
      })
    },
  )
  return true
}

function keepSignInOnDisk() {
  const cookies = electronSession.defaultSession.cookies
  cookies.on("changed", (_event, cookie) => {
    if (cookie.name !== SIGN_IN_COOKIE) return
    setTimeout(() => {
      void cookies.flushStore().catch((error) => {
        log.warn("failed to save the sign-in cookie", {
          error: error instanceof Error ? error : new Error(String(error)),
        })
      })
    }, 0)
  })
}

const firstAccountOnThisComputer = (url: string) => {
  const app = new URL(url)
  app.search = "?first-account=this-computer"
  return app.href
}

let certificatePinsChanged: Effect.Effect<void> = Effect.void
let certificateRefusedThisRun: (pin: CertificatePin) => boolean = () => false

const writeSignInCookie = async (input: {
  readonly origin: string
  readonly token: string
  readonly secure?: boolean
  readonly path?: string
  readonly expirationDate?: number
}) => {
  const cookies = electronSession.defaultSession.cookies
  const target = new URL(input.origin)
  const cookiePath = input.path ?? SIGN_IN_COOKIE_PATH
  const existing = await cookies.get({ name: SIGN_IN_COOKIE })
  for (const cookie of existing) {
    const domain = cookie.domain?.replace(/^\./u, "")
    if (domain !== target.hostname) continue
    const scheme = cookie.secure ? "https" : "http"
    const existingPath = cookie.path ?? cookiePath
    await cookies.remove(
      `${scheme}://${target.hostname}${existingPath}`,
      SIGN_IN_COOKIE,
    )
  }
  await cookies.set({
    url: input.origin,
    name: SIGN_IN_COOKIE,
    value: input.token,
    path: cookiePath,
    secure: input.secure ?? target.protocol === "https:",
    httpOnly: true,
    sameSite: "strict",
    expirationDate:
      input.expirationDate ??
      Math.floor(Date.now() / 1000) + SIGN_IN_COOKIE_DAYS * 86_400,
  })
  await cookies.flushStore()
}

const signInCookies = {
  read: (origin: string) => signInCookieToken(origin),
  write: (origin: string, token: string | undefined) =>
    Effect.promise(async () => {
      const cookies = electronSession.defaultSession.cookies
      if (token === undefined) {
        await cookies.remove(
          new URL(`${SIGN_IN_COOKIE_PATH}/`, origin).href,
          SIGN_IN_COOKIE,
        )
        await cookies.flushStore()
      } else {
        await writeSignInCookie({ origin, token })
      }
    }),
}

type ShownWindow = {
  readonly origin: string | null
  readonly open: boolean
}

let remoteOuterShown = (): ShownWindow => ({ origin: null, open: false })

let remoteOuterMoved: (
  origin: string,
  reload: boolean,
) => Effect.Effect<void> = () => Effect.void

let remoteOuterUnavailable: (message: string) => Effect.Effect<void> = () =>
  Effect.void

const remoteOuter = Effect.runSync(
  makeRemoteOuter({
    fetch: outerFetch,
    outers: () => OuterServer.remoteOuters(),
    update: (input) => {
      const updated = OuterServer.updateRemoteOuter(input)
      notifyServerProfilesChanged()
      return updated
    },
    signIn: signInCookies,
    pinsChanged: Effect.suspend(() => certificatePinsChanged),
    refusedThisRun: (pin) => certificateRefusedThisRun(pin),
    moveApp: (origin, reload) =>
      Effect.suspend(() => remoteOuterMoved(origin, reload)),
    showUnavailable: (message) =>
      Effect.suspend(() => remoteOuterUnavailable(message)),
    shownOrigin: () => remoteOuterShown().origin,
    windowOpen: () => remoteOuterShown().open,
    logInfo: (message, data) => log.info(message, data),
    logWarn: (message, data) => log.warn(message, data),
  }),
)

let probeSession: () => Electron.Session | null = () => null

const networkOptionRoutes = Effect.runSync(
  makeNetworkOptionRoutes({
    readProxies: OuterServer.readNetworkOptionProxies,
    outers: () => OuterServer.remoteOuters(),
    sessions: () => {
      if (!electronApp.isReady()) return []
      const probe = probeSession()
      return probe === null
        ? [electronSession.defaultSession]
        : [electronSession.defaultSession, probe]
    },
    routesChanged: Effect.sync(() => {
      Effect.runFork(remoteOuter.check)
    }),
    logInfo: (message, data) => log.info(message, data),
    logWarn: (message, data) => log.warn(message, data),
  }),
)

useProxyRoutes({
  routed: networkOptionRoutes.routed,
  login: networkOptionRoutes.login,
})

electronApp.on("login", (event, _webContents, _details, authInfo, callback) => {
  const answer = networkOptionRoutes.login(authInfo)
  if (answer === undefined) return
  event.preventDefault()
  callback(answer.username, answer.password)
})

function watchRemoteOuterConnection() {
  const session = electronSession.defaultSession
  const pins = installCertificatePins({
    pins: remoteOuter.pins,
    presented: (pin) => Effect.runPromise(remoteOuter.recoverPresented(pin)),
  })
  useOuterSession(pins.probe)
  probeSession = pins.probe
  certificatePinsChanged = pins.changed.pipe(
    Effect.andThen(networkOptionRoutes.sync),
  )
  certificateRefusedThisRun = pins.refusedThisRun
  session.webRequest.onErrorOccurred(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    (details) => {
      if (
        details.webContentsId === undefined ||
        details.error === "net::ERR_ABORTED" ||
        !URL.canParse(details.url)
      )
        return
      const failed = new URL(details.url)
      const origin = `${failed.protocol.replace(/^ws/u, "http")}//${failed.host}`
      if (origin === remoteOuter.activeOrigin()) {
        Effect.runFork(remoteOuter.check)
        return
      }
      void OuterServer.noticeLocalGatewayUnreachable(origin)
    },
  )
  Effect.runFork(remoteOuter.watch)
  Effect.runFork(networkOptionRoutes.watch)
}

const desktopDataReset = app.isPackaged
  ? makeDesktopDataReset({
      paths: resolveDesktopResetDataPaths({
        homePath: app.getPath("home"),
        profileRoot: app.getPath("userData"),
        appDataPath: app.getPath("appData"),
        platform: process.platform,
        environment: process.env,
      }),
      stopGateway: OuterServer.prepareForUpdate(),
      restoreGateway: OuterServer.restoreAfterFailedUpdate(),
      logFailure: (error) => log.warn("Outer could not be reset", { error }),
    })
  : ({ unavailable: "development-build" } as const)

const GATEWAY_DATA_REFUSED_SENTENCE =
  "Outer can't open the data on this computer. A different build of Outer made it in a form this build can't update, so it was left as it was."

const GATEWAY_DATA_RESET_SENTENCE =
  " Reset data deletes it and starts Outer like a new install."

async function ensureLocalGatewayReady() {
  try {
    return await OuterServer.ensureReady()
  } catch (error) {
    const refusal = findGatewayDataRefusal(error)
    if (Option.isNone(refusal)) throw error
    const offersDataReset = "request" in desktopDataReset
    throw new DesktopAppUnavailable({
      message: offersDataReset
        ? `${GATEWAY_DATA_REFUSED_SENTENCE}${GATEWAY_DATA_RESET_SENTENCE}`
        : GATEWAY_DATA_REFUSED_SENTENCE,
      detail: refusal.value.message,
      offersDataReset,
    })
  }
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-encoding",
  "content-length",
])

let devRemoteBridgeOrigin: string | undefined
let devRemoteBridgeUrlPromise: Promise<string> | undefined

const ensureDevRemoteBridge = (remoteOrigin: string): Promise<string> => {
  devRemoteBridgeOrigin = remoteOrigin
  if (devRemoteBridgeUrlPromise !== undefined) return devRemoteBridgeUrlPromise
  devRemoteBridgeUrlPromise = new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const origin = devRemoteBridgeOrigin
      if (origin === undefined || req.url === undefined) {
        res.writeHead(503, { "content-type": "text/plain" })
        res.end("No active remote Outer server.")
        return
      }
      const controller = new AbortController()
      res.on("close", () => {
        if (!res.writableEnded) controller.abort()
      })
      const chunks: Array<Buffer> = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        const headers = new Headers()
        for (const [name, value] of Object.entries(req.headers)) {
          if (value === undefined) continue
          const lower = name.toLowerCase()
          if (
            lower === "host" ||
            lower === "x-outer-local-bootstrap-secret" ||
            lower === "priority" ||
            lower === "dnt" ||
            lower === "upgrade-insecure-requests" ||
            lower.startsWith("sec-") ||
            HOP_BY_HOP_HEADERS.has(lower)
          )
            continue
          if (lower === "origin") {
            headers.set(name, origin)
            continue
          }
          if (lower === "referer") {
            try {
              const ref = new URL(
                Array.isArray(value) ? (value[0] ?? "") : value,
              )
              headers.set(name, `${origin}${ref.pathname}${ref.search}`)
            } catch {
              // ignore malformed referer
            }
            continue
          }
          headers.set(name, Array.isArray(value) ? value.join(", ") : value)
        }
        const body =
          chunks.length > 0 && req.method !== "GET" && req.method !== "HEAD"
            ? Buffer.concat(chunks)
            : undefined
        void outerFetch(new URL(req.url!, origin), {
          method: req.method,
          headers,
          body,
          redirect: "manual",
          signal: controller.signal,
        })
          .then(async (upstream) => {
            const responseHeaders: http.OutgoingHttpHeaders = {}
            for (const [name, value] of upstream.headers) {
              if (HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue
              responseHeaders[name] = value
            }
            res.writeHead(upstream.status, responseHeaders)
            if (upstream.body === null) {
              res.end()
              return
            }
            const reader = upstream.body.getReader()
            try {
              for (;;) {
                const { done, value } = await reader.read()
                if (done) break
                if (value !== undefined && !res.writableEnded) {
                  res.write(Buffer.from(value))
                }
              }
            } finally {
              reader.releaseLock()
              if (!res.writableEnded) res.end()
            }
          })
          .catch((error) => {
            if (controller.signal.aborted) return
            if (!res.headersSent) {
              res.writeHead(502, { "content-type": "text/plain" })
            }
            if (!res.writableEnded) {
              res.end(
                `Remote dev gateway error: ${error instanceof Error ? error.message : String(error)}`,
              )
            }
          })
      })
    })
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.unref()
      const address = server.address()
      if (address === null || typeof address !== "object") {
        reject(new Error("Could not bind local dev remote bridge"))
        return
      }
      resolve(`http://127.0.0.1:${address.port}`)
    })
  })
  return devRemoteBridgeUrlPromise
}

const writeDevGatewayTarget = (target: {
  readonly url: string
  readonly remote: boolean
}) => {
  const stateRoot = process.env.OUTER_DESKTOP_STATE_ROOT?.trim()
  if (!stateRoot) return false
  try {
    fs.writeFileSync(
      path.join(stateRoot, "dev-gateway-target.json"),
      `${JSON.stringify(target)}\n`,
      "utf8",
    )
    return true
  } catch {
    return false
  }
}

async function resolveDesktopAppUrl() {
  const developmentAppUrl = process.env.OUTER_DESKTOP_APP_URL?.trim()
  const status = await ensureLocalGatewayReady()
  if (status.profileKind === "remote") {
    const opened = await Effect.runPromise(
      Effect.result(remoteOuter.open(status.profileID)),
    )
    if (opened._tag === "Failure") throw opened.failure
    Effect.runFork(remoteOuter.refresh(status.profileID))
    if (developmentAppUrl) {
      const bridgeUrl = await ensureDevRemoteBridge(opened.success)
      if (writeDevGatewayTarget({ url: bridgeUrl, remote: true })) {
        const token = await Effect.runPromise(
          Effect.orElseSucceed(
            signInCookieToken(opened.success),
            () => undefined,
          ),
        )
        if (token !== undefined) {
          await writeSignInCookie({
            origin: developmentAppUrl,
            token,
            secure: new URL(developmentAppUrl).protocol === "https:",
          })
        }
        return developmentAppUrl
      }
    }
    return opened.success
  }
  if (developmentAppUrl) {
    devRemoteBridgeOrigin = undefined
    writeDevGatewayTarget({ url: status.url, remote: false })
    return firstAccountOnThisComputer(developmentAppUrl)
  }
  if (!proveWindowToLocalGateway(status.url)) return status.url
  return firstAccountOnThisComputer(status.url)
}

const startupAccent = makeStartupAccentStore({
  directory: app.getPath("userData"),
  logWarn: (message, metadata) => log.warn(message, metadata),
})

const desktopWindows = Effect.runSync(
  makeDesktopWindowService({
    preloadPath: desktopPaths.webPreloadPath,
    browserPreviewGuestPreloadPath: desktopPaths.browserPreviewGuestPreloadPath,
    resolveAppUrl: resolveDesktopAppUrl,
    requestDataReset: () => {
      if ("request" in desktopDataReset) desktopDataReset.request()
    },
    appAppearance: () =>
      Effect.runPromise(
        clientLocalStateHost.host.readAppearance.pipe(
          Effect.map((stored) =>
            stored._tag === "present"
              ? stored.document.themeSelection.appearance
              : "system",
          ),
          Effect.orElseSucceed(() => "system" as const),
        ),
      ),
    startupAccent: () => Option.getOrUndefined(startupAccent.read()),
    openDevTools: Boolean(process.env.OUTER_DESKTOP_APP_URL),
    routeDirectives: clientRouteDirectives,
    onWindowDidFinishLoad: (_window, route) => {
      log.info("Desktop window finished loading", {
        elapsedMs: desktopStartupElapsedMs(),
        route: route.kind,
      })
    },
    onWindowSetChanged: () => {
      hideDockIfNeeded()
      syncDesktopChrome()
    },
    logInfo: (message, metadata) => log.info(message, metadata),
    logWarn: (message, metadata) => log.warn(message, metadata),
    runtime: dependencies.desktopWindowRuntime,
  }),
)

function notifyServerProfilesChanged() {
  Effect.runFork(networkOptionRoutes.sync)
  const profiles = OuterServer.listProfiles()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(ServerIpc.profilesChanged, profiles)
    }
  }
  syncDesktopChrome()
}

const isDesktopAppFrame = (event: {
  readonly sender: { readonly id: number; readonly mainFrame: unknown }
  readonly senderFrame: { readonly url: string } | null
}) => {
  const origin = desktopWindows.appOrigin()
  const frame = event.senderFrame
  return (
    origin !== null &&
    frame !== null &&
    desktopWindows.isAppWebContents(event.sender) &&
    frame === event.sender.mainFrame &&
    URL.canParse(frame.url) &&
    new URL(frame.url).origin === origin
  )
}

const isThisComputersGateway = (event: {
  readonly senderFrame: { readonly url: string } | null
}) =>
  event.senderFrame !== null &&
  URL.canParse(event.senderFrame.url) &&
  LOOPBACK_HOSTNAMES.has(new URL(event.senderFrame.url).hostname)

const desktopCommandLine = app.isPackaged
  ? Option.getOrUndefined(
      Effect.runSync(
        makeDesktopCommandLine({
          resourcesPath: process.resourcesPath,
          appImage: process.env.APPIMAGE,
          appImageMount: process.env.APPDIR,
          dataRoot: resolveDesktopBackendRoots({
            channel: "production",
            homePath: app.getPath("home"),
          }).dataRoot,
          home: app.getPath("home"),
          shell:
            process.env.SHELL ??
            (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh"),
          platform: process.platform,
          processPath: process.env.PATH,
        }).pipe(
          Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
        ),
      ),
    )
  : undefined

const logCommandLineFailure =
  (action: string) => (error: { readonly message: string }) =>
    Effect.sync(() =>
      log.warn(`${action} the outer command failed`, { error: error.message }),
    )

const desktopAppSettings = Effect.runSync(
  makeDesktopAppSettings({
    account: { name: "This computer", description: "" },
    // A dev build is the bare Electron binary plus the dev servers `bun run dev`
    // starts, so the system has nothing it could launch on its own at login.
    loginItemUnavailable: !app.isPackaged
      ? "development-build"
      : process.platform === "darwin" || process.platform === "win32"
        ? undefined
        : "unsupported-platform",
    getLoginItem: () => app.getLoginItemSettings().openAtLogin,
    setLoginItem: (openAtLogin) => app.setLoginItemSettings({ openAtLogin }),
    menuBarSupported: isMac(),
    restartGateway: () =>
      OuterServer.restartForSettings().pipe(
        Effect.andThen(desktopWindows.reloadApp()),
      ),
    getMenuBar: DesktopSettings.getMenuBarBackgroundModeEnabled,
    setMenuBar: DesktopSettings.setMenuBarBackgroundModeEnabled,
    updateChannels: desktopUpdateChannels(app.getVersion()),
    getUpdateChannel: DesktopSettings.getUpdateChannel,
    setUpdateChannel: async (channel) => {
      await OuterUpdater.setChannel(channel)
    },
    releaseServer: isLocalDesktopVersion(app.getVersion())
      ? {
          get: DesktopSettings.getReleaseServerAddress,
          set: async (address) => {
            const previous = DesktopSettings.getReleaseServerAddress()
            const saved = await OuterUpdater.setReleaseServerAddress(address)
            if (saved === previous) return
            await Effect.runPromise(
              OuterServer.restartForSettings().pipe(
                Effect.andThen(desktopWindows.reloadApp()),
                Effect.catch((error) =>
                  Effect.sync(() =>
                    log.warn(
                      "The Gateway could not restart to read the new release server's plugins",
                      { error },
                    ),
                  ),
                ),
              ),
            )
          },
        }
      : undefined,
    getUpdateState: OuterUpdater.getState,
    isRestarting: OuterUpdater.isRestarting,
    getAutomaticUpdates: OuterUpdater.getAutomaticUpdatesEnabled,
    setAutomaticUpdates: OuterUpdater.setAutomaticUpdatesEnabled,
    checkForUpdates: () => {
      void OuterUpdater.checkForUpdates().catch((error) =>
        log.warn("Desktop update check failed", { error }),
      )
    },
    installUpdate: () => {
      void OuterUpdater.update().catch((error) =>
        log.warn("Desktop update failed", { error }),
      )
    },
    // The dev Gateway comes from `bun run dev` and has no built web app to
    // serve; `bun run dev:web` serves it instead.
    webAppUnavailable:
      app.isPackaged || !process.env.OUTER_DESKTOP_APP_URL?.trim()
        ? undefined
        : "development-build",
    getWebApp: () => {
      const status = OuterServer.getNetworkStatus()
      return {
        serving: status.webAppServing,
        url: status.webAppServing && status.running ? status.localUrl : null,
      }
    },
    setWebAppServing: async (enabled) => {
      refreshMenuBar()
      try {
        await OuterServer.setWebAppServingEnabled(enabled)
        await OuterServer.ensureReady()
      } finally {
        refreshMenuBar()
      }
    },
    commandLine:
      desktopCommandLine === undefined
        ? undefined
        : {
            state: desktopCommandLine.state,
            install: desktopCommandLine.install.pipe(
              Effect.tapError(logCommandLineFailure("Installing")),
            ),
            remove: desktopCommandLine.remove.pipe(
              Effect.tapError(logCommandLineFailure("Removing")),
            ),
          },
    resetData: desktopDataReset,
  }),
)

remoteOuterMoved = (origin, reload) => desktopWindows.moveApp(origin, reload)
remoteOuterUnavailable = (message) => desktopWindows.showStatus(message)

OuterServer.onLocalGatewayLost((outcome) => {
  refreshMenuBar()
  if (outcome.kind === "restarted") {
    const origin = desktopWindows.appOrigin()
    void runDesktopEffect(
      origin === null
        ? desktopWindows.reloadApp()
        : desktopWindows.moveApp(origin, true),
    )
  } else if (outcome.kind === "gave-up") {
    void runDesktopEffect(
      desktopWindows.showStatus(
        `Outer's Gateway stopped unexpectedly ${outcome.exits} times in ${outcome.windowMinutes} minutes, so Outer did not start it again. Quit Outer and open it again to try once more.`,
      ),
    )
  } else if (outcome.kind === "restart-failed") {
    log.warn("Desktop could not start its Gateway again after it exited", {
      error: outcome.error,
    })
    void runDesktopEffect(
      desktopWindows.showStatus(
        "Outer's Gateway stopped unexpectedly and could not be started again. Quit Outer and open it again.",
      ),
    )
  }
})
remoteOuterShown = () => ({
  origin: desktopWindows.appOrigin(),
  open: desktopWindows.hasOpenWindow(),
})

const outerConnection = makeOuterConnection({
  builtOnTailnetAddress,
  localBootstrapSecret: () => OuterServer.localBootstrapSecret(),
  ownAddresses: () =>
    Object.values(os.networkInterfaces()).flatMap((entries) =>
      (entries ?? []).map((entry) => entry.address),
    ),
  localGatewayUrl: async () =>
    OuterServer.listProfiles().find((profile) => profile.kind === "local")
      ?.url ?? (await OuterServer.ensureReady()).url,
  fetch: outerFetch,
  remoteOuters: () => OuterServer.remoteOuters(),
  withPendingPins: remoteOuter.withPendingPins,
  refreshOuter: remoteOuter.refresh,
  proxyOptions: networkOptionRoutes.proxyOptions,
  withRoute: networkOptionRoutes.withRoute,
  setSignInCookie: async (cookie) => {
    await writeSignInCookie(cookie)
  },
  saveOuter: (input) => {
    const profile = OuterServer.saveRemoteOuter(input)
    notifyServerProfilesChanged()
    return profile.id
  },
  openOuter: () => {
    void runDesktopEffect(desktopWindows.reloadApp())
  },
})

Effect.runSync(
  Scope.provide(clientLocalStateScope)(
    registerDesktopOuterConnection({
      isAppFrame: isDesktopAppFrame,
      connect: outerConnection.connect,
      status: outerConnection.status,
      suggestedAddress: outerConnection.suggestedAddress,
    }),
  ),
)

Effect.runSync(
  Scope.provide(clientLocalStateScope)(
    Effect.all(
      [
        registerClientCreationFolder({
          isAppFrame: isDesktopAppFrame,
          localGateway: isThisComputersGateway,
        }),
        registerClientMediaMenu({ isAppFrame: isDesktopAppFrame }),
        registerDesktopBrowserPreviewIpc({ isAppFrame: isDesktopAppFrame }),
        registerStartupAccent({
          isAppFrame: isDesktopAppFrame,
          store: startupAccent,
        }),
        registerClientAppSettings({
          isAppFrame: isDesktopAppFrame,
          command: desktopAppSettings.command,
          subscribeToChanges: (listener) => {
            const stopUpdates = OuterUpdater.subscribe(listener)
            const stopSettings = DesktopSettings.subscribe(listener)
            return () => {
              stopUpdates()
              stopSettings()
            }
          },
        }),
      ],
      { concurrency: 1, discard: true },
    ),
  ),
)

Effect.runSync(
  Scope.provide(clientLocalStateScope)(
    registerIpcHandlers({
      clientAppearanceTransferHost,
      clientAppearanceEnvironment,
      clientWindowEnvironment,
      clientLocalStateHost,
      clientRouteDirectives,
      desktopWindows,
      isAppFrame: isDesktopAppFrame,
      localGateway: isThisComputersGateway,
      onServerProfilesChanged: notifyServerProfilesChanged,
    }),
  ),
)
OuterServer.startStartupProgressBridge()

function hideDockIfNeeded() {
  if (!isBackgroundModeEnabled()) return
  if (desktopWindows.hasOpenWindow()) return
  app.dock?.hide()
}

function applyDesktopBranding() {
  if (!isMac()) return

  app.setName(desktopProductName)
}

function syncApplicationMenu() {
  const template: MenuBarMenuItem[] = !isMac()
    ? [
        { role: "fileMenu" },
        { role: "editMenu" },
        { role: "viewMenu" },
        { role: "windowMenu" },
      ]
    : isBackgroundModeEnabled()
      ? buildBackgroundApplicationMenuTemplate({
          getServerProfiles: () => OuterServer.listProfiles(),
          productName: desktopProductName,
          onBackgroundApp: enterBackgroundMode,
          onCloseWindow: closeFocusedWindow,
          onOpenServerSettings: openServerSettings,
          onSelectServerProfile: selectServerProfileFromMenu,
          onOpenSettings: openSettings,
        })
      : buildStandardApplicationMenuTemplate({
          getServerProfiles: () => OuterServer.listProfiles(),
          productName: desktopProductName,
          onCloseWindow: closeFocusedWindow,
          onOpenServerSettings: openServerSettings,
          onSelectServerProfile: selectServerProfileFromMenu,
          onOpenSettings: openSettings,
          onQuitApp: quitApplication,
        })

  const runUpdateAction = (action: Effect.Effect<void, Error>) => {
    Effect.runFork(
      action.pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            log.warn("Desktop update action failed", { error }),
          ),
        ),
      ),
    )
  }
  template.push({
    label: "Updates",
    submenu: [
      {
        label: "Check for Updates…",
        click: () => runUpdateAction(OuterUpdater.showUpdateDialog()),
      },
      { type: "separator" },
      ...desktopUpdateChannels(app.getVersion()).map((channel) => ({
        label: UPDATE_CHANNEL_MENU_LABEL[channel],
        type: "radio" as const,
        checked: OuterUpdater.getState().channel === channel,
        click: () =>
          runUpdateAction(
            Effect.tryPromise(() => OuterUpdater.setChannel(channel)).pipe(
              Effect.tap(() => Effect.sync(syncApplicationMenu)),
              Effect.asVoid,
            ),
          ),
      })),
    ],
  })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function syncMenuBarController() {
  if (!isMac()) return

  if (!isBackgroundModeEnabled()) {
    menuBarController?.destroy()
    menuBarController = null
    return
  }

  if (!menuBarController) {
    menuBarController = createMenuBarController({
      platform: process.platform,
      productName: desktopProductName,
      getServerState: () => OuterServer.getStatus(),
      getServerProfiles: () => OuterServer.listProfiles(),
      getNetworkStatus: () => OuterServer.getNetworkStatus(),
      hasOpenWindow: () => desktopWindows.hasOpenWindow(),
      onOpenApp: () => openAppWindow({ preserveExistingRoute: true }),
      onOpenServerSettings: openServerSettings,
      onSelectServerProfile: selectServerProfileFromMenu,
      onStartServer: startLocalServer,
      onDisconnectGateway: disconnectGatewayFromMenuBar,
      onOpenNetworkOptionLink: openNetworkOptionLinkFromMenuBar,
      onSetNetworkOption: (optionId, on) => {
        void runDesktopEffect(OuterServer.setNetworkOptionOn(optionId, on))
      },
      refreshNetworkStatus: () => {
        void runDesktopEffect(OuterServer.readNetworkOptions())
      },
      subscribeNetworkStatus: (listener) =>
        OuterServer.subscribeNetworkOptions(listener),
      onSetWebAppServing: (enabled) =>
        changeNetworkFromMenuBar(() =>
          OuterServer.setWebAppServingEnabled(enabled),
        ),
      onOpenWebApp: openWebAppFromMenuBar,
      onQuitApp: quitApplication,
      loadRoots: async () =>
        await loadMenuBarRoots(await OuterServer.ensureReady(), outerFetch),
      menuServer: () => {
        const status = OuterServer.getCachedStatus()
        return status === null
          ? null
          : [
              OuterServer.getStatus(),
              status.url,
              status.profileID,
              status.authUserId ?? "",
            ].join("\n")
      },
      onOpenRoot: openTaskFromMenuBar,
      onOpenRoots: () => openAppWindow({ preserveExistingRoute: false }),
    })
  }

  menuBarController?.refresh()
}

function syncDesktopChrome() {
  syncApplicationMenu()
  syncMenuBarController()
}

function selectServerProfileFromMenu(profileID: string) {
  try {
    OuterServer.setActiveProfile(profileID)
    notifyServerProfilesChanged()
  } catch (error) {
    log.warn("failed to select server profile from menu", {
      error: error instanceof Error ? error : new Error(String(error)),
      profileID,
    })
    syncDesktopChrome()
  }
}

function startLocalServer() {
  const startedAt = Date.now()
  log.info("Desktop local server ensure requested", {
    elapsedMs: desktopStartupElapsedMs(),
    status: OuterServer.getStatus(),
  })
  refreshMenuBar()
  const startup = OuterServer.ensureReady()
  refreshMenuBar()
  void startup
    .then((status) => {
      log.info("Desktop local server ensure completed", {
        elapsedMs: desktopStartupElapsedMs(),
        durationMs: Date.now() - startedAt,
        url: status.url,
      })
    })
    .catch((error) => {
      log.warn("Desktop local server ensure failed", {
        elapsedMs: desktopStartupElapsedMs(),
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error : new Error(String(error)),
      })
    })
    .finally(() => {
      refreshMenuBar()
    })
}

function openNetworkOptionLinkFromMenuBar(url: string) {
  if (!URL.canParse(url) || !/^https?:$/u.test(new URL(url).protocol)) return
  void electronShell.openExternal(url).catch((error) => {
    log.warn("failed to open a network option's link from the menu bar", {
      error: error instanceof Error ? error : new Error(String(error)),
    })
  })
}

function openWebAppFromMenuBar(url: string) {
  void electronShell.openExternal(url).catch((error) => {
    log.warn("failed to open web app from menu bar", {
      error: error instanceof Error ? error : new Error(String(error)),
    })
  })
}

function changeNetworkFromMenuBar(change: () => Promise<boolean>) {
  refreshMenuBar()
  const changed = change()
    .then(() => OuterServer.ensureReady())
    .catch((error) => {
      log.warn("failed to change network access from menu bar", {
        error: error instanceof Error ? error : new Error(String(error)),
      })
    })
  refreshMenuBar()
  void changed.finally(() => {
    refreshMenuBar()
  })
}

function openAppWindow(options?: { preserveExistingRoute?: boolean }) {
  const startedAt = Date.now()
  const route = defaultAppRoute()
  log.info("Desktop app window open requested", {
    elapsedMs: desktopStartupElapsedMs(),
  })
  showDock()
  void runDesktopEffect(desktopWindows.openRoute(route, options))
    .then(() => {
      log.info("Desktop app window open completed", {
        elapsedMs: desktopStartupElapsedMs(),
        durationMs: Date.now() - startedAt,
      })
    })
    .catch((error) => {
      log.warn("Desktop app window open failed", {
        elapsedMs: desktopStartupElapsedMs(),
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error : new Error(String(error)),
      })
    })
    .finally(() => {
      refreshMenuBar()
      startLocalServer()
    })
}

function openTaskFromMenuBar(taskTree: MenuBarRoot) {
  showDock()
  void runDesktopEffect(
    desktopWindows.openRoute({
      kind: "space-task-detail",
      spaceSlug: taskTree.spaceSlug,
      taskId: taskTree.taskId,
    }),
  )
    .catch((error) => {
      log.warn("failed to open Task from menu bar", {
        error: error instanceof Error ? error : new Error(String(error)),
        taskId: taskTree.taskId,
        spaceSlug: taskTree.spaceSlug,
      })
    })
    .finally(() => {
      refreshMenuBar()
      startLocalServer()
    })
}

function openSettings() {
  showDock()
  void runDesktopEffect(
    desktopWindows.openRoute({ kind: "app-settings" }),
  ).finally(() => {
    refreshMenuBar()
    startLocalServer()
  })
}

function openServerSettings() {
  showDock()
  void runDesktopEffect(
    desktopWindows.openRoute({
      kind: "app-settings",
      section: "servers",
    }),
  ).finally(() => {
    refreshMenuBar()
    startLocalServer()
  })
}

function closeFocusedWindow() {
  const closeWindow =
    dependencies.closeFocusedDesktopWindow?.() ??
    desktopWindows.closeFocusedWindow()
  void runDesktopEffect(closeWindow).finally(() => {
    hideDockIfNeeded()
    syncDesktopChrome()
  })
}

function enterBackgroundMode() {
  if (!isBackgroundModeEnabled()) {
    app.quit()
    return
  }

  void runDesktopEffect(desktopWindows.closeAllWindows()).finally(() => {
    hideDockIfNeeded()
    syncDesktopChrome()
  })
}

function disconnectGatewayFromMenuBar() {
  void runDesktopEffect(desktopWindows.closeAllWindows())
  const releasePromise = OuterServer.release().catch((error) => {
    log.warn("failed to release the local Gateway client handle", {
      error: error instanceof Error ? error : new Error(String(error)),
    })
  })
  void releasePromise.finally(() => {
    hideDockIfNeeded()
    syncDesktopChrome()
  })
}

function quitApplication() {
  app.quit()
}

async function routeDeepLink(
  parsed: NonNullable<ReturnType<typeof parseOuterDeepLink>>,
) {
  showDock()
  startLocalServer()

  await runDesktopEffect(
    desktopWindows.openRoute(parsed, {
      trustedClientDisposition: parsed.trustedClientDisposition,
    }),
  )
}

async function handleOuterDeepLink(rawUrl: string) {
  if (!appReady) {
    pendingDeepLinks.push(rawUrl)
    return
  }

  const parsed = parseOuterDeepLink(rawUrl)
  if (!parsed) {
    log.warn("ignored non-outer deep link", { url: rawUrl })
    return
  }

  await routeDeepLink(parsed).catch((error) => {
    log.warn("failed to route desktop deep link", {
      error: error instanceof Error ? error : new Error(String(error)),
      url: rawUrl,
    })
  })
}

function releaseGatewayClientForQuit() {
  if (quitShutdownRequested) return
  quitShutdownRequested = true
  log.info("Desktop Gateway client-handle release requested for app quit", {
    elapsedMs: desktopStartupElapsedMs(),
    status: OuterServer.getStatus(),
  })
  void OuterServer.release({ waitForExit: false }).catch((error) => {
    log.warn("failed to release the Gateway client handle during app quit", {
      error: error instanceof Error ? error : new Error(String(error)),
    })
  })
}

function registerDeepLinkHandlers() {
  if (process.platform === "linux" && app.isPackaged) {
    void Effect.runPromise(
      registerLinuxUrlHandler(
        {
          packaged: app.isPackaged,
          environment: process.env,
          homePath: app.getPath("home"),
          userDataPath: app.getPath("userData"),
          resourcesPath: process.resourcesPath,
          executablePath: process.execPath,
        },
        (step, cause) =>
          log.warn("Linux URL handler step failed", {
            step,
            cause: Cause.pretty(cause),
          }),
      ).pipe(
        Effect.tap((desktopEntryPath) =>
          Effect.sync(() =>
            log.info("Linux URL handler registered", { desktopEntryPath }),
          ),
        ),
        Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
      ),
    )
  }
  if (
    isMac() &&
    (app.isPackaged || process.env.OUTER_DESKTOP_DEV_APP_BUNDLE_PATH) &&
    !app.setAsDefaultProtocolClient("outer")
  ) {
    log.warn("failed to register Outer deep link protocol handler")
  }
}

app.on("open-url", (event, rawUrl) => {
  event.preventDefault()
  void handleOuterDeepLink(rawUrl)
})

app.on("second-instance", (_event, argv) => {
  if (appQuitInProgress || OuterUpdater.isInstalling()) return
  const rawUrl = firstOuterDeepLink(argv)
  if (rawUrl) {
    void handleOuterDeepLink(rawUrl)
    return
  }

  if (!appReady) {
    return
  }

  log.info("Desktop duplicate launch requested", {
    elapsedMs: desktopStartupElapsedMs(),
  })
  openAppWindow({ preserveExistingRoute: true })
  syncDesktopChrome()
})

const RELEASE_REPORT_INTERVAL_MS = 10_000

const releaseReport = (state: DesktopUpdateState) => {
  const update: Types.Mutable<
    NonNullable<ComputerReleaseReportInput["update"]>
  > = {
    status:
      state.status === "disabled"
        ? "unavailable"
        : state.status === "error"
          ? "failed"
          : state.status,
  }
  const availableVersion = state.downloadedVersion ?? state.availableVersion
  if (availableVersion !== null) update.availableVersion = availableVersion
  if (state.status === "downloading" && state.downloadPercent !== null)
    update.downloadPercent = state.downloadPercent
  return { version: state.currentVersion, update }
}

let installWhenDownloaded = false

const runRequestedUpdate = async () => {
  if (OuterUpdater.getState().status === "downloading") {
    installWhenDownloaded = true
    return
  }
  if (!["available", "downloaded"].includes(OuterUpdater.getState().status))
    await OuterUpdater.checkForUpdates()
  if (["available", "downloaded"].includes(OuterUpdater.getState().status))
    await OuterUpdater.update()
}

const answerRelease = async (
  answer: {
    readonly updateRequested: boolean
    readonly checkRequested: boolean
  } | null,
) => {
  if (answer?.updateRequested) return await runRequestedUpdate()
  if (answer?.checkRequested)
    void OuterUpdater.checkForUpdates().catch((error) =>
      log.warn("Desktop update check failed", { error }),
    )
}

let reportingRelease = false

const reportRelease = () => {
  if (reportingRelease) return
  reportingRelease = true
  void OuterServer.reportRelease(releaseReport(OuterUpdater.getState()))
    .then(answerRelease)
    .catch((error) => {
      log.warn("Desktop release report failed", { error })
      void OuterServer.noticeLocalGatewayUnreachable()
    })
    .finally(() => {
      reportingRelease = false
    })
}

const startReleaseReports = () => {
  OuterUpdater.subscribe((state) => {
    if (installWhenDownloaded && state.status === "downloaded") {
      installWhenDownloaded = false
      void OuterUpdater.update().catch((error) =>
        log.warn("Desktop update failed", { error }),
      )
    }
    reportRelease()
  })
  setInterval(reportRelease, RELEASE_REPORT_INTERVAL_MS).unref()
}

const ALLOWED_DESKTOP_PERMISSIONS = new Set([
  "media",
  "clipboard-sanitized-write",
])

function isAllowedDesktopPermissionOrigin(rawUrl: string | undefined): boolean {
  const origin = desktopWindows.appOrigin()
  if (origin === null || rawUrl === undefined || !URL.canParse(rawUrl)) {
    return false
  }
  return new URL(rawUrl).origin === origin
}

app.on("ready", () => {
  if (!singleInstanceLockAcquired || startupMachinePolicy.kind === "refused") {
    return
  }
  electronSession.defaultSession.setPermissionCheckHandler(
    (_webContents, permission, requestingOrigin) =>
      ALLOWED_DESKTOP_PERMISSIONS.has(permission) &&
      isAllowedDesktopPermissionOrigin(requestingOrigin),
  )
  electronSession.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const origin =
        details.requestingUrl || webContents?.getURL?.() || undefined
      callback(
        ALLOWED_DESKTOP_PERMISSIONS.has(permission) &&
          isAllowedDesktopPermissionOrigin(origin),
      )
    },
  )
  void OuterServer.loadSettings().then(startDesktop, (error) => {
    log.warn("Desktop settings could not be loaded", {
      error: error instanceof Error ? error : new Error(String(error)),
    })
    startDesktop()
  })
})

function startDesktop() {
  log.info("Electron app ready", {
    elapsedMs: desktopStartupElapsedMs(),
  })

  registerDeepLinkHandlers()
  keepSignInOnDisk()
  watchRemoteOuterConnection()

  DesktopSettings.subscribe(() => {
    syncDesktopChrome()
  })

  syncDesktopChrome()
  openAppWindow()
  startReleaseReports()
  powerMonitor.on("suspend", () => {
    void Effect.runPromise(OuterServer.releaseClaimsBeforeSleep())
  })
  powerMonitor.on("resume", () => {
    void Effect.runPromise(OuterServer.comeBackAfterWake())
  })
  if (desktopCommandLine !== undefined)
    void Effect.runPromise(
      desktopCommandLine.ensureLauncher.pipe(
        Effect.catch(logCommandLineFailure("Updating the launcher for")),
      ),
    )
  appReady = true
  for (const rawUrl of pendingDeepLinks.splice(0)) {
    void handleOuterDeepLink(rawUrl)
  }

  void Effect.runPromise(
    ensureDesktopClientDefaultAppearance(clientLocalStateHost).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.sync(() =>
              log.warn("Desktop local appearance initialization failed", {
                cause,
              }),
            ),
      ),
    ),
  )
}

app.on("before-quit", (event) => {
  if (guardedQuitReady) return
  event.preventDefault()
  if (
    !quitConfirmed &&
    localStateShutdown === undefined &&
    !appQuitInProgress &&
    !OuterUpdater.isInstalling()
  ) {
    Effect.runFork(
      DesktopQuitConfirmation.confirm(
        OuterUpdater.getState().status === "downloaded"
          ? "quit-and-install"
          : "quit",
      ).pipe(
        Effect.tap((confirmed) =>
          Effect.sync(() => {
            if (!confirmed) return
            quitConfirmed = true
            app.quit()
          }),
        ),
      ),
    )
    return
  }
  if (localStateShutdown === undefined && !appQuitInProgress) {
    const installOnQuit = OuterUpdater.takeInstallOnQuit()
    if (installOnQuit !== null) {
      void installOnQuit.then(
        (result) => {
          if (!result.accepted || result.state.errorContext === "install")
            app.quit()
        },
        () => app.quit(),
      )
      return
    }
  }
  appQuitInProgress = true
  if (localStateShutdown !== undefined) return
  menuBarController?.destroy()
  OuterServer.stopStartupProgressBridge()
  localStateShutdown = Effect.runPromise(
    OuterServer.stopForQuit().pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.sync(() =>
              log.warn(
                "the local Gateway could not be stopped during app quit",
                {
                  cause,
                },
              ),
            ),
      ),
      Effect.andThen(Effect.sync(releaseGatewayClientForQuit)),
      Effect.andThen(Effect.promise(() => OuterServer.settingsWritten())),
      Effect.andThen(closeDesktopPhysicalScope),
    ),
  )
    .catch((error) => {
      log.warn("failed to close the Desktop local-state host during app quit", {
        error: error instanceof Error ? error : new Error(String(error)),
      })
    })
    .then(() => {
      guardedQuitReady = true
      app.quit()
    })
})

app.on("window-all-closed", () => {
  if (appQuitInProgress) {
    return
  }

  if (process.platform !== "darwin" || !isBackgroundModeEnabled()) {
    app.quit()
    return
  }

  hideDockIfNeeded()
  syncDesktopChrome()
})

app.on("activate", () => {
  openAppWindow({ preserveExistingRoute: true })
  syncDesktopChrome()
})
