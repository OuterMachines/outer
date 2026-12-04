import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import type { PluginModelAccessProviderDefinition } from "@outer/authoring"
import type {
  GatewayRuntimePlan,
  GatewaySpace,
  SpaceModelCatalogResult,
  SpaceProjectionService,
} from "@outer/gate"
import { type Effect, Context as EffectContext, Schema } from "effect"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import type { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import type { SpaceBindingRecord } from "#outer/spaces/repository"
import type { SpaceRulesPin } from "#outer/spaces/space-rules-read"
import { type InternalSpaceModelCatalog } from "#outer/spaces/services/space-projection/contracts"
import type { providerModelMetadata } from "#outer/users/services/provider-model-metadata"
import type { DistributionProcessor } from "#outer/task/invocation/runtime/processor-discovery"
import type { runtimeRoots } from "#outer/task/invocation/runtime/runtime-file-paths"
import type { sandboxHostLayerFromContext } from "#outer/task/invocation/runtime/sandbox-host-layer"

const NonEmptyTrimmedStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const RuntimeContextFingerprintSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)

export const SpaceRuntimeContextRevisionSchema = Schema.Struct({
  fingerprint: RuntimeContextFingerprintSchema,
  spaceProjectionRevision: NonNegativeIntegerSchema,
  accountProjectionRevision: NonNegativeIntegerSchema,
  pluginRuntimeSourceRevision: NonNegativeIntegerSchema,
})

export const SpaceRuntimeContextKeySchema = Schema.Struct({
  personId: NonEmptyTrimmedStringSchema,
  spaceId: NonEmptyTrimmedStringSchema,
  runtimeGraphRevision: SpaceRuntimeContextRevisionSchema,
  rules: Schema.optional(
    Schema.Struct({
      versionId: NonEmptyTrimmedStringSchema,
      mainVersionId: Schema.NullOr(NonEmptyTrimmedStringSchema),
    }),
  ),
  collectiveTask: Schema.optional(
    Schema.Struct({
      taskId: NonEmptyTrimmedStringSchema,
      ownerPrincipal: OwnerPrincipalRefSchema,
      spaceId: NonEmptyTrimmedStringSchema,
      declarationDigest: RuntimeContextFingerprintSchema,
    }),
  ),
})

export const SpaceRuntimeContextDiagnosticsSchema = Schema.Struct({
  createdAtMs: NonNegativeIntegerSchema,
  pluginRuntimeSourceCount: NonNegativeIntegerSchema,
  providerDefinitionCount: NonNegativeIntegerSchema,
  spaceBindingCount: NonNegativeIntegerSchema,
  processorCount: NonNegativeIntegerSchema,
  modelCatalogOptionCount: NonNegativeIntegerSchema,
})

export const SpaceRuntimeContextSnapshotSchema = Schema.Struct({
  key: SpaceRuntimeContextKeySchema,
  diagnostics: SpaceRuntimeContextDiagnosticsSchema,
})

export const SpaceRuntimeContextInvalidationSchema = Schema.Struct({
  personId: Schema.optional(NonEmptyTrimmedStringSchema),
  spaceId: Schema.optional(NonEmptyTrimmedStringSchema),
  source: Schema.optional(NonEmptyTrimmedStringSchema),
  reason: Schema.optional(NonEmptyTrimmedStringSchema),
})

const SpaceRuntimeContextErrorSchema = Schema.Struct({
  reason: Schema.Literals([
    "invalid_key",
    "missing_space",
    "stale_key",
    "context_unavailable",
    "foreign_space",
  ]),
  message: NonEmptyTrimmedStringSchema,
})

export type SpaceRuntimeContextRevision = Schema.Schema.Type<
  typeof SpaceRuntimeContextRevisionSchema
>
export type SpaceRuntimeContextKey = Schema.Schema.Type<
  typeof SpaceRuntimeContextKeySchema
>
export type SpaceRuntimeContextDiagnostics = Schema.Schema.Type<
  typeof SpaceRuntimeContextDiagnosticsSchema
>
export type SpaceRuntimeContextSnapshot = Schema.Schema.Type<
  typeof SpaceRuntimeContextSnapshotSchema
>
export type SpaceRuntimeContextInvalidation = Schema.Schema.Type<
  typeof SpaceRuntimeContextInvalidationSchema
>

export class SpaceRuntimeContextError extends Error {
  readonly reason: Schema.Schema.Type<
    typeof SpaceRuntimeContextErrorSchema
  >["reason"]

  constructor(input: {
    readonly reason: SpaceRuntimeContextError["reason"]
    readonly message: string
    readonly cause?: unknown
  }) {
    super(input.message)
    this.name = "SpaceRuntimeContextError"
    this.reason = input.reason
    if (input.cause !== undefined) {
      this.cause = input.cause
    }
  }
}

export type SpaceRuntimeContext = {
  readonly key: SpaceRuntimeContextKey
  readonly snapshot: SpaceRuntimeContextSnapshot
  readonly plan: GatewayRuntimePlan
  readonly space: GatewaySpace
  readonly providerDefinitions: ReadonlyArray<PluginModelAccessProviderDefinition>
  readonly modelProviderMetadata: ReturnType<typeof providerModelMetadata>
  readonly pluginRuntimeSources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly spaceBindings: ReadonlyArray<SpaceBindingRecord>
  readonly processors: ReadonlyArray<DistributionProcessor>
  readonly modelCatalog: SpaceModelCatalogResult
  readonly internalModelCatalog: InternalSpaceModelCatalog
  readonly sandboxHostLayer: ReturnType<typeof sandboxHostLayerFromContext>
  readonly runtimeRoots: ReturnType<typeof runtimeRoots>
}

export type SpaceRuntimeContextMapPlace =
  | PluginArtifactHost
  | SpaceProjectionService

export type SpaceRuntimeContextRequest = {
  readonly personId: string
  readonly spaceId: string
  readonly collectiveTaskId?: string
  readonly rules?: SpaceRulesPin
}

export type SpaceRuntimeContextMapApi = {
  readonly key: (
    input: SpaceRuntimeContextRequest,
  ) => Effect.Effect<SpaceRuntimeContextKey, SpaceRuntimeContextError>
  readonly get: (
    key: SpaceRuntimeContextKey,
  ) => Effect.Effect<
    SpaceRuntimeContext,
    SpaceRuntimeContextError,
    SpaceRuntimeContextMapPlace
  >
  readonly resolve: (
    input: SpaceRuntimeContextRequest,
  ) => Effect.Effect<
    SpaceRuntimeContext,
    SpaceRuntimeContextError,
    SpaceRuntimeContextMapPlace
  >
  readonly prewarm: (
    input: SpaceRuntimeContextRequest,
  ) => Effect.Effect<
    void,
    SpaceRuntimeContextError,
    SpaceRuntimeContextMapPlace
  >
  readonly invalidate: (
    input: SpaceRuntimeContextInvalidation,
  ) => Effect.Effect<void, SpaceRuntimeContextError>
  readonly clearUser: (
    personId: string,
  ) => Effect.Effect<void, SpaceRuntimeContextError>
}

export type BoundSpaceRuntimeContextMapApi = {
  readonly key: SpaceRuntimeContextMapApi["key"]
  readonly get: (
    key: SpaceRuntimeContextKey,
  ) => Effect.Effect<SpaceRuntimeContext, SpaceRuntimeContextError>
  readonly resolve: (
    input: SpaceRuntimeContextRequest,
  ) => Effect.Effect<SpaceRuntimeContext, SpaceRuntimeContextError>
  readonly prewarm: (
    input: SpaceRuntimeContextRequest,
  ) => Effect.Effect<void, SpaceRuntimeContextError>
  readonly invalidate: SpaceRuntimeContextMapApi["invalidate"]
  readonly clearUser: SpaceRuntimeContextMapApi["clearUser"]
}

export class SpaceRuntimeContextMap extends EffectContext.Service<
  SpaceRuntimeContextMap,
  SpaceRuntimeContextMapApi
>()("@outer/distro/SpaceRuntimeContextMap") {}
