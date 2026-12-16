import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type {
  LeadComputerSyncCatchingUp,
  LeadComputerSyncFault,
} from "@outer/gate/contracts/lead-connection"
import { and, asc, count, eq, inArray } from "drizzle-orm"
import { Clock, Effect, Equal, Semaphore } from "effect"
import {
  asReadOnlySqliteWork,
  withSqliteReadSnapshot,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import {
  announceLeadLinked,
  announceLeadResync,
  intakeBehind,
} from "#outer/lead/lead-intake-signals"
import {
  outerLeadBackfill,
  outerLeadFeed,
  outerLeadTaskLag,
} from "#outer/lead/lead-schema"
import { outerRecords, recordReceiptAbsent } from "#outer/lead/records-schema"
import { pullTaskOnDemand } from "#outer/lead/lead-sync-signals"
import { releaseStaleJournalHolds } from "#outer/lead/task-checkpoint-store"
import { openTaskLag } from "#outer/lead/task-heads"

const STALLED_AFTER_MS = 3 * 60_000
const CATCHING_UP_AFTER_MS = 5_000
const HEAL_LAG_AFTER_MS = 30_000
const HEAL_LAG_COOLDOWN_MS = 60_000
const STALE_HOLD_MS = 15_000
const MAX_LAG_HEAL_PER_SAMPLE = 4
const SHOWN_TASKS = 8
const sampling = Semaphore.makeUnsafe(1)
const lagHealAtByStore = new WeakMap<object, Map<string, number>>()

type BacklogProgress = {
  readonly lastProgressAt: number
  readonly laggingSince: number | null
  readonly minUntakenRev: number | null
  readonly takenCount: number
}
const backlogProgressByStore = new WeakMap<
  object,
  Map<string, BacklogProgress>
>()

type TaskSyncProgress = {
  head: number
  takenThrough: number
  processed: number
}
type FaultObservation = {
  faults: ReadonlyArray<LeadComputerSyncFault>
  catchingUp: LeadComputerSyncCatchingUp | undefined
  progress: ReadonlyMap<string, TaskSyncProgress>
}
const faultsByStore = new WeakMap<object, Map<string, FaultObservation>>()

const boundedFaults = (faults: ReadonlyArray<LeadComputerSyncFault>) =>
  faults.map((fault) =>
    fault.tasks.length <= SHOWN_TASKS
      ? fault
      : { ...fault, tasks: fault.tasks.slice(0, SHOWN_TASKS) },
  )

export const localComputerSyncFaults = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) => {
  const faults = faultsByStore.get(database.db)?.get(owner)?.faults
  return faults === undefined || faults.length === 0
    ? undefined
    : boundedFaults(faults)
}

export const localComputerSyncCatchingUp = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) => faultsByStore.get(database.db)?.get(owner)?.catchingUp

export const diagnoseTaskSyncLag = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  taskId: string,
) =>
  Effect.gen(function* () {
    const faults = localComputerSyncFaults(database, owner)
    if (faults !== undefined && faults.length > 0)
      return { kind: "stalled" as const }
    if (localComputerSyncCatchingUp(database, owner) !== undefined)
      return { kind: "catching_up" as const }
    const behind = yield* intakeBehind(database, owner)
    if (behind !== undefined) return { kind: "catching_up" as const }
    const state = yield* asReadOnlySqliteWork(
      withSqliteReadSnapshot(
        Effect.gen(function* () {
          const backfill = yield* database.db
            .select({ state: outerLeadBackfill.state })
            .from(outerLeadBackfill)
            .where(eq(outerLeadBackfill.owner, owner))
            .get()
          if (backfill?.state === "running") return "catching_up" as const
          const untaken = yield* database.db
            .select({ revision: outerLeadFeed.revision })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                inArray(outerLeadFeed.kind, ["record", "set_aside"]),
                recordReceiptAbsent(
                  outerLeadFeed.itemId,
                  outerLeadFeed.revision,
                ),
              ),
            )
            .limit(1)
            .get()
          if (untaken !== undefined) return "catching_up" as const
          const lagged = yield* database.db
            .select({ task: outerLeadTaskLag.task })
            .from(outerLeadTaskLag)
            .where(
              and(
                eq(outerLeadTaskLag.owner, owner),
                eq(outerLeadTaskLag.task, taskId),
              ),
            )
            .limit(1)
            .get()
          return lagged !== undefined
            ? ("catching_up" as const)
            : ("none" as const)
        }),
        database,
      ),
    )
    return { kind: state }
  })

export const localSyncFaultTaskPage = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  after: string,
) => {
  const observed = faultsByStore.get(database.db)?.get(owner)
  const byTask = new Map<string, Set<LeadComputerSyncFault["kind"]>>()
  for (const fault of observed?.faults ?? []) {
    for (const task of fault.tasks) {
      if (task <= after) continue
      const kinds = byTask.get(task) ?? new Set<LeadComputerSyncFault["kind"]>()
      kinds.add(fault.kind)
      byTask.set(task, kinds)
    }
  }
  const ids = Array.from(byTask.keys()).sort()
  const tasks = ids.slice(0, 64).map((task) => {
    const row = { task, kinds: Array.from(byTask.get(task) ?? []) }
    const progress = observed?.progress.get(task)
    return progress === undefined ? row : { ...row, progress }
  })
  return {
    tasks,
    nextAfter: ids.length > tasks.length ? (tasks.at(-1)?.task ?? null) : null,
  }
}

const namedTasks = (tasks: ReadonlyArray<string>) => {
  const shown = tasks.slice(0, SHOWN_TASKS)
  const more = tasks.length - shown.length
  return {
    tasks,
    taskCount: tasks.length,
    names: shown.join(", ") + (more === 0 ? "" : ` and ${more} more`),
  }
}

export const computerSyncFaults = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  sampling.withPermit(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const { progress, held, minUntakenRev, takenCount, backfillRunning } =
        yield* asReadOnlySqliteWork(
          withSqliteReadSnapshot(
            Effect.gen(function* () {
              const progress = yield* openTaskLag(database, owner)
              const held = yield* database.db
                .select()
                .from(outerLeadTaskLag)
                .where(eq(outerLeadTaskLag.owner, owner))
              if (progress.length === 0)
                return {
                  progress,
                  held,
                  minUntakenRev: null,
                  takenCount: 0,
                  backfillRunning: false,
                }
              const minUntakenRow = yield* database.db
                .select({ revision: outerLeadFeed.revision })
                .from(outerLeadFeed)
                .where(
                  and(
                    eq(outerLeadFeed.owner, owner),
                    inArray(outerLeadFeed.kind, ["record", "set_aside"]),
                    recordReceiptAbsent(
                      outerLeadFeed.itemId,
                      outerLeadFeed.revision,
                    ),
                  ),
                )
                .orderBy(asc(outerLeadFeed.revision))
                .limit(1)
                .get()
              const takenRow = yield* database.db
                .select({ total: count() })
                .from(outerRecords)
                .where(eq(outerRecords.owner, owner))
                .get()
              const backfillRow = yield* database.db
                .select({ state: outerLeadBackfill.state })
                .from(outerLeadBackfill)
                .where(eq(outerLeadBackfill.owner, owner))
                .get()
              return {
                progress,
                held,
                minUntakenRev: minUntakenRow?.revision ?? null,
                takenCount: takenRow?.total ?? 0,
                backfillRunning: backfillRow?.state === "running",
              }
            }),
            database,
          ),
        ).pipe(Effect.withSpan("lead.task_sync_faults.sample"))
      const previous = new Map(held.map((row) => [row.task, row] as const))
      const backlogByOwner =
        backlogProgressByStore.get(database.db) ??
        new Map<string, BacklogProgress>()
      backlogProgressByStore.set(database.db, backlogByOwner)
      let laggingSince: number | null = null
      let activelyCatchingUp = false
      if (progress.length === 0) {
        backlogByOwner.delete(owner)
      } else {
        const prevBacklog = backlogByOwner.get(owner)
        let earliestHeld = now
        for (const row of held)
          if (row.since < earliestHeld) earliestHeld = row.since
        let lastProgressAt: number
        if (prevBacklog === undefined) {
          lastProgressAt = held.length > 0 ? earliestHeld : now
        } else {
          const minUntakenAdvanced =
            prevBacklog.minUntakenRev !== null &&
            (minUntakenRev === null ||
              minUntakenRev > prevBacklog.minUntakenRev)
          const backfillProgressed =
            backfillRunning &&
            (takenCount > prevBacklog.takenCount ||
              (minUntakenRev !== null &&
                prevBacklog.minUntakenRev !== null &&
                minUntakenRev !== prevBacklog.minUntakenRev))
          lastProgressAt =
            minUntakenAdvanced || backfillProgressed
              ? now
              : prevBacklog.lastProgressAt
        }
        laggingSince =
          prevBacklog?.laggingSince ?? (held.length > 0 ? earliestHeld : now)
        backlogByOwner.set(owner, {
          lastProgressAt,
          laggingSince,
          minUntakenRev,
          takenCount,
        })
        activelyCatchingUp =
          now - lastProgressAt < STALLED_AFTER_MS &&
          (minUntakenRev !== null || backfillRunning)
      }
      const advanced: Array<typeof outerLeadTaskLag.$inferInsert> = []
      const lagging: Array<string> = []
      const stalled: Array<{ task: string; since: number }> = []
      const stalledProgress = new Map<string, TaskSyncProgress>()
      let earliestLagSince: number | undefined
      const hasCatchingUpLag =
        laggingSince !== null && now - laggingSince >= CATCHING_UP_AFTER_MS
      for (const { task, head, takenThrough, processed } of progress) {
        const old = previous.get(task)
        previous.delete(task)
        if (
          old === undefined ||
          old.takenThrough !== takenThrough ||
          old.processed !== processed
        ) {
          advanced.push({ owner, task, takenThrough, processed, since: now })
        } else {
          if (earliestLagSince === undefined || old.since < earliestLagSince)
            earliestLagSince = old.since
          if (now - old.since >= HEAL_LAG_AFTER_MS) lagging.push(task)
          if (!activelyCatchingUp && now - old.since >= STALLED_AFTER_MS) {
            stalled.push({ task, since: old.since })
            stalledProgress.set(task, { head, takenThrough, processed })
          }
        }
      }
      if (lagging.length > 0) {
        const cooled =
          lagHealAtByStore.get(database.db) ?? new Map<string, number>()
        lagHealAtByStore.set(database.db, cooled)
        const due = lagging
          .filter(
            (task) =>
              now - (cooled.get(`${owner}:${task}`) ?? 0) >=
              HEAL_LAG_COOLDOWN_MS,
          )
          .slice(0, MAX_LAG_HEAL_PER_SAMPLE)
        if (due.length > 0) {
          for (const task of due) cooled.set(`${owner}:${task}`, now)
          const releasedHolds = yield* releaseStaleJournalHolds(
            database,
            owner,
            new Date(now - STALE_HOLD_MS).toISOString(),
            due,
          )
          let pulledTasks = 0
          for (const task of due) {
            const pulled = yield* pullTaskOnDemand(database, owner, task)
            if (pulled.inserted) pulledTasks += 1
          }
          yield* announceLeadLinked(database, owner)
          yield* Effect.logInfo(
            "Proactively healing lagging open Tasks before sync stalls.",
            {
              code: "task_sync_lag_healed",
              owner,
              tasks: due,
              releasedHolds,
              pulledTasks,
            },
          )
        }
      }
      if (advanced.length > 0 || previous.size > 0) {
        yield* withSqliteTransaction(
          Effect.gen(function* () {
            for (const row of advanced)
              yield* database.db
                .insert(outerLeadTaskLag)
                .values(row)
                .onConflictDoUpdate({
                  target: [outerLeadTaskLag.owner, outerLeadTaskLag.task],
                  set: {
                    takenThrough: row.takenThrough,
                    processed: row.processed,
                    since: row.since,
                  },
                })
            for (const task of previous.keys())
              yield* database.db
                .delete(outerLeadTaskLag)
                .where(
                  and(
                    eq(outerLeadTaskLag.owner, owner),
                    eq(outerLeadTaskLag.task, task),
                  ),
                )
          }),
          database,
        )
      }
      const faults: LeadComputerSyncFault[] = []
      stalled.sort(
        (left, right) =>
          left.since - right.since || left.task.localeCompare(right.task),
      )
      const first = stalled[0]
      if (first !== undefined) {
        const { tasks, taskCount, names } = namedTasks(
          stalled.map(({ task }) => task),
        )
        faults.push({
          kind: "task_sync_stalled",
          since: new Date(first.since).toISOString(),
          tasks,
          taskCount,
          message: `Sync has made no progress for at least three minutes on ${taskCount === 1 ? "Task" : "Tasks"} ${names}.`,
        })
      }
      const owners = faultsByStore.get(database.db)
      const previousObservation = owners?.get(owner)
      const catchingUp: LeadComputerSyncCatchingUp | undefined =
        faults.length === 0 && progress.length > 0 && hasCatchingUpLag
          ? {
              taskCount: progress.length,
              since:
                previousObservation?.catchingUp?.since ??
                new Date(laggingSince ?? earliestLagSince ?? now).toISOString(),
            }
          : undefined
      const changed =
        !Equal.equals(previousObservation?.faults ?? [], faults) ||
        !Equal.equals(previousObservation?.catchingUp, catchingUp)
      if (faults.length > 0 || catchingUp !== undefined) {
        const active = owners ?? new Map<string, FaultObservation>()
        active.set(owner, { faults, catchingUp, progress: stalledProgress })
        faultsByStore.set(database.db, active)
      } else {
        owners?.delete(owner)
      }
      if (changed)
        yield* publishRecordsChanges(database, [{ scope: "computers" }])
      return { faults: boundedFaults(faults), catchingUp }
    }),
  )

export const resyncComputerTasks = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const nowIso = new Date(now).toISOString()
    let releasedHolds = 0
    for (let round = 0; round < 4; round += 1) {
      const released = yield* releaseStaleJournalHolds(database, owner, nowIso)
      releasedHolds += released
      if (released < 64) break
    }
    const lagging = yield* openTaskLag(database, owner)
    let pulledTasks = 0
    for (const { task } of lagging.slice(0, 64)) {
      const pulled = yield* pullTaskOnDemand(database, owner, task)
      if (pulled.inserted) pulledTasks += 1
    }
    const cooled = lagHealAtByStore.get(database.db)
    if (cooled !== undefined)
      for (const key of cooled.keys())
        if (key.startsWith(`${owner}:`)) cooled.delete(key)
    yield* announceLeadResync(database, owner)
    yield* Effect.logInfo("Triggered a manual resync for this computer.", {
      code: "computer_sync_resync_requested",
      owner,
      laggingTasks: lagging.length,
      releasedHolds,
      pulledTasks,
    })
    return {
      laggingTasks: lagging.length,
      releasedHolds,
      pulledTasks,
    }
  })
