import {
  decodeStartupAccent,
  startupAccentChannel,
} from "@/shared/startup-accent"
import type { StartupAccentStore } from "@main/services/startup-accent"
import { Effect, Option } from "effect"
import { ipcMain, type IpcMainEvent } from "electron"

export const registerStartupAccent = (input: {
  readonly isAppFrame: (event: IpcMainEvent) => boolean
  readonly store: StartupAccentStore
}) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      ipcMain.on(startupAccentChannel, (event, value) => {
        if (!input.isAppFrame(event)) return
        Option.map(decodeStartupAccent(value), input.store.remember)
      }),
    ),
    () => Effect.sync(() => ipcMain.removeAllListeners(startupAccentChannel)),
  )
