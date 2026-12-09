import type { DesktopUpdateState } from "@/shared/ipc/platform-ipc"

export function shouldBroadcastDownloadProgress(
  currentState: DesktopUpdateState,
  nextPercent: number,
) {
  if (currentState.status !== "downloading") {
    return true
  }

  const currentPercent = currentState.downloadPercent
  if (currentPercent === null) {
    return true
  }

  return (
    Math.floor(currentPercent) !== Math.floor(nextPercent) ||
    nextPercent === 100
  )
}

export function nextStatusAfterDownloadFailure(
  currentState: DesktopUpdateState,
): DesktopUpdateState["status"] {
  return currentState.availableVersion ? "available" : "error"
}

export function getCanRetryAfterDownloadFailure(
  currentState: DesktopUpdateState,
) {
  return currentState.availableVersion !== null
}

export function getAutoUpdateDisabledReason(args: {
  isDevelopment: boolean
  isPackaged: boolean
  platform: NodeJS.Platform
  appImage?: string | undefined
  debPackage?: boolean
  disabledByEnv: boolean
  hasUpdateFeedConfig: boolean
  hasLocalUpdateFeed?: boolean
  managedOff?: string | undefined
}) {
  if (args.managedOff !== undefined) return args.managedOff
  if (!args.hasUpdateFeedConfig) {
    return "Automatic updates are not available because no update feed is configured."
  }
  if (!args.isPackaged || (args.isDevelopment && !args.hasLocalUpdateFeed)) {
    return "Automatic updates are only available in packaged production builds."
  }
  if (args.disabledByEnv) {
    return "Automatic updates are disabled by the OUTER_DISABLE_AUTO_UPDATE setting."
  }
  if (args.platform === "linux" && !args.appImage && !args.debPackage) {
    return "Automatic updates on Linux require the AppImage or the .deb package."
  }
  return null
}
