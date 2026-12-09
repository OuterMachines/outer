import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import type { OuterClientLocalStateFailure } from "@outer/client/local-state-host"
import {
  resolveStartupAppearance,
  startupAppearanceArgument,
  startupBackground,
} from "@/shared/startup-appearance"
import { registerClientAppearanceEnvironmentIpc } from "@main/ipc/client-appearance-environment"
import { registerClientAppearanceTransferHostIpc } from "@main/ipc/client-appearance-transfer-host"
import { registerClientLocalStateHostIpc } from "@main/ipc/client-local-state-host"
import { registerClientWindowEnvironmentIpc } from "@main/ipc/client-window-environment"
import {
  makeDesktopClientAppearanceEnvironment,
  type DesktopNativeThemeSource,
} from "@main/services/client-appearance-environment"
import { makeDesktopClientAppearanceTransferHost } from "@main/services/client-appearance-transfer-host"
import {
  ensureDesktopClientDefaultAppearance,
  makeDesktopClientLocalStateHost,
} from "@main/services/client-local-state-host"
import { makeDesktopClientWindowEnvironment } from "@main/services/client-window-environment"
import {
  attachWindowStatePersistence,
  getInitialWindowState,
  type WindowStateWindow,
} from "@main/services/window-state"
import { Cause, Effect, Layer } from "effect"
import type {
  BrowserWindowConstructorOptions,
  IpcMain,
  WebContents,
} from "electron"

export interface DesktopClientPhysicalMainWindow {
  readonly close: () => void
  readonly getNormalBounds: WindowStateWindow["getNormalBounds"]
  readonly isDestroyed: () => boolean
  readonly isFocused: () => boolean
  readonly isMaximized: () => boolean
  readonly isMinimized: () => boolean
  readonly isVisible: () => boolean
  readonly loadFile: (filePath: string) => Promise<void>
  readonly loadURL: (url: string) => Promise<void>
  readonly maximize: () => void
  readonly on: (
    event: string,
    listener: () => void,
  ) => DesktopClientPhysicalMainWindow
  readonly removeListener: (
    event: string,
    listener: () => void,
  ) => DesktopClientPhysicalMainWindow
  readonly show: () => void
  readonly webContents: Pick<WebContents, "id" | "reload">
}

interface DesktopClientPhysicalMainInput {
  readonly createWindow: (
    options: BrowserWindowConstructorOptions,
  ) => DesktopClientPhysicalMainWindow
  readonly ipcMain: Pick<
    IpcMain,
    "handle" | "on" | "removeHandler" | "removeListener"
  >
  readonly nativeTheme: DesktopNativeThemeSource
  readonly preloadPath: string
  readonly rootDirectory: string
  readonly iconPath?: string
  readonly productName: string
  readonly platform: NodeJS.Platform
  readonly registerPlatformIpc: () => void
  readonly getInitialWindowState?: typeof getInitialWindowState
  readonly attachWindowStatePersistence?: typeof attachWindowStatePersistence
}

export type DesktopClientPhysicalMainFailure = OuterClientLocalStateFailure

export const acquireDesktopClientPhysicalMain = (
  input: DesktopClientPhysicalMainInput,
) =>
  Effect.gen(function* () {
    const clientAppearanceEnvironment =
      yield* makeDesktopClientAppearanceEnvironment({
        nativeTheme: input.nativeTheme,
      })
    const clientWindowEnvironment = yield* makeDesktopClientWindowEnvironment
    const clientLocalStateHost = yield* makeDesktopClientLocalStateHost({
      rootDirectory: input.rootDirectory,
    }).pipe(
      Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
    )
    const clientAppearanceTransferHost =
      yield* makeDesktopClientAppearanceTransferHost().pipe(
        Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
      )
    const storedAppearance =
      yield* ensureDesktopClientDefaultAppearance(clientLocalStateHost)
    const startupAppearance = resolveStartupAppearance(
      storedAppearance,
      input.nativeTheme.shouldUseDarkColors,
    )
    yield* Effect.sync(input.registerPlatformIpc)
    const windowState = (input.getInitialWindowState ?? getInitialWindowState)()
    const nativeMaterial =
      input.platform === "darwin"
        ? {
            backgroundColor: "#00000000",
            transparent: true,
            vibrancy: "under-window" as const,
            visualEffectState: "followWindow" as const,
            trafficLightPosition: { x: 14, y: 13 },
          }
        : {
            backgroundColor: startupBackground(startupAppearance),
            transparent: false,
          }
    const windowOptions: BrowserWindowConstructorOptions = {
      width: windowState.width,
      height: windowState.height,
      show: false,
      ...nativeMaterial,
      title: input.productName,
      titleBarStyle: input.platform === "darwin" ? "hiddenInset" : "hidden",
      webPreferences: {
        additionalArguments: [
          `${startupAppearanceArgument}${startupAppearance}`,
        ],
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        preload: input.preloadPath,
        sandbox: true,
      },
    }
    if (windowState.x !== null && windowState.y !== null) {
      windowOptions.x = windowState.x
      windowOptions.y = windowState.y
    }
    if (input.iconPath !== undefined) windowOptions.icon = input.iconPath
    const window = input.createWindow(windowOptions)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (!window.isDestroyed()) window.close()
      }),
    )
    if (windowState.isMaximized) {
      yield* Effect.sync(() => window.maximize())
    }
    yield* Effect.sync(() =>
      (input.attachWindowStatePersistence ?? attachWindowStatePersistence)(
        window,
      ),
    )
    yield* clientWindowEnvironment.replaceWindow(window)
    yield* registerClientAppearanceTransferHostIpc(
      clientAppearanceTransferHost,
      { ipcMain: input.ipcMain },
    )
    yield* registerClientLocalStateHostIpc(clientLocalStateHost, {
      ipcMain: input.ipcMain,
    })
    yield* registerClientAppearanceEnvironmentIpc(clientAppearanceEnvironment, {
      ipcMain: input.ipcMain,
    })
    yield* registerClientWindowEnvironmentIpc(clientWindowEnvironment, {
      ipcMain: input.ipcMain,
      windowFromWebContents: (sender) =>
        !window.isDestroyed() && window.webContents.id === sender.id
          ? window
          : null,
    })
    return window
  })

export const loadDesktopClientPhysicalMainWindow = (input: {
  readonly window: DesktopClientPhysicalMainWindow
  readonly rendererDevelopmentUrl?: string
  readonly rendererDevelopmentPath: string
  readonly rendererHtmlPath: string
}) =>
  Effect.callback<void>((resume) => {
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      input.window.removeListener("ready-to-show", ready)
      input.window.removeListener("closed", closed)
      resume(Effect.void)
    }
    const ready = () => {
      if (!input.window.isDestroyed()) input.window.show()
      settle()
    }
    const closed = () => settle()
    input.window.on("ready-to-show", ready)
    input.window.on("closed", closed)
    const rendererDevelopmentUrl = input.rendererDevelopmentUrl?.trim()
    const loading =
      rendererDevelopmentUrl && rendererDevelopmentUrl.length > 0
        ? input.window.loadURL(
            new URL(input.rendererDevelopmentPath, rendererDevelopmentUrl).href,
          )
        : input.window.loadFile(input.rendererHtmlPath)
    void loading.catch((cause) => {
      input.window.removeListener("ready-to-show", ready)
      input.window.removeListener("closed", closed)
      if (settled) return
      settled = true
      resume(Effect.failCause(Cause.die(cause)))
    })
    return Effect.sync(() => {
      settled = true
      input.window.removeListener("ready-to-show", ready)
      input.window.removeListener("closed", closed)
    })
  })
