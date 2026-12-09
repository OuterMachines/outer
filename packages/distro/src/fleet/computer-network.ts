import {
  NETWORK_OPTIONS_ENV,
  type NetworkOptionCredential,
  type NetworkOptionsOverride,
} from "@outer/gate/contracts/network-option"
import type { RuntimeSecretStoreServiceApi } from "@outer/services/secret-store"
import { Data, Effect, Option, Redacted } from "effect"
import type { ProductDistributionPlugin } from "#outer/distribution/product-distribution"
import {
  fleetProviderCredentialRef,
  newestFleetProviderCredential,
} from "#outer/fleet/provider-credentials"

export class FleetNetworkUnavailableError extends Data.TaggedError(
  "FleetNetworkUnavailable",
)<{ readonly message: string }> {}

export type HostedNetworkOption = {
  readonly optionId: string
  readonly label: string
  readonly credential: NetworkOptionCredential | undefined
}

const unavailable = (message: string) =>
  new FleetNetworkUnavailableError({ message })

const credentialProviderId = (optionId: string) => `network:${optionId}`

const networkOptionPlugins = (
  plugins: ReadonlyArray<ProductDistributionPlugin>,
) =>
  plugins.filter(
    (plugin) =>
      plugin.isDefault && plugin.pluginJson.networkOption !== undefined,
  )

export function hostedNetworkOptions(
  plugins: ReadonlyArray<ProductDistributionPlugin>,
): ReadonlyArray<HostedNetworkOption> {
  return networkOptionPlugins(plugins).flatMap((plugin) => {
    const declared = plugin.pluginJson.networkOption
    if (declared?.hosted === undefined) return []
    return [
      {
        optionId: plugin.pluginJson.id,
        label: declared.label,
        credential: declared.hosted.credential,
      },
    ]
  })
}

export function chosenHostedNetwork(input: {
  readonly plugins: ReadonlyArray<ProductDistributionPlugin>
  readonly optionId: string | undefined
}) {
  const offered = hostedNetworkOptions(input.plugins)
  if (input.optionId !== undefined) {
    const named = offered.find((option) => option.optionId === input.optionId)
    return named === undefined
      ? Effect.fail(
          unavailable(
            `${input.optionId} is not a network option this Outer can make a hosted computer reachable through.`,
          ),
        )
      : Effect.succeed(named)
  }
  if (offered.length === 1) return Effect.succeed(offered[0]!)
  return Effect.fail(
    unavailable(
      offered.length === 0
        ? "This Outer has no network option that makes a hosted computer reachable, so it cannot set one up."
        : `Name the network option the hosted computer is reached through: ${offered.map((option) => option.optionId).join(" or ")}.`,
    ),
  )
}

export function hostedNetworkOptionsSetting(input: {
  readonly plugins: ReadonlyArray<ProductDistributionPlugin>
  readonly chosen: HostedNetworkOption
}) {
  const override: NetworkOptionsOverride = Object.fromEntries(
    networkOptionPlugins(input.plugins).map((plugin) => [
      plugin.pluginJson.id,
      { on: plugin.pluginJson.id === input.chosen.optionId },
    ]),
  )
  return { [NETWORK_OPTIONS_ENV]: JSON.stringify(override) }
}

export function networkCredentialFor(input: {
  readonly secretStore: RuntimeSecretStoreServiceApi
  readonly personId: string
  readonly network: HostedNetworkOption
}) {
  return Effect.gen(function* () {
    const declared = input.network.credential
    if (declared === undefined)
      return yield* unavailable(
        `${input.network.label} joins a hosted computer only through its sign-in link.`,
      )
    const stored = yield* newestFleetProviderCredential({
      secretStore: input.secretStore,
      personId: input.personId,
      providerId: credentialProviderId(input.network.optionId),
    })
    if (Option.isNone(stored))
      return yield* unavailable(
        `${input.network.label} needs your ${declared.label} before a hosted computer can join with it, so store it first.`,
      )
    if (!new RegExp(declared.pattern, "u").test(Redacted.value(stored.value)))
      return yield* unavailable(
        `The stored ${declared.label} is not in the form ${input.network.label} accepts, so store it again.`,
      )
    return stored.value
  })
}

export function storeNetworkCredential(input: {
  readonly plugins: ReadonlyArray<ProductDistributionPlugin>
  readonly secretStore: RuntimeSecretStoreServiceApi
  readonly personId: string
  readonly optionId: string
  readonly secretValue: string
}) {
  return Effect.gen(function* () {
    const network = hostedNetworkOptions(input.plugins).find(
      (candidate) => candidate.optionId === input.optionId,
    )
    const declared = network?.credential
    if (network === undefined || declared === undefined)
      return yield* unavailable(
        `${input.optionId} is not a network option that joins a hosted computer with a credential.`,
      )
    if (!new RegExp(declared.pattern, "u").test(input.secretValue))
      return yield* unavailable(
        `That is not a ${declared.label} in the form ${network.label} accepts.`,
      )
    yield* input.secretStore.set({
      ref: yield* fleetProviderCredentialRef({
        personId: input.personId,
        providerId: credentialProviderId(input.optionId),
      }),
      value: input.secretValue,
    })
    return { pluginId: input.optionId, stored: true }
  })
}

export function networkCredentialStatus(input: {
  readonly secretStore: RuntimeSecretStoreServiceApi
  readonly personId: string
  readonly optionId: string
}) {
  return newestFleetProviderCredential({
    secretStore: input.secretStore,
    personId: input.personId,
    providerId: credentialProviderId(input.optionId),
  }).pipe(
    Effect.map((stored) => ({
      pluginId: input.optionId,
      stored: Option.isSome(stored),
    })),
  )
}
