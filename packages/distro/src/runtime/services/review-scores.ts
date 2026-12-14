import type { GatewayRecord } from "@outer/gate/contracts/common"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect } from "effect"
import type { ReviewJudgement } from "#outer/task/core/request-review"
import { RequestTaskService } from "#outer/task/core/request-task"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

const MAX_CALL_LAG = 5
const MAX_SCORE_AGE_MS = 5 * 60_000
const SCORE_TIMEOUT_MS = 2 * 60_000
const REVIEWED_VERDICT_WAIT_MS = 30_000

export type ReviewScoreScope = {
  readonly taskId: string
  readonly serverId: string
  readonly placeId: string
  readonly computerId: string
}

type ReviewScore = {
  readonly attemptId: string
  readonly call: number
  readonly scoredAt: number
}

type ScoredServer = {
  readonly rootId: string
  calls: number
  scoring: boolean
  score: ReviewScore | undefined
  lastCallAt: number
}

const scored = new Map<string, ScoredServer>()

function keyOf(scope: ReviewScoreScope) {
  return canonicalJson([
    scope.taskId,
    scope.serverId.toLowerCase(),
    scope.placeId,
    scope.computerId,
  ])
}

function forgetIdle(now: number) {
  for (const [key, server] of scored)
    if (!server.scoring && now - server.lastCallAt > MAX_SCORE_AGE_MS)
      scored.delete(key)
}

function reuseStride(lag: number) {
  return Math.max(1, Math.ceil(lag / 2))
}

function reusableJudgement(judgement: ReviewJudgement) {
  return (
    judgement.kind === "allow" &&
    (judgement.risk === "low" ||
      (judgement.risk === "medium" && judgement.authorization === "high"))
  )
}

export function reviewedCall(input: {
  readonly scope: ReviewScoreScope
  readonly rootId: string
  readonly attemptId: string
  readonly lag?: number
}) {
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    forgetIdle(now)
    const key = keyOf(input.scope)
    const server = scored.get(key) ?? {
      rootId: input.rootId,
      calls: 0,
      scoring: false,
      score: undefined,
      lastCallAt: now,
    }
    scored.set(key, server)
    server.calls += 1
    server.lastCallAt = now
    const score = server.score
    const lag = input.lag ?? MAX_CALL_LAG
    const approved =
      score !== undefined &&
      score.attemptId === input.attemptId &&
      now - score.scoredAt <= MAX_SCORE_AGE_MS &&
      server.calls - score.call <= lag
    if (!approved) server.score = undefined
    const startScore =
      score !== undefined &&
      approved &&
      !server.scoring &&
      (server.calls - score.call >= reuseStride(lag) ||
        now - score.scoredAt >= MAX_SCORE_AGE_MS / 2)
    if (startScore) server.scoring = true
    return { call: server.calls, approved, startScore }
  })
}

function recordScore(input: {
  readonly scope: ReviewScoreScope
  readonly attemptId: string
  readonly call: number
  readonly background: boolean
  readonly judgement: ReviewJudgement
}) {
  return Effect.gen(function* () {
    const server = scored.get(keyOf(input.scope))
    if (server === undefined) return
    if (input.background) server.scoring = false
    if (!reusableJudgement(input.judgement)) {
      server.score = undefined
      return
    }
    if (server.score !== undefined && server.score.call > input.call) return
    server.score = {
      attemptId: input.attemptId,
      call: input.call,
      scoredAt: yield* Clock.currentTimeMillis,
    }
  })
}

export function scoreReusedCall(input: {
  readonly scope: ReviewScoreScope
  readonly attemptId: string
  readonly call: number
  readonly payload: GatewayRecord
}) {
  return Effect.gen(function* () {
    const judgement = yield* (yield* RequestTaskService)
      .scoreAction({
        askingTaskId: input.scope.taskId,
        askingAttemptId: input.attemptId,
        kind: "permission",
        payload: input.payload,
        timeoutMs: SCORE_TIMEOUT_MS,
      })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("A reused review's score could not be taken.", {
            taskId: input.scope.taskId,
            serverId: input.scope.serverId,
            cause: messageFromUnknown(cause),
          }).pipe(
            Effect.as<ReviewJudgement>({
              kind: "failed",
              message: "the score could not be taken",
            }),
          ),
        ),
      )
    yield* recordScore({ ...input, background: true, judgement })
  }).pipe(Effect.forkDetach, Effect.asVoid)
}

export function recordAnsweredCall(input: {
  readonly scope: ReviewScoreScope
  readonly attemptId: string
  readonly call: number
  readonly reviewTaskId: string | null
}) {
  const { reviewTaskId } = input
  if (reviewTaskId === null)
    return recordScore({
      ...input,
      background: false,
      judgement: { kind: "failed", message: "a person answered the request" },
    })
  return Effect.gen(function* () {
    const judgement = yield* (yield* RequestTaskService).reviewJudgement({
      reviewTaskId,
      timeoutMs: REVIEWED_VERDICT_WAIT_MS,
    })
    yield* recordScore({ ...input, background: false, judgement })
  }).pipe(Effect.forkDetach, Effect.asVoid)
}

export function forgetReviewScoresInRoot(rootId: string) {
  return Effect.sync(() => {
    for (const server of scored.values())
      if (server.rootId === rootId) server.score = undefined
  })
}
