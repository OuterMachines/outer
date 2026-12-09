import { desktopManagedDocument } from "@main/services/machine-policy"
import fs from "node:fs"
import path from "node:path"
import { app, autoUpdater as nativeUpdater, dialog } from "electron"
import updaterPackage from "electron-updater"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { Effect, FileSystem, Layer, Path } from "effect"
import type {
  DesktopUpdateActionResult,
  DesktopUpdateChannel,
} from "@/shared/ipc/platform-ipc"
import { relaunchAppImageAfterExit } from "@main/services/appimage-relaunch"
import { DesktopSettings } from "@main/services/desktop-settings"
import { Log } from "@main/services/log"
import {
  type AppImageInstall,
  createDesktopUpdater,
  type UpdateStateListener,
} from "@main/services/update-core"
import { resolveLocalDesktopUpdateFeed } from "@/shared/local-update-feed"
import { runDesktopUpdateDialog } from "@main/services/update-dialog"
import { DesktopQuitConfirmation } from "@main/services/quit-confirmation"

function readAppUpdateYml() {
  try {
    const filePath = path.join(process.resourcesPath, "app-update.yml")
    return fs.existsSync(filePath) ? filePath : null
  } catch {
    return null
  }
}

function isDebPackage() {
  try {
    return (
      process.platform === "linux" &&
      app.isPackaged &&
      fs
        .readFileSync(path.join(process.resourcesPath, "package-type"), "utf8")
        .trim() === "deb"
    )
  } catch {
    return false
  }
}

const managedUpdatesOf = () => {
  const document = desktopManagedDocument()
  const updates = document?.limits?.updates
  return updates === undefined || document === undefined
    ? undefined
    : {
        off:
          updates.mode === "off"
            ? `${document.organization.name}'s policy turns off updates. Ask your administrator.`
            : undefined,
        feedUrl: updates.feedUrl ?? document.limits?.releaseServer,
      }
}

const installAppImage: AppImageInstall = ({ appImage, installer, relaunch }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const name = paths.basename(appImage)
    const destination =
      paths.basename(installer) === name || !/\d+\.\d+\.\d+/u.test(name)
        ? appImage
        : paths.join(paths.dirname(appImage), paths.basename(installer))
    const staged = `${destination}.updating`
    yield* fileSystem.copyFile(installer, staged)
    yield* fileSystem.chmod(staged, 0o755)
    yield* fileSystem.rename(staged, destination)
    if (destination !== appImage) yield* fileSystem.remove(appImage)
    yield* fileSystem.remove(installer).pipe(Effect.ignore)
    Log.create({ service: "updates" }).info("desktop update placed", {
      appImage: destination,
      relaunch,
    })
    if (relaunch) yield* relaunchAppImageAfterExit(destination)
    yield* Effect.sync(() => app.quit())
  }).pipe(
    Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
    Effect.mapError(
      (cause) =>
        new Error(`The update could not be put in place of ${appImage}.`, {
          cause,
        }),
    ),
  )

let updater: ReturnType<typeof createDesktopUpdater> | undefined
const getUpdater = () =>
  (updater ??= createDesktopUpdater({
    app,
    createAutoUpdater: () => updaterPackage.autoUpdater,
    nativeUpdater: process.platform === "darwin" ? nativeUpdater : undefined,
    logger: Log.create({ service: "updates" }),
    settings: DesktopSettings,
    managedUpdates: managedUpdatesOf(),
    debPackage: isDebPackage(),
    installAppImage,
    hasUpdateFeedConfig:
      Effect.runSync(resolveLocalDesktopUpdateFeed(process.env)) !==
        undefined || readAppUpdateYml() !== null,
    prepareForInstall: () =>
      Effect.tryPromise(() => import("@main/services/server")).pipe(
        Effect.flatMap(({ OuterServer }) => OuterServer.prepareForUpdate()),
      ),
    restoreAfterFailedInstall: () =>
      Effect.tryPromise(() => import("@main/services/server")).pipe(
        Effect.flatMap(({ OuterServer }) =>
          OuterServer.restoreAfterFailedUpdate(),
        ),
      ),
  }))
export namespace OuterUpdater {
  let dialogOpen = false

  export const showUpdateDialog = () =>
    Effect.gen(function* () {
      if (dialogOpen) return
      dialogOpen = true
      yield* runDesktopUpdateDialog({
        updater: { ...getUpdater(), installUpdate },
        showMessage: (options) => dialog.showMessageBox(options),
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            dialogOpen = false
          }),
        ),
      )
    })

  export function getVersion() {
    return getUpdater().getVersion()
  }

  export function getState() {
    return getUpdater().getState()
  }

  export function isSupported() {
    return getUpdater().isSupported()
  }

  let restartRequested = false

  export function isInstalling() {
    return getUpdater().isInstalling()
  }

  export function isRestarting() {
    return restartRequested || getUpdater().isInstalling()
  }

  const requestRestart = (requested: boolean) => {
    restartRequested = requested
    getUpdater().refresh()
  }

  export function subscribe(listener: UpdateStateListener) {
    return getUpdater().subscribe(listener)
  }

  export async function setChannel(channel: DesktopUpdateChannel) {
    return await getUpdater().setChannel(channel)
  }

  export async function setReleaseServerAddress(address: string) {
    return await getUpdater().setReleaseServerAddress(address)
  }

  export function getAutomaticUpdatesEnabled() {
    return getUpdater().getAutomaticUpdatesEnabled()
  }

  export function setAutomaticUpdatesEnabled(enabled: boolean) {
    getUpdater().setAutomaticUpdatesEnabled(enabled)
  }

  export async function update(): Promise<DesktopUpdateActionResult> {
    return getState().status === "available"
      ? await downloadUpdate()
      : await installUpdate()
  }

  export function takeInstallOnQuit() {
    return getUpdater().takeInstallOnQuit()
  }

  export async function checkForUpdates() {
    return await getUpdater().checkForUpdates()
  }

  export async function downloadUpdate(): Promise<DesktopUpdateActionResult> {
    return await getUpdater().downloadUpdate()
  }

  export async function installUpdate(): Promise<DesktopUpdateActionResult> {
    requestRestart(true)
    const restart = await Effect.runPromise(
      DesktopQuitConfirmation.confirm("restart"),
    ).catch(() => false)
    if (!restart) {
      requestRestart(false)
      return { accepted: false, completed: false, state: getState() }
    }
    const result = await getUpdater().installUpdate()
    if (!result.accepted || result.state.errorContext === "install")
      requestRestart(false)
    return result
  }
}
