import { NativeInputAnswerSchema } from "@outer/gate/contracts/native-input"
import { QUESTION_PAYLOAD_KEY } from "@outer/gate/contracts/question"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { nativeAnswerValues } from "#outer/task/core/request-answer"
import { Clock, Data, Effect, Option, Schema } from "effect"
import type { RunnerNativeInputRequest } from "@outer/services/sandbox"
import { personRef } from "@outer/gate/contracts/context-identity"
import { journalDigest } from "#outer/journal/entry"
import { RequestTaskService } from "#outer/task/core/request-task"
import { reviewedRequestOf } from "#outer/task/core/request-review"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"

class NativeInputRefused extends Data.TaggedError("NativeInputRefused")<{
  readonly message: string
}> {}

export function requestNativeInput(input: {
  readonly personId: string
  readonly taskId: string
  readonly attemptId: string
  readonly deadlineAt: string | null
  readonly request: RunnerNativeInputRequest
}) {
  return Effect.gen(function* () {
    const found = yield* (yield* TaskQueryService).getTask(input.taskId)
    if (
      Option.isNone(found) ||
      found.value.identity.personId !== input.personId ||
      Option.isSome(yield* reviewedRequestOf(found.value))
    )
      return yield* new NativeInputRefused({
        message: "Native questions require the author's active Task.",
      })
    const attempt = latestOwnAttempt(found.value)
    if (
      attempt?.execution.attemptRef.attemptId !== input.attemptId ||
      found.value.settlement?.lifecycle === "terminal" ||
      attempt.settlement?.lifecycle === "terminal"
    )
      return yield* new NativeInputRefused({
        message: "Native questions require the current active Attempt.",
      })
    const person = personRef(input.personId)
    const millis = yield* Clock.currentTimeMillis
    const timeoutMs =
      input.deadlineAt === null
        ? undefined
        : Date.parse(input.deadlineAt) - millis
    if (
      timeoutMs !== undefined &&
      (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    )
      return yield* new NativeInputRefused({
        message: "The asking Attempt has expired.",
      })
    const createdAt = new Date(millis).toISOString()
    const id = `native-input:${yield* journalDigest("native-input", { taskId: input.taskId, attemptId: input.attemptId, requestId: input.request.requestId })}`
    const asked =
      input.request.fields.length === 0
        ? {}
        : {
            [QUESTION_PAYLOAD_KEY]: {
              prompt: input.request.message,
              fields: input.request.fields,
            },
          }
    const request = yield* (yield* TaskInteractionService).request({
      requester: "native-harness",
      interaction: {
        id,
        personId: input.personId,
        kind: "elicitation",
        status: "pending",
        response: null,
        createdAt,
        updatedAt: createdAt,
        payload: {
          addressee: { kind: "person", principals: [person] },
          scope: { taskId: input.taskId, attemptId: input.attemptId },
          delivery: {
            kind: "app",
            taskId: input.taskId,
            attemptId: input.attemptId,
          },
          presentation: { message: input.request.message },
          ...asked,
          nativeInput: true,
          ...(timeoutMs === undefined
            ? {}
            : { expiresAt: new Date(millis + timeoutMs).toISOString() }),
        },
      },
    })
    const answer = yield* (yield* RequestTaskService).awaitAnswer({
      requestTaskId: request.requestTaskId,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    })
    const decided = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ decision: NativeInputAnswerSchema.fields.decision }),
    )(answer.response)
    const values =
      answer.response === null
        ? undefined
        : nativeAnswerValues({
            question: {
              prompt: input.request.message,
              fields: input.request.fields,
            },
            response: answer.response,
          })
    return yield* Schema.decodeUnknownEffect(NativeInputAnswerSchema)({
      decision: decided.decision,
      ...(values === undefined ? {} : { values }),
    })
  })
}
