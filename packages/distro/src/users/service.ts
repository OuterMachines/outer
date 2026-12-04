import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import type { GatewayAuth } from "@outer/gate"
import { Layer } from "effect"
import { localComputerIdentityLayer } from "#outer/computers/local-computer-identity"
import { gatewayConnectivityProductionLayer } from "#outer/database/gateway-connectivity-production"
import { outerGatewayEventBusLayer } from "#outer/runtime/services/event-bus-service"
import { OUTER_DATABASE_MODULE_ID } from "../gateway/constants.js"
import { personalRootServiceLayer } from "../spaces/personal-root-service.js"
import { outerUsersAuthServiceLayer } from "./services/users-auth-service.js"

const outerUsersAuthProductionLayer = outerUsersAuthServiceLayer.pipe(
  Layer.provideMerge(personalRootServiceLayer),
  Layer.provide(outerGatewayEventBusLayer),
  Layer.provide(localComputerIdentityLayer),
)

export function outerUsersAuthService(auth: GatewayAuth[] = []) {
  return composedGatewayModule(
    {
      id: "auth",
      displayName: "Outer Users and Auth",
      requires: [OUTER_DATABASE_MODULE_ID],
      routes: [
        {
          id: "route:auth",
          scope: "public",
          mountPath: "/gateway/v1/auth",
        },
        {
          id: "route:users",
          scope: "internal",
          mountPath: "/gateway/v1/internal/users",
        },
        {
          id: "route:gateway-connectivity-handshake",
          scope: "public",
          mountPath: "/gateway/v1/connectivity",
        },
      ],
      runtime: { auth },
    },
    gatewayServiceStack().with({
      id: "service:outer-users-auth",
      layer: Layer.mergeAll(
        outerUsersAuthProductionLayer,
        gatewayConnectivityProductionLayer,
      ),
    }),
  )
}
