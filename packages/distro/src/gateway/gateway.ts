import type { PolicyHttpClient } from "#outer/egress/policy-http-client"
import type { AuthorizedModelEgressConnectionPool } from "#outer/model-egress/connection-pool"
import { Gateway, type GatewayInstance } from "@outer/gate"
import type { RuntimeSecretStoreService } from "@outer/services/secret-store"
import type { AttemptExecutionPorts } from "#outer/runtime/invocation-execution-ports"
import {
  requiredSchedulerProviderLayer,
  type RuntimeSchedulerProviderBoundaryLayer,
} from "#outer/task/triggers/schedule-provider"
import { type Layer, Schema } from "effect"
import {
  emptyProductDistribution,
  type ProductDistribution,
  productDistributionIdentity,
} from "#outer/distribution/product-distribution"
import { outerAppServices } from "#outer/apps/service"
import { outerDatabase } from "#outer/database/index"
import { outerPluginServices } from "#outer/plugins/module"
import { outerSpaceFolderServices } from "#outer/folders/module"
import type {
  GatewayHostServices,
  GatewayServices,
} from "#outer/gateway/gateway-services"
import { outerRuntimeServices } from "#outer/runtime/service"
import { gatewayModulesInOrder } from "#outer/gateway/service-stack"
import { outerSpaceServices } from "#outer/spaces/service"
import { outerManagedPolicy } from "#outer/managed-policy/machine-policy-module"
import { outerObservability } from "#outer/telemetry/observability"
import { outerTelemetryServices } from "#outer/telemetry/service"
import { outerAuth } from "#outer/users/auth"
import { outerUsersAuthService } from "#outer/users/service"
import { outerWorkspaceServices } from "#outer/workspace/service"
import { outerGatewayHttpService } from "#outer/gateway/http/application"
import { outerServedWebApp } from "#outer/gateway/served-web-app"

const OuterGatewayCompositionOptionsSchema = Schema.Struct({
  databasePath: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  substrateRoot: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
})

type OuterGatewayCompositionOptions = Schema.Schema.Type<
  typeof OuterGatewayCompositionOptionsSchema
>

export type OuterGatewayBoundaries = {
  readonly secretStoreLayer?: Layer.Layer<RuntimeSecretStoreService>
  readonly runtimeSchedulerProviderLayer?: RuntimeSchedulerProviderBoundaryLayer
  readonly attemptExecutionPortsLayer?: Layer.Layer<AttemptExecutionPorts>
  readonly policyHttpClientLayer?: Layer.Layer<PolicyHttpClient>
  readonly modelEgressConnectionPoolLayer?: Layer.Layer<AuthorizedModelEgressConnectionPool>
}

export function outerGateway(
  distribution: ProductDistribution = emptyProductDistribution(),
  rawOptions: OuterGatewayCompositionOptions = {},
  boundaries: OuterGatewayBoundaries = {},
): GatewayInstance {
  const options = Schema.decodeUnknownSync(
    OuterGatewayCompositionOptionsSchema,
  )(rawOptions)
  const database = outerDatabase(
    {
      path: options.databasePath,
      substrateRoot: options.substrateRoot,
    },
    boundaries,
  )

  return Gateway.make({
    identity: productDistributionIdentity(distribution),
    modules: gatewayModulesInOrder<GatewayHostServices, GatewayServices>()([
      outerManagedPolicy(),
      database,
      outerObservability(),
      outerServedWebApp(),
      outerTelemetryServices(),
      outerUsersAuthService(outerAuth()),
      outerGatewayHttpService(),
      outerWorkspaceServices(),
      outerRuntimeServices({
        distribution,
        runtimePackRequirements: distribution.runtimePackRequirements,
        attemptExecutionPortsLayer: boundaries.attemptExecutionPortsLayer,
        modelEgressConnectionPoolLayer:
          boundaries.modelEgressConnectionPoolLayer,
        policyHttpClientLayer: boundaries.policyHttpClientLayer,
        runtimeSchedulerProviderLayer:
          boundaries.runtimeSchedulerProviderLayer ??
          requiredSchedulerProviderLayer,
      }),
      outerSpaceFolderServices(),
      outerSpaceServices(),
      outerPluginServices(),
      outerAppServices(),
    ]),
  })
}
