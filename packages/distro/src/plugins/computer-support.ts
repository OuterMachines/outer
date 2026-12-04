import type { PluginComputerSetup } from "@outer/gate/contracts/computer-setup"
import { Effect, Option } from "effect"
import { PlaceDriverRegistry } from "#outer/execution-host/place-driver-registry"
import { computerKind } from "#outer/plugins/loaded-plugins"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"

const SYSTEM_NAMES = {
  macos: "a Mac",
  linux: "Linux",
  windows: "Windows",
} as const

export const setupRefusalOn = (input: {
  readonly setup: PluginComputerSetup
  readonly displayName: string
  readonly os: keyof typeof SYSTEM_NAMES
  readonly arch: string | undefined
}) => {
  const platform =
    input.os === "macos"
      ? input.setup.mac
      : input.os === "linux"
        ? input.setup.linux
        : undefined
  if (platform === undefined)
    return `${input.displayName} does not run on ${SYSTEM_NAMES[input.os]}.`
  if (
    input.arch !== undefined &&
    platform.processors !== undefined &&
    !platform.processors.some((processor) => processor === input.arch)
  )
    return `${input.displayName} does not run on this computer's processor.`
  return undefined
}

export const setupRefusalHere = (input: {
  readonly setup: PluginComputerSetup
  readonly displayName: string
}) =>
  setupRefusalOn({
    ...input,
    os: computerKind() === "mac" ? "macos" : "linux",
    arch: process.arch,
  })

export const provisionerRefusalHere = (pluginId: string) =>
  Effect.gen(function* () {
    const drivers = yield* Effect.serviceOption(PlaceDriverRegistry)
    if (Option.isNone(drivers)) return undefined
    return (yield* drivers.value.provisioners).find(
      (provisioner) =>
        provisioner.pluginId === pluginId &&
        provisioner.notSupported !== undefined,
    )?.notSupported
  })

export const computerSupportRefusal = (pluginId: string) =>
  Effect.gen(function* () {
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    const plugin = Option.isNone(loaded)
      ? undefined
      : (yield* loaded.value.current).plugins.find(
          (candidate) => candidate.pluginId === pluginId,
        )
    const setup = plugin?.artifact.manifest.computerSetup
    const declared =
      plugin === undefined || setup === undefined
        ? undefined
        : setupRefusalHere({
            setup,
            displayName: plugin.artifact.manifest.displayName,
          })
    return declared ?? (yield* provisionerRefusalHere(pluginId))
  })
