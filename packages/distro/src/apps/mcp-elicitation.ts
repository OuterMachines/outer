import { type RequestTaskServiceApi } from "#outer/task/core/request-task"
import type { GatewayEventBusApi } from "@outer/gate"
import type { RuntimeEventEnvelope } from "@outer/gate"
import { InteractionAddresseeProposalSchema } from "@outer/gate/contracts/person-addressed-interaction"
import { McpCallerSchema } from "#outer/apps/mcp-caller"
import {
  elicitationContentOfValues,
  QUESTION_PAYLOAD_KEY,
  QuestionFieldSchema,
} from "@outer/gate/contracts/question"
import { Effect, Schema } from "effect"
import { nativeAnswerValues } from "#outer/task/core/request-answer"
import {
  type RuntimeInteractionRecord,
  type RuntimeInteractionRegistration,
} from "#outer/runtime/interaction-repository"
import { nowIso } from "#outer/shared/time"
import { createRuntimeEvent } from "#outer/runtime/events"

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

export const OuterMcpToolCallContextSchema = Schema.Struct({
  addressee: Schema.optional(InteractionAddresseeProposalSchema),
  personId: Schema.String,
  caller: McpCallerSchema,
  sessionId: Schema.optional(Schema.Never),
  chatJid: Schema.optional(Schema.String),
})
export type OuterMcpToolCallContext = Schema.Schema.Type<
  typeof OuterMcpToolCallContextSchema
>

export const OuterMcpElicitationRequestSchema = Schema.Struct({
  addressee: Schema.optional(InteractionAddresseeProposalSchema),
  personId: Schema.String,
  serverId: Schema.String,
  serverName: Schema.String,
  message: Schema.String,
  fields: Schema.Array(QuestionFieldSchema),
  types: Schema.Record(
    Schema.String,
    Schema.Literals(["string", "number", "integer", "boolean", "strings"]),
  ),
  caller: McpCallerSchema,
  meta: Schema.optional(Schema.Unknown),
  sessionId: Schema.optional(Schema.Never),
  chatJid: Schema.optional(Schema.String),
  requestId: Schema.optional(Schema.String),
})
export type OuterMcpElicitationRequest = Schema.Schema.Type<
  typeof OuterMcpElicitationRequestSchema
>

export const OuterMcpElicitationReplySchema = Schema.Struct({
  decision: Schema.Literals(["submit", "decline", "cancel"]),
  content: Schema.optional(UnknownRecordSchema),
  meta: Schema.optional(Schema.Unknown),
})
export type OuterMcpElicitationReply = Schema.Schema.Type<
  typeof OuterMcpElicitationReplySchema
>

const ElicitationInteractionResponseSchema = Schema.Struct({
  kind: Schema.optional(Schema.Literal("elicitation")),
  decision: Schema.Literals(["submit", "decline", "cancel"]),
  content: Schema.optional(UnknownRecordSchema),
  values: Schema.optional(UnknownRecordSchema),
  meta: Schema.optional(Schema.Unknown),
})

type RuntimeEventPublisher = Pick<GatewayEventBusApi, "publish">

type RuntimeEventPublisherInput = RuntimeEventPublisher

const decodeReply = Schema.decodeUnknownSync(
  ElicitationInteractionResponseSchema,
)
function interactionDelivery(input: OuterMcpElicitationRequest) {
  const runId = input.caller.attemptId
  const threadId = input.caller.rootTaskId
  if (input.chatJid) {
    return {
      kind: "channel",
      chatJid: input.chatJid,
      runId,
      threadId,
    }
  }
  return {
    kind: "app",
    runId,
    threadId,
  }
}

function toInteractionRecord(
  input: OuterMcpElicitationRequest,
): RuntimeInteractionRegistration {
  const caller = input.caller
  if (input.personId !== caller.personId) {
    throw new Error(
      "MCP elicitation user does not match the host Invocation owner.",
    )
  }
  const now = nowIso()
  const delivery = interactionDelivery(input)
  return {
    addressee: input.addressee,
    personId: input.personId,
    spaceId: caller.spaceId,
    id: input.requestId ?? `mcp-elicitation:${crypto.randomUUID()}`,
    rootId: caller.rootTaskId,
    taskId: caller.taskId,
    attemptId: caller.attemptId,
    kind: "elicitation",
    status: "pending",
    payload: (() => {
      const fields0 = {
        personId: input.personId,
        scope: {
          rootId: caller.rootTaskId,
          taskId: caller.taskId,
          attemptId: caller.attemptId,
          spaceId: caller.spaceId,
        },
        delivery,
        presentation: {
          message: input.message,
        },
        serverId: input.serverId,
        serverName: input.serverName,
        ...(input.fields.length === 0
          ? {}
          : {
              [QUESTION_PAYLOAD_KEY]: {
                prompt: input.message,
                fields: input.fields,
              },
            }),
        nativeInput: true,
      } as const
      const fields1 =
        input.meta !== undefined
          ? ({
              ...fields0,
              meta: input.meta,
            } as const)
          : fields0
      return fields1
    })(),
    response: null,
    createdAt: now,
    updatedAt: now,
  }
}

function interactionEvent(input: {
  readonly type: "runtime.interaction.asked" | "runtime.interaction.replied"
  readonly interaction: RuntimeInteractionRecord
  readonly personId: string
  readonly kind: "elicitation"
  readonly runId?: string
  readonly threadId?: string
  readonly chatJid?: string
}): RuntimeEventEnvelope {
  return createRuntimeEvent({
    eventId: `evt:interaction:${crypto.randomUUID()}`,
    occurredAt: nowIso(),
    type: input.type,
    personId: input.personId,
    source: "outer-mcp-elicitation",
    requestId: input.interaction.id,
    runId: input.runId,
    threadId: input.threadId,
    chatJid: input.chatJid,
    properties: { requestId: input.interaction.id, kind: input.kind },
  })
}

function mcpElicitationEvent(input: {
  readonly type:
    | "runtime.mcp_elicitation.asked"
    | "runtime.mcp_elicitation.replied"
  readonly interaction: RuntimeInteractionRecord
  readonly personId: string
  readonly serverId: string
  readonly serverName?: string
  readonly decision?: "submit" | "decline" | "cancel"
  readonly runId?: string
  readonly threadId?: string
  readonly chatJid?: string
}): RuntimeEventEnvelope {
  return createRuntimeEvent({
    eventId: `evt:mcp-elicitation:${crypto.randomUUID()}`,
    occurredAt: nowIso(),
    type: input.type,
    personId: input.personId,
    source: "outer-mcp-elicitation",
    requestId: input.interaction.id,
    runId: input.runId,
    threadId: input.threadId,
    chatJid: input.chatJid,
    properties: {
      requestId: input.interaction.id,
      serverId: input.serverId,
      serverName: input.serverName || undefined,
      decision: input.decision,
    },
  })
}

function publishAskedEvents(input: {
  readonly eventBus?: RuntimeEventPublisher
  readonly interaction: RuntimeInteractionRecord
  readonly request: OuterMcpElicitationRequest
}) {
  if (!input.eventBus) return Effect.void
  return Effect.all(
    [
      input.eventBus.publish(
        interactionEvent({
          type: "runtime.interaction.asked",
          interaction: input.interaction,
          personId: input.request.personId,
          kind: "elicitation",
          runId: input.request.caller.attemptId,
          threadId: input.request.caller.rootTaskId,
          chatJid: input.request.chatJid,
        }),
      ),
      input.eventBus.publish(
        mcpElicitationEvent({
          type: "runtime.mcp_elicitation.asked",
          interaction: input.interaction,
          personId: input.request.personId,
          serverId: input.request.serverId,
          serverName: input.request.serverName,
          runId: input.request.caller.attemptId,
          threadId: input.request.caller.rootTaskId,
          chatJid: input.request.chatJid,
        }),
      ),
    ],
    { discard: true },
  )
}

type RequestRecords = Pick<
  RequestTaskServiceApi,
  "registerInteraction" | "awaitAnswer" | "closeRequest" | "relayingAsks"
>

export type OuterMcpElicitationHostApi = {
  readonly request: (
    input: OuterMcpElicitationRequest,
  ) => Effect.Effect<OuterMcpElicitationReply, Error>
}

export function makeOuterMcpElicitationHost(
  interactions: RequestRecords,
  eventBus?: RuntimeEventPublisherInput,
): OuterMcpElicitationHostApi {
  const publisher = eventBus
  return {
    request: (input) =>
      Effect.uninterruptibleMask((restore) =>
        interactions
          .relayingAsks(
            interactions.registerInteraction(toInteractionRecord(input)),
          )
          .pipe(
            Effect.flatMap((interaction) =>
              restore(
                Effect.gen(function* () {
                  if (!interaction.reviewed)
                    yield* publishAskedEvents({
                      eventBus: publisher,
                      interaction,
                      request: input,
                    })
                  const answer = yield* interactions.awaitAnswer({
                    requestTaskId: interaction.requestTaskId,
                  })
                  const reply = decodeReply(answer.response)
                  const values =
                    answer.response === null
                      ? undefined
                      : nativeAnswerValues({
                          question: {
                            prompt: input.message,
                            fields: input.fields,
                          },
                          response: answer.response,
                        })
                  const answered =
                    values === undefined
                      ? {}
                      : {
                          content: elicitationContentOfValues({
                            types: input.types,
                            values,
                          }),
                        }
                  return {
                    decision: reply.decision,
                    ...(reply.meta === undefined ? {} : { meta: reply.meta }),
                    ...answered,
                  }
                }),
              ).pipe(
                Effect.onInterrupt(() =>
                  interactions
                    .closeRequest(interaction.requestTaskId)
                    .pipe(Effect.ignore),
                ),
              ),
            ),
          ),
      ).pipe(
        Effect.mapError(
          (cause) => new Error("MCP elicitation request failed.", { cause }),
        ),
      ),
  }
}
