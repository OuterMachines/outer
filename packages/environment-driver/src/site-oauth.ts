import type { IncomingMessage, ServerResponse } from "node:http"

const SITE_MCP_PATH = "/mcp"
const SITE_RESOURCE_PATH = `/.well-known/oauth-protected-resource${SITE_MCP_PATH}`
const AUTHORIZE_PATH = "/authorize"
const TOKEN_PATH = "/token"

type SiteOAuthControl =
  | "off"
  | {
      readonly accessSeconds: number
      readonly refuseRefresh?: boolean | undefined
    }

function origin(request: IncomingMessage) {
  return `https://${request.headers.host ?? "localhost"}`
}

type JsonBody = { readonly [key: string]: string | number }

function json(response: ServerResponse, status: number, body: JsonBody) {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  })
  response.end(JSON.stringify(body))
}

export function makeSiteOAuth() {
  let accessSeconds: number | null = null
  let refuseRefresh = false
  const access = new Map<string, number>()
  const refresh = new Set<string>()
  const codes = new Set<string>()
  const counts = {
    authorized: 0,
    issued: 0,
    refreshed: 0,
    refusedRefreshes: 0,
    refusedExpired: 0,
    refusedMissing: 0,
  }

  const issue = () => {
    const token = `site-access-${crypto.randomUUID()}`
    access.set(token, Date.now() + (accessSeconds ?? 0) * 1_000)
    return token
  }

  const tokens = (refreshToken: string) => ({
    access_token: issue(),
    token_type: "Bearer",
    expires_in: accessSeconds ?? 0,
    refresh_token: refreshToken,
  })

  const authorize = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", origin(request))
    const redirect = url.searchParams.get("redirect_uri")
    if (redirect === null)
      return json(response, 400, { error: "invalid_request" })
    const code = `site-code-${crypto.randomUUID()}`
    codes.add(code)
    counts.authorized += 1
    const back = new URL(redirect)
    back.searchParams.set("code", code)
    const state = url.searchParams.get("state")
    if (state !== null) back.searchParams.set("state", state)
    response.writeHead(302, { location: back.toString() })
    response.end()
  }

  const token = (response: ServerResponse, body: string) => {
    const form = new URLSearchParams(body)
    const grant = form.get("grant_type")
    if (grant === "authorization_code") {
      const code = form.get("code") ?? ""
      if (!codes.delete(code))
        return json(response, 400, { error: "invalid_grant" })
      const refreshToken = `site-refresh-${crypto.randomUUID()}`
      refresh.add(refreshToken)
      counts.issued += 1
      return json(response, 200, tokens(refreshToken))
    }
    if (grant === "refresh_token") {
      const refreshToken = form.get("refresh_token") ?? ""
      if (refuseRefresh || !refresh.has(refreshToken)) {
        counts.refusedRefreshes += 1
        return json(response, 400, { error: "invalid_grant" })
      }
      counts.refreshed += 1
      return json(response, 200, tokens(refreshToken))
    }
    json(response, 400, { error: "unsupported_grant_type" })
  }

  const refused = (request: IncomingMessage, response: ServerResponse) => {
    const header = request.headers.authorization ?? ""
    const bearer = header.startsWith("Bearer ") ? header.slice(7) : ""
    const expiresAt = access.get(bearer)
    if (expiresAt !== undefined && expiresAt > Date.now()) return false
    if (expiresAt === undefined) counts.refusedMissing += 1
    else counts.refusedExpired += 1
    response.writeHead(401, {
      "content-type": "application/json",
      "www-authenticate": `Bearer error="invalid_token", resource_metadata="${origin(request)}${SITE_RESOURCE_PATH}"`,
    })
    response.end(JSON.stringify({ error: "invalid_token" }))
    return true
  }

  return {
    answers: (path: string) =>
      accessSeconds !== null &&
      (path === AUTHORIZE_PATH || path === TOKEN_PATH),
    answer: (input: {
      readonly request: IncomingMessage
      readonly response: ServerResponse
      readonly path: string
      readonly body: string
    }) =>
      input.path === AUTHORIZE_PATH
        ? authorize(input.request, input.response)
        : token(input.response, input.body),
    refuses: (input: {
      readonly request: IncomingMessage
      readonly response: ServerResponse
      readonly path: string
    }) =>
      accessSeconds !== null &&
      input.path === SITE_MCP_PATH &&
      input.request.method !== "DELETE" &&
      refused(input.request, input.response),
    control: (control: SiteOAuthControl | undefined) => {
      if (control === "off") {
        accessSeconds = null
        refuseRefresh = false
      } else if (control !== undefined) {
        accessSeconds = control.accessSeconds
        refuseRefresh = control.refuseRefresh === true
      }
      return {
        on: accessSeconds !== null,
        accessSeconds,
        refuseRefresh,
        ...counts,
      }
    },
  }
}
