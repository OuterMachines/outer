import { TASK_WEBHOOK_SOURCE } from "@outer/gate/contracts/task-trigger"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableName,
  gt,
  gte,
  isNotNull,
  lte,
  max,
  notLike,
  or,
} from "drizzle-orm"
import { Cause, Clock, Effect, Semaphore } from "effect"
import { NO_DUE_TIME, roundsOnTableWrites } from "#outer/database/table-writes"
import { outerTaskTriggerSources } from "#outer/database/task-schema"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  warmSpaceAhead,
  warmSpaceHere,
} from "#outer/execution-host/space-warm-command"
import { HOST_SOURCE_PUBLISHER } from "#outer/ingress/host-sources"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { afterPluginsActivated } from "#outer/runtime/gateway-started"
import { taskHeldElsewhere } from "#outer/task/triggers/task-triggers"
import { UserSetupRepository } from "#outer/users/user-setup-repository"

const SCHEDULE_LOOK_AHEAD_MS = 5 * 60_000
const LOOK_AHEAD_SPACING_MILLIS = 10_000
const LOOK_AHEAD_RETRY_MS = 60_000
const SPACES_WARMED_AT_ONCE = 2
const RECENT_WORK_MS = 24 * 60 * 60_000
const RECENT_SPACES_WARMED_AT_START = 3
const WEBHOOK_SOURCE_REF = `${TASK_WEBHOOK_SOURCE.bundle}:${TASK_WEBHOOK_SOURCE.event}`

type WorkComing = {
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
}

type WarmReason = "schedule" | "outside_listener"

type SpaceWorkedIn = {
  readonly spaceId: string
  readonly personId: string
  readonly lastEndedAt: string | null
}

const workColumns = {
  taskId: taskRows.taskId,
  spaceId: taskRows.spaceId,
  personId: taskRows.personId,
}

const schedulesComingDueBy = (horizon: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .selectDistinct({ ...workColumns, dueAt: taskRows.dueAt })
      .from(taskRows)
      .innerJoin(
        outerTaskTriggerSources,
        and(
          eq(outerTaskTriggerSources.taskId, taskRows.taskId),
          eq(outerTaskTriggerSources.sourceKind, "schedule"),
        ),
      )
      .where(and(isNotNull(taskRows.dueAt), lte(taskRows.dueAt, horizon)))
      .all()
  })

const nextScheduleAfter = (horizon: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const next = yield* db
      .select({ dueAt: taskRows.dueAt })
      .from(taskRows)
      .innerJoin(
        outerTaskTriggerSources,
        and(
          eq(outerTaskTriggerSources.taskId, taskRows.taskId),
          eq(outerTaskTriggerSources.sourceKind, "schedule"),
        ),
      )
      .where(gt(taskRows.dueAt, horizon))
      .orderBy(asc(taskRows.dueAt))
      .limit(1)
      .get()
    return next?.dueAt ?? null
  })

const outsideListenersThatHeard = Effect.gen(function* () {
  const { db } = yield* SqliteGatewayDatabase
  return yield* db
    .selectDistinct(workColumns)
    .from(outerTaskTriggerSources)
    .innerJoin(taskRows, eq(taskRows.taskId, outerTaskTriggerSources.taskId))
    .where(
      and(
        eq(outerTaskTriggerSources.sourceKind, "source"),
        or(
          notLike(
            outerTaskTriggerSources.sourceRef,
            `${HOST_SOURCE_PUBLISHER}:%`,
          ),
          eq(outerTaskTriggerSources.sourceRef, WEBHOOK_SOURCE_REF),
        ),
        exists(
          db
            .select({ attemptId: executionAttempts.attemptId })
            .from(executionAttempts)
            .where(
              eq(executionAttempts.taskId, outerTaskTriggerSources.taskId),
            ),
        ),
      ),
    )
    .all()
})

const spacesWorkedInHereSince = (cutoff: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    const lastEndedAt = max(executionAttempts.endedAt)
    return yield* db
      .select({
        spaceId: taskRows.spaceId,
        personId: taskRows.personId,
        lastEndedAt,
      })
      .from(executionAttempts)
      .innerJoin(taskRows, eq(taskRows.taskId, executionAttempts.taskId))
      .where(
        and(
          eq(executionAttempts.computerId, here),
          gte(executionAttempts.endedAt, cutoff),
        ),
      )
      .groupBy(taskRows.spaceId, taskRows.personId)
      .orderBy(desc(lastEndedAt))
      .limit(RECENT_SPACES_WARMED_AT_START)
      .all()
  })

const personIsSetUp = (personId: string) =>
  Effect.gen(function* () {
    return (
      (yield* (yield* UserSetupRepository).get(personId)).status !== "pending"
    )
  }).pipe(Effect.orElseSucceed(() => false))

const runsHereForASetUpPerson = (work: WorkComing) =>
  Effect.gen(function* () {
    if (!(yield* personIsSetUp(work.personId))) return false
    return !(yield* taskHeldElsewhere(work.taskId))
  }).pipe(Effect.orElseSucceed(() => false))

export const startSpaceWarmAhead = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const scope = yield* Effect.scope
  const warming = yield* Semaphore.make(SPACES_WARMED_AT_ONCE)
  const warmedForDueAt = new Map<string, string>()
  const warmEach = (works: ReadonlyArray<WorkComing>, reason: WarmReason) =>
    Effect.gen(function* () {
      const spaces = new Set<string>()
      for (const work of works) {
        const space = JSON.stringify([work.spaceId, work.personId])
        if (spaces.has(space) || !(yield* runsHereForASetUpPerson(work)))
          continue
        spaces.add(space)
        yield* Effect.logInfo(
          "A Space with work coming is warmed before it runs.",
          {
            code: "space_warm_ahead",
            spaceId: work.spaceId,
            taskId: work.taskId,
            reason,
          },
        )
        yield* warming
          .withPermits(1)(warmSpaceAhead(work))
          .pipe(Effect.forkIn(scope))
      }
    })
  const lookAhead = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const horizon = new Date(now + SCHEDULE_LOOK_AHEAD_MS).toISOString()
    const due = yield* schedulesComingDueBy(horizon)
    const coming = due.filter(
      (work) =>
        work.dueAt !== null && warmedForDueAt.get(work.taskId) !== work.dueAt,
    )
    const stillDue = new Set(due.map((work) => work.taskId))
    for (const taskId of warmedForDueAt.keys())
      if (!stillDue.has(taskId)) warmedForDueAt.delete(taskId)
    for (const work of coming)
      if (work.dueAt !== null) warmedForDueAt.set(work.taskId, work.dueAt)
    yield* warmEach(coming, "schedule")
    const next = yield* nextScheduleAfter(horizon)
    return next === null
      ? NO_DUE_TIME
      : Date.parse(next) - SCHEDULE_LOOK_AHEAD_MS
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "The schedules coming due could not be read, so their Spaces are not warmed ahead yet; the look-ahead reads them again in a minute.",
            { code: "space_warm_ahead_unread", cause: Cause.pretty(cause) },
          ).pipe(
            Effect.andThen(Clock.currentTimeMillis),
            Effect.map((now) => now + LOOK_AHEAD_RETRY_MS),
          ),
    ),
  )
  const warmRecentWork = (spaces: ReadonlyArray<SpaceWorkedIn>) =>
    Effect.forEach(
      spaces,
      (space) =>
        Effect.gen(function* () {
          if (!(yield* personIsSetUp(space.personId))) return
          yield* Effect.logInfo(
            "A Space this computer worked in during the last day is warmed after the start, so its first message finds its worker ready.",
            {
              code: "space_warm_ahead",
              spaceId: space.spaceId,
              reason: "recent_work",
              lastEndedAt: space.lastEndedAt,
            },
          )
          yield* warming
            .withPermits(1)(
              warmSpaceHere({
                spaceId: space.spaceId,
                personId: space.personId,
              }),
            )
            .pipe(Effect.forkIn(scope))
        }),
      { discard: true },
    )
  yield* Effect.gen(function* () {
    yield* Clock.currentTimeMillis.pipe(
      Effect.map((now) => new Date(now - RECENT_WORK_MS).toISOString()),
      Effect.flatMap(spacesWorkedInHereSince),
      Effect.flatMap(warmRecentWork),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "The Spaces this computer worked in during the last day could not be read at startup, so each warms with its next visit or Task.",
              { code: "space_warm_ahead_unread", cause: Cause.pretty(cause) },
            ),
      ),
    )
    yield* outsideListenersThatHeard.pipe(
      Effect.flatMap((listeners) => warmEach(listeners, "outside_listener")),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "The Spaces that hear outside deliveries could not be read at startup, so they warm with their next delivery.",
              { code: "space_warm_ahead_unread", cause: Cause.pretty(cause) },
            ),
      ),
    )
    yield* roundsOnTableWrites({
      database,
      tables: [getTableName(taskRows)],
      round: lookAhead,
      spacingMillis: LOOK_AHEAD_SPACING_MILLIS,
    })
  }).pipe(afterPluginsActivated, Effect.forkScoped)
})
