import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { TaskView } from "@outer/gate/contracts/task"
import { and, desc, eq, isNotNull, sql } from "drizzle-orm"
import { Cause, Duration, Effect, Option, Schema } from "effect"
import { outerResourceDebits } from "#outer/database/resource-debit-schema"
import { lastAttemptsOf } from "#outer/execution-core/rows"
import {
  idleCompactionOf,
  standingConversation,
} from "#outer/task/core/idle-compaction-mode"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

const COMPACT_ABOVE_INPUT_TOKENS = 200_000
const COMPACT_ABOVE_SHARE_OF_WINDOW = 0.6
const DEFAULT_PROMPT_CACHE_LASTS_MS = 5 * 60_000
const ON_RETURN_DECIDED_WITHIN = Duration.seconds(2)

export type ConversationCache = {
  readonly attemptId: string
  readonly attemptStartedAt: number
  readonly inputTokens: number
  readonly threshold: number
  readonly lastsMs: number
  readonly lastsFrom: "request" | "harness" | "default"
  readonly ranOutAt: number
}

export function isAgentTask(task: TaskView) {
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
        metadataJson: outerResourceDebits.metadataJson,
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

function lastCacheSecondsOf(taskId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const seconds = sql<
      number | null
    >`json_extract(${outerResourceDebits.metadataJson}, '$.promptCacheSeconds')`
    const row = yield* db
      .select({ seconds })
      .from(outerResourceDebits)
      .where(
        and(
          eq(outerResourceDebits.taskId, taskId),
          eq(outerResourceDebits.subjectKind, "attempt"),
          isNotNull(seconds),
        ),
      )
      .orderBy(desc(outerResourceDebits.occurredAt))
      .limit(1)
      .get()
    return typeof row?.seconds === "number" && row.seconds > 0
      ? row.seconds
      : undefined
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

function harnessCacheLastsMsOf(input: {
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
      : undefined
  }).pipe(Effect.orElseSucceed(() => undefined))
}

const decodeRequestCache = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ promptCacheSeconds: Schema.optional(Schema.Number) }),
  ),
)

function requestCacheSecondsOf(metadataJson: string | null) {
  if (metadataJson === null) return undefined
  const seconds = Option.getOrUndefined(
    decodeRequestCache(metadataJson),
  )?.promptCacheSeconds
  return seconds !== undefined && seconds > 0 ? seconds : undefined
}

export function conversationCacheOf(input: {
  readonly task: TaskView
  readonly before?: string
}) {
  return Effect.gen(function* () {
    const attempts = yield* lastAttemptsOf(input.task.taskId, 2)
    const latest = attempts.find(
      (attempt) => attempt.attemptId !== input.before,
    )
    if (
      latest === undefined ||
      latest.endedAt === null ||
      latest.executorId === null
    )
      return undefined
    const request = yield* lastModelRequestOf({
      taskId: input.task.taskId,
      attemptId: latest.attemptId,
    })
    if (request === undefined) return undefined
    const requestSeconds =
      requestCacheSecondsOf(request.metadataJson) ??
      (yield* lastCacheSecondsOf(input.task.taskId))
    const harnessMs =
      requestSeconds === undefined
        ? yield* harnessCacheLastsMsOf({
            task: input.task,
            executorId: latest.executorId,
          })
        : undefined
    const lastsMs =
      requestSeconds === undefined
        ? (harnessMs ?? DEFAULT_PROMPT_CACHE_LASTS_MS)
        : requestSeconds * 1_000
    const cache: ConversationCache = {
      attemptId: latest.attemptId,
      attemptStartedAt: Date.parse(latest.startedAt),
      inputTokens: request.inputTokens ?? 0,
      threshold: yield* compactionThresholdOf({
        task: input.task,
        executorId: latest.executorId,
        modelId: latest.modelId,
      }),
      lastsMs,
      lastsFrom:
        requestSeconds !== undefined
          ? "request"
          : harnessMs !== undefined
            ? "harness"
            : "default",
      ranOutAt:
        Date.parse(request.occurredAt) - (request.wallClockMs ?? 0) + lastsMs,
    }
    return cache
  })
}

export function cacheFacts(cache: ConversationCache) {
  return {
    attemptId: cache.attemptId,
    inputTokens: cache.inputTokens,
    threshold: cache.threshold,
    cacheLastsMs: cache.lastsMs,
    cacheLastsFrom: cache.lastsFrom,
    cacheRanOutAt: new Date(cache.ranOutAt).toISOString(),
  }
}

export function compactionOnReturnOf(input: {
  readonly task: TaskView
  readonly attemptId: string
  readonly now: number
}) {
  return Effect.gen(function* () {
    if (!isAgentTask(input.task) || standingConversation(input.task))
      return undefined
    if ((yield* idleCompactionOf(input.task)).mode !== "on_return")
      return undefined
    const cache = yield* conversationCacheOf({
      task: input.task,
      before: input.attemptId,
    })
    if (
      cache === undefined ||
      cache.inputTokens <= cache.threshold ||
      input.now < cache.ranOutAt
    )
      return undefined
    return {
      attemptId: cache.attemptId,
      inputTokens: cache.inputTokens,
      threshold: cache.threshold,
      cacheRanOutAt: new Date(cache.ranOutAt).toISOString(),
    }
  }).pipe(
    Effect.timeoutOption(ON_RETURN_DECIDED_WITHIN),
    Effect.flatMap((decided) =>
      Option.isSome(decided)
        ? Effect.succeed(decided.value)
        : Effect.logWarning(
            "Whether a long conversation should be compacted before its turn was not read in time; the turn goes on without it.",
            {
              code: "conversation_compaction_skipped",
              reason: "undecided",
              taskId: input.task.taskId,
            },
          ).pipe(Effect.as(undefined)),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "Whether a long conversation should be compacted before its turn could not be read; the turn goes on without it.",
            { taskId: input.task.taskId, cause },
          ).pipe(Effect.as(undefined)),
    ),
  )
}
