import { CreationResultSchema } from "@outer/client/creation-data"
import { clientCreationFolderChannel } from "@/shared/ipc/client-creation-ipc"
import {
  clientMediaMenuChannel,
  ClientMediaMenuRequestSchema,
  type ClientMediaMenuRequest,
} from "@outer/client/desktop-shell-contract"
import {
  ClientGatewayRequestSchema,
  type ClientGatewayRequest,
} from "@outer/client/gateway-request"
import {
  clientGatewayChannel,
  ClientGatewayIpcResultSchema,
} from "@/shared/ipc/client-gateway-ipc"
import {
  AppSettingsCommandSchema,
  AppSettingsResultSchema,
  type AppSettingsCommand,
} from "@outer/client/app-settings-data"
import { clientAppSettingsChannel } from "@/shared/ipc/client-app-settings-ipc"
import {
  ClientSpaceThreadLiveCommandSchema,
  ClientSpaceThreadLiveIpc,
  ClientSpaceThreadLiveMessageSchema,
  type ClientSpaceThreadLiveMessage,
  type ClientSpaceThreadLiveCommand,
} from "@/shared/ipc/client-space-thread-ipc"
import {
  onboardingChannel,
  OnboardingCommandSchema,
  OnboardingResultSchema,
} from "@/shared/ipc/onboarding-ipc"
import { contextBridge, ipcRenderer, webUtils } from "electron"
import { DESKTOP_SHELL_BRIDGE_GLOBAL } from "@outer/client/desktop-shell-contract"
import {
  desktopShellBridge,
  desktopShellBridgeMethods,
} from "@main/desktop-shell-preload"
import { installStartupAppearance } from "@/shared/startup-appearance"
import {
  ClientSpaceBootstrapSchema,
  clientSpaceBootstrapChannel,
} from "@/shared/ipc/client-space-bootstrap-ipc"

Effect.runSync(installStartupAppearance(process.argv, document))

contextBridge.exposeInMainWorld("outerAppSettings", {
  command: async (input: AppSettingsCommand) =>
    Schema.decodeUnknownSync(AppSettingsResultSchema)(
      await ipcRenderer.invoke(
        clientAppSettingsChannel,
        Schema.decodeUnknownSync(AppSettingsCommandSchema, {
          onExcessProperty: "error",
        })(input),
      ),
    ),
})

contextBridge.exposeInMainWorld("outerGateway", {
  request: async (input: ClientGatewayRequest) =>
    Schema.decodeUnknownSync(ClientGatewayIpcResultSchema)(
      await ipcRenderer.invoke(
        clientGatewayChannel,
        Schema.decodeUnknownSync(ClientGatewayRequestSchema, {
          onExcessProperty: "error",
        })(input),
      ),
    ),
})

contextBridge.exposeInMainWorld("outerCreation", {
  chooseFolder: async () =>
    Schema.decodeUnknownSync(CreationResultSchema)(
      await ipcRenderer.invoke(clientCreationFolderChannel),
    ),
})

contextBridge.exposeInMainWorld("outerMediaMenu", {
  open: async (input: ClientMediaMenuRequest) => {
    await ipcRenderer.invoke(
      clientMediaMenuChannel,
      Schema.decodeUnknownSync(ClientMediaMenuRequestSchema, {
        onExcessProperty: "error",
      })(input),
    )
  },
})

contextBridge.exposeInMainWorld("outerClientSpace", {
  bootstrap: async () =>
    Schema.decodeUnknownSync(ClientSpaceBootstrapSchema)(
      await ipcRenderer.invoke(clientSpaceBootstrapChannel),
    ),
  live: {
    command: async (input: ClientSpaceThreadLiveCommand) => {
      await ipcRenderer.invoke(
        ClientSpaceThreadLiveIpc.command,
        Schema.decodeUnknownSync(ClientSpaceThreadLiveCommandSchema, {
          onExcessProperty: "error",
        })(input),
      )
    },
    subscribe: (listener: (message: ClientSpaceThreadLiveMessage) => void) => {
      const handleSignal = (
        _event: Electron.IpcRendererEvent,
        encoded: unknown,
      ) => {
        const decoded = Schema.decodeUnknownOption(
          ClientSpaceThreadLiveMessageSchema,
          { onExcessProperty: "error" },
        )(encoded)
        if (decoded._tag === "Some") listener(decoded.value)
      }
      ipcRenderer.on(ClientSpaceThreadLiveIpc.signal, handleSignal)
      return () => {
        ipcRenderer.removeListener(
          ClientSpaceThreadLiveIpc.signal,
          handleSignal,
        )
      }
    },
  },
})
import type { OuterClientRouteDirective } from "@outer/client/router-host"
import type {
  OuterClientAppearanceExportInput,
  OuterClientAppearanceExportResult,
  OuterClientAppearanceImportResult,
} from "@outer/client/appearance-transfer-host"
import {
  ClientAppearanceTransferHostIpc,
  DesktopClientAppearanceExportInputSchema,
  DesktopClientAppearanceExportResponseSchema,
  DesktopClientAppearanceImportResponseSchema,
} from "@/shared/ipc/client-appearance-transfer-host-ipc"
import {
  ClientRouteDirectiveIpc,
  DesktopClientRouteDirectiveInstalledSchema,
  DesktopClientRouteDirectiveSnapshotSchema,
} from "@/shared/ipc/client-route-directive-ipc"
import {
  ClientRootObserverIpc,
  DesktopClientRootObserverAcknowledgeInputSchema,
  DesktopClientRootObserverInstallInputSchema,
  DesktopClientRootObserverInstallReceiptSchema,
  DesktopClientRootObserverSignalSchema,
  DesktopClientRootObserverUninstallInputSchema,
  DesktopClientRootObserverUninstallReceiptSchema,
} from "@/shared/ipc/client-root-observer-ipc"
import {
  DesktopClientGatewayAuthenticationIpc,
  DesktopClientGatewayAuthenticationLoginInputSchema,
  DesktopClientGatewayAuthenticationResultSchema,
} from "@/shared/ipc/client-gateway-authentication-ipc"
import {
  DesktopClientGatewayIdentityInstalledSchema,
  DesktopClientGatewayIdentityIpc,
  DesktopClientGatewayIdentityReadySchema,
  DesktopClientGatewayIdentityServerReadinessInputSchema,
  DesktopClientGatewayIdentitySignalSchema,
  DesktopClientGatewayIdentityUninstalledSchema,
  DesktopClientGatewayIdentityUserRuntimeReadinessInputSchema,
} from "@/shared/ipc/client-gateway-identity-ipc"
import { DesktopSettingsIpc } from "@/shared/ipc/desktop-settings-ipc"
import {
  type DialogDownloadFileOpts,
  DialogIpc,
  type DialogOpenOpts,
  type DialogSaveFileOpts,
  type DialogSaveOpts,
} from "@/shared/ipc/dialog-ipc"
import {
  type DesktopUpdateChannel,
  type DesktopUpdateState,
  PlatformIpc,
} from "@/shared/ipc/platform-ipc"
import { Effect, Schema } from "effect"
import type {
  ActiveProfileAuthStateInput,
  CreateRemoteServerProfileInput,
  CustomServerUrl,
  DesktopStartupProgress,
  ServerProfile,
  UpdateRemoteServerProfileInput,
} from "@/shared/ipc/server-ipc"
import { ServerIpc } from "@/shared/ipc/server-ipc"
import {
  type OpenAppRouteInput,
  type OpenPathRequest,
  WindowIpc,
} from "@/shared/ipc/window-ipc"

type ClientGatewayIdentityListenerOwner = {
  readonly handler: (
    event: Electron.IpcRendererEvent,
    value: Parameters<
      Parameters<OuterBridge["installClientGatewayIdentity"]>[0]
    >[0],
  ) => void
}

let clientGatewayIdentityListenerOwner:
  | ClientGatewayIdentityListenerOwner
  | undefined

const gatewayIdentityCleanupError = (message: string, cause: unknown) =>
  new Error(message, { cause })

const combineGatewayIdentityFailures = (
  message: string,
  failures: ReadonlyArray<Error>,
) => {
  if (failures.length === 1) return failures[0]
  return new AggregateError(failures, message)
}

const bridge: OuterBridge = {
  loginClientGateway: async (input) =>
    Schema.decodeUnknownSync(DesktopClientGatewayAuthenticationResultSchema, {
      onExcessProperty: "error",
    })(
      await ipcRenderer.invoke(
        DesktopClientGatewayAuthenticationIpc.login,
        Schema.encodeSync(DesktopClientGatewayAuthenticationLoginInputSchema)(
          input,
        ),
      ),
    ),
  logoutClientGateway: async () =>
    Schema.decodeUnknownSync(DesktopClientGatewayAuthenticationResultSchema, {
      onExcessProperty: "error",
    })(await ipcRenderer.invoke(DesktopClientGatewayAuthenticationIpc.logout)),
  installClientGatewayIdentity: async (listener) => {
    if (clientGatewayIdentityListenerOwner !== undefined) {
      throw new Error("Desktop Gateway identity is already installed.")
    }
    const handler = (
      _event: Electron.IpcRendererEvent,
      value: Parameters<
        Parameters<OuterBridge["installClientGatewayIdentity"]>[0]
      >[0],
    ) => listener(value)
    const owner = { handler }
    ipcRenderer.on(DesktopClientGatewayIdentityIpc.generationInstall, handler)
    clientGatewayIdentityListenerOwner = owner
    try {
      return Schema.decodeUnknownSync(
        DesktopClientGatewayIdentityInstalledSchema,
        { onExcessProperty: "error" },
      )(
        await ipcRenderer.invoke(
          DesktopClientGatewayIdentityIpc.generationInstall,
        ),
      )
    } catch (cause) {
      const failures = [
        gatewayIdentityCleanupError(
          "Desktop Gateway identity installation failed.",
          cause,
        ),
      ]
      clientGatewayIdentityListenerOwner = undefined
      try {
        ipcRenderer.removeListener(
          DesktopClientGatewayIdentityIpc.generationInstall,
          handler,
        )
      } catch (cleanupCause) {
        failures.push(
          gatewayIdentityCleanupError(
            "Desktop Gateway identity listener rollback failed.",
            cleanupCause,
          ),
        )
      }
      try {
        Schema.decodeUnknownSync(
          DesktopClientGatewayIdentityUninstalledSchema,
          {
            onExcessProperty: "error",
          },
        )(
          await ipcRenderer.invoke(
            DesktopClientGatewayIdentityIpc.generationUninstall,
          ),
        )
      } catch (cleanupCause) {
        failures.push(
          gatewayIdentityCleanupError(
            "Desktop Gateway identity main rollback failed.",
            cleanupCause,
          ),
        )
      }
      throw combineGatewayIdentityFailures(
        "Desktop Gateway identity installation rollback failed.",
        failures,
      )
    }
  },
  getClientGatewayIdentitySnapshot: async () =>
    Schema.decodeUnknownSync(DesktopClientGatewayIdentitySignalSchema, {
      onExcessProperty: "error",
    })(
      await ipcRenderer.invoke(
        DesktopClientGatewayIdentityIpc.generationSnapshot,
      ),
    ),
  uninstallClientGatewayIdentity: async () => {
    const owner = clientGatewayIdentityListenerOwner
    clientGatewayIdentityListenerOwner = undefined
    const failures: Array<Error> = []
    if (owner !== undefined) {
      try {
        ipcRenderer.removeListener(
          DesktopClientGatewayIdentityIpc.generationInstall,
          owner.handler,
        )
      } catch (cause) {
        failures.push(
          gatewayIdentityCleanupError(
            "Desktop Gateway identity listener removal failed.",
            cause,
          ),
        )
      }
    }
    let receipt: unknown
    try {
      receipt = Schema.decodeUnknownSync(
        DesktopClientGatewayIdentityUninstalledSchema,
        { onExcessProperty: "error" },
      )(
        await ipcRenderer.invoke(
          DesktopClientGatewayIdentityIpc.generationUninstall,
        ),
      )
    } catch (cause) {
      failures.push(
        gatewayIdentityCleanupError(
          "Desktop Gateway identity main uninstall failed.",
          cause,
        ),
      )
    }
    if (failures.length > 0) {
      throw combineGatewayIdentityFailures(
        "Desktop Gateway identity uninstall failed.",
        failures,
      )
    }
    return receipt
  },
  completeClientGatewayIdentityServerReadiness: async (generation) =>
    Schema.decodeUnknownSync(DesktopClientGatewayIdentityReadySchema, {
      onExcessProperty: "error",
    })(
      await ipcRenderer.invoke(
        DesktopClientGatewayIdentityIpc.serverReadiness,
        Schema.encodeSync(
          DesktopClientGatewayIdentityServerReadinessInputSchema,
        )({ version: 1, generation }),
      ),
    ),
  completeClientGatewayIdentityUserRuntimeReadiness: async (input) =>
    Schema.decodeUnknownSync(DesktopClientGatewayIdentityReadySchema, {
      onExcessProperty: "error",
    })(
      await ipcRenderer.invoke(
        DesktopClientGatewayIdentityIpc.exactUserRuntimeReadiness,
        Schema.encodeSync(
          DesktopClientGatewayIdentityUserRuntimeReadinessInputSchema,
        )({ version: 1, generation: input.generation, userId: input.userId }),
      ),
    ),
  installClientRootObserver: async (input) =>
    Schema.decodeUnknownSync(DesktopClientRootObserverInstallReceiptSchema, {
      onExcessProperty: "error",
    })(
      await ipcRenderer.invoke(
        ClientRootObserverIpc.install,
        Schema.encodeSync(DesktopClientRootObserverInstallInputSchema)(input),
      ),
    ),
  acknowledgeClientRootObserver: async (input) => {
    await ipcRenderer.invoke(
      ClientRootObserverIpc.acknowledge,
      Schema.encodeSync(DesktopClientRootObserverAcknowledgeInputSchema)(input),
    )
  },
  uninstallClientRootObserver: async (input) =>
    Schema.decodeUnknownSync(DesktopClientRootObserverUninstallReceiptSchema, {
      onExcessProperty: "error",
    })(
      await ipcRenderer.invoke(
        ClientRootObserverIpc.uninstall,
        Schema.encodeSync(DesktopClientRootObserverUninstallInputSchema)(input),
      ),
    ),
  subscribeToClientRootObserverSignals: (listener) => {
    const handleSignal = (
      _event: Electron.IpcRendererEvent,
      encoded: unknown,
    ) => {
      const decoded = Schema.decodeUnknownOption(
        DesktopClientRootObserverSignalSchema,
        { onExcessProperty: "error" },
      )(encoded)
      listener(decoded._tag === "Some" ? decoded.value : null)
    }
    ipcRenderer.on(ClientRootObserverIpc.signal, handleSignal)
    return () => {
      ipcRenderer.removeListener(ClientRootObserverIpc.signal, handleSignal)
    }
  },
  importClientAppearanceProfile:
    async (): Promise<OuterClientAppearanceImportResult> => {
      const response = Schema.decodeUnknownSync(
        DesktopClientAppearanceImportResponseSchema,
        { onExcessProperty: "error" },
      )(
        await ipcRenderer.invoke(
          ClientAppearanceTransferHostIpc.importThemeProfile,
        ),
      )
      if (response._tag === "failure") throw response.failure
      return response.value
    },
  exportClientAppearanceProfile: async (
    input: OuterClientAppearanceExportInput,
  ): Promise<OuterClientAppearanceExportResult> => {
    const response = Schema.decodeUnknownSync(
      DesktopClientAppearanceExportResponseSchema,
      { onExcessProperty: "error" },
    )(
      await ipcRenderer.invoke(
        ClientAppearanceTransferHostIpc.exportThemeProfile,
        Schema.encodeSync(DesktopClientAppearanceExportInputSchema)(input),
      ),
    )
    if (response._tag === "failure") throw response.failure
    return response.value
  },
  ...desktopShellBridgeMethods,
  getClientRouteDirectiveSnapshot:
    async (): Promise<OuterClientRouteDirective> =>
      Schema.decodeUnknownSync(DesktopClientRouteDirectiveSnapshotSchema, {
        onExcessProperty: "error",
      })(await ipcRenderer.invoke(ClientRouteDirectiveIpc.snapshot)),
  subscribeToClientRouteDirectives: (
    listener: (directive: OuterClientRouteDirective) => void,
  ) => {
    const handleDirective = (
      _event: Electron.IpcRendererEvent,
      directive: unknown,
    ) => {
      listener(
        Schema.decodeUnknownSync(DesktopClientRouteDirectiveSnapshotSchema, {
          onExcessProperty: "error",
        })(directive),
      )
    }
    ipcRenderer.on(ClientRouteDirectiveIpc.changed, handleDirective)
    return () => {
      ipcRenderer.removeListener(
        ClientRouteDirectiveIpc.changed,
        handleDirective,
      )
    }
  },
  installClientRouteDirectives: () =>
    ipcRenderer.invoke(
      ClientRouteDirectiveIpc.installed,
      Schema.encodeSync(DesktopClientRouteDirectiveInstalledSchema)({
        version: 1,
        installed: true,
      }),
    ),
  getPlatform: () => ipcRenderer.invoke(PlatformIpc.getPlatform),
  getVersion: () => ipcRenderer.invoke(PlatformIpc.getVersion),
  restart: () => ipcRenderer.invoke(PlatformIpc.restart),
  getUpdateState: () => ipcRenderer.invoke(PlatformIpc.updateGetState),
  setUpdateChannel: (channel: DesktopUpdateChannel) =>
    ipcRenderer.invoke(PlatformIpc.updateSetChannel, channel),
  checkForUpdates: () => ipcRenderer.invoke(PlatformIpc.updateCheck),
  downloadUpdate: () => ipcRenderer.invoke(PlatformIpc.updateDownload),
  subscribeToUpdateState: (listener: (state: DesktopUpdateState) => void) => {
    const handleUpdateState = (
      _event: Electron.IpcRendererEvent,
      state: DesktopUpdateState,
    ) => {
      listener(state)
    }

    ipcRenderer.on(PlatformIpc.updateState, handleUpdateState)
    return () => {
      ipcRenderer.removeListener(PlatformIpc.updateState, handleUpdateState)
    }
  },
  installUpdate: () => ipcRenderer.invoke(PlatformIpc.updateInstall),
  getPathForDroppedFile: (file: File) => webUtils.getPathForFile(file),

  // server
  ensureServerReady: () => ipcRenderer.invoke("outer:server:ensure-ready"),
  getServerStatus: () => ipcRenderer.invoke("outer:server:status"),
  getStartupProgress: () => ipcRenderer.invoke(ServerIpc.startupProgressGet),
  subscribeToStartupProgress: (
    listener: (progress: DesktopStartupProgress) => void,
  ) => {
    const handleStartupProgress = (
      _event: Electron.IpcRendererEvent,
      progress: DesktopStartupProgress,
    ) => {
      listener(progress)
    }

    ipcRenderer.on(ServerIpc.startupProgressChanged, handleStartupProgress)
    return () => {
      ipcRenderer.removeListener(
        ServerIpc.startupProgressChanged,
        handleStartupProgress,
      )
    }
  },
  getCachedServerStatus: () => ipcRenderer.invoke("outer:server:cached-status"),
  reloadServer: () => ipcRenderer.invoke("outer:server:reload"),

  // custom server URL preference (for connecting to remote server instead of local)
  getCustomServerUrl: () => ipcRenderer.invoke("outer:server:custom-url:get"),
  setCustomServerUrl: (url: CustomServerUrl) =>
    ipcRenderer.invoke("outer:server:custom-url:set", url),

  listServerProfiles: () => ipcRenderer.invoke("outer:server:profiles:list"),
  subscribeToServerProfiles: (
    listener: (profiles: ServerProfile[]) => void,
  ) => {
    const handleProfilesChanged = (
      _event: Electron.IpcRendererEvent,
      profiles: ServerProfile[],
    ) => {
      listener(profiles)
    }

    ipcRenderer.on(ServerIpc.profilesChanged, handleProfilesChanged)
    return () => {
      ipcRenderer.removeListener(
        ServerIpc.profilesChanged,
        handleProfilesChanged,
      )
    }
  },
  getActiveServerProfile: () =>
    ipcRenderer.invoke("outer:server:profiles:active:get"),
  setActiveServerProfile: (id: string) =>
    ipcRenderer.invoke("outer:server:profiles:active:set", id),
  addRemoteServerProfile: (input: CreateRemoteServerProfileInput) =>
    ipcRenderer.invoke("outer:server:profiles:remote:add", input),
  updateRemoteServerProfile: (input: UpdateRemoteServerProfileInput) =>
    ipcRenderer.invoke("outer:server:profiles:remote:update", input),
  removeServerProfile: (id: string) =>
    ipcRenderer.invoke("outer:server:profiles:remove", id),
  reorderServerProfiles: (ids: string[]) =>
    ipcRenderer.invoke("outer:server:profiles:reorder", ids),
  refreshLocalAuthToken: () =>
    ipcRenderer.invoke("outer:server:local-token:refresh"),
  refreshActiveAuthToken: () =>
    ipcRenderer.invoke("outer:server:active-token:refresh"),
  setActiveServerProfileAuthState: (input: ActiveProfileAuthStateInput) =>
    ipcRenderer.invoke("outer:server:profiles:active:auth:set", input),

  // desktop settings
  getMenuBarBackgroundModeEnabled: () =>
    ipcRenderer.invoke(DesktopSettingsIpc.getMenuBarBackgroundModeEnabled),
  setMenuBarBackgroundModeEnabled: (enabled: boolean) =>
    ipcRenderer.invoke(
      DesktopSettingsIpc.setMenuBarBackgroundModeEnabled,
      enabled,
    ),
  getNetworkStatus: () =>
    ipcRenderer.invoke(DesktopSettingsIpc.getNetworkStatus),
  setWebAppServingEnabled: (enabled: boolean) =>
    ipcRenderer.invoke(DesktopSettingsIpc.setWebAppServingEnabled, enabled),

  // window
  closeWindow: () => ipcRenderer.invoke(WindowIpc.close),
  isFocused: () => ipcRenderer.invoke(WindowIpc.isFocused),
  focus: () => ipcRenderer.invoke(WindowIpc.focus),
  openExternal: (url: string) =>
    ipcRenderer.invoke(WindowIpc.openExternal, url),
  openPath: (input: OpenPathRequest) =>
    ipcRenderer.invoke(WindowIpc.openPath, input),
  openRoute: (input: OpenAppRouteInput) =>
    ipcRenderer.invoke(WindowIpc.openRoute, input),

  // dialog
  open(opts?: DialogOpenOpts) {
    return ipcRenderer.invoke(DialogIpc.open, opts)
  },
  save(opts?: DialogSaveOpts) {
    return ipcRenderer.invoke(DialogIpc.save, opts)
  },
  saveFile(opts: DialogSaveFileOpts) {
    return ipcRenderer.invoke(DialogIpc.saveFile, opts)
  },
  downloadFile(opts: DialogDownloadFileOpts) {
    return ipcRenderer.invoke(DialogIpc.downloadFile, opts)
  },
}

contextBridge.exposeInMainWorld("outer", bridge)
contextBridge.exposeInMainWorld(DESKTOP_SHELL_BRIDGE_GLOBAL, desktopShellBridge)

contextBridge.exposeInMainWorld("outerOnboarding", {
  command: async (value: unknown) =>
    Schema.decodeUnknownSync(OnboardingResultSchema)(
      await ipcRenderer.invoke(
        onboardingChannel,
        Schema.decodeUnknownSync(OnboardingCommandSchema, {
          onExcessProperty: "error",
        })(value),
      ),
    ),
})
