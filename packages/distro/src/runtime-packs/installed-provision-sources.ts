import { Effect } from "effect"
import {
  type LoadedPlugin,
  loadedPluginCopies,
} from "#outer/plugins/loaded-plugins-service"
import {
  RuntimePackProvisionSourceError,
  runtimePackProvisionSourcesFromPlugin,
} from "#outer/runtime-packs/provision-sources"
import type { RuntimePackProvisionSource } from "#outer/runtime-packs/provision-admission"

export type RuntimePackOfferingPlugin = {
  readonly pluginId: string
  readonly declaredPackIds: ReadonlyArray<string>
  readonly sources: ReadonlyArray<RuntimePackProvisionSource>
}

const offeringsByPlugin = new WeakMap<LoadedPlugin, RuntimePackOfferingPlugin>()

export function installedRuntimePackPlugins() {
  return Effect.gen(function* () {
    const plugins = [
      ...new Map(
        (yield* loadedPluginCopies).map((plugin) => [plugin.pluginKey, plugin]),
      ).values(),
    ]
    return yield* Effect.forEach(plugins, (plugin) =>
      Effect.gen(function* () {
        const known = offeringsByPlugin.get(plugin)
        if (known !== undefined) return known
        const manifest = plugin.artifact.manifest
        const sources = yield* runtimePackProvisionSourcesFromPlugin({
          sourceKind: "artifact",
          pluginId: manifest.id,
          pluginKey: plugin.pluginKey,
          artifactRoot: plugin.root,
          entrypoint: manifest.entrypoint,
          artifactFingerprint: plugin.checksum,
          activationEvents: [],
          permissions: manifest.permissions,
          auxiliaryInstallables: manifest.auxiliaryInstallables ?? [],
          runtimePacks: manifest.runtimePacks ?? [],
          runtimePackProvisions: manifest.runtimePackProvisions ?? [],
          serviceSettings: null,
          userSettings: null,
          providers: [],
          trustClass: "untrusted",
        })
        const offering: RuntimePackOfferingPlugin = {
          pluginId: manifest.id,
          declaredPackIds: [
            ...(manifest.runtimePacks ?? []),
            ...(manifest.runtimePackProvisions ?? []),
          ].map(({ packId }) => String(packId)),
          sources,
        }
        offeringsByPlugin.set(plugin, offering)
        return offering
      }),
    )
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RuntimePackProvisionSourceError
        ? cause
        : new RuntimePackProvisionSourceError({
            message: "Installed runtime-pack provider supply is invalid.",
            cause,
          }),
    ),
  )
}
