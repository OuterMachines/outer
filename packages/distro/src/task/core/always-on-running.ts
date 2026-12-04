import { UserRuntimeService } from "@outer/gate"
import { taskReceivesChannel } from "@outer/gate/contracts/channel-receiver"
import { taskAlwaysOn } from "@outer/gate/contracts/space-places"
import type { TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Option,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { PluginRuntimeLifecycleService } from "#outer/runtime/services/plugin-runtime-service"
import { TaskSeatLifecycle } from "#outer/fleet/task-seat-birth-authority"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { watchTableWrites } from "#outer/database/table-writes"
import {
  APP_NOT_CONNECTED,
  ChannelReceiveSockets,
} from "#outer/apps/channel-receive-sockets"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { CANNOT_RECEIVE_HERE } from "#outer/task/core/channel-receiver"
import {
  closeReceiverCannotReceive,
  raiseReceiverCannotReceive,
} from "#outer/task/core/raise-routing"
import {
  afterGatewayStarted,
  gatewayIsStopping,
} from "#outer/runtime/gateway-started"
import { watchSeatHeard } from "#outer/task/core/seat-heard-wait"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  taskHasLiveAttempt,
  taskSeatHeardHere,
} from "#outer/task/triggers/task-triggers"

const FIRST_RESTART_WAIT_MS = 15_000
const SEAT_NOT_TAKEN_RETRY_MS = 5_000
const DECLINE_FRESH_MS = 10 * 60_000
const APP_ABSENT_DECLINE_FRESH_MS = 60_000
const FLEET_SWEEP_SPACING = Duration.seconds(30)
const LONGEST_RESTART_WAIT_MS = 30 * 60_000
const LONG_RUN_MS = 5 * 60_000
const FAILED_KEEP_RETRY_FIRST_MS = 1_000
const FAILED_KEEP_RETRY_LAST_MS = 60_000

const decodeMetadata = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
)

function attemptStartedAt(attempt: TaskView["attempts"][number]) {
  const at = Date.parse(attempt.metrics.time.startedAt)
  return Number.isFinite(at) ? at : 0
}

function attemptRanFor(attempt: TaskView["attempts"][number]) {
  const ended = Date.parse(attempt.metrics.time.completedAt ?? "")
  return Number.isFinite(ended) ? ended - attemptStartedAt(attempt) : 0
}

function alwaysOnRestartWait(task: Pick<TaskView, "attempts">, now: number) {
  const latestFirst = [...task.attempts].sort(
    (left, right) => attemptStartedAt(right) - attemptStartedAt(left),
  )
  let failures = 0
  for (const attempt of latestFirst) {
    if (attempt.status !== "failed") break
    failures += 1
    if (attemptRanFor(attempt) >= LONG_RUN_MS) break
  }
  const latest = latestFirst[0]
  if (failures === 0 || latest === undefined) return 0
  const endedAt = Date.parse(
    latest.metrics.time.completedAt ?? latest.metrics.time.startedAt,
  )
  const wait = Math.min(
    LONGEST_RESTART_WAIT_MS,
    FIRST_RESTART_WAIT_MS * 2 ** Math.min(failures - 1, 8),
  )
  return Number.isFinite(endedAt) ? Math.max(0, endedAt + wait - now) : wait
}

const placeReceiverApps = (task: TaskView, here: boolean) =>
  Effect.gen(function* () {
    const pluginId = task.declaration?.plugin
    if (taskReceivesChannel(task) === undefined || pluginId === undefined)
      return
    const lifecycle = yield* Effect.serviceOption(PluginRuntimeLifecycleService)
    if (Option.isNone(lifecycle)) return
    yield* lifecycle.value
      .placeManagedApps({
        personId: task.identity.personId,
        pluginId,
        here,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A channel receiver's apps could not be placed on the computer that holds it.",
            { taskId: task.taskId, here, cause },
          ),
        ),
      )
  })

const receiverAppCurrent = (task: TaskView) =>
  Effect.gen(function* () {
    const pluginId = task.declaration?.plugin
    if (taskReceivesChannel(task) === undefined || pluginId === undefined)
      return
    yield* placeReceiverApps(task, true)
    const runtimes = yield* Effect.serviceOption(UserRuntimeService)
    if (Option.isSome(runtimes))
      yield* runtimes.value.get(task.identity.personId).pipe(
        Effect.flatMap((current) =>
          current?.ready === true
            ? Effect.void
            : runtimes.value
                .start({
                  personId: task.identity.personId,
                  reason: "channel_receiver",
                  reuseExistingInstanceId: true,
                })
                .pipe(Effect.asVoid),
        ),
        Effect.catchCause((cause) =>
          Effect.logInfo(
            "A channel receiver could not start its person's runtime before its next Attempt; the Attempt waits for the app.",
            { taskId: task.taskId, cause },
          ),
        ),
      )
    const lifecycle = yield* Effect.serviceOption(PluginRuntimeLifecycleService)
    if (Option.isNone(lifecycle)) return
    yield* lifecycle.value
      .restartChangedManagedApps({
        personId: task.identity.personId,
        pluginId,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logInfo(
            "A channel receiver's app could not be brought up to date before its next Attempt; the Attempt starts with the app as it is.",
            { taskId: task.taskId, cause },
          ),
        ),
      )
  })

const takeHandedSeat = (task: TaskView) =>
  Effect.gen(function* () {
    const seats = yield* Effect.serviceOption(TaskSeatHandoff)
    const spaceRepository = yield* Effect.serviceOption(SpaceRepository)
    if (Option.isNone(seats) || Option.isNone(spaceRepository)) return false
    yield* seats.value.take({
      taskId: task.taskId,
      spaceId: task.spaceRef.spaceId,
      ownerPrincipal: yield* spaceRepository.value.loadSpaceOwner(
        task.spaceRef.spaceId,
      ),
    })
    yield* Effect.logInfo(
      "An always-on Task's seat was handed to this computer, so it takes the seat to run the Task here.",
      { code: "always_on_seat_taken", taskId: task.taskId },
    )
    return true
  }).pipe(
    Effect.catch((cause) =>
      Effect.logInfo(
        "An always-on Task's seat handed to this computer could not be taken yet; the next change or sweep tries again.",
        { taskId: task.taskId, cause },
      ).pipe(Effect.as(false)),
    ),
  )

function attemptEndedAt(attempt: TaskView["attempts"][number]) {
  return Date.parse(
    attempt.metrics.time.completedAt ?? attempt.metrics.time.startedAt,
  )
}

function cannotReceiveOn(task: TaskView, now: number) {
  return new Map(
    task.attempts.flatMap((attempt) => {
      const host = attempt.place?.host?.computerId
      const summary = attempt.settlement?.terminalOutcome?.summary ?? ""
      return host !== undefined &&
        attempt.status === "failed" &&
        now - attemptEndedAt(attempt) <
          (summary.includes(APP_NOT_CONNECTED)
            ? APP_ABSENT_DECLINE_FRESH_MS
            : DECLINE_FRESH_MS) &&
        summary.includes(CANNOT_RECEIVE_HERE)
        ? [[host, summary] as const]
        : []
    }),
  )
}

const appConnectedHere = (task: TaskView, channelId: string) =>
  Effect.gen(function* () {
    const sockets = yield* Effect.serviceOption(ChannelReceiveSockets)
    return Option.isSome(sockets)
      ? yield* sockets.value.connected({
          personId: task.identity.personId,
          channelId,
        })
      : false
  })

const tellNoComputerCanReceive = (
  task: TaskView,
  here: string,
  reasons: ReadonlyArray<string>,
  now: number,
) =>
  Effect.gen(function* () {
    const attempt = [...task.attempts]
      .filter(
        (candidate) =>
          candidate.place?.host?.computerId === here &&
          candidate.status === "failed",
      )
      .sort((left, right) => attemptEndedAt(right) - attemptEndedAt(left))[0]
    if (attempt === undefined) return
    yield* raiseReceiverCannotReceive({
      task,
      attempt,
      detail: reasons.join("\n\n"),
      at: new Date(now).toISOString(),
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "No computer can receive for this channel, and the person could not be told.",
        { taskId: task.taskId, cause },
      ),
    ),
  )

const receiverRunsHere = (task: TaskView) =>
  Effect.gen(function* () {
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    return latestOwnAttempt(task)?.place?.host?.computerId === here
  })

const receiverCanReceiveHere = (
  task: TaskView,
  channelId: string,
  now: number,
) =>
  Effect.gen(function* () {
    if (!(yield* appConnectedHere(task, channelId))) return
    yield* closeReceiverCannotReceive({
      taskId: task.taskId,
      at: new Date(now).toISOString(),
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "A receiver starts where its app is connected, but its problem saying no computer could receive was not closed.",
        { taskId: task.taskId, cause },
      ),
    ),
  )

const waitWhenCannotReceive = (
  task: TaskView,
  channelId: string,
  now: number,
) =>
  Effect.gen(function* () {
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    const declined = cannotReceiveOn(task, now)
    if (
      (declined.get(here) ?? "").includes(APP_NOT_CONNECTED) &&
      (yield* appConnectedHere(task, channelId))
    )
      declined.delete(here)
    if (!declined.has(here)) return
    yield* Effect.logInfo(
      "This Space's manager computer cannot receive for this channel now, so its receiver waits here until it can.",
      {
        code: "receiver_waits",
        taskId: task.taskId,
        reasons: [...declined.values()],
      },
    )
    yield* tellNoComputerCanReceive(task, here, [...declined.values()], now)
  })

const appCameBack = (task: TaskView, channelId: string) =>
  Effect.gen(function* () {
    const latest = latestOwnAttempt(task)
    if (
      latest === undefined ||
      !(latest.settlement?.terminalOutcome?.summary ?? "").includes(
        CANNOT_RECEIVE_HERE,
      )
    )
      return false
    return yield* appConnectedHere(task, channelId)
  })

const keepAlwaysOnRunning = (taskId: string) =>
  Effect.gen(function* () {
    if (yield* gatewayIsStopping) return { kind: "stopping" } as const
    const found = yield* (yield* TaskQueryService).getTask(taskId)
    if (Option.isNone(found)) return { kind: "not_always_on" } as const
    const task = found.value
    if (!taskAlwaysOn(task) || task.settlement?.lifecycle === "terminal")
      return { kind: "not_always_on" } as const
    if (taskHasLiveAttempt(task)) {
      const channelId = taskReceivesChannel(task)
      if (channelId !== undefined && (yield* receiverRunsHere(task))) {
        if (!(yield* appConnectedHere(task, channelId)))
          yield* receiverAppCurrent(task)
        yield* receiverCanReceiveHere(
          task,
          channelId,
          yield* Clock.currentTimeMillis,
        )
      }
      return { kind: "running" } as const
    }
    const seat = yield* taskSeatHeardHere(taskId)
    if (seat === "handed_here")
      return (yield* takeHandedSeat(task))
        ? ({ kind: "seat_taken" } as const)
        : ({ kind: "waits", millis: SEAT_NOT_TAKEN_RETRY_MS } as const)
    if (seat === "elsewhere" || seat === "leaving") {
      yield* placeReceiverApps(task, false)
      return { kind: "elsewhere" } as const
    }
    if (seat === "catching_up" || seat === "held_back")
      return { kind: "catching_up" } as const
    const now = yield* Clock.currentTimeMillis
    const channelId = taskReceivesChannel(task)
    if (channelId !== undefined)
      yield* waitWhenCannotReceive(task, channelId, now)
    const millis = alwaysOnRestartWait(task, now)
    if (
      millis > 0 &&
      !(channelId !== undefined && (yield* appCameBack(task, channelId)))
    )
      return { kind: "waits", millis } as const
    yield* receiverAppCurrent(task)
    const scheduler = yield* AttemptSchedulerService
    const accepted = yield* scheduler.acceptEvent({
      taskId,
      event: `always-on:${now}`,
      record: Effect.void,
    })
    if (accepted.kind === "started" || accepted.kind === "queued") {
      if (channelId !== undefined)
        yield* receiverCanReceiveHere(task, channelId, now)
      return { kind: "started" } as const
    }
    const latest = latestOwnAttempt(task)
    if (accepted.kind !== "dropped" || latest === undefined)
      return { kind: "not_started", reason: accepted.kind } as const
    yield* scheduler.restartTask({
      taskId,
      attemptId: latest.attemptId,
      guidance:
        "This always-on Task's last Attempt was stopped, so it runs again on the computer holding it.",
      commandKey: `always-on-restart:${taskId}:${latest.attemptId}`,
      requestedAt: new Date(now).toISOString(),
    })
    return { kind: "started" } as const
  })

const standingAlwaysOn = (taskId: string) =>
  Effect.gen(function* () {
    const held = yield* cachedTaskRow(yield* SqliteGatewayDatabase, taskId)
    if (held === undefined || !held.row.standing) return false
    const decoded = decodeMetadata(held.row.definitionJson)
    return Option.isSome(decoded) && taskAlwaysOn(decoded.value)
  })

const alwaysOnHeldRows = Effect.gen(function* () {
  const rows = yield* (yield* SqliteGatewayDatabase).db
    .select({
      taskId: taskRows.taskId,
      definitionJson: taskRows.definitionJson,
    })
    .from(taskRows)
    .where(eq(taskRows.standing, true))
    .all()
  return rows.flatMap((row) => {
    const decoded = decodeMetadata(row.definitionJson)
    return Option.isSome(decoded) && taskAlwaysOn(decoded.value)
      ? [row.taskId]
      : []
  })
})

type Keeping = {
  again: boolean
  woken: Deferred.Deferred<void>
}

export const startAlwaysOnRunning = Effect.gen(function* () {
  const scope = yield* Effect.scope
  const context =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof keepAlwaysOnRunning>>
    >()
  const stores = yield* Effect.context<SqliteGatewayDatabase>()
  const database = yield* SqliteGatewayDatabase
  const keeping = new Map<string, Keeping>()
  const oneAtATime = yield* Semaphore.make(1)
  const keepOnce = (taskId: string, state: Keeping, failures: number) =>
    Effect.scoped(
      Effect.gen(function* () {
        const seatHeard = yield* watchSeatHeard(database)
        const kept = yield* keepAlwaysOnRunning(taskId).pipe(
          oneAtATime.withPermits(1),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "An always-on Task could not be started on this computer; it tries again after a wait that doubles, or at the next change to it.",
              { taskId, cause },
            ).pipe(Effect.as({ kind: "failed" } as const)),
          ),
        )
        if (kept.kind === "started")
          yield* Effect.logInfo(
            "An always-on Task's next Attempt starts on this computer.",
            { code: "always_on_started", taskId },
          )
        if (kept.kind === "not_started")
          yield* Effect.logInfo(
            "An always-on Task's next Attempt was not started.",
            { taskId, reason: kept.reason },
          )
        const woken = Deferred.await(state.woken)
        switch (kept.kind) {
          case "seat_taken":
            return { again: true, failures: 0 }
          case "waits":
            yield* Effect.raceFirst(
              Effect.sleep(Duration.millis(kept.millis)),
              woken,
            )
            return { again: true, failures: 0 }
          case "catching_up":
            yield* Effect.raceFirst(seatHeard.caughtUp, woken)
            return { again: true, failures: 0 }
          case "stopping":
            return { again: false, failures: 0 }
          case "failed":
            yield* Effect.raceFirst(
              Effect.sleep(
                Duration.millis(
                  Math.min(
                    FAILED_KEEP_RETRY_FIRST_MS * 2 ** Math.min(failures, 16),
                    FAILED_KEEP_RETRY_LAST_MS,
                  ),
                ),
              ),
              woken,
            )
            return { again: true, failures: failures + 1 }
          default:
            return { again: state.again, failures: 0 }
        }
      }),
    )
  const keep = (taskId: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      const running = keeping.get(taskId)
      if (running !== undefined) {
        running.again = true
        Deferred.doneUnsafe(running.woken, Effect.void)
        return Effect.void
      }
      const state: Keeping = { again: false, woken: Deferred.makeUnsafe() }
      keeping.set(taskId, state)
      return Effect.gen(function* () {
        let failures = 0
        while (true) {
          state.again = false
          state.woken = Deferred.makeUnsafe()
          const next = yield* keepOnce(taskId, state, failures)
          failures = next.failures
          if (!next.again && !state.again) return
        }
      }).pipe(
        Effect.ensuring(Effect.sync(() => keeping.delete(taskId))),
        Effect.provide(context),
        Effect.forkIn(scope),
        Effect.asVoid,
      )
    })
  yield* (yield* OuterTaskRepository).committed.pipe(
    Stream.runForEach((taskId) =>
      standingAlwaysOn(taskId).pipe(
        Effect.provide(stores),
        Effect.orElseSucceed(() => false),
        Effect.flatMap((alwaysOn) => (alwaysOn ? keep(taskId) : Effect.void)),
        Effect.asVoid,
      ),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
  const sweep = alwaysOnHeldRows.pipe(
    Effect.provide(stores),
    Effect.flatMap((taskIds) =>
      Effect.forEach(taskIds, (taskId) => keep(taskId), { discard: true }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "The always-on Tasks this computer holds could not be read; the next change to the fleet's records reads them again.",
        { cause },
      ),
    ),
  )
  yield* sweep.pipe(
    afterGatewayStarted,
    Effect.interruptible,
    Effect.forkScoped,
  )
  yield* Effect.scoped(
    Effect.gen(function* () {
      const writes = yield* watchTableWrites(database, ["outer_fleet_facts"])
      while (true) {
        yield* writes.wait(Number.POSITIVE_INFINITY)
        yield* sweep
        yield* Effect.sleep(FLEET_SWEEP_SPACING)
      }
    }),
  ).pipe(afterGatewayStarted, Effect.interruptible, Effect.forkScoped)
  const receiveSockets = yield* Effect.serviceOption(ChannelReceiveSockets)
  if (Option.isSome(receiveSockets))
    yield* receiveSockets.value.registrations.pipe(
      Stream.runForEach(() => sweep),
      Effect.interruptible,
      Effect.forkScoped,
    )
  const seats = yield* Effect.serviceOption(TaskSeatLifecycle)
  if (Option.isSome(seats))
    yield* Stream.fromPubSub(seats.value.returned).pipe(
      Stream.runForEach(() => sweep),
      Effect.interruptible,
      Effect.forkScoped,
    )
})
