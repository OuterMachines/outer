import { personRef } from "@outer/gate/contracts/context-identity"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import type { TaskEvidenceRef } from "@outer/gate/contracts/task"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  knownComputerName,
  recordAnswerSent,
  refuseUnlessStanding,
} from "#outer/journal/person-answers"
import { requestAnswerCommandId } from "#outer/task/core/request-answer-command"
import {
  type RuntimeInteractionRecord,
  OuterInteractionRepository,
} from "#outer/runtime/interaction-repository"
import { TaskQueryService } from "#outer/task/queries/service"
import { readInteractionToAnswer } from "#outer/runtime/interaction-read-authority"
import { authorizeInteractionDisclosure } from "#outer/runtime/person-addressed-interaction-authority"
import { readTaskSpaceId } from "#outer/roots/root-space"
import {
  isPasswordRequestPayload,
  isPasswordRequestSkip,
  RequestAnswerRefused,
} from "#outer/task/core/request-answer"
import {
  holdRestingSeatHere,
  seatRouteUnlessUnknown,
  taskSeatRoute,
} from "#outer/journal/person-command"
import { TaskSeatsOnDemand } from "#outer/fleet/held-task-seats"
import { responseForRequest } from "#outer/task/core/pending-requests"
import { relayRequestAnswer } from "#outer/task/core/request-answer-relay"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskCommandService } from "#outer/task/commands/service"
import { beginDatabaseTool } from "#outer/execution-core/tool-result"

function record(
  value: unknown,
): Schema.Schema.Type<typeof GatewayRecordSchema> {
  return Option.getOrElse(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
    () => ({}),
  )
}

function stringField(
  value: Schema.Schema.Type<typeof GatewayRecordSchema>,
  field: string,
): string {
  const candidate = record(value)[field]
  return Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Trim)(candidate),
    () => "",
  )
}

function scopedValues(
  payload: RuntimeInteractionRecord["payload"],
  fields: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const source = record(payload)
  return Array.from(
    new Set(
      [
        source,
        record(source.scope),
        record(source.metadata),
        record(source.delivery),
      ]
        .flatMap((container) =>
          fields.map((field) => stringField(container, field)),
        )
        .filter(Boolean),
    ),
  )
}

export class InteractionReplyRefused extends Data.TaggedError(
  "InteractionReplyRefused",
)<{
  readonly code: "request_not_found" | "answer_not_taken"
  readonly message: string
}> {}

function scopedString(
  payload: RuntimeInteractionRecord["payload"],
  field: string,
): string {
  return scopedValues(payload, [field])[0] ?? ""
}

function requiredTaskId(interaction: RuntimeInteractionRecord) {
  const taskIds = scopedValues(interaction.payload, ["taskId"])
  return taskIds.length === 1 && taskIds[0]
    ? Effect.succeed(taskIds[0])
    : Effect.fail(
        new Error(
          `Interaction request ${interaction.id} has no one exact Task scope.`,
        ),
      )
}

function answerRoute(input: {
  readonly view: { readonly taskId: string; readonly spaceId: string }
  readonly requestTaskId: string
}) {
  const { view, requestTaskId } = input
  return Effect.gen(function* () {
    const held = yield* readTaskSpaceId({ taskId: view.taskId })
    const spaceId = held?.spaceId ?? view.spaceId
    const route =
      held === undefined
        ? yield* taskSeatRoute({ taskId: requestTaskId, spaceId })
        : Option.getOrElse(
            yield* seatRouteUnlessUnknown(
              taskSeatRoute({ taskId: requestTaskId, spaceId }),
            ),
            () => ({ kind: "local" as const }),
          )
    return { taskId: view.taskId, spaceId, route }
  })
}

export type RelayedInteraction = Omit<
  RuntimeInteractionRecord,
  "payload" | "response"
>

function relayedInteraction(
  interaction: RuntimeInteractionRecord,
  change: Pick<RuntimeInteractionRecord, "status" | "updatedAt">,
): RelayedInteraction {
  return {
    addressing: interaction.addressing,
    personId: interaction.personId,
    spaceId: interaction.spaceId,
    id: interaction.id,
    rootId: interaction.rootId,
    taskId: interaction.taskId,
    attemptId: interaction.attemptId,
    kind: interaction.kind,
    createdAt: interaction.createdAt,
    ...change,
  }
}

export type SubmitInteractionReplyResult = {
  readonly accepted: true
  readonly replied: true
  readonly replayed: boolean
  readonly interaction: RuntimeInteractionRecord | RelayedInteraction
  readonly taskId: string
  readonly rootId: string
  readonly threadId: string
  readonly spaceId: string
  readonly attemptId?: string
  readonly answerRef: TaskEvidenceRef
  readonly wakeEvidenceRef: TaskEvidenceRef
  readonly decisionEvidenceRef: TaskEvidenceRef
  readonly relayedCommandId?: string
}

export type AwaitingInteractionReply = {
  readonly accepted: true
  readonly replied: false
  readonly awaiting: true
  readonly relayedCommandId: string
  readonly interaction: RelayedInteraction
  readonly taskId: string
  readonly rootId: string
  readonly threadId: string
  readonly spaceId: string
}

export function submitInteractionReply(input: {
  readonly personId: string
  readonly requestId: string
  readonly response: Schema.Schema.Type<typeof GatewayRecordSchema>
  readonly passwordAnswer?: true
  readonly commitWithReply?: (
    result: SubmitInteractionReplyResult,
  ) => Effect.Effect<void, Error>
}) {
  return Effect.gen(function* () {
    const interactions = yield* OuterInteractionRepository
    const ownerPrincipal = personRef(input.personId)
    const read = {
      viewer: ownerPrincipal,
      requestId: input.requestId,
    }
    const answerable = yield* readInteractionToAnswer(read)
    if (!answerable) {
      return yield* new InteractionReplyRefused({
        code: "request_not_found",
        message: `Interaction request ${input.requestId} was not found.`,
      })
    }
    const requestTaskId = yield* (yield* TaskInteractionService).requestTaskId(
      input.requestId,
    )
    const { spaceId, route, ...routed } = yield* answerRoute({
      view: answerable.view,
      requestTaskId,
    })
    const current = answerable.interaction
    const answered = responseForRequest({
      payload: current.payload,
      response: input.response,
    })
    if (
      isPasswordRequestPayload(current.payload) !==
        (input.passwordAnswer === true) &&
      !(
        isPasswordRequestPayload(current.payload) &&
        isPasswordRequestSkip(answered)
      )
    )
      return yield* new RequestAnswerRefused({
        message:
          input.passwordAnswer === true
            ? "Only a password request takes a password answer."
            : "A password request is answered with the password answer, so the password goes straight into custody and never into a reply.",
      })
    if (route.kind !== "remote")
      yield* authorizeInteractionDisclosure({
        taskId: current.taskId,
        spaceId: answerable.askingSpaceId,
      })
    const taskId = yield* requiredTaskId(current)
    if (taskId !== routed.taskId)
      return yield* Effect.fail(
        new Error(
          `Interaction request ${input.requestId} names another Task than its request view.`,
        ),
      )
    const response = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.JsonObject),
    )(JSON.stringify(answered))
    const sharedAnswer = !isPasswordRequestPayload(current.payload)
    const database = yield* SqliteGatewayDatabase
    const commandId = yield* requestAnswerCommandId({
      requestTaskId,
      answerer: ownerPrincipal,
      response,
    })
    if (sharedAnswer)
      yield* refuseUnlessStanding({
        database,
        person: ownerPrincipal,
        requestId: input.requestId,
        commandId,
      })
    if (route.kind === "remote") {
      const sentAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      const relayed = yield* relayRequestAnswer({
        personId: input.personId,
        holderComputerId: route.computer.computerId,
        command: {
          requestId: input.requestId,
          requestTaskId,
          askingTaskId: taskId,
          spaceId,
          answerer: ownerPrincipal,
          response,
        },
      })
      const scope = {
        taskId,
        rootId: current.rootId,
        threadId: current.rootId,
        spaceId: current.spaceId,
      }
      if (relayed.kind === "awaiting" && sharedAnswer)
        yield* Effect.gen(function* () {
          const holderName = yield* knownComputerName(route.computer.computerId)
          yield* recordAnswerSent({
            database,
            person: ownerPrincipal,
            answer: {
              commandId: relayed.commandId,
              requestId: input.requestId,
              requestTaskId,
              askingTaskId: taskId,
              holderComputerId: route.computer.computerId,
              ...(Option.isSome(holderName)
                ? { holderName: holderName.value }
                : {}),
              response,
              sentAt,
            },
          })
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "The answer waits for the computer holding its request, but the person's other computers were not told it was given.",
              { requestId: input.requestId, cause },
            ),
          ),
        )
      if (relayed.kind === "awaiting")
        return {
          accepted: true as const,
          replied: false as const,
          awaiting: true as const,
          relayedCommandId: relayed.commandId,
          interaction: relayedInteraction(current, {
            status: current.status,
            updatedAt: current.updatedAt,
          }),
          ...scope,
        } satisfies AwaitingInteractionReply
      const result = relayed.result
      if (result.kind === "refused")
        return yield* new RequestAnswerRefused({
          message: `The request's computer refused the answer (${result.code}): ${result.message}`,
        })
      const attemptId = scopedString(current.payload, "attemptId")
      return {
        accepted: true as const,
        replied: true as const,
        replayed: result.replayed,
        interaction: relayedInteraction(current, {
          status: "resolved",
          updatedAt: result.answeredAt,
        }),
        ...scope,
        ...(attemptId ? { attemptId } : {}),
        answerRef: result.answerRef,
        wakeEvidenceRef: result.answerRef,
        decisionEvidenceRef: result.answerRef,
        relayedCommandId: relayed.commandId,
      } satisfies SubmitInteractionReplyResult
    }

    const taskQueries = yield* TaskQueryService
    const maybeTask = yield* taskQueries.getTask(taskId)
    if (Option.isNone(maybeTask)) {
      return yield* new InteractionReplyRefused({
        code: "request_not_found",
        message: `Interaction request ${input.requestId} is outside the caller identity.`,
      })
    }
    const rootIds = scopedValues(current.payload, [
      "rootId",
      "threadId",
      "threadID",
    ])
    const spaceIds = scopedValues(current.payload, ["spaceId"])
    const attemptIds = scopedValues(current.payload, ["attemptId"])
    if (
      rootIds.some((rootId) => rootId !== maybeTask.value.rootRef.taskId) ||
      spaceIds.some(
        (spaceId) => spaceId !== maybeTask.value.identity.spaceId,
      ) ||
      attemptIds.length > 1
    ) {
      return yield* Effect.fail(
        new Error(
          `Interaction request ${input.requestId} has ambiguous or conflicting root Task, Task, Space, or Invocation scope.`,
        ),
      )
    }

    const replayed = current.status === "resolved"
    const delivery = yield* TaskInteractionService
    const answer = {
      viewer: ownerPrincipal,
      identity: maybeTask.value.identity,
      requestId: input.requestId,
      response: answered,
    }
    const seatsOnDemand = yield* Effect.serviceOption(TaskSeatsOnDemand)
    if (Option.isSome(seatsOnDemand))
      yield* Effect.forEach(
        new Set([maybeTask.value.taskId, requestTaskId]),
        (seatTaskId) =>
          holdRestingSeatHere(
            { taskId: seatTaskId, spaceId },
            seatsOnDemand.value.resume,
          ),
        { discard: true },
      )
    if (input.commitWithReply !== undefined) yield* beginDatabaseTool
    const reply = yield* (yield* TaskCommandService).withTaskTransactions(
      [maybeTask.value.taskId, yield* delivery.requestTaskId(input.requestId)],
      Effect.gen(function* () {
        const preflight = yield* delivery.preflightReply(answer)
        const reply = yield* delivery.reply({
          ...answer,
          preflightToken: preflight.token,
        })
        if (!reply.accepted || reply.answerRef === undefined)
          return yield* new InteractionReplyRefused({
            code: "answer_not_taken",
            message:
              reply.reason ??
              `Interaction request ${input.requestId} did not take this answer.`,
          })
        const updated = yield* interactions.getInteraction({
          personId: current.personId,
          requestId: input.requestId,
        })
        if (!updated)
          return yield* Effect.fail(
            new Error(
              `Interaction request ${input.requestId} disappeared after reply.`,
            ),
          )
        const attemptId = scopedString(updated.payload, "attemptId")
        const result = {
          accepted: true as const,
          replied: true as const,
          replayed,
          interaction: updated,
          taskId: maybeTask.value.taskId,
          rootId: maybeTask.value.rootRef.taskId,
          threadId: maybeTask.value.rootRef.taskId,
          spaceId: maybeTask.value.identity.spaceId,
          ...(attemptId ? { attemptId } : {}),
          answerRef: reply.answerRef,
          wakeEvidenceRef: reply.answerRef,
          decisionEvidenceRef: reply.answerRef,
        } satisfies SubmitInteractionReplyResult
        if (input.commitWithReply !== undefined)
          yield* input.commitWithReply(result)
        return result
      }),
    )
    return reply
  })
}
