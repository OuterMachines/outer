import { Effect } from "effect"
import {
  EvidenceSearchProviderHost,
  type EvidenceSearchProviderHostApi,
} from "#outer/evidence-search/provider-resolver"
import {
  PluginArtifactHost,
  type PluginArtifactHostApi,
  stablePluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { buildArtifactServiceContext } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"

type ArtifactContextBuilder = (
  input: Parameters<typeof buildArtifactServiceContext>[0],
) => Effect.Effect<
  Effect.Success<ReturnType<typeof buildArtifactServiceContext>>,
  Effect.Error<ReturnType<typeof buildArtifactServiceContext>>
>

type ArtifactContextServices = Effect.Services<
  ReturnType<typeof buildArtifactServiceContext>
>

function makeEvidenceSearchArtifactProviderHost(
  artifactHost: Pick<PluginArtifactHostApi, "callProviderOperation">,
  buildContext: ArtifactContextBuilder,
): EvidenceSearchProviderHostApi {
  return EvidenceSearchProviderHost.of({
    call: (request) =>
      Effect.gen(function* () {
        const context = yield* buildContext({
          source: request.source,
          personId: request.binding.personId,
          spaceId: request.binding.spaceId,
        })
        return yield* artifactHost.callProviderOperation({
          source: request.source,
          scopeKey: stablePluginArtifactScopeKey({
            scope: "space",
            ownerPrincipal: request.binding.ownerPrincipal,
            spaceId: request.binding.spaceId,
          }),
          target: {
            kind: "evidenceSearchProvider",
            providerId: request.providerId,
          },
          operation: request.operation,
          serviceInput: request.serviceInput,
          context: {
            ...context,
            grantRef: `evidence-search:${request.binding.personId}:${request.binding.spaceId}`,
            executionHostControlPlane: true,
          },
        })
      }),
  })
}

export const evidenceSearchArtifactProviderHost = Effect.gen(function* () {
  const artifactHost = yield* PluginArtifactHost
  const contextServices = yield* Effect.context<ArtifactContextServices>()
  return makeEvidenceSearchArtifactProviderHost(artifactHost, (input) =>
    buildArtifactServiceContext(input).pipe(Effect.provide(contextServices)),
  )
})
