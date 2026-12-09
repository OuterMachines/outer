import { execFileText } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import type { DesktopWindowServiceApi } from "@main/services/desktop-windows"
import { Effect } from "effect"
import { BrowserWindow, ipcMain, shell } from "electron"
import { decodeOpenAppRouteInput } from "@/shared/desktop-window"
import { type OpenPathRequest, WindowIpc } from "@/shared/ipc/window-ipc"

type EncodedOpenAppRouteInput = Parameters<typeof decodeOpenAppRouteInput>[0]

const platformEnvironment = () =>
  Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "desktop_opener",
      managedPlatform: process.env,
    }),
  )

async function openPathWith(targetPath: string, openWith?: string) {
  if (!openWith) {
    const error = await shell.openPath(targetPath)
    if (error) throw new Error(error)
    return
  }

  if (process.platform === "darwin") {
    await execFileText("open", ["-a", openWith, targetPath], {
      env: platformEnvironment(),
    })
    return
  }

  if (process.platform === "linux") {
    await execFileText(openWith, [targetPath], { env: platformEnvironment() })
    return
  }

  const error = await shell.openPath(targetPath)
  if (error) throw new Error(error)
}

export function registerWindowIpc(input: {
  desktopWindows: DesktopWindowServiceApi
}) {
  ipcMain.handle(WindowIpc.close, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.close()
  })

  ipcMain.handle(WindowIpc.isFocused, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFocused() ?? false
  })

  ipcMain.handle(WindowIpc.focus, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })

  ipcMain.handle(WindowIpc.openExternal, async (_event, url: string) => {
    if (process.platform === "darwin") {
      await execFileText("open", [url], { env: platformEnvironment() })
      return
    }
    return shell.openExternal(url)
  })

  ipcMain.handle(WindowIpc.openPath, (_event, input: OpenPathRequest) => {
    return openPathWith(input.path, input.openWith)
  })

  ipcMain.handle(
    WindowIpc.openRoute,
    async (_event, raw: EncodedOpenAppRouteInput) => {
      const decoded = decodeOpenAppRouteInput(raw)
      await Effect.runPromise(input.desktopWindows.openRoute(decoded.route))
    },
  )
}
