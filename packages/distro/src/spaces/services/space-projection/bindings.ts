import {
  type ProjectionData,
  projectionSpaceId,
} from "#outer/spaces/services/space-projection-data"
import {
  spaceRulesView,
  rulesResolvedSpaceServices,
  selectedExecutionSurfaceBinding,
  withSelectedExecutionSurfaceBinding,
} from "#outer/spaces/services/space-projection/snapshot"

import { type GatewayResolvedSpaceServices } from "#outer/spaces/services/space-projection/contracts"

import {
  activeProviderFacetDemand,
  resolvedSpaceComposition,
  resolvedSpaceCompositionFromManifest,
  spaceCompositionProvider,
  type SpaceCompositionProviderDescriptor,
  type SpaceProviderFacetDemand,
} from "#outer/spaces/space-composition"

import { nullableStringField, objectField } from "#outer/gateway/http/fields"
import { spaceBindingKey } from "#outer/spaces/binding-key"

import { Effect, Predicate } from "effect"
import { canonicalJson } from "@outer/utils/canonical-json"

import {
  hasField,
  metadataRecord,
  metadataRecordArray,
  metadataString,
} from "#outer/spaces/services/space-projection/metadata"

import { selectedExecutionSurfaceIdForComposition } from "#outer/spaces/execution-surface-selection"

import { type PluginProviderLifecycleScope } from "@outer/authoring"

type ServiceRuntimeBindingData = Pick<
  ProjectionData,
  | "plan"
  | "personId"
  | "userSpaces"
  | "spaceRules"
  | "spaceBindings"
  | "bindingStates"
  | "settingsBindings"
  | "activePluginRuntimeSources"
  | "serviceRegistryDescriptors"
  | "spaceFolderRoots"
>

type ServiceRuntimeBindingSpace = {
  readonly slug: string
  readonly composition: GatewayResolvedSpaceServices | undefined
  readonly workingDirectory: string | null
  readonly spaceFolder: string | null
  readonly accessRoots: ReadonlyArray<unknown>
}

function runtimeBindingResolvedSpaceServices(
  data: ServiceRuntimeBindingData,
  spaceSlug: string,
): GatewayResolvedSpaceServices | undefined {
  return withSelectedExecutionSurfaceBinding({
    data,
    spaceSlug,
    composition:
      rulesResolvedSpaceServices(spaceRulesView(data, spaceSlug)) ??
      resolvedSpaceCompositionFromManifest(
        data.plan.spaceModules.find((module) => module.space.slug === spaceSlug)
          ?.space.manifest,
      ),
  })
}

function runtimeBindingDeclaredAccessRoots(
  composition: GatewayResolvedSpaceServices | undefined,
) {
  const runtime = composition?.runtime
  return Array.isArray(runtime?.accessRoots) ? runtime.accessRoots : []
}

function runtimeBindingSpace(input: {
  readonly slug: string
  readonly composition: GatewayResolvedSpaceServices | undefined
  readonly fallbackWorkingDirectory: string | null
  readonly fallbackAccessRoots: ReadonlyArray<unknown>
  readonly spaceFolder: string | null
}): ServiceRuntimeBindingSpace {
  const runtime = objectField(input.composition, "runtime")
  return {
    slug: input.slug,
    composition: input.composition,
    workingDirectory:
      nullableStringField(runtime, "workingDirectory") ??
      input.fallbackWorkingDirectory,
    spaceFolder: input.spaceFolder,
    accessRoots: Array.isArray(runtime?.accessRoots)
      ? runtime.accessRoots
      : input.fallbackAccessRoots,
  }
}

export function runtimeBindingSpaces(
  data: ServiceRuntimeBindingData,
): ReadonlyArray<ServiceRuntimeBindingSpace> {
  const visiblePlanSpaces = data.plan.spaceModules
  const visiblePlanSlugs = new Set(
    visiblePlanSpaces.map((module) => module.space.slug),
  )
  return [
    ...visiblePlanSpaces.map((module) => {
      const composition = runtimeBindingResolvedSpaceServices(
        data,
        module.space.slug,
      )
      const moduleComposition = resolvedSpaceCompositionFromManifest(
        module.space.manifest,
      )
      const runtime = objectField(moduleComposition, "runtime")
      return runtimeBindingSpace({
        slug: module.space.slug,
        composition,
        fallbackWorkingDirectory:
          nullableStringField(runtime, "workingDirectory") ?? null,
        fallbackAccessRoots:
          runtimeBindingDeclaredAccessRoots(moduleComposition),
        spaceFolder: data.spaceFolderRoots.get(module.space.slug)?.root ?? null,
      })
    }),
    ...data.userSpaces
      .filter((space) => !visiblePlanSlugs.has(space.slug))
      .map((space) =>
        runtimeBindingSpace({
          slug: space.slug,
          composition: runtimeBindingResolvedSpaceServices(data, space.slug),
          fallbackWorkingDirectory: space.workingDirectory,
          fallbackAccessRoots: [],
          spaceFolder: data.spaceFolderRoots.get(space.slug)?.root ?? null,
        }),
      ),
  ]
}

export function accessRootsFromRuntimeDeclaration(
  composition: GatewayResolvedSpaceServices | undefined,
) {
  return accessRootsFromRuntimeRoots(
    runtimeBindingDeclaredAccessRoots(composition),
  )
}

function accessRootsFromRuntimeRoots(roots: ReadonlyArray<unknown>) {
  return roots.flatMap((root) => {
    if (!Predicate.isObjectOrArray(root)) return []
    if (
      !Predicate.hasProperty(root, "hostPath") ||
      !Predicate.isString(root.hostPath) ||
      !root.hostPath.trim()
    ) {
      return []
    }
    return [
      {
        hostPath: root.hostPath,
        kind: "access_root",
        readonly:
          Predicate.hasProperty(root, "readonly") && root.readonly === true,
      },
    ]
  })
}

export function runtimeBindingAccessRoots(space: ServiceRuntimeBindingSpace) {
  const workingDirectory =
    Predicate.isString(space.workingDirectory) && space.workingDirectory.trim()
      ? [
          {
            hostPath: space.workingDirectory,
            kind: "working_directory",
            readonly: false,
          },
        ]
      : space.spaceFolder
        ? [
            {
              hostPath: space.spaceFolder,
              kind: "working_directory",
              readonly: true,
            },
          ]
        : []
  return [
    ...workingDirectory,
    ...accessRootsFromRuntimeRoots(space.accessRoots),
  ]
}

export function runtimeBindingSelectedServiceIds(
  data: ServiceRuntimeBindingData,
  space: ServiceRuntimeBindingSpace,
) {
  const moduleComposition = rulesResolvedSpaceServices(
    spaceRulesView(data, space.slug),
  )
  const references = moduleComposition
    ? moduleComposition.providers
    : (space.composition?.providers ?? [])
  return new Set(
    references.flatMap((reference: SpaceCompositionProviderDescriptor) => {
      const record = metadataRecord(reference)
      return [
        metadataString(record?.pluginId),
        metadataString(record?.providerId),
      ].flatMap((id) => (id ? [id] : []))
    }),
  )
}

export function runtimeBindingRegistryService(
  data: ServiceRuntimeBindingData,
  serviceId: string,
): ProjectionData["serviceRegistryDescriptors"][number] | null {
  return (
    data.serviceRegistryDescriptors.find(
      (service) => service.id === serviceId,
    ) ?? null
  )
}

function runtimeBindingServiceSettingsFromComposition(input: {
  readonly data: ServiceRuntimeBindingData
  readonly spaceSlug: string
  readonly serviceId: string
}) {
  const selected = (
    runtimeBindingResolvedSpaceServices(input.data, input.spaceSlug)
      ?.providers ?? []
  ).find((provider) => provider.providerId === input.serviceId)
  if (!selected || !hasField(selected, "settings")) return undefined
  return metadataRecord(selected.settings)
}

export function runtimeBindingServiceGloballyActive(input: {
  readonly data: ServiceRuntimeBindingData
  readonly serviceId: string
  readonly registryService:
    | ProjectionData["serviceRegistryDescriptors"][number]
    | null
}) {
  if (input.registryService) return input.registryService.globallyActive
  const planService = input.data.plan.capabilityModules.providers.find(
    (module) => module.providerId === input.serviceId,
  )
  if (planService) {
    return planService.enabled !== false
  }
  return false
}

export function runtimeBindingSelectedExecutionSurfaceServiceId(input: {
  readonly data: ServiceRuntimeBindingData
  readonly space: ServiceRuntimeBindingSpace
}) {
  const overridden = selectedExecutionSurfaceBinding({
    data: input.data,
    spaceSlug: input.space.slug,
  })
  if (overridden) return overridden.serviceId
  const selectedSurfaceId = input.space.composition
    ? selectedExecutionSurfaceIdForComposition(input.space.composition)
    : null
  if (!selectedSurfaceId) return null
  return (
    input.data.serviceRegistryDescriptors.find(
      (service) =>
        service.executionSurfaceId === selectedSurfaceId &&
        service.globallyActive,
    )?.id ?? null
  )
}

export function runtimeBindingServiceEnabled(input: {
  readonly baseEnabled: boolean
  readonly registryService:
    | ProjectionData["serviceRegistryDescriptors"][number]
    | null
  readonly selectedExecutionSurfaceServiceId: string | null
  readonly serviceId: string
}) {
  if (
    input.registryService?.executionSurfaceId &&
    input.registryService.globallyActive &&
    input.selectedExecutionSurfaceServiceId
  ) {
    return (
      input.serviceId === input.selectedExecutionSurfaceServiceId &&
      input.baseEnabled
    )
  }
  return input.baseEnabled
}

export function runtimeBindingServiceSettings(input: {
  readonly data: ServiceRuntimeBindingData
  readonly spaceSlug: string
  readonly serviceId: string
  readonly registryService:
    | ProjectionData["serviceRegistryDescriptors"][number]
    | null
}) {
  const settingsBinding = input.data.settingsBindings.get(
    spaceBindingKey(
      projectionSpaceId(input.data, input.spaceSlug),
      input.serviceId,
    ),
  )
  if (settingsBinding !== undefined) return settingsBinding
  const selectedSettings = runtimeBindingServiceSettingsFromComposition(input)
  if (selectedSettings !== undefined) return selectedSettings
  if (input.registryService) return input.registryService.settings
  return (
    input.data.plan.capabilityModules.providers.find(
      (module) => module.providerId === input.serviceId,
    )?.settings ?? null
  )
}

function runtimeBindingRegistryProvider(input: {
  readonly service: ProjectionData["serviceRegistryDescriptors"][number]
  readonly settings: SpaceCompositionProviderDescriptor["settings"]
  readonly capabilities?: Parameters<
    typeof spaceCompositionProvider
  >[0]["capabilities"]
}): SpaceCompositionProviderDescriptor | null {
  const capabilities = (
    metadataRecordArray(input.capabilities ?? input.service.capabilities) ?? []
  ).filter((provide) => {
    if (metadataString(provide.type) !== "space_import") return true
    return metadataString(provide.specifier) !== null
  })
  return spaceCompositionProvider({
    providerId: input.service.id,
    pluginId: input.service.pluginId ?? undefined,
    displayName: input.service.displayName,
    description: input.service.description,
    settings: input.settings,
    runtimeMetadata: runtimeBindingServiceRuntimeMetadata(input.service),
    capabilities,
  })
}

function pluginProviderLifecycleScope(
  value: unknown,
): PluginProviderLifecycleScope | null {
  if (!Predicate.isString(value)) return null
  const scope = metadataString(value)
  return scope === "gateway" ||
    scope === "user" ||
    scope === "space" ||
    scope === "run"
    ? scope
    : null
}

function serviceScopePolicyLifecycleScope(
  value: unknown,
): PluginProviderLifecycleScope | null {
  if (!Predicate.isString(value)) return null
  switch (metadataString(value)) {
    case "gateway-scoped":
      return "gateway"
    case "user-scoped":
      return "user"
    case "space-scoped":
      return "space"
    case "run-scoped":
      return "run"
    default:
      return null
  }
}

function serviceDescriptorLifecycleScope(
  service: ProjectionData["serviceRegistryDescriptors"][number],
): PluginProviderLifecycleScope | null {
  const runtimeMetadata = metadataRecord(service.runtimeMetadata)
  const serviceRecord = service
  return (
    pluginProviderLifecycleScope(runtimeMetadata?.lifecycleScope) ??
    serviceScopePolicyLifecycleScope(
      Predicate.hasProperty(serviceRecord, "scopePolicy")
        ? serviceRecord.scopePolicy
        : undefined,
    ) ??
    pluginProviderLifecycleScope(
      Predicate.hasProperty(serviceRecord, "scope")
        ? serviceRecord.scope
        : undefined,
    )
  )
}

function runtimeBindingServiceRuntimeMetadata(
  service: ProjectionData["serviceRegistryDescriptors"][number],
) {
  const runtimeMetadata = metadataRecord(service.runtimeMetadata)
  const lifecycleScope = serviceDescriptorLifecycleScope(service)
  if (!runtimeMetadata && !lifecycleScope) return undefined
  return {
    ...runtimeMetadata,
    ...(lifecycleScope ? { lifecycleScope } : {}),
  }
}

type FacetDemandsInput = {
  readonly serviceIds?: ReadonlyArray<string>
  readonly facetTypes?: ReadonlyArray<string>
  readonly lifecycleScopes?: ReadonlyArray<string>
  readonly spaceSlug?: string
}

const facetDemandsOfData = new WeakMap<
  ServiceRuntimeBindingData,
  Map<string, ReadonlyArray<SpaceProviderFacetDemand>>
>()

export function runtimeBindingServiceFacetDemands(
  data: ServiceRuntimeBindingData,
  input: FacetDemandsInput,
) {
  const key = canonicalJson([
    input.serviceIds ?? null,
    input.facetTypes ?? null,
    input.lifecycleScopes ?? null,
    input.spaceSlug ?? null,
  ])
  const held = facetDemandsOfData.get(data)?.get(key)
  if (held !== undefined) return Effect.succeed([...held])
  return facetDemandsOf(data, input).pipe(
    Effect.tap((demands) =>
      Effect.sync(() => {
        const known = facetDemandsOfData.get(data) ?? new Map()
        facetDemandsOfData.set(data, known)
        known.set(key, [...demands])
      }),
    ),
  )
}

function facetDemandsOf(
  data: ServiceRuntimeBindingData,
  input: FacetDemandsInput,
) {
  return Effect.gen(function* () {
    const serviceIds =
      input.serviceIds && input.serviceIds.length > 0
        ? new Set(input.serviceIds)
        : null
    const facetTypes =
      input.facetTypes && input.facetTypes.length > 0
        ? new Set(input.facetTypes)
        : null
    const lifecycleScopes =
      input.lifecycleScopes && input.lifecycleScopes.length > 0
        ? new Set(input.lifecycleScopes)
        : null
    const spaces = runtimeBindingSpaces(data).filter(
      (space) => !input.spaceSlug || space.slug === input.spaceSlug,
    )
    const spaceContexts = spaces.map((space) => ({
      selectedExecutionSurfaceServiceId:
        runtimeBindingSelectedExecutionSurfaceServiceId({ data, space }),
      selectedIds: runtimeBindingSelectedServiceIds(data, space),
      space,
    }))
    const demands: SpaceProviderFacetDemand[] = []
    for (const service of data.serviceRegistryDescriptors) {
      const serviceId = service.id
      if (
        serviceIds &&
        !serviceIds.has(serviceId) &&
        !(service.pluginId && serviceIds.has(service.pluginId))
      ) {
        continue
      }
      for (const {
        selectedExecutionSurfaceServiceId,
        selectedIds,
        space,
      } of spaceContexts) {
        const bindingState = data.bindingStates.get(
          spaceBindingKey(projectionSpaceId(data, space.slug), serviceId),
        )
        const globallyActive = runtimeBindingServiceGloballyActive({
          data,
          serviceId,
          registryService: service,
        })
        const enabled = runtimeBindingServiceEnabled({
          baseEnabled:
            bindingState ?? (selectedIds.has(serviceId) && globallyActive),
          registryService: service,
          selectedExecutionSurfaceServiceId,
          serviceId,
        })
        if (!enabled) continue
        const capabilities = metadataRecordArray(service.capabilities) ?? []
        const scopedCapabilities = facetTypes
          ? capabilities.filter((provide) => {
              const type = metadataString(provide.type)
              return type ? facetTypes.has(type) : false
            })
          : capabilities
        if (scopedCapabilities.length === 0) continue
        const provider = runtimeBindingRegistryProvider({
          service,
          settings:
            runtimeBindingServiceSettings({
              data,
              spaceSlug: space.slug,
              serviceId,
              registryService: service,
            }) ?? null,
          capabilities: scopedCapabilities,
        })
        if (!provider) continue
        demands.push(
          ...(yield* activeProviderFacetDemand({
            personId: data.personId,
            spaceSlug: space.slug,
            composition: resolvedSpaceComposition({ providers: [provider] }),
          })).filter((demand) => {
            if (facetTypes && !facetTypes.has(demand.facetType)) return false
            if (
              lifecycleScopes &&
              !lifecycleScopes.has(demand.lifecycleScope)
            ) {
              return false
            }
            return true
          }),
        )
      }
    }
    return demands
  })
}
