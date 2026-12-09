import { openTelemetryFromEnv } from "@outer/gate-adapters/opentelemetry"
import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"

export function outerObservability() {
  const observability = openTelemetryFromEnv({
    id: "otel",
    serviceName: "outer",
    endpointEnv: "OTEL_EXPORTER_OTLP_ENDPOINT",
  })
  return composedGatewayModule(
    {
      id: observability.id,
      displayName: observability.displayName,
      description: observability.description,
      runtime: { observability },
    },
    gatewayServiceStack(),
  )
}
