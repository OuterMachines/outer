import { Effect } from "effect"
import type { Log } from "@main/services/log"
import type { AppUpdater } from "electron-updater"
import {
  LOCAL_RELEASE_FEED_URL,
  resolveLocalDesktopUpdateFeed,
} from "@/shared/local-update-feed"
import type {
  DesktopRuntimeInfo,
  DesktopUpdateActionResult,
  DesktopUpdateChannel,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
} from "@/shared/ipc/platform-ipc"
import {
  BETA_RELEASE_TAG_PREFIX,
  doesVersionMatchDesktopUpdateChannel,
  isLocalDesktopVersion,
  isSupportedAutoUpdatePlatform,
  PUBLIC_RELEASE_REPOSITORY,
  PUBLIC_RELEASE_TAG_PREFIX,
  resolveDefaultDesktopUpdateChannel,
} from "@/shared/update-config"
import {
  isArm64HostRunningIntelBuild,
  resolveDesktopRuntimeInfo,
} from "@main/services/runtime-arch"
import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadProgress,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnInstallFailure,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
} from "@main/services/update-machine"
import {
  getAutoUpdateDisabledReason,
  shouldBroadcastDownloadProgress,
} from "@main/services/update-state"

const BACKGROUND_CHECK_INTERVAL_MS = 60 * 60 * 1000
const LOCAL_BUILD_CHECK_INTERVAL_MS = 5 * 60 * 1000
const STARTUP_CHECK_DELAY_MS = 30 * 1000

type AutoUpdaterLike = {
  on(event: string, listener: (...args: any[]) => void): AutoUpdaterLike
  checkForUpdates():
    | ReturnType<AppUpdater["checkForUpdates"]>
    | Promise<void>
    | void
  downloadUpdate():
    | ReturnType<AppUpdater["downloadUpdate"]>
    | Promise<void>
    | void
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  setFeedURL?: (options: DesktopUpdateFeedOptions) => void
  autoDownload?: boolean
  autoInstallOnAppQuit?: boolean
  autoRunAppAfterInstall?: boolean
  allowPrerelease?: boolean
  allowDowngrade?: boolean
  channel?: string | null
  disableDifferentialDownload?: boolean
}

interface GithubDesktopUpdateFeedOptions {
  readonly provider: "github"
  readonly owner: string
  readonly repo: string
  readonly private?: true
  readonly token?: string
  readonly releaseType: "prerelease" | "release"
  readonly tagNamePrefix: string
  readonly vPrefixedTagName: false
  channel?: "beta"
}

type DesktopUpdateFeedOptions =
  | GithubDesktopUpdateFeedOptions
  | {
      readonly provider: "generic"
      readonly url: string
      readonly channel: DesktopUpdateChannel
      readonly useMultipleRangeRequest: false
    }

type NativeUpdaterLike = {
  on(event: "update-downloaded", listener: () => void): void
}

type AppLike = {
  isPackaged: boolean
  getVersion(): string
  runningUnderARM64Translation?: boolean
}

type UpdateInfoLike = {
  version: string
  downloadedFile?: string
}

export type AppImageInstall = (input: {
  readonly appImage: string
  readonly installer: string
  readonly relaunch: boolean
}) => Effect.Effect<void, Error>

type DownloadProgressLike = {
  percent: number
}

type LoggerLike = Pick<Log.Logger, "info" | "warn" | "error">
export type UpdateStateListener = (state: DesktopUpdateState) => void

type DesktopSettingsLike = {
  getUpdateChannel(): DesktopUpdateChannel
  setUpdateChannel(channel: DesktopUpdateChannel): DesktopUpdateChannel
  getAutomaticUpdatesEnabled(): boolean
  setAutomaticUpdatesEnabled(enabled: boolean): boolean
  getReleaseServerAddress(): string
  setReleaseServerAddress(address: string): string
}

function formatErrorMessage(cause: unknown) {
  if (cause instanceof Error) {
    return cause.message
  }
  return String(cause)
}

export function createDesktopUpdater(options: {
  app: AppLike
  createAutoUpdater: () => AutoUpdaterLike
  nativeUpdater?: NativeUpdaterLike
  platform?: NodeJS.Platform
  arch?: string
  logger: LoggerLike
  isDevelopment?: boolean
  appImage?: string | undefined
  debPackage?: boolean
  disabledByEnv?: boolean
  managedUpdates?:
    | {
        readonly off: string | undefined
        readonly feedUrl: string | undefined
      }
    | undefined
  hasUpdateFeedConfig?: boolean
  githubToken?: string | undefined
  environment?: Readonly<Record<string, string | undefined>>
  prepareForInstall: () => Effect.Effect<void, Error>
  restoreAfterFailedInstall: () => Effect.Effect<void, Error>
  installAppImage?: AppImageInstall
  settings?: DesktopSettingsLike
  runtimeInfo?: DesktopRuntimeInfo
}) {
  const electronApp = options.app
  const prepareForInstall = options.prepareForInstall
  const environment = options.environment ?? process.env
  const localUpdateFeed = Effect.runSync(
    resolveLocalDesktopUpdateFeed(environment),
  )
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const logger = options.logger
  const isDevelopment =
    options.isDevelopment ?? Boolean(environment.OUTER_DESKTOP_APP_URL)
  const appImage = options.appImage ?? environment.APPIMAGE
  const debPackage = options.debPackage ?? false
  const disabledByEnv =
    options.disabledByEnv ?? environment.OUTER_DISABLE_AUTO_UPDATE === "1"
  const hasUpdateFeedConfig =
    options.hasUpdateFeedConfig ?? localUpdateFeed !== undefined
  const githubToken =
    options.githubToken ??
    environment.OUTER_DESKTOP_UPDATE_GITHUB_TOKEN?.trim() ??
    environment.GH_TOKEN?.trim()
  const settings = options.settings ?? {
    getUpdateChannel: () =>
      resolveDefaultDesktopUpdateChannel(electronApp.getVersion()),
    setUpdateChannel: (channel: DesktopUpdateChannel) => channel,
    getAutomaticUpdatesEnabled: () => false,
    setAutomaticUpdatesEnabled: (enabled: boolean) => enabled,
    getReleaseServerAddress: () => LOCAL_RELEASE_FEED_URL,
    setReleaseServerAddress: (address: string) => address,
  }
  const runtimeInfo =
    options.runtimeInfo ??
    resolveDesktopRuntimeInfo({
      platform,
      processArch: arch,
      runningUnderArm64Translation:
        electronApp.runningUnderARM64Translation === true,
    })
  const localBuild = isLocalDesktopVersion(electronApp.getVersion())
  const managedUpdates = options.managedUpdates
  const genericUpdateFeed = (channel: DesktopUpdateChannel) =>
    managedUpdates?.feedUrl ??
    localUpdateFeed ??
    (channel === "local" ? settings.getReleaseServerAddress() : undefined)
  const describeCheckFailure = (message: string) => {
    const networkError = /net::ERR_[A-Z_]+/u.exec(message)?.[0]
    return networkError === undefined ||
      state.channel !== "local" ||
      managedUpdates?.feedUrl !== undefined ||
      localUpdateFeed !== undefined
      ? message
      : `Couldn't reach the release server at ${settings.getReleaseServerAddress()} (${networkError}). Check that bun run release:server is running there, or change Release server in Settings > General > Updates.`
  }
  const disableDifferentialDownload = (channel: DesktopUpdateChannel) =>
    genericUpdateFeed(channel) !== undefined ||
    isArm64HostRunningIntelBuild(runtimeInfo)

  const disabledReason = getAutoUpdateDisabledReason({
    isDevelopment,
    isPackaged: electronApp.isPackaged,
    platform,
    appImage,
    debPackage,
    disabledByEnv,
    hasUpdateFeedConfig:
      hasUpdateFeedConfig || managedUpdates?.feedUrl !== undefined,
    hasLocalUpdateFeed:
      localUpdateFeed !== undefined || managedUpdates?.feedUrl !== undefined,
    managedOff: managedUpdates?.off,
  })
  const electronAutoUpdater =
    disabledReason === null ? options.createAutoUpdater() : undefined

  let updateCheckInFlight = false
  let updateDownloadInFlight = false
  let updateInstallInFlight = false
  let installOnQuitTaken = false
  let downloadedFile: string | undefined
  let recheckingFrom: DesktopUpdateState | undefined
  let nativeUpdateStaged = options.nativeUpdater === undefined
  let downloadedVersion: string | null = null
  let restoreAfterInstallFailure: Effect.Effect<void, Error> | undefined
  const restoreGatewayAfterInstallFailure = () => {
    const restore = restoreAfterInstallFailure
    restoreAfterInstallFailure = undefined
    return (
      restore?.pipe(
        Effect.catch((cause) =>
          Effect.sync(() => {
            logger.error(
              "failed to restart Gateway after unsuccessful desktop installation",
              { error: formatErrorMessage(cause) },
            )
          }),
        ),
      ) ?? Effect.void
    )
  }
  let backgroundCheckTimer: ReturnType<typeof setInterval> | null = null
  let startupCheckTimer: ReturnType<typeof setTimeout> | null = null
  let state = createBaseUpdateState(
    settings.getUpdateChannel(),
    runtimeInfo,
    electronApp.getVersion(),
    disabledReason,
  )

  const listeners = new Set<UpdateStateListener>()

  if (electronAutoUpdater) {
    electronAutoUpdater.autoDownload = false
    electronAutoUpdater.autoInstallOnAppQuit =
      options.nativeUpdater !== undefined
  }

  applyAutoUpdaterChannel(state.channel)

  if (isArm64HostRunningIntelBuild(runtimeInfo)) {
    logger.info(
      "apple silicon host detected while running intel build; updates will prefer native packages",
    )
  }

  electronAutoUpdater?.on("checking-for-update", () => {
    logger.info("desktop update check started", {
      platform,
      arch,
      channel: state.channel,
      feed: genericUpdateFeed(state.channel) ?? null,
    })
  })

  const keepDownloaded = () => {
    const downloaded = recheckingFrom
    recheckingFrom = undefined
    if (downloaded === undefined) return false
    setState({ ...downloaded, checkedAt: new Date().toISOString() })
    return true
  }

  electronAutoUpdater?.on("update-available", (info: UpdateInfoLike) => {
    if (recheckingFrom?.downloadedVersion === info.version && keepDownloaded())
      return
    recheckingFrom = undefined
    if (!doesVersionMatchDesktopUpdateChannel(info.version, state.channel)) {
      logger.info("ignoring update from non-selected channel", {
        channel: state.channel,
        version: info.version,
      })
      setState(
        reduceDesktopUpdateStateOnNoUpdate(state, new Date().toISOString()),
      )
      return
    }

    logger.info("desktop update available", {
      channel: state.channel,
      platform,
      arch,
      version: info.version,
    })
    setState(
      reduceDesktopUpdateStateOnUpdateAvailable(
        state,
        info.version,
        new Date().toISOString(),
      ),
    )
  })

  electronAutoUpdater?.on("update-not-available", () => {
    if (keepDownloaded()) return
    logger.info("desktop update not available", {
      channel: state.channel,
      platform,
      arch,
    })
    setState(
      reduceDesktopUpdateStateOnNoUpdate(state, new Date().toISOString()),
    )
  })

  electronAutoUpdater?.on(
    "download-progress",
    (progress: DownloadProgressLike) => {
      if (
        shouldBroadcastDownloadProgress(state, progress.percent) ||
        state.message !== null
      ) {
        setState(
          reduceDesktopUpdateStateOnDownloadProgress(state, progress.percent),
        )
      }
    },
  )

  const markDownloaded = () => {
    if (downloadedVersion === null || !nativeUpdateStaged) return
    logger.info("desktop update downloaded", {
      channel: state.channel,
      version: downloadedVersion,
    })
    setState(
      reduceDesktopUpdateStateOnDownloadComplete(state, downloadedVersion),
    )
  }

  electronAutoUpdater?.on("update-downloaded", (info: UpdateInfoLike) => {
    downloadedVersion = info.version
    downloadedFile = info.downloadedFile
    if (!nativeUpdateStaged)
      logger.info("desktop update waiting for the system updater to stage it", {
        version: info.version,
      })
    markDownloaded()
  })

  options.nativeUpdater?.on("update-downloaded", () => {
    nativeUpdateStaged = true
    markDownloaded()
  })

  electronAutoUpdater?.on("error", (error) => {
    const message = formatErrorMessage(error)
    logger.error("desktop updater error", {
      error: error instanceof Error ? error : new Error(message),
    })

    if (updateInstallInFlight) {
      updateInstallInFlight = false
      setState(reduceDesktopUpdateStateOnInstallFailure(state, message))
      Effect.runFork(restoreGatewayAfterInstallFailure())
      return
    }

    if (!updateCheckInFlight && !updateDownloadInFlight) {
      setState({
        ...state,
        status: "error",
        checkedAt: new Date().toISOString(),
        downloadPercent: null,
        message,
        errorContext:
          state.status === "downloaded"
            ? "install"
            : state.availableVersion
              ? "download"
              : "check",
        canRetry:
          state.availableVersion !== null || state.downloadedVersion !== null,
      })
    }
  })

  function emitState(nextState: DesktopUpdateState) {
    for (const listener of listeners) {
      try {
        listener(nextState)
      } catch {}
    }
  }

  function setState(nextState: DesktopUpdateState) {
    state = nextState
    emitState(state)
  }

  function createBaseUpdateState(
    channel: DesktopUpdateChannel,
    nextRuntimeInfo: DesktopRuntimeInfo,
    currentVersion: string,
    nextDisabledReason: string | null,
  ): DesktopUpdateState {
    const enabled = nextDisabledReason === null
    return {
      ...createInitialDesktopUpdateState(
        currentVersion,
        nextRuntimeInfo,
        channel,
      ),
      enabled,
      status: enabled ? "idle" : "disabled",
      message: enabled ? null : nextDisabledReason,
    }
  }

  function applyAutoUpdaterChannel(channel: DesktopUpdateChannel) {
    if (!electronAutoUpdater) return
    electronAutoUpdater.channel = channel
    electronAutoUpdater.allowPrerelease = channel !== "latest"
    electronAutoUpdater.allowDowngrade = channel === "beta"
    electronAutoUpdater.disableDifferentialDownload =
      disableDifferentialDownload(channel)
    if (!electronAutoUpdater.setFeedURL) return
    const genericFeed = genericUpdateFeed(channel)
    if (genericFeed) {
      electronAutoUpdater.setFeedURL({
        provider: "generic",
        url: genericFeed,
        channel,
        useMultipleRangeRequest: false,
      })
      return
    }
    if (!githubToken && !localBuild) return
    const releaseFeed: GithubDesktopUpdateFeedOptions = {
      provider: "github",
      owner: PUBLIC_RELEASE_REPOSITORY.owner,
      repo: PUBLIC_RELEASE_REPOSITORY.name,
      releaseType: channel === "beta" ? "prerelease" : "release",
      tagNamePrefix:
        channel === "beta"
          ? BETA_RELEASE_TAG_PREFIX
          : PUBLIC_RELEASE_TAG_PREFIX,
      vPrefixedTagName: false,
    }
    const channelFeed: GithubDesktopUpdateFeedOptions =
      channel === "beta" ? { ...releaseFeed, channel } : releaseFeed
    electronAutoUpdater.setFeedURL(
      githubToken
        ? { ...channelFeed, private: true, token: githubToken }
        : channelFeed,
    )
  }

  function isSupported() {
    return state.enabled && isSupportedAutoUpdatePlatform(platform)
  }

  function ensureBackgroundCheckLoop() {
    if (!isSupported() || backgroundCheckTimer) {
      return
    }

    backgroundCheckTimer = setInterval(
      () => {
        void checkForUpdatesInternal("poll").catch(() => undefined)
      },
      localBuild ? LOCAL_BUILD_CHECK_INTERVAL_MS : BACKGROUND_CHECK_INTERVAL_MS,
    )
    backgroundCheckTimer.unref?.()
    startupCheckTimer = setTimeout(() => {
      void checkForUpdatesInternal("startup").catch(() => undefined)
    }, STARTUP_CHECK_DELAY_MS)
    startupCheckTimer.unref?.()
  }

  function downloadAutomatically() {
    if (state.status !== "available" || !settings.getAutomaticUpdatesEnabled())
      return
    void downloadUpdateInternal().catch(() => undefined)
  }

  async function checkForUpdatesInternal(
    reason: string,
  ): Promise<DesktopUpdateCheckResult> {
    ensureBackgroundCheckLoop()

    if (!isSupported() || !electronAutoUpdater) {
      return {
        checked: false,
        state,
      }
    }

    if (
      updateCheckInFlight ||
      updateDownloadInFlight ||
      updateInstallInFlight
    ) {
      return {
        checked: false,
        state,
      }
    }

    if (state.status === "downloading") {
      logger.info(
        "skipping update check during active download/install state",
        {
          reason,
          status: state.status,
        },
      )
      return {
        checked: false,
        state,
      }
    }

    updateCheckInFlight = true
    recheckingFrom = state.status === "downloaded" ? state : undefined
    if (recheckingFrom === undefined || reason === "manual")
      setState(
        reduceDesktopUpdateStateOnCheckStart(state, new Date().toISOString()),
      )

    try {
      await electronAutoUpdater.checkForUpdates()
      return {
        checked: true,
        state,
      }
    } catch (error) {
      const message = describeCheckFailure(formatErrorMessage(error))
      logger.error("desktop update check failed", {
        error: error instanceof Error ? error : new Error(message),
        message,
      })
      if (keepDownloaded()) return { checked: true, state }
      setState(
        reduceDesktopUpdateStateOnCheckFailure(
          state,
          message,
          new Date().toISOString(),
        ),
      )
      return {
        checked: true,
        state,
      }
    } finally {
      updateCheckInFlight = false
      downloadAutomatically()
    }
  }

  async function downloadUpdateInternal(): Promise<DesktopUpdateActionResult> {
    ensureBackgroundCheckLoop()

    if (
      !isSupported() ||
      !electronAutoUpdater ||
      state.status !== "available" ||
      updateDownloadInFlight
    ) {
      return {
        accepted: false,
        completed: false,
        state,
      }
    }

    updateDownloadInFlight = true
    nativeUpdateStaged = options.nativeUpdater === undefined
    downloadedVersion = null
    setState(reduceDesktopUpdateStateOnDownloadStart(state))
    electronAutoUpdater.disableDifferentialDownload =
      disableDifferentialDownload(state.channel)

    try {
      await electronAutoUpdater.downloadUpdate()
      return {
        accepted: true,
        completed: true,
        state,
      }
    } catch (error) {
      const message = formatErrorMessage(error)
      logger.error("desktop update download failed", {
        error: error instanceof Error ? error : new Error(message),
      })
      setState(reduceDesktopUpdateStateOnDownloadFailure(state, message))
      return {
        accepted: true,
        completed: false,
        state,
      }
    } finally {
      updateDownloadInFlight = false
    }
  }

  async function installUpdateInternal(
    relaunch: boolean,
  ): Promise<DesktopUpdateActionResult> {
    if (
      !isSupported() ||
      !electronAutoUpdater ||
      state.status !== "downloaded" ||
      updateInstallInFlight
    ) {
      return {
        accepted: false,
        completed: false,
        state,
      }
    }

    updateInstallInFlight = true

    try {
      restoreAfterInstallFailure = relaunch
        ? options.restoreAfterFailedInstall()
        : undefined
      await Effect.runPromise(prepareForInstall())
      restoreAfterInstallFailure = options.restoreAfterFailedInstall()
      if (
        platform === "linux" &&
        appImage !== undefined &&
        options.installAppImage !== undefined
      ) {
        if (downloadedFile === undefined)
          throw new Error("The downloaded update names no file to install.")
        await Effect.runPromise(
          options.installAppImage({
            appImage,
            installer: downloadedFile,
            relaunch,
          }),
        )
        return {
          accepted: true,
          completed: false,
          state,
        }
      }
      electronAutoUpdater.autoRunAppAfterInstall = relaunch
      electronAutoUpdater.quitAndInstall(true, relaunch)
      return {
        accepted: true,
        completed: false,
        state,
      }
    } catch (error) {
      updateInstallInFlight = false
      await Effect.runPromise(restoreGatewayAfterInstallFailure())
      const message = formatErrorMessage(error)
      logger.error("desktop update install failed", {
        error: error instanceof Error ? error : new Error(message),
      })
      setState(reduceDesktopUpdateStateOnInstallFailure(state, message))
      return {
        accepted: true,
        completed: false,
        state,
      }
    }
  }

  return {
    getVersion() {
      return electronApp.getVersion()
    },

    getState() {
      return state
    },

    isSupported,

    isInstalling() {
      return updateInstallInFlight
    },

    refresh() {
      emitState(state)
    },

    subscribe(listener: UpdateStateListener) {
      ensureBackgroundCheckLoop()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async setChannel(
      channel: DesktopUpdateChannel,
    ): Promise<DesktopUpdateState> {
      if (
        updateCheckInFlight ||
        updateDownloadInFlight ||
        updateInstallInFlight
      ) {
        throw new Error(
          "Cannot change update channels while an update action is in progress.",
        )
      }

      settings.setUpdateChannel(channel)

      if (channel === state.channel) {
        return state
      }

      setState(
        createBaseUpdateState(
          channel,
          runtimeInfo,
          electronApp.getVersion(),
          disabledReason,
        ),
      )

      if (!isSupported() || !electronAutoUpdater) {
        return state
      }

      applyAutoUpdaterChannel(channel)
      const previousAllowDowngrade = electronAutoUpdater.allowDowngrade
      electronAutoUpdater.allowDowngrade = true

      try {
        await checkForUpdatesInternal("channel-change")
      } finally {
        electronAutoUpdater.allowDowngrade = previousAllowDowngrade
      }

      return state
    },

    async setReleaseServerAddress(address: string): Promise<string> {
      if (
        updateCheckInFlight ||
        updateDownloadInFlight ||
        updateInstallInFlight
      ) {
        throw new Error(
          "Cannot change the release server while an update action is in progress.",
        )
      }
      const previous = settings.getReleaseServerAddress()
      const saved = settings.setReleaseServerAddress(address)
      if (saved === previous || state.channel !== "local") return saved
      setState(
        createBaseUpdateState(
          state.channel,
          runtimeInfo,
          electronApp.getVersion(),
          disabledReason,
        ),
      )
      if (!isSupported() || !electronAutoUpdater) return saved
      applyAutoUpdaterChannel(state.channel)
      await checkForUpdatesInternal("release-server-change")
      return saved
    },

    async checkForUpdates(): Promise<DesktopUpdateCheckResult> {
      return await checkForUpdatesInternal("manual")
    },

    getAutomaticUpdatesEnabled() {
      return settings.getAutomaticUpdatesEnabled()
    },

    setAutomaticUpdatesEnabled(enabled: boolean) {
      settings.setAutomaticUpdatesEnabled(enabled)
      emitState(state)
      downloadAutomatically()
    },

    async downloadUpdate(): Promise<DesktopUpdateActionResult> {
      return await downloadUpdateInternal()
    },

    async installUpdate(): Promise<DesktopUpdateActionResult> {
      return await installUpdateInternal(true)
    },

    takeInstallOnQuit() {
      if (
        installOnQuitTaken ||
        updateInstallInFlight ||
        state.status !== "downloaded"
      )
        return null
      installOnQuitTaken = true
      return installUpdateInternal(false)
    },
  }
}
