import {
  type PluginRuntimeProtocolResponse,
  PluginRuntimeProtocolResponseSchema,
} from "@outer/gate/contracts/plugin-runtime-services"
import {
  type EvidenceSearchRankRequest,
  type EvidenceSearchRankResponse,
  EvidenceSearchRankResponseSchema,
} from "@outer/services/evidence-search"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import type { GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { matchingProviderContribution } from "#outer/runtime/services/plugin-runtime/artifact-host"

export type EvidenceSearchSpaceBinding = {
  readonly personId: string
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly spaceId: string
  readonly spaceSlug: string
  readonly selectedProviderId: string | null
  readonly allowedProviderIds: ReadonlyArray<string>
}

type ResolvedEvidenceSearchProvider = {
  readonly providerId: string
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly rank: (
    input: EvidenceSearchRankRequest,
  ) => Effect.Effect<
    EvidenceSearchRankResponse,
    EvidenceSearchProviderCallError
  >
}

type EvidenceSearchProviderResolution =
  | {
      readonly status: "disabled"
      readonly spaceId: string
    }
  | {
      readonly status: "resolved"
      readonly spaceId: string
      readonly provider: ResolvedEvidenceSearchProvider
    }

export class EvidenceSearchProviderUnavailableError extends Data.TaggedError(
  "EvidenceSearchProviderUnavailableError",
)<{
  readonly spaceId: string
  readonly providerId: string
  readonly reason: string
}> {}

export class EvidenceSearchProviderCallError extends Data.TaggedError(
  "EvidenceSearchProviderCallError",
)<{
  readonly providerId: string
  readonly operation: string
  readonly failureKind?: "transport" | "provider" | "response_invalid"
  readonly reason: string
  readonly cause?: unknown
}> {}

type EvidenceSearchProviderResolverApi = {
  readonly resolve: (input: {
    readonly binding: EvidenceSearchSpaceBinding
    readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  }) => Effect.Effect<
    EvidenceSearchProviderResolution,
    EvidenceSearchProviderUnavailableError
  >
}

export class EvidenceSearchProviderResolver extends EffectContext.Service<
  EvidenceSearchProviderResolver,
  EvidenceSearchProviderResolverApi
>()("@outer/distro/EvidenceSearchProviderResolver") {}

type EvidenceSearchProviderInventoryApi = {
  readonly forSpace: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<
    {
      readonly binding: EvidenceSearchSpaceBinding
      readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
    },
    EvidenceSearchProviderUnavailableError
  >
}

/**
 * Product composition supplies the current Space binding and active artifact
 * roster through this narrow generic seam. Core never imports a bundled
 * provider or consults provider-owned storage.
 */
export class EvidenceSearchProviderInventory extends EffectContext.Service<
  EvidenceSearchProviderInventory,
  EvidenceSearchProviderInventoryApi
>()("@outer/distro/EvidenceSearchProviderInventory") {}

export type EvidenceSearchProviderHostApi = {
  readonly call: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly binding: EvidenceSearchSpaceBinding
    readonly providerId: string
    readonly operation: string
    readonly serviceInput: EvidenceSearchRankRequest
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
}

/**
 * The product runtime adapts the active artifact host to this generic call
 * boundary. Keeping host context/materialization outside the resolver prevents
 * core search policy from depending on any provider implementation or legacy
 * provider proxy.
 */
export class EvidenceSearchProviderHost extends EffectContext.Service<
  EvidenceSearchProviderHost,
  EvidenceSearchProviderHostApi
>()("@outer/distro/EvidenceSearchProviderHost") {}

const decodeRank = Schema.decodeUnknownEffect(
  EvidenceSearchRankResponseSchema,
  { onExcessProperty: "error" },
)
const decodeProviderResponseEnvelope = Schema.decodeUnknownEffect(
  PluginRuntimeProtocolResponseSchema,
  { onExcessProperty: "error" },
)

function operationFailure(input: {
  readonly providerId: string
  readonly operation: string
  readonly failureKind: "transport" | "provider" | "response_invalid"
  readonly cause: unknown
}) {
  const detail =
    input.cause instanceof Error && input.cause.message.trim()
      ? `: ${input.cause.message.trim()}`
      : ""
  return new EvidenceSearchProviderCallError({
    providerId: input.providerId,
    operation: input.operation,
    failureKind: input.failureKind,
    reason: `Evidence Search provider ${input.providerId} failed ${input.operation}${detail}.`,
    cause: input.cause,
  })
}

function makeProvider(input: {
  readonly binding: EvidenceSearchSpaceBinding
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly providerId: string
  readonly host: EvidenceSearchProviderHostApi
}): ResolvedEvidenceSearchProvider {
  const call = <A, E>(
    operation: string,
    serviceInput: EvidenceSearchRankRequest,
    decode: (
      value: Extract<
        PluginRuntimeProtocolResponse,
        { readonly ok: true }
      >["result"],
    ) => Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      const response = yield* input.host
        .call({
          source: input.source,
          binding: input.binding,
          providerId: input.providerId,
          operation,
          serviceInput,
        })
        .pipe(
          Effect.mapError((cause) =>
            operationFailure({
              providerId: input.providerId,
              operation,
              failureKind: "transport",
              cause,
            }),
          ),
        )
      const envelope = yield* decodeProviderResponseEnvelope(response).pipe(
        Effect.mapError((cause) =>
          operationFailure({
            providerId: input.providerId,
            operation,
            failureKind: "response_invalid",
            cause,
          }),
        ),
      )
      if (!envelope.ok) {
        const providerCode = envelope.error?.code ?? "provider_error"
        const providerMessage =
          envelope.error?.message ?? "Provider call failed."
        return yield* Effect.fail(
          new EvidenceSearchProviderCallError({
            providerId: input.providerId,
            operation,
            failureKind: "provider",
            reason: `Evidence Search provider ${input.providerId} failed ${operation}: ${providerCode}: ${providerMessage}`,
            cause: new Error(`${providerCode}: ${providerMessage}`),
          }),
        )
      }
      return yield* decode(envelope.result).pipe(
        Effect.mapError((cause) =>
          operationFailure({
            providerId: input.providerId,
            operation,
            failureKind: "response_invalid",
            cause,
          }),
        ),
      )
    })

  return {
    providerId: input.providerId,
    source: input.source,
    rank: (request) => call("rank", request, decodeRank),
  }
}

export const evidenceSearchProviderResolverLayer = Layer.effect(
  EvidenceSearchProviderResolver,
  Effect.gen(function* () {
    const host = yield* EvidenceSearchProviderHost
    return EvidenceSearchProviderResolver.of({
      resolve: (input) =>
        Effect.gen(function* () {
          const providerId = input.binding.selectedProviderId?.trim() ?? ""
          if (!providerId) {
            return {
              status: "disabled" as const,
              spaceId: input.binding.spaceId,
            }
          }
          if (!input.binding.allowedProviderIds.includes(providerId)) {
            return yield* Effect.fail(
              new EvidenceSearchProviderUnavailableError({
                spaceId: input.binding.spaceId,
                providerId,
                reason: `Provider ${providerId} is not allowed by the Space binding.`,
              }),
            )
          }
          const matching = input.sources.filter((source) =>
            matchingProviderContribution(source, {
              kind: "evidenceSearchProvider",
              providerId,
            }),
          )
          if (matching.length !== 1) {
            return yield* Effect.fail(
              new EvidenceSearchProviderUnavailableError({
                spaceId: input.binding.spaceId,
                providerId,
                reason:
                  matching.length === 0
                    ? `Selected provider ${providerId} is unavailable.`
                    : `Selected provider ${providerId} is ambiguous across active artifacts.`,
              }),
            )
          }
          return {
            status: "resolved" as const,
            spaceId: input.binding.spaceId,
            provider: makeProvider({
              binding: input.binding,
              source: matching[0]!,
              providerId,
              host,
            }),
          }
        }),
    })
  }),
)
