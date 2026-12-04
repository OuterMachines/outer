import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Data, Effect, Option, Schema } from "effect"
import {
  ConversationReader,
  type ConversationReaderApi,
} from "#outer/conversation/conversation-reader"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import {
  IngressArrivalRepository,
  type IngressArrivalRepositoryApi,
} from "#outer/ingress/arrival-repository"
import { sourceArrivalOwnerPersonId } from "#outer/ingress/source-intake"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import {
  OuterChannelRepository,
  type OuterChannelRepositoryApi,
} from "#outer/runtime/channel-repository"
import { toInteractionRecord } from "#outer/runtime/interaction-repository"
import { channelRequestFrame } from "#outer/task/composition/message-send"
import {
  originDelivery,
  storedTask,
} from "#outer/task/composition/task-delivery"
import { CHANNEL_CARD_COMMAND } from "#outer/task/core/channel-card-command"
import { shownByOf } from "#outer/task/core/held-asks"
import { publishChannelInteractionRequest } from "#outer/task/emission/channel-runtime-delivery"
import type { GatewayEventBusApi } from "@outer/gate/contracts/event-bus"

const CARD_SOURCE = "card:chat"

const ChannelCardPayloadSchema = Schema.Struct({
  requestTaskId: Schema.NonEmptyString,
})

class ChannelCardWaitsForChannel extends Data.TaggedError(
  "ChannelCardWaitsForChannel",
)<{ readonly message: string }> {}

type CardChannels = {
  readonly eventBus: GatewayEventBusApi
  readonly repository: OuterChannelRepositoryApi
}

export function cardChat(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly askingTaskId: string
}) {
  return Effect.gen(function* () {
    const asking = yield* storedTask(input.database, input.askingTaskId)
    if (Option.isNone(asking)) return Option.none()
    return Option.map(
      yield* originDelivery({
        task: asking.value,
        taskQueries: {
          getTask: (taskId) => storedTask(input.database, taskId),
        },
      }),
      (origin) => origin.delivery,
    )
  })
}

function sentWithMessage(input: {
  readonly conversations: Pick<ConversationReaderApi, "taskConversation">
  readonly senderTaskIds: ReadonlyArray<string>
  readonly requestTaskId: string
}) {
  return Effect.forEach(input.senderTaskIds, (taskId) =>
    input.conversations.taskConversation({ taskId }),
  ).pipe(
    Effect.map((conversations) =>
      conversations.some((items) =>
        items.some(
          (item) =>
            item.kind === "message" &&
            item.value.request === input.requestTaskId &&
            item.value.destination.kind === "channel",
        ),
      ),
    ),
  )
}

function publishChannelCard(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly conversations: Pick<ConversationReaderApi, "taskConversation">
  readonly arrivals: Pick<IngressArrivalRepositoryApi, "getArrival">
  readonly channels: Option.Option<CardChannels>
  readonly requestTaskId: string
}) {
  return Effect.gen(function* () {
    const row = yield* input.database.db
      .select()
      .from(outerRequestTaskProjection)
      .where(eq(outerRequestTaskProjection.requestTaskId, input.requestTaskId))
      .get()
    if (
      row === undefined ||
      row.status !== "pending" ||
      row.heldByTaskId !== null
    )
      return yield* Effect.void
    const request = yield* storedTask(input.database, input.requestTaskId)
    const shownBy = Option.isNone(request)
      ? undefined
      : shownByOf(request.value.metadata)
    if (
      yield* sentWithMessage({
        conversations: input.conversations,
        senderTaskIds:
          shownBy === undefined || shownBy.taskId === row.taskId
            ? [row.taskId]
            : [row.taskId, shownBy.taskId],
        requestTaskId: input.requestTaskId,
      })
    )
      return yield* Effect.void
    const chat = yield* cardChat({
      database: input.database,
      askingTaskId: row.taskId,
    })
    if (Option.isNone(chat)) return yield* Effect.void
    const arrival = yield* input.arrivals.getArrival({
      arrivalId: chat.value.arrivalId,
    })
    if (arrival === null) return yield* Effect.void
    const owner = sourceArrivalOwnerPersonId(arrival)
    if (
      owner === null ||
      !toInteractionRecord(row).addressing.addressees.some(
        (addressee) => addressee.principal.contextIdentityId === owner,
      )
    )
      return yield* Effect.void
    const frame = yield* channelRequestFrame({
      database: input.database,
      requestTaskId: input.requestTaskId,
      chatJid: chat.value.thread,
    }).pipe(
      Effect.catchTag("SchemaError", (cause) =>
        Effect.logWarning(
          "A card has no presentation a chat can show, so it stays in the app.",
          { requestTaskId: input.requestTaskId, cause },
        ).pipe(Effect.as(Option.none())),
      ),
    )
    if (Option.isNone(frame)) return yield* Effect.void
    const waits = new ChannelCardWaitsForChannel({
      message: `Card ${input.requestTaskId} waits for a connected channel that owns thread ${chat.value.thread}.`,
    })
    if (Option.isNone(input.channels)) return yield* waits
    const published = yield* publishChannelInteractionRequest({
      eventBus: input.channels.value.eventBus,
      channels: input.channels.value.repository,
      personId: owner,
      chatJid: chat.value.thread,
      request: frame.value,
      source: CARD_SOURCE,
    })
    if (!published) return yield* waits
    return yield* Effect.void
  })
}

export function deliverChannelCards() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const conversations = yield* ConversationReader
    const arrivals = yield* IngressArrivalRepository
    const eventBus = yield* Effect.serviceOption(GatewayEventBus)
    const repository = yield* Effect.serviceOption(OuterChannelRepository)
    const channels: Option.Option<CardChannels> =
      Option.isSome(eventBus) && Option.isSome(repository)
        ? Option.some({
            eventBus: eventBus.value,
            repository: repository.value,
          })
        : Option.none()
    return yield* dispatchOutbox({
      kind: CHANNEL_CARD_COMMAND,
      deliver: (command) =>
        Schema.decodeUnknownEffect(ChannelCardPayloadSchema)(
          command.payload,
        ).pipe(
          Effect.flatMap(({ requestTaskId }) =>
            publishChannelCard({
              database,
              conversations,
              arrivals,
              channels,
              requestTaskId,
            }),
          ),
        ),
      recordOutcome: () => Effect.void,
      waitsUntilMadeDue: (cause) => cause instanceof ChannelCardWaitsForChannel,
    })
  })
}
