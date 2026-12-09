import {
  GatewayNonEmptyStringSchema,
  GatewayOptionalRecordSchema,
} from "@outer/gate/contracts/common"
import {
  type WorkspaceStrategyRefusal,
  WorkspaceStrategyRefusalSchema,
} from "@outer/gate/contracts/workspace"
import { Data, type Effect, Schema } from "effect"
import * as EffectContext from "effect/Context"

export const WORKSPACE_STRATEGY_PROTOCOL_ID = "outer.workspace" as const
export const WORKSPACE_STRATEGY_PROTOCOL_VERSION = "1.0.0" as const
export const WORKSPACE_STRATEGY_PROTOCOL_RANGE = "^1.0.0" as const
export const WORKSPACE_STRATEGY_PROMOTION_CONFORMANCE_SUITE =
  "outer.workspace-strategy-promotion" as const
export const WORKSPACE_STRATEGY_PROMOTION_CONFORMANCE_VERSION = 1 as const

const WorkspaceStrategyIdentifierSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
)
const WorkspaceStrategyIsoTimestampSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    Number.isNaN(Date.parse(value)) ? "Expected an ISO timestamp." : undefined,
  ),
)
const WorkspaceStrategyPositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const WorkspaceStrategyNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const WorkspaceStrategyIdSchema = WorkspaceStrategyIdentifierSchema
export type WorkspaceStrategyId = Schema.Schema.Type<
  typeof WorkspaceStrategyIdSchema
>

/**
 * The logical view an isolated strategy promises, independent of how a
 * provider materializes it.
 *
 * Every advertised v1 strategy shows the Space primary exactly as it stood at
 * admission. Writes are private staging state until Outer promotes them. A
 * provider may use a clone, branch, snapshot, overlay, remote volume, or
 * another implementation, but it may not change those semantics.
 */
export const WorkspaceStrategySourceViewSchema = Schema.Struct({
  source: Schema.Literal("space_primary"),
  consistency: Schema.Literal("admission_snapshot"),
  writes: Schema.Literal("private_staging"),
  promotion: Schema.Literal("outer_per_file_optimistic"),
})
export type WorkspaceStrategySourceView = Schema.Schema.Type<
  typeof WorkspaceStrategySourceViewSchema
>

/**
 * Hard provider limits. Outer chooses a request within these ceilings; the
 * provider never silently widens them and returns a typed quota failure when
 * the materialization cannot fit.
 */
export const WorkspaceStrategyQuotaSchema = Schema.Struct({
  maxMaterializedBytes: WorkspaceStrategyPositiveIntegerSchema,
  maxFileCount: WorkspaceStrategyPositiveIntegerSchema,
  maxMaterializationsPerSpace: WorkspaceStrategyPositiveIntegerSchema,
})
export type WorkspaceStrategyQuota = Schema.Schema.Type<
  typeof WorkspaceStrategyQuotaSchema
>

/**
 * Provider-owned bytes are reclaimable only after Outer issues an explicit
 * authorization. Settlement, cancellation, expiry, and a user request are
 * lifecycle facts Outer decides; none is permission for a provider to infer.
 */
export const WorkspaceStrategyCleanupPolicySchema = Schema.Struct({
  authorization: Schema.Literal("outer_only"),
  reclaim: Schema.Literal("after_authorization"),
})
export type WorkspaceStrategyCleanupPolicy = Schema.Schema.Type<
  typeof WorkspaceStrategyCleanupPolicySchema
>

export const WorkspaceStrategyConformanceRequirementSchema = Schema.Struct({
  suite: Schema.Literal(WORKSPACE_STRATEGY_PROMOTION_CONFORMANCE_SUITE),
  version: Schema.Literal(WORKSPACE_STRATEGY_PROMOTION_CONFORMANCE_VERSION),
})
export type WorkspaceStrategyConformanceRequirement = Schema.Schema.Type<
  typeof WorkspaceStrategyConformanceRequirementSchema
>

/**
 * Provider-declared strategy semantics. This is a capability description, not
 * an advertisement: Outer must independently bind a passing conformance proof
 * before the strategy can enter negotiation.
 */
export const WorkspaceStrategyDefinitionSchema = Schema.Struct({
  strategyId: WorkspaceStrategyIdSchema,
  displayName: GatewayNonEmptyStringSchema,
  sourceView: WorkspaceStrategySourceViewSchema,
  quota: WorkspaceStrategyQuotaSchema,
  cleanup: WorkspaceStrategyCleanupPolicySchema,
  conformance: WorkspaceStrategyConformanceRequirementSchema,
  metadata: GatewayOptionalRecordSchema,
})
export type WorkspaceStrategyDefinition = Schema.Schema.Type<
  typeof WorkspaceStrategyDefinitionSchema
>

export const WorkspaceStrategyProviderCapabilitiesRequestSchema = Schema.Struct(
  {},
)
export type WorkspaceStrategyProviderCapabilitiesRequest = Schema.Schema.Type<
  typeof WorkspaceStrategyProviderCapabilitiesRequestSchema
>

export const WorkspaceStrategyProviderCapabilitiesSchema = Schema.Struct({
  providerId: WorkspaceStrategyIdentifierSchema,
  strategies: Schema.Array(WorkspaceStrategyDefinitionSchema).check(
    Schema.makeFilter((strategies) =>
      new Set(strategies.map((strategy) => strategy.strategyId)).size ===
      strategies.length
        ? undefined
        : "A provider cannot declare the same workspace strategy twice.",
    ),
  ),
})
export type WorkspaceStrategyProviderCapabilities = Schema.Schema.Type<
  typeof WorkspaceStrategyProviderCapabilitiesSchema
>

/**
 * A host-issued proof that the provider passed both preserved promotion
 * scenarios: disjoint sibling edits both land, while colliding edits wholly
 * refuse and preserve the staged tree.
 */
export const WorkspaceStrategyConformanceProofSchema = Schema.Struct({
  suite: Schema.Literal(WORKSPACE_STRATEGY_PROMOTION_CONFORMANCE_SUITE),
  version: Schema.Literal(WORKSPACE_STRATEGY_PROMOTION_CONFORMANCE_VERSION),
  proofId: WorkspaceStrategyIdentifierSchema,
  passedAt: WorkspaceStrategyIsoTimestampSchema,
})
export type WorkspaceStrategyConformanceProof = Schema.Schema.Type<
  typeof WorkspaceStrategyConformanceProofSchema
>

/**
 * The only values eligible for capability negotiation. A provider definition
 * cannot be passed where an advertisement is required because it lacks Outer's
 * independently issued conformance proof.
 */
export const WorkspaceStrategyAdvertisementSchema = Schema.Struct({
  providerId: WorkspaceStrategyIdentifierSchema,
  strategy: WorkspaceStrategyDefinitionSchema,
  proof: WorkspaceStrategyConformanceProofSchema,
})
export type WorkspaceStrategyAdvertisement = Schema.Schema.Type<
  typeof WorkspaceStrategyAdvertisementSchema
>

export type WorkspaceStrategyNegotiation =
  | {
      readonly kind: "selected"
      readonly advertisement: WorkspaceStrategyAdvertisement
    }
  | {
      readonly kind: "refused"
      readonly refusal: WorkspaceStrategyRefusal
    }

export function negotiateWorkspaceStrategy(input: {
  readonly requested: string
  readonly advertisements: ReadonlyArray<WorkspaceStrategyAdvertisement>
}): WorkspaceStrategyNegotiation {
  const matches = input.advertisements.filter(
    (advertisement) => advertisement.strategy.strategyId === input.requested,
  )
  if (matches.length === 1) {
    const advertisement = matches[0]
    if (!advertisement) {
      return {
        kind: "refused",
        refusal: {
          reason: "strategy_unknown",
          requested: input.requested,
          available: [],
          detail: `"${input.requested}" is not an advertised workspace strategy.`,
        },
      }
    }
    return {
      kind: "selected",
      advertisement,
    }
  }
  const available = [
    ...new Set(
      input.advertisements.map(
        (advertisement) => advertisement.strategy.strategyId,
      ),
    ),
  ].sort()
  return {
    kind: "refused",
    refusal: {
      reason: matches.length === 0 ? "strategy_unknown" : "strategy_ambiguous",
      requested: input.requested,
      available,
      detail:
        matches.length === 0
          ? `"${input.requested}" is not an advertised workspace strategy.`
          : `"${input.requested}" is advertised by more than one workspace-strategy provider.`,
    },
  }
}

export const WorkspaceStrategyMaterializationQuotaSchema = Schema.Struct({
  maxBytes: WorkspaceStrategyPositiveIntegerSchema,
  maxFiles: WorkspaceStrategyPositiveIntegerSchema,
})
export type WorkspaceStrategyMaterializationQuota = Schema.Schema.Type<
  typeof WorkspaceStrategyMaterializationQuotaSchema
>

export const WorkspaceStrategyMaterializeRequestSchema = Schema.Struct({
  operationId: WorkspaceStrategyIdentifierSchema,
  providerId: WorkspaceStrategyIdentifierSchema,
  strategyId: WorkspaceStrategyIdSchema,
  taskId: GatewayNonEmptyStringSchema,
  attemptId: GatewayNonEmptyStringSchema,
  source: Schema.Struct({
    rootGrantId: GatewayNonEmptyStringSchema,
    hostPath: GatewayNonEmptyStringSchema,
  }),
  targetPath: GatewayNonEmptyStringSchema,
  quota: WorkspaceStrategyMaterializationQuotaSchema,
})
export type WorkspaceStrategyMaterializeRequest = Schema.Schema.Type<
  typeof WorkspaceStrategyMaterializeRequestSchema
>

export const WorkspaceStrategyMaterializationUsageSchema = Schema.Struct({
  bytes: WorkspaceStrategyNonNegativeIntegerSchema,
  files: WorkspaceStrategyNonNegativeIntegerSchema,
})
export type WorkspaceStrategyMaterializationUsage = Schema.Schema.Type<
  typeof WorkspaceStrategyMaterializationUsageSchema
>

export const WorkspaceStrategyMaterializeResponseSchema = Schema.Struct({
  operationId: WorkspaceStrategyIdentifierSchema,
  providerId: WorkspaceStrategyIdentifierSchema,
  strategyId: WorkspaceStrategyIdSchema,
  materializationId: WorkspaceStrategyIdentifierSchema,
  hostPath: GatewayNonEmptyStringSchema,
  targetPath: GatewayNonEmptyStringSchema,
  usage: WorkspaceStrategyMaterializationUsageSchema,
  cleanupHandle: GatewayNonEmptyStringSchema,
  materializedAt: WorkspaceStrategyIsoTimestampSchema,
})
export type WorkspaceStrategyMaterializeResponse = Schema.Schema.Type<
  typeof WorkspaceStrategyMaterializeResponseSchema
>

export const WorkspaceStrategyCleanupReasonSchema = Schema.Literals([
  "attempt_settled",
  "attempt_cancelled",
  "retention_expired",
  "user_requested",
])
export type WorkspaceStrategyCleanupReason = Schema.Schema.Type<
  typeof WorkspaceStrategyCleanupReasonSchema
>

export const WorkspaceStrategyCleanupRequestSchema = Schema.Struct({
  operationId: WorkspaceStrategyIdentifierSchema,
  providerId: WorkspaceStrategyIdentifierSchema,
  strategyId: WorkspaceStrategyIdSchema,
  materializationId: WorkspaceStrategyIdentifierSchema,
  cleanupHandle: GatewayNonEmptyStringSchema,
  authorization: Schema.Struct({
    authorizationId: WorkspaceStrategyIdentifierSchema,
    issuer: Schema.Literal("outer"),
    reason: WorkspaceStrategyCleanupReasonSchema,
    authorizedAt: WorkspaceStrategyIsoTimestampSchema,
  }),
})
export type WorkspaceStrategyCleanupRequest = Schema.Schema.Type<
  typeof WorkspaceStrategyCleanupRequestSchema
>

export const WorkspaceStrategyCleanupResponseSchema = Schema.Struct({
  operationId: WorkspaceStrategyIdentifierSchema,
  materializationId: WorkspaceStrategyIdentifierSchema,
  reclaimed: Schema.Boolean,
  reclaimedBytes: WorkspaceStrategyNonNegativeIntegerSchema,
  reclaimedAt: WorkspaceStrategyIsoTimestampSchema,
})
export type WorkspaceStrategyCleanupResponse = Schema.Schema.Type<
  typeof WorkspaceStrategyCleanupResponseSchema
>

export const WorkspaceStrategyProviderErrorCodeSchema = Schema.Literals([
  "invalid_request",
  "strategy_unavailable",
  "quota_exceeded",
  "materialization_failed",
  "cleanup_not_authorized",
  "cleanup_failed",
])
export type WorkspaceStrategyProviderErrorCode = Schema.Schema.Type<
  typeof WorkspaceStrategyProviderErrorCodeSchema
>

export class WorkspaceStrategyProviderError extends Data.TaggedError(
  "WorkspaceStrategyProviderError",
)<{
  readonly code: WorkspaceStrategyProviderErrorCode
  readonly message: string
  readonly cause?: unknown
}> {}

export type RuntimeWorkspaceStrategyProviderServiceApi = {
  readonly capabilities: (
    input: WorkspaceStrategyProviderCapabilitiesRequest,
  ) => Effect.Effect<
    WorkspaceStrategyProviderCapabilities,
    WorkspaceStrategyProviderError
  >
  readonly materialize: (
    input: WorkspaceStrategyMaterializeRequest,
  ) => Effect.Effect<
    WorkspaceStrategyMaterializeResponse,
    WorkspaceStrategyProviderError
  >
  readonly cleanup: (
    input: WorkspaceStrategyCleanupRequest,
  ) => Effect.Effect<
    WorkspaceStrategyCleanupResponse,
    WorkspaceStrategyProviderError
  >
}

export class RuntimeWorkspaceStrategyProviderService extends EffectContext.Service<
  RuntimeWorkspaceStrategyProviderService,
  RuntimeWorkspaceStrategyProviderServiceApi
>()("@outer/services/RuntimeWorkspaceStrategyProviderService") {}

export const decodeWorkspaceStrategyAdvertisement = Schema.decodeUnknownSync(
  WorkspaceStrategyAdvertisementSchema,
)
export const decodeWorkspaceStrategyMaterializeRequest =
  Schema.decodeUnknownSync(WorkspaceStrategyMaterializeRequestSchema)
export const decodeWorkspaceStrategyMaterializeResponse =
  Schema.decodeUnknownSync(WorkspaceStrategyMaterializeResponseSchema)
export const decodeWorkspaceStrategyCleanupRequest = Schema.decodeUnknownSync(
  WorkspaceStrategyCleanupRequestSchema,
)
export const decodeWorkspaceStrategyRefusal = Schema.decodeUnknownSync(
  WorkspaceStrategyRefusalSchema,
)
