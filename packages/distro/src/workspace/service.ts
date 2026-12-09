import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { outerWorkspaceServiceImplementationsLayer } from "./index.js"

export function outerWorkspaceServices() {
  return composedGatewayModule(
    {
      id: "workspace",
      displayName: "Outer Workspace Services",
    },
    gatewayServiceStack().with({
      id: "service:outer-workspace",
      layer: outerWorkspaceServiceImplementationsLayer,
    }),
  )
}
