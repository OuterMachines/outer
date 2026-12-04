export {
  desktopShellBridge,
  installedDesktopShellBridge,
  type DesktopShellBridge,
} from "#internal/desktop-shell-bridge"
export {
  makeOuterClientDesktopAppearanceEnvironment,
  makeOuterClientDesktopAppearanceEnvironmentLayer,
} from "#internal/desktop-appearance-environment"
export { makeDesktopCreationCommand } from "#internal/desktop-creation"
export { makeOuterClientDesktopLocalStateHostLayer } from "#internal/desktop-local-state-host"
export { installDesktopMediaMenu } from "#internal/desktop-media-menu"
export { makeDesktopNativeWindowSubstrateLifecycle } from "#internal/desktop-native-window-substrate"
export {
  makeOuterClientDesktopWindowEnvironmentLayer,
  makeOuterClientDesktopWindowEnvironmentVerification,
  type OuterClientDesktopWindowDiagnosticVerificationReceipt,
  type OuterClientDesktopWindowEnvironmentVerification,
} from "#internal/desktop-window-environment"
