import { desktopManagedDocument } from "@main/services/machine-policy"
import fs from "node:fs"
import path from "node:path"
import { app } from "electron"
import { Effect, Option, Schema } from "effect"
import type { DesktopUpdateChannel } from "@/shared/ipc/platform-ipc"
import { parseReleaseServerAddress } from "@/shared/local-update-feed"
import { desktopDefaultReleaseServerAddress } from "@main/services/built-on-tailnet"
import {
  findDesktopUpdateChannel,
  resolveDefaultDesktopUpdateChannel,
} from "@/shared/update-config"
import { writeFileEnsuringParentDir } from "./server-files"
import { resolveDesktopStateRoot } from "./server-paths"

const DesktopSettingsFileSchema = Schema.Record(Schema.String, Schema.Json)
type DesktopSettingsFile = typeof DesktopSettingsFileSchema.Type
const decodeDesktopSettingsJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(DesktopSettingsFileSchema),
)

const DEFAULT_MENU_BAR_BACKGROUND_MODE_ENABLED = true
const DEFAULT_WEB_APP_SERVING_ENABLED = true
const DEFAULT_AUTOMATIC_UPDATES_ENABLED = true
const _DEFAULT_UPDATE_CHANNEL_CONFIGURED_BY_USER = false

function readSettingsFile(settingsFile: string): DesktopSettingsFile {
  try {
    if (!fs.existsSync(settingsFile)) {
      return {}
    }

    return decodeDesktopSettingsJson(fs.readFileSync(settingsFile, "utf-8"))
  } catch {
    return {}
  }
}

function writeSettingsFile(settingsFile: string, next: DesktopSettingsFile) {
  writeFileEnsuringParentDir(settingsFile, JSON.stringify(next, null, 2))
}

function resolveMenuBarBackgroundModeEnabled(input: DesktopSettingsFile) {
  return Schema.is(Schema.Boolean)(input.menuBarBackgroundModeEnabled)
    ? input.menuBarBackgroundModeEnabled
    : DEFAULT_MENU_BAR_BACKGROUND_MODE_ENABLED
}

function resolveWebAppServingEnabled(input: DesktopSettingsFile) {
  return Schema.is(Schema.Boolean)(input.webAppServingEnabled)
    ? input.webAppServingEnabled
    : DEFAULT_WEB_APP_SERVING_ENABLED
}

function resolveAutomaticUpdatesEnabled(input: DesktopSettingsFile) {
  return Schema.is(Schema.Boolean)(input.automaticUpdatesEnabled)
    ? input.automaticUpdatesEnabled
    : DEFAULT_AUTOMATIC_UPDATES_ENABLED
}

function resolveReleaseServerAddress(
  input: DesktopSettingsFile,
  defaultAddress: () => string,
) {
  return Schema.is(Schema.String)(input.releaseServerAddress)
    ? Option.getOrElse(
        Effect.runSync(
          Effect.option(parseReleaseServerAddress(input.releaseServerAddress)),
        ),
        defaultAddress,
      )
    : defaultAddress()
}

function resolveConfiguredUpdateChannel(
  input: DesktopSettingsFile,
  version: string,
): DesktopUpdateChannel | null {
  return Schema.is(Schema.String)(input.updateChannel)
    ? (findDesktopUpdateChannel(version, input.updateChannel) ?? null)
    : null
}

function resolveUpdateChannelConfiguredByUser(input: DesktopSettingsFile) {
  return input.updateChannelConfiguredByUser === true
}

function resolveUpdateChannel(input: DesktopSettingsFile, version: string) {
  const defaultChannel = resolveDefaultDesktopUpdateChannel(version)
  const configuredChannel = resolveConfiguredUpdateChannel(input, version)
  const configuredByUser = resolveUpdateChannelConfiguredByUser(input)
  const isLegacySettings = input.updateChannelConfiguredByUser === undefined

  if (configuredByUser && configuredChannel) {
    return configuredChannel
  }

  if (isLegacySettings && configuredChannel === "beta") {
    return configuredChannel
  }

  return defaultChannel
}

function notifyListeners(listeners: ReadonlySet<() => void>) {
  for (const listener of listeners) {
    listener()
  }
}

interface DesktopSettingsApi {
  getDeveloper(): Schema.Json | undefined
  setDeveloper(value: Schema.Json): void
  getMenuBarBackgroundModeEnabled(): boolean
  setMenuBarBackgroundModeEnabled(enabled: boolean): boolean
  getWebAppServingEnabled(): boolean
  setWebAppServingEnabled(enabled: boolean): boolean
  getUpdateChannel(): DesktopUpdateChannel
  setUpdateChannel(channel: DesktopUpdateChannel): DesktopUpdateChannel
  getUpdateChannelConfiguredByUser(): boolean
  getReleaseServerAddress(): string
  setReleaseServerAddress(address: string): string
  getAutomaticUpdatesEnabled(): boolean
  setAutomaticUpdatesEnabled(enabled: boolean): boolean
  subscribe(listener: () => void): () => void
}

const MANAGED_CHANNEL_NAME = {
  latest: "stable",
  beta: "beta",
  local: "local",
} satisfies Record<DesktopUpdateChannel, string>

const MANAGED_CHANNEL_ORDER: ReadonlyArray<DesktopUpdateChannel> = [
  "latest",
  "beta",
  "local",
]

export function managedChannelAllows(channel: DesktopUpdateChannel) {
  const allowed = desktopManagedDocument()?.limits?.updates?.channels
  return (
    allowed === undefined || allowed.includes(MANAGED_CHANNEL_NAME[channel])
  )
}

function makeDesktopSettings(input: {
  readonly stateRoot: string
  readonly applicationVersion: string
  readonly defaultReleaseServerAddress: () => string
}): DesktopSettingsApi {
  const settingsFile = path.join(input.stateRoot, "settings.json")
  const listeners = new Set<() => void>()
  const read = () => readSettingsFile(settingsFile)
  const write = (next: DesktopSettingsFile) =>
    writeSettingsFile(settingsFile, next)

  return {
    getDeveloper: () => read().developer,
    setDeveloper: (developer) => {
      write({ ...read(), developer })
      notifyListeners(listeners)
    },
    getMenuBarBackgroundModeEnabled: () =>
      resolveMenuBarBackgroundModeEnabled(read()),
    setMenuBarBackgroundModeEnabled: (enabled) => {
      write({ ...read(), menuBarBackgroundModeEnabled: enabled })
      notifyListeners(listeners)
      return enabled
    },
    getWebAppServingEnabled: () =>
      desktopManagedDocument()?.limits?.network?.webApp !== false &&
      resolveWebAppServingEnabled(read()),
    setWebAppServingEnabled: (enabled) => {
      if (desktopManagedDocument()?.limits?.network?.webApp === false)
        return false
      write({ ...read(), webAppServingEnabled: enabled })
      notifyListeners(listeners)
      return enabled
    },
    getUpdateChannel: () => {
      const held = resolveUpdateChannel(read(), input.applicationVersion)
      return managedChannelAllows(held)
        ? held
        : (MANAGED_CHANNEL_ORDER.find(managedChannelAllows) ?? held)
    },
    setUpdateChannel: (channel) => {
      if (!managedChannelAllows(channel))
        return resolveUpdateChannel(read(), input.applicationVersion)
      write({
        ...read(),
        updateChannel: channel,
        updateChannelConfiguredByUser: true,
      })
      notifyListeners(listeners)
      return channel
    },
    getUpdateChannelConfiguredByUser: () => {
      const current = read()
      return (
        resolveUpdateChannelConfiguredByUser(current) ||
        (current.updateChannelConfiguredByUser === undefined &&
          resolveConfiguredUpdateChannel(current, input.applicationVersion) ===
            "beta")
      )
    },
    getReleaseServerAddress: () =>
      desktopManagedDocument()?.limits?.releaseServer ??
      resolveReleaseServerAddress(read(), input.defaultReleaseServerAddress),
    setReleaseServerAddress: (address) => {
      const pinned = desktopManagedDocument()?.limits?.releaseServer
      if (pinned !== undefined) return pinned
      const parsed = Effect.runSync(parseReleaseServerAddress(address))
      write({ ...read(), releaseServerAddress: parsed })
      notifyListeners(listeners)
      return parsed
    },
    getAutomaticUpdatesEnabled: () => {
      const mode = desktopManagedDocument()?.limits?.updates?.mode
      return mode === undefined
        ? resolveAutomaticUpdatesEnabled(read())
        : mode === "auto"
    },
    setAutomaticUpdatesEnabled: (enabled) => {
      const mode = desktopManagedDocument()?.limits?.updates?.mode
      if (mode !== undefined) return mode === "auto"
      write({ ...read(), automaticUpdatesEnabled: enabled })
      notifyListeners(listeners)
      return enabled
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

let defaultSettings: DesktopSettingsApi | undefined
function getDefaultSettings(): DesktopSettingsApi {
  defaultSettings ??= makeDesktopSettings({
    stateRoot: resolveDesktopStateRoot({
      userDataPath: app.getPath("userData"),
    }),
    applicationVersion: app.getVersion(),
    defaultReleaseServerAddress: desktopDefaultReleaseServerAddress,
  })
  return defaultSettings
}

export namespace DesktopSettings {
  export function getDeveloper() {
    return getDefaultSettings().getDeveloper()
  }

  export function setDeveloper(value: Schema.Json) {
    getDefaultSettings().setDeveloper(value)
  }

  export function getMenuBarBackgroundModeEnabled(): boolean {
    return getDefaultSettings().getMenuBarBackgroundModeEnabled()
  }

  export function setMenuBarBackgroundModeEnabled(enabled: boolean): boolean {
    return getDefaultSettings().setMenuBarBackgroundModeEnabled(enabled)
  }

  export function getWebAppServingEnabled(): boolean {
    return getDefaultSettings().getWebAppServingEnabled()
  }

  export function setWebAppServingEnabled(enabled: boolean): boolean {
    return getDefaultSettings().setWebAppServingEnabled(enabled)
  }

  export function getUpdateChannel(): DesktopUpdateChannel {
    return getDefaultSettings().getUpdateChannel()
  }

  export function setUpdateChannel(channel: DesktopUpdateChannel) {
    return getDefaultSettings().setUpdateChannel(channel)
  }

  export function getUpdateChannelConfiguredByUser() {
    return getDefaultSettings().getUpdateChannelConfiguredByUser()
  }

  export function getReleaseServerAddress() {
    return getDefaultSettings().getReleaseServerAddress()
  }

  export function setReleaseServerAddress(address: string) {
    return getDefaultSettings().setReleaseServerAddress(address)
  }

  export function getAutomaticUpdatesEnabled() {
    return getDefaultSettings().getAutomaticUpdatesEnabled()
  }

  export function setAutomaticUpdatesEnabled(enabled: boolean) {
    return getDefaultSettings().setAutomaticUpdatesEnabled(enabled)
  }

  export function subscribe(listener: () => void): () => void {
    return getDefaultSettings().subscribe(listener)
  }
}
