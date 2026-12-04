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
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import { recordRefusedAnswer } from "#outer/journal/person-answer-refused"
import {
  deliverPersonCommands,
  PersonCommandError,
  queuePersonCommand,
  relayPersonCommand,
} from "#outer/journal/person-command"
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

function queueRequestTaskAnswer(command: TaskAnswer) {
  return Effect.gen(function* () {
    const { commandId, payload } = yield* answerPayload(command)
    yield* queuePersonCommand({
      person: command.person,
      kind: REQUEST_TASK_ANSWER_COMMAND,
      commandId,
      target: command.requestTaskId,
      payload,
    })
    return commandId
  }).pipe(Effect.mapError(relayError("The answer could not be recorded.")))
}

export function deliverRequestTaskAnswers(commandId?: string) {
  return deliverPersonCommands({
    kind: REQUEST_TASK_ANSWER_COMMAND,
    ...(commandId === undefined ? {} : { commandId }),
    refused: (command, message) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          RequestTaskAnswerCommandSchema,
        )(command.payload)
        return {
          person: payload.person,
          result: yield* Schema.encodeEffect(RequestTaskAnswerResultSchema)({
            kind: "refused",
            code: "answer_refused",
            message,
          }).pipe(
            Effect.flatMap((encoded) =>
              Schema.decodeUnknownEffect(Schema.JsonObject)(encoded),
            ),
          ),
        }
      }),
    afterDelivered: ({ command, person, result }) =>
      Schema.decodeUnknownEffect(RequestTaskAnswerCommandSchema)(
        command.payload,
      ).pipe(
        Effect.flatMap((payload) =>
          recordRefusedAnswer({
            person,
            commandId: command.commandId,
            requestId: payload.requestId,
            requestTaskId: payload.requestTaskId,
            result,
          }),
        ),
        Effect.catch((cause) =>
          Effect.logWarning(
            "A refused answer could not be recorded for its card, so the card does not say why it was not taken.",
            { commandId: command.commandId, cause },
          ),
        ),
      ),
    address: (command) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          RequestTaskAnswerCommandSchema,
        )(command.payload, { onExcessProperty: "error" })
        if (
          payload.commandId !== command.commandId ||
          payload.requestTaskId !== command.target
        )
          return yield* new RequestTaskAnswerRelayError({
            message: "The queued answer changed its committed address.",
          })
        return {
          person: payload.person,
          taskId: payload.requestTaskId,
          spaceId: payload.spaceId,
        }
      }),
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
    const relayed = yield* relayPersonCommand({
      person: command.person,
      queue: queueRequestTaskAnswer(command).pipe(
        Effect.mapError(
          (cause) => new PersonCommandError({ message: cause.message, cause }),
        ),
      ),
      deliver: deliverRequestTaskAnswers,
    }).pipe(
      Effect.mapError(relayError("The answer's delivery could not be read.")),
    )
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
      input.sourceEntry.kind !== personCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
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
