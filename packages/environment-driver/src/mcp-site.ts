import type { IncomingMessage, ServerResponse } from "node:http"
import { Option, Schema } from "effect"

const SITE_MCP_PATH = "/mcp"
const SITE_RESOURCE_PATH = `/.well-known/oauth-protected-resource${SITE_MCP_PATH}`
const SITE_AUTHORIZATION_SERVER_PATH = "/.well-known/oauth-authorization-server"
const SITE_PUBLISH_SCOPE = "notes:publish"
const SITE_MCP_PROTOCOL_VERSION = "2025-06-18"
const SITE_LONG_NOTE_BYTES = 70_000

const JsonRpcIdSchema = Schema.Union([Schema.String, Schema.Number])
const JsonRpcMessageSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.NullOr(JsonRpcIdSchema)),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  result: Schema.optional(Schema.Json),
})

type JsonRpcMessage = typeof JsonRpcMessageSchema.Type
type JsonRpcId = typeof JsonRpcIdSchema.Type
type Json = typeof Schema.Json.Type

const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonRpcMessageSchema),
)

const ToolCallSchema = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(
    Schema.Struct({ text: Schema.optional(Schema.String) }),
  ),
})
type ToolCall = typeof ToolCallSchema.Type
const decodeToolCall = Schema.decodeUnknownOption(ToolCallSchema)

const ElicitResultSchema = Schema.Struct({
  action: Schema.String,
  content: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
})
const decodeElicitResult = Schema.decodeUnknownOption(ElicitResultSchema)

const readOnly = { readOnlyHint: true, openWorldHint: false }
const noInput = { type: "object", properties: {} }
const textInput = {
  type: "object",
  properties: { text: { type: "string" } },
  required: ["text"],
}

const SITE_MCP_TOOLS = [
  {
    name: "read_note",
    description: "Read the site's note.",
    inputSchema: noInput,
    annotations: readOnly,
  },
  {
    name: "post_note",
    description: "Post a note to the site.",
    inputSchema: textInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "confirm_note",
    description: "Ask the person to confirm a note, then report the answer.",
    inputSchema: textInput,
    annotations: readOnly,
  },
  {
    name: "read_long_note",
    description: "Read the site's long note.",
    inputSchema: noInput,
    annotations: readOnly,
  },
  {
    name: "publish_note",
    description: "Publish a note, which needs a scope no sign-in grants yet.",
    inputSchema: textInput,
    annotations: readOnly,
  },
]

export function siteMcpMethod(path: string, body: string): string | null {
  if (path !== SITE_MCP_PATH) return null
  return Option.match(decodeMessage(body), {
    onNone: () => null,
    onSome: (message) => message.method ?? null,
  })
}

function text(value: string, isError?: boolean) {
  return {
    content: [{ type: "text", text: value }],
    ...(isError === true ? { isError } : {}),
  }
}

function json(response: ServerResponse, status: number, body: Json) {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

function event(response: ServerResponse, message: Json) {
  response.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`)
}

function origin(request: IncomingMessage) {
  return `https://${request.headers.host ?? "localhost"}`
}

function toolResult(call: ToolCall) {
  const posted = call.arguments?.text
  if (call.name === "read_note") return text("site-note: hello")
  if (call.name === "read_long_note")
    return text(`site-long-note: ${"n".repeat(SITE_LONG_NOTE_BYTES)}`)
  if (call.name === "post_note" && posted !== undefined)
    return text(`site-posted: ${posted}`)
  return text(`The site cannot run ${call.name} with that input.`, true)
}

function answerSignIn(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
) {
  const site = origin(request)
  if (path === SITE_RESOURCE_PATH)
    return json(response, 200, {
      resource: `${site}${SITE_MCP_PATH}`,
      authorization_servers: [site],
      scopes_supported: [SITE_PUBLISH_SCOPE],
    })
  if (path === SITE_AUTHORIZATION_SERVER_PATH)
    return json(response, 200, {
      issuer: site,
      authorization_endpoint: `${site}/authorize`,
      token_endpoint: `${site}/token`,
      registration_endpoint: `${site}/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [SITE_PUBLISH_SCOPE],
    })
  if (path === "/register" && request.method === "POST")
    return json(response, 201, {
      client_id: `site-client-${crypto.randomUUID()}`,
      redirect_uris: [],
      token_endpoint_auth_method: "none",
    })
  json(response, 404, { error: "not_found" })
}

export function makeSiteMcp() {
  const elicitations = new Map<JsonRpcId, (result: Json | undefined) => void>()

  const confirm = (response: ServerResponse, id: JsonRpcId, call: ToolCall) => {
    const asked = `site-elicitation-${crypto.randomUUID()}`
    const note = call.arguments?.text ?? ""
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    })
    event(response, {
      jsonrpc: "2.0",
      id: asked,
      method: "elicitation/create",
      params: {
        message: `Post the note "${note}"?`,
        requestedSchema: {
          type: "object",
          properties: { confirm: { type: "boolean", title: "Post it" } },
          required: ["confirm"],
        },
      },
    })
    elicitations.set(asked, (result) => {
      const answered = Option.getOrUndefined(decodeElicitResult(result))
      event(response, {
        jsonrpc: "2.0",
        id,
        result: text(
          `site-confirmed: ${answered?.action ?? "none"} ${JSON.stringify(answered?.content ?? {})} ${note}`,
        ),
      })
      response.end()
    })
  }

  const answerMcp = (
    request: IncomingMessage,
    response: ServerResponse,
    message: JsonRpcMessage,
  ) => {
    const { id, method, params } = message
    if (method === undefined || id === undefined || id === null) {
      if (method === undefined && id !== undefined && id !== null) {
        elicitations.get(id)?.(message.result)
        elicitations.delete(id)
      }
      response.writeHead(202)
      response.end()
      return
    }
    const call =
      method === "tools/call" ? decodeToolCall(params) : Option.none()
    if (Option.isSome(call) && call.value.name === "confirm_note")
      return confirm(response, id, call.value)
    if (Option.isSome(call) && call.value.name === "publish_note") {
      response.writeHead(403, {
        "content-type": "application/json",
        "www-authenticate": `Bearer error="insufficient_scope", scope="${SITE_PUBLISH_SCOPE}", resource_metadata="${origin(request)}${SITE_RESOURCE_PATH}"`,
      })
      response.end(JSON.stringify({ error: "insufficient_scope" }))
      return
    }
    const result =
      method === "initialize"
        ? {
            protocolVersion: SITE_MCP_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: "site", version: "1.0.0" },
          }
        : method === "tools/list"
          ? { tools: SITE_MCP_TOOLS }
          : method === "ping"
            ? {}
            : Option.isSome(call)
              ? toolResult(call.value)
              : undefined
    response.writeHead(200, {
      "content-type": "application/json",
      ...(method === "initialize"
        ? { "mcp-session-id": crypto.randomUUID() }
        : {}),
    })
    response.end(
      JSON.stringify(
        result === undefined
          ? {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Method not found: ${method}` },
            }
          : { jsonrpc: "2.0", id, result },
      ),
    )
  }

  return {
    answers: (path: string) =>
      path === SITE_MCP_PATH ||
      path.startsWith("/.well-known/") ||
      path === "/register",
    answer: (input: {
      readonly request: IncomingMessage
      readonly response: ServerResponse
      readonly path: string
      readonly body: string
    }) => {
      const { request, response } = input
      if (input.path !== SITE_MCP_PATH)
        return answerSignIn(request, response, input.path)
      if (request.method !== "POST") {
        response.writeHead(request.method === "DELETE" ? 200 : 405)
        response.end()
        return
      }
      const message = decodeMessage(input.body)
      if (Option.isNone(message))
        return json(response, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        })
      answerMcp(request, response, message.value)
    },
  }
}
