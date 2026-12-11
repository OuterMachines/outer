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

type FrameEvent = {
  readonly sender: { readonly id: number; readonly mainFrame: unknown }
  readonly senderFrame: { readonly url: string } | null
}

export function registerPlatformIpc(input?: {
  readonly isAppFrame?: (event: FrameEvent) => boolean
}) {
  const requireAppFrame = (event: FrameEvent) => {
    if (input?.isAppFrame && !input.isAppFrame(event)) {
      throw new Error("Desktop platform operation is unavailable.")
    }
  }

  ipcMain.handle(PlatformIpc.getPlatform, () => {
    return os.platform()
  })

  ipcMain.handle(desktopShellCurrentLocationChannel, (event) => {
    requireAppFrame(event)
    return captureCurrentLocation()
  })

  ipcMain.handle(desktopShellOpenLocationSettingsChannel, (event) => {
    requireAppFrame(event)
    return openLocationSettings()
  })

  ipcMain.handle(
    desktopShellVerifyTouchIdChannel,
    async (event, rawReason): Promise<DesktopTouchIdResult> => {
      requireAppFrame(event)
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

  ipcMain.handle(PlatformIpc.restart, (event) => {
    requireAppFrame(event)
    app.relaunch()
    app.quit()
  })

  ipcMain.handle(PlatformIpc.updateGetState, (event) => {
    requireAppFrame(event)
    return OuterUpdater.getState()
  })

  ipcMain.handle(PlatformIpc.updateSetChannel, async (event, channelInput) => {
    requireAppFrame(event)
    const channel = Schema.is(Schema.String)(channelInput)
      ? findDesktopUpdateChannel(app.getVersion(), channelInput)
      : undefined
    if (channel === undefined) {
      throw new Error("Invalid desktop update channel input.")
    }

    return await OuterUpdater.setChannel(channel)
  })

  ipcMain.handle(PlatformIpc.updateCheck, async (event) => {
    requireAppFrame(event)
    return await OuterUpdater.checkForUpdates()
  })

  ipcMain.handle(PlatformIpc.updateDownload, async (event) => {
    requireAppFrame(event)
    return await OuterUpdater.downloadUpdate()
  })

  ipcMain.handle(PlatformIpc.updateInstall, async (event) => {
    requireAppFrame(event)
    return await OuterUpdater.installUpdate()
  })

  if (updateStateBridgeRegistered) return
  updateStateBridgeRegistered = true

  OuterUpdater.subscribe((state) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(PlatformIpc.updateState, state)
      }
    }
  })
}
