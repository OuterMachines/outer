import type { ManagedPluginFacts } from "@outer/gate/contracts/managed-policy"
import type { ProductPluginRole } from "@outer/gate/contracts/product-plugin-lifecycle"
import { Predicate } from "effect"
import type { ProductDistributionPlugin } from "#outer/distribution/product-distribution"
import { setupProcessorCapabilities } from "#outer/processor-setup/processor-setup-status"

const AGENT_CAPABILITIES = new Set([
  "processor",
  "model_provider",
  "model_access_provider",
  "credential_provider_registry",
])

export function productPluginRole(
  plugin: Pick<ProductDistributionPlugin, "contributions">,
): ProductPluginRole {
  const types = new Set<string>(
    (plugin.contributions.contributes.providers ?? []).flatMap((provider) =>
      (provider.capabilities ?? []).flatMap((capability) =>
        typeof capability.type === "string" ? [capability.type] : [],
      ),
    ),
  )
  if (types.has("place")) return "place"
  return [...types].some((type) => AGENT_CAPABILITIES.has(type))
    ? "agent"
    : "space"
}

const MODEL_CAPABILITIES = new Set([
  "model_provider",
  "model_access_provider",
  "credential_provider_registry",
])

export function managedPluginFacts(
  pluginId: string,
  plugin: ProductDistributionPlugin | undefined,
): ManagedPluginFacts {
  const providers = plugin?.contributions.contributes.providers ?? []
  const harnesses = setupProcessorCapabilities(providers).filter(
    (processor) => processor.setup !== null,
  )
  const types = providers.flatMap((provider) =>
    (provider.capabilities ?? []).flatMap((capability) =>
      typeof capability.type === "string" ? [capability.type] : [],
    ),
  )
  const kind =
    plugin === undefined
      ? ("plugin" as const)
      : plugin.isCore === true || productPluginRole(plugin) === "place"
        ? ("exempt" as const)
        : harnesses.length > 0
          ? ("harness" as const)
          : types.some((type) => MODEL_CAPABILITIES.has(type))
            ? ("provider" as const)
            : ("plugin" as const)
  return {
    id: pluginId,
    displayName: plugin?.pluginJson.displayName ?? pluginId,
    kind,
    processorIds: harnesses.map((processor) => processor.processorId),
    privateNetwork:
      plugin?.pluginJson.privateNetwork !== undefined ||
      plugin?.pluginJson.networkOption?.managedLimit === "tailscale",
  }
}

type Contributes = ProductDistributionPlugin["contributions"]["contributes"]

const contributesSomething = (value: Contributes[keyof Contributes]) =>
  value === true ||
  (Array.isArray(value) ? value.length > 0 : Predicate.isObject(value))

export function offeredToSpaces(
  plugin: Pick<ProductDistributionPlugin, "contributions" | "pluginJson">,
): boolean {
  const declared = plugin.pluginJson
  const option = declared.networkOption
  if (option === undefined) return true
  const helpers = new Set(option.nativeHelpers ?? [])
  return (
    Object.values(plugin.contributions.contributes).some(
      contributesSomething,
    ) ||
    declared.computerSetup !== undefined ||
    declared.privateNetwork !== undefined ||
    declared.vmSetup !== undefined ||
    [
      declared.runtimePacks,
      declared.runtimePackProvisions,
      declared.auxiliaryInstallables,
      declared.credentialOperationAdapters,
      declared.credentialHttpAdapters,
    ].some((entries) => (entries ?? []).length > 0) ||
    (declared.sidecars ?? []).some((sidecar) => !helpers.has(sidecar.id))
  )
}
