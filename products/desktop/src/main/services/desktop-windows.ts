import {
  DESKTOP_BROWSER_PREVIEW_PARTITION,
  DesktopBrowserPreviewOpenTabEventSchema,
  desktopBrowserPreviewOpenTabChannel,
} from "@outer/client/desktop-shell-contract"
import { Data, Effect, Context as EffectContext, Schema } from "effect"
import type {
  BrowserWindow as BrowserWindowType,
  WebContents as WebContentsType,
  WebPreferences as WebPreferencesType,
} from "electron"
import { BrowserWindow, nativeTheme, shell } from "electron"
import {
  type AppRoute,
  createAppRoutePath,
  defaultAppRoute,
} from "@/shared/desktop-window"
import type {
  DesktopClientRouteDirectiveWindow,
  DesktopClientRouteDirectivesApi,
  DesktopClientRouteDisposition,
} from "./client-route-directives"
import {
  attachWindowStatePersistence,
  getInitialWindowState,
  type WindowStateWindow,
} from "./window-state"
import type { LogMetadata } from "./log"
import { startupPageUrl } from "@main/services/startup-page"
import {
  startupAppearanceArgument,
  startupBackground,
} from "@/shared/startup-appearance"
import { startupAccentArguments } from "@/shared/startup-accent"

const RENDERER_RECOVERY_LIMIT = 3
const RENDERER_CONSOLE_MESSAGE_LIMIT = 8000
const FIRST_LAUNCH_GROW_DELAY_MS = 300

export class DesktopAppUnavailable extends Data.TaggedError(
  "DesktopAppUnavailable",
)<{
  readonly message: string
  readonly detail?: string
  readonly offersDataReset?: boolean
}> {}

type DesktopStatus = {
  readonly message: string
  readonly detail?: string
  readonly offersDataReset: boolean
}

const RESET_DATA_ADDRESS = "outer-desktop:reset-data"

const plainStatus = (message: string): DesktopStatus => ({
  message,
  offersDataReset: false,
})

const sameStatus = (left: DesktopStatus | null, right: DesktopStatus) =>
  left !== null &&
  left.message === right.message &&
  left.detail === right.detail &&
  left.offersDataReset === right.offersDataReset

type OpenRouteOptions = {
  preserveExistingRoute?: boolean
  trustedClientDisposition?: DesktopClientRouteDisposition
}

type DesktopWindowConstructorOptions = ConstructorParameters<
  typeof BrowserWindow
>[0]

interface DesktopWindowPort
  extends DesktopClientRouteDirectiveWindow, WindowStateWindow {
  readonly webContents: DesktopClientRouteDirectiveWindow["webContents"] & {
    readonly id?: number
    readonly getURL: () => string
    readonly once: (event: "did-finish-load", listener: () => void) => void
    readonly on: {
      (
        event: "will-navigate",
        listener: (event: { preventDefault(): void }, url: string) => void,
      ): void
      (
        event: "will-attach-webview",
        listener: (
          event: { preventDefault(): void },
          webPreferences: WebPreferencesType,
          params: Readonly<Record<string, string>>,
        ) => void,
      ): void
      (
        event: "did-attach-webview",
        listener: (
          event: { preventDefault(): void },
          guestWebContents: WebContentsType,
        ) => void,
      ): void
      (
        event: "render-process-gone",
        listener: (
          event: { readonly preventDefault: () => void },
          details: { readonly reason: string; readonly exitCode: number },
        ) => void,
      ): void
      (
        event: "console-message",
        listener: (event: {
          readonly level: "info" | "warning" | "error" | "debug"
          readonly message: string
          readonly sourceId: string
          readonly lineNumber: number
        }) => void,
      ): void
    }
    readonly executeJavaScript: (script: string) => Promise<void>
    readonly reload: () => void
    readonly openDevTools: (
      options: Parameters<BrowserWindowType["webContents"]["openDevTools"]>[0],
    ) => void
    readonly setWindowOpenHandler: (
      handler: Parameters<
        BrowserWindowType["webContents"]["setWindowOpenHandler"]
      >[0],
    ) => void
  }
  readonly close: () => void
  readonly focus: () => void
  readonly isMinimized: () => boolean
  readonly loadURL: (url: string) => void | Promise<void>
  readonly maximize: () => void
  readonly restore: () => void
  readonly setWindowButtonVisibility: (visible: boolean) => void
  readonly setBackgroundColor: (color: string) => void
  readonly show: () => void
}

type DesktopWindowRuntime = {
  readonly createWindow: (
    options: DesktopWindowConstructorOptions,
  ) => DesktopWindowPort
  readonly platform: NodeJS.Platform
  readonly shouldUseDarkColors: () => boolean
  readonly onSystemAppearanceChanged: (listener: () => void) => () => void
  readonly openExternal: (url: string) => Promise<void>
  readonly getInitialWindowState: typeof getInitialWindowState
  readonly attachWindowStatePersistence: (window: DesktopWindowPort) => void
}

export interface DesktopWindowServiceApi {
  readonly openRoute: (
    route?: AppRoute,
    options?: OpenRouteOptions,
  ) => Effect.Effect<DesktopWindowPort>
  readonly closeFocusedWindow: () => Effect.Effect<void>
  readonly closeAllWindows: () => Effect.Effect<void>
  readonly hasOpenWindow: () => boolean
  readonly isAppWebContents: (sender: { readonly id: number }) => boolean
  readonly appOrigin: () => string | null
  readonly reloadApp: () => Effect.Effect<void>
  readonly moveApp: (origin: string, reload: boolean) => Effect.Effect<void>
  readonly showStatus: (message: string) => Effect.Effect<void>
}

class DesktopWindowService extends EffectContext.Service<
  DesktopWindowService,
  DesktopWindowServiceApi
>()("@outer/desktop/DesktopWindowService") {}

type DesktopAppAppearance = "light" | "dark" | "system"

type DesktopWindowServiceInput = {
  preloadPath: string
  browserPreviewGuestPreloadPath?: string
  resolveAppUrl: () => Promise<string>
  appAppearance?: () => Promise<DesktopAppAppearance>
  startupAccent?: () => string | undefined
  openDevTools?: boolean
  routeDirectives: DesktopClientRouteDirectivesApi
  onWindowDidFinishLoad(window: DesktopWindowPort, route: AppRoute): void
  onWindowSetChanged(): void
  logInfo?(message: string, metadata?: LogMetadata): void
  logWarn(message: string, metadata?: LogMetadata): void
  requestDataReset?(): void
  runtime?: Partial<DesktopWindowRuntime>
}

type AppWindowRecord = {
  route: AppRoute
  window: DesktopWindowPort
  status: DesktopStatus | null
}

const splitAppPath = (appPath: string) => {
  const query = appPath.indexOf("?")
  return {
    pathname: query === -1 ? appPath : appPath.slice(0, query),
    search: query === -1 ? "" : appPath.slice(query),
  }
}

const physicalAppPath = (route: AppRoute): string =>
  route.kind === "address-not-found"
    ? "/address-not-found"
    : createAppRoutePath(route)

const clientDispositionForRoute = (
  route: AppRoute,
): DesktopClientRouteDisposition => {
  const path = splitAppPath(physicalAppPath(route))
  return { _tag: "replace-route", ...path }
}

function focusWindow(window: DesktopWindowPort): void {
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function growToFillScreen(window: DesktopWindowPort): void {
  setTimeout(() => {
    if (window.isDestroyed() || window.isMaximized()) return
    window.maximize()
  }, FIRST_LAUNCH_GROW_DELAY_MS)
}

function routeWindow(input: {
  window: DesktopWindowPort
  route: AppRoute
  logWarn(message: string, metadata?: LogMetadata): void
}): Effect.Effect<void> {
  const appPath = physicalAppPath(input.route)
  const script = `window.location.hash = ${JSON.stringify(appPath)}`

  return Effect.tryPromise({
    try: async () => {
      await input.window.webContents.executeJavaScript(script)
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      Effect.sync(() => {
        input.logWarn("failed to route app window", {
          error: cause instanceof Error ? cause : new Error(String(cause)),
          appPath,
        })
      }),
    ),
  )
}

const STATUS_TEXT = { light: "#525252", dark: "#a3a3a3" } as const

const STATUS_BUTTON = {
  light: { text: "#171717", border: "#d4d4d4", hover: "#f5f5f5" },
  dark: { text: "#f5f5f5", border: "#404040", hover: "#262626" },
} as const

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

function statusPageUrl(status: DesktopStatus, drawn: "light" | "dark") {
  const button = STATUS_BUTTON[drawn]
  const detail =
    status.detail === undefined
      ? ""
      : `<p class="detail">${escapeHtml(status.detail)}</p>`
  const reset = status.offersDataReset
    ? `<a class="button" href="${RESET_DATA_ADDRESS}">Reset data…</a>`
    : ""
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>html,body{height:100%;margin:0;color-scheme:${drawn};background:${startupBackground(drawn)};color:${STATUS_TEXT[drawn]};font:13px -apple-system,system-ui,sans-serif;display:flex;flex-direction:column;gap:12px;align-items:center;justify-content:center;box-sizing:border-box;padding:0 48px;text-align:center;line-height:1.5;-webkit-app-region:drag}p{max-width:560px;margin:0}.detail{font-size:12px;opacity:.75;user-select:text;-webkit-app-region:no-drag}.button{margin-top:4px;padding:5px 14px;border:1px solid ${button.border};border-radius:6px;color:${button.text};text-decoration:none;-webkit-app-region:no-drag;cursor:default}.button:hover{background:${button.hover}}</style></head><body><p>${escapeHtml(status.message)}</p>${detail}${reset}</body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(page)}`
}

function appOriginOf(url: string): string | null {
  if (!URL.canParse(url)) return null
  const parsed = new URL(url)
  return parsed.protocol === "http:" || parsed.protocol === "https:"
    ? parsed.origin
    : null
}

function safeExternalUrl(url: string): string | null {
  const trimmed = url.trim()
  if (trimmed.length === 0 || !URL.canParse(trimmed)) return null
  const parsed = new URL(trimmed)
  return parsed.protocol === "http:" ||
    parsed.protocol === "https:" ||
    parsed.protocol === "mailto:"
    ? parsed.toString()
    : null
}

const supersededNavigation = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ERR_ABORTED"

function loadWindow(input: {
  window: DesktopWindowPort
  route: AppRoute
  resolveAppUrl: () => Promise<string>
  drawnAppearance: () => Promise<"light" | "dark">
  onStatus(status: DesktopStatus | null): void
  startupAccent?: () => string | undefined
  onAppOrigin(origin: string): void
  logWarn(message: string, metadata?: LogMetadata): void
}): void {
  const appPath = physicalAppPath(input.route)
  const startupPage = Promise.resolve(
    input.window.loadURL(startupPageUrl(input.startupAccent?.())),
  ).catch(() => undefined)
  void Promise.all([input.resolveAppUrl(), startupPage])
    .then(([appUrl]) => {
      if (!URL.canParse(appUrl)) throw new Error(`Invalid app URL ${appUrl}`)
      const app = new URL(appUrl)
      input.onAppOrigin(app.origin)
      input.onStatus(null)
      return input.window.loadURL(`${app.origin}/${app.search}#${appPath}`)
    })
    .catch((cause) => {
      if (supersededNavigation(cause)) return undefined
      input.logWarn("failed to load the app from the Gateway", {
        error: cause instanceof Error ? cause : new Error(String(cause)),
      })
      const status: DesktopStatus =
        cause instanceof DesktopAppUnavailable
          ? {
              message: cause.message,
              ...(cause.detail === undefined ? {} : { detail: cause.detail }),
              offersDataReset: cause.offersDataReset === true,
            }
          : plainStatus("Outer could not start. Quit and open it again.")
      input.onStatus(status)
      return input
        .drawnAppearance()
        .then((drawn) => input.window.loadURL(statusPageUrl(status, drawn)))
    })
}

const encodeOpenTabEvent = Schema.encodeSync(
  DesktopBrowserPreviewOpenTabEventSchema,
)

function isAllowedBrowserPreviewUrl(
  raw: string,
  currentAppOrigin: string | null,
): boolean {
  const trimmed = raw.trim()
  if (trimmed === "" || trimmed === "about:blank") return true
  if (!URL.canParse(trimmed)) return false
  const parsed = new URL(trimmed)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
  return currentAppOrigin === null || parsed.origin !== currentAppOrigin
}

function installNavigationGuard(input: {
  window: DesktopWindowPort
  appOrigin(): string | null
  browserPreviewGuestPreloadPath?: string
  offersDataReset(): boolean
  openExternal: (url: string) => Promise<void>
  requestDataReset?(): void
  logWarn(message: string, metadata?: LogMetadata): void
}) {
  input.window.webContents.on(
    "will-attach-webview",
    (event, webPreferences, params) => {
      if (
        input.browserPreviewGuestPreloadPath === undefined ||
        params.partition !== DESKTOP_BROWSER_PREVIEW_PARTITION ||
        !isAllowedBrowserPreviewUrl(params.src ?? "", input.appOrigin())
      ) {
        event.preventDefault()
        return
      }
      webPreferences.preload = input.browserPreviewGuestPreloadPath
      webPreferences.sandbox = true
      webPreferences.nodeIntegration = false
      webPreferences.nodeIntegrationInSubFrames = false
      webPreferences.contextIsolation = true
      webPreferences.webSecurity = true
      webPreferences.allowRunningInsecureContent = false
      webPreferences.disableHtmlFullscreenWindowResize = true
    },
  )
  input.window.webContents.on(
    "did-attach-webview",
    (_event, guestWebContents) => {
      guestWebContents.on("will-navigate", (navEvent, url) => {
        if (!isAllowedBrowserPreviewUrl(url, input.appOrigin())) {
          navEvent.preventDefault()
        }
      })
      guestWebContents.setWindowOpenHandler(({ url }) => {
        const host = guestWebContents.hostWebContents
        if (
          url !== "about:blank" &&
          isAllowedBrowserPreviewUrl(url, input.appOrigin()) &&
          host !== null &&
          !host.isDestroyed()
        ) {
          host.send(
            desktopBrowserPreviewOpenTabChannel,
            encodeOpenTabEvent({ url }),
          )
        }
        return { action: "deny" }
      })
    },
  )
  input.window.webContents.on("will-navigate", (event, url) => {
    if (url === RESET_DATA_ADDRESS) {
      event.preventDefault()
      if (input.offersDataReset()) {
        input.requestDataReset?.()
      }
      return
    }
    const origin = appOriginOf(url)
    if (origin !== null && origin === input.appOrigin()) return
    event.preventDefault()
    const externalUrl = safeExternalUrl(url)
    if (externalUrl === null) return
    void input.openExternal(externalUrl).catch((cause) => {
      input.logWarn("failed to open external desktop link", {
        error: cause instanceof Error ? cause : new Error(String(cause)),
        url: externalUrl,
      })
    })
  })
}

function installExternalWindowOpenHandler(input: {
  window: DesktopWindowPort
  logWarn(message: string, metadata?: LogMetadata): void
  openExternal: (url: string) => Promise<void>
}) {
  input.window.webContents.setWindowOpenHandler(({ url }) => {
    const externalUrl = safeExternalUrl(url)
    if (externalUrl !== null) {
      void input.openExternal(externalUrl).catch((cause) => {
        input.logWarn("failed to open external desktop link", {
          error: cause instanceof Error ? cause : new Error(String(cause)),
          url: externalUrl,
        })
      })
    }
    return { action: "deny" }
  })
}

function openDevTools(input: {
  enabled: boolean | undefined
  window: DesktopWindowPort
  logWarn(message: string, metadata?: LogMetadata): void
}) {
  if (!input.enabled) return

  try {
    input.window.webContents.openDevTools({ mode: "detach" })
  } catch (cause) {
    input.logWarn("failed to open app window DevTools", {
      error: cause instanceof Error ? cause : new Error(String(cause)),
    })
  }
}

export function makeDesktopWindowService(input: DesktopWindowServiceInput) {
  return Effect.sync(() => {
    const runtime: DesktopWindowRuntime = {
      createWindow:
        input.runtime?.createWindow ??
        ((options) => new BrowserWindow(options)),
      platform: input.runtime?.platform ?? process.platform,
      shouldUseDarkColors:
        input.runtime?.shouldUseDarkColors ??
        (() => nativeTheme.shouldUseDarkColors),
      onSystemAppearanceChanged:
        input.runtime?.onSystemAppearanceChanged ??
        ((listener) => {
          nativeTheme.on("updated", listener)
          return () => nativeTheme.removeListener("updated", listener)
        }),
      openExternal:
        input.runtime?.openExternal ??
        ((url: string) => shell.openExternal(url)),
      getInitialWindowState:
        input.runtime?.getInitialWindowState ?? getInitialWindowState,
      attachWindowStatePersistence:
        input.runtime?.attachWindowStatePersistence ??
        ((window) => attachWindowStatePersistence(window)),
    }
    let appWindow: AppWindowRecord | undefined
    let appOrigin: string | null = null
    const appAppearance =
      input.appAppearance ??
      (() => Promise.resolve<DesktopAppAppearance>("system"))
    const drawnAppearance = () =>
      appAppearance()
        .catch((): DesktopAppAppearance => "system")
        .then((appearance) =>
          appearance !== "system"
            ? appearance
            : runtime.shouldUseDarkColors()
              ? "dark"
              : "light",
        )

    const createWindow = (
      route: AppRoute,
      directive: DesktopClientRouteDisposition,
    ): DesktopWindowPort => {
      const windowState = runtime.getInitialWindowState()
      const macOSWindowOptions: DesktopWindowConstructorOptions =
        runtime.platform === "darwin"
          ? {
              backgroundColor: "#00000000",
              transparent: true,
              vibrancy: "under-window",
              visualEffectState: "followWindow",
            }
          : {
              backgroundColor: startupBackground(
                runtime.shouldUseDarkColors() ? "dark" : "light",
              ),
              transparent: false,
            }
      const window = runtime.createWindow({
        ...(windowState.x === null || windowState.y === null
          ? {}
          : { x: windowState.x, y: windowState.y }),
        width: windowState.width,
        height: windowState.height,
        ...macOSWindowOptions,
        show: false,
        autoHideMenuBar: runtime.platform === "linux",
        titleBarStyle: "hiddenInset",
        trafficLightPosition: { x: 14, y: 13 },
        webPreferences: {
          additionalArguments: [
            `${startupAppearanceArgument}system`,
            ...startupAccentArguments(input.startupAccent?.()),
          ],
          backgroundThrottling: false,
          preload: input.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webviewTag: input.browserPreviewGuestPreloadPath !== undefined,
        },
      })

      if (windowState.isMaximized) window.maximize()
      let shown = false
      window.on("ready-to-show", () => {
        if (shown || window.isDestroyed()) return
        shown = true
        focusWindow(window)
        if (windowState.firstLaunch) growToFillScreen(window)
      })
      runtime.attachWindowStatePersistence(window)
      const record: AppWindowRecord = { route, window, status: null }
      installExternalWindowOpenHandler({
        window,
        openExternal: runtime.openExternal,
        logWarn: (message, metadata) => input.logWarn(message, metadata),
      })
      installNavigationGuard({
        window,
        appOrigin: () => appOrigin,
        browserPreviewGuestPreloadPath: input.browserPreviewGuestPreloadPath,
        offersDataReset: () => record.status?.offersDataReset === true,
        openExternal: runtime.openExternal,
        requestDataReset: () => input.requestDataReset?.(),
        logWarn: (message, metadata) => input.logWarn(message, metadata),
      })
      if (runtime.platform === "darwin") window.setWindowButtonVisibility(true)
      else {
        const stopFollowingAppearance = runtime.onSystemAppearanceChanged(
          () => {
            if (window.isDestroyed()) return
            window.setBackgroundColor(
              startupBackground(
                runtime.shouldUseDarkColors() ? "dark" : "light",
              ),
            )
          },
        )
        window.on("closed", stopFollowingAppearance)
      }

      const stopRedrawingStatus = runtime.onSystemAppearanceChanged(() => {
        const status = record.status
        if (status === null || window.isDestroyed()) return
        if (!window.webContents.getURL().startsWith("data:")) return
        void drawnAppearance()
          .then((drawn) => window.loadURL(statusPageUrl(status, drawn)))
          .catch(() => undefined)
      })
      window.on("closed", stopRedrawingStatus)
      appWindow = record
      input.routeDirectives.registerWindow(window, directive)

      input.logInfo?.("Desktop renderer load requested", {
        route: route.kind,
      })
      window.webContents.on("console-message", (event) => {
        if (event.level !== "error") return
        input.logWarn("Desktop renderer console error", {
          message: event.message.slice(0, RENDERER_CONSOLE_MESSAGE_LIMIT),
          source: event.sourceId,
          line: event.lineNumber,
        })
      })
      let rendererRecoveries = 0
      window.webContents.on("render-process-gone", (_event, details) => {
        input.logWarn("Desktop window renderer exited", {
          reason: details.reason,
          exitCode: details.exitCode,
          recoveries: rendererRecoveries,
        })
        if (details.reason === "clean-exit" || window.isDestroyed()) return
        if (rendererRecoveries >= RENDERER_RECOVERY_LIMIT) return
        rendererRecoveries += 1
        appOrigin = null
        loadWindow({
          window,
          route: record.route,
          resolveAppUrl: input.resolveAppUrl,
          drawnAppearance,
          onStatus: (status) => {
            record.status = status
          },
          startupAccent: input.startupAccent,
          onAppOrigin: (origin) => {
            appOrigin = origin
          },
          logWarn: (message, metadata) => input.logWarn(message, metadata),
        })
      })
      window.webContents.once("did-finish-load", () => {
        input.onWindowDidFinishLoad(window, record.route)
        openDevTools({
          enabled: input.openDevTools,
          window,
          logWarn: (message, metadata) => input.logWarn(message, metadata),
        })
      })
      loadWindow({
        window,
        route,
        resolveAppUrl: input.resolveAppUrl,
        drawnAppearance,
        onStatus: (status) => {
          record.status = status
        },
        startupAccent: input.startupAccent,
        onAppOrigin: (origin) => {
          appOrigin = origin
        },
        logWarn: (message, metadata) => input.logWarn(message, metadata),
      })

      window.on("closed", () => {
        if (appWindow === record) appWindow = undefined
        input.onWindowSetChanged()
      })

      input.onWindowSetChanged()
      return window
    }

    const service = DesktopWindowService.of({
      openRoute: (requestedRoute, options) =>
        Effect.gen(function* () {
          const route = requestedRoute ?? defaultAppRoute()
          const directive =
            options?.trustedClientDisposition ??
            clientDispositionForRoute(route)
          const record = appWindow
          if (!record || record.window.isDestroyed()) {
            return createWindow(route, directive)
          }

          if (options?.preserveExistingRoute) {
            focusWindow(record.window)
            return record.window
          }

          yield* input.routeDirectives.issue(record.window, directive)
          record.route = route
          focusWindow(record.window)
          yield* routeWindow({
            window: record.window,
            route,
            logWarn: (message, metadata) => input.logWarn(message, metadata),
          })
          return record.window
        }),

      closeFocusedWindow: () =>
        Effect.sync(() => {
          const focused = BrowserWindow.getFocusedWindow?.()
          if (focused && !focused.isDestroyed()) {
            focused.close()
            return
          }
          if (appWindow && !appWindow.window.isDestroyed()) {
            appWindow.window.close()
          }
        }),

      closeAllWindows: () =>
        Effect.sync(() => {
          if (appWindow && !appWindow.window.isDestroyed()) {
            appWindow.window.close()
          }
        }),

      hasOpenWindow: () =>
        Boolean(appWindow && !appWindow.window.isDestroyed()),

      isAppWebContents: (sender) =>
        Boolean(
          appWindow &&
          !appWindow.window.isDestroyed() &&
          appWindow.window.webContents.id === sender.id,
        ),

      appOrigin: () => appOrigin,

      reloadApp: () =>
        Effect.sync(() => {
          const record = appWindow
          if (!record || record.window.isDestroyed()) return
          appOrigin = null
          loadWindow({
            window: record.window,
            route: defaultAppRoute(),
            resolveAppUrl: input.resolveAppUrl,
            drawnAppearance,
            onStatus: (status) => {
              record.status = status
            },
            startupAccent: input.startupAccent,
            onAppOrigin: (origin) => {
              appOrigin = origin
            },
            logWarn: (message, metadata) => input.logWarn(message, metadata),
          })
        }),

      moveApp: (origin, reload) =>
        Effect.sync(() => {
          const record = appWindow
          if (!record || record.window.isDestroyed()) return
          const current = record.window.webContents.getURL()
          const shown =
            URL.canParse(current) && !current.startsWith("data:")
              ? new URL(current)
              : null
          const next = new URL(origin).origin
          if (shown?.origin === next && !reload) return
          appOrigin = next
          record.status = null
          const target = `${next}/${shown?.search ?? ""}${shown?.hash || `#${physicalAppPath(record.route)}`}`
          if (target === current) {
            record.window.webContents.reload()
            return
          }
          void Promise.resolve(record.window.loadURL(target)).catch((cause) => {
            if (supersededNavigation(cause)) return
            input.logWarn("failed to move the app to another address", {
              error: cause instanceof Error ? cause : new Error(String(cause)),
              origin: next,
            })
          })
        }),

      showStatus: (message) =>
        Effect.sync(() => {
          const record = appWindow
          if (!record || record.window.isDestroyed()) return
          const status = plainStatus(message)
          if (
            sameStatus(record.status, status) &&
            record.window.webContents.getURL().startsWith("data:")
          )
            return
          appOrigin = null
          record.status = status
          void drawnAppearance()
            .then((drawn) =>
              record.window.loadURL(statusPageUrl(status, drawn)),
            )
            .catch((cause) => {
              if (supersededNavigation(cause)) return
              input.logWarn("failed to show why the app is unavailable", {
                error:
                  cause instanceof Error ? cause : new Error(String(cause)),
              })
            })
        }),
    })

    return service
  })
}
