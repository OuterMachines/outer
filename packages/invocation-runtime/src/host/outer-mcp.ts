import {
  type ExecutorMcpMessage,
  type ExecutorOuterMcp,
  type ExecutorPorts,
  type ExecutorToolResult,
  type ExecutorToolSpec,
  OUTER_MCP_GENERATED_CALL_PREFIX,
  OUTER_MCP_SERVER_NAME,
} from "@outer/processor/executor"
import type {
  ProcessorHarnessLocalEndpoint,
  ProcessorHarnessLocalHandler,
} from "@outer/processor/harness-runtime"
import { Effect, Option, Predicate, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"

const OUTER_MCP_PATH = "/mcp"
const TOKEN_BYTES = 32
const WRAPPED_INPUT_PROPERTY = "input"
const PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)
type JsonRecord = Schema.Schema.Type<typeof JsonRecordSchema>
const decodeJsonRecord = Schema.decodeUnknownOption(JsonRecordSchema)
const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

const RequestIdSchema = Schema.Union([Schema.String, Schema.Number])
type RequestId = Schema.Schema.Type<typeof RequestIdSchema>

const McpMessageSchema = Schema.Struct({
  id: Schema.optional(RequestIdSchema),
  method: Schema.optional(Schema.String),
  params: Schema.optional(JsonRecordSchema),
})
const decodeMcpMessage = Schema.decodeUnknownOption(McpMessageSchema)

const CallParamsSchema = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(JsonRecordSchema),
  _meta: Schema.optional(
    Schema.Struct({ callId: Schema.optional(Schema.NonEmptyString) }),
  ),
})
const decodeCallParams = Schema.decodeUnknownOption(CallParamsSchema)

const CancelParamsSchema = Schema.Struct({ requestId: RequestIdSchema })
const decodeCancelParams = Schema.decodeUnknownOption(CancelParamsSchema)

const ObjectInputSchema = Schema.StructWithRest(
  Schema.Struct({ type: Schema.Literal("object") }),
  [JsonRecordSchema],
)
const UntypedObjectInputSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.optional(Schema.Undefined),
    properties: Schema.Record(Schema.String, JsonRecordSchema),
  }),
  [JsonRecordSchema],
)
const decodeObjectInput = Schema.decodeUnknownOption(ObjectInputSchema)
const decodeUntypedObjectInput = Schema.decodeUnknownOption(
  UntypedObjectInputSchema,
)

const ToolResultSchema = Schema.Struct({
  content: Schema.Array(Schema.Json),
  isError: Schema.optional(Schema.Boolean),
})
const decodeToolResult = Schema.decodeUnknownOption(ToolResultSchema)

const ContentPartSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["text", "input_text"]),
    text: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("image"),
    data: Schema.String,
    mimeType: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("input_image"),
    imageUrl: Schema.String,
  }),
])
const INLINE_IMAGE_URL = /^data:[^;,]+;base64,/u
const decodeContentPart = Schema.decodeUnknownOption(ContentPartSchema)

type McpContent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string }

type OfferedTool = {
  readonly spec: ExecutorToolSpec
  readonly inputSchema: JsonRecord
  readonly wrapped: boolean
}

function inputOf(
  spec: ExecutorToolSpec,
): Pick<OfferedTool, "inputSchema" | "wrapped"> {
  const parameters = Option.getOrElse(
    decodeJsonRecord(spec.parameters ?? {}),
    (): JsonRecord => ({}),
  )
  const object = Option.orElse(decodeObjectInput(parameters), () =>
    decodeUntypedObjectInput(parameters),
  )
  if (Option.isSome(object)) {
    const inputSchema: JsonRecord = { ...object.value, type: "object" }
    return { inputSchema, wrapped: false }
  }
  if (Object.keys(parameters).length === 0) {
    const inputSchema: JsonRecord = { type: "object", properties: {} }
    return { inputSchema, wrapped: false }
  }
  const inputSchema: JsonRecord = {
    type: "object",
    properties: { [WRAPPED_INPUT_PROPERTY]: parameters },
    required: [WRAPPED_INPUT_PROPERTY],
  }
  return { inputSchema, wrapped: true }
}

function offeredTools(
  specs: ReadonlyArray<ExecutorToolSpec>,
): ReadonlyMap<string, OfferedTool> {
  return new Map(
    specs.map((spec) => [spec.name, { spec, ...inputOf(spec) }] as const),
  )
}

function textOf(value: Schema.Json) {
  return Predicate.isString(value) ? value : JSON.stringify(value)
}

function contentOf(part: Schema.Json): McpContent {
  return Option.match(decodeContentPart(part), {
    onNone: () => ({ type: "text", text: textOf(part) }),
    onSome: (decoded) =>
      decoded.type === "image"
        ? { type: "image", data: decoded.data, mimeType: decoded.mimeType }
        : decoded.type === "input_image"
          ? INLINE_IMAGE_URL.test(decoded.imageUrl)
            ? {
                type: "image",
                data: decoded.imageUrl.slice(decoded.imageUrl.indexOf(",") + 1),
                mimeType: decoded.imageUrl.slice(
                  5,
                  decoded.imageUrl.indexOf(";"),
                ),
              }
            : {
                type: "text",
                text: "An image that was not read into this result was not shown.",
              }
          : { type: "text", text: decoded.text },
  })
}

function callResult(result: ExecutorToolResult): JsonRecord {
  return Option.match(decodeToolResult(result), {
    onNone: () => ({ content: [{ type: "text", text: textOf(result) }] }),
    onSome: (decoded) => ({
      content: decoded.content.map(contentOf),
      ...(decoded.isError === true ? { isError: true } : {}),
    }),
  })
}

function failedCall(message: string): JsonRecord {
  return { content: [{ type: "text", text: message }], isError: true }
}

function answer(id: RequestId, result: JsonRecord): ExecutorMcpMessage {
  return { jsonrpc: "2.0", id, result }
}

function refuse(
  id: RequestId | null,
  code: number,
  message: string,
): ExecutorMcpMessage {
  return { jsonrpc: "2.0", id, error: { code, message } }
}

function sha256Hex(text: string) {
  return Effect.gen(function* () {
    const digest = yield* (yield* Crypto.Crypto).digest(
      "SHA-256",
      new TextEncoder().encode(text),
    )
    return Hex.encode(digest)
  }).pipe(Effect.provide(NodeCrypto.layer), Effect.runPromise)
}

function mintToken() {
  return Effect.gen(function* () {
    return Base64Url.encode(
      yield* (yield* Crypto.Crypto).randomBytes(TOKEN_BYTES),
    )
  }).pipe(Effect.provide(NodeCrypto.layer), Effect.runPromise)
}

function generatedCallId() {
  return Effect.gen(function* () {
    return `${OUTER_MCP_GENERATED_CALL_PREFIX}${yield* (yield* Crypto.Crypto).randomUUIDv4}`
  }).pipe(Effect.provide(NodeCrypto.layer), Effect.runPromise)
}

function bearerOf(request: Request) {
  const header = request.headers.get("authorization") ?? ""
  return header.startsWith("Bearer ")
    ? header.slice("Bearer ".length).trim()
    : ""
}

export type OuterMcpServer = ExecutorOuterMcp & {
  readonly close: () => Promise<void>
}

export function makeOuterMcp(input: {
  readonly tools: ReadonlyArray<ExecutorToolSpec>
  readonly callTool: ExecutorPorts["callTool"]
  readonly serveLocal: (
    handler: ProcessorHarnessLocalHandler,
  ) => Promise<ProcessorHarnessLocalEndpoint>
}): OuterMcpServer {
  const tools = offeredTools(input.tools)
  const listed = [...tools.values()].map((tool) => ({
    name: tool.spec.name,
    description:
      tool.spec.description?.trim() ||
      tool.spec.label?.trim() ||
      tool.spec.name,
    inputSchema: tool.inputSchema,
  }))
  const tokens = new Map<string, ReadonlySet<string> | undefined>()
  const running = new Set<AbortController>()
  let endpoint: Promise<ProcessorHarnessLocalEndpoint> | undefined
  let closed = false

  const call = async (
    params: JsonRecord | undefined,
    signal: AbortSignal,
    offered: ReadonlySet<string> | undefined,
  ): Promise<JsonRecord> => {
    const decoded = decodeCallParams(params)
    if (Option.isNone(decoded))
      return failedCall("Outer could not read this tool call.")
    const tool =
      offered === undefined || offered.has(decoded.value.name)
        ? tools.get(decoded.value.name)
        : undefined
    if (tool === undefined)
      return failedCall(
        `Outer's tool ${decoded.value.name} is not offered to this session.`,
      )
    const received = decoded.value.arguments ?? {}
    return input
      .callTool({
        name: tool.spec.name,
        toolCallId: decoded.value._meta?.callId ?? (await generatedCallId()),
        arguments: tool.wrapped ? received[WRAPPED_INPUT_PROPERTY] : received,
        signal,
      })
      .then(callResult, (cause: unknown) =>
        failedCall(cause instanceof Error ? cause.message : String(cause)),
      )
  }

  const handle = async (
    message: ExecutorMcpMessage,
    calls: Map<RequestId, AbortController>,
    signal: AbortSignal | undefined,
    offered: ReadonlySet<string> | undefined,
  ): Promise<ExecutorMcpMessage | undefined> => {
    const decoded = decodeMcpMessage(message)
    if (Option.isNone(decoded))
      return refuse(
        null,
        -32600,
        "Outer's MCP server could not read this message.",
      )
    const { id, method, params } = decoded.value
    if (method === undefined) return undefined
    if (id === undefined) {
      if (method === "notifications/cancelled")
        Option.map(decodeCancelParams(params), ({ requestId }) =>
          calls.get(requestId)?.abort(),
        )
      return undefined
    }
    if (closed) return refuse(id, -32000, "This session's tools are closed.")
    if (method === "initialize") {
      const asked = params?.protocolVersion
      return answer(id, {
        protocolVersion:
          Predicate.isString(asked) && PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : (PROTOCOL_VERSIONS[0] ?? "2025-06-18"),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: OUTER_MCP_SERVER_NAME, version: "1" },
      })
    }
    if (method === "ping") return answer(id, {})
    if (method === "tools/list")
      return answer(id, {
        tools:
          offered === undefined
            ? listed
            : listed.filter((tool) => offered.has(tool.name)),
      })
    if (method !== "tools/call")
      return refuse(id, -32601, `Outer's MCP server has no method ${method}.`)
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener("abort", abort, { once: true })
    calls.set(id, controller)
    running.add(controller)
    try {
      return answer(id, await call(params, controller.signal, offered))
    } finally {
      signal?.removeEventListener("abort", abort)
      calls.delete(id)
      running.delete(controller)
    }
  }

  const answerHttp: ProcessorHarnessLocalHandler = async (request) => {
    const path = new URL(request.url).pathname
    if (!path.endsWith(OUTER_MCP_PATH))
      return new Response(null, { status: 404 })
    const token = bearerOf(request)
    const digest = token.length === 0 ? "" : await sha256Hex(token)
    if (!tokens.has(digest))
      return Response.json(
        { error: "invalid_mcp_credential" },
        { status: 401, headers: { "cache-control": "no-store" } },
      )
    if (request.method === "DELETE") return new Response(null, { status: 200 })
    if (request.method !== "POST")
      return new Response(null, { status: 405, headers: { allow: "POST" } })
    const body = decodeJson(await request.text().catch(() => ""))
    if (Option.isNone(body))
      return Response.json(
        refuse(null, -32700, "Outer's MCP server could not read this request."),
        { status: 400 },
      )
    const calls = new Map<RequestId, AbortController>()
    const batch = Array.isArray(body.value)
    const answers = (
      await Promise.all(
        (Array.isArray(body.value) ? body.value : [body.value]).map((message) =>
          handle(message, calls, request.signal, tokens.get(digest)),
        ),
      )
    ).filter(Predicate.isNotUndefined)
    if (answers.length === 0) return new Response(null, { status: 202 })
    return Response.json(batch ? answers : answers[0], {
      headers: { "cache-control": "no-store" },
    })
  }

  return {
    connect: (receive) => {
      const calls = new Map<RequestId, AbortController>()
      let open = true
      return {
        send: (message) => {
          if (!open) return
          void handle(message, calls, undefined, undefined).then((answered) => {
            if (open && answered !== undefined) receive(answered)
          })
        },
        close: () => {
          open = false
          for (const controller of calls.values()) controller.abort()
        },
      }
    },
    serveHttp: async (options) => {
      if (closed) throw new Error("This session's tools are closed.")
      endpoint ??= input.serveLocal(answerHttp)
      const served = await endpoint
      const token = await mintToken()
      tokens.set(
        await sha256Hex(token),
        options?.tools === undefined ? undefined : new Set(options.tools),
      )
      return {
        url: `${served.baseUrl}${OUTER_MCP_PATH}`,
        headers: { Authorization: `Bearer ${token}` },
      }
    },
    close: async () => {
      closed = true
      tokens.clear()
      for (const controller of running) controller.abort()
      const served = endpoint
      endpoint = undefined
      await served?.then((opened) => opened.close()).catch(() => undefined)
    },
  }
}
