import { FLEET_SESSION_EXCHANGE_PATH } from "@outer/gate/contracts/fleet-session-exchange"
import { classifyFleetVirtualEndpointRoute } from "@outer/gate/contracts/fleet-app-route"
import { forbidden, unauthorized } from "#outer/gateway/http/responses"
import type { GatewayRouteContext } from "#outer/gateway/http/routes/context"
import { appOperationAllowed } from "#outer/gateway/http/routes/public-apps/access"

export function appRouteAccessResponse(context: GatewayRouteContext) {
  if (!context.pathname.startsWith("/gateway/v1/apps/")) return null
  const matched = classifyFleetVirtualEndpointRoute(
    context.request.method,
    context.pathname,
  )
  if (!matched) {
    return forbidden(
      context.request,
      context.options,
      "Public app route is absent from the fleet virtual-endpoint manifest",
    )
  }
  if (
    matched.classification.principalModes.includes("unauthenticated_pairing")
  ) {
    return null
  }
  if (
    context.request.method === "POST" &&
    context.pathname === FLEET_SESSION_EXCHANGE_PATH
  )
    return null
  if (
    context.auth?.authPrincipal !== "app_token" ||
    !context.auth.fleetSession
  ) {
    return unauthorized(
      context.request,
      context.options,
      "App route requires a computer-local fleet or managed workload session",
    )
  }
  const principal =
    context.auth.fleetSession.principalKind === "fleet_device"
      ? "fleet_device"
      : "gateway_managed_app"
  if (!matched.classification.principalModes.includes(principal))
    return forbidden(
      context.request,
      context.options,
      "The session principal cannot use this fleet route",
    )
  if (
    appOperationAllowed(
      matched.productionRoute.operationId,
      context.auth.appScopes,
    )
  )
    return null
  return forbidden(
    context.request,
    context.options,
    "App connection is not approved for this route",
  )
}
