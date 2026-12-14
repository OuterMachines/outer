import type {
  AppSettingsCommand,
  AppSettingsResult,
} from "#internal/app-settings-contract"
import { Schema } from "effect"
import type { OnboardingResult } from "#onboarding-host"
import type {
  OuterClientAppearanceCompareAndSet,
  OuterClientAppearanceCompareAndSetResult,
  OuterClientAppearanceCorruptionResetResult,
  OuterClientAppearanceReadResult,
} from "#local-state-host"
import type { UserThemeProfileId } from "@outer/design-contract"
import type {
  DesktopClientAppearanceEnvironmentLiveEvent,
  DesktopClientAppearanceEnvironmentSnapshot,
} from "#internal/desktop-appearance-environment-ipc"
import type {
  DesktopClientAppearanceLiveEvent,
  DesktopClientAppearanceSnapshot,
} from "#internal/desktop-local-state-ipc"
import type { DesktopBrowserPreviewBridge } from "#internal/desktop-browser-preview-ipc"
import type { ClientMediaMenuRequest } from "#internal/desktop-media-menu-ipc"
import type {
  DesktopClientApplicationActivityLiveEvent,
  DesktopClientApplicationActivitySnapshot,
  DesktopClientFocusLiveEvent,
  DesktopClientFocusSnapshot,
} from "#internal/desktop-window-environment-ipc"

export interface DesktopShellBridge {
  readonly getPlatform: () => Promise<string>
  readonly getClientApplicationActivitySnapshot: () => Promise<DesktopClientApplicationActivitySnapshot>
  readonly subscribeToClientApplicationActivityChanges: (
    listener: (event: DesktopClientApplicationActivityLiveEvent) => void,
  ) => () => Promise<void>
  readonly installClientApplicationActivityChanges: () => Promise<void>
  readonly getClientFocusSnapshot: () => Promise<DesktopClientFocusSnapshot>
  readonly subscribeToClientFocusChanges: (
    listener: (event: DesktopClientFocusLiveEvent) => void,
  ) => () => Promise<void>
  readonly installClientFocusChanges: () => Promise<void>
  readonly getClientAppearanceEnvironmentSnapshot: () => Promise<DesktopClientAppearanceEnvironmentSnapshot>
  readonly subscribeToClientAppearanceEnvironmentChanges: (
    listener: (event: DesktopClientAppearanceEnvironmentLiveEvent) => void,
  ) => () => Promise<void>
  readonly installClientAppearanceEnvironmentChanges: () => Promise<void>
  readonly readClientAppearance: () => Promise<OuterClientAppearanceReadResult>
  readonly compareAndSetClientAppearance: (
    input: OuterClientAppearanceCompareAndSet,
  ) => Promise<OuterClientAppearanceCompareAndSetResult>
  readonly resetCorruptClientAppearance: () => Promise<OuterClientAppearanceCorruptionResetResult>
  readonly allocateClientThemeProfileId: () => Promise<UserThemeProfileId>
  readonly getClientAppearanceSnapshot: () => Promise<DesktopClientAppearanceSnapshot>
  readonly subscribeToClientAppearanceChanges: (
    listener: (event: DesktopClientAppearanceLiveEvent) => void,
  ) => () => void
  readonly installClientAppearanceChanges: () => Promise<void>
  readonly chooseFolder: () => Promise<DesktopFolderChoice>
  readonly openMediaMenu: (input: ClientMediaMenuRequest) => Promise<void>
  readonly appSettings: (
    command: AppSettingsCommand,
  ) => Promise<AppSettingsResult>
  readonly subscribeToAppSettingsChanges?: (listener: () => void) => () => void
  readonly connectOuter: (
    input: DesktopShellConnectOuterInput,
  ) => Promise<OnboardingResult>
  readonly outerConnectionStatus: () => Promise<OnboardingResult | null>
  readonly suggestedOuterAddress?: () => Promise<string | null>
  readonly currentLocation?: () => Promise<DesktopCurrentLocation>
  readonly openLocationSettings?: () => Promise<void>
  readonly verifyTouchId?: (reason: string) => Promise<DesktopTouchIdResult>
  readonly pathReveal?: DesktopPathReveal
  readonly browserPreview?: DesktopBrowserPreviewBridge
}

export const DesktopTouchIdResultSchema = Schema.Union([
  Schema.Struct({ status: Schema.Literal("verified") }),
  Schema.Struct({ status: Schema.Literal("unavailable") }),
  Schema.Struct({
    status: Schema.Literal("cancelled"),
    message: Schema.optional(Schema.String),
  }),
])
export type DesktopTouchIdResult = typeof DesktopTouchIdResultSchema.Type

export interface DesktopPathReveal {
  readonly label: string
  readonly exists: (path: string) => Promise<boolean>
  readonly reveal: (path: string) => Promise<DesktopPathRevealResult>
}

export const DesktopPathRevealResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("revealed") }),
  Schema.Struct({ kind: Schema.Literal("failed"), message: Schema.String }),
])
export type DesktopPathRevealResult = typeof DesktopPathRevealResultSchema.Type

export const DesktopCurrentLocationSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("located"),
    latitude: Schema.Number,
    longitude: Schema.Number,
    accuracyMeters: Schema.Number,
    capturedAt: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literals([
      "denied",
      "restricted",
      "unavailable",
      "undetermined",
      "unsupported",
    ]),
  }),
])
export type DesktopCurrentLocation = typeof DesktopCurrentLocationSchema.Type

export type DesktopShellConnectOuterInput =
  | {
      readonly kind: "sign-in"
      readonly url: string
      readonly userId: string
      readonly password: string
    }
  | {
      readonly kind: "join"
      readonly address: string
      readonly code: string
    }

export const DesktopFolderChoiceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("picked_folder"),
    path: Schema.NullOr(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: Schema.TaggedStruct("CreationFailure", {
      message: Schema.String,
    }),
  }),
])
export type DesktopFolderChoice = typeof DesktopFolderChoiceSchema.Type

export const desktopFolderChoiceFailure = (
  message: string,
): DesktopFolderChoice => ({
  kind: "failed",
  failure: { _tag: "CreationFailure", message },
})

export const DESKTOP_SHELL_BRIDGE_GLOBAL = "outerDesktopShell"

declare global {
  interface Window {
    readonly outerDesktopShell?: DesktopShellBridge
  }
}

export const installedDesktopShellBridge = (): DesktopShellBridge | undefined =>
  typeof window === "undefined" ? undefined : window.outerDesktopShell

export const desktopShellBridge = (): DesktopShellBridge => {
  const bridge = installedDesktopShellBridge()
  if (bridge === undefined)
    throw new Error("The desktop shell bridge is not installed in this window.")
  return bridge
}
