export * from "#internal/desktop-appearance-environment-ipc"
export * from "#internal/desktop-browser-preview-ipc"
export * from "#internal/desktop-local-state-ipc"
export * from "#internal/desktop-media-menu-ipc"
export * from "#internal/desktop-window-environment-ipc"
export {
  AppSettingsCommandSchema,
  StoredDeveloperSettingsSchema,
  type AppSettingsGeneralPatch,
  AppSettingsRecordSchema,
  AppSettingsResultSchema,
  appSettingsUnavailable,
  type AppSettingsCommand,
  type AppSettingsRecord,
  type AppSettingsResult,
} from "#internal/app-settings-contract"
export {
  DesktopFolderChoiceSchema,
  DesktopCurrentLocationSchema,
  DesktopPathRevealResultSchema,
  DesktopTouchIdResultSchema,
  desktopFolderChoiceFailure,
  type DesktopFolderChoice,
  type DesktopPathRevealResult,
  type DesktopCurrentLocation,
  type DesktopTouchIdResult,
} from "#internal/desktop-shell-bridge"
export {
  DESKTOP_SHELL_BRIDGE_GLOBAL,
  type DesktopShellBridge,
  type DesktopShellConnectOuterInput,
} from "#internal/desktop-shell-bridge"
export const desktopShellConnectOuterChannel =
  "outer:desktop-shell:connect-outer"
export const desktopShellOuterConnectionStatusChannel =
  "outer:desktop-shell:outer-connection-status"
export const desktopShellSuggestedOuterAddressChannel =
  "outer:desktop-shell:suggested-outer-address"
export const desktopShellCurrentLocationChannel =
  "outer:desktop-shell:current-location"
export const desktopShellOpenLocationSettingsChannel =
  "outer:desktop-shell:open-location-settings"
export const desktopShellPathExistsChannel = "outer:desktop-shell:path-exists"
export const desktopShellRevealPathChannel = "outer:desktop-shell:reveal-path"
export const desktopShellVerifyTouchIdChannel =
  "outer:desktop-shell:verify-touch-id"
