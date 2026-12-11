import type { DesktopWindowServiceApi } from "@main/services/desktop-windows"
import type { DesktopClientRouteDirectivesApi } from "@main/services/client-route-directives"
import type { DesktopClientLocalStateHostApi } from "@main/services/client-local-state-host"
import type { DesktopClientAppearanceEnvironmentApi } from "@main/services/client-appearance-environment"
import type { DesktopClientWindowEnvironmentApi } from "@main/services/client-window-environment"
import type { DesktopClientAppearanceTransferHostApi } from "@main/services/client-appearance-transfer-host"
import { OuterServer } from "@main/services/server"
import { BrowserWindow, ipcMain } from "electron"
import { registerClientAppearanceEnvironmentIpc } from "@main/ipc/client-appearance-environment"
import { registerClientWindowEnvironmentIpc } from "@main/ipc/client-window-environment"
import { registerClientAppearanceTransferHostIpc } from "@main/ipc/client-appearance-transfer-host"
import { registerClientLocalStateHostIpc } from "./client-local-state-host"
import { registerClientRouteDirectiveIpc } from "./client-route-directives"
import { registerDesktopSettingsIpc } from "./desktop-settings"
import { registerDialogIpc } from "./dialog"
import { registerPlatformIpc } from "./platform"
import { type RegisterServerIpcInput, registerServerIpc } from "./server"
import { registerWindowIpc } from "./window"
import { Effect } from "effect"

export function registerIpcHandlers(input: {
  clientAppearanceTransferHost: DesktopClientAppearanceTransferHostApi
  clientAppearanceEnvironment: DesktopClientAppearanceEnvironmentApi
  clientWindowEnvironment: DesktopClientWindowEnvironmentApi
  clientLocalStateHost: DesktopClientLocalStateHostApi
  clientRouteDirectives: DesktopClientRouteDirectivesApi
  desktopWindows: DesktopWindowServiceApi
  isAppFrame: (event: {
    readonly sender: { readonly id: number; readonly mainFrame: unknown }
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
  localGateway: (event: {
    readonly sender: { readonly id: number; readonly mainFrame: unknown }
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
  onServerProfilesChanged?: RegisterServerIpcInput["onProfilesChanged"]
}) {
  registerClientRouteDirectiveIpc(input.clientRouteDirectives)
  registerServerIpc(
    { onProfilesChanged: input.onServerProfilesChanged },
    {
      server: OuterServer,
      ipcMain,
      allWindows: () => BrowserWindow.getAllWindows(),
    },
  )
  registerDesktopSettingsIpc()
  registerDialogIpc()
  registerWindowIpc({
    desktopWindows: input.desktopWindows,
    isAppFrame: input.isAppFrame,
    localGateway: input.localGateway,
  })
  registerPlatformIpc({ isAppFrame: input.isAppFrame })
  return Effect.all(
    [
      registerClientAppearanceTransferHostIpc(
        input.clientAppearanceTransferHost,
        { ipcMain, isAppFrame: input.isAppFrame },
      ),
      registerClientLocalStateHostIpc(input.clientLocalStateHost, {
        ipcMain,
        isAppFrame: input.isAppFrame,
      }),
      registerClientAppearanceEnvironmentIpc(input.clientAppearanceEnvironment),
      registerClientWindowEnvironmentIpc(input.clientWindowEnvironment),
    ],
    { concurrency: 1, discard: true },
  )
}
