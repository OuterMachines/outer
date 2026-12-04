import { GatewayRequestAuth } from "@outer/gate"
import type { RuntimeRpcChannelsRegisterParams } from "@outer/gate/contracts/runtime-rpc"
import { Data, Effect, Option, Schema } from "effect"
import {
  RuntimeChannelRecordSchema,
  OuterChannelRepository,
} from "#outer/runtime/channel-repository"
import { OuterAppsRepository } from "#outer/apps/repository"
import { nowIso } from "#outer/shared/time"
import { recordChannelDelivery } from "#outer/task/composition/message-send"
import { CHANNEL_SEND_COMMAND } from "#outer/conversation/conversation-kinds"
import { CHANNEL_CARD_COMMAND } from "#outer/task/core/channel-card-command"
import { makeOutboxKindDue } from "#outer/journal/command-outbox"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"

const decodeChannel = Schema.decodeUnknownEffect(RuntimeChannelRecordSchema)

export class ChannelCallerRefused extends Data.TaggedError(
  "ChannelCallerRefused",
)<{
  readonly code: "not_app_connection" | "channel_unregistered"
  readonly message: string
}> {}

export function channelAppCaller(action: string) {
  return Effect.gen(function* () {
    const auth = Option.match(yield* Effect.serviceOption(GatewayRequestAuth), {
      onNone: () => null,
      onSome: (request) => request.auth,
    })
    if (
      auth?.authPrincipal !== "app_token" ||
      auth.appConnectionId === undefined ||
      auth.fleetSession === undefined
    )
      return yield* Effect.fail(
        new ChannelCallerRefused({
          code: "not_app_connection",
          message: `${action} is taken only from the app connection that serves the channel, as its own socket authenticated it.`,
        }),
      )
    return {
      connectionId: auth.appConnectionId,
      appId: auth.fleetSession.appId,
    }
  })
}

export function unregisterChannel(input: {
  readonly personId: string
  readonly channelId: string
}) {
  return Effect.gen(function* () {
    const caller = yield* channelAppCaller("channels.unregister")
    const channels = yield* OuterChannelRepository
    const channel = yield* channels.getChannel(input)
    if (channel !== null && channel.connectionId !== caller.connectionId)
      return yield* Effect.fail(
        new ChannelCallerRefused({
          code: "channel_unregistered",
          message: `Channel ${input.channelId} is registered by another connection, so this one cannot remove it.`,
        }),
      )
    return yield* channels.deleteChannel(input)
  })
}

export function registerChannel(input: {
  readonly personId: string
  readonly params: RuntimeRpcChannelsRegisterParams
}) {
  return Effect.gen(function* () {
    const caller = yield* channelAppCaller("channels.register")
    const channels = yield* OuterChannelRepository
    const { params } = input
    const existing = yield* channels.getChannel({
      personId: input.personId,
      channelId: params.channelId,
    })
    if (
      existing !== null &&
      existing.connectionId !== caller.connectionId &&
      (existing.appId !== caller.appId ||
        (yield* (yield* OuterAppsRepository).getConnection({
          personId: input.personId,
          connectionId: existing.connectionId,
        }))?.status === "active")
    )
      return yield* Effect.fail(
        new ChannelCallerRefused({
          code: "channel_unregistered",
          message: `Channel ${params.channelId} is registered by another app connection, so this one cannot take it over.`,
        }),
      )
    const now = nowIso()
    const registered = yield* channels.upsertChannel(
      yield* decodeChannel({
        personId: input.personId,
        id: params.channelId,
        connectionId: caller.connectionId,
        appId: caller.appId,
        displayName: params.displayName ?? null,
        jidPrefixes: params.jidPrefixes ?? [],
        capabilities: params.capabilities,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }),
    )
    const database = yield* SqliteGatewayDatabase
    yield* makeOutboxKindDue(database, CHANNEL_SEND_COMMAND)
    yield* makeOutboxKindDue(database, CHANNEL_CARD_COMMAND)
    return registered
  })
}

export function acknowledgeChannelOutbound(input: {
  readonly personId: string
  readonly connectionId: string
  readonly outboundId: string
  readonly platformMessageId?: string | undefined
}) {
  return Effect.gen(function* () {
    yield* (yield* OuterChannelRepository).ackChannelOutbound({
      personId: input.personId,
      connectionId: input.connectionId,
      outboundId: input.outboundId,
      ackedAt: nowIso(),
    })
    if (input.platformMessageId !== undefined)
      yield* recordChannelDelivery({
        personId: input.personId,
        outboundId: input.outboundId,
        platformMessageId: input.platformMessageId,
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The channel's id for a sent message was not recorded",
            { outboundId: input.outboundId, cause },
          ),
        ),
      )
  })
}
