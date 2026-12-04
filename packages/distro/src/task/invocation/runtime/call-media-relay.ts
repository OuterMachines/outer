import {
  CALL_MEDIA_ANSWER_WAIT_SECONDS,
  CALL_MEDIA_LIVE_WAIT_SECONDS,
  COMPUTER_CALL_MEDIA_PEER_PATH,
  COMPUTER_CALL_MEDIA_SCHEMA_VERSION,
  type ComputerCallMediaPeerReply,
  type ComputerCallMediaPeerRequest,
  ComputerCallMediaPeerRequestSchema,
} from "@outer/gate/contracts/call-media"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { peerGapSentence } from "#outer/fleet/peer-protocol"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { TaskView } from "@outer/gate/contracts/task"
import { Effect, Option, Result, Schema } from "effect"
import {
  askComputer,
  pairedComputerOf,
} from "#outer/fleet/computer-peer-request"
import { taskDecisionRoute } from "#outer/journal/person-command"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { isLiveCallHarness } from "#outer/task/ingress/live-call-harness"
import {
  exchangeLiveCallMedia,
  isLiveCall,
} from "#outer/task/invocation/runtime/live-call"
import { isActiveAttemptStatus } from "#outer/task/invocation/scheduler-internal/attempt-input"
import { TaskQueryService } from "#outer/task/queries/service"

const RELAYED_MEDIA_WAIT_SECONDS =
  CALL_MEDIA_LIVE_WAIT_SECONDS + CALL_MEDIA_ANSWER_WAIT_SECONDS + 10

type CallMediaRefusal = Extract<ComputerCallMediaPeerReply, { kind: "refused" }>

const refusal = (
  code: CallMediaRefusal["code"],
  message: string,
): CallMediaRefusal => ({ kind: "refused", code, message })

function recordsCalls(spaceId: string) {
  return Effect.gen(function* () {
    const rules = yield* Effect.serviceOption(SpaceRulesStore)
    if (Option.isNone(rules)) return false
    return yield* rules.value.current(spaceId).pipe(
      Effect.map((view) => view.rules.calls?.record === true),
      Effect.orElseSucceed(() => false),
    )
  })
}

export function callAttemptOf(input: {
  readonly personId: string
  readonly task: TaskView
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const { task } = input
    const attempt = task.attempts.find(
      (candidate) =>
        candidate.attemptId === input.attemptId ||
        candidate.execution.attemptRef.attemptId === input.attemptId,
    )
    const processorId = task.executionSelection.selection?.processorId
    const call =
      processorId !== undefined &&
      (yield* isLiveCallHarness({
        personId: input.personId,
        spaceId: task.spaceRef.spaceId,
        processorId,
      }))
    if (!call)
      return Result.fail(
        refusal(
          "not_found",
          `Attempt ${input.attemptId} of Task ${task.taskId} is not a call.`,
        ),
      )
    if (attempt === undefined || !isActiveAttemptStatus(attempt.status))
      return Result.fail(
        refusal(
          "not_found",
          `Task ${task.taskId} has no running Attempt ${input.attemptId}.`,
        ),
      )
    return Result.succeed(attempt)
  })
}

export function exchangeCallMediaHere(input: {
  readonly task: TaskView
  readonly attempt: TaskView["attempts"][number]
  readonly sdp: string
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const { task, attempt } = input
    const exchanged = yield* exchangeLiveCallMedia({
      attemptId: attempt.execution.attemptRef.attemptId,
      offer: input.sdp,
      attemptEnded: queries.getTask(task.taskId).pipe(
        Effect.map(
          Option.exists(
            (current) =>
              !current.attempts.some(
                (candidate) =>
                  candidate.attemptId === attempt.attemptId &&
                  isActiveAttemptStatus(candidate.status),
              ),
          ),
        ),
        Effect.orElseSucceed(() => false),
      ),
    }).pipe(Effect.result)
    if (Result.isFailure(exchanged))
      return refusal(exchanged.failure.code, exchanged.failure.message)
    return {
      kind: "answered",
      sdp: exchanged.success,
      record: yield* recordsCalls(task.spaceRef.spaceId),
    } satisfies ComputerCallMediaPeerReply
  })
}

export function callRunsOn(input: {
  readonly task: TaskView
  readonly attempt: TaskView["attempts"][number]
}) {
  if (isLiveCall(input.attempt.execution.attemptRef.attemptId))
    return Effect.succeed(Option.none<string>())
  return taskDecisionRoute({
    taskId: input.task.taskId,
    spaceId: input.task.spaceRef.spaceId,
  }).pipe(
    Effect.map((route) =>
      route.kind === "remote"
        ? Option.some(route.computer.computerId)
        : Option.none<string>(),
    ),
    Effect.orElseSucceed(() => Option.none<string>()),
  )
}

export function exchangeCallMediaOn(input: {
  readonly personId: string
  readonly computerId: string
  readonly taskId: string
  readonly attemptId: string
  readonly sdp: string
}) {
  return Effect.gen(function* () {
    const person = personRef(input.personId)
    const pair = yield* pairedComputerOf({
      personId: input.personId,
      computerId: input.computerId,
    })
    const computerName = Option.match(pair, {
      onNone: () => "The computer running the call",
      onSome: (found) => found.peer.displayName,
    })
    const gap = peerGapSentence(yield* SqliteGatewayDatabase, {
      computerId: input.computerId,
      name: computerName,
    })
    if (gap !== undefined) return refusal("unanswered", gap)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(ComputerCallMediaPeerRequestSchema)({
        schemaVersion: COMPUTER_CALL_MEDIA_SCHEMA_VERSION,
        person,
        taskId: input.taskId,
        attemptId: input.attemptId,
        sdp: input.sdp,
      }),
    )
    return yield* askComputer({
      person,
      computerId: input.computerId,
      computerName,
      path: COMPUTER_CALL_MEDIA_PEER_PATH,
      body,
      request: "computer-call-media.request",
      reply: "computer-call-media.reply",
      timeout: `${RELAYED_MEDIA_WAIT_SECONDS} seconds`,
    }).pipe(
      Effect.catch((cause) =>
        Effect.succeed(refusal("unanswered", cause.message)),
      ),
    )
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(
        refusal(
          "unanswered",
          "The call's offer could not be passed to the computer running it.",
        ),
      ),
    ),
  )
}

export function answerCallMediaFromPeer(input: {
  readonly personId: string
  readonly request: ComputerCallMediaPeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.personId)
      return refusal(
        "not_found",
        "A computer passes on only its own person's calls.",
      )
    const found = yield* (yield* TaskQueryService)
      .getTask(input.request.taskId)
      .pipe(Effect.orElseSucceed(() => Option.none<TaskView>()))
    if (Option.isNone(found))
      return refusal(
        "not_found",
        `Task ${input.request.taskId} is not held on this computer.`,
      )
    const task = found.value
    if (
      task.identity.personId !== undefined &&
      task.identity.personId !== input.personId
    )
      return refusal(
        "not_found",
        `Task ${input.request.taskId} is not a call of this person.`,
      )
    const attempt = yield* callAttemptOf({
      personId: input.personId,
      task,
      attemptId: input.request.attemptId,
    })
    if (Result.isFailure(attempt)) return attempt.failure
    return yield* exchangeCallMediaHere({
      task,
      attempt: attempt.success,
      sdp: input.request.sdp,
    })
  })
}
