import { collectiveConnectionPerson } from "#outer/credentials/provider-credential-catalog"
import { spaceStanding } from "#outer/spaces/space-standing"
import { CollectiveSpaceComposition } from "#outer/collectives/collective-space-composition"
import {
  type GatewayRuntimePlan,
  GatewayRuntimePlanContext,
  type SpaceOperationContext,
  SpaceProjectionService,
} from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { MODEL_DISCOVERY_RETRY_MS } from "@outer/authoring/model-discovery"
import { RuntimeSecretStoreService } from "@outer/services/secret-store"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Schema,
  Scope,
} from "effect"
import { type Path as EffectPath, Path } from "effect/Path"
import { LegacyAuthRemediationService } from "#outer/credentials/legacy-auth-remediation"
import { sha256Hex } from "#outer/crypto/hash"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { accountSignIns } from "#outer/plugins/account-changes"
import { SpaceServiceCatalog } from "#outer/plugins/space-service-catalog"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import {
  ActiveGatewayPluginRuntimeSourcesRevisionService,
  type ActiveGatewayPluginRuntimeSourcesRevisionServiceApi,
  pluginRuntimeSourceRevisionFromRuntimeInventoryRevision,
} from "#outer/plugins/source-revision"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { activeRuntimePlanForUser } from "#outer/runtime/effective-plan"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import type { InternalSpaceModelCatalog } from "#outer/spaces/services/space-projection/contracts"
import { internalModelCatalogForProcessors } from "#outer/spaces/services/space-projection/catalog-for-processors"
import { spaceProjectionRevision } from "#outer/spaces/services/space-projection-cache"
import { internalProcessorModelCatalog } from "#outer/spaces/services/space-projection-lazy-operations"
import { OuterUsersRepository } from "#outer/users/repository"
import { listActiveDistributionProviderAuthDefinitions } from "#outer/users/services/provider-auth-catalog"
import { providerModelMetadata } from "#outer/users/services/provider-model-metadata"
import { listProcessorsInSources } from "#outer/task/invocation/runtime/processor-discovery"
import { runtimeRoots } from "#outer/task/invocation/runtime/runtime-file-paths"
import { resolveRuntimeSpace } from "#outer/spaces/services/runtime-space-resolution"
import type { SpaceRulesPin } from "#outer/spaces/space-rules-read"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  ProcessorModelDiscoveryPatience,
  processorModelDiscoveryMoved,
  processorRuntimePacksLanded,
} from "#outer/spaces/services/processor-model-discovery"
import {
  makeSandboxHostContext,
  sandboxHostLayerFromContext,
} from "#outer/task/invocation/runtime/sandbox-host-layer"
import {
  type SpaceRuntimeContext,
  type SpaceRuntimeContextDiagnostics,
  SpaceRuntimeContextError,
  type SpaceRuntimeContextInvalidation,
  SpaceRuntimeContextInvalidationSchema,
  type SpaceRuntimeContextKey,
  SpaceRuntimeContextKeySchema,
  SpaceRuntimeContextMap,
  type SpaceRuntimeContextRequest,
  type SpaceRuntimeContextRevision,
  SpaceRuntimeContextRevisionSchema,
  type SpaceRuntimeContextSnapshot,
  SpaceRuntimeContextSnapshotSchema,
} from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

export type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
export { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import * as Crypto from "@outer/utils/crypto"

function normalizeSpaceRuntimeContextError(
  cause: unknown,
): SpaceRuntimeContextError {
  return cause instanceof SpaceRuntimeContextError
    ? cause
    : new SpaceRuntimeContextError({
        reason: "context_unavailable",
        message: "Space runtime context operation failed.",
        cause,
      })
}

type SpaceRuntimeContextMapLayerRoot = {
  readonly runtimeRoot: string
  readonly workspaceRoot?: string
  readonly pluginRuntimeSourcesResolver?: (input: {
    readonly personId: string
    readonly plan: GatewayRuntimePlan
  }) => Effect.Effect<
    ReadonlyArray<GatewayPluginArtifactRuntimeSource>,
    SpaceRuntimeContextError
  >
  readonly internalModelCatalogResolver?: (
    context: SpaceOperationContext,
    spaceSlug: string,
  ) => Effect.Effect<InternalSpaceModelCatalog, SpaceRuntimeContextError>
}

function resolveRuntimeRoots(
  pathApi: EffectPath,
  input?: SpaceRuntimeContextMapLayerRoot,
): ReturnType<typeof runtimeRoots> {
  if (!input) return runtimeRoots(pathApi)
  const root = pathApi.resolve(input.runtimeRoot)
  return {
    root,
    dataRoot: pathApi.join(root, "data"),
    workspacesRoot: pathApi.join(root, "workspaces"),
  }
}

type ScopedSpaceRuntimeContext = {
  readonly context: SpaceRuntimeContext
  readonly scope: Scope.Closeable
  readonly discoveryPatience: "wait" | "none"
  readonly discoveryPersonId: string
}

type SpaceRuntimeContextMapEntry = {
  readonly scoped?: ScopedSpaceRuntimeContext
  readonly inFlight?: {
    readonly key: SpaceRuntimeContextKey
    readonly deferred: Deferred.Deferred<ScopedSpaceRuntimeContext, unknown>
    invalidated: boolean
  }
}

type SpaceRuntimeContextAcquireAction =
  | {
      readonly _tag: "cached"
      readonly scoped: ScopedSpaceRuntimeContext
    }
  | {
      readonly _tag: "in_flight"
      readonly deferred: Deferred.Deferred<ScopedSpaceRuntimeContext, unknown>
    }
  | {
      readonly _tag: "fetch"
      readonly deferred: Deferred.Deferred<ScopedSpaceRuntimeContext, unknown>
    }

function normalizeNonEmpty(input: string, field: string) {
  const normalized = input.trim()
  return normalized
    ? Effect.succeed(normalized)
    : Effect.fail(
        new SpaceRuntimeContextError({
          reason: "invalid_key",
          message: `Space runtime context requires ${field}.`,
        }),
      )
}

function entryKey(key: SpaceRuntimeContextKey): string {
  return [
    key.personId,
    key.spaceId,
    key.rules?.versionId ?? "",
    key.rules?.mainVersionId ?? "",
    key.runtimeGraphRevision.fingerprint,
  ].join("\0")
}

function decodeKey(input: SpaceRuntimeContextKey) {
  return Schema.decodeUnknownEffect(SpaceRuntimeContextKeySchema)(input).pipe(
    Effect.mapError(
      (cause) =>
        new SpaceRuntimeContextError({
          reason: "invalid_key",
          message: "Invalid space runtime context key.",
          cause,
        }),
    ),
  )
}

function runtimeContextRevision(input: {
  readonly personId: string
  readonly spaceId: string
  readonly runtimeSourceRevisions: ActiveGatewayPluginRuntimeSourcesRevisionServiceApi
  readonly crypto: Crypto.Crypto
}) {
  return Effect.gen(function* () {
    const projection = spaceProjectionRevision(input.spaceId)
    const pluginRuntimeSourceRevision =
      pluginRuntimeSourceRevisionFromRuntimeInventoryRevision(
        yield* input.runtimeSourceRevisions.current,
      )
    const seed = canonicalJson({
      version: 1,
      personId: input.personId,
      spaceId: input.spaceId,
      spaceProjectionRevision: projection.space,
      accountProjectionRevision: projection.account,
      pluginRuntimeSourceRevision,
    })
    const fingerprint = `sha256:${yield* sha256Hex([seed]).pipe(
      Effect.provideService(Crypto.Crypto, input.crypto),
      Effect.mapError(
        (cause) =>
          new SpaceRuntimeContextError({
            reason: "context_unavailable",
            message: "Space runtime context revision could not be addressed.",
            cause,
          }),
      ),
    )}`
    const revision = {
      fingerprint,
      spaceProjectionRevision: projection.space,
      accountProjectionRevision: projection.account,
      pluginRuntimeSourceRevision,
    } satisfies SpaceRuntimeContextRevision
    yield* Schema.decodeUnknownEffect(SpaceRuntimeContextRevisionSchema)(
      revision,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new SpaceRuntimeContextError({
            reason: "invalid_key",
            message: "Invalid space runtime context revision.",
            cause,
          }),
      ),
    )
    return revision
  })
}

function currentKey(input: {
  readonly personId: string
  readonly spaceId: string
  readonly rules?: SpaceRulesPin
  readonly runtimeSourceRevisions: ActiveGatewayPluginRuntimeSourcesRevisionServiceApi
  readonly crypto: Crypto.Crypto
}) {
  return Effect.gen(function* () {
    const personId = yield* normalizeNonEmpty(input.personId, "personId")
    const spaceId = yield* normalizeNonEmpty(input.spaceId, "spaceId")
    const key = {
      personId,
      spaceId,
      ...(input.rules === undefined ? {} : { rules: input.rules }),
      runtimeGraphRevision: yield* runtimeContextRevision({
        personId,
        spaceId,
        runtimeSourceRevisions: input.runtimeSourceRevisions,
        crypto: input.crypto,
      }),
    } satisfies SpaceRuntimeContextKey
    return yield* decodeKey(key)
  })
}

type PlanServiceRequirements =
  | Effect.Services<ReturnType<typeof activeRuntimePlanForUser>>
  | Effect.Services<
      ReturnType<typeof listActiveGatewayPluginRuntimeSourcesForUser>
    >

type ProviderDefinitionServices = Exclude<
  Effect.Services<
    ReturnType<typeof listActiveDistributionProviderAuthDefinitions>
  >,
  PluginArtifactHost
>

type RuntimeSpaceResolutionServices = Effect.Services<
  ReturnType<typeof resolveRuntimeSpace>
>

type InternalProcessorModelCatalogServices = Effect.Services<
  ReturnType<typeof internalProcessorModelCatalog>
>

function providePlanServices<A, E>(
  effect: Effect.Effect<A, E, PlanServiceRequirements>,
  input: {
    readonly plan: GatewayRuntimePlan
    readonly loadedPlugins: typeof LoadedPlugins.Service
    readonly runtimeSourceRevisions: ActiveGatewayPluginRuntimeSourcesRevisionServiceApi
  },
): Effect.Effect<A, E> {
  return effect.pipe(
    Effect.provideService(
      GatewayRuntimePlanContext,
      GatewayRuntimePlanContext.of(input.plan),
    ),
    Effect.provideService(LoadedPlugins, input.loadedPlugins),
    Effect.provideService(
      ActiveGatewayPluginRuntimeSourcesRevisionService,
      input.runtimeSourceRevisions,
    ),
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
  )
}

function closeScopedContext(scoped: ScopedSpaceRuntimeContext) {
  return Scope.close(scoped.scope, Exit.void).pipe(Effect.ignore)
}

const REFUSALS_LONGEST_RECHECK_MS = 15 * 60 * 1000

type RefusalsChecked = {
  readonly atMs: number
  readonly accounts: number | undefined
  readonly waitMs: number
}

function makeSpaceRuntimeContextMapLayerBase(
  layerRoot?: SpaceRuntimeContextMapLayerRoot,
) {
  return Layer.effect(
    SpaceRuntimeContextMap,
    Effect.gen(function* () {
      const basePlan = yield* GatewayRuntimePlanContext
      const collectiveComposition = yield* Effect.serviceOption(
        CollectiveSpaceComposition,
      )
      const loadedPlugins = yield* LoadedPlugins
      const spaces = yield* OuterSpacesRepository
      const users = yield* OuterUsersRepository
      const secretStore = yield* RuntimeSecretStoreService
      const pathApi = yield* Path
      const runtimeSourceRevisions =
        yield* ActiveGatewayPluginRuntimeSourcesRevisionService
      const providerDefinitionServices =
        yield* Effect.context<ProviderDefinitionServices>()
      const runtimeSpaceResolutionServices =
        yield* Effect.context<RuntimeSpaceResolutionServices>()
      const internalProcessorModelCatalogServices =
        yield* Effect.context<InternalProcessorModelCatalogServices>()
      const database = yield* SqliteGatewayDatabase
      const legacyAuthRemediation = yield* LegacyAuthRemediationService
      const crypto = yield* Crypto.Crypto
      const background = yield* Effect.scope
      const roots = resolveRuntimeRoots(pathApi, layerRoot)
      const contextIdentities = yield* Effect.serviceOption(
        ContextIdentityPersistenceRepository,
      )
      const serviceCatalog = yield* Effect.serviceOption(SpaceServiceCatalog)
      const workspaceAuthority = yield* WorkspaceAuthorityService
      const entries = yield* Ref.make(
        new Map<string, SpaceRuntimeContextMapEntry>(),
      )

      const scopeFor = (input: {
        readonly personId: string
        readonly spaceId: string
      }) =>
        pluginScopeForSpace(input).pipe(
          Effect.provideService(LoadedPlugins, loadedPlugins),
        )

      const activePlan = (input: {
        readonly personId: string
        readonly spaceId: string
      }) =>
        Effect.gen(function* () {
          const scope = yield* scopeFor(input)
          return yield* providePlanServices(
            activeRuntimePlanForUser(input.personId, { scope }),
            {
              plan: basePlan,
              loadedPlugins,
              runtimeSourceRevisions,
            },
          )
        })

      const activeSources = (input: {
        readonly personId: string
        readonly spaceId: string
        readonly plan: GatewayRuntimePlan
      }) =>
        layerRoot?.pluginRuntimeSourcesResolver
          ? layerRoot.pluginRuntimeSourcesResolver(input)
          : Effect.gen(function* () {
              const scope = yield* scopeFor(input)
              return yield* providePlanServices(
                listActiveGatewayPluginRuntimeSourcesForUser(input.personId, {
                  scope,
                }),
                {
                  plan: input.plan,
                  loadedPlugins,
                  runtimeSourceRevisions,
                },
              )
            })

      const providerDefinitions = (input: {
        readonly personId: string
        readonly pluginRuntimeSources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
      }) =>
        Effect.gen(function* () {
          const pluginArtifactHost = yield* PluginArtifactHost
          return yield* listActiveDistributionProviderAuthDefinitions(
            input,
          ).pipe(
            Effect.provideService(PluginArtifactHost, pluginArtifactHost),
            Effect.provide(providerDefinitionServices),
          )
        })

      const withSpaceResolution = <A, E>(
        resolution: Effect.Effect<A, E, RuntimeSpaceResolutionServices>,
      ) => {
        let effect = resolution.pipe(
          Effect.provideService(OuterSpacesRepository, spaces),
          Effect.provideService(WorkspaceAuthorityService, workspaceAuthority),
          Effect.provideService(Crypto.Crypto, crypto),
        )
        if (Option.isSome(contextIdentities)) {
          effect = effect.pipe(
            Effect.provideService(
              ContextIdentityPersistenceRepository,
              contextIdentities.value,
            ),
          )
        }
        if (Option.isSome(serviceCatalog)) {
          effect = effect.pipe(
            Effect.provideService(SpaceServiceCatalog, serviceCatalog.value),
          )
        }
        return effect.pipe(Effect.provide(runtimeSpaceResolutionServices))
      }

      const resolveSpace = (input: {
        readonly personId: string
        readonly spaceId: string
        readonly rules: SpaceRulesPin | undefined
        readonly plan: GatewayRuntimePlan
      }) =>
        withSpaceResolution(
          Effect.gen(function* () {
            const found = yield* resolveRuntimeSpace(input)
            if (found !== null) return found
            const standing = yield* spaceStanding(database, {
              spaceId: input.spaceId,
              contextIdentityId: input.personId,
            })
            return standing?.kind === "collective"
              ? yield* resolveRuntimeSpace({
                  ...input,
                  collective: {
                    kind: "collective",
                    collectiveContextId: standing.collectiveContextId,
                  },
                })
              : null
          }),
        )

      const currentRulesPin = (input: SpaceRuntimeContextRequest) =>
        input.rules !== undefined || input.collectiveTaskId
          ? Effect.succeed(input.rules)
          : withSpaceResolution(
              Effect.gen(function* () {
                const standing = yield* spaceStanding(database, {
                  spaceId: input.spaceId,
                  contextIdentityId: input.personId,
                })
                if (standing === null)
                  return yield* Effect.fail(
                    new Error("The person holds no standing in the Space."),
                  )
                return yield* SpaceRulesStore.use((store) =>
                  store.current(input.spaceId),
                ).pipe(
                  Effect.map((view): SpaceRulesPin | undefined => view.pin),
                  Effect.catchIf(
                    (cause) => cause.code === "rules_missing",
                    () => Effect.succeed(undefined),
                  ),
                )
              }),
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new SpaceRuntimeContextError({
                    reason: "context_unavailable",
                    message:
                      "The Space's current rules could not be read for its runtime context.",
                    cause,
                  }),
              ),
            )

      const resolveCollective = (input: {
        readonly personId: string
        readonly spaceId: string
        readonly collectiveTaskId?: string
      }) =>
        Effect.gen(function* () {
          if (!input.collectiveTaskId) return null
          if (Option.isNone(collectiveComposition))
            return yield* Effect.fail(
              new SpaceRuntimeContextError({
                reason: "context_unavailable",
                message:
                  "Collective runtime context requires actual Task owner composition authority.",
              }),
            )
          const owned = yield* collectiveComposition.value.resolveForTask(
            input.collectiveTaskId,
          )
          if (
            owned.task.identity.personId !== input.personId ||
            owned.task.identity.spaceId !== input.spaceId
          )
            return yield* Effect.fail(
              new SpaceRuntimeContextError({
                reason: "invalid_key",
                message:
                  "Collective runtime context must retain its exact Task actor and Space.",
              }),
            )
          return owned
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof SpaceRuntimeContextError
              ? cause
              : new SpaceRuntimeContextError({
                  reason: "context_unavailable",
                  message:
                    "Collective runtime context owner authority is unavailable.",
                  cause,
                }),
          ),
        )

      const currentOwnerKey = (input: SpaceRuntimeContextRequest) =>
        Effect.gen(function* () {
          const owned = yield* resolveCollective(input)
          const rules = yield* currentRulesPin(input)
          const key = yield* currentKey({
            ...input,
            ...(rules === undefined ? {} : { rules }),
            runtimeSourceRevisions,
            crypto,
          })
          if (!owned) return key
          const collectiveTask = {
            taskId: owned.task.taskId,
            ...owned.ownerScope,
          }
          const fingerprint = `sha256:${yield* sha256Hex([canonicalJson({ domain: "collective-space-runtime-context.v1", revision: key.runtimeGraphRevision.fingerprint, collectiveTask })]).pipe(Effect.provideService(Crypto.Crypto, crypto))}`
          return yield* decodeKey({
            ...key,
            collectiveTask,
            runtimeGraphRevision: { ...key.runtimeGraphRevision, fingerprint },
          })
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof SpaceRuntimeContextError
              ? cause
              : new SpaceRuntimeContextError({
                  reason: "context_unavailable",
                  message:
                    "Collective runtime context key could not be addressed.",
                  cause,
                }),
          ),
        )

      const buildScopedContext = (key: SpaceRuntimeContextKey) =>
        Effect.gen(function* () {
          const current = yield* currentOwnerKey({
            personId: key.personId,
            spaceId: key.spaceId,
            collectiveTaskId: key.collectiveTask?.taskId,
            ...(key.rules === undefined ? {} : { rules: key.rules }),
          })
          if (canonicalJson(current) !== canonicalJson(key))
            return yield* Effect.fail(
              new SpaceRuntimeContextError({
                reason: "stale_key",
                message: `Space runtime context key for @space ${key.spaceId} is stale.`,
              }),
            )
          const owned = yield* resolveCollective({
            personId: key.personId,
            spaceId: key.spaceId,
            collectiveTaskId: key.collectiveTask?.taskId,
          })
          const plan =
            owned?.plan ??
            (yield* activePlan({
              personId: key.personId,
              spaceId: key.spaceId,
            }))
          const spaceProjection = yield* SpaceProjectionService
          const space =
            owned?.space ??
            (yield* resolveSpace({
              personId: key.personId,
              spaceId: key.spaceId,
              rules: key.rules,
              plan,
            }))
          if (!space)
            return yield* Effect.fail(
              new SpaceRuntimeContextError({
                reason: "missing_space",
                message: `Space "${key.spaceId}" has no durable runtime identity.`,
              }),
            )
          const resolvedPlan = {
            ...plan,
            spaceModules: owned
              ? [space]
              : plan.spaceModules.some(
                    (candidate) => candidate.space.id === key.spaceId,
                  )
                ? plan.spaceModules.map((candidate) =>
                    candidate.space.id === key.spaceId ? space : candidate,
                  )
                : [...plan.spaceModules, space],
          }
          const owningCollective = owned?.ownerScope.ownerPrincipal
          const catalogPersonId =
            owningCollective?.kind === "collective"
              ? yield* collectiveConnectionPerson(database, {
                  collectiveContextId: owningCollective.collectiveContextId,
                  actingPersonId: key.personId,
                })
              : key.personId
          const operationContext =
            spaceOperationContextForPerson(catalogPersonId)
          const [
            pluginRuntimeSources,
            spaceBindings,
            modelCatalog,
            internalModelCatalog,
          ] = yield* Effect.all(
            [
              owned
                ? providePlanServices(
                    listActiveGatewayPluginRuntimeSourcesForUser(key.personId, {
                      scope: owned.pluginScope,
                    }),
                    {
                      plan: resolvedPlan,
                      loadedPlugins,
                      runtimeSourceRevisions,
                    },
                  )
                : activeSources({
                    personId: key.personId,
                    spaceId: key.spaceId,
                    plan: resolvedPlan,
                  }),
              spaces.listSpaceBindings(operationContext.actingPrincipal),
              spaceProjection.modelCatalog(operationContext, {
                spaceSlug: space.space.slug,
              }),
              layerRoot?.internalModelCatalogResolver === undefined
                ? internalProcessorModelCatalog(
                    operationContext,
                    space.space.slug,
                  ).pipe(Effect.provide(internalProcessorModelCatalogServices))
                : layerRoot.internalModelCatalogResolver(
                    operationContext,
                    space.space.slug,
                  ),
            ] as const,
            { concurrency: "unbounded" },
          )
          const providerDefinitionsValue = yield* providerDefinitions({
            personId: catalogPersonId,
            pluginRuntimeSources,
          })
          const processors = yield* listProcessorsInSources({
            sources: pluginRuntimeSources,
          })
          const ownProcessorIds = new Set(
            processors.map((processor) => processor.processorId),
          )
          const nowMs = yield* Clock.currentTimeMillis
          const scope = yield* Scope.make()
          const providerIds = new Set(
            providerDefinitionsValue.map((provider) => provider.id),
          )
          const diagnostics = {
            createdAtMs: nowMs,
            pluginRuntimeSourceCount: pluginRuntimeSources.length,
            providerDefinitionCount: providerDefinitionsValue.length,
            spaceBindingCount: spaceBindings.length,
            processorCount: processors.length,
            modelCatalogOptionCount: modelCatalog.models.length,
          } satisfies SpaceRuntimeContextDiagnostics
          const snapshot = {
            key,
            diagnostics,
          } satisfies SpaceRuntimeContextSnapshot
          yield* Schema.decodeUnknownEffect(SpaceRuntimeContextSnapshotSchema)(
            snapshot,
          )
          let sandboxHostInput: Parameters<typeof makeSandboxHostContext>[0] = {
            database,
            workspaceAuthority,
            users,
            plan: resolvedPlan,
            personId: key.personId,
            space,
            providerIds,
            secretStore,
            legacyAuthRemediation,
            runtimeRoots: roots,
          }
          if (owned) {
            sandboxHostInput = {
              ...sandboxHostInput,
              collectiveScope: {
                taskId: owned.task.taskId,
                ...owned.ownerScope,
              },
            }
          }
          if (layerRoot?.workspaceRoot) {
            sandboxHostInput = {
              ...sandboxHostInput,
              workspaceRoot: layerRoot.workspaceRoot,
            }
          }
          const sandboxHostContext =
            yield* makeSandboxHostContext(sandboxHostInput)
          return {
            scope,
            discoveryPatience: yield* ProcessorModelDiscoveryPatience,
            discoveryPersonId: catalogPersonId,
            context: {
              key,
              snapshot,
              plan: resolvedPlan,
              space,
              providerDefinitions: providerDefinitionsValue,
              modelProviderMetadata: providerModelMetadata(
                providerDefinitionsValue,
              ),
              pluginRuntimeSources,
              spaceBindings,
              processors,
              modelCatalog,
              internalModelCatalog: internalModelCatalogForProcessors(
                internalModelCatalog,
                ownProcessorIds,
              ),
              runtimeRoots: roots,
              sandboxHostLayer: sandboxHostLayerFromContext(sandboxHostContext),
            },
          } satisfies ScopedSpaceRuntimeContext
        })

      const closeWhere = (
        stale: (held: ScopedSpaceRuntimeContext) => boolean,
        staleKey?: (key: SpaceRuntimeContextKey) => boolean,
      ) =>
        Ref.modify(entries, (current) => {
          const next = new Map<string, SpaceRuntimeContextMapEntry>()
          const closed: ScopedSpaceRuntimeContext[] = []
          for (const [cacheKey, entry] of current.entries()) {
            const scoped = entry.scoped
            const inFlight = entry.inFlight
            if (inFlight !== undefined && staleKey?.(inFlight.key) === true) {
              inFlight.invalidated = true
            }
            if (scoped !== undefined && stale(scoped)) {
              closed.push(scoped)
              if (inFlight !== undefined) {
                next.set(cacheKey, { inFlight })
              }
              continue
            }
            next.set(cacheKey, entry)
          }
          return [closed, next] as const
        }).pipe(
          Effect.flatMap((closed) =>
            Effect.forEach(closed, closeScopedContext, {
              concurrency: "unbounded",
              discard: true,
            }),
          ),
        )

      const acquire = (input: {
        readonly key: SpaceRuntimeContextKey
        readonly deferred: Deferred.Deferred<ScopedSpaceRuntimeContext, unknown>
      }): Effect.Effect<SpaceRuntimeContextAcquireAction> =>
        Ref.modify(
          entries,
          (
            current,
          ): readonly [
            SpaceRuntimeContextAcquireAction,
            Map<string, SpaceRuntimeContextMapEntry>,
          ] => {
            const cacheKey = entryKey(input.key)
            const entry = current.get(cacheKey)
            if (entry?.scoped) {
              const result: SpaceRuntimeContextAcquireAction = {
                _tag: "cached",
                scoped: entry.scoped,
              }
              return [result, current] as const
            }
            if (entry?.inFlight) {
              const result: SpaceRuntimeContextAcquireAction = {
                _tag: "in_flight",
                deferred: entry.inFlight.deferred,
              }
              return [result, current] as const
            }
            const next = new Map(current)
            next.set(cacheKey, {
              inFlight: {
                key: input.key,
                deferred: input.deferred,
                invalidated: false,
              },
            })
            const result: SpaceRuntimeContextAcquireAction = {
              _tag: "fetch",
              deferred: input.deferred,
            }
            return [result, next] as const
          },
        )

      const refusalsCheckedAt = new WeakMap<
        SpaceRuntimeContext,
        RefusalsChecked
      >()
      const accountsSeen = () => accountSignIns(database)
      const refusalsUnchanged = (held: ScopedSpaceRuntimeContext) =>
        Effect.gen(function* () {
          const operationContext = spaceOperationContextForPerson(
            held.discoveryPersonId,
          )
          const slug = held.context.space.space.slug
          const again =
            layerRoot?.internalModelCatalogResolver === undefined
              ? yield* internalProcessorModelCatalog(
                  operationContext,
                  slug,
                ).pipe(Effect.provide(internalProcessorModelCatalogServices))
              : yield* layerRoot.internalModelCatalogResolver(
                  operationContext,
                  slug,
                )
          return yield* Effect.try(
            () =>
              canonicalJson(again) ===
              canonicalJson(held.context.internalModelCatalog),
          )
        }).pipe(Effect.orElseSucceed(() => false))

      const getDecoded = (key: SpaceRuntimeContextKey) =>
        Effect.gen(function* () {
          const current = yield* currentOwnerKey({
            personId: key.personId,
            spaceId: key.spaceId,
            collectiveTaskId: key.collectiveTask?.taskId,
            ...(key.rules === undefined ? {} : { rules: key.rules }),
          })
          const inCommit = Option.isSome(yield* SqliteTransactionContext)
          if (canonicalJson(current) !== canonicalJson(key)) {
            if (!inCommit)
              yield* invalidateDecoded({
                personId: key.personId,
                spaceId: key.spaceId,
                source: "space-runtime-context-map",
                reason: "stale-key",
              })
            return yield* Effect.fail(
              new SpaceRuntimeContextError({
                reason: "stale_key",
                message: `Space runtime context key for @space ${key.spaceId} is stale.`,
              }),
            )
          }
          if (inCommit) {
            const entry = (yield* Ref.get(entries)).get(entryKey(key))
            if (entry?.scoped !== undefined) return entry.scoped.context
            if (entry?.inFlight !== undefined)
              return yield* Effect.fail(
                new SpaceRuntimeContextError({
                  reason: "context_unavailable",
                  message: `Space runtime context for @space ${key.spaceId} is still being built outside this commit, and a commit never waits for one.`,
                }),
              )
          }
          const waitsForDiscovery =
            (yield* ProcessorModelDiscoveryPatience) === "wait"
          const askedAtMs = yield* Clock.currentTimeMillis
          const discoveryMoved = yield* processorModelDiscoveryMoved
          const discoveryFailed = (held: SpaceRuntimeContext) =>
            held.internalModelCatalog.discoveryUnavailable.length > 0 ||
            held.internalModelCatalog.unavailableRoutes.some(
              (route) => route.reason === "discovery_unavailable",
            )
          const lookupRefused = (held: SpaceRuntimeContext) =>
            held.internalModelCatalog.unavailableRoutes.some(
              (route) => route.reason === "not_connected",
            )
          const rediscovers = (held: ScopedSpaceRuntimeContext) =>
            waitsForDiscovery &&
            discoveryFailed(held.context) &&
            (held.discoveryPatience === "none" ||
              held.context.snapshot.diagnostics.createdAtMs < askedAtMs)
          const installLanded = (held: ScopedSpaceRuntimeContext) =>
            held.context.internalModelCatalog.discoveryInstalling.length === 0
              ? Effect.succeed(false)
              : processorRuntimePacksLanded({
                  sources: held.context.pluginRuntimeSources,
                  processorIds:
                    held.context.internalModelCatalog.discoveryInstalling,
                })
          if (!inCommit) {
            yield* closeWhere(
              (held) =>
                (held.context.key.personId === key.personId &&
                  held.context.key.spaceId === key.spaceId &&
                  held.context.key.runtimeGraphRevision
                    .spaceProjectionRevision !==
                    key.runtimeGraphRevision.spaceProjectionRevision) ||
                held.context.key.runtimeGraphRevision
                  .accountProjectionRevision !==
                  key.runtimeGraphRevision.accountProjectionRevision ||
                held.context.key.runtimeGraphRevision
                  .pluginRuntimeSourceRevision !==
                  key.runtimeGraphRevision.pluginRuntimeSourceRevision ||
                (entryKey(held.context.key) === entryKey(key) &&
                  (rediscovers(held) ||
                    (discoveryFailed(held.context) &&
                      discoveryMoved(
                        held.discoveryPersonId,
                        held.context.snapshot.diagnostics.createdAtMs,
                      )))),
            )
          }
          const recheckRefusals = (held: ScopedSpaceRuntimeContext) =>
            Effect.gen(function* () {
              if (inCommit || !lookupRefused(held.context)) return
              const readAtMs = yield* Clock.currentTimeMillis
              const accounts = accountsSeen()
              const checked = refusalsCheckedAt.get(held.context) ?? {
                atMs: held.context.snapshot.diagnostics.createdAtMs,
                accounts: undefined,
                waitMs: MODEL_DISCOVERY_RETRY_MS,
              }
              const accountsMoved = checked.accounts !== accounts
              const waitMs = accountsMoved
                ? MODEL_DISCOVERY_RETRY_MS
                : checked.waitMs
              if (readAtMs - checked.atMs < waitMs) return
              refusalsCheckedAt.set(held.context, {
                atMs: readAtMs,
                accounts,
                waitMs: Math.min(waitMs * 2, REFUSALS_LONGEST_RECHECK_MS),
              })
              yield* refusalsUnchanged(held).pipe(
                Effect.flatMap((unchanged) =>
                  unchanged
                    ? Effect.void
                    : closeWhere((candidate) => candidate === held),
                ),
                Effect.forkIn(background),
              )
            })
          const deferred = yield* Deferred.make<
            ScopedSpaceRuntimeContext,
            unknown
          >()
          let action = yield* acquire({ key, deferred })
          while (action._tag !== "fetch") {
            const scoped =
              action._tag === "cached"
                ? action.scoped
                : yield* Deferred.await(action.deferred)
            if (!rediscovers(scoped) && !(yield* installLanded(scoped))) {
              yield* recheckRefusals(scoped)
              return scoped.context
            }
            yield* closeWhere((held) => held === scoped)
            action = yield* acquire({ key, deferred })
          }

          const forget = Ref.update(entries, (current) => {
            const cacheKey = entryKey(key)
            if (current.get(cacheKey)?.inFlight?.deferred !== action.deferred)
              return current
            const next = new Map(current)
            next.delete(cacheKey)
            return next
          })
          return yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              for (let attempt = 0; ; attempt += 1) {
                const accountsAtBuild = accountsSeen()
                const exit = yield* Effect.exit(
                  restore(buildScopedContext(key)),
                )
                if (Exit.isFailure(exit)) {
                  yield* forget
                  yield* Deferred.done(
                    action.deferred,
                    Cause.hasInterruptsOnly(exit.cause)
                      ? Exit.fail(
                          new SpaceRuntimeContextError({
                            reason: "stale_key",
                            message: `Space runtime context build for @space ${key.spaceId} was abandoned before completion.`,
                          }),
                        )
                      : exit,
                  )
                  return yield* Effect.failCause(exit.cause)
                }
                const disposition = yield* Ref.modify(entries, (current) => {
                  const cacheKey = entryKey(key)
                  const entry = current.get(cacheKey)
                  if (entry?.inFlight?.deferred !== action.deferred) {
                    return ["dropped" as const, current] as const
                  }
                  if (entry.inFlight.invalidated && attempt < 4) {
                    entry.inFlight.invalidated = false
                    return ["retry" as const, current] as const
                  }
                  const next = new Map(current)
                  if (entry.inFlight.invalidated) {
                    next.delete(cacheKey)
                    return ["stale_uncached" as const, next] as const
                  }
                  next.set(cacheKey, { scoped: exit.value })
                  return ["stored" as const, next] as const
                })
                if (disposition === "retry") {
                  yield* closeScopedContext(exit.value)
                  continue
                }
                if (
                  disposition === "dropped" ||
                  disposition === "stale_uncached"
                ) {
                  yield* closeScopedContext(exit.value)
                  const staleError = new SpaceRuntimeContextError({
                    reason: "stale_key",
                    message: `Space runtime context build for @space ${key.spaceId} was invalidated while building.`,
                  })
                  yield* Deferred.fail(action.deferred, staleError)
                  return yield* Effect.fail(staleError)
                }
                refusalsCheckedAt.set(exit.value.context, {
                  atMs: exit.value.context.snapshot.diagnostics.createdAtMs,
                  accounts: accountsAtBuild,
                  waitMs: MODEL_DISCOVERY_RETRY_MS,
                })
                yield* Deferred.done(action.deferred, exit)
                return exit.value.context
              }
            }),
          )
        })

      const invalidateDecoded = (input: SpaceRuntimeContextInvalidation) => {
        const matchesKey = (key: SpaceRuntimeContextKey) =>
          (!input.personId || key.personId === input.personId) &&
          (!input.spaceId || key.spaceId === input.spaceId)
        return closeWhere(({ context: { key } }) => matchesKey(key), matchesKey)
      }

      const resolveCurrent = (input: SpaceRuntimeContextRequest) =>
        Effect.gen(function* () {
          let staleRetriesRemaining = 8
          while (true) {
            const exit = yield* Effect.exit(
              currentOwnerKey(input).pipe(
                Effect.flatMap((key) => getDecoded(key)),
              ),
            )
            if (Exit.isSuccess(exit)) return exit.value
            const failure = Option.getOrUndefined(
              Cause.findErrorOption(exit.cause),
            )
            if (
              failure instanceof SpaceRuntimeContextError &&
              failure.reason === "stale_key" &&
              staleRetriesRemaining > 0
            ) {
              staleRetriesRemaining -= 1
              continue
            }
            return yield* Effect.failCause(exit.cause)
          }
        })

      return SpaceRuntimeContextMap.of({
        key: (input) =>
          currentOwnerKey(input).pipe(
            Effect.mapError(normalizeSpaceRuntimeContextError),
          ),
        get: (input) =>
          decodeKey(input).pipe(
            Effect.flatMap((decoded) => getDecoded(decoded)),
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError(normalizeSpaceRuntimeContextError),
          ),
        resolve: (input) =>
          resolveCurrent(input).pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError(normalizeSpaceRuntimeContextError),
          ),
        prewarm: (input) =>
          resolveCurrent(input).pipe(
            Effect.asVoid,
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError(normalizeSpaceRuntimeContextError),
          ),
        invalidate: (input) =>
          Schema.decodeUnknownEffect(SpaceRuntimeContextInvalidationSchema)(
            input,
          ).pipe(
            Effect.flatMap(invalidateDecoded),
            Effect.mapError(normalizeSpaceRuntimeContextError),
          ),
        clearUser: (personId) =>
          Effect.gen(function* () {
            const decoded = yield* normalizeNonEmpty(personId, "personId")
            yield* invalidateDecoded({ personId: decoded })
          }).pipe(Effect.mapError(normalizeSpaceRuntimeContextError)),
      })
    }),
  )
}

function provideSpaceRuntimeContextMapPlatform(
  layer: ReturnType<typeof makeSpaceRuntimeContextMapLayerBase>,
) {
  return layer.pipe(
    Layer.provide(BunFileSystem.layer),
    Layer.provide(BunPath.layer),
  )
}

export const spaceRuntimeContextMapLayer =
  provideSpaceRuntimeContextMapPlatform(makeSpaceRuntimeContextMapLayerBase())
