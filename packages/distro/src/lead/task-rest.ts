import { leadTaskHolderKey } from "@outer/gate/contracts/lead"
import { readJournalEntry } from "#outer/journal/record-reads"
import { leadOwnerOfId } from "#outer/lead/lead-owner-of-id"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { outerRecords, recordEntryValuePath } from "#outer/lead/records-schema"
import {
  purgeIncludesTask,
  taskPurgeVersions,
} from "#outer/roots/task-purge-read"
import { openTaskErasureHub } from "#outer/task/persistence/task-erasures"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm"
import type { TaskView } from "@outer/gate/contracts/task"
import { Clock, Effect, Fiber, Option, PubSub, Semaphore } from "effect"
import { executionInputs } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { recordsChangedHubOf } from "#outer/journal/records-admitted"
import { TaskHolders } from "#outer/lead/task-holders"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { TaskCarryService } from "#outer/task/carry/task-carry"
import { stoppedForAway } from "#outer/task/core/away-stop"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { taskHasWorkNow } from "#outer/task/core/task-work"
import { answerKeptTurns, keptTurnsOf } from "#outer/task/core/kept-turns"
import { waitsOnCommand } from "#outer/task/core/addressed-commands"
import { TaskQueryService } from "#outer/task/queries/service"
import { taskHasLiveAttempt } from "#outer/task/triggers/task-triggers"

const TASK_REST_QUIET_MS = 20_000
const TASK_REST_LONGEST_RETRY_MS = 60_000
const REST_CARRY_WITHIN_MS = 30_000

const waitsToRun = (task: TaskView, hasWork: boolean) => {
  if (taskHasLiveAttempt(task)) return true
  if (task.attempts.length === 0) return hasWork
  const latest = latestOwnAttempt(task)
  return latest !== undefined && stoppedForAway(latest)
}

export const startTaskRest = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const holders = yield* TaskHolders
  const queries = yield* TaskQueryService
  const carrying = yield* Effect.serviceOption(TaskCarryService)
  const records = yield* PubSub.subscribe(yield* recordsChangedHubOf(database))
  const erased = yield* PubSub.subscribe(yield* openTaskErasureHub(database))
  const claims = yield* PubSub.subscribe(holders.claimed)
  const resting = new Map<string, Fiber.Fiber<void>>()
  const waitsWithWork = (
    taskId: string,
    dependsOn: ReadonlyArray<{ readonly taskId: string }>,
  ) =>
    Effect.gen(function* () {
      const queued = yield* database.db
        .select({ ref: executionInputs.ref })
        .from(executionInputs)
        .where(
          and(
            eq(executionInputs.taskId, taskId),
            eq(executionInputs.state, "queued"),
          ),
        )
        .limit(1)
        .all()
      if (queued.length > 0) return true
      if (dependsOn.length === 0) return false
      const open = yield* database.db
        .select({ taskId: taskRows.taskId })
        .from(taskRows)
        .where(
          and(
            inArray(
              taskRows.taskId,
              dependsOn.map((dependency) => dependency.taskId),
            ),
            isNull(taskRows.settlementJson),
          ),
        )
        .limit(1)
        .all()
      return open.length > 0
    })
  const releasePurged = (taskId: string, quietSince: number) =>
    Effect.gen(function* () {
      const here = yield* holders.computer
      const candidates = yield* database.db
        .select({
          owner: outerRecords.owner,
          entryId: outerRecords.recordId,
          state: outerRecords.state,
        })
        .from(outerLeadObjects)
        .innerJoin(outerRecords, eq(outerRecords.owner, outerLeadObjects.owner))
        .where(
          and(
            eq(outerLeadObjects.key, leadTaskHolderKey(taskId)),
            eq(
              sql<string>`json_extract(${outerLeadObjects.valueJson}, '$.computer')`,
              here,
            ),
            eq(outerRecords.scopeKind, "space"),
            eq(outerRecords.recordFamily, "conversation"),
            inArray(outerRecords.recordSchemaVersion, taskPurgeVersions()),
            ne(outerRecords.state, "set_aside"),
            or(
              isNotNull(outerRecords.valueRef),
              sql`exists (select 1 from json_each(${outerRecords.recordJson}, ${recordEntryValuePath("$.taskIds")}) where value = ${taskId})`,
            ),
          ),
        )
        .all()
      for (const candidate of candidates) {
        const entry = yield* readJournalEntry({
          database,
          entryId: candidate.entryId,
        })
        if (entry === null || !purgeIncludesTask(entry, taskId)) continue
        if (candidate.state === "pending") return "failed" as const
        const owner = leadOwnerOfId(candidate.owner)
        if (Option.isNone(owner)) continue
        const released = yield* holders.release({
          owner: owner.value,
          taskId,
          quietSince,
        })
        if (released === "released")
          yield* Effect.logInfo("This computer released a deleted Task.", {
            code: "task_released_after_purge",
            taskId,
          })
        return released
      }
      return "not_held" as const
    })
  const rest = (taskId: string, changedAt: number) =>
    Effect.gen(function* () {
      const task = yield* queries.getTask(taskId)
      if (Option.isNone(task)) return yield* releasePurged(taskId, changedAt)
      if (yield* waitsOnCommand(taskId)) return "not_held" as const
      if (yield* waitsWithWork(taskId, task.value.dependsOn))
        return "not_held" as const
      const keeps = yield* taskHasWorkNow(task.value).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      )
      if (waitsToRun(task.value, keeps)) return "not_held" as const
      const space = yield* readSpaceIdentity(
        database,
        task.value.spaceRef.spaceId,
      )
      if (space === undefined) return "not_held" as const
      if ((yield* keptTurnsOf(taskId)).length > 0) {
        yield* Effect.forkDetach(
          answerKeptTurns({
            owner: spaceOwnerPrincipalOf(space),
            taskId,
            spaceId: task.value.spaceRef.spaceId,
          }),
        )
        return "not_held" as const
      }
      const owner = spaceOwnerPrincipalOf(space)
      if (Option.isSome(carrying) && holders.holdsHere(taskId)) {
        const carried = yield* carrying.value.beforeRelease({
          owner,
          taskId,
          until: (yield* Clock.currentTimeMillis) + REST_CARRY_WITHIN_MS,
          going: "rest",
          keeps,
        })
        if (carried.kind === "failed" && !carried.final) {
          yield* Effect.logInfo(
            "A Task at rest stays held here because what it needs to go on could not be left at the lead; this computer tries again after a wait.",
            { code: "task_rest_carry_failed", taskId, why: carried.why },
          )
          return "failed" as const
        }
      }
      if (keeps) return "not_held" as const
      const released = yield* holders.release({
        owner,
        taskId,
        quietSince: changedAt,
      })
      if (released === "released")
        yield* Effect.logDebug("A Task at rest was released by its holder.", {
          code: "task_released_at_rest",
          taskId,
        })
      return released
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "A Task at rest could not be released; this computer tries again after a wait that doubles.",
          { taskId, cause },
        ).pipe(Effect.as("failed" as const)),
      ),
    )
  const settle = (taskId: string) =>
    Effect.gen(function* () {
      let waitMs = TASK_REST_QUIET_MS
      let settled = false
      while (!settled) {
        const changedAt = yield* Clock.currentTimeMillis
        yield* Effect.sleep(waitMs)
        const outcome = yield* rest(taskId, changedAt)
        if (outcome === "claimed_since") waitMs = TASK_REST_QUIET_MS
        else if (outcome === "failed")
          waitMs = Math.min(waitMs * 2, TASK_REST_LONGEST_RETRY_MS)
        else settled = true
      }
    })
  const restOrder = yield* Semaphore.make(1)
  const restAfterQuiet = (taskId: string) =>
    restOrder.withPermits(1)(
      Effect.gen(function* () {
        const earlier = resting.get(taskId)
        if (earlier !== undefined) yield* Fiber.interrupt(earlier)
        const fiber = yield* settle(taskId).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (resting.get(taskId) === fiber) resting.delete(taskId)
            }),
          ),
          Effect.forkScoped,
        )
        resting.set(taskId, fiber)
      }),
    )
  yield* Effect.gen(function* () {
    const batch = yield* PubSub.take(records)
    for (const change of batch)
      if (
        change.scope === "space" &&
        change.subject !== undefined &&
        holders.holdsHere(change.subject)
      )
        yield* restAfterQuiet(change.subject)
  }).pipe(Effect.forever, Effect.forkScoped)
  yield* PubSub.take(erased).pipe(
    Effect.flatMap((ids) =>
      Effect.forEach(ids, restAfterQuiet, { discard: true }),
    ),
    Effect.forever,
    Effect.forkScoped,
  )
  yield* PubSub.take(claims).pipe(
    Effect.flatMap(restAfterQuiet),
    Effect.forever,
    Effect.forkScoped,
  )
  yield* Effect.gen(function* () {
    for (const taskId of yield* holders.heldInCopy)
      if (!resting.has(taskId)) yield* restAfterQuiet(taskId)
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "The Tasks this computer held before it started could not be read; each is released at its next change.",
        { cause },
      ),
    ),
    afterGatewayStarted,
    Effect.forkScoped,
  )
})
