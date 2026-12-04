import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, count, eq, exists, gte, isNotNull, lt, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import {
  LATENCY_REPORT_SCHEMA_VERSION,
  type LatencyGroup,
  type LatencyPathSchema,
  type LatencyReport,
  type LatencyStartedBySchema,
  type LatencyWait,
} from "@outer/gate/contracts/latency-report"
import { Duration, Effect } from "effect"
import { outerGatewayStarts } from "#outer/database/gateway-start-schema"
import { outerResourceDebits } from "#outer/database/resource-debit-schema"
import {
  executionAttempts,
  executionInputs,
} from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { MANAGER_COMPUTER_RUNNER_WARM_MINUTES } from "#outer/execution-host/manager-computer-runner"
import { PLACE_SESSION_IDLE } from "#outer/execution-host/task-places"
import { SCHEDULED_RUN_LATEST_MS } from "#outer/task/triggers/schedule-pacing"

const MODEL_EGRESS_SOURCE = "authorized-model-egress"
const PLACE_SESSION_IDLE_MS = Duration.toMillis(PLACE_SESSION_IDLE)
const HARNESS_SESSION_WARM_MS = MANAGER_COMPUTER_RUNNER_WARM_MINUTES * 60_000
const SCHEDULED_BURST_BEFORE_MS = 1_000
const SCHEDULED_BURST_AFTER_MS = 3_000
const CREATED_STARTS_WITHIN_MS = 30_000
const UNIX_EPOCH_JULIAN_DAY = 2440587.5
const MS_PER_DAY = 86_400_000

type Timed = Omit<LatencyGroup, "count" | "medianMs" | "p90Ms" | "worstMs"> & {
  readonly elapsedMs: number
}

type Waited = Pick<LatencyWait, "harness" | "startedBy" | "reason"> & {
  readonly waitedMs: number
}

type ScheduledStart = { readonly id: string; readonly at: number }

const millis = (at: string) => Date.parse(at)

const nearestRank = (sorted: ReadonlyArray<number>, percent: number) =>
  sorted[Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1)] ?? 0

const reachedAttempts = (input: {
  readonly personId: string
  readonly computerId: string
  readonly since: string
}) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const inputTaken = (kind: "event" | "turn" | null) =>
      exists(
        db
          .select({ one: sql`1` })
          .from(executionInputs)
          .where(
            and(
              eq(executionInputs.attemptId, executionAttempts.attemptId),
              kind === null ? undefined : eq(executionInputs.kind, kind),
            ),
          ),
      )
    const firstCalls = db
      .select({
        attemptId: sql<string>`${outerResourceDebits.attemptId}`.as(
          "attempt_id",
        ),
        openedAt:
          sql<number>`min((julianday(${outerResourceDebits.occurredAt}) - ${UNIX_EPOCH_JULIAN_DAY}) * ${MS_PER_DAY} - coalesce(${outerResourceDebits.wallClockMs}, 0))`.as(
            "opened_at",
          ),
      })
      .from(outerResourceDebits)
      .where(
        and(
          eq(outerResourceDebits.personId, input.personId),
          gte(outerResourceDebits.createdAt, input.since),
          eq(outerResourceDebits.source, MODEL_EGRESS_SOURCE),
          isNotNull(outerResourceDebits.attemptId),
        ),
      )
      .groupBy(outerResourceDebits.attemptId)
      .as("first_calls")
    const previous = alias(executionAttempts, "previous")
    const earlier = alias(executionAttempts, "earlier")
    const earlierTask = alias(taskRows, "earlier_task")
    const startRanUnder = sql<
      string | null
    >`(select max(${outerGatewayStarts.startedAt}) from ${outerGatewayStarts} where ${outerGatewayStarts.startedAt} <= ${executionAttempts.startedAt})`
    const earlierInSpaceSinceStart = exists(
      db
        .select({ one: sql`1` })
        .from(earlier)
        .innerJoin(earlierTask, eq(earlierTask.taskId, earlier.taskId))
        .where(
          and(
            eq(earlierTask.spaceId, taskRows.spaceId),
            eq(earlier.computerId, input.computerId),
            gte(earlier.startedAt, startRanUnder),
            lt(earlier.startedAt, executionAttempts.startedAt),
          ),
        ),
    )
    return yield* db
      .select({
        attemptId: executionAttempts.attemptId,
        number: executionAttempts.number,
        harness: executionAttempts.executorId,
        startedAt: executionAttempts.startedAt,
        due: sql<number>`json_extract(${executionAttempts.viewJson}, '$.dueAt') is not null`,
        dueAt: sql<
          string | null
        >`json_extract(${executionAttempts.viewJson}, '$.dueAt')`,
        taskCreatedAt: taskRows.createdAt,
        waitedFor: executionAttempts.waitedFor,
        waitedUntil: executionAttempts.waitedUntil,
        harnessSession: executionAttempts.harnessSession,
        placeSessionOpened: executionAttempts.placeSessionOpened,
        previousEndedAt: previous.endedAt,
        firstCallAt: firstCalls.openedAt,
        tookEvent: sql<number>`${inputTaken("event")}`,
        tookTurn: sql<number>`${inputTaken("turn")}`,
        tookAny: sql<number>`${inputTaken(null)}`,
        firstInSpaceSinceStart: sql<number>`${startRanUnder} is not null and not ${earlierInSpaceSinceStart}`,
      })
      .from(firstCalls)
      .innerJoin(
        executionAttempts,
        eq(executionAttempts.attemptId, firstCalls.attemptId),
      )
      .innerJoin(taskRows, eq(taskRows.taskId, executionAttempts.taskId))
      .leftJoin(
        previous,
        and(
          eq(previous.taskId, executionAttempts.taskId),
          eq(previous.number, sql`${executionAttempts.number} - 1`),
        ),
      )
      .where(
        and(
          eq(executionAttempts.computerId, input.computerId),
          gte(executionAttempts.startedAt, input.since),
        ),
      )
      .all()
  })

type Reached = Effect.Success<ReturnType<typeof reachedAttempts>>[number]

const startsSince = (since: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const [row] = yield* db
      .select({ starts: count() })
      .from(outerGatewayStarts)
      .where(gte(outerGatewayStarts.startedAt, since))
      .all()
    return row?.starts ?? 0
  })

const startedBy = (row: Reached): typeof LatencyStartedBySchema.Type => {
  if (row.due === 1) return "schedule"
  if (row.tookEvent === 1) return "event"
  if (row.tookTurn === 1) return "message"
  return row.tookAny === 1 ? "result" : "created"
}

const pathOf = (
  row: Reached,
  pauseMs: number,
): typeof LatencyPathSchema.Type => {
  if (row.number <= 1)
    return row.firstInSpaceSinceStart === 1
      ? "fresh_first_after_start"
      : "fresh"
  if (row.firstInSpaceSinceStart === 1) return "later_first_after_start"
  if (pauseMs < PLACE_SESSION_IDLE_MS) return "later_session_kept"
  return pauseMs < HARNESS_SESSION_WARM_MS
    ? "later_place_session_closed"
    : "later_past_harness_warm"
}

const anchorOf = (row: Reached, startedAt: number) => {
  if (row.dueAt !== null)
    return Math.min(
      startedAt,
      Math.max(millis(row.dueAt), startedAt - SCHEDULED_RUN_LATEST_MS),
    )
  const created = millis(row.taskCreatedAt)
  return row.number <= 1 &&
    row.due !== 1 &&
    startedAt - created <= CREATED_STARTS_WITHIN_MS
    ? Math.min(created, startedAt)
    : startedAt
}

const waitedUntilOf = (row: Reached, anchor: number) => {
  if (row.waitedFor === null || row.waitedUntil === null) return null
  const until = millis(row.waitedUntil)
  return until > anchor && until <= row.firstCallAt
    ? { reason: row.waitedFor, until }
    : null
}

const firstAtOrAfter = (starts: ReadonlyArray<ScheduledStart>, at: number) => {
  let low = 0
  let high = starts.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if ((starts[middle]?.at ?? at) < at) low = middle + 1
    else high = middle
  }
  return low
}

const besideScheduledStart = (
  starts: ReadonlyArray<ScheduledStart>,
  attemptId: string,
  startedAt: number,
) => {
  for (
    let index = firstAtOrAfter(starts, startedAt - SCHEDULED_BURST_AFTER_MS);
    index < starts.length;
    index += 1
  ) {
    const start = starts[index]
    if (start === undefined || start.at > startedAt + SCHEDULED_BURST_BEFORE_MS)
      return false
    if (start.id !== attemptId) return true
  }
  return false
}

const spread = (durations: ReadonlyArray<number>) => {
  const sorted = durations.toSorted((left, right) => left - right)
  return {
    count: sorted.length,
    medianMs: nearestRank(sorted, 50),
    p90Ms: nearestRank(sorted, 90),
    worstMs: sorted.at(-1) ?? 0,
  }
}

const grouped = <Item>(
  items: ReadonlyArray<Item>,
  keyOf: (item: Item) => ReadonlyArray<string>,
  durationOf: (item: Item) => number,
) => {
  const groups = new Map<
    string,
    { readonly first: Item; readonly durations: Array<number> }
  >()
  for (const item of items) {
    const key = keyOf(item).join("\u0000")
    const group = groups.get(key)
    if (group === undefined)
      groups.set(key, { first: item, durations: [durationOf(item)] })
    else group.durations.push(durationOf(item))
  }
  return [...groups.values()]
    .map(({ first, durations }) => ({ first, key: keyOf(first), durations }))
    .toSorted(
      (left, right) =>
        left.key
          .map((part, index) => part.localeCompare(right.key[index] ?? ""))
          .find((order) => order !== 0) ?? 0,
    )
}

const summarize = (timed: ReadonlyArray<Timed>) =>
  grouped(
    timed,
    (attempt) => [
      attempt.harness,
      attempt.startedBy,
      attempt.path,
      attempt.harnessSession ?? "",
      String(attempt.placeSessionOpened),
      attempt.during,
    ],
    (attempt) => attempt.elapsedMs,
  ).map(
    ({ first, durations }): LatencyGroup => ({
      harness: first.harness,
      startedBy: first.startedBy,
      path: first.path,
      harnessSession: first.harnessSession,
      placeSessionOpened: first.placeSessionOpened,
      during: first.during,
      ...spread(durations),
    }),
  )

const summarizeWaits = (waited: ReadonlyArray<Waited>) =>
  grouped(
    waited,
    (attempt) => [attempt.harness, attempt.startedBy, attempt.reason],
    (attempt) => attempt.waitedMs,
  ).map(
    ({ first, durations }): LatencyWait => ({
      harness: first.harness,
      startedBy: first.startedBy,
      reason: first.reason,
      ...spread(durations),
    }),
  )

export const latencyReport = (input: {
  readonly personId: string
  readonly computerId: string
  readonly days: number
  readonly now: number
  readonly gatewayStartedAt: number
}) =>
  Effect.gen(function* () {
    const since = new Date(input.now - input.days * MS_PER_DAY).toISOString()
    const startedAtIso = new Date(input.gatewayStartedAt).toISOString()
    const rows = yield* reachedAttempts({
      personId: input.personId,
      computerId: input.computerId,
      since,
    })
    const scheduledStarts = rows
      .filter((row) => row.due === 1)
      .map((row) => ({ id: row.attemptId, at: millis(row.startedAt) }))
      .toSorted((left, right) => left.at - right.at)
    let previousAttemptUnended = 0
    let modelCallBeforeStart = 0
    const timed: Array<Timed> = []
    const waited: Array<Waited> = []
    for (const row of rows) {
      const startedAt = millis(row.startedAt)
      const previousEnd =
        row.previousEndedAt === null ? null : millis(row.previousEndedAt)
      if (row.number > 1 && previousEnd === null) {
        previousAttemptUnended += 1
        continue
      }
      const anchor = anchorOf(row, startedAt)
      const wait = waitedUntilOf(row, anchor)
      const elapsedMs = Math.round(row.firstCallAt - (wait?.until ?? anchor))
      if (elapsedMs < 0) {
        modelCallBeforeStart += 1
        continue
      }
      const harness = row.harness ?? "none"
      if (wait !== null)
        waited.push({
          harness,
          startedBy: startedBy(row),
          reason: wait.reason,
          waitedMs: wait.until - anchor,
        })
      timed.push({
        harness,
        startedBy: startedBy(row),
        path: pathOf(
          row,
          previousEnd === null ? 0 : (wait?.until ?? startedAt) - previousEnd,
        ),
        harnessSession: row.harnessSession,
        placeSessionOpened: row.placeSessionOpened,
        during: besideScheduledStart(scheduledStarts, row.attemptId, startedAt)
          ? "scheduled_starts"
          : "quiet",
        elapsedMs,
      })
    }
    return {
      schemaVersion: LATENCY_REPORT_SCHEMA_VERSION,
      days: input.days,
      from: since,
      until: new Date(input.now).toISOString(),
      computerId: input.computerId,
      gatewayStartedAt: startedAtIso,
      starts: yield* startsSince(since),
      attempts: timed.length,
      leftOut: { previousAttemptUnended, modelCallBeforeStart },
      groups: summarize(timed),
      waits: summarizeWaits(waited),
    } satisfies LatencyReport
  })
