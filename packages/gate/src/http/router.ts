import { Effect, Layer } from "effect"
import {
  HttpRouter,
  HttpServerResponse,
  type HttpServerRequest,
} from "effect/http"
import { GatewayHttpApplication } from "../contracts/http-application.js"
import type { GatewayInstance, GatewayRuntimeApi } from "../types.js"
import { RUNTIME_SOCKET_PATH } from "./constants.js"
import { requestUrl } from "./fields.js"
import type { GatewayHttpServerOptions } from "./types.js"

export const WEBHOOKS_RECEIVER_VERSION = "outer.webhooks.v1" as const

function createWebhookRoutes<E, R>(
  receive: (
    request: HttpServerRequest.HttpServerRequest,
    url: URL,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  return HttpRouter.add("*", "*", (request) =>
    Effect.gen(function* () {
      const url = requestUrl(request)
      if (
        request.method === "GET" &&
        url.pathname === "/gateway/v1/webhooks/health"
      )
        return HttpServerResponse.jsonUnsafe({
          receiver: WEBHOOKS_RECEIVER_VERSION,
        })
      if (
        request.method !== "POST" ||
        url.pathname === "/gateway/v1/webhooks/health" ||
        !/^\/gateway\/v1\/webhooks\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?$/u.test(
          url.pathname,
        )
      )
        return HttpServerResponse.empty({ status: 403 })
      return yield* receive(request, url)
    }),
  )
}

export function createGatewayRoutes(
  gateway: GatewayInstance,
  runtime: GatewayRuntimeApi,
  options: GatewayHttpServerOptions,
) {
  if (options.webhooksOnly) {
    return createWebhookRoutes((request, url) =>
      Effect.gen(function* () {
        const application = yield* GatewayHttpApplication
        return yield* application.handleRequest({
          request,
          gateway,
          runtime,
          options,
          url,
          pathname: url.pathname,
        })
      }),
    )
  }
  return Layer.mergeAll(
    HttpRouter.add("GET", RUNTIME_SOCKET_PATH, (request) =>
      Effect.gen(function* () {
        const application = yield* GatewayHttpApplication
        return yield* application.handleRuntimeSocket({
          gateway,
          runtime,
          request,
          options,
        })
      }),
    ),
    HttpRouter.add("GET", "/gateway/v1/apps/socket", (request) =>
      Effect.gen(function* () {
        const application = yield* GatewayHttpApplication
        return yield* application.handleAppSocket({
          gateway,
          runtime,
          request,
          options,
        })
      }),
    ),
    ...runtime.plan.transportRoutes.map((route) => route.layer),
    HttpRouter.add("*", "*", (request) =>
      Effect.gen(function* () {
        const application = yield* GatewayHttpApplication
        const url = requestUrl(request)
        return yield* application.handleRequest({
          request,
          gateway,
          runtime,
          options,
          url,
          pathname: url.pathname,
        })
      }),
    ),
  )
}
