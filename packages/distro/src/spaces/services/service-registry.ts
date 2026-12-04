import type { PluginProviderLifecycleScope } from "@outer/authoring"
import {
  type GatewayRuntimePlan,
  type GatewayServiceDescriptor,
  GatewayServiceDescriptorSchema,
} from "@outer/gate"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Predicate,
  Schema,
} from "effect"
import { pluginModuleImageRef } from "#outer/plugins/image-refs"
import { type GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { workingWordsMetadataFields } from "#outer/plugins/working-words"
import { titleFromIdentifier } from "#outer/shared/format"
import {
  isInternalPluginTransportPlaceholderService,
  metadataRecord,
  metadataRecordArray,
  metadataString,
  metadataStringArray,
  serviceRuntimeProjectionRecord,
} from "#outer/spaces/services/service-registry-utils"

export type OuterServiceDescriptor = GatewayServiceDescriptor
type ServiceRuntimeMetadata = NonNullable<
  OuterServiceDescriptor["runtimeMetadata"]
>

type OuterServiceRegistryInput = {
  readonly personId: string
  readonly plan: GatewayRuntimePlan
  readonly activePluginRuntimeSources: ReadonlyArray<GatewayPluginRuntimeSource>
}

type OuterServiceRegistryApi = {
  readonly listDescriptors: typeof listRegistryDescriptors
  readonly descriptorById: typeof registryDescriptorById
}

export class OuterServiceRegistry extends EffectContext.Service<
  OuterServiceRegistry,
  OuterServiceRegistryApi
>()("@outer/distro/OuterServiceRegistry") {}

const decodeDescriptors = Schema.decodeUnknownSync(
  Schema.Array(GatewayServiceDescriptorSchema),
)
function descriptorRuntimeMetadata(input: {
  readonly base: ServiceRuntimeMetadata | null
  readonly bundleId?: string | null
  readonly bundleVersion?: string | null
  readonly bundleManifest?: ServiceRuntimeMetadata | null
  readonly lifecycleScope?: PluginProviderLifecycleScope | null
}) {
  let metadata: ServiceRuntimeMetadata = { ...input.base }
  if (input.bundleId) metadata = { ...metadata, bundleId: input.bundleId }
  if (input.bundleVersion)
    metadata = { ...metadata, bundleVersion: input.bundleVersion }
  if (input.bundleManifest)
    metadata = { ...metadata, bundleManifest: input.bundleManifest }
  if (input.lifecycleScope)
    metadata = { ...metadata, lifecycleScope: input.lifecycleScope }
  return metadata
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

function serviceLifecycleScope(
  service: ServiceRuntimeMetadata,
  runtimeMetadata: ServiceRuntimeMetadata | null,
): PluginProviderLifecycleScope | null {
  return (
    pluginProviderLifecycleScope(runtimeMetadata?.lifecycleScope) ??
    serviceScopePolicyLifecycleScope(service.scopePolicy) ??
    pluginProviderLifecycleScope(service.scope)
  )
}

function pluginArtifactDescriptors(
  input: OuterServiceRegistryInput,
): ReadonlyArray<OuterServiceDescriptor> {
  const planPluginById = new Map(
    input.plan.pluginModules.map((plugin) => [plugin.pluginId, plugin]),
  )

  return input.activePluginRuntimeSources.flatMap((source) =>
    source.providers.flatMap((rawProvider) => {
      const service = serviceRuntimeProjectionRecord(rawProvider)
      if (service.sourceOnly === true) return []
      if (isInternalPluginTransportPlaceholderService(service)) return []
      const planPlugin = planPluginById.get(source.pluginId)
      const pluginImage = planPlugin ? pluginModuleImageRef(planPlugin) : null
      const id = metadataString(service.providerId)
      const displayName = metadataString(service.displayName) ?? id
      if (!id || !displayName) return []
      const runtimeMetadata = metadataRecord(service.runtimeMetadata)
      const lifecycleScope = serviceLifecycleScope(service, runtimeMetadata)
      const bundleVersion = metadataString(service.version)
      return [
        {
          id,
          displayName,
          description: metadataString(service.description) ?? "",
          image:
            metadataString(service.image) ??
            metadataString(service.marketplaceImage) ??
            pluginImage,
          globallyActive: true,
          installed: true,
          originKind: "plugin" as const,
          pluginId: source.pluginId,
          pluginDisplayName:
            planPlugin?.displayName ??
            planPlugin?.pluginJson?.displayName ??
            source.pluginId,
          packageSourceType: "folder",
          settings: planPlugin?.settings ?? null,
          settingsForm: metadataRecord(service.settingsForm),
          protocol: metadataRecord(service.protocol),
          enabledByDefault: service.enabledByDefault === true,
          source: { kind: "plugin" as const, pluginId: source.pluginId },
          capabilities: metadataRecordArray(service.capabilities) ?? undefined,
          managedMcpServerIds: metadataStringArray(service.managedMcpServerIds),
          ...workingWordsMetadataFields(service),
          taskTrees: metadataRecordArray(service.taskTrees),
          skills: metadataRecordArray(service.skills),
          workspaceProviderId:
            metadataString(service.workspaceProviderId) ??
            metadataString(runtimeMetadata?.workspaceProviderId),
          evidenceSearchProviderId:
            metadataString(service.evidenceSearchProviderId) ??
            metadataString(runtimeMetadata?.evidenceSearchProviderId),
          executionSurfaceId:
            metadataString(service.executionSurfaceId) ??
            metadataString(runtimeMetadata?.executionSurfaceId),
          transcriptionServiceId: metadataString(
            service.transcriptionServiceId,
          ),
          runtimeMetadata: descriptorRuntimeMetadata({
            base: runtimeMetadata,
            bundleId: source.pluginId,
            bundleVersion,
            bundleManifest: metadataRecord(source.bundleManifest),
            lifecycleScope,
          }),
        },
      ]
    }),
  )
}

function builtInServiceDescriptors(
  input: OuterServiceRegistryInput,
): ReadonlyArray<OuterServiceDescriptor> {
  return input.plan.capabilityModules.providers.map((module) => {
    const moduleRecord: ServiceRuntimeMetadata = module
    const runtime = {
      ...metadataRecord(moduleRecord.runtimeMetadata),
      ...metadataRecord(module.runtime),
    }
    const ownerPluginId = metadataString(moduleRecord.pluginId)
    const ownerPlugin = ownerPluginId
      ? input.plan.pluginModules.find(
          (plugin) => plugin.pluginId === ownerPluginId,
        )
      : undefined
    const ownerPluginJson = metadataRecord(ownerPlugin?.pluginJson)
    const bundleVersion =
      metadataString(runtime.bundleVersion) ??
      metadataString(runtime.version) ??
      metadataString(ownerPluginJson?.version) ??
      metadataString(ownerPlugin?.sourceMetadata?.version)
    return {
      id: module.providerId,
      displayName: module.displayName ?? titleFromIdentifier(module.providerId),
      description: module.description ?? "",
      image: null,
      installed: true,
      globallyActive: module.enabled !== false,
      originKind: "built_in" as const,
      pluginId: ownerPluginId,
      pluginDisplayName:
        ownerPlugin?.displayName ??
        metadataString(ownerPluginJson?.displayName) ??
        ownerPluginId,
      packageSourceType: "repository",
      settings: module.settings ?? ownerPlugin?.settings ?? null,
      settingsForm: null,
      protocol: metadataRecord(moduleRecord.protocol),
      source: { kind: "built_in" as const },
      capabilities: metadataRecordArray(module.capabilities) ?? undefined,
      ...workingWordsMetadataFields(moduleRecord),
      runtimeMetadata: descriptorRuntimeMetadata({
        base: runtime,
        bundleId: ownerPluginId,
        bundleVersion,
      }),
      workspaceProviderId: metadataString(runtime?.workspaceProviderId),
      evidenceSearchProviderId: metadataString(
        runtime?.evidenceSearchProviderId,
      ),
      executionSurfaceId: metadataString(runtime?.executionSurfaceId),
      transcriptionServiceId: metadataString(runtime?.transcriptionServiceId),
    }
  })
}

function mergeDescriptors(
  descriptors: ReadonlyArray<OuterServiceDescriptor>,
): ReadonlyArray<OuterServiceDescriptor> {
  const byId = new Map<string, OuterServiceDescriptor>()
  for (const descriptor of descriptors) {
    const previous = byId.get(descriptor.id)
    byId.set(
      descriptor.id,
      previous ? { ...previous, ...descriptor } : descriptor,
    )
  }
  return [...byId.values()]
}

function listRegistryDescriptors(input: OuterServiceRegistryInput) {
  return Effect.gen(function* () {
    const descriptors = mergeDescriptors([
      ...builtInServiceDescriptors(input),
      ...pluginArtifactDescriptors(input),
    ])
    return decodeDescriptors(descriptors)
  })
}

function registryDescriptorById(
  input: OuterServiceRegistryInput & { readonly serviceId: string },
) {
  return Effect.gen(function* () {
    const descriptors = yield* listRegistryDescriptors(input)
    return (
      descriptors.find((descriptor) => descriptor.id === input.serviceId) ??
      null
    )
  })
}

export const outerServiceRegistryLayer = Layer.succeed(
  OuterServiceRegistry,
  OuterServiceRegistry.of({
    listDescriptors: listRegistryDescriptors,
    descriptorById: registryDescriptorById,
  }),
)
