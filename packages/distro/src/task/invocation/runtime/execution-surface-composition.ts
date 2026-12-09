import type { GatewayRuntimePlan, GatewayRecord } from "@outer/gate"
import { Predicate, Schema } from "effect"
import type { SpaceBindingRecord } from "#outer/spaces/repository"
import {
  type CatalogProviderDescriptor,
  pinnedPluginProviders,
} from "#outer/spaces/services/pinned-plugin-providers"
import {
  mergeResolvedSpaceCompositions,
  resolvedSpaceComposition,
  resolvedSpaceCompositionFromManifest,
} from "#outer/spaces/space-composition"

function recordFromUnknown(value: unknown): GatewayRecord {
  return Predicate.isObject(value) ? value : {}
}

function nullableRecordFromUnknown(
  value: unknown,
): GatewayRecord | null | undefined {
  if (Predicate.isNull(value)) return null
  return Predicate.isObject(value) ? value : undefined
}

function recordArrayFromUnknown(value: unknown) {
  return Schema.is(Schema.Array(Schema.Unknown))(value)
    ? value.flatMap((entry) => {
        const record = nullableRecordFromUnknown(entry)
        return record ? [record] : []
      })
    : []
}

function stringFromUnknown(value: unknown): string | null {
  return Schema.is(Schema.String)(value) && value.trim() ? value.trim() : null
}

function selectedExecutionSurfaceBinding(input: {
  readonly plan: GatewayRuntimePlan
  readonly spaceBindings?: ReadonlyArray<SpaceBindingRecord>
  readonly spaceId: string
}): string | undefined {
  const surfaceByProviderId = new Map<string, string>()
  for (const service of input.plan.capabilityModules.providers) {
    const serviceRecord = recordFromUnknown(service)
    const providerId =
      stringFromUnknown(serviceRecord.providerId) ??
      stringFromUnknown(serviceRecord.serviceId)
    if (!providerId) continue

    const runtime = recordFromUnknown(serviceRecord.runtime)
    const runtimeSurfaceId = stringFromUnknown(runtime.executionSurfaceId)
    if (runtimeSurfaceId) {
      surfaceByProviderId.set(providerId, runtimeSurfaceId)
      continue
    }

    const capabilities = Array.isArray(serviceRecord.capabilities)
      ? serviceRecord.capabilities
      : []
    const surfaceId = capabilities
      .map(recordFromUnknown)
      .find((provide) => provide.type === "execution_surface")?.surfaceId
    const provideSurfaceId = stringFromUnknown(surfaceId)
    if (provideSurfaceId) {
      surfaceByProviderId.set(providerId, provideSurfaceId)
    }
  }
  const latestEnabledBinding = (input.spaceBindings ?? [])
    .filter(
      (binding) =>
        binding.spaceId === input.spaceId &&
        binding.kind === "provider_selection" &&
        binding.role === "execution_surface" &&
        binding.enabled &&
        surfaceByProviderId.has(binding.itemId),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0]

  return latestEnabledBinding
    ? surfaceByProviderId.get(latestEnabledBinding.itemId)
    : undefined
}

function planProviders(
  plan: GatewayRuntimePlan,
): ReadonlyArray<CatalogProviderDescriptor> {
  return plan.capabilityModules.providers.flatMap((provider) => {
    const record = recordFromUnknown(provider)
    const providerId = stringFromUnknown(record.providerId)
    if (!providerId) return []

    const pluginId = stringFromUnknown(record.pluginId)
    const pluginKey = stringFromUnknown(record.pluginKey)
    const sourceId = stringFromUnknown(record.sourceId)
    const pluginDisplayName = stringFromUnknown(record.pluginDisplayName)
    const packageSourceType = stringFromUnknown(record.packageSourceType)
    const settings = nullableRecordFromUnknown(record.settings)
    const settingsForm = nullableRecordFromUnknown(record.settingsForm)
    const protocol = nullableRecordFromUnknown(record.protocol)
    const runtimeMetadata = nullableRecordFromUnknown(record.runtimeMetadata)
    const sourceMetadata = recordFromUnknown(record.sourceMetadata)
    let source: GatewayRecord = {
      ...sourceMetadata,
    }
    if (pluginId) {
      source = { ...source, pluginId }
    }
    if (pluginKey) {
      source = { ...source, pluginKey }
    }
    if (sourceId) {
      source = { ...source, sourceId }
    }

    let descriptor: CatalogProviderDescriptor = {
      id: providerId,
      displayName:
        stringFromUnknown(record.displayName) ??
        stringFromUnknown(record.name) ??
        providerId,
      description: stringFromUnknown(record.description),
      globallyActive: record.enabled !== false,
      capabilities: recordArrayFromUnknown(record.capabilities),
    }
    if (pluginId) {
      descriptor = { ...descriptor, pluginId }
    }
    if (pluginDisplayName) {
      descriptor = { ...descriptor, pluginDisplayName }
    }
    if (packageSourceType) {
      descriptor = { ...descriptor, packageSourceType }
    }
    if (settings !== undefined) {
      descriptor = { ...descriptor, settings }
    }
    if (settingsForm !== undefined) {
      descriptor = { ...descriptor, settingsForm }
    }
    if (protocol !== undefined) {
      descriptor = { ...descriptor, protocol }
    }
    if (Object.keys(source).length > 0) {
      descriptor = { ...descriptor, source }
    }
    if (runtimeMetadata !== undefined) {
      descriptor = { ...descriptor, runtimeMetadata }
    }
    return [descriptor]
  })
}

type PinnedComposition = ReturnType<typeof resolvedSpaceCompositionFromManifest>

const pinnedCompositions = new WeakMap<
  GatewayRuntimePlan,
  WeakMap<PinnedComposition, Map<string, PinnedComposition>>
>()

export function compositionWithPinnedProviders(input: {
  readonly composition: PinnedComposition
  readonly plan: GatewayRuntimePlan
  readonly pluginIds: ReadonlyArray<string>
}): PinnedComposition {
  const ofPlan =
    pinnedCompositions.get(input.plan) ??
    new WeakMap<PinnedComposition, Map<string, PinnedComposition>>()
  pinnedCompositions.set(input.plan, ofPlan)
  const ofComposition =
    ofPlan.get(input.composition) ?? new Map<string, PinnedComposition>()
  ofPlan.set(input.composition, ofComposition)
  const key = JSON.stringify(input.pluginIds)
  const held = ofComposition.get(key)
  if (held !== undefined) return held
  const pinned = pinnedCompositionOf(input)
  ofComposition.set(key, pinned)
  return pinned
}

function pinnedCompositionOf(input: {
  readonly composition: PinnedComposition
  readonly plan: GatewayRuntimePlan
  readonly pluginIds: ReadonlyArray<string>
}): PinnedComposition {
  const inUse = pinnedPluginProviders({
    pins: input.pluginIds.map((id) => ({ id })),
    providers: planProviders(input.plan),
  })
  if (inUse.length === 0) return input.composition
  return mergeResolvedSpaceCompositions(
    input.composition,
    resolvedSpaceComposition({ providers: inUse }),
  )
}

export function compositionWithSelectedExecutionSurfaceBinding(input: {
  readonly composition: ReturnType<typeof resolvedSpaceCompositionFromManifest>
  readonly plan: GatewayRuntimePlan
  readonly requestedExecutionSurfaceId?: string
  readonly spaceBindings?: ReadonlyArray<SpaceBindingRecord>
  readonly spaceId: string
}): ReturnType<typeof resolvedSpaceCompositionFromManifest> {
  const executionSurfaceId =
    input.requestedExecutionSurfaceId?.trim() ||
    selectedExecutionSurfaceBinding({
      plan: input.plan,
      spaceBindings: input.spaceBindings,
      spaceId: input.spaceId,
    })
  if (!executionSurfaceId) return input.composition
  const selected = input.composition.executionSurfaces.filter(
    (surface) => surface.surfaceId === executionSurfaceId,
  )
  return selected.length === 0
    ? input.composition
    : { ...input.composition, executionSurfaces: selected }
}
