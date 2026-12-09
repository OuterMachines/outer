import type { RunnerHarnessEgressRoute } from "@outer/invocation-runtime-protocol"
import type { NormalizedModelGraph } from "@outer/services/model-graph"
import { Effect, Option, Schema } from "effect"
import type {
  ChosenProviderConnection,
  ProviderCredentialCatalogApi,
  ProviderCredentialCatalogError,
} from "#outer/credentials/provider-credential-catalog"
import {
  HarnessEgressCredentialMissingError,
  HarnessEgressCredentialUnavailableError,
} from "#outer/model-egress/harness-egress-routes"

const RouteCredentialSchema = Schema.Struct({
  credentialProviderId: Schema.String,
})

export function modelGraphRouteCredentialProviderId(input: {
  readonly graph: NormalizedModelGraph
  readonly route: RunnerHarnessEgressRoute
}): string | undefined {
  const route = input.graph.routes.find(
    (candidate) =>
      candidate.modelRouteRef.accessProviderId ===
        input.route.accessProviderId &&
      candidate.modelRouteRef.routeId === input.route.routeId,
  )
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(RouteCredentialSchema)(route?.metadata),
  )?.credentialProviderId
}

function unavailable(input: {
  readonly processorId: string
  readonly credentialProviderId: string
}) {
  return (cause: ProviderCredentialCatalogError) =>
    cause.reason === "chosen_unavailable"
      ? new HarnessEgressCredentialMissingError({
          code: "harness_egress_credential_missing",
          processorId: input.processorId,
          credentialProviderIds: [input.credentialProviderId],
          chosenLoginRefused: true,
          message: cause.message,
        })
      : new HarnessEgressCredentialUnavailableError({
          code: "harness_egress_credential_unavailable",
          processorId: input.processorId,
          credentialProviderId: input.credentialProviderId,
          message: `The ${input.credentialProviderId} credential for processor ${input.processorId} could not be read: ${cause.message}`,
        })
}

export function launchedModelGraphConnection(input: {
  readonly processorId: string
  readonly credentialProviderId: string
  readonly route: RunnerHarnessEgressRoute
  readonly personId: string
  readonly agentId?: string | undefined
  readonly credentials: ProviderCredentialCatalogApi
}): Effect.Effect<
  Option.Option<ChosenProviderConnection>,
  HarnessEgressCredentialUnavailableError | HarnessEgressCredentialMissingError
> {
  return input.credentials
    .resolve({
      personId: input.personId,
      providerId: input.credentialProviderId,
      processorId: input.processorId,
      agentId: input.agentId,
    })
    .pipe(
      Effect.map((connection) =>
        Option.some<ChosenProviderConnection>({
          providerId: input.credentialProviderId,
          connectionId: connection.connectionId,
          chosenFor: {
            processorId: input.processorId,
            agentId: input.agentId,
          },
        }),
      ),
      Effect.catchIf(
        (error) => error.reason === "unavailable",
        () => Effect.succeed(Option.none<ChosenProviderConnection>()),
      ),
      Effect.mapError(unavailable(input)),
    )
}
