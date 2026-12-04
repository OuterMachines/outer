import { NO_DUE_TIME, roundsOnTableWrites } from "#outer/database/table-writes"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, isNotNull, isNull, max } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schedule,
  type Scope,
  Stream,
} from "effect"
import { survivingARound } from "#outer/effect/surviving-round"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { CurrentTaskFleetSeatDecisionResolver } from "#outer/fleet/task-seat-authority"
import {
  holdSeatToWarmHere,
  nextTurnRunsHere,
  seatedElsewhere,
} from "#outer/execution-host/warm-seat"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { TaskPlacePreparation } from "#outer/place/preparation"
import { TaskPlaceRuntime } from "#outer/place/runtime"
import { afterPluginsActivated } from "#outer/runtime/gateway-started"
import { startedSpaceRoots } from "#outer/spaces/space-startup"
import { openOwnedChildTaskIds } from "#outer/task/persistence/open-owned-children"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { taskHasLiveAttempt } from "#outer/task/triggers/task-triggers"

type PrewarmingPass = "commit" | "sweep"

const PREWARMING_SPACING_MILLIS = 10_000
const PREWARMING_IDLE_MILLIS = 60_000
const WARMED_AHEAD_HELD_MILLIS = 30 * 60_000
const WARMED_AHEAD_CHECK_SPACING = "1 minute"
const WARMED_AGAIN_WITHIN_MILLIS = 30 * 60_000
const RECENT_WARM_MILLIS = 10_000
const THREAD_WARMS_IN_FLIGHT = 2
const THREAD_WARMS_PER_MINUTE = 20
const THREAD_WARM_WINDOW_MILLIS = 60_000
const WARM_STILL_WAITING = Duration.seconds(30)
const WARMED_AGAIN_AT_START = 8
const WARMED_AGAIN_AT_ONCE = 2
const PREWARMING_TABLES = [
  "outer_tasks",
  "outer_task_places",
  "outer_execution_instances",
]

function makeTaskPlacePrewarming<A>(input: {
  readonly prepare: (taskId: string) => Effect.Effect<A, Error>
  readonly tasks: Effect.Effect<ReadonlyArray<string>, Error>
}) {
  const failures = new Map<string, string>()
  const reconcile = (taskId: string) =>
    input.prepare(taskId).pipe(Effect.asVoid)
  const discoverIn = (pass: PrewarmingPass) => (taskId: string) =>
    reconcile(taskId).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          failures.delete(taskId)
        }),
      ),
      Effect.catch((cause) =>
        Effect.gen(function* () {
          if (failures.get(taskId) === cause.message) return
          failures.set(taskId, cause.message)
          yield* Effect.logDebug(
            "Standing Task place preparation is waiting.",
            { taskId, message: cause.message },
          )
        }),
      ),
      survivingARound(
        "task_prewarming_pass_died",
        "A Task place preparation died.",
        { pass, taskId },
      ),
    )
  return {
    discover: discoverIn("commit"),
    sweep: input.tasks.pipe(
      Effect.flatMap((tasks) =>
        Effect.forEach(tasks, discoverIn("sweep"), {
          discard: true,
          concurrency: 4,
        }),
      ),
    ),
  }
}

export class TaskPlacePrewarming extends Context.Service<
  TaskPlacePrewarming,
  {
    readonly warmAhead: (taskId: string) => Effect.Effect<boolean, Error>
    readonly warmOpened: (taskId: string) => Effect.Effect<boolean, Error>
    readonly once: <R>(
      key: string,
      warm: Effect.Effect<boolean, never, R>,
    ) => Effect.Effect<void, never, R>
    readonly threadWarm: <R>(
      personId: string,
      warm: Effect.Effect<void, never, R>,
    ) => Effect.Effect<void, never, R>
    readonly start: Effect.Effect<void, never, Scope.Scope>
  }
>()("@outer/distro/TaskPlacePrewarming") {}

export const taskPlacePrewarmingLayer = Layer.effect(
  TaskPlacePrewarming,
  Effect.gen(function* () {
    const tasks = yield* OuterTaskRepository
    const database = yield* SqliteGatewayDatabase
    const preparation = yield* TaskPlacePreparation
    const runtime = yield* TaskPlaceRuntime
    const seats = yield* Effect.context<
      | CurrentTaskFleetSeatDecisionResolver
      | FleetFactRepository
      | LocalComputerIdentity
    >()
    const keptWarm = new Set<string>()
    const openedAhead = new Set<string>()
    const warmedAheadUntil = new Map<string, number>()
    const seated = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provide(seats),
        Effect.provideService(SqliteGatewayDatabase, database),
      )
    const spaceOf = (taskId: string) =>
      tasks
        .getTask(taskId)
        .pipe(
          Effect.map((record) =>
            Option.map(record, (found) => found.identity.spaceId),
          ),
        )
    const runsHere = (taskId: string) =>
      Effect.gen(function* () {
        const spaceId = yield* spaceOf(taskId)
        return (
          Option.isSome(spaceId) &&
          (yield* seated(nextTurnRunsHere({ taskId, spaceId: spaceId.value })))
        )
      })
    const openAhead = (taskId: string) =>
      Effect.sync(() => {
        openedAhead.add(taskId)
      }).pipe(Effect.andThen(preparation.openSessionAhead(taskId)))
    const letGoSeatedElsewhere = (taskId: string) =>
      Effect.gen(function* () {
        const current = yield* runtime.current(taskId)
        if (current === null) {
          openedAhead.delete(taskId)
          keptWarm.delete(taskId)
          return
        }
        const record = yield* tasks.getTask(taskId)
        if (Option.isNone(record) || taskHasLiveAttempt(record.value)) return
        if (!(yield* seated(seatedElsewhere(taskId)))) return
        openedAhead.delete(taskId)
        keptWarm.delete(taskId)
        warmedAheadUntil.delete(taskId)
        yield* runtime.invalidate(taskId)
        yield* Effect.logInfo(
          "A Task warmed on this computer is now seated on another computer, so this computer let go of its warm place and session.",
          { code: "warm_place_released_seat_elsewhere", taskId },
        )
      })
    const prewarm = (taskId: string) =>
      preparation.ensure(taskId, "prewarm").pipe(
        Effect.tap((place) =>
          Effect.sync(() => {
            if (place === null) keptWarm.delete(taskId)
            else keptWarm.add(taskId)
          }),
        ),
      )
    const controller = makeTaskPlacePrewarming({
      prepare: (taskId) =>
        runsHere(taskId).pipe(
          Effect.flatMap((here) =>
            here
              ? prewarm(taskId).pipe(
                  Effect.flatMap((place) =>
                    place === null ? Effect.void : openAhead(taskId),
                  ),
                )
              : letGoSeatedElsewhere(taskId),
          ),
        ),
      tasks: Effect.all([startedSpaceRoots, runtime.snapshot]).pipe(
        Effect.map(([started, hosts]) => [
          ...new Set([
            ...started,
            ...hosts.flatMap((host) =>
              host.places.flatMap((entry) =>
                keptWarm.has(entry.taskId) ? [entry.taskId] : [],
              ),
            ),
          ]),
        ]),
      ),
    })
    const lastEndedOf = (taskIds: ReadonlyArray<string>) =>
      database.db
        .select({
          taskId: executionAttempts.taskId,
          endedAt: max(executionAttempts.endedAt),
          status: taskRows.status,
        })
        .from(executionAttempts)
        .innerJoin(taskRows, eq(taskRows.taskId, executionAttempts.taskId))
        .where(
          and(
            inArray(executionAttempts.taskId, [...taskIds]),
            isNotNull(executionAttempts.endedAt),
            isNull(taskRows.settlementJson),
          ),
        )
        .groupBy(executionAttempts.taskId)
        .all()
    const finishedOf = (row: {
      readonly taskId: string
      readonly status: string
    }) =>
      row.status !== "done"
        ? Effect.succeed(false)
        : openOwnedChildTaskIds({ database, parentTaskId: row.taskId }).pipe(
            Effect.map((open) => open.length === 0),
          )
    const warmTaskAgain = (taskId: string, since: number, finished: boolean) =>
      Effect.gen(function* () {
        const record = yield* tasks.getTask(taskId)
        if (
          Option.isNone(record) ||
          record.value.declaration?.warm === "always"
        )
          return false
        if (
          !(yield* seated(
            holdSeatToWarmHere({
              taskId,
              spaceId: record.value.identity.spaceId,
            }),
          ))
        )
          return false
        const place = yield* preparation.warmAgain(taskId, { since, finished })
        if (place === null) return false
        yield* place.ready
        yield* openAhead(taskId)
        return true
      })
    const warmOneAgain = (taskId: string, since: number, finished: boolean) =>
      warmTaskAgain(taskId, since, finished).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logDebug(
                "A Task kept warm before this computer stopped could not be warmed again; its next turn prepares it.",
                { taskId, cause: Cause.pretty(cause) },
              ).pipe(Effect.as(false)),
        ),
      )
    const warmKeptAgain = (taskIds: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (taskIds.length === 0) return
        const now = yield* Clock.currentTimeMillis
        const recent = yield* Effect.forEach(
          (yield* lastEndedOf(taskIds))
            .flatMap((row) =>
              row.endedAt === null
                ? []
                : [{ row, since: Date.parse(row.endedAt) }],
            )
            .filter((task) => now - task.since < WARMED_AGAIN_WITHIN_MILLIS)
            .sort((left, right) => right.since - left.since)
            .slice(0, WARMED_AGAIN_AT_START),
          ({ row, since }) =>
            finishedOf(row).pipe(
              Effect.map((finished) => ({
                taskId: row.taskId,
                since,
                finished,
              })),
            ),
        )
        const warmed = yield* Effect.forEach(
          recent,
          (task) => warmOneAgain(task.taskId, task.since, task.finished),
          { concurrency: WARMED_AGAIN_AT_ONCE },
        )
        yield* Effect.logInfo(
          "The Tasks this computer kept warm when it stopped were warmed again.",
          {
            code: "kept_tasks_warmed_again",
            kept: taskIds.length,
            recent: recent.length,
            finished: recent.filter((task) => task.finished).length,
            warmed: warmed.filter((done) => done).length,
          },
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "The Tasks this computer kept warm when it stopped could not be read, so each warms at its next turn.",
                {
                  code: "kept_tasks_warm_again_failed",
                  cause: Cause.pretty(cause),
                },
              ),
        ),
      )
    const letGoOfIdleWarmedAhead = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const started = yield* startedSpaceRoots
      for (const [taskId, until] of warmedAheadUntil) {
        if (started.has(taskId)) {
          warmedAheadUntil.delete(taskId)
          continue
        }
        if (until > now) continue
        const record = yield* tasks.getTask(taskId)
        if (Option.isSome(record) && taskHasLiveAttempt(record.value)) {
          warmedAheadUntil.set(taskId, now + WARMED_AHEAD_HELD_MILLIS)
          continue
        }
        const [ended] = yield* lastEndedOf([taskId])
        const lastTurnEnded =
          ended?.endedAt == null ? 0 : Date.parse(ended.endedAt)
        if (lastTurnEnded + WARMED_AHEAD_HELD_MILLIS > now) {
          warmedAheadUntil.set(taskId, lastTurnEnded + WARMED_AHEAD_HELD_MILLIS)
          continue
        }
        warmedAheadUntil.delete(taskId)
        yield* runtime.invalidate(taskId)
        yield* Effect.logInfo(
          "A Space warmed ahead of its work had no visit and no turn of its conversation for thirty minutes, so this computer let go of its warm place.",
          { code: "space_warm_ahead_released", taskId },
        )
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "The Spaces warmed ahead could not be checked for idleness; the next check runs in a minute.",
              {
                code: "space_warm_ahead_check_failed",
                cause: Cause.pretty(cause),
              },
            ),
      ),
    )
    const letGoOfWarmSeatedElsewhere = Effect.gen(function* () {
      const started = yield* startedSpaceRoots
      yield* Effect.forEach(
        new Set([...openedAhead, ...keptWarm, ...started]),
        (taskId) =>
          letGoSeatedElsewhere(taskId).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    "Whether a Task warmed on this computer is still seated here could not be read; the next check runs in a minute.",
                    {
                      code: "warm_place_seat_check_failed",
                      taskId,
                      cause: Cause.pretty(cause),
                    },
                  ),
            ),
          ),
        { discard: true },
      )
    })
    const start = Effect.gen(function* () {
      yield* preparation.keptBeforeStart.pipe(
        Effect.flatMap(warmKeptAgain),
        afterPluginsActivated,
        Effect.forkScoped,
      )
      yield* letGoOfIdleWarmedAhead.pipe(
        Effect.andThen(letGoOfWarmSeatedElsewhere),
        Effect.repeat(Schedule.spaced(WARMED_AHEAD_CHECK_SPACING)),
        Effect.forkScoped,
      )
      yield* tasks.committed.pipe(
        Stream.runForEach((taskId) =>
          Effect.all([startedSpaceRoots, runtime.current(taskId)]).pipe(
            Effect.flatMap(([started, current]) =>
              current !== null || started.has(taskId)
                ? controller.discover(taskId)
                : Effect.void,
            ),
          ),
        ),
        Effect.forkScoped,
      )
      yield* roundsOnTableWrites({
        database,
        tables: PREWARMING_TABLES,
        round: controller.sweep.pipe(
          Effect.catch((cause) =>
            Effect.logDebug(
              "Standing Task preparation discovery is waiting.",
              cause,
            ),
          ),
          survivingARound(
            "task_prewarming_pass_died",
            "The Task place sweep died while listing its Tasks; the next pass runs in ten seconds.",
            { pass: "sweep" },
          ),
          Effect.as(NO_DUE_TIME),
        ),
        spacingMillis: PREWARMING_SPACING_MILLIS,
        idleMillis: PREWARMING_IDLE_MILLIS,
      }).pipe(Effect.forkScoped)
    })
    const warmAhead = (taskId: string) =>
      Effect.gen(function* () {
        if (!(yield* runsHere(taskId))) return false
        const kept = yield* runtime.current(taskId)
        const place = yield* prewarm(taskId)
        if (place === null) return false
        yield* place.ready
        yield* openAhead(taskId)
        const until =
          (yield* Clock.currentTimeMillis) + WARMED_AHEAD_HELD_MILLIS
        const deadline = warmedAheadUntil.get(taskId)
        if (
          kept !== null &&
          kept.selection.identity === place.selection.identity
        ) {
          yield* place.touch
          if (deadline !== undefined)
            warmedAheadUntil.set(taskId, Math.max(deadline, until))
          return true
        }
        warmedAheadUntil.set(taskId, Math.max(deadline ?? 0, until))
        return true
      })
    const warmOpened = (taskId: string) =>
      Effect.gen(function* () {
        const record = yield* tasks.getTask(taskId)
        if (Option.isNone(record)) return false
        if (record.value.declaration?.warm === "always") {
          yield* seated(
            holdSeatToWarmHere({
              taskId,
              spaceId: record.value.identity.spaceId,
            }),
          )
          return yield* warmAhead(taskId)
        }
        const [ended] = yield* lastEndedOf([taskId])
        const finished = ended === undefined ? false : yield* finishedOf(ended)
        return yield* warmTaskAgain(
          taskId,
          yield* Clock.currentTimeMillis,
          finished,
        )
      })
    const warmsSeen = new Map<
      string,
      | { readonly running: Deferred.Deferred<void>; readonly warmedAt?: never }
      | { readonly warmedAt: number; readonly running?: never }
    >()
    const once = <R>(key: string, warm: Effect.Effect<boolean, never, R>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          for (const [seen, state] of warmsSeen)
            if (
              state.warmedAt !== undefined &&
              now - state.warmedAt >= RECENT_WARM_MILLIS
            )
              warmsSeen.delete(seen)
          if (warmsSeen.has(key)) return
          const running = Deferred.makeUnsafe<void>()
          warmsSeen.set(key, { running })
          yield* restore(
            Effect.acquireUseRelease(
              Effect.sleep(WARM_STILL_WAITING).pipe(
                Effect.andThen(
                  Effect.logInfo(
                    "A warm ahead of a visit or an opened thread is still waiting, most likely for room on this computer; visits and opened threads meanwhile leave it to this one.",
                    { code: "warm_ahead_still_waiting", key },
                  ),
                ),
                Effect.forkDetach,
              ),
              () => warm,
              (stillWaiting) => Fiber.interrupt(stillWaiting),
            ),
          ).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    "A warm ahead of a visit or an opened thread failed unexpectedly; the next visit or opened thread warms again.",
                    {
                      code: "warm_ahead_failed",
                      key,
                      cause: Cause.pretty(cause),
                    },
                  ).pipe(Effect.as(false)),
            ),
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                const at = yield* Clock.currentTimeMillis
                if (warmsSeen.get(key)?.running !== running) return
                if (Exit.isSuccess(exit) && exit.value) {
                  warmsSeen.set(key, { warmedAt: at })
                  yield* Effect.sleep(Duration.millis(RECENT_WARM_MILLIS)).pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        if (warmsSeen.get(key)?.warmedAt === at)
                          warmsSeen.delete(key)
                      }),
                    ),
                    Effect.forkDetach,
                  )
                } else warmsSeen.delete(key)
                Deferred.doneUnsafe(running, Exit.void)
              }),
            ),
          )
        }),
      )
    const threadWarmers = new Map<
      string,
      {
        inFlight: number
        readonly started: number[]
        dropped: number
        toldAt: number
      }
    >()
    const threadWarm = <R>(
      personId: string,
      warm: Effect.Effect<void, never, R>,
    ) =>
      Effect.acquireUseRelease(
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            for (const [person, state] of threadWarmers) {
              while (
                state.started.length > 0 &&
                now - (state.started[0] ?? now) >= THREAD_WARM_WINDOW_MILLIS
              )
                state.started.shift()
              if (
                person !== personId &&
                state.inFlight === 0 &&
                state.started.length === 0
              )
                threadWarmers.delete(person)
            }
            const person = threadWarmers.get(personId) ?? {
              inFlight: 0,
              started: [],
              dropped: 0,
              toldAt: 0,
            }
            threadWarmers.set(personId, person)
            if (
              person.inFlight >= THREAD_WARMS_IN_FLIGHT ||
              person.started.length >= THREAD_WARMS_PER_MINUTE
            ) {
              person.dropped += 1
              const tell = now - person.toldAt >= THREAD_WARM_WINDOW_MILLIS
              const dropped = person.dropped
              if (tell) {
                person.toldAt = now
                person.dropped = 0
              }
              return { kind: "dropped" as const, person, tell, dropped }
            }
            person.inFlight += 1
            person.started.push(now)
            return { kind: "warming" as const, person }
          }),
        ),
        (slot) =>
          slot.kind === "warming"
            ? warm
            : Effect.gen(function* () {
                yield* Effect.logDebug(
                  "A person opened threads faster than this computer warms them, so this one warms with its next turn.",
                  {
                    code: "thread_warm_limited",
                    inFlight: slot.person.inFlight,
                    startedThisMinute: slot.person.started.length,
                  },
                )
                if (slot.tell)
                  yield* Effect.logInfo(
                    "Opened threads went unwarmed because one person opened them faster than this computer warms them; each warms with its next turn.",
                    { code: "thread_warms_limited", dropped: slot.dropped },
                  )
              }),
        (slot) =>
          Effect.sync(() => {
            if (slot.kind === "warming") slot.person.inFlight -= 1
          }),
      )
    return TaskPlacePrewarming.of({
      warmAhead,
      warmOpened,
      once,
      threadWarm,
      start,
    })
  }),
)

export const startTaskPlacePrewarming = Effect.gen(function* () {
  yield* (yield* TaskPlacePrewarming).start
})
