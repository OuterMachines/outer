import { Effect } from "effect"
import type { MessageBoxOptions } from "electron"
import type { createDesktopUpdater } from "@main/services/update-core"

export const runDesktopUpdateDialog = (input: {
  readonly updater: Pick<
    ReturnType<typeof createDesktopUpdater>,
    "getState" | "checkForUpdates" | "downloadUpdate" | "installUpdate"
  >
  readonly showMessage: (
    options: MessageBoxOptions,
  ) => Promise<{ readonly response: number }>
}) =>
  Effect.gen(function* () {
    const message = (options: MessageBoxOptions) =>
      Effect.tryPromise(() =>
        input.showMessage({ title: "Software Update", ...options }),
      )
    let state = input.updater.getState()
    if (state.status !== "downloaded") {
      state = (yield* Effect.tryPromise(() => input.updater.checkForUpdates()))
        .state
    }
    if (state.status === "available") {
      const choice = yield* message({
        type: "info",
        message: `Version ${state.availableVersion} is available.`,
        buttons: ["Download", "Later"],
        cancelId: 1,
      })
      if (choice.response !== 0) return
      state = (yield* Effect.tryPromise(() => input.updater.downloadUpdate()))
        .state
    }
    if (state.status === "downloaded") {
      const choice = yield* message({
        type: "info",
        message: `Version ${state.downloadedVersion} is ready.`,
        detail: "It installs when Outer restarts.",
        buttons: ["Restart Now", "Later"],
        defaultId: 1,
        cancelId: 1,
      })
      if (choice.response !== 0) return
      const result = yield* Effect.tryPromise(() =>
        input.updater.installUpdate(),
      )
      if (result.state.errorContext !== "install") return
      state = result.state
    }
    yield* message({
      type:
        state.status === "error" || state.errorContext !== null
          ? "error"
          : "info",
      message:
        state.message ??
        (state.status === "downloading"
          ? "The update is downloading. It installs when Outer restarts."
          : `You are running version ${state.currentVersion}. No newer update is available.`),
      buttons: ["OK"],
    })
  }).pipe(
    Effect.catch((cause) =>
      Effect.tryPromise(() =>
        input.showMessage({
          title: "Software Update",
          type: "error",
          message: "The update could not be completed.",
          detail: cause.message,
          buttons: ["OK"],
        }),
      ).pipe(Effect.asVoid),
    ),
  )
