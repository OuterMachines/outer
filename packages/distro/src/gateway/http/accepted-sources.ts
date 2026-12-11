import type { HttpServerRequest } from "effect/http"
import type { GatewayHttpServerOptions } from "#outer/gateway/http/types"

const LOOPBACK_REQUEST_HOSTS = ["localhost", "127.0.0.1", "::1"]
const LOOPBACK_ORIGIN_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"])
const APP_PROTOCOL_ORIGIN_PREFIX = "app://"
const FILE_PROTOCOL_ORIGIN_PREFIX = "file://"
const OUTER_GATEWAY_CORS_ORIGINS_ENV = "OUTER_GATEWAY_CORS_ORIGINS"
const OUTER_GATEWAY_ALLOWED_HOSTS_ENV = "OUTER_GATEWAY_ALLOWED_HOSTS"
const OUTER_GATEWAY_ALLOWED_ORIGINS_ENV = "OUTER_GATEWAY_ALLOWED_ORIGINS"

function isLoopbackHttpOrigin(origin: string): boolean {
  if (!URL.canParse(origin)) return false
  const parsed = new URL(origin)
  return (
    parsed.protocol === "http:" &&
    parsed.origin === origin &&
    parsed.username === "" &&
    parsed.password === "" &&
    LOOPBACK_ORIGIN_HOSTNAMES.has(parsed.hostname.toLowerCase())
  )
}

function isDefaultAllowedOrigin(origin: string): boolean {
  return (
    isLoopbackHttpOrigin(origin) ||
    origin.startsWith(APP_PROTOCOL_ORIGIN_PREFIX) ||
    origin.startsWith(FILE_PROTOCOL_ORIGIN_PREFIX)
  )
}

function configList(
  value: string | ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  if (value === undefined) return []
  const values = typeof value === "string" ? [value] : value
  return values.map((item) => item.trim()).filter(Boolean)
}

function envConfigList(name: string): ReadonlyArray<string> {
  return configList(process.env[name]?.split(","))
}

function parseHttpUrl(value: string): URL | null {
  if (!URL.canParse(value)) return null
  const url = new URL(value)
  return url.protocol === "http:" || url.protocol === "https:" ? url : null
}

function acceptedOrigins(
  options: GatewayHttpServerOptions,
): ReadonlySet<string> {
  const origins = new Set<string>()
  for (const origin of [
    ...configList(options.allowedOrigins),
    ...envConfigList(OUTER_GATEWAY_ALLOWED_ORIGINS_ENV),
    ...configList(options.corsOrigins),
    ...envConfigList(OUTER_GATEWAY_CORS_ORIGINS_ENV),
  ]) {
    if (origin !== "*") origins.add(origin)
  }
  for (const address of options.addresses?.() ?? []) {
    const url = parseHttpUrl(address.origin)
    if (url) origins.add(url.origin)
  }
  return origins
}

export function isAcceptedOrigin(
  options: GatewayHttpServerOptions,
  origin: string,
): boolean {
  return isDefaultAllowedOrigin(origin) || acceptedOrigins(options).has(origin)
}

type HostHeaderParts = {
  readonly full: string
  readonly hostname: string
}

function hostHeaderParts(value: string | undefined): HostHeaderParts | null {
  const full = value?.trim().toLowerCase()
  if (!full) return null
  if (full.startsWith("[")) {
    const bracketIndex = full.indexOf("]")
    if (bracketIndex <= 1) return null
    return {
      full,
      hostname: full.slice(1, bracketIndex),
    }
  }
  const colonIndex = full.lastIndexOf(":")
  const hostname =
    colonIndex > -1 && full.indexOf(":") === colonIndex
      ? full.slice(0, colonIndex)
      : full
  return hostname ? { full, hostname } : null
}

function acceptedHostEntries(
  options: GatewayHttpServerOptions,
): ReadonlySet<string> {
  const entries = new Set<string>(LOOPBACK_REQUEST_HOSTS)
  for (const host of [
    ...configList(options.allowedHosts),
    ...envConfigList(OUTER_GATEWAY_ALLOWED_HOSTS_ENV),
  ]) {
    const url = parseHttpUrl(host)
    const parts = hostHeaderParts(url?.host ?? host)
    if (parts) {
      entries.add(parts.full)
      entries.add(parts.hostname)
    }
  }
  for (const origin of acceptedOrigins(options)) {
    const url = parseHttpUrl(origin)
    if (url) {
      entries.add(url.host.toLowerCase())
      entries.add(url.hostname.toLowerCase())
    }
  }
  return entries
}

export function isAcceptedHost(
  options: GatewayHttpServerOptions,
  request: HttpServerRequest.HttpServerRequest,
  url: URL,
): boolean {
  const parts = hostHeaderParts(request.headers.host ?? url.host)
  if (!parts) return false
  const entries = acceptedHostEntries(options)
  return entries.has(parts.full) || entries.has(parts.hostname)
}
