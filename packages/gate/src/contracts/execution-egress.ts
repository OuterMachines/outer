import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { ExecutionCredentialSlotIdSchema } from "@outer/gate/contracts/execution-credentials"
import {
  ExecutionCredentialGrantIdSchema,
  ExecutionNetworkPostureSchema,
} from "@outer/gate/contracts/execution-host"
import { AttemptIdSchema } from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"

export const EXECUTION_EGRESS_SCHEMA_VERSION = "execution-egress.v1" as const

const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const TimestampSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const milliseconds = Date.parse(value)
    return Number.isNaN(milliseconds) ||
      new Date(milliseconds).toISOString() !== value
      ? "Expected a canonical UTC ISO timestamp."
      : undefined
  }),
)

export const ExecutionDestinationIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("ExecutionDestinationId"),
)
export const ExecutionDestinationPolicyIdSchema =
  GatewayNonEmptyStringSchema.pipe(Schema.brand("ExecutionDestinationPolicyId"))
export const ExecutionDestinationDecisionIdSchema =
  GatewayNonEmptyStringSchema.pipe(
    Schema.brand("ExecutionDestinationDecisionId"),
  )
export const ExecutionEgressReceiptIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("ExecutionEgressReceiptId"),
)
export const EgressAttemptIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("EgressAttemptId"),
)
export const ExecutionEgressCellIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("ExecutionEgressCellId"),
)
export const ExecutionRedirectHopIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("ExecutionRedirectHopId"),
)
export const ExecutionPreviousRedirectHopIdSchema =
  GatewayNonEmptyStringSchema.pipe(
    Schema.brand("ExecutionPreviousRedirectHopId"),
  )
export const ExecutionInternalDestinationGrantIdSchema =
  GatewayNonEmptyStringSchema.pipe(
    Schema.brand("ExecutionInternalDestinationGrantId"),
  )
export const ExecutionNetworkAddressSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("ExecutionNetworkAddress"),
)

export const SpaceNetworkPostureSchema = ExecutionNetworkPostureSchema
export type SpaceNetworkPosture = Schema.Schema.Type<
  typeof SpaceNetworkPostureSchema
>
export const SPACE_NETWORK_POSTURE_DEFAULT: SpaceNetworkPosture = "open"

export const SpaceNetworkPostureUnavailableSchema = Schema.Struct({
  code: Schema.Literal("network_posture_unavailable"),
  spaceId: GatewayNonEmptyStringSchema,
  posture: SpaceNetworkPostureSchema,
  providerId: GatewayNonEmptyStringSchema,
  profileId: GatewayNonEmptyStringSchema,
})
export type SpaceNetworkPostureUnavailable = Schema.Schema.Type<
  typeof SpaceNetworkPostureUnavailableSchema
>

export const ExecutionDestinationClassSchema = Schema.Literals([
  "public",
  "loopback",
  "link_local",
  "private",
  "carrier_grade_nat",
  "metadata_control_plane",
  "multicast_reserved",
  "invalid_ambiguous",
])
export type ExecutionDestinationClass = Schema.Schema.Type<
  typeof ExecutionDestinationClassSchema
>

export const ExecutionDestinationPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_EGRESS_SCHEMA_VERSION),
  policyId: ExecutionDestinationPolicyIdSchema,
  version: PositiveIntegerSchema,
  publicDestinations: Schema.Literals(["allow", "deny"]),
  allowedSchemes: Schema.Array(
    Schema.Literals(["http", "https", "ws", "wss", "git", "ssh"]),
  ).check(Schema.isMinLength(1)),
  allowedPorts: Schema.Array(
    PositiveIntegerSchema.check(Schema.isLessThanOrEqualTo(65_535)),
  ).check(Schema.isMinLength(1)),
  controlPlaneHostnames: Schema.Array(
    Schema.String.check(Schema.isMinLength(1), Schema.isLowercased()),
  ),
  mixedAddressSets: Schema.Literal("deny"),
  redirectLimit: NonNegativeIntegerSchema.check(Schema.isLessThanOrEqualTo(20)),
})
export type ExecutionDestinationPolicy = Schema.Schema.Type<
  typeof ExecutionDestinationPolicySchema
>

export const ExecutionResolvedAddressSchema = Schema.Struct({
  address: ExecutionNetworkAddressSchema,
  family: Schema.Literals(["ipv4", "ipv6"]),
  destinationClass: ExecutionDestinationClassSchema,
})

export const ExecutionNormalizedDestinationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_EGRESS_SCHEMA_VERSION),
  destinationId: ExecutionDestinationIdSchema,
  scheme: Schema.Literals(["http", "https", "ws", "wss", "git", "ssh"]),
  authority: GatewayNonEmptyStringSchema,
  hostname: Schema.String.check(Schema.isMinLength(1), Schema.isLowercased()),
  port: PositiveIntegerSchema.check(Schema.isLessThanOrEqualTo(65_535)),
  method: Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9-]{0,31}$/u)),
  pathClass: Schema.Literals(["root", "exact", "prefix", "git_upload_pack"]),
  normalizedPath: Schema.String.check(Schema.isPattern(/^\/[^\0?#]*$/u)),
  redirectHopId: ExecutionRedirectHopIdSchema,
  previousRedirectHopId: Schema.NullOr(ExecutionPreviousRedirectHopIdSchema),
  resolvedAddresses: Schema.Array(ExecutionResolvedAddressSchema).check(
    Schema.isMinLength(1),
  ),
})
export type ExecutionNormalizedDestination = Schema.Schema.Type<
  typeof ExecutionNormalizedDestinationSchema
>

export const ExecutionInternalDestinationGrantSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_EGRESS_SCHEMA_VERSION),
  grantId: ExecutionInternalDestinationGrantIdSchema,
  attemptId: AttemptIdSchema,
  cellId: ExecutionEgressCellIdSchema,
  hostname: Schema.String.check(Schema.isMinLength(1), Schema.isLowercased()),
  port: PositiveIntegerSchema.check(Schema.isLessThanOrEqualTo(65_535)),
  scheme: Schema.Literals(["http", "https", "ws", "wss", "git", "ssh"]),
  method: Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9-]{0,31}$/u)),
  normalizedPath: Schema.String.check(Schema.isPattern(/^\/[^\0?#]*$/u)),
  expiresAt: TimestampSchema,
})
export type ExecutionInternalDestinationGrant = Schema.Schema.Type<
  typeof ExecutionInternalDestinationGrantSchema
>

export const ExecutionDestinationPolicyReasonSchema = Schema.Literals([
  "public_destination_allowed",
  "internal_destination_granted",
  "scheme_denied",
  "hostname_denied",
  "address_class_denied",
  "mixed_address_classes",
  "port_denied",
  "method_denied",
  "path_denied",
  "redirect_denied",
  "internal_grant_missing",
  "internal_grant_mismatch",
  "resolution_failed",
  "invalid_destination",
])

export const ExecutionDestinationDecisionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_EGRESS_SCHEMA_VERSION),
  decisionId: ExecutionDestinationDecisionIdSchema,
  egressAttemptId: EgressAttemptIdSchema,
  policyId: ExecutionDestinationPolicyIdSchema,
  policyVersion: PositiveIntegerSchema,
  destination: ExecutionNormalizedDestinationSchema,
  internalDestinationGrantId: Schema.NullOr(
    ExecutionInternalDestinationGrantIdSchema,
  ),
  decision: Schema.Literals(["allow", "deny"]),
  reason: ExecutionDestinationPolicyReasonSchema,
  decidedAt: TimestampSchema,
})
export type ExecutionDestinationDecision = Schema.Schema.Type<
  typeof ExecutionDestinationDecisionSchema
>

export const ExecutionPeerValidationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_EGRESS_SCHEMA_VERSION),
  decisionId: ExecutionDestinationDecisionIdSchema,
  connectedAddress: ExecutionNetworkAddressSchema,
  connectedPeerClass: ExecutionDestinationClassSchema,
  resolvedAddressMatch: Schema.Boolean,
  outcome: Schema.Literals(["accepted", "refused"]),
  reason: Schema.Literals([
    "peer_matches_decision",
    "peer_not_resolved",
    "peer_class_changed",
    "peer_internal_without_grant",
    "connection_not_observed",
  ]),
  validatedAt: TimestampSchema,
})
export type ExecutionPeerValidation = Schema.Schema.Type<
  typeof ExecutionPeerValidationSchema
>

export const ExecutionSemanticEgressReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_EGRESS_SCHEMA_VERSION),
  receiptId: ExecutionEgressReceiptIdSchema,
  egressAttemptId: EgressAttemptIdSchema,
  attemptId: AttemptIdSchema,
  cellId: ExecutionEgressCellIdSchema,
  preconnectDecision: ExecutionDestinationDecisionSchema,
  peerValidation: Schema.NullOr(ExecutionPeerValidationSchema),
  credentialSlotIds: Schema.Array(ExecutionCredentialSlotIdSchema),
  credentialGrantIds: Schema.Array(ExecutionCredentialGrantIdSchema),
  redirectAncestry: Schema.Array(ExecutionRedirectHopIdSchema),
  limits: Schema.Struct({
    requestBytes: PositiveIntegerSchema,
    responseBytes: PositiveIntegerSchema,
    durationMilliseconds: PositiveIntegerSchema,
  }),
  observed: Schema.Struct({
    requestBytes: NonNegativeIntegerSchema,
    responseBytes: NonNegativeIntegerSchema,
    durationMilliseconds: NonNegativeIntegerSchema,
  }),
  enforcement: Schema.Literals(["cooperative", "enforced"]),
  outcome: Schema.Literals([
    "denied_before_connect",
    "peer_refused",
    "completed",
    "transport_failed",
    "limit_exceeded",
    "cancelled",
    "outcome_unknown",
  ]),
  failureClass: Schema.NullOr(
    Schema.Literals([
      "policy_refusal",
      "dns_failure",
      "connection_failure",
      "tls_failure",
      "peer_validation_failure",
      "credential_substitution_failure",
      "protocol_failure",
      "limit_failure",
      "cancelled",
      "unknown",
    ]),
  ),
  startedAt: TimestampSchema,
  completedAt: TimestampSchema,
}).check(
  Schema.makeFilter((receipt) => {
    if (
      receipt.preconnectDecision.egressAttemptId !== receipt.egressAttemptId
    ) {
      return "A semantic egress receipt must bind its preconnect attempt."
    }
    if (
      receipt.peerValidation !== null &&
      receipt.peerValidation.decisionId !==
        receipt.preconnectDecision.decisionId
    ) {
      return "A semantic egress receipt peer validation must bind its preconnect decision."
    }
    if (
      receipt.preconnectDecision.decision === "allow" &&
      receipt.peerValidation === null &&
      !["transport_failed", "cancelled", "outcome_unknown"].includes(
        receipt.outcome,
      )
    ) {
      return "An allowed connected outcome requires peer validation."
    }
    if (
      receipt.preconnectDecision.decision === "deny" &&
      receipt.outcome !== "denied_before_connect"
    ) {
      return "A denied preconnect decision cannot report transport progress."
    }
    if (
      receipt.observed.requestBytes > receipt.limits.requestBytes ||
      receipt.observed.responseBytes > receipt.limits.responseBytes ||
      receipt.observed.durationMilliseconds >
        receipt.limits.durationMilliseconds
    ) {
      return receipt.outcome === "limit_exceeded"
        ? undefined
        : "Observed egress beyond a ceiling must report limit_exceeded."
    }
    return undefined
  }),
)
export type ExecutionSemanticEgressReceipt = Schema.Schema.Type<
  typeof ExecutionSemanticEgressReceiptSchema
>
