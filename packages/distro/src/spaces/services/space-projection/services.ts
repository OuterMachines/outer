import {
  type ProjectionData,
  projectionSpaceId,
} from "#outer/spaces/services/space-projection-data"

import { spaceBindingKey } from "#outer/spaces/binding-key"

import {
  runtimeRecord,
  selectedExecutionSurfaceBinding,
  spaceComposition,
} from "#outer/spaces/services/space-projection/snapshot"

import {
  hasField,
  metadataRecord,
  metadataRecordArray,
  metadataString,
} from "#outer/spaces/services/space-projection/metadata"

import { type ProjectedServiceItem } from "#outer/spaces/services/space-projection/contracts"

import { selectedExecutionSurfaceIdForComposition } from "#outer/spaces/execution-surface-selection"

function serviceSettingsBinding(
  data: ProjectionData,
  spaceSlug: string,
  serviceId: string,
) {
  const key = spaceBindingKey(projectionSpaceId(data, spaceSlug), serviceId)
  return data.settingsBindings.has(key)
    ? data.settingsBindings.get(key)
    : undefined
}

function serviceSettingsFromComposition(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
  readonly serviceId: string
}) {
  const selected = spaceComposition(
    input.data,
    input.spaceSlug,
  )?.providers.find((provider) => provider.providerId === input.serviceId)
  if (!selected || !hasField(selected, "settings")) return undefined
  return metadataRecord(selected.settings)
}

function isUserLifecycleManagedAppOnlyService(
  service: ProjectionData["serviceRegistryDescriptors"][number],
) {
  const capabilities = metadataRecordArray(service.capabilities) ?? []
  const runtimeCapabilities = capabilities.filter(
    (provide) => provide.type !== "metadata" && provide.type !== "space_import",
  )
  return (
    service.originKind === "plugin" &&
    runtimeCapabilities.length > 0 &&
    runtimeCapabilities.every(
      (provide) =>
        provide.type === "managed_app_server" &&
        metadataString(provide.lifecycleScope) === "user",
    )
  )
}

function withRegistryServiceFields(
  service: ProjectionData["serviceRegistryDescriptors"][number] | undefined,
) {
  const entries: {
    -readonly [Field in
      | "compiledEntry"
      | "sandboxCompiledEntry"]?: ProjectionData["serviceRegistryDescriptors"][number][Field]
  } = {}
  if (service?.compiledEntry) entries.compiledEntry = service.compiledEntry
  if (service?.sandboxCompiledEntry)
    entries.sandboxCompiledEntry = service.sandboxCompiledEntry
  return service
    ? {
        capabilities: service.capabilities,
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
        ...entries,
        managedPackageRoot: service.managedPackageRoot,
      }
    : {}
}

function selectedPlaceServiceId(input: {
  readonly data: ProjectionData
  readonly services: ReadonlyArray<ProjectedServiceItem>
  readonly spaceSlug: string
}) {
  if (
    !input.services.some(
      (service) => service.workspaceProviderId && service.globallyActive,
    )
  )
    return null
  const runtimePlaceProviderId = metadataString(
    runtimeRecord(spaceComposition(input.data, input.spaceSlug))
      ?.workspaceProviderId,
  )
  if (runtimePlaceProviderId) {
    const selectedRuntimeService = input.services.find(
      (service) =>
        service.globallyActive &&
        service.workspaceProviderId === runtimePlaceProviderId,
    )
    if (selectedRuntimeService) return selectedRuntimeService.id
  }
  return (
    input.services.find(
      (service) =>
        service.workspaceProviderId &&
        service.globallyActive &&
        service.enabled,
    )?.id ?? null
  )
}

function withSingleEnabledPlaceService(input: {
  readonly data: ProjectionData
  readonly services: ReadonlyArray<ProjectedServiceItem>
  readonly spaceSlug: string
}) {
  const selectedId = selectedPlaceServiceId(input)
  if (!selectedId) return input.services
  return input.services.map((service) =>
    service.workspaceProviderId && service.globallyActive
      ? { ...service, enabled: service.id === selectedId }
      : service,
  )
}

function selectedExecutionSurfaceServiceId(input: {
  readonly data: ProjectionData
  readonly services: ReadonlyArray<ProjectedServiceItem>
  readonly spaceSlug: string
}) {
  const overridden = selectedExecutionSurfaceBinding({
    data: input.data,
    spaceSlug: input.spaceSlug,
  })
  if (overridden) return overridden.serviceId
  const composition = spaceComposition(input.data, input.spaceSlug)
  const selectedSurfaceId = composition
    ? selectedExecutionSurfaceIdForComposition(composition)
    : null
  if (!selectedSurfaceId) return null
  return (
    input.services.find(
      (service) =>
        service.executionSurfaceId === selectedSurfaceId &&
        service.globallyActive,
    )?.id ?? null
  )
}

function withSingleEnabledExecutionSurfaceService(input: {
  readonly data: ProjectionData
  readonly services: ReadonlyArray<ProjectedServiceItem>
  readonly spaceSlug: string
}) {
  const selectedId = selectedExecutionSurfaceServiceId(input)
  if (!selectedId) return input.services
  return input.services.map((service) =>
    service.executionSurfaceId && service.globallyActive
      ? { ...service, enabled: service.id === selectedId }
      : service,
  )
}

export function listServices(
  data: ProjectionData,
  spaceSlug: string,
): ReadonlyArray<ProjectedServiceItem> {
  const selectedIds = new Set<string>(
    spaceComposition(data, spaceSlug)?.providers.flatMap((provider) =>
      typeof provider.providerId === "string" && provider.providerId.trim()
        ? [provider.providerId]
        : [],
    ) ?? [],
  )
  const pins =
    data.spaceRules.find((view) => view.spaceSlug === spaceSlug)?.file
      .plugins ?? []
  const services = data.serviceRegistryDescriptors
    .filter((service) => !isUserLifecycleManagedAppOnlyService(service))
    .map((service): ProjectedServiceItem => {
      const bindingState = data.bindingStates.get(
        spaceBindingKey(projectionSpaceId(data, spaceSlug), service.id),
      )
      const settingsBinding = serviceSettingsBinding(
        data,
        spaceSlug,
        service.id,
      )
      const selectedSettings = serviceSettingsFromComposition({
        data,
        spaceSlug,
        serviceId: service.id,
      })
      const switched = pins.find((pin) => pin.id === service.pluginId)
        ?.providers?.[service.id]
      const enabled =
        bindingState ??
        ((switched ?? selectedIds.has(service.id)) && service.globallyActive)
      return {
        id: service.id,
        displayName: service.displayName,
        description: service.description,
        image: service.image,
        enabled,
        source: bindingState === undefined ? "default" : "binding",
        installed: service.installed,
        globallyActive: service.globallyActive,
        originKind: service.originKind,
        pluginId: service.pluginId,
        pluginDisplayName: service.pluginDisplayName,
        packageSourceType: service.packageSourceType,
        settings:
          settingsBinding === undefined
            ? selectedSettings === undefined
              ? service.settings
              : selectedSettings
            : settingsBinding,
        settingsForm: service.settingsForm,
        ...withRegistryServiceFields(service),
      }
    })
  return withSingleEnabledExecutionSurfaceService({
    data,
    services: withSingleEnabledPlaceService({
      data,
      services,
      spaceSlug,
    }),
    spaceSlug,
  })
}

export function enabledGatewayServices(
  data: ProjectionData,
  spaceSlug: string,
) {
  const serviceIds = enabledServiceIds(data, spaceSlug)
  return data.plan.capabilityModules.providers.filter(
    (service) =>
      serviceIds.has(service.providerId) && service.enabled !== false,
  )
}

export function activeGatewayPlugins(data: ProjectionData) {
  return data.plan.pluginModules.filter((plugin) => plugin.enabled !== false)
}

function enabledServiceIds(data: ProjectionData, spaceSlug: string) {
  return new Set(
    listServices(data, spaceSlug)
      .filter((service) => service.enabled)
      .map((service) => service.id),
  )
}
