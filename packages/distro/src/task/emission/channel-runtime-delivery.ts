import type { GatewayEventBusApi } from "@outer/gate"
import {
  type ChannelDeliveryRoute,
  channelDeliveryMetadata,
} from "@outer/gate/contracts"
import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { Effect, Schema } from "effect"
import type {
  RuntimeChannelRecord,
  OuterChannelRepositoryApi,
} from "#outer/runtime/channel-repository"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  CHANNEL_INTERACTION_REQUEST_EVENT,
  ChannelOutboundAttachmentSchema,
} from "@outer/gate/contracts/runtime-event-payloads"

const ChannelOutboundMessageSchema = Schema.Struct({
  jid: Schema.String,
  text: Schema.optional(Schema.String),
  replyToMessageId: Schema.optional(Schema.String),
  attachment: Schema.optional(ChannelOutboundAttachmentSchema),
})

type ChannelOutboundMessage = Schema.Schema.Type<
  typeof ChannelOutboundMessageSchema
>

type MutableChannelOutboundAttachment = {
  path: string
  mimeType?: string
  fileName?: string
}

type MutableChannelOutboundMessage = {
  jid: string
  text?: string
  replyToMessageId?: string
  attachment?: MutableChannelOutboundAttachment
}

function normalizeOptionalString(
  value: string | null | undefined,
): string | undefined {
  const normalized = value?.trim()
  return normalized ? normalized : undefined
}

function stripChannelInternalTags(text: string): string {
  return text.replace(/<internal>[\s\S]*?<\/internal>/g, "").trim()
}

function formatChannelOutboundText(rawText: string): string {
  return stripChannelInternalTags(rawText)
}

function formatChannelOutboundMessage(
  input: GatewayUnknownValue,
): ChannelOutboundMessage | null {
  const decoded = Schema.decodeUnknownOption(ChannelOutboundMessageSchema)(
    input,
  )
  if (decoded._tag === "None") return null
  const message = decoded.value
  const text = message.text
    ? formatChannelOutboundText(message.text)
    : undefined
  const attachmentPath = normalizeOptionalString(message.attachment?.path)
  const normalized: MutableChannelOutboundMessage = { jid: message.jid }
  if (text) normalized.text = text
  const replyToMessageId = normalizeOptionalString(message.replyToMessageId)
  if (replyToMessageId) normalized.replyToMessageId = replyToMessageId
  if (attachmentPath) {
    const attachment: MutableChannelOutboundAttachment = {
      path: attachmentPath,
    }
    const mimeType = normalizeOptionalString(message.attachment?.mimeType)
    if (mimeType) attachment.mimeType = mimeType
    const fileName = normalizeOptionalString(message.attachment?.fileName)
    if (fileName) attachment.fileName = fileName
    normalized.attachment = attachment
  }
  return normalized.text || normalized.attachment ? normalized : null
}

export function channelOwnsJid(
  channel: RuntimeChannelRecord,
  jid: string,
): boolean {
  const prefixes = channel.jidPrefixes
    .map((prefix) => prefix.trim())
    .filter(Boolean)
  if (prefixes.length > 0) {
    return prefixes.some((prefix) => jid.startsWith(prefix))
  }
  return jid.startsWith(`${channel.id}:`)
}

function resolveOutboundChannel(input: {
  readonly channels: Pick<OuterChannelRepositoryApi, "listChannels">
  readonly personId: string
  readonly chatJid: string
}): Effect.Effect<RuntimeChannelRecord | null> {
  return Effect.gen(function* () {
    const chatJid = input.chatJid.trim()
    if (!chatJid) return null
    const channels = yield* input.channels.listChannels({
      personId: input.personId,
    })
    return channels.find((channel) => channelOwnsJid(channel, chatJid)) ?? null
  })
}

type OutboundMessage = {
  jid: string
  text?: string
  replyToMessageId?: string
  attachment?: {
    path: string
    fileName?: string
    mimeType?: string
  }
}

type OutboundEventProperties = {
  outboundId: string
  connectionId: string
  appId?: string
  channelId: string
  chatJid: string
  text?: string
  replyToMessageId?: string
  attachment?: ChannelOutboundMessage["attachment"]
  metadata?: GatewayRecord
}

export function publishChannelMessage(input: {
  readonly eventBus: Pick<GatewayEventBusApi, "publish">
  readonly channels: Pick<OuterChannelRepositoryApi, "listChannels">
  readonly personId: string
  readonly chatJid: string
  readonly text?: string
  readonly replyToMessageId?: string
  readonly attachment?: OutboundMessage["attachment"]
  readonly outboundId: string
  readonly source: string
}) {
  return Effect.gen(function* () {
    const channels = yield* input.channels.listChannels({
      personId: input.personId,
    })
    const channel = channels.find((candidate) =>
      channelOwnsJid(candidate, input.chatJid),
    )
    if (!channel) return false
    const outbound: OutboundMessage = { jid: input.chatJid }
    if (input.text) outbound.text = input.text
    if (input.replyToMessageId)
      outbound.replyToMessageId = input.replyToMessageId
    if (input.attachment) outbound.attachment = input.attachment
    const formatted = formatChannelOutboundMessage(outbound)
    if (!formatted) return false
    const properties: OutboundEventProperties = {
      outboundId: input.outboundId,
      connectionId: channel.connectionId,
      channelId: channel.id,
      chatJid: formatted.jid,
    }
    if (channel.appId) properties.appId = channel.appId
    if (formatted.text) properties.text = formatted.text
    if (formatted.replyToMessageId)
      properties.replyToMessageId = formatted.replyToMessageId
    if (formatted.attachment) properties.attachment = formatted.attachment
    const route: ChannelDeliveryRoute = {
      routeVersion: 1,
      appChannelId: channel.id,
      laneJid: formatted.jid,
    }
    if (formatted.replyToMessageId)
      Object.assign(route, { replyToMessageId: formatted.replyToMessageId })
    properties.metadata = channelDeliveryMetadata(undefined, route)
    yield* input.eventBus.publish(
      createRuntimeEvent({
        personId: input.personId,
        type: "runtime.app_channel.outbound_message",
        source: input.source,
        chatJid: input.chatJid,
        connectionId: channel.connectionId,
        properties,
      }),
    )
    return true
  })
}

export function publishChannelTyping(input: {
  readonly eventBus: Pick<GatewayEventBusApi, "publish">
  readonly channels: Pick<OuterChannelRepositoryApi, "listChannels">
  readonly personId: string
  readonly chatJid: string
  readonly isTyping: boolean
  readonly outboundId: string
  readonly source: string
}) {
  return Effect.gen(function* () {
    const channel = yield* resolveOutboundChannel({
      channels: input.channels,
      personId: input.personId,
      chatJid: input.chatJid,
    })
    if (!channel || !channel.capabilities.includes("typing")) return false
    const route: ChannelDeliveryRoute = {
      routeVersion: 1,
      appChannelId: channel.id,
      laneJid: input.chatJid,
    }
    yield* input.eventBus.publish(
      createRuntimeEvent({
        personId: input.personId,
        type: "runtime.app_channel.outbound_typing",
        source: input.source,
        chatJid: input.chatJid,
        connectionId: channel.connectionId,
        properties: {
          outboundId: input.outboundId,
          connectionId: channel.connectionId,
          channelId: channel.id,
          chatJid: input.chatJid,
          isTyping: input.isTyping,
          metadata: channelDeliveryMetadata(undefined, route),
        },
      }),
    )
    return true
  })
}

export function publishChannelInteractionRequest(input: {
  readonly eventBus: Pick<GatewayEventBusApi, "publish">
  readonly channels: Pick<OuterChannelRepositoryApi, "listChannels">
  readonly personId: string
  readonly chatJid: string
  readonly request: GatewayRecord
  readonly source: string
}) {
  return Effect.gen(function* () {
    const channel = yield* resolveOutboundChannel({
      channels: input.channels,
      personId: input.personId,
      chatJid: input.chatJid,
    })
    if (!channel) return false
    yield* input.eventBus.publish(
      createRuntimeEvent({
        personId: input.personId,
        type: CHANNEL_INTERACTION_REQUEST_EVENT,
        source: input.source,
        chatJid: input.chatJid,
        connectionId: channel.connectionId,
        properties: {
          connectionId: channel.connectionId,
          channelId: channel.id,
          chatJid: input.chatJid,
          request: input.request,
        },
      }),
    )
    return true
  })
}
