import type { RuntimeEventEnvelope } from "@outer/gate"
import { Option, Schema } from "effect"
import { CHANNEL_INTERACTION_REQUEST_EVENT } from "@outer/gate/contracts/runtime-event-payloads"

const AppChannelOutboundAttachmentSchema = Schema.Struct({
  path: Schema.String,
  mimeType: Schema.optional(Schema.String),
  fileName: Schema.optional(Schema.String),
})

const AppChannelOutboundPropertiesSchema = Schema.Struct({
  outboundId: Schema.optional(Schema.String),
  draftId: Schema.optional(Schema.String),
  channelId: Schema.optional(Schema.String),
  chatJid: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  replyToMessageId: Schema.optional(Schema.String),
  attachment: Schema.optional(AppChannelOutboundAttachmentSchema),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  isTyping: Schema.optional(Schema.Boolean),
})

type AppChannelOutboundSocketFrame =
  | {
      readonly type: "channels.outbound.message"
      readonly message: unknown
    }
  | {
      readonly type: "channels.outbound.typing"
      readonly typing: unknown
    }
  | {
      readonly type: "channels.outbound.draft"
      readonly draft: unknown
    }

type AppChannelOutboundDelivery = {
  readonly outboundId: string
  readonly frame: AppChannelOutboundSocketFrame
}

export function appSocketChannelOutboundDelivery(input: {
  readonly event: RuntimeEventEnvelope
  readonly includeTyping?: boolean
  readonly includeDrafts?: boolean
}): AppChannelOutboundDelivery | null {
  if (
    input.event.type !== "runtime.app_channel.outbound_message" &&
    input.event.type !== "runtime.app_channel.outbound_draft" &&
    input.event.type !== "runtime.app_channel.outbound_typing" &&
    input.event.type !== "runtime.app_channel.outbound"
  ) {
    return null
  }
  const decoded = Schema.decodeUnknownOption(
    AppChannelOutboundPropertiesSchema,
  )(input.event.properties)
  if (Option.isNone(decoded)) return null
  const properties = decoded.value
  const outboundId = properties.outboundId?.trim()
  if (!outboundId) return null
  if (input.event.type === "runtime.app_channel.outbound_typing") {
    if (!input.includeTyping) return null
    return {
      outboundId,
      frame: {
        type: "channels.outbound.typing",
        typing: {
          id: outboundId,
          channelId: properties.channelId,
          chatJid: properties.chatJid,
          isTyping: Boolean(properties.isTyping),
          metadata: properties.metadata,
        },
      },
    }
  }
  if (input.event.type === "runtime.app_channel.outbound_draft") {
    if (!input.includeDrafts) return null
    const draftId = properties.draftId?.trim()
    const chatJid = properties.chatJid?.trim()
    const text = properties.text?.trim()
    if (!draftId || !chatJid || !text) return null
    return {
      outboundId,
      frame: {
        type: "channels.outbound.draft",
        draft: {
          id: outboundId,
          draftId,
          channelId: properties.channelId,
          chatJid,
          text,
          replyToMessageId: properties.replyToMessageId,
          metadata: properties.metadata,
        },
      },
    }
  }
  return {
    outboundId,
    frame: {
      type: "channels.outbound.message",
      message:
        input.event.type === "runtime.app_channel.outbound_message"
          ? {
              id: outboundId,
              channelId: properties.channelId,
              chatJid: properties.chatJid,
              text: properties.text,
              replyToMessageId: properties.replyToMessageId,
              attachment: properties.attachment,
              metadata: properties.metadata,
            }
          : input.event.properties,
    },
  }
}

export function appSocketChannelOutboundReplayDeliveries(input: {
  readonly events: ReadonlyArray<RuntimeEventEnvelope>
  readonly personId: string
  readonly connectionId: string
  readonly ackedOutboundIds: ReadonlySet<string>
}): ReadonlyArray<AppChannelOutboundDelivery> {
  return input.events.flatMap((event) => {
    if (event.personId !== input.personId) return []
    if (event.connectionId !== input.connectionId) return []
    if (event.type === "runtime.app_channel.outbound_draft") return []
    const delivery = appSocketChannelOutboundDelivery({
      event,
      includeTyping: false,
      includeDrafts: false,
    })
    if (!delivery) return []
    if (input.ackedOutboundIds.has(delivery.outboundId)) return []
    return [delivery]
  })
}

const AppChannelInteractionRequestPropertiesSchema = Schema.Struct({
  request: Schema.Record(Schema.String, Schema.Unknown),
})

export function appSocketChannelInteractionRequest(
  event: RuntimeEventEnvelope,
) {
  if (event.type !== CHANNEL_INTERACTION_REQUEST_EVENT) return null
  const decoded = Schema.decodeUnknownOption(
    AppChannelInteractionRequestPropertiesSchema,
  )(event.properties)
  return Option.isNone(decoded)
    ? null
    : {
        type: "interaction.request" as const,
        request: decoded.value.request,
      }
}
