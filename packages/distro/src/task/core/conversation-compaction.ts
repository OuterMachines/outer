import type { TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNotNull, isNull } from "drizzle-orm"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  FiberMap,
  Option,
  Stream,
} from "effect"
import { hasUnreadInputs, liveAttemptOf } from "#outer/execution-core/rows"
import {
  cacheFacts,
  type ConversationCache,
  conversationCacheOf,
  isAgentTask,
} from "#outer/task/core/conversation-cache"
import { idleCompactionOf } from "#outer/task/core/idle-compaction-mode"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { TaskQueryService } from "#outer/task/queries/service"
import { taskSeatedHere } from "#outer/task/triggers/task-triggers"

const COMPACT_BEFORE_CACHE_EXPIRES_MS = 60_000

const openDeclaredRootIds = Effect.gen(function* () {
  const { db } = yield* SqliteGatewayDatabase
  const rows = yield* db
    .select({ taskId: taskRows.taskId })
    .from(taskRows)
    .where(
      and(
        eq(taskRows.rootId, taskRows.taskId),
        isNotNull(taskRows.declaredKey),
        isNull(taskRows.settlementJson),
      ),
    )
    .all()
  return rows.map((row) => row.taskId)
})

type IdleCompactionDue =
  | { readonly kind: "stop" }
  | {
      readonly kind: "due"
      readonly at: number
      readonly cache: ConversationCache
      readonly afterMissed: boolean
    }

const stop: IdleCompactionDue = { kind: "stop" }

export const startConversationCompaction = Effect.gen(function* () {
  const tasks = yield* OuterTaskRepository
  const queries = yield* TaskQueryService
  const scheduler = yield* AttemptSchedulerService
  const timers = yield* FiberMap.make<string>()
  const compactedAfter = new Map<string, string>()
  const missedTold = new Map<string, string>()
  const owedAfterTurn = new Set<string>()

  const arrivedCold = (task: TaskView, cache: ConversationCache) =>
    conversationCacheOf({ task, before: cache.attemptId }).pipe(
      Effect.map(
        (before) =>
          before !== undefined &&
          before.inputTokens > before.threshold &&
          compactedAfter.get(task.taskId) !== before.attemptId &&
          cache.attemptStartedAt >= before.ranOutAt,
      ),
    )

  const dueOf = (taskId: string, now: number) =>
    Effect.gen(function* () {
      const found = yield* queries.getTask(taskId)
      if (Option.isNone(found)) return stop
      const task = found.value
      if (!isAgentTask(task) || task.settlement?.lifecycle === "terminal")
        return stop
      if ((yield* liveAttemptOf(taskId)) !== undefined) return stop
      if (yield* hasUnreadInputs(taskId)) return stop
      if ((yield* idleCompactionOf(task)).mode !== "before_expiry") return stop
      const cache = yield* conversationCacheOf({ task })
      if (
        cache === undefined ||
        compactedAfter.get(taskId) === cache.attemptId ||
        cache.inputTokens <= cache.threshold
      )
        return stop
      if (now >= cache.ranOutAt) {
        if (missedTold.get(taskId) !== cache.attemptId) {
          missedTold.set(taskId, cache.attemptId)
          yield* Effect.logInfo(
            "A long conversation was not compacted before its prompt cache ran out, so it is compacted right after its next turn's answer.",
            {
              code: "conversation_compaction_skipped",
              reason: "missed",
              taskId,
              ...cacheFacts(cache),
            },
          )
        }
        return stop
      }
      const afterMissed =
        owedAfterTurn.has(taskId) || (yield* arrivedCold(task, cache))
      const due: IdleCompactionDue = {
        kind: "due",
        at: afterMissed
          ? now
          : cache.ranOutAt - COMPACT_BEFORE_CACHE_EXPIRES_MS,
        cache,
        afterMissed,
      }
      return due
    })

  const watch = (taskId: string) =>
    Effect.gen(function* () {
      while (true) {
        const now = yield* Clock.currentTimeMillis
        const due = yield* dueOf(taskId, now)
        if (due.kind === "stop") return
        if (now < due.at) {
          yield* Effect.sleep(Duration.millis(due.at - now))
          continue
        }
        if (!(yield* taskSeatedHere(taskId))) return
        compactedAfter.set(taskId, due.cache.attemptId)
        owedAfterTurn.delete(taskId)
        const compaction = yield* scheduler.compactIdleConversation({ taskId })
        const facts = {
          taskId,
          on: due.afterMissed ? "after_missed" : "before_expiry",
          ...cacheFacts(due.cache),
        }
        if (compaction.kind === "compacted")
          yield* Effect.logInfo(
            due.afterMissed
              ? "A long conversation's turn arrived after its prompt cache had run out without it being compacted, so its harness compacted its own session right after that turn's answer, while the cache held it again."
              : "A long conversation sat idle, so its harness compacted its own session before its prompt cache ran out; the next turn goes on in the shorter session.",
            {
              code: "conversation_compacted_between_turns",
              harness: compaction.harness,
              reopened: compaction.reopened,
              ...facts,
            },
          )
        else if (compaction.kind === "abandoned") {
          compactedAfter.delete(taskId)
          owedAfterTurn.add(taskId)
          yield* Effect.logInfo(
            "A turn arrived while a long conversation was being compacted in the background and took its place, so the compaction stopped and runs right after that turn's answer.",
            { code: "conversation_compaction_abandoned", ...facts },
          )
        } else if (compaction.kind === "failed")
          yield* Effect.logWarning(
            "A long conversation's harness could not compact its session between turns; the conversation is left as it was.",
            {
              code: "conversation_compaction_failed",
              reason: compaction.reason,
              ...facts,
            },
          )
        else
          yield* Effect.logInfo(
            "A long conversation was not compacted between turns.",
            {
              code: "conversation_compaction_skipped",
              reason: compaction.reason,
              ...facts,
            },
          )
        return
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "Whether a long conversation should be compacted between turns could not be read; it is looked at again after its next turn.",
              { taskId, cause },
            ),
      ),
    )

  yield* openDeclaredRootIds.pipe(
    Effect.flatMap((taskIds) =>
      Effect.forEach(
        taskIds,
        (taskId) =>
          FiberMap.run(timers, taskId, watch(taskId), { onlyIfMissing: true }),
        { discard: true },
      ),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "The open standing conversations could not be read at start, so each is looked at again after its next turn.",
            { cause },
          ),
    ),
    Effect.forkScoped,
  )
  yield* tasks.committed.pipe(
    Stream.runForEach((taskId) =>
      FiberMap.run(timers, taskId, watch(taskId), { onlyIfMissing: true }),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
})
