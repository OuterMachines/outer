import { PlaceRequirementsSchema } from "@outer/gate/contracts/place-requirements"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { createHash } from "node:crypto"
import type {
  ExecutionConfinementRequirement,
  ExecutionEvidenceCustody,
} from "@outer/gate/contracts/execution-host"
import { PlaceIdSchema } from "@outer/gate/contracts/place"
import { ExecutionSurfacePlacementPolicySchema } from "@outer/gate/contracts/execution-surface-placement"
import { EXECUTION_CONFINEMENT_CLASS_ORDER } from "@outer/gate/contracts/execution-host"
import { Data, Effect, Schema } from "effect"

export const LOCAL_EXECUTION_SURFACE_OFFER_ID_SCHEMA_VERSION =
  "outer.local-execution-surface-offer-id.v1" as const

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))

export const EXECUTION_HOST_POLICY_SCHEMA_VERSION =
  "execution-host-policy.v2" as const
export const EXECUTION_SURFACE_PLACEMENT_POLICY_TEMPLATE_SCHEMA_VERSION =
  "execution-surface-placement-policy-template.v1" as const
export const EXECUTION_SURFACE_OFFER_AUTHORITY_SCHEMA_VERSION =
  "execution-surface-offer-authority.v2" as const

const ExecutionSurfacePlacementPolicyTemplateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    EXECUTION_SURFACE_PLACEMENT_POLICY_TEMPLATE_SCHEMA_VERSION,
  ),
  allowedCostClasses:
    ExecutionSurfacePlacementPolicySchema.fields.allowedCostClasses,
  maximumPriceMicrosPerHour:
    ExecutionSurfacePlacementPolicySchema.fields.maximumPriceMicrosPerHour,
  ranking: ExecutionSurfacePlacementPolicySchema.fields.ranking,
})
const PositiveInteger = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

const ExecutionSurfaceOfferAuthoritySchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    EXECUTION_SURFACE_OFFER_AUTHORITY_SCHEMA_VERSION,
  ),
  authorityId: NonEmptyString,
  revision: PositiveInteger,
  commercialReceipt: Schema.Struct({
    costClass: Schema.Literal("free"),
    currency: Schema.Literal("USD"),
    priceMicrosPerHour: Schema.Literal(0),
    source: Schema.Literal("product_distribution_receipt"),
  }),
  observationSources: Schema.Struct({
    presence: Schema.Literal("gateway_runtime_generation"),
    topology: Schema.Literal("current_receipted_host"),
    assurance: Schema.Literal("strict_place_capability_report"),
    capacity: Schema.Literal("live_platform_and_reservation_observation"),
    durability: Schema.Literal("current_sink_observation"),
  }),
  timing: Schema.Struct({
    observationFreshnessMs: Schema.Literal(5_000),
    offerLifetimeMs: Schema.Literal(30_000),
    maximumAttemptDurationMs: Schema.Literal(3_600_000),
    presenceLeaseMs: Schema.Literal(30_000),
    presenceRenewalIntervalMs: Schema.Literal(10_000),
    clockUncertaintyMs: Schema.Literal(1_000),
  }),
  maximumAttemptBoundary: Schema.Struct({
    kind: Schema.Literal("receipted_continuation_same_task_place"),
    taskOutcome: Schema.Literal("continue_without_failure"),
    seatOutcome: Schema.Literal("retain_without_fence"),
    ownerOutcome: Schema.Literal("continue_without_interruption"),
  }),
  identity: Schema.Struct({
    offerIdNamespace: Schema.Literal(
      LOCAL_EXECUTION_SURFACE_OFFER_ID_SCHEMA_VERSION,
    ),
    initialGeneration: Schema.Literal(1),
    generationStep: Schema.Literal(1),
  }),
  capabilityProjection: Schema.Literal("exact_observed_no_default"),
  withdrawal: Schema.Literal("fence_first_durable"),
  retirement: Schema.Literal("explicit_revision_only"),
})
const ExecutionHostPlaceRulesSchema = Schema.Struct({
  attachable: Schema.optional(Schema.Array(PlaceIdSchema)),
  defaults: Schema.Array(PlaceIdSchema),
})
const ExecutionHostPolicyRulesSchema = Schema.Struct({
  placeRequirements: Schema.optional(PlaceRequirementsSchema),
  places: Schema.optional(ExecutionHostPlaceRulesSchema),
  surfacePlacement: Schema.optional(
    ExecutionSurfacePlacementPolicyTemplateSchema,
  ),
  surfaceOfferAuthority: Schema.optional(ExecutionSurfaceOfferAuthoritySchema),
})
export const ExecutionHostPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_HOST_POLICY_SCHEMA_VERSION),
  policyId: NonEmptyString,
  revision: Schema.Number.check(
    Schema.isFinite(),
    Schema.isInt(),
    Schema.isGreaterThan(0),
  ),
  rules: ExecutionHostPolicyRulesSchema,
  updatedAt: NonEmptyString,
})
export type ExecutionHostPolicy = Schema.Schema.Type<
  typeof ExecutionHostPolicySchema
>

function contentAddress(value: {
  readonly product: ExecutionHostPolicy
  readonly artifact: ExecutionConfinementRequirement | null
}): `sha256:${string}` {
  return `sha256:${createHash("sha256")
    .update(sharedCanonicalJson(value))
    .digest("hex")}`
}

export const UNCONSTRAINED_EXECUTION_REQUIREMENT = {
  minimumClass: "unconfined",
  filesystem: "ambient",
  network: { direct: "ambient", hostCalls: "none" },
  process: "ambient",
  resources: "observed",
  acceptedCustodies: ["validator_constructed"],
} as const satisfies ExecutionConfinementRequirement

export const DEFAULT_EXECUTION_HOST_PRODUCT_POLICY = {
  schemaVersion: EXECUTION_HOST_POLICY_SCHEMA_VERSION,
  policyId: "product:default-execution-host-policy",
  revision: 1,
  rules: {},
  updatedAt: "1970-01-01T00:00:00.000Z",
} as const satisfies ExecutionHostPolicy

export type ExecutionHostPolicySources = {
  readonly product: ExecutionHostPolicy
  readonly artifact?: ExecutionConfinementRequirement
}

export class ExecutionHostPolicyError extends Data.TaggedError(
  "ExecutionHostPolicyError",
)<{
  readonly code: "invalid_policy" | "custody_conflict"
  readonly message: string
}> {}

function strongestClass(
  left: ExecutionConfinementRequirement["minimumClass"],
  right: ExecutionConfinementRequirement["minimumClass"],
) {
  return EXECUTION_CONFINEMENT_CLASS_ORDER[left] >=
    EXECUTION_CONFINEMENT_CLASS_ORDER[right]
    ? left
    : right
}

function strongestProcess(
  left: ExecutionConfinementRequirement["process"],
  right: ExecutionConfinementRequirement["process"],
) {
  const order = {
    ambient: 0,
    profile_enforced: 1,
    namespace_isolated: 2,
    vm_isolated: 3,
  } as const
  return order[left] >= order[right] ? left : right
}

function intersectCustodies(
  left: ReadonlyArray<ExecutionEvidenceCustody>,
  right: ReadonlyArray<ExecutionEvidenceCustody>,
) {
  return left.filter((custody) => right.includes(custody)).sort()
}

export function joinExecutionConfinementRequirements(
  left: ExecutionConfinementRequirement,
  right: ExecutionConfinementRequirement,
): Effect.Effect<ExecutionConfinementRequirement, ExecutionHostPolicyError> {
  const acceptedCustodies = intersectCustodies(
    left.acceptedCustodies,
    right.acceptedCustodies,
  )
  if (acceptedCustodies.length === 0) {
    return Effect.fail(
      new ExecutionHostPolicyError({
        code: "custody_conflict",
        message:
          "Execution-host policy sources have no mutually accepted evidence custody.",
      }),
    )
  }
  return Effect.succeed({
    minimumClass: strongestClass(left.minimumClass, right.minimumClass),
    filesystem:
      left.filesystem === "profile_enforced" ||
      right.filesystem === "profile_enforced"
        ? "profile_enforced"
        : "ambient",
    network: {
      direct:
        left.network.direct === "denied" || right.network.direct === "denied"
          ? "denied"
          : "ambient",
      hostCalls:
        left.network.hostCalls === "brokered" ||
        right.network.hostCalls === "brokered"
          ? "brokered"
          : "none",
    },
    process: strongestProcess(left.process, right.process),
    resources:
      left.resources === "kernel_enforced" ||
      right.resources === "kernel_enforced"
        ? "kernel_enforced"
        : "observed",
    acceptedCustodies,
  })
}

export function executionHostPolicyFingerprint(
  sources: ExecutionHostPolicySources,
) {
  return contentAddress({
    product: sources.product,
    artifact: sources.artifact ?? null,
  })
}
