import {
  CredentialProviderDescriptorSchema,
  type ProviderAuthBilling,
} from "@outer/services/provider-auth"
import { Effect, Option, Ref, Schema } from "effect"
import {
  type LoadedPlugin,
  LoadedPluginsSnapshot,
} from "#outer/plugins/loaded-plugins-service"
import { inCredentialOwnershipOrder } from "#outer/plugins/runtime-source-schema"

export type CredentialPricing = {
  readonly priceProviderId: string
  readonly billing: ProviderAuthBilling
}

type CredentialPricingRequest = {
  readonly credentialProviderId: string
  readonly credentialType: "api_key" | "oauth" | null
}

export type CredentialPricingLookup = (
  input: CredentialPricingRequest,
) => Effect.Effect<CredentialPricing>

const decodeRegistry = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("credential_provider_registry"),
    providers: Schema.Array(Schema.Unknown),
  }),
)
const decodeDescriptor = Schema.decodeUnknownOption(
  CredentialProviderDescriptorSchema,
)

function signInMethodTypes(
  credentialType: CredentialPricingRequest["credentialType"],
): ReadonlyArray<string> {
  if (credentialType === null) return []
  return credentialType === "api_key"
    ? ["api_key"]
    : ["oauth", "token", "device_code"]
}

function declaredCredentialProviders(plugins: ReadonlyArray<LoadedPlugin>) {
  return inCredentialOwnershipOrder(plugins, (plugin) => ({
    pluginId: plugin.pluginId,
    providers: plugin.artifact.contributions.contributes.providers,
  })).flatMap((plugin) =>
    (plugin.artifact.contributions.contributes.providers ?? []).flatMap(
      (provider) =>
        provider.capabilities.flatMap((capability) => {
          const registry = decodeRegistry(capability)
          return Option.isNone(registry)
            ? []
            : registry.value.providers.flatMap((descriptor) => {
                const decoded = decodeDescriptor(descriptor)
                return Option.isSome(decoded) ? [decoded.value] : []
              })
        }),
    ),
  )
}

function declaredPricing(
  descriptors: ReturnType<typeof declaredCredentialProviders>,
  input: CredentialPricingRequest,
): CredentialPricing {
  const descriptor = descriptors.find(
    (candidate) => candidate.id === input.credentialProviderId,
  )
  const methods = descriptor?.methods ?? []
  const kinds = signInMethodTypes(input.credentialType)
  const used = methods.filter((method) => kinds.includes(method.type))
  const billed = used.length > 0 ? used : methods
  return {
    priceProviderId:
      descriptor?.listPriceProviderId?.trim() || input.credentialProviderId,
    billing:
      billed.length > 0 &&
      billed.every((method) => method.billing === "subscription")
        ? "subscription"
        : "metered",
  }
}

export const credentialPricingLookup = Effect.gen(function* () {
  const snapshot = yield* Effect.serviceOption(LoadedPluginsSnapshot)
  let held:
    | {
        readonly plugins: ReadonlyArray<LoadedPlugin>
        readonly descriptors: ReturnType<typeof declaredCredentialProviders>
      }
    | undefined
  const lookup: CredentialPricingLookup = (input) =>
    Effect.gen(function* () {
      const plugins = Option.isSome(snapshot)
        ? yield* Ref.get(snapshot.value)
        : []
      if (held?.plugins !== plugins)
        held = { plugins, descriptors: declaredCredentialProviders(plugins) }
      return declaredPricing(held.descriptors, input)
    })
  return lookup
})
