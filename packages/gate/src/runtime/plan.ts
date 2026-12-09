import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { Predicate } from "effect"
import type {
  GatewayAnalytics,
  GatewayApp,
  GatewayAuth,
  GatewayCommandCapability,
  GatewayDatabase,
  GatewayDictationServiceCapability,
  GatewayWorkspaceProviderCapability,
  GatewayEvidenceSearchProviderCapability,
  GatewayExecutionSurfaceCapability,
  GatewayHttpApiHandlers,
  GatewayIncludedPlugin,
  GatewayInstance,
  GatewayLayer,
  GatewayManagedAppCapability,
  GatewayManagedMcpServerCapability,
  GatewayModelAccessProviderCapability,
  GatewayModelGraphProviderCapability,
  GatewayModule,
  GatewayObservability,
  GatewayPluginCapabilityOwner,
  GatewayProviderCapability,
  GatewayResolvedCapability,
  GatewayResolvedCapabilityModules,
  GatewayRouteContribution,
  GatewayRuntimePlan,
  GatewayService,
  GatewayServiceContribution,
  GatewaySkillCapability,
  GatewaySpace,
  GatewayTranscriptionServiceCapability,
  GatewayTransportRoute,
} from "../types.js"
import { arrayOf } from "./modules.js"
import { orderGatewayModules } from "./validation.js"

function serviceContributionToService(
  module: GatewayModule,
  contribution: GatewayServiceContribution,
  index: number,
): GatewayService {
  if ("layer" in contribution) return contribution
  return {
    id: `${module.id}:service:${index}`,
    layer: contribution,
  }
}

export function planGateway(gateway: GatewayInstance): GatewayRuntimePlan {
  const modules = orderGatewayModules(gateway.modules)
  const serviceModules: GatewayService[] = []
  const routeModules: GatewayRouteContribution[] = []
  const databaseModules: GatewayDatabase[] = []
  const analyticsModules: GatewayAnalytics[] = []
  const observabilityModules: GatewayObservability[] = []
  const authModules: GatewayAuth[] = []
  const pluginModules: GatewayIncludedPlugin[] = []
  const appModules: GatewayApp[] = []
  const spaceModules: GatewaySpace[] = []
  const handlers: GatewayHttpApiHandlers[] = []
  const transportRoutes: GatewayTransportRoute[] = []
  const repositoryLayers: GatewayLayer[] = []

  for (const module of modules) {
    if (module.repositories) repositoryLayers.push(module.repositories)
    serviceModules.push(
      ...arrayOf(module.services).map((service, index) =>
        serviceContributionToService(module, service, index),
      ),
    )
    routeModules.push(...arrayOf(module.routes))
    handlers.push(...arrayOf(module.handlers))
    transportRoutes.push(...arrayOf(module.transportRoutes))

    const runtime = module.runtime
    if (!runtime) continue
    databaseModules.push(...arrayOf(runtime.database))
    analyticsModules.push(...arrayOf(runtime.analytics))
    observabilityModules.push(...arrayOf(runtime.observability))
    authModules.push(...arrayOf(runtime.auth))
    pluginModules.push(...(runtime.plugins ?? []))
    appModules.push(...arrayOf(runtime.apps))
    spaceModules.push(...arrayOf(runtime.spaces))
  }

  const capabilityModules = capabilityModulesFromPlugins(pluginModules)

  return {
    identity: gateway.identity,
    modules,
    moduleIds: modules.map((module) => module.id),
    databaseModules,
    analyticsModules,
    observabilityModules,
    serviceModules,
    routeModules,
    authModules,
    pluginModules,
    capabilityModules,
    appModules,
    spaceModules,
    handlers,
    transportRoutes,
    repositoryLayers,
  }
}

function pluginOwner(
  plugin: GatewayIncludedPlugin,
): GatewayPluginCapabilityOwner {
  const sourceId = plugin.sourceId ?? "product-bundled"
  const pluginKey = plugin.pluginKey ?? `${plugin.pluginId}@${sourceId}`
  return {
    pluginKey,
    sourceId,
    pluginId: plugin.pluginId,
  }
}

function attachOwner<TCapability extends object>(
  plugin: GatewayIncludedPlugin,
  values: TCapability[] | undefined,
) {
  const owner = pluginOwner(plugin)
  const pluginJson = recordField(plugin.pluginJson)
  const sourceMetadata = recordField(plugin.sourceMetadata)
  const bundleVersion =
    stringField(pluginJson ?? {}, "version") ??
    stringField(sourceMetadata ?? {}, "version")
  const bundleManifest = recordField(sourceMetadata?.bundleManifest)
  return (values ?? []).map((value) => {
    const runtimeMetadata =
      recordField(
        "runtimeMetadata" in value ? value.runtimeMetadata : undefined,
      ) ?? {}
    return {
      ...value,
      ...owner,
      runtimeMetadata: {
        ...runtimeMetadata,
        bundleId: owner.pluginId,
        // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
        ...(bundleVersion ? { bundleVersion } : {}),
        // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
        ...(bundleManifest ? { bundleManifest } : {}),
      },
    }
  })
}

function recordField(value: GatewayUnknownValue): GatewayRecord | null {
  return Predicate.isObject(value) ? value : null
}

function recordArrayField(
  value: GatewayUnknownValue,
): ReadonlyArray<GatewayRecord> {
  return Array.isArray(value)
    ? value.flatMap((entry) => {
        const record = recordField(entry)
        return record ? [record] : []
      })
    : []
}

function stringField(
  value: GatewayRecord,
  ...fields: string[]
): string | undefined {
  for (const field of fields) {
    const candidate = value[field]
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim()
    }
  }
  return undefined
}

function stringArrayField(value: GatewayUnknownValue): string[] {
  return Array.isArray(value)
    ? value.flatMap((entry) =>
        typeof entry === "string" && entry.trim() ? [entry.trim()] : [],
      )
    : []
}

function providerCapabilities(
  providers: ReadonlyArray<GatewayProviderCapability>,
  type: string,
): GatewayRecord[] {
  return providers.flatMap((provider) =>
    recordArrayField(provider.capabilities)
      .filter((provide) => provide.type === type)
      .map((provide) => ({
        ...provide,
        permissions: [
          ...stringArrayField(provider.permissions),
          ...stringArrayField(provide.permissions),
        ],
        providerId: stringField(provide, "providerId") ?? provider.providerId,
      })),
  )
}

function normalizeModelAccessProvider(
  record: GatewayRecord,
): GatewayModelAccessProviderCapability | undefined {
  const providerId = stringField(record, "providerId", "id")
  if (!providerId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return { ...record, providerId } as GatewayModelAccessProviderCapability
}

function normalizeModelGraphProvider(
  record: GatewayRecord,
): GatewayModelGraphProviderCapability | undefined {
  const providerId = stringField(record, "providerId", "id")
  if (!providerId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return { ...record, providerId } as GatewayModelGraphProviderCapability
}

function normalizeWorkspaceProvider(
  record: GatewayRecord,
): GatewayWorkspaceProviderCapability | undefined {
  const providerId = stringField(record, "providerId", "id")
  if (!providerId) return undefined
  return { ...record, providerId }
}

function normalizeEvidenceSearchProvider(
  record: GatewayRecord,
): GatewayEvidenceSearchProviderCapability | undefined {
  const providerId = stringField(record, "providerId", "id")
  if (!providerId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return { ...record, providerId } as GatewayEvidenceSearchProviderCapability
}

function normalizeExecutionSurface(
  record: GatewayRecord,
): GatewayExecutionSurfaceCapability | undefined {
  const surfaceId = stringField(record, "surfaceId", "id")
  if (!surfaceId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return { ...record, surfaceId } as GatewayExecutionSurfaceCapability
}

function normalizeTranscriptionService(
  record: GatewayRecord,
): GatewayTranscriptionServiceCapability | undefined {
  const transcriptionServiceId = stringField(
    record,
    "transcriptionServiceId",
    "id",
  )
  if (!transcriptionServiceId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return {
    ...record,
    transcriptionServiceId,
  } as GatewayTranscriptionServiceCapability
}

function normalizeDictationService(
  record: GatewayRecord,
): GatewayDictationServiceCapability | undefined {
  const dictationServiceId = stringField(record, "dictationServiceId", "id")
  if (!dictationServiceId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return { ...record, dictationServiceId } as GatewayDictationServiceCapability
}

function normalizeSkill(
  record: GatewayRecord,
): GatewaySkillCapability | undefined {
  const skillId = stringField(record, "skillId", "id")
  if (!skillId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return { ...record, skillId } as GatewaySkillCapability
}

function normalizeManagedMcpServer(
  record: GatewayRecord,
): GatewayManagedMcpServerCapability | undefined {
  const serverId = stringField(record, "serverId", "id")
  if (!serverId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return { ...record, serverId } as GatewayManagedMcpServerCapability
}

function normalizeManagedApp(
  record: GatewayRecord,
): GatewayManagedAppCapability | undefined {
  const appId = stringField(record, "appId", "serverId", "id")
  if (!appId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return { ...record, appId } as GatewayManagedAppCapability
}

function normalizeCommand(
  record: GatewayRecord,
): GatewayCommandCapability | undefined {
  const commandId = stringField(record, "commandId", "id", "name")
  if (!commandId) return undefined
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return { ...record, commandId } as GatewayCommandCapability
}

// Runtime planning resolves declared provider capabilities and attaches plugin
// ownership. It does not decide per-space enablement or runner availability.
function resolvedFacetCapabilities<TCapability>(
  providers: ReadonlyArray<
    GatewayResolvedCapability<GatewayProviderCapability>
  >,
  type: string,
  normalize: (record: GatewayRecord) => TCapability | undefined,
): GatewayResolvedCapability<TCapability>[] {
  return providers.flatMap((provider) =>
    providerCapabilities([provider], type).flatMap((record) => {
      const capability = normalize(record)
      return capability
        ? [
            {
              ...capability,
              pluginId: provider.pluginId,
              pluginKey: provider.pluginKey,
              providerId: provider.providerId,
              sourceId: provider.sourceId,
            },
          ]
        : []
    }),
  )
}

export function providerSkillCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return resolvedFacetCapabilities(services, "skill", normalizeSkill)
}

export function providerModelAccessProviderCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return resolvedFacetCapabilities(
    services,
    "model_access_provider",
    normalizeModelAccessProvider,
  )
}

export function providerModelGraphProviderCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return resolvedFacetCapabilities(
    services,
    "model_graph_provider",
    normalizeModelGraphProvider,
  )
}

export function providerWorkspaceProviderCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return resolvedFacetCapabilities(
    services,
    "workspace_provider",
    normalizeWorkspaceProvider,
  )
}

export function providerEvidenceSearchProviderCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return resolvedFacetCapabilities(
    services,
    "evidence_search_provider",
    normalizeEvidenceSearchProvider,
  )
}

export function providerExecutionSurfaceCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return resolvedFacetCapabilities(
    services,
    "execution_surface",
    normalizeExecutionSurface,
  )
}

export function providerTranscriptionCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return resolvedFacetCapabilities(
    services,
    "transcription_service",
    normalizeTranscriptionService,
  )
}

export function providerDictationCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return resolvedFacetCapabilities(
    services,
    "dictation_service",
    normalizeDictationService,
  )
}

export function providerManagedMcpCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return resolvedFacetCapabilities(
    services,
    "managed_mcp_server",
    normalizeManagedMcpServer,
  )
}

export function providerManagedAppCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return [
    ...resolvedFacetCapabilities(
      services,
      "managed_app_server",
      normalizeManagedApp,
    ),
    ...resolvedFacetCapabilities(services, "managed_app", normalizeManagedApp),
  ]
}

export function providerCommandCapabilityModules(
  services: ReadonlyArray<GatewayResolvedCapability<GatewayProviderCapability>>,
) {
  return [...resolvedFacetCapabilities(services, "command", normalizeCommand)]
}

export function capabilityModulesFromPlugins(
  plugins: GatewayIncludedPlugin[],
): GatewayResolvedCapabilityModules {
  const capabilityModules: GatewayResolvedCapabilityModules = {
    providers: [],
  }

  for (const plugin of plugins) {
    const providers = plugin.capabilities?.providers ?? []
    capabilityModules.providers.push(...attachOwner(plugin, providers))
  }

  return capabilityModules
}

export function runtimePlanWithPluginModules(
  plan: GatewayRuntimePlan,
  pluginModules: GatewayIncludedPlugin[],
): GatewayRuntimePlan {
  const enabledPluginModules = pluginModules.filter(
    (module) => module.enabled !== false,
  )
  const capabilityModules = capabilityModulesFromPlugins(enabledPluginModules)
  return {
    ...plan,
    pluginModules,
    capabilityModules,
  }
}
