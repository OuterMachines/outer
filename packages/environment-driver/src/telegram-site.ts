import type { IncomingMessage, ServerResponse } from "node:http"
import { Effect, Option, Predicate, Schema } from "effect"
import {
  driverError,
  TELEGRAM_SITES,
  type TelegramControl,
} from "#environment-driver/contracts"

const BOT_TOKEN =
  /^([1-9][0-9]{0,14}):outer-fake-telegram-([a-z0-9][a-z0-9-]*)$/u
const BOT_METHOD_PATH = /^\/bot([^/]+)\/([A-Za-z0-9_]+)$/u
const FILE_DOWNLOAD_PATH = /^\/file\/bot([^/]+)\/(.+)$/u
const MAX_LONG_POLL_SECONDS = 30

const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)
const decodeJsonObject = Schema.decodeUnknownOption(JsonObjectSchema)
const decodeJsonStringObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonObjectSchema),
)
const decodeJsonString = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

const CommandsSchema = Schema.Array(
  Schema.Struct({
    command: Schema.String,
    description: Schema.String,
  }),
)
const decodeCommands = Schema.decodeUnknownOption(CommandsSchema)

const ReactionListSchema = Schema.Array(
  Schema.Struct({
    emoji: Schema.optional(Schema.String),
  }),
)
const decodeReactionList = Schema.decodeUnknownOption(ReactionListSchema)

type Json = typeof Schema.Json.Type
type JsonObject = Record<string, Json>

type TelegramUser = {
  readonly id: number
  readonly isBot: boolean
  firstName: string
  username: string
}

type TelegramFile = {
  readonly fileId: string
  readonly fileUniqueId: string
  readonly botName: string
  readonly filePath: string
  readonly filename: string
  readonly mimeType: string
  readonly bytes: Buffer
  failFetches: number
}

type TelegramMessage = {
  readonly messageId: number
  readonly chatId: number
  readonly fromId: number
  readonly date: number
  readonly threadId: number | null
  readonly replyToMessageId: number | null
  text: string
  readonly caption: string | null
  readonly richMarkdown: string | null
  replyMarkup: Json | null
  readonly attachment: {
    readonly kind: "photo" | "document" | "voice" | "audio" | "video"
    readonly fileId: string
  } | null
  reactions: Array<string>
}

type TelegramChat = {
  readonly id: number
  readonly type: "private" | "group" | "supergroup"
  title: string | null
  username: string | null
  firstName: string | null
  readonly messages: Array<TelegramMessage>
  readonly chatActions: Array<string>
  readonly drafts: Array<{
    readonly draftId: number
    readonly threadId: number | null
    readonly markdown: string
  }>
}

type TelegramUpdate = {
  readonly updateId: number
  readonly payload: Json
}

type PollWaiter = {
  readonly response: ServerResponse
  readonly timer: ReturnType<typeof setTimeout>
  readonly limit: number
}

type TelegramCallbackAnswer = {
  readonly callbackQueryId: string
  readonly text: string | null
  readonly showAlert: boolean
}

type TelegramBot = {
  readonly id: number
  readonly name: string
  readonly username: string
  readonly firstName: string
  readonly users: Map<number, TelegramUser>
  readonly chats: Map<number, TelegramChat>
  readonly updates: Array<TelegramUpdate>
  commands: Array<{ readonly command: string; readonly description: string }>
  readonly callbackAnswers: Array<TelegramCallbackAnswer>
  waiter: PollWaiter | null
}

type MultipartPart = {
  readonly name: string
  readonly filename: string | undefined
  readonly contentType: string
  readonly data: Buffer
}

type ParsedPayload = {
  readonly fields: JsonObject
  readonly files: ReadonlyMap<string, MultipartPart>
}

export function isTelegramSite(hostname: string) {
  return TELEGRAM_SITES.some((site) => site === hostname)
}

function parseToken(token: string) {
  const match = BOT_TOKEN.exec(token)
  if (match === null) return undefined
  const id = Number(match[1])
  const name = match[2]
  if (!Number.isSafeInteger(id) || name === undefined) return undefined
  return { id, name }
}

function parseId(value: number | string) {
  const num = Predicate.isNumber(value) ? value : Number(value)
  return Number.isSafeInteger(num) ? num : undefined
}

function writeJson(response: ServerResponse, status: number, body: Json) {
  if (response.writableEnded) return
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

function telegramOk(response: ServerResponse, result: Json) {
  writeJson(response, 200, { ok: true, result })
}

function telegramErr(
  response: ServerResponse,
  errorCode: number,
  description: string,
) {
  writeJson(response, errorCode, {
    ok: false,
    error_code: errorCode,
    description,
  })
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

function parseRequestPayload(
  request: IncomingMessage,
  raw: Buffer,
  query: URLSearchParams,
): ParsedPayload {
  const fields: JsonObject = {}
  const files = new Map<string, MultipartPart>()
  for (const [key, value] of query.entries()) fields[key] = value
  const contentType = request.headers["content-type"] ?? ""
  if (contentType.includes("multipart/form-data")) {
    for (const part of parseMultipart(contentType, raw)) {
      if (part.filename !== undefined) files.set(part.name, part)
      else fields[part.name] = part.data.toString("utf8")
    }
    return { fields, files }
  }
  const text = raw.toString("utf8").trim()
  if (text.length === 0) return { fields, files }
  if (contentType.includes("application/x-www-form-urlencoded")) {
    for (const [key, value] of new URLSearchParams(text).entries()) {
      fields[key] = value
    }
    return { fields, files }
  }
  const decoded = decodeJsonStringObject(text)
  if (Option.isSome(decoded)) {
    for (const [key, value] of Object.entries(decoded.value)) {
      fields[key] = value
    }
  }
  return { fields, files }
}

function toJsonObject(value: Json | undefined): JsonObject {
  if (Predicate.isString(value)) {
    return Option.getOrElse(decodeJsonStringObject(value), () => ({}))
  }
  return Option.getOrElse(decodeJsonObject(value), () => ({}))
}

function numberField(fields: JsonObject, key: string) {
  const value = fields[key]
  if (Predicate.isNumber(value) && Number.isFinite(value)) return value
  if (Predicate.isString(value) && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function stringField(fields: JsonObject, key: string) {
  const value = fields[key]
  return Predicate.isString(value) ? value : undefined
}

function jsonField(fields: JsonObject, key: string): Json | null {
  const value = fields[key]
  if (value === undefined || value === null) return null
  if (Predicate.isString(value)) {
    return Option.getOrElse(decodeJsonString(value), () => value)
  }
  return value
}

export function makeTelegramSite() {
  const bots = new Map<string, TelegramBot>()
  const files = new Map<string, TelegramFile>()
  const counters = new Map<string, number>()
  let apiCut = false
  let richMessagesEnabled = true

  const nextId = (key: string) => {
    const next = (counters.get(key) ?? 0) + 1
    counters.set(key, next)
    return next
  }

  const ensureBot = (id: number, name: string): TelegramBot => {
    const existing = bots.get(name)
    if (existing !== undefined) return existing
    const username = `outer_${name.replace(/[^a-z0-9_]/giu, "_")}_bot`
    const firstName = `Outer ${name}`
    const bot: TelegramBot = {
      id,
      name,
      username,
      firstName,
      users: new Map([
        [
          id,
          {
            id,
            isBot: true,
            firstName,
            username,
          },
        ],
      ]),
      chats: new Map(),
      updates: [],
      commands: [],
      callbackAnswers: [],
      waiter: null,
    }
    bots.set(name, bot)
    return bot
  }

  const ensureUser = (
    bot: TelegramBot,
    id: number,
    username?: string,
    firstName?: string,
  ) => {
    const existing = bot.users.get(id)
    if (existing !== undefined) {
      if (username !== undefined) existing.username = username
      if (firstName !== undefined) existing.firstName = firstName
      return existing
    }
    const user: TelegramUser = {
      id,
      isBot: false,
      firstName: firstName ?? username ?? `User ${id}`,
      username: username ?? `user_${id}`,
    }
    bot.users.set(id, user)
    return user
  }

  const ensureChat = (input: {
    readonly bot: TelegramBot
    readonly chatId: number
    readonly type?: "private" | "group" | "supergroup"
    readonly title?: string
    readonly user?: TelegramUser
  }) => {
    const existing = input.bot.chats.get(input.chatId)
    if (existing !== undefined) {
      if (input.title !== undefined) existing.title = input.title
      return existing
    }
    const type = input.type ?? (input.chatId < 0 ? "supergroup" : "private")
    const chat: TelegramChat = {
      id: input.chatId,
      type,
      title:
        type === "private" ? null : (input.title ?? `Group ${input.chatId}`),
      username: type === "private" ? (input.user?.username ?? null) : null,
      firstName: type === "private" ? (input.user?.firstName ?? null) : null,
      messages: [],
      chatActions: [],
      drafts: [],
    }
    input.bot.chats.set(input.chatId, chat)
    return chat
  }

  const userJson = (user: TelegramUser) => ({
    id: user.id,
    is_bot: user.isBot,
    first_name: user.firstName,
    username: user.username,
  })

  type TelegramChatWire = {
    id: number
    type: "private" | "group" | "supergroup"
    title?: string
    username?: string
    first_name?: string
  }

  const chatJson = (chat: TelegramChat) => {
    const out: TelegramChatWire = {
      id: chat.id,
      type: chat.type,
    }
    if (chat.title !== null) out.title = chat.title
    if (chat.username !== null) out.username = chat.username
    if (chat.firstName !== null) out.first_name = chat.firstName
    return out
  }

  type TelegramMessageWire = {
    message_id: number
    from: ReturnType<typeof userJson>
    chat: ReturnType<typeof chatJson>
    date: number
    message_thread_id?: number
    text?: string
    caption?: string
    photo?: Array<{
      file_id: string
      file_unique_id: string
      width: number
      height: number
      file_size: number
    }>
    document?: {
      file_id: string
      file_unique_id: string
      file_name: string
      mime_type: string
      file_size: number
    }
    voice?: {
      file_id: string
      file_unique_id: string
      duration: number
      mime_type: string
      file_size: number
    }
    audio?: {
      file_id: string
      file_unique_id: string
      duration: number
      file_name: string
      mime_type: string
      file_size: number
    }
    video?: {
      file_id: string
      file_unique_id: string
      width: number
      height: number
      duration: number
      file_name: string
      mime_type: string
      file_size: number
    }
    entities?: Array<Json>
    caption_entities?: Array<Json>
    reply_to_message?: TelegramMessageWire
    reply_markup?: Json
  }

  const messageJson = (
    bot: TelegramBot,
    chat: TelegramChat,
    message: TelegramMessage,
    includeReply = true,
  ): TelegramMessageWire => {
    const from = ensureUser(bot, message.fromId)
    const replyTarget =
      includeReply && message.replyToMessageId !== null
        ? chat.messages.find((m) => m.messageId === message.replyToMessageId)
        : undefined
    const storedFile =
      message.attachment === null
        ? undefined
        : files.get(message.attachment.fileId)
    const out: TelegramMessageWire = {
      message_id: message.messageId,
      from: userJson(from),
      chat: chatJson(chat),
      date: message.date,
    }
    if (message.threadId !== null) out.message_thread_id = message.threadId
    if (message.attachment === null) {
      out.text = message.text
    } else if (message.caption !== null) {
      out.caption = message.caption
    }
    if (message.attachment !== null && storedFile !== undefined) {
      if (message.attachment.kind === "photo") {
        out.photo = [
          {
            file_id: storedFile.fileId,
            file_unique_id: storedFile.fileUniqueId,
            width: 320,
            height: 240,
            file_size: storedFile.bytes.byteLength,
          },
        ]
      } else if (message.attachment.kind === "document") {
        out.document = {
          file_id: storedFile.fileId,
          file_unique_id: storedFile.fileUniqueId,
          file_name: storedFile.filename,
          mime_type: storedFile.mimeType,
          file_size: storedFile.bytes.byteLength,
        }
      } else if (message.attachment.kind === "voice") {
        out.voice = {
          file_id: storedFile.fileId,
          file_unique_id: storedFile.fileUniqueId,
          duration: 3,
          mime_type: storedFile.mimeType,
          file_size: storedFile.bytes.byteLength,
        }
      } else if (message.attachment.kind === "audio") {
        out.audio = {
          file_id: storedFile.fileId,
          file_unique_id: storedFile.fileUniqueId,
          duration: 5,
          file_name: storedFile.filename,
          mime_type: storedFile.mimeType,
          file_size: storedFile.bytes.byteLength,
        }
      } else if (message.attachment.kind === "video") {
        out.video = {
          file_id: storedFile.fileId,
          file_unique_id: storedFile.fileUniqueId,
          width: 640,
          height: 360,
          duration: 5,
          file_name: storedFile.filename,
          mime_type: storedFile.mimeType,
          file_size: storedFile.bytes.byteLength,
        }
      }
    }
    const entities: Array<Json> = []
    const bodyText = message.caption ?? message.text
    const mentionTag = `@${bot.username}`
    const mentionOffset = bodyText
      .toLowerCase()
      .indexOf(mentionTag.toLowerCase())
    if (mentionOffset >= 0) {
      entities.push({
        type: "mention",
        offset: mentionOffset,
        length: mentionTag.length,
      })
    }
    if (bodyText.startsWith("/")) {
      const cmdEnd = bodyText.search(/\s/u)
      entities.push({
        type: "bot_command",
        offset: 0,
        length: cmdEnd < 0 ? bodyText.length : cmdEnd,
      })
    }
    if (entities.length > 0) {
      if (message.attachment === null) out.entities = entities
      else out.caption_entities = entities
    }
    if (replyTarget !== undefined) {
      out.reply_to_message = messageJson(bot, chat, replyTarget, false)
    }
    if (message.replyMarkup !== null) out.reply_markup = message.replyMarkup
    return out
  }

  const flushWaiter = (bot: TelegramBot) => {
    const waiter = bot.waiter
    if (waiter === null || bot.updates.length === 0) return
    bot.waiter = null
    clearTimeout(waiter.timer)
    const batch = bot.updates
      .slice(0, waiter.limit)
      .map((update) => update.payload)
    telegramOk(waiter.response, batch)
  }

  const cancelWaiter = (
    bot: TelegramBot,
    errorCode: number,
    description: string,
  ) => {
    const waiter = bot.waiter
    if (waiter === null) return
    bot.waiter = null
    clearTimeout(waiter.timer)
    telegramErr(waiter.response, errorCode, description)
  }

  const answerMethod = (
    bot: TelegramBot,
    method: string,
    request: IncomingMessage,
    response: ServerResponse,
    raw: Buffer,
    query: URLSearchParams,
  ) => {
    if (apiCut) {
      telegramErr(response, 503, "Service Unavailable: Telegram API cut")
      return
    }
    const { fields, files: uploadedFiles } = parseRequestPayload(
      request,
      raw,
      query,
    )

    switch (method) {
      case "getMe":
        return telegramOk(response, {
          id: bot.id,
          is_bot: true,
          first_name: bot.firstName,
          username: bot.username,
          can_join_groups: true,
          can_read_all_group_messages: false,
          supports_inline_queries: false,
        })

      case "deleteWebhook":
        return telegramOk(response, true)

      case "setMyCommands": {
        const decoded = decodeCommands(jsonField(fields, "commands"))
        if (Option.isSome(decoded)) {
          bot.commands = [...decoded.value]
        }
        return telegramOk(response, true)
      }

      case "getUpdates": {
        const offset = numberField(fields, "offset")
        if (offset !== undefined) {
          while (
            bot.updates.length > 0 &&
            (bot.updates[0]?.updateId ?? 0) < offset
          ) {
            bot.updates.shift()
          }
        }
        const limit = Math.min(
          100,
          Math.max(1, numberField(fields, "limit") ?? 100),
        )
        const timeout = Math.min(
          MAX_LONG_POLL_SECONDS,
          Math.max(0, numberField(fields, "timeout") ?? 0),
        )
        if (bot.waiter !== null) {
          cancelWaiter(
            bot,
            409,
            "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running",
          )
        }
        if (bot.updates.length > 0 || timeout === 0) {
          const batch = bot.updates
            .slice(0, limit)
            .map((update) => update.payload)
          return telegramOk(response, batch)
        }
        const timer = setTimeout(() => {
          if (bot.waiter?.response === response) {
            bot.waiter = null
            telegramOk(response, [])
          }
        }, timeout * 1_000)
        bot.waiter = { response, timer, limit }
        response.once("close", () => {
          if (!response.writableEnded && bot.waiter?.response === response) {
            clearTimeout(bot.waiter.timer)
            bot.waiter = null
          }
        })
        return
      }

      case "sendMessage": {
        const chatId = numberField(fields, "chat_id")
        const text = stringField(fields, "text")
        if (chatId === undefined || text === undefined)
          return telegramErr(
            response,
            400,
            "Bad Request: chat_id and text are required",
          )
        const chat = ensureChat({ bot, chatId })
        const replyParams = toJsonObject(fields.reply_parameters)
        const replyTo =
          numberField(replyParams, "message_id") ??
          numberField(fields, "reply_to_message_id") ??
          null
        const message: TelegramMessage = {
          messageId: nextId("tg-msg"),
          chatId: chat.id,
          fromId: bot.id,
          date: Math.floor(Date.now() / 1000),
          threadId: numberField(fields, "message_thread_id") ?? null,
          replyToMessageId: replyTo,
          text,
          caption: null,
          richMarkdown: null,
          replyMarkup: jsonField(fields, "reply_markup"),
          attachment: null,
          reactions: [],
        }
        chat.messages.push(message)
        return telegramOk(response, messageJson(bot, chat, message))
      }

      case "editMessageText": {
        const chatId = numberField(fields, "chat_id")
        const messageId = numberField(fields, "message_id")
        const text = stringField(fields, "text")
        if (
          chatId === undefined ||
          messageId === undefined ||
          text === undefined
        )
          return telegramErr(
            response,
            400,
            "Bad Request: chat_id, message_id and text are required",
          )
        const chat = bot.chats.get(chatId)
        const target = chat?.messages.find((m) => m.messageId === messageId)
        if (chat === undefined || target === undefined)
          return telegramErr(
            response,
            400,
            "Bad Request: message to edit not found",
          )
        target.text = text
        const markup = jsonField(fields, "reply_markup")
        if (markup !== null) target.replyMarkup = markup
        return telegramOk(response, messageJson(bot, chat, target))
      }

      case "sendPhoto":
      case "sendDocument": {
        const chatId = numberField(fields, "chat_id")
        if (chatId === undefined)
          return telegramErr(response, 400, "Bad Request: chat_id is required")
        const chat = ensureChat({ bot, chatId })
        const kind = method === "sendPhoto" ? "photo" : "document"
        const part = uploadedFiles.get(kind)
        const fileId = `tg_file_${nextId("tg-file")}`
        const filename =
          part?.filename ?? `${fileId}.${kind === "photo" ? "jpg" : "bin"}`
        const filePath = `${kind}s/${fileId}_${filename}`
        files.set(fileId, {
          fileId,
          fileUniqueId: `uniq_${fileId}`,
          botName: bot.name,
          filePath,
          filename,
          mimeType:
            part?.contentType ??
            (kind === "photo" ? "image/jpeg" : "application/octet-stream"),
          bytes: part === undefined ? Buffer.alloc(0) : Buffer.from(part.data),
          failFetches: 0,
        })
        const caption = stringField(fields, "caption") ?? null
        const replyParams = toJsonObject(fields.reply_parameters)
        const replyTo =
          numberField(replyParams, "message_id") ??
          numberField(fields, "reply_to_message_id") ??
          null
        const message: TelegramMessage = {
          messageId: nextId("tg-msg"),
          chatId: chat.id,
          fromId: bot.id,
          date: Math.floor(Date.now() / 1000),
          threadId: numberField(fields, "message_thread_id") ?? null,
          replyToMessageId: replyTo,
          text: caption ?? "",
          caption,
          richMarkdown: null,
          replyMarkup: jsonField(fields, "reply_markup"),
          attachment: { kind, fileId },
          reactions: [],
        }
        chat.messages.push(message)
        return telegramOk(response, messageJson(bot, chat, message))
      }

      case "sendChatAction": {
        const chatId = numberField(fields, "chat_id")
        const action = stringField(fields, "action") ?? "typing"
        if (chatId === undefined)
          return telegramErr(response, 400, "Bad Request: chat_id is required")
        const chat = ensureChat({ bot, chatId })
        chat.chatActions.push(action)
        return telegramOk(response, true)
      }

      case "setMessageReaction": {
        const chatId = numberField(fields, "chat_id")
        const messageId = numberField(fields, "message_id")
        if (chatId === undefined || messageId === undefined)
          return telegramErr(
            response,
            400,
            "Bad Request: chat_id and message_id are required",
          )
        const target = bot.chats
          .get(chatId)
          ?.messages.find((m) => m.messageId === messageId)
        if (target === undefined)
          return telegramErr(response, 400, "Bad Request: message not found")
        const decoded = decodeReactionList(jsonField(fields, "reaction"))
        const emojis: Array<string> = []
        if (Option.isSome(decoded)) {
          for (const item of decoded.value) {
            if (item.emoji !== undefined) emojis.push(item.emoji)
          }
        }
        target.reactions = emojis
        return telegramOk(response, true)
      }

      case "answerCallbackQuery": {
        const callbackQueryId = stringField(fields, "callback_query_id")
        if (callbackQueryId === undefined)
          return telegramErr(
            response,
            400,
            "Bad Request: callback_query_id is required",
          )
        bot.callbackAnswers.push({
          callbackQueryId,
          text: stringField(fields, "text") ?? null,
          showAlert: fields.show_alert === true || fields.show_alert === "true",
        })
        return telegramOk(response, true)
      }

      case "getFile": {
        const fileId = stringField(fields, "file_id")
        const stored = fileId === undefined ? undefined : files.get(fileId)
        if (stored === undefined || stored.botName !== bot.name)
          return telegramErr(response, 400, "Bad Request: invalid file_id")
        return telegramOk(response, {
          file_id: stored.fileId,
          file_unique_id: stored.fileUniqueId,
          file_size: stored.bytes.byteLength,
          file_path: stored.filePath,
        })
      }

      case "sendRichMessage": {
        if (!richMessagesEnabled)
          return telegramErr(response, 400, "Bad Request: method not found")
        const chatId = numberField(fields, "chat_id")
        const rich = toJsonObject(fields.rich_message)
        const markdown = stringField(rich, "markdown")
        if (chatId === undefined || markdown === undefined)
          return telegramErr(
            response,
            400,
            "Bad Request: chat_id and rich_message.markdown are required",
          )
        const chat = ensureChat({ bot, chatId })
        const replyParams = toJsonObject(fields.reply_parameters)
        const message: TelegramMessage = {
          messageId: nextId("tg-msg"),
          chatId: chat.id,
          fromId: bot.id,
          date: Math.floor(Date.now() / 1000),
          threadId: numberField(fields, "message_thread_id") ?? null,
          replyToMessageId: numberField(replyParams, "message_id") ?? null,
          text: markdown,
          caption: null,
          richMarkdown: markdown,
          replyMarkup: null,
          attachment: null,
          reactions: [],
        }
        chat.messages.push(message)
        return telegramOk(response, messageJson(bot, chat, message))
      }

      case "sendRichMessageDraft": {
        if (!richMessagesEnabled)
          return telegramErr(response, 400, "Bad Request: method not found")
        const chatId = numberField(fields, "chat_id")
        const draftId = numberField(fields, "draft_id")
        const rich = toJsonObject(fields.rich_message)
        const markdown = stringField(rich, "markdown")
        if (
          chatId === undefined ||
          draftId === undefined ||
          markdown === undefined
        )
          return telegramErr(
            response,
            400,
            "Bad Request: chat_id, draft_id and rich_message.markdown are required",
          )
        const chat = ensureChat({ bot, chatId })
        chat.drafts.push({
          draftId,
          threadId: numberField(fields, "message_thread_id") ?? null,
          markdown,
        })
        return telegramOk(response, true)
      }

      default:
        return telegramErr(response, 404, `Not Found: unknown method ${method}`)
    }
  }

  const pickBot = (name: string | undefined) => {
    if (name !== undefined) {
      const found = bots.get(name)
      return found === undefined
        ? driverError(
            "invalid_input",
            `The Telegram stand-in knows no bot named ${name}; a bot is known once its token reaches the stand-in.`,
          )
        : Effect.succeed(found)
    }
    const known = [...bots.values()]
    return known.length === 1 && known[0] !== undefined
      ? Effect.succeed(known[0])
      : driverError(
          "invalid_input",
          `The Telegram stand-in knows ${known.length} bots; name the bot with bot.`,
        )
  }

  const state = () => ({
    bots: [...bots.values()].map((bot) => ({
      id: bot.id,
      name: bot.name,
      username: bot.username,
      polling: bot.waiter !== null,
      pendingUpdates: bot.updates.length,
      commands: bot.commands,
      chats: [...bot.chats.values()].map((chat) => ({
        id: chat.id,
        type: chat.type,
        title: chat.title,
        chatActions: chat.chatActions,
        drafts: chat.drafts,
        messages: chat.messages.map((m) => ({
          messageId: m.messageId,
          fromId: m.fromId,
          threadId: m.threadId,
          replyToMessageId: m.replyToMessageId,
          text: m.text,
          caption: m.caption,
          richMarkdown: m.richMarkdown,
          replyMarkup: m.replyMarkup,
          attachment: m.attachment,
          reactions: m.reactions,
        })),
      })),
      callbackAnswers: bot.callbackAnswers,
    })),
    files: [...files.values()].map((file) => ({
      fileId: file.fileId,
      bot: file.botName,
      filename: file.filename,
      mimeType: file.mimeType,
      size: file.bytes.byteLength,
    })),
    api: apiCut ? "cut" : "open",
    richMessages: richMessagesEnabled,
  })

  return {
    recordedPath: (rawUrl: string | undefined) => {
      const parsed = new URL(rawUrl ?? "/", "https://api.telegram.org")
      const methodMatch = BOT_METHOD_PATH.exec(parsed.pathname)
      if (methodMatch !== null) {
        const parsedToken = parseToken(methodMatch[1] ?? "")
        const label =
          parsedToken === undefined ? "unrecognised" : parsedToken.name
        return `/bot<${label}>/${methodMatch[2]}${parsed.search}`
      }
      const fileMatch = FILE_DOWNLOAD_PATH.exec(parsed.pathname)
      if (fileMatch !== null) {
        const parsedToken = parseToken(fileMatch[1] ?? "")
        const label =
          parsedToken === undefined ? "unrecognised" : parsedToken.name
        return `/file/bot<${label}>/${fileMatch[2]}${parsed.search}`
      }
      return `${parsed.pathname}${parsed.search}`
    },
    answer: (served: {
      readonly request: IncomingMessage
      readonly response: ServerResponse
      readonly body: Buffer
    }) => {
      const url = new URL(served.request.url ?? "/", "https://api.telegram.org")
      const fileMatch = FILE_DOWNLOAD_PATH.exec(url.pathname)
      if ((served.request.method ?? "GET") === "GET" && fileMatch !== null) {
        const parsedToken = parseToken(fileMatch[1] ?? "")
        if (parsedToken === undefined)
          return telegramErr(served.response, 401, "Unauthorized")
        const filePath = decodeURIComponent(fileMatch[2] ?? "")
        const stored = [...files.values()].find(
          (candidate) =>
            candidate.botName === parsedToken.name &&
            candidate.filePath === filePath,
        )
        if (stored === undefined)
          return telegramErr(served.response, 404, "Not Found")
        if (stored.failFetches > 0) {
          stored.failFetches -= 1
          return telegramErr(
            served.response,
            503,
            "File temporarily unavailable",
          )
        }
        served.response.writeHead(200, { "content-type": stored.mimeType })
        served.response.end(stored.bytes)
        return
      }
      const methodMatch = BOT_METHOD_PATH.exec(url.pathname)
      if (methodMatch !== null) {
        const parsedToken = parseToken(methodMatch[1] ?? "")
        if (parsedToken === undefined)
          return telegramErr(served.response, 401, "Unauthorized")
        const bot = ensureBot(parsedToken.id, parsedToken.name)
        answerMethod(
          bot,
          methodMatch[2] ?? "",
          served.request,
          served.response,
          served.body,
          url.searchParams,
        )
        return
      }
      telegramErr(served.response, 404, "Not Found")
    },
    control: (input: TelegramControl) =>
      Effect.gen(function* () {
        if (input.richMessages !== undefined)
          richMessagesEnabled = input.richMessages
        if (input.api === "cut") {
          apiCut = true
          for (const bot of bots.values())
            cancelWaiter(bot, 503, "Service Unavailable: Telegram API cut")
        } else if (input.api === "restored") {
          apiCut = false
        }

        let updateId: number | null = null
        let chatId: number | null = null
        let messageId: number | null = null

        if (input.message !== undefined) {
          const msg = input.message
          const bot = yield* pickBot(msg.bot)
          const fromId = parseId(msg.from)
          if (fromId === undefined)
            return yield* driverError(
              "invalid_input",
              "Telegram from must be an integer user id.",
            )
          const resolvedChatId =
            msg.chatId === undefined ? fromId : parseId(msg.chatId)
          if (resolvedChatId === undefined)
            return yield* driverError(
              "invalid_input",
              "Telegram chatId must be an integer.",
            )
          const user = ensureUser(bot, fromId, msg.username, msg.firstName)
          const chat = ensureChat({
            bot,
            chatId: resolvedChatId,
            type: msg.chatType,
            title: msg.chatTitle,
            user,
          })

          let attachment: TelegramMessage["attachment"] = null
          const firstAttachment = msg.attachments?.[0]
          if (firstAttachment !== undefined) {
            const fileId = `tg_file_${nextId("tg-file")}`
            const bytes =
              firstAttachment.dataBase64 === undefined
                ? Buffer.from(firstAttachment.text ?? "", "utf8")
                : Buffer.from(firstAttachment.dataBase64, "base64")
            files.set(fileId, {
              fileId,
              fileUniqueId: `uniq_${fileId}`,
              botName: bot.name,
              filePath: `${firstAttachment.kind}s/${fileId}_${firstAttachment.filename}`,
              filename: firstAttachment.filename,
              mimeType: firstAttachment.mimeType,
              bytes,
              failFetches: firstAttachment.failFetches ?? 0,
            })
            attachment = { kind: firstAttachment.kind, fileId }
          }

          messageId = nextId("tg-msg")
          chatId = chat.id
          const stored: TelegramMessage = {
            messageId,
            chatId: chat.id,
            fromId: user.id,
            date: Math.floor(Date.now() / 1000),
            threadId: msg.threadId ?? null,
            replyToMessageId: msg.replyToMessageId ?? null,
            text: msg.text ?? "",
            caption:
              attachment !== null && msg.text !== undefined ? msg.text : null,
            richMarkdown: null,
            replyMarkup: null,
            attachment,
            reactions: [],
          }
          chat.messages.push(stored)

          if (msg.pushed !== false) {
            updateId = nextId("tg-update")
            bot.updates.push({
              updateId,
              payload: {
                update_id: updateId,
                message: messageJson(bot, chat, stored),
              },
            })
            flushWaiter(bot)
          }
        }

        if (input.callback !== undefined) {
          const cb = input.callback
          const bot = yield* pickBot(cb.bot)
          const fromId = parseId(cb.from)
          const resolvedChatId = parseId(cb.chatId)
          if (fromId === undefined || resolvedChatId === undefined)
            return yield* driverError(
              "invalid_input",
              "Telegram callback from and chatId must be integers.",
            )
          const user = ensureUser(bot, fromId, cb.username, cb.firstName)
          const chat = bot.chats.get(resolvedChatId)
          const target = chat?.messages.find(
            (m) => m.messageId === cb.messageId,
          )
          if (chat === undefined || target === undefined)
            return yield* driverError(
              "invalid_input",
              `The Telegram stand-in knows no message ${cb.messageId} in chat ${resolvedChatId}.`,
            )
          chatId = chat.id
          messageId = target.messageId
          updateId = nextId("tg-update")
          bot.updates.push({
            updateId,
            payload: {
              update_id: updateId,
              callback_query: {
                id: `cb_${nextId("tg-cb")}`,
                from: userJson(user),
                message: messageJson(bot, chat, target),
                chat_instance: String(chat.id),
                data: cb.data,
              },
            },
          })
          flushWaiter(bot)
        }

        return {
          updateId,
          chatId,
          messageId,
          state: state(),
        }
      }),
  }
}
