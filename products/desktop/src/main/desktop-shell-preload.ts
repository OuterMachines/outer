import {
  DESKTOP_BROWSER_PREVIEW_PARTITION,
  DESKTOP_BROWSER_PREVIEW_WEB_PREFERENCES,
  DesktopBrowserPreviewCapturePageInputSchema,
  DesktopBrowserPreviewCapturePageResultSchema,
  DesktopBrowserPreviewDownloadEventSchema,
  DesktopBrowserPreviewDownloadIdSchema,
  DesktopBrowserPreviewOpenTabEventSchema,
  type DesktopBrowserPreviewBridge,
  type DesktopBrowserPreviewDownloadEvent,
  type DesktopBrowserPreviewOpenTabEvent,
  desktopBrowserPreviewCapturePageChannel,
  desktopBrowserPreviewDownloadEventChannel,
  desktopBrowserPreviewForgetDownloadChannel,
  desktopBrowserPreviewOpenTabChannel,
  desktopBrowserPreviewRevealDownloadChannel,
  ClientAppearanceEnvironmentIpc,
  ClientLocalStateHostIpc,
  clientMediaMenuChannel,
  ClientMediaMenuRequestSchema,
  ClientWindowEnvironmentIpc,
  DesktopClientAppearanceCompareAndSetInputSchema,
  DesktopClientAppearanceCompareAndSetResponseSchema,
  DesktopClientAppearanceEnvironmentInstalledSchema,
  type DesktopClientAppearanceEnvironmentLiveEvent,
  DesktopClientAppearanceEnvironmentSnapshotSchema,
  DesktopClientAppearanceEnvironmentUninstalledSchema,
  DesktopClientAppearanceInstalledSchema,
  DesktopClientAppearanceLiveEventSchema,
  DesktopClientAppearanceProfileIdResponseSchema,
  DesktopClientAppearanceReadResponseSchema,
  DesktopClientAppearanceResetResponseSchema,
  DesktopClientAppearanceSnapshotSchema,
  DesktopClientApplicationActivityInstalledSchema,
  type DesktopClientApplicationActivityLiveEvent,
  DesktopClientApplicationActivitySnapshotSchema,
  DesktopClientApplicationActivityUninstalledSchema,
  DesktopClientFocusInstalledSchema,
  type DesktopClientFocusLiveEvent,
  DesktopClientFocusSnapshotSchema,
  DesktopClientFocusUninstalledSchema,
  type ClientMediaMenuRequest,
  type DesktopShellBridge,
  AppSettingsCommandSchema,
  AppSettingsResultSchema,
  type AppSettingsCommand,
  DesktopFolderChoiceSchema,
  DesktopPathRevealResultSchema,
  DesktopCurrentLocationSchema,
  DesktopTouchIdResultSchema,
  desktopShellCurrentLocationChannel,
  desktopShellOpenLocationSettingsChannel,
  desktopShellPathExistsChannel,
  desktopShellRevealPathChannel,
  desktopShellVerifyTouchIdChannel,
  desktopShellConnectOuterChannel,
  desktopShellOuterConnectionStatusChannel,
  desktopShellSuggestedOuterAddressChannel,
} from "@outer/client/desktop-shell-contract"
import { OnboardingResultSchema } from "@outer/client/onboarding-host"
import type {
  OuterClientAppearanceCompareAndSet,
  OuterClientAppearanceCompareAndSetResult,
  OuterClientAppearanceCorruptionResetResult,
  OuterClientAppearanceReadResult,
} from "@outer/client/local-state-host"
import type { UserThemeProfileId } from "@outer/design-contract"
import { ipcRenderer } from "electron"
import { Schema } from "effect"
import {
  clientAppSettingsChangedChannel,
  clientAppSettingsChannel,
} from "@/shared/ipc/client-app-settings-ipc"
import { clientCreationFolderChannel } from "@/shared/ipc/client-creation-ipc"
import { PlatformIpc } from "@/shared/ipc/platform-ipc"

export const desktopShellBridgeMethods = {
  getClientApplicationActivitySnapshot: async () =>
    Schema.decodeUnknownSync(DesktopClientApplicationActivitySnapshotSchema, {
      onExcessProperty: "error",
    })(await ipcRenderer.invoke(ClientWindowEnvironmentIpc.activitySnapshot)),
  subscribeToClientApplicationActivityChanges: (listener) => {
    const handleChange = (
      _event: Electron.IpcRendererEvent,
      value: DesktopClientApplicationActivityLiveEvent,
    ) => listener(value)
    ipcRenderer.on(ClientWindowEnvironmentIpc.activityChanged, handleChange)
    return async () => {
      const failures: Array<Error> = []
      try {
        ipcRenderer.removeListener(
          ClientWindowEnvironmentIpc.activityChanged,
          handleChange,
        )
      } catch (cause) {
        failures.push(cause instanceof Error ? cause : new Error(String(cause)))
      }
      try {
        await ipcRenderer.invoke(
          ClientWindowEnvironmentIpc.activityUninstalled,
          Schema.encodeSync(DesktopClientApplicationActivityUninstalledSchema)({
            version: 1,
            uninstalled: true,
          }),
        )
      } catch (cause) {
        failures.push(cause instanceof Error ? cause : new Error(String(cause)))
      }
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) {
        throw new AggregateError(
          failures,
          "Desktop activity subscription release failed.",
        )
      }
    }
  },
  installClientApplicationActivityChanges: () =>
    ipcRenderer.invoke(
      ClientWindowEnvironmentIpc.activityInstalled,
      Schema.encodeSync(DesktopClientApplicationActivityInstalledSchema)({
        version: 1,
        installed: true,
      }),
    ),
  getClientFocusSnapshot: async () =>
    Schema.decodeUnknownSync(DesktopClientFocusSnapshotSchema, {
      onExcessProperty: "error",
    })(await ipcRenderer.invoke(ClientWindowEnvironmentIpc.focusSnapshot)),
  subscribeToClientFocusChanges: (listener) => {
    const handleChange = (
      _event: Electron.IpcRendererEvent,
      value: DesktopClientFocusLiveEvent,
    ) => listener(value)
    ipcRenderer.on(ClientWindowEnvironmentIpc.focusChanged, handleChange)
    return async () => {
      const failures: Array<Error> = []
      try {
        ipcRenderer.removeListener(
          ClientWindowEnvironmentIpc.focusChanged,
          handleChange,
        )
      } catch (cause) {
        failures.push(cause instanceof Error ? cause : new Error(String(cause)))
      }
      try {
        await ipcRenderer.invoke(
          ClientWindowEnvironmentIpc.focusUninstalled,
          Schema.encodeSync(DesktopClientFocusUninstalledSchema)({
            version: 1,
            uninstalled: true,
          }),
        )
      } catch (cause) {
        failures.push(cause instanceof Error ? cause : new Error(String(cause)))
      }
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) {
        throw new AggregateError(
          failures,
          "Desktop focus subscription release failed.",
        )
      }
    }
  },
  installClientFocusChanges: () =>
    ipcRenderer.invoke(
      ClientWindowEnvironmentIpc.focusInstalled,
      Schema.encodeSync(DesktopClientFocusInstalledSchema)({
        version: 1,
        installed: true,
      }),
    ),
  getClientAppearanceEnvironmentSnapshot: async () =>
    Schema.decodeUnknownSync(DesktopClientAppearanceEnvironmentSnapshotSchema, {
      onExcessProperty: "error",
    })(await ipcRenderer.invoke(ClientAppearanceEnvironmentIpc.snapshot)),
  subscribeToClientAppearanceEnvironmentChanges: (listener) => {
    const handleChange = (
      _event: Electron.IpcRendererEvent,
      value: DesktopClientAppearanceEnvironmentLiveEvent,
    ) => listener(value)
    ipcRenderer.on(ClientAppearanceEnvironmentIpc.changed, handleChange)
    return async () => {
      ipcRenderer.removeListener(
        ClientAppearanceEnvironmentIpc.changed,
        handleChange,
      )
      await ipcRenderer.invoke(
        ClientAppearanceEnvironmentIpc.uninstalled,
        Schema.encodeSync(DesktopClientAppearanceEnvironmentUninstalledSchema)({
          version: 1,
          uninstalled: true,
        }),
      )
    }
  },
  installClientAppearanceEnvironmentChanges: () =>
    ipcRenderer.invoke(
      ClientAppearanceEnvironmentIpc.installed,
      Schema.encodeSync(DesktopClientAppearanceEnvironmentInstalledSchema)({
        version: 1,
        installed: true,
      }),
    ),
  readClientAppearance: async (): Promise<OuterClientAppearanceReadResult> => {
    const response = Schema.decodeUnknownSync(
      DesktopClientAppearanceReadResponseSchema,
      { onExcessProperty: "error" },
    )(await ipcRenderer.invoke(ClientLocalStateHostIpc.read))
    if (response._tag === "failure") throw response.failure
    return response.value
  },
  compareAndSetClientAppearance: async (
    input: OuterClientAppearanceCompareAndSet,
  ): Promise<OuterClientAppearanceCompareAndSetResult> => {
    const response = Schema.decodeUnknownSync(
      DesktopClientAppearanceCompareAndSetResponseSchema,
      { onExcessProperty: "error" },
    )(
      await ipcRenderer.invoke(
        ClientLocalStateHostIpc.compareAndSet,
        Schema.encodeSync(DesktopClientAppearanceCompareAndSetInputSchema)(
          input,
        ),
      ),
    )
    if (response._tag === "failure") throw response.failure
    return response.value
  },
  resetCorruptClientAppearance:
    async (): Promise<OuterClientAppearanceCorruptionResetResult> => {
      const response = Schema.decodeUnknownSync(
        DesktopClientAppearanceResetResponseSchema,
        { onExcessProperty: "error" },
      )(await ipcRenderer.invoke(ClientLocalStateHostIpc.resetCorrupt))
      if (response._tag === "failure") throw response.failure
      return response.value
    },
  allocateClientThemeProfileId: async (): Promise<UserThemeProfileId> => {
    const response = Schema.decodeUnknownSync(
      DesktopClientAppearanceProfileIdResponseSchema,
      { onExcessProperty: "error" },
    )(await ipcRenderer.invoke(ClientLocalStateHostIpc.allocateProfileId))
    if (response._tag === "failure") throw response.failure
    return response.value
  },
  getClientAppearanceSnapshot: async () =>
    Schema.decodeUnknownSync(DesktopClientAppearanceSnapshotSchema, {
      onExcessProperty: "error",
    })(await ipcRenderer.invoke(ClientLocalStateHostIpc.snapshot)),
  subscribeToClientAppearanceChanges: (listener) => {
    const handleChange = (
      _event: Electron.IpcRendererEvent,
      value: unknown,
    ) => {
      listener(
        Schema.decodeUnknownSync(DesktopClientAppearanceLiveEventSchema, {
          onExcessProperty: "error",
        })(value),
      )
    }
    ipcRenderer.on(ClientLocalStateHostIpc.changed, handleChange)
    return () => {
      ipcRenderer.removeListener(ClientLocalStateHostIpc.changed, handleChange)
      ipcRenderer.send(ClientLocalStateHostIpc.uninstalled)
    }
  },
  installClientAppearanceChanges: () =>
    ipcRenderer.invoke(
      ClientLocalStateHostIpc.installed,
      Schema.encodeSync(DesktopClientAppearanceInstalledSchema)({
        version: 1,
        installed: true,
      }),
    ),
} satisfies Omit<
  DesktopShellBridge,
  | "getPlatform"
  | "chooseFolder"
  | "openMediaMenu"
  | "appSettings"
  | "subscribeToAppSettingsChanges"
  | "connectOuter"
  | "outerConnectionStatus"
  | "suggestedOuterAddress"
  | "currentLocation"
  | "openLocationSettings"
  | "pathReveal"
  | "browserPreview"
>

const pathRevealLabel = () => {
  if (process.platform === "darwin") return "Show in Finder"
  if (process.platform === "win32") return "Show in Explorer"
  return "Show in Files"
}

export const desktopShellBridge: DesktopShellBridge = {
  ...desktopShellBridgeMethods,
  getPlatform: () => ipcRenderer.invoke(PlatformIpc.getPlatform),
  chooseFolder: async () =>
    Schema.decodeUnknownSync(DesktopFolderChoiceSchema)(
      await ipcRenderer.invoke(clientCreationFolderChannel),
    ),
  openMediaMenu: async (input: ClientMediaMenuRequest) => {
    await ipcRenderer.invoke(
      clientMediaMenuChannel,
      Schema.decodeUnknownSync(ClientMediaMenuRequestSchema, {
        onExcessProperty: "error",
      })(input),
    )
  },
  connectOuter: async (input) =>
    Schema.decodeUnknownSync(OnboardingResultSchema)(
      await ipcRenderer.invoke(desktopShellConnectOuterChannel, input),
    ),
  outerConnectionStatus: async () =>
    Schema.decodeUnknownSync(Schema.NullOr(OnboardingResultSchema))(
      await ipcRenderer.invoke(desktopShellOuterConnectionStatusChannel),
    ),
  suggestedOuterAddress: async () =>
    Schema.decodeUnknownSync(Schema.NullOr(Schema.String))(
      await ipcRenderer.invoke(desktopShellSuggestedOuterAddressChannel),
    ),
  currentLocation: async () =>
    Schema.decodeUnknownSync(DesktopCurrentLocationSchema)(
      await ipcRenderer.invoke(desktopShellCurrentLocationChannel),
    ),
  openLocationSettings: async () => {
    await ipcRenderer.invoke(desktopShellOpenLocationSettingsChannel)
  },
  verifyTouchId: async (reason: string) =>
    Schema.decodeUnknownSync(DesktopTouchIdResultSchema)(
      await ipcRenderer.invoke(desktopShellVerifyTouchIdChannel, reason),
    ),
  pathReveal: {
    label: pathRevealLabel(),
    exists: async (path: string) =>
      Schema.decodeUnknownSync(Schema.Boolean)(
        await ipcRenderer.invoke(desktopShellPathExistsChannel, path),
      ),
    reveal: async (path: string) =>
      Schema.decodeUnknownSync(DesktopPathRevealResultSchema)(
        await ipcRenderer.invoke(desktopShellRevealPathChannel, path),
      ),
  },
  appSettings: async (input: AppSettingsCommand) =>
    Schema.decodeUnknownSync(AppSettingsResultSchema)(
      await ipcRenderer.invoke(
        clientAppSettingsChannel,
        Schema.decodeUnknownSync(AppSettingsCommandSchema, {
          onExcessProperty: "error",
        })(input),
      ),
    ),
  subscribeToAppSettingsChanges: (listener: () => void) => {
    const handleChange = () => listener()
    ipcRenderer.on(clientAppSettingsChangedChannel, handleChange)
    return () => {
      ipcRenderer.removeListener(clientAppSettingsChangedChannel, handleChange)
    }
  },
}

export const desktopBrowserPreviewBridge: DesktopBrowserPreviewBridge = {
  partition: DESKTOP_BROWSER_PREVIEW_PARTITION,
  webPreferences: DESKTOP_BROWSER_PREVIEW_WEB_PREFERENCES,
  capturePage: async (webContentsId: number) =>
    Schema.decodeUnknownSync(DesktopBrowserPreviewCapturePageResultSchema)(
      await ipcRenderer.invoke(
        desktopBrowserPreviewCapturePageChannel,
        Schema.encodeSync(DesktopBrowserPreviewCapturePageInputSchema)({
          webContentsId,
        }),
      ),
    ),
  revealDownload: async (id: string) => {
    await ipcRenderer.invoke(
      desktopBrowserPreviewRevealDownloadChannel,
      Schema.encodeSync(DesktopBrowserPreviewDownloadIdSchema)({ id }),
    )
  },
  forgetDownload: async (id: string) => {
    await ipcRenderer.invoke(
      desktopBrowserPreviewForgetDownloadChannel,
      Schema.encodeSync(DesktopBrowserPreviewDownloadIdSchema)({ id }),
    )
  },
  subscribeDownloads: (
    listener: (event: DesktopBrowserPreviewDownloadEvent) => void,
  ) => {
    const handleDownload = (
      _event: Electron.IpcRendererEvent,
      raw: DesktopBrowserPreviewDownloadEvent,
    ) => {
      const decoded = Schema.decodeUnknownOption(
        DesktopBrowserPreviewDownloadEventSchema,
        { onExcessProperty: "error" },
      )(raw)
      if (decoded._tag === "Some") listener(decoded.value)
    }
    ipcRenderer.on(desktopBrowserPreviewDownloadEventChannel, handleDownload)
    return () => {
      ipcRenderer.removeListener(
        desktopBrowserPreviewDownloadEventChannel,
        handleDownload,
      )
    }
  },
  subscribeOpenTab: (
    listener: (event: DesktopBrowserPreviewOpenTabEvent) => void,
  ) => {
    const handleOpenTab = (
      _event: Electron.IpcRendererEvent,
      raw: DesktopBrowserPreviewOpenTabEvent,
    ) => {
      const decoded = Schema.decodeUnknownOption(
        DesktopBrowserPreviewOpenTabEventSchema,
        { onExcessProperty: "error" },
      )(raw)
      if (decoded._tag === "Some") listener(decoded.value)
    }
    ipcRenderer.on(desktopBrowserPreviewOpenTabChannel, handleOpenTab)
    return () => {
      ipcRenderer.removeListener(
        desktopBrowserPreviewOpenTabChannel,
        handleOpenTab,
      )
    }
  },
}
