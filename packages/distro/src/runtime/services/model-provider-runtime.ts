import {
  GatewayJsonObjectSchema,
  type GatewayJsonObject,
  type GatewayJsonValue,
} from "@outer/gate/contracts/common"
import {
  type GatewayRuntimePlan,
  GatewayRuntimePlanContext,
  UsersAuthService,
  type UsersAuthServiceApi,
} from "@outer/gate"
import {
  decodeModelRequest,
  ModelProtocolErrorSchema,
  type ModelRequest,
  type ModelResponse,
  type ModelTurnEvent,
} from "@outer/gate/contracts/model"
import {
  AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
  decodeModelEgressAttemptBinding,
  MODEL_PROTOCOL_ID,
  type ModelEgressAttemptBinding,
  type ModelProtocolError,
  modelProtocolError,
  RuntimeModelProviderService,
  type RuntimeModelProviderServiceApi,
} from "@outer/services/model"
import {
  ModelRegistry,
  type ModelRegistryApi,
  type ModelRouteRef,
  type NormalizedModelRoute,
} from "@outer/services/model-graph"
import {
  ResourceMeterService,
  type ResourceMeterServiceApi,
} from "@outer/services/resource-accounting"
import {
  RuntimeSecretStoreService,
  type RuntimeSecretStoreServiceApi,
} from "@outer/services/secret-store"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer, Option, Predicate, Schema, Stream } from "effect"
import {
  ActiveGatewayPluginRuntimeSourcesRevisionService,
  type ActiveGatewayPluginRuntimeSourcesRevisionServiceApi,
} from "#outer/plugins/source-revision"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import type { GatewayProviderAuthRecord } from "../../gateway/http/types.js"
import {
  PluginContributionIndex,
  type PluginContributionIndexApi,
} from "#outer/plugins/contribution-index"
import {
  metadataString,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import {
  ProviderCredentialCatalog,
  type ProviderCredentialCatalogApi,
} from "#outer/credentials/provider-credential-catalog"
import {
  AuthorizedModelEgressService,
  type AuthorizedModelEgressServiceApi,
  type AuthorizedModelEgressOpenInput,
} from "../../model-egress/service.js"
import {
  type AuthorizedModelEgressBudgetState,
  createAuthorizedModelEgressBudgetState,
} from "../../model-egress/session.js"
import {
  OuterSpacesRepository,
  type OuterSpacesRepositoryApi,
} from "../../spaces/repository.js"
import {
  OuterUsersRepository,
  type OuterUsersRepositoryApi,
} from "../../users/repository.js"
import {
  grantIsLive,
  onGrantLivenessChange,
} from "#outer/execution-core/record"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  PluginArtifactHost,
  type PluginArtifactHostApi,
} from "./plugin-runtime/artifact-host.js"
import { artifactModelProviderRuntime } from "./plugin-runtime/artifact-service-proxies.js"
import {
  PluginRuntimeLogger,
  type PluginRuntimeLoggerApi,
} from "./plugin-runtime/plugin-runtime-logger.js"
import * as Crypto from "@outer/utils/crypto"

type RuntimeModelProviderCandidate = {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly providerId: string
  readonly credentialProviderIds: ReadonlyArray<string>
}

type RuntimeModelProviderResolution = {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly modelProviderId: string
  readonly serviceInput: ModelRequest
}

type ModelProviderRuntimeCacheEntry = {
  readonly personId: string
  readonly connectionPersonId: string
  readonly providerIds: ReadonlySet<string>
  readonly runtime: RuntimeModelProviderServiceApi
}

type ModelProviderRuntimeCache = {
  readonly entries: Map<string, ModelProviderRuntimeCacheEntry>
}

const modelProviderRuntimeCaches = new Set<ModelProviderRuntimeCache>()

type CapturedPluginRuntimeServices = {
  readonly productDistribution: typeof ProductDistributionService.Service
  readonly productPluginLifecycle: typeof LoadedPlugins.Service
  readonly crypto: typeof Crypto.Crypto.Service
  readonly runtimeSourceRevision: ActiveGatewayPluginRuntimeSourcesRevisionServiceApi
  readonly plan: GatewayRuntimePlan
  readonly users: OuterUsersRepositoryApi
  readonly pluginArtifactHost: PluginArtifactHostApi
  readonly runtimeLogger: PluginRuntimeLoggerApi
  readonly auth: Option.Option<UsersAuthServiceApi>
  readonly modelRegistry: Option.Option<ModelRegistryApi>
  readonly contributionIndex: Option.Option<PluginContributionIndexApi>
  readonly spaces: Option.Option<OuterSpacesRepositoryApi>
  readonly secretStore: Option.Option<RuntimeSecretStoreServiceApi>
  readonly resourceMeter: Option.Option<ResourceMeterServiceApi>
  readonly database: Option.Option<SqliteGatewayDatabaseService>
  readonly authorizedModelEgress: AuthorizedModelEgressServiceApi
  readonly credentialCatalog: Option.Option<ProviderCredentialCatalogApi>
  readonly modelEgressBudgets: Map<
    string,
    {
      readonly state: AuthorizedModelEgressBudgetState
      readonly expiresAtMs: number
    }
  >
}

function metadataRecord(value: unknown): GatewayJsonObject {
  return Schema.decodeUnknownOption(GatewayJsonObjectSchema)(value).pipe(
    Option.getOrElse(() => ({})),
  )
}

function metadataStringFrom(
  metadata: GatewayJsonObject,
  keys: ReadonlyArray<string>,
) {
  for (const key of keys) {
    const value = metadataString(metadata[key])
    if (value) return value
  }
  return null
}

function normalizedCacheValue(value: string | null | undefined) {
  return value?.trim().toLowerCase() ?? ""
}

function stableCachePart(value: GatewayJsonValue | undefined) {
  if (value === null || value === undefined) return ""
  if (Predicate.isString(value)) return value
  if (Predicate.isNumber(value) || Predicate.isBoolean(value)) {
    return String(value)
  }
  try {
    return JSON.stringify(value)
  } catch {
    return messageFromUnknown(value)
  }
}

function credentialProviderIds(value: unknown): ReadonlyArray<string> {
  return Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))(value).pipe(
    Option.match({
      onNone: () => [],
      onSome: (entries) =>
        entries.flatMap((entry) => {
          const id = metadataString(entry)
          return id ? [id] : []
        }),
    }),
  )
}

function modelProviderCandidates(
  sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>,
): ReadonlyArray<RuntimeModelProviderCandidate> {
  return sources.flatMap((source) =>
    sourceProviderCapabilities(source, "model_provider").flatMap((provider) => {
      const providerId =
        metadataString(provider.providerId) ?? metadataString(provider.id)
      return providerId
        ? [
            {
              source,
              providerId,
              credentialProviderIds: credentialProviderIds(
                provider.credentialProviderIds,
              ),
            },
          ]
        : []
    }),
  )
}

function modelProtocolForRoute(route: NormalizedModelRoute) {
  return route.protocols.find(
    (protocol) => protocol.protocolId === MODEL_PROTOCOL_ID,
  )
}

function routeMetadata(route: NormalizedModelRoute) {
  return {
    ...metadataRecord(route.metadata),
    ...metadataRecord(modelProtocolForRoute(route)?.metadata),
  }
}

function modelRouteRefFromRequest(request: ModelRequest): ModelRouteRef | null {
  const metadata = metadataRecord(request.metadata)
  const accessProviderId = metadataStringFrom(metadata, ["accessProviderRef"])
  const routeId = metadataStringFrom(metadata, ["modelRouteRef"])
  return accessProviderId && routeId
    ? { kind: "model_route", accessProviderId, routeId }
    : null
}

function routeExecutableModelId(route: NormalizedModelRoute) {
  return route.modelRef?.modelId ?? route.nativeModelId ?? route.routeId
}

function routeModelIds(route: NormalizedModelRoute) {
  return [
    route.modelRef?.modelId,
    route.nativeModelId,
    route.routeId,
    route.routeId.includes(":") ? route.routeId.split(":").at(-1) : undefined,
  ].flatMap((value) => (value && value.trim() ? [value.trim()] : []))
}

function routeMatchesRequestModel(input: {
  readonly request: ModelRequest
  readonly route: NormalizedModelRoute
}) {
  const modelId = input.request.model.modelId.trim()
  return routeModelIds(input.route).includes(modelId)
}

function requestForRoute(input: {
  readonly request: ModelRequest
  readonly route: NormalizedModelRoute
  readonly modelProviderId: string
  readonly credentialProviderId?: string | null
}) {
  const metadata = metadataRecord(input.request.metadata)
  return decodeModelRequest({
    ...input.request,
    model: {
      ...input.request.model,
      modelId: routeExecutableModelId(input.route),
      ...(input.credentialProviderId
        ? { providerId: input.credentialProviderId }
        : input.request.model.providerId
          ? { providerId: input.request.model.providerId }
          : {}),
    },
    metadata: {
      ...metadata,
      accessProviderRef: input.route.accessProviderId,
      modelRouteRef: input.route.routeId,
      modelProviderId: input.modelProviderId,
      ...(input.credentialProviderId
        ? { credentialProviderId: input.credentialProviderId }
        : {}),
      selectedModelRouteRef: input.route.modelRouteRef,
      originalModel: input.request.model,
    },
  })
}

function requestForCredentialProvider(input: {
  readonly request: ModelRequest
  readonly modelProviderId: string
  readonly credentialProviderId: string
}) {
  const metadata = metadataRecord(input.request.metadata)
  return decodeModelRequest({
    ...input.request,
    model: {
      ...input.request.model,
      providerId: input.credentialProviderId,
    },
    metadata: {
      ...metadata,
      modelProviderId: input.modelProviderId,
      credentialProviderId: input.credentialProviderId,
      credentialProviderResolution: "unique-user-credential",
      originalModel: input.request.model,
    },
  })
}

function modelProviderNotFound(input: {
  readonly request: ModelRequest
  readonly message: string
}) {
  return modelProtocolError({
    kind: "unsupported-capability",
    message: input.message,
    retryable: false,
    providerId: input.request.model.providerId,
    modelId: input.request.model.modelId,
  })
}

function selectCandidate(input: {
  readonly request: ModelRequest
  readonly candidates: ReadonlyArray<RuntimeModelProviderCandidate>
  readonly modelProviderId?: string | null
  readonly credentialProviderId?: string | null
}) {
  const exactModelProvider = input.modelProviderId
    ? input.candidates.filter(
        (candidate) => candidate.providerId === input.modelProviderId,
      )
    : []
  if (exactModelProvider.length === 1) return exactModelProvider[0]!

  const requestedProviderId = input.request.model.providerId
  const exactRequestProvider = requestedProviderId
    ? input.candidates.filter(
        (candidate) => candidate.providerId === requestedProviderId,
      )
    : []
  if (exactRequestProvider.length === 1) return exactRequestProvider[0]!

  const credentialProviderId =
    input.credentialProviderId ?? input.request.model.providerId
  const credentialMatches = credentialProviderId
    ? input.candidates.filter((candidate) =>
        candidate.credentialProviderIds.includes(credentialProviderId),
      )
    : []
  if (credentialMatches.length === 1) return credentialMatches[0]!

  return null
}

function resolveFromRoute(input: {
  readonly request: ModelRequest
  readonly route: NormalizedModelRoute
  readonly candidates: ReadonlyArray<RuntimeModelProviderCandidate>
}): Effect.Effect<RuntimeModelProviderResolution, ModelProtocolError> {
  const metadata = routeMetadata(input.route)
  const modelProviderId =
    metadataStringFrom(metadata, ["modelProviderId", "modelProviderID"]) ??
    input.route.accessProviderId
  const credentialProviderId = metadataStringFrom(metadata, [
    "credentialProviderId",
    "credentialProviderID",
  ])
  const candidate = selectCandidate({
    request: input.request,
    candidates: input.candidates,
    modelProviderId,
    credentialProviderId,
  })
  if (!candidate) {
    return Effect.fail(
      modelProviderNotFound({
        request: input.request,
        message: `No installed outer.model provider can execute route ${input.route.accessProviderId}/${input.route.routeId}.`,
      }),
    )
  }
  return Effect.succeed({
    source: candidate.source,
    modelProviderId: candidate.providerId,
    serviceInput: requestForRoute({
      request: input.request,
      route: input.route,
      modelProviderId: candidate.providerId,
      credentialProviderId,
    }),
  })
}

function routeResolutionFromModelId(input: {
  readonly request: ModelRequest
  readonly routes: ReadonlyArray<NormalizedModelRoute>
  readonly candidates: ReadonlyArray<RuntimeModelProviderCandidate>
}): RuntimeModelProviderResolution | null | "ambiguous" {
  const matches = input.routes.flatMap((route) => {
    if (!routeMatchesRequestModel({ request: input.request, route })) return []
    const metadata = routeMetadata(route)
    const modelProviderId =
      metadataStringFrom(metadata, ["modelProviderId", "modelProviderID"]) ??
      route.accessProviderId
    const credentialProviderId = metadataStringFrom(metadata, [
      "credentialProviderId",
      "credentialProviderID",
    ])
    const candidate = selectCandidate({
      request: input.request,
      candidates: input.candidates,
      modelProviderId,
      credentialProviderId,
    })
    return candidate
      ? [
          {
            source: candidate.source,
            modelProviderId: candidate.providerId,
            serviceInput: requestForRoute({
              request: input.request,
              route,
              modelProviderId: candidate.providerId,
              credentialProviderId,
            }),
          },
        ]
      : []
  })
  if (matches.length === 0) return null
  return matches.length === 1 ? matches[0]! : "ambiguous"
}

function candidateCredentialProviderIds(
  candidates: ReadonlyArray<RuntimeModelProviderCandidate>,
) {
  return new Set(
    candidates.flatMap((candidate) => candidate.credentialProviderIds),
  )
}

function listProviderAuthProfilesForModel(input: {
  readonly personId: string
  readonly providerIds: ReadonlySet<string>
  readonly services: CapturedPluginRuntimeServices
}): Effect.Effect<ReadonlyArray<GatewayProviderAuthRecord>> {
  return input.services.users.listProviderAuth(input.personId).pipe(
    Effect.map((records) =>
      records.filter((record) => input.providerIds.has(record.providerId)),
    ),
    Effect.catch(() => Effect.succeed([])),
  )
}

function credentialResolutionFromUserAuth(input: {
  readonly request: ModelRequest
  readonly candidates: ReadonlyArray<RuntimeModelProviderCandidate>
  readonly personId: string
  readonly services: CapturedPluginRuntimeServices
}): Effect.Effect<RuntimeModelProviderResolution | null | "ambiguous"> {
  const providerIds = candidateCredentialProviderIds(input.candidates)
  if (providerIds.size === 0) return Effect.succeed(null)

  return Effect.gen(function* () {
    const records = yield* listProviderAuthProfilesForModel({
      personId: input.personId,
      providerIds,
      services: input.services,
    })
    const connectedProviderIds = new Set(
      records.flatMap((record) =>
        record.connected && providerIds.has(record.providerId)
          ? [record.providerId]
          : [],
      ),
    )
    const matches = Array.from(connectedProviderIds).flatMap(
      (credentialProviderId) => {
        const candidate = selectCandidate({
          request: input.request,
          candidates: input.candidates,
          credentialProviderId,
        })
        return candidate
          ? [
              {
                source: candidate.source,
                modelProviderId: candidate.providerId,
                serviceInput: requestForCredentialProvider({
                  request: input.request,
                  modelProviderId: candidate.providerId,
                  credentialProviderId,
                }),
              },
            ]
          : []
      },
    )
    if (matches.length === 0) return null
    return matches.length === 1 ? matches[0]! : "ambiguous"
  })
}

function resolveDirect(input: {
  readonly request: ModelRequest
  readonly candidates: ReadonlyArray<RuntimeModelProviderCandidate>
}): Effect.Effect<RuntimeModelProviderResolution, ModelProtocolError> {
  const credentialProviderId = input.request.model.providerId
  const candidate = selectCandidate({
    request: input.request,
    candidates: input.candidates,
    credentialProviderId,
  })
  if (!candidate) {
    const routeRef = modelRouteRefFromRequest(input.request)
    return Effect.fail(
      modelProviderNotFound({
        request: input.request,
        message:
          input.candidates.length === 0
            ? "No installed outer.model provider plugin is active."
            : `No installed outer.model provider matches ${input.request.model.providerId ?? "unresolved"}/${input.request.model.modelId}${routeRef ? ` for frozen route ${routeRef.accessProviderId}/${routeRef.routeId}` : " without a frozen route"}.`,
      }),
    )
  }
  return Effect.succeed({
    source: candidate.source,
    modelProviderId: candidate.providerId,
    serviceInput: input.request,
  })
}

function resolveModelProvider(input: {
  readonly request: ModelRequest
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly personId: string
  readonly services: CapturedPluginRuntimeServices
}) {
  return Effect.gen(function* () {
    const candidates = modelProviderCandidates(input.sources)
    const routeRef = modelRouteRefFromRequest(input.request)
    if (routeRef && Option.isSome(input.services.modelRegistry)) {
      const route = yield* input.services.modelRegistry.value
        .findRoute(routeRef)
        .pipe(
          Effect.mapError((error) =>
            modelProtocolError({
              kind: "provider-response",
              message: error.message,
              retryable: false,
              providerId: input.request.model.providerId,
              modelId: input.request.model.modelId,
            }),
          ),
        )
      if (route) {
        return yield* resolveFromRoute({
          request: input.request,
          route,
          candidates,
        })
      }
    }
    if (!routeRef && !input.request.model.providerId) {
      if (Option.isSome(input.services.modelRegistry)) {
        const routes = yield* input.services.modelRegistry.value.routes.pipe(
          Effect.mapError((error) =>
            modelProtocolError({
              kind: "provider-response",
              message: error.message,
              retryable: false,
              providerId: input.request.model.providerId,
              modelId: input.request.model.modelId,
            }),
          ),
        )
        const resolution = routeResolutionFromModelId({
          request: input.request,
          routes,
          candidates,
        })
        if (resolution === "ambiguous") {
          return yield* Effect.fail(
            modelProviderNotFound({
              request: input.request,
              message: `Multiple installed outer.model routes match ${input.request.model.modelId}; supply accessProviderRef and modelRouteRef.`,
            }),
          )
        }
        if (resolution) return resolution
      }
      const spaceId = requestSpaceId(input.request)
      const connectionPersonId =
        spaceId === undefined || Option.isNone(input.services.credentialCatalog)
          ? input.personId
          : yield* input.services.credentialCatalog.value
              .connectionPerson({ spaceId, actingPersonId: input.personId })
              .pipe(
                Effect.mapError((error) =>
                  modelProtocolError({
                    kind: "transport",
                    message: error.message,
                    retryable: true,
                    providerId: input.request.model.providerId,
                    modelId: input.request.model.modelId,
                  }),
                ),
              )
      const credentialResolution = yield* credentialResolutionFromUserAuth({
        request: input.request,
        candidates,
        personId: connectionPersonId,
        services: input.services,
      })
      if (credentialResolution === "ambiguous") {
        return yield* Effect.fail(
          modelProviderNotFound({
            request: input.request,
            message: `Multiple connected provider credentials can execute ${input.request.model.modelId}; supply a concrete providerId or model route.`,
          }),
        )
      }
      if (credentialResolution) return credentialResolution
    }
    return yield* resolveDirect({
      request: input.request,
      candidates,
    })
  })
}

function requestPersonId(input: {
  readonly request: ModelRequest
  readonly auth: Option.Option<UsersAuthServiceApi>
}): Effect.Effect<string, ModelProtocolError> {
  const metadata = metadataRecord(input.request.metadata)
  const personId = metadataString(metadata.personId)
  if (personId) return Effect.succeed(personId)
  if (Option.isSome(input.auth)) {
    return input.auth.value.currentPersonId().pipe(
      Effect.mapError((error) =>
        modelProtocolError({
          kind: "transport",
          message: messageFromUnknown(error),
          retryable: false,
          providerId: input.request.model.providerId,
          modelId: input.request.model.modelId,
        }),
      ),
    )
  }
  return Effect.fail(
    modelProtocolError({
      kind: "invalid-request",
      message:
        "ModelRequest metadata.personId is required when no runtime user context is available.",
      retryable: false,
      providerId: input.request.model.providerId,
      modelId: input.request.model.modelId,
    }),
  )
}

function requestSpaceId(request: ModelRequest) {
  return metadataString(metadataRecord(request.metadata).spaceId) ?? undefined
}

function createModelProviderRuntimeCache(): ModelProviderRuntimeCache {
  const cache: ModelProviderRuntimeCache = { entries: new Map() }
  modelProviderRuntimeCaches.add(cache)
  return cache
}

function modelProviderRuntimeCacheKey(input: {
  readonly personId: string
  readonly connectionPersonId: string
  readonly spaceId?: string
  readonly resolution: RuntimeModelProviderResolution
}) {
  const metadata = metadataRecord(input.resolution.serviceInput.metadata)
  return JSON.stringify({
    personId: normalizedCacheValue(input.personId),
    connectionPersonId: normalizedCacheValue(input.connectionPersonId),
    spaceId: normalizedCacheValue(input.spaceId),
    pluginId: input.resolution.source.pluginId,
    pluginKey: input.resolution.source.pluginKey ?? "",
    artifactRoot: input.resolution.source.artifactRoot,
    entrypoint: input.resolution.source.entrypoint,
    artifactFingerprint: stableCachePart(
      input.resolution.source.artifactFingerprint,
    ),
    modelProviderId: input.resolution.modelProviderId,
    accessProviderRef:
      metadataStringFrom(metadata, ["accessProviderRef"]) ?? "",
    modelRouteRef: metadataStringFrom(metadata, ["modelRouteRef"]) ?? "",
    selectedModelRouteRef:
      stableCachePart(metadata.selectedModelRouteRef) || "",
    credentialProviderId:
      metadataStringFrom(metadata, [
        "credentialProviderId",
        "credentialProviderID",
      ]) ??
      input.resolution.serviceInput.model.providerId ??
      "",
  })
}

function modelProviderRuntimeProviderIds(
  resolution: RuntimeModelProviderResolution,
) {
  const metadata = metadataRecord(resolution.serviceInput.metadata)
  return new Set(
    [
      resolution.modelProviderId,
      resolution.serviceInput.model.providerId,
      metadataStringFrom(metadata, ["accessProviderRef"]),
      metadataStringFrom(metadata, ["modelProviderId", "modelProviderID"]),
      metadataStringFrom(metadata, [
        "credentialProviderId",
        "credentialProviderID",
      ]),
    ].flatMap((providerId) => {
      const normalized = normalizedCacheValue(providerId)
      return normalized ? [normalized] : []
    }),
  )
}

export function invalidateModelProviderRuntimeCache(input?: {
  readonly personId?: string
  readonly providerId?: string
}) {
  return Effect.sync(() => {
    const personId = normalizedCacheValue(input?.personId)
    const providerId = normalizedCacheValue(input?.providerId)
    let entries = 0
    for (const cache of modelProviderRuntimeCaches) {
      for (const [key, entry] of cache.entries) {
        if (
          personId &&
          entry.personId !== personId &&
          entry.connectionPersonId !== personId
        )
          continue
        if (providerId && !entry.providerIds.has(providerId)) continue
        cache.entries.delete(key)
        entries += 1
      }
    }
    return { entries }
  })
}

function closeModelProviderRuntimeCache(cache: ModelProviderRuntimeCache) {
  return Effect.sync(() => {
    modelProviderRuntimeCaches.delete(cache)
    cache.entries.clear()
  })
}

function activeSourcesForUser(input: {
  readonly personId: string
  readonly spaceId: string | undefined
  readonly services: CapturedPluginRuntimeServices
}) {
  let effect = (
    input.spaceId === undefined
      ? listActiveGatewayPluginRuntimeSourcesForUser(input.personId)
      : pluginScopeForSpace({
          personId: input.personId,
          spaceId: input.spaceId,
        }).pipe(
          Effect.flatMap((scope) =>
            listActiveGatewayPluginRuntimeSourcesForUser(input.personId, {
              scope,
            }),
          ),
        )
  ).pipe(
    Effect.provideService(
      ProductDistributionService,
      input.services.productDistribution,
    ),
    Effect.provideService(LoadedPlugins, input.services.productPluginLifecycle),
    Effect.provideService(
      ActiveGatewayPluginRuntimeSourcesRevisionService,
      input.services.runtimeSourceRevision,
    ),
    Effect.provideService(Crypto.Crypto, input.services.crypto),
    Effect.provideService(
      GatewayRuntimePlanContext,
      GatewayRuntimePlanContext.of(input.services.plan),
    ),
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
  )
  if (Option.isSome(input.services.contributionIndex)) {
    effect = effect.pipe(
      Effect.provideService(
        PluginContributionIndex,
        input.services.contributionIndex.value,
      ),
    )
  }
  return effect
}

function provideArtifactRuntimeServices(
  effect: ReturnType<typeof artifactModelProviderRuntime>,
  services: CapturedPluginRuntimeServices,
) {
  let provided = effect.pipe(
    Effect.provideService(Crypto.Crypto, services.crypto),
    Effect.provideService(PluginArtifactHost, services.pluginArtifactHost),
    Effect.provideService(PluginRuntimeLogger, services.runtimeLogger),
    Effect.provideService(OuterUsersRepository, services.users),
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
  )
  if (Option.isSome(services.spaces)) {
    provided = provided.pipe(
      Effect.provideService(OuterSpacesRepository, services.spaces.value),
    )
  }
  if (Option.isSome(services.secretStore)) {
    provided = provided.pipe(
      Effect.provideService(
        RuntimeSecretStoreService,
        services.secretStore.value,
      ),
    )
  }
  return provided
}

function modelEgressBindingFromRequest(request: ModelRequest) {
  return decodeModelEgressAttemptBinding(
    metadataRecord(request.metadata).modelEgress,
  ).pipe(
    Effect.mapError((cause) =>
      modelProtocolError({
        kind: "invalid-request",
        message:
          "Hosted model execution requires a host-issued model egress binding.",
        retryable: false,
        providerId: request.model.providerId,
        modelId: request.model.modelId,
        metadata: { cause: String(cause) },
      }),
    ),
  )
}

function maximumModelTokensForRequest(input: {
  readonly budgetState: AuthorizedModelEgressBudgetState
  readonly binding: ModelEgressAttemptBinding
  readonly request: ModelRequest
}): number {
  const ceiling = input.binding.attemptGrant?.ceilings.modelTokens ?? 1_000_000
  const maximumOutputTokens = input.request.generation?.maxOutputTokens
  if (!maximumOutputTokens)
    return Math.max(
      0,
      ceiling -
        input.budgetState.settledObservedModelTokens -
        input.budgetState.reservedModelTokens,
    )
  const requestByteUpperBound = new TextEncoder().encode(
    JSON.stringify(input.request),
  ).byteLength
  return Math.min(ceiling, requestByteUpperBound + maximumOutputTokens)
}

function modelEgressBudgetStateFor(input: {
  readonly binding: ModelEgressAttemptBinding
  readonly registry: CapturedPluginRuntimeServices["modelEgressBudgets"]
}) {
  const nowMs = Date.now()
  for (const [key, entry] of input.registry) {
    if (entry.expiresAtMs <= nowMs) input.registry.delete(key)
  }
  const caller = input.binding.caller
  const key =
    caller.kind === "runtime_model_operation"
      ? `kernel:${caller.personId}:${caller.operationId}`
      : caller.kind === "worker"
        ? `worker:${caller.personId}:${caller.taskId}:${caller.workerId}`
        : `task:${caller.attemptId}:${caller.resourceGrantId}:${caller.subleaseId}`
  const existing = input.registry.get(key)
  if (existing) return existing.state
  const expiresAtMs =
    input.binding.attemptGrant?.deadlineAt == null
      ? nowMs + 60 * 60_000
      : Date.parse(input.binding.attemptGrant.deadlineAt) + 60_000
  if (input.registry.size >= 4_096) {
    const oldest = input.registry.keys().next().value
    if (oldest !== undefined) input.registry.delete(oldest)
  }
  const state = createAuthorizedModelEgressBudgetState()
  input.registry.set(key, { state, expiresAtMs })
  return state
}

function kernelModelEgressPurpose(request: ModelRequest) {
  const purpose = metadataString(metadataRecord(request.metadata).purpose)
  switch (purpose) {
    case "verification":
    case "routing":
    case "proposal":
    case "classification":
    case "summarization":
    case "compaction":
    case "folder_change_description":
    case "internal":
      return purpose
    default:
      return "internal" as const
  }
}

function requestWithKernelModelEgressBinding(input: {
  readonly request: ModelRequest
  readonly personId: string
}) {
  if (metadataRecord(input.request.metadata).modelEgress !== undefined) {
    return input.request
  }
  const operationId =
    input.request.id ?? `kernel-model-operation:${crypto.randomUUID()}`
  return decodeModelRequest({
    ...input.request,
    metadata: {
      ...input.request.metadata,
      modelEgress: {
        schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
        caller: {
          kind: "runtime_model_operation",
          executorClass: "witnessed",
          personId: input.personId,
          ...(requestSpaceId(input.request)
            ? { spaceId: requestSpaceId(input.request) }
            : {}),
          operationId,
        },
        semanticRequestId: `${operationId}:semantic`,
        purpose: kernelModelEgressPurpose(input.request),
        operation: "completion",
      },
    },
  })
}

function artifactModelEgressSession(input: {
  readonly request: ModelRequest
  readonly expectedPersonId: string
  readonly services: CapturedPluginRuntimeServices
}) {
  return Effect.gen(function* () {
    const binding: ModelEgressAttemptBinding =
      yield* modelEgressBindingFromRequest(input.request)
    if (binding.caller.executorClass !== "witnessed") {
      return yield* Effect.fail(
        modelProtocolError({
          kind: "invalid-request",
          message:
            "The witnessed model-provider face cannot consume a boundary-verified egress binding.",
          retryable: false,
          providerId: input.request.model.providerId,
          modelId: input.request.model.modelId,
        }),
      )
    }
    if (binding.caller.personId !== input.expectedPersonId) {
      return yield* Effect.fail(
        modelProtocolError({
          kind: "authentication",
          message: "The model egress binding belongs to another user.",
          retryable: false,
          providerId: input.request.model.providerId,
          modelId: input.request.model.modelId,
        }),
      )
    }
    if (Option.isNone(input.services.modelRegistry)) {
      return yield* Effect.fail(
        modelProtocolError({
          kind: "transport",
          message: "The active model graph is unavailable for model egress.",
          retryable: false,
          providerId: input.request.model.providerId,
          modelId: input.request.model.modelId,
        }),
      )
    }
    if (
      Option.isNone(input.services.resourceMeter) ||
      (binding.caller.kind === "task" && Option.isNone(input.services.database))
    ) {
      return yield* Effect.fail(
        modelProtocolError({
          kind: "transport",
          message:
            "Hosted model execution requires durable evidence, physical-attempt accounting, and a current Task fence before provider egress can open.",
          retryable: true,
          providerId: input.request.model.providerId,
          modelId: input.request.model.modelId,
        }),
      )
    }
    const route = modelRouteRefFromRequest(input.request)
    if (!route) {
      return yield* Effect.fail(
        modelProtocolError({
          kind: "invalid-request",
          message: "The model request has no frozen model route reference.",
          retryable: false,
          providerId: input.request.model.providerId,
          modelId: input.request.model.modelId,
        }),
      )
    }
    const caller = binding.caller
    const taskCaller = caller.kind === "task" ? caller : undefined
    const isTaskFenceCurrent = () =>
      Effect.gen(function* () {
        if (!taskCaller || Option.isNone(input.services.database)) return false
        return yield* grantIsLive(taskCaller.attemptId).pipe(
          Effect.provideService(
            SqliteGatewayDatabase,
            input.services.database.value,
          ),
        )
      })
    const isTaskSettlementFenceCurrent = isTaskFenceCurrent
    if (
      taskCaller &&
      !(yield* isTaskFenceCurrent().pipe(
        Effect.mapError(() =>
          modelProtocolError({
            kind: "transport",
            message:
              "The model-egress command authority could not be verified.",
            retryable: false,
            providerId: input.request.model.providerId,
            modelId: input.request.model.modelId,
          }),
        ),
      ))
    ) {
      return yield* Effect.fail(
        modelProtocolError({
          kind: "transport",
          message:
            "The model-egress command no longer owns its execution authority.",
          retryable: false,
          providerId: input.request.model.providerId,
          modelId: input.request.model.modelId,
        }),
      )
    }
    const budgetState = modelEgressBudgetStateFor({
      binding,
      registry: input.services.modelEgressBudgets,
    })
    const modelRegistry = input.services.modelRegistry.value
    const threadId = metadataString(
      metadataRecord(input.request.metadata).threadId,
    )
    const sessionInput: AuthorizedModelEgressOpenInput = {
      caller,
      modelId: input.request.model.modelId,
      selectedRoute: route,
      purpose: binding.purpose,
      operation: binding.operation,
      maximumModelTokens: maximumModelTokensForRequest({
        budgetState,
        binding,
        request: input.request,
      }),
      initialSemanticRequestId: binding.semanticRequestId,
      modelGraph: { getActiveGraph: () => modelRegistry.graph },
      resourceMeter: input.services.resourceMeter.value,
      budgetState,
      requireDurableSettlement: true,
    }
    type OptionalModelEgressSessionInput = {
      -readonly [Key in
        | "threadId"
        | "rootId"
        | "attemptGrant"
        | "fence"
        | "isSettlementFenceCurrent"]?: NonNullable<
        AuthorizedModelEgressOpenInput[Key]
      >
    }
    const optionalSessionInput: OptionalModelEgressSessionInput = {}
    if (threadId) optionalSessionInput.threadId = threadId
    if (binding.rootId) optionalSessionInput.rootId = binding.rootId
    if (binding.attemptGrant)
      optionalSessionInput.attemptGrant = binding.attemptGrant
    if (taskCaller && Option.isSome(input.services.database)) {
      const database = input.services.database.value
      optionalSessionInput.fence = {
        current: isTaskFenceCurrent,
        changes: (wake) => onGrantLivenessChange(database, wake),
      }
    }
    if (taskCaller) {
      optionalSessionInput.isSettlementFenceCurrent =
        isTaskSettlementFenceCurrent
    }
    return {
      binding,
      route: {
        accessProviderId: route.accessProviderId,
        routeId: route.routeId,
      },
      session: input.services.authorizedModelEgress.open({
        ...sessionInput,
        ...optionalSessionInput,
      }),
    }
  })
}

function cachedArtifactModelProviderRuntime(input: {
  readonly cache: ModelProviderRuntimeCache
  readonly resolution: RuntimeModelProviderResolution
  readonly personId: string
  readonly connectionPersonId: string
  readonly spaceId?: string
  readonly services: CapturedPluginRuntimeServices
}): Effect.Effect<RuntimeModelProviderServiceApi, ModelProtocolError> {
  return Effect.gen(function* () {
    const key = modelProviderRuntimeCacheKey({
      personId: input.personId,
      connectionPersonId: input.connectionPersonId,
      spaceId: input.spaceId,
      resolution: input.resolution,
    })
    const cached = input.cache.entries.get(key)
    if (cached) return cached.runtime
    const profiles = yield* listProviderAuthProfilesForModel({
      personId: input.connectionPersonId,
      providerIds: modelProviderRuntimeProviderIds(input.resolution),
      services: input.services,
    })
    return yield* provideArtifactRuntimeServices(
      artifactModelProviderRuntime({
        source: input.resolution.source,
        personId: input.personId,
        spaceId: input.spaceId,
        modelProviderId: input.resolution.modelProviderId,
        profiles,
        createModelEgressSession: (request) =>
          artifactModelEgressSession({
            request,
            expectedPersonId: input.personId,
            services: input.services,
          }),
      }),
      input.services,
    ).pipe(
      Effect.mapError((error) => {
        if (Schema.is(ModelProtocolErrorSchema)(error)) return error
        const retryable = Schema.decodeUnknownOption(
          Schema.Struct({ retryable: Schema.Boolean }),
        )(error)
        return modelProtocolError({
          kind: "transport",
          message: messageFromUnknown(error),
          retryable: Option.isSome(retryable) && retryable.value.retryable,
          providerId: input.resolution.modelProviderId,
          modelId: input.resolution.serviceInput.model.modelId,
        })
      }),
      Effect.tap((runtime) =>
        Effect.sync(() => {
          input.cache.entries.set(key, {
            personId: normalizedCacheValue(input.personId),
            connectionPersonId: normalizedCacheValue(input.connectionPersonId),
            providerIds: modelProviderRuntimeProviderIds(input.resolution),
            runtime,
          })
        }),
      ),
    )
  })
}

function completedResponseFromModelEvents(
  events: ReadonlyArray<ModelTurnEvent>,
): Effect.Effect<ModelResponse, ModelProtocolError> {
  for (const event of events) {
    if (event.kind === "error") return Effect.fail(event.error)
  }
  const completed = [...events]
    .reverse()
    .find((event) => event.kind === "completed")
  if (!completed || completed.kind !== "completed") {
    return Effect.fail(
      modelProtocolError({
        kind: "provider-response",
        message: "Model provider stream did not emit a completed event.",
        retryable: true,
      }),
    )
  }
  return Effect.succeed(completed.response)
}

function streamViaPlugin(input: {
  readonly request: ModelRequest
  readonly services: CapturedPluginRuntimeServices
  readonly cache: ModelProviderRuntimeCache
}): Stream.Stream<ModelTurnEvent, ModelProtocolError> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const personId = yield* requestPersonId({
        request: input.request,
        auth: input.services.auth,
      })
      const request = requestWithKernelModelEgressBinding({
        request: input.request,
        personId,
      })
      const spaceId = requestSpaceId(request)
      const connectionPersonId =
        spaceId === undefined || Option.isNone(input.services.credentialCatalog)
          ? personId
          : yield* input.services.credentialCatalog.value
              .connectionPerson({ spaceId, actingPersonId: personId })
              .pipe(
                Effect.mapError((error) =>
                  modelProtocolError({
                    kind: "authentication",
                    message: error.message,
                    retryable: false,
                    providerId: request.model.providerId,
                    modelId: request.model.modelId,
                  }),
                ),
              )
      const sources = yield* activeSourcesForUser({
        personId: connectionPersonId,
        spaceId,
        services: input.services,
      }).pipe(
        Effect.mapError((error) =>
          modelProtocolError({
            kind: "transport",
            message: messageFromUnknown(error),
            retryable: false,
            providerId: input.request.model.providerId,
            modelId: input.request.model.modelId,
          }),
        ),
      )
      const resolution = yield* resolveModelProvider({
        request,
        sources,
        personId,
        services: input.services,
      })
      const runtime = yield* cachedArtifactModelProviderRuntime({
        cache: input.cache,
        resolution,
        personId,
        connectionPersonId,
        spaceId,
        services: input.services,
      })
      return runtime.stream(resolution.serviceInput)
    }),
  )
}

function completeViaPlugin(input: {
  readonly request: ModelRequest
  readonly services: CapturedPluginRuntimeServices
  readonly cache: ModelProviderRuntimeCache
}): Effect.Effect<ModelResponse, ModelProtocolError> {
  return streamViaPlugin(input).pipe(
    Stream.runCollect,
    Effect.map((events) => Array.from(events)),
    Effect.flatMap(completedResponseFromModelEvents),
  )
}

export const runtimeModelProviderFromPluginsLayer = Layer.effect(
  RuntimeModelProviderService,
  Effect.gen(function* () {
    const modelEgressBudgets: CapturedPluginRuntimeServices["modelEgressBudgets"] =
      new Map()
    const services: CapturedPluginRuntimeServices = {
      productDistribution: yield* ProductDistributionService,
      productPluginLifecycle: yield* LoadedPlugins,
      crypto: yield* Crypto.Crypto,
      runtimeSourceRevision:
        yield* ActiveGatewayPluginRuntimeSourcesRevisionService,
      plan: yield* GatewayRuntimePlanContext,
      users: yield* OuterUsersRepository,
      pluginArtifactHost: yield* PluginArtifactHost,
      runtimeLogger: yield* PluginRuntimeLogger,
      auth: yield* Effect.serviceOption(UsersAuthService),
      modelRegistry: yield* Effect.serviceOption(ModelRegistry),
      contributionIndex: yield* Effect.serviceOption(PluginContributionIndex),
      spaces: yield* Effect.serviceOption(OuterSpacesRepository),
      secretStore: yield* Effect.serviceOption(RuntimeSecretStoreService),
      resourceMeter: yield* Effect.serviceOption(ResourceMeterService),
      database: yield* Effect.serviceOption(SqliteGatewayDatabase),
      authorizedModelEgress: yield* AuthorizedModelEgressService,
      credentialCatalog: yield* Effect.serviceOption(ProviderCredentialCatalog),
      modelEgressBudgets,
    }
    const cache = createModelProviderRuntimeCache()
    yield* Effect.addFinalizer(() => closeModelProviderRuntimeCache(cache))
    return RuntimeModelProviderService.of({
      complete: (request) => completeViaPlugin({ request, services, cache }),
      stream: (request) => streamViaPlugin({ request, services, cache }),
    })
  }),
)
