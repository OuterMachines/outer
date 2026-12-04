import {
  type ProcessorCatalogEntry,
  ProcessorCatalogEntrySchema,
  type ProcessorExecutionModel,
  resolveProcessorExecutionCatalog,
} from "#outer/spaces/services/processor-compatibility"
import { ProcessorRouteCompatibilitySchema } from "@outer/services/model-graph"

import { Deferred, Effect, Exit, Option, Schema } from "effect"

import {
  metadataString,
  providerCapabilities,
} from "#outer/spaces/services/space-projection/metadata"

import {
  type InternalSpaceModelCatalog,
  type SpaceModelRouteUnavailable,
} from "#outer/spaces/services/space-projection/contracts"

import { type ProjectionData } from "#outer/spaces/services/space-projection-data"
import type { PluginModelAccessProviderDefinition } from "@outer/authoring"

import { type ProcessorModelDiscovery } from "#outer/spaces/services/processor-model-discovery"

import { processorExecutorClassBeforePlacement } from "#outer/processors/executor-class"

import {
  type ModelCatalogCandidate,
  modelCatalogCandidates,
  modelCatalogCandidatesKey,
  providerModelCatalogCandidatesInSlices,
  spaceModelBindingsFromSpaceDeclaration,
} from "#outer/spaces/services/space-model-constraints"

import {
  makeBoundedMemo,
  makeIdentityStamps,
} from "#outer/shared/identity-stamps"

import {
  spaceRulesView,
  spaceComposition,
} from "#outer/spaces/services/space-projection/snapshot"

import {
  type SpaceModelCatalogResult,
  SpaceModelCatalogResultSchema,
  type SpaceRules,
} from "@outer/gate"

const PROCESSOR_CATALOGS_KEPT = 32
const INTERNAL_MODEL_CATALOGS_KEPT = 16

const identityStamp = makeIdentityStamps<ReadonlyArray<unknown>>()

const processorCatalogs = makeBoundedMemo<ReadonlyArray<ProcessorCatalogEntry>>(
  PROCESSOR_CATALOGS_KEPT,
)

function processorCompatibilityKey(
  data: Pick<ProjectionData, "plan" | "processorModelCatalogs">,
) {
  const services = data.plan.capabilityModules.providers.map((service) =>
    service.enabled === false
      ? "off"
      : [
          service.pluginId,
          service.providerId,
          Array.isArray(service.capabilities)
            ? identityStamp(service.capabilities)
            : JSON.stringify(service.capabilities),
        ].join("\u0001"),
  )
  const discoveries = [...(data.processorModelCatalogs ?? [])].map(
    ([processorId, discovery]) =>
      discovery.kind === "discovered"
        ? `${processorId}\u0001${identityStamp(discovery.models)}`
        : `${processorId}\u0001unavailable`,
  )
  return `${services.join("\u0002")}\u0003${discoveries.join("\u0002")}`
}

export function processorCompatibilityForSpace(
  data: Pick<ProjectionData, "plan" | "processorModelCatalogs">,
): ReadonlyArray<ProcessorCatalogEntry> {
  return processorCatalogs.get(processorCompatibilityKey(data), () =>
    buildProcessorCompatibility(data),
  )
}

function buildProcessorCompatibility(
  data: Pick<ProjectionData, "plan" | "processorModelCatalogs">,
): ReadonlyArray<ProcessorCatalogEntry> {
  const providers = new Map<string, ProcessorCatalogEntry>()
  for (const service of data.plan.capabilityModules.providers) {
    if (service.enabled === false) continue
    for (const provide of providerCapabilities(service, "processor")) {
      const providerId =
        metadataString(provide.processorId) ??
        metadataString(service.providerId)
      if (!providerId) continue
      const executorClass = processorExecutorClassBeforePlacement(provide)
      const liveCall = Schema.decodeUnknownOption(
        Schema.Struct({ liveCall: Schema.Literal(true) }),
      )(provide.capabilities)
      const optional = Schema.decodeUnknownSync(ProcessorCatalogEntrySchema)({
        ...provide,
        processorId: providerId,
        pluginId: service.pluginId,
        ...(provide.compatibility === undefined
          ? {}
          : {
              compatibility: Schema.decodeUnknownSync(
                ProcessorRouteCompatibilitySchema,
                { onExcessProperty: "error" },
              )({
                ...Schema.decodeUnknownSync(
                  Schema.Record(Schema.String, Schema.Unknown),
                )(provide.compatibility),
                processorId: providerId,
              }),
            }),
      })
      const entry = Option.isSome(liveCall)
        ? { ...optional, liveCall: true as const }
        : optional
      const discovered = data.processorModelCatalogs?.get(providerId)
      const projected =
        discovered?.kind !== "discovered"
          ? entry
          : {
              ...entry,
              processorModels: [
                ...new Map(
                  [...(entry.processorModels ?? []), ...discovered.models].map(
                    (model) => [model.processorModelId, model],
                  ),
                ).values(),
              ],
            }
      providers.set(
        providerId,
        executorClass === undefined
          ? projected
          : { ...projected, executorClass },
      )
    }
  }
  return [...providers.values()].sort((left, right) =>
    left.processorId.localeCompare(right.processorId),
  )
}

export function declarationForModelCatalog(
  data: ProjectionData,
  spaceSlug: string,
): SpaceRules | null {
  return (
    spaceRulesView(data, spaceSlug)?.rules ??
    data.plan.spaceModules.find((module) => module.space.slug === spaceSlug)
      ?.space.rules ??
    null
  )
}

function modelCatalogCandidateKey(candidate: ModelCatalogCandidate) {
  return `${candidate.providerID}\u0000${candidate.modelID}`
}

function uniqueModelCatalogCandidates(
  candidates: ReadonlyArray<ModelCatalogCandidate>,
) {
  const byKey = new Map<string, ModelCatalogCandidate>()
  for (const candidate of candidates) {
    const key = modelCatalogCandidateKey(candidate)
    if (!byKey.has(key)) byKey.set(key, candidate)
  }
  return [...byKey.values()]
}

const modelCatalogsByData = new WeakMap<
  ProjectionData,
  Map<string, InternalSpaceModelCatalog>
>()

const internalModelCatalogs = makeBoundedMemo<InternalSpaceModelCatalog>(
  INTERNAL_MODEL_CATALOGS_KEPT,
)
const internalModelCatalogsInFlight = new Map<
  string,
  Deferred.Deferred<InternalSpaceModelCatalog>
>()

export function internalModelCatalogFor(
  data: ProjectionData,
  spaceSlug: string,
) {
  return Effect.suspend(() => {
    const known = modelCatalogsByData.get(data)?.get(spaceSlug)
    if (known !== undefined) return Effect.succeed(known)
    return data.providerDefinitions.pipe(
      Effect.flatMap((providerDefinitions) =>
        internalModelCatalogOf(
          modelCatalogInputs(data, spaceSlug, providerDefinitions),
        ),
      ),
      Effect.tap((catalog) =>
        Effect.sync(() =>
          modelCatalogsByData.set(
            data,
            (modelCatalogsByData.get(data) ?? new Map()).set(
              spaceSlug,
              catalog,
            ),
          ),
        ),
      ),
    )
  })
}

type ModelCatalogInputs = {
  readonly spaceSlug: string
  readonly candidates: Parameters<typeof modelCatalogCandidates>[0]
  readonly spaceBindings: ReturnType<
    typeof spaceModelBindingsFromSpaceDeclaration
  >
  readonly processors: ReadonlyArray<ProcessorCatalogEntry>
  readonly discoveries: ReadonlyArray<
    readonly [string, ProcessorModelDiscovery]
  >
}

function modelCatalogInputs(
  data: ProjectionData,
  spaceSlug: string,
  providerDefinitions: ReadonlyArray<PluginModelAccessProviderDefinition>,
): ModelCatalogInputs {
  const composition = spaceComposition(data, spaceSlug)
  return {
    spaceSlug,
    candidates: {
      modelCatalogs: composition?.modelCatalogs ?? [],
      accessProviders: providerDefinitions,
      providerAuthRecords: data.providerAuthRecords,
      includeUnavailable: true,
    },
    spaceBindings: spaceModelBindingsFromSpaceDeclaration(
      declarationForModelCatalog(data, spaceSlug),
    ),
    processors: processorCompatibilityForSpace(data),
    discoveries: [...(data.processorModelCatalogs ?? [])],
  }
}

function discoveriesKey(inputs: ModelCatalogInputs) {
  return inputs.discoveries
    .map(([processorId, discovery]) =>
      discovery.kind === "discovered"
        ? `${processorId}\u0001${identityStamp(discovery.unavailableRoutes)}`
        : `${processorId}\u0001${String(discovery.installing)}`,
    )
    .join("\u0002")
}

function internalModelCatalogOf(inputs: ModelCatalogInputs) {
  return Effect.gen(function* () {
    const key = [
      inputs.spaceSlug,
      modelCatalogCandidatesKey(inputs.candidates),
      JSON.stringify(inputs.spaceBindings),
      identityStamp(inputs.processors),
      discoveriesKey(inputs),
    ].join("\u0000")
    const known = internalModelCatalogs.lookup(key)
    if (known !== undefined) return known
    const inFlight = internalModelCatalogsInFlight.get(key)
    if (inFlight !== undefined) return yield* Deferred.await(inFlight)
    const built = Deferred.makeUnsafe<InternalSpaceModelCatalog>()
    internalModelCatalogsInFlight.set(key, built)
    const exit = yield* Effect.uninterruptible(
      Effect.exit(buildInternalModelCatalog(inputs)).pipe(
        Effect.tap((exit) =>
          Effect.sync(() => {
            internalModelCatalogsInFlight.delete(key)
            if (Exit.isSuccess(exit))
              internalModelCatalogs.remember(key, exit.value)
          }),
        ),
        Effect.tap((exit) => Deferred.done(built, exit)),
      ),
    )
    return yield* exit
  })
}

function buildInternalModelCatalog(inputs: ModelCatalogInputs) {
  return Effect.gen(function* () {
    const { processors } = inputs
    const declared = modelCatalogCandidates(inputs.candidates)
    yield* Effect.yieldNow
    const candidateModels = uniqueModelCatalogCandidates([
      ...declared,
      ...(yield* providerModelCatalogCandidatesInSlices({
        providers: inputs.candidates.accessProviders,
        providerAuthRecords: inputs.candidates.providerAuthRecords,
        includeUnavailable: true,
      })),
    ])
    yield* Effect.yieldNow
    const executionModels = resolveProcessorExecutionCatalog({
      processors,
      spaceBindings: inputs.spaceBindings,
      models: candidateModels,
      providerAuthRecords: inputs.candidates.providerAuthRecords,
    })
    return internalModelCatalogWith({ inputs, executionModels })
  })
}

function internalModelCatalogWith(input: {
  readonly inputs: ModelCatalogInputs
  readonly executionModels: ReadonlyArray<ProcessorExecutionModel>
}): InternalSpaceModelCatalog {
  const { spaceSlug, processors } = input.inputs
  const executionModels = input.executionModels
  const discoveries = input.inputs.discoveries
  const discoveryUnavailable = discoveries.flatMap(([processorId, discovery]) =>
    discovery.kind === "unavailable" ? [processorId] : [],
  )
  const discoveryInstalling = discoveries.flatMap(([processorId, discovery]) =>
    discovery.kind === "unavailable" && discovery.installing
      ? [processorId]
      : [],
  )
  const unavailableRoutes = discoveries.flatMap(([processorId, discovery]) => {
    if (discovery.kind !== "discovered") return []
    const processorRouteIds = (
      processors.find((processor) => processor.processorId === processorId)
        ?.harnessEgressRoutes ?? []
    ).map((route) => route.routeId)
    return discovery.unavailableRoutes.map((route) => ({
      ...route,
      processorId,
      processorRouteIds,
    }))
  })
  return {
    spaceSlug,
    executionModels,
    discoveryUnavailable,
    discoveryInstalling,
    unavailableRoutes,
  }
}

function choiceNamesRoute(
  route: SpaceModelRouteUnavailable,
  choiceRouteId: string,
) {
  const named = route.processorRouteIds
    .filter(
      (routeId) =>
        choiceRouteId === routeId || choiceRouteId.startsWith(`${routeId}/`),
    )
    .toSorted((left, right) => right.length - left.length)[0]
  return named === undefined || named === route.routeId
}

export function unavailableRouteFor(
  catalog: InternalSpaceModelCatalog,
  choice: {
    readonly processorId: string
    readonly accessProviderId: string
    readonly routeId: string
  },
): SpaceModelRouteUnavailable | undefined {
  return catalog.unavailableRoutes.find(
    (route) =>
      route.processorId === choice.processorId &&
      (route.models.length === 0
        ? choiceNamesRoute(route, choice.routeId)
        : route.models.some((model) =>
            model.modelRouteRef === undefined
              ? choice.accessProviderId === route.processorId &&
                choice.routeId === model.processorModelId
              : choice.accessProviderId ===
                  model.modelRouteRef.accessProviderId &&
                choice.routeId === model.modelRouteRef.routeId,
          )),
  )
}

function publicCatalogModels(
  models: ReadonlyArray<ProcessorExecutionModel>,
): SpaceModelCatalogResult["models"] {
  const byRoute = new Map<string, SpaceModelCatalogResult["models"][number]>()
  for (const model of models) {
    if (model.permissionOnly) continue
    const { processorId: _processorId, ...projected } = model
    const key = [
      projected.accessProviderId,
      projected.routeId,
      projected.modelId ?? "",
      projected.nativeModelId ?? "",
    ].join("\0")
    if (!byRoute.has(key)) byRoute.set(key, projected)
  }
  return [...byRoute.values()]
}

const publicCatalogs = new WeakMap<
  InternalSpaceModelCatalog,
  SpaceModelCatalogResult
>()

export function modelCatalogFor(data: ProjectionData, spaceSlug: string) {
  return Effect.gen(function* () {
    const internal = yield* internalModelCatalogFor(data, spaceSlug)
    const known = publicCatalogs.get(internal)
    if (known !== undefined) return known
    yield* Effect.yieldNow
    const catalog = Schema.decodeUnknownSync(SpaceModelCatalogResultSchema)({
      spaceSlug,
      models: publicCatalogModels(internal.executionModels),
    } satisfies SpaceModelCatalogResult)
    publicCatalogs.set(internal, catalog)
    return catalog
  })
}
