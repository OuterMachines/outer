import { projectionSpaceId } from "#outer/spaces/services/space-projection-data"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import { stringField } from "#outer/gateway/http/fields"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  type SpaceGraphSnapshot,
  type SpaceMaterializedView,
  type SpaceRuntimeOverlay,
  SpaceMaterializedViewSchema,
} from "#outer/spaces/runtime-graph/services"
import {
  listSkills,
  mcpServersForSpace,
  spaceCapabilitiesForProjectionData,
} from "#outer/spaces/services/space-projection-loaders"
import { projectSpaceComposition } from "#outer/spaces/services/space-projection/assembly"
import {
  allSpaces,
  listedSpaces,
} from "#outer/spaces/services/space-projection/space"
import {
  mcpServerEnabledForSpace,
  runtimeMcpServerResponse,
  spaceMcpServerResponse,
  withCollectiveSpaceRules,
} from "#outer/spaces/services/space-projection/mcp"
import { modelCatalogFor } from "#outer/spaces/services/space-projection/models"
import { spaceWithResolvedSandboxForProjectionData } from "#outer/spaces/services/space-projection/folders"
import {
  type SpaceCapabilitiesResult,
  type SpaceCompositionResult,
  type SpaceListResult,
  type SpaceMcpTaskCapabilitiesResult,
  type SpaceMcpTaskServersResult,
  type SpaceModelCatalogInput,
  type SpaceModelCatalogResult,
  type SpacePromptContextProjectionResult,
  type SpaceResult,
  SpaceCapabilitiesResultSchema,
  SpaceCompositionResultSchema,
  SpaceListResultSchema,
  SpaceMcpTaskCapabilitiesResultSchema,
  SpaceMcpTaskServersResultSchema,
  SpaceModelCatalogResultSchema,
  SpacePromptContextBaseProjectionSchema,
  SpaceResultSchema,
} from "@outer/gate"
import { Deferred, Effect, Exit, Schema, SchemaIssue } from "effect"

export const makeSpaceViewMaterializer = Effect.sync(() => {
  const makeViewCache = <A, E>() => ({
    views: new Map<string, SpaceMaterializedView<A>>(),
    inflight: new Map<
      string,
      Deferred.Deferred<SpaceMaterializedView<A>, E | Schema.SchemaError>
    >(),
  })
  const listCache = makeViewCache<SpaceListResult, never>()
  const getCache = makeViewCache<SpaceResult, never>()
  const modelCatalogCache = makeViewCache<
    SpaceModelCatalogResult,
    Effect.Error<ReturnType<typeof modelCatalogFor>>
  >()
  const promptContextCache = makeViewCache<
    Omit<SpacePromptContextProjectionResult, "executionSelectionPolicy">,
    Effect.Error<ReturnType<typeof promptContextProjectionFromGraph>>
  >()
  const capabilitiesCache = makeViewCache<
    SpaceCapabilitiesResult,
    Effect.Error<ReturnType<typeof promptContextProjectionFromGraph>>
  >()
  const compositionCache = makeViewCache<
    SpaceCompositionResult,
    Effect.Error<ReturnType<typeof compositionFromGraph>>
  >()
  const mcpServersCache = makeViewCache<
    SpaceMcpTaskServersResult,
    Effect.Error<ReturnType<typeof mcpServersFromGraph>>
  >()
  const mcpCapabilitiesCache = makeViewCache<
    SpaceMcpTaskCapabilitiesResult,
    Effect.Error<ReturnType<typeof mcpCapabilitiesFromGraph>>
  >()
  const cachedView = <A, E, R>(input: {
    readonly cache: ReturnType<typeof makeViewCache<A, E>>
    readonly snapshot: SpaceGraphSnapshot
    readonly overlay: SpaceRuntimeOverlay
    readonly viewKind: string
    readonly valueSchema: Schema.Decoder<A>
    readonly build: () => Effect.Effect<A, E, R>
  }) =>
    Effect.gen(function* () {
      const key = materializedViewCacheKey(input)
      const currentView = Schema.is(
        Schema.Struct({
          ...SpaceMaterializedViewSchema.fields,
          value: input.valueSchema,
        }),
      )
      const requireCurrentView = Effect.filterOrFail(
        currentView,
        () =>
          new Schema.SchemaError(
            new SchemaIssue.InvalidValue({
              message: `Cached ${input.viewKind} does not match its projection contract.`,
            }),
          ),
      )
      const live =
        input.viewKind === "mcp-servers" ||
        input.viewKind === "mcp-capabilities"
      const cached = live ? undefined : input.cache.views.get(key)
      if (cached) {
        return yield* Effect.succeed(cached).pipe(requireCurrentView)
      }
      const inflight = live ? undefined : input.cache.inflight.get(key)
      if (inflight) {
        return yield* Deferred.await(inflight).pipe(requireCurrentView)
      }
      const deferred = yield* Deferred.make<
        SpaceMaterializedView<A>,
        E | Schema.SchemaError
      >()
      input.cache.inflight.set(key, deferred)
      const exit = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const exit = yield* Effect.exit(
            Effect.gen(function* () {
              const value = yield* input.build()
              const view = yield* materializedView({
                snapshot: input.snapshot,
                overlay: input.overlay,
                viewKind: input.viewKind,
                value,
              })
              if (!live) input.cache.views.set(key, view)
              if (input.cache.views.size > 256)
                input.cache.views.delete(input.cache.views.keys().next().value!)
              return view
            }),
          )
          if (input.cache.inflight.get(key) === deferred) {
            input.cache.inflight.delete(key)
          }
          yield* Deferred.done(deferred, exit)
          return exit
        }),
      )
      if (Exit.isSuccess(exit)) return exit.value
      return yield* Effect.failCause(exit.cause)
    })
  return {
    list: ({
      snapshot,
      overlay,
    }: {
      readonly snapshot: SpaceGraphSnapshot
      readonly overlay: SpaceRuntimeOverlay
    }) =>
      cachedView({
        snapshot,
        overlay,
        cache: listCache,
        viewKind: "space-list",
        valueSchema: SpaceListResultSchema,
        build: () =>
          Effect.gen(function* () {
            return {
              spaces: yield* listedSpaces(snapshot.data),
              diagnostics: [],
            }
          }),
      }),
    get: ({
      snapshot,
      overlay,
      spaceSlug,
    }: {
      readonly snapshot: SpaceGraphSnapshot
      readonly overlay: SpaceRuntimeOverlay
      readonly spaceSlug: string
    }) =>
      cachedView({
        snapshot,
        overlay,
        cache: getCache,
        viewKind: "space-get",
        valueSchema: SpaceResultSchema,
        build: () =>
          Effect.gen(function* () {
            const space =
              (yield* allSpaces(snapshot.data)).find(
                (candidate) => candidate.slug === spaceSlug,
              ) ?? null
            if (!space) return { space: null, diagnostics: [] }
            return { space, diagnostics: [] }
          }),
      }),
    modelCatalog: ({
      snapshot,
      overlay,
      modelCatalogInput,
    }: {
      readonly snapshot: SpaceGraphSnapshot
      readonly overlay: SpaceRuntimeOverlay
      readonly modelCatalogInput: SpaceModelCatalogInput
    }) =>
      cachedView({
        snapshot,
        overlay,
        cache: modelCatalogCache,
        viewKind: "model-catalog",
        valueSchema: SpaceModelCatalogResultSchema,
        build: () =>
          modelCatalogFor(
            snapshot.data,
            stringField(modelCatalogInput, "spaceSlug", snapshot.spaceSlug),
          ),
      }),
    promptContext: ({
      snapshot,
      overlay,
    }: {
      readonly snapshot: SpaceGraphSnapshot
      readonly overlay: SpaceRuntimeOverlay
    }) =>
      cachedView({
        snapshot,
        overlay,
        cache: promptContextCache,
        viewKind: "prompt-context",
        valueSchema: SpacePromptContextBaseProjectionSchema,
        build: () => promptContextProjectionFromGraph({ snapshot, overlay }),
      }),
    capabilities: ({
      snapshot,
      overlay,
    }: {
      readonly snapshot: SpaceGraphSnapshot
      readonly overlay: SpaceRuntimeOverlay
    }) =>
      cachedView({
        snapshot,
        overlay,
        cache: capabilitiesCache,
        viewKind: "capabilities",
        valueSchema: SpaceCapabilitiesResultSchema,
        build: () =>
          cachedView({
            snapshot,
            overlay,
            cache: promptContextCache,
            viewKind: "prompt-context",
            valueSchema: SpacePromptContextBaseProjectionSchema,
            build: () =>
              promptContextProjectionFromGraph({ snapshot, overlay }),
          }).pipe(Effect.map((view) => view.value.capabilities)),
      }),
    composition: ({
      snapshot,
      overlay,
      spaceSlug,
    }: {
      readonly snapshot: SpaceGraphSnapshot
      readonly overlay: SpaceRuntimeOverlay
      readonly spaceSlug: string
    }) =>
      cachedView({
        snapshot,
        overlay,
        cache: compositionCache,
        viewKind: "services",
        valueSchema: SpaceCompositionResultSchema,
        build: () => compositionFromGraph({ snapshot, overlay, spaceSlug }),
      }),
    mcpServers: ({
      snapshot,
      overlay,
      spaceSlug,
    }: {
      readonly snapshot: SpaceGraphSnapshot
      readonly overlay: SpaceRuntimeOverlay
      readonly spaceSlug: string
    }) =>
      cachedView({
        snapshot,
        overlay,
        cache: mcpServersCache,
        viewKind: "mcp-servers",
        valueSchema: SpaceMcpTaskServersResultSchema,
        build: () => mcpServersFromGraph({ snapshot, overlay, spaceSlug }),
      }),
    mcpCapabilities: ({
      snapshot,
      overlay,
      spaceSlug,
    }: {
      readonly snapshot: SpaceGraphSnapshot
      readonly overlay: SpaceRuntimeOverlay
      readonly spaceSlug: string
    }) =>
      cachedView({
        snapshot,
        overlay,
        cache: mcpCapabilitiesCache,
        viewKind: "mcp-capabilities",
        valueSchema: SpaceMcpTaskCapabilitiesResultSchema,
        build: () => mcpCapabilitiesFromGraph({ snapshot, overlay, spaceSlug }),
      }),
  }
})

function materializedViewCacheKey(input: {
  readonly snapshot: SpaceGraphSnapshot
  readonly overlay: SpaceRuntimeOverlay
  readonly viewKind: string
}) {
  return [
    input.snapshot.personId,
    input.snapshot.spaceSlug,
    input.viewKind,
    input.snapshot.graphRevision.revision,
    input.overlay.overlayRevision.revision,
    canonicalJson({
      ...input.overlay.state,
      activeThreadIdBySpace: [...input.overlay.state.activeThreadIdBySpace],
    }),
  ].join("\0")
}

function materializedView<A>(input: {
  readonly snapshot: SpaceGraphSnapshot
  readonly overlay: SpaceRuntimeOverlay
  readonly viewKind: string
  readonly value: A
}) {
  return Effect.gen(function* () {
    const view = {
      personId: input.snapshot.personId,
      spaceSlug: input.snapshot.spaceSlug,
      viewKind: input.viewKind,
      graphRevision: input.snapshot.graphRevision,
      overlayRevision: input.overlay.overlayRevision,
      materializedAtMs: Date.now(),
      value: input.value,
    } satisfies SpaceMaterializedView<A>
    yield* Schema.decodeUnknownEffect(SpaceMaterializedViewSchema)(view)
    return view
  })
}

function promptContextProjectionFromGraph(input: {
  readonly snapshot: SpaceGraphSnapshot
  readonly overlay: SpaceRuntimeOverlay
}) {
  return Effect.gen(function* () {
    const data = input.snapshot.data
    const capabilities = yield* spaceCapabilitiesForProjectionData({
      data,
      spaceSlug: input.snapshot.spaceSlug,
      personId: input.snapshot.personId,
    })
    return {
      space: yield* spaceWithResolvedSandboxForProjectionData({
        data,
        spaceSlug: input.snapshot.spaceSlug,
        sandbox: capabilities.sandbox,
      }),
      modelCatalog: yield* modelCatalogFor(data, input.snapshot.spaceSlug),
      capabilities,
    } satisfies Omit<
      SpacePromptContextProjectionResult,
      "executionSelectionPolicy"
    >
  })
}

function compositionFromGraph(input: {
  readonly snapshot: SpaceGraphSnapshot
  readonly overlay: SpaceRuntimeOverlay
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    return yield* projectSpaceComposition({
      data: input.snapshot.data,
      serviceStatuses: input.overlay.state.serviceStatuses,
      spaceSlug: input.spaceSlug,
      preparedSkills: yield* listSkills(input.snapshot.data, input.spaceSlug),
    })
  })
}

function mcpServersFromGraph(input: {
  readonly snapshot: SpaceGraphSnapshot
  readonly overlay: SpaceRuntimeOverlay
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const data = withCollectiveSpaceRules(input.snapshot.data, input.spaceSlug)
    const personId = input.snapshot.personId
    const mcpServers = yield* mcpServersForSpace(data, input.spaceSlug)
    const visibleMcpServers = mcpServers.filter(
      (server) => server.hidden !== true,
    )
    const statusesByServerId = new Map(
      (yield* (yield* OuterMcpRuntime).listStatuses({
        personId,
        spaceId: projectionSpaceId(data, input.spaceSlug),
      })).map((status) => [status.serverId, status]),
    )
    return {
      personId,
      spaceSlug: input.spaceSlug,
      mcpServers: yield* Effect.forEach(visibleMcpServers, (server) =>
        spaceMcpServerResponse({
          data,
          spaceSlug: input.spaceSlug,
          server,
          status: statusesByServerId.get(server.serverId),
        }),
      ),
    }
  })
}

function mcpCapabilitiesFromGraph(input: {
  readonly snapshot: SpaceGraphSnapshot
  readonly overlay: SpaceRuntimeOverlay
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const data = withCollectiveSpaceRules(input.snapshot.data, input.spaceSlug)
    const personId = input.snapshot.personId
    const toolProviders = yield* OuterAppToolProviderRegistry
    const appServers = yield* toolProviders.listServers({
      personId,
      spaceSlug: input.spaceSlug,
    })
    const enabledMcpServers = yield* Effect.forEach(
      yield* mcpServersForSpace(data, input.spaceSlug),
      (server) =>
        mcpServerEnabledForSpace({
          data,
          spaceSlug: input.spaceSlug,
          server,
        }).pipe(Effect.map((enabled) => ({ ...server, enabled }))),
    )
    const statusesByServerId = new Map(
      (yield* (yield* OuterMcpRuntime).listStatuses({
        personId,
        spaceId: projectionSpaceId(data, input.spaceSlug),
      })).map((status) => [status.serverId, status]),
    )
    const servers = [
      ...enabledMcpServers
        .filter((server) => server.enabled)
        .map((server) =>
          runtimeMcpServerResponse(
            server,
            statusesByServerId.get(server.serverId),
          ),
        )
        .filter((server) => server.runtimeState === "ready"),
      ...appServers,
    ]
    return {
      spaceSlug: input.spaceSlug,
      tools: servers.flatMap((server) => server.capabilities.tools),
      resources: servers.flatMap((server) => server.capabilities.resources),
      prompts: servers.flatMap((server) => server.capabilities.prompts),
    }
  })
}
