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
  registerWindowIpc({ desktopWindows: input.desktopWindows })
  registerPlatformIpc()
  return Effect.all(
    [
      registerClientAppearanceTransferHostIpc(
        input.clientAppearanceTransferHost,
      ),
      registerClientLocalStateHostIpc(input.clientLocalStateHost),
      registerClientAppearanceEnvironmentIpc(input.clientAppearanceEnvironment),
      registerClientWindowEnvironmentIpc(input.clientWindowEnvironment),
    ],
    { concurrency: 1, discard: true },
  )
}
