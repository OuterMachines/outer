import type { DesktopWindowServiceApi } from "@main/services/desktop-windows"
import { Effect, Schema } from "effect"
import { BrowserWindow, ipcMain, shell } from "electron"
import { decodeOpenAppRouteInput } from "@/shared/desktop-window"
import { type OpenPathRequest, WindowIpc } from "@/shared/ipc/window-ipc"

type EncodedOpenAppRouteInput = Parameters<typeof decodeOpenAppRouteInput>[0]

type FrameEvent = {
  readonly sender: { readonly id: number; readonly mainFrame: unknown }
  readonly senderFrame: { readonly url: string } | null
}

function safeExternalUrl(raw: string): string | null {
  if (!Schema.is(Schema.String)(raw)) return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || !URL.canParse(trimmed)) return null
  const parsed = new URL(trimmed)
  return parsed.protocol === "http:" ||
    parsed.protocol === "https:" ||
    parsed.protocol === "mailto:"
    ? parsed.toString()
    : null
}

async function openPathSafely(targetPath: string) {
  if (!Schema.is(Schema.String)(targetPath) || targetPath.trim().length === 0) {
    throw new Error("Invalid path.")
  }
  const error = await shell.openPath(targetPath)
  if (error) throw new Error(error)
}

export function registerWindowIpc(input: {
  desktopWindows: DesktopWindowServiceApi
  isAppFrame: (event: FrameEvent) => boolean
  localGateway: (event: FrameEvent) => boolean
}) {
  const requireAppFrame = (event: FrameEvent) => {
    if (!input.isAppFrame(event)) {
      throw new Error("Desktop window operation is unavailable.")
    }
  }

  ipcMain.handle(WindowIpc.close, (event) => {
    requireAppFrame(event)
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.close()
  })

  ipcMain.handle(WindowIpc.isFocused, (event) => {
    requireAppFrame(event)
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFocused() ?? false
  })

  ipcMain.handle(WindowIpc.focus, (event) => {
    requireAppFrame(event)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })

  ipcMain.handle(WindowIpc.openExternal, async (event, url: string) => {
    requireAppFrame(event)
    const safeUrl = safeExternalUrl(url)
    if (safeUrl === null) {
      throw new Error("Unsupported external URL scheme.")
    }
    return shell.openExternal(safeUrl)
  })

  ipcMain.handle(WindowIpc.openPath, (event, request: OpenPathRequest) => {
    requireAppFrame(event)
    if (!input.localGateway(event)) {
      throw new Error("Opening local paths is unavailable for this gateway.")
    }
    return openPathSafely(request.path)
  })

  ipcMain.handle(
    WindowIpc.openRoute,
    async (event, raw: EncodedOpenAppRouteInput) => {
      requireAppFrame(event)
      const decoded = decodeOpenAppRouteInput(raw)
      await Effect.runPromise(input.desktopWindows.openRoute(decoded.route))
    },
  )
}
