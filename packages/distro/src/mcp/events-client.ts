import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { McpClient, McpClientError, McpProtocol } from "effect/ai"
import * as Sse from "effect/encoding/Sse"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { Data, Effect, Option, Schema, Stream } from "effect"
import { distroVersion } from "#outer/gateway/version"

export const MCP_EVENTS_PROTOCOL_VERSION = "2026-07-28"
export const MCP_EVENTS_EXTENSION = "io.modelcontextprotocol/events"

const LIST_PAGES_MAX = 64

type McpEventsProblemKind =
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "unauthorized"
  | "unsupported"
  | "invalid"
  | "not_modern"
  | "unavailable"

export class McpEventsProblem extends Data.TaggedError("McpEventsProblem")<{
  readonly kind: McpEventsProblemKind
  readonly message: string
  readonly retryAfterMs?: number | undefined
}> {}

export type McpEventsServer = {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly fetch: FetchLike
}

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)

const RpcErrorSchema = Schema.Struct({
  code: Schema.Number,
  message: Schema.String,
  data: Schema.optional(Schema.Json),
})

const RpcResponseSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(
    Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
  ),
  result: Schema.optional(JsonRecordSchema),
  error: Schema.optional(RpcErrorSchema),
  method: Schema.optional(Schema.String),
  params: Schema.optional(JsonRecordSchema),
})
type RpcResponse = typeof RpcResponseSchema.Type

const decodeRpcResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(RpcResponseSchema),
)

const McpEventDeliverySchema = Schema.Literals(["poll", "push", "webhook"])

export const McpEventTypeSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1)),
  description: Schema.optional(Schema.String),
  delivery: Schema.Array(McpEventDeliverySchema).check(Schema.isMinLength(1)),
  inputSchema: JsonRecordSchema,
  payloadSchema: Schema.optional(JsonRecordSchema),
})
export type McpEventType = typeof McpEventTypeSchema.Type

const DiscoverResultSchema = Schema.Struct({
  supportedVersions: Schema.optional(Schema.Array(Schema.String)),
  capabilities: Schema.optional(
    Schema.Struct({
      extensions: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
})

const ListResultSchema = Schema.Struct({
  events: Schema.Array(Schema.Json),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
})

const OccurrenceSchema = Schema.Struct({
  eventId: Schema.String.check(Schema.isMinLength(1)),
  name: Schema.String,
  timestamp: Schema.String,
  data: JsonRecordSchema,
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
})
export type McpEventOccurrence = typeof OccurrenceSchema.Type

const PollResultSchema = Schema.Struct({
  events: Schema.Array(OccurrenceSchema),
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
  truncated: Schema.optional(Schema.Boolean),
  hasMore: Schema.optional(Schema.Boolean),
  nextPollMs: Schema.optional(Schema.Number),
})

const ActiveSchema = Schema.Struct({
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
  truncated: Schema.optional(Schema.Boolean),
  heartbeatMs: Schema.optional(Schema.Number),
})
const HeartbeatSchema = Schema.Struct({
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
})
const StreamErrorSchema = Schema.Struct({ error: RpcErrorSchema })

export type McpEventsStreamFrame =
  | {
      readonly kind: "active"
      readonly cursor: string | null
      readonly truncated: boolean
      readonly heartbeatMs: number | null
    }
  | { readonly kind: "event"; readonly occurrence: McpEventOccurrence }
  | { readonly kind: "heartbeat"; readonly cursor: string | null }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "terminated"; readonly problem: McpEventsProblem }

const HEADER_SAFE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/u
const SENTINEL = /^=\?base64\?.*\?=$/u

function headerValue(value: string) {
  return HEADER_SAFE.test(value) && !SENTINEL.test(value)
    ? value
    : `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`
}

function scalarHeader(value: Schema.Json) {
  if (typeof value === "string") return headerValue(value)
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number" && Number.isSafeInteger(value))
    return String(value)
  return undefined
}

const decodeRecord = Schema.decodeUnknownOption(JsonRecordSchema)

function mcpParamHeaders(input: {
  readonly inputSchema: Readonly<Record<string, Schema.Json>>
  readonly arguments: Readonly<Record<string, Schema.Json>>
}) {
  const headers: Record<string, string> = {}
  const visit = (
    schema: Readonly<Record<string, Schema.Json>>,
    value: Readonly<Record<string, Schema.Json>>,
  ) => {
    const properties = Option.getOrUndefined(decodeRecord(schema["properties"]))
    if (properties === undefined) return
    for (const [name, child] of Object.entries(properties)) {
      const childSchema = Option.getOrUndefined(decodeRecord(child))
      const present = value[name]
      if (
        childSchema === undefined ||
        present === undefined ||
        present === null
      )
        continue
      const annotated = childSchema["x-mcp-header"]
      if (
        typeof annotated === "string" &&
        /^[a-z0-9_-]{1,64}$/iu.test(annotated)
      ) {
        const encoded = scalarHeader(present)
        if (encoded !== undefined) headers[`mcp-param-${annotated}`] = encoded
        continue
      }
      const nested = Option.getOrUndefined(decodeRecord(present))
      if (nested !== undefined) visit(childSchema, nested)
    }
  }
  visit(input.inputSchema, input.arguments)
  return headers
}

function problemOfRpc(error: {
  readonly code: number
  readonly message: string
}) {
  const message = error.message
  switch (error.code) {
    case -32024:
      return new McpEventsProblem({ kind: "forbidden", message })
    case -32023:
      return new McpEventsProblem({ kind: "not_found", message })
    case -32025:
      return new McpEventsProblem({ kind: "rate_limited", message })
    case -32026:
    case -32601:
      return new McpEventsProblem({ kind: "unsupported", message })
    case -32602:
      return new McpEventsProblem({ kind: "invalid", message })
    case -32022:
      return new McpEventsProblem({ kind: "not_modern", message })
    default:
      return new McpEventsProblem({ kind: "unavailable", message })
  }
}

function retryAfterMs(value: string | undefined) {
  if (value === undefined) return undefined
  const seconds = Number(value)
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : undefined
}

function problemOfStatus(input: {
  readonly status: number
  readonly code?: number | undefined
  readonly description?: string | undefined
  readonly retryAfter?: string | undefined
}) {
  if (input.code !== undefined)
    return problemOfRpc({
      code: input.code,
      message: input.description ?? `The MCP server answered ${input.status}.`,
    })
  const message = `The MCP server answered ${input.status}.`
  if (input.status === 401)
    return new McpEventsProblem({ kind: "unauthorized", message })
  if (input.status === 403)
    return new McpEventsProblem({ kind: "forbidden", message })
  if (input.status === 404)
    return new McpEventsProblem({ kind: "not_found", message })
  if (input.status === 429)
    return new McpEventsProblem({
      kind: "rate_limited",
      message,
      retryAfterMs: retryAfterMs(input.retryAfter),
    })
  if (input.status === 400 || input.status === 405)
    return new McpEventsProblem({ kind: "not_modern", message })
  return new McpEventsProblem({ kind: "unavailable", message })
}

function problemOfClient(error: McpClientError.McpClientError) {
  const reason = error.reason
  switch (reason._tag) {
    case "HttpError":
      return problemOfStatus(reason)
    case "ProtocolError":
    case "LimitError":
    case "ValidationError":
      return new McpEventsProblem({ kind: "invalid", message: error.message })
    case "UnsupportedError":
    case "ConfigurationError":
      return new McpEventsProblem({
        kind: "unsupported",
        message: error.message,
      })
    default:
      return new McpEventsProblem({
        kind: "unavailable",
        message: `The MCP server was not reached: ${error.message}`,
      })
  }
}

function fetchOf(fetch: FetchLike): typeof globalThis.fetch {
  return Object.assign(
    (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => fetch(input instanceof Request ? input.url : input, init),
    globalThis.fetch,
  )
}

function overServer<A, E, R>(
  server: McpEventsServer,
  effect: Effect.Effect<A, E, R>,
) {
  return effect.pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, fetchOf(server.fetch)),
  )
}

let nextRequestId = 0

function requestMeta() {
  return {
    "io.modelcontextprotocol/protocolVersion": MCP_EVENTS_PROTOCOL_VERSION,
    "io.modelcontextprotocol/clientInfo": {
      name: "outer",
      version: distroVersion,
    },
    "io.modelcontextprotocol/clientCapabilities": {
      extensions: { [MCP_EVENTS_EXTENSION]: {} },
    },
  }
}

function routing(input: {
  readonly name?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
}) {
  return input.name === undefined
    ? { ...input.extraHeaders }
    : { ...input.extraHeaders, "mcp-name": headerValue(input.name) }
}

function sendRequest(input: {
  readonly server: McpEventsServer
  readonly method: string
  readonly params: Readonly<Record<string, Schema.Json>>
  readonly name?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
}) {
  nextRequestId += 1
  const id = nextRequestId
  return overServer(
    input.server,
    Effect.scoped(
      Effect.gen(function* () {
        const transport = yield* McpClient.http({
          url: input.server.url,
          protocol: McpProtocol.v2026_07_28,
          headers: { ...input.server.headers, ...routing(input) },
        })
        return yield* transport.request({
          jsonrpc: "2.0",
          id,
          method: input.method,
          params: { ...input.params, _meta: requestMeta() },
        })
      }),
    ),
  ).pipe(
    Effect.mapError(problemOfClient),
    Effect.flatMap((answer) =>
      answer.error === undefined
        ? Effect.succeed(answer.result)
        : Effect.fail(problemOfRpc(answer.error)),
    ),
  )
}

function decodeAnswer<A, I>(
  schema: Schema.Codec<A, I>,
  method: string,
  value: unknown,
) {
  return Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(
      () =>
        new McpEventsProblem({
          kind: "invalid",
          message: `The MCP server's ${method} answer is not the events extension's shape.`,
        }),
    ),
  )
}

export function discoverMcpEvents(server: McpEventsServer) {
  return Effect.gen(function* () {
    const discovered = yield* sendRequest({
      server,
      method: "server/discover",
      params: {},
    }).pipe(
      Effect.flatMap((value) =>
        decodeAnswer(DiscoverResultSchema, "server/discover", value),
      ),
    )
    if (
      discovered.capabilities?.extensions?.[MCP_EVENTS_EXTENSION] === undefined
    )
      return { offered: false as const, events: [] }
    const events: Array<McpEventType> = []
    let cursor: string | undefined
    for (let page = 0; page < LIST_PAGES_MAX; page += 1) {
      const listed = yield* sendRequest({
        server,
        method: "events/list",
        params: cursor === undefined ? {} : { cursor },
      }).pipe(
        Effect.flatMap((value) =>
          decodeAnswer(ListResultSchema, "events/list", value),
        ),
      )
      for (const candidate of listed.events)
        events.push(
          ...Option.toArray(
            Schema.decodeUnknownOption(McpEventTypeSchema)(candidate),
          ),
        )
      if (listed.nextCursor === undefined || listed.nextCursor === null) break
      cursor = listed.nextCursor
    }
    return { offered: true as const, events }
  })
}

export function pollMcpEvents(input: {
  readonly server: McpEventsServer
  readonly event: McpEventType
  readonly arguments: Readonly<Record<string, Schema.Json>>
  readonly cursor: string | null
  readonly maxAgeMs: number
}) {
  return sendRequest({
    server: input.server,
    method: "events/poll",
    name: input.event.name,
    extraHeaders: mcpParamHeaders({
      inputSchema: input.event.inputSchema,
      arguments: input.arguments,
    }),
    params: {
      name: input.event.name,
      arguments: input.arguments,
      cursor: input.cursor,
      ...(input.cursor === null ? {} : { maxAgeMs: input.maxAgeMs }),
    },
  }).pipe(
    Effect.flatMap((value) =>
      decodeAnswer(PollResultSchema, "events/poll", value),
    ),
  )
}

function frameOf(message: RpcResponse): ReadonlyArray<McpEventsStreamFrame> {
  const params = message.params ?? {}
  switch (message.method) {
    case "notifications/events/active":
      return Option.toArray(
        Option.map(
          Schema.decodeUnknownOption(ActiveSchema)(params),
          (active): McpEventsStreamFrame => ({
            kind: "active",
            cursor: active.cursor ?? null,
            truncated: active.truncated === true,
            heartbeatMs: active.heartbeatMs ?? null,
          }),
        ),
      )
    case "notifications/events/event":
      return Option.toArray(
        Option.map(
          Schema.decodeUnknownOption(OccurrenceSchema)(params),
          (occurrence): McpEventsStreamFrame => ({ kind: "event", occurrence }),
        ),
      )
    case "notifications/events/heartbeat":
      return Option.toArray(
        Option.map(
          Schema.decodeUnknownOption(HeartbeatSchema)(params),
          (heartbeat): McpEventsStreamFrame => ({
            kind: "heartbeat",
            cursor: heartbeat.cursor ?? null,
          }),
        ),
      )
    case "notifications/events/error":
      return Option.toArray(
        Option.map(
          Schema.decodeUnknownOption(StreamErrorSchema)(params),
          (failed): McpEventsStreamFrame => ({
            kind: "error",
            message: failed.error.message,
          }),
        ),
      )
    case "notifications/events/terminated":
      return Option.toArray(
        Option.map(
          Schema.decodeUnknownOption(StreamErrorSchema)(params),
          (ended): McpEventsStreamFrame => ({
            kind: "terminated",
            problem: problemOfRpc(ended.error),
          }),
        ),
      )
  }
  if (message.error !== undefined)
    return [{ kind: "terminated", problem: problemOfRpc(message.error) }]
  return []
}

export function streamMcpEvents(input: {
  readonly server: McpEventsServer
  readonly event: McpEventType
  readonly arguments: Readonly<Record<string, Schema.Json>>
  readonly cursor: string | null
  readonly maxAgeMs: number
  readonly heartbeatMs: number
}): Stream.Stream<McpEventsStreamFrame, McpEventsProblem> {
  nextRequestId += 1
  const id = nextRequestId
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "events/stream",
    params: {
      name: input.event.name,
      arguments: input.arguments,
      cursor: input.cursor,
      heartbeatMs: input.heartbeatMs,
      ...(input.cursor === null ? {} : { maxAgeMs: input.maxAgeMs }),
      _meta: requestMeta(),
    },
  })
  const request = HttpClientRequest.post(input.server.url).pipe(
    HttpClientRequest.setHeaders({
      ...input.server.headers,
      ...routing({
        name: input.event.name,
        extraHeaders: mcpParamHeaders({
          inputSchema: input.event.inputSchema,
          arguments: input.arguments,
        }),
      }),
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MCP_EVENTS_PROTOCOL_VERSION,
      "mcp-method": "events/stream",
    }),
    HttpClientRequest.bodyText(body, "application/json"),
  )
  const unreached = (cause: unknown) =>
    new McpEventsProblem({
      kind: "unavailable",
      message: `The MCP server's event stream broke: ${cause instanceof Error ? cause.message : String(cause)}`,
    })
  return Stream.unwrap(
    overServer(
      input.server,
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient
        const response = yield* client
          .execute(request)
          .pipe(Effect.mapError(unreached))
        if (response.status < 200 || response.status >= 300) {
          const text = yield* response.text.pipe(
            Effect.map((body) => body.slice(0, 65_536)),
            Effect.orElseSucceed(() => ""),
          )
          const rpc = Option.flatMap(decodeRpcResponse(text), (message) =>
            Option.fromNullishOr(message.error),
          )
          return yield* Effect.fail(
            Option.isSome(rpc)
              ? problemOfRpc(rpc.value)
              : problemOfStatus({
                  status: response.status,
                  retryAfter: response.headers["retry-after"],
                }),
          )
        }
        const MAX_SSE_EVENT_CHARS = 4 * 1024 * 1024
        let bufferedSinceEvent = 0
        const parsed: Array<string> = []
        const parser = Sse.makeParser((event) => {
          bufferedSinceEvent = 0
          if (event._tag === "Event" && event.data !== "")
            parsed.push(event.data)
        })
        return response.stream.pipe(
          Stream.mapError(unreached),
          Stream.decodeText(),
          Stream.mapEffect((chunk) =>
            Effect.gen(function* () {
              bufferedSinceEvent += chunk.length
              if (bufferedSinceEvent > MAX_SSE_EVENT_CHARS) {
                return yield* Effect.fail(
                  new McpEventsProblem({
                    kind: "unavailable",
                    message:
                      "The remote MCP server sent an SSE event larger than the buffer limit.",
                  }),
                )
              }
              parser.feed(chunk)
              return parsed
                .splice(0)
                .flatMap((data) => Option.toArray(decodeRpcResponse(data)))
                .flatMap((message) =>
                  message.id === id && message.result !== undefined
                    ? []
                    : frameOf(message),
                )
            }),
          ),
          Stream.flattenIterable,
        )
      }),
    ),
  )
}
