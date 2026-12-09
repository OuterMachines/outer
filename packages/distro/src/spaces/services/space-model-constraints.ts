import type {
  PluginModelAccessProviderDefinition,
  PluginProviderModelDefinition,
} from "@outer/authoring"
import type {
  SpaceCompileDiagnostic,
  SpaceModelCatalogResult,
} from "@outer/gate"
import {
  type ModelAuthMethod,
  type ModelCapabilities,
  type ModelProtocol,
  type ModelRouteRef,
  ModelRouteRefSchema,
  ModelRouteSchema,
} from "@outer/services/model-graph"
import { Effect, Option, Predicate, Schema } from "effect"
import { makeIdentityStamps } from "#outer/shared/identity-stamps"

const CatalogMetadataSchema = Schema.Record(Schema.String, Schema.Unknown)
type CatalogMetadata = Schema.Schema.Type<typeof CatalogMetadataSchema>

const PROVIDER_API_KEY_SENTINEL = '!node -e "process.exit(1)"'

const identityStamp = makeIdentityStamps<ReadonlyArray<unknown>>()

export type ProviderAuthForModelCatalog = {
  readonly providerId: string
  readonly connected: boolean
  readonly credential: unknown
}

type BaseModelCatalogCandidate = {
  readonly providerID: string
  readonly modelID: string
  readonly variants: ReadonlyArray<string>
  readonly speedTiers: ReadonlyArray<string>
  readonly limit: SpaceModelCatalogResult["models"][number]["limit"]
}

type PluginModelCatalogDefinition = {
  readonly catalogId: string
  readonly providerId?: string
  readonly id?: string
  readonly displayName?: string | null
  readonly metadata?: CatalogMetadata | null
  readonly models?: ReadonlyArray<unknown>
}

export type SpaceModelBinding = {
  readonly providerID: string
  readonly modelID: string
}

export type ModelCatalogCandidate = BaseModelCatalogCandidate & {
  readonly available?: boolean
  readonly input: ReadonlyArray<string>
  readonly reasoning: boolean
  readonly contextWindow: number
  readonly cost: PluginProviderModelDefinition["cost"]
  readonly modelRouteRef: ModelRouteRef
  readonly protocols: ReadonlyArray<ModelProtocol>
  readonly authMethods: ReadonlyArray<ModelAuthMethod>
  readonly capabilities?: ModelCapabilities
}

type ProcessorModelCatalogResolution = {
  readonly models: ReadonlyArray<BaseModelCatalogCandidate>
  readonly diagnostics: ReadonlyArray<SpaceCompileDiagnostic>
}

const UnknownArraySchema = Schema.Array(Schema.Unknown)

function record(value: unknown): CatalogMetadata | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(CatalogMetadataSchema)(value),
  )
}

function providerCanSupplyModels(input: {
  readonly provider: PluginModelAccessProviderDefinition
  readonly providerAuthRecords: ReadonlyArray<ProviderAuthForModelCatalog>
}) {
  if (input.provider.authHeader === false) return true
  if (providerSuppliesApiKey(input.provider)) return true
  const authMethods = input.provider.methods ?? []
  if (authMethods.length === 0 && !input.provider.oauth) return true
  return input.providerAuthRecords.some(
    (record) => record.providerId === input.provider.id && record.connected,
  )
}

function catalogItem(
  candidate: ModelCatalogCandidate,
): BaseModelCatalogCandidate {
  return {
    providerID: candidate.providerID,
    modelID: candidate.modelID,
    variants: candidate.variants,
    speedTiers: candidate.speedTiers,
    limit: candidate.limit,
  }
}

function stringField(value: unknown) {
  return Predicate.isString(value) ? value.trim() : ""
}

function numberField(value: unknown) {
  return Predicate.isNumber(value) && Number.isFinite(value) ? value : null
}

function stringArray(value: unknown): ReadonlyArray<string> {
  const values = Schema.decodeUnknownOption(UnknownArraySchema)(value)
  if (Option.isNone(values)) return []
  return values.value.flatMap((item) => {
    const string = stringField(item)
    return string ? [string] : []
  })
}

const decodeModelRouteOption = Schema.decodeUnknownOption(ModelRouteSchema)
const decodeModelRouteRefOption =
  Schema.decodeUnknownOption(ModelRouteRefSchema)

type CatalogModelRoute = Schema.Schema.Type<typeof ModelRouteSchema> & {
  readonly modelRouteRef?: ModelRouteRef
}

function variantIds(value: unknown): ReadonlyArray<string> {
  const values = Schema.decodeUnknownOption(UnknownArraySchema)(value)
  if (Option.isNone(values)) return []
  return values.value.flatMap((item) => {
    if (Predicate.isString(item)) return item.trim() ? [item.trim()] : []
    const itemRecord = record(item)
    const id = stringField(itemRecord?.variantId ?? itemRecord?.id)
    return id ? [id] : []
  })
}

function speedTierIds(value: unknown): ReadonlyArray<string> {
  const values = Schema.decodeUnknownOption(UnknownArraySchema)(value)
  if (Option.isNone(values)) return []
  return values.value.flatMap((item) => {
    if (Predicate.isString(item)) return item.trim() ? [item.trim()] : []
    const itemRecord = record(item)
    const id = stringField(itemRecord?.speedId ?? itemRecord?.id)
    return id ? [id] : []
  })
}

function costRecord(value: unknown): PluginProviderModelDefinition["cost"] {
  const cost = Option.getOrNull(
    Schema.decodeUnknownOption(CatalogMetadataSchema)(value),
  )
  return {
    input: numberField(cost?.input) ?? 0,
    output: numberField(cost?.output) ?? 0,
    cacheRead: numberField(cost?.cacheRead) ?? 0,
    cacheWrite: numberField(cost?.cacheWrite) ?? 0,
  }
}

function modelBinding(value: unknown): SpaceModelBinding | null {
  const model = Option.getOrNull(
    Schema.decodeUnknownOption(CatalogMetadataSchema)(value),
  )
  const providerID = stringField(model?.providerID)
  const modelID = stringField(model?.modelID)
  return providerID && modelID ? { providerID, modelID } : null
}

function modelBindingKey(
  model: Pick<SpaceModelBinding, "providerID" | "modelID">,
) {
  return `${model.providerID}:${model.modelID}`
}

export function spaceModelBindingsFromSpaceDeclaration(
  declaration: unknown,
): ReadonlyArray<SpaceModelBinding> {
  const document = Option.getOrNull(
    Schema.decodeUnknownOption(CatalogMetadataSchema)(declaration),
  )
  const runtime = record(document?.runtime)
  const rawBindings = runtime?.modelBindings
  if (!Array.isArray(rawBindings)) return []
  const bindings = new Map<string, SpaceModelBinding>()
  for (const rawBinding of rawBindings) {
    const binding = modelBinding(rawBinding)
    if (!binding) continue
    const key = modelBindingKey(binding)
    if (!bindings.has(key)) bindings.set(key, binding)
  }
  return [...bindings.values()]
}

const PROVIDER_CATALOGS_PER_SLICE = 4

function providerModelCatalogs(
  providers: ReadonlyArray<PluginModelAccessProviderDefinition>,
): ReadonlyArray<PluginModelCatalogDefinition> {
  return providers.map((provider) => ({
    catalogId: provider.id,
    providerId: provider.id,
    models: provider.models ?? [],
  }))
}

function providerModelCatalogCandidates(input: {
  readonly providers: ReadonlyArray<PluginModelAccessProviderDefinition>
  readonly providerAuthRecords: ReadonlyArray<ProviderAuthForModelCatalog>
  readonly includeUnavailable?: boolean
}): ReadonlyArray<ModelCatalogCandidate> {
  return modelCatalogCandidates({
    modelCatalogs: providerModelCatalogs(input.providers),
    accessProviders: input.providers,
    providerAuthRecords: input.providerAuthRecords,
    includeUnavailable: input.includeUnavailable,
  })
}

export function providerModelCatalogCandidatesInSlices(input: {
  readonly providers: ReadonlyArray<PluginModelAccessProviderDefinition>
  readonly providerAuthRecords: ReadonlyArray<ProviderAuthForModelCatalog>
  readonly includeUnavailable?: boolean
}): Effect.Effect<ReadonlyArray<ModelCatalogCandidate>> {
  return Effect.gen(function* () {
    const catalogs = providerModelCatalogs(input.providers)
    const candidates: Array<ModelCatalogCandidate> = []
    for (
      let start = 0;
      start < catalogs.length;
      start += PROVIDER_CATALOGS_PER_SLICE
    ) {
      if (start > 0) yield* Effect.yieldNow
      candidates.push(
        ...modelCatalogCandidates({
          modelCatalogs: catalogs.slice(
            start,
            start + PROVIDER_CATALOGS_PER_SLICE,
          ),
          accessProviders: input.providers,
          providerAuthRecords: input.providerAuthRecords,
          includeUnavailable: input.includeUnavailable,
        }),
      )
    }
    return sortedModelCatalogCandidates(
      uniqueModelCatalogCandidates(candidates),
    )
  })
}

function uniqueModelCatalogCandidates(
  candidates: ReadonlyArray<ModelCatalogCandidate>,
) {
  const byModelKey = new Map<string, ModelCatalogCandidate>()
  for (const candidate of candidates) {
    const key = `${candidate.providerID}:${candidate.modelID}`
    if (!byModelKey.has(key)) byModelKey.set(key, candidate)
  }
  return [...byModelKey.values()]
}

function sortedModelCatalogCandidates(
  candidates: ReadonlyArray<ModelCatalogCandidate>,
) {
  return candidates.toSorted((left, right) =>
    left.providerID === right.providerID
      ? right.modelID.localeCompare(left.modelID)
      : left.providerID.localeCompare(right.providerID),
  )
}

function accessProviderId(provider: PluginModelAccessProviderDefinition) {
  const providerRecord = record(provider)
  return (
    stringField(providerRecord?.providerId) || stringField(provider.id) || ""
  )
}

function modelCatalogProviderId(catalog: PluginModelCatalogDefinition) {
  const metadata = record(catalog.metadata)
  return (
    stringField(metadata?.accessProviderId) ||
    stringField(metadata?.providerId) ||
    stringField(catalog.providerId) ||
    stringField(catalog.id) ||
    stringField(catalog.catalogId)
  )
}

const decodedCatalogRoutes = new WeakMap<object, CatalogModelRoute | null>()

function catalogModelRoute(route: unknown): CatalogModelRoute | null {
  const known = Predicate.isObject(route)
    ? decodedCatalogRoutes.get(route)
    : undefined
  if (known !== undefined) return known
  const decoded = decodeModelRouteOption(route)
  const routeRef = decodeModelRouteRefOption(record(route)?.modelRouteRef)
  const catalogRoute = Option.isNone(decoded)
    ? null
    : {
        ...decoded.value,
        ...(Option.isSome(routeRef) ? { modelRouteRef: routeRef.value } : {}),
      }
  if (Predicate.isObject(route)) decodedCatalogRoutes.set(route, catalogRoute)
  return catalogRoute
}

function accessProviderRoutes(
  provider: PluginModelAccessProviderDefinition,
): ReadonlyArray<CatalogModelRoute> {
  const rawRoutes = record(provider)?.routes
  if (!Array.isArray(rawRoutes)) return []
  return rawRoutes.flatMap((route) => {
    const catalogRoute = catalogModelRoute(route)
    return catalogRoute === null ? [] : [catalogRoute]
  })
}

function routesByModelId(routes: ReadonlyArray<CatalogModelRoute>) {
  const byModelId = new Map<string, CatalogModelRoute>()
  for (const route of routes)
    for (const modelId of [
      route.routeId,
      route.modelRef?.modelId,
      route.nativeModelId,
    ])
      if (modelId !== undefined && !byModelId.has(modelId))
        byModelId.set(modelId, route)
  return byModelId
}

function catalogModelCandidate(input: {
  readonly providerID: string
  readonly model: unknown
  readonly route?: CatalogModelRoute
}): ModelCatalogCandidate | null {
  const model = record(input.model)
  const capabilities = record(model?.capabilities)
  const modelID = stringField(model?.id ?? model?.modelId)
  if (!input.providerID || !modelID) return null
  const routeCapabilities = input.route?.capabilities
  const inputModalities = stringArray(capabilities?.inputModalities)
  const reasoningFormats = stringArray(capabilities?.reasoningFormats)
  const variants = stringArray(model?.variants)
  const speedTiers = stringArray(model?.speedTiers)
  return {
    providerID: input.providerID,
    modelID,
    variants: variants.length > 0 ? variants : variantIds(model?.variants),
    speedTiers:
      speedTiers.length > 0 ? speedTiers : speedTierIds(model?.speedTiers),
    limit:
      (numberField(model?.contextWindow) ??
        numberField(capabilities?.contextWindowTokens) ??
        0) > 0
        ? {
            context:
              numberField(model?.contextWindow) ??
              numberField(capabilities?.contextWindowTokens) ??
              0,
          }
        : null,
    input:
      stringArray(model?.input).length > 0
        ? stringArray(model?.input)
        : inputModalities.length > 0
          ? inputModalities
          : ["text"],
    reasoning:
      Boolean(model?.reasoning) ||
      reasoningFormats.length > 0 ||
      variants.some((variant) => variant.toLowerCase().includes("reason")),
    contextWindow:
      numberField(model?.contextWindow) ??
      numberField(capabilities?.contextWindowTokens) ??
      0,
    cost: costRecord(model?.cost),
    modelRouteRef: input.route?.modelRouteRef ?? {
      kind: "model_route",
      accessProviderId: input.providerID,
      routeId: input.route?.routeId ?? modelID,
    },
    protocols: input.route?.protocols ?? [],
    authMethods: input.route?.authMethods ?? [],
    ...(routeCapabilities ? { capabilities: routeCapabilities } : {}),
  }
}

function providerSuppliesApiKey(provider: PluginModelAccessProviderDefinition) {
  return (
    Predicate.isString(provider.apiKey) &&
    provider.apiKey.trim() !== "" &&
    provider.apiKey !== PROVIDER_API_KEY_SENTINEL
  )
}

function accessProviderCatalogKey(
  provider: PluginModelAccessProviderDefinition,
) {
  const routes = record(provider)?.routes
  return [
    accessProviderId(provider),
    provider.id,
    provider.authHeader === false ? "open" : "authorized",
    providerSuppliesApiKey(provider) ? "key" : "keyless",
    (provider.methods ?? []).length === 0 ? "no-methods" : "methods",
    provider.oauth ? "oauth" : "no-oauth",
    Array.isArray(provider.models)
      ? identityStamp(provider.models)
      : String(provider.models),
    Array.isArray(routes) ? identityStamp(routes) : "no-routes",
  ].join("\u0001")
}

function providerAuthCatalogKey(
  records: ReadonlyArray<ProviderAuthForModelCatalog>,
) {
  return records
    .map((record) => `${record.providerId}\u0001${String(record.connected)}`)
    .join("\u0002")
}

export function modelCatalogCandidatesKey(input: {
  readonly modelCatalogs: ReadonlyArray<PluginModelCatalogDefinition>
  readonly accessProviders: ReadonlyArray<PluginModelAccessProviderDefinition>
  readonly providerAuthRecords: ReadonlyArray<ProviderAuthForModelCatalog>
  readonly includeUnavailable?: boolean
}) {
  return [
    JSON.stringify(input.modelCatalogs),
    input.accessProviders.map(accessProviderCatalogKey).join("\u0002"),
    providerAuthCatalogKey(input.providerAuthRecords),
    input.includeUnavailable === true ? "all" : "available",
  ].join("\u0003")
}

export function modelCatalogCandidates(input: {
  readonly modelCatalogs: ReadonlyArray<PluginModelCatalogDefinition>
  readonly accessProviders: ReadonlyArray<PluginModelAccessProviderDefinition>
  readonly providerAuthRecords: ReadonlyArray<ProviderAuthForModelCatalog>
  readonly includeUnavailable?: boolean
}): ReadonlyArray<ModelCatalogCandidate> {
  const accessProvidersById = new Map(
    input.accessProviders.flatMap((provider) => {
      const providerID = accessProviderId(provider)
      return providerID ? [[providerID, provider] as const] : []
    }),
  )
  const routesByProvider = new Map<string, Map<string, CatalogModelRoute>>()
  const byModelKey = new Map<string, ModelCatalogCandidate>()
  for (const catalog of input.modelCatalogs) {
    const providerID = modelCatalogProviderId(catalog)
    if (!providerID) continue
    const provider = accessProvidersById.get(providerID)
    if (!provider) continue
    const available = providerCanSupplyModels({
      provider,
      providerAuthRecords: input.providerAuthRecords,
    })
    if (!available && !input.includeUnavailable) continue
    const routes =
      routesByProvider.get(providerID) ??
      routesByModelId(accessProviderRoutes(provider))
    routesByProvider.set(providerID, routes)
    for (const model of catalog.models ?? []) {
      const modelRecord = record(model)
      const rawModelID = stringField(modelRecord?.id ?? modelRecord?.modelId)
      const route = routes.get(rawModelID)
      const candidate = catalogModelCandidate({ providerID, model, route })
      if (!candidate) continue
      const modelID = candidate.modelID
      const key = `${providerID}:${modelID}`
      if (byModelKey.has(key)) continue
      byModelKey.set(key, available ? candidate : { ...candidate, available })
    }
  }
  return sortedModelCatalogCandidates([...byModelKey.values()])
}

function spaceModelBindingsUnsatisfiedDiagnostic(input: {
  readonly spaceSlug: string
  readonly bindings: ReadonlyArray<SpaceModelBinding>
  readonly candidateModels: ReadonlyArray<ModelCatalogCandidate>
}): SpaceCompileDiagnostic {
  return {
    severity: "error",
    code: "space_requirement.unsatisfied",
    message:
      input.bindings.length === 0
        ? `Space "${input.spaceSlug}" declares no selectable model bindings.`
        : `Space "${input.spaceSlug}" binds no installed model providers.`,
    path: "runtime.modelBindings",
    details: {
      reason: "space_model_bindings_unavailable",
      remediation: "install_bound_model_access_provider",
      spaceSlug: input.spaceSlug,
      bindings: input.bindings,
      installedModels: input.candidateModels.map((model) => ({
        providerID: model.providerID,
        modelID: model.modelID,
      })),
    },
  }
}

function resolveProcessorModelCatalog(input: {
  readonly spaceSlug: string
  readonly spaceBindings: ReadonlyArray<SpaceModelBinding>
  readonly models: ReadonlyArray<ModelCatalogCandidate>
}): ProcessorModelCatalogResolution {
  const boundModelKeys = new Set(input.spaceBindings.map(modelBindingKey))
  const spaceBoundModels =
    boundModelKeys.size === 0
      ? input.models
      : input.models.filter((model) =>
          boundModelKeys.has(modelBindingKey(model)),
        )
  if (boundModelKeys.size > 0 && spaceBoundModels.length === 0) {
    return {
      models: [],
      diagnostics: [
        spaceModelBindingsUnsatisfiedDiagnostic({
          spaceSlug: input.spaceSlug,
          bindings: input.spaceBindings,
          candidateModels: input.models,
        }),
      ],
    }
  }

  return { models: spaceBoundModels.map(catalogItem), diagnostics: [] }
}

export function resolveProcessorModelCatalogForProviders(input: {
  readonly spaceSlug: string
  readonly declaration: Parameters<
    typeof spaceModelBindingsFromSpaceDeclaration
  >[0]
  readonly providers: ReadonlyArray<PluginModelAccessProviderDefinition>
  readonly providerAuthRecords: ReadonlyArray<ProviderAuthForModelCatalog>
}): ProcessorModelCatalogResolution {
  return resolveProcessorModelCatalog({
    spaceSlug: input.spaceSlug,
    spaceBindings: spaceModelBindingsFromSpaceDeclaration(input.declaration),
    models: providerModelCatalogCandidates({
      providers: input.providers,
      providerAuthRecords: input.providerAuthRecords,
    }),
  })
}
