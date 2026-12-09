import type {
  GatewayAuthContext,
  GatewayRequestAuth,
  GatewayRuntimePlan,
} from "@outer/gate"
import type { GatewayApiOperationId } from "@outer/gate/contracts/gateway-api-operations"
import type { GatewayNonApiRouteId } from "@outer/gate/contracts/gateway-non-api-routes"
import type { GatewaySocketUpgrade } from "@outer/gate/http"
import type { Effect, Scope } from "effect"
import type { HttpServerRequest, HttpServerResponse } from "effect/http"
import type { GatewayServices } from "#outer/gateway/gateway-services"
import type { GatewayHttpServerOptions } from "#outer/gateway/http/types"

export type GatewayRouteContext = {
  readonly options: GatewayHttpServerOptions
  readonly request: HttpServerRequest.HttpServerRequest
  readonly url: URL
  readonly pathname: string
  readonly auth: GatewayAuthContext | null
  readonly plan: GatewayRuntimePlan
}

export type GatewayRouteServices =
  | GatewayServices
  | GatewayRequestAuth
  | GatewaySocketUpgrade
  | HttpServerRequest.HttpServerRequest
  | Scope.Scope

export type GatewayRouteResult<R = GatewayRouteServices> = Effect.Effect<
  HttpServerResponse.HttpServerResponse | undefined,
  unknown,
  R
>

export type GatewayRouteParams = Readonly<Record<string, string>>

export type GatewayRouteInput = GatewayRouteContext & {
  readonly params: GatewayRouteParams
}

export type GatewayRouteHandler = (
  input: GatewayRouteInput,
) => GatewayRouteResult

export type GatewayOperationHandlers = {
  readonly [Id in GatewayApiOperationId]?: GatewayRouteHandler
}

export type GatewayNonApiHandlers = {
  readonly [Id in GatewayNonApiRouteId]?: GatewayRouteHandler
}

export function routeParameter(input: GatewayRouteInput, name: string) {
  return input.params[name] ?? ""
}
