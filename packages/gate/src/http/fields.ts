import type { HttpServerRequest } from "effect/http"
import { requestEntrance } from "#http/entrance.js"

function requestScheme(
  request: HttpServerRequest.HttpServerRequest,
): "http" | "https" {
  const entrance = requestEntrance(request)
  return entrance.kind === "front" ? entrance.scheme : "http"
}

export function requestUrl(request: HttpServerRequest.HttpServerRequest): URL {
  const scheme = requestScheme(request)
  const fallbackBase = `${scheme}://localhost`
  const rawHost = request.headers.host?.trim()
  let base = fallbackBase
  if (
    rawHost !== undefined &&
    rawHost.length > 0 &&
    !/[\s/@\\?#]/u.test(rawHost)
  ) {
    const candidate = `${scheme}://${rawHost}`
    if (URL.canParse(candidate)) {
      base = candidate
    }
  }
  const rawPath = request.url.startsWith("//")
    ? `/${request.url.replace(/^\/+/u, "")}`
    : request.url
  if (URL.canParse(rawPath, base)) {
    return new URL(rawPath, base)
  }
  return new URL("/", fallbackBase)
}
