import type { HttpServerRequest } from "effect/http"
import { requestEntrance } from "#http/entrance.js"

function requestScheme(
  request: HttpServerRequest.HttpServerRequest,
): "http" | "https" {
  const entrance = requestEntrance(request)
  return entrance.kind === "front" ? entrance.scheme : "http"
}

export function requestUrl(request: HttpServerRequest.HttpServerRequest): URL {
  return new URL(
    request.url,
    `${requestScheme(request)}://${request.headers.host ?? "localhost"}`,
  )
}
