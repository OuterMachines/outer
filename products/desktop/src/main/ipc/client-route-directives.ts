import type {
  DesktopClientRouteDirectivesApi,
  DesktopClientRouteDirectiveSender,
} from "@main/services/client-route-directives"
import { type IpcMain, ipcMain } from "electron"

import {
  ClientRouteDirectiveIpc,
  DesktopClientRouteDirectiveInstalledSchema,
} from "@/shared/ipc/client-route-directive-ipc"
import { Schema } from "effect"

interface EncodedDesktopClientRouteDirectiveInstalled {
  readonly version: 1
  readonly installed: true
}

const decodeInstalled = Schema.decodeUnknownSync(
  DesktopClientRouteDirectiveInstalledSchema,
  { onExcessProperty: "error" },
)

interface DesktopClientRouteDirectiveIpcSender extends DesktopClientRouteDirectiveSender {
  readonly id: number
  readonly isDestroyed: () => boolean
}

const currentWindowSender = (
  sender: DesktopClientRouteDirectiveIpcSender,
): DesktopClientRouteDirectiveSender => sender

export const registerClientRouteDirectiveIpc = (
  directives: DesktopClientRouteDirectivesApi,
  dependencies: { readonly ipcMain: Pick<IpcMain, "handle"> } = { ipcMain },
): void => {
  dependencies.ipcMain.handle(ClientRouteDirectiveIpc.snapshot, (event) =>
    directives.snapshotFor(currentWindowSender(event.sender)),
  )
  dependencies.ipcMain.handle(
    ClientRouteDirectiveIpc.installed,
    (event, receipt: EncodedDesktopClientRouteDirectiveInstalled) => {
      decodeInstalled(receipt)
      directives.markInstalled(currentWindowSender(event.sender))
    },
  )
}
