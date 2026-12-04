import type { IncomingMessage, ServerResponse } from "node:http"
import { Option, Schema } from "effect"
import type { McpEventsControl } from "#environment-driver/contracts"

const SITE_MCP_PATH = "/mcp"
const MODERN_PROTOCOL = "2026-07-28"
const EVENTS_EXTENSION = "io.modelcontextprotocol/events"
const SUBSCRIPTION_ID = "io.modelcontextprotocol/subscriptionId"
const HEARTBEAT_FLOOR_MS = 1_000
const EVENTS_KEPT = 1_000

type Json = typeof Schema.Json.Type

const ChannelArgumentsSchema = Schema.Struct({ channel: Schema.String })

const RequestSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Union([Schema.String, Schema.Number]),
  method: Schema.String,
  params: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
})
const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(RequestSchema),
)

const SubscribeSchema = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
  heartbeatMs: Schema.optional(Schema.Number),
})
const decodeSubscribe = Schema.decodeUnknownOption(SubscribeSchema)

const channelInput = {
  type: "object",
  properties: {
    channel: {
      type: "string",
      description: "The channel to hear events on.",
      "x-mcp-header": "Channel",
    },
  },
  required: ["channel"],
  additionalProperties: false,
}

const notePayload = {
  type: "object",
  properties: {
    channel: { type: "string" },
    text: { type: "string" },
  },
}

const EVENT_TYPES = [
  {
    name: "note.posted",
    description: "A note was posted on a channel.",
    delivery: ["poll", "push"],
    inputSchema: channelInput,
    payloadSchema: notePayload,
  },
  {
    name: "note.flagged",
    description: "A note was flagged on a channel; offered by poll only.",
    delivery: ["poll"],
    inputSchema: channelInput,
    payloadSchema: notePayload,
  },
  {
    name: "note.mailed",
    description: "A note was mailed; offered by webhook only.",
    delivery: ["webhook"],
    inputSchema: channelInput,
    payloadSchema: notePayload,
  },
] as const

type HeldEvent = {
  readonly seq: number
  readonly eventId: string
  readonly name: string
  readonly channel: string
  readonly timestamp: string
  readonly data: Readonly<Record<string, Json>>
}

type OpenStream = {
  readonly id: string | number
  readonly name: string
  readonly channel: string
  readonly response: ServerResponse
  readonly timer: ReturnType<typeof setInterval>
  sent: number
}

function cursorOf(seq: number) {
  return `seq:${seq}`
}

function seqOf(cursor: string | null | undefined) {
  if (cursor === null || cursor === undefined) return null
  const match = /^seq:(\d+)$/u.exec(cursor)
  return match === null ? null : Number(match[1])
}

function json(response: ServerResponse, status: number, body: Json) {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

function frame(response: ServerResponse, message: Json) {
  response.write(`data: ${JSON.stringify(message)}\n\n`)
}

function modernRequest(request: IncomingMessage) {
  return request.headers["mcp-protocol-version"] === MODERN_PROTOCOL
}

export function makeSiteMcpEvents() {
  const held: Array<HeldEvent> = []
  const streams = new Set<OpenStream>()
  let seq = 0
  let floor = 0
  let nextPollMs = 5_000
  let heartbeatMs = 15_000
  let refuse: "none" | "forbidden" = "none"
  let polls = 0
  let streamsOpened = 0
  let headerMismatches = 0

  const typeOf = (name: string) =>
    EVENT_TYPES.find((type) => type.name === name)

  const occurrence = (event: HeldEvent) => ({
    eventId: event.eventId,
    name: event.name,
    timestamp: event.timestamp,
    data: event.data,
  })

  const after = (input: {
    readonly name: string
    readonly channel: string
    readonly seq: number
  }) =>
    held.filter(
      (event) =>
        event.seq > input.seq &&
        event.name === input.name &&
        event.channel === input.channel,
    )

  const subscribedFrom = (cursor: string | null | undefined) => {
    const asked = seqOf(cursor)
    if (asked === null) return { from: seq, truncated: false }
    return asked < floor
      ? { from: floor, truncated: true }
      : { from: asked, truncated: false }
  }

  const error = (
    response: ServerResponse,
    id: string | number,
    status: number,
    code: number,
    message: string,
  ) => json(response, status, { jsonrpc: "2.0", id, error: { code, message } })

  const headersMatch = (
    request: IncomingMessage,
    name: string,
    channel: string,
  ) =>
    request.headers["mcp-name"] === name &&
    request.headers["mcp-param-channel"] === channel

  const subscription = (
    request: IncomingMessage,
    response: ServerResponse,
    id: string | number,
    params: Readonly<Record<string, Json>> | undefined,
  ) => {
    const subscribed = Option.getOrUndefined(decodeSubscribe(params))
    if (subscribed === undefined) {
      error(response, id, 400, -32602, "A subscription names its event.")
      return undefined
    }
    const type = typeOf(subscribed.name)
    if (type === undefined) {
      error(response, id, 404, -32023, `No event ${subscribed.name}.`)
      return undefined
    }
    const channel = Option.getOrUndefined(
      Schema.decodeUnknownOption(ChannelArgumentsSchema)(subscribed.arguments),
    )?.channel
    if (channel === undefined) {
      error(response, id, 400, -32602, "The arguments need a channel.")
      return undefined
    }
    if (!headersMatch(request, subscribed.name, channel)) {
      headerMismatches += 1
      error(
        response,
        id,
        400,
        -32020,
        "Mcp-Name or Mcp-Param-Channel does not match the body.",
      )
      return undefined
    }
    if (refuse === "forbidden") {
      error(response, id, 403, -32024, "Forbidden")
      return undefined
    }
    return { type, channel, subscribed }
  }

  const poll = (
    request: IncomingMessage,
    response: ServerResponse,
    id: string | number,
    params: Readonly<Record<string, Json>> | undefined,
  ) => {
    const asked = subscription(request, response, id, params)
    if (asked === undefined) return
    if (!asked.type.delivery.some((mode) => mode === "poll"))
      return error(response, id, 400, -32026, "Unsupported")
    polls += 1
    const { from, truncated } = subscribedFrom(asked.subscribed.cursor)
    const events = after({
      name: asked.type.name,
      channel: asked.channel,
      seq: from,
    })
    const last = events.at(-1)?.seq ?? Math.max(from, seq)
    json(response, 200, {
      jsonrpc: "2.0",
      id,
      result: {
        resultType: "complete",
        events: events.map(occurrence),
        cursor: cursorOf(asked.subscribed.cursor === null ? seq : last),
        truncated,
        hasMore: false,
        nextPollMs,
      },
    })
  }

  const stream = (
    request: IncomingMessage,
    response: ServerResponse,
    id: string | number,
    params: Readonly<Record<string, Json>> | undefined,
  ) => {
    const asked = subscription(request, response, id, params)
    if (asked === undefined) return
    if (!asked.type.delivery.some((mode) => mode === "push"))
      return error(response, id, 400, -32026, "Unsupported")
    streamsOpened += 1
    const granted = Math.max(
      HEARTBEAT_FLOOR_MS,
      Math.min(asked.subscribed.heartbeatMs ?? heartbeatMs, heartbeatMs),
    )
    const { from, truncated } = subscribedFrom(asked.subscribed.cursor)
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "x-accel-buffering": "no",
    })
    const meta = { [SUBSCRIPTION_ID]: id }
    frame(response, {
      jsonrpc: "2.0",
      method: "notifications/events/active",
      params: {
        cursor: cursorOf(from),
        truncated,
        heartbeatMs: granted,
        _meta: meta,
      },
    })
    const open: OpenStream = {
      id,
      name: asked.type.name,
      channel: asked.channel,
      response,
      sent: from,
      timer: setInterval(() => {
        frame(response, {
          jsonrpc: "2.0",
          method: "notifications/events/heartbeat",
          params: { cursor: cursorOf(Math.max(open.sent, seq)), _meta: meta },
        })
      }, granted),
    }
    streams.add(open)
    const close = () => {
      clearInterval(open.timer)
      streams.delete(open)
    }
    response.once("close", close)
    push(open)
  }

  function push(open: OpenStream) {
    for (const event of after({
      name: open.name,
      channel: open.channel,
      seq: open.sent,
    })) {
      frame(open.response, {
        jsonrpc: "2.0",
        method: "notifications/events/event",
        params: {
          ...occurrence(event),
          cursor: cursorOf(event.seq),
          _meta: { [SUBSCRIPTION_ID]: open.id },
        },
      })
      open.sent = event.seq
    }
  }

  const answerModern = (
    request: IncomingMessage,
    response: ServerResponse,
    body: string,
  ) => {
    const message = Option.getOrUndefined(decodeRequest(body))
    if (message === undefined)
      return json(response, 400, {
        jsonrpc: "2.0",
        error: { code: -32700, message: "Parse error" },
      })
    const { id, method, params } = message
    if (request.headers["mcp-method"] !== method) {
      headerMismatches += 1
      return error(
        response,
        id,
        400,
        -32020,
        "Mcp-Method does not match the body.",
      )
    }
    if (method === "server/discover")
      return json(response, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          supportedVersions: [MODERN_PROTOCOL],
          capabilities: { tools: {}, extensions: { [EVENTS_EXTENSION]: {} } },
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "site",
              version: "1.0.0",
            },
          },
        },
      })
    if (method === "events/list")
      return json(response, 200, {
        jsonrpc: "2.0",
        id,
        result: { resultType: "complete", events: EVENT_TYPES },
      })
    if (method === "events/poll") return poll(request, response, id, params)
    if (method === "events/stream") return stream(request, response, id, params)
    return error(response, id, 404, -32601, `Method not found: ${method}`)
  }

  return {
    answers: (request: IncomingMessage, path: string) =>
      path === SITE_MCP_PATH &&
      request.method === "POST" &&
      modernRequest(request),
    answer: (input: {
      readonly request: IncomingMessage
      readonly response: ServerResponse
      readonly body: string
    }) => answerModern(input.request, input.response, input.body),
    control: (control: McpEventsControl) => {
      if (control.nextPollMs !== undefined) nextPollMs = control.nextPollMs
      if (control.heartbeatMs !== undefined) heartbeatMs = control.heartbeatMs
      if (control.refuse !== undefined) refuse = control.refuse
      if (control.truncate === true) floor = seq
      if (control.dropStreams === true)
        for (const open of streams) {
          clearInterval(open.timer)
          streams.delete(open)
          open.response.destroy()
        }
      const emitted = control.emit
      if (emitted !== undefined) {
        seq += 1
        held.push({
          seq,
          eventId: emitted.eventId ?? `evt-${seq}`,
          name: emitted.name,
          channel: emitted.channel,
          timestamp: new Date().toISOString(),
          data: { channel: emitted.channel, ...emitted.data },
        })
        if (held.length > EVENTS_KEPT) held.shift()
        for (const open of streams) push(open)
      }
      return {
        seq,
        floor,
        events: held.length,
        polls,
        streamsOpened,
        streamsOpen: streams.size,
        headerMismatches,
        nextPollMs,
        heartbeatMs,
        refuse,
      }
    },
  }
}
