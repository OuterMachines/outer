import type { GatewayRecord } from "@outer/gate/contracts/common"
import { UsersAuthService } from "@outer/gate"
import { Effect, Option, Schema } from "effect"
import { inferredPluginActivationEvents } from "#outer/plugins/artifact-activation"
import {
  type LoadedPlugin,
  LoadedPlugins,
  type PluginLoadRefusal,
} from "#outer/plugins/loaded-plugins-service"
import {
  applicablePlace,
  CurrentPluginScope,
  type PluginScope,
  selectForScope,
} from "#outer/plugins/plugin-scope"
import {
  hasSecretRefs,
  resolvedPluginSettings,
} from "#outer/plugins/plugin-secret-settings"
import {
  capabilityRecords,
  decodeRuntimeSource,
  type GatewayPluginArtifactRuntimeSource,
  providerSwitchedOn,
  recordField,
  stringArrayField,
} from "#outer/plugins/runtime-source-schema"

const decodeRecordOption = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown),
)

type CachedRuntimeSource = {
  readonly pluginKey: string
  readonly root: string
  readonly fingerprint: string
  readonly product: boolean
  readonly places: LoadedPlugin["places"]
  readonly source: GatewayPluginArtifactRuntimeSource
}

const runtimeSourcesByArtifact = new WeakMap<
  LoadedPlugin["artifact"],
  Map<LoadedPlugin["places"][number] | null, CachedRuntimeSource>
>()

function samePlaces(
  left: LoadedPlugin["places"],
  right: LoadedPlugin["places"],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1)
    if (left[i] !== right[i]) return false
  return true
}

export function sourceFromLoadedPlugin(
  plugin: LoadedPlugin,
  input: {
    readonly person: string | null
    readonly scope: PluginScope | null
  } = { person: null, scope: null },
): GatewayPluginArtifactRuntimeSource {
  const place = applicablePlace(plugin.places, input)
  const known = runtimeSourcesByArtifact.get(plugin.artifact)?.get(place)
  if (
    known !== undefined &&
    known.pluginKey === plugin.pluginKey &&
    known.root === plugin.root &&
    known.fingerprint === plugin.fingerprint &&
    known.product === plugin.product &&
    samePlaces(known.places, plugin.places)
  )
    return known.source
  const manifest = Option.getOrElse(
    decodeRecordOption(plugin.artifact.manifest),
    (): GatewayRecord => ({}),
  )
  const contributes =
    recordField(plugin.artifact.contributions.contributes) ?? {}
  const source: GatewayRecord = {
    sourceKind: "artifact",
    pluginId: plugin.pluginId,
    pluginKey: plugin.pluginKey,
    artifactRoot: plugin.root,
    entrypoint: plugin.artifact.manifest.entrypoint,
    artifactFingerprint: plugin.fingerprint,
    activationEvents: inferredPluginActivationEvents({
      activationEvents: stringArrayField(
        plugin.artifact.contributions.activationEvents,
      ),
      contributes,
    }),
    permissions: stringArrayField(manifest.permissions),
    auxiliaryInstallables: capabilityRecords(manifest.auxiliaryInstallables),
    runtimePacks: capabilityRecords(manifest.runtimePacks),
    runtimePackProvisions: capabilityRecords(manifest.runtimePackProvisions),
    requestReviewers: capabilityRecords(contributes.requestReviewers),
    spaceDeclarations:
      plugin.artifact.contributions.contributes.spaceDeclarations,
    bundleManifest: plugin.bundleManifest,
    trustClass: plugin.product ? "product" : "untrusted",
    serviceSettings: null,
    userSettings: place?.options ?? null,
    providers: capabilityRecords(contributes.providers).map((provider) =>
      providerSwitchedOn(provider, place?.providers ?? {}),
    ),
    pinnedIn: plugin.places,
  }
  if (contributes.triggerSurface)
    source.triggerSurface = contributes.triggerSurface
  const remoteMcpServers =
    plugin.artifact.contributions.contributes.remoteMcpServers
  if (remoteMcpServers !== undefined) source.remoteMcpServers = remoteMcpServers
  const hostPlaces = plugin.artifact.contributions.contributes.hostPlaces
  if (hostPlaces !== undefined) source.hostPlaces = hostPlaces
  const decoded = decodeRuntimeSource(source)
  let byPlace = runtimeSourcesByArtifact.get(plugin.artifact)
  if (byPlace === undefined) {
    byPlace = new Map()
    runtimeSourcesByArtifact.set(plugin.artifact, byPlace)
  }
  byPlace.set(place, {
    pluginKey: plugin.pluginKey,
    root: plugin.root,
    fingerprint: plugin.fingerprint,
    product: plugin.product,
    places: plugin.places,
    source: decoded,
  })
  return decoded
}

export function pluginScopeForSpace(input: {
  readonly spaceId: string | null
  readonly personId: string
}): Effect.Effect<PluginScope, never, LoadedPlugins> {
  return Effect.gen(function* () {
    const loaded = yield* LoadedPlugins
    return yield* loaded.scopeOf({
      spaceId: input.spaceId,
      person: input.personId,
    })
  })
}

export type DuringPluginReload = "wait" | "use_latest"

export function loadedPluginsForUser(
  personId: string,
  input: {
    readonly scope?: PluginScope | null
    readonly duringReload?: DuringPluginReload
  } = {},
) {
  return Effect.gen(function* () {
    const loadedPlugins = yield* LoadedPlugins
    const loaded = yield* input.duringReload === "use_latest"
      ? loadedPlugins.latest
      : loadedPlugins.current
    const scope = input.scope ?? (yield* CurrentPluginScope)
    const person = personId
    if (scope !== null)
      return {
        person,
        scope,
        plugins: selectForScope(loaded.plugins, {
          scope,
          pluginId: (plugin) => plugin.pluginId,
          places: (plugin) => plugin.places,
        }),
      }
    const spaces = yield* loadedPlugins.ownSpacesOf(person)
    return {
      person,
      scope,
      plugins: loaded.plugins.filter((plugin) =>
        plugin.places.some(
          (place) =>
            (place.account && place.person === person) ||
            (!place.account && spaces.has(place.spaceId)),
        ),
      ),
    }
  })
}

export function listActiveGatewayPluginRuntimeSourcesForUser(
  personId: string,
  input: {
    readonly scope?: PluginScope | null
    readonly duringReload?: DuringPluginReload
  } = {},
) {
  return loadedPluginsForUser(personId, input).pipe(
    Effect.flatMap(({ person, plugins, scope }) =>
      Effect.forEach(plugins, (plugin) => {
        const source = sourceFromLoadedPlugin(plugin, { person, scope })
        const place = applicablePlace(plugin.places, { person, scope })
        return place === null || !hasSecretRefs(source.userSettings)
          ? Effect.succeed(source)
          : resolvedPluginSettings({
              pluginId: plugin.pluginId,
              spaceId: place.spaceId,
              settings: source.userSettings ?? {},
            }).pipe(Effect.map((userSettings) => ({ ...source, userSettings })))
      }),
    ),
  )
}

export const listInstalledGatewayPluginRuntimeSourcesForUser =
  listActiveGatewayPluginRuntimeSourcesForUser

export type UnavailablePreparedPluginSource = {
  readonly pluginId: string
  readonly displayName: string
  readonly version: string | null
  readonly reason:
    | "invalid_metadata"
    | "missing_artifact"
    | "invalid_descriptor"
}

function unavailableOf(
  refusal: PluginLoadRefusal,
): UnavailablePreparedPluginSource {
  return {
    pluginId: refusal.pluginId,
    displayName: refusal.pluginId,
    version: refusal.checksum,
    reason:
      refusal.reason === "copy_unavailable"
        ? "missing_artifact"
        : refusal.reason === "checksum_mismatch"
          ? "invalid_descriptor"
          : "invalid_metadata",
  }
}

export function administrativePreparedPluginSourceInventory(input: {
  readonly personId: string
  readonly scope?: PluginScope | null
}) {
  return Effect.gen(function* () {
    const sources = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
      input,
    )
    const refusals = yield* pluginLoadRefusalsForUser(input.personId)
    return {
      sources,
      unavailable: refusals.map(unavailableOf),
    }
  })
}

export function listActiveGatewayPluginRuntimeSources() {
  return Effect.gen(function* () {
    const personId = yield* (yield* UsersAuthService).currentPersonId()
    return yield* listActiveGatewayPluginRuntimeSourcesForUser(personId)
  })
}

function pluginLoadRefusalsForUser(personId: string) {
  return Effect.gen(function* () {
    const loadedPlugins = yield* LoadedPlugins
    const loaded = yield* loadedPlugins.current
    const person = personId
    const spaces = yield* loadedPlugins.ownSpacesOf(person)
    return loaded.refused.filter((refusal: PluginLoadRefusal) =>
      refusal.places.some(
        (place) =>
          (place.account && place.person === person) ||
          (!place.account && spaces.has(place.spaceId)),
      ),
    )
  })
}
