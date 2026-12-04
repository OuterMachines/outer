import { type ProjectionData } from "#outer/spaces/services/space-projection-data"

import { metadataString } from "#outer/spaces/services/space-projection/metadata"

import { type RuntimeProviderAvailabilityKind } from "#outer/spaces/services/space-projection/contracts"

import { listServices } from "#outer/spaces/services/space-projection/services"

import { selectedExecutionSurfaceIdForComposition } from "#outer/spaces/execution-surface-selection"

import { titleFromIdentifier } from "#outer/shared/format"

import { sourceProviderCapabilityDeclarations } from "#outer/plugins/runtime-source-schema"

import {
  type GatewayResolvedSpaceServices,
  type MutableSpaceContributionItem,
  type ProjectedServiceItem,
  type ProjectedSpaceResponse,
  type RuntimeProviderAvailabilitySummary,
} from "#outer/spaces/services/space-projection/contracts"

import { firstMetadataString } from "#outer/spaces/services/space-projection/metadata"

import { providerWorkspaceProviderCapabilityModules } from "@outer/gate"

import {
  activeGatewayPlugins,
  enabledGatewayServices,
} from "#outer/spaces/services/space-projection/services"

import { runtimeRecord } from "#outer/spaces/services/space-projection/snapshot"

function placeProviderSummaryFromRuntimeSources(input: {
  readonly data: ProjectionData
  readonly providerId: string
  readonly service?: ProjectedServiceItem
}): ProjectedSpaceResponse["sandbox"] | null {
  for (const source of input.data.activePluginRuntimeSources) {
    if (input.service?.pluginId && source.pluginId !== input.service.pluginId) {
      continue
    }
    for (const provider of sourceProviderCapabilityDeclarations(
      source,
      "workspace_provider",
    )) {
      const providerId =
        metadataString(provider.providerId) ?? metadataString(provider.id)
      if (providerId !== input.providerId) continue
      return {
        status: "selected",
        serviceId: input.service?.id ?? providerId,
        pluginKey: source.pluginKey ?? null,
        pluginId: source.pluginId,
        providerId,
        displayName:
          metadataString(provider.displayName) ??
          input.service?.displayName ??
          titleFromIdentifier(providerId),
        available: true,
        reason: null,
      }
    }
  }
  return null
}

export function placeProviderSummary(
  data: ProjectionData,
  spaceSlug?: string,
): ProjectedSpaceResponse["sandbox"] {
  const configuredService = spaceSlug
    ? listServices(data, spaceSlug).find(
        (service) =>
          service.enabled &&
          service.globallyActive &&
          service.workspaceProviderId,
      )
    : undefined
  const configuredProviderId = configuredService?.workspaceProviderId
  if (spaceSlug && !configuredProviderId) {
    return {
      status: "none",
      serviceId: null,
      pluginKey: null,
      pluginId: null,
      providerId: null,
      displayName: null,
      available: false,
      reason: "No place provider is enabled for this space.",
    }
  }
  if (configuredProviderId) {
    const runtimeSourceProvider = placeProviderSummaryFromRuntimeSources({
      data,
      providerId: configuredProviderId,
      service: configuredService,
    })
    if (runtimeSourceProvider) return runtimeSourceProvider
  }
  const provider = providerWorkspaceProviderCapabilityModules(
    data.plan.capabilityModules.providers,
  ).find(
    (module) =>
      (!configuredProviderId || module.providerId === configuredProviderId) &&
      activeGatewayPlugins(data).some(
        (plugin) => plugin.pluginKey === module.pluginKey,
      ),
  )
  if (!provider) {
    return {
      status: "none",
      serviceId: null,
      pluginKey: null,
      pluginId: null,
      providerId: null,
      displayName: null,
      available: false,
      reason: "No place provider is enabled for this space.",
    }
  }
  return {
    status: "selected",
    serviceId: configuredService?.id ?? null,
    pluginKey: provider.pluginKey,
    pluginId: provider.pluginId,
    providerId: provider.providerId,
    displayName:
      provider.displayName ?? titleFromIdentifier(provider.providerId),
    available: true,
    reason: null,
  }
}

export function providerAvailabilityRequestKey(input: {
  readonly kind: RuntimeProviderAvailabilityKind
  readonly id: string
}) {
  return `${input.kind}\0${input.id}`
}

export function providerAvailabilityFromMap(
  availabilityByKey: ReadonlyMap<string, RuntimeProviderAvailabilitySummary>,
  kind: RuntimeProviderAvailabilityKind,
  id: string | null | undefined,
) {
  return id
    ? (availabilityByKey.get(providerAvailabilityRequestKey({ kind, id })) ??
        null)
    : null
}

function projectServiceSelection(input: {
  readonly composition: GatewayResolvedSpaceServices | undefined
  readonly selectedEvidenceSearchProviderId: string | null
  readonly selectedExecutionSurfaceId: string | null
  readonly service: ReturnType<typeof listServices>[number]
}) {
  const service = input.service
  const projected: MutableSpaceContributionItem = {
    id: service.id,
    displayName: service.displayName,
    description: service.description,
    image: service.image,
    enabled: service.enabled,
    source: service.source,
    installed: service.installed,
    globallyActive: service.globallyActive,
    originKind: service.originKind,
    pluginId: service.pluginId,
    pluginDisplayName: service.pluginDisplayName,
    packageSourceType: service.packageSourceType,
    settings: service.settings,
    settingsForm: service.settingsForm,
    managedMcpServerIds: service.managedMcpServerIds,
    workingWords: service.workingWords,
    workingWordsMode: service.workingWordsMode,
    taskTrees: service.taskTrees,
    skills: service.skills,
    workspaceProviderId: service.workspaceProviderId,
    evidenceSearchProviderId: service.evidenceSearchProviderId,
    executionSurfaceId: service.executionSurfaceId,
    transcriptionServiceId: service.transcriptionServiceId,
    runtimeMetadata: service.runtimeMetadata,
    managedPackageRoot: service.managedPackageRoot,
  }
  if (service.compiledEntry) projected.compiledEntry = service.compiledEntry
  if (service.sandboxCompiledEntry)
    projected.sandboxCompiledEntry = service.sandboxCompiledEntry
  if (service.workspaceProviderId) projected.sandboxSelected = service.enabled
  if (service.evidenceSearchProviderId)
    projected.evidenceSearchSelected =
      input.selectedEvidenceSearchProviderId ===
        service.evidenceSearchProviderId && service.enabled
  if (service.executionSurfaceId)
    projected.executionSurfaceSelected =
      input.selectedExecutionSurfaceId === service.executionSurfaceId &&
      service.enabled
  return projected
}

function selectedSingleProviderId(input: {
  readonly providers:
    | GatewayResolvedSpaceServices["evidenceSearchProviders"]
    | undefined
  readonly idFields: ReadonlyArray<string>
}) {
  const providerIds = new Set<string>()
  for (const provider of input.providers ?? []) {
    const providerId = firstMetadataString(provider, input.idFields)
    if (providerId) providerIds.add(providerId)
  }
  return providerIds.size === 1 ? [...providerIds][0]! : null
}

export function selectedRuntimeCapabilityProviderId(input: {
  readonly composition: GatewayResolvedSpaceServices | undefined
  readonly configField: "evidenceSearchProviderId"
  readonly providers:
    | GatewayResolvedSpaceServices["evidenceSearchProviders"]
    | undefined
  readonly idFields: ReadonlyArray<string>
}) {
  const runtime = runtimeRecord(input.composition)
  if (runtime && Object.hasOwn(runtime, input.configField)) {
    return metadataString(runtime[input.configField])
  }
  return selectedSingleProviderId({
    providers: input.providers,
    idFields: input.idFields,
  })
}

export function projectServicesSelection(input: {
  readonly composition: GatewayResolvedSpaceServices | undefined
  readonly services: ReadonlyArray<ReturnType<typeof listServices>[number]>
}) {
  const selectedEvidenceSearchProviderId = selectedRuntimeCapabilityProviderId({
    composition: input.composition,
    configField: "evidenceSearchProviderId",
    providers: input.composition?.evidenceSearchProviders,
    idFields: ["providerId", "id"],
  })
  const selectedExecutionSurfaceId = input.composition
    ? selectedExecutionSurfaceIdForComposition(input.composition)
    : null
  return input.services.map((service) =>
    projectServiceSelection({
      composition: input.composition,
      selectedEvidenceSearchProviderId,
      selectedExecutionSurfaceId,
      service,
    }),
  )
}

function capabilityProviderService(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
  readonly providerId: string
  readonly processorIdsField:
    | "evidenceSearchProviderIds"
    | "executionSurfaceIds"
  readonly serviceProviderField:
    | "evidenceSearchProviderId"
    | "executionSurfaceId"
}) {
  const gatewayService = enabledGatewayServices(
    input.data,
    input.spaceSlug,
  ).find((module) =>
    module.runtime?.[input.processorIdsField]?.includes(input.providerId),
  )
  if (gatewayService) return gatewayService.providerId
  const installedService = listServices(input.data, input.spaceSlug).find(
    (service) =>
      service.enabled &&
      service.globallyActive &&
      metadataString(service[input.serviceProviderField]) === input.providerId,
  )
  return installedService?.id ?? null
}

export function configuredCapabilitySummary(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
  readonly composition: GatewayResolvedSpaceServices | undefined
  readonly selectedIdBinding?: string | null
  readonly configField?: "evidenceSearchProviderId"
  readonly responseField: "providerId" | "surfaceId"
  readonly processorIdsField:
    | "evidenceSearchProviderIds"
    | "executionSurfaceIds"
  readonly serviceProviderField:
    | "evidenceSearchProviderId"
    | "executionSurfaceId"
  readonly noneReason: string
}) {
  const selectedId =
    input.selectedIdBinding === undefined
      ? input.configField === undefined
        ? null
        : metadataString(input.composition?.runtime?.[input.configField])
      : input.selectedIdBinding
  if (!selectedId) {
    return {
      status: "none" as const,
      reason: input.noneReason,
    }
  }
  const serviceId = capabilityProviderService({
    data: input.data,
    spaceSlug: input.spaceSlug,
    providerId: selectedId,
    processorIdsField: input.processorIdsField,
    serviceProviderField: input.serviceProviderField,
  })
  return {
    status: "selected" as const,
    [input.responseField]: selectedId,
    displayName: titleFromIdentifier(selectedId),
    available: serviceId !== null,
    ...(serviceId
      ? { serviceId }
      : {
          reason: `Selected provider ${selectedId} has no enabled service in this Space.`,
        }),
  }
}

export function applyProviderAvailability<
  TSummary extends {
    readonly status: string
    readonly available?: boolean
    readonly reason?: string | null
  },
>(
  summary: TSummary,
  availability: {
    readonly available: boolean
    readonly reason?: string | null
  } | null,
) {
  if (!availability || summary.status !== "selected") return summary
  return {
    ...summary,
    available: summary.available !== false && availability.available,
    ...(summary.available === false && summary.reason
      ? { reason: summary.reason }
      : availability.reason
        ? { reason: availability.reason }
        : {}),
  }
}
