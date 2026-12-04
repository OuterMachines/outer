import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Effect, Context as EffectContext, Layer } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import type { GatewayHttpServerOptions } from "../http/types.js"
import type { GatewayInstance, GatewayRuntimeApi } from "../types.js"

export const GATEWAY_HTTP_APPLICATION_SERVICE =
  "@outer/gate/GatewayHttpApplication"

export type GatewayHttpRequestInput = {
  readonly gateway: GatewayInstance
  readonly runtime: GatewayRuntimeApi
  readonly request: HttpServerRequest.HttpServerRequest
  readonly options: GatewayHttpServerOptions
  readonly url: URL
  readonly pathname: string
}

export type GatewaySocketRequestInput = {
  readonly gateway: GatewayInstance
  readonly runtime: GatewayRuntimeApi
  readonly request: HttpServerRequest.HttpServerRequest
  readonly options: GatewayHttpServerOptions
}

export type GatewayHttpApplicationApi = {
  readonly handleRequest: (
    input: GatewayHttpRequestInput,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    GatewayUnknownValue
  >
  readonly handleRuntimeSocket: (
    input: GatewaySocketRequestInput,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    GatewayUnknownValue
  >
  readonly handleAppSocket: (
    input: GatewaySocketRequestInput,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    GatewayUnknownValue
  >
}

export class GatewayHttpApplication extends EffectContext.Service<
  GatewayHttpApplication,
  GatewayHttpApplicationApi
>()(GATEWAY_HTTP_APPLICATION_SERVICE) {}

export const noopGatewayHttpApplication = GatewayHttpApplication.of({
  handleRequest: () =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          error: "not_found",
          message: "Gateway route is not implemented by this distribution.",
        },
        { status: 404 },
      ),
    ),
  handleRuntimeSocket: () =>
    Effect.succeed(HttpServerResponse.empty({ status: 404 })),
  handleAppSocket: () =>
    Effect.succeed(HttpServerResponse.empty({ status: 404 })),
})

export const noopGatewayHttpApplicationLayer = Layer.succeed(
  GatewayHttpApplication,
  noopGatewayHttpApplication,
)
