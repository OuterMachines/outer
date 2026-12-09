import { Effect, Context as EffectContext, Layer, Schema } from "effect"

import {
  decodeModelGraphContributions,
  decodeModelGraphSnapshot,
  type ModelAccessProviderContribution,
  type ModelAccessProviderIdentity,
  type ModelCatalogContribution,
  type ModelGraphContribution,
  type ModelGraphSnapshot,
  type ModelIdentity,
  type ModelRouteRef,
  type NormalizedModelGraph,
  type NormalizedModelRoute,
} from "./types.js"

const ModelGraphBoundaryValueSchema = Schema.Unknown
type ModelGraphBoundaryValue = Schema.Schema.Type<
  typeof ModelGraphBoundaryValueSchema
>

export type ModelGraphErrorReason =
  | "malformed_contribution"
  | "malformed_snapshot"
  | "duplicate_access_provider"
  | "duplicate_route"
  | "dangling_route_access_provider"
  | "dangling_route_model_ref"

export class ModelGraphError extends Error {
  readonly reason: ModelGraphErrorReason

  constructor(input: {
    readonly reason: ModelGraphErrorReason
    readonly message: string
    readonly cause?: unknown
  }) {
    super(input.message)
    this.name = "ModelGraphError"
    this.reason = input.reason
    if (input.cause !== undefined) {
      this.cause = input.cause
    }
  }
}

function routeRefKey(ref: ModelRouteRef): string {
  return `${ref.accessProviderId}/${ref.routeId}`
}

function duplicateError(input: {
  readonly reason: "duplicate_access_provider" | "duplicate_route"
  readonly noun: string
  readonly id: string
}): ModelGraphError {
  return new ModelGraphError({
    reason: input.reason,
    message: `Duplicate ${input.noun} "${input.id}" in model graph contributions.`,
  })
}

export function normalizeModelGraph(
  input: ModelGraphBoundaryValue,
): Effect.Effect<NormalizedModelGraph, ModelGraphError> {
  return Effect.try({
    try: () => decodeModelGraphContributions(input),
    catch: (cause) =>
      new ModelGraphError({
        reason: "malformed_contribution",
        message: "Failed to parse model graph contributions.",
        cause,
      }),
  }).pipe(Effect.flatMap(normalizeDecodedModelGraph))
}

export function normalizeDecodedModelGraph(
  contributions: ReadonlyArray<ModelGraphContribution>,
): Effect.Effect<NormalizedModelGraph, ModelGraphError> {
  return Effect.try({
    try: () => {
      const models = new Map<string, ModelIdentity>()
      const accessProviders = new Map<string, ModelAccessProviderIdentity>()
      const routes = new Map<string, NormalizedModelRoute>()

      for (const contribution of contributions) {
        if (contribution.type === "model_catalog") {
          collectCatalog({ contribution, models })
          continue
        }
        collectAccessProvider({ contribution, accessProviders, routes })
      }

      return validateNormalizedModelGraph({
        models: [...models.values()],
        accessProviders: [...accessProviders.values()],
        routes: [...routes.values()],
      })
    },
    catch: (error) =>
      error instanceof ModelGraphError
        ? error
        : new ModelGraphError({
            reason: "malformed_contribution",
            message: "Failed to normalize model graph contributions.",
            cause: error,
          }),
  })
}

export function normalizeModelGraphSnapshot(
  input: ModelGraphBoundaryValue,
): Effect.Effect<NormalizedModelGraph, ModelGraphError> {
  return Effect.try({
    try: () => decodeModelGraphSnapshot(input),
    catch: (cause) =>
      new ModelGraphError({
        reason: "malformed_snapshot",
        message: "Failed to parse model graph snapshot.",
        cause,
      }),
  }).pipe(Effect.flatMap(normalizeDecodedModelGraphSnapshot))
}

export function normalizeDecodedModelGraphSnapshot(
  snapshot: ModelGraphSnapshot,
): Effect.Effect<NormalizedModelGraph, ModelGraphError> {
  return Effect.try({
    try: () =>
      validateNormalizedModelGraph({
        models: snapshot.models,
        accessProviders: snapshot.accessProviders,
        routes: snapshot.routes,
      }),
    catch: (error) =>
      error instanceof ModelGraphError
        ? error
        : new ModelGraphError({
            reason: "malformed_snapshot",
            message: "Failed to normalize model graph snapshot.",
            cause: error,
          }),
  })
}

function validateNormalizedModelGraph(
  graph: NormalizedModelGraph,
): NormalizedModelGraph {
  const models = new Map(graph.models.map((model) => [model.modelId, model]))
  const accessProviders = new Map<string, ModelAccessProviderIdentity>()
  const routes = new Map<string, NormalizedModelRoute>()

  for (const provider of graph.accessProviders) {
    if (accessProviders.has(provider.accessProviderId)) {
      throw duplicateError({
        reason: "duplicate_access_provider",
        noun: "model access provider",
        id: provider.accessProviderId,
      })
    }
    accessProviders.set(provider.accessProviderId, provider)
  }

  for (const route of graph.routes) {
    const key = routeRefKey(route.modelRouteRef)
    if (routes.has(key)) {
      throw duplicateError({
        reason: "duplicate_route",
        noun: "model route",
        id: key,
      })
    }
    if (!accessProviders.has(route.accessProviderId)) {
      throw new ModelGraphError({
        reason: "dangling_route_access_provider",
        message: `Model route "${key}" references missing access provider "${route.accessProviderId}".`,
      })
    }
    const modelId = route.modelRef?.modelId
    if (modelId && !models.has(modelId)) {
      throw new ModelGraphError({
        reason: "dangling_route_model_ref",
        message: `Model route "${key}" references missing model "${modelId}".`,
      })
    }
    routes.set(key, route)
  }

  return {
    models: [...models.values()],
    accessProviders: [...accessProviders.values()],
    routes: [...routes.values()],
  }
}

function collectCatalog(input: {
  readonly contribution: ModelCatalogContribution
  readonly models: Map<string, ModelIdentity>
}): void {
  for (const model of input.contribution.models) {
    if (input.models.has(model.modelId)) continue
    input.models.set(model.modelId, model)
  }
}

function collectAccessProvider(input: {
  readonly contribution: ModelAccessProviderContribution
  readonly accessProviders: Map<string, ModelAccessProviderIdentity>
  readonly routes: Map<string, NormalizedModelRoute>
}): void {
  const accessProviderId = input.contribution.accessProviderId
  if (input.accessProviders.has(accessProviderId)) {
    throw duplicateError({
      reason: "duplicate_access_provider",
      noun: "model access provider",
      id: accessProviderId,
    })
  }
  const { routes: _routes, type: _type, ...identity } = input.contribution
  input.accessProviders.set(accessProviderId, identity)

  for (const route of input.contribution.routes) {
    const modelRouteRef = {
      kind: "model_route" as const,
      accessProviderId,
      routeId: route.routeId,
    }
    const key = routeRefKey(modelRouteRef)
    if (input.routes.has(key)) {
      throw duplicateError({
        reason: "duplicate_route",
        noun: "model route",
        id: key,
      })
    }
    input.routes.set(key, {
      ...route,
      accessProviderId,
      modelRouteRef,
    })
  }
}

export type ModelRegistryApi = {
  readonly graph: Effect.Effect<NormalizedModelGraph, ModelGraphError>
  readonly routes: Effect.Effect<
    ReadonlyArray<NormalizedModelRoute>,
    ModelGraphError
  >
  readonly findRoute: (
    ref: ModelRouteRef,
  ) => Effect.Effect<NormalizedModelRoute | undefined, ModelGraphError>
}

export class ModelRegistry extends EffectContext.Service<
  ModelRegistry,
  ModelRegistryApi
>()("@outer/services/ModelRegistry") {}

export const emptyModelRegistryLayer = Layer.succeed(
  ModelRegistry,
  ModelRegistry.of({
    graph: Effect.succeed({
      models: [],
      accessProviders: [],
      routes: [],
    }),
    routes: Effect.succeed([]),
    findRoute: () => Effect.succeed(undefined),
  }),
)

export function makeModelRegistry(
  contributions: ModelGraphBoundaryValue,
): Effect.Effect<ModelRegistryApi, ModelGraphError> {
  return normalizeModelGraph(contributions).pipe(Effect.map(makeRegistryApi))
}

export function makeModelRegistryFromGraph(
  graph: NormalizedModelGraph,
): ModelRegistryApi {
  return makeRegistryApi(graph)
}

export function makeModelRegistryFromSnapshot(
  snapshot: ModelGraphBoundaryValue,
): Effect.Effect<ModelRegistryApi, ModelGraphError> {
  return normalizeModelGraphSnapshot(snapshot).pipe(Effect.map(makeRegistryApi))
}

function makeRegistryApi(graph: NormalizedModelGraph): ModelRegistryApi {
  const routeIndex = new Map(
    graph.routes.map((route) => [routeRefKey(route.modelRouteRef), route]),
  )
  return {
    graph: Effect.succeed(graph),
    routes: Effect.succeed(graph.routes),
    findRoute: (ref) => Effect.succeed(routeIndex.get(routeRefKey(ref))),
  }
}

export function modelRegistryLayer(
  contributions: ModelGraphBoundaryValue,
): Layer.Layer<ModelRegistry, ModelGraphError> {
  return Layer.effect(
    ModelRegistry,
    makeModelRegistry(contributions).pipe(Effect.map(ModelRegistry.of)),
  )
}
