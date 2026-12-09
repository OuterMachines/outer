import { makeEnrolledHostOAuthAdapter } from "#outer/credentials/host-provider-oauth"
import type {
  PluginAuthMethod,
  PluginModelAccessProviderDefinition,
  PluginProviderModelDefinition,
  PluginProviderOAuthCredentials,
  PluginProviderOAuthDefinition,
  PluginProviderOAuthLoginCallbacks,
} from "@outer/authoring"
import {
  CredentialProviderDescriptorSchema,
  ProviderAuthMethodDescriptorSchema,
  ProviderAuthOAuthDescriptorSchema,
} from "@outer/services/provider-auth"
import type {
  ModelAccessProviderIdentity,
  ModelAuthMethod,
  ModelIdentity,
  NormalizedModelGraph,
  NormalizedModelRoute,
} from "@outer/services/model-graph"
import { Effect, Option, Predicate, Schema } from "effect"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import type { GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  listActiveGatewayPluginRuntimeSources,
  listActiveGatewayPluginRuntimeSourcesForUser,
} from "#outer/plugins/plugin-sources"
import {
  inCredentialOwnershipOrder,
  sourceProviderCapabilities,
  sourceProviderCapabilityIds,
} from "#outer/plugins/runtime-source-schema"
import {
  OuterModelGraphRepository,
  MODEL_GRAPH_SOURCE_PLUGIN_ID,
} from "#outer/model-graph/repository"
import {
  artifactProviderDefinition,
  buildArtifactServiceContext,
} from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"

type CatalogProvider = PluginModelAccessProviderDefinition & {
  readonly sourcePlugin?: { readonly id: string; readonly name: string }
}

type ProviderMetadata = Omit<PluginModelAccessProviderDefinition, "oauth"> & {
  readonly oauth?: Partial<PluginProviderOAuthDefinition>
}
type ProviderMetadataRecord =
  GatewayPluginArtifactRuntimeSource["providers"][number]
function observableProviderFields<Fields extends Schema.Struct.Fields>(
  schema: Schema.Struct<Fields>,
  value: ProviderMetadataRecord,
) {
  return Object.fromEntries(
    Object.keys(schema.fields)
      .filter((key) => key in value)
      .map((key) => [key, value[key]]),
  )
}

function observableProviderObject<Fields extends Schema.Struct.Fields>(
  schema: Schema.Struct<Fields>,
) {
  const accepts = Schema.is(schema)
  return Schema.declare<Schema.Struct<Fields>["Type"]>(
    (value): value is Schema.Struct<Fields>["Type"] =>
      Predicate.isObject(value) &&
      accepts(observableProviderFields(schema, value)),
  )
}

const ProviderLoginSchema = Schema.declare<
  PluginProviderOAuthDefinition["login"]
>((value): value is PluginProviderOAuthDefinition["login"] =>
  Predicate.isFunction(value),
)
const ProviderRefreshSchema = Schema.declare<
  NonNullable<PluginProviderOAuthDefinition["refreshToken"]>
>(
  (
    value,
  ): value is NonNullable<PluginProviderOAuthDefinition["refreshToken"]> =>
    Predicate.isFunction(value),
)
const ProviderApiKeySchema = Schema.declare<
  NonNullable<PluginProviderOAuthDefinition["getApiKey"]>
>((value): value is NonNullable<PluginProviderOAuthDefinition["getApiKey"]> =>
  Predicate.isFunction(value),
)
const ProviderOAuthMetadataSchema = Schema.Struct({
  ...ProviderAuthOAuthDescriptorSchema.fields,
  login: Schema.optional(ProviderLoginSchema),
  refreshToken: Schema.optional(ProviderRefreshSchema),
  getApiKey: Schema.optional(ProviderApiKeySchema),
})
const ProviderModelSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  baseUrl: Schema.optional(Schema.String),
  api: Schema.optional(Schema.String),
  reasoning: Schema.Boolean,
  reasoningEfforts: Schema.optional(
    Schema.mutable(Schema.Array(Schema.String)),
  ),
  variants: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  input: Schema.mutable(Schema.Array(Schema.Literals(["text", "image"]))),
  cost: observableProviderObject(
    Schema.Struct({
      input: Schema.Number,
      output: Schema.Number,
      cacheRead: Schema.Number,
      cacheWrite: Schema.Number,
    }),
  ),
  contextWindow: Schema.Number,
  maxTokens: Schema.Number,
  speedTiers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  speedTierMappings: Schema.optional(
    Schema.Record(Schema.String, Schema.String),
  ),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  compat: Schema.optional(Schema.Unknown),
}) satisfies Schema.Schema<PluginProviderModelDefinition>

const ProviderMetadataSchema = Schema.Struct({
  ...CredentialProviderDescriptorSchema.fields,
  methods: Schema.optional(
    Schema.mutable(
      Schema.Array(
        observableProviderObject(ProviderAuthMethodDescriptorSchema),
      ),
    ),
  ),
  baseUrl: Schema.optional(Schema.String),
  apiKey: Schema.optional(Schema.String),
  api: Schema.optional(Schema.String),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  authHeader: Schema.optional(Schema.Boolean),
  oauth: Schema.optional(observableProviderObject(ProviderOAuthMetadataSchema)),
  models: Schema.optional(
    Schema.mutable(Schema.Array(observableProviderObject(ProviderModelSchema))),
  ),
}) satisfies Schema.Schema<ProviderMetadata>

const ExecutableProviderSchema = Schema.Struct({
  ...ProviderMetadataSchema.fields,
  oauth: Schema.optional(
    observableProviderObject(
      Schema.Struct({
        ...ProviderOAuthMetadataSchema.fields,
        login: ProviderLoginSchema,
      }),
    ),
  ),
}) satisfies Schema.Schema<PluginModelAccessProviderDefinition>

const admitProviderMetadata = Schema.decodeUnknownEffect(
  observableProviderObject(ProviderMetadataSchema),
)
const admitExecutableProvider = Schema.decodeUnknownEffect(
  observableProviderObject(ExecutableProviderSchema),
)
const definitionInvalid = () =>
  new Error("Provider authentication definition is invalid.")

function normalizedProviderIdentity(record: ProviderMetadataRecord) {
  return Predicate.isString(record.id) && record.id.trim()
    ? record.id.trim()
    : Predicate.isString(record.providerId)
      ? record.providerId.trim()
      : ""
}

function providerMetadataFromCapability(value: unknown) {
  const record = Predicate.isObject(value) ? value : {}
  const id = normalizedProviderIdentity(record)
  if (!id) return Effect.succeed(null)
  return admitProviderMetadata({
    ...record,
    ...observableProviderFields(ProviderMetadataSchema, record),
    id,
  }).pipe(Effect.mapError(definitionInvalid))
}

function payloadRecord(value: unknown): ProviderMetadataRecord {
  return Predicate.isObject(value) ? value : {}
}

function providerWithArtifactOAuth(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly provider: ProviderMetadata
  readonly personId?: string
  readonly oauthTarget?: {
    readonly kind: "providerAuth" | "credentialProviderRegistry"
    readonly providerId: string
  }
  readonly oauthServiceInput?: unknown
}) {
  return Effect.gen(function* () {
    const personId = input.personId
    if (!personId || !input.provider.oauth) {
      if (input.provider.oauth && !input.provider.oauth.login) {
        return yield* Effect.fail(
          new Error(
            "Provider OAuth execution requires an explicitly selected user.",
          ),
        )
      }
      return yield* admitExecutableProvider(input.provider).pipe(
        Effect.mapError(definitionInvalid),
      )
    }
    const target = input.oauthTarget ?? {
      kind: "providerAuth" as const,
      providerId: input.provider.id,
    }
    const subjectProviderId = Predicate.isString(
      payloadRecord(input.oauthServiceInput).providerId,
    )
      ? String(payloadRecord(input.oauthServiceInput).providerId)
      : input.provider.id
    yield* buildArtifactServiceContext({ source: input.source, personId })
    const adapter = yield* makeEnrolledHostOAuthAdapter({
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint ?? "",
      targetKind: target.kind,
      targetProviderId: target.providerId,
      subjectProviderId,
      personId,
    })
    const provider = {
      ...input.provider,
      oauth: {
        ...input.provider.oauth,
        ...observableProviderFields(
          ProviderOAuthMetadataSchema,
          input.provider.oauth,
        ),
        login: (callbacks: PluginProviderOAuthLoginCallbacks) =>
          Effect.runPromise(
            adapter
              .login(callbacks)
              .pipe(Effect.map((result) => result.credentials)),
          ),
        refreshToken: (credentials: PluginProviderOAuthCredentials) =>
          Effect.runPromise(
            adapter
              .refresh(credentials)
              .pipe(Effect.map((result) => result.credentials)),
          ),
      },
    }
    return yield* admitExecutableProvider(provider).pipe(
      Effect.mapError(definitionInvalid),
    )
  })
}

function providerDefinitionsFromCredentialRegistry(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly registryProviderId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const registry = sourceProviderCapabilities(
      input.source,
      "credential_provider_registry",
    ).find((capability) => capability.providerId === input.registryProviderId)
    const descriptors = Array.isArray(registry?.providers)
      ? registry.providers
      : []
    const providers = yield* Effect.forEach(
      descriptors,
      (descriptor) =>
        Effect.gen(function* () {
          const provider = yield* providerMetadataFromCapability(descriptor)
          if (!provider) return null
          return yield* providerWithArtifactOAuth({
            source: input.source,
            personId: input.personId,
            provider,
            oauthTarget: {
              kind: "credentialProviderRegistry",
              providerId: input.registryProviderId,
            },
            oauthServiceInput: {
              providerId: provider.id,
            },
          })
        }),
      { concurrency: 4 },
    )
    return providers.filter((provider) => provider !== null)
  })
}

function graphModelCost(
  model: ModelIdentity,
): PluginProviderModelDefinition["cost"] {
  const metadata = payloadRecord(model.metadata)
  const cost = payloadRecord(metadata.cost)
  return {
    input: Predicate.isNumber(cost.input) ? cost.input : 0,
    output: Predicate.isNumber(cost.output) ? cost.output : 0,
    cacheRead: Predicate.isNumber(cost.cacheRead) ? cost.cacheRead : 0,
    cacheWrite: Predicate.isNumber(cost.cacheWrite) ? cost.cacheWrite : 0,
  }
}

function graphModelInput(
  model: ModelIdentity,
): PluginProviderModelDefinition["input"] {
  const inputModalities = model.capabilities?.inputModalities ?? []
  const input: PluginProviderModelDefinition["input"] = []
  if (inputModalities.includes("text")) input.push("text")
  if (inputModalities.includes("image")) input.push("image")
  return input.length > 0 ? input : ["text"]
}

function providerModelFromGraph(input: {
  readonly model: ModelIdentity
  readonly routes: ReadonlyArray<NormalizedModelRoute>
}): PluginProviderModelDefinition {
  const route = input.routes[0]
  const metadata = payloadRecord(input.model.metadata)
  const transport: Pick<PluginProviderModelDefinition, "baseUrl" | "api"> = {}
  if (Predicate.isString(metadata.baseUrl)) transport.baseUrl = metadata.baseUrl
  if (Predicate.isString(metadata.api)) transport.api = metadata.api
  return {
    id: input.model.modelId,
    name: input.model.displayName,
    ...transport,
    reasoning:
      (input.model.capabilities?.reasoningFormats?.length ?? 0) > 0 ||
      input.routes.some(
        (candidate) =>
          (candidate.capabilities?.reasoningFormats?.length ?? 0) > 0,
      ),
    variants:
      input.model.variants?.map((variant) => variant.variantId) ??
      route?.variants?.map((variant) => variant.variantId),
    input: graphModelInput(input.model),
    cost: graphModelCost(input.model),
    contextWindow: input.model.capabilities?.contextWindowTokens ?? 0,
    maxTokens: input.model.capabilities?.maxOutputTokens ?? 0,
    speedTiers:
      input.model.speedTiers?.map((speed) => speed.speedId) ??
      route?.speedTiers?.map((speed) => speed.speedId),
    compat: {
      capabilities: input.model.capabilities,
      routeRefs: input.routes.map((candidate) => candidate.modelRouteRef),
    },
  }
}

function graphProviderModels(input: {
  readonly accessProviderId: string
  readonly routes: ReadonlyArray<NormalizedModelRoute>
  readonly graph: NormalizedModelGraph
}): PluginProviderModelDefinition[] {
  const modelsById = new Map(
    input.graph.models.map((model) => [model.modelId, model]),
  )
  const routesByModelId = new Map<string, NormalizedModelRoute[]>()
  for (const route of input.routes) {
    if (route.accessProviderId !== input.accessProviderId) continue
    const modelId = route.modelRef?.modelId ?? route.nativeModelId
    if (!modelId) continue
    const routes = routesByModelId.get(modelId) ?? []
    routes.push(route)
    routesByModelId.set(modelId, routes)
  }
  return [...routesByModelId.entries()].flatMap(([modelId, routes]) => {
    const model = modelsById.get(modelId)
    return model ? [providerModelFromGraph({ model, routes })] : []
  })
}

function graphAuthProviderId(method: ModelAuthMethod): string | null {
  const providerId = payloadRecord(method.metadata).providerId
  return Predicate.isString(providerId) && providerId.trim()
    ? providerId.trim()
    : null
}

function routeCredentialProviderId(route: NormalizedModelRoute): string | null {
  for (const protocol of route.protocols) {
    const credentialProviderId = payloadRecord(
      protocol.metadata,
    ).credentialProviderId
    if (Predicate.isString(credentialProviderId) && credentialProviderId.trim())
      return credentialProviderId.trim()
  }
  return null
}

function graphPluginAuthMethod(
  method: ModelAuthMethod,
): PluginAuthMethod | null {
  if (method.kind !== "api_key" && method.kind !== "oauth") return null
  const authMethod: PluginAuthMethod = { type: method.kind }
  if (method.displayName) authMethod.label = method.displayName
  return authMethod
}

function providerDefinitionsFromGraphAccessProvider(
  provider: ModelAccessProviderIdentity,
  graph: NormalizedModelGraph,
): PluginModelAccessProviderDefinition[] {
  const methodsByProviderId = new Map<string, PluginAuthMethod[]>()
  const accountProviders = new Map<string, string>()
  for (const method of provider.authMethods ?? []) {
    const providerId = graphAuthProviderId(method)
    if (!providerId) continue
    const pluginMethod = graphPluginAuthMethod(method)
    if (!pluginMethod) continue
    const accountProviderId = method.metadata?.accountProviderId
    if (Schema.is(Schema.String)(accountProviderId))
      accountProviders.set(providerId, accountProviderId)
    methodsByProviderId.set(providerId, [
      ...(methodsByProviderId.get(providerId) ?? []),
      pluginMethod,
    ])
  }
  const routesByCredentialProviderId = new Map<string, NormalizedModelRoute[]>()
  for (const route of graph.routes) {
    if (route.accessProviderId !== provider.accessProviderId) continue
    const credentialProviderId = routeCredentialProviderId(route)
    if (credentialProviderId === null) continue
    const routes = routesByCredentialProviderId.get(credentialProviderId) ?? []
    routes.push(route)
    routesByCredentialProviderId.set(credentialProviderId, routes)
  }
  return [...methodsByProviderId.entries()].map(([providerId, methods]) => {
    const routes = routesByCredentialProviderId.get(providerId) ?? []
    const auth: Pick<PluginModelAccessProviderDefinition, "methods"> = {}
    if (methods.length > 0) auth.methods = methods
    return {
      id: providerId,
      accountProviderId: accountProviders.get(providerId),
      ...auth,
      models: graphProviderModels({
        accessProviderId: provider.accessProviderId,
        routes,
        graph,
      }),
      routes,
    }
  })
}

const graphProviderDefinitionsByGraph = new WeakMap<
  NormalizedModelGraph,
  ReadonlyArray<{
    readonly accessProvider: ModelAccessProviderIdentity
    readonly definitions: ReadonlyArray<PluginModelAccessProviderDefinition>
  }>
>()

function graphProviderDefinitions(graph: NormalizedModelGraph) {
  const known = graphProviderDefinitionsByGraph.get(graph)
  if (known !== undefined) return known
  const definitions = graph.accessProviders.map((accessProvider) => ({
    accessProvider,
    definitions: providerDefinitionsFromGraphAccessProvider(
      accessProvider,
      graph,
    ),
  }))
  graphProviderDefinitionsByGraph.set(graph, definitions)
  return definitions
}

function upsertProviderDefinition(input: {
  readonly providersById: Map<string, CatalogProvider>
  readonly provider: PluginModelAccessProviderDefinition
  readonly source?: GatewayPluginArtifactRuntimeSource
}) {
  const providerRecord = payloadRecord(input.provider)
  const normalizedProviderId =
    Predicate.isString(input.provider.id) && input.provider.id.trim()
      ? input.provider.id.trim()
      : Predicate.isString(providerRecord.providerId)
        ? providerRecord.providerId.trim()
        : ""
  if (!normalizedProviderId) return
  const current = input.providersById.get(normalizedProviderId)
  if (
    current?.sourcePlugin !== undefined &&
    input.source !== undefined &&
    current.sourcePlugin.id !== input.source.pluginId
  )
    return
  input.providersById.set(normalizedProviderId, {
    ...current,
    ...input.provider,
    id: normalizedProviderId,
    ...(input.source
      ? {
          sourcePlugin: {
            id: input.source.pluginId,
            name: Predicate.isString(input.source.bundleManifest?.displayName)
              ? input.source.bundleManifest.displayName
              : input.source.pluginId,
          },
        }
      : {}),
    methods:
      current?.methods && current.methods.length > 0
        ? current.methods
        : input.provider.methods,
  })
}

export function listActiveDistributionProviderAuthDefinitions(input?: {
  readonly personId?: string
  readonly pluginRuntimeSources?: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
}) {
  return Effect.gen(function* () {
    if (input?.personId) {
      return yield* listActiveDistributionProviderAuthDefinitionsForUser({
        personId: input.personId,
        pluginRuntimeSources: input.pluginRuntimeSources,
      })
    }
    const sources =
      input?.pluginRuntimeSources ??
      (yield* listActiveGatewayPluginRuntimeSources())
    return yield* providerAuthDefinitionsFromSources({ sources })
  })
}

export function listActiveDistributionProviderAuthDefinitionsForUser(input: {
  readonly personId: string
  readonly pluginRuntimeSources?: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
}) {
  return Effect.gen(function* () {
    const sources =
      input.pluginRuntimeSources ??
      (yield* listActiveGatewayPluginRuntimeSourcesForUser(input.personId))
    return yield* providerAuthDefinitionsFromSources({
      personId: input.personId,
      sources,
    })
  })
}

function providerAuthDefinitionsFromSources(input: {
  readonly personId?: string
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
}) {
  return Effect.gen(function* () {
    const providersById = new Map<string, CatalogProvider>()
    const sources = inCredentialOwnershipOrder(input.sources, (source) => ({
      pluginId: source.pluginId,
      providers: source.providers,
    }))
    const registryBrokeredOAuthProviderIds = new Set<string>()
    if (input?.personId) {
      const distribution = yield* ProductDistributionService
      for (const source of sources) {
        for (const registry of sourceProviderCapabilities(
          source,
          "credential_provider_registry",
        )) {
          const registryProviderId = Predicate.isString(registry.providerId)
            ? registry.providerId.trim()
            : ""
          if (!registryProviderId) continue
          const enrollment = distribution.credentialOperationAdapters.find(
            (candidate) =>
              candidate.pluginId === source.pluginId &&
              candidate.artifactFingerprint === source.artifactFingerprint &&
              candidate.targetKind === "credentialProviderRegistry" &&
              candidate.targetProviderId === registryProviderId &&
              candidate.operations.includes("oauth.login") &&
              candidate.operations.includes("oauth.refresh"),
          )
          if (!enrollment) continue
          for (const descriptor of Array.isArray(registry.providers)
            ? registry.providers
            : []) {
            const record = payloadRecord(descriptor)
            const providerId =
              Predicate.isString(record.id) && record.id.trim()
                ? record.id.trim()
                : Predicate.isString(record.providerId)
                  ? record.providerId.trim()
                  : ""
            if (
              providerId &&
              record.oauth &&
              enrollment.subjectProviderIds.includes(providerId)
            ) {
              registryBrokeredOAuthProviderIds.add(providerId)
            }
          }
        }
      }
    }
    for (const source of sources) {
      for (const providerId of sourceProviderCapabilityIds(
        source,
        "model_access_provider",
        "providerId",
      )) {
        const artifactProvider = yield* providerMetadataFromCapability(
          artifactProviderDefinition({
            source,
            providerId,
          }),
        )
        if (!artifactProvider) continue
        let providerCandidate = artifactProvider
        if (
          input?.personId &&
          artifactProvider.oauth &&
          registryBrokeredOAuthProviderIds.has(artifactProvider.id)
        ) {
          const {
            oauth: _registryBrokeredOAuth,
            ...providerWithoutDirectOAuth
          } = artifactProvider
          providerCandidate = providerWithoutDirectOAuth
        }
        const provider = yield* providerWithArtifactOAuth({
          source,
          personId: input?.personId,
          provider: providerCandidate,
        })
        if (provider) {
          upsertProviderDefinition({
            providersById,
            provider,
            source,
          })
        }
      }
      if (input?.personId) {
        for (const registryProviderId of sourceProviderCapabilityIds(
          source,
          "credential_provider_registry",
          "providerId",
        )) {
          const providers = yield* providerDefinitionsFromCredentialRegistry({
            source,
            registryProviderId,
            personId: input.personId,
          })
          for (const provider of providers) {
            upsertProviderDefinition({
              providersById,
              provider,
              source,
            })
          }
        }
      }
    }
    const modelGraphRepository = yield* Effect.serviceOption(
      OuterModelGraphRepository,
    )
    if (Option.isSome(modelGraphRepository)) {
      const graph = yield* modelGraphRepository.value.getActiveGraph().pipe(
        Effect.matchEffect({
          onFailure: () =>
            Effect.succeed({
              models: [],
              accessProviders: [],
              routes: [],
            } satisfies NormalizedModelGraph),
          onSuccess: (activeGraph) => Effect.succeed(activeGraph),
        }),
      )
      for (const {
        accessProvider: provider,
        definitions,
      } of graphProviderDefinitions(graph)) {
        for (const graphProvider of definitions) {
          upsertProviderDefinition({
            providersById,
            provider: graphProvider,
            source: providersById.get(graphProvider.id)?.sourcePlugin
              ? undefined
              : sources.find(
                  (source) =>
                    source.pluginId ===
                    provider.metadata?.[MODEL_GRAPH_SOURCE_PLUGIN_ID],
                ),
          })
        }
      }
    }
    return [...providersById.values()].sort((left, right) =>
      (left.name ?? left.id).localeCompare(right.name ?? right.id),
    )
  })
}

export function resolveActiveDistributionProviderAuthDefinition(
  providerId: string,
  input?: {
    readonly personId?: string
    readonly pluginRuntimeSources?: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  },
) {
  return Effect.gen(function* () {
    const normalizedProviderId = providerId.trim()
    if (!normalizedProviderId) return null
    const providers =
      yield* listActiveDistributionProviderAuthDefinitions(input)
    return (
      providers.find((provider) => provider.id === normalizedProviderId) ?? null
    )
  })
}

export function providerAuthMethods(
  provider: PluginModelAccessProviderDefinition,
) {
  return (provider.methods ?? []).map((method) => {
    const instructions = method.instructions?.trim()
    return {
      type: method.type,
      label:
        method.label?.trim() ||
        (method.type === "oauth"
          ? "OAuth"
          : method.type === "token"
            ? "Token"
            : method.type === "device_code"
              ? "Device code sign-in"
              : "API Key"),
      ...(instructions ? { instructions } : {}),
    }
  })
}
