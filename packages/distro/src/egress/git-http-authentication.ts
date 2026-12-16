import type {
  RepositoryRouteAuthenticationScheme,
  RepositoryRouteDestination,
  RepositoryRouteGrant,
  RepositoryRouteOperation,
} from "#outer/egress/repository-route-grant"
import {
  extractRepositoryRoutePlaceholderGrantId,
  repositoryRoutePlaceholder,
  repositoryRoutePlaceholderGrantId,
} from "#outer/egress/repository-route-grant"

/**
 * Git-over-HTTPS and API authentication binding for the cell egress broker.
 *
 * A cell presents only a bound placeholder in one of the admitted forms:
 *
 * - `Basic base64(username ":" placeholder)` — ordinary `git` with the
 *   provider-required username;
 * - `token placeholder` — `gh` and GitHub-style API clients; or
 * - `Bearer placeholder`.
 *
 * The broker decodes the exact field, checks the decoded username and the
 * decoded placeholder against the grant, and only then constructs the
 * credential-bearing outbound header at the terminal boundary. It performs
 * no textual substitution inside an opaque encoded value.
 */

type CellAuthorization =
  | {
      readonly scheme: "basic"
      readonly username: string
      readonly password: string
    }
  | { readonly scheme: "token" | "bearer"; readonly value: string }

type CellAuthorizationRefusal =
  | "malformed_authorization"
  | "unsupported_scheme"
  | "scheme_not_granted"
  | "username_mismatch"
  | "placeholder_mismatch"

function parseCellAuthorization(
  header: string,
): CellAuthorization | { readonly refusal: CellAuthorizationRefusal } {
  const match = header.trim().match(/^([A-Za-z]+)\s+(\S+)$/u)
  if (!match) return { refusal: "malformed_authorization" }
  const scheme = match[1]!.toLowerCase()
  const value = match[2]!
  if (scheme === "basic") {
    const decoded = Buffer.from(value, "base64")
    if (decoded.toString("base64") !== value) {
      return { refusal: "malformed_authorization" }
    }
    const text = decoded.toString("utf8")
    const separator = text.indexOf(":")
    if (separator <= 0 || /[\0\r\n]/u.test(text)) {
      return { refusal: "malformed_authorization" }
    }
    return {
      scheme: "basic",
      username: text.slice(0, separator),
      password: text.slice(separator + 1),
    }
  }
  if (scheme === "token" || scheme === "bearer") return { scheme, value }
  return { refusal: "unsupported_scheme" }
}

export type BoundCellAuthorization = {
  readonly scheme: RepositoryRouteAuthenticationScheme
  readonly username: string | null
}

export function presentedRepositoryRouteGrantId(header: string): string | null {
  const parsed = parseCellAuthorization(header)
  if ("refusal" in parsed)
    return extractRepositoryRoutePlaceholderGrantId(header)
  if (parsed.scheme === "basic")
    return (
      repositoryRoutePlaceholderGrantId(parsed.password) ??
      extractRepositoryRoutePlaceholderGrantId(parsed.password) ??
      extractRepositoryRoutePlaceholderGrantId(parsed.username)
    )
  return (
    repositoryRoutePlaceholderGrantId(parsed.value) ??
    extractRepositoryRoutePlaceholderGrantId(parsed.value)
  )
}

/** Binds a presented Authorization header to a grant; releases nothing. */
export function bindCellAuthorization(input: {
  readonly header: string
  readonly grant: RepositoryRouteGrant
}):
  | { readonly ok: true; readonly bound: BoundCellAuthorization }
  | { readonly ok: false; readonly refusal: CellAuthorizationRefusal } {
  const parsed = parseCellAuthorization(input.header)
  if ("refusal" in parsed) return { ok: false, refusal: parsed.refusal }
  if (!input.grant.credential.schemes.includes(parsed.scheme)) {
    return { ok: false, refusal: "scheme_not_granted" }
  }
  const placeholder = repositoryRoutePlaceholder(input.grant)
  if (parsed.scheme === "basic") {
    if (parsed.username !== input.grant.credential.username) {
      return { ok: false, refusal: "username_mismatch" }
    }
    if (parsed.password !== placeholder) {
      return { ok: false, refusal: "placeholder_mismatch" }
    }
    return { ok: true, bound: { scheme: "basic", username: parsed.username } }
  }
  if (parsed.value !== placeholder) {
    return { ok: false, refusal: "placeholder_mismatch" }
  }
  return { ok: true, bound: { scheme: parsed.scheme, username: null } }
}

/** Constructs the outbound header; the secret exists only in this return value. */
export function outboundAuthorization(input: {
  readonly bound: BoundCellAuthorization
  readonly secret: string
}) {
  if (/[\r\n\0]/u.test(input.secret)) {
    throw new TypeError("Credential value cannot carry control characters.")
  }
  switch (input.bound.scheme) {
    case "basic":
      return `Basic ${Buffer.from(`${input.bound.username ?? ""}:${input.secret}`, "utf8").toString("base64")}`
    case "token":
      return `token ${input.secret}`
    case "bearer":
      return `Bearer ${input.secret}`
  }
  return input.bound.scheme satisfies never
}

type ClassifiedRepositoryRequest = {
  readonly operation: RepositoryRouteOperation
  readonly gitService: "git-upload-pack" | "git-receive-pack" | null
}

/**
 * Classifies a request against a canonical repository path. Smart-HTTP Git
 * endpoints map to fetch/push; any other path under the repository maps to
 * an API read or write by method.
 */
function githubApiHost(repository: RepositoryRouteDestination) {
  return repository.hostname === "github.com" && repository.port === 443
    ? {
        hostname: "api.github.com",
        port: 443,
        prefix: "",
        graphqlPath: "/graphql",
      }
    : {
        hostname: repository.hostname,
        port: repository.port,
        prefix: "/api/v3",
        graphqlPath: "/api/graphql",
      }
}

function githubRepositoryApi(repository: RepositoryRouteDestination) {
  if (repository.scheme !== "https") return null
  const { prefix, ...host } = githubApiHost(repository)
  if (repository.path === null)
    return { ...host, path: prefix, repositoryName: null }
  const match = /^\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9_.-]+)$/u.exec(
    repository.path,
  )
  if (!match?.[1] || !match[2]) return null
  const name = match[2].replace(/\.git$/u, "")
  if (name.length === 0 || name === "." || name === "..") return null
  const repositoryName = `${match[1]}/${name}`
  return { ...host, path: `${prefix}/repos/${repositoryName}`, repositoryName }
}

const GIT_SMART_HTTP_ENDPOINTS = [
  "/info/refs",
  "/git-upload-pack",
  "/git-receive-pack",
]

function hostRepositoryEndpoint(pathname: string) {
  return (
    GIT_SMART_HTTP_ENDPOINTS.find(
      (endpoint) =>
        pathname.endsWith(endpoint) && pathname.length > endpoint.length + 1,
    ) ?? pathname
  )
}

function githubRepositoryApiMatches(
  repository: RepositoryRouteDestination,
  target: {
    readonly scheme: string
    readonly hostname: string
    readonly port: number
  },
) {
  const api = githubRepositoryApi(repository)
  return api !== null &&
    target.scheme === "https" &&
    target.hostname === api.hostname &&
    target.port === api.port
    ? api
    : null
}

export function repositoryRouteMatchesOrigin(
  repository: RepositoryRouteDestination,
  target: {
    readonly scheme: string
    readonly hostname: string
    readonly port: number
  },
) {
  return (
    (repository.scheme === target.scheme &&
      repository.hostname === target.hostname &&
      repository.port === target.port) ||
    githubRepositoryApiMatches(repository, target) !== null
  )
}

export function githubGraphqlRepository(input: {
  readonly repository: RepositoryRouteDestination
  readonly target: {
    readonly scheme: string
    readonly hostname: string
    readonly port: number
  }
  readonly pathname: string
}) {
  const api = githubRepositoryApiMatches(input.repository, input.target)
  return api !== null && input.pathname === api.graphqlPath
    ? api.repositoryName
    : null
}

export function classifyRepositoryRequest(input: {
  readonly repository: RepositoryRouteDestination
  readonly target: {
    readonly scheme: string
    readonly hostname: string
    readonly port: number
  }
  readonly method: string
  readonly pathname: string
  readonly searchParams: URLSearchParams
}): ClassifiedRepositoryRequest | null {
  if (!repositoryRouteMatchesOrigin(input.repository, input.target)) return null
  if (githubGraphqlRepository(input) !== null)
    return input.method.toUpperCase() === "POST"
      ? { operation: "api_write", gitService: null }
      : null
  const api = githubRepositoryApiMatches(input.repository, input.target)
  const underApi =
    api !== null &&
    (input.pathname === api.path || input.pathname.startsWith(`${api.path}/`))
  if (underApi) {
    if (
      /%(?:2f|5c|2e|25)/iu.test(input.pathname) ||
      input.pathname.includes("\\")
    )
      return null
    const method = input.method.toUpperCase()
    if (method === "GET" || method === "HEAD")
      return { operation: "api_read", gitService: null }
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method))
      return { operation: "api_write", gitService: null }
    return null
  }
  if (input.target.hostname !== input.repository.hostname) return null
  const base = input.repository.path
  if (base !== null) {
    if (
      /%(?:2f|5c|2e|25)/iu.test(input.pathname) ||
      input.pathname.includes("\\")
    ) {
      return null
    }
    if (input.pathname !== base && !input.pathname.startsWith(`${base}/`)) {
      return null
    }
  }
  const method = input.method.toUpperCase()
  const relative =
    base === null
      ? hostRepositoryEndpoint(input.pathname)
      : input.pathname.slice(base.length)
  if (relative === "/info/refs" && method === "GET") {
    const service = input.searchParams.get("service")
    if (service === "git-upload-pack") {
      return { operation: "git_fetch", gitService: service }
    }
    if (service === "git-receive-pack") {
      return { operation: "git_push", gitService: service }
    }
    return { operation: "git_fetch", gitService: null }
  }
  if (relative === "/git-upload-pack" && method === "POST") {
    return { operation: "git_fetch", gitService: "git-upload-pack" }
  }
  if (relative === "/git-receive-pack" && method === "POST") {
    return { operation: "git_push", gitService: "git-receive-pack" }
  }
  return {
    operation: method === "GET" || method === "HEAD" ? "api_read" : "api_write",
    gitService: null,
  }
}

/**
 * Receipt path: the pathname is retained; every query value is replaced by a
 * marker except the public Smart-HTTP `service` selector. Recorded as
 * mandatory redaction, never as an exact path.
 */
export function redactRequestPath(input: {
  readonly pathname: string
  readonly searchParams: URLSearchParams
}) {
  const pairs: string[] = []
  for (const [key] of input.searchParams) {
    const value = input.searchParams.get(key)
    pairs.push(
      key === "service" && value !== null && /^git-[a-z-]+$/u.test(value)
        ? `service=${value}`
        : `${encodeURIComponent(key)}=[redacted]`,
    )
  }
  return pairs.length === 0
    ? input.pathname
    : `${input.pathname}?${pairs.join("&")}`
}
