import {
  makeAppPlacesGatewayCommand,
  makeAppPlacesLayer,
} from "@outer/client/app-places-data"
import {
  makeComputerSetupGatewayCommand,
  makeComputerSetupLayer,
} from "@outer/client/computer-setup-data"
import {
  makeComputerStorageGatewayCommand,
  makeComputerStorageLayer,
} from "@outer/client/computer-storage-data"
import {
  makeDictationGatewayCommand,
  makeDictationLayer,
} from "@outer/client/dictation-data"
import {
  makeImageServicesGatewayCommand,
  makeImageServicesLayer,
} from "@outer/client/image-services-data"
import type { ClientGatewayFetch } from "@outer/client/gateway-request"
import {
  makeKeyboardShortcutsGatewayCommand,
  makeKeyboardShortcutsLayer,
} from "@outer/client/keyboard-shortcuts-data"
import {
  makeComputersGatewayCommand,
  makeComputersLayer,
} from "@outer/client/computers-data"
import {
  makeNetworkOptionsGatewayCommand,
  makeNetworkOptionsLayer,
} from "@outer/client/network-options-data"
import {
  makeHostedSetupGatewayCommand,
  makeHostedSetupLayer,
} from "@outer/client/hosted-setup-data"
import {
  makePluginsGatewayCommand,
  makePluginsLayer,
  type PluginsLiveSource,
} from "@outer/client/plugins-data"
import {
  makeProviderConnectionsGatewayCommand,
  makeProviderConnectionsLayer,
} from "@outer/client/provider-connections-data"
import {
  makeManagedPolicyGatewayCommands,
  makeManagedPolicyLayer,
} from "@outer/client/managed-policy-data"
import {
  makeSignupPolicyGatewayCommand,
  makeSignupPolicyLayer,
} from "@outer/client/signup-policy-data"
import {
  makeMemberAccountsGatewayCommand,
  makeMemberAccountsLayer,
} from "@outer/client/member-accounts-data"
import {
  makeSpacePluginsGatewayCommand,
  makeSpacePluginsLayer,
} from "@outer/client/space-plugins-data"
import {
  makeUsageGatewayCommand,
  makeUsageLayer,
} from "@outer/client/usage-data"
import {
  makeVaultGatewayCommand,
  makeVaultLayer,
} from "@outer/client/vault-data"
import { Effect, Layer } from "effect"

import {
  applyOuterClientKeyboardShortcuts,
  shellPlatform,
} from "@/client-session-catalog"
import * as Crypto from "@outer/utils/crypto"

export const makeWebGatewayFeatureLayer = (input: {
  readonly request: ClientGatewayFetch
  readonly cryptoService: Crypto.Crypto
  readonly live: PluginsLiveSource
}) => {
  const { request } = input
  const runCommand =
    <Command, Result>(
      command: (value: Command) => Effect.Effect<Result, never, Crypto.Crypto>,
    ) =>
    (value: Command) =>
      Effect.runPromise(
        command(value).pipe(
          Effect.provideService(Crypto.Crypto, input.cryptoService),
        ),
      )
  return Layer.mergeAll(
    makePluginsLayer(
      runCommand(makePluginsGatewayCommand({ request })),
      openSetupPage,
      input.live,
    ),
    makeDictationLayer(runCommand(makeDictationGatewayCommand({ request }))),
    makeImageServicesLayer(
      runCommand(makeImageServicesGatewayCommand({ request })),
    ),
    makeProviderConnectionsLayer(
      runCommand(makeProviderConnectionsGatewayCommand({ request })),
      input.live,
    ),
    makeComputersLayer(
      runCommand(makeComputersGatewayCommand({ request })),
      input.live,
    ),
    makeSignupPolicyLayer(
      runCommand(makeSignupPolicyGatewayCommand({ request })),
    ),
    makeMemberAccountsLayer(
      runCommand(makeMemberAccountsGatewayCommand({ request })),
    ),
    makeManagedPolicyLayer(makeManagedPolicyGatewayCommands({ request })),
    makeComputerSetupLayer(
      runCommand(makeComputerSetupGatewayCommand({ request })),
      input.live,
    ),
    makeAppPlacesLayer(runCommand(makeAppPlacesGatewayCommand({ request }))),
    makeComputerStorageLayer(
      runCommand(makeComputerStorageGatewayCommand({ request })),
      input.live,
    ),
    makeNetworkOptionsLayer(
      runCommand(makeNetworkOptionsGatewayCommand({ request })),
      input.live,
    ),
    makeHostedSetupLayer(
      runCommand(makeHostedSetupGatewayCommand({ request })),
      input.live,
    ),
    makeUsageLayer(runCommand(makeUsageGatewayCommand({ request }))),
    makeSpacePluginsLayer(
      runCommand(makeSpacePluginsGatewayCommand({ request })),
      input.live,
    ),
    makeVaultLayer(runCommand(makeVaultGatewayCommand({ request }))),
    makeKeyboardShortcutsLayer({
      invoke: runCommand(
        makeKeyboardShortcutsGatewayCommand({
          request,
          platform: shellPlatform,
        }),
      ),
      onChange: applyOuterClientKeyboardShortcuts,
    }),
  )
}

function openSetupPage(url: string) {
  if (!URL.canParse(url)) return
  const parsed = new URL(url)
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return
  window.open(parsed.toString(), "_blank", "noopener,noreferrer")
}
