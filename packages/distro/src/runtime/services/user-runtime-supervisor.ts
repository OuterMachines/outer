import { NO_DUE_TIME, roundsOnTableWrites } from "#outer/database/table-writes"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { UserRuntimeService } from "@outer/gate"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Context as EffectContext,
  Layer,
} from "effect"
import * as EffectLogger from "../../effect/logger.js"
import { OuterUsersRepository } from "../../users/repository.js"
import { drainEveryQueuedUserRuntimeRefresh } from "../refresh-queue.js"
import { OuterUserRuntimeRepository } from "../user-runtime-repository.js"

const DEFAULT_RUNTIME_LIFECYCLE_MONITOR_INTERVAL_MS = 5_000
const log = EffectLogger.create({ service: "runtime.supervisor" })

type OuterUserRuntimeSupervisorApi = {
  readonly reconcile: () => ReturnType<typeof reconcileUserRuntimes>
  readonly recoverOnGatewayStart: () => ReturnType<typeof recoverOnGatewayStart>
  readonly startMonitor: () => ReturnType<typeof startMonitor>
  readonly stopAll: () => ReturnType<typeof stopAll>
}

export class OuterUserRuntimeSupervisor extends EffectContext.Service<
  OuterUserRuntimeSupervisor,
  OuterUserRuntimeSupervisorApi
>()("@outer/distro/OuterUserRuntimeSupervisor") {}

function personStatuses() {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const statuses = new Map<string, string>()
    for (const user of yield* users.listUsers()) {
      const personId = yield* users.personOfLogin(user.id)
      if (personId !== null) statuses.set(personId, user.status)
    }
    return statuses
  })
}

function configuredRuntimeLifecycleMonitorIntervalMs(): number {
  const raw = process.env.OUTER_RUNTIME_LIFECYCLE_MONITOR_INTERVAL_MS?.trim()
  const value = raw ? Number(raw) : NaN
  return Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_RUNTIME_LIFECYCLE_MONITOR_INTERVAL_MS
}

function timedSupervisorStep<A, E, R>(
  step: string,
  effect: Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    yield* log.debug("Runtime supervisor startup step started", {
      step,
    })
    const exit = yield* Effect.exit(effect)
    const durationMs = (yield* Clock.currentTimeMillis) - startedAt
    if (exit._tag === "Failure") {
      yield* log.warn("Runtime supervisor startup step failed", {
        step,
        durationMs,
        cause: Cause.pretty(exit.cause),
      })
      return yield* Effect.failCause(exit.cause)
    }
    yield* log.info("Runtime supervisor startup step completed", {
      step,
      durationMs,
    })
    return exit.value
  })
}

function recoverPreviousGatewayUserRuntimes() {
  return Effect.gen(function* () {
    const runtime = yield* UserRuntimeService
    const users = yield* OuterUsersRepository
    const runtimes = yield* OuterUserRuntimeRepository
    let stopped = 0
    let inactive = 0
    yield* Effect.forEach(
      yield* runtimes.listUserRuntimes(),
      (record) =>
        Effect.gen(function* () {
          const user = yield* users.loginOfPerson(record.personId)
          if (user?.status !== "active") {
            yield* runtime
              .stop({
                personId: record.personId,
                reason: user ? "user_inactive" : "user_removed",
              })
              .pipe(Effect.ignore)
            inactive += 1
            return
          }
          if (
            record.lifecycleState !== "ready" &&
            record.lifecycleState !== "starting" &&
            record.lifecycleState !== "refreshing"
          ) {
            return
          }
          yield* runtime
            .stop({
              personId: record.personId,
              reason: "gateway_recovered",
            })
            .pipe(Effect.ignore)
          stopped += 1
        }),
      { discard: true },
    )
    if (stopped > 0 || inactive > 0) {
      yield* log.debug("Recovered previous gateway user runtimes", {
        stopped,
        inactive,
      })
    }
  })
}

function reconcileUserRuntimes() {
  return Effect.gen(function* () {
    const runtime = yield* UserRuntimeService
    const usersById = yield* personStatuses()
    const activeUsers = new Set(
      Array.from(usersById.entries())
        .filter(([, status]) => status === "active")
        .map(([personId]) => personId),
    )
    const listed = yield* runtime.list()
    yield* log.debug("Runtime supervisor reconcile pass", {
      activeUsers: activeUsers.size,
      runtimes: listed.runtimes.length,
    })

    for (const snapshot of listed.runtimes) {
      if (!activeUsers.has(snapshot.personId)) {
        yield* log.info("Stopping inactive user runtime", {
          personId: snapshot.personId,
          lifecycleState: snapshot.lifecycleState,
          reason: usersById.has(snapshot.personId)
            ? "user_inactive"
            : "user_removed",
        })
        yield* runtime
          .stop({
            personId: snapshot.personId,
            reason: usersById.has(snapshot.personId)
              ? "user_inactive"
              : "user_removed",
          })
          .pipe(Effect.ignore)
        continue
      }
    }
  })
}

const RUNTIME_LIFECYCLE_TABLES = [
  "outer_users",
  "outer_user_runtime_lifecycle",
  "outer_runtime_refresh_queue",
  "outer_local_auth_context_bindings",
]
const RUNTIME_LIFECYCLE_IDLE_MILLIS = 300_000
const QUEUED_REFRESH_TABLES = [
  "outer_runtime_refresh_queue",
  "outer_user_runtime_lifecycle",
  "outer_tasks",
  "outer_execution_attempts",
]
const QUEUED_REFRESH_SPACING_MILLIS = 500

const QUEUED_REFRESH_ARRIVAL_TABLES = ["outer_runtime_refresh_queue"]

function queuedRefreshDrainLoop() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* roundsOnTableWrites({
      database,
      tables: QUEUED_REFRESH_TABLES,
      arrivalTables: QUEUED_REFRESH_ARRIVAL_TABLES,
      round: drainEveryQueuedUserRuntimeRefresh().pipe(
        Effect.map((hasRemaining) => (hasRemaining ? 0 : NO_DUE_TIME)),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : log
                .warn("A queued runtime refresh could not be applied", {
                  cause: Cause.pretty(cause),
                })
                .pipe(Effect.as(NO_DUE_TIME)),
        ),
      ),
      spacingMillis: QUEUED_REFRESH_SPACING_MILLIS,
      idleMillis: RUNTIME_LIFECYCLE_IDLE_MILLIS,
    })
  })
}

function runtimeLifecycleMonitorLoop() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const spacingMillis = configuredRuntimeLifecycleMonitorIntervalMs()
    yield* Effect.sleep(Duration.millis(spacingMillis))
    return yield* roundsOnTableWrites({
      database,
      tables: RUNTIME_LIFECYCLE_TABLES,
      round: reconcileUserRuntimes().pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : log.warn("Runtime lifecycle monitor pass failed", {
                cause: Cause.pretty(cause),
              }),
        ),
        Effect.as(NO_DUE_TIME),
      ),
      spacingMillis,
      idleMillis: Math.max(spacingMillis, RUNTIME_LIFECYCLE_IDLE_MILLIS),
    })
  })
}

function recoverOnGatewayStart() {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    yield* log.info("Runtime supervisor gateway recovery started")
    yield* timedSupervisorStep(
      "recover_previous_gateway_user_runtimes",
      recoverPreviousGatewayUserRuntimes(),
    )
    yield* log.info("Runtime supervisor gateway recovery completed", {
      warmupScheduled: 0,
      durationMs: (yield* Clock.currentTimeMillis) - startedAt,
    })
  })
}

function startMonitor() {
  return Effect.gen(function* () {
    yield* runtimeLifecycleMonitorLoop().pipe(Effect.forkScoped)
    yield* queuedRefreshDrainLoop().pipe(Effect.forkScoped)
    yield* log.info("Runtime lifecycle monitor started", {
      intervalMs: configuredRuntimeLifecycleMonitorIntervalMs(),
    })
  })
}

function stopAll() {
  return Effect.gen(function* () {
    const runtime = yield* UserRuntimeService
    const runtimes = yield* runtime.list()
    yield* log.info("Stopping all user runtimes", {
      count: runtimes.runtimes.length,
    })
    yield* Effect.forEach(
      runtimes.runtimes,
      (snapshot) =>
        runtime
          .stop({
            personId: snapshot.personId,
            reason: "gateway_stop",
          })
          .pipe(Effect.ignore),
      { discard: true },
    )
    yield* log.info("Stopped all user runtimes", {
      count: runtimes.runtimes.length,
    })
  })
}

export const outerUserRuntimeSupervisorLayer = Layer.succeed(
  OuterUserRuntimeSupervisor,
  OuterUserRuntimeSupervisor.of({
    reconcile: reconcileUserRuntimes,
    recoverOnGatewayStart,
    startMonitor,
    stopAll,
  }),
)
