import { Buffer } from "node:buffer"
import type {
  RuntimeRpcChannelsInboundSubmitParams,
  RuntimeRpcChannelsInboundSubmitResult,
} from "@outer/gate/contracts/runtime-rpc"
import { Data, Effect, Option, Schema } from "effect"
import { appPluginSources } from "#outer/ingress/app-sources"
import {
  keepChannelMessageFiles,
  payloadWithFiles,
  recordedChannelMessageFiles,
} from "#outer/ingress/channel-message-files"
import {
  ChannelCallerRefused,
  channelAppCaller,
} from "#outer/runtime/channel-connection"
import { OuterChannelRepository } from "#outer/runtime/channel-repository"
import { submitAuthenticatedAppIngress } from "#outer/runtime/services/app-ingress-command"
import {
  noteChannelMessage,
  sinceChannelMessageSent,
} from "#outer/apps/channel-message-timing"

const PAYLOAD_ROOM_MARGIN_BYTES = 2_048

export class ChannelInboundRefused extends Data.TaggedError(
  "ChannelInboundRefused",
)<{
  readonly code: "source_unavailable" | "payload_missing"
  readonly message: string
}> {}

function refuse(code: ChannelInboundRefused["code"], message: string) {
  return Effect.fail(new ChannelInboundRefused({ code, message }))
}

export function submitChannelInbound(input: {
  readonly personId: string
  readonly params: RuntimeRpcChannelsInboundSubmitParams
}) {
  return Effect.gen(function* () {
    const { params } = input
    const { connectionId, appId } = yield* channelAppCaller(
      "channels.inbound.submit",
    )
    const channel = yield* (yield* OuterChannelRepository).getChannel({
      personId: input.personId,
      channelId: params.channelId,
    })
    if (
      channel === null ||
      channel.connectionId !== connectionId ||
      channel.appId !== appId
    )
      return yield* Effect.fail(
        new ChannelCallerRefused({
          code: "channel_unregistered",
          message: `Channel ${params.channelId} is not registered by this connection, so its messages are not taken.`,
        }),
      )
    const offered = yield* appPluginSources(appId)
    const turn = Option.flatMap(offered, (plugin) =>
      Option.fromNullishOr(
        plugin.sources.find(
          (entry) =>
            entry.source.bundle === params.channelId &&
            entry.source.shape === "turn",
        ),
      ),
    )
    if (Option.isNone(turn))
      return yield* refuse(
        "source_unavailable",
        `The plugin behind app ${appId} offers no message source for channel ${params.channelId}.`,
      )
    const sent = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.JsonObject)(params.metadata?.ingress),
    )
    if (sent === undefined)
      return yield* refuse(
        "payload_missing",
        `A message on channel ${params.channelId} carries its source payload in metadata.ingress.`,
      )
    const filesPath = turn.value.source.files?.path
    const payload =
      filesPath === undefined || Option.isNone(offered)
        ? sent
        : payloadWithFiles({
            payload: sent,
            path: filesPath,
            files: yield* recordedChannelMessageFiles({
              personId: input.personId,
              appId,
              event: turn.value.source.event,
              namespace: turn.value.source.identity.namespace,
              externalEventId: params.message.id,
              path: filesPath,
            }).pipe(
              Effect.flatMap((recorded) =>
                Option.isSome(recorded)
                  ? Effect.succeed(recorded.value)
                  : keepChannelMessageFiles({
                      personId: input.personId,
                      pluginId: offered.value.pluginId,
                      messageId: params.message.id,
                      attachments: params.message.attachments ?? [],
                      roomBytes:
                        turn.value.source.payloadLimits.maxBytes -
                        Buffer.byteLength(JSON.stringify(sent)) -
                        PAYLOAD_ROOM_MARGIN_BYTES,
                    }),
              ),
            ),
          })
    const occurredAt = new Date(params.message.timestamp)
    const submitted = yield* submitAuthenticatedAppIngress({
      connectionRef: connectionId,
      appId,
      eventType: turn.value.source.event,
      content: payload,
      externalEventId: params.message.id,
      ...(Number.isFinite(occurredAt.getTime())
        ? { occurredAt: occurredAt.toISOString() }
        : {}),
      workerRef: "gateway.channel.inbound",
    })
    yield* noteChannelMessage({
      messageId: params.message.id,
      thread: params.chatJid,
      sentAt: occurredAt.getTime(),
    })
    yield* Effect.logInfo("A channel message arrived on this computer.", {
      code: "channel_message_received",
      channelId: params.channelId,
      messageId: params.message.id,
      arrivalId: submitted.result.arrivalId,
      admission: submitted.result.admission,
      ...(yield* sinceChannelMessageSent({ messageId: params.message.id })),
    })
    return {
      accepted: true,
      messageId: params.message.id,
      arrivalId: submitted.result.arrivalId,
      admission: submitted.result.admission,
      deliveryDeferred: submitted.result.deliveryDeferred,
    } satisfies RuntimeRpcChannelsInboundSubmitResult
  })
}
