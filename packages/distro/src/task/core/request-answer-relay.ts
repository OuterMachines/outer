import { addressedSource } from "#outer/task/core/addressed-command-kinds"
import { addressPersonCommand } from "#outer/task/core/addressed-commands"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Clock, Data, Effect, Option, Schema } from "effect"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { answeredPasswordHere } from "#outer/passwords/answered-here"
import { readAddressedInteraction } from "#outer/runtime/interaction-read-authority"
import { refusalOf } from "#outer/task/core/request-answer-refusal"
import {
  REQUEST_ANSWER_COMMAND,
  RequestAnswerCommandSchema,
  RequestAnswerResultSchema,
  type RequestAnswerCommand,
  type RequestAnswerResult,
  REQUEST_ANSWER_COMMAND_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  carriedRequestAnswerCommandId,
  requestAnswerCommandId,
} from "#outer/task/core/request-answer-command"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"

export class RequestAnswerRelayError extends Data.TaggedError(
  "RequestAnswerRelayError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

const ALREADY_ANSWERED = "Already answered on another of your computers."

function relayError(message: string) {
  return (cause: unknown) => new RequestAnswerRelayError({ message, cause })
}

function answerPayload(
  command: Omit<RequestAnswerCommand, "schemaVersion" | "commandId">,
  carriedFrom?: string,
) {
  return Effect.gen(function* () {
    const commandId =
      carriedFrom === undefined
        ? yield* requestAnswerCommandId(command)
        : carriedRequestAnswerCommandId(carriedFrom)
    return {
      commandId,
      payload: yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.JsonObject),
      )(
        JSON.stringify(
          yield* Schema.encodeEffect(RequestAnswerCommandSchema)({
            ...command,
            schemaVersion: REQUEST_ANSWER_COMMAND_SCHEMA_VERSION,
            commandId,
          }),
        ),
      ),
    }
  })
}

type RelayedRequestAnswer =
  | { readonly kind: "awaiting"; readonly commandId: string }
  | {
      readonly kind: "decided"
      readonly commandId: string
      readonly result: RequestAnswerResult
      readonly answered: Schema.Schema.Type<typeof Schema.JsonObject>
    }

export function relayRequestAnswer(input: {
  readonly command: Omit<RequestAnswerCommand, "schemaVersion" | "commandId">
  readonly carriedFrom?: string
}) {
  return Effect.gen(function* () {
    const { commandId, payload } = yield* answerPayload(
      input.command,
      input.carriedFrom,
    ).pipe(Effect.mapError(relayError("The answer could not be recorded.")))
    const relayed = yield* addressPersonCommand({
      person: input.command.answerer,
      sentBy: "runtime",
      kind: REQUEST_ANSWER_COMMAND,
      commandId,
      payload,
      taskId: input.command.requestTaskId,
      spaceId: input.command.spaceId,
    }).pipe(Effect.mapError(relayError("The answer could not be recorded.")))
    if (Option.isNone(relayed.decided))
      return {
        kind: "awaiting",
        commandId: relayed.commandId,
      } satisfies RelayedRequestAnswer
    return {
      kind: "decided",
      commandId: relayed.commandId,
      result: yield* Schema.decodeUnknownEffect(RequestAnswerResultSchema)(
        relayed.decided.value,
      ).pipe(
        Effect.mapError(
          relayError("The answer's recorded decision is unreadable."),
        ),
      ),
      answered: relayed.decided.value,
    } satisfies RelayedRequestAnswer
  })
}

export function receiveRequestAnswer(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      RequestAnswerCommandSchema,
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
    const refused = (
      code: Extract<RequestAnswerResult, { kind: "refused" }>["code"],
      message: string,
    ) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
        JSON.stringify({ kind: "refused", code, message }),
      ).pipe(Effect.map((result) => ({ result })))
    if (!ownerPrincipalRefsEqual(payload.answerer, input.sourceOwner))
      return yield* refused(
        "not_answerer",
        "The answer names a person other than the one whose computer signed it.",
      )
    const queries = yield* TaskQueryService
    const request = yield* queries.getTask(payload.requestTaskId)
    const external = Option.isSome(request) ? request.value.external : undefined
    if (
      external?.kind !== "request" ||
      external.requestId !== payload.requestId ||
      external.askingTaskId !== payload.askingTaskId
    )
      return yield* refused(
        "not_found",
        "This computer holds no such request for this Task.",
      )
    const asking = yield* queries.getTask(payload.askingTaskId)
    if (Option.isNone(asking))
      return yield* refused(
        "not_found",
        "The asking Task is not held on this computer.",
      )
    const now = new Date(yield* Clock.currentTimeMillis).toISOString()
    const answeredAt =
      input.sourceEntry.authoredAt < now ? input.sourceEntry.authoredAt : now
    const interactions = yield* TaskInteractionService
    const answer = {
      viewer: payload.answerer,
      identity: asking.value.identity,
      requestId: payload.requestId,
      response: payload.response,
      answeredAt,
    }
    const checked = yield* interactions.preflightReply(answer).pipe(
      Effect.map((preflight) => ({ kind: "checked" as const, preflight })),
      Effect.catch((cause) => {
        const refusal = refusalOf(cause)
        return Option.isSome(refusal)
          ? Effect.succeed({ kind: "refused" as const, ...refusal.value })
          : Effect.fail(cause)
      }),
    )
    if (checked.kind === "refused") {
      const held = yield* readAddressedInteraction({
        viewer: payload.answerer,
        requestId: payload.requestId,
      }).pipe(Effect.orElseSucceed(() => null))
      return yield* refused(
        checked.code,
        held?.status === "resolved" ? ALREADY_ANSWERED : checked.message,
      )
    }
    if (
      !(yield* answeredPasswordHere({
        payload: checked.preflight.interaction.payload,
        response: payload.response,
        spaceId: asking.value.identity.spaceId,
        answeredOn: input.sourceComputer.computerId,
      }))
    )
      return yield* new JournalCommandRelayError({
        message:
          "The password this answer saved has not reached this computer yet; the answer waits for it.",
      })
    const reply = yield* interactions.reply({
      ...answer,
      preflightToken: checked.preflight.token,
      relayedFrom: input.sourceEntry.entryId,
    })
    if (!reply.accepted || reply.answerRef === undefined)
      return yield* new JournalCommandRelayError({
        message: reply.reason ?? "The request did not take this answer yet.",
      })
    const result = yield* Schema.encodeEffect(RequestAnswerResultSchema)({
      kind: "answered",
      requestId: payload.requestId,
      requestTaskId: payload.requestTaskId,
      taskId: asking.value.taskId,
      rootId: asking.value.rootRef.taskId,
      spaceId: asking.value.identity.spaceId,
      answeredAt: reply.interaction?.updatedAt ?? answeredAt,
      replayed: reply.replayed === true,
      answerRef: reply.answerRef,
    })
    return {
      result: yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.JsonObject),
      )(JSON.stringify(result)),
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message: "The request's computer could not decide the answer yet.",
            cause,
          }),
    ),
  )
}
