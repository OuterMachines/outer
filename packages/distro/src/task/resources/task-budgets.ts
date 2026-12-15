import {
  type TaskBudgetMeter,
  type TaskBudgetPeriod,
  type TaskBudgets,
  TaskBudgetsSchema,
  type TaskBudgetUse,
} from "@outer/gate/contracts/task-execution"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm"
import { Clock, Data, DateTime, Effect, Option, Schema } from "effect"
import { outerUserBudgetLedger } from "#outer/database/user-budget-ledger-schema"
import {
  outerTaskAncestry,
  outerTaskBudgetGone,
  outerTaskBudgetLinks,
  outerTaskBudgetOwners,
  outerTaskTreeSpend,
} from "#outer/database/task-tree-budget-schema"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  pausedSummaryText,
  raisedSummaryText,
  taskNameOf,
} from "#outer/task/resources/task-budget-text"
import { userBudgetTimeZone } from "#outer/task/resources/user-budget-day"
import { USER_DAILY_USD_MICROS_METER } from "#outer/task/resources/user-budget-policy"

export class TaskBudgetError extends Data.TaggedError("TaskBudgetError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const decodeBudgets = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskBudgetsSchema),
)

const BUDGET_METERS: ReadonlyArray<TaskBudgetMeter> = [
  "tokens",
  "turns",
  "time",
  "usd",
]

type ChainEntry = {
  readonly taskId: string
  readonly name: string
  readonly depth: number
  readonly personId: string
  readonly budgets: TaskBudgets
  readonly spent: Map<string, number>
}

export type TaskBudgetFigure = TaskBudgetUse & {
  readonly depth: number
  readonly name: string
}

type TaskBudgetRemaining = {
  readonly tokens?: number
  readonly turns?: number
  readonly time?: number
  readonly usd?: number
}

type BudgetMonth = {
  readonly month: string
  readonly startsAt: string
  readonly endsAt: string
}

function budgetMonth(at: Date, timezone: string): BudgetMonth {
  const zoned = Option.getOrElse(
    DateTime.makeZoned(at, { timeZone: timezone }),
    () => DateTime.makeZonedUnsafe(at, { timeZone: "UTC" }),
  )
  const starts = DateTime.startOf(zoned, "month")
  const ends = DateTime.startOf(DateTime.add(starts, { months: 1 }), "month")
  return {
    month: DateTime.formatIsoDate(starts).slice(0, 7),
    startsAt: DateTime.toDateUtc(starts).toISOString(),
    endsAt: DateTime.toDateUtc(ends).toISOString(),
  }
}

export function taskBudgetLimitOf(
  budgets: TaskBudgets,
  meter: TaskBudgetMeter,
): { readonly limit: number; readonly period: TaskBudgetPeriod } | undefined {
  if (meter === "usd")
    return budgets.usd === undefined
      ? undefined
      : { limit: budgets.usd.usdMicros, period: budgets.usd.period }
  const limit = budgets[meter]
  return limit === undefined ? undefined : { limit, period: "total" }
}

const unknownFigures = (message: string) =>
  new TaskBudgetError({ message: `budget_figures_unknown: ${message}` })

const readChain = (taskId: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const above = yield* db
      .select({
        taskId: outerTaskAncestry.ancestorId,
        owns: sql<number>`${outerTaskBudgetOwners.taskId} IS NOT NULL`,
        missing: sql<
          string | null
        >`(SELECT link.above_id FROM ${outerTaskBudgetLinks} AS link WHERE link.task_id = ${outerTaskAncestry.ancestorId} AND NOT EXISTS (SELECT 1 FROM ${taskRows} WHERE ${taskRows.taskId} = link.above_id) AND NOT EXISTS (SELECT 1 FROM ${outerTaskBudgetGone} WHERE ${outerTaskBudgetGone.taskId} = link.above_id) LIMIT 1)`,
      })
      .from(outerTaskAncestry)
      .leftJoin(
        outerTaskBudgetOwners,
        eq(outerTaskBudgetOwners.taskId, outerTaskAncestry.ancestorId),
      )
      .where(eq(outerTaskAncestry.taskId, taskId))
      .all()
    if (above.length === 0)
      return yield* unknownFigures(
        `Task ${taskId} has not arrived on this computer, so its budgets are not known yet.`,
      )
    const missing = above.find((row) => row.missing !== null)?.missing
    if (missing !== undefined && missing !== null)
      return yield* unknownFigures(
        `Task ${missing}, above Task ${taskId}, has not arrived on this computer, so the tree's budgets are not known yet.`,
      )
    const limited = above
      .filter((row) => row.owns === 1)
      .map((row) => row.taskId)
    if (limited.length === 0) return []
    const budgets = sql<string>`json_extract(${taskRows.definitionJson}, '$.budgets')`
    const rows = yield* db
      .select({
        taskId: outerTaskAncestry.ancestorId,
        depth: outerTaskAncestry.depth,
        personId: taskRows.personId,
        title: taskRows.title,
        budgets,
        meter: outerTaskTreeSpend.meter,
        used: outerTaskTreeSpend.used,
      })
      .from(outerTaskAncestry)
      .innerJoin(taskRows, eq(taskRows.taskId, outerTaskAncestry.ancestorId))
      .leftJoin(
        outerTaskTreeSpend,
        eq(outerTaskTreeSpend.taskId, outerTaskAncestry.ancestorId),
      )
      .where(
        and(
          eq(outerTaskAncestry.taskId, taskId),
          inArray(outerTaskAncestry.ancestorId, limited),
        ),
      )
      .all()
    const entries = new Map<string, ChainEntry>()
    for (const row of rows) {
      const known = entries.get(row.taskId)
      const entry =
        known ??
        Option.match(decodeBudgets(row.budgets), {
          onNone: () => undefined,
          onSome: (decoded): ChainEntry => ({
            taskId: row.taskId,
            name: taskNameOf({ title: row.title }),
            depth: row.depth,
            personId: row.personId,
            budgets: decoded,
            spent: new Map(),
          }),
        })
      if (entry === undefined) continue
      if (known === undefined) entries.set(row.taskId, entry)
      if (row.meter !== null && row.used !== null)
        entry.spent.set(
          row.meter,
          row.meter === "time" ? row.used / 1000 : row.used,
        )
    }
    return [...entries.values()].toSorted(
      (left, right) => left.depth - right.depth,
    )
  })

const liveSeconds = (input: {
  readonly ancestorIds: ReadonlyArray<string>
  readonly now: number
}) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const live = yield* db
      .select({
        taskId: outerTaskAncestry.ancestorId,
        startedAt: executionAttempts.startedAt,
        deadlineAt: sql<
          string | null
        >`json_extract(${executionAttempts.viewJson}, '$.execution.deadlineAt')`,
      })
      .from(executionAttempts)
      .innerJoin(
        outerTaskAncestry,
        eq(outerTaskAncestry.taskId, executionAttempts.taskId),
      )
      .where(
        and(
          inArray(outerTaskAncestry.ancestorId, [...input.ancestorIds]),
          isNull(executionAttempts.endedAt),
        ),
      )
      .all()
    const seconds = new Map<string, number>()
    for (const attempt of live) {
      const deadline =
        attempt.deadlineAt === null
          ? Number.NaN
          : Date.parse(attempt.deadlineAt)
      const until = Number.isFinite(deadline)
        ? Math.min(input.now, deadline)
        : input.now
      seconds.set(
        attempt.taskId,
        (seconds.get(attempt.taskId) ?? 0) +
          Math.max(0, (until - Date.parse(attempt.startedAt)) / 1000),
      )
    }
    return seconds
  })

const monthSpend = (input: {
  readonly taskId: string
  readonly month: BudgetMonth
}) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const row = yield* db
      .select({
        used: sql<number>`coalesce(sum(${outerUserBudgetLedger.amount}), 0)`,
      })
      .from(outerUserBudgetLedger)
      .innerJoin(
        outerTaskAncestry,
        eq(outerTaskAncestry.taskId, outerUserBudgetLedger.taskId),
      )
      .where(
        and(
          eq(outerTaskAncestry.ancestorId, input.taskId),
          eq(outerUserBudgetLedger.meter, USER_DAILY_USD_MICROS_METER),
          gte(outerUserBudgetLedger.createdAt, input.month.startsAt),
          lt(outerUserBudgetLedger.createdAt, input.month.endsAt),
        ),
      )
      .get()
    return row?.used ?? 0
  })

export function treeSpentUnder(input: {
  readonly taskId: string
  readonly meter: TaskBudgetMeter
  readonly period: TaskBudgetPeriod
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const now = yield* Clock.currentTimeMillis
    if (input.meter === "usd" && input.period === "month") {
      const task = yield* db
        .select({ personId: taskRows.personId })
        .from(taskRows)
        .where(eq(taskRows.taskId, input.taskId))
        .get()
      if (task === undefined)
        return yield* unknownFigures(
          `Task ${input.taskId} has not arrived on this computer, so its budgets are not known yet.`,
        )
      const month = budgetMonth(
        new Date(now),
        yield* userBudgetTimeZone(task.personId),
      )
      const spent = yield* monthSpend({ taskId: input.taskId, month })
      return { spent: Math.max(0, Math.floor(spent)), month: month.month }
    }
    const row = yield* db
      .select({ used: outerTaskTreeSpend.used })
      .from(outerTaskTreeSpend)
      .where(
        and(
          eq(outerTaskTreeSpend.taskId, input.taskId),
          eq(outerTaskTreeSpend.meter, input.meter),
        ),
      )
      .get()
    const used = row?.used ?? 0
    if (input.meter !== "time")
      return { spent: Math.max(0, Math.floor(used)), month: undefined }
    const running = yield* liveSeconds({ ancestorIds: [input.taskId], now })
    return {
      spent: Math.max(
        0,
        Math.floor(used / 1000 + (running.get(input.taskId) ?? 0)),
      ),
      month: undefined,
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskBudgetError
        ? cause
        : new TaskBudgetError({
            message: "The Task's budgets could not be read.",
            cause,
          }),
    ),
  )
}

export function taskBudgetFigures(taskId: string) {
  return Effect.gen(function* () {
    const chain = yield* readChain(taskId)
    if (chain.length === 0) return []
    const now = yield* Clock.currentTimeMillis
    const timed = chain.filter((entry) => entry.budgets.time !== undefined)
    const running =
      timed.length === 0
        ? new Map<string, number>()
        : yield* liveSeconds({
            ancestorIds: timed.map((entry) => entry.taskId),
            now,
          })
    const monthly = chain.filter(
      (entry) => entry.budgets.usd?.period === "month",
    )
    const months = new Map<string, BudgetMonth>()
    const monthSpent = new Map<string, number>()
    for (const entry of monthly) {
      const month = budgetMonth(
        new Date(now),
        yield* userBudgetTimeZone(entry.personId),
      )
      months.set(entry.taskId, month)
      monthSpent.set(
        entry.taskId,
        yield* monthSpend({ taskId: entry.taskId, month }),
      )
    }
    return chain.flatMap((entry) =>
      BUDGET_METERS.flatMap((meter): ReadonlyArray<TaskBudgetFigure> => {
        const set = taskBudgetLimitOf(entry.budgets, meter)
        if (set === undefined) return []
        const month =
          meter === "usd" && set.period === "month"
            ? months.get(entry.taskId)
            : undefined
        const raw =
          meter === "usd" && set.period === "month"
            ? (monthSpent.get(entry.taskId) ?? 0)
            : (entry.spent.get(meter) ?? 0) +
              (meter === "time" ? (running.get(entry.taskId) ?? 0) : 0)
        const spent = Math.max(0, Math.floor(raw))
        return [
          {
            taskId: entry.taskId,
            meter,
            period: set.period,
            limit: set.limit,
            spent,
            left: Math.max(0, Math.floor(set.limit - raw)),
            ...(month === undefined ? {} : { month: month.month }),
            depth: entry.depth,
            name: entry.name,
          },
        ]
      }),
    )
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskBudgetError
        ? cause
        : new TaskBudgetError({
            message: "The Task's budgets could not be read.",
            cause,
          }),
    ),
  )
}

export function taskBudgetPausedSummary(figure: TaskBudgetFigure) {
  return pausedSummaryText(figure)
}

export function taskBudgetRaisedSummary(figure: TaskBudgetFigure) {
  return raisedSummaryText(figure)
}

export function outgrownAttemptGrant(input: {
  readonly start: ReadonlyArray<TaskBudgetFigure>
  readonly now: ReadonlyArray<TaskBudgetFigure>
  readonly ceilings: {
    readonly modelTokens?: number
    readonly modelTurns?: number
    readonly wallClockMs?: number
  }
  readonly elapsedMs: number
}) {
  return input.now.find((figure) => {
    const before = input.start.find(
      (start) =>
        start.taskId === figure.taskId &&
        start.meter === figure.meter &&
        start.period === figure.period,
    )
    if (before === undefined || figure.limit <= before.limit) return false
    if (figure.meter === "time")
      return (
        input.ceilings.wallClockMs !== undefined &&
        input.elapsedMs >= input.ceilings.wallClockMs
      )
    const ceiling =
      figure.meter === "tokens"
        ? input.ceilings.modelTokens
        : figure.meter === "turns"
          ? input.ceilings.modelTurns
          : undefined
    return ceiling !== undefined && figure.spent - before.spent >= ceiling
  })
}

export function publicBudgetUse(
  figures: ReadonlyArray<TaskBudgetFigure>,
  taskId?: string,
): ReadonlyArray<TaskBudgetUse> {
  return figures
    .filter((figure) => taskId === undefined || figure.taskId === taskId)
    .map(({ depth: _depth, name: _name, ...use }) => use)
}

export function remainingOf(
  figures: ReadonlyArray<TaskBudgetFigure>,
): TaskBudgetRemaining {
  const remaining: { -readonly [Key in keyof TaskBudgetRemaining]: number } = {}
  for (const figure of figures) {
    const known = remaining[figure.meter]
    remaining[figure.meter] =
      known === undefined ? figure.left : Math.min(known, figure.left)
  }
  return remaining
}

export function spentFigureOf(figures: ReadonlyArray<TaskBudgetFigure>) {
  return figures.find((figure) => figure.left <= 0)
}

export function spentTaskBudget(taskId: string) {
  return taskBudgetFigures(taskId).pipe(Effect.map(spentFigureOf))
}

const creatorIsAbove = (input: {
  readonly parentTaskId: string | undefined
  readonly creatorTaskId: string
}) =>
  Effect.gen(function* () {
    if (input.parentTaskId === undefined) return false
    if (input.parentTaskId === input.creatorTaskId) return true
    const { db } = yield* SqliteGatewayDatabase
    const row = yield* db
      .select({ depth: outerTaskAncestry.depth })
      .from(outerTaskAncestry)
      .where(
        and(
          eq(outerTaskAncestry.taskId, input.parentTaskId),
          eq(outerTaskAncestry.ancestorId, input.creatorTaskId),
        ),
      )
      .get()
    return row !== undefined
  })

export function taskBudgetCannotCrossSpaces(input: {
  readonly creatorTaskId: string
  readonly spaceName: string
}) {
  return taskBudgetFigures(input.creatorTaskId).pipe(
    Effect.map((figures) =>
      figures.length === 0
        ? undefined
        : `budget_not_countable: this Task has a budget, and work in another Space cannot be counted against it, so nothing was created in ${input.spaceName}. Ask the person to start that work there.`,
    ),
    Effect.catchTag("TaskBudgetError", (cause) =>
      Effect.succeed(
        `budget_figures_unknown: this Task's budget could not be read yet (${cause.message}), so nothing was created in ${input.spaceName}. Try again shortly.`,
      ),
    ),
  )
}

export function isSpaceConversationTask(
  task: Pick<TaskRecord, "taskId" | "rootRef" | "declaration">,
) {
  return (
    task.taskId === task.rootRef.taskId &&
    task.declaration?.withoutGoal === true
  )
}

export function inheritTaskBudgets(input: {
  readonly requested: TaskBudgets | undefined
  readonly creator: Pick<
    TaskRecord,
    "taskId" | "identity" | "rootRef" | "declaration"
  >
  readonly parentTaskId: string | undefined
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const kept =
      input.requested === undefined || Object.keys(input.requested).length === 0
        ? undefined
        : input.requested
    if (isSpaceConversationTask(input.creator))
      return { budgets: kept, linked: false }
    if (input.creator.identity.spaceId !== input.spaceId) {
      const refusal = yield* taskBudgetCannotCrossSpaces({
        creatorTaskId: input.creator.taskId,
        spaceName: `Space ${input.spaceId}`,
      })
      if (refusal !== undefined)
        return yield* new TaskBudgetError({ message: refusal })
      return { budgets: kept, linked: false }
    }
    const above = yield* creatorIsAbove({
      parentTaskId: input.parentTaskId,
      creatorTaskId: input.creator.taskId,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new TaskBudgetError({
            message: "The creating Task's place in the tree could not be read.",
            cause,
          }),
      ),
    )
    return { budgets: kept, linked: !above }
  })
}
