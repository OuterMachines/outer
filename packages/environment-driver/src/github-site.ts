import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import { execFileSync, spawn } from "@outer/process-environment/native"
import {
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  verify,
} from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import {
  driverError,
  GITHUB_SITES,
  GITHUB_STANDIN_REPOSITORY,
} from "#environment-driver/contracts"

const FAKE_TOKEN = /^outer-fake-([a-z0-9][a-z0-9-]*)-(repo|tools)$/u
const STANDIN_BRANCH = "main"
const PUSHABLE_REF = "refs/heads/fake/test"
const REPOSITORY_PATH = /^\/example-owner\/example-repo(?:\.git)?(\/.*)$/u
const MCP_PATHS = new Set(["/mcp", "/mcp/", "/mcp/readonly", "/mcp/readonly/"])
const MCP_PROTOCOL_VERSION = "2025-06-18"
const NOT_FOUND = JSON.stringify({ message: "Not Found" })
const BAD_CREDENTIALS = JSON.stringify({ message: "Bad credentials" })
const UNDECODABLE_JWT = JSON.stringify({
  message: "A JSON web token could not be decoded",
})
const NOT_ACCESSIBLE_BY_INTEGRATION = JSON.stringify({
  message: "Resource not accessible by integration",
})
const APP_CREATION_PATH =
  /^\/(?:organizations\/([A-Za-z0-9-]+)\/)?settings\/apps\/new\/?$/u
const APP_INSTALLATION_PATH = /^\/apps\/([a-z0-9-]+)\/installations\/new\/?$/u
const APP_CONVERSION_PATH = /^\/app-manifests\/([^/]+)\/conversions\/?$/u
const APP_ACCESS_TOKENS_PATH =
  /^\/app\/installations\/([0-9]+)\/access_tokens\/?$/u
const USER_PATH = /^\/users\/([^/]+)\/?$/u
const BEARER = /^bearer\s+(\S+)$/iu
const APP_NAME_LIMIT = 34
const FIRST_APP_ID = 1001
const FIRST_INSTALLATION_ID = 7001
const FIRST_ORGANIZATION_ID = 3001
const BOT_USER_ID_OFFSET = 9000
const INSTALLATION_TOKEN_PREFIX = "ghs_standin_"
const INSTALLATION_TOKEN_SECONDS = 330
const JWT_LIFETIME_SECONDS = 600
const JWT_EARLY_SECONDS = 60
const STANDIN_PERSON: GithubOwner = {
  login: "outer-standin",
  id: 1,
  type: "User",
}

export function isGithubSite(hostname: string) {
  return GITHUB_SITES.some((site) => site === hostname)
}

type GithubOwner = {
  readonly login: string
  readonly id: number
  readonly type: "User" | "Organization"
}

const AppManifestSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  redirect_url: Schema.optional(Schema.String),
  setup_url: Schema.optional(Schema.String),
  public: Schema.optional(Schema.Boolean),
  default_permissions: Schema.optional(
    Schema.Record(Schema.String, Schema.String),
  ),
})
const decodeAppManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(AppManifestSchema),
)
const decodeJwtHeader = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ alg: Schema.Literal("RS256") })),
)
const decodeJwtClaims = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      iat: Schema.Number,
      exp: Schema.Number,
      iss: Schema.Union([Schema.String, Schema.Number]),
    }),
  ),
)

type GithubApp = {
  readonly id: number
  readonly slug: string
  readonly name: string
  readonly description: string | null
  readonly clientId: string
  readonly publicKey: KeyObject
  readonly owner: GithubOwner
  readonly permissions: Readonly<Record<string, string>>
  readonly url: string | null
  readonly setupUrl: string | null
  readonly createdAt: string
}

type GithubInstallation = {
  readonly id: number
  readonly app: GithubApp
}

type PendingGithubApp = {
  readonly slug: string
  readonly name: string
  readonly manifest: typeof AppManifestSchema.Type
  readonly owner: GithubOwner
}

export function makeGithubApps() {
  return {
    pending: new Map<string, PendingGithubApp>(),
    apps: new Array<GithubApp>(),
    installations: new Map<number, GithubInstallation>(),
    tokens: new Map<
      string,
      { readonly installation: GithubInstallation; readonly expiresAt: number }
    >(),
    organizations: new Map<string, GithubOwner>(),
  }
}

type GithubApps = ReturnType<typeof makeGithubApps>

function appSlug(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
}

function botLogin(app: GithubApp) {
  return `${app.slug}[bot]`
}

function appOfJwt(apps: GithubApps, jwt: string) {
  const [header = "", claims = "", signature = "", ...rest] = jwt.split(".")
  if (
    rest.length > 0 ||
    Option.isNone(
      decodeJwtHeader(Buffer.from(header, "base64url").toString("utf8")),
    )
  )
    return undefined
  const decoded = decodeJwtClaims(
    Buffer.from(claims, "base64url").toString("utf8"),
  )
  if (Option.isNone(decoded)) return undefined
  const { iat, exp, iss } = decoded.value
  const issuer = String(iss)
  const app = apps.apps.find(
    (candidate) =>
      candidate.clientId === issuer || String(candidate.id) === issuer,
  )
  const now = Date.now() / 1000
  if (
    app === undefined ||
    exp <= now ||
    exp - iat > JWT_LIFETIME_SECONDS ||
    iat > now + JWT_EARLY_SECONDS
  )
    return undefined
  return verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    app.publicKey,
    Buffer.from(signature, "base64url"),
  )
    ? app
    : undefined
}

type Token =
  | {
      readonly kind: "fake"
      readonly login: string
      readonly push: boolean
      readonly installation: boolean
    }
  | { readonly kind: "unrecognised" }
  | { readonly kind: "none" }

function presentedSecret(authorization: string | undefined) {
  if (authorization === undefined || authorization.length === 0)
    return undefined
  const [scheme = "", value = ""] = authorization.trim().split(/\s+/u, 2)
  const lowered = scheme.toLowerCase()
  return lowered === "basic"
    ? Buffer.from(value, "base64")
        .toString("utf8")
        .split(":")
        .slice(1)
        .join(":")
    : lowered === "bearer" || lowered === "token"
      ? value
      : ""
}

function presentedToken(
  authorization: string | undefined,
  apps: GithubApps,
): Token {
  const secret = presentedSecret(authorization)
  if (secret === undefined) return { kind: "none" }
  const matched = FAKE_TOKEN.exec(secret)
  if (matched?.[1] !== undefined)
    return {
      kind: "fake",
      login: matched[1],
      push: matched[2] === "repo",
      installation: false,
    }
  const issued = apps.tokens.get(secret)
  if (issued === undefined || issued.expiresAt <= Date.now())
    return { kind: "unrecognised" }
  const app = issued.installation.app
  return {
    kind: "fake",
    login: botLogin(app),
    push: app.permissions["contents"] === "write",
    installation: true,
  }
}

export function recordedGithubAuthorization(
  authorization: string | undefined,
  apps: GithubApps,
) {
  const secret = presentedSecret(authorization)
  if (secret === undefined) return null
  if (FAKE_TOKEN.test(secret)) return secret
  const issued = apps.tokens.get(secret)
  if (issued !== undefined)
    return `installation:${botLogin(issued.installation.app)}`
  const app = appOfJwt(apps, secret)
  return app === undefined ? "unrecognised" : `app:${app.slug}`
}

const JsonRpcSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(
    Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
  ),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
})
const decodeJsonRpc = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonRpcSchema),
)
const ToolCallSchema = Schema.Struct({ name: Schema.String })
const decodeToolCall = Schema.decodeUnknownOption(ToolCallSchema)

export function githubMcpMethod(path: string, body: string) {
  if (!MCP_PATHS.has(path)) return null
  return Option.match(decodeJsonRpc(body), {
    onNone: () => null,
    onSome: (message) => message.method ?? null,
  })
}

function json(
  response: ServerResponse,
  status: number,
  text: string,
  headers: Readonly<Record<string, string>> = {},
) {
  response.writeHead(status, { "content-type": "application/json", ...headers })
  response.end(text)
}

const STANDIN_REPOSITORY_ANSWER = {
  id: 1,
  node_id: "R_standin",
  name: "example-repo",
  full_name: GITHUB_STANDIN_REPOSITORY,
  private: false,
  owner: { login: "example-owner", id: 2, type: "User" },
  default_branch: STANDIN_BRANCH,
  description: "The environment driver's stand-in repository.",
}

const STANDIN_GRAPHQL_ANSWER = {
  data: {
    repository: {
      id: "R_standin",
      name: "example-repo",
      nameWithOwner: GITHUB_STANDIN_REPOSITORY,
      owner: { login: "example-owner" },
      isPrivate: false,
      hasIssuesEnabled: true,
      viewerPermission: "WRITE",
      defaultBranchRef: { name: STANDIN_BRANCH },
      pullRequests: {
        totalCount: 0,
        nodes: [],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  },
}

function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function page(
  response: ServerResponse,
  status: number,
  title: string,
  text: string,
) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8" })
  response.end(
    `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8" /><title>${escapeHtml(title)}</title></head>\n<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></body>\n</html>\n`,
  )
}

function redirect(response: ServerResponse, location: URL) {
  response.writeHead(302, { location: location.href })
  response.end()
}

function appOwner(apps: GithubApps, organization: string | undefined) {
  if (organization === undefined) return STANDIN_PERSON
  const key = organization.toLowerCase()
  const known = apps.organizations.get(key)
  if (known !== undefined) return known
  const owner: GithubOwner = {
    login: organization,
    id: FIRST_ORGANIZATION_ID + apps.organizations.size,
    type: "Organization",
  }
  apps.organizations.set(key, owner)
  return owner
}

function answerAppCreation(input: {
  readonly apps: GithubApps
  readonly response: ServerResponse
  readonly url: URL
  readonly body: Buffer
  readonly organization: string | undefined
}) {
  const { apps, response } = input
  const decoded = decodeAppManifest(
    new URLSearchParams(input.body.toString("utf8")).get("manifest") ?? "",
  )
  if (Option.isNone(decoded))
    return page(
      response,
      422,
      "Invalid GitHub App manifest",
      "The manifest could not be read as a GitHub App manifest.",
    )
  const manifest = decoded.value
  const name = manifest.name?.trim() ?? ""
  const slug = appSlug(name)
  if (slug.length === 0 || name.length > APP_NAME_LIMIT)
    return page(
      response,
      422,
      "Invalid GitHub App manifest",
      `Name must have 1 to ${APP_NAME_LIMIT} characters, with a letter or a number.`,
    )
  if (
    manifest.redirect_url === undefined ||
    !URL.canParse(manifest.redirect_url) ||
    (manifest.setup_url !== undefined && !URL.canParse(manifest.setup_url))
  )
    return page(
      response,
      422,
      "Invalid GitHub App manifest",
      "Redirect url and setup url must be absolute URLs.",
    )
  if (
    apps.apps.some((app) => app.slug === slug) ||
    [...apps.pending.values()].some((pending) => pending.slug === slug)
  )
    return page(
      response,
      422,
      "Name has already been taken",
      `Name ${name} has already been taken by another GitHub App.`,
    )
  const code = randomBytes(20).toString("hex")
  apps.pending.set(code, {
    slug,
    name,
    manifest,
    owner: appOwner(apps, input.organization),
  })
  const location = new URL(manifest.redirect_url)
  location.searchParams.append("code", code)
  const state = input.url.searchParams.get("state")
  if (state !== null) location.searchParams.append("state", state)
  return redirect(response, location)
}

function appInstallation(apps: GithubApps, app: GithubApp) {
  const known = [...apps.installations.values()].find(
    (installation) => installation.app.id === app.id,
  )
  if (known !== undefined) return known
  const installation = {
    id: FIRST_INSTALLATION_ID + apps.installations.size,
    app,
  }
  apps.installations.set(installation.id, installation)
  return installation
}

function answerAppInstall(input: {
  readonly apps: GithubApps
  readonly response: ServerResponse
  readonly url: URL
  readonly slug: string
}) {
  const app = input.apps.apps.find((candidate) => candidate.slug === input.slug)
  if (app === undefined)
    return page(
      input.response,
      404,
      "Page not found",
      "No GitHub App has this name.",
    )
  const installation = appInstallation(input.apps, app)
  if (app.setupUrl === null)
    return page(
      input.response,
      200,
      `${app.name} is installed`,
      `${app.name} is installed on ${app.owner.login}.`,
    )
  const location = new URL(app.setupUrl)
  location.searchParams.append("installation_id", String(installation.id))
  location.searchParams.append("setup_action", "install")
  const state = input.url.searchParams.get("state")
  if (state !== null) location.searchParams.append("state", state)
  return redirect(input.response, location)
}

function answerAppConversion(
  apps: GithubApps,
  response: ServerResponse,
  code: string,
) {
  const pending = apps.pending.get(code)
  if (pending === undefined) return json(response, 404, NOT_FOUND)
  apps.pending.delete(code)
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  })
  const id = FIRST_APP_ID + apps.apps.length
  const createdAt = new Date().toISOString().replace(/\.\d{3}Z$/u, "Z")
  const app: GithubApp = {
    id,
    slug: pending.slug,
    name: pending.name,
    description: pending.manifest.description ?? null,
    clientId: `Iv23standin${id}`,
    publicKey: createPublicKey(keys.publicKey),
    owner: pending.owner,
    permissions: {
      ...pending.manifest.default_permissions,
      metadata: pending.manifest.default_permissions?.["metadata"] ?? "read",
    },
    url: pending.manifest.url ?? null,
    setupUrl: pending.manifest.setup_url ?? null,
    createdAt,
  }
  apps.apps.push(app)
  return json(
    response,
    201,
    JSON.stringify({
      id,
      slug: app.slug,
      node_id: `A_standin${id}`,
      name: app.name,
      description: app.description,
      owner: app.owner,
      client_id: app.clientId,
      client_secret: randomBytes(20).toString("hex"),
      webhook_secret: null,
      pem: keys.privateKey,
      permissions: app.permissions,
      events: [],
      html_url: `https://github.com/apps/${app.slug}`,
      external_url: app.url,
      created_at: createdAt,
      updated_at: createdAt,
    }),
  )
}

function answerAppApi(input: {
  readonly apps: GithubApps
  readonly request: IncomingMessage
  readonly response: ServerResponse
  readonly path: string
}) {
  const { apps, request, response, path } = input
  const jwt = BEARER.exec(request.headers.authorization?.trim() ?? "")?.[1]
  const app = jwt === undefined ? undefined : appOfJwt(apps, jwt)
  if (app === undefined) return json(response, 401, UNDECODABLE_JWT)
  if (path === "/app/installations" && request.method === "GET")
    return json(
      response,
      200,
      JSON.stringify(
        [...apps.installations.values()]
          .filter((installation) => installation.app.id === app.id)
          .map((installation) => ({
            id: installation.id,
            account: app.owner,
            app_id: app.id,
            app_slug: app.slug,
            target_type: app.owner.type,
            repository_selection: "selected",
            permissions: app.permissions,
          })),
      ),
    )
  const installationId = APP_ACCESS_TOKENS_PATH.exec(path)?.[1]
  if (installationId === undefined || request.method !== "POST")
    return json(response, 404, NOT_FOUND)
  const installation = apps.installations.get(Number(installationId))
  if (installation === undefined || installation.app.id !== app.id)
    return json(response, 404, NOT_FOUND)
  const token = `${INSTALLATION_TOKEN_PREFIX}${randomBytes(12).toString("hex")}`
  const expiresAt =
    (Math.floor(Date.now() / 1000) + INSTALLATION_TOKEN_SECONDS) * 1000
  apps.tokens.set(token, { installation, expiresAt })
  return json(
    response,
    201,
    JSON.stringify({
      token,
      expires_at: new Date(expiresAt).toISOString().replace(/\.\d{3}Z$/u, "Z"),
      permissions: app.permissions,
      repository_selection: "selected",
    }),
  )
}

function answerUser(
  apps: GithubApps,
  response: ServerResponse,
  segment: string,
) {
  const login = segment.replace(/%5B/giu, "[").replace(/%5D/giu, "]")
  const app = apps.apps.find((candidate) => botLogin(candidate) === login)
  return app === undefined
    ? json(response, 404, NOT_FOUND)
    : json(
        response,
        200,
        JSON.stringify({
          login: botLogin(app),
          id: BOT_USER_ID_OFFSET + app.id,
          type: "Bot",
        }),
      )
}

const standinUser = (login: string) => ({
  login,
  id: 1,
  type: "User",
  name: `Person ${login}`,
  email: login.endsWith("-public") ? `${login}@people.test` : null,
})

function answerApi(input: {
  readonly apps: GithubApps
  readonly request: IncomingMessage
  readonly response: ServerResponse
  readonly path: string
  readonly token: Token
}) {
  const { apps, request, response, path, token } = input
  if (path === "/app" || path.startsWith("/app/"))
    return answerAppApi({ apps, request, response, path })
  const code = APP_CONVERSION_PATH.exec(path)?.[1]
  if (code !== undefined)
    return request.method === "POST"
      ? answerAppConversion(apps, response, code)
      : json(response, 404, NOT_FOUND)
  const user = USER_PATH.exec(path)?.[1]
  if (user !== undefined)
    return request.method === "GET"
      ? answerUser(apps, response, user)
      : json(response, 404, NOT_FOUND)
  const known =
    path === "/user" ||
    path === "/graphql" ||
    path === `/repos/${GITHUB_STANDIN_REPOSITORY}`
  if (!known) return json(response, 404, NOT_FOUND)
  if (token.kind !== "fake") return json(response, 401, BAD_CREDENTIALS)
  const scopes: Readonly<Record<string, string>> = token.installation
    ? {}
    : { "x-oauth-scopes": token.push ? "repo, read:org" : "read:user" }
  if (path === "/user")
    return token.installation
      ? json(response, 403, NOT_ACCESSIBLE_BY_INTEGRATION)
      : json(response, 200, JSON.stringify(standinUser(token.login)), scopes)
  if (path === "/graphql")
    return request.method === "POST"
      ? json(response, 200, JSON.stringify(STANDIN_GRAPHQL_ANSWER), scopes)
      : json(response, 404, NOT_FOUND)
  return request.method === "GET"
    ? json(response, 200, JSON.stringify(STANDIN_REPOSITORY_ANSWER), scopes)
    : json(response, 404, NOT_FOUND)
}

function answerMcp(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  body: string,
  token: Token,
) {
  if (!MCP_PATHS.has(path)) return json(response, 404, NOT_FOUND)
  if (token.kind !== "fake") {
    response.writeHead(401, {
      "content-type": "application/json",
      "www-authenticate": 'Bearer error="invalid_token"',
    })
    response.end(JSON.stringify({ message: "Bad credentials" }))
    return
  }
  if (request.method !== "POST") {
    response.writeHead(request.method === "DELETE" ? 200 : 405)
    response.end()
    return
  }
  const message = decodeJsonRpc(body)
  if (Option.isNone(message))
    return json(
      response,
      400,
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      }),
    )
  const { id, method, params } = message.value
  if (method === undefined || id === undefined || id === null) {
    response.writeHead(202)
    response.end()
    return
  }
  const call = method === "tools/call" ? decodeToolCall(params) : Option.none()
  const result =
    method === "initialize"
      ? {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "github-mcp-server", version: "standin" },
        }
      : method === "ping"
        ? {}
        : method === "tools/list"
          ? {
              tools: [
                {
                  name: "get_me",
                  description: "Get the GitHub user the token belongs to.",
                  inputSchema: { type: "object", properties: {} },
                  annotations: { readOnlyHint: true, openWorldHint: false },
                },
              ],
            }
          : Option.isSome(call) && call.value.name === "get_me"
            ? {
                content: [
                  {
                    type: "text",
                    text: `github-standin-user: ${token.login}`,
                  },
                ],
              }
            : undefined
  json(
    response,
    200,
    JSON.stringify(
      result === undefined
        ? {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          }
        : { jsonrpc: "2.0", id, result },
    ),
    method === "initialize" ? { "mcp-session-id": crypto.randomUUID() } : {},
  )
}

function gitService(rest: string, query: URLSearchParams) {
  if (rest === "/info/refs") return query.get("service")
  if (rest === "/git-upload-pack") return "git-upload-pack"
  if (rest === "/git-receive-pack") return "git-receive-pack"
  return null
}

function cgiAnswer(response: ServerResponse, output: Buffer) {
  const crlf = output.indexOf("\r\n\r\n")
  const end = crlf >= 0 ? crlf : output.indexOf("\n\n")
  if (end < 0) {
    response.writeHead(500)
    response.end()
    return
  }
  const headers: Record<string, string> = {}
  let status = 200
  for (const line of output.subarray(0, end).toString("utf8").split(/\r?\n/u)) {
    const colon = line.indexOf(":")
    if (colon <= 0) continue
    const name = line.slice(0, colon).trim()
    const value = line.slice(colon + 1).trim()
    if (name.toLowerCase() === "status")
      status = Number.parseInt(value, 10) || 200
    else headers[name] = value
  }
  response.writeHead(status, headers)
  response.end(output.subarray(end + (crlf >= 0 ? 4 : 2)))
}

function answerGit(input: {
  readonly request: IncomingMessage
  readonly response: ServerResponse
  readonly url: URL
  readonly body: Buffer
  readonly token: Token
  readonly folder: string
}) {
  const { request, response, url, token } = input
  const rest = REPOSITORY_PATH.exec(url.pathname)?.[1]
  const service = rest === undefined ? null : gitService(rest, url.searchParams)
  if (rest === undefined || service === null)
    return json(response, 404, NOT_FOUND)
  if (token.kind === "unrecognised") {
    response.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' })
    response.end()
    return
  }
  const pushing = service === "git-receive-pack"
  if (pushing && token.kind !== "fake") {
    response.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' })
    response.end()
    return
  }
  if (pushing && token.kind === "fake" && !token.push) {
    response.writeHead(403, { "content-type": "text/plain" })
    response.end(
      `Permission to ${GITHUB_STANDIN_REPOSITORY}.git denied to ${token.login}.`,
    )
    return
  }
  const backend = spawn("git", ["http-backend"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: Effect.runSync(
      makeExplicitProcessEnvironment({
        purpose: "the GitHub stand-in's git http-backend",
        environment: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: input.folder,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_PROJECT_ROOT: input.folder,
          GIT_HTTP_EXPORT_ALL: "1",
          PATH_INFO: `/${GITHUB_STANDIN_REPOSITORY}.git${rest}`,
          QUERY_STRING: url.search.replace(/^\?/u, ""),
          REQUEST_METHOD: request.method ?? "GET",
          CONTENT_TYPE: request.headers["content-type"] ?? "",
          CONTENT_LENGTH: String(input.body.byteLength),
          HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
          GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
          REMOTE_ADDR: "127.0.0.1",
          ...(token.kind === "fake" ? { REMOTE_USER: token.login } : {}),
        },
      }),
    ),
  })
  const chunks: Array<Buffer> = []
  backend.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
  backend.stderr.resume()
  backend.once("error", () => {
    response.writeHead(500)
    response.end()
  })
  backend.once("close", () => cgiAnswer(response, Buffer.concat(chunks)))
  backend.stdin.end(input.body)
}

export function makeGithubSite(input: {
  readonly hostname: string
  readonly folder: string
  readonly apps: GithubApps
}) {
  return {
    answer: (served: {
      readonly request: IncomingMessage
      readonly response: ServerResponse
      readonly body: Buffer
    }) => {
      const url = new URL(
        served.request.url ?? "/",
        `https://${input.hostname}`,
      )
      const token = presentedToken(
        served.request.headers.authorization,
        input.apps,
      )
      if (input.hostname === "api.github.com")
        return answerApi({
          apps: input.apps,
          request: served.request,
          response: served.response,
          path: url.pathname,
          token,
        })
      if (input.hostname === "api.githubcopilot.com")
        return answerMcp(
          served.request,
          served.response,
          url.pathname,
          served.body.toString("utf8"),
          token,
        )
      const creation = APP_CREATION_PATH.exec(url.pathname)
      if (creation !== null)
        return served.request.method === "POST"
          ? answerAppCreation({
              apps: input.apps,
              response: served.response,
              url,
              body: served.body,
              organization: creation[1],
            })
          : page(
              served.response,
              404,
              "Page not found",
              "This stand-in registers a GitHub App only from a posted manifest.",
            )
      const installing = APP_INSTALLATION_PATH.exec(url.pathname)?.[1]
      if (installing !== undefined)
        return served.request.method === "GET"
          ? answerAppInstall({
              apps: input.apps,
              response: served.response,
              url,
              slug: installing,
            })
          : page(served.response, 404, "Page not found", "No such page.")
      return answerGit({
        request: served.request,
        response: served.response,
        url,
        body: served.body,
        token,
        folder: input.folder,
      })
    },
  }
}

const PRE_RECEIVE_HOOK = [
  "#!/bin/sh",
  "while read old new ref; do",
  `  if [ "$ref" != "${PUSHABLE_REF}" ]; then`,
  `    echo "The stand-in github.com takes a push only to ${PUSHABLE_REF}, not $ref." >&2`,
  "    exit 1",
  "  fi",
  "done",
  "",
].join("\n")

function standinGit(repository: string, folder: string) {
  return (args: ReadonlyArray<string>, stdin?: string) =>
    Effect.try({
      try: () =>
        execFileSync("git", ["--git-dir", repository, ...args], {
          input: stdin ?? "",
          encoding: "utf8",
          env: Effect.runSync(
            makeExplicitProcessEnvironment({
              purpose: "the GitHub stand-in's git",
              environment: {
                PATH: process.env.PATH ?? "/usr/bin:/bin",
                HOME: folder,
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_AUTHOR_NAME: "Outer Standin",
                GIT_AUTHOR_EMAIL: "standin@github.test",
                GIT_COMMITTER_NAME: "Outer Standin",
                GIT_COMMITTER_EMAIL: "standin@github.test",
                GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
                GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
              },
            }),
          ),
        }).trim(),
      catch: () =>
        driverError(
          "operation_failed",
          "The stand-in github.com could not read or seed its repository.",
        ),
    })
}

function standinRepository(folder: string) {
  return Path.Path.use((path) =>
    Effect.succeed(path.join(folder, `${GITHUB_STANDIN_REPOSITORY}.git`)),
  )
}

export function seedGithubRepository(folder: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const repository = yield* standinRepository(folder)
    yield* fs.makeDirectory(repository, { recursive: true })
    const git = standinGit(repository, folder)
    yield* git([
      "init",
      "--bare",
      "--quiet",
      `--initial-branch=${STANDIN_BRANCH}`,
    ])
    yield* fs.writeFileString(
      path.join(repository, "hooks", "pre-receive"),
      PRE_RECEIVE_HOOK,
      { mode: 0o755 },
    )
    const blob = yield* git(["hash-object", "-w", "--stdin"], "stand-in\n")
    const tree = yield* git(["mktree"], `100644 blob ${blob}\tREADME.md\n`)
    const commit = yield* git(["commit-tree", tree, "-m", "seed"])
    yield* git(["update-ref", `refs/heads/${STANDIN_BRANCH}`, commit])
  }).pipe(
    Effect.mapError(() =>
      driverError(
        "operation_failed",
        "The stand-in github.com could not seed its repository.",
      ),
    ),
  )
}

export function githubStandinRefs(folder: string) {
  return Effect.gen(function* () {
    const repository = yield* standinRepository(folder)
    const listed = yield* standinGit(
      repository,
      folder,
    )([
      "for-each-ref",
      "--format=%(refname)%09%(objectname)%09%(contents:subject)",
    ])
    return listed
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const [ref = "", commit = "", ...subject] = line.split("\t")
        return { ref, commit, subject: subject.join("\t") }
      })
  })
}
