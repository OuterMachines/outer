import { createHash, randomUUID } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { Effect, Option, Schema } from "effect"
import {
  driverError,
  GOOGLE_PRODUCT_SCOPES,
  GOOGLE_SITES,
  type GoogleControl,
} from "#environment-driver/contracts"

const ACCOUNTS_HOST = "accounts.google.com"
const TOKEN_HOST = "oauth2.googleapis.com"
const AUTHORIZE_PATH = "/o/oauth2/v2/auth"
const TOKEN_PATH = "/token"
const REVOKE_PATH = "/revoke"
const MCP_PATH = "/mcp/v1"
const MCP_PROTOCOL_VERSION = "2025-06-18"
const ISSUER = "https://accounts.google.com"
const CLIENT_ID =
  /^outer-fake-google-client-([a-z0-9][a-z0-9-]*)\.apps\.googleusercontent\.com$/u
const CLIENT_SECRET_PREFIX = "outer-fake-google-secret-"
const ACCESS_PREFIX = "outer-fake-google-access-"
const REFRESH_PREFIX = "outer-fake-google-refresh-"
const ACCOUNT_DOMAIN = "google.test"
const CODE_LIFETIME_MS = 10 * 60_000
const DEFAULT_ACCESS_SECONDS = 3599
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
])
const IDENTITY_SCOPES: ReadonlySet<string> = new Set([
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
])
const INSUFFICIENT_SCOPES = "Request had insufficient authentication scopes."
const DECLINED = "Action canceled. The user declined the confirmation request."
const APPROVAL_KEY = "approval_choice"
const ALLOW_ONCE = "ALLOW_ONCE"
const DENY_ONCE = "DENY_ONCE"

type Json = typeof Schema.Json.Type
type Product = keyof typeof GOOGLE_PRODUCT_SCOPES

type GoogleTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: Json
  readonly annotations: Json
  readonly approval: string | null
}

type GoogleProduct = {
  readonly key: Product
  readonly host: (typeof GOOGLE_SITES)[number]
  readonly name: string
  readonly tools: ReadonlyArray<GoogleTool>
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: true }
const WRITES = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
}

function input(
  properties: Readonly<Record<string, Json>>,
  required: ReadonlyArray<string>,
): Json {
  return { type: "object", properties, required }
}

const STRING = { type: "string" }

function readTool(
  name: string,
  description: string,
  inputSchema: Json,
): GoogleTool {
  return {
    name,
    description,
    inputSchema,
    annotations: READ_ONLY,
    approval: null,
  }
}

function writeTool(
  name: string,
  description: string,
  inputSchema: Json,
  approval: string | null,
): GoogleTool {
  return { name, description, inputSchema, annotations: WRITES, approval }
}

const PRODUCTS: ReadonlyArray<GoogleProduct> = [
  {
    key: "gmail",
    host: "gmailmcp.googleapis.com",
    name: "Gmail",
    tools: [
      readTool(
        "search_threads",
        "Search the person's Gmail threads with a Gmail search query.",
        input({ query: STRING, pageSize: { type: "integer" } }, []),
      ),
      writeTool(
        "send_message",
        "Send an email from the person's Gmail account. Google asks the person to confirm before it sends.",
        input({ to: STRING, subject: STRING, body: STRING }, ["to", "body"]),
        "Send this message?",
      ),
    ],
  },
  {
    key: "calendar",
    host: "calendarmcp.googleapis.com",
    name: "Calendar",
    tools: [
      readTool(
        "list_events",
        "List events on the person's primary Google Calendar.",
        input({ timeMin: STRING, timeMax: STRING }, []),
      ),
      writeTool(
        "create_event",
        "Create an event on the person's primary Google Calendar.",
        input({ summary: STRING, start: STRING, end: STRING }, [
          "summary",
          "start",
          "end",
        ]),
        null,
      ),
    ],
  },
  {
    key: "drive",
    host: "drivemcp.googleapis.com",
    name: "Drive",
    tools: [
      readTool(
        "search_files",
        "Search the person's Google Drive files.",
        input({ query: STRING }, []),
      ),
    ],
  },
  {
    key: "docs",
    host: "docsmcp.googleapis.com",
    name: "Docs",
    tools: [
      readTool(
        "get_document",
        "Read a Google Docs document by its id.",
        input({ documentId: STRING }, ["documentId"]),
      ),
    ],
  },
  {
    key: "sheets",
    host: "sheetsmcp.googleapis.com",
    name: "Sheets",
    tools: [
      readTool(
        "get_values",
        "Read a range of cells from a Google Sheets spreadsheet.",
        input({ spreadsheetId: STRING, range: STRING }, [
          "spreadsheetId",
          "range",
        ]),
      ),
    ],
  },
  {
    key: "slides",
    host: "slidesmcp.googleapis.com",
    name: "Slides",
    tools: [
      readTool(
        "get_presentation",
        "Read a Google Slides presentation by its id.",
        input({ presentationId: STRING }, ["presentationId"]),
      ),
    ],
  },
  {
    key: "chat",
    host: "chatmcp.googleapis.com",
    name: "Chat",
    tools: [
      readTool(
        "list_spaces",
        "List the Google Chat spaces the person is a member of.",
        input({}, []),
      ),
      writeTool(
        "send_message",
        "Send a message to a Google Chat space. Google asks the person to confirm before it sends.",
        input({ space: STRING, text: STRING }, ["space", "text"]),
        "Send this message?",
      ),
    ],
  },
  {
    key: "tasks",
    host: "tasksmcp.googleapis.com",
    name: "Tasks",
    tools: [
      readTool(
        "list_tasks",
        "List the tasks on one of the person's Google Tasks lists.",
        input({ taskList: STRING }, []),
      ),
    ],
  },
  {
    key: "contacts",
    host: "people.googleapis.com",
    name: "Contacts",
    tools: [
      readTool(
        "search_contacts",
        "Search the person's Google Contacts.",
        input({ query: STRING }, ["query"]),
      ),
    ],
  },
]

const PRODUCT_BY_HOST: ReadonlyMap<string, GoogleProduct> = new Map(
  PRODUCTS.map((product) => [product.host, product]),
)

const JsonRpcIdSchema = Schema.Union([Schema.String, Schema.Number])
const JsonRpcMessageSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.NullOr(JsonRpcIdSchema)),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
})
type JsonRpcId = typeof JsonRpcIdSchema.Type
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonRpcMessageSchema),
)
const InitializeSchema = Schema.Struct({
  protocolVersion: Schema.optional(Schema.String),
})
const decodeInitialize = Schema.decodeUnknownOption(InitializeSchema)
const ToolCallSchema = Schema.Struct({
  name: Schema.String,
  inputResponses: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  requestState: Schema.optional(Schema.String),
})
type ToolCall = typeof ToolCallSchema.Type
const decodeToolCall = Schema.decodeUnknownOption(ToolCallSchema)
const ApprovalSchema = Schema.Struct({
  action: Schema.Literals(["accept", "decline", "cancel"]),
  content: Schema.optional(
    Schema.Struct({ approval_choice: Schema.optional(Schema.String) }),
  ),
})
const decodeApproval = Schema.decodeUnknownOption(ApprovalSchema)

type Account = {
  readonly email: string
  readonly sub: string
  readonly grants: Map<string, Set<string>>
}

type Consent = {
  readonly client: string
  readonly account: string
  readonly requestedScopes: ReadonlyArray<string>
  readonly grantedScopes: ReadonlyArray<string>
  readonly loginHint: string | null
  readonly includeGrantedScopes: boolean
  readonly accessType: string | null
  readonly prompt: string | null
  readonly redirectHost: string
}

type IssuedCode = {
  readonly client: string
  readonly clientId: string
  readonly email: string
  readonly redirectUri: string
  readonly challenge: string
  readonly scopes: ReadonlyArray<string>
  readonly offline: boolean
  readonly nonce: string | null
  readonly expiresAt: number
}

type IssuedAccess = {
  readonly email: string
  readonly client: string
  readonly scopes: ReadonlyArray<string>
  expiresAt: number
}

type IssuedRefresh = {
  readonly email: string
  readonly client: string
  readonly clientId: string
  readonly scopes: ReadonlyArray<string>
}

type PendingApproval = {
  readonly product: Product
  readonly tool: string
  readonly email: string
}

type PresentedClient = {
  readonly id: string
  readonly secret: string
}

type GoogleRecord = {
  readonly mcpMethod: string | null
  readonly tool: string | null
  readonly grantType: string | null
  readonly client: string | null
}

type GoogleServed = {
  readonly hostname: string
  readonly request: IncomingMessage
  readonly response: ServerResponse
  readonly path: string
  readonly body: string
}

export function isGoogleSite(hostname: string) {
  return GOOGLE_SITES.some((site) => site === hostname)
}

function clientNameOf(clientId: string | null) {
  return clientId === null ? undefined : CLIENT_ID.exec(clientId)?.[1]
}

function recordedClient(clientId: string | null) {
  if (clientId === null) return null
  return clientNameOf(clientId) ?? "unrecognised"
}

function base64url(value: string | Buffer) {
  return Buffer.from(value).toString("base64url")
}

function s256(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url")
}

function spaced(scopes: string) {
  return [...new Set(scopes.split(/\s+/u).filter((scope) => scope !== ""))]
}

function emailFor(name: string) {
  const lowered = name.toLowerCase()
  return lowered.includes("@") ? lowered : `${lowered}@${ACCOUNT_DOMAIN}`
}

function credentialsOf(authorization: string | undefined) {
  const [scheme = "", value = ""] = (authorization ?? "")
    .trim()
    .split(/\s+/u, 2)
  return { scheme: scheme.toLowerCase(), value }
}

function basicClient(authorization: string | undefined) {
  const { scheme, value } = credentialsOf(authorization)
  if (scheme !== "basic") return undefined
  const decoded = Buffer.from(value, "base64").toString("utf8")
  const colon = decoded.indexOf(":")
  if (colon < 0) return undefined
  const client: PresentedClient = {
    id: decodeURIComponent(decoded.slice(0, colon)),
    secret: decodeURIComponent(decoded.slice(colon + 1)),
  }
  return client
}

function loopbackRedirect(redirectUri: string | null) {
  if (redirectUri === null || !URL.canParse(redirectUri)) return undefined
  const url = new URL(redirectUri)
  return url.protocol === "http:" &&
    LOOPBACK_HOSTS.has(url.hostname) &&
    url.hash === ""
    ? url
    : undefined
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: Json,
  headers: Readonly<Record<string, string>> = {},
) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  })
  response.end(JSON.stringify(body))
}

function oauthError(
  response: ServerResponse,
  status: number,
  error: string,
  description: string,
) {
  sendJson(response, status, { error, error_description: description })
}

function consentRefused(
  response: ServerResponse,
  error: string,
  description: string,
) {
  response.writeHead(400, { "content-type": "text/html; charset=utf-8" })
  response.end(
    `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8" /><title>Error 400: ${error}</title></head>\n<body><h1>Access blocked</h1><p>Error 400: ${error}</p><p>${description}</p></body>\n</html>\n`,
  )
}

function notFound(response: ServerResponse) {
  sendJson(response, 404, {
    error: { code: 404, message: "Not Found", status: "NOT_FOUND" },
  })
}

function textResult(text: string, isError: boolean): Json {
  const content = [{ type: "text", text }]
  return isError ? { content, isError } : { content }
}

function rpcResult(response: ServerResponse, id: JsonRpcId, result: Json) {
  sendJson(response, 200, { jsonrpc: "2.0", id, result })
}

function rpcError(
  response: ServerResponse,
  id: JsonRpcId | null,
  code: number,
  message: string,
) {
  sendJson(response, 200, { jsonrpc: "2.0", id, error: { code, message } })
}

function protocolVersionAsked(params: Json | undefined) {
  const asked = Option.getOrUndefined(decodeInitialize(params))?.protocolVersion
  return asked !== undefined && asked >= MCP_PROTOCOL_VERSION
    ? asked
    : MCP_PROTOCOL_VERSION
}

function approvalRequest(message: string, requestState: string) {
  return {
    resultType: "input_required",
    inputRequests: {
      [APPROVAL_KEY]: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message,
          requestedSchema: {
            type: "object",
            required: [APPROVAL_KEY],
            properties: {
              [APPROVAL_KEY]: {
                type: "string",
                title: "Approve",
                enum: [ALLOW_ONCE, DENY_ONCE],
                enumNames: ["Allow once", "Deny"],
              },
            },
          },
        },
      },
    },
    requestState,
  }
}

function approvalAnswer(call: ToolCall) {
  const answered = Option.getOrUndefined(
    decodeApproval(call.inputResponses?.[APPROVAL_KEY]),
  )
  if (answered === undefined) return "unanswered"
  if (answered.action !== "accept") return "declined"
  const choice = answered.content?.approval_choice
  if (choice === ALLOW_ONCE) return "approved"
  if (choice === DENY_ONCE) return "declined"
  return "unanswered"
}

export function makeGoogleSite() {
  const accounts = new Map<string, Account>()
  const consents: Array<Consent> = []
  const codes = new Map<string, IssuedCode>()
  const access = new Map<string, IssuedAccess>()
  const refresh = new Map<string, IssuedRefresh>()
  const approvals = new Map<string, PendingApproval>()
  const issued = { access: 0, refresh: 0, revoked: 0 }
  let accessSeconds = DEFAULT_ACCESS_SECONDS
  let nextSignInAs: string | undefined = undefined
  let nextUntick: ReadonlySet<string> = new Set()
  let installedApp = false
  let people = 0

  const accountNamed = (email: string) => {
    const known = accounts.get(email)
    if (known !== undefined) return known
    const made: Account = {
      email,
      sub: `1${String(accounts.size + 1).padStart(20, "0")}`,
      grants: new Map(),
    }
    accounts.set(email, made)
    return made
  }

  const newPerson = () => {
    people += 1
    while (accounts.has(`person-${people}@${ACCOUNT_DOMAIN}`)) people += 1
    return accountNamed(`person-${people}@${ACCOUNT_DOMAIN}`)
  }

  const hintedAccount = (loginHint: string | null) => {
    if (loginHint === null) return undefined
    const hint = loginHint.toLowerCase()
    return (
      accounts.get(hint) ??
      [...accounts.values()].find((account) => account.sub === loginHint)
    )
  }

  const issueAccess = (
    email: string,
    client: string,
    scopes: ReadonlyArray<string>,
  ) => {
    issued.access += 1
    const token = `${ACCESS_PREFIX}${issued.access}`
    access.set(token, {
      email,
      client,
      scopes,
      expiresAt: Date.now() + accessSeconds * 1_000,
    })
    return token
  }

  const idToken = (email: string, clientId: string, nonce: string | null) => {
    const account = accountNamed(email)
    const now = Math.floor(Date.now() / 1_000)
    const claims = {
      iss: ISSUER,
      azp: clientId,
      aud: clientId,
      sub: account.sub,
      email,
      email_verified: true,
      iat: now,
      exp: now + 3600,
    }
    const payload = nonce === null ? claims : { ...claims, nonce }
    return [
      base64url(JSON.stringify({ alg: "RS256", typ: "JWT" })),
      base64url(JSON.stringify(payload)),
      base64url("outer-fake-google-signature"),
    ].join(".")
  }

  const tokenAnswer = (
    email: string,
    clientId: string,
    scopes: ReadonlyArray<string>,
    nonce: string | null,
  ) => {
    const client = clientNameOf(clientId) ?? ""
    const answer = {
      access_token: issueAccess(email, client, scopes),
      expires_in: accessSeconds,
      scope: scopes.join(" "),
      token_type: "Bearer",
    }
    return scopes.includes("openid")
      ? { ...answer, id_token: idToken(email, clientId, nonce) }
      : answer
  }

  const consent = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", ISSUER)
    const query = url.searchParams
    if (request.method !== "GET") return notFound(response)
    if (query.get("response_type") !== "code")
      return consentRefused(
        response,
        "unsupported_response_type",
        "This stand-in answers only response_type=code.",
      )
    const clientId = query.get("client_id")
    const client = clientNameOf(clientId)
    if (clientId === null || client === undefined)
      return consentRefused(
        response,
        "invalid_client",
        "The OAuth client was not found.",
      )
    const redirectUri = query.get("redirect_uri")
    const redirect = loopbackRedirect(redirectUri)
    if (redirectUri === null || redirect === undefined)
      return consentRefused(
        response,
        "redirect_uri_mismatch",
        "A Desktop client may only redirect to an http loopback address.",
      )
    const challenge = query.get("code_challenge")
    if (
      challenge === null ||
      challenge === "" ||
      query.get("code_challenge_method") !== "S256"
    )
      return consentRefused(
        response,
        "invalid_request",
        "This client must send code_challenge with code_challenge_method=S256.",
      )
    const requested = spaced(query.get("scope") ?? "")
    if (requested.length === 0)
      return consentRefused(
        response,
        "invalid_request",
        "Missing required parameter: scope",
      )
    const loginHint = query.get("login_hint")
    const account =
      hintedAccount(loginHint) ??
      (nextSignInAs === undefined ? newPerson() : accountNamed(nextSignInAs))
    const untick = nextUntick
    nextSignInAs = undefined
    nextUntick = new Set()
    const granted = requested.filter(
      (scope) => IDENTITY_SCOPES.has(scope) || !untick.has(scope),
    )
    const earlier = account.grants.get(client) ?? new Set<string>()
    const includeGrantedScopes = query.get("include_granted_scopes") === "true"
    const scopes =
      includeGrantedScopes && !installedApp
        ? [...new Set([...earlier, ...granted])]
        : granted
    account.grants.set(client, new Set([...earlier, ...granted]))
    const accessType = query.get("access_type")
    consents.push({
      client,
      account: account.email,
      requestedScopes: requested,
      grantedScopes: scopes,
      loginHint,
      includeGrantedScopes,
      accessType,
      prompt: query.get("prompt"),
      redirectHost: redirect.hostname,
    })
    const code = `outer-fake-google-code-${randomUUID()}`
    codes.set(code, {
      client,
      clientId,
      email: account.email,
      redirectUri,
      challenge,
      scopes,
      offline: accessType === "offline",
      nonce: query.get("nonce"),
      expiresAt: Date.now() + CODE_LIFETIME_MS,
    })
    redirect.searchParams.set("code", code)
    const state = query.get("state")
    if (state !== null) redirect.searchParams.set("state", state)
    redirect.searchParams.set("scope", scopes.join(" "))
    response.writeHead(302, { location: redirect.toString() })
    response.end()
  }

  const exchangeCode = (
    response: ServerResponse,
    form: URLSearchParams,
    clientId: string,
  ) => {
    const code = form.get("code") ?? ""
    const issuedCode = codes.get(code)
    codes.delete(code)
    if (
      issuedCode === undefined ||
      issuedCode.expiresAt <= Date.now() ||
      issuedCode.clientId !== clientId
    )
      return oauthError(response, 400, "invalid_grant", "Bad Request")
    if (form.get("redirect_uri") !== issuedCode.redirectUri)
      return oauthError(response, 400, "invalid_grant", "Bad Request")
    const verifier = form.get("code_verifier")
    if (verifier === null || s256(verifier) !== issuedCode.challenge)
      return oauthError(
        response,
        400,
        "invalid_grant",
        "Missing code verifier.",
      )
    const answer = tokenAnswer(
      issuedCode.email,
      clientId,
      issuedCode.scopes,
      issuedCode.nonce,
    )
    if (!issuedCode.offline) return sendJson(response, 200, answer)
    issued.refresh += 1
    const refreshToken = `${REFRESH_PREFIX}${issued.refresh}`
    refresh.set(refreshToken, {
      email: issuedCode.email,
      client: issuedCode.client,
      clientId,
      scopes: issuedCode.scopes,
    })
    sendJson(response, 200, { ...answer, refresh_token: refreshToken })
  }

  const exchangeRefresh = (
    response: ServerResponse,
    form: URLSearchParams,
    clientId: string,
  ) => {
    const held = refresh.get(form.get("refresh_token") ?? "")
    if (held === undefined || held.clientId !== clientId)
      return oauthError(
        response,
        400,
        "invalid_grant",
        "Token has been expired or revoked.",
      )
    sendJson(
      response,
      200,
      tokenAnswer(held.email, clientId, held.scopes, null),
    )
  }

  const token = (served: GoogleServed) => {
    const { request, response } = served
    if (request.method !== "POST") return notFound(response)
    if (
      !(request.headers["content-type"] ?? "")
        .toLowerCase()
        .startsWith("application/x-www-form-urlencoded")
    )
      return oauthError(
        response,
        400,
        "invalid_request",
        "The token endpoint takes application/x-www-form-urlencoded.",
      )
    const form = new URLSearchParams(served.body)
    const presented = basicClient(request.headers.authorization) ?? {
      id: form.get("client_id") ?? "",
      secret: form.get("client_secret") ?? "",
    }
    const client = clientNameOf(presented.id)
    if (
      client === undefined ||
      presented.secret !== `${CLIENT_SECRET_PREFIX}${client}`
    )
      return oauthError(
        response,
        401,
        "invalid_client",
        "The OAuth client was not found.",
      )
    const grant = form.get("grant_type")
    if (grant === "authorization_code")
      return exchangeCode(response, form, presented.id)
    if (grant === "refresh_token")
      return exchangeRefresh(response, form, presented.id)
    oauthError(
      response,
      400,
      "unsupported_grant_type",
      `Invalid grant_type: ${grant ?? ""}`,
    )
  }

  const revoke = (served: GoogleServed) => {
    const { request, response } = served
    if (request.method !== "POST") return notFound(response)
    const presented =
      new URL(request.url ?? "/", ISSUER).searchParams.get("token") ??
      new URLSearchParams(served.body).get("token") ??
      ""
    const held = access.get(presented) ?? refresh.get(presented)
    if (held === undefined)
      return oauthError(response, 400, "invalid_token", "Bad Request")
    for (const [value, candidate] of access)
      if (candidate.email === held.email && candidate.client === held.client)
        access.delete(value)
    for (const [value, candidate] of refresh)
      if (candidate.email === held.email && candidate.client === held.client)
        refresh.delete(value)
    accounts.get(held.email)?.grants.delete(held.client)
    issued.revoked += 1
    sendJson(response, 200, {})
  }

  const bearerAccess = (authorization: string | undefined) => {
    const { scheme, value } = credentialsOf(authorization)
    return scheme === "bearer" ? access.get(value) : undefined
  }

  const toolCall = (
    response: ServerResponse,
    id: JsonRpcId,
    product: GoogleProduct,
    held: IssuedAccess,
    call: ToolCall,
  ) => {
    const tool = product.tools.find((candidate) => candidate.name === call.name)
    if (tool === undefined)
      return rpcError(response, id, -32602, `Unknown tool: ${call.name}`)
    if (!held.scopes.includes(GOOGLE_PRODUCT_SCOPES[product.key]))
      return rpcResult(response, id, textResult(INSUFFICIENT_SCOPES, true))
    const done = `${product.key} ${tool.name} as ${held.email}`
    if (tool.approval === null)
      return rpcResult(response, id, textResult(done, false))
    const pending =
      call.requestState === undefined
        ? undefined
        : approvals.get(call.requestState)
    const answer =
      pending !== undefined &&
      pending.product === product.key &&
      pending.tool === tool.name &&
      pending.email === held.email
        ? approvalAnswer(call)
        : "unanswered"
    if (answer === "unanswered") {
      const requestState = `outer-fake-google-request-${randomUUID()}`
      approvals.set(requestState, {
        product: product.key,
        tool: tool.name,
        email: held.email,
      })
      return rpcResult(
        response,
        id,
        approvalRequest(tool.approval, requestState),
      )
    }
    if (call.requestState !== undefined) approvals.delete(call.requestState)
    rpcResult(
      response,
      id,
      answer === "approved"
        ? textResult(`${done} (approved)`, false)
        : textResult(DECLINED, true),
    )
  }

  const mcp = (served: GoogleServed, product: GoogleProduct) => {
    const { request, response } = served
    const held = bearerAccess(request.headers.authorization)
    if (held === undefined || held.expiresAt <= Date.now())
      return sendJson(
        response,
        401,
        {
          error: {
            code: 401,
            message: "Request had invalid authentication credentials.",
            status: "UNAUTHENTICATED",
          },
        },
        { "www-authenticate": 'Bearer error="invalid_token"' },
      )
    if (request.method !== "POST") {
      response.writeHead(405, { allow: "POST" })
      response.end()
      return
    }
    const decoded = decodeMessage(served.body)
    if (Option.isNone(decoded))
      return sendJson(response, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      })
    const { id, method, params } = decoded.value
    if (method === undefined || id === undefined || id === null) {
      response.writeHead(202)
      response.end()
      return
    }
    if (method === "initialize")
      return rpcResult(response, id, {
        protocolVersion: protocolVersionAsked(params),
        capabilities: { tools: {} },
        serverInfo: { name: `${product.name} MCP`, version: "1.0.0" },
      })
    if (method === "ping") return rpcResult(response, id, {})
    if (method === "tools/list")
      return rpcResult(response, id, {
        tools: product.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: tool.annotations,
        })),
      })
    if (method === "tools/call") {
      const call = decodeToolCall(params)
      if (Option.isNone(call))
        return rpcError(response, id, -32602, "Invalid params")
      return toolCall(response, id, product, held, call.value)
    }
    rpcError(response, id, -32601, `Method not found: ${method}`)
  }

  const state = () => ({
    accounts: [...accounts.values()].map((account) => ({
      email: account.email,
      grants: Object.fromEntries(
        [...account.grants].map(([client, scopes]) => [client, [...scopes]]),
      ),
    })),
    consents: [...consents],
    tokensIssued: { access: issued.access, refresh: issued.refresh },
    tokensRevoked: issued.revoked,
    accessSeconds,
    nextConsent: { signInAs: nextSignInAs ?? null, untick: [...nextUntick] },
    installedApp,
  })

  return {
    recordedAuthorization: (authorization: string | undefined) => {
      if (authorization === undefined || authorization.length === 0) return null
      const client = basicClient(authorization)
      if (client !== undefined) {
        const name = clientNameOf(client.id)
        return name !== undefined &&
          client.secret === `${CLIENT_SECRET_PREFIX}${name}`
          ? `google-client:${name}`
          : "unrecognised"
      }
      const held = bearerAccess(authorization)
      if (held === undefined) return "unrecognised"
      return held.expiresAt <= Date.now()
        ? `google-expired:${held.email}`
        : `google:${held.email}`
    },
    recordedPath: (url: string | undefined) => {
      const parsed = new URL(url ?? "/", ISSUER)
      if (!parsed.searchParams.has("token")) return url ?? ""
      parsed.searchParams.set("token", "redacted")
      return `${parsed.pathname}${parsed.search}`
    },
    recorded: (served: GoogleServed): GoogleRecord => {
      if (served.path === MCP_PATH && PRODUCT_BY_HOST.has(served.hostname)) {
        const message = Option.getOrUndefined(decodeMessage(served.body))
        const call =
          message?.method === "tools/call"
            ? Option.getOrUndefined(decodeToolCall(message.params))
            : undefined
        return {
          mcpMethod: message?.method ?? null,
          tool: call?.name ?? null,
          grantType: null,
          client: null,
        }
      }
      if (served.hostname === TOKEN_HOST && served.path === TOKEN_PATH) {
        const form = new URLSearchParams(served.body)
        return {
          mcpMethod: null,
          tool: null,
          grantType: form.get("grant_type"),
          client: recordedClient(
            basicClient(served.request.headers.authorization)?.id ??
              form.get("client_id"),
          ),
        }
      }
      return {
        mcpMethod: null,
        tool: null,
        grantType: null,
        client:
          served.hostname === ACCOUNTS_HOST && served.path === AUTHORIZE_PATH
            ? recordedClient(
                new URL(served.request.url ?? "/", ISSUER).searchParams.get(
                  "client_id",
                ),
              )
            : null,
      }
    },
    answer: (served: GoogleServed) => {
      if (served.hostname === ACCOUNTS_HOST && served.path === AUTHORIZE_PATH)
        return consent(served.request, served.response)
      if (served.hostname === TOKEN_HOST && served.path === TOKEN_PATH)
        return token(served)
      if (served.hostname === TOKEN_HOST && served.path === REVOKE_PATH)
        return revoke(served)
      const product = PRODUCT_BY_HOST.get(served.hostname)
      if (product !== undefined && served.path === MCP_PATH)
        return mcp(served, product)
      notFound(served.response)
    },
    control: (control: GoogleControl) =>
      Effect.gen(function* () {
        if (control.expire !== undefined) {
          const email = emailFor(control.expire)
          if (!accounts.has(email))
            return yield* driverError(
              "invalid_input",
              `The Google stand-in knows no account ${email}.`,
            )
          const now = Date.now()
          for (const held of access.values())
            if (held.email === email) held.expiresAt = now
        }
        if (control.signInAs !== undefined)
          nextSignInAs = emailFor(control.signInAs)
        if (control.untick !== undefined) nextUntick = new Set(control.untick)
        if (control.accessSeconds !== undefined)
          accessSeconds = control.accessSeconds
        if (control.installedApp !== undefined)
          installedApp = control.installedApp
        return { state: state() }
      }),
  }
}
