import type { GatewayRecord } from "@outer/gate/contracts/common"
import { responseForRequest } from "#outer/task/core/pending-requests"
import { GatewayRequestAuth } from "@outer/gate"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import type { MessageDestination } from "@outer/gate/contracts/message-send"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Data, Effect, Option, Schema } from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { OuterChannelRepository } from "#outer/runtime/channel-repository"
import { toInteractionRecord } from "#outer/runtime/interaction-repository"
import { channelOwnsJid } from "#outer/task/emission/channel-runtime-delivery"
import { submitInteractionReply } from "#outer/task/ingress/interaction-reply"
import { cardChat } from "#outer/task/composition/channel-cards"
import { linkedOnChannel } from "#outer/task/triggers/delivery-sender"

export class ChannelReplyRefused extends Data.TaggedError(
  "ChannelReplyRefused",
)<{
  readonly code: "presser_unknown" | "presser_not_linked" | "not_sent_here"
  readonly message: string
}> {}

const ChannelReplySchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
  presser: Schema.optional(Schema.NonEmptyString),
  kind: Schema.optional(Schema.String),
  optionId: Schema.optional(Schema.NonEmptyString),
  decision: Schema.optional(Schema.Literals(["submit", "decline", "cancel"])),
  content: Schema.optional(GatewayRecordSchema),
})

export function callerAppConnection() {
  return Effect.map(Effect.serviceOption(GatewayRequestAuth), (request) =>
    Option.flatMap(request, ({ auth }) =>
      auth?.authPrincipal === "app_token" && auth.appConnectionId !== undefined
        ? Option.some(auth.appConnectionId)
        : Option.none(),
    ),
  )
}

export function channelSentRequest(input: {
  readonly personId: string
  readonly connectionId: string
  readonly requestId: string
}) {
  return Effect.gen(function* () {
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select()
      .from(outerRequestTaskProjection)
      .where(eq(outerRequestTaskProjection.interactionId, input.requestId))
      .get()
    if (row === undefined) return Option.none()
    const sent = (yield* (yield* ConversationReader).taskConversation({
      taskId: row.taskId,
    })).findLast(
      (item) =>
        item.kind === "message" &&
        item.value.request === row.requestTaskId &&
        item.value.destination.kind === "channel",
    )
    const destination: MessageDestination | undefined =
      sent?.kind === "message"
        ? sent.value.destination
        : Option.getOrUndefined(
            Option.map(
              yield* cardChat({
                database: yield* SqliteGatewayDatabase,
                askingTaskId: row.taskId,
              }),
              (chat): MessageDestination => ({
                kind: "channel",
                channel: chat.channel,
                thread: chat.thread,
              }),
            ),
          )
    if (destination?.kind !== "channel") return Option.none()
    const served = (yield* (yield* OuterChannelRepository).listChannels({
      personId: input.personId,
    })).some(
      (channel) =>
        channel.connectionId === input.connectionId &&
        channel.id === destination.channel &&
        channelOwnsJid(channel, destination.thread),
    )
    return served
      ? Option.some({
          channel: destination.channel,
          interaction: toInteractionRecord(row),
        })
      : Option.none()
  })
}

export function replyFromChannel(input: {
  readonly personId: string
  readonly connectionId: string
  readonly payload: unknown
}) {
  return Effect.gen(function* () {
    const reply = yield* Schema.decodeUnknownEffect(ChannelReplySchema)(
      input.payload,
    )
    const sent = yield* channelSentRequest({
      personId: input.personId,
      connectionId: input.connectionId,
      requestId: reply.requestId,
    })
    if (Option.isNone(sent))
      return yield* new ChannelReplyRefused({
        code: "not_sent_here",
        message: `Request ${reply.requestId} was not sent to a chat this connection serves, so no press there answers it.`,
      })
    if (reply.presser === undefined)
      return yield* new ChannelReplyRefused({
        code: "presser_unknown",
        message: `A press answering request ${reply.requestId} in a chat names the account that pressed it.`,
      })
    const presser = reply.presser
    const linked = yield* Effect.filter(
      sent.value.interaction.addressing.addressees,
      (addressee) =>
        linkedOnChannel({
          person: addressee.principal.contextIdentityId,
          channel: sent.value.channel,
          sender: presser,
        }),
    )
    const [addressee] = linked
    const account =
      addressee === undefined || linked.length > 1
        ? Option.none<string>()
        : Option.some(addressee.principal.contextIdentityId)
    if (Option.isNone(account))
      return yield* new ChannelReplyRefused({
        code: "presser_not_linked",
        message: `The account that pressed is not one the person request ${reply.requestId} asks linked, so the press does not answer it.`,
      })
    const response = channelQuestionResponse(
      sent.value.interaction.payload,
      reply,
    )
    return {
      answerer: account.value,
      replied: yield* submitInteractionReply({
        personId: account.value,
        requestId: reply.requestId,
        response,
      }),
    }
  })
}

function channelQuestionResponse(
  payload: GatewayRecord,
  reply: typeof ChannelReplySchema.Type,
): GatewayRecord {
  return responseForRequest({
    payload,
    response:
      reply.kind === "elicitation"
        ? {
            decision: reply.decision ?? "cancel",
            ...(reply.content === undefined ? {} : { content: reply.content }),
          }
        : reply.optionId === undefined
          ? {}
          : { optionId: reply.optionId },
  })
}
