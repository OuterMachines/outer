import { addressedSource } from "#outer/task/core/addressed-command-kinds"
import { addressPersonCommand } from "#outer/task/core/addressed-commands"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  REQUEST_TASK_ANSWER_COMMAND,
  REQUEST_TASK_ANSWER_COMMAND_SCHEMA_VERSION,
  RequestTaskAnswerCommandSchema,
  RequestTaskAnswerResultSchema,
  type RequestTaskAnswerCommand,
  type RequestTaskAnswerResult,
} from "@outer/gate/contracts/journal-command-kinds"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Option, Result, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { RequestTaskService } from "#outer/task/core/request-task"
import { RuntimeInteractionOwnershipError } from "#outer/runtime/interaction-repository"
import { TaskQueryService } from "#outer/task/queries/service"

export class RequestTaskAnswerRelayError extends Data.TaggedError(
  "RequestTaskAnswerRelayError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

function relayError(message: string) {
  return (cause: unknown) => new RequestTaskAnswerRelayError({ message, cause })
}

type TaskAnswer = Omit<RequestTaskAnswerCommand, "schemaVersion" | "commandId">

function answerPayload(command: TaskAnswer) {
  return Effect.gen(function* () {
    const digest = yield* durableIdentityDigest(
      "outer.request-task-answer-command.v1",
      [
        canonicalJson({
          requestTaskId: command.requestTaskId,
          answeringTaskId: command.answeringTaskId,
          answeringAttemptId: command.answeringAttemptId,
          response: command.response,
        }),
      ],
    )
    const commandId = `request-task-answer:sha256:${digest}`
    return {
      commandId,
      payload: yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.JsonObject),
      )(
        JSON.stringify(
          yield* Schema.encodeEffect(RequestTaskAnswerCommandSchema)({
            ...command,
            schemaVersion: REQUEST_TASK_ANSWER_COMMAND_SCHEMA_VERSION,
            commandId,
          }),
        ),
      ),
    }
  })
}

export type RelayedRequestTaskAnswer =
  | { readonly kind: "awaiting"; readonly commandId: string }
  | {
      readonly kind: "decided"
      readonly commandId: string
      readonly result: RequestTaskAnswerResult
    }

export function relayRequestTaskAnswer(command: TaskAnswer) {
  return Effect.gen(function* () {
    const { commandId, payload } = yield* answerPayload(command).pipe(
      Effect.mapError(relayError("The answer could not be recorded.")),
    )
    const relayed = yield* addressPersonCommand({
      person: command.person,
      sentBy: "runtime",
      kind: REQUEST_TASK_ANSWER_COMMAND,
      commandId,
      payload,
      taskId: command.requestTaskId,
      spaceId: command.spaceId,
    }).pipe(Effect.mapError(relayError("The answer could not be recorded.")))
    if (Option.isNone(relayed.decided))
      return {
        kind: "awaiting",
        commandId: relayed.commandId,
      } satisfies RelayedRequestTaskAnswer
    return {
      kind: "decided",
      commandId: relayed.commandId,
      result: yield* Schema.decodeUnknownEffect(RequestTaskAnswerResultSchema)(
        relayed.decided.value,
      ).pipe(
        Effect.mapError(
          relayError("The answer's recorded decision is unreadable."),
        ),
      ),
    } satisfies RelayedRequestTaskAnswer
  })
}

export function receiveRequestTaskAnswer(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      RequestTaskAnswerCommandSchema,
    )(input.command.payload, { onExcessProperty: "error" })
    if (
      !addressedSource(input) ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.requestTaskId ||
      input.target.subject !== payload.requestTaskId ||
      input.target.spaceId !== payload.spaceId
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message: "The answer changed its signed source entry or its request.",
      })
    const decided = (result: RequestTaskAnswerResult) =>
      Schema.encodeEffect(RequestTaskAnswerResultSchema)(result).pipe(
        Effect.flatMap((encoded) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
            JSON.stringify(encoded),
          ),
        ),
        Effect.map((result) => ({ result })),
      )
    if (!ownerPrincipalRefsEqual(payload.person, input.sourceOwner))
      return yield* decided({
        kind: "refused",
        code: "not_answerer",
        message:
          "The answer names a person other than the one whose computer signed it.",
      })
    const queries = yield* TaskQueryService
    const request = yield* queries.getTask(payload.requestTaskId)
    const external = Option.isSome(request) ? request.value.external : undefined
    if (
      external?.kind !== "request" ||
      external.requestId !== payload.requestId ||
      external.askingTaskId !== payload.askingTaskId
    )
      return yield* decided({
        kind: "refused",
        code: "not_found",
        message: "This computer holds no such question for this Task.",
      })
    const answering = yield* queries.getTask(payload.answeringTaskId)
    if (
      Option.isNone(answering) ||
      !answering.value.attempts.some(
        (attempt) =>
          attempt.execution.attemptRef.attemptId === payload.answeringAttemptId,
      )
    )
      return yield* new JournalCommandRelayError({
        message:
          "The answering Task's Attempt has not reached this computer yet; the answer waits for it.",
      })
    const settled = yield* (yield* RequestTaskService)
      .settleByTask({
        requestTaskId: payload.requestTaskId,
        answererTaskId: payload.answeringTaskId,
        answererAttemptId: payload.answeringAttemptId,
        response: payload.response,
      })
      .pipe(Effect.result)
    if (Result.isFailure(settled)) {
      const cause = settled.failure
      if (cause instanceof RuntimeInteractionOwnershipError)
        return yield* decided({
          kind: "refused",
          code: "answer_refused",
          message: cause.message,
        })
      return yield* new JournalCommandRelayError({
        message: "The question's computer could not decide the answer yet.",
        cause,
      })
    }
    const answered = yield* queries.getTask(payload.requestTaskId)
    return yield* decided({
      kind: "answered",
      requestTaskId: payload.requestTaskId,
      askingTaskId: payload.askingTaskId,
      answeredAt:
        (Option.isSome(answered)
          ? answered.value.settlement?.recordedAt
          : undefined) ?? input.sourceEntry.authoredAt,
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message: "The question's computer could not decide the answer yet.",
            cause,
          }),
    ),
  )
}
