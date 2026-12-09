import {
  type GatewayIncludedPlugin,
  GatewayPluginJsonSchema,
  type GatewayRuntimePlan,
  GatewayRuntimePlanContext,
  Plugin,
  runtimePlanWithPluginModules,
} from "@outer/gate"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import type { LoadedPlugin } from "#outer/plugins/loaded-plugins-service"
import {
  type DuringPluginReload,
  loadedPluginsForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import {
  applicablePlace,
  CurrentPluginScope,
  type PluginScope,
} from "#outer/plugins/plugin-scope"
import {
  contributionsWithProviderSwitches,
  type PluginPinPlace,
} from "#outer/plugins/runtime-source-schema"

const decodePluginJson = Schema.decodeUnknownSync(GatewayPluginJsonSchema)
const decodeRecord = Schema.decodeUnknownSync(GatewayRecordSchema)

const includedByCopy = new WeakMap<
  LoadedPlugin["artifact"],
  Map<string, GatewayIncludedPlugin>
>()

function gatewayPluginFromLoaded(
  plugin: LoadedPlugin,
  place: PluginPinPlace | null = null,
): GatewayIncludedPlugin {
  const settings = place?.options ?? null
  const providers = place?.providers ?? {}
  const key = `${plugin.pluginKey}:${plugin.root}:${canonicalJson({ settings, providers })}`
  const variants =
    includedByCopy.get(plugin.artifact) ??
    new Map<string, GatewayIncludedPlugin>()
  includedByCopy.set(plugin.artifact, variants)
  const held = variants.get(key)
  if (held !== undefined) return held
  const included = Plugin.includePrepared(
    {
      pluginJson: decodePluginJson(
        Object.fromEntries(
          Object.entries(plugin.artifact.manifest).filter(
            ([, value]) => value !== null,
          ),
        ),
      ),
      contributions: decodeRecord(
        contributionsWithProviderSwitches(
          plugin.artifact.contributions,
          providers,
        ),
      ),
      integrity: decodeRecord(plugin.artifact.integrity),
      bundleManifest: plugin.bundleManifest ?? {},
      packageSpecifier: plugin.pluginId,
      managedPackageRoot: plugin.root,
    },
    {
      enabled: true,
      settings,
      pluginKey: plugin.pluginKey,
      sourceId: "pinned",
      sourceMetadata: {
        trustClass: plugin.product ? "product" : "untrusted",
        folderId: plugin.folderId,
        versionId: plugin.versionId,
        checksum: plugin.checksum,
      },
    },
  )
  variants.set(key, included)
  return included
}

export function runtimePlanWithLoadedPlugins(
  basePlan: GatewayRuntimePlan,
  plugins: ReadonlyArray<LoadedPlugin>,
  input: {
    readonly scope: PluginScope | null
    readonly person: string | null
  } = { scope: null, person: null },
) {
  return runtimePlanWithPluginModules(basePlan, [
    ...basePlan.pluginModules,
    ...plugins.map((plugin) =>
      gatewayPluginFromLoaded(plugin, applicablePlace(plugin.places, input)),
    ),
  ])
}

export function activeRuntimePlanForUser(
  personId: string,
  input: {
    readonly scope?: PluginScope | null
    readonly duringReload?: DuringPluginReload
  } = {},
) {
  return Effect.gen(function* () {
    const basePlan = yield* GatewayRuntimePlanContext
    const scope = input.scope ?? (yield* CurrentPluginScope)
    const { plugins, person } = yield* loadedPluginsForUser(personId, {
      scope,
      duringReload: input.duringReload,
    })
    return runtimePlanWithLoadedPlugins(basePlan, plugins, { scope, person })
  })
}

export function activeRuntimePlanForSpace(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const scope = yield* pluginScopeForSpace(input)
    return yield* activeRuntimePlanForUser(input.personId, { scope })
  })
}
