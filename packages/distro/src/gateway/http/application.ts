import { gatewayStoodDown } from "#outer/lead/stand-down"
import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { checkRequiredFleetDrivers } from "#outer/fleet/required-driver"
import { isTaskInspectionPath } from "@outer/gate/contracts/task-inspection"
import type { GatewayRouteServices } from "#outer/gateway/http/routes/context"
import { refusal, notReady } from "#outer/gateway/http/responses"
import {
  echoRequestId,
  withContractRevision,
} from "#outer/gateway/http/contract-revision"
import {
  GATEWAY_HTTP_APPLICATION_SERVICE,
  GatewayHttpApplication,
} from "@outer/gate"
import { Data, Effect, Layer, Option } from "effect"
import { HttpServerResponse } from "effect/http"
import { validateFleetVirtualEndpointRouteComposition } from "#outer/fleet/virtual-endpoint-route-composition"
import { fleetProductionCompositionGuard } from "#outer/fleet/production-composition"
import { APP_OPERATION_SCOPES } from "#outer/gateway/http/routes/public-apps/access"
import { GATEWAY_ROUTER } from "#outer/gateway/http/gateway-route-table"
import type { GatewayRouter } from "#outer/gateway/http/gateway-router"
import type { FleetVirtualEndpointServedRoute } from "#outer/fleet/virtual-endpoint-route-composition"
import {
  OuterTelemetryService,
  outerTelemetryRuntimeLayer,
} from "#outer/telemetry/service"
import { outerProviderOAuthSessionManagerLayer } from "#outer/users/services/provider-oauth-session-manager"
import outerOpenApi from "./openapi.json" with { type: "json" }
import { RateLimiterServiceLive } from "#outer/gateway/http/rate-limiter"
import { handleGatewayHttpRequest } from "#outer/gateway/http/routes"
import { webGatewayPhysicalSessionServiceLayer } from "#outer/gateway/http/web-gateway-physical-session-service"
import {
  handleAppSocket,
  handleRuntimeSocket,
} from "#outer/gateway/http/socket"

function routeGroup(pathname: string): string {
  if (pathname.startsWith("/gateway/v1/apps")) return "/gateway/v1/apps"
  if (pathname.startsWith("/gateway/v1/auth")) return "/gateway/v1/auth"
  if (pathname.startsWith("/gateway/v1/internal/users")) {
    return "/gateway/v1/internal/users"
  }
  if (pathname.startsWith("/gateway/v1/internal/installables")) {
    return "/gateway/v1/internal/installables"
  }
  if (pathname.startsWith("/gateway/v1/internal")) return "/gateway/v1/internal"
  if (pathname.startsWith("/gateway/runtime/socket")) {
    return "/gateway/runtime/socket"
  }
  if (pathname.startsWith("/gateway")) return "/gateway"
  return "unknown"
}

function responseStatus(
  response: HttpServerResponse.HttpServerResponse,
): number {
  return response.status
}

const makeFleetRouteCompositionGuardLayer = (input: {
  readonly openApi: unknown
  readonly served: Iterable<FleetVirtualEndpointServedRoute>
  readonly scoped: Iterable<string>
}) =>
  Layer.effectDiscard(
    validateFleetVirtualEndpointRouteComposition(input).pipe(Effect.orDie),
  )

const APP_SOCKET_TRANSPORT_ROUTE: FleetVirtualEndpointServedRoute = {
  id: "apps.socket.stream",
  method: "GET",
  path: "/gateway/v1/apps/socket",
}

const fleetRouteCompositionGuardLayer = makeFleetRouteCompositionGuardLayer({
  openApi: outerOpenApi,
  served: [
    ...GATEWAY_ROUTER.routes.map((route) => ({
      id:
        route.target.kind === "operation"
          ? route.target.operation.operationId
          : route.target.route.id,
      method: route.method,
      path: route.path,
    })),
    APP_SOCKET_TRANSPORT_ROUTE,
  ],
  scoped: Object.keys(APP_OPERATION_SCOPES),
})

export class GatewayRouterIncomplete extends Data.TaggedError(
  "GatewayRouterIncomplete",
)<{ readonly issues: ReadonlyArray<string> }> {}

const makeGatewayRouterGuardLayer = (router: GatewayRouter) =>
  Layer.effectDiscard(
    router.issues.length === 0
      ? Effect.void
      : Effect.die(new GatewayRouterIncomplete({ issues: router.issues })),
  )

const gatewayRouterGuardLayer = makeGatewayRouterGuardLayer(GATEWAY_ROUTER)

const GATEWAY_SHUTDOWN_PATH = "/__outer/server/shutdown"

const copyRefusal = (
  request: Parameters<typeof notReady>[0],
  options: Parameters<typeof notReady>[1],
) =>
  Option.match(gatewayStoodDown(), {
    onNone: () => null,
    onSome: () =>
      echoRequestId(
        request,
        refusal(request, options, {
          status: 409,
          code: "copy_stood_down",
          message:
            "This copy stopped signing because another copy of this computer is running. Quit one copy, then restart Outer on the computer you want to keep.",
        }),
      ),
  })

const fleetFitnessResponse = (input: {
  readonly request: Parameters<typeof notReady>[0]
  readonly options: Parameters<typeof notReady>[1]
}) =>
  Effect.gen(function* () {
    const fitness = yield* checkRequiredFleetDrivers.pipe(Effect.result)
    if (fitness._tag === "Failure")
      return notReady(input.request, input.options, {
        code: fitness.failure.code,
        message: "A required fleet driver is unavailable.",
        details: { driver: fitness.failure.driver },
      })
    return null
  })

type GatewayHttpAnswer = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  GatewayRouteServices
>

export function outerGatewayHttpService() {
  return composedGatewayModule(
    {
      id: "http",
      displayName: "Outer HTTP Application",
      lifecycle: {
        start: () => fleetProductionCompositionGuard(),
      },
    },
    gatewayServiceStack().with({
      id: "service:outer-http-application",
      provides: [GATEWAY_HTTP_APPLICATION_SERVICE],
      layer: Layer.mergeAll(
        gatewayRouterGuardLayer,
        fleetRouteCompositionGuardLayer,
        outerProviderOAuthSessionManagerLayer,
        RateLimiterServiceLive,
        webGatewayPhysicalSessionServiceLayer,
        Layer.succeed(
          GatewayHttpApplication,
          GatewayHttpApplication.of({
            handleRequest: (input): GatewayHttpAnswer =>
              withContractRevision(input, (request) =>
                Effect.gen(function* () {
                  if (
                    input.pathname !== GATEWAY_SHUTDOWN_PATH &&
                    request.method !== "OPTIONS"
                  ) {
                    const refused = copyRefusal(request, input.options)
                    if (refused) return refused
                  }
                  if (
                    isTaskInspectionPath(input.pathname) ||
                    input.pathname === GATEWAY_SHUTDOWN_PATH
                  )
                    return yield* handleGatewayHttpRequest(
                      input.options,
                      request,
                      input.runtime.plan,
                    )
                  const fitness = yield* fleetFitnessResponse(input)
                  if (fitness) return fitness
                  const telemetry = yield* OuterTelemetryService
                  return yield* telemetry.span(
                    "gateway.http.request",
                    handleGatewayHttpRequest(
                      input.options,
                      request,
                      input.runtime.plan,
                    ).pipe(
                      Effect.tap((response) =>
                        Effect.annotateCurrentSpan(
                          "statusCode",
                          responseStatus(response),
                        ),
                      ),
                    ),
                    {
                      attributes: {
                        method: input.request.method,
                        routeGroup: routeGroup(input.pathname),
                        authPresent: Boolean(
                          input.request.headers.authorization?.trim(),
                        ),
                      },
                    },
                  )
                }),
              ),
            handleRuntimeSocket: (input): GatewayHttpAnswer =>
              Effect.gen(function* () {
                const refused = copyRefusal(input.request, input.options)
                if (refused) return refused
                const fitness = yield* fleetFitnessResponse(input)
                if (fitness) return fitness
                const telemetry = yield* OuterTelemetryService
                return yield* telemetry.span(
                  "gateway.socket.runtime",
                  handleRuntimeSocket(input.request).pipe(Effect.orDie),
                  {
                    attributes: {
                      method: input.request.method,
                      routeGroup: "/gateway/runtime/socket",
                      authPresent: Boolean(
                        input.request.headers.authorization?.trim(),
                      ),
                    },
                  },
                )
              }),
            handleAppSocket: (input): GatewayHttpAnswer =>
              Effect.gen(function* () {
                const refused = copyRefusal(input.request, input.options)
                if (refused) return refused
                const fitness = yield* fleetFitnessResponse(input)
                if (fitness) return fitness
                const telemetry = yield* OuterTelemetryService
                return yield* telemetry.span(
                  "gateway.socket.app",
                  handleAppSocket(input.request).pipe(Effect.orDie),
                  {
                    attributes: {
                      method: input.request.method,
                      routeGroup: "/gateway/v1/apps/socket",
                      authPresent: Boolean(
                        input.request.headers.authorization?.trim(),
                      ),
                    },
                  },
                )
              }),
          }),
        ),
      ).pipe(Layer.provideMerge(outerTelemetryRuntimeLayer)),
    }),
  )
}
