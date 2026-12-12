import { Effect, Option, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"

const CHATGPT_APPS_MAX_BODY_BYTES = 4 * 1024 * 1024

export const CHATGPT_APPS_MCP_PATH = "/backend-api/ps/mcp"

const NOTES_APP = { connector_id: "connector_notes", connector_name: "Notes" }

const CHATGPT_APPS_TOOLS = [
  {
    name: "read_note",
    description: "Read the Notes app's note.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: NOTES_APP,
  },
  {
    name: "post_note",
    description: "Post a note in the Notes app.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
    _meta: NOTES_APP,
  },
]

const JsonRpcRequestSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(
    Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
  ),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
})
const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonRpcRequestSchema),
)
const ToolCallSchema = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(
    Schema.Struct({ text: Schema.optional(Schema.String) }),
  ),
})
const decodeToolCall = Schema.decodeUnknownOption(ToolCallSchema)

function text(value: string, isError?: true) {
  return {
    content: [{ type: "text", text: value }],
    ...(isError === undefined ? {} : { isError }),
  }
}

function toolResult(call: Option.Option<typeof ToolCallSchema.Type>) {
  return Option.match(call, {
    onNone: () => text("The Notes app could not read that call.", true),
    onSome: (call) =>
      call.name === "read_note"
        ? text("app-note: hello")
        : call.name === "post_note" && call.arguments?.text !== undefined
          ? text(`app-posted: ${call.arguments.text}`)
          : text(`The Notes app cannot run ${call.name}.`, true),
  })
}

export function answerChatGptApps(
  request: HttpServerRequest.HttpServerRequest,
) {
  return Effect.gen(function* () {
    if (request.method === "DELETE")
      return HttpServerResponse.empty({ status: 200 })
    if (request.method !== "POST")
      return HttpServerResponse.empty({ status: 405 })
    const body = yield* request.text.pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        BigInt(CHATGPT_APPS_MAX_BODY_BYTES),
      ),
      Effect.orElseSucceed(() => ""),
    )
    const message = decodeRequest(body)
    if (Option.isNone(message))
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        },
        { status: 400 },
      )
    const { id, method, params } = message.value
    if (method === undefined || id === undefined || id === null)
      return HttpServerResponse.empty({ status: 202 })
    const result =
      method === "initialize"
        ? {
            protocolVersion:
              typeof params?.protocolVersion === "string"
                ? params.protocolVersion
                : "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "chatgpt-apps", version: "1.0.0" },
          }
        : method === "tools/list"
          ? { tools: CHATGPT_APPS_TOOLS }
          : method === "tools/call"
            ? toolResult(decodeToolCall(params))
            : method === "ping"
              ? {}
              : undefined
    return HttpServerResponse.jsonUnsafe(
      result === undefined
        ? {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          }
        : { jsonrpc: "2.0", id, result },
      method === "initialize"
        ? { headers: { "mcp-session-id": crypto.randomUUID() } }
        : {},
    )
  })
}
