import type { PluginModelAccessProviderDefinition } from "@outer/authoring"
import type { SandboxModelProviderMetadata } from "@outer/services/sandbox"

export function providerModelMetadata(
  providers: ReadonlyArray<PluginModelAccessProviderDefinition>,
): ReadonlyArray<SandboxModelProviderMetadata> {
  const byModel = new Map<string, SandboxModelProviderMetadata>()
  for (const provider of providers) {
    const providerID = provider.id.trim()
    if (!providerID) continue
    for (const model of provider.models ?? []) {
      const modelID = model.id.trim()
      if (!modelID) continue
      const key = `${providerID}:${modelID}`
      if (byModel.has(key)) continue
      const metadata: SandboxModelProviderMetadata = {
        providerID,
        modelID,
        input: [...model.input],
      }
      if (model.speedTiers?.length) metadata.speedTiers = model.speedTiers
      if (model.speedTierMappings)
        metadata.speedTierMappings = model.speedTierMappings
      byModel.set(key, metadata)
    }
  }
  return [...byModel.values()]
}
