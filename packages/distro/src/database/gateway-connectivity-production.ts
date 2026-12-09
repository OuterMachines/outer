import { gatewayRegistryCryptographicVerifier } from "@outer/gate/gateway-registry-crypto"
import { Layer } from "effect"
import { makeGatewayConnectivityHttpAdapters } from "#outer/database/gateway-connectivity-http"
import {
  GatewayConnectivityService,
  makeGatewayConnectivityService,
} from "#outer/database/gateway-connectivity-service"

export const gatewayConnectivityProductionLayer = Layer.sync(
  GatewayConnectivityService,
  () => {
    const http = makeGatewayConnectivityHttpAdapters({
      verifier: gatewayRegistryCryptographicVerifier,
    })
    return GatewayConnectivityService.of(
      makeGatewayConnectivityService({
        providers: [],
        probe: http.probe,
        transport: http.transport,
      }),
    )
  },
)
