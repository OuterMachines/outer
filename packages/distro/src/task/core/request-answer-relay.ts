import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Data, Effect, Option, Schema } from "effect"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import { recordRefusedAnswer } from "#outer/journal/person-answer-refused"
import {
  askPeerProtocol,
  PeerProtocolRefused,
} from "#outer/fleet/peer-protocol"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  deliverPersonCommands,
  PersonCommandError,
  queuePersonCommand,
  relayPersonCommand,
  taskSeatRoute,
} from "#outer/journal/person-command"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { reachableHolder } from "#outer/fleet/reachable-holder"
import { answeredPasswordHere } from "#outer/passwords/answered-here"
import { readAddressedInteraction } from "#outer/runtime/interaction-read-authority"
import {
  answeredOnSentence,
  computerNamed,
  readPersonAnswers,
  standingAnswer,
} from "#outer/journal/person-answers"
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
  requestAnswerCommandIdOf,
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

function queueRequestAnswer(input: {
  readonly personId: string
  readonly command: Omit<RequestAnswerCommand, "schemaVersion" | "commandId">
  readonly carriedFrom?: string
}) {
  return Effect.gen(function* () {
    const { commandId, payload } = yield* answerPayload(
      input.command,
      input.carriedFrom,
    )
    yield* queuePersonCommand({
      person: input.command.answerer,
      kind: REQUEST_ANSWER_COMMAND,
      commandId,
      target: input.command.requestTaskId,
      payload,
    })
    return commandId
  }).pipe(Effect.mapError(relayError("The answer could not be recorded.")))
}

export function deliverRequestAnswers(commandId?: string) {
  return deliverPersonCommands({
    kind: REQUEST_ANSWER_COMMAND,
    ...(commandId === undefined ? {} : { commandId }),
    refused: (command, message) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          RequestAnswerCommandSchema,
        )(command.payload)
        return {
          person: payload.answerer,
          result: yield* Schema.encodeEffect(RequestAnswerResultSchema)({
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
      Schema.decodeUnknownEffect(RequestAnswerCommandSchema)(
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
          RequestAnswerCommandSchema,
        )(command.payload, { onExcessProperty: "error" })
        if (
          payload.commandId !== command.commandId ||
          payload.requestTaskId !== command.target
        )
          return yield* new RequestAnswerRelayError({
            message: "The queued answer changed its committed address.",
          })
        const winner = standingAnswer(
          yield* readPersonAnswers({
            database: yield* SqliteGatewayDatabase,
            person: payload.answerer,
            requestId: payload.requestId,
          }),
        )
        if (
          Option.isSome(winner) &&
          winner.value.commandId !== requestAnswerCommandIdOf(payload.commandId)
        )
          return yield* new JournalCommandRelayError({
            code: "refused",
            message: answeredOnSentence(
              yield* computerNamed(winner.value.answeredOn),
            ),
          })
        const route = yield* taskSeatRoute({
          taskId: payload.requestTaskId,
          spaceId: payload.spaceId,
        })
        if (route.kind === "local")
          return {
            person: payload.answerer,
            taskId: payload.requestTaskId,
            spaceId: payload.spaceId,
          }
        return {
          person: payload.answerer,
          spaceId: payload.spaceId,
          holder: {
            computerId: yield* reachableHolder({
              holderComputerId: route.computer.computerId,
              spaceId: payload.spaceId,
            }),
          },
        }
      }),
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
  readonly personId: string
  readonly command: Omit<RequestAnswerCommand, "schemaVersion" | "commandId">
  readonly holderComputerId: string
  readonly carriedFrom?: string
}) {
  return Effect.gen(function* () {
    yield* askPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      peerComputerId: input.holderComputerId,
      localComputerId: (yield* (yield* LocalComputerIdentity).current())
        .computerId,
    }).pipe(
      Effect.mapError(
        (refused) =>
          new PeerProtocolRefused({
            message: `${refused.message} The answer was not sent; send it again once that computer is updated.`,
            refusal: refused.refusal,
          }),
      ),
    )
    const relayed = yield* relayPersonCommand({
      person: input.command.answerer,
      queue: queueRequestAnswer(input).pipe(
        Effect.mapError(
          (cause) => new PersonCommandError({ message: cause.message, cause }),
        ),
      ),
      deliver: deliverRequestAnswers,
    }).pipe(
      Effect.mapError(relayError("The answer's delivery could not be read.")),
    )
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
    const carried = yield* carryAnswerToHolder({
      payload,
      from: input.sourceComputer.computerId,
    })
    if (Option.isSome(carried)) return carried.value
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

type CarriedAnswer = {
  readonly result: Schema.Schema.Type<typeof Schema.JsonObject>
}

function carryAnswerToHolder(input: {
  readonly payload: RequestAnswerCommand
  readonly from: string
}) {
  return Effect.gen(function* () {
    const { payload } = input
    const route = yield* taskSeatRoute({
      taskId: payload.requestTaskId,
      spaceId: payload.spaceId,
    })
    if (route.kind !== "remote" || route.computer.computerId === input.from)
      return Option.none<CarriedAnswer>()
    const here = yield* (yield* LocalComputerIdentity).current()
    const signs = yield* (yield* FleetFactRepository)
      .resolveCurrentCertifiedComputerAuthor({
        context: payload.answerer,
        computer: here,
      })
      .pipe(Effect.option)
    if (Option.isNone(signs)) return Option.none<CarriedAnswer>()
    const relayed = yield* relayRequestAnswer({
      personId: payload.answerer.contextIdentityId,
      command: {
        requestId: payload.requestId,
        requestTaskId: payload.requestTaskId,
        askingTaskId: payload.askingTaskId,
        spaceId: payload.spaceId,
        answerer: payload.answerer,
        response: payload.response,
      },
      holderComputerId: route.computer.computerId,
      carriedFrom: payload.commandId,
    })
    if (relayed.kind === "awaiting")
      return yield* new JournalCommandRelayError({
        message:
          "The answer was carried on to the computer that holds its request and awaits that computer's decision there.",
      })
    return Option.some({ result: relayed.answered })
  })
}
