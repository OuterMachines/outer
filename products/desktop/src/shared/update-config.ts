import type { DesktopUpdateChannel } from "@/shared/ipc/platform-ipc"
import { GENERATED_PUBLIC_RELEASE_REPOSITORY } from "./release-repository.generated"

export const PUBLIC_RELEASE_REPOSITORY = GENERATED_PUBLIC_RELEASE_REPOSITORY
export const PUBLIC_RELEASE_TAG_PREFIX = "outer-v"
export const BETA_RELEASE_TAG_PREFIX = "outer-v"

const PUBLIC_UPDATE_CHANNELS: ReadonlyArray<DesktopUpdateChannel> = [
  "latest",
  "beta",
]
const LOCAL_BUILD_UPDATE_CHANNELS: ReadonlyArray<DesktopUpdateChannel> = [
  "latest",
  "beta",
  "local",
]

export function isLocalDesktopVersion(version: string) {
  return /-local\.\d+$/u.test(version)
}

function isBetaDesktopVersion(version: string) {
  return version.includes("-") && !isLocalDesktopVersion(version)
}

export function resolveDefaultDesktopUpdateChannel(
  version: string,
): DesktopUpdateChannel {
  if (isLocalDesktopVersion(version)) return "local"
  return isBetaDesktopVersion(version) ? "beta" : "latest"
}

export function desktopUpdateChannels(version: string) {
  return isLocalDesktopVersion(version)
    ? LOCAL_BUILD_UPDATE_CHANNELS
    : PUBLIC_UPDATE_CHANNELS
}

export function findDesktopUpdateChannel(version: string, value: string) {
  return desktopUpdateChannels(version).find((channel) => channel === value)
}

export function doesVersionMatchDesktopUpdateChannel(
  version: string,
  channel: DesktopUpdateChannel,
) {
  return resolveDefaultDesktopUpdateChannel(version) === channel
}

export function isSupportedAutoUpdatePlatform(platform: NodeJS.Platform) {
  return platform === "darwin" || platform === "win32" || platform === "linux"
}
