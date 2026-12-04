import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { TaskView } from "@outer/gate/contracts/task"
import { and, desc, eq, isNotNull } from "drizzle-orm"
import { Clock, Duration, Effect, FiberMap, Option, Stream } from "effect"
import { outerResourceDebits } from "#outer/database/resource-debit-schema"
import {
  hasUnreadInputs,
  lastAttemptsOf,
  liveAttemptOf,
} from "#outer/execution-core/rows"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { TaskQueryService } from "#outer/task/queries/service"
import { taskSeatedHere } from "#outer/task/triggers/task-triggers"

const COMPACT_ABOVE_INPUT_TOKENS = 200_000
const COMPACT_ABOVE_SHARE_OF_WINDOW = 0.6
const DEFAULT_PROMPT_CACHE_LASTS_MS = 5 * 60_000
const COMPACT_BEFORE_CACHE_EXPIRES_MS = 60_000

type IdleCompactionDue =
  | { readonly kind: "stop" }
  | {
      readonly kind: "due"
      readonly at: number
      readonly attemptId: string
      readonly inputTokens: number
      readonly threshold: number
    }

const stop: IdleCompactionDue = { kind: "stop" }

function isAgentTask(task: TaskView) {
  return (task.executor?.kind ?? "agent") === "agent"
}

function lastModelRequestOf(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select({
        inputTokens: outerResourceDebits.inputTokens,
        occurredAt: outerResourceDebits.occurredAt,
        wallClockMs: outerResourceDebits.wallClockMs,
      })
      .from(outerResourceDebits)
      .where(
        and(
          eq(outerResourceDebits.taskId, input.taskId),
          eq(outerResourceDebits.attemptId, input.attemptId),
          eq(outerResourceDebits.subjectKind, "attempt"),
          isNotNull(outerResourceDebits.inputTokens),
        ),
      )
      .orderBy(desc(outerResourceDebits.occurredAt))
      .limit(1)
      .get()
  })
}

function compactionThresholdOf(input: {
  readonly task: TaskView
  readonly executorId: string
  readonly modelId: string | null
}) {
  return Effect.gen(function* () {
    if (input.modelId === null) return COMPACT_ABOVE_INPUT_TOKENS
    const runtime = yield* (yield* SpaceRuntimeContextMap).resolve({
      personId: input.task.identity.personId,
      spaceId: input.task.spaceRef.spaceId,
    })
    const window = runtime.internalModelCatalog.executionModels.find(
      (route) =>
        route.processorId === input.executorId &&
        (route.modelId ?? route.nativeModelId) === input.modelId,
    )?.limit?.context
    return typeof window !== "number" || window <= 0
      ? COMPACT_ABOVE_INPUT_TOKENS
      : Math.min(
          COMPACT_ABOVE_INPUT_TOKENS,
          Math.floor(window * COMPACT_ABOVE_SHARE_OF_WINDOW),
        )
  }).pipe(Effect.orElseSucceed(() => COMPACT_ABOVE_INPUT_TOKENS))
}

function promptCacheLastsMsOf(input: {
  readonly task: TaskView
  readonly executorId: string
}) {
  return Effect.gen(function* () {
    const runtime = yield* (yield* SpaceRuntimeContextMap).resolve({
      personId: input.task.identity.personId,
      spaceId: input.task.spaceRef.spaceId,
    })
    const seconds = runtime.processors.find(
      (processor) => processor.processorId === input.executorId,
    )?.protocolCapabilities?.promptCacheSeconds
    return typeof seconds === "number" && seconds > 0
      ? seconds * 1_000
      : DEFAULT_PROMPT_CACHE_LASTS_MS
  }).pipe(Effect.orElseSucceed(() => DEFAULT_PROMPT_CACHE_LASTS_MS))
}

function idleCompactionOn(spaceId: string) {
  return SpaceRulesStore.use((store) => store.current(spaceId)).pipe(
    Effect.map((view) => view.rules.idleCompaction?.enabled !== false),
    Effect.orElseSucceed(() => true),
  )
}

export const startConversationCompaction = Effect.gen(function* () {
  const tasks = yield* OuterTaskRepository
  const queries = yield* TaskQueryService
  const scheduler = yield* AttemptSchedulerService
  const timers = yield* FiberMap.make<string>()
  const compactedAfter = new Map<string, string>()

  const dueOf = (taskId: string, now: number) =>
    Effect.gen(function* () {
      const found = yield* queries.getTask(taskId)
      if (Option.isNone(found)) return stop
      const task = found.value
      if (!isAgentTask(task) || task.settlement?.lifecycle === "terminal")
        return stop
      if ((yield* liveAttemptOf(taskId)) !== undefined) return stop
      if (yield* hasUnreadInputs(taskId)) return stop
      const [latest] = yield* lastAttemptsOf(taskId, 1)
      if (
        latest === undefined ||
        latest.endedAt === null ||
        latest.executorId === null ||
        compactedAfter.get(taskId) === latest.attemptId
      )
        return stop
      const request = yield* lastModelRequestOf({
        taskId,
        attemptId: latest.attemptId,
      })
      if (request === undefined) return stop
      const inputTokens = request.inputTokens ?? 0
      const expiresAt =
        Date.parse(request.occurredAt) -
        (request.wallClockMs ?? 0) +
        (yield* promptCacheLastsMsOf({
          task,
          executorId: latest.executorId,
        }))
      if (now >= expiresAt) return stop
      const threshold = yield* compactionThresholdOf({
        task,
        executorId: latest.executorId,
        modelId: latest.modelId,
      })
      if (inputTokens <= threshold) return stop
      if (!(yield* idleCompactionOn(task.spaceRef.spaceId))) return stop
      const due: IdleCompactionDue = {
        kind: "due",
        at: expiresAt - COMPACT_BEFORE_CACHE_EXPIRES_MS,
        attemptId: latest.attemptId,
        inputTokens,
        threshold,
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
        compactedAfter.set(taskId, due.attemptId)
        const compaction = yield* scheduler.compactIdleConversation({ taskId })
        const facts = {
          taskId,
          attemptId: due.attemptId,
          inputTokens: due.inputTokens,
          threshold: due.threshold,
        }
        if (compaction.kind === "compacted")
          yield* Effect.logInfo(
            "A long conversation sat idle, so its harness compacted its own session before its prompt cache ran out; the next turn goes on in the shorter session.",
            {
              code: "conversation_compacted_between_turns",
              harness: compaction.harness,
              ...facts,
            },
          )
        else if (compaction.kind === "failed")
          yield* Effect.logWarning(
            "A long conversation's harness could not compact its session between turns; the conversation is left as it was.",
            {
              code: "conversation_compaction_failed",
              reason: compaction.reason,
              ...facts,
            },
          )
        else
          yield* Effect.logDebug(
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
        Effect.logWarning(
          "Whether a long conversation should be compacted between turns could not be read; it is looked at again after its next turn.",
          { taskId, cause },
        ),
      ),
    )

  yield* tasks.committed.pipe(
    Stream.runForEach((taskId) =>
      FiberMap.run(timers, taskId, watch(taskId), { onlyIfMissing: true }),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
})
