import type { PluginSpaceEnablement, SpaceOperationContext } from "@outer/gate"
import {
  PluginSpaceUsageResultSchema,
  PLUGIN_SPACE_USAGE_SCHEMA_VERSION,
} from "@outer/gate"
import { Effect, Schema } from "effect"
import type { ProjectionData } from "#outer/spaces/services/space-projection-data"
import { buildProjectionData } from "#outer/spaces/services/space-projection-data"
import { allSpaces } from "#outer/spaces/services/space-projection/space"
import { listServices } from "#outer/spaces/services/space-projection/services"

function stringField(value: string | null | undefined): string | null {
  return value?.trim() || null
}

type PluginIdentity = {
  readonly pluginId: string
  readonly displayName: string
}

function pluginIdentities(data: ProjectionData): ReadonlyArray<PluginIdentity> {
  const identities = new Map<string, string>()
  for (const service of data.serviceRegistryDescriptors) {
    const pluginId = stringField(service.pluginId)
    if (!pluginId || identities.has(pluginId)) continue
    identities.set(pluginId, stringField(service.pluginDisplayName) ?? pluginId)
  }
  for (const view of data.spaceRules)
    for (const pin of view.file.plugins)
      if (!identities.has(pin.id)) identities.set(pin.id, pin.id)
  return [...identities]
    .map(([pluginId, displayName]) => ({ pluginId, displayName }))
    .sort((left, right) => (left.pluginId < right.pluginId ? -1 : 1))
}

type SpaceEnabled = {
  readonly spaceSlug: string
  readonly displayName: string
  readonly pinnedPluginIds: ReadonlySet<string>
  readonly enabledContributionIds: ReadonlySet<string>
}

function spacesEnabled(data: ProjectionData) {
  const pinsBySlug = new Map(
    data.spaceRules.map((view) => [
      view.spaceSlug,
      new Set(view.file.plugins.map((pin) => pin.id)),
    ]),
  )
  return allSpaces(data).pipe(
    Effect.map((spaces) =>
      spaces.map(
        (space): SpaceEnabled => ({
          spaceSlug: space.slug,
          displayName: space.displayName,
          pinnedPluginIds: pinsBySlug.get(space.slug) ?? new Set(),
          enabledContributionIds: new Set(
            listServices(data, space.slug).flatMap((service) =>
              service.enabled && service.globallyActive ? [service.id] : [],
            ),
          ),
        }),
      ),
    ),
  )
}

function enablementsForPlugin(input: {
  readonly spaces: ReadonlyArray<SpaceEnabled>
  readonly pluginId: string
  readonly contributionIds: ReadonlyArray<string>
}): ReadonlyArray<PluginSpaceEnablement> {
  return input.spaces
    .flatMap((space) => {
      const contributionIds = input.contributionIds
        .filter((contributionId) =>
          space.enabledContributionIds.has(contributionId),
        )
        .sort()
      return contributionIds.length > 0 ||
        space.pinnedPluginIds.has(input.pluginId)
        ? [
            {
              spaceSlug: space.spaceSlug,
              displayName: space.displayName,
              contributionIds,
            },
          ]
        : []
    })
    .sort((left, right) => (left.spaceSlug < right.spaceSlug ? -1 : 1))
}

export function pluginSpaceUsageForProjectionData(data: ProjectionData) {
  return Effect.gen(function* () {
    const spaces = yield* spacesEnabled(data)
    const servicesByPlugin = new Map<string, Array<string>>()
    for (const service of data.serviceRegistryDescriptors) {
      const pluginId = stringField(service.pluginId)
      if (!pluginId) continue
      servicesByPlugin.set(pluginId, [
        ...(servicesByPlugin.get(pluginId) ?? []),
        service.id,
      ])
    }
    return yield* Schema.decodeUnknownEffect(PluginSpaceUsageResultSchema, {
      onExcessProperty: "error",
    })({
      schemaVersion: PLUGIN_SPACE_USAGE_SCHEMA_VERSION,
      plugins: pluginIdentities(data).map((identity) => ({
        pluginId: identity.pluginId,
        displayName: identity.displayName,
        enabledIn: enablementsForPlugin({
          spaces,
          pluginId: identity.pluginId,
          contributionIds: servicesByPlugin.get(identity.pluginId) ?? [],
        }),
      })),
    })
  })
}

export function pluginSpaceUsage(context: SpaceOperationContext) {
  return Effect.gen(function* () {
    return yield* pluginSpaceUsageForProjectionData(
      yield* buildProjectionData(context),
    )
  })
}
