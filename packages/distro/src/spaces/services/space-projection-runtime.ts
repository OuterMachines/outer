import {
  SpaceDesignationRefused,
  standingSpaceIdOf,
} from "#outer/spaces/designations"
import { personRef } from "@outer/gate/contracts/context-identity"
import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import { spaceRulesIdentityOf } from "#outer/spaces/space-rules-read"
import {
  type ComposerRuntimeSource,
  ComposerRegistryError,
  decodeComposerSourceDescriptor,
  makeComposerServicesLayer,
} from "#outer/composer/service"
import { stringField } from "#outer/gateway/http/fields"
import { spaceBindingKey } from "#outer/spaces/binding-key"
import { currentActiveGatewayPluginRuntimeSourcesRevision } from "#outer/plugins/source-revision"
import { sourceProviderCapabilities } from "#outer/plugins/runtime-source-schema"
import type { DuringPluginReload } from "#outer/plugins/plugin-sources"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { capturedServices } from "#outer/effect/captured-services"
import { composerQueryOverLeasedSpaceFolder } from "#outer/spaces/services/space-projection/composer-space-folder"
import { OuterServiceStatusRepository } from "#outer/runtime/service-status-repository"
import {
  CommandProviderRegistry,
  CommandSurfaceProjectionService,
} from "#outer/runtime/services/command-contribution-service"
import { threadHasConversationHistory } from "#outer/runtime/services/command-runtime-context"
import {
  type ServiceRuntimeScopeInput,
  callProviderOperation,
  resolveProviderRuntimeTarget,
} from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import {
  outerRuntimeRoots,
  pluginStoragePaths,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"
import { captureSpaceExecutionCatalog } from "#outer/spaces/execution-selection-policy"
import { spaceDefaultExecution } from "@outer/services/effort/execution-selection"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  type SpaceGraphSnapshot,
  type SpaceGraphSnapshotStoreApi,
  type SpaceRuntimeOverlay,
  SpaceGraphCompiler,
  SpaceGraphSnapshotSchema,
  SpaceGraphSnapshotStore,
  SpaceProjectionQueryService,
  SpaceRuntimeOverlaySchema,
  SpaceRuntimeOverlayService,
  SpaceViewMaterializer,
} from "#outer/spaces/runtime-graph/services"
import {
  type ProjectionData,
  buildProjectionData,
  projectionSpaceId,
  resolveProjectionRuntime,
} from "#outer/spaces/services/space-projection-data"
import {
  SpaceProjectionDataCache,
  spaceProjectionDataCacheLayer,
} from "#outer/spaces/services/space-projection-data-cache"
import {
  runtimeBindingAccessRoots,
  runtimeBindingRegistryService,
  runtimeBindingSelectedExecutionSurfaceServiceId,
  runtimeBindingSelectedServiceIds,
  runtimeBindingServiceEnabled,
  runtimeBindingServiceFacetDemands,
  runtimeBindingServiceGloballyActive,
  runtimeBindingServiceSettings,
  runtimeBindingSpaces,
} from "#outer/spaces/services/space-projection/bindings"
import {
  composerEnabledProviderIds,
  composerProviderContext,
  projectComposerCommandEntries,
  projectComposerFolderEntries,
} from "#outer/spaces/services/space-projection/composer"
import {
  internalModelCatalogFor,
  processorCompatibilityForSpace,
} from "#outer/spaces/services/space-projection/models"
import { makeSpaceViewMaterializer } from "#outer/spaces/services/space-view-materializer"
import {
  projectPersonalRootTree,
  SpaceMountProjectionError,
} from "#outer/spaces/space-mount-projection"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import { rootForRuntimeIdentity } from "#outer/roots/runtime-identity"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import {
  type ComposerProviderContext,
  type ComposerProviderQueryInput,
  type ComposerQueryInput,
  type ComposerSourceDescriptor,
  type SpaceModelCatalogInput,
  type SpaceOperationContext,
  type SpaceProviderRuntimeBindingsInput,
  type SpaceServiceFacetDemandInput,
  ComposerProviderQueryResultSchema,
  ComposerSourceContributionSchema,
  SpaceRulesPoliciesSchema,
  SpaceProjectionService,
  type SpaceProjectionServiceApi,
} from "@outer/gate"
import { SpaceFolderSpaceIdSchema } from "@outer/gate/contracts/space-folders"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { Path } from "effect/Path"

export function composerStorage(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const roots = outerRuntimeRoots(path)
    const storage = yield* pluginStoragePaths({
      path,
      dataRoot: roots.dataRoot,
      personId: input.personId,
      pluginId: input.pluginId,
    })
    return storage
  })
}

export function composerAvailableCommands(input: {
  readonly spaceSlug: string
  readonly threadId: string | null
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const commandProvider = yield* CommandProviderRegistry
    const commandProjection = yield* CommandSurfaceProjectionService
    const sourceThread = input.threadId
      ? yield* rootForRuntimeIdentity({
          rootId: input.threadId,
          personId: input.personId,
          spaceId: Option.getOrElse(
            yield* standingSpaceIdOf(input.personId, input.spaceSlug),
            () => input.spaceSlug,
          ),
        })
      : null
    const hasTranscriptHistory =
      sourceThread !== null
        ? yield* threadHasConversationHistory({
            rootId: sourceThread.root.rootId,
            personId: input.personId,
          })
        : false
    const commands = yield* commandProvider.list({
      personId: input.personId,
      spaceSlug: input.spaceSlug,
    })
    const projected = yield* commandProjection.project({
      commands,
      surface: "prompt",
      hasThread: sourceThread !== null,
      hasTranscriptHistory,
    })
    return projected
  })
}

export function composerPluginSources(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
  readonly personId: string
  readonly context: ComposerProviderContext
}) {
  const enabledProviderIds = composerEnabledProviderIds(
    input.data,
    input.spaceSlug,
  )
  const candidates = input.data.activePluginRuntimeSources.flatMap((source) =>
    sourceProviderCapabilities(source, "composer_source").map((capability) => ({
      source,
      capability,
    })),
  )
  return Effect.forEach(candidates, ({ source, capability }) =>
    Effect.gen(function* () {
      const contribution = yield* Schema.decodeUnknownEffect(
        ComposerSourceContributionSchema,
        { onExcessProperty: "error" },
      )(capability)
      if (!enabledProviderIds.has(contribution.providerId)) return null
      const optional: {
        -readonly [Field in
          | "description"
          | "placeholder"]?: ComposerSourceDescriptor[Field]
      } = {}
      if (contribution.description !== undefined)
        optional.description = contribution.description
      if (contribution.placeholder !== undefined)
        optional.placeholder = contribution.placeholder
      const descriptor = yield* decodeComposerSourceDescriptor({
        schemaVersion: contribution.schemaVersion,
        sourceId: contribution.sourceId,
        label: contribution.label,
        ...optional,
        sectionId: contribution.sectionId,
        order: contribution.order,
      })
      const scope: ServiceRuntimeScopeInput =
        contribution.scope === "gateway"
          ? { scope: "gateway" }
          : { scope: "user", personId: input.personId }
      const runtimeSource = {
        descriptor,
        context: input.context,
        query: (queryInput: ComposerProviderQueryInput) =>
          Effect.gen(function* () {
            const storage = yield* composerStorage({
              personId: input.personId,
              pluginId: source.pluginId,
            })
            if (scope.scope === "gateway") {
              const startup = yield* resolveProviderRuntimeTarget({
                source,
                scope,
                target: {
                  kind: "provider",
                  providerId: contribution.providerId,
                },
                context: {
                  pluginId: source.pluginId,
                  personId: input.personId,
                  spaceSlug: input.spaceSlug,
                  serviceSettings: source.serviceSettings,
                  userSettings: source.userSettings,
                  storage,
                },
              })
              if (!startup.ok) {
                return yield* Effect.fail(new Error(startup.error.message))
              }
            }
            const response = yield* callProviderOperation({
              source,
              scope,
              target: {
                kind: "provider",
                providerId: contribution.providerId,
              },
              operation: "query",
              serviceInput: queryInput,
              context: {
                pluginId: source.pluginId,
                personId: input.personId,
                spaceSlug: input.spaceSlug,
                serviceSettings: source.serviceSettings,
                userSettings: source.userSettings,
                storage,
              },
            })
            if (!response.ok) {
              return yield* Effect.fail(new Error(response.error.message))
            }
            return yield* Schema.decodeUnknownEffect(
              ComposerProviderQueryResultSchema,
              { onExcessProperty: "error" },
            )(response.result)
          }),
      }
      return runtimeSource
    }),
  ).pipe(Effect.map((sources) => sources.filter((source) => source !== null)))
}

export function composerCommandSource(input: {
  readonly context: ComposerRuntimeSource["context"]
  readonly spaceSlug: string
  readonly threadId: string | null
  readonly personId: string
}) {
  const descriptor = {
    schemaVersion: 1,
    sourceId: "commands",
    label: "Commands",
    description: "Run an available command.",
    placeholder: "Search commands",
    sectionId: "add",
    order: 40,
  } satisfies ComposerSourceDescriptor
  return {
    descriptor,
    context: input.context,
    query: (queryInput: ComposerProviderQueryInput) =>
      Effect.gen(function* () {
        const commands = yield* composerAvailableCommands(input)
        return yield* projectComposerCommandEntries({
          query: queryInput,
          commands,
        })
      }),
  }
}

export function composerFolderSource(input: {
  readonly context: ComposerRuntimeSource["context"]
  readonly spaceSlug: string
  readonly personId: string
}) {
  return {
    descriptor: {
      schemaVersion: 1,
      sourceId: "space-folders",
      label: "Folders",
      description: "Target registered Space Folders.",
      placeholder: "Search Folders",
      sectionId: "folders",
      order: 10,
    } satisfies ComposerSourceDescriptor,
    context: input.context,
    query: (queryInput: ComposerProviderQueryInput) =>
      Effect.gen(function* () {
        const repository = yield* Effect.serviceOption(SpaceFolderRepository)
        if (Option.isNone(repository)) return { entries: [] }
        const actor = personRef(input.personId)
        const spaces = yield* OuterSpacesRepository
        const space = yield* spaces.getUserSpace(actor, input.spaceSlug)
        if (!space) return { entries: [] }
        const folders = yield* repository.value.list(actor, {
          spaceId: yield* Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(
            space.id,
          ),
        })
        return yield* projectComposerFolderEntries({
          query: queryInput,
          folders,
        })
      }),
  }
}

function bindComposerSource<E, R>(source: {
  readonly descriptor: ComposerSourceDescriptor
  readonly context: ComposerProviderContext
  readonly query: (
    input: ComposerProviderQueryInput,
  ) => Effect.Effect<
    Schema.Schema.Type<typeof ComposerProviderQueryResultSchema>,
    E,
    R
  >
}) {
  return Effect.gen(function* () {
    const services = yield* Effect.context<R>()
    const bound: ComposerRuntimeSource = {
      descriptor: source.descriptor,
      context: source.context,
      query: (input) =>
        source.query(input).pipe(
          Effect.provide(services),
          Effect.mapError((cause) =>
            cause instanceof Error ? cause : new Error(String(cause)),
          ),
        ),
    }
    return bound
  })
}

export function loadComposerSources(
  context: SpaceOperationContext,
  input: ComposerQueryInput,
) {
  return Effect.gen(function* () {
    const runtime = yield* resolveProjectionRuntime(context)
    const data = yield* buildProjectionData(context, runtime)
    const providerContext = yield* composerProviderContext(
      data,
      input.spaceSlug,
    )
    const pluginSources = yield* composerPluginSources({
      data,
      spaceSlug: input.spaceSlug,
      personId: data.personId,
      context: providerContext,
    })
    const folderPath = data.spaceFolderRoots.get(input.spaceSlug)
    const boundPlugins = yield* Effect.forEach(pluginSources, (source) =>
      bindComposerSource(
        folderPath
          ? {
              ...source,
              query: composerQueryOverLeasedSpaceFolder({
                actor: data.ownerPrincipal,
                folder: folderPath,
                query: source.query,
              }),
            }
          : source,
      ),
    )
    const folderSource = yield* bindComposerSource(
      composerFolderSource({
        context: providerContext,
        spaceSlug: input.spaceSlug,
        personId: data.personId,
      }),
    )
    const commandSource = yield* bindComposerSource(
      composerCommandSource({
        context: providerContext,
        spaceSlug: input.spaceSlug,
        threadId: input.threadId ?? null,
        personId: data.personId,
      }),
    )
    return [...boundPlugins, folderSource, commandSource]
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof ComposerRegistryError
        ? cause
        : new ComposerRegistryError({
            code: "registry_unavailable",
            message: cause.message,
          }),
    ),
  )
}

export const outerComposerServicesLayer = makeComposerServicesLayer({
  load: loadComposerSources,
})

export function runtimeOverlayRevision() {
  return Effect.map(
    currentActiveGatewayPluginRuntimeSourcesRevision(),
    (revision) => ({ revision }),
  )
}

export function currentSpaceGraphSnapshot(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
  readonly duringReload?: DuringPluginReload
}) {
  return Effect.gen(function* () {
    const { data, revision } = yield* (yield* SpaceProjectionDataCache).load(
      input.context,
      { duringReload: input.duringReload },
    )
    if (data.personId !== input.context.actingPrincipal.contextIdentityId) {
      return yield* Effect.fail(
        new Error(
          `Space graph snapshot user mismatch: expected "${input.context.actingPrincipal.contextIdentityId}", got "${data.personId}".`,
        ),
      )
    }
    const snapshot = {
      personId: input.context.actingPrincipal.contextIdentityId,
      spaceSlug: input.spaceSlug,
      graphRevision: { revision },
      compiledAtMs: Date.now(),
      data,
    } satisfies SpaceGraphSnapshot
    yield* Schema.decodeUnknownEffect(SpaceGraphSnapshotSchema)(snapshot)
    return snapshot
  })
}

export function currentSpaceRuntimeOverlay(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly snapshot: SpaceGraphSnapshot
}) {
  return Effect.gen(function* () {
    const serviceStatus = yield* OuterServiceStatusRepository
    const statusSpaceId =
      input.spaceSlug === "__all__"
        ? Option.none<string>()
        : yield* standingSpaceIdOf(input.personId, input.spaceSlug)
    const serviceStatuses = Option.isNone(statusSpaceId)
      ? []
      : yield* serviceStatus.listServiceRuntimeStatusesForSpace({
          personId: input.personId,
          spaceId: statusSpaceId.value,
        })
    const runtimeSourceRevision =
      yield* currentActiveGatewayPluginRuntimeSourcesRevision()
    const overlay = {
      personId: input.personId,
      spaceSlug: input.spaceSlug,
      overlayRevision: yield* runtimeOverlayRevision(),
      capturedAtMs: Date.now(),
      runtimeSourceRevision,
      state: {
        activeThreadIdBySpace: input.snapshot.data.activeThreadIdBySpace,
        providerAuthRecords: input.snapshot.data.providerAuthRecords,
        serviceStatuses,
      },
    } satisfies SpaceRuntimeOverlay
    yield* Schema.decodeUnknownEffect(SpaceRuntimeOverlaySchema)(overlay)
    return overlay
  })
}

export function projectionOnlyRuntimeOverlay(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly snapshot: SpaceGraphSnapshot
}) {
  return Effect.gen(function* () {
    const runtimeSourceRevision =
      yield* currentActiveGatewayPluginRuntimeSourcesRevision()
    const overlay = {
      personId: input.personId,
      spaceSlug: input.spaceSlug,
      overlayRevision: yield* runtimeOverlayRevision(),
      capturedAtMs: Date.now(),
      runtimeSourceRevision,
      state: {
        activeThreadIdBySpace: input.snapshot.data.activeThreadIdBySpace,
        providerAuthRecords: input.snapshot.data.providerAuthRecords,
        serviceStatuses: [],
      },
    } satisfies SpaceRuntimeOverlay
    yield* Schema.decodeUnknownEffect(SpaceRuntimeOverlaySchema)(overlay)
    return overlay
  })
}

export function internalProcessorModelCatalog(
  context: SpaceOperationContext,
  spaceSlug: string,
) {
  return Effect.flatMap(
    buildProjectionData(context, undefined, spaceSlug),
    (data) => internalModelCatalogFor(data, spaceSlug),
  )
}

export function accountProcessorModelCatalog(
  context: SpaceOperationContext,
  spaceSlug: string,
) {
  return Effect.gen(function* () {
    const data = yield* buildProjectionData(context, undefined, spaceSlug)
    const catalog = yield* internalModelCatalogFor(data, spaceSlug)
    return {
      processors: processorCompatibilityForSpace(data),
      catalog,
    }
  })
}

export const outerSpaceGraphCompilerLayer = Layer.effect(
  SpaceGraphCompiler,
  Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof currentSpaceGraphSnapshot>>
      >()
    return SpaceGraphCompiler.of({
      compile: (input) =>
        currentSpaceGraphSnapshot(input).pipe(Effect.provide(context)),
    })
  }),
)

export const outerSpaceGraphSnapshotStoreLayer = Layer.effect(
  SpaceGraphSnapshotStore,
  Effect.gen(function* () {
    const compiler = yield* SpaceGraphCompiler
    return SpaceGraphSnapshotStore.of({
      current: compiler.compile,
    })
  }),
).pipe(Layer.provideMerge(outerSpaceGraphCompilerLayer))

export const outerSpaceRuntimeOverlayServiceLayer = Layer.succeed(
  SpaceRuntimeOverlayService,
  SpaceRuntimeOverlayService.of({
    current: currentSpaceRuntimeOverlay,
  }),
)

export const outerSpaceViewMaterializerLayer = Layer.effect(
  SpaceViewMaterializer,
  makeSpaceViewMaterializer,
)

export const outerSpaceRuntimeGraphLayer = Layer.mergeAll(
  outerSpaceGraphCompilerLayer,
  outerSpaceGraphSnapshotStoreLayer,
  outerSpaceRuntimeOverlayServiceLayer,
  outerSpaceViewMaterializerLayer,
).pipe(Layer.provideMerge(spaceProjectionDataCacheLayer))

export function projectAuthenticatedPersonalTree(
  context: SpaceOperationContext,
) {
  return Effect.gen(function* () {
    if (context.actingPrincipal.kind !== "context_identity") {
      return yield* Effect.fail(
        new SpaceMountProjectionError({
          code: "foreign_viewer",
          message:
            "A personal Space tree requires an authenticated context identity.",
        }),
      )
    }
    const mounts = yield* SpaceMountRepository
    const root = yield* mounts
      .loadPersonalRoot(context.actingPrincipal.contextIdentityId)
      .pipe(
        Effect.catchIf(
          (error) => error.code === "not_found",
          () =>
            Effect.fail(
              new SpaceDesignationRefused({
                code: "setup_not_finished",
                message:
                  "Setup is not finished: onboarding has not designated Main, so the person has no Space tree yet.",
              }),
            ),
        ),
      )
    const viewerMounts = yield* mounts.listViewerMounts(context.actingPrincipal)
    return yield* projectPersonalRootTree(root.rootRef, viewerMounts)
  })
}

export function readProjectionGraph<E, R>(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
  readonly snapshots: SpaceGraphSnapshotStoreApi
  readonly overlay: (input: {
    readonly personId: string
    readonly spaceSlug: string
    readonly snapshot: SpaceGraphSnapshot
  }) => Effect.Effect<SpaceRuntimeOverlay, E, R>
  readonly duringReload?: DuringPluginReload
}) {
  return Effect.gen(function* () {
    const personId = input.context.actingPrincipal.contextIdentityId
    const snapshot = yield* input.snapshots.current({
      context: input.context,
      spaceSlug: input.spaceSlug,
      duringReload: input.duringReload,
    })
    const overlay = yield* input.overlay({
      personId,
      spaceSlug: input.spaceSlug,
      snapshot,
    })
    return { snapshot, overlay }
  })
}

export const makeSpaceProjectionQueries = Effect.gen(function* () {
  const snapshots = yield* SpaceGraphSnapshotStore
  const overlays = yield* SpaceRuntimeOverlayService
  const materializer = yield* SpaceViewMaterializer
  const runtimeGraphForSpace = (
    context: SpaceOperationContext,
    spaceSlug: string,
  ) =>
    readProjectionGraph({
      context,
      spaceSlug,
      snapshots,
      overlay: (input) => overlays.current(input),
    })
  const runtimeGraphContext =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof runtimeGraphForSpace>>
    >()
  const capabilities = (context: SpaceOperationContext, spaceSlug: string) =>
    Effect.gen(function* () {
      const graph = yield* readProjectionGraph({
        context,
        spaceSlug,
        snapshots,
        overlay: projectionOnlyRuntimeOverlay,
      })
      return (yield* materializer.capabilities(graph)).value
    })
  const capabilitiesContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof capabilities>>>()
  const composition = (context: SpaceOperationContext, spaceSlug: string) =>
    Effect.gen(function* () {
      const graph = yield* runtimeGraphForSpace(context, spaceSlug)
      return (yield* materializer.composition({ ...graph, spaceSlug })).value
    })
  const compositionContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof composition>>>()
  const get = (context: SpaceOperationContext, spaceSlug: string) =>
    Effect.gen(function* () {
      const graph = yield* readProjectionGraph({
        context,
        spaceSlug,
        snapshots,
        overlay: projectionOnlyRuntimeOverlay,
      })
      return (yield* materializer.get({ ...graph, spaceSlug })).value
    })
  const getContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof get>>>()
  const list = (context: SpaceOperationContext) =>
    Effect.gen(function* () {
      const graph = yield* readProjectionGraph({
        context,
        spaceSlug: "__all__",
        snapshots,
        overlay: projectionOnlyRuntimeOverlay,
        duringReload: "use_latest",
      })
      const listed = (yield* materializer.list(graph)).value
      return {
        ...listed,
        spaces: listed.spaces.filter((space) => !isAccountSpace(space)),
      }
    })
  const listContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof list>>>()
  return {
    get: (context: SpaceOperationContext, spaceSlug: string) =>
      get(context, spaceSlug).pipe(Effect.provide(getContext)),
    list: (context: SpaceOperationContext) =>
      list(context).pipe(Effect.provide(listContext)),
    promptContextProjection: (
      context: SpaceOperationContext,
      spaceSlug: string,
    ) =>
      Effect.gen(function* () {
        const graph = yield* readProjectionGraph({
          context,
          spaceSlug,
          snapshots,
          overlay: projectionOnlyRuntimeOverlay,
        })
        const base = (yield* materializer.promptContext(graph)).value
        return yield* Effect.gen(function* () {
          const spaceId = base.space?.id
          if (spaceId === undefined)
            return yield* Effect.fail(
              new Error(
                "Execution selection requires a current Space identity.",
              ),
            )
          const resolvedRules = yield* (yield* SpaceRulesStore)
            .current(spaceId)
            .pipe(
              Effect.match({
                onFailure: (error) => ({
                  state: "unavailable" as const,
                  reason:
                    error.code === "space_missing" ||
                    error.code === "rules_missing"
                      ? ("rules_missing" as const)
                      : error.code === "rules_invalid"
                        ? ("rules_invalid" as const)
                        : ("rules_unreadable" as const),
                }),
                onSuccess: (view) => ({
                  state: "available" as const,
                  rulesVersionId: spaceRulesIdentityOf(view.pin),
                }),
              }),
            )
          if (resolvedRules.state === "unavailable")
            return { ...base, executionSelectionPolicy: resolvedRules }
          const runtimeContexts = yield* SpaceRuntimeContextMap
          const runtimeContext = yield* runtimeContexts.resolve({
            personId: context.actingPrincipal.contextIdentityId,
            spaceId,
          })
          const captureInput = {
            spaceId,
            rulesVersionId: resolvedRules.rulesVersionId,
            runtimeContext,
          }
          const policies = yield* Schema.decodeUnknownEffect(
            SpaceRulesPoliciesSchema,
            { onExcessProperty: "error" },
          )(runtimeContext.space.space.manifest.policies ?? {})
          const catalog = yield* captureSpaceExecutionCatalog(captureInput)
          const spaceDefault = yield* spaceDefaultExecution({
            defaults: policies.executionDefaults,
            catalog,
          }).pipe(
            Effect.match({
              onSuccess: (execution) => ({
                state: "available" as const,
                execution,
              }),
              onFailure: (error) => ({
                state: "unavailable" as const,
                reason:
                  error.code === "default_unavailable"
                    ? ("default_unavailable" as const)
                    : ("no_connected_processor" as const),
              }),
            }),
          )
          return {
            ...base,
            executionSelectionPolicy: {
              state: "available" as const,
              admission: "compatibility_only" as const,
              catalog,
              spaceDefault,
            },
          }
        })
      }),
    capabilities: (context: SpaceOperationContext, spaceSlug: string) =>
      capabilities(context, spaceSlug).pipe(
        Effect.provide(capabilitiesContext),
      ),
    composition: (context: SpaceOperationContext, spaceSlug: string) =>
      composition(context, spaceSlug).pipe(Effect.provide(compositionContext)),
    providerRuntimeBindings: (
      context: SpaceOperationContext,
      input: SpaceProviderRuntimeBindingsInput,
    ) =>
      Effect.gen(function* () {
        const providerIds = [...new Set(input.providerIds)]
        if (providerIds.length === 0) return { providers: [] }
        const graph = yield* runtimeGraphForSpace(
          context,
          "__runtime_bindings__",
        )
        const data = graph.snapshot.data
        const spaces = runtimeBindingSpaces(data)
        return {
          providers: providerIds.map((serviceId) => ({
            providerId: serviceId,
            spaces: spaces.map((space) => {
              const registryService = runtimeBindingRegistryService(
                data,
                serviceId,
              )
              const selectedIds = runtimeBindingSelectedServiceIds(data, space)
              const selectedExecutionSurfaceServiceId =
                runtimeBindingSelectedExecutionSurfaceServiceId({
                  data,
                  space,
                })
              const bindingState = data.bindingStates.get(
                spaceBindingKey(projectionSpaceId(data, space.slug), serviceId),
              )
              const globallyActive = runtimeBindingServiceGloballyActive({
                data,
                serviceId,
                registryService,
              })
              return {
                spaceSlug: space.slug,
                enabled: runtimeBindingServiceEnabled({
                  baseEnabled:
                    bindingState ??
                    (selectedIds.has(serviceId) && globallyActive),
                  registryService,
                  selectedExecutionSurfaceServiceId,
                  serviceId,
                }),
                settings:
                  runtimeBindingServiceSettings({
                    data,
                    spaceSlug: space.slug,
                    serviceId,
                    registryService,
                  }) ?? null,
                accessRoots: runtimeBindingAccessRoots(space),
              }
            }),
          })),
        }
      }).pipe(Effect.provide(runtimeGraphContext)),
    serviceFacetDemand: (
      context: SpaceOperationContext,
      input: SpaceServiceFacetDemandInput,
    ) =>
      Effect.gen(function* () {
        const graph = yield* runtimeGraphForSpace(
          context,
          input.spaceSlug ?? "__runtime_bindings__",
        )
        const data = graph.snapshot.data
        return {
          demands: yield* runtimeBindingServiceFacetDemands(data, {
            serviceIds: input.serviceIds,
            facetTypes: input.facetTypes,
            lifecycleScopes: input.lifecycleScopes,
            spaceSlug: input.spaceSlug,
          }),
        }
      }),
  }
})

export const outerSpaceProjectionRuntimeLayer = Layer.effectContext(
  Effect.gen(function* () {
    const snapshots = yield* SpaceGraphSnapshotStore
    const overlays = yield* SpaceRuntimeOverlayService
    const materializer = yield* SpaceViewMaterializer

    const queries = yield* makeSpaceProjectionQueries
    const runtimeGraphForSpace = (
      context: SpaceOperationContext,
      spaceSlug: string,
      options: {
        readonly includeRuntimeOverlay?: boolean
      } = {},
    ) =>
      readProjectionGraph({
        context,
        spaceSlug,
        snapshots,
        overlay:
          options.includeRuntimeOverlay === false
            ? projectionOnlyRuntimeOverlay
            : (input) => overlays.current(input),
      })
    const modelCatalog = (
      context: SpaceOperationContext,
      input: SpaceModelCatalogInput,
    ) => {
      const spaceSlug = stringField(input, "spaceSlug", "main")
      return Effect.gen(function* () {
        const graph = yield* runtimeGraphForSpace(context, spaceSlug, {
          includeRuntimeOverlay: false,
        })
        return (yield* materializer.modelCatalog({
          ...graph,
          modelCatalogInput: input,
        })).value
      })
    }
    const modelCatalogContext =
      yield* Effect.context<Effect.Services<ReturnType<typeof modelCatalog>>>()
    const listMcpTaskServers = (
      context: SpaceOperationContext,
      spaceSlug: string,
    ) =>
      Effect.gen(function* () {
        const graph = yield* runtimeGraphForSpace(context, spaceSlug)
        return (yield* materializer.mcpServers({ ...graph, spaceSlug })).value
      })
    const listMcpTaskCapabilities = (
      context: SpaceOperationContext,
      spaceSlug: string,
    ) =>
      Effect.gen(function* () {
        const graph = yield* runtimeGraphForSpace(context, spaceSlug)
        return (yield* materializer.mcpCapabilities({ ...graph, spaceSlug }))
          .value
      })
    const facadeServices =
      yield* capturedServices<
        Exclude<
          Effect.Services<
            ReturnType<
              | typeof queries.promptContextProjection
              | typeof queries.serviceFacetDemand
              | typeof listMcpTaskServers
              | typeof listMcpTaskCapabilities
            >
          >,
          SpaceProjectionService
        >
      >()

    const facade: SpaceProjectionServiceApi = SpaceProjectionService.of({
      ...queries,
      list: queries.list,
      get: queries.get,
      modelCatalog: (context, input) =>
        modelCatalog(context, input).pipe(Effect.provide(modelCatalogContext)),
      promptContextProjection: (context, spaceSlug) =>
        queries
          .promptContextProjection(context, spaceSlug)
          .pipe(
            Effect.provideService(SpaceProjectionService, facade),
            Effect.provide(facadeServices),
          ),
      serviceFacetDemand: (context, input) =>
        queries
          .serviceFacetDemand(context, input)
          .pipe(Effect.provide(facadeServices)),
      listMcpTaskServers: (context, spaceSlug) =>
        listMcpTaskServers(context, spaceSlug).pipe(
          Effect.provide(facadeServices),
        ),
      listMcpTaskCapabilities: (context, spaceSlug) =>
        listMcpTaskCapabilities(context, spaceSlug).pipe(
          Effect.provide(facadeServices),
        ),
    })
    return Context.make(SpaceProjectionService, facade).pipe(
      Context.add(SpaceProjectionQueryService, queries),
    )
  }),
)
