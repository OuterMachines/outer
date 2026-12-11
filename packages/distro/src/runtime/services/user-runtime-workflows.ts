import { standingSpaceIdOf } from "#outer/spaces/designations"
import { recordKnownSpacePlacesOnRegistration } from "#outer/execution-host/space-place-records"
import { SpaceProjectionQueryService } from "#outer/spaces/runtime-graph/services"
import { PluginRuntimeLifecycleService } from "#outer/runtime/services/plugin-runtime-service"
import { SpaceProjectionService } from "@outer/gate"
import { Clock, Effect, Option, Predicate } from "effect"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import * as EffectLogger from "#outer/effect/logger"
import {
  type GatewayPluginRuntimeSource,
  sourceProviderCapabilityIds,
} from "#outer/plugins/runtime-source-schema"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import { OuterModelGraphRefreshService } from "#outer/model-graph/refresh-service"
import { invalidateMcpRunPreflightCache } from "#outer/runtime/services/mcp-run-preflight"
import { bindSpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-binding"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { OuterRuntimeProviderAvailabilityRepository } from "#outer/spaces/provider-state-repository"
import { AVAILABILITY_KEPT_ACROSS_RUNTIME_STARTS } from "#outer/spaces/services/provider-state"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { personRef } from "@outer/gate/contracts/context-identity"
import { invalidateModelProviderRuntimeCache } from "#outer/runtime/services/model-provider-runtime"
import {
  PluginArtifactHost,
  pluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { closeServiceRuntimeScope } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { ensureUserRuntimeRoots } from "#outer/runtime/services/user-runtime-roots"

const log = EffectLogger.create({ service: "runtime.workflow" })
const SPACE_PLUGIN_PREWARM_FACET_TYPES = [
  "command",
  "model_provider",
  "model_access_provider",
  "model_graph_provider",
  "execution_surface",
  "workspace_provider",
  "evidence_search_provider",
  "transcription_service",
  "image_service",
  "classifier_service",
  "processor",
] as const
// These provider facets are acquired through user-scoped runtimes. Prewarming
// them there trades a wider user-host recycle boundary for warming the host the
// first-token path actually uses.
const USER_SCOPE_PREWARM_FACET_TYPES = new Set<string>([
  "workspace_provider",
  "processor",
  "model_provider",
  "model_access_provider",
  "model_graph_provider",
  "transcription_service",
  "image_service",
  "classifier_service",
])

export function clearRuntimeProviderAvailability(input: {
  readonly personId: string
}) {
  return Effect.gen(function* () {
    yield* (yield* OuterRuntimeProviderAvailabilityRepository).clearProviderAvailabilityForPerson(
      {
        personId: input.personId,
        keepingKinds: AVAILABILITY_KEPT_ACROSS_RUNTIME_STARTS,
      },
    )
  })
}

function stringField(
  record: GatewayPluginRuntimeSource["providers"][number],
  field: string,
): string | null {
  const candidate = record[field]
  return Predicate.isString(candidate) && candidate.trim()
    ? candidate.trim()
    : null
}

function sourceServiceIds(source: GatewayPluginRuntimeSource) {
  const providers = Array.isArray(source.providers) ? source.providers : []
  return providers.flatMap((service) => {
    const serviceId =
      stringField(service, "serviceId") ?? stringField(service, "id")
    return serviceId ? [serviceId] : []
  })
}

function sourceByPluginServiceKey(
  sources: ReadonlyArray<GatewayPluginRuntimeSource>,
) {
  const byPluginId = new Map<string, GatewayPluginRuntimeSource>()
  const byService = new Map<string, GatewayPluginRuntimeSource>()
  for (const source of sources) {
    if (!byPluginId.has(source.pluginId)) {
      byPluginId.set(source.pluginId, source)
    }
    for (const serviceId of sourceServiceIds(source)) {
      byService.set(`${source.pluginId}\0${serviceId}`, source)
      const slashIndex = serviceId.indexOf("/")
      if (slashIndex >= 0) {
        byService.set(
          `${source.pluginId}\0${serviceId.slice(slashIndex + 1)}`,
          source,
        )
      }
    }
  }
  return { byPluginId, byService }
}

function prewarmDemandScopeKey(input: {
  readonly personId: string
  readonly spaceId: string
  readonly facetType: string
  readonly lifecycleScope: string
}) {
  return input.lifecycleScope === "user" ||
    USER_SCOPE_PREWARM_FACET_TYPES.has(input.facetType)
    ? pluginArtifactScopeKey({ scope: "user", personId: input.personId })
    : pluginArtifactScopeKey({
        scope: "space",
        personId: input.personId,
        spaceId: input.spaceId,
      })
}

function executionCellPrewarmDemandKind(facetType: string) {
  if (facetType === "processor") return "processor" as const
  if (facetType === "workspace_provider") {
    return "workspace_provider" as const
  }
  if (facetType === "channel" || facetType === "channel_ingress") {
    return "channel_ingress" as const
  }
  if (
    facetType === "model_provider" ||
    facetType === "model_access_provider" ||
    facetType === "model_graph_provider"
  ) {
    return "model_provider" as const
  }
  return "product_policy" as const
}

export function prewarmSpacePluginCells(input: {
  readonly personId: string
  readonly spaceSlugs: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const namedSpaces = (yield* Effect.forEach(input.spaceSlugs, (spaceSlug) =>
      standingSpaceIdOf(input.personId, spaceSlug).pipe(
        Effect.map(Option.map((spaceId) => ({ spaceSlug, spaceId }))),
      ),
    )).flatMap((named) => (Option.isSome(named) ? [named.value] : []))
    const firstSpace = namedSpaces[0]
    if (!firstSpace) return 0
    const spaces = yield* Effect.serviceOption(SpaceProjectionService)
    const queries = yield* Effect.serviceOption(SpaceProjectionQueryService)
    if (Option.isNone(queries)) return 0
    if (Option.isNone(spaces)) return 0
    const operationContext = spaceOperationContextForPerson(input.personId)
    const host = yield* PluginArtifactHost
    const runtimeContextMap = bindSpaceRuntimeContextMap({
      map: yield* SpaceRuntimeContextMap,
      pluginArtifactHost: host,
      spaceProjection: spaces.value,
    })
    const sources = (yield* runtimeContextMap.resolve({
      personId: input.personId,
      spaceId: firstSpace.spaceId,
    })).pluginRuntimeSources
    const sourceLookup = sourceByPluginServiceKey(sources)
    const requested = new Set<string>()
    const prewarmRequests: Array<{
      readonly source: GatewayPluginRuntimeSource
      readonly scopeKey: string
      readonly spaceId: string
      readonly spaceSlug: string
      readonly serviceId: string
      readonly facetType: string
      readonly facetId: string
      readonly lifecycleScope: string
    }> = []

    for (const { spaceSlug, spaceId } of namedSpaces) {
      const demand = yield* queries.value
        .serviceFacetDemand(operationContext, {
          spaceSlug,
          facetTypes: [...SPACE_PLUGIN_PREWARM_FACET_TYPES],
          lifecycleScopes: ["user", "space", "run"],
        })
        .pipe(Effect.catch(() => Effect.succeed({ demands: [] })))
      for (const entry of demand.demands) {
        if (!entry.pluginId) continue
        const source =
          sourceLookup.byService.get(`${entry.pluginId}\0${entry.serviceId}`) ??
          sourceLookup.byPluginId.get(entry.pluginId)
        if (!source) continue
        const scopeKey = prewarmDemandScopeKey({
          personId: input.personId,
          spaceId,
          facetType: entry.facetType,
          lifecycleScope: entry.lifecycleScope,
        })
        const key = [
          scopeKey,
          source.pluginKey ?? source.pluginId,
          source.artifactFingerprint ?? "",
        ].join("\0")
        if (requested.has(key)) continue
        requested.add(key)
        prewarmRequests.push({
          source,
          scopeKey,
          spaceId,
          spaceSlug,
          serviceId: entry.serviceId,
          facetType: entry.facetType,
          facetId: entry.facetId,
          lifecycleScope: entry.lifecycleScope,
        })
      }
    }

    yield* Effect.forEach(
      prewarmRequests,
      (request) =>
        host
          .prewarm({
            source: request.source,
            scopeKey: request.scopeKey,
            demand: {
              kind: executionCellPrewarmDemandKind(request.facetType),
              pluginKey: request.source.pluginKey ?? request.source.pluginId,
              demandRevision: [
                request.facetType,
                request.facetId,
                request.serviceId,
                request.lifecycleScope,
              ].join(":"),
            },
            context: {
              personId: input.personId,
              spaceId: request.spaceId,
              spaceSlug: request.spaceSlug,
              pluginId: request.source.pluginId,
              serviceSettings: request.source.serviceSettings,
              userSettings: request.source.userSettings,
              config: request.source.serviceSettings,
            },
          })
          .pipe(
            Effect.catch((error) =>
              log.warn("Failed to prewarm space plugin cell", {
                personId: input.personId,
                spaceSlug: request.spaceSlug,
                pluginId: request.source.pluginId,
                scopeKey: request.scopeKey,
                serviceId: request.serviceId,
                facetType: request.facetType,
                facetId: request.facetId,
                lifecycleScope: request.lifecycleScope,
                error: error instanceof Error ? error.message : String(error),
              }),
            ),
          ),
      { concurrency: 4, discard: true },
    )

    return prewarmRequests.length
  })
}

export function ensureUserModelGraphsCurrent(input: {
  readonly personId: string
  readonly sources?: ReadonlyArray<GatewayPluginRuntimeSource>
}) {
  return Effect.gen(function* () {
    const refreshService = yield* Effect.serviceOption(
      OuterModelGraphRefreshService,
    )
    if (Option.isNone(refreshService)) return 0

    const sources =
      input.sources ??
      (yield* listActiveGatewayPluginRuntimeSourcesForUser(input.personId))
    const seen = new Set<string>()
    const modelGraphSources = sources.filter((source) => {
      if (
        sourceProviderCapabilityIds(
          source,
          "model_graph_provider",
          "providerId",
        ).length === 0
      ) {
        return false
      }
      const key = [source.pluginId, source.artifactFingerprint ?? ""].join("\0")
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })

    let ensured = 0
    yield* Effect.forEach(
      modelGraphSources,
      (source) =>
        refreshService.value
          .ensureSourceCurrent({
            source,
            personId: input.personId,
            scope: { scope: "user", personId: input.personId },
          })
          .pipe(
            Effect.tap((records) =>
              Effect.sync(() => {
                ensured += records.length
              }),
            ),
            Effect.catch((error) =>
              log.warn("Failed to ensure current user model graph source", {
                personId: input.personId,
                pluginId: source.pluginId,
                artifactFingerprint: source.artifactFingerprint,
                error: error instanceof Error ? error.message : String(error),
              }),
            ),
          ),
      { concurrency: 4, discard: true },
    )
    return ensured
  })
}

export function refreshRuntimeProjectionAndProviderCaches(input: {
  readonly personId: string
}) {
  return Effect.gen(function* () {
    yield* clearRuntimeProviderAvailability(input)
    const spaceIds = (yield* (yield* OuterSpacesRepository)
      .listUserSpaces(personRef(input.personId))
      .pipe(Effect.orElseSucceed(() => []))).map((space) => space.id)
    const spaceRuntimeContextMap = yield* SpaceRuntimeContextMap

    yield* Effect.all(
      [
        closeServiceRuntimeScope({
          preserveLeases: true,
          scope: { scope: "user", personId: input.personId },
        }).pipe(Effect.catch(() => Effect.void)),
        Effect.forEach(
          spaceIds,
          (spaceId) =>
            closeServiceRuntimeScope({
              preserveLeases: true,
              scope: {
                scope: "space",
                personId: input.personId,
                spaceId,
              },
            }).pipe(Effect.catch(() => Effect.void)),
          { concurrency: "unbounded", discard: true },
        ),
        spaceRuntimeContextMap
          .clearUser(input.personId)
          .pipe(Effect.catch(() => Effect.void)),
        invalidateMcpRunPreflightCache({ personId: input.personId }),
        invalidateModelProviderRuntimeCache({ personId: input.personId }),
      ],
      { concurrency: "unbounded", discard: true },
    )

    return {
      personId: input.personId,
      spaces: spaceIds.length,
    }
  })
}

export function startActiveRuntimeServices(input: {
  readonly personId: string
}) {
  return Effect.gen(function* () {
    yield* ensureUserRuntimeRoots(input.personId)
    yield* recordKnownSpacePlacesOnRegistration(
      yield* (yield* PluginRuntimeLifecycleService).startUserRuntime({
        personId: input.personId,
      }),
    )
    yield* ensureUserModelGraphsCurrent(input)
  })
}

export function interruptRuntimeOwnedTask(input: {
  readonly personId: string
  readonly source: string
}) {
  void input
  return Effect.void
}

export function stopRuntimeServicesForUser(input: {
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    yield* log.info("User runtime service shutdown started", {
      personId: input.personId,
    })
    yield* (yield* OuterMcpRuntime)
      .removeUser({ personId: input.personId })
      .pipe(Effect.ignore)
    yield* log.info("User runtime MCP services stopped", {
      personId: input.personId,
      durationMs: (yield* Clock.currentTimeMillis) - startedAt,
    })
    yield* (yield* OuterAppToolProviderRegistry)
      .unregisterUser({ personId: input.personId })
      .pipe(Effect.ignore)
    yield* log.info("User runtime App tool services stopped", {
      personId: input.personId,
      durationMs: (yield* Clock.currentTimeMillis) - startedAt,
    })
    yield* (yield* PluginRuntimeLifecycleService).stopUserRuntime({
      personId: input.personId,
    })
    yield* log.info("User runtime service shutdown completed", {
      personId: input.personId,
      durationMs: (yield* Clock.currentTimeMillis) - startedAt,
    })
  })
}

export function ensureReadyRuntimeEffects(input: {
  readonly personId: string
}) {
  return startActiveRuntimeServices(input)
}
