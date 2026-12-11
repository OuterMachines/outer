import { archivedSpaceIds } from "#outer/spaces/space-archive"
import { spaceBindingKey } from "#outer/spaces/binding-key"
import type {
  GatewayMcpServerRecord,
  GatewayProviderAuthRecord,
  RuntimeUserSpaceRecord,
} from "#outer/gateway/http/types"
import { type GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  type DuringPluginReload,
  listActiveGatewayPluginRuntimeSourcesForUser,
} from "#outer/plugins/plugin-sources"
import {
  ActiveGatewayPluginRuntimeSourcesRevisionService,
  pluginRuntimeSourceRevisionFromRuntimeInventoryRevision,
} from "#outer/plugins/source-revision"
import { anySpaceProjectionRevision } from "#outer/spaces/services/space-projection-cache"
import { OuterMcpRepository } from "#outer/mcp/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { activeRuntimePlanForUser } from "#outer/runtime/effective-plan"
import {
  OuterSpacesRepository,
  type SpaceBindingRecord,
} from "#outer/spaces/repository"
import {
  type OuterServiceDescriptor,
  OuterServiceRegistry,
} from "#outer/spaces/services/service-registry"
import { listSpaceRules, type SpaceRulesView } from "#outer/spaces/space-rules"
import { defaultRootUnder } from "#outer/spaces/default-root"
import { OuterUsersRepository } from "#outer/users/repository"
import { listActiveDistributionProviderAuthDefinitionsForUser } from "#outer/users/services/provider-auth-catalog"
import type { PluginModelAccessProviderDefinition } from "@outer/authoring"
import type { GatewayRuntimePlan, SpaceOperationContext } from "@outer/gate"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import { Cause, Data, Deferred, Duration, Effect, Exit, Option } from "effect"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import {
  discoverProcessorModels,
  type DiscoveredProcessorModels,
} from "#outer/spaces/services/processor-model-discovery"

export class ProjectionRuntimeInTransaction extends Data.TaggedError(
  "ProjectionRuntimeInTransaction",
)<{
  readonly message: string
}> {}

export const requireProjectionRuntimeOutsideTransaction = Effect.gen(
  function* () {
    if (Option.isSome(yield* SqliteTransactionContext))
      return yield* new ProjectionRuntimeInTransaction({
        message:
          "Resolve the projection's runtime and folder roots before entering a database transaction.",
      })
    return yield* Effect.void
  },
)

const PROJECTION_DATA_CONCURRENCY = 4

export type ProjectionData = {
  readonly processorModelCatalogs?: DiscoveredProcessorModels
  readonly plan: GatewayRuntimePlan
  readonly personId: string
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly userSpaces: ReadonlyArray<RuntimeUserSpaceRecord>
  readonly joinedSpaces: ReadonlyArray<RuntimeUserSpaceRecord>
  readonly joinedSpaceRules: ReadonlyArray<SpaceRulesView>
  readonly archivedSpaceIds: ReadonlyArray<string>
  readonly spaceRules: ReadonlyArray<SpaceRulesView>
  readonly spaceBindings: ReadonlyArray<SpaceBindingRecord>
  readonly bindingStates: ReadonlyMap<string, boolean>
  readonly settingsBindings: ReadonlyMap<
    string,
    SpaceBindingRecord["settings"] | null
  >
  readonly activePluginRuntimeSources: ReadonlyArray<GatewayPluginRuntimeSource>
  readonly serviceRegistryDescriptors: ReadonlyArray<OuterServiceDescriptor>
  readonly mcpServers: ReadonlyArray<GatewayMcpServerRecord>
  readonly activeThreadIdBySpace: ReadonlyMap<string, string>
  /** Declared schedules joined with their durable activation facts. */
  readonly providerDefinitions: ProjectedProviderDefinitions
  readonly providerAuthRecords: ReadonlyArray<GatewayProviderAuthRecord>
  readonly spaceFolderRoots: ReadonlyMap<string, ProjectedSpaceFolder>
}

type ProjectedProviderDefinitions = Effect.Effect<
  ReadonlyArray<PluginModelAccessProviderDefinition>,
  Effect.Error<
    ReturnType<typeof listActiveDistributionProviderAuthDefinitionsForUser>
  >,
  Effect.Services<
    ReturnType<typeof listActiveDistributionProviderAuthDefinitionsForUser>
  >
>

export type ProjectedSpaceFolder = {
  readonly spaceId: string
  readonly root: string
}

export function projectionSpaceId(
  data: {
    readonly userSpaces: ReadonlyArray<{
      readonly id: string
      readonly slug: string
    }>
  },
  spaceSlug: string,
): string {
  return (
    data.userSpaces.find((space) => space.slug === spaceSlug)?.id ?? spaceSlug
  )
}

function activeProjectionBindings(
  bindings: ReadonlyArray<SpaceBindingRecord>,
): ReadonlyArray<SpaceBindingRecord> {
  return bindings.filter(
    (binding) =>
      binding.kind === "provider_selection" ||
      binding.kind === "contribution" ||
      binding.kind === "skill" ||
      binding.kind === "tool",
  )
}

function projectionBindingEnabledMap(
  bindings: ReadonlyArray<SpaceBindingRecord>,
): ReadonlyMap<string, boolean> {
  return new Map(
    bindings.map((binding) => [
      spaceBindingKey(binding.spaceId, binding.itemId),
      binding.enabled,
    ]),
  )
}

function projectionBindingSettingsMap(
  bindings: ReadonlyArray<SpaceBindingRecord>,
): ReadonlyMap<string, SpaceBindingRecord["settings"] | null> {
  return new Map(
    bindings.flatMap((binding) =>
      Object.hasOwn(binding, "settings")
        ? [
            [
              spaceBindingKey(binding.spaceId, binding.itemId),
              binding.settings ?? null,
            ] as const,
          ]
        : [],
    ),
  )
}

export type ProjectionRuntimeResolution = {
  readonly processorModelCatalogs?: DiscoveredProcessorModels
  readonly plan: Effect.Success<ReturnType<typeof activeRuntimePlanForUser>>
  readonly activePluginRuntimeSources: Effect.Success<
    ReturnType<typeof listActiveGatewayPluginRuntimeSourcesForUser>
  >
  readonly spaceFolderRoots: ReadonlyMap<string, ProjectedSpaceFolder>
}

function projectedSpaceFolderRoots(input: {
  readonly context: SpaceOperationContext
  readonly plan: GatewayRuntimePlan
  readonly spaceSlug: string | undefined
}) {
  return Effect.gen(function* () {
    const resourceRuntime = yield* SpaceFolderRuntimeService
    const ownerPrincipal = input.context.actingPrincipal
    const userSpaces = yield* (yield* OuterSpacesRepository).listUserSpaces(
      ownerPrincipal,
    )
    const explicitSlugs = new Set(
      userSpaces
        .filter((space) => space.workingDirectory?.trim())
        .map((space) => space.slug),
    )
    const spaceIdsBySlug = new Map<string, string>([
      ...input.plan.spaceModules.map(
        (module) => [module.space.slug, module.space.id] as const,
      ),
      ...userSpaces.map((space) => [space.slug, space.id] as const),
    ])
    const spaceFolderEntries = yield* Effect.forEach(
      [...spaceIdsBySlug].filter(
        ([spaceSlug]) =>
          !explicitSlugs.has(spaceSlug) &&
          (input.spaceSlug === undefined || spaceSlug === input.spaceSlug),
      ),
      ([spaceSlug, spaceId]) =>
        resourceRuntime.spaceFolderRoot(ownerPrincipal, spaceId).pipe(
          Effect.map((root) => [[spaceSlug, { spaceId, root }] as const]),
          Effect.catchIf(
            (cause) => cause instanceof SpaceFolderError,
            (cause) =>
              (cause.code === "folder_missing"
                ? Effect.logInfo(
                    "The Space folder is not on this computer yet, so it is not projected as an access root.",
                    { spaceSlug, code: cause.code, message: cause.message },
                  )
                : Effect.logWarning(
                    "The Space folder is not projected as an access root.",
                    { spaceSlug, code: cause.code, message: cause.message },
                  )
              ).pipe(Effect.as([])),
          ),
        ),
      { concurrency: PROJECTION_DATA_CONCURRENCY },
    )
    return new Map(spaceFolderEntries.flat())
  })
}

function computeProjectionRuntime(
  context: SpaceOperationContext,
  spaceSlug: string | undefined,
  duringReload: DuringPluginReload,
) {
  return Effect.gen(function* () {
    const [plan, activePluginRuntimeSources] = yield* Effect.all(
      [
        activeRuntimePlanForUser(context.actingPrincipal.contextIdentityId, {
          duringReload,
        }),
        listActiveGatewayPluginRuntimeSourcesForUser(
          context.actingPrincipal.contextIdentityId,
          { duringReload },
        ),
      ] as const,
      { concurrency: 2 },
    )
    const spaceFolderRoots = yield* projectedSpaceFolderRoots({
      context,
      plan,
      spaceSlug,
    })
    const processorModelCatalogs = yield* discoverProcessorModels({
      personId: context.actingPrincipal.contextIdentityId,
      plan,
      sources: activePluginRuntimeSources,
    })
    return {
      plan,
      processorModelCatalogs,
      activePluginRuntimeSources,
      spaceFolderRoots,
    } satisfies ProjectionRuntimeResolution
  })
}

const projectionRuntimesInFlight = new Map<
  string,
  Deferred.Deferred<
    ProjectionRuntimeResolution,
    Effect.Error<ReturnType<typeof computeProjectionRuntime>>
  >
>()

export function resolveProjectionRuntime(
  context: SpaceOperationContext,
  spaceSlug?: string,
  input: { readonly duringReload?: DuringPluginReload } = {},
) {
  return Effect.gen(function* () {
    yield* requireProjectionRuntimeOutsideTransaction
    const duringReload = input.duringReload ?? "wait"
    const sources = yield* Effect.serviceOption(
      ActiveGatewayPluginRuntimeSourcesRevisionService,
    )
    if (Option.isNone(sources))
      return yield* computeProjectionRuntime(context, spaceSlug, duringReload)
    const key = JSON.stringify([
      context.actingPrincipal.contextIdentityId,
      spaceSlug ?? null,
      duringReload,
      anySpaceProjectionRevision(),
      pluginRuntimeSourceRevisionFromRuntimeInventoryRevision(
        yield* sources.value.current,
      ),
    ])
    const inFlight = projectionRuntimesInFlight.get(key)
    if (inFlight !== undefined) return yield* Deferred.await(inFlight)
    const done = yield* Deferred.make<
      ProjectionRuntimeResolution,
      Effect.Error<ReturnType<typeof computeProjectionRuntime>>
    >()
    projectionRuntimesInFlight.set(key, done)
    yield* computeProjectionRuntime(context, spaceSlug, duringReload).pipe(
      Effect.onExit((exit) =>
        Effect.suspend(() => {
          if (projectionRuntimesInFlight.get(key) === done)
            projectionRuntimesInFlight.delete(key)
          return Deferred.done(done, exit)
        }),
      ),
      Effect.forkDetach,
    )
    return yield* Deferred.await(done)
  })
}

export function buildProjectionData(
  context: SpaceOperationContext,
  runtime?: ProjectionRuntimeResolution,
  spaceSlug?: string,
) {
  return Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const mcp = yield* OuterMcpRepository
    const users = yield* OuterUsersRepository
    const serviceRegistry = yield* OuterServiceRegistry
    const personId = context.actingPrincipal.contextIdentityId
    const ownerPrincipal = context.actingPrincipal
    const {
      plan,
      activePluginRuntimeSources,
      spaceFolderRoots,
      processorModelCatalogs,
    } = runtime ?? (yield* resolveProjectionRuntime(context, spaceSlug))
    const inScope = (space: { readonly slug: string }) =>
      spaceSlug === undefined || space.slug === spaceSlug
    const [
      allUserSpaces,
      allJoinedSpaces,
      bindings,
      mcpServers,
      providerAuthRecords,
    ] = yield* Effect.all(
      [
        spaces.listUserSpaces(ownerPrincipal),
        spaces.listJoinedSpaces(ownerPrincipal),
        spaces.listSpaceBindings(ownerPrincipal),
        mcp.listMcpServers({ personId }),
        users.listProviderAuth(personId),
      ] as const,
      { concurrency: PROJECTION_DATA_CONCURRENCY },
    )
    const providerDefinitions: ProjectedProviderDefinitions =
      yield* Effect.cachedWithTTL(
        listActiveDistributionProviderAuthDefinitionsForUser({
          personId,
          pluginRuntimeSources: activePluginRuntimeSources,
        }),
        (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      )
    const userSpaces = allUserSpaces.filter(inScope)
    const joinedSpaces = allJoinedSpaces.filter(inScope)
    const spaceRules = yield* listSpaceRules(userSpaces)
    const joinedSpaceRules = yield* listSpaceRules(joinedSpaces)
    const serviceRegistryDescriptors = yield* serviceRegistry.listDescriptors({
      personId,
      plan,
      activePluginRuntimeSources,
    })
    const activeThreadIdBySpace = new Map<string, string>()
    const spaceSlugs = [
      ...plan.spaceModules
        .map((module) => module.space)
        .filter(inScope)
        .map((space) => space.slug),
      ...userSpaces.map((space) => space.slug),
      ...spaceRules.map((view) => view.spaceSlug),
    ]
    const activeThreadEntries = yield* Effect.forEach(
      [...new Set(spaceSlugs)],
      (spaceSlug) => {
        const view = spaceRules.find((rules) => rules.spaceSlug === spaceSlug)
        return view === undefined
          ? Effect.succeed([spaceSlug, null] as const)
          : defaultRootUnder({
              spaceId: view.spaceId,
              rules: view.rules,
              viewer: personId,
            }).pipe(
              Effect.map(
                (root) =>
                  [
                    spaceSlug,
                    Option.isSome(root) ? root.value.taskId : null,
                  ] as const,
              ),
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.succeed([spaceSlug, null] as const),
              ),
            )
      },
      { concurrency: PROJECTION_DATA_CONCURRENCY },
    )
    for (const [spaceSlug, threadId] of activeThreadEntries) {
      if (threadId) activeThreadIdBySpace.set(spaceSlug, threadId)
    }
    const activeBindings = activeProjectionBindings(bindings)

    return {
      plan,
      personId,
      processorModelCatalogs,
      ownerPrincipal,
      userSpaces,
      joinedSpaces,
      joinedSpaceRules,
      archivedSpaceIds:
        ownerPrincipal.kind === "context_identity"
          ? [...(yield* archivedSpaceIds(ownerPrincipal.contextIdentityId))]
          : [],
      spaceRules,
      spaceBindings: activeBindings,
      bindingStates: projectionBindingEnabledMap(activeBindings),
      settingsBindings: projectionBindingSettingsMap(activeBindings),
      activePluginRuntimeSources,
      serviceRegistryDescriptors,
      mcpServers,
      activeThreadIdBySpace,
      providerDefinitions,
      providerAuthRecords,
      spaceFolderRoots,
    }
  })
}
