import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { Layer } from "effect"
import { outerAppConnectionServiceLayer } from "#outer/apps/services/app-connection-service"
import { outerDictationServiceLayer } from "#outer/apps/services/dictation-service"
import { outerMcpServiceLayer } from "#outer/apps/services/mcp-service"
import { spaceProjectionFromGatewayLayer } from "#outer/spaces/services/space-projection-lazy-service"
import { configDraftSubmitFromGatewayLayer } from "#outer/task/composition/config-draft-submit-layer"
import { outerTranscriptionServiceLayer } from "#outer/apps/services/transcription-service"

export function outerAppServices() {
  return composedGatewayModule(
    {
      id: "apps",
      displayName: "Outer App Services",
      routes: [
        {
          id: "route:apps",
          scope: "app",
          mountPath: "/gateway/v1/apps",
        },
      ],
    },
    gatewayServiceStack()
      .with({
        id: "service:outer-apps",
        layer: Layer.mergeAll(
          outerAppConnectionServiceLayer,
          outerMcpServiceLayer,
          outerDictationServiceLayer,
          outerTranscriptionServiceLayer,
        ),
      })
      .with({
        id: "service:space-projection-services",
        layer: spaceProjectionFromGatewayLayer,
      })
      .with({
        id: "service:config-draft-submit-services",
        layer: configDraftSubmitFromGatewayLayer,
      }),
  )
}
