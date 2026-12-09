import { createHash, randomBytes, randomUUID } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Duplex } from "node:stream"
import { Effect, Option, Predicate, Schema } from "effect"
import {
  driverError,
  SLACK_SITES,
  type SlackControl,
} from "#environment-driver/contracts"
import {
  upgradeToWebSocket,
  type WebSocketPeer,
} from "#environment-driver/websocket-frames"

const BOT_TOKEN = /^xoxb-outer-fake-slack-([a-z0-9][a-z0-9-]*)$/u
const APP_TOKEN = /^xapp-outer-fake-slack-([a-z0-9][a-z0-9-]*)$/u
const USER_TOKEN = /^xoxp-outer-fake-slack-([a-z0-9][a-z0-9-]*)$/u
const OAUTH_CLIENT_ID = /^outer-fake-slack-client-([a-z0-9][a-z0-9-]*)$/u
const OAUTH_CLIENT_SECRET_PREFIX = "outer-fake-slack-secret-"
const OAUTH_ACCESS_PREFIX = "xoxp-outer-fake-slack-oauth-"
const OAUTH_REFRESH_PREFIX = "xoxe-outer-fake-slack-refresh-"

const MCP_HOST = "mcp.slack.com"
const SLACK_HOST = "slack.com"
const MCP_PATH = "/mcp"
const RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`
const RESOURCE_METADATA_ROOT = "/.well-known/oauth-protected-resource"
const AUTH_SERVER_METADATA_PATH = "/.well-known/oauth-authorization-server"
const AUTHORIZE_PATH = "/oauth/v2_user/authorize"
const TOKEN_PATH = "/api/oauth.v2.user.access"
const SOCKET_PATH = "/socket"
const FILE_DOWNLOAD_PATH = /^\/files\/([^/]+)$/u
const FILE_UPLOAD_PATH = /^\/uploads\/([^/]+)$/u
const API_PATH = /^\/api\/([a-z0-9_.]+)$/iu

const MCP_PROTOCOL_VERSION = "2025-06-18"
const CODE_LIFETIME_MS = 10 * 60_000
const DEFAULT_ACCESS_SECONDS = 3_600
const CLOSE_GOING_AWAY = 1001
const CLOSE_TRY_AGAIN = 1013
const CLOSE_UNAUTHORIZED = 4001

const SLACK_OAUTH_SCOPES = [
  "channels:history",
  "channels:read",
  "channels:write",
  "chat:write",
  "files:read",
  "files:write",
  "groups:history",
  "groups:read",
  "im:history",
  "im:read",
  "mpim:history",
  "mpim:read",
  "reactions:read",
  "reactions:write",
  "search:read.public",
  "search:read.private",
  "search:read.im",
  "users:read",
] as const

const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)
const decodeJsonObject = Schema.decodeUnknownOption(JsonObjectSchema)
const decodeJsonStringObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonObjectSchema),
)
const decodeJsonString = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

const SocketAckSchema = Schema.Struct({
  envelope_id: Schema.String,
})
const decodeSocketAck = Schema.decodeUnknownOption(
  Schema.fromJsonString(SocketAckSchema),
)

const JsonRpcIdSchema = Schema.Union([Schema.String, Schema.Number])
const JsonRpcMessageSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.NullOr(JsonRpcIdSchema)),
  method: Schema.optional(Schema.String),
  params: Schema.optional(JsonObjectSchema),
})
const decodeJsonRpc = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonRpcMessageSchema),
)

const McpToolCallSchema = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(JsonObjectSchema),
})
const decodeMcpToolCall = Schema.decodeUnknownOption(McpToolCallSchema)

const CanvasDocumentSchema = Schema.Struct({
  markdown: Schema.String,
})
const decodeCanvasDocument = Schema.decodeUnknownOption(CanvasDocumentSchema)

const CanvasChangeListSchema = Schema.Array(
  Schema.Struct({
    operation: Schema.optional(Schema.String),
    document_content: Schema.optional(CanvasDocumentSchema),
  }),
)
const decodeCanvasChanges = Schema.decodeUnknownOption(CanvasChangeListSchema)

const CompleteFilesSchema = Schema.Array(
  Schema.Struct({
    id: Schema.String,
  }),
)
const decodeCompleteFiles = Schema.decodeUnknownOption(CompleteFilesSchema)

type Json = typeof Schema.Json.Type
type JsonObject = Record<string, Json>

type SlackUser = {
  readonly id: string
  name: string
  realName: string
  displayName: string
}

type SlackFile = {
  readonly id: string
  readonly appName: string
  readonly name: string
  readonly mimetype: string
  readonly size: number
  bytes: Buffer
  uploaded: boolean
  failFetches: number
}

type SlackMessage = {
  readonly ts: string
  readonly channel: string
  readonly user: string | null
  readonly botId: string | null
  text: string
  blocks: Json | null
  readonly threadTs: string | null
  readonly files: Array<string>
  reactions: Array<{ readonly name: string; readonly users: Array<string> }>
  deleted: boolean
}

type SlackEphemeral = {
  readonly ts: string
  readonly channel: string
  readonly user: string
  readonly text: string
  readonly threadTs: string | null
}

type SlackChannel = {
  readonly id: string
  name: string | null
  readonly isIm: boolean
  readonly isMpim: boolean
  readonly isPrivate: boolean
  readonly user: string | null
  joined: boolean
  typingStatus: Map<string, string>
  readonly messages: Array<SlackMessage>
  readonly ephemerals: Array<SlackEphemeral>
}

type SlackCanvas = {
  readonly id: string
  title: string | null
  readonly channelId: string | null
  markdown: string
  deleted: boolean
}

type SlackApp = {
  readonly name: string
  readonly teamId: string
  readonly appId: string
  readonly botId: string
  readonly botUserId: string
  readonly users: Map<string, SlackUser>
  readonly channels: Map<string, SlackChannel>
  readonly canvases: Map<string, SlackCanvas>
  readonly ackedEnvelopes: Array<string>
}

type OAuthCode = {
  readonly code: string
  readonly clientName: string
  readonly clientId: string
  readonly redirectUri: string
  readonly codeChallenge: string
  readonly userId: string
  readonly userName: string
  readonly scopes: ReadonlyArray<string>
  readonly expiresAt: number
}

type OAuthAccessToken = {
  readonly token: string
  readonly clientName: string
  readonly userId: string
  readonly userName: string
  readonly scopes: ReadonlyArray<string>
  expiresAt: number
}

type OAuthRefreshToken = {
  readonly token: string
  readonly clientName: string
  readonly userId: string
  readonly userName: string
  readonly scopes: ReadonlyArray<string>
}

type OAuthConsentRecord = {
  readonly client: string
  readonly userId: string
  readonly userName: string
  readonly requestedScopes: ReadonlyArray<string>
  readonly grantedScopes: ReadonlyArray<string>
}

type Reply = {
  readonly status: number
  readonly body: string | Buffer
  readonly contentType: string
  readonly headers?: Readonly<Record<string, string>>
}

type SlackMcpTool = {
  readonly name: string
  readonly description: string
  readonly scope: string
  readonly inputSchema: Json
  readonly annotations: Json
}

const SLACK_MCP_TOOLS: ReadonlyArray<SlackMcpTool> = [
  {
    name: "slack_list_channels",
    description: "List Slack channels in the workspace.",
    scope: "channels:read",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "slack_read_channel",
    description: "Read recent messages from a Slack channel.",
    scope: "channels:history",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string" },
        limit: { type: "integer" },
      },
      required: ["channel_id"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "slack_read_thread",
    description: "Read replies in a Slack thread.",
    scope: "channels:history",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string" },
        message_ts: { type: "string" },
      },
      required: ["channel_id", "message_ts"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "slack_search_public",
    description: "Search messages across public Slack channels.",
    scope: "search:read.public",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "slack_send_message",
    description: "Send a message to a Slack channel or thread as the user.",
    scope: "chat:write",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string" },
        text: { type: "string" },
        thread_ts: { type: "string" },
      },
      required: ["channel_id", "text"],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
  },
]

export function isSlackSite(hostname: string) {
  return SLACK_SITES.some((site) => site === hostname)
}

function stableTag(prefix: string, seed: string) {
  return `${prefix}${createHash("sha256")
    .update(seed)
    .digest("hex")
    .slice(0, 10)
    .toUpperCase()}`
}

function bearerOf(authorization: string | undefined) {
  const [scheme = "", value = ""] = (authorization ?? "")
    .trim()
    .split(/\s+/u, 2)
  return scheme.toLowerCase() === "bearer" ? value : ""
}

function basicOf(authorization: string | undefined) {
  const [scheme = "", value = ""] = (authorization ?? "")
    .trim()
    .split(/\s+/u, 2)
  if (scheme.toLowerCase() !== "basic" || value.length === 0) return undefined
  const decoded = Buffer.from(value, "base64").toString("utf8")
  const split = decoded.indexOf(":")
  if (split < 0) return undefined
  return {
    clientId: decoded.slice(0, split),
    clientSecret: decoded.slice(split + 1),
  }
}

function s256Challenge(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url")
}

function jsonReply(
  status: number,
  body: Json,
  headers?: Readonly<Record<string, string>>,
): Reply {
  const base: Reply = {
    status,
    body: JSON.stringify(body),
    contentType: "application/json; charset=utf-8",
  }
  return headers === undefined ? base : { ...base, headers }
}

function slackOk(body: Readonly<Record<string, Json>> = {}) {
  return jsonReply(200, { ok: true, ...body })
}

function slackErr(error: string, status = 200) {
  return jsonReply(status, { ok: false, error })
}

function htmlError(status: number, title: string, detail: string): Reply {
  return {
    status,
    body: `<!doctype html><html><head><title>${title}</title></head><body><p>${detail}</p></body></html>`,
    contentType: "text/html; charset=utf-8",
  }
}

function parseApiParams(request: IncomingMessage, raw: Buffer) {
  const contentType = request.headers["content-type"] ?? ""
  const text = raw.toString("utf8")
  if (contentType.includes("application/json")) {
    return Option.getOrElse(
      decodeJsonStringObject(text),
      (): JsonObject => ({}),
    )
  }
  const out: JsonObject = Object.fromEntries(
    new URLSearchParams(text).entries(),
  )
  return out
}

function stringParam(params: JsonObject, key: string) {
  const value = params[key]
  return Predicate.isString(value) && value.length > 0 ? value : undefined
}

function numberParam(params: JsonObject, key: string) {
  const value = params[key]
  if (Predicate.isNumber(value) && Number.isFinite(value)) return value
  if (Predicate.isString(value) && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function jsonParam(params: JsonObject, key: string): Json | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  if (Predicate.isString(value)) {
    return Option.getOrElse(decodeJsonString(value), () => value)
  }
  return value
}

function clientNameOf(clientId: string, clientSecret: string) {
  const name = OAUTH_CLIENT_ID.exec(clientId)?.[1]
  if (name === undefined) return undefined
  return clientSecret === `${OAUTH_CLIENT_SECRET_PREFIX}${name}`
    ? name
    : undefined
}

export function makeSlackSite() {
  const apps = new Map<string, SlackApp>()
  const files = new Map<string, SlackFile>()
  const tickets = new Map<string, string>()
  const socketPeers = new Map<WebSocketPeer, string>()
  const oauthCodes = new Map<string, OAuthCode>()
  const oauthAccess = new Map<string, OAuthAccessToken>()
  const oauthRefresh = new Map<string, OAuthRefreshToken>()
  const oauthConsents: Array<OAuthConsentRecord> = []
  const counters = new Map<string, number>()

  let socketCut = false
  let rateLimitRemaining = 0
  let typingUnavailable = false
  let oauthAccessSeconds = DEFAULT_ACCESS_SECONDS
  let oauthRefuseRefresh = false
  let nextSignInAs: string | undefined
  let nextUntick: ReadonlyArray<string> = []
  let oauthIssuedAccess = 0
  let oauthIssuedRefresh = 0

  const nextNumber = (key: string) => {
    const next = (counters.get(key) ?? 0) + 1
    counters.set(key, next)
    return next
  }

  const nextTs = () => {
    const seq = nextNumber("ts")
    const epoch = Math.floor(Date.now() / 1000)
    return `${epoch}.${String(seq).padStart(6, "0")}`
  }

  const ensureApp = (name: string): SlackApp => {
    const existing = apps.get(name)
    if (existing !== undefined) return existing
    const botUserId = stableTag("U", `bot:${name}`)
    const app: SlackApp = {
      name,
      teamId: stableTag("T", `team:${name}`),
      appId: stableTag("A", `app:${name}`),
      botId: stableTag("B", `botid:${name}`),
      botUserId,
      users: new Map([
        [
          botUserId,
          {
            id: botUserId,
            name: `outer-${name}`,
            realName: `Outer ${name}`,
            displayName: `outer-${name}`,
          },
        ],
      ]),
      channels: new Map(),
      canvases: new Map(),
      ackedEnvelopes: [],
    }
    apps.set(name, app)
    return app
  }

  const ensureUser = (app: SlackApp, userId: string, username?: string) => {
    const existing = app.users.get(userId)
    if (existing !== undefined) {
      if (username !== undefined) {
        existing.name = username
        existing.realName = username
        existing.displayName = username
      }
      return existing
    }
    const label = username ?? userId
    const user: SlackUser = {
      id: userId,
      name: label,
      realName: label,
      displayName: label,
    }
    app.users.set(userId, user)
    return user
  }

  const inferChannelType = (
    channelId: string,
    explicit?: "im" | "channel" | "group" | "mpim",
  ) => {
    if (explicit !== undefined) return explicit
    if (channelId.startsWith("D")) return "im"
    if (channelId.startsWith("G")) return "group"
    return "channel"
  }

  const ensureChannel = (input: {
    readonly app: SlackApp
    readonly channelId: string
    readonly channelType?: "im" | "channel" | "group" | "mpim"
    readonly channelName?: string
    readonly dmUserId?: string
  }) => {
    const existing = input.app.channels.get(input.channelId)
    if (existing !== undefined) {
      if (input.channelName !== undefined) existing.name = input.channelName
      return existing
    }
    const kind = inferChannelType(input.channelId, input.channelType)
    const channel: SlackChannel = {
      id: input.channelId,
      name:
        kind === "im"
          ? null
          : (input.channelName ?? input.channelId.toLowerCase()),
      isIm: kind === "im",
      isMpim: kind === "mpim",
      isPrivate: kind === "group" || kind === "mpim",
      user: kind === "im" ? (input.dmUserId ?? null) : null,
      joined: kind === "im",
      typingStatus: new Map(),
      messages: [],
      ephemerals: [],
    }
    input.app.channels.set(input.channelId, channel)
    return channel
  }

  const dmChannelFor = (app: SlackApp, userId: string) => {
    for (const channel of app.channels.values()) {
      if (channel.isIm && channel.user === userId) return channel
    }
    return ensureChannel({
      app,
      channelId: stableTag("D", `${app.name}:${userId}`),
      channelType: "im",
      dmUserId: userId,
    })
  }

  const fileJson = (file: SlackFile, origin: string) => ({
    id: file.id,
    name: file.name,
    title: file.name,
    mimetype: file.mimetype,
    size: file.bytes.byteLength,
    url_private: `${origin}/files/${file.id}`,
    url_private_download: `${origin}/files/${file.id}`,
  })

  type SlackMessageWire = {
    type: "message"
    ts: string
    text: string
    user?: string
    bot_id?: string
    blocks?: Json
    thread_ts?: string
    files?: Array<ReturnType<typeof fileJson>>
  }

  const messageJson = (message: SlackMessage, origin: string) => {
    const attached = message.files
      .map((id) => files.get(id))
      .filter((entry): entry is SlackFile => entry !== undefined)
      .map((file) => fileJson(file, origin))
    const out: SlackMessageWire = {
      type: "message",
      ts: message.ts,
      text: message.text,
    }
    if (message.user !== null) out.user = message.user
    if (message.botId !== null) out.bot_id = message.botId
    if (message.blocks !== null) out.blocks = message.blocks
    if (message.threadTs !== null) out.thread_ts = message.threadTs
    if (attached.length > 0) out.files = attached
    return out
  }

  const resolveBotAuth = (token: string) => {
    const bot = BOT_TOKEN.exec(token)?.[1]
    if (bot !== undefined) return { kind: "bot" as const, app: ensureApp(bot) }
    const user = USER_TOKEN.exec(token)?.[1]
    if (user !== undefined)
      return { kind: "user" as const, app: ensureApp(user) }
    return undefined
  }

  const resolveAppAuth = (token: string) => {
    const name = APP_TOKEN.exec(token)?.[1]
    return name === undefined ? undefined : ensureApp(name)
  }

  const sendToAppSockets = (appName: string, envelope: Json) => {
    if (socketCut) return 0
    const payload = JSON.stringify(envelope)
    let sent = 0
    for (const [peer, name] of socketPeers.entries()) {
      if (name === appName && peer.sendText(payload)) sent += 1
    }
    return sent
  }

  const answerApi = (
    method: string,
    request: IncomingMessage,
    raw: Buffer,
  ): Reply => {
    if (method === "oauth.v2.user.access" || method === "oauth.v2.access") {
      return answerOAuthToken(request, raw.toString("utf8"))
    }
    if (rateLimitRemaining > 0) {
      rateLimitRemaining -= 1
      return jsonReply(
        429,
        { ok: false, error: "ratelimited" },
        { "retry-after": "1" },
      )
    }
    const token = bearerOf(request.headers.authorization)
    const origin = `https://${request.headers.host ?? SLACK_HOST}`
    const params = parseApiParams(request, raw)

    if (method === "apps.connections.open") {
      const app = resolveAppAuth(token)
      if (app === undefined) return slackErr("invalid_auth")
      if (socketCut) return slackErr("service_unavailable")
      const ticket = randomBytes(16).toString("hex")
      tickets.set(ticket, app.name)
      const wsOrigin = origin.replace(/^https:/u, "wss:")
      return slackOk({ url: `${wsOrigin}${SOCKET_PATH}?ticket=${ticket}` })
    }

    const auth = resolveBotAuth(token)
    if (auth === undefined) return slackErr("invalid_auth")
    const { app } = auth

    switch (method) {
      case "auth.test": {
        type AuthTestWire = {
          url: string
          team: string
          user: string
          team_id: string
          user_id: string
          bot_id?: string
        }
        const result: AuthTestWire = {
          url: `https://${app.name}.slack.com/`,
          team: app.name,
          user:
            auth.kind === "bot" ? `outer-${app.name}` : `person-${app.name}`,
          team_id: app.teamId,
          user_id:
            auth.kind === "bot"
              ? app.botUserId
              : stableTag("U", `person:${app.name}`),
        }
        if (auth.kind === "bot") result.bot_id = app.botId
        return slackOk(result)
      }

      case "bots.info": {
        const botId = stringParam(params, "bot")
        if (botId !== app.botId) return slackErr("bot_not_found")
        return slackOk({
          bot: {
            id: app.botId,
            app_id: app.appId,
            name: `outer-${app.name}`,
            deleted: false,
          },
        })
      }

      case "users.info": {
        const userId = stringParam(params, "user")
        if (userId === undefined) return slackErr("user_not_found")
        const user = ensureUser(app, userId)
        return slackOk({
          user: {
            id: user.id,
            name: user.name,
            real_name: user.realName,
            profile: { display_name: user.displayName },
          },
        })
      }

      case "conversations.info": {
        const channelId = stringParam(params, "channel")
        if (channelId === undefined) return slackErr("channel_not_found")
        const channel = ensureChannel({ app, channelId })
        type ChannelInfoWire = {
          id: string
          is_im: boolean
          is_mpim: boolean
          is_private: boolean
          name?: string
          user?: string
        }
        const info: ChannelInfoWire = {
          id: channel.id,
          is_im: channel.isIm,
          is_mpim: channel.isMpim,
          is_private: channel.isPrivate,
        }
        if (channel.name !== null) info.name = channel.name
        if (channel.user !== null) info.user = channel.user
        return slackOk({ channel: info })
      }

      case "conversations.join": {
        const channelId = stringParam(params, "channel")
        if (channelId === undefined) return slackErr("channel_not_found")
        const channel = ensureChannel({ app, channelId })
        if (channel.isPrivate || channel.isIm)
          return slackErr("method_not_supported_for_channel_type")
        channel.joined = true
        type JoinedChannelWire = { id: string; name?: string }
        const joined: JoinedChannelWire = { id: channel.id }
        if (channel.name !== null) joined.name = channel.name
        return slackOk({ channel: joined })
      }

      case "conversations.history": {
        const channelId = stringParam(params, "channel")
        if (channelId === undefined) return slackErr("channel_not_found")
        const channel = ensureChannel({ app, channelId })
        const limit = numberParam(params, "limit") ?? 100
        const visible = channel.messages
          .filter((message) => !message.deleted)
          .slice(-limit)
          .reverse()
          .map((message) => messageJson(message, origin))
        return slackOk({ messages: visible, has_more: false })
      }

      case "conversations.replies": {
        const channelId = stringParam(params, "channel")
        const ts = stringParam(params, "ts")
        if (channelId === undefined || ts === undefined)
          return slackErr("thread_not_found")
        const channel = ensureChannel({ app, channelId })
        const limit = numberParam(params, "limit") ?? 100
        const matching = channel.messages
          .filter(
            (message) =>
              !message.deleted &&
              (message.ts === ts || message.threadTs === ts),
          )
          .slice(0, limit)
          .map((message) => messageJson(message, origin))
        return slackOk({ messages: matching, has_more: false })
      }

      case "chat.postMessage": {
        const channelId = stringParam(params, "channel")
        if (channelId === undefined) return slackErr("channel_not_found")
        const channel = ensureChannel({ app, channelId })
        const text = stringParam(params, "text") ?? ""
        const blocks = jsonParam(params, "blocks") ?? null
        const threadTs = stringParam(params, "thread_ts") ?? null
        const ts = nextTs()
        const message: SlackMessage = {
          ts,
          channel: channel.id,
          user: app.botUserId,
          botId: app.botId,
          text,
          blocks,
          threadTs,
          files: [],
          reactions: [],
          deleted: false,
        }
        channel.messages.push(message)
        return slackOk({
          channel: channel.id,
          ts,
          message: messageJson(message, origin),
        })
      }

      case "chat.postEphemeral": {
        const channelId = stringParam(params, "channel")
        const userId = stringParam(params, "user")
        if (channelId === undefined || userId === undefined)
          return slackErr("invalid_arguments")
        const channel = ensureChannel({ app, channelId })
        const ts = nextTs()
        channel.ephemerals.push({
          ts,
          channel: channel.id,
          user: userId,
          text: stringParam(params, "text") ?? "",
          threadTs: stringParam(params, "thread_ts") ?? null,
        })
        return slackOk({ message_ts: ts })
      }

      case "chat.update": {
        const channelId = stringParam(params, "channel")
        const ts = stringParam(params, "ts")
        if (channelId === undefined || ts === undefined)
          return slackErr("message_not_found")
        const channel = app.channels.get(channelId)
        const target = channel?.messages.find(
          (message) => message.ts === ts && !message.deleted,
        )
        if (target === undefined) return slackErr("message_not_found")
        const text = stringParam(params, "text")
        if (text !== undefined) target.text = text
        const blocks = jsonParam(params, "blocks")
        if (blocks !== undefined) target.blocks = blocks
        return slackOk({
          channel: channelId,
          ts,
          text: target.text,
          message: messageJson(target, origin),
        })
      }

      case "chat.delete": {
        const channelId = stringParam(params, "channel")
        const ts = stringParam(params, "ts")
        if (channelId === undefined || ts === undefined)
          return slackErr("message_not_found")
        const channel = app.channels.get(channelId)
        const target = channel?.messages.find(
          (message) => message.ts === ts && !message.deleted,
        )
        if (target === undefined) return slackErr("message_not_found")
        target.deleted = true
        return slackOk({ channel: channelId, ts })
      }

      case "reactions.add": {
        const channelId = stringParam(params, "channel")
        const ts = stringParam(params, "timestamp")
        const name = stringParam(params, "name")
        if (channelId === undefined || ts === undefined || name === undefined)
          return slackErr("invalid_arguments")
        const target = app.channels
          .get(channelId)
          ?.messages.find((message) => message.ts === ts && !message.deleted)
        if (target === undefined) return slackErr("message_not_found")
        const existing = target.reactions.find((item) => item.name === name)
        if (existing !== undefined) {
          if (existing.users.includes(app.botUserId))
            return slackErr("already_reacted")
          existing.users.push(app.botUserId)
        } else {
          target.reactions.push({ name, users: [app.botUserId] })
        }
        return slackOk()
      }

      case "reactions.remove": {
        const channelId = stringParam(params, "channel")
        const ts = stringParam(params, "timestamp")
        const name = stringParam(params, "name")
        if (channelId === undefined || ts === undefined || name === undefined)
          return slackErr("invalid_arguments")
        const target = app.channels
          .get(channelId)
          ?.messages.find((message) => message.ts === ts && !message.deleted)
        if (target === undefined) return slackErr("message_not_found")
        const existing = target.reactions.find((item) => item.name === name)
        if (existing === undefined || !existing.users.includes(app.botUserId))
          return slackErr("no_reaction")
        const remaining = existing.users.filter((id) => id !== app.botUserId)
        target.reactions =
          remaining.length === 0
            ? target.reactions.filter((item) => item.name !== name)
            : target.reactions.map((item) =>
                item.name === name ? { name, users: remaining } : item,
              )
        return slackOk()
      }

      case "assistant.threads.setStatus": {
        if (typingUnavailable) return slackErr("missing_scope")
        const channelId = stringParam(params, "channel_id")
        const threadTs = stringParam(params, "thread_ts")
        if (channelId === undefined || threadTs === undefined)
          return slackErr("invalid_arguments")
        const channel = ensureChannel({ app, channelId })
        const rawStatus = params.status
        const status = Predicate.isString(rawStatus) ? rawStatus : ""
        if (status.length === 0) channel.typingStatus.delete(threadTs)
        else channel.typingStatus.set(threadTs, status)
        return slackOk()
      }

      case "files.info": {
        const fileId = stringParam(params, "file")
        const file = fileId === undefined ? undefined : files.get(fileId)
        if (file === undefined || file.appName !== app.name)
          return slackErr("file_not_found")
        return slackOk({ file: fileJson(file, origin) })
      }

      case "files.getUploadURLExternal": {
        const filename = stringParam(params, "filename")
        const length = numberParam(params, "length")
        if (filename === undefined || length === undefined || length < 0)
          return slackErr("invalid_arguments")
        const fileId = `F${String(nextNumber("file")).padStart(9, "0")}`
        files.set(fileId, {
          id: fileId,
          appName: app.name,
          name: filename,
          mimetype: "application/octet-stream",
          size: length,
          bytes: Buffer.alloc(0),
          uploaded: false,
          failFetches: 0,
        })
        return slackOk({
          upload_url: `${origin}/uploads/${fileId}`,
          file_id: fileId,
        })
      }

      case "files.completeUploadExternal": {
        const decodedList = decodeCompleteFiles(jsonParam(params, "files"))
        if (Option.isNone(decodedList) || decodedList.value.length === 0)
          return slackErr("invalid_arguments")
        const completed: Array<SlackFile> = []
        for (const item of decodedList.value) {
          const stored = files.get(item.id)
          if (
            stored === undefined ||
            stored.appName !== app.name ||
            !stored.uploaded
          )
            return slackErr("file_not_found")
          completed.push(stored)
        }
        const channelId = stringParam(params, "channel_id")
        if (channelId !== undefined) {
          const channel = ensureChannel({ app, channelId })
          channel.messages.push({
            ts: nextTs(),
            channel: channel.id,
            user: app.botUserId,
            botId: app.botId,
            text: stringParam(params, "initial_comment") ?? "",
            blocks: null,
            threadTs: stringParam(params, "thread_ts") ?? null,
            files: completed.map((stored) => stored.id),
            reactions: [],
            deleted: false,
          })
        }
        return slackOk({
          files: completed.map((stored) => ({
            id: stored.id,
            title: stored.name,
          })),
        })
      }

      case "canvases.create":
      case "conversations.canvases.create": {
        const doc = decodeCanvasDocument(jsonParam(params, "document_content"))
        const markdown = Option.isSome(doc) ? doc.value.markdown : ""
        const channelId =
          method === "conversations.canvases.create"
            ? (stringParam(params, "channel_id") ?? null)
            : null
        if (method === "conversations.canvases.create" && channelId === null)
          return slackErr("channel_not_found")
        const canvasId = `F${String(nextNumber("canvas")).padStart(8, "0")}C`
        app.canvases.set(canvasId, {
          id: canvasId,
          title: stringParam(params, "title") ?? null,
          channelId,
          markdown,
          deleted: false,
        })
        return slackOk({ canvas_id: canvasId })
      }

      case "canvases.edit": {
        const canvasId = stringParam(params, "canvas_id")
        const canvas =
          canvasId === undefined ? undefined : app.canvases.get(canvasId)
        if (canvas === undefined || canvas.deleted)
          return slackErr("canvas_not_found")
        const changes = decodeCanvasChanges(jsonParam(params, "changes"))
        if (Option.isSome(changes)) {
          for (const change of changes.value) {
            const content = change.document_content?.markdown ?? ""
            if (change.operation === "replace") canvas.markdown = content
            else if (change.operation === "insert_at_start")
              canvas.markdown = `${content}\n${canvas.markdown}`
            else canvas.markdown = `${canvas.markdown}\n${content}`
          }
        }
        return slackOk()
      }

      case "canvases.delete": {
        const canvasId = stringParam(params, "canvas_id")
        const canvas =
          canvasId === undefined ? undefined : app.canvases.get(canvasId)
        if (canvas === undefined || canvas.deleted)
          return slackErr("canvas_not_found")
        canvas.deleted = true
        return slackOk()
      }

      default:
        return slackErr("unknown_method")
    }
  }

  const answerAuthorize = (request: IncomingMessage): Reply => {
    const url = new URL(request.url ?? "/", `https://${SLACK_HOST}`)
    const responseType = url.searchParams.get("response_type")
    const clientId = url.searchParams.get("client_id") ?? ""
    const redirectUri = url.searchParams.get("redirect_uri") ?? ""
    const codeChallenge = url.searchParams.get("code_challenge") ?? ""
    const challengeMethod = url.searchParams.get("code_challenge_method") ?? ""
    const state = url.searchParams.get("state")
    const requestedScopes = (
      url.searchParams.get("user_scope") ??
      url.searchParams.get("scope") ??
      SLACK_OAUTH_SCOPES.join(" ")
    )
      .split(/[\s,]+/u)
      .filter((scope) => scope.length > 0)

    if (responseType !== "code")
      return htmlError(
        400,
        "Error 400: unsupported_response_type",
        "code required",
      )
    const clientName = OAUTH_CLIENT_ID.exec(clientId)?.[1]
    if (clientName === undefined)
      return htmlError(400, "Error 400: invalid_client", "unknown client_id")
    if (!URL.canParse(redirectUri))
      return htmlError(
        400,
        "Error 400: redirect_uri_mismatch",
        "invalid redirect_uri",
      )
    if (codeChallenge.length === 0 || challengeMethod !== "S256")
      return htmlError(400, "Error 400: invalid_request", "PKCE S256 required")

    const app = ensureApp(clientName)
    const who = nextSignInAs ?? `person-${nextNumber("oauth-person")}`
    nextSignInAs = undefined
    const userId = /^U[A-Z0-9]+$/u.test(who)
      ? who
      : stableTag("U", `oauth:${who}`)
    const user = ensureUser(app, userId, who)

    const unticked = new Set(nextUntick)
    nextUntick = []
    const grantedScopes = requestedScopes.filter(
      (scope) => !unticked.has(scope),
    )

    const code = `slack-code-${randomUUID()}`
    oauthCodes.set(code, {
      code,
      clientName,
      clientId,
      redirectUri,
      codeChallenge,
      userId: user.id,
      userName: user.name,
      scopes: grantedScopes,
      expiresAt: Date.now() + CODE_LIFETIME_MS,
    })
    oauthConsents.push({
      client: clientName,
      userId: user.id,
      userName: user.name,
      requestedScopes,
      grantedScopes,
    })

    const back = new URL(redirectUri)
    back.searchParams.set("code", code)
    if (state !== null) back.searchParams.set("state", state)
    return {
      status: 302,
      body: "",
      contentType: "text/plain",
      headers: { location: back.toString() },
    }
  }

  const issueOAuthTokens = (input: {
    readonly clientName: string
    readonly userId: string
    readonly userName: string
    readonly scopes: ReadonlyArray<string>
    readonly refreshToken?: string
  }) => {
    const accessToken = `${OAUTH_ACCESS_PREFIX}${nextNumber("oauth-access")}`
    oauthIssuedAccess += 1
    oauthAccess.set(accessToken, {
      token: accessToken,
      clientName: input.clientName,
      userId: input.userId,
      userName: input.userName,
      scopes: input.scopes,
      expiresAt: Date.now() + oauthAccessSeconds * 1_000,
    })
    const refreshToken =
      input.refreshToken ??
      `${OAUTH_REFRESH_PREFIX}${nextNumber("oauth-refresh")}`
    if (input.refreshToken === undefined) {
      oauthIssuedRefresh += 1
      oauthRefresh.set(refreshToken, {
        token: refreshToken,
        clientName: input.clientName,
        userId: input.userId,
        userName: input.userName,
        scopes: input.scopes,
      })
    }
    const app = ensureApp(input.clientName)
    return jsonReply(
      200,
      {
        ok: true,
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: oauthAccessSeconds,
        refresh_token: refreshToken,
        scope: input.scopes.join(" "),
        team: { id: app.teamId, name: app.name },
        authed_user: {
          id: input.userId,
          scope: input.scopes.join(","),
          access_token: accessToken,
          token_type: "user",
        },
      },
      { "cache-control": "no-store" },
    )
  }

  const answerOAuthToken = (request: IncomingMessage, body: string): Reply => {
    const form = new URLSearchParams(body)
    const basic = basicOf(request.headers.authorization)
    const clientId = basic?.clientId ?? form.get("client_id") ?? ""
    const clientSecret = basic?.clientSecret ?? form.get("client_secret") ?? ""
    const clientName = clientNameOf(clientId, clientSecret)
    if (clientName === undefined)
      return jsonReply(401, {
        ok: false,
        error: "invalid_client",
        error_description: "Unknown Slack OAuth client credentials.",
      })

    const grantType = form.get("grant_type")
    if (grantType === "authorization_code") {
      const code = form.get("code") ?? ""
      const redirectUri = form.get("redirect_uri") ?? ""
      const verifier = form.get("code_verifier") ?? ""
      const stored = oauthCodes.get(code)
      oauthCodes.delete(code)
      if (
        stored === undefined ||
        stored.expiresAt <= Date.now() ||
        stored.clientName !== clientName ||
        stored.redirectUri !== redirectUri ||
        s256Challenge(verifier) !== stored.codeChallenge
      )
        return jsonReply(400, { ok: false, error: "invalid_grant" })
      return issueOAuthTokens({
        clientName,
        userId: stored.userId,
        userName: stored.userName,
        scopes: stored.scopes,
      })
    }

    if (grantType === "refresh_token") {
      const refreshToken = form.get("refresh_token") ?? ""
      const stored = oauthRefresh.get(refreshToken)
      if (
        oauthRefuseRefresh ||
        stored === undefined ||
        stored.clientName !== clientName
      )
        return jsonReply(400, { ok: false, error: "invalid_grant" })
      return issueOAuthTokens({
        clientName,
        userId: stored.userId,
        userName: stored.userName,
        scopes: stored.scopes,
        refreshToken,
      })
    }

    return jsonReply(400, { ok: false, error: "unsupported_grant_type" })
  }

  const answerMcpToolCall = (
    token: OAuthAccessToken,
    call: typeof McpToolCallSchema.Type,
    origin: string,
  ):
    | { readonly kind: "ok"; readonly result: Json }
    | { readonly kind: "insufficient_scope"; readonly scope: string }
    | { readonly kind: "unknown_tool" } => {
    const def = SLACK_MCP_TOOLS.find((tool) => tool.name === call.name)
    if (def === undefined) return { kind: "unknown_tool" }
    if (token.scopes.length > 0 && !token.scopes.includes(def.scope))
      return { kind: "insufficient_scope", scope: def.scope }

    const app = ensureApp(token.clientName)
    const args: JsonObject = call.arguments ?? {}

    if (call.name === "slack_list_channels") {
      const channels = [...app.channels.values()].map((channel) => ({
        id: channel.id,
        name: channel.name,
        is_im: channel.isIm,
        is_private: channel.isPrivate,
      }))
      return {
        kind: "ok",
        result: {
          content: [{ type: "text", text: JSON.stringify({ channels }) }],
        },
      }
    }

    if (call.name === "slack_read_channel") {
      const channelId = stringParam(args, "channel_id") ?? ""
      const limit = numberParam(args, "limit") ?? 20
      const channel = app.channels.get(channelId)
      const messages = (channel?.messages ?? [])
        .filter((message) => !message.deleted)
        .slice(-limit)
        .map((message) => messageJson(message, origin))
      return {
        kind: "ok",
        result: {
          content: [{ type: "text", text: JSON.stringify({ messages }) }],
        },
      }
    }

    if (call.name === "slack_read_thread") {
      const channelId = stringParam(args, "channel_id") ?? ""
      const ts = stringParam(args, "message_ts") ?? ""
      const channel = app.channels.get(channelId)
      const messages = (channel?.messages ?? [])
        .filter(
          (message) =>
            !message.deleted && (message.ts === ts || message.threadTs === ts),
        )
        .map((message) => messageJson(message, origin))
      return {
        kind: "ok",
        result: {
          content: [{ type: "text", text: JSON.stringify({ messages }) }],
        },
      }
    }

    if (call.name === "slack_search_public") {
      const rawQuery = stringParam(args, "query") ?? ""
      const query = rawQuery.toLowerCase()
      const matches: Array<Json> = []
      for (const channel of app.channels.values()) {
        if (channel.isIm || channel.isPrivate) continue
        for (const message of channel.messages) {
          if (!message.deleted && message.text.toLowerCase().includes(query)) {
            matches.push({
              channel: channel.id,
              ts: message.ts,
              user: message.user,
              text: message.text,
            })
          }
        }
      }
      return {
        kind: "ok",
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                query: rawQuery,
                user: token.userName,
                matches,
              }),
            },
          ],
        },
      }
    }

    if (call.name === "slack_send_message") {
      const channelId = stringParam(args, "channel_id") ?? ""
      const text = stringParam(args, "text") ?? ""
      const threadTs = stringParam(args, "thread_ts") ?? null
      if (channelId.length === 0)
        return {
          kind: "ok",
          result: {
            isError: true,
            content: [{ type: "text", text: "channel_id is required" }],
          },
        }
      const channel = ensureChannel({ app, channelId })
      const ts = nextTs()
      channel.messages.push({
        ts,
        channel: channel.id,
        user: token.userId,
        botId: null,
        text,
        blocks: null,
        threadTs,
        files: [],
        reactions: [],
        deleted: false,
      })
      return {
        kind: "ok",
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                channel: channel.id,
                ts,
                as: token.userName,
              }),
            },
          ],
        },
      }
    }

    return { kind: "unknown_tool" }
  }

  const answerMcp = (request: IncomingMessage, body: string): Reply => {
    if (request.method === "DELETE")
      return { status: 200, body: "", contentType: "text/plain" }
    if (request.method !== "POST")
      return { status: 405, body: "", contentType: "text/plain" }

    const bearer = bearerOf(request.headers.authorization)
    const token = oauthAccess.get(bearer)
    if (token === undefined || token.expiresAt <= Date.now()) {
      return jsonReply(
        401,
        { error: "invalid_token" },
        {
          "www-authenticate": `Bearer error="invalid_token", resource_metadata="https://${MCP_HOST}${RESOURCE_METADATA_PATH}"`,
        },
      )
    }

    const decoded = decodeJsonRpc(body)
    if (Option.isNone(decoded))
      return jsonReply(400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      })

    const { id, method, params } = decoded.value
    if (method === undefined || id === undefined || id === null)
      return { status: 202, body: "", contentType: "text/plain" }

    if (method === "initialize") {
      const requested = params?.protocolVersion
      const asked = Predicate.isString(requested)
        ? requested
        : MCP_PROTOCOL_VERSION
      return jsonReply(
        200,
        {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion:
              asked >= MCP_PROTOCOL_VERSION ? asked : MCP_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: "Slack MCP", version: "1.0.0" },
          },
        },
        { "mcp-session-id": randomUUID() },
      )
    }

    if (method === "ping")
      return jsonReply(200, { jsonrpc: "2.0", id, result: {} })

    if (method === "tools/list")
      return jsonReply(200, {
        jsonrpc: "2.0",
        id,
        result: {
          tools: SLACK_MCP_TOOLS.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: tool.annotations,
          })),
        },
      })

    if (method === "tools/call") {
      const call = decodeMcpToolCall(params)
      if (Option.isNone(call))
        return jsonReply(200, {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid tool call params" },
        })
      const origin = `https://${request.headers.host ?? SLACK_HOST}`
      const outcome = answerMcpToolCall(token, call.value, origin)
      if (outcome.kind === "unknown_tool")
        return jsonReply(200, {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown tool: ${call.value.name}` },
        })
      if (outcome.kind === "insufficient_scope")
        return jsonReply(
          403,
          { error: "insufficient_scope" },
          {
            "www-authenticate": `Bearer error="insufficient_scope", scope="${outcome.scope}", resource_metadata="https://${MCP_HOST}${RESOURCE_METADATA_PATH}"`,
          },
        )
      return jsonReply(200, { jsonrpc: "2.0", id, result: outcome.result })
    }

    return jsonReply(200, {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    })
  }

  const replyFor = (
    hostname: string,
    request: IncomingMessage,
    raw: Buffer,
  ): Reply => {
    const url = new URL(request.url ?? "/", `https://${hostname}`)
    const method = request.method ?? "GET"

    if (
      url.pathname === RESOURCE_METADATA_PATH ||
      url.pathname === RESOURCE_METADATA_ROOT
    ) {
      return jsonReply(200, {
        resource: `https://${MCP_HOST}${MCP_PATH}`,
        authorization_servers: [`https://${SLACK_HOST}`],
        scopes_supported: [...SLACK_OAUTH_SCOPES],
      })
    }

    if (url.pathname === AUTH_SERVER_METADATA_PATH) {
      return jsonReply(200, {
        issuer: `https://${SLACK_HOST}`,
        authorization_endpoint: `https://${SLACK_HOST}${AUTHORIZE_PATH}`,
        token_endpoint: `https://${SLACK_HOST}${TOKEN_PATH}`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: [
          "client_secret_post",
          "client_secret_basic",
        ],
        scopes_supported: [...SLACK_OAUTH_SCOPES],
      })
    }

    if (method === "GET" && url.pathname === AUTHORIZE_PATH)
      return answerAuthorize(request)

    if (method === "POST" && url.pathname === "/token")
      return answerOAuthToken(request, raw.toString("utf8"))

    if (url.pathname === MCP_PATH)
      return answerMcp(request, raw.toString("utf8"))

    const uploadId = FILE_UPLOAD_PATH.exec(url.pathname)?.[1]
    if (method === "POST" && uploadId !== undefined) {
      const stored = files.get(uploadId)
      if (stored === undefined) return jsonReply(404, { error: "not_found" })
      stored.bytes = Buffer.from(raw)
      stored.uploaded = true
      return { status: 200, body: "OK", contentType: "text/plain" }
    }

    const fileId = FILE_DOWNLOAD_PATH.exec(url.pathname)?.[1]
    if (method === "GET" && fileId !== undefined) {
      const auth = resolveBotAuth(bearerOf(request.headers.authorization))
      if (auth === undefined) return jsonReply(401, { error: "invalid_auth" })
      const stored = files.get(fileId)
      if (stored === undefined || stored.appName !== auth.app.name)
        return jsonReply(404, { error: "file_not_found" })
      if (stored.failFetches > 0) {
        stored.failFetches -= 1
        return jsonReply(503, { error: "file_temporarily_unavailable" })
      }
      return { status: 200, body: stored.bytes, contentType: stored.mimetype }
    }

    const apiMethod = API_PATH.exec(url.pathname)?.[1]
    if (apiMethod !== undefined) return answerApi(apiMethod, request, raw)

    return jsonReply(404, { ok: false, error: "not_found" })
  }

  const pickApp = (name: string | undefined) => {
    if (name !== undefined) {
      const found = apps.get(name)
      return found === undefined
        ? driverError(
            "invalid_input",
            `The Slack stand-in knows no app named ${name}; an app is known once its token reaches the stand-in.`,
          )
        : Effect.succeed(found)
    }
    const known = [...apps.values()]
    return known.length === 1 && known[0] !== undefined
      ? Effect.succeed(known[0])
      : driverError(
          "invalid_input",
          `The Slack stand-in knows ${known.length} apps; name the app with app.`,
        )
  }

  const state = () => ({
    apps: [...apps.values()].map((app) => ({
      name: app.name,
      teamId: app.teamId,
      appId: app.appId,
      botId: app.botId,
      botUserId: app.botUserId,
      openSockets: [...socketPeers.values()].filter((n) => n === app.name)
        .length,
      stalledSockets: [...socketPeers.entries()].filter(
        ([peer, n]) => n === app.name && peer.isStalled(),
      ).length,
      ackedEnvelopes: [...app.ackedEnvelopes],
      channels: [...app.channels.values()].map((channel) => ({
        id: channel.id,
        name: channel.name,
        isIm: channel.isIm,
        isPrivate: channel.isPrivate,
        joined: channel.joined,
        typingStatus: Object.fromEntries(channel.typingStatus),
        messages: channel.messages.map((message) => ({
          ts: message.ts,
          user: message.user,
          botId: message.botId,
          text: message.text,
          blocks: message.blocks,
          threadTs: message.threadTs,
          files: message.files,
          reactions: message.reactions,
          deleted: message.deleted,
        })),
        ephemerals: channel.ephemerals,
      })),
      canvases: [...app.canvases.values()].map((canvas) => ({
        id: canvas.id,
        title: canvas.title,
        channelId: canvas.channelId,
        markdown: canvas.markdown,
        deleted: canvas.deleted,
      })),
    })),
    files: [...files.values()].map((file) => ({
      id: file.id,
      app: file.appName,
      name: file.name,
      mimetype: file.mimetype,
      size: file.bytes.byteLength,
      uploaded: file.uploaded,
    })),
    socket: socketCut ? "cut" : "open",
    oauth: {
      accessSeconds: oauthAccessSeconds,
      refuseRefresh: oauthRefuseRefresh,
      tokensIssued: {
        access: oauthIssuedAccess,
        refresh: oauthIssuedRefresh,
      },
      consents: oauthConsents,
    },
  })

  const recordedAuthorization = (authorization: string | undefined) => {
    if (authorization === undefined || authorization.length === 0) return null
    const basic = basicOf(authorization)
    if (basic !== undefined) {
      const name = clientNameOf(basic.clientId, basic.clientSecret)
      return name === undefined ? "unrecognised" : `slack-client:${name}`
    }
    const bearer = bearerOf(authorization)
    const bot = BOT_TOKEN.exec(bearer)?.[1]
    if (bot !== undefined) return `slack-bot:${bot}`
    const app = APP_TOKEN.exec(bearer)?.[1]
    if (app !== undefined) return `slack-app:${app}`
    const oauth = oauthAccess.get(bearer)
    if (oauth !== undefined)
      return oauth.expiresAt > Date.now()
        ? `slack-oauth:${oauth.userId}`
        : `slack-oauth-expired:${oauth.userId}`
    const user = USER_TOKEN.exec(bearer)?.[1]
    if (user !== undefined) return `slack-user:${user}`
    return "unrecognised"
  }

  const recordedPath = (rawUrl: string | undefined) => {
    const parsed = new URL(rawUrl ?? "/", `https://${SLACK_HOST}`)
    if (parsed.searchParams.has("ticket"))
      parsed.searchParams.set("ticket", "redacted")
    return `${parsed.pathname}${parsed.search}`
  }

  const recordedMcp = (path: string, body: string) => {
    if (path !== MCP_PATH) return { mcpMethod: null, tool: null }
    const decoded = decodeJsonRpc(body)
    if (Option.isNone(decoded)) return { mcpMethod: null, tool: null }
    const mcpMethod = decoded.value.method ?? null
    const toolName = decoded.value.params?.name
    const tool =
      mcpMethod === "tools/call" && Predicate.isString(toolName)
        ? toolName
        : null
    return { mcpMethod, tool }
  }

  void decodeJsonObject

  return {
    recordedAuthorization,
    recordedPath,
    recordedMcp,
    answer: (served: {
      readonly hostname: string
      readonly request: IncomingMessage
      readonly response: ServerResponse
      readonly body: Buffer
    }) => {
      const reply = replyFor(served.hostname, served.request, served.body)
      const headers =
        reply.headers === undefined
          ? { "content-type": reply.contentType }
          : { "content-type": reply.contentType, ...reply.headers }
      served.response.writeHead(reply.status, headers)
      served.response.end(reply.body)
    },
    upgrade: (upgraded: {
      readonly request: IncomingMessage
      readonly socket: Duplex
      readonly head: Buffer
    }) => {
      const url = new URL(upgraded.request.url ?? "/", `https://${SLACK_HOST}`)
      if (url.pathname !== SOCKET_PATH) {
        upgraded.socket.end(
          "HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n",
        )
        return
      }
      const ticket = url.searchParams.get("ticket") ?? ""
      const appName = tickets.get(ticket)
      tickets.delete(ticket)
      const peer = upgradeToWebSocket({
        request: upgraded.request,
        socket: upgraded.socket,
        head: upgraded.head,
        onText: (_opened, text) => {
          if (appName === undefined) return
          const ack = decodeSocketAck(text)
          if (Option.isSome(ack)) {
            apps.get(appName)?.ackedEnvelopes.push(ack.value.envelope_id)
          }
        },
        onClosed: (closed) => {
          socketPeers.delete(closed)
        },
      })
      if (peer === undefined) return
      if (socketCut) {
        peer.close(CLOSE_TRY_AGAIN, "Try Again Later")
        return
      }
      if (appName === undefined) {
        peer.close(CLOSE_UNAUTHORIZED, "Unauthorized")
        return
      }
      const app = ensureApp(appName)
      socketPeers.set(peer, app.name)
      const count = [...socketPeers.values()].filter(
        (n) => n === app.name,
      ).length
      peer.sendText(
        JSON.stringify({
          type: "hello",
          num_connections: count,
          debug_info: { host: "slack-standin" },
          connection_info: { app_id: app.appId },
        }),
      )
    },
    control: (input: SlackControl, origin: string) =>
      Effect.gen(function* () {
        if (input.rateLimitNext !== undefined)
          rateLimitRemaining = input.rateLimitNext
        if (input.typingUnavailable !== undefined)
          typingUnavailable = input.typingUnavailable
        if (input.oauth !== undefined) {
          if (input.oauth.signInAs !== undefined)
            nextSignInAs = input.oauth.signInAs
          if (input.oauth.accessSeconds !== undefined)
            oauthAccessSeconds = input.oauth.accessSeconds
          if (input.oauth.refuseRefresh !== undefined)
            oauthRefuseRefresh = input.oauth.refuseRefresh
          if (input.oauth.untick !== undefined) nextUntick = input.oauth.untick
          if (input.oauth.expire !== undefined) {
            const target = input.oauth.expire
            for (const token of oauthAccess.values()) {
              if (
                target === "*" ||
                token.userId === target ||
                token.userName === target ||
                token.clientName === target
              ) {
                token.expiresAt = 0
              }
            }
          }
        }
        if (input.socket === "cut") {
          socketCut = true
          for (const peer of socketPeers.keys())
            peer.close(CLOSE_GOING_AWAY, "Socket cut")
        } else if (input.socket === "stalled") {
          for (const peer of socketPeers.keys()) peer.stall()
        } else if (input.socket === "restored") {
          socketCut = false
        } else if (input.socket === "disconnect") {
          for (const peer of socketPeers.keys()) {
            peer.sendText(
              JSON.stringify({
                type: "disconnect",
                reason: "refresh_requested",
              }),
            )
          }
        }

        let delivered = 0
        let ts: string | null = null
        let channelId: string | null = null
        let envelopeId: string | null = null

        if (input.message !== undefined) {
          const msg = input.message
          const app = yield* pickApp(msg.app)
          const user = ensureUser(app, msg.from, msg.username)
          const channel =
            msg.channel === undefined
              ? dmChannelFor(app, user.id)
              : ensureChannel({
                  app,
                  channelId: msg.channel,
                  channelType: msg.channelType,
                  channelName: msg.channelName,
                  dmUserId: msg.channelType === "im" ? user.id : undefined,
                })
          const storedFileIds: Array<string> = []
          for (const item of msg.files ?? []) {
            const id = `F${String(nextNumber("file")).padStart(9, "0")}`
            const bytes =
              item.dataBase64 === undefined
                ? Buffer.from(item.text ?? "", "utf8")
                : Buffer.from(item.dataBase64, "base64")
            files.set(id, {
              id,
              appName: app.name,
              name: item.filename,
              mimetype: item.mimeType,
              size: bytes.byteLength,
              bytes,
              uploaded: true,
              failFetches: item.failFetches ?? 0,
            })
            storedFileIds.push(id)
          }
          ts = nextTs()
          channelId = channel.id
          const stored: SlackMessage = {
            ts,
            channel: channel.id,
            user: user.id,
            botId: null,
            text: msg.text,
            blocks: null,
            threadTs: msg.threadTs ?? null,
            files: storedFileIds,
            reactions: [],
            deleted: false,
          }
          channel.messages.push(stored)
          if (msg.pushed !== false) {
            envelopeId = `env_${nextNumber("env")}`
            const eventType = msg.eventType ?? "message"
            const channelTypeField = channel.isIm
              ? "im"
              : channel.isMpim
                ? "mpim"
                : channel.isPrivate
                  ? "group"
                  : "channel"
            const eventFiles = storedFileIds
              .map((id) => files.get(id))
              .filter((f): f is SlackFile => f !== undefined)
              .map((f) => fileJson(f, origin))
            type EventBodyWire = {
              type: "message" | "app_mention"
              user: string
              text: string
              ts: string
              channel: string
              channel_type: string
              thread_ts?: string
              files?: Array<ReturnType<typeof fileJson>>
            }
            const eventBody: EventBodyWire = {
              type: eventType,
              user: user.id,
              text: msg.text,
              ts,
              channel: channel.id,
              channel_type: channelTypeField,
            }
            if (msg.threadTs !== undefined) eventBody.thread_ts = msg.threadTs
            if (eventFiles.length > 0) eventBody.files = eventFiles
            delivered = sendToAppSockets(app.name, {
              envelope_id: envelopeId,
              type: "events_api",
              accepts_response_payload: false,
              payload: {
                type: "event_callback",
                team_id: app.teamId,
                event_id: `Ev${String(nextNumber("event")).padStart(8, "0")}`,
                event: eventBody,
              },
            })
          }
        }

        if (input.action !== undefined) {
          const act = input.action
          const app = yield* pickApp(act.app)
          const user = ensureUser(app, act.from, act.username)
          const channel = ensureChannel({ app, channelId: act.channel })
          const target = channel.messages.find(
            (message) => message.ts === act.messageTs,
          )
          envelopeId = `env_${nextNumber("env")}`
          channelId = channel.id
          ts = act.messageTs
          type ActionContainerWire = {
            type: "message"
            message_ts: string
            channel_id: string
            thread_ts?: string
          }
          const container: ActionContainerWire = {
            type: "message",
            message_ts: act.messageTs,
            channel_id: channel.id,
          }
          if (target?.threadTs) container.thread_ts = target.threadTs
          type ActionItemWire = {
            type: "button"
            action_id: string
            block_id: string
            value?: string
          }
          const actionItem: ActionItemWire = {
            type: "button",
            action_id: act.actionId,
            block_id: act.blockId ?? "actions",
          }
          if (act.value !== undefined) actionItem.value = act.value
          delivered = sendToAppSockets(app.name, {
            envelope_id: envelopeId,
            type: "interactive",
            accepts_response_payload: true,
            payload: {
              type: "block_actions",
              team: { id: app.teamId, domain: app.name },
              user: { id: user.id, username: user.name, name: user.name },
              channel: {
                id: channel.id,
                name: channel.name ?? channel.id,
              },
              container,
              message:
                target === undefined
                  ? { type: "message", ts: act.messageTs, text: "" }
                  : messageJson(target, origin),
              actions: [actionItem],
            },
          })
        }

        return {
          channel: channelId,
          ts,
          envelopeId,
          delivered,
          state: state(),
        }
      }),
  }
}
