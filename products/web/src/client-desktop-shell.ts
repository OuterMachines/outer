import {
  appSettingsUnavailable,
  makeAppSettingsLayer,
  type AppSettingsCommand,
  type AppSettingsResult,
} from "@outer/client/app-settings-data"
import {
  type CreationLiveSource,
  makeCreationLayer,
} from "@outer/client/creation-data"
import {
  installDesktopMediaMenu,
  installedDesktopShellBridge,
  makeDesktopCreationCommand,
  makeDesktopNativeWindowSubstrateLifecycle,
  makeOuterClientDesktopAppearanceEnvironmentLayer,
  makeOuterClientDesktopLocalStateHostLayer,
  makeOuterClientDesktopWindowEnvironmentVerification,
} from "@outer/client/desktop-shell"
import type { ClientGatewayFetch } from "@outer/client/gateway-request"
import type { OuterClientSessionCatalogStore } from "@outer/client/session-catalog"
import { Effect } from "effect"

import { makeWebAppSettingsLayer } from "@/client-app-settings"
import { makeOuterClientWebAppearanceEnvironmentLayer } from "@/client-appearance-environment"
import { makeWebCreationLayer } from "@/client-creation"
import { makeOuterClientWebLocalStateHostLayer } from "@/client-local-state-host"
import { makeOuterClientWebWindowEnvironmentVerification } from "@/client-window-environment"

const loopbackHostnames = new Set(["127.0.0.1", "localhost", "[::1]"])

export const desktopShell = () => installedDesktopShellBridge()

const thisComputersGateway = () =>
  loopbackHostnames.has(globalThis.location.hostname)

export const makeShellLocalStateHostLayer = () =>
  desktopShell() === undefined
    ? makeOuterClientWebLocalStateHostLayer
    : makeOuterClientDesktopLocalStateHostLayer

export const makeShellAppearanceEnvironmentLayer = () =>
  desktopShell() === undefined
    ? makeOuterClientWebAppearanceEnvironmentLayer
    : makeOuterClientDesktopAppearanceEnvironmentLayer

export const makeShellWindowEnvironmentVerification = () =>
  desktopShell() === undefined
    ? makeOuterClientWebWindowEnvironmentVerification
    : makeOuterClientDesktopWindowEnvironmentVerification

export const makeShellCreationLayer = (input: {
  readonly request: ClientGatewayFetch
  readonly live: CreationLiveSource
  readonly sessionCatalog: OuterClientSessionCatalogStore
  readonly readExecutionSettings: Parameters<
    typeof makeWebCreationLayer
  >[0]["readExecutionSettings"]
}) => {
  const shell = desktopShell()
  if (shell === undefined) return makeWebCreationLayer(input)
  return makeCreationLayer(
    makeDesktopCreationCommand({
      request: input.request,
      folderPicker: thisComputersGateway(),
      chooseFolder: () => shell.chooseFolder(),
      readExecutionSettings: input.readExecutionSettings,
    }),
    input.live,
    input.sessionCatalog,
  )
}

export const makeShellAppSettingsLayer = (input: {
  readonly baseUrl: string
  readonly userId: string
  readonly signOut: Effect.Effect<void, unknown>
}) => {
  const shell = desktopShell()
  if (shell === undefined) return makeWebAppSettingsLayer(input)
  const account = {
    name: input.userId,
    description: `Connected to ${new URL(input.baseUrl).host}`,
  }
  return makeAppSettingsLayer({
    invoke: async (command: AppSettingsCommand): Promise<AppSettingsResult> => {
      const result = await shell.appSettings(command).catch(
        (): AppSettingsResult => ({
          kind: "failed",
          failure: appSettingsUnavailable(),
        }),
      )
      return result.kind === "success"
        ? { ...result, record: { ...result.record, account } }
        : result
    },
    subscribeToChanges: shell.subscribeToAppSettingsChanges,
    signOut: input.signOut,
  })
}

export const makeOnboardingAppSettingsLayer = () => {
  const shell = desktopShell()
  return makeAppSettingsLayer({
    invoke: (command: AppSettingsCommand): Promise<AppSettingsResult> =>
      shell === undefined
        ? Promise.resolve({
            kind: "failed",
            failure: appSettingsUnavailable(),
          })
        : shell.appSettings(command).catch(
            (): AppSettingsResult => ({
              kind: "failed",
              failure: appSettingsUnavailable(),
            }),
          ),
    ...(shell === undefined
      ? {}
      : { subscribeToChanges: shell.subscribeToAppSettingsChanges }),
    signOut: Effect.void,
  })
}

export const runDesktopShellChrome = Effect.gen(function* () {
  if (desktopShell() === undefined) return yield* Effect.never
  yield* installDesktopMediaMenu
  const substrate = makeDesktopNativeWindowSubstrateLifecycle()
  yield* Effect.addFinalizer(() => Effect.sync(substrate.requestClose))
  return yield* substrate.run.pipe(Effect.andThen(Effect.never))
})
