import {
  readDeveloperSettings,
  saveDeveloperSettings,
} from "@main/services/developer-settings"
import { managedChannelAllows } from "@main/services/desktop-settings"
import {
  desktopManagedReleaseServerReason,
  desktopManagedUpdateReason,
} from "@main/services/machine-policy"
import {
  AppSettingsCommandSchema,
  appSettingsUnavailable,
  type AppSettingsCommand,
  type AppSettingsResult,
  type AppSettingsRecord,
} from "@outer/client/desktop-shell-contract"
import { Effect, Schema, Semaphore } from "effect"
import type {
  DesktopUpdateChannel,
  DesktopUpdateState,
} from "@/shared/ipc/platform-ipc"

type AppSettingsUpdateChannel = AppSettingsRecord["general"]["updateChannel"]

const APP_SETTINGS_UPDATE_CHANNEL = {
  latest: "stable",
  beta: "beta",
  local: "local",
} satisfies Readonly<Record<DesktopUpdateChannel, AppSettingsUpdateChannel>>

const DESKTOP_UPDATE_CHANNEL = {
  stable: "latest",
  beta: "beta",
  local: "local",
} satisfies Readonly<Record<AppSettingsUpdateChannel, DesktopUpdateChannel>>

const appSettingsUpdates = (
  state: DesktopUpdateState,
  restarting: boolean,
): NonNullable<AppSettingsRecord["updates"]> => {
  const availableVersion =
    state.downloadedVersion ?? state.availableVersion ?? undefined
  const status = (): NonNullable<AppSettingsRecord["updates"]>["status"] => {
    switch (state.status) {
      case "disabled":
        return "unavailable"
      case "error":
        return state.errorContext === "download"
          ? "download-failed"
          : state.errorContext === "install"
            ? "install-failed"
            : "check-failed"
      case "available":
        return state.errorContext === "download"
          ? "download-failed"
          : "available"
      case "downloaded":
        return state.errorContext === "install"
          ? "install-failed"
          : "downloaded"
      default:
        return state.status
    }
  }
  return {
    currentVersion: state.currentVersion,
    status: status(),
    availableVersion: availableVersion === "" ? undefined : availableVersion,
    downloadPercent:
      state.status === "downloading" && state.downloadPercent !== null
        ? state.downloadPercent
        : undefined,
    ...(restarting ? { restarting } : {}),
  }
}

export const makeDesktopAppSettings = (input: {
  readonly account: AppSettingsRecord["account"]
  readonly loginItemUnavailable: AppSettingsRecord["launchAtLoginUnavailable"]
  readonly getLoginItem: () => boolean
  readonly setLoginItem: (enabled: boolean) => void
  readonly menuBarSupported: boolean
  readonly getMenuBar: () => boolean
  readonly setMenuBar: (enabled: boolean) => void
  readonly updateChannels: ReadonlyArray<DesktopUpdateChannel>
  readonly getUpdateChannel: () => DesktopUpdateChannel
  readonly setUpdateChannel: (channel: DesktopUpdateChannel) => Promise<void>
  readonly releaseServer:
    | {
        readonly get: () => string
        readonly set: (address: string) => Promise<void>
      }
    | undefined
  readonly getUpdateState: () => DesktopUpdateState
  readonly isRestarting: () => boolean
  readonly getAutomaticUpdates: () => boolean
  readonly setAutomaticUpdates: (enabled: boolean) => void
  readonly checkForUpdates: () => void
  readonly installUpdate: () => void
  readonly webAppUnavailable: NonNullable<
    AppSettingsRecord["webApp"]
  >["unavailable"]
  readonly getWebApp: () => {
    readonly serving: boolean
    readonly url: string | null
  }
  readonly restartGateway: () => Effect.Effect<void, Error>
  readonly setWebAppServing: (enabled: boolean) => Promise<void>
  readonly commandLine:
    | {
        readonly state: Effect.Effect<
          NonNullable<AppSettingsRecord["commandLine"]>
        >
        readonly install: Effect.Effect<
          NonNullable<AppSettingsRecord["commandLine"]>,
          Error
        >
        readonly remove: Effect.Effect<
          NonNullable<AppSettingsRecord["commandLine"]>,
          Error
        >
      }
    | undefined
  readonly resetData:
    | { readonly unavailable: "development-build" }
    | { readonly request: () => void }
}) =>
  Effect.gen(function* () {
    const loginItemSupported = input.loginItemUnavailable === undefined
    const semaphore = yield* Semaphore.make(1)
    const readWebApp = (): NonNullable<AppSettingsRecord["webApp"]> => {
      const webApp = input.getWebApp()
      return {
        serving: webApp.serving,
        url: webApp.url ?? undefined,
        unavailable: input.webAppUnavailable,
      }
    }
    const updatesSupported = () => input.getUpdateState().status !== "disabled"
    const readDesktop = (): AppSettingsRecord => {
      const updates = appSettingsUpdates(
        input.getUpdateState(),
        input.isRestarting(),
      )
      return {
        version: 1,
        account: input.account,
        general: {
          launchAtLogin: loginItemSupported && input.getLoginItem(),
          menuBar: input.menuBarSupported && input.getMenuBar(),
          installUpdatesAutomatically:
            updates.status !== "unavailable" && input.getAutomaticUpdates(),
          updateChannel: APP_SETTINGS_UPDATE_CHANNEL[input.getUpdateChannel()],
        },
        editableFields: [
          ...(loginItemSupported ? (["launchAtLogin"] as const) : []),
          ...(input.menuBarSupported ? (["menuBar"] as const) : []),
          ...(updates.status === "unavailable"
            ? []
            : (["installUpdatesAutomatically"] as const)),
          "updateChannel",
        ],
        launchAtLoginUnavailable: input.loginItemUnavailable,
        updateChannels: input.updateChannels
          .filter(managedChannelAllows)
          .map((channel) => APP_SETTINGS_UPDATE_CHANNEL[channel]),
        updates,
        ...(input.releaseServer === undefined
          ? {}
          : { releaseServer: { address: input.releaseServer.get() } }),
        managed: {
          updates: desktopManagedUpdateReason(),
          releaseServer: desktopManagedReleaseServerReason(),
        },
        webApp: readWebApp(),
        developer: readDeveloperSettings(),
        resetData:
          "unavailable" in input.resetData
            ? { unavailable: input.resetData.unavailable }
            : {},
      }
    }
    const read = Effect.gen(function* () {
      const record = yield* Effect.try(readDesktop)
      if (input.commandLine === undefined) return record
      return { ...record, commandLine: yield* input.commandLine.state }
    })
    return {
      command: (value: AppSettingsCommand): Effect.Effect<AppSettingsResult> =>
        semaphore.withPermit(
          Effect.gen(function* () {
            const command = yield* Schema.decodeUnknownEffect(
              AppSettingsCommandSchema,
              { onExcessProperty: "error" },
            )(value)
            if (command.kind === "check-for-updates") {
              if (!updatesSupported())
                return yield* Effect.fail(appSettingsUnavailable())
              yield* Effect.try(input.checkForUpdates)
            }
            if (command.kind === "install-update") {
              if (!updatesSupported())
                return yield* Effect.fail(appSettingsUnavailable())
              yield* Effect.try(input.installUpdate)
            }
            if (
              command.kind === "install-command-line" ||
              command.kind === "remove-command-line"
            ) {
              if (input.commandLine === undefined)
                return yield* Effect.fail(appSettingsUnavailable())
              yield* command.kind === "install-command-line"
                ? input.commandLine.install
                : input.commandLine.remove
            }
            if (command.kind === "reset-data") {
              if ("unavailable" in input.resetData)
                return yield* Effect.fail(appSettingsUnavailable())
              yield* Effect.try(input.resetData.request)
            }
            if (command.kind === "update") {
              const patch = command.patch
              if (
                (patch.installUpdatesAutomatically !== undefined &&
                  !updatesSupported()) ||
                (patch.launchAtLogin !== undefined && !loginItemSupported) ||
                (patch.menuBar !== undefined && !input.menuBarSupported) ||
                (patch.serveWebApp !== undefined &&
                  input.webAppUnavailable !== undefined) ||
                (patch.releaseServerAddress !== undefined &&
                  input.releaseServer === undefined) ||
                (patch.updateChannel !== undefined &&
                  !input.updateChannels.includes(
                    DESKTOP_UPDATE_CHANNEL[patch.updateChannel],
                  ))
              )
                return yield* Effect.fail(appSettingsUnavailable())
              if (patch.developer !== undefined) {
                if (Object.keys(patch).some((key) => key !== "developer"))
                  return yield* Effect.fail(appSettingsUnavailable())
                const restart = yield* saveDeveloperSettings(patch.developer)
                if (restart) yield* input.restartGateway()
              }
              const updateChannel = patch.updateChannel
              if (updateChannel !== undefined)
                yield* Effect.tryPromise(() =>
                  input.setUpdateChannel(DESKTOP_UPDATE_CHANNEL[updateChannel]),
                )
              const releaseServerAddress = patch.releaseServerAddress
              if (
                releaseServerAddress !== undefined &&
                input.releaseServer !== undefined
              ) {
                const releaseServer = input.releaseServer
                yield* Effect.tryPromise(() =>
                  releaseServer.set(releaseServerAddress),
                )
              }
              if (patch.installUpdatesAutomatically !== undefined) {
                const enabled = patch.installUpdatesAutomatically
                yield* Effect.try(() => input.setAutomaticUpdates(enabled))
              }
              if (patch.launchAtLogin !== undefined) {
                const enabled = patch.launchAtLogin
                yield* Effect.try(() => input.setLoginItem(enabled))
              }
              if (patch.menuBar !== undefined) {
                const enabled = patch.menuBar
                yield* Effect.try(() => input.setMenuBar(enabled))
              }
              if (patch.serveWebApp !== undefined) {
                const enabled = patch.serveWebApp
                yield* Effect.tryPromise(() => input.setWebAppServing(enabled))
              }
            }
            const record = yield* read
            return { kind: "success" as const, record }
          }).pipe(
            Effect.catch(() =>
              Effect.succeed({
                kind: "failed" as const,
                failure: appSettingsUnavailable(),
              }),
            ),
          ),
        ),
    }
  })
