import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { Effect } from "effect"
import { app, BrowserWindow, dialog, type MessageBoxOptions } from "electron"
import { relaunchAppImageAfterExit } from "@main/services/appimage-relaunch"
import {
  DESKTOP_STATE_ROOT_ENV,
  resolveDesktopBackendRoots,
} from "@main/services/server-paths"

const PENDING_FILE = "reset-data-pending"
const REMOVING_INFIX = ".removing-"
const CHROMIUM_INSTANCE_LOCK_PREFIX = "Singleton"
const CONFIRM_BUTTON = 1
const ANSWER_BEFORE_ASKING = "50 millis"

type DesktopResetDataPaths = {
  readonly profileRoot: string
  readonly dataRoots: ReadonlyArray<string>
}

export const resolveDesktopResetDataPaths = (input: {
  readonly homePath: string
  readonly profileRoot: string
  readonly appDataPath: string
  readonly platform: NodeJS.Platform
  readonly environment: NodeJS.ProcessEnv
}): DesktopResetDataPaths => {
  const roots = resolveDesktopBackendRoots({
    channel: "production",
    homePath: input.homePath,
    env: input.environment,
  })
  const home = path.resolve(input.homePath)
  const holdsHome = (target: string) =>
    target === home || home.startsWith(`${target}${path.sep}`)
  const machineSupportRoots =
    input.platform === "darwin" &&
    !input.environment[DESKTOP_STATE_ROOT_ENV]?.trim()
      ? [path.join(input.appDataPath, "Outer")]
      : []
  return {
    profileRoot: input.profileRoot,
    dataRoots: [
      roots.runtimeRoot,
      roots.gatewayLifecycleRoot,
      roots.logRoot,
      roots.cacheRoot,
      roots.configRoot,
      path.join(roots.dataRoot, "runtime-packs"),
      ...machineSupportRoots,
    ].filter((target) => !holdsHome(target)),
  }
}

const moveAside = (target: string) => {
  if (fs.existsSync(target))
    fs.renameSync(target, `${target}${REMOVING_INFIX}${Date.now()}`)
}

const clearProfile = (profileRoot: string) => {
  for (const entry of fs.readdirSync(profileRoot)) {
    if (
      entry !== PENDING_FILE &&
      !entry.startsWith(CHROMIUM_INSTANCE_LOCK_PREFIX)
    )
      fs.rmSync(path.join(profileRoot, entry), {
        recursive: true,
        force: true,
      })
  }
}

const removeInBackground = (folder: string) => {
  spawn(
    "/bin/sh",
    ["-c", 'chmod -R u+rwX "$1"; rm -rf "$1"', "outer-reset-data", folder],
    { detached: true, stdio: "ignore", env: { PATH: "/usr/bin:/bin" } },
  ).unref()
}

const removeMovedFolders = (dataRoots: ReadonlyArray<string>) => {
  for (const target of dataRoots) {
    const parent = path.dirname(target)
    const moved = `${path.basename(target)}${REMOVING_INFIX}`
    if (!fs.existsSync(parent)) continue
    for (const entry of fs.readdirSync(parent)) {
      if (entry.startsWith(moved)) removeInBackground(path.join(parent, entry))
    }
  }
}

const finishPendingReset = (paths: DesktopResetDataPaths) => {
  const pending = path.join(paths.profileRoot, PENDING_FILE)
  if (!fs.existsSync(pending)) return
  paths.dataRoots.forEach(moveAside)
  clearProfile(paths.profileRoot)
  fs.rmSync(pending)
}

export const finishDesktopDataReset = (paths: DesktopResetDataPaths) =>
  Effect.try(() => {
    finishPendingReset(paths)
    removeMovedFolders(paths.dataRoots)
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() =>
        dialog.showErrorBox(
          "Outer could not finish resetting",
          `It will try again the next time it opens. ${String(error)}`,
        ),
      ),
    ),
  )

const resetDataConfirmation = (productName: string): MessageBoxOptions => ({
  type: "warning",
  message: `Reset ${productName} on this computer?`,
  detail: `This deletes your Spaces, Tasks and their work, plugins, virtual machines, settings and every sign-in on this computer, including sign-ins to your other computers. ${productName} then restarts like a new install. Nothing on your other computers is deleted, and folders you added stay where they are. This can't be undone.`,
  buttons: ["Cancel", "Reset data"],
  defaultId: 0,
  cancelId: 0,
  noLink: true,
})

export const makeDesktopDataReset = (input: {
  readonly paths: DesktopResetDataPaths
  readonly stopGateway: Effect.Effect<void, unknown>
  readonly restoreGateway: Effect.Effect<void, unknown>
  readonly logFailure: (message: string) => void
}) => {
  let running = false
  const reset = Effect.gen(function* () {
    yield* Effect.sleep(ANSWER_BEFORE_ASKING)
    const confirmation = resetDataConfirmation(app.getName())
    const window = BrowserWindow.getFocusedWindow()
    const choice = yield* Effect.promise(() =>
      window === null
        ? dialog.showMessageBox(confirmation)
        : dialog.showMessageBox(window, confirmation),
    )
    if (choice.response !== CONFIRM_BUTTON) return
    yield* input.stopGateway
    yield* Effect.try(() =>
      fs.writeFileSync(path.join(input.paths.profileRoot, PENDING_FILE), ""),
    )
    const appImage = process.env.APPIMAGE
    yield* appImage === undefined
      ? Effect.sync(() => app.relaunch())
      : relaunchAppImageAfterExit(appImage)
    yield* Effect.sync(() => app.exit(0))
  }).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        input.logFailure(String(error))
        yield* input.restoreGateway.pipe(Effect.ignore)
        dialog.showErrorBox(
          "Outer could not be reset",
          "Nothing was deleted. If you started Outer's Gateway yourself, stop it and try again.",
        )
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        running = false
      }),
    ),
  )
  return {
    request: () => {
      if (running) return
      running = true
      Effect.runFork(reset)
    },
  }
}
