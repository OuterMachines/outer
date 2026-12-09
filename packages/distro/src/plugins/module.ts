import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { Layer } from "effect"
import { outerAppConnectionServiceLayer } from "#outer/apps/services/app-connection-service"
import { pluginContributionIndexLayer } from "#outer/plugins/contribution-index"
import { spaceServiceCatalogLayer } from "#outer/plugins/space-service-catalog"

export function outerPluginServices() {
  return composedGatewayModule(
    {
      id: "plugins",
      displayName: "Outer Plugins",
      requires: ["runtime", "spaces"],
    },
    gatewayServiceStack().with({
      id: "service:outer-plugins",
      layer: spaceServiceCatalogLayer.pipe(
        Layer.provide(pluginContributionIndexLayer),
        Layer.provide(outerAppConnectionServiceLayer),
      ),
    }),
  )
}
