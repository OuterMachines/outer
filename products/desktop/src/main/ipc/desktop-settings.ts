import { DesktopSettings } from "@main/services/desktop-settings"
import { OuterServer } from "@main/services/server"
import { Effect } from "effect"
import { ipcMain } from "electron"
import { DesktopSettingsIpc } from "@/shared/ipc/desktop-settings-ipc"

export function registerDesktopSettingsIpc() {
  ipcMain.handle(DesktopSettingsIpc.getMenuBarBackgroundModeEnabled, () => {
    return DesktopSettings.getMenuBarBackgroundModeEnabled()
  })

  ipcMain.handle(
    DesktopSettingsIpc.setMenuBarBackgroundModeEnabled,
    (_event, enabled: boolean) => {
      return DesktopSettings.setMenuBarBackgroundModeEnabled(enabled)
    },
  )

  ipcMain.handle(DesktopSettingsIpc.getNetworkStatus, async () => {
    await Effect.runPromise(OuterServer.readNetworkOptions())
    return OuterServer.getNetworkStatus()
  })

  ipcMain.handle(
    DesktopSettingsIpc.setWebAppServingEnabled,
    async (_event, enabled: boolean) => {
      return await OuterServer.setWebAppServingEnabled(enabled)
    },
  )
}
