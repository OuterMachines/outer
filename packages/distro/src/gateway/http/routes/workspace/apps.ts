import { AppConnectionService, UsersAuthService } from "@outer/gate"
import { Effect } from "effect"
import { notFound, ok } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"

function listApps(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const apps = yield* AppConnectionService
    const auth = yield* UsersAuthService
    const personId = yield* auth.currentPersonId()
    const connections = (yield* apps.listConnections()).connections
    return ok(input.request, input.options, {
      personId,
      connections,
    })
  })
}

function revokeApp(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const apps = yield* AppConnectionService
    const connectionId = routeParameter(input, "connectionId")
    const result = yield* apps.revokeConnection(connectionId)
    if (!result.connection) return notFound(input.request, input.options)
    return ok(input.request, input.options, {
      revoked: true,
      app: result.connection,
    })
  })
}

export const internalAppOperations = {
  "users.me.apps.list": listApps,
  "users.me.apps.revoke": revokeApp,
} satisfies GatewayOperationHandlers
