import os from "node:os"
import { OuterUpdater } from "@main/services/update"
import {
  captureCurrentLocation,
  openLocationSettings,
} from "@main/services/current-location"
import {
  desktopShellCurrentLocationChannel,
  desktopShellOpenLocationSettingsChannel,
} from "@outer/client/desktop-shell-contract"
import { app, BrowserWindow, ipcMain } from "electron"
import { Schema } from "effect"
import { PlatformIpc } from "@/shared/ipc/platform-ipc"
import { findDesktopUpdateChannel } from "@/shared/update-config"

let updateStateBridgeRegistered = false

export function registerPlatformIpc() {
  ipcMain.handle(PlatformIpc.getPlatform, () => {
    return os.platform()
  })

  ipcMain.handle(desktopShellCurrentLocationChannel, () =>
    captureCurrentLocation(),
  )

  ipcMain.handle(desktopShellOpenLocationSettingsChannel, () =>
    openLocationSettings(),
  )

  ipcMain.handle(PlatformIpc.getVersion, () => {
    return OuterUpdater.getVersion()
  })

  ipcMain.handle(PlatformIpc.restart, () => {
    app.relaunch()
    app.quit()
  })

  ipcMain.handle(PlatformIpc.updateGetState, () => {
    return OuterUpdater.getState()
  })

  ipcMain.handle(PlatformIpc.updateSetChannel, async (_event, input) => {
    const channel = Schema.is(Schema.String)(input)
      ? findDesktopUpdateChannel(app.getVersion(), input)
      : undefined
    if (channel === undefined) {
      throw new Error("Invalid desktop update channel input.")
    }

    return await OuterUpdater.setChannel(channel)
  })

  ipcMain.handle(PlatformIpc.updateCheck, async () => {
    return await OuterUpdater.checkForUpdates()
  })

  ipcMain.handle(PlatformIpc.updateDownload, async () => {
    return await OuterUpdater.downloadUpdate()
  })

  ipcMain.handle(PlatformIpc.updateInstall, async () => {
    return await OuterUpdater.installUpdate()
  })

  if (updateStateBridgeRegistered) return
  updateStateBridgeRegistered = true

  OuterUpdater.subscribe((state) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(PlatformIpc.updateState, state)
    }
  })
}
