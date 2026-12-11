import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  GatewayEventBus,
  GatewayRuntimePlanContext,
  UserRuntimeService,
  type UserRuntimeServiceApi,
  UsersAuthService,
} from "@outer/gate"
import { RuntimeExecutable } from "@outer/services/runtime-executable"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import {
  Cause,
  Clock,
  Context as EffectContext,
  Deferred,
  Effect,
  Fiber,
  Layer,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { captureProcessSpawner } from "@outer/process-environment/process"
import { OuterAppsRepository } from "#outer/apps/repository"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { AppManagedConnectionService } from "#outer/apps/services/app-connection-service"
import { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { ActiveGatewayPluginRuntimeSourcesRevisionService } from "#outer/plugins/source-revision"
import { OuterMcpRepository } from "#outer/mcp/repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { AttemptSpaceRuntimeContextMap } from "#outer/runtime/invocation-runner-bridge"
import { OuterServiceStatusRepository } from "#outer/runtime/service-status-repository"
import {
  type UserRuntimeRefreshRequestOwner,
  UserRuntimeRefreshRequestService,
} from "#outer/runtime/user-runtime-refresh-request-service"
import { OuterRuntimeProviderAvailabilityRepository } from "#outer/spaces/provider-state-repository"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { OuterServiceRegistry } from "#outer/spaces/services/service-registry"
import { OuterRootRepository } from "#outer/roots/repository"
import { TaskQueryService } from "#outer/task/queries/service"
import { capturedServices } from "#outer/effect/captured-services"
import * as EffectLogger from "#outer/effect/logger"
import type { RuntimeUserRuntimeRecord } from "#outer/gateway/http/types"
import { nowIso } from "#outer/shared/time"
import { OuterUsersRepository } from "#outer/users/repository"
import { createRuntimeEvent } from "#outer/runtime/events"
import { queueUserRuntimeRefreshIfBlocked } from "#outer/runtime/refresh-queue-gate"
import { OuterRuntimeRefreshQueueRepository } from "#outer/runtime/refresh-queue-repository"
import { OuterUserRuntimeRepository } from "#outer/runtime/user-runtime-repository"
import { PluginRuntimeLifecycleService } from "#outer/runtime/services/plugin-runtime-service"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import { PluginRuntimeLogger } from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import { OuterPluginUserRuntimeRegistry } from "#outer/runtime/services/plugin-runtime/user-service-runtime"
import {
  failedRuntimeRecord,
  isRuntimeHeartbeatStale,
  isRuntimeRestartBackoffActive,
  isRuntimeTransitionStale,
  staleRuntimeRecord,
} from "#outer/runtime/services/user-runtime-health"
import {
  decodeUserRuntime,
  inactiveRuntimeRecord,
  newRuntimeInstanceId,
  newRuntimeRecord,
  requireRuntimePersonId,
  runtimeStoppedByInactiveUser,
  shouldClearQueuedRuntimeRefreshes,
  toRuntimeSnapshot as toSnapshot,
} from "#outer/runtime/services/user-runtime-records"
import {
  readyRuntimeRecord,
  runtimeCanAcceptReadyReport,
  runtimeCanReceiveHeartbeat,
  startingRuntimeRecord,
} from "#outer/runtime/services/user-runtime-transitions"
import {
  clearRuntimeProviderAvailability,
  ensureReadyRuntimeEffects,
  interruptRuntimeOwnedTask,
  ensureUserModelGraphsCurrent,
  refreshRuntimeProjectionAndProviderCaches,
  startActiveRuntimeServices,
  stopRuntimeServicesForUser,
} from "#outer/runtime/services/user-runtime-workflows"
import * as Crypto from "@outer/utils/crypto"

const log = EffectLogger.create({ service: "runtime" })
const localRuntimeStartupInFlight = new Map<string, Deferred.Deferred<void>>()

export const awaitLocalRuntimeStartup = (
  personId: string,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const startup = localRuntimeStartupInFlight.get(personId)
    return startup === undefined ? Effect.void : Deferred.await(startup)
  })

type UserRuntimeLifecycleMutexApi = {
  readonly withPersonId: <A, E, R>(
    personId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
}

class UserRuntimeLifecycleMutex extends EffectContext.Service<
  UserRuntimeLifecycleMutex,
  UserRuntimeLifecycleMutexApi
>()("@outer/distro/UserRuntimeLifecycleMutex") {}

function makeUserRuntimeLifecycleMutex(): Effect.Effect<UserRuntimeLifecycleMutexApi> {
  const people = makeKeyedPermits()
  return Effect.succeed({
    withPersonId: (personId, effect) => people.withPermit(personId, effect),
  })
}

const userRuntimeLifecycleMutexLayer = Layer.effect(
  UserRuntimeLifecycleMutex,
  makeUserRuntimeLifecycleMutex().pipe(
    Effect.map(UserRuntimeLifecycleMutex.of),
  ),
)

function runtimeStartupInFlight(record: RuntimeUserRuntimeRecord): boolean {
  return (
    record.lifecycleState === "starting" ||
    record.lifecycleState === "refreshing"
  )
}

function ensureRuntime(input: {
  readonly personId: string
  readonly createRuntimeIfMissing?: boolean
  readonly requireActiveUser?: boolean
}) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const runtimes = yield* OuterUserRuntimeRepository
    const personId = yield* requireRuntimePersonId(
      input.personId,
      "User runtime operation",
    )
    const existingUser = yield* users.loginOfPerson(personId)
    if (!existingUser) return null
    if (
      existingUser &&
      input.requireActiveUser &&
      existingUser.status !== "active"
    ) {
      return yield* runtimes.upsertUserRuntime(
        inactiveRuntimeRecord({
          personId,
          existing: yield* runtimes.getUserRuntime(personId),
        }),
      )
    }
    const existingRuntime = yield* runtimes.getUserRuntime(personId)
    if (existingRuntime) return existingRuntime
    if (!input.createRuntimeIfMissing) return null
    return yield* runtimes.upsertUserRuntime(newRuntimeRecord({ personId }))
  })
}

function ensureActiveUserRuntime(input: {
  readonly personId: string
  readonly reason: string
}) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const runtimes = yield* OuterUserRuntimeRepository
    const user = yield* users.loginOfPerson(input.personId)
    if (user?.status !== "active") {
      const existing = yield* runtimes.getUserRuntime(input.personId)
      if (!user && !existing)
        return inactiveRuntimeRecord({
          personId: input.personId,
          reason: "user_removed",
        })
      return yield* stopInactiveRuntime({
        personId: input.personId,
        existing,
        reason: user ? "user_inactive" : "user_removed",
      })
    }
    return yield* ensureRuntime({
      personId: input.personId,
      createRuntimeIfMissing: true,
      requireActiveUser: true,
    })
  })
}

function stopInactiveRuntime(input: {
  readonly personId: string
  readonly existing?: RuntimeUserRuntimeRecord | null
  readonly reason: "user_inactive" | "user_removed"
}) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const runtimes = yield* OuterUserRuntimeRepository
    const refreshQueue = yield* OuterRuntimeRefreshQueueRepository
    yield* refreshQueue.clearQueuedRuntimeRefreshes({
      personId: input.personId,
    })
    if (input.reason !== "user_removed") {
      yield* clearRuntimeProviderAvailability({ personId: input.personId })
    }
    const record = yield* runtimes.upsertUserRuntime(
      inactiveRuntimeRecord({
        personId: input.personId,
        existing: input.existing,
        reason: input.reason,
      }),
    )
    yield* users.revokeRuntimeTokensForPerson(record.personId)
    yield* interruptRuntimeOwnedTask({
      personId: record.personId,
      source: "outer_user_runtime_inactive",
    })
    yield* stopRuntimeServicesForUser({ personId: record.personId })
    if (
      input.existing &&
      (input.existing.ready ||
        input.existing.lifecycleState !== "stopped" ||
        input.existing.stopReason !== record.stopReason)
    ) {
      const eventBus = yield* GatewayEventBus
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: record.personId,
          type: "runtime.user_runtime.stopped",
          source: "outer_user_runtime",
          properties: toSnapshot(record),
        }),
      )
    }
    return record
  })
}

function currentRuntime(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const eventBus = yield* GatewayEventBus
    const users = yield* OuterUsersRepository
    const runtimes = yield* OuterUserRuntimeRepository
    const personId = yield* requireRuntimePersonId(
      input.personId,
      "User runtime lookup",
    )
    const existingUser = yield* users.loginOfPerson(personId)
    if (!existingUser || existingUser.status !== "active") {
      const existing = yield* runtimes.getUserRuntime(personId)
      if (!existing) return null
      return yield* stopInactiveRuntime({
        personId,
        existing,
        reason: existingUser ? "user_inactive" : "user_removed",
      })
    }
    const record = yield* ensureRuntime({
      personId,
      requireActiveUser: true,
    })
    if (!record) return null
    if (isRuntimeTransitionStale(record)) {
      const failed = yield* runtimes.upsertUserRuntime(
        failedRuntimeRecord({
          record,
          stopReason: "startup_timeout",
          error: "Runtime startup timed out",
        }),
      )
      yield* users.revokeRuntimeTokensForPerson(failed.personId)
      yield* clearRuntimeProviderAvailability({ personId: failed.personId })
      yield* stopRuntimeServicesForUser({ personId: failed.personId })
      yield* interruptRuntimeOwnedTask({
        personId: failed.personId,
        source: "outer_user_runtime_startup_timeout",
      })
      yield* log.warn("User runtime startup timed out", {
        personId: failed.personId,
        runtimeInstanceId: failed.runtimeInstanceId,
        stopReason: failed.stopReason,
      })
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: failed.personId,
          type: "runtime.user_runtime.failed",
          source: "outer_user_runtime",
          properties: toSnapshot(failed),
        }),
      )
      return failed
    }
    if (!isRuntimeHeartbeatStale(record)) return record
    const stale = yield* runtimes.upsertUserRuntime(staleRuntimeRecord(record))
    yield* users.revokeRuntimeTokensForPerson(stale.personId)
    yield* clearRuntimeProviderAvailability({ personId: stale.personId })
    yield* stopRuntimeServicesForUser({ personId: stale.personId })
    yield* interruptRuntimeOwnedTask({
      personId: stale.personId,
      source: "outer_user_runtime_stale_heartbeat",
    })
    yield* log.warn("User runtime heartbeat stale", {
      personId: stale.personId,
      runtimeInstanceId: stale.runtimeInstanceId,
      stopReason: stale.stopReason,
    })
    yield* eventBus.publish(
      createRuntimeEvent({
        personId: stale.personId,
        type: "runtime.user_runtime.failed",
        source: "outer_user_runtime",
        properties: toSnapshot(stale),
      }),
    )
    return stale
  })
}

function transitionRuntimeToStarting(input: {
  readonly record: RuntimeUserRuntimeRecord
  readonly reason: string | null
  readonly reuseExistingInstanceId?: boolean
}) {
  return Effect.gen(function* () {
    yield* Effect.sync(() => {
      if (!localRuntimeStartupInFlight.has(input.record.personId))
        localRuntimeStartupInFlight.set(
          input.record.personId,
          Deferred.makeUnsafe<void>(),
        )
    })
    const eventBus = yield* GatewayEventBus
    const runtimes = yield* OuterUserRuntimeRepository
    const users = yield* OuterUsersRepository
    const now = nowIso()
    const startedRecord = yield* runtimes.upsertUserRuntime(
      startingRuntimeRecord({
        record: input.record,
        runtimeInstanceId:
          input.reuseExistingInstanceId && input.record.runtimeInstanceId
            ? input.record.runtimeInstanceId
            : newRuntimeInstanceId(),
        restartCount: input.record.restartCount + 1,
        reason: input.reason,
        now,
      }),
    )
    const snapshot = toSnapshot(startedRecord)
    yield* users.revokeRuntimeTokensForPerson(snapshot.personId)
    yield* clearRuntimeProviderAvailability({ personId: snapshot.personId })
    yield* log.debug("User runtime starting", {
      personId: snapshot.personId,
      runtimeInstanceId: snapshot.runtimeInstanceId,
      reason: input.reason,
      restartCount: snapshot.restartCount,
    })
    yield* eventBus.publish(
      createRuntimeEvent({
        personId: snapshot.personId,
        type: "runtime.user_runtime.started",
        source: "outer_user_runtime",
        properties: snapshot,
      }),
    )
    const startupStartedAt = yield* Clock.currentTimeMillis
    const startupExit = yield* Effect.exit(
      Effect.gen(function* () {
        yield* startActiveRuntimeServices({ personId: snapshot.personId })
      }),
    )
    if (startupExit._tag === "Failure") {
      const failedAt = nowIso()
      const failure = Cause.squash(startupExit.cause)
      const message =
        failure instanceof Error ? failure.message : String(startupExit.cause)
      const failed = toSnapshot(
        yield* runtimes.upsertUserRuntime(
          failedRuntimeRecord({
            record: decodeUserRuntime({
              ...startedRecord,
              stoppedAt: failedAt,
              heartbeatAt: null,
              updatedAt: failedAt,
              refreshReason: input.reason,
            }),
            stopReason: "startup_failed",
            error: message,
          }),
        ),
      )
      yield* users.revokeRuntimeTokensForPerson(failed.personId)
      yield* clearRuntimeProviderAvailability({ personId: failed.personId })
      yield* stopRuntimeServicesForUser({ personId: failed.personId })
      yield* interruptRuntimeOwnedTask({
        personId: failed.personId,
        source: "outer_user_runtime_startup_failed",
      })
      yield* log.error("User runtime startup failed", {
        personId: failed.personId,
        runtimeInstanceId: failed.runtimeInstanceId,
        reason: input.reason,
        durationMs: (yield* Clock.currentTimeMillis) - startupStartedAt,
        error: message,
        cause: Cause.pretty(startupExit.cause),
      })
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: failed.personId,
          type: "runtime.user_runtime.failed",
          source: "outer_user_runtime",
          properties: failed,
        }),
      )
      return failed
    }
    const readySnapshot = toSnapshot(
      yield* runtimes.upsertUserRuntime(
        readyRuntimeRecord({
          record: startedRecord,
          runtimeInstanceId:
            startedRecord.runtimeInstanceId ?? newRuntimeInstanceId(),
        }),
      ),
    )
    yield* eventBus.publish(
      createRuntimeEvent({
        personId: readySnapshot.personId,
        type: "runtime.user_runtime.ready",
        source: "outer_user_runtime",
        properties: readySnapshot,
      }),
    )
    yield* log.info("User runtime ready", {
      personId: readySnapshot.personId,
      runtimeInstanceId: readySnapshot.runtimeInstanceId,
      durationMs: (yield* Clock.currentTimeMillis) - startupStartedAt,
    })
    return readySnapshot
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        const startup = localRuntimeStartupInFlight.get(input.record.personId)
        localRuntimeStartupInFlight.delete(input.record.personId)
        if (startup !== undefined) Deferred.doneUnsafe(startup, Effect.void)
      }),
    ),
  )
}

export function applyUserRuntimeRefreshNow(input: {
  readonly personId: string
  readonly reason: string
}) {
  return Effect.gen(function* () {
    const mutex = yield* UserRuntimeLifecycleMutex
    return yield* mutex.withPersonId(
      input.personId,
      applyUserRuntimeRefresh(input),
    )
  })
}

export function reloadSpacePluginsNow(input: {
  readonly personId: string
  readonly spaceId: string
  readonly pluginIds: ReadonlyArray<string>
  readonly reason: string
}) {
  return Effect.gen(function* () {
    const mutex = yield* UserRuntimeLifecycleMutex
    return yield* mutex.withPersonId(
      input.personId,
      Effect.gen(function* () {
        const current = yield* currentRuntime({ personId: input.personId })
        if (
          current === null ||
          !current.ready ||
          current.lifecycleState !== "ready"
        )
          return 0
        const reloaded =
          yield* (yield* PluginRuntimeLifecycleService).reloadPlugins(input)
        yield* ensureUserModelGraphsCurrent({
          personId: input.personId,
          sources: reloaded.sources,
        })
        yield* log.info("Space plugins reloaded", {
          personId: input.personId,
          spaceId: input.spaceId,
          pluginIds: input.pluginIds.join(","),
          reason: input.reason,
          started: reloaded.started,
        })
        return reloaded.started
      }),
    )
  })
}

function applyUserRuntimeRefresh(input: {
  readonly personId: string
  readonly reason: string
}) {
  return Effect.gen(function* () {
    const eventBus = yield* GatewayEventBus
    const runtimes = yield* OuterUserRuntimeRepository
    const users = yield* OuterUsersRepository
    const current =
      (yield* currentRuntime({ personId: input.personId })) ??
      (yield* ensureActiveUserRuntime({
        personId: input.personId,
        reason: input.reason,
      }))
    const now = nowIso()
    const refreshedRecord = current
      ? runtimeStoppedByInactiveUser(current)
        ? current
        : yield* runtimes.upsertUserRuntime(
            decodeUserRuntime({
              ...current,
              runtimeInstanceId: newRuntimeInstanceId(),
              ready: false,
              lifecycleState: "refreshing",
              startedAt: current.startedAt ?? now,
              stoppedAt: null,
              heartbeatAt: null,
              updatedAt: now,
              refreshReason: input.reason,
              stopReason: null,
              socketConnectionId: null,
              socketClientKind: null,
              socketConnectedAt: null,
              socketDisconnectedAt: current.socketConnectionId
                ? now
                : (current.socketDisconnectedAt ?? null),
              restartCount: current.restartCount + 1,
              restartAfterAt: null,
              lastError: null,
            }),
          )
      : null
    const snapshot = refreshedRecord ? toSnapshot(refreshedRecord) : null
    if (snapshot && snapshot.lifecycleState !== "stopped") {
      const activeRefreshRecord = refreshedRecord
      if (!activeRefreshRecord) return snapshot
      const refreshStartedAt = yield* Clock.currentTimeMillis
      yield* log.info("User runtime refreshing", {
        personId: snapshot.personId,
        runtimeInstanceId: snapshot.runtimeInstanceId,
        reason: input.reason,
      })
      yield* users.revokeRuntimeTokensForPerson(snapshot.personId)
      const invalidated = yield* refreshRuntimeProjectionAndProviderCaches({
        personId: snapshot.personId,
      })
      yield* log.info("User runtime refresh invalidation completed", {
        personId: snapshot.personId,
        runtimeInstanceId: snapshot.runtimeInstanceId,
        reason: input.reason,
        spaces: invalidated.spaces,
        durationMs: (yield* Clock.currentTimeMillis) - refreshStartedAt,
      })
      yield* startActiveRuntimeServices({ personId: snapshot.personId })
      if (current?.socketConnectionId) {
        yield* eventBus.publish(
          createRuntimeEvent({
            personId: snapshot.personId,
            type: "runtime.user_runtime.socket_disconnected",
            source: "outer_user_runtime",
            properties: snapshot,
          }),
        )
      }
      const readySnapshot = toSnapshot(
        yield* runtimes.upsertUserRuntime(
          readyRuntimeRecord({
            record: activeRefreshRecord,
            runtimeInstanceId:
              snapshot.runtimeInstanceId ?? newRuntimeInstanceId(),
          }),
        ),
      )
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: readySnapshot.personId,
          type: "runtime.user_runtime.refreshed",
          source: "outer_user_runtime",
          properties: readySnapshot,
        }),
      )
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: readySnapshot.personId,
          type: "runtime.user_runtime.ready",
          source: "outer_user_runtime",
          properties: readySnapshot,
        }),
      )
      yield* log.info("User runtime refreshed", {
        personId: readySnapshot.personId,
        runtimeInstanceId: readySnapshot.runtimeInstanceId,
        reason: input.reason,
        durationMs: (yield* Clock.currentTimeMillis) - refreshStartedAt,
      })
      return readySnapshot
    }
    return snapshot
  })
}

const listCurrentUserRuntimeSnapshots = () =>
  Effect.gen(function* () {
    const runtimes = yield* OuterUserRuntimeRepository
    const records = yield* Effect.forEach(
      yield* runtimes.listUserRuntimes(),
      (record) => currentRuntime({ personId: record.personId }),
    )
    return {
      runtimes: records.flatMap((record) =>
        record ? [toSnapshot(record)] : [],
      ),
    }
  })

const getCurrentUserRuntimeSnapshot = (personId: string) =>
  Effect.gen(function* () {
    const record = yield* currentRuntime({ personId })
    return record ? toSnapshot(record) : null
  })

function makeUserRuntimeOperations() {
  const start = (input: Parameters<UserRuntimeServiceApi["start"]>[0]) =>
    Effect.gen(function* () {
      const personId = yield* requireRuntimePersonId(
        input.personId,
        "User runtime start",
      )
      if (localRuntimeStartupInFlight.has(personId)) {
        const inFlight =
          yield* (yield* OuterUserRuntimeRepository).getUserRuntime(personId)
        if (inFlight && runtimeStartupInFlight(inFlight)) {
          return toSnapshot(inFlight)
        }
      }
      const mutex = yield* UserRuntimeLifecycleMutex
      const starting = yield* Effect.forkDetach(
        mutex.withPersonId(
          personId,
          Effect.gen(function* () {
            yield* log.debug("User runtime start requested", {
              personId,
              reason: input.reason ?? "runtime_start",
            })
            const existingRuntime =
              yield* (yield* OuterUserRuntimeRepository).getUserRuntime(
                personId,
              )
            const current = yield* ensureActiveUserRuntime({
              personId,
              reason: input.reason ?? "runtime_start",
            })
            if (!current) {
              return yield* Effect.die(
                new Error(`Unable to start runtime for ${personId}`),
              )
            }
            const login = yield* (yield* OuterUsersRepository).loginOfPerson(
              personId,
            )
            if (
              login?.status !== "active" &&
              runtimeStoppedByInactiveUser(current)
            ) {
              return toSnapshot(current)
            }
            if (isRuntimeRestartBackoffActive(current)) {
              return toSnapshot(current)
            }
            if (
              existingRuntime &&
              runtimeCanReceiveHeartbeat(current) &&
              !isRuntimeHeartbeatStale(current)
            ) {
              if (
                runtimeStartupInFlight(current) &&
                !localRuntimeStartupInFlight.has(personId)
              ) {
                yield* log.warn("Recovering orphaned user runtime startup", {
                  personId,
                  runtimeInstanceId: current.runtimeInstanceId,
                  lifecycleState: current.lifecycleState,
                  ready: current.ready,
                  reason: input.reason ?? "runtime_start",
                  refreshReason: current.refreshReason,
                })
                return yield* transitionRuntimeToStarting({
                  record: current,
                  reason: input.reason ?? null,
                  reuseExistingInstanceId: input.reuseExistingInstanceId,
                })
              }
              yield* log.debug("User runtime already active", {
                personId,
                runtimeInstanceId: current.runtimeInstanceId,
                lifecycleState: current.lifecycleState,
                ready: current.ready,
              })
              if (current.ready && current.lifecycleState === "ready") {
                yield* ensureReadyRuntimeEffects({ personId })
              } else if (!runtimeStartupInFlight(current)) {
                yield* startActiveRuntimeServices({ personId })
              }
              return toSnapshot(current)
            }
            yield* log.info("User runtime start requested", {
              personId,
              reason: input.reason ?? "runtime_start",
            })
            return yield* transitionRuntimeToStarting({
              record: current,
              reason: input.reason ?? null,
              reuseExistingInstanceId: input.reuseExistingInstanceId,
            })
          }),
        ),
      )
      return yield* Fiber.join(starting)
    })

  const stop = (input: Parameters<UserRuntimeServiceApi["stop"]>[0]) =>
    Effect.gen(function* () {
      const eventBus = yield* GatewayEventBus
      const runtimes = yield* OuterUserRuntimeRepository
      const users = yield* OuterUsersRepository
      const current =
        (yield* currentRuntime({ personId: input.personId })) ??
        (yield* ensureRuntime({
          personId: input.personId,
          createRuntimeIfMissing: true,
        }))
      const now = nowIso()
      if (current && runtimeStoppedByInactiveUser(current)) {
        return toSnapshot(current)
      }
      const snapshot = current
        ? toSnapshot(
            yield* runtimes.upsertUserRuntime(
              decodeUserRuntime({
                ...current,
                ready: false,
                lifecycleState: "stopped",
                stoppedAt: now,
                heartbeatAt: current.heartbeatAt,
                updatedAt: now,
                stopReason: input.reason ?? "stopped",
                socketConnectionId: null,
                socketClientKind: null,
                socketDisconnectedAt: current.socketConnectionId
                  ? now
                  : (current.socketDisconnectedAt ?? null),
                restartAfterAt: null,
              }),
            ),
          )
        : null
      if (snapshot) {
        const refreshQueue = yield* OuterRuntimeRefreshQueueRepository
        if (shouldClearQueuedRuntimeRefreshes(input.reason ?? "stopped")) {
          yield* refreshQueue.clearQueuedRuntimeRefreshes({
            personId: snapshot.personId,
          })
        }
        yield* users.revokeRuntimeTokensForPerson(snapshot.personId)
        yield* clearRuntimeProviderAvailability({ personId: snapshot.personId })
        yield* stopRuntimeServicesForUser({ personId: snapshot.personId })
        if (current?.socketConnectionId) {
          yield* eventBus.publish(
            createRuntimeEvent({
              personId: snapshot.personId,
              type: "runtime.user_runtime.socket_disconnected",
              source: "outer_user_runtime",
              properties: snapshot,
            }),
          )
        }
        yield* log.debug("User runtime stopped", {
          personId: snapshot.personId,
          runtimeInstanceId: snapshot.runtimeInstanceId,
          reason: input.reason ?? "stopped",
        })
        yield* eventBus.publish(
          createRuntimeEvent({
            personId: snapshot.personId,
            type: "runtime.user_runtime.stopped",
            source: "outer_user_runtime",
            properties: snapshot,
          }),
        )
      }
      return snapshot
    })

  const refresh = (input: Parameters<UserRuntimeServiceApi["refresh"]>[0]) =>
    Effect.gen(function* () {
      if (yield* queueUserRuntimeRefreshIfBlocked(input)) {
        const current = yield* currentRuntime({ personId: input.personId })
        return current ? toSnapshot(current) : null
      }
      return yield* applyUserRuntimeRefreshNow(input)
    })

  const reportReady = (
    input: Parameters<UserRuntimeServiceApi["reportReady"]>[0],
  ) =>
    Effect.gen(function* () {
      const eventBus = yield* GatewayEventBus
      const runtimes = yield* OuterUserRuntimeRepository
      if (input.socketConnectionId && input.socketClientKind !== "runtime") {
        yield* log.warn("User runtime ready report rejected", {
          personId: input.personId,
          runtimeInstanceId: input.runtimeInstanceId,
          reason: "invalid_socket_client_kind",
          socketClientKind: input.socketClientKind,
        })
        return { accepted: false }
      }
      const current = yield* currentRuntime({ personId: input.personId })
      if (!current) {
        yield* log.warn("User runtime ready report rejected", {
          personId: input.personId,
          runtimeInstanceId: input.runtimeInstanceId,
          reason: "runtime_not_found",
        })
        return { accepted: false }
      }
      if (
        !runtimeCanAcceptReadyReport({
          record: current,
          runtimeInstanceId: input.runtimeInstanceId,
        })
      ) {
        yield* log.warn("User runtime ready report rejected", {
          personId: input.personId,
          runtimeInstanceId: input.runtimeInstanceId,
          currentRuntimeInstanceId: current.runtimeInstanceId,
          lifecycleState: current.lifecycleState,
          reason: "runtime_cannot_accept_ready_report",
        })
        return { accepted: false }
      }
      const now = nowIso()
      if (
        input.socketConnectionId &&
        current.socketConnectionId &&
        current.socketConnectionId !== input.socketConnectionId
      ) {
        yield* eventBus.publish(
          createRuntimeEvent({
            personId: current.personId,
            type: "runtime.user_runtime.socket_disconnected",
            source: "outer_user_runtime",
            properties: toSnapshot(
              decodeUserRuntime({
                ...current,
                socketConnectionId: null,
                socketClientKind: null,
                socketDisconnectedAt: now,
                updatedAt: now,
              }),
            ),
          }),
        )
      }
      const snapshot = toSnapshot(
        yield* runtimes.upsertUserRuntime(
          readyRuntimeRecord({
            record: current,
            runtimeInstanceId: input.runtimeInstanceId,
            socketConnectionId: input.socketConnectionId,
            socketClientKind: input.socketClientKind ?? null,
            now,
          }),
        ),
      )
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: snapshot.personId,
          type: "runtime.user_runtime.ready",
          source: "outer_user_runtime",
          properties: snapshot,
        }),
      )
      if (input.socketConnectionId) {
        yield* eventBus.publish(
          createRuntimeEvent({
            personId: snapshot.personId,
            type: "runtime.user_runtime.socket_connected",
            source: "outer_user_runtime",
            properties: snapshot,
          }),
        )
      }
      yield* ensureReadyRuntimeEffects({ personId: snapshot.personId })
      yield* log.info("User runtime ready report accepted", {
        personId: snapshot.personId,
        runtimeInstanceId: snapshot.runtimeInstanceId,
        socketClientKind: snapshot.socketClientKind,
      })
      return { accepted: true }
    })

  const reportSocketDisconnected = (
    input: Parameters<UserRuntimeServiceApi["reportSocketDisconnected"]>[0],
  ) =>
    Effect.gen(function* () {
      const runtimes = yield* OuterUserRuntimeRepository
      const current = yield* currentRuntime({ personId: input.personId })
      if (
        !current ||
        current.runtimeInstanceId !== input.runtimeInstanceId ||
        current.socketConnectionId !== input.socketConnectionId
      ) {
        yield* log.debug("User runtime socket disconnect ignored", {
          personId: input.personId,
          runtimeInstanceId: input.runtimeInstanceId,
          reason: current ? "runtime_socket_mismatch" : "runtime_not_found",
        })
        return { accepted: false }
      }
      const hostRuntimeDisconnected = current.socketClientKind === "runtime"
      const now = nowIso()
      const snapshot = hostRuntimeDisconnected
        ? toSnapshot(
            yield* runtimes.upsertUserRuntime(
              failedRuntimeRecord({
                record: current,
                stopReason: "socket_disconnected",
                error: "Runtime socket disconnected",
              }),
            ),
          )
        : toSnapshot(
            yield* runtimes.upsertUserRuntime(
              decodeUserRuntime({
                ...current,
                ready: false,
                lifecycleState: "starting",
                socketConnectionId: null,
                socketClientKind: null,
                refreshReason: "socket_disconnected",
                socketDisconnectedAt: now,
                updatedAt: now,
              }),
            ),
          )
      const users = yield* OuterUsersRepository
      yield* users.revokeRuntimeTokensForPerson(snapshot.personId)
      yield* clearRuntimeProviderAvailability({ personId: snapshot.personId })
      if (hostRuntimeDisconnected) {
        yield* stopRuntimeServicesForUser({ personId: snapshot.personId })
        yield* interruptRuntimeOwnedTask({
          personId: snapshot.personId,
          source: "outer_user_runtime_socket_disconnected",
        })
      }
      const eventBus = yield* GatewayEventBus
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: snapshot.personId,
          type: "runtime.user_runtime.socket_disconnected",
          source: "outer_user_runtime",
          properties: snapshot,
        }),
      )
      if (hostRuntimeDisconnected) {
        yield* eventBus.publish(
          createRuntimeEvent({
            personId: snapshot.personId,
            type: "runtime.user_runtime.failed",
            source: "outer_user_runtime",
            properties: snapshot,
          }),
        )
      }
      yield* log[hostRuntimeDisconnected ? "warn" : "info"](
        "User runtime socket disconnected",
        {
          personId: snapshot.personId,
          runtimeInstanceId: snapshot.runtimeInstanceId,
          socketClientKind: current.socketClientKind,
          stopReason: snapshot.stopReason,
        },
      )
      return { accepted: true }
    })

  const heartbeat = (
    input: Parameters<UserRuntimeServiceApi["heartbeat"]>[0],
  ) =>
    Effect.gen(function* () {
      const runtimes = yield* OuterUserRuntimeRepository
      const current = yield* currentRuntime({ personId: input.personId })
      if (!current) return null
      if (!runtimeCanReceiveHeartbeat(current)) {
        return toSnapshot(current)
      }
      if (
        input.runtimeInstanceId &&
        current.runtimeInstanceId &&
        current.runtimeInstanceId !== input.runtimeInstanceId
      ) {
        return toSnapshot(current)
      }
      if (
        input.socketConnectionId &&
        current.socketConnectionId &&
        current.socketConnectionId !== input.socketConnectionId
      ) {
        return toSnapshot(current)
      }
      const now = nowIso()
      const heartbeatSocketConnectionId =
        input.socketConnectionId && current.socketClientKind === "runtime"
          ? input.socketConnectionId
          : (current.socketConnectionId ?? null)
      if (current.lifecycleState !== "ready") {
        return toSnapshot(
          yield* runtimes.upsertUserRuntime(
            decodeUserRuntime({
              ...current,
              heartbeatAt: now,
              updatedAt: now,
              socketConnectionId: heartbeatSocketConnectionId,
              socketConnectedAt:
                heartbeatSocketConnectionId && !current.socketConnectedAt
                  ? now
                  : (current.socketConnectedAt ?? null),
            }),
          ),
        )
      }
      const snapshot = toSnapshot(
        yield* runtimes.upsertUserRuntime(
          readyRuntimeRecord({
            record: current,
            runtimeInstanceId:
              input.runtimeInstanceId ??
              current.runtimeInstanceId ??
              newRuntimeInstanceId(),
            socketConnectionId: heartbeatSocketConnectionId ?? undefined,
            now,
          }),
        ),
      )
      yield* ensureReadyRuntimeEffects({ personId: snapshot.personId })
      return snapshot
    })

  const warm = (input: Parameters<UserRuntimeServiceApi["warm"]>[0]) =>
    Effect.gen(function* () {
      const personId = yield* requireRuntimePersonId(
        input.personId,
        "User runtime warm",
      )
      const existing = yield* currentRuntime({ personId })
      const current =
        existing ??
        (yield* ensureActiveUserRuntime({
          personId,
          reason: input.reason ?? "warm",
        }))
      if (!current) return null
      if (runtimeStoppedByInactiveUser(current)) {
        return toSnapshot(current)
      }
      if (isRuntimeRestartBackoffActive(current)) {
        return toSnapshot(current)
      }
      if (!existing) {
        return yield* transitionRuntimeToStarting({
          record: current,
          reason: input.reason ?? "warm",
          reuseExistingInstanceId: true,
        })
      }
      if (
        runtimeCanReceiveHeartbeat(current) &&
        !isRuntimeHeartbeatStale(current)
      ) {
        if (
          runtimeStartupInFlight(current) &&
          !localRuntimeStartupInFlight.has(personId)
        ) {
          yield* log.warn("Recovering orphaned user runtime warmup", {
            personId,
            runtimeInstanceId: current.runtimeInstanceId,
            lifecycleState: current.lifecycleState,
            ready: current.ready,
            reason: input.reason ?? "warm",
            refreshReason: current.refreshReason,
          })
          return yield* transitionRuntimeToStarting({
            record: current,
            reason: input.reason ?? "warm",
          })
        }
        if (current.ready && current.lifecycleState === "ready") {
          yield* ensureReadyRuntimeEffects({ personId: current.personId })
        } else if (!runtimeStartupInFlight(current)) {
          yield* startActiveRuntimeServices({ personId: current.personId })
        }
        return toSnapshot(current)
      }
      return yield* transitionRuntimeToStarting({
        record: current,
        reason: input.reason ?? "warm",
      })
    })
  return {
    list: listCurrentUserRuntimeSnapshots,
    get: getCurrentUserRuntimeSnapshot,
    start,
    stop,
    refresh,
    reportReady,
    reportSocketDisconnected,
    heartbeat,
    warm,
  }
}

export class UserRuntimeNativeOperations extends EffectContext.Service<
  UserRuntimeNativeOperations,
  { readonly facade: typeof UserRuntimeService.Service } & ReturnType<
    typeof makeUserRuntimeOperations
  >
>()("@outer/distro/UserRuntimeNativeOperations") {}

const outerUserRuntimeServiceLayerBase = Layer.effectContext(
  Effect.gen(function* () {
    const operations = makeUserRuntimeOperations()
    const services =
      yield* capturedServices<
        Effect.Services<
          ReturnType<(typeof operations)[keyof typeof operations]>
        >
      >()
    const facade = UserRuntimeService.of({
      list: () => operations.list().pipe(Effect.provide(services)),
      get: (personId) =>
        operations.get(personId).pipe(Effect.provide(services)),
      start: (input) => operations.start(input).pipe(Effect.provide(services)),
      stop: (input) => operations.stop(input).pipe(Effect.provide(services)),
      refresh: (input) =>
        operations.refresh(input).pipe(Effect.provide(services)),
      reportReady: (input) =>
        operations.reportReady(input).pipe(Effect.provide(services)),
      reportSocketDisconnected: (input) =>
        operations
          .reportSocketDisconnected(input)
          .pipe(Effect.provide(services)),
      heartbeat: (input) =>
        operations.heartbeat(input).pipe(Effect.provide(services)),
      warm: (input) => operations.warm(input).pipe(Effect.provide(services)),
    })
    return EffectContext.make(UserRuntimeService, facade).pipe(
      EffectContext.add(UserRuntimeNativeOperations, { facade, ...operations }),
    )
  }),
)

export const outerUserRuntimeServiceLayer =
  outerUserRuntimeServiceLayerBase.pipe(
    Layer.provideMerge(userRuntimeLifecycleMutexLayer),
  )

export function userRuntimeRefreshRequestServiceLayer<R>(
  requestOwner: UserRuntimeRefreshRequestOwner<R>,
) {
  return Layer.effect(
    UserRuntimeRefreshRequestService,
    Effect.gen(function* () {
      const runtimeRefreshQueue = yield* OuterRuntimeRefreshQueueRepository
      const users = yield* OuterUsersRepository
      const taskQueries = yield* TaskQueryService
      const eventBus = yield* GatewayEventBus
      const lifecycleMutex = yield* UserRuntimeLifecycleMutex
      const userRuntimes = yield* OuterUserRuntimeRepository
      const providerAvailability =
        yield* OuterRuntimeProviderAvailabilityRepository
      const mcpRuntime = yield* OuterMcpRuntime
      const appToolProviders = yield* OuterAppToolProviderRegistry
      const pluginRuntimeLifecycle = yield* PluginRuntimeLifecycleService
      const pluginUserRuntimes = yield* OuterPluginUserRuntimeRegistry
      const pluginArtifactHost = yield* PluginArtifactHost
      const runtimePlan = yield* GatewayRuntimePlanContext
      const crypto = yield* Crypto.Crypto
      const distribution = yield* ProductDistributionService
      const productPluginLifecycle = yield* LoadedPlugins
      const runtimeSourceRevision =
        yield* ActiveGatewayPluginRuntimeSourcesRevisionService
      const attemptSpaceRuntimeContexts = yield* AttemptSpaceRuntimeContextMap
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const pluginRuntimeLogger = yield* PluginRuntimeLogger
      const spaces = yield* OuterSpacesRepository
      const mcp = yield* OuterMcpRepository
      const serviceRegistry = yield* OuterServiceRegistry
      const workspaceAuthority = yield* WorkspaceAuthorityService
      const taskTrees = yield* OuterRootRepository
      const serviceStatuses = yield* OuterServiceStatusRepository
      const runtimeExecutable = yield* RuntimeExecutable
      const provideChildProcesses = yield* captureProcessSpawner
      const appConnections = yield* AppManagedConnectionService
      const apps = yield* OuterAppsRepository
      const auth = yield* UsersAuthService
      const localComputerIdentity = yield* LocalComputerIdentity
      const placeRegistry = yield* PlaceRegistry

      return UserRuntimeRefreshRequestService.of({
        request: (input) => {
          const request = requestOwner(input).pipe(
            Effect.provideService(
              OuterRuntimeRefreshQueueRepository,
              runtimeRefreshQueue,
            ),
            Effect.provideService(OuterUsersRepository, users),
            Effect.provideService(TaskQueryService, taskQueries),
            Effect.provideService(GatewayEventBus, eventBus),
            Effect.provideService(UserRuntimeLifecycleMutex, lifecycleMutex),
            Effect.provideService(OuterUserRuntimeRepository, userRuntimes),
            Effect.provideService(
              OuterRuntimeProviderAvailabilityRepository,
              providerAvailability,
            ),
            Effect.provideService(OuterMcpRuntime, mcpRuntime),
            Effect.provideService(
              OuterAppToolProviderRegistry,
              appToolProviders,
            ),
            Effect.provideService(
              PluginRuntimeLifecycleService,
              pluginRuntimeLifecycle,
            ),
            Effect.provideService(
              OuterPluginUserRuntimeRegistry,
              pluginUserRuntimes,
            ),
            Effect.provideService(PluginArtifactHost, pluginArtifactHost),
            Effect.provideService(GatewayRuntimePlanContext, runtimePlan),
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.provideService(ProductDistributionService, distribution),
            Effect.provideService(LoadedPlugins, productPluginLifecycle),
            Effect.provideService(
              ActiveGatewayPluginRuntimeSourcesRevisionService,
              runtimeSourceRevision,
            ),
            Effect.provideService(
              AttemptSpaceRuntimeContextMap,
              attemptSpaceRuntimeContexts,
            ),
          )
          return request.pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
            Effect.provideService(PluginRuntimeLogger, pluginRuntimeLogger),
            Effect.provideService(OuterSpacesRepository, spaces),
            Effect.provideService(OuterMcpRepository, mcp),
            Effect.provideService(OuterServiceRegistry, serviceRegistry),
            Effect.provideService(
              WorkspaceAuthorityService,
              workspaceAuthority,
            ),
            Effect.provideService(OuterRootRepository, taskTrees),
            Effect.provideService(
              OuterServiceStatusRepository,
              serviceStatuses,
            ),
            Effect.provideService(RuntimeExecutable, runtimeExecutable),
            provideChildProcesses,
            Effect.provideService(AppManagedConnectionService, appConnections),
            Effect.provideService(OuterAppsRepository, apps),
            Effect.provideService(UsersAuthService, auth),
            Effect.provideService(LocalComputerIdentity, localComputerIdentity),
            Effect.provideService(PlaceRegistry, placeRegistry),
          )
        },
      })
    }),
  )
}
