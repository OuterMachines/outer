import { createHash, createHmac, randomBytes } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Duplex } from "node:stream"
import { Clock, Effect, Option, Schema } from "effect"
import {
  driverError,
  LINQ_SITES,
  type LinqControlSchema,
} from "#environment-driver/contracts"
import {
  upgradeToWebSocket,
  type WebSocketPeer,
} from "#environment-driver/websocket-frames"

const SHARED_KEY = /^outer-fake-linq-([a-z0-9][a-z0-9-]*)$/u
const DEDICATED_KEY = /^outer-fake-linq-dedicated-([a-z0-9][a-z0-9-]*)$/u
const PHONE = /^\+[1-9][0-9]{6,14}$/u
const PARTNER = "/api/partner/v3"
const RELAY_SOCKET_PATH = "/prod"
const RELAY_TARGET = /^\/relay\/([^/]+)$/u
const MEDIA_PATH = /^\/media\/([^/]+)$/u
const UPLOAD_PATH = /^\/uploads\/([^/]+)$/u
const ATTACHMENT_LIMIT = 104_857_600
const UPLOAD_LIFETIME_MS = 15 * 60_000
const PAGE_NUMBER = /^[0-9]{1,6}$/u
const CONTACT_LIMIT = 20
const TEXT_PART_LIMIT = 10_000
const PART_LIMIT = 100
const PAGE_DEFAULT = 20
const PAGE_LIMIT = 100
const WEBHOOK_VERSION = "2026-02-03"
const CLOSE_GOING_AWAY = 1001
const CLOSE_TRY_AGAIN = 1013
const CLOSE_UNAUTHORIZED = 4001
const SHARED_ONLY = "This command is for Shared line accounts only"
const REACTION_TYPES = [
  "love",
  "like",
  "dislike",
  "laugh",
  "emphasize",
  "question",
] as const
const WEBHOOK_EVENTS = [
  "message.sent",
  "message.received",
  "message.read",
  "message.delivered",
  "message.failed",
  "reaction.added",
  "reaction.removed",
  "participant.added",
  "participant.removed",
  "chat.created",
  "chat.group_name_updated",
  "chat.group_icon_updated",
  "chat.group_name_update_failed",
  "chat.group_icon_update_failed",
  "chat.typing_indicator.started",
  "chat.typing_indicator.stopped",
  "phone_number.status_updated",
]
const MIME_TYPES: ReadonlyMap<string, string> = new Map([
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["gif", "image/gif"],
  ["heic", "image/heic"],
  ["mp4", "video/mp4"],
  ["mov", "video/quicktime"],
  ["m4a", "audio/mp4"],
  ["pdf", "application/pdf"],
  ["txt", "text/plain"],
])

const ContactBodySchema = Schema.Struct({
  orgId: Schema.String,
  contactPhone: Schema.String,
})
const OutboundPartSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), value: Schema.String }),
  Schema.Struct({ type: Schema.Literal("media"), url: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("media"),
    attachment_id: Schema.String,
  }),
])
const AttachmentCreateSchema = Schema.Struct({
  filename: Schema.String,
  content_type: Schema.String,
  size_bytes: Schema.Int,
})
const OutboundMessageSchema = Schema.Struct({
  parts: Schema.Array(OutboundPartSchema),
  idempotency_key: Schema.optional(Schema.String),
  reply_to: Schema.optional(
    Schema.Struct({
      message_id: Schema.String,
      part_index: Schema.optional(Schema.Int),
    }),
  ),
})
const SendSchema = Schema.Struct({ message: OutboundMessageSchema })
const CreateChatSchema = Schema.Struct({
  from: Schema.String,
  to: Schema.Array(Schema.String),
  message: OutboundMessageSchema,
})
const SubscriptionCreateSchema = Schema.Struct({
  target_url: Schema.String,
  subscribed_events: Schema.Array(Schema.String),
  phone_numbers: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
})
const SubscriptionUpdateSchema = Schema.Struct({
  target_url: Schema.optional(Schema.String),
  subscribed_events: Schema.optional(Schema.Array(Schema.String)),
  is_active: Schema.optional(Schema.Boolean),
  phone_numbers: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
})
const ReactionSchema = Schema.Struct({
  operation: Schema.Literals(["add", "remove"]),
  type: Schema.Literals(REACTION_TYPES),
})
const RelayInitSchema = Schema.Struct({ action: Schema.Literal("init") })

const decodeContact = Schema.decodeUnknownOption(
  Schema.fromJsonString(ContactBodySchema),
)
const decodeSend = Schema.decodeUnknownOption(Schema.fromJsonString(SendSchema))
const decodeCreateChat = Schema.decodeUnknownOption(
  Schema.fromJsonString(CreateChatSchema),
)
const decodeSubscriptionCreate = Schema.decodeUnknownOption(
  Schema.fromJsonString(SubscriptionCreateSchema),
)
const decodeSubscriptionUpdate = Schema.decodeUnknownOption(
  Schema.fromJsonString(SubscriptionUpdateSchema),
)
const decodeAttachmentCreate = Schema.decodeUnknownOption(
  Schema.fromJsonString(AttachmentCreateSchema),
)
const decodeReaction = Schema.decodeUnknownOption(
  Schema.fromJsonString(ReactionSchema),
)
const decodeRelayInit = Schema.decodeUnknownOption(
  Schema.fromJsonString(RelayInitSchema),
)

type LinqControl = typeof LinqControlSchema.Type
type InboundText = NonNullable<LinqControl["text"]>
type OutboundMessage = typeof OutboundMessageSchema.Type
type OutboundPart = typeof OutboundPartSchema.Type
type Label = "Shared" | "Paid"
type Plan = { readonly name: string; readonly label: Label }

type Account = {
  readonly name: string
  readonly label: Label
  readonly orgId: string
  readonly partnerId: string
  readonly email: string
  readonly line: string
  readonly contacts: Map<string, string>
  readonly subscriptions: Array<Subscription>
}

type Subscription = {
  readonly id: string
  targetUrl: string
  subscribedEvents: ReadonlyArray<string>
  phoneNumbers: ReadonlyArray<string> | null
  isActive: boolean
  readonly signingSecret: string
  readonly createdAt: string
  updatedAt: string
}

type Handle = {
  readonly id: string
  readonly phone: string
  readonly joinedAt: string
  readonly isMe: boolean
}

type MediaPart = {
  readonly type: "media"
  readonly id: string
  readonly url: string
  readonly filename: string
  readonly mime_type: string
  readonly size_bytes: number
}

type Part = { readonly type: "text"; readonly value: string } | MediaPart

type Message = {
  readonly id: string
  readonly direction: "inbound" | "outbound"
  readonly parts: ReadonlyArray<Part>
  readonly createdAt: string
  readonly deliveryStatus: "received" | "queued"
  readonly replyTo: {
    readonly messageId: string
    readonly partIndex: number | null
  } | null
  reactions: ReadonlyArray<string>
}

type Chat = {
  readonly id: string
  readonly serial: number
  readonly account: string
  readonly owner: Handle
  readonly other: Handle
  readonly createdAt: string
  updatedAt: string
  typing: boolean
  readAt: string | null
  readonly messages: Array<Message>
  readonly idempotency: Map<string, Message>
}

type StoredMedia = {
  readonly bytes: Buffer
  readonly mimeType: string
  failFetches?: number
}

type Attachment = {
  readonly id: string
  readonly account: string
  readonly filename: string
  readonly contentType: string
  readonly sizeBytes: number
  readonly downloadUrl: string
  readonly expiresAt: number
  uploaded: boolean
}

type Reply = {
  readonly status: number
  readonly body: string | Buffer
  readonly contentType: string
}

type Call = {
  readonly account: Account
  readonly params: ReadonlyArray<string>
  readonly query: URLSearchParams
  readonly body: string
  readonly origin: string
}

type Route = {
  readonly method: string
  readonly path: RegExp
  readonly answer: (call: Call) => Reply
}

type RelayHeaders = {
  readonly "webhook-id"?: string | undefined
  readonly "webhook-timestamp"?: string | undefined
  readonly "webhook-signature"?: string | undefined
}

type Page<T> =
  | {
      readonly kind: "page"
      readonly items: ReadonlyArray<T>
      readonly nextCursor: string | null
    }
  | { readonly kind: "refused"; readonly message: string }

type Stored =
  | { readonly kind: "stored"; readonly message: Message }
  | { readonly kind: "refused"; readonly reply: Reply }

export function isLinqSite(hostname: string) {
  return LINQ_SITES.some((site) => site === hostname)
}

function keyPlan(key: string): Plan | undefined {
  const dedicated = DEDICATED_KEY.exec(key)?.[1]
  if (dedicated !== undefined) return { name: dedicated, label: "Paid" }
  const shared = SHARED_KEY.exec(key)?.[1]
  return shared === undefined ? undefined : { name: shared, label: "Shared" }
}

function presentedKey(authorization: string | undefined) {
  const [scheme = "", value = ""] = (authorization ?? "")
    .trim()
    .split(/\s+/u, 2)
  return scheme.toLowerCase() === "bearer" ? value : ""
}

export function recordedLinqAuthorization(authorization: string | undefined) {
  if (authorization === undefined || authorization.length === 0) return null
  return keyPlan(presentedKey(authorization))?.name ?? "unrecognised"
}

export function recordedLinqPath(url: string) {
  const parsed = new URL(url, "https://linq.test")
  const token = parsed.searchParams.get("token")
  if (token === null) return url
  parsed.searchParams.set("token", keyPlan(token)?.name ?? "unrecognised")
  return `${parsed.pathname}${parsed.search}`
}

function lineOf(name: string) {
  const digest = createHash("sha256").update(name).digest("hex").slice(0, 12)
  const digits = Number.parseInt(digest, 16) % 10_000_000
  return `+1555${String(digits).padStart(7, "0")}`
}

function normalisedPhone(raw: string) {
  const stripped = raw.replace(/[\s().-]/gu, "")
  const candidate = stripped.startsWith("+")
    ? stripped
    : /^1[0-9]{10}$/u.test(stripped)
      ? `+${stripped}`
      : /^[0-9]{10}$/u.test(stripped)
        ? `+1${stripped}`
        : stripped
  return PHONE.test(candidate) ? candidate : undefined
}

function parsedUrl(url: string) {
  return URL.canParse(url) ? new URL(url) : undefined
}

function json(status: number, value: Schema.Json): Reply {
  return {
    status,
    body: JSON.stringify(value),
    contentType: "application/json",
  }
}

function linqError(status: number, code: number, message: string) {
  return json(status, { error: { code, message } })
}

function backendError(status: number, message: string) {
  return json(status, { error: message })
}

const INVALID_TOKEN = linqError(401, 2004, "Invalid or expired token")
const NO_CONTENT: Reply = { status: 204, body: "", contentType: "text/plain" }
const RELAYED: Reply = { status: 200, body: "OK", contentType: "text/plain" }
const invalid = (message: string) => linqError(400, 1001, message)
const forbidden = (message: string) => linqError(403, 1003, message)
const notFound = (message: string) => linqError(404, 1004, message)
const conflict = (message: string) => linqError(409, 1009, message)

function paged<T>(items: ReadonlyArray<T>, query: URLSearchParams): Page<T> {
  const limitText = query.get("limit")
  const limit =
    limitText === null
      ? PAGE_DEFAULT
      : PAGE_NUMBER.test(limitText)
        ? Number(limitText)
        : 0
  if (limit < 1 || limit > PAGE_LIMIT)
    return {
      kind: "refused",
      message: `limit must be a whole number from 1 to ${PAGE_LIMIT}`,
    }
  const cursor = query.get("cursor")
  const offsetText =
    cursor === null ? "0" : Buffer.from(cursor, "base64url").toString("utf8")
  if (!PAGE_NUMBER.test(offsetText))
    return { kind: "refused", message: "cursor is not a cursor Linq gave" }
  const offset = Number(offsetText)
  const end = offset + limit
  return {
    kind: "page",
    items: items.slice(offset, end),
    nextCursor:
      end < items.length
        ? Buffer.from(String(end), "utf8").toString("base64url")
        : null,
  }
}

function partsRefusal(parts: ReadonlyArray<OutboundPart>) {
  if (parts.length === 0) return "message.parts must contain at least one part"
  if (parts.length > PART_LIMIT)
    return `message.parts may contain at most ${PART_LIMIT} parts`
  for (const [index, part] of parts.entries()) {
    if (part.type === "text" && part.value.length > TEXT_PART_LIMIT)
      return `message.parts[${index}].value is longer than ${TEXT_PART_LIMIT} characters`
    if (part.type === "text" && parts[index - 1]?.type === "text")
      return `message.parts[${index}] is a text part right after another; join consecutive text parts into one`
    if (
      part.type === "media" &&
      "url" in part &&
      parsedUrl(part.url) === undefined
    )
      return `message.parts[${index}].url is not a URL`
  }
  return undefined
}

function mediaFromUrl(id: string, url: string): MediaPart {
  const last = new URL(url).pathname.split("/").at(-1) ?? ""
  const filename = last.length === 0 ? "attachment" : last
  const extension = filename.includes(".")
    ? (filename.split(".").at(-1) ?? "").toLowerCase()
    : ""
  return {
    type: "media",
    id,
    url,
    filename,
    mime_type: MIME_TYPES.get(extension) ?? "application/octet-stream",
    size_bytes: 0,
  }
}

function headerText(value: string | Array<string> | undefined) {
  if (value === undefined) return undefined
  return Array.isArray(value) ? value.join(", ") : value
}

function relayHeadersOf(request: IncomingMessage): RelayHeaders {
  return {
    "webhook-id": headerText(request.headers["webhook-id"]),
    "webhook-timestamp": headerText(request.headers["webhook-timestamp"]),
    "webhook-signature": headerText(request.headers["webhook-signature"]),
  }
}

function signedHeaders(secret: string, body: string): RelayHeaders {
  const id = `msg_${randomBytes(16).toString("hex")}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const key = Buffer.from(secret.replace(/^whsec_/u, ""), "base64")
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64")
  return {
    "webhook-id": id,
    "webhook-timestamp": timestamp,
    "webhook-signature": `v1,${signature}`,
  }
}

function handleJson(handle: Handle) {
  return {
    id: handle.id,
    handle: handle.phone,
    joined_at: handle.joinedAt,
    service: "iMessage",
    is_me: handle.isMe,
  }
}

function chatJson(chat: Chat) {
  return {
    id: chat.id,
    display_name: null,
    handles: [handleJson(chat.owner), handleJson(chat.other)],
    is_group: false,
    service: "iMessage",
    health_status: { status: "HEALTHY" },
    created_at: chat.createdAt,
    updated_at: chat.updatedAt,
  }
}

function messageJson(chat: Chat, message: Message) {
  return {
    id: message.id,
    chat_id: chat.id,
    created_at: message.createdAt,
    updated_at: message.createdAt,
    is_from_me: message.direction === "outbound",
    from_handle: handleJson(
      message.direction === "outbound" ? chat.owner : chat.other,
    ),
    parts: message.parts,
    delivery_status: message.deliveryStatus,
    sent_at: message.createdAt,
    reply_to:
      message.replyTo === null
        ? null
        : {
            message_id: message.replyTo.messageId,
            part_index: message.replyTo.partIndex,
          },
  }
}

function acceptedJson(message: Message) {
  return {
    id: message.id,
    created_at: message.createdAt,
    delivery_status: message.deliveryStatus,
    parts: message.parts,
  }
}

function subscriptionJson(subscription: Subscription) {
  return {
    id: subscription.id,
    target_url: subscription.targetUrl,
    subscribed_events: subscription.subscribedEvents,
    phone_numbers: subscription.phoneNumbers,
    is_active: subscription.isActive,
    created_at: subscription.createdAt,
    updated_at: subscription.updatedAt,
  }
}

function newestChatFirst(left: Chat, right: Chat) {
  return (
    right.updatedAt.localeCompare(left.updatedAt) || right.serial - left.serial
  )
}

function textOf(parts: ReadonlyArray<Part>) {
  return parts
    .flatMap((part) => (part.type === "text" ? [part.value] : []))
    .join("\n")
}

function eventsRefusal(events: ReadonlyArray<string>) {
  if (events.length === 0)
    return invalid("subscribed_events must name at least one event")
  const unknown = events.find(
    (event) => !WEBHOOK_EVENTS.some((known) => known === event),
  )
  return unknown === undefined
    ? undefined
    : invalid(`subscribed_events names an unknown event: ${unknown}`)
}

function phonesRefusal(phones: ReadonlyArray<string> | null | undefined) {
  const malformed = phones?.find((phone) => !PHONE.test(phone))
  return malformed === undefined
    ? undefined
    : invalid(`phone_numbers holds ${malformed}, which is not in E.164 format`)
}

export function makeLinqSite() {
  const accounts = new Map<string, Account>()
  const inboundEvents = new Map<
    string,
    { account: Account; chatId: string; body: string }
  >()
  const chats: Array<Chat> = []
  const media = new Map<string, StoredMedia>()
  const attachments = new Map<string, Attachment>()
  const relayPeers = new Map<WebSocketPeer, string>()
  const peerConnections = new Map<WebSocketPeer, string>()
  const relayConnections = new Map<string, WebSocketPeer>()
  const counters = new Map<string, number>()
  let relayCut = false

  const nextId = (prefix: string) => {
    const next = (counters.get(prefix) ?? 0) + 1
    counters.set(prefix, next)
    return `${prefix}_${next}`
  }
  const now = () => new Date().toISOString()

  const accountForKey = (key: string) => {
    const plan = keyPlan(key)
    if (plan === undefined) return undefined
    const known = accounts.get(plan.name)
    if (known !== undefined)
      return known.label === plan.label ? known : undefined
    const account: Account = {
      name: plan.name,
      label: plan.label,
      orgId: `org_${plan.name}`,
      partnerId: `partner_${plan.name}`,
      email: `${plan.name}@linq.test`,
      line: lineOf(plan.name),
      contacts: new Map(),
      subscriptions: [],
    }
    accounts.set(plan.name, account)
    return account
  }

  const chatOf = (account: Account, chatId: string) =>
    chats.find((chat) => chat.id === chatId && chat.account === account.name)
  const chatWith = (account: Account, phone: string) =>
    chats.find(
      (chat) => chat.account === account.name && chat.other.phone === phone,
    )
  const openChat = (account: Account, phone: string) => {
    const existing = chatWith(account, phone)
    if (existing !== undefined) return existing
    const at = now()
    const chat: Chat = {
      id: nextId("chat"),
      serial: chats.length + 1,
      account: account.name,
      owner: {
        id: nextId("hdl"),
        phone: account.line,
        joinedAt: at,
        isMe: true,
      },
      other: { id: nextId("hdl"), phone, joinedAt: at, isMe: false },
      createdAt: at,
      updatedAt: at,
      typing: false,
      readAt: null,
      messages: [],
      idempotency: new Map(),
    }
    chats.push(chat)
    return chat
  }

  const relayed = (
    connectionId: string,
    payload: string,
    headers: RelayHeaders,
  ) => {
    if (relayCut) return false
    const peer = relayConnections.get(connectionId)
    return (
      peer !== undefined && peer.sendText(JSON.stringify({ payload, headers }))
    )
  }

  const delivered = (subscription: Subscription, body: string) => {
    const target = parsedUrl(subscription.targetUrl)
    const connectionId =
      target === undefined ? undefined : RELAY_TARGET.exec(target.pathname)?.[1]
    return (
      connectionId !== undefined &&
      relayed(
        connectionId,
        body,
        signedHeaders(subscription.signingSecret, body),
      )
    )
  }

  const listening = (account: Account, eventType: string) =>
    account.subscriptions.filter(
      (subscription) =>
        subscription.isActive &&
        subscription.subscribedEvents.includes(eventType) &&
        (subscription.phoneNumbers === null ||
          subscription.phoneNumbers.length === 0 ||
          subscription.phoneNumbers.includes(account.line)),
    )

  const storeOutbound = (chat: Chat, outbound: OutboundMessage): Stored => {
    const refusal = partsRefusal(outbound.parts)
    if (refusal !== undefined)
      return { kind: "refused", reply: invalid(refusal) }
    const key = outbound.idempotency_key
    const repeated = key === undefined ? undefined : chat.idempotency.get(key)
    if (repeated !== undefined) return { kind: "stored", message: repeated }
    const unready = outbound.parts.findIndex(
      (part) =>
        part.type === "media" &&
        "attachment_id" in part &&
        (attachments.get(part.attachment_id)?.account !== chat.account ||
          attachments.get(part.attachment_id)?.uploaded !== true),
    )
    if (unready >= 0)
      return {
        kind: "refused",
        reply: invalid(
          `message.parts[${unready}].attachment_id is not an attachment of this account whose upload finished`,
        ),
      }
    const replyTo = outbound.reply_to
    if (
      replyTo !== undefined &&
      !chat.messages.some((message) => message.id === replyTo.message_id)
    )
      return {
        kind: "refused",
        reply: invalid("reply_to.message_id is not a message of this chat"),
      }
    const at = now()
    const message: Message = {
      id: nextId("msg"),
      direction: "outbound",
      parts: outbound.parts.map((part): Part => {
        if (part.type === "text") return { type: "text", value: part.value }
        if ("url" in part) return mediaFromUrl(nextId("med"), part.url)
        const attachment = attachments.get(part.attachment_id)
        return {
          type: "media",
          id: part.attachment_id,
          url: attachment?.downloadUrl ?? "",
          filename: attachment?.filename ?? "attachment",
          mime_type: attachment?.contentType ?? "application/octet-stream",
          size_bytes: attachment?.sizeBytes ?? 0,
        }
      }),
      createdAt: at,
      deliveryStatus: "queued",
      replyTo:
        replyTo === undefined
          ? null
          : {
              messageId: replyTo.message_id,
              partIndex: replyTo.part_index ?? null,
            },
      reactions: [],
    }
    chat.messages.push(message)
    chat.updatedAt = at
    if (key !== undefined) chat.idempotency.set(key, message)
    return { kind: "stored", message }
  }

  const inChat =
    (answer: (call: Call, chat: Chat) => Reply) =>
    (call: Call): Reply => {
      const [chatId = ""] = call.params
      const chat = chatOf(call.account, chatId)
      return chat === undefined
        ? notFound("Chat not found")
        : answer(call, chat)
    }

  const inSubscription =
    (answer: (call: Call, subscription: Subscription) => Reply) =>
    (call: Call): Reply => {
      const [subscriptionId = ""] = call.params
      const subscription = call.account.subscriptions.find(
        (candidate) => candidate.id === subscriptionId,
      )
      return subscription === undefined
        ? notFound("Webhook subscription not found")
        : answer(call, subscription)
    }

  const sharedContacts = (
    call: Call,
    orgId: string | undefined,
    answer: () => Reply,
  ) => {
    if (orgId === undefined || orgId.length === 0)
      return backendError(400, "orgId is required")
    if (orgId !== call.account.orgId) return backendError(403, "Forbidden")
    if (call.account.label !== "Shared") return backendError(400, SHARED_ONLY)
    return answer()
  }

  const accountInfo = (call: Call) =>
    json(200, {
      partnerId: call.account.partnerId,
      orgId: call.account.orgId,
      name: call.account.name,
      email: call.account.email,
      accountInfo: {
        phones: [{ phoneNumber: call.account.line }],
        accountLabel: call.account.label,
      },
    })

  const addContact = (call: Call) => {
    const body = decodeContact(call.body)
    if (Option.isNone(body))
      return backendError(400, "orgId and contactPhone are required")
    return sharedContacts(call, body.value.orgId, () => {
      const phone = normalisedPhone(body.value.contactPhone)
      if (phone === undefined)
        return backendError(
          400,
          "contactPhone must be a phone number in E.164 format, such as +12025551234",
        )
      if (!call.account.contacts.has(phone)) {
        if (call.account.contacts.size >= CONTACT_LIMIT)
          return backendError(400, "Contact limit reached")
        call.account.contacts.set(phone, now())
      }
      return json(200, { contactPhone: phone })
    })
  }

  const listContacts = (call: Call) =>
    sharedContacts(call, call.query.get("orgId") ?? undefined, () =>
      json(200, {
        contacts: [...call.account.contacts].map(
          ([contactPhone, createdAt]) => ({ contactPhone, createdAt }),
        ),
      }),
    )

  const removeContact = (call: Call) => {
    const body = decodeContact(call.body)
    if (Option.isNone(body))
      return backendError(400, "orgId and contactPhone are required")
    return sharedContacts(call, body.value.orgId, () => {
      const phone = normalisedPhone(body.value.contactPhone)
      if (phone === undefined || !call.account.contacts.delete(phone))
        return backendError(404, "Contact not found")
      return json(200, { contactPhone: phone })
    })
  }

  const phoneNumbers = (call: Call) =>
    json(200, {
      phone_numbers: [
        {
          id: `pn_${call.account.name}`,
          phone_number: call.account.line,
          forwarding_number: null,
          line_type: "iMessage",
          line_status: "ACTIVE",
          reputation: {
            status: "HEALTHY",
            doc_url: "https://docs.linqapp.com",
          },
        },
      ],
    })

  const targetRefusal = (
    account: Account,
    targetUrl: string,
    except: string | null,
  ) => {
    if (parsedUrl(targetUrl)?.protocol !== "https:")
      return invalid("target_url must be an https URL")
    return account.subscriptions.some(
      (subscription) =>
        subscription.id !== except && subscription.targetUrl === targetUrl,
    )
      ? conflict("A webhook subscription with this target_url already exists")
      : undefined
  }

  const createSubscription = (call: Call) => {
    const body = decodeSubscriptionCreate(call.body)
    if (Option.isNone(body))
      return invalid("target_url and subscribed_events are required")
    const refusal =
      targetRefusal(call.account, body.value.target_url, null) ??
      eventsRefusal(body.value.subscribed_events) ??
      phonesRefusal(body.value.phone_numbers)
    if (refusal !== undefined) return refusal
    const at = now()
    const subscription: Subscription = {
      id: nextId("ws"),
      targetUrl: body.value.target_url,
      subscribedEvents: body.value.subscribed_events,
      phoneNumbers: body.value.phone_numbers ?? null,
      isActive: true,
      signingSecret: `whsec_${randomBytes(32).toString("base64")}`,
      createdAt: at,
      updatedAt: at,
    }
    call.account.subscriptions.push(subscription)
    return json(201, {
      ...subscriptionJson(subscription),
      signing_secret: subscription.signingSecret,
    })
  }

  const listSubscriptions = (call: Call) =>
    json(200, {
      subscriptions: call.account.subscriptions.map(subscriptionJson),
    })

  const getSubscription = inSubscription((_call, subscription) =>
    json(200, subscriptionJson(subscription)),
  )

  const updateSubscription = inSubscription((call, subscription) => {
    const body = decodeSubscriptionUpdate(call.body)
    if (Option.isNone(body))
      return invalid(
        "The update takes target_url, subscribed_events, is_active and phone_numbers",
      )
    const update = body.value
    const refusal =
      (update.target_url === undefined
        ? undefined
        : targetRefusal(call.account, update.target_url, subscription.id)) ??
      (update.subscribed_events === undefined
        ? undefined
        : eventsRefusal(update.subscribed_events)) ??
      phonesRefusal(update.phone_numbers)
    if (refusal !== undefined) return refusal
    if (update.target_url !== undefined)
      subscription.targetUrl = update.target_url
    if (update.subscribed_events !== undefined)
      subscription.subscribedEvents = update.subscribed_events
    if (update.is_active !== undefined) subscription.isActive = update.is_active
    if (update.phone_numbers !== undefined)
      subscription.phoneNumbers = update.phone_numbers
    subscription.updatedAt = now()
    return json(200, subscriptionJson(subscription))
  })

  const deleteSubscription = inSubscription((call, subscription) => {
    call.account.subscriptions.splice(
      call.account.subscriptions.indexOf(subscription),
      1,
    )
    return NO_CONTENT
  })

  const listChats = (call: Call) => {
    const from = call.query.get("from")
    if (from !== null && !PHONE.test(from))
      return invalid("from must be a phone number in E.164 format")
    if (from !== null && from !== call.account.line)
      return forbidden("This phone number does not belong to your account")
    const page = paged(
      chats
        .filter((chat) => chat.account === call.account.name)
        .sort(newestChatFirst),
      call.query,
    )
    if (page.kind === "refused") return invalid(page.message)
    return json(200, {
      chats: page.items.map(chatJson),
      next_cursor: page.nextCursor,
    })
  }

  const getChat = inChat((_call, chat) => json(200, chatJson(chat)))

  const listMessages = inChat((call, chat) => {
    const page = paged([...chat.messages].reverse(), call.query)
    if (page.kind === "refused") return invalid(page.message)
    return json(200, {
      messages: page.items.map((message) => messageJson(chat, message)),
      next_cursor: page.nextCursor,
    })
  })

  const sendMessage = inChat((call, chat) => {
    const body = decodeSend(call.body)
    if (Option.isNone(body))
      return invalid("message.parts must be a list of text and media parts")
    const stored = storeOutbound(chat, body.value.message)
    if (stored.kind === "refused") return stored.reply
    return json(202, {
      chat_id: chat.id,
      message: acceptedJson(stored.message),
    })
  })

  const createChat = (call: Call) => {
    const body = decodeCreateChat(call.body)
    if (Option.isNone(body)) return invalid("from, to and message are required")
    if (body.value.from !== call.account.line)
      return forbidden("from is not a phone number of your account")
    const [handle, ...others] = body.value.to
    if (handle === undefined || others.length > 0)
      return invalid(
        "The stand-in opens one-to-one chats only: to must name one handle",
      )
    if (!PHONE.test(handle))
      return invalid("to must hold phone numbers in E.164 format")
    const refusal = partsRefusal(body.value.message.parts)
    if (refusal !== undefined) return invalid(refusal)
    const existing = chatWith(call.account, handle)
    const texted =
      existing?.messages.some((message) => message.direction === "inbound") ??
      false
    if (call.account.label === "Shared" && !texted)
      return forbidden(
        "This contact has not texted your Shared line yet; a Shared line answers only after they text it first",
      )
    const chat = existing ?? openChat(call.account, handle)
    const stored = storeOutbound(chat, body.value.message)
    if (stored.kind === "refused") return stored.reply
    return json(201, {
      chat: chatJson(chat),
      message: acceptedJson(stored.message),
    })
  }

  const markRead = inChat((_call, chat) => {
    chat.readAt = now()
    return NO_CONTENT
  })

  const startTyping = inChat((_call, chat) => {
    chat.typing = true
    return NO_CONTENT
  })

  const stopTyping = inChat((_call, chat) => {
    chat.typing = false
    return NO_CONTENT
  })

  const createAttachment = (call: Call) => {
    const body = decodeAttachmentCreate(call.body)
    if (Option.isNone(body))
      return invalid("filename, content_type and size_bytes are required")
    const { filename, content_type, size_bytes } = body.value
    if (filename.length === 0 || filename.length > 255)
      return invalid("filename must be 1 to 255 characters")
    if (size_bytes < 1 || size_bytes > ATTACHMENT_LIMIT)
      return invalid(`size_bytes must be 1 to ${ATTACHMENT_LIMIT}`)
    const id = randomBytes(16).toString("hex")
    const expiresAt = Date.now() + UPLOAD_LIFETIME_MS
    const attachment: Attachment = {
      id,
      account: call.account.name,
      filename,
      contentType: content_type,
      sizeBytes: size_bytes,
      downloadUrl: `${call.origin}/media/${id}`,
      expiresAt,
      uploaded: false,
    }
    attachments.set(id, attachment)
    return json(200, {
      attachment_id: id,
      upload_url: `${call.origin}/uploads/${id}`,
      download_url: attachment.downloadUrl,
      http_method: "PUT",
      expires_at: new Date(expiresAt).toISOString(),
      required_headers: {
        "Content-Type": content_type,
        "Content-Length": String(size_bytes),
      },
    })
  }

  const upload = (request: IncomingMessage, id: string, raw: Buffer) => {
    const attachment = attachments.get(id)
    if (attachment === undefined) return notFound("Upload not found")
    if (Date.now() > attachment.expiresAt)
      return forbidden("The upload URL has expired")
    if (headerText(request.headers["content-type"]) !== attachment.contentType)
      return forbidden("Content-Type is not the required header's value")
    if (raw.length !== attachment.sizeBytes)
      return invalid(
        `The upload holds ${raw.length} bytes, not the ${attachment.sizeBytes} its size_bytes named`,
      )
    attachment.uploaded = true
    media.set(id, { bytes: raw, mimeType: attachment.contentType })
    return { status: 200, body: "", contentType: "text/plain" }
  }

  const react = (call: Call) => {
    const [messageId = ""] = call.params
    const message = chats
      .filter((chat) => chat.account === call.account.name)
      .flatMap((chat) => chat.messages)
      .find((candidate) => candidate.id === messageId)
    if (message === undefined) return notFound("Message not found")
    const body = decodeReaction(call.body)
    if (Option.isNone(body))
      return invalid(
        `operation must be add or remove, and type one of ${REACTION_TYPES.join(", ")}`,
      )
    const { operation, type } = body.value
    message.reactions =
      operation === "remove"
        ? message.reactions.filter((reaction) => reaction !== type)
        : message.reactions.includes(type)
          ? message.reactions
          : [...message.reactions, type]
    return json(200, { message_id: message.id, operation, type })
  }

  const partnerPath = (rest: string) => new RegExp(`^${PARTNER}/${rest}$`, "u")
  const routes: ReadonlyArray<Route> = [
    { method: "GET", path: /^\/cli\/account-info$/u, answer: accountInfo },
    { method: "POST", path: /^\/cli\/contacts\/add$/u, answer: addContact },
    { method: "GET", path: /^\/cli\/contacts$/u, answer: listContacts },
    {
      method: "POST",
      path: /^\/cli\/contacts\/remove$/u,
      answer: removeContact,
    },
    { method: "GET", path: partnerPath("phone_numbers"), answer: phoneNumbers },
    {
      method: "POST",
      path: partnerPath("webhook-subscriptions"),
      answer: createSubscription,
    },
    {
      method: "GET",
      path: partnerPath("webhook-subscriptions"),
      answer: listSubscriptions,
    },
    {
      method: "GET",
      path: partnerPath("webhook-subscriptions/([^/]+)"),
      answer: getSubscription,
    },
    {
      method: "PUT",
      path: partnerPath("webhook-subscriptions/([^/]+)"),
      answer: updateSubscription,
    },
    {
      method: "DELETE",
      path: partnerPath("webhook-subscriptions/([^/]+)"),
      answer: deleteSubscription,
    },
    { method: "GET", path: partnerPath("chats"), answer: listChats },
    { method: "POST", path: partnerPath("chats"), answer: createChat },
    { method: "GET", path: partnerPath("chats/([^/]+)"), answer: getChat },
    {
      method: "GET",
      path: partnerPath("chats/([^/]+)/messages"),
      answer: listMessages,
    },
    {
      method: "POST",
      path: partnerPath("chats/([^/]+)/messages"),
      answer: sendMessage,
    },
    {
      method: "POST",
      path: partnerPath("chats/([^/]+)/read"),
      answer: markRead,
    },
    {
      method: "POST",
      path: partnerPath("chats/([^/]+)/typing"),
      answer: startTyping,
    },
    {
      method: "DELETE",
      path: partnerPath("chats/([^/]+)/typing"),
      answer: stopTyping,
    },
    {
      method: "POST",
      path: partnerPath("messages/([^/]+)/reactions"),
      answer: react,
    },
    {
      method: "POST",
      path: partnerPath("attachments"),
      answer: createAttachment,
    },
  ]

  const replyFor = (request: IncomingMessage, raw: Buffer): Reply => {
    const url = new URL(request.url ?? "/", "https://linq.test")
    const method = request.method ?? "GET"
    const relayTarget = RELAY_TARGET.exec(url.pathname)?.[1]
    if (method === "POST" && relayTarget !== undefined) {
      relayed(relayTarget, raw.toString("utf8"), relayHeadersOf(request))
      return RELAYED
    }
    const uploadId = UPLOAD_PATH.exec(url.pathname)?.[1]
    if (method === "PUT" && uploadId !== undefined)
      return upload(request, uploadId, raw)
    const mediaId = MEDIA_PATH.exec(url.pathname)?.[1]
    if (method === "GET" && mediaId !== undefined) {
      const found = media.get(mediaId)
      if (found === undefined) return notFound("Media not found")
      if ((found.failFetches ?? 0) > 0) {
        found.failFetches = (found.failFetches ?? 0) - 1
        return linqError(503, 1503, "Media is not available yet")
      }
      return { status: 200, body: found.bytes, contentType: found.mimeType }
    }
    const route = routes.find(
      (candidate) =>
        candidate.method === method && candidate.path.test(url.pathname),
    )
    if (route === undefined) return notFound("Not found")
    const account = accountForKey(presentedKey(request.headers.authorization))
    if (account === undefined) return INVALID_TOKEN
    return route.answer({
      account,
      params: route.path.exec(url.pathname)?.slice(1) ?? [],
      query: url.searchParams,
      body: raw.toString("utf8"),
      origin: `https://${request.headers.host ?? "localhost"}`,
    })
  }

  const forgetPeer = (peer: WebSocketPeer) => {
    relayPeers.delete(peer)
    const connectionId = peerConnections.get(peer)
    peerConnections.delete(peer)
    if (connectionId !== undefined) relayConnections.delete(connectionId)
  }

  const connectionOf = (peer: WebSocketPeer) => {
    const known = peerConnections.get(peer)
    if (known !== undefined) return known
    const connectionId = randomBytes(9).toString("base64url")
    peerConnections.set(peer, connectionId)
    relayConnections.set(connectionId, peer)
    return connectionId
  }

  const cutRelay = () => {
    relayCut = true
    for (const peer of relayPeers.keys())
      peer.close(CLOSE_GOING_AWAY, "Relay cut")
  }

  const stallRelay = () => {
    for (const peer of relayPeers.keys()) peer.stall()
  }

  const storeMedia = (
    item: NonNullable<InboundText["media"]>[number],
    origin: string,
  ): MediaPart => {
    const id = nextId("med")
    const bytes =
      item.dataBase64 === undefined
        ? Buffer.from(item.text ?? "", "utf8")
        : Buffer.from(item.dataBase64, "base64")
    media.set(id, {
      bytes,
      mimeType: item.mimeType,
      ...(item.failFetches === undefined
        ? {}
        : { failFetches: item.failFetches }),
    })
    return {
      type: "media",
      id,
      url: `${origin}/media/${id}`,
      filename: item.filename,
      mime_type: item.mimeType,
      size_bytes: bytes.byteLength,
    }
  }

  const deliverText = (account: Account, body: string) =>
    listening(account, "message.received").map((subscription) => ({
      subscriptionId: subscription.id,
      delivered: delivered(subscription, body),
    }))

  const receiveText = (text: InboundText, origin: string) =>
    Effect.gen(function* () {
      const known = [...accounts.values()]
      const account =
        text.to === undefined
          ? known.length === 1
            ? known[0]
            : undefined
          : known.find((candidate) => candidate.line === text.to)
      if (account === undefined)
        return yield* driverError(
          "invalid_input",
          text.to === undefined
            ? `The Linq stand-in knows ${known.length} accounts; name the line to text with to.`
            : `No Linq account the stand-in knows has the line ${text.to}; an account is known once its key reaches the stand-in.`,
        )
      if (text.body.length === 0 && (text.media ?? []).length === 0)
        return yield* driverError(
          "invalid_input",
          "A text needs a body or media.",
        )
      if (account.label === "Shared" && !account.contacts.has(text.from))
        return {
          routed: false,
          chatId: null,
          messageId: null,
          deliveries: [],
        }
      const stored = (text.media ?? []).map((item) => storeMedia(item, origin))
      const parts: ReadonlyArray<Part> =
        text.body.length === 0
          ? stored
          : [{ type: "text", value: text.body }, ...stored]
      const chat = openChat(account, text.from)
      const at = now()
      const message: Message = {
        id: nextId("msg"),
        direction: "inbound",
        parts,
        createdAt: at,
        deliveryStatus: "received",
        replyTo: null,
        reactions: [],
      }
      chat.messages.push(message)
      chat.updatedAt = at
      const body = JSON.stringify({
        api_version: "v3",
        webhook_version: WEBHOOK_VERSION,
        event_type: "message.received",
        event_id: nextId("evt"),
        created_at: at,
        trace_id: nextId("trace"),
        partner_id: account.partnerId,
        data: {
          id: message.id,
          chat: {
            id: chat.id,
            is_group: false,
            owner_handle: handleJson(chat.owner),
            health_status: { status: "HEALTHY" },
          },
          direction: "inbound",
          parts,
          sender_handle: handleJson(chat.other),
          service: "iMessage",
          sent_at: at,
          delivered_at: null,
          read_at: null,
        },
      })
      inboundEvents.set(message.id, { account, chatId: chat.id, body })
      return {
        routed: true,
        chatId: chat.id,
        messageId: message.id,
        deliveries: text.pushed === false ? [] : deliverText(account, body),
      }
    })

  const state = () => ({
    accounts: [...accounts.values()].map((account) => ({
      name: account.name,
      orgId: account.orgId,
      line: account.line,
      accountLabel: account.label,
      contacts: [...account.contacts.keys()],
      subscriptions: account.subscriptions.map((subscription) => ({
        id: subscription.id,
        target_url: subscription.targetUrl,
        subscribed_events: subscription.subscribedEvents,
        is_active: subscription.isActive,
      })),
      openSockets: [...relayPeers.values()].filter(
        (name) => name === account.name,
      ).length,
      stalledSockets: [...relayPeers.entries()].filter(
        ([peer, name]) => name === account.name && peer.isStalled(),
      ).length,
    })),
    chats: chats.map((chat) => ({
      id: chat.id,
      line: chat.owner.phone,
      handle: chat.other.phone,
      typing: chat.typing,
      readAt: chat.readAt,
      messages: chat.messages.map((message) => ({
        id: message.id,
        direction: message.direction,
        text: textOf(message.parts),
        parts: message.parts,
        reactions: message.reactions,
        replyTo: message.replyTo,
        createdAt: message.createdAt,
      })),
    })),
    relay: relayCut ? "cut" : "open",
  })

  return {
    answer: (served: {
      readonly request: IncomingMessage
      readonly response: ServerResponse
      readonly body: Buffer
    }) => {
      const reply = replyFor(served.request, served.body)
      served.response.writeHead(reply.status, {
        "content-type": reply.contentType,
      })
      if (reply.status === 204) served.response.end()
      else served.response.end(reply.body)
    },
    upgrade: (upgraded: {
      readonly request: IncomingMessage
      readonly socket: Duplex
      readonly head: Buffer
    }) => {
      const url = new URL(upgraded.request.url ?? "/", "https://linq.test")
      if (url.pathname !== RELAY_SOCKET_PATH) {
        upgraded.socket.end(
          "HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n",
        )
        return
      }
      const account = accountForKey(url.searchParams.get("token") ?? "")
      const peer = upgradeToWebSocket({
        request: upgraded.request,
        socket: upgraded.socket,
        head: upgraded.head,
        onText: (opened, text) => {
          if (account === undefined || relayCut) return
          if (Option.isNone(decodeRelayInit(text))) return
          opened.sendText(
            JSON.stringify({ connectionId: connectionOf(opened) }),
          )
        },
        onClosed: forgetPeer,
      })
      if (peer === undefined) return
      if (relayCut) peer.close(CLOSE_TRY_AGAIN, "Try Again Later")
      else if (account === undefined)
        peer.close(CLOSE_UNAUTHORIZED, "Unauthorized")
      else relayPeers.set(peer, account.name)
    },
    control: (input: LinqControl, origin: string) =>
      Effect.gen(function* () {
        if (input.redeliver !== undefined && input.text !== undefined)
          return yield* driverError(
            "invalid_input",
            "Choose a new Linq text or a message to redeliver.",
          )
        if (input.relay === "cut") cutRelay()
        if (input.relay === "stalled") stallRelay()
        if (input.relay === "restored") relayCut = false
        if (input.redeliver !== undefined) {
          const { messageId, timeoutMs = 0 } = input.redeliver
          const event = inboundEvents.get(messageId)
          if (event === undefined)
            return yield* driverError(
              "invalid_input",
              "Unknown inbound Linq message.",
            )
          const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
          while (true) {
            const deliveries = deliverText(event.account, event.body)
            const remaining = deadline - (yield* Clock.currentTimeMillis)
            if (
              deliveries.some((receipt) => receipt.delivered) ||
              remaining <= 0
            )
              return {
                routed: true,
                chatId: event.chatId,
                messageId,
                deliveries,
                state: state(),
              }
            yield* Effect.sleep(Math.min(remaining, 500))
          }
        }
        if (input.text === undefined) return { state: state() }
        const received = yield* receiveText(input.text, origin)
        return { ...received, state: state() }
      }),
  }
}
