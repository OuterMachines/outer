import type {
  DialogDownloadFileOpts,
  DialogOpenOpts,
  DialogSaveFileOpts,
  DialogSaveOpts,
} from "@/shared/ipc/dialog-ipc"
import type { DesktopNetworkStatus } from "@/shared/ipc/desktop-settings-ipc"
import type {
  DesktopUpdateActionResult,
  DesktopUpdateChannel,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
} from "@/shared/ipc/platform-ipc"
import type {
  ActiveProfileAuthStateInput,
  CreateRemoteServerProfileInput,
  CustomServerUrl,
  DesktopStartupProgress,
  ServerProfile,
  ServerState,
  ServerStatus,
  UpdateRemoteServerProfileInput,
} from "@/shared/ipc/server-ipc"
import type {
  OpenAppRouteInput,
  OpenPathRequest,
} from "@/shared/ipc/window-ipc"
import type { OuterClientRouteDirective } from "@outer/client/router-host"
import type { GatewayClientIdentityGeneration } from "@outer/gate/contracts/client-identity"
import type { UsersAuthStableUserId } from "@outer/gate/contracts/users-auth"
import type {
  OuterClientAppearanceCompareAndSet,
  OuterClientAppearanceCompareAndSetResult,
  OuterClientAppearanceCorruptionResetResult,
  OuterClientAppearanceReadResult,
} from "@outer/client/local-state-host"
import type { UserThemeProfileId } from "@outer/design-contract"
import type {
  OuterClientAppearanceExportInput,
  OuterClientAppearanceExportResult,
  OuterClientAppearanceImportResult,
} from "@outer/client/appearance-transfer-host"
import type { DesktopClientAppearanceEnvironmentSnapshot } from "@outer/client/desktop-shell-contract"
import type {
  DesktopClientApplicationActivityLiveEvent,
  DesktopClientApplicationActivitySnapshot,
  DesktopClientFocusLiveEvent,
  DesktopClientFocusSnapshot,
} from "@outer/client/desktop-shell-contract"
import type {
  DesktopClientAppearanceLiveEvent,
  DesktopClientAppearanceSnapshot,
} from "@outer/client/desktop-shell-contract"
import type {
  DesktopClientGatewayAuthenticationLoginInput,
  DesktopClientGatewayAuthenticationResult,
} from "@/shared/ipc/client-gateway-authentication-ipc"
import type {
  DesktopClientRootObserverAcknowledgeInput,
  DesktopClientRootObserverInstallInput,
  DesktopClientRootObserverInstallReceipt,
  DesktopClientRootObserverUninstallInput,
} from "@/shared/ipc/client-root-observer-ipc"

type DesktopClientGatewayIdentityWireValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<DesktopClientGatewayIdentityWireValue>
  | {
      readonly [key: string]: DesktopClientGatewayIdentityWireValue
    }

declare global {
  interface OuterBridge {
    loginClientGateway: (
      input: DesktopClientGatewayAuthenticationLoginInput,
    ) => Promise<DesktopClientGatewayAuthenticationResult>
    logoutClientGateway: () => Promise<DesktopClientGatewayAuthenticationResult>
    installClientGatewayIdentity: (
      listener: (value: DesktopClientGatewayIdentityWireValue) => void,
    ) => Promise<unknown>
    getClientGatewayIdentitySnapshot: () => Promise<unknown>
    uninstallClientGatewayIdentity: () => Promise<unknown>
    completeClientGatewayIdentityServerReadiness: (
      generation: GatewayClientIdentityGeneration,
    ) => Promise<unknown>
    completeClientGatewayIdentityUserRuntimeReadiness: (input: {
      readonly generation: GatewayClientIdentityGeneration
      readonly userId: UsersAuthStableUserId
    }) => Promise<unknown>
    installClientRootObserver: (
      input: DesktopClientRootObserverInstallInput,
    ) => Promise<DesktopClientRootObserverInstallReceipt>
    acknowledgeClientRootObserver: (
      input: DesktopClientRootObserverAcknowledgeInput,
    ) => Promise<void>
    uninstallClientRootObserver: (
      input: DesktopClientRootObserverUninstallInput,
    ) => Promise<{
      readonly version: 1
      readonly uninstalled: true
      readonly terminalAcknowledged: boolean
    }>
    subscribeToClientRootObserverSignals: (
      listener: (signal: unknown) => void,
    ) => () => void
    importClientAppearanceProfile: () => Promise<OuterClientAppearanceImportResult>
    exportClientAppearanceProfile: (
      input: OuterClientAppearanceExportInput,
    ) => Promise<OuterClientAppearanceExportResult>
    getClientApplicationActivitySnapshot: () => Promise<DesktopClientApplicationActivitySnapshot>
    subscribeToClientApplicationActivityChanges: (
      listener: (event: DesktopClientApplicationActivityLiveEvent) => void,
    ) => () => Promise<void>
    installClientApplicationActivityChanges: () => Promise<void>
    getClientFocusSnapshot: () => Promise<DesktopClientFocusSnapshot>
    subscribeToClientFocusChanges: (
      listener: (event: DesktopClientFocusLiveEvent) => void,
    ) => () => Promise<void>
    installClientFocusChanges: () => Promise<void>
    getClientAppearanceEnvironmentSnapshot: () => Promise<DesktopClientAppearanceEnvironmentSnapshot>
    subscribeToClientAppearanceEnvironmentChanges: (
      listener: (event: unknown) => void,
    ) => () => Promise<void>
    installClientAppearanceEnvironmentChanges: () => Promise<void>
    readClientAppearance: () => Promise<OuterClientAppearanceReadResult>
    compareAndSetClientAppearance: (
      input: OuterClientAppearanceCompareAndSet,
    ) => Promise<OuterClientAppearanceCompareAndSetResult>
    resetCorruptClientAppearance: () => Promise<OuterClientAppearanceCorruptionResetResult>
    allocateClientThemeProfileId: () => Promise<UserThemeProfileId>
    getClientAppearanceSnapshot: () => Promise<DesktopClientAppearanceSnapshot>
    subscribeToClientAppearanceChanges: (
      listener: (event: DesktopClientAppearanceLiveEvent) => void,
    ) => () => void
    installClientAppearanceChanges: () => Promise<void>
    getClientRouteDirectiveSnapshot: () => Promise<OuterClientRouteDirective>
    subscribeToClientRouteDirectives: (
      listener: (directive: OuterClientRouteDirective) => void,
    ) => () => void
    installClientRouteDirectives: () => Promise<void>
    getPlatform: () => Promise<string>
    getVersion: () => Promise<string>
    restart: () => Promise<void>
    getUpdateState: () => Promise<DesktopUpdateState>
    setUpdateChannel: (
      channel: DesktopUpdateChannel,
    ) => Promise<DesktopUpdateState>
    checkForUpdates: () => Promise<DesktopUpdateCheckResult>
    downloadUpdate: () => Promise<DesktopUpdateActionResult>
    subscribeToUpdateState: (
      listener: (state: DesktopUpdateState) => void,
    ) => () => void
    installUpdate: () => Promise<DesktopUpdateActionResult>
    getPathForDroppedFile: (file: File) => string
    // server lifecycle
    ensureServerReady: () => Promise<ServerStatus>
    getServerStatus: () => Promise<ServerState>
    getStartupProgress: () => Promise<DesktopStartupProgress>
    subscribeToStartupProgress: (
      listener: (progress: DesktopStartupProgress) => void,
    ) => () => void
    getCachedServerStatus: () => Promise<ServerStatus | null>
    reloadServer: () => Promise<ServerStatus>

    // custom server URL preference (for connecting to remote server instead of local)
    getCustomServerUrl: () => Promise<CustomServerUrl>
    setCustomServerUrl: (url: CustomServerUrl) => Promise<void>
    listServerProfiles: () => Promise<ServerProfile[]>
    subscribeToServerProfiles: (
      listener: (profiles: ServerProfile[]) => void,
    ) => () => void
    getActiveServerProfile: () => Promise<ServerProfile>
    setActiveServerProfile: (id: string) => Promise<ServerProfile>
    addRemoteServerProfile: (
      input: CreateRemoteServerProfileInput,
    ) => Promise<ServerProfile>
    updateRemoteServerProfile: (
      input: UpdateRemoteServerProfileInput,
    ) => Promise<ServerProfile>
    removeServerProfile: (id: string) => Promise<void>
    reorderServerProfiles: (ids: string[]) => Promise<ServerProfile[]>
    refreshActiveAuthToken: () => Promise<string>
    refreshLocalAuthToken: () => Promise<string>
    setActiveServerProfileAuthState: (
      input: ActiveProfileAuthStateInput,
    ) => Promise<ServerStatus>
    getMenuBarBackgroundModeEnabled: () => Promise<boolean>
    setMenuBarBackgroundModeEnabled: (enabled: boolean) => Promise<boolean>
    getNetworkStatus: () => Promise<DesktopNetworkStatus>
    setWebAppServingEnabled: (enabled: boolean) => Promise<boolean>

    // dialogs
    open: (opts?: DialogOpenOpts) => Promise<string | string[] | null>
    save: (opts?: DialogSaveOpts) => Promise<string | null>
    saveFile: (opts: DialogSaveFileOpts) => Promise<string | null>
    downloadFile: (opts: DialogDownloadFileOpts) => Promise<string>

    // window
    closeWindow: () => Promise<void>
    isFocused: () => Promise<boolean>
    focus: () => Promise<void>
    openExternal: (url: string) => Promise<void>
    openPath: (input: OpenPathRequest) => Promise<void>
    openRoute: (input: OpenAppRouteInput) => Promise<void>
  }

  interface Window {
    outer: OuterBridge
  }
}
