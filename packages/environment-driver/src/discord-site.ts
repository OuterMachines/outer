import { createHash, randomBytes } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Duplex } from "node:stream"
import { Effect, Option, Predicate, Schema } from "effect"
import {
  DISCORD_SITES,
  driverError,
  type DiscordControl,
} from "#environment-driver/contracts"
import {
  upgradeToWebSocket,
  type WebSocketPeer,
} from "#environment-driver/websocket-frames"

const BOT_TOKEN = /^outer-fake-discord-([a-z0-9][a-z0-9-]*)$/u
const DISCORD_EPOCH = 1_420_070_400_000n
const GATEWAY_PATH = "/gateway"
const ATTACHMENT_PATH = /^\/attachments\/([^/]+)\/(.+)$/u
const API_PREFIX = /^\/api(?:\/v[0-9]+)?(\/.*)$/u
const HEARTBEAT_INTERVAL_MS = 41_250
const CLOSE_GOING_AWAY = 1001
const CLOSE_AUTH_FAILED = 4004

const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)
const decodeJsonObject = Schema.decodeUnknownOption(JsonObjectSchema)
const decodeJsonStringObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonObjectSchema),
)

const GatewayFrameSchema = Schema.Struct({
  op: Schema.Number,
  d: Schema.optional(Schema.Json),
})
const decodeGatewayFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayFrameSchema),
)

type Json = typeof Schema.Json.Type
type JsonObject = Record<string, Json>

type DiscordUser = {
  readonly id: string
  username: string
  globalName: string
  readonly bot: boolean
}

type DiscordAttachment = {
  readonly id: string
  readonly botName: string
  readonly filename: string
  readonly contentType: string
  readonly bytes: Buffer
  failFetches: number
}

type DiscordMessage = {
  readonly id: string
  readonly channelId: string
  readonly guildId: string | null
  readonly authorId: string
  content: string
  readonly timestamp: string
  editedTimestamp: string | null
  readonly replyTo: string | null
  readonly mentionIds: Array<string>
  readonly attachmentIds: Array<string>
  components: Json
  embeds: Json
  readonly reactions: Array<{
    readonly emoji: string
    readonly users: Array<string>
  }>
  deleted: boolean
}

type DiscordChannelKind = 0 | 1 | 11 | 12

type DiscordChannel = {
  readonly id: string
  readonly type: DiscordChannelKind
  readonly guildId: string | null
  readonly parentId: string | null
  name: string | null
  readonly recipientId: string | null
  readonly ownerId: string | null
  typingCount: number
  readonly messages: Array<DiscordMessage>
}

type DiscordGuild = {
  readonly id: string
  readonly name: string
  readonly ownerId: string
  dispatchedTo: Set<WebSocketPeer>
}

type DiscordInteractionRecord = {
  readonly id: string
  readonly token: string
  readonly channelId: string
  readonly messageId: string
  readonly customId: string
  readonly userId: string
  response: {
    readonly type: number
    readonly content: string | null
    readonly ephemeral: boolean
  } | null
}

type DiscordSession = {
  readonly peer: WebSocketPeer
  readonly botName: string
  readonly sessionId: string
  sequence: number
  identified: boolean
}

type DiscordBot = {
  readonly name: string
  readonly userId: string
  readonly users: Map<string, DiscordUser>
  readonly guilds: Map<string, DiscordGuild>
  readonly channels: Map<string, DiscordChannel>
  readonly interactions: Array<DiscordInteractionRecord>
}

type Reply = {
  readonly status: number
  readonly body: string | Buffer
  readonly contentType: string
  readonly headers?: Readonly<Record<string, string>>
}

type MultipartPart = {
  readonly name: string
  readonly filename: string | undefined
  readonly contentType: string
  readonly data: Buffer
}

export function isDiscordSite(hostname: string) {
  return DISCORD_SITES.some((site) => site === hostname)
}

function stableSnowflake(seed: string) {
  const digest = createHash("sha256").update(seed).digest()
  const low = digest.readBigUInt64BE(0) & ((1n << 40n) - 1n)
  return String((1n << 58n) + low)
}

function tokenName(authorization: string | undefined) {
  const [scheme = "", value = ""] = (authorization ?? "")
    .trim()
    .split(/\s+/u, 2)
  if (scheme.toLowerCase() !== "bot") return undefined
  return BOT_TOKEN.exec(value)?.[1]
}

function jsonReply(
  status: number,
  body: Json,
  headers?: Readonly<Record<string, string>>,
): Reply {
  const base: Reply = {
    status,
    body: JSON.stringify(body),
    contentType: "application/json",
  }
  return headers === undefined ? base : { ...base, headers }
}

const NO_CONTENT: Reply = {
  status: 204,
  body: "",
  contentType: "text/plain",
}

function discordError(status: number, code: number, message: string) {
  return jsonReply(status, { code, message })
}

function parseMultipart(
  contentType: string,
  body: Buffer,
): ReadonlyArray<MultipartPart> {
  const match = /boundary=(?:"([^"]+)"|([^\s;]+))/iu.exec(contentType)
  const boundary = match?.[1] ?? match?.[2]
  if (!boundary) return []
  const delimiter = Buffer.from(`--${boundary}`)
  const parts: Array<MultipartPart> = []
  let start = body.indexOf(delimiter)
  while (start >= 0) {
    start += delimiter.byteLength
    if (body.subarray(start, start + 2).toString("utf8") === "--") break
    if (body.subarray(start, start + 2).toString("utf8") === "\r\n") start += 2
    const next = body.indexOf(delimiter, start)
    if (next < 0) break
    let chunk = body.subarray(start, next)
    if (chunk.subarray(chunk.byteLength - 2).toString("utf8") === "\r\n")
      chunk = chunk.subarray(0, chunk.byteLength - 2)
    const headerEnd = chunk.indexOf("\r\n\r\n")
    if (headerEnd < 0) {
      start = next
      continue
    }
    const headerText = chunk.subarray(0, headerEnd).toString("utf8")
    const data = chunk.subarray(headerEnd + 4)
    const disposition =
      /content-disposition:[^\r\n]*/iu.exec(headerText)?.[0] ?? ""
    const name = /name="([^"]+)"/iu.exec(disposition)?.[1] ?? ""
    const filename = /filename="([^"]+)"/iu.exec(disposition)?.[1]
    const partType =
      /content-type:\s*([^\r\n]+)/iu.exec(headerText)?.[1]?.trim() ??
      "application/octet-stream"
    parts.push({ name, filename, contentType: partType, data })
    start = next
  }
  return parts
}

function parseJsonBody(raw: Buffer): JsonObject {
  return Option.getOrElse(
    decodeJsonStringObject(raw.toString("utf8") || "{}"),
    () => ({}),
  )
}

function toJsonObject(value: Json | undefined): JsonObject {
  return Option.getOrElse(decodeJsonObject(value), () => ({}))
}

export function makeDiscordSite() {
  const bots = new Map<string, DiscordBot>()
  const attachments = new Map<string, DiscordAttachment>()
  const sessions = new Map<WebSocketPeer, DiscordSession>()
  const knownSessions = new Map<string, string>()
  let snowflakeSeq = 0n
  let gatewayCut = false

  const nextSnowflake = () => {
    snowflakeSeq = (snowflakeSeq + 1n) & 0xfffn
    const ts = BigInt(Date.now()) - DISCORD_EPOCH
    return String(((ts > 0n ? ts : 1n) << 22n) | snowflakeSeq)
  }

  const ensureBot = (name: string): DiscordBot => {
    const existing = bots.get(name)
    if (existing !== undefined) return existing
    const userId = stableSnowflake(`discord:bot:${name}`)
    const bot: DiscordBot = {
      name,
      userId,
      users: new Map([
        [
          userId,
          {
            id: userId,
            username: `outer_${name}`,
            globalName: `Outer ${name}`,
            bot: true,
          },
        ],
      ]),
      guilds: new Map(),
      channels: new Map(),
      interactions: [],
    }
    bots.set(name, bot)
    return bot
  }

  const ensureUser = (bot: DiscordBot, userId: string, username?: string) => {
    const existing = bot.users.get(userId)
    if (existing !== undefined) {
      if (username !== undefined) {
        existing.username = username
        existing.globalName = username
      }
      return existing
    }
    const label = username ?? `user_${userId}`
    const user: DiscordUser = {
      id: userId,
      username: label,
      globalName: label,
      bot: false,
    }
    bot.users.set(userId, user)
    return user
  }

  const userJson = (user: DiscordUser) => ({
    id: user.id,
    username: user.username,
    discriminator: "0",
    global_name: user.globalName,
    avatar: null,
    bot: user.bot,
    flags: 0,
  })

  const channelJson = (bot: DiscordBot, channel: DiscordChannel): Json => {
    const lastMessageId =
      channel.messages.findLast((m) => !m.deleted)?.id ?? null
    if (channel.type === 1) {
      const recipient =
        channel.recipientId === null
          ? undefined
          : ensureUser(bot, channel.recipientId)
      return {
        id: channel.id,
        type: 1,
        last_message_id: lastMessageId,
        recipients: recipient === undefined ? [] : [userJson(recipient)],
      }
    }
    if (channel.type === 11 || channel.type === 12) {
      return {
        id: channel.id,
        type: channel.type,
        guild_id: channel.guildId,
        parent_id: channel.parentId,
        owner_id: channel.ownerId ?? bot.userId,
        name: channel.name ?? `thread-${channel.id}`,
        last_message_id: lastMessageId,
        message_count: channel.messages.filter((m) => !m.deleted).length,
        member_count: 2,
        thread_metadata: {
          archived: false,
          auto_archive_duration: 1440,
          archive_timestamp: new Date().toISOString(),
          locked: false,
        },
      }
    }
    return {
      id: channel.id,
      type: 0,
      guild_id: channel.guildId,
      name: channel.name ?? `channel-${channel.id}`,
      position: 0,
      last_message_id: lastMessageId,
    }
  }

  const guildJson = (bot: DiscordBot, guild: DiscordGuild) => {
    const botUser = bot.users.get(bot.userId)!
    const guildChannels = [...bot.channels.values()].filter(
      (channel) => channel.guildId === guild.id && channel.type === 0,
    )
    const guildThreads = [...bot.channels.values()].filter(
      (channel) =>
        channel.guildId === guild.id &&
        (channel.type === 11 || channel.type === 12),
    )
    return {
      id: guild.id,
      name: guild.name,
      icon: null,
      owner_id: guild.ownerId,
      roles: [
        {
          id: guild.id,
          name: "@everyone",
          color: 0,
          hoist: false,
          position: 0,
          permissions: "2147483647",
          managed: false,
          mentionable: false,
        },
      ],
      emojis: [],
      features: [],
      verification_level: 0,
      default_message_notifications: 0,
      explicit_content_filter: 0,
      mfa_level: 0,
      afk_timeout: 300,
      unavailable: false,
      member_count: bot.users.size,
      members: [
        {
          user: userJson(botUser),
          roles: [],
          joined_at: new Date().toISOString(),
          deaf: false,
          mute: false,
        },
      ],
      channels: guildChannels.map((c) => channelJson(bot, c)),
      threads: guildThreads.map((c) => channelJson(bot, c)),
      presences: [],
      voice_states: [],
      stage_instances: [],
      guild_scheduled_events: [],
      stickers: [],
    }
  }

  const attachmentJson = (attachment: DiscordAttachment, origin: string) => ({
    id: attachment.id,
    filename: attachment.filename,
    content_type: attachment.contentType,
    size: attachment.bytes.byteLength,
    url: `${origin}/attachments/${attachment.id}/${encodeURIComponent(attachment.filename)}`,
    proxy_url: `${origin}/attachments/${attachment.id}/${encodeURIComponent(attachment.filename)}`,
  })

  type DiscordMessageWire = {
    id: string
    type: number
    channel_id: string
    guild_id?: string
    author: ReturnType<typeof userJson>
    content: string
    timestamp: string
    edited_timestamp: string | null
    tts: boolean
    mention_everyone: boolean
    mentions: Array<ReturnType<typeof userJson>>
    mention_roles: Array<string>
    attachments: Array<ReturnType<typeof attachmentJson>>
    embeds: Json
    components: Json
    pinned: boolean
    flags: number
    message_reference?: {
      message_id: string
      channel_id: string
      guild_id?: string
    }
    referenced_message?: DiscordMessageWire
  }

  const messageJson = (
    bot: DiscordBot,
    channel: DiscordChannel,
    message: DiscordMessage,
    origin: string,
    includeReference = true,
  ): DiscordMessageWire => {
    const author = ensureUser(bot, message.authorId)
    const mentions = message.mentionIds.map((id) =>
      userJson(ensureUser(bot, id)),
    )
    const attached = message.attachmentIds
      .map((id) => attachments.get(id))
      .filter((entry): entry is DiscordAttachment => entry !== undefined)
      .map((entry) => attachmentJson(entry, origin))
    const referenced =
      includeReference && message.replyTo !== null
        ? channel.messages.find((candidate) => candidate.id === message.replyTo)
        : undefined
    const out: DiscordMessageWire = {
      id: message.id,
      type: message.replyTo === null ? 0 : 19,
      channel_id: message.channelId,
      author: userJson(author),
      content: message.content,
      timestamp: message.timestamp,
      edited_timestamp: message.editedTimestamp,
      tts: false,
      mention_everyone: false,
      mentions,
      mention_roles: [],
      attachments: attached,
      embeds: message.embeds,
      components: message.components,
      pinned: false,
      flags: 0,
    }
    if (message.guildId !== null) out.guild_id = message.guildId
    if (message.replyTo !== null) {
      type MessageRefWire = {
        message_id: string
        channel_id: string
        guild_id?: string
      }
      const ref: MessageRefWire = {
        message_id: message.replyTo,
        channel_id: message.channelId,
      }
      if (message.guildId !== null) ref.guild_id = message.guildId
      out.message_reference = ref
    }
    if (referenced !== undefined) {
      out.referenced_message = messageJson(
        bot,
        channel,
        referenced,
        origin,
        false,
      )
    }
    return out
  }

  const dispatchToBot = (botName: string, eventName: string, data: Json) => {
    if (gatewayCut) return 0
    let delivered = 0
    for (const session of sessions.values()) {
      if (session.botName !== botName || !session.identified) continue
      session.sequence += 1
      if (
        session.peer.sendText(
          JSON.stringify({ op: 0, s: session.sequence, t: eventName, d: data }),
        )
      )
        delivered += 1
    }
    return delivered
  }

  const ensureGuildDispatched = (bot: DiscordBot, guild: DiscordGuild) => {
    if (gatewayCut) return
    const payload = guildJson(bot, guild)
    for (const session of sessions.values()) {
      if (
        session.botName !== bot.name ||
        !session.identified ||
        guild.dispatchedTo.has(session.peer)
      )
        continue
      session.sequence += 1
      if (
        session.peer.sendText(
          JSON.stringify({
            op: 0,
            s: session.sequence,
            t: "GUILD_CREATE",
            d: payload,
          }),
        )
      ) {
        guild.dispatchedTo.add(session.peer)
      }
    }
  }

  const ensureGuild = (bot: DiscordBot, guildId: string) => {
    const existing = bot.guilds.get(guildId)
    if (existing !== undefined) return existing
    const guild: DiscordGuild = {
      id: guildId,
      name: `Guild ${guildId}`,
      ownerId: bot.userId,
      dispatchedTo: new Set(),
    }
    bot.guilds.set(guildId, guild)
    return guild
  }

  const ensureDmChannel = (bot: DiscordBot, userId: string) => {
    for (const channel of bot.channels.values()) {
      if (channel.type === 1 && channel.recipientId === userId) return channel
    }
    const channel: DiscordChannel = {
      id: stableSnowflake(`discord:dm:${bot.name}:${userId}`),
      type: 1,
      guildId: null,
      parentId: null,
      name: null,
      recipientId: userId,
      ownerId: null,
      typingCount: 0,
      messages: [],
    }
    bot.channels.set(channel.id, channel)
    return channel
  }

  const answerApi = (
    apiPath: string,
    query: URLSearchParams,
    request: IncomingMessage,
    raw: Buffer,
  ): Reply => {
    const method = request.method ?? "GET"
    const origin = `https://${request.headers.host ?? "discord.com"}`
    const botName = tokenName(request.headers.authorization)

    const interactionMatch =
      /^\/interactions\/([^/]+)\/([^/]+)\/callback$/u.exec(apiPath)
    if (method === "POST" && interactionMatch !== null) {
      const [, interactionId = "", token = ""] = interactionMatch
      let record: DiscordInteractionRecord | undefined
      let ownerBot: DiscordBot | undefined
      for (const candidate of bots.values()) {
        const found = candidate.interactions.find(
          (item) => item.id === interactionId && item.token === token,
        )
        if (found !== undefined) {
          record = found
          ownerBot = candidate
          break
        }
      }
      if (record === undefined || ownerBot === undefined)
        return discordError(404, 10062, "Unknown interaction")
      const body = parseJsonBody(raw)
      const type = Predicate.isNumber(body.type) ? body.type : 4
      const data = toJsonObject(body.data)
      const content = Predicate.isString(data.content) ? data.content : null
      const flags = Predicate.isNumber(data.flags) ? data.flags : 0
      record.response = {
        type,
        content,
        ephemeral: (flags & 64) !== 0,
      }
      if (type === 7) {
        const channel = ownerBot.channels.get(record.channelId)
        const target = channel?.messages.find(
          (m) => m.id === record.messageId && !m.deleted,
        )
        if (target !== undefined) {
          if (content !== null) target.content = content
          if (data.components !== undefined) target.components = data.components
          target.editedTimestamp = new Date().toISOString()
        }
      }
      if (query.get("with_response") === "true") {
        return jsonReply(200, {
          interaction: { id: record.id, type: 3 },
          resource: { type },
        })
      }
      return NO_CONTENT
    }

    const webhookMatch =
      /^\/webhooks\/([^/]+)\/([^/]+)(?:\/messages\/@original)?$/u.exec(apiPath)
    if ((method === "POST" || method === "PATCH") && webhookMatch !== null) {
      return jsonReply(200, { id: nextSnowflake(), content: "" })
    }

    if (botName === undefined) return discordError(401, 0, "401: Unauthorized")
    const bot = ensureBot(botName)

    if (method === "GET" && apiPath === "/gateway/bot") {
      if (gatewayCut) return discordError(503, 0, "Gateway unavailable")
      const wsOrigin = origin.replace(/^https:/u, "wss:")
      return jsonReply(200, {
        url: `${wsOrigin}${GATEWAY_PATH}`,
        shards: 1,
        session_start_limit: {
          total: 1000,
          remaining: 999,
          reset_after: 14_400_000,
          max_concurrency: 1,
        },
      })
    }

    if (method === "GET" && apiPath === "/users/@me")
      return jsonReply(200, userJson(bot.users.get(bot.userId)!))

    const userMatch = /^\/users\/([^/]+)$/u.exec(apiPath)
    if (method === "GET" && userMatch !== null) {
      const userId = userMatch[1] ?? ""
      return jsonReply(200, userJson(ensureUser(bot, userId)))
    }

    if (method === "POST" && apiPath === "/users/@me/channels") {
      const body = parseJsonBody(raw)
      const recipientId = Predicate.isString(body.recipient_id)
        ? body.recipient_id
        : ""
      if (recipientId.length === 0)
        return discordError(400, 50035, "recipient_id is required")
      ensureUser(bot, recipientId)
      const dm = ensureDmChannel(bot, recipientId)
      return jsonReply(200, channelJson(bot, dm))
    }

    const channelMatch = /^\/channels\/([^/]+)$/u.exec(apiPath)
    if (method === "GET" && channelMatch !== null) {
      const channelId = channelMatch[1] ?? ""
      const channel = bot.channels.get(channelId)
      if (channel === undefined)
        return discordError(404, 10003, "Unknown Channel")
      return jsonReply(200, channelJson(bot, channel))
    }

    const typingMatch = /^\/channels\/([^/]+)\/typing$/u.exec(apiPath)
    if (method === "POST" && typingMatch !== null) {
      const channel = bot.channels.get(typingMatch[1] ?? "")
      if (channel === undefined)
        return discordError(404, 10003, "Unknown Channel")
      channel.typingCount += 1
      return NO_CONTENT
    }

    const messagesListMatch = /^\/channels\/([^/]+)\/messages$/u.exec(apiPath)
    if (method === "GET" && messagesListMatch !== null) {
      const channel = bot.channels.get(messagesListMatch[1] ?? "")
      if (channel === undefined)
        return discordError(404, 10003, "Unknown Channel")
      const limit = Math.min(
        100,
        Math.max(1, Number(query.get("limit") ?? 50) || 50),
      )
      const before = query.get("before")
      const after = query.get("after")
      let list = channel.messages.filter((m) => !m.deleted)
      if (before !== null) {
        const index = list.findIndex((m) => m.id === before)
        if (index >= 0) list = list.slice(0, index)
      }
      if (after !== null) {
        const index = list.findIndex((m) => m.id === after)
        if (index >= 0) list = list.slice(index + 1)
      }
      return jsonReply(
        200,
        list
          .slice(-limit)
          .reverse()
          .map((m) => messageJson(bot, channel, m, origin)),
      )
    }

    if (method === "POST" && messagesListMatch !== null) {
      const channel = bot.channels.get(messagesListMatch[1] ?? "")
      if (channel === undefined)
        return discordError(404, 10003, "Unknown Channel")
      const contentType = request.headers["content-type"] ?? ""
      let payload: JsonObject = {}
      const uploadedIds: Array<string> = []
      if (contentType.includes("multipart/form-data")) {
        const parts = parseMultipart(contentType, raw)
        for (const part of parts) {
          if (part.name === "payload_json") {
            payload = Option.getOrElse(
              decodeJsonStringObject(part.data.toString("utf8")),
              () => ({}),
            )
          } else if (part.filename !== undefined) {
            const id = nextSnowflake()
            attachments.set(id, {
              id,
              botName: bot.name,
              filename: part.filename,
              contentType: part.contentType,
              bytes: Buffer.from(part.data),
              failFetches: 0,
            })
            uploadedIds.push(id)
          }
        }
      } else {
        payload = parseJsonBody(raw)
      }
      const ref = toJsonObject(payload.message_reference)
      const replyTo = Predicate.isString(ref.message_id) ? ref.message_id : null
      const message: DiscordMessage = {
        id: nextSnowflake(),
        channelId: channel.id,
        guildId: channel.guildId,
        authorId: bot.userId,
        content: Predicate.isString(payload.content) ? payload.content : "",
        timestamp: new Date().toISOString(),
        editedTimestamp: null,
        replyTo,
        mentionIds: [],
        attachmentIds: uploadedIds,
        components: payload.components ?? [],
        embeds: payload.embeds ?? [],
        reactions: [],
        deleted: false,
      }
      channel.messages.push(message)
      return jsonReply(200, messageJson(bot, channel, message, origin))
    }

    const singleMessageMatch = /^\/channels\/([^/]+)\/messages\/([^/]+)$/u.exec(
      apiPath,
    )
    if (singleMessageMatch !== null) {
      const [, channelId = "", messageId = ""] = singleMessageMatch
      const channel = bot.channels.get(channelId)
      const target = channel?.messages.find(
        (m) => m.id === messageId && !m.deleted,
      )
      if (channel === undefined || target === undefined)
        return discordError(404, 10008, "Unknown Message")
      if (method === "GET")
        return jsonReply(200, messageJson(bot, channel, target, origin))
      if (method === "PATCH") {
        const body = parseJsonBody(raw)
        if (Predicate.isString(body.content)) target.content = body.content
        if (body.components !== undefined) target.components = body.components
        if (body.embeds !== undefined) target.embeds = body.embeds
        target.editedTimestamp = new Date().toISOString()
        return jsonReply(200, messageJson(bot, channel, target, origin))
      }
      if (method === "DELETE") {
        target.deleted = true
        return NO_CONTENT
      }
    }

    const reactionMatch =
      /^\/channels\/([^/]+)\/messages\/([^/]+)\/reactions\/([^/]+)\/@me$/u.exec(
        apiPath,
      )
    if (reactionMatch !== null) {
      const [, channelId = "", messageId = "", rawEmoji = ""] = reactionMatch
      const emoji = decodeURIComponent(rawEmoji)
      const channel = bot.channels.get(channelId)
      const target = channel?.messages.find(
        (m) => m.id === messageId && !m.deleted,
      )
      if (channel === undefined || target === undefined)
        return discordError(404, 10008, "Unknown Message")
      if (method === "PUT") {
        const existing = target.reactions.find((r) => r.emoji === emoji)
        if (existing !== undefined) {
          if (!existing.users.includes(bot.userId))
            existing.users.push(bot.userId)
        } else {
          target.reactions.push({ emoji, users: [bot.userId] })
        }
        return NO_CONTENT
      }
      if (method === "DELETE") {
        const existing = target.reactions.find((r) => r.emoji === emoji)
        if (existing !== undefined) {
          const idx = existing.users.indexOf(bot.userId)
          if (idx >= 0) existing.users.splice(idx, 1)
        }
        return NO_CONTENT
      }
    }

    return discordError(404, 0, "Not Found")
  }

  const replyFor = (request: IncomingMessage, raw: Buffer): Reply => {
    const url = new URL(request.url ?? "/", "https://discord.com")
    const attachmentMatch = ATTACHMENT_PATH.exec(url.pathname)
    if ((request.method ?? "GET") === "GET" && attachmentMatch !== null) {
      const stored = attachments.get(attachmentMatch[1] ?? "")
      if (stored === undefined) return discordError(404, 0, "Not Found")
      if (stored.failFetches > 0) {
        stored.failFetches -= 1
        return discordError(503, 0, "Attachment unavailable")
      }
      return {
        status: 200,
        body: stored.bytes,
        contentType: stored.contentType,
      }
    }
    const apiMatch = API_PREFIX.exec(url.pathname)
    if (apiMatch !== null) {
      return answerApi(apiMatch[1] ?? "/", url.searchParams, request, raw)
    }
    return discordError(404, 0, "Not Found")
  }

  const pickBot = (name: string | undefined) => {
    if (name !== undefined) {
      const found = bots.get(name)
      return found === undefined
        ? driverError(
            "invalid_input",
            `The Discord stand-in knows no bot named ${name}; a bot is known once its token reaches the stand-in.`,
          )
        : Effect.succeed(found)
    }
    const known = [...bots.values()]
    return known.length === 1 && known[0] !== undefined
      ? Effect.succeed(known[0])
      : driverError(
          "invalid_input",
          `The Discord stand-in knows ${known.length} bots; name the bot with bot.`,
        )
  }

  const state = () => ({
    bots: [...bots.values()].map((bot) => ({
      name: bot.name,
      userId: bot.userId,
      openSockets: [...sessions.values()].filter(
        (s) => s.botName === bot.name && s.identified,
      ).length,
      stalledSockets: [...sessions.values()].filter(
        (s) => s.botName === bot.name && s.peer.isStalled(),
      ).length,
      guilds: [...bot.guilds.values()].map((guild) => ({
        id: guild.id,
        name: guild.name,
      })),
      channels: [...bot.channels.values()].map((channel) => ({
        id: channel.id,
        type: channel.type,
        guildId: channel.guildId,
        parentId: channel.parentId,
        name: channel.name,
        typingCount: channel.typingCount,
        messages: channel.messages.map((m) => ({
          id: m.id,
          authorId: m.authorId,
          content: m.content,
          replyTo: m.replyTo,
          attachments: m.attachmentIds,
          components: m.components,
          reactions: m.reactions,
          edited: m.editedTimestamp !== null,
          deleted: m.deleted,
        })),
      })),
      interactions: bot.interactions.map((item) => ({
        id: item.id,
        channelId: item.channelId,
        messageId: item.messageId,
        customId: item.customId,
        userId: item.userId,
        response: item.response,
      })),
    })),
    attachments: [...attachments.values()].map((item) => ({
      id: item.id,
      bot: item.botName,
      filename: item.filename,
      contentType: item.contentType,
      size: item.bytes.byteLength,
    })),
    gateway: gatewayCut ? "cut" : "open",
  })

  return {
    recordedAuthorization: (authorization: string | undefined) => {
      if (authorization === undefined || authorization.length === 0) return null
      const name = tokenName(authorization)
      return name === undefined ? "unrecognised" : `discord-bot:${name}`
    },
    answer: (served: {
      readonly request: IncomingMessage
      readonly response: ServerResponse
      readonly body: Buffer
    }) => {
      const reply = replyFor(served.request, served.body)
      const headers =
        reply.headers === undefined
          ? { "content-type": reply.contentType }
          : { "content-type": reply.contentType, ...reply.headers }
      served.response.writeHead(reply.status, headers)
      if (reply.status === 204) served.response.end()
      else served.response.end(reply.body)
    },
    upgrade: (upgraded: {
      readonly request: IncomingMessage
      readonly socket: Duplex
      readonly head: Buffer
    }) => {
      const url = new URL(upgraded.request.url ?? "/", "https://discord.com")
      if (url.pathname !== GATEWAY_PATH && url.pathname !== "/") {
        upgraded.socket.end(
          "HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n",
        )
        return
      }
      const wsOrigin = `wss://${upgraded.request.headers.host ?? "gateway.discord.gg"}`
      const peer = upgradeToWebSocket({
        request: upgraded.request,
        socket: upgraded.socket,
        head: upgraded.head,
        onText: (opened, text) => {
          const frame = decodeGatewayFrame(text)
          if (Option.isNone(frame)) return
          const { op, d } = frame.value
          if (op === 1) {
            opened.sendText(
              JSON.stringify({ op: 11, d: null, s: null, t: null }),
            )
            return
          }
          if (op === 2) {
            const payload = toJsonObject(d)
            const rawToken = Predicate.isString(payload.token)
              ? payload.token.replace(/^Bot\s+/iu, "")
              : ""
            const name = BOT_TOKEN.exec(rawToken)?.[1]
            if (name === undefined) {
              opened.close(CLOSE_AUTH_FAILED, "Authentication failed")
              return
            }
            const bot = ensureBot(name)
            const sessionId = randomBytes(12).toString("hex")
            knownSessions.set(sessionId, bot.name)
            const session: DiscordSession = {
              peer: opened,
              botName: bot.name,
              sessionId,
              sequence: 1,
              identified: true,
            }
            sessions.set(opened, session)
            opened.sendText(
              JSON.stringify({
                op: 0,
                s: session.sequence,
                t: "READY",
                d: {
                  v: 10,
                  user: userJson(bot.users.get(bot.userId)!),
                  guilds: [...bot.guilds.values()].map((guild) => ({
                    id: guild.id,
                    unavailable: true,
                  })),
                  session_id: sessionId,
                  resume_gateway_url: `${wsOrigin}${GATEWAY_PATH}`,
                  shard: [0, 1],
                  application: { id: bot.userId, flags: 0 },
                },
              }),
            )
            for (const guild of bot.guilds.values()) {
              ensureGuildDispatched(bot, guild)
            }
            return
          }
          if (op === 6) {
            const payload = toJsonObject(d)
            const rawToken = Predicate.isString(payload.token)
              ? payload.token.replace(/^Bot\s+/iu, "")
              : ""
            const name = BOT_TOKEN.exec(rawToken)?.[1]
            const sessionId = Predicate.isString(payload.session_id)
              ? payload.session_id
              : ""
            if (name === undefined || knownSessions.get(sessionId) !== name) {
              opened.sendText(
                JSON.stringify({ op: 9, d: false, s: null, t: null }),
              )
              return
            }
            const session: DiscordSession = {
              peer: opened,
              botName: name,
              sessionId,
              sequence: 1,
              identified: true,
            }
            sessions.set(opened, session)
            opened.sendText(
              JSON.stringify({
                op: 0,
                s: session.sequence,
                t: "RESUMED",
                d: {},
              }),
            )
          }
        },
        onClosed: (closed) => {
          sessions.delete(closed)
        },
      })
      if (peer === undefined) return
      if (gatewayCut) {
        peer.close(CLOSE_GOING_AWAY, "Gateway cut")
        return
      }
      peer.sendText(
        JSON.stringify({
          op: 10,
          d: { heartbeat_interval: HEARTBEAT_INTERVAL_MS },
          s: null,
          t: null,
        }),
      )
    },
    control: (input: DiscordControl, origin: string) =>
      Effect.gen(function* () {
        if (input.gateway === "cut") {
          gatewayCut = true
          for (const session of sessions.values())
            session.peer.close(CLOSE_GOING_AWAY, "Gateway cut")
        } else if (input.gateway === "stalled") {
          for (const session of sessions.values()) session.peer.stall()
        } else if (input.gateway === "restored") {
          gatewayCut = false
        } else if (input.gateway === "reconnect") {
          for (const session of sessions.values()) {
            session.peer.sendText(
              JSON.stringify({ op: 7, d: null, s: null, t: null }),
            )
          }
        }

        let delivered = 0
        let channelId: string | null = null
        let messageId: string | null = null
        let interactionId: string | null = null

        if (input.message !== undefined) {
          const msg = input.message
          const bot = yield* pickBot(msg.bot)
          const user = ensureUser(bot, msg.from, msg.username)
          const kindName =
            msg.channelType ??
            (msg.guild !== undefined || msg.parentChannel !== undefined
              ? "guild_text"
              : "dm")

          let channel: DiscordChannel
          if (kindName === "dm") {
            channel =
              msg.channel === undefined
                ? ensureDmChannel(bot, user.id)
                : (bot.channels.get(msg.channel) ??
                  (() => {
                    const created: DiscordChannel = {
                      id: msg.channel,
                      type: 1,
                      guildId: null,
                      parentId: null,
                      name: null,
                      recipientId: user.id,
                      ownerId: null,
                      typingCount: 0,
                      messages: [],
                    }
                    bot.channels.set(created.id, created)
                    return created
                  })())
          } else {
            const guildId =
              msg.guild ?? stableSnowflake(`discord:guild:${bot.name}`)
            const guild = ensureGuild(bot, guildId)
            const typeCode: DiscordChannelKind =
              kindName === "public_thread"
                ? 11
                : kindName === "private_thread"
                  ? 12
                  : 0
            const id =
              msg.channel ??
              stableSnowflake(
                `discord:ch:${bot.name}:${guildId}:${msg.channelName ?? kindName}`,
              )
            let existing = bot.channels.get(id)
            let createdChannel = false
            if (existing === undefined) {
              if (
                (typeCode === 11 || typeCode === 12) &&
                msg.parentChannel !== undefined &&
                !bot.channels.has(msg.parentChannel)
              ) {
                bot.channels.set(msg.parentChannel, {
                  id: msg.parentChannel,
                  type: 0,
                  guildId,
                  parentId: null,
                  name: "general",
                  recipientId: null,
                  ownerId: null,
                  typingCount: 0,
                  messages: [],
                })
              }
              existing = {
                id,
                type: typeCode,
                guildId,
                parentId:
                  typeCode === 11 || typeCode === 12
                    ? (msg.parentChannel ?? null)
                    : null,
                name:
                  msg.channelName ?? (typeCode === 0 ? "general" : "thread"),
                recipientId: null,
                ownerId: typeCode === 11 || typeCode === 12 ? user.id : null,
                typingCount: 0,
                messages: [],
              }
              bot.channels.set(id, existing)
              createdChannel = true
            }
            channel = existing
            ensureGuildDispatched(bot, guild)
            if (createdChannel) {
              dispatchToBot(
                bot.name,
                typeCode === 11 || typeCode === 12
                  ? "THREAD_CREATE"
                  : "CHANNEL_CREATE",
                channelJson(bot, channel),
              )
            }
          }

          const storedAttachmentIds: Array<string> = []
          for (const item of msg.attachments ?? []) {
            const id = nextSnowflake()
            const bytes =
              item.dataBase64 === undefined
                ? Buffer.from(item.text ?? "", "utf8")
                : Buffer.from(item.dataBase64, "base64")
            attachments.set(id, {
              id,
              botName: bot.name,
              filename: item.filename,
              contentType: item.mimeType,
              bytes,
              failFetches: item.failFetches ?? 0,
            })
            storedAttachmentIds.push(id)
          }

          const mentionIds: Array<string> = []
          if (
            msg.mentionBot === true ||
            msg.content.includes(`<@${bot.userId}>`) ||
            msg.content.includes(`<@!${bot.userId}>`)
          ) {
            mentionIds.push(bot.userId)
          }

          messageId = nextSnowflake()
          channelId = channel.id
          const stored: DiscordMessage = {
            id: messageId,
            channelId: channel.id,
            guildId: channel.guildId,
            authorId: user.id,
            content: msg.content,
            timestamp: new Date().toISOString(),
            editedTimestamp: null,
            replyTo: msg.replyTo ?? null,
            mentionIds,
            attachmentIds: storedAttachmentIds,
            components: [],
            embeds: [],
            reactions: [],
            deleted: false,
          }
          channel.messages.push(stored)

          if (msg.pushed !== false) {
            delivered = dispatchToBot(
              bot.name,
              "MESSAGE_CREATE",
              messageJson(bot, channel, stored, origin),
            )
          }
        }

        if (input.interaction !== undefined) {
          const act = input.interaction
          const bot = yield* pickBot(act.bot)
          const user = ensureUser(bot, act.from, act.username)
          const channel = bot.channels.get(act.channel)
          if (channel === undefined)
            return yield* driverError(
              "invalid_input",
              `The Discord stand-in knows no channel ${act.channel}.`,
            )
          const target = channel.messages.find((m) => m.id === act.messageId)
          if (target === undefined)
            return yield* driverError(
              "invalid_input",
              `The Discord stand-in knows no message ${act.messageId} in channel ${act.channel}.`,
            )
          interactionId = nextSnowflake()
          channelId = channel.id
          messageId = target.id
          const token = randomBytes(16).toString("hex")
          bot.interactions.push({
            id: interactionId,
            token,
            channelId: channel.id,
            messageId: target.id,
            customId: act.customId,
            userId: user.id,
            response: null,
          })
          type InteractionPayloadWire = {
            id: string
            application_id: string
            type: number
            token: string
            version: number
            channel_id: string
            channel: Json
            message: DiscordMessageWire
            data: { component_type: number; custom_id: string }
            guild_id?: string
            member?: {
              user: ReturnType<typeof userJson>
              roles: Array<string>
              joined_at: string
              deaf: boolean
              mute: boolean
              permissions: string
            }
            user?: ReturnType<typeof userJson>
          }
          const interactionPayload: InteractionPayloadWire = {
            id: interactionId,
            application_id: bot.userId,
            type: 3,
            token,
            version: 1,
            channel_id: channel.id,
            channel: channelJson(bot, channel),
            message: messageJson(bot, channel, target, origin),
            data: {
              component_type: 2,
              custom_id: act.customId,
            },
          }
          if (channel.guildId !== null) {
            interactionPayload.guild_id = channel.guildId
            interactionPayload.member = {
              user: userJson(user),
              roles: [],
              joined_at: new Date().toISOString(),
              deaf: false,
              mute: false,
              permissions: "2147483647",
            }
          } else {
            interactionPayload.user = userJson(user)
          }
          delivered = dispatchToBot(
            bot.name,
            "INTERACTION_CREATE",
            interactionPayload,
          )
        }

        return {
          channelId,
          messageId,
          interactionId,
          delivered,
          state: state(),
        }
      }),
  }
}
