import { NO_DUE_TIME, roundsOnTableWrites } from "#outer/database/table-writes"
import type { TaskView } from "@outer/gate/contracts/task"
import { taskAlwaysOn } from "@outer/gate/contracts/space-places"
import type { RuntimePackRequirement } from "@outer/services/runtime-executable"
import {
  Cause,
  Clock,
  Context,
  Effect,
  FiberSet,
  Layer,
  Option,
  Stream,
} from "effect"
import { and, eq, inArray } from "drizzle-orm"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { OuterModelGraphRefreshService } from "#outer/model-graph/refresh-service"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import { providerCapabilityIds } from "#outer/plugins/runtime-source-schema"
import { publishSpaceProjectionChange } from "#outer/spaces/services/space-projection-publication"
import { wakeWaitingAttempts } from "#outer/execution-host/attempt-wakes"
import { RuntimePackSupplyLockOrderDefect } from "#outer/runtime-packs/supply-lifecycle"
import { withRuntimePackAcquisitionsOutsideSupplyMutation } from "#outer/runtime-packs/acquisition"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { taskBlocksUserRuntimeRefresh } from "#outer/runtime/refresh-queue-gate"
import {
  type TaskQueryApi,
  TaskQueryService,
} from "#outer/task/queries/service"
import {
  type LiveTaskProbe,
  type LoadedPlugin,
  type LoadedPluginChange,
  loadedPluginCopies,
  LoadedPlugins,
  LoadedPluginsBinding,
  LoadedPluginsSnapshot,
} from "#outer/plugins/loaded-plugins-service"
import { ActiveGatewayPluginRuntimeSourcesRevisionService } from "#outer/plugins/source-revision"
import { PluginRuntimeLifecycleService } from "#outer/runtime/services/plugin-runtime-service"
import {
  RuntimePackEagerAcquisition,
  RuntimePackSupplyPluginActivity,
} from "#outer/runtime-packs/eager-acquisition"
import {
  RuntimePackOperationAuthority,
  runtimePackHostEnvironment,
  runtimePackRequirementUnoffered,
} from "#outer/runtime-packs/operation-authority"
import { RuntimePackRepository } from "#outer/runtime-packs/repository"
import { SpaceConverge } from "#outer/spaces/space-converge-service"
import { type PreparedTaskPlace, TaskPlaceRuntime } from "#outer/place/runtime"
import { prebuildSpaceVmSetups } from "#outer/vm-setup/attached-places"
import { VmSetupService } from "#outer/vm-setup/service"
import { runsInPluginVmSetup } from "#outer/vm-setup/plugin-sources"
import { runtimePacksLanded } from "#outer/runtime-packs/land-runtime-packs"
import {
  afterGatewayStarted,
  markPluginsActivated,
} from "#outer/runtime/gateway-started"
import { survivingARound } from "#outer/effect/surviving-round"

function runtimePacksOf(plugin: LoadedPlugin) {
  return plugin.artifact.manifest.runtimePacks ?? []
}

function setsUpVms(plugin: LoadedPlugin) {
  return (
    (plugin.artifact.manifest.vmSetup?.sections ?? []).some(
      runsInPluginVmSetup,
    ) || (plugin.artifact.manifest.vmSetup?.bootSections?.length ?? 0) > 0
  )
}

type RuntimePackReconciliation = {
  readonly pluginId: string
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
  readonly waitsForProvisioning: boolean
  readonly active: boolean
  readonly trigger: "bundle-lifecycle" | "composition-change"
  readonly at: string
  readonly lookAgain?: string
}

const PLUGIN_PLACEMENT_SPACING_MILLIS = 5_000
const PLUGIN_PLACEMENT_IDLE_MILLIS = 300_000
const PLUGIN_PLACEMENT_TABLES = [
  "outer_user_spaces",
  "outer_space_folders",
  "outer_space_folder_heads",
  "outer_plugin_builds",
  "outer_plugin_installs",
  "outer_plugin_line_intents",
]

export const providesPlaces = (plugin: LoadedPlugin) =>
  providerCapabilityIds(
    plugin.artifact.contributions.contributes.providers,
    "place",
    "providerId",
  ).length > 0

const reconciliationOf = (input: {
  readonly plugin: LoadedPlugin
  readonly active: boolean
  readonly trigger: RuntimePackReconciliation["trigger"]
  readonly at: string
}): RuntimePackReconciliation => ({
  pluginId: input.plugin.pluginId,
  requirements: runtimePacksOf(input.plugin),
  waitsForProvisioning:
    providesPlaces(input.plugin) ||
    input.plugin.artifact.manifest.computerSetup !== undefined,
  active: input.active,
  trigger: input.trigger,
  at: input.at,
})

const runtimePackAuthority = Effect.gen(function* () {
  const authority = yield* Effect.serviceOption(RuntimePackOperationAuthority)
  const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
  return Option.isSome(authority) && Option.isSome(localComputer)
    ? Option.some({
        authority: authority.value,
        localComputer: localComputer.value,
      })
    : Option.none()
})

const convergePluginRuntimePacks = (input: RuntimePackReconciliation) =>
  Effect.gen(function* () {
    const requirements = input.requirements
    const services = yield* runtimePackAuthority
    if (Option.isNone(services)) return Option.none()
    const { authority, localComputer } = services.value
    return yield* authority
      .converge({
        selectedComputerId: (yield* localComputer.current()).computerId,
        requirements,
        environment: yield* runtimePackHostEnvironment,
        trigger: input.trigger,
        scopeKind: "plugin",
        scopeId:
          input.lookAgain === undefined
            ? input.pluginId
            : `${input.pluginId}:${input.lookAgain}`,
      })
      .pipe(
        Effect.map(Option.some),
        Effect.catchIf(
          (error) => runtimePackRequirementUnoffered(error, requirements),
          () => Effect.succeed(Option.none()),
        ),
      )
  })

const reconcileRuntimePacks = (input: RuntimePackReconciliation) =>
  Effect.gen(function* () {
    const repository = yield* Effect.serviceOption(RuntimePackRepository)
    if (Option.isNone(repository)) return false
    const consumerId = `plugin:${input.pluginId}`
    const requirements = input.requirements
    const release = repository.value
      .ensureConsumerRootReleased({
        consumerId,
        releasedAt: input.at,
      })
      .pipe(Effect.as(false))
    if (!input.active || requirements.length === 0) return yield* release
    if (Option.isNone(yield* runtimePackAuthority)) return false
    if (
      input.waitsForProvisioning &&
      !(yield* runtimePacksLanded({
        pluginId: input.pluginId,
        requirements: input.requirements,
      }))
    )
      return false
    const outcome = Option.getOrNull(yield* convergePluginRuntimePacks(input))
    if (
      outcome === null ||
      outcome.state !== "available" ||
      !outcome.resolutionSet
    )
      return yield* release
    yield* repository.value.bindConsumerRoot({
      consumerId,
      selectedComputerId: outcome.selectedComputerId,
      resolutionSetId: `resolution:${outcome.resolutionSet.resolutionSetFingerprint}`,
      boundAt: input.at,
    })
    return true
  }).pipe(
    (effect) =>
      Effect.flatMap(
        Effect.serviceOption(RuntimePackRepository),
        (repository) =>
          Option.isSome(repository)
            ? withRuntimePackAcquisitionsOutsideSupplyMutation({
                withSupplyMutation: repository.value.withSupplyMutation,
                settling: "background",
              })(effect)
            : effect,
      ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : cause.reasons.some(
              (reason) =>
                Cause.isDieReason(reason) &&
                reason.defect instanceof RuntimePackSupplyLockOrderDefect,
            )
          ? Effect.failCause(cause)
          : Effect.logWarning("plugin.runtime_packs_unreconciled", {
              pluginId: input.pluginId,
              cause,
            }).pipe(Effect.as(false)),
    ),
  )

export const bindProvisionedRuntimePacks = (input: {
  readonly pluginId: string
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
  readonly lookAgain?: string
}) =>
  reconcileRuntimePacks({
    pluginId: input.pluginId,
    requirements: input.requirements,
    waitsForProvisioning: false,
    active: true,
    trigger: "bundle-lifecycle",
    at: new Date().toISOString(),
    ...(input.lookAgain === undefined ? {} : { lookAgain: input.lookAgain }),
  })

export const releaseProvisionedRuntimePacks = (input: {
  readonly pluginId: string
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
}) =>
  reconcileRuntimePacks({
    pluginId: input.pluginId,
    requirements: input.requirements,
    waitsForProvisioning: false,
    active: false,
    trigger: "bundle-lifecycle",
    at: new Date().toISOString(),
  })

const activate = (input: {
  readonly plugin: LoadedPlugin
  readonly reason: "plugin-enabled" | "plugin-active"
}) =>
  Effect.gen(function* () {
    const at = new Date().toISOString()
    yield* reconcileRuntimePacks(
      reconciliationOf({
        plugin: input.plugin,
        active: true,
        trigger:
          input.reason === "plugin-enabled"
            ? "bundle-lifecycle"
            : "composition-change",
        at,
      }),
    )
    const eager = yield* Effect.serviceOption(RuntimePackEagerAcquisition)
    if (Option.isSome(eager))
      yield* eager.value.pluginActivated({
        plugin: {
          pluginId: input.plugin.pluginId,
          displayName: input.plugin.artifact.manifest.displayName,
          runtimePacks: runtimePacksOf(input.plugin),
        },
        reason: input.reason,
      })
    const vmSetup = yield* Effect.serviceOption(VmSetupService)
    if (Option.isSome(vmSetup) && setsUpVms(input.plugin))
      yield* vmSetup.value.inputsChanged({}).pipe(Effect.ignore)
  })

const usesPlugin = (plugin: LoadedPlugin) => {
  const packIds = new Set(runtimePacksOf(plugin).map((pack) => pack.packId))
  return (place: PreparedTaskPlace) =>
    place.processorPluginId === plugin.pluginId ||
    (place.packs.binding.resolution.requirementPlan?.requirements ?? []).some(
      (requirement) => packIds.has(requirement.packId),
    )
}

const withdrawHarnessFromSpace = (input: {
  readonly plugin: LoadedPlugin
  readonly spaceId: string
}) =>
  Effect.gen(function* () {
    const places = yield* Effect.serviceOption(TaskPlaceRuntime)
    if (Option.isNone(places)) return
    yield* places.value.invalidateWhere(
      (place) =>
        place.spaceId === input.spaceId &&
        place.processorPluginId === input.plugin.pluginId,
    )
    yield* places.value.retireInstances({
      pluginId: input.plugin.pluginId,
      spaceId: input.spaceId,
    })
  })

const deactivate = (plugin: LoadedPlugin) =>
  Effect.gen(function* () {
    const places = yield* Effect.serviceOption(TaskPlaceRuntime)
    if (Option.isSome(places)) {
      yield* places.value.invalidateWhere(usesPlugin(plugin))
      yield* places.value.endPlugin(plugin.pluginId)
    }
    yield* reconcileRuntimePacks(
      reconciliationOf({
        plugin,
        active: false,
        trigger: "bundle-lifecycle",
        at: new Date().toISOString(),
      }),
    )
    const eager = yield* Effect.serviceOption(RuntimePackEagerAcquisition)
    if (Option.isSome(eager))
      yield* eager.value
        .pluginDeactivated({ pluginId: plugin.pluginId })
        .pipe(Effect.ignore)
    const vmSetup = yield* Effect.serviceOption(VmSetupService)
    if (Option.isSome(vmSetup) && setsUpVms(plugin))
      yield* vmSetup.value.inputsChanged({}).pipe(Effect.ignore)
  })

const retireReplacedBuilds = (input: {
  readonly replaced: ReadonlyArray<LoadedPlugin>
  readonly added: ReadonlyArray<LoadedPlugin>
}) =>
  Effect.gen(function* () {
    if (input.replaced.length === 0) return
    const lifecycle = yield* Effect.serviceOption(PluginRuntimeLifecycleService)
    if (Option.isNone(lifecycle)) return
    yield* lifecycle.value.retireReplacedBuilds({
      pluginKeys: input.replaced.map((plugin) => plugin.pluginKey),
      places: [...input.replaced, ...input.added].some(providesPlaces),
    })
  })

const replanSpaceVmSetups = (spaces: LoadedPluginChange["spaces"]) =>
  Effect.gen(function* () {
    const vmSetup = yield* Effect.serviceOption(VmSetupService)
    if (Option.isNone(vmSetup)) return
    if (spaces === "all") {
      yield* vmSetup.value.inputsChanged({})
      return
    }
    for (const spaceId of spaces) {
      yield* prebuildSpaceVmSetups(spaceId)
      yield* vmSetup.value.inputsChanged({ spaceId })
    }
  })

const providesModelGraph = (plugin: LoadedPlugin) =>
  providerCapabilityIds(
    plugin.artifact.contributions.contributes.providers,
    "model_graph_provider",
    "providerId",
  ).length > 0

const modelGraphHolders = (plugins: ReadonlyArray<LoadedPlugin>) =>
  Effect.gen(function* () {
    const places = plugins
      .filter(providesModelGraph)
      .flatMap((plugin) => [...plugin.places])
    const spaceIds = places.flatMap((place) =>
      place.person === null ? [place.spaceId] : [],
    )
    const { db } = yield* SqliteGatewayDatabase
    const owners =
      spaceIds.length === 0
        ? []
        : yield* db
            .select({ personId: outerUserSpaces.ownerPrincipalId })
            .from(outerUserSpaces)
            .where(
              and(
                inArray(outerUserSpaces.id, spaceIds),
                eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
              ),
            )
            .all()
    return new Set([
      ...places.flatMap((place) =>
        place.person === null ? [] : [place.person],
      ),
      ...owners.map((owner) => owner.personId),
    ])
  })

const ensureModelGraphsOf = (plugins: ReadonlyArray<LoadedPlugin>) =>
  Effect.gen(function* () {
    const refresh = yield* Effect.serviceOption(OuterModelGraphRefreshService)
    if (Option.isNone(refresh)) return
    const pluginIds = new Set(
      plugins.filter(providesModelGraph).map((plugin) => plugin.pluginId),
    )
    if (pluginIds.size === 0) return
    for (const personId of yield* modelGraphHolders(plugins)) {
      const sources = (yield* listActiveGatewayPluginRuntimeSourcesForUser(
        personId,
      )).filter((source) => pluginIds.has(source.pluginId))
      yield* Effect.forEach(
        sources,
        (source) =>
          refresh.value.ensureSourceCurrent({
            source,
            personId,
            scope: { scope: "user", personId },
          }),
        { discard: true },
      )
      yield* publishSpaceProjectionChange({
        personId,
        scope: "user",
        projection: "account",
        source: "model-graph",
        reason: "model_graph_refreshed",
        areas: ["capabilities"],
      })
      yield* wakeWaitingAttempts(["model"])
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("plugin.model_graphs_unrefreshed", {
            pluginIds: plugins.map((plugin) => plugin.pluginId),
            cause,
          }),
    ),
  )

const runnersStarting = (places: Option.Option<TaskPlaceRuntime["Service"]>) =>
  Option.isNone(places)
    ? Effect.succeed(new Set<string>())
    : places.value.snapshot.pipe(
        Effect.map(
          (hosts) =>
            new Set(
              hosts.flatMap((host) =>
                host.places.flatMap((place) =>
                  place.workPending ? [place.taskId] : [],
                ),
              ),
            ),
        ),
      )

function holdsPluginsInEffect(task: TaskView, starting: ReadonlySet<string>) {
  return (
    !taskAlwaysOn(task) &&
    taskBlocksUserRuntimeRefresh(task) &&
    (starting.has(task.taskId) ||
      !task.attempts.some((attempt) => attempt.waiting !== undefined))
  )
}

const liveTaskProbe =
  (input: {
    readonly tasks: TaskQueryApi
    readonly places: Option.Option<TaskPlaceRuntime["Service"]>
  }): LiveTaskProbe =>
  (space) =>
    Effect.gen(function* () {
      const starting = yield* runnersStarting(input.places)
      return (yield* input.tasks.listTaskUnsettledOrAttempting()).some(
        (task) =>
          holdsPluginsInEffect(task, starting) &&
          (space.account
            ? task.identity.personId === space.ownerId
            : task.spaceRef.spaceId === space.spaceId),
      )
    }).pipe(Effect.orElseSucceed(() => false))

export const PluginsStartRestoredFromBackup = Context.Reference<boolean>(
  "@outer/distro/PluginsStartRestoredFromBackup",
  { defaultValue: () => false },
)

export const startPluginActivation = Effect.gen(function* () {
  const restoredFromBackup = yield* PluginsStartRestoredFromBackup
  const loaded = yield* LoadedPlugins
  const tasks = yield* Effect.serviceOption(TaskQueryService)
  if (Option.isSome(tasks))
    yield* loaded.bindLiveTask(
      liveTaskProbe({
        tasks: tasks.value,
        places: yield* Effect.serviceOption(TaskPlaceRuntime),
      }),
    )
  const booted = yield* loaded.current
  const revision = yield* ActiveGatewayPluginRuntimeSourcesRevisionService
  const services = yield* Effect.context()
  const modelGraphRefreshes = yield* FiberSet.make<void>()
  const withdrawals = yield* FiberSet.make<void>()
  yield* loaded.changes.pipe(
    Stream.runForEach((change) =>
      Effect.gen(function* () {
        yield* revision
          .invalidate({ reason: "pinned_plugins_changed" })
          .pipe(Effect.ignore)
        const kept = new Set(change.added.map((plugin) => plugin.pluginId))
        for (const plugin of change.removed)
          if (!kept.has(plugin.pluginId)) yield* deactivate(plugin)
        for (const withdrawn of change.withdrawn)
          yield* FiberSet.run(withdrawals, withdrawHarnessFromSpace(withdrawn))
        for (const plugin of change.added)
          yield* activate({ plugin, reason: "plugin-enabled" })
        yield* retireReplacedBuilds({
          replaced: change.removed.filter((plugin) =>
            kept.has(plugin.pluginId),
          ),
          added: change.added,
        })
        yield* replanSpaceVmSetups(change.spaces)
        yield* FiberSet.run(
          modelGraphRefreshes,
          ensureModelGraphsOf(change.added),
        )
        const declarations = yield* Effect.serviceOption(SpaceConverge)
        if (
          Option.isSome(declarations) &&
          (change.spaces === "all" || change.spaces.size > 0)
        )
          yield* declarations.value
            .convergeHeld(change.spaces === "all" ? undefined : change.spaces)
            .pipe(
              Effect.catch((cause) =>
                Effect.logError(
                  "The Spaces held here did not converge after a plugin changed",
                  {
                    pluginIds: [...change.added, ...change.removed].map(
                      (plugin) => plugin.pluginId,
                    ),
                    cause,
                  },
                ),
              ),
            )
      }).pipe(
        Effect.provide(services),
        survivingARound(
          "plugin_activation_died",
          "Applying a change to the pinned plugins died; the next change is applied when it arrives.",
        ),
      ),
    ),
    Effect.forkScoped,
  )
  yield* Effect.forEach(
    booted.plugins,
    (plugin) =>
      Effect.gen(function* () {
        const still = (yield* loaded.latest).plugins.some(
          (held) => held.pluginKey === plugin.pluginKey,
        )
        if (still)
          yield* activate({
            plugin,
            reason: restoredFromBackup ? "plugin-enabled" : "plugin-active",
          })
      }),
    { discard: true },
  ).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logError(
            "The plugins' Runtime Packs could not be reconciled at startup; the next plugin change does.",
            { cause: Cause.pretty(cause) },
          ),
    ),
    Effect.ensuring(markPluginsActivated),
    afterGatewayStarted,
    Effect.forkScoped,
  )
  yield* roundsOnTableWrites({
    database: yield* SqliteGatewayDatabase,
    tables: PLUGIN_PLACEMENT_TABLES,
    round: loaded.retryUnavailable.pipe(
      Effect.flatMap((set) =>
        Effect.map(
          loaded.changesWaitForIdle,
          (waiting) =>
            waiting ||
            set.refused.some((entry) => entry.reason === "copy_unavailable"),
        ),
      ),
      Effect.flatMap((retrySoon) =>
        retrySoon ? Clock.currentTimeMillis : Effect.succeed(NO_DUE_TIME),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("plugin.pins_unread", { cause }).pipe(
              Effect.andThen(Clock.currentTimeMillis),
            ),
      ),
    ),
    spacingMillis: PLUGIN_PLACEMENT_SPACING_MILLIS,
    idleMillis: PLUGIN_PLACEMENT_IDLE_MILLIS,
  }).pipe(Effect.forkScoped)
})

export const pluginRuntimePackActivityLayer = Layer.effect(
  RuntimePackSupplyPluginActivity,
  Effect.gen(function* () {
    const snapshot = yield* LoadedPluginsSnapshot
    const binding = yield* LoadedPluginsBinding
    return RuntimePackSupplyPluginActivity.of({
      active: (pluginId) =>
        loadedPluginCopies.pipe(
          Effect.provideService(LoadedPluginsSnapshot, snapshot),
          Effect.provideService(LoadedPluginsBinding, binding),
          Effect.map((plugins) =>
            plugins.some((plugin) => plugin.pluginId === pluginId),
          ),
        ),
    })
  }),
)
