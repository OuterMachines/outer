import type { NetworkOptionView } from "@outer/gate/contracts/network-option"

export type DesktopNetworkOptions =
  | { readonly kind: "unread" }
  | { readonly kind: "unavailable"; readonly message: string }
  | {
      readonly kind: "read"
      readonly options: ReadonlyArray<NetworkOptionView>
    }

export interface DesktopNetworkStatus {
  webAppServing: boolean
  webAppLocked: string | null
  running: boolean
  port: number | null
  localUrl: string | null
  networkOptions: DesktopNetworkOptions
}

export const DesktopSettingsIpc = {
  getMenuBarBackgroundModeEnabled: "desktopSettings:menuBarBackgroundMode:get",
  setMenuBarBackgroundModeEnabled: "desktopSettings:menuBarBackgroundMode:set",
  getNetworkStatus: "desktopSettings:network:status",
  setWebAppServingEnabled: "desktopSettings:network:webApp:set",
} as const
