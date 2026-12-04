import { GatewayRecordSchema, type SpaceRules } from "@outer/gate"
import { Cause, Effect, Option, Schema } from "effect"
import { SpaceServiceCatalog } from "#outer/plugins/space-service-catalog"
import { pinnedPluginProviders } from "#outer/spaces/services/pinned-plugin-providers"
import type { SpaceCompositionProviderDescriptor } from "#outer/spaces/space-composition"
import type * as Crypto from "@outer/utils/crypto"

const decodeProviderCapabilities = Schema.decodeUnknownSync(
  Schema.Array(GatewayRecordSchema),
)

export function pinnedProvidersForDeclaration(input: {
  readonly declaration: SpaceRules
}): Effect.Effect<
  ReadonlyArray<SpaceCompositionProviderDescriptor>,
  never,
  Crypto.Crypto
> {
  return Effect.gen(function* () {
    if (input.declaration.plugins.length === 0) return []
    const catalog = yield* Effect.serviceOption(SpaceServiceCatalog)
    if (Option.isNone(catalog)) {
      yield* Effect.logWarning(
        "A Space's plugins were resolved where the plugin catalog is not available, so what its plugins bring, such as skills, is left out.",
        { code: "plugin_catalog_missing" },
      )
      return []
    }
    const snapshot = yield* catalog.value.search({ activeOnly: true })
    return pinnedPluginProviders({
      pins: input.declaration.plugins,
      providers: snapshot.services
        .filter((service) => service.status === "active")
        .map((service) => ({
          id: service.providerId,
          displayName: service.displayName,
          description: service.description,
          globallyActive: true,
          pluginId: service.pluginId,
          settings: service.providerSettings,
          settingsForm: service.settingsForm,
          source: { pluginId: service.pluginId },
          capabilities: decodeProviderCapabilities(service.provides),
          runtimeMetadata: service.providerMetadata,
        })),
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A Space's plugins could not be read from the plugin catalog, so what its plugins bring, such as skills, is left out.",
            { code: "plugin_catalog_failed", cause: Cause.pretty(cause) },
          ).pipe(Effect.as([])),
    ),
  )
}
