import { gatewayStandsDown, gatewayStoodDown } from "#outer/lead/stand-down"
import { sayStopping } from "#outer/lead/computer-status-object"
import { releaseClaimsBeforeAway } from "#outer/task/core/claims-away"
import {
  NO_DUE_TIME,
  roundsOnTableWrites,
  watchTableWrites,
} from "#outer/database/table-writes"
import { removeOtherExecutableCopies } from "#outer/runtime-executable/executable-digest"
import {
  currentRuntimeExecutableIdentity,
  isCompiledRuntimeExecutable,
} from "#outer/runtime-executable/identity"
import {
  afterGatewayStarted,
  afterPluginsActivated,
  markGatewayStopping,
} from "#outer/runtime/gateway-started"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { managedPolicyRevision } from "#outer/managed-policy/policy-revision"
import { SpaceConverge } from "#outer/spaces/space-converge-service"
import { startCommandDelivery } from "#outer/journal/command-delivery-runtime"
import { carryOverProviderKeys } from "#outer/fleet/provider-credentials"
import { warmLentAccounts } from "#outer/plugins/account-copies"
import { carryOverModelLogins } from "#outer/plugins/model-account-carry"
import { refreshModelAccountRuntime } from "#outer/users/model-accounts-changed"
import { UsersAuthService } from "@outer/gate"
import {
  Cause,
  Clock,
  Deferred,
  Exit,
  PubSub,
  Scope,
  Effect,
  Option,
  Schedule,
  Stream,
} from "effect"
import { serverSetupCompletedOf } from "#outer/users/server-setup-completed"
import { startSpaceRetentionSchedule } from "#outer/retention/scheduler"
import { startSubstrateBackupSchedule } from "#outer/database/substrate-backup-schedule"
import * as EffectLogger from "#outer/effect/logger"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { openPluginInstallHub } from "#outer/plugins/plugin-install-list"
import { startPluginBuildContent } from "#outer/plugins/plugin-build-content"
import {
  isAnyOwnerSyncingTip,
  tipSyncDoneHub,
  waitUntilTipSyncIdle,
} from "#outer/lead/lead-sync-signals"
import { listActiveGatewayPluginRuntimeSources } from "#outer/plugins/plugin-sources"
import { TaskReplayService } from "#outer/task/replay/service"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { syncPersonalMarketplaces } from "#outer/plugins/personal-marketplaces"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { RuntimePackLifecycleService } from "#outer/runtime-packs/lifecycle"
import {
  currentRuntimePackTarget,
  RuntimePackOperationAuthority,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"
import { RUNTIME_PACK_ENVIRONMENT_POLICIES } from "@outer/services/runtime-executable"
import { startRuntimePackUpdateChecks } from "#outer/runtime-packs/eager-acquisition"
import { startVmSetupSnapshotSweep } from "#outer/vm-setup/service"
import { PlaceDriverRegistry } from "#outer/execution-host/place-driver-registry"
import { startVmSetupForAttachedPlaces } from "#outer/vm-setup/attached-places"
import { startPrewarmConverge } from "#outer/folders/prewarm-tasks"
import { RuntimePackRepository } from "#outer/runtime-packs/repository"
import {
  ToolProgramLifecycleRepository,
  toolProgramLifecycleRepositoryLayer,
} from "#outer/task/invocation/tool-program-lifecycle-repository"
import { ensurePluginGatewayServicesForSource } from "#outer/runtime/services/plugin-runtime/user-service-runtime"
import { OuterRuntimeLifecycleReadiness } from "#outer/runtime/services/runtime-lifecycle-readiness"
import { OuterUserRuntimeSupervisor } from "#outer/runtime/services/user-runtime-supervisor"
import { ProductPluginLifecycleService } from "#outer/plugins/product-plugins"
import {
  recordUpdatedFor,
  releaseUpdatedFor,
  runningRelease,
} from "#outer/plugins/built-in-plugins-release"
import { reportDesktopStartupPhase } from "#outer/runtime/services/desktop-startup-progress"
import * as Crypto from "@outer/utils/crypto"

const log = EffectLogger.create({ service: "runtime.lifecycle" })

function startTaskReplayRecovery() {
  return Effect.gen(function* () {
    const replayStartedAt = yield* Clock.currentTimeMillis
    const replay = yield* TaskReplayService
    const replayResults = yield* replay.recoverAll()
    yield* log.info("Runtime lifecycle Task replay recovery returned", {
      recoveredTaskCount: replayResults.length,
      diagnosticCount: replayResults.reduce(
        (count, result) => count + result.diagnostics.length,
        0,
      ),
      durationMs: (yield* Clock.currentTimeMillis) - replayStartedAt,
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : log.error("Runtime lifecycle Task replay recovery failed", {
            cause: Cause.pretty(cause),
          }),
    ),
    afterGatewayStarted,
    Effect.forkScoped,
    Effect.asVoid,
  )
}

const SETUP_STATUS_RETRY = "1 second"

function startGatewayPluginServices() {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const loaded = yield* (yield* LoadedPlugins).retryUnavailable
    const sources = yield* listActiveGatewayPluginRuntimeSources()
    yield* log.info("Gateway plugin services startup started", {
      pluginCount: sources.length,
    })
    const pinnedPluginCount = loaded.plugins.length + loaded.refused.length
    if (sources.length === 0 && pinnedPluginCount > 0)
      yield* log.error(
        "Gateway plugin services startup started no service although plugins are pinned",
        { pinnedPluginCount },
      )
    for (const source of sources) {
      const sourceStartedAt = yield* Clock.currentTimeMillis
      yield* log.debug("Gateway plugin service startup started", {
        pluginKey: source.pluginKey,
        pluginId: source.pluginId,
        artifactFingerprint: source.artifactFingerprint,
      })
      yield* ensurePluginGatewayServicesForSource({ source }).pipe(
        Effect.tap(() =>
          Effect.gen(function* () {
            yield* log.debug("Gateway plugin service startup completed", {
              pluginKey: source.pluginKey,
              pluginId: source.pluginId,
              artifactFingerprint: source.artifactFingerprint,
              durationMs: (yield* Clock.currentTimeMillis) - sourceStartedAt,
            })
          }),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.gen(function* () {
                yield* log.warn("Gateway plugin service startup failed", {
                  pluginKey: source.pluginKey,
                  pluginId: source.pluginId,
                  artifactFingerprint: source.artifactFingerprint,
                  durationMs:
                    (yield* Clock.currentTimeMillis) - sourceStartedAt,
                  error: Cause.pretty(cause),
                })
              }),
        ),
      )
    }
    yield* log.info("Gateway plugin services startup completed", {
      pluginCount: sources.length,
      durationMs: (yield* Clock.currentTimeMillis) - startedAt,
    })
  })
}

function reconcileProductRuntimePacksAtBoot() {
  return Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const requirements = Object.values(distribution.runtimePackRequirements)
    const localComputer = yield* LocalComputerIdentity
    const selectedComputerId = (yield* localComputer.current()).computerId
    const lifecycle = yield* RuntimePackLifecycleService
    const hostTarget = yield* currentRuntimePackTarget()
    if (requirements.length === 0) {
      yield* lifecycle
        .collectGarbage({
          selectedComputerId,
          hostTarget,
          retainPrevious: 0,
        })
        .pipe(
          Effect.catch((cause) =>
            log.warn("Unused runtime packs could not be removed", {
              errorMessage: cause.message,
            }),
          ),
          afterPluginsActivated,
          Effect.forkScoped,
        )
      return
    }
    const authority = yield* RuntimePackOperationAuthority
    const repository = yield* RuntimePackRepository
    const environment = yield* runtimePackHostEnvironment
    const outcome = yield* authority.converge({
      selectedComputerId,
      requirements,
      environment,
      trigger: "computer-boot",
      scopeKind: "product",
      scopeId: distribution.identity.id,
    })
    const consumerId = `product:${distribution.identity.id}`
    if (outcome.state === "available" && outcome.resolutionSet) {
      yield* repository.bindConsumerRoot({
        consumerId,
        selectedComputerId,
        resolutionSetId: `resolution:${outcome.resolutionSet.resolutionSetFingerprint}`,
        boundAt: new Date().toISOString(),
      })
    } else {
      yield* repository.ensureConsumerRootReleased({
        consumerId,
        releasedAt: new Date().toISOString(),
      })
    }
    yield* lifecycle
      .collectGarbage({
        selectedComputerId,
        hostTarget,
        retainPrevious:
          RUNTIME_PACK_ENVIRONMENT_POLICIES[environment]
            .retainedRollbackGenerations,
      })
      .pipe(
        Effect.catch((cause) =>
          log.warn("Unused runtime packs could not be removed", {
            errorMessage: cause.message,
          }),
        ),
        afterGatewayStarted,
        Effect.forkScoped,
      )
  })
}

export function reconcileToolProgramsAtProductBoot<A, E, R>(
  startProductRuntime: Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const reconciledAt = new Date(startedAt).toISOString()
    const reconciledToolPrograms = yield* ToolProgramLifecycleRepository.use(
      (repository) =>
        repository.reconcileProcessBoundaryLoss({
          now: reconciledAt,
          retentionExpiresAt: new Date(
            startedAt + 24 * 60 * 60_000,
          ).toISOString(),
        }),
    ).pipe(Effect.provide(toolProgramLifecycleRepositoryLayer))
    yield* log.info("Tool Program startup loss reconciliation completed", {
      reconciled: reconciledToolPrograms.reconciled.length,
    })
    return yield* startProductRuntime
  })
}

export function updateBuiltInPluginsAtBoot() {
  return Effect.gen(function* () {
    const lifecycle = yield* Effect.serviceOption(ProductPluginLifecycleService)
    if (Option.isNone(lifecycle)) return
    const marketplace = Option.flatMap(
      yield* Effect.serviceOption(ProductDistributionService),
      (distribution) => Option.fromNullishOr(distribution.marketplace),
    )
    const downloaded = Option.isSome(marketplace)
      ? yield* marketplace.value.appUpdateReady
      : false
    const release = yield* runningRelease
    const updatedFor = yield* releaseUpdatedFor.pipe(
      Effect.catch((cause) =>
        log
          .warn(
            "The release the built-in plugins were updated for was not read",
            {
              errorMessage: cause.message,
            },
          )
          .pipe(Effect.as(Option.none<string>())),
      ),
    )
    if (!downloaded && Option.getOrUndefined(updatedFor) === release) {
      yield* log.info(
        "Built-in plugins were updated for this build of the app on an earlier start",
      )
      yield* Effect.gen(function* () {
        yield* waitUntilTipSyncIdle(database)
        yield* lifecycle.value.followInstalls.pipe(
          Effect.catch((cause) =>
            log.error("The installed plugins could not be followed", {
              errorMessage: cause.message,
            }),
          ),
        )
        yield* lifecycle.value.pinRequiredPlugins.pipe(
          Effect.catch((cause) =>
            log.error("Plugins a managed policy requires were not pinned", {
              errorMessage: cause.message,
            }),
          ),
        )
        yield* lifecycle.value.collectUnusedBuilds
      }).pipe(afterGatewayStarted, Effect.forkScoped)
      return
    }
    const crypto = yield* Crypto.Crypto
    const report = (phase: Parameters<typeof reportDesktopStartupPhase>[0]) =>
      reportDesktopStartupPhase(phase).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
      )
    const update = (onUpdating: Effect.Effect<void>) =>
      lifecycle.value.updateBuiltIns({ downloaded, onUpdating }).pipe(
        Effect.map((outcome) => ({ ...outcome, failed: false })),
        Effect.catch((cause) =>
          log
            .error("Built-in plugins could not be updated at startup", {
              errorMessage: cause.message,
            })
            .pipe(
              Effect.as({
                updated: 0,
                unplaced: 0,
                waiting: false,
                failed: true,
              }),
            ),
        ),
      )
    const database = yield* SqliteGatewayDatabase
    const recordWhenComplete = (
      outcome: Effect.Success<ReturnType<typeof update>>,
    ) =>
      outcome.failed || outcome.waiting || outcome.unplaced > 0
        ? Effect.void
        : recordUpdatedFor(release).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.catch((cause) =>
              log.warn(
                "The release the built-in plugins were updated for was not kept; the next start updates them again",
                { errorMessage: cause.message },
              ),
            ),
          )
    const onceRecorded = (
      nextRecords: Effect.Effect<void>,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* nextRecords
        const again = yield* update(
          log.info(
            "Updating the built-in plugins this computer could not update before the records they need were here",
          ),
        )
        if (again.waiting) return yield* onceRecorded(nextRecords)
        yield* recordWhenComplete(again)
        return yield* log.info("Built-in plugins updated to the app's build", {
          updated: again.updated,
        })
      })
    const startedAt = yield* Clock.currentTimeMillis
    let announced = false
    const outcome = yield* update(
      Effect.gen(function* () {
        announced = true
        yield* log.info("Updating built-in plugins to the app's build")
        yield* report("updating_plugins")
      }),
    )
    yield* recordWhenComplete(outcome)
    yield* lifecycle.value.collectUnusedBuilds.pipe(
      afterGatewayStarted,
      Effect.forkScoped,
    )
    if (outcome.waiting) {
      yield* log.info(
        "Some built-in plugins wait until the records they need are here, and are updated then.",
      )
      const records = yield* watchTableWrites(database, ["outer_records"])
      yield* Effect.forkScoped(onceRecorded(records.wait(NO_DUE_TIME)))
    }
    if (downloaded && Option.isSome(marketplace))
      yield* marketplace.value.markAppCurrent
    if (!announced) return
    yield* log.info("Built-in plugins updated to the app's build", {
      updated: outcome.updated,
      durationMs: (yield* Clock.currentTimeMillis) - startedAt,
    })
    yield* report("starting_gateway")
  })
}

export function startPluginStoreFollow() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const lifecycle = yield* Effect.serviceOption(ProductPluginLifecycleService)
    if (Option.isNone(lifecycle)) return
    const follow = lifecycle.value.followInstalls.pipe(
      Effect.catch((cause) =>
        log.error("A plugin that was installed could not be fetched", {
          errorMessage: cause.message,
        }),
      ),
    )
    yield* startPluginBuildContent(follow)
    let deferredFollow = false
    const runFollowWhenTipReady = Effect.gen(function* () {
      if (yield* isAnyOwnerSyncingTip(database)) {
        deferredFollow = true
        return
      }
      deferredFollow = false
      yield* follow
    })
    const tipDone = yield* PubSub.subscribe(yield* tipSyncDoneHub(database))
    yield* Effect.forever(
      PubSub.take(tipDone).pipe(
        Effect.flatMap(() =>
          Effect.gen(function* () {
            if (!deferredFollow || (yield* isAnyOwnerSyncingTip(database)))
              return
            deferredFollow = false
            yield* follow
          }),
        ),
      ),
    ).pipe(Effect.forkScoped)
    const hub = yield* openPluginInstallHub(database)
    yield* Stream.fromPubSub(hub).pipe(
      Stream.debounce("200 millis"),
      Stream.runForEach(() => runFollowWhenTipReady),
      Effect.forkScoped,
    )
    const triedAgainAt = Clock.currentTimeMillis.pipe(
      Effect.map((now) => now + QUEUED_PLUGIN_CHANGE_IDLE_MILLIS),
    )
    yield* roundsOnTableWrites({
      database,
      tables: [
        ...QUEUED_PLUGIN_CHANGE_ARRIVALS,
        ...QUEUED_PLUGIN_CHANGE_PROGRESS,
      ],
      arrivalTables: QUEUED_PLUGIN_CHANGE_ARRIVALS,
      round: lifecycle.value.settleQueued.pipe(
        Effect.flatMap(({ stillQueued }) =>
          stillQueued ? triedAgainAt : Effect.succeed(NO_DUE_TIME),
        ),
        Effect.catch((cause) =>
          log
            .error("A queued plugin change could not be tried", {
              errorMessage: cause.message,
            })
            .pipe(Effect.andThen(triedAgainAt)),
        ),
      ),
      spacingMillis: QUEUED_PLUGIN_CHANGE_SPACING_MILLIS,
    }).pipe(Effect.forkScoped)
  })
}

const MARKETPLACE_REFRESH_INTERVAL = "1 hour"
const MARKETPLACE_UNREACHED_RETRY_INTERVAL = "1 minute"
const QUEUED_PLUGIN_CHANGE_SPACING_MILLIS = 30_000
const QUEUED_PLUGIN_CHANGE_IDLE_MILLIS = 300_000
const QUEUED_PLUGIN_CHANGE_ARRIVALS = [
  "outer_plugin_line_intents",
  "outer_plugin_data_deletions",
]
const QUEUED_PLUGIN_CHANGE_PROGRESS = [
  "outer_tasks",
  "outer_execution_attempts",
  "outer_records",
  "outer_paired_computers",
]

export function startMarketplaceRefresh() {
  return Effect.gen(function* () {
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    const marketplace = Option.flatMap(distribution, (value) =>
      Option.fromNullishOr(value.marketplace),
    )
    if (Option.isNone(marketplace)) return
    const lifecycle = yield* Effect.serviceOption(ProductPluginLifecycleService)
    if (Option.isSome(lifecycle)) {
      const database = yield* SqliteGatewayDatabase
      let seenPolicyRevision = managedPolicyRevision(database)
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          const revision = managedPolicyRevision(database)
          if (revision === seenPolicyRevision) return
          seenPolicyRevision = revision
          yield* lifecycle.value.pinRequiredPlugins.pipe(
            Effect.catch((cause) =>
              log.error("Plugins a managed policy requires were not pinned", {
                errorMessage: cause.message,
              }),
            ),
          )
        }).pipe(Effect.repeat(Schedule.spaced("30 seconds"))),
      )
    }
    const settleAppUpdate = Effect.gen(function* () {
      if (Option.isNone(lifecycle)) return
      if (!(yield* marketplace.value.appUpdateReady)) return
      const { updated } = yield* lifecycle.value.updateBuiltIns({
        downloaded: true,
        onUpdating: log.info(
          "Updating downloaded plugins to the newest builds for this app",
        ),
      })
      yield* lifecycle.value.collectUnusedBuilds
      yield* marketplace.value.markAppCurrent
      yield* log.info("Downloaded plugins updated for this app", { updated })
    })
    const refresh = marketplace.value.refresh.pipe(
      Effect.tap((feeds) =>
        log.info("Plugin marketplaces read", {
          reachable: feeds.filter((feed) => feed.reachable === true).length,
          unreachable: feeds.filter((feed) => feed.reachable === false).length,
        }),
      ),
      Effect.tap((feeds) =>
        Effect.forEach(
          feeds.filter((feed) => feed.reachable === false),
          (feed) =>
            log.warn("A plugin marketplace could not be read", {
              address: feed.address,
              errorMessage: feed.error ?? "No reason was given.",
            }),
          { discard: true },
        ),
      ),
      Effect.flatMap((feeds) =>
        settleAppUpdate.pipe(
          Effect.as(feeds.some((feed) => feed.reachable === false)),
        ),
      ),
      Effect.catch((cause) =>
        log
          .error("The plugin marketplaces could not be read", {
            errorMessage: cause.message,
          })
          .pipe(Effect.as(true)),
      ),
    )
    yield* Effect.forkScoped(
      syncPersonalMarketplaces.pipe(
        Effect.catch((cause) =>
          log.error("Personal plugin marketplaces could not be read", {
            errorMessage: cause.message,
          }),
        ),
        Effect.andThen(
          refresh.pipe(
            Effect.flatMap((unreached) =>
              Effect.sleep(
                unreached
                  ? MARKETPLACE_UNREACHED_RETRY_INTERVAL
                  : MARKETPLACE_REFRESH_INTERVAL,
              ),
            ),
            Effect.forever,
          ),
        ),
      ),
    )
  })
}

function startRemovingOtherExecutableCopies() {
  if (!isCompiledRuntimeExecutable()) return Effect.void
  return removeOtherExecutableCopies(
    currentRuntimeExecutableIdentity().sha256.replace(/^sha256:/u, ""),
  ).pipe(
    Effect.catch((cause) =>
      log.warn("Copies of earlier builds of this app could not be removed", {
        errorMessage: String(cause),
      }),
    ),
    afterGatewayStarted,
    Effect.forkScoped,
  )
}

export function startOuterRuntimeLifecycle() {
  return Effect.gen(function* () {
    const readiness = yield* Effect.serviceOption(
      OuterRuntimeLifecycleReadiness,
    )
    const startedAt = yield* Clock.currentTimeMillis
    yield* log.info("Runtime lifecycle startup started")
    yield* startRemovingOtherExecutableCopies()
    yield* reconcileProductRuntimePacksAtBoot()
    yield* startRuntimePackUpdateChecks()
    yield* startVmSetupSnapshotSweep()
    yield* startVmSetupForAttachedPlaces()
    yield* startPrewarmConverge()
    const declarations = yield* Effect.serviceOption(SpaceConverge)
    if (Option.isSome(declarations))
      yield* declarations.value.convergeHeld().pipe(
        Effect.catch((cause) =>
          log.error("The Spaces held here did not converge at startup", {
            errorMessage: cause.message,
          }),
        ),
        Effect.forkScoped,
      )
    yield* startCommandDelivery()
    yield* warmLentAccounts().pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : log.warn("Lent sign-ins could not be warmed", {
              cause: Cause.pretty(cause),
            }),
      ),
      afterGatewayStarted,
      Effect.forkScoped,
    )
    yield* carryOverModelLogins().pipe(
      Effect.tap((people) =>
        people.size === 0
          ? Effect.void
          : log
              .info("Model logins became plugin accounts", {
                people: people.size,
              })
              .pipe(
                Effect.andThen(
                  Effect.forEach(people, (personId) =>
                    refreshModelAccountRuntime({
                      personId,
                      reason: "plugin_accounts:carried",
                    }),
                  ),
                ),
              ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : log.warn("Model logins could not become plugin accounts yet", {
              cause: Cause.pretty(cause),
            }),
      ),
      afterGatewayStarted,
      Effect.forkScoped,
    )
    yield* carryOverProviderKeys().pipe(
      Effect.tap((carried) =>
        carried === 0
          ? Effect.void
          : log.info("Provider keys became plugin accounts", { carried }),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : log.warn("Provider keys could not become plugin accounts yet", {
              cause: Cause.pretty(cause),
            }),
      ),
      afterGatewayStarted,
      Effect.forkScoped,
    )
    const supervisor = yield* OuterUserRuntimeSupervisor
    const auth = yield* UsersAuthService
    const setupStartedAt = yield* Clock.currentTimeMillis
    const setup = yield* auth.getSetupStatus()
    yield* log.info("Runtime lifecycle setup status resolved", {
      setupRequired: setup.setupRequired,
      durationMs: (yield* Clock.currentTimeMillis) - setupStartedAt,
    })
    yield* startSubstrateBackupSchedule()
    const startGatewayServices = Effect.gen(function* () {
      yield* log.debug("Gateway plugin services startup scheduled")
      return yield* startGatewayPluginServices().pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : log.error("Gateway plugin services startup failed", {
                cause: Cause.pretty(cause),
              }),
        ),
        afterGatewayStarted,
        Effect.forkScoped,
      )
    })
    const startMaintenance = startSpaceRetentionSchedule().pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : log.error("The Space retention schedule could not start", {
              cause: Cause.pretty(cause),
            }),
      ),
      afterGatewayStarted,
      Effect.forkScoped,
    )
    if (setup.setupRequired) {
      yield* log.info(
        "Runtime lifecycle startup deferred until setup completes",
        {
          durationMs: (yield* Clock.currentTimeMillis) - startedAt,
        },
      )
      const setupCompleted = yield* serverSetupCompletedOf(
        yield* SqliteGatewayDatabase,
      )
      yield* auth.getSetupStatus().pipe(
        Effect.map((status) => status.setupRequired),
        Effect.catch((error) =>
          log
            .warn("Setup status could not be read; checking again", {
              error: String(error),
            })
            .pipe(
              Effect.andThen(Effect.sleep(SETUP_STATUS_RETRY)),
              Effect.as(true),
            ),
        ),
        Effect.tap((required) =>
          required ? Deferred.await(setupCompleted) : Effect.void,
        ),
        Effect.repeat({ until: (required) => !required }),
        Effect.andThen(
          log.info("Runtime lifecycle startup resumed after setup completed"),
        ),
        Effect.andThen(startGatewayServices),
        Effect.andThen(startMaintenance),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : log.error("Runtime lifecycle startup after setup failed", {
                cause: Cause.pretty(cause),
              }),
        ),
        Effect.forkScoped,
      )
      yield* supervisor.startMonitor()
      if (Option.isSome(readiness)) yield* readiness.value.markReady
      return
    }
    yield* startGatewayServices
    const recoveryStartedAt = yield* Clock.currentTimeMillis
    yield* supervisor.recoverOnGatewayStart()
    yield* log.info("Runtime lifecycle gateway recovery returned", {
      durationMs: (yield* Clock.currentTimeMillis) - recoveryStartedAt,
    })
    yield* startTaskReplayRecovery()
    yield* startMaintenance
    const monitorStartedAt = yield* Clock.currentTimeMillis
    yield* supervisor.startMonitor()
    if (Option.isSome(readiness)) yield* readiness.value.markReady
    yield* log.info("Runtime lifecycle startup completed", {
      monitorStartDurationMs:
        (yield* Clock.currentTimeMillis) - monitorStartedAt,
      durationMs: (yield* Clock.currentTimeMillis) - startedAt,
    })
  })
}

export function untilStandDown<A, E, R>(start: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const work = yield* Scope.fork(yield* Effect.scope)
    const scheduler = yield* AttemptSchedulerService
    yield* gatewayStandsDown.pipe(
      Effect.andThen(markGatewayStopping),
      Effect.andThen(
        Effect.forEach(
          [
            Scope.close(work, Exit.void).pipe(Effect.asVoid),
            scheduler.shutdown().pipe(Effect.asVoid, Effect.orDie),
            stopOuterRuntimeLifecycle().pipe(Effect.asVoid, Effect.orDie),
          ],
          (stop) =>
            stop.pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning(
                      "Part of this duplicate computer's runtime did not stop cleanly.",
                      { cause: Cause.pretty(cause) },
                    ),
              ),
            ),
          { concurrency: "unbounded", discard: true },
        ),
      ),
      Effect.forkScoped,
    )
    return yield* Scope.provide(work)(start)
  })
}

export function prepareOuterRuntimeToStop() {
  return Effect.gen(function* () {
    const askedAt = yield* Clock.currentTimeMillis
    yield* markGatewayStopping
    if (Option.isSome(gatewayStoodDown())) return
    yield* sayStopping
    const scheduler = yield* AttemptSchedulerService
    yield* scheduler.shutdown()
    yield* releaseClaimsBeforeAway({
      reason: "this computer's Gateway stops",
      stopTurns: false,
      onlyWhereAnotherCanTake: false,
      withinMs: 10_000,
      askedAt,
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "This computer's claims were not all released before its Gateway stopped; the next start releases those with nothing to do.",
              { cause },
            ),
      ),
    )
  }).pipe(Effect.interruptible, Effect.timeout("12 seconds"))
}

export function stopOuterRuntimeLifecycle() {
  return Effect.gen(function* () {
    const supervisor = yield* OuterUserRuntimeSupervisor
    yield* supervisor.stopAll()
    const placeDrivers = yield* Effect.serviceOption(PlaceDriverRegistry)
    if (Option.isSome(placeDrivers)) yield* placeDrivers.value.closeForStop
  })
}
