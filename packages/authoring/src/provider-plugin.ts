import { Option, Predicate, Schema } from "effect"
import { Provider } from "./runtime.js"
import type {
  PluginAuthMethod,
  PluginModelAccessProviderDefinition,
  PluginProviderModelDefinition,
} from "./types.js"

export type { PluginProviderModelDefinition } from "./types.js"

export type ProviderPluginManifest = {
  id: string
  name: string
  methods: PluginAuthMethod[]
  models: ReadonlyArray<PluginProviderModelDefinition>
  baseUrl?: string
  api?: string
  apiKey?: string
  credentialHeaders?: Record<string, string>
  oauth?: PluginModelAccessProviderDefinition["oauth"]
  modelVariants?: "thinking-levels" | Record<string, string[]>
  modelSpeedTiers?: Record<string, string[]>
  modelSpeedTierMappings?: Record<string, Record<string, string>>
}

export const AZURE_OPENAI_BASE_URL_TEMPLATE =
  "https://{resourceName}.openai.azure.com/openai/v1"

function toComputerCommand(script: string): string {
  return `!node -e ${JSON.stringify(script)}`
}

export const PROVIDER_API_KEY_SENTINEL = toComputerCommand("process.exit(1)")
const DEFAULT_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high"]
const ProviderBoundaryValueSchema = Schema.Unknown
type ProviderBoundaryValue = Schema.Schema.Type<
  typeof ProviderBoundaryValueSchema
>
const ProviderBoundaryRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
const decodeProviderBoundaryRecord = Schema.decodeUnknownOption(
  ProviderBoundaryRecordSchema,
)

export function apiKeyMethod(label = "API Key"): PluginAuthMethod {
  return {
    type: "api_key",
    label,
  }
}

export function oauthMethod(label = "OAuth"): PluginAuthMethod {
  return {
    type: "oauth",
    label,
  }
}

export function oauthMethodFromProvider(
  providerId: string,
  fallbackLabel = "OAuth",
): PluginAuthMethod {
  void providerId
  return oauthMethod(fallbackLabel)
}

function cloneCompat(
  compat: PluginProviderModelDefinition["compat"],
): PluginProviderModelDefinition["compat"] {
  return compat ? structuredClone(compat) : undefined
}

function normalizeSpeedTiers(
  value: ProviderBoundaryValue,
): string[] | undefined {
  if (!Array.isArray(value)) return undefined

  const tiers = Array.from(
    new Set(
      value
        .map((tier) => (Predicate.isString(tier) ? tier.trim() : ""))
        .filter(Boolean),
    ),
  )
  return tiers.length > 0 ? tiers : undefined
}

function normalizeModelVariants(
  value: ProviderBoundaryValue,
): string[] | undefined {
  if (!Array.isArray(value)) return undefined

  const variants = Array.from(
    new Set(
      value
        .map((variant) => (Predicate.isString(variant) ? variant.trim() : ""))
        .filter(Boolean),
    ),
  )
  return variants.length > 0 ? variants : undefined
}

function resolveModelVariants(
  model: PluginProviderModelDefinition,
  modelVariants: ProviderPluginManifest["modelVariants"] | undefined,
): string[] | undefined {
  if (!modelVariants) return undefined

  if (modelVariants === "thinking-levels") {
    return model.reasoning
      ? (normalizeModelVariants(model.variants) ??
          normalizeModelVariants(model.reasoningEfforts) ??
          DEFAULT_THINKING_LEVELS)
      : undefined
  }

  return normalizeModelVariants(modelVariants[model.id])
}

function normalizeSpeedTierMappings(
  value: ProviderBoundaryValue,
): Record<string, string> | undefined {
  const decoded = decodeProviderBoundaryRecord(value)
  if (Option.isNone(decoded)) return undefined

  const mappings = Object.fromEntries(
    Object.entries(decoded.value)
      .map(([tier, requestTier]) => [
        tier.trim(),
        Predicate.isString(requestTier) ? requestTier.trim() : "",
      ])
      .filter(([tier, requestTier]) => tier && requestTier),
  )

  return Object.keys(mappings).length > 0 ? mappings : undefined
}

export function toPluginProviderModels(
  models: ReadonlyArray<PluginProviderModelDefinition>,
  modelVariants?: ProviderPluginManifest["modelVariants"],
  modelSpeedTiers?: Record<string, string[]>,
  modelSpeedTierMappings?: Record<string, Record<string, string>>,
): PluginProviderModelDefinition[] {
  return models.map((model) => {
    const variants = resolveModelVariants(model, modelVariants)
    const speedTiers = normalizeSpeedTiers(modelSpeedTiers?.[model.id])
    const speedTierMappings = normalizeSpeedTierMappings(
      modelSpeedTierMappings?.[model.id],
    )
    const normalized: PluginProviderModelDefinition = {
      id: model.id,
      name: model.name,
      api: model.api,
      reasoning: model.reasoning,
      input: [...model.input],
      cost: {
        input: model.cost.input,
        output: model.cost.output,
        cacheRead: model.cost.cacheRead,
        cacheWrite: model.cost.cacheWrite,
      },
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
    }
    if (variants) normalized.variants = variants
    if (speedTiers) normalized.speedTiers = speedTiers
    if (speedTierMappings) normalized.speedTierMappings = speedTierMappings
    if (model.headers) normalized.headers = { ...model.headers }
    if (model.compat) normalized.compat = cloneCompat(model.compat)
    return normalized
  })
}

function modelCapabilities(model: PluginProviderModelDefinition) {
  const capabilities = {
    inputModalities: [...model.input],
    outputModalities: ["text"],
    contextWindowTokens: model.contextWindow,
    maxOutputTokens: model.maxTokens,
  }
  if (model.reasoning || model.reasoningEfforts?.length) {
    Object.assign(capabilities, {
      reasoningFormats:
        model.reasoningEfforts && model.reasoningEfforts.length > 0
          ? [...model.reasoningEfforts]
          : ["reasoning"],
    })
  }
  return capabilities
}

function modelVariants(model: PluginProviderModelDefinition) {
  return (model.variants ?? []).map((variant) => ({
    variantId: variant,
  }))
}

function modelSpeedTiers(model: PluginProviderModelDefinition) {
  return (model.speedTiers ?? []).map((speed) => ({
    speedId: speed,
  }))
}

function modelMetadata(model: PluginProviderModelDefinition) {
  const metadata = {
    cost: {
      input: model.cost.input,
      output: model.cost.output,
      cacheRead: model.cost.cacheRead,
      cacheWrite: model.cost.cacheWrite,
    },
  }
  if (model.api) Object.assign(metadata, { api: model.api })
  if (model.speedTierMappings) {
    Object.assign(metadata, {
      speedTierMappings: { ...model.speedTierMappings },
    })
  }
  if (model.compat)
    Object.assign(metadata, { compat: cloneCompat(model.compat) })
  return metadata
}

function toModelCatalogIdentities(
  models: ReadonlyArray<PluginProviderModelDefinition>,
) {
  return models.map((model) => {
    const identity = {
      modelId: model.id,
      displayName: model.name,
      capabilities: modelCapabilities(model),
      metadata: modelMetadata(model),
    }
    const variants = modelVariants(model)
    if (variants.length > 0) Object.assign(identity, { variants })
    const speedTiers = modelSpeedTiers(model)
    if (speedTiers.length > 0) Object.assign(identity, { speedTiers })
    return identity
  })
}

function toModelAuthMethods(methods: ReadonlyArray<PluginAuthMethod>) {
  return methods.map((method) => ({
    methodId: method.type,
    kind: method.type,
    displayName: method.label,
    required: true,
  }))
}

function toModelAccessRoutes(provider: PluginModelAccessProviderDefinition) {
  return (provider.models ?? []).map((model) => {
    const route = {
      routeId: model.id,
      displayName: model.name,
      modelRef: { kind: "model", modelId: model.id },
      protocols: [{ protocolId: model.api ?? provider.api ?? "model-access" }],
      authMethods: toModelAuthMethods(provider.methods ?? []),
      capabilities: modelCapabilities(model),
      metadata: modelMetadata(model),
    }
    const variants = modelVariants(model)
    if (variants.length > 0) Object.assign(route, { variants })
    const speedTiers = modelSpeedTiers(model)
    if (speedTiers.length > 0) Object.assign(route, { speedTiers })
    return route
  })
}

export function buildProviderDefinition(
  manifest: ProviderPluginManifest,
): PluginModelAccessProviderDefinition {
  if (manifest.models.length === 0) {
    throw new Error(`Provider "${manifest.id}" must define at least one model.`)
  }
  const baseUrl = manifest.baseUrl ?? manifest.models[0]?.baseUrl
  if (!baseUrl) {
    throw new Error(
      `Provider "${manifest.id}" requires an explicit base URL override.`,
    )
  }

  return {
    id: manifest.id,
    name: manifest.name,
    methods: manifest.methods,
    baseUrl,
    api: manifest.api ?? manifest.models[0]?.api,
    apiKey: manifest.apiKey,
    credentialHeaders: manifest.credentialHeaders,
    oauth: manifest.oauth,
    models: toPluginProviderModels(
      manifest.models,
      manifest.modelVariants,
      manifest.modelSpeedTiers,
      manifest.modelSpeedTierMappings,
    ),
  }
}

export function buildProviderService(manifest: ProviderPluginManifest) {
  const provider = buildProviderDefinition(manifest)
  const catalogModels = toModelCatalogIdentities(provider.models ?? [])
  return Provider.make({
    providerId: provider.id,
    displayName: provider.name ?? provider.id,
    description: `${provider.name ?? provider.id} model access provider.`,
    enabledByDefault: true,
    capabilities: [
      {
        type: "model_catalog",
        catalogId: provider.id,
        displayName: provider.name ?? provider.id,
        models: catalogModels,
        metadata: {
          accessProviderId: provider.id,
        },
      },
      {
        ...provider,
        type: "model_access_provider",
        providerId: provider.id,
        accessProviderId: provider.id,
        displayName: provider.name ?? provider.id,
        authMethods: toModelAuthMethods(provider.methods ?? []),
        routes: toModelAccessRoutes(provider),
      },
    ],
  })
}
