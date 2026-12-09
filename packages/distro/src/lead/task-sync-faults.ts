import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { LeadComputerSyncFault } from "@outer/gate/contracts/lead-connection"
import { and, eq } from "drizzle-orm"
import { Clock, Effect, Equal, Semaphore } from "effect"
import {
  withSqliteReadSnapshot,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import { announceLeadLinked } from "#outer/lead/lead-intake-signals"
import { outerLeadTaskLag } from "#outer/lead/lead-schema"
import { pullTaskOnDemand } from "#outer/lead/lead-sync-signals"
import { releaseStaleJournalHolds } from "#outer/lead/task-checkpoint-store"
import { openTaskLag } from "#outer/lead/task-heads"

const STALLED_AFTER_MS = 3 * 60_000
const HEAL_LAG_AFTER_MS = 30_000
const HEAL_LAG_COOLDOWN_MS = 60_000
const STALE_HOLD_MS = 15_000
const MAX_LAG_HEAL_PER_SAMPLE = 4
const SHOWN_TASKS = 8
const sampling = Semaphore.makeUnsafe(1)
const lagHealAtByStore = new WeakMap<object, Map<string, number>>()

type TaskSyncProgress = {
  head: number
  takenThrough: number
  processed: number
}
type FaultObservation = {
  faults: ReadonlyArray<LeadComputerSyncFault>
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
  return faults === undefined ? undefined : boundedFaults(faults)
}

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
      const { progress, held } = yield* withSqliteReadSnapshot(
        Effect.gen(function* () {
          const progress = yield* openTaskLag(database, owner)
          const held = yield* database.db
            .select()
            .from(outerLeadTaskLag)
            .where(eq(outerLeadTaskLag.owner, owner))
          return { progress, held }
        }),
        database,
      )
      const previous = new Map(held.map((row) => [row.task, row] as const))
      const advanced: Array<typeof outerLeadTaskLag.$inferInsert> = []
      const lagging: Array<string> = []
      const stalled: Array<{ task: string; since: number }> = []
      const stalledProgress = new Map<string, TaskSyncProgress>()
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
          if (now - old.since >= HEAL_LAG_AFTER_MS) lagging.push(task)
          if (now - old.since >= STALLED_AFTER_MS) {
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
      const changed = !Equal.equals(owners?.get(owner)?.faults ?? [], faults)
      if (faults.length > 0) {
        const active = owners ?? new Map<string, FaultObservation>()
        active.set(owner, { faults, progress: stalledProgress })
        faultsByStore.set(database.db, active)
      } else {
        owners?.delete(owner)
      }
      if (changed)
        yield* publishRecordsChanges(database, [{ scope: "computers" }])
      return boundedFaults(faults)
    }),
  )
