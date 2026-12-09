import type { GatewayPlugin, SpaceRules } from "@outer/gate"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import { Effect, Schema } from "effect"
import { productPreparedCapabilityCards } from "#outer/plugins/space-service-catalog"
import { pinnedPluginProviders } from "#outer/spaces/services/pinned-plugin-providers"
import { resolvedSpaceCompositionFromDeclaration } from "#outer/spaces/space-composition"

export function resolveCollectivePreparedComposition(input: {
  readonly productPlugins: ReadonlyArray<GatewayPlugin>
  readonly declaration: SpaceRules
}) {
  return Effect.gen(function* () {
    const cards = yield* productPreparedCapabilityCards(input.productPlugins)
    const providers = yield* Effect.forEach(cards, (service) =>
      Effect.gen(function* () {
        const capabilities = yield* Schema.decodeUnknownEffect(
          Schema.Array(GatewayRecordSchema),
        )(service.provides)
        return {
          id: service.providerId,
          displayName: service.displayName,
          description: service.description,
          globallyActive: true,
          pluginId: service.pluginId,
          settings: service.providerSettings,
          settingsForm: service.settingsForm,
          source: { pluginId: service.pluginId },
          capabilities,
          runtimeMetadata: service.providerMetadata,
        }
      }),
    )
    return resolvedSpaceCompositionFromDeclaration({
      declaration: input.declaration,
      providers: pinnedPluginProviders({
        pins: input.declaration.plugins,
        providers,
      }),
    })
  })
}
