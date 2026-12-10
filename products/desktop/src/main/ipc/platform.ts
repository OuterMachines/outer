import os from "node:os"
import { OuterUpdater } from "@main/services/update"
import {
  captureCurrentLocation,
  openLocationSettings,
} from "@main/services/current-location"
import {
  desktopShellCurrentLocationChannel,
  desktopShellOpenLocationSettingsChannel,
  desktopShellVerifyTouchIdChannel,
  type DesktopTouchIdResult,
} from "@outer/client/desktop-shell-contract"
import { app, BrowserWindow, ipcMain, systemPreferences } from "electron"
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

  ipcMain.handle(
    desktopShellVerifyTouchIdChannel,
    async (_event, rawReason): Promise<DesktopTouchIdResult> => {
      const reason =
        Schema.is(Schema.String)(rawReason) && rawReason.trim().length > 0
          ? rawReason.trim()
          : "approve access to a protected password"
      if (process.platform !== "darwin") return { status: "unavailable" }
      try {
        if (!systemPreferences.canPromptTouchID())
          return { status: "unavailable" }
      } catch {
        return { status: "unavailable" }
      }
      try {
        await systemPreferences.promptTouchID(reason)
        return { status: "verified" }
      } catch (cause) {
        return {
          status: "cancelled",
          message:
            cause instanceof Error && cause.message.trim().length > 0
              ? cause.message.trim()
              : "Touch ID verification was cancelled.",
        }
      }
    },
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
