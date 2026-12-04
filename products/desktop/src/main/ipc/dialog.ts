import { writeFile } from "node:fs/promises"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { writeDesktopDownloadFile } from "@main/services/download-file"
import { Effect, Layer } from "effect"
import { app, BrowserWindow, dialog, ipcMain } from "electron"
import {
  type DialogDownloadFileOpts,
  DialogIpc,
  type DialogOpenOpts,
  type DialogSaveFileOpts,
  type DialogSaveOpts,
} from "@/shared/ipc/dialog-ipc"

const desktopFileSystemLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
)

export function registerDialogIpc() {
  ipcMain.handle(DialogIpc.open, async (event, opts?: DialogOpenOpts) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const properties: Array<"openDirectory" | "openFile" | "multiSelections"> =
      [opts?.directory ? "openDirectory" : "openFile"]
    if (opts?.multiple) properties.push("multiSelections")
    const options = {
      title: opts?.title,
      defaultPath: opts?.defaultPath,
      filters: opts?.filters,
      properties,
    }

    const res = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (res.canceled) return null
    if (opts?.multiple) return res.filePaths
    return res.filePaths[0] ?? null
  })

  ipcMain.handle(DialogIpc.save, async (event, opts?: DialogSaveOpts) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const options = {
      title: opts?.title,
      defaultPath: opts?.defaultPath,
      filters: opts?.filters,
    } as const
    const res = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options)
    if (res.canceled) return null
    return res.filePath ?? null
  })

  ipcMain.handle(
    DialogIpc.saveFile,
    async (event, opts?: DialogSaveFileOpts) => {
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
      const options = {
        title: opts?.title,
        defaultPath: opts?.defaultPath,
        filters: opts?.filters,
      } as const
      const res = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options)
      if (res.canceled || !res.filePath || !opts?.data) return null
      await writeFile(res.filePath, Buffer.from(opts.data))
      return res.filePath
    },
  )

  ipcMain.handle(
    DialogIpc.downloadFile,
    (_event, opts?: DialogDownloadFileOpts) =>
      Effect.runPromise(
        writeDesktopDownloadFile({
          directory: app.getPath("downloads"),
          filename: opts?.filename,
          data: opts?.data,
        }).pipe(Effect.provide(desktopFileSystemLayer)),
      ),
  )
}
