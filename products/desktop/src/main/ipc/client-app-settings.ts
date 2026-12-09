import {
  clientAppSettingsChangedChannel,
  clientAppSettingsChannel,
} from "@/shared/ipc/client-app-settings-ipc"
import { Effect, FiberSet, Schema } from "effect"
import { BrowserWindow, ipcMain } from "electron"
import {
  AppSettingsCommandSchema,
  type AppSettingsCommand,
  type AppSettingsResult,
} from "@outer/client/desktop-shell-contract"

interface AppSettingsIpc {
  readonly handle: (
    channel: string,
    listener: (
      event: {
        readonly sender: { readonly id: number; readonly mainFrame: unknown }
        readonly senderFrame: { readonly url: string } | null
      },
      command: AppSettingsCommand,
    ) => Promise<AppSettingsResult>,
  ) => void
  readonly removeHandler: (channel: string) => void
}

export const registerClientAppSettings = (input: {
  readonly isAppFrame: (event: {
    readonly sender: { readonly id: number; readonly mainFrame: unknown }
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
  readonly command: (
    command: AppSettingsCommand,
  ) => Effect.Effect<AppSettingsResult>
  readonly subscribeToChanges: (listener: () => void) => () => void
  readonly ipc?: AppSettingsIpc
}) =>
  Effect.gen(function* () {
    const ipc = input.ipc ?? ipcMain
    const fibers = yield* FiberSet.make<AppSettingsResult, Error>()
    const run = yield* FiberSet.runtimePromise(fibers)()
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        ipc.handle(clientAppSettingsChannel, (event, value) => {
          if (!input.isAppFrame(event))
            return Promise.reject(
              new Error("Application settings are unavailable."),
            )
          return run(
            Schema.decodeUnknownEffect(AppSettingsCommandSchema, {
              onExcessProperty: "error",
            })(value).pipe(
              Effect.flatMap(input.command),
              Effect.mapError(
                () => new Error("Application settings are unavailable."),
              ),
            ),
          )
        }),
      ),
      () => Effect.sync(() => ipc.removeHandler(clientAppSettingsChannel)),
    )
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        input.subscribeToChanges(() => {
          for (const window of BrowserWindow.getAllWindows()) {
            if (!window.isDestroyed())
              window.webContents.send(clientAppSettingsChangedChannel)
          }
        }),
      ),
      (unsubscribe) => Effect.sync(unsubscribe),
    )
  })
