export const PlatformIpc = {
  getPlatform: "platform:get",
  getVersion: "platform:version",
  restart: "platform:restart",
  updateGetState: "platform:update:get-state",
  updateSetChannel: "platform:update:set-channel",
  updateCheck: "platform:update:check",
  updateDownload: "platform:update:download",
  updateInstall: "platform:update:install",
  updateState: "platform:update:state",
} as const

export type DesktopUpdateStatus =
  | "disabled"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "downloaded"
  | "error"

export type DesktopRuntimeArch = "arm64" | "x64" | "other"

export type DesktopUpdateChannel = "latest" | "beta" | "local"

export type DesktopUpdateErrorContext = "check" | "download" | "install" | null

export type DesktopRuntimeInfo = {
  hostArch: DesktopRuntimeArch
  appArch: DesktopRuntimeArch
  runningUnderArm64Translation: boolean
}

export type DesktopUpdateState = {
  enabled: boolean
  status: DesktopUpdateStatus
  channel: DesktopUpdateChannel
  currentVersion: string
  hostArch: DesktopRuntimeArch
  appArch: DesktopRuntimeArch
  runningUnderArm64Translation: boolean
  availableVersion: string | null
  downloadedVersion: string | null
  downloadPercent: number | null
  checkedAt: string | null
  message: string | null
  errorContext: DesktopUpdateErrorContext
  canRetry: boolean
}

export type DesktopUpdateActionResult = {
  accepted: boolean
  completed: boolean
  state: DesktopUpdateState
}

export type DesktopUpdateCheckResult = {
  checked: boolean
  state: DesktopUpdateState
}
