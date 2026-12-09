import {
  RecoveryGenerationSchema,
  SeatEpochSchema,
} from "@outer/fencing/contracts"
import {
  FleetFactFrontierSchema,
  FleetFactRefSchema,
  FleetFactRecordIdSchema,
  FleetFactScopeSchema,
} from "@outer/gate/contracts/fleet-fact"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { Schema } from "effect"

export const FLEET_SEAT_ENVELOPE_SCHEMA_VERSION =
  "fleet-seat-envelope.v1" as const

export const FLEET_SEAT_LATE_DECISION_SCHEMA_VERSION =
  "fleet-seat-late-decision.v1" as const

const CanonicalId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._:-][a-z0-9]+)*$/u),
  Schema.isMaxLength(256),
)

const Sha256 = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))

const Positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

const NonNegative = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const FleetSeatFamilySchema = Schema.Literals(["folder", "task"])

export const FleetSeatedObjectRefSchema = Schema.Struct({
  family: FleetSeatFamilySchema,
  objectId: FleetFactRecordIdSchema,
  scope: FleetFactScopeSchema,
})

export const FleetSeatRecoveryAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("context_owner"),
  owner: OwnerPrincipalRefSchema,
})

export const FleetSeatLeasePolicySchema = Schema.Struct({
  policyId: CanonicalId,
  revision: Positive,
  policyDigest: Sha256,
  maximumLeaseMs: Positive,
  clockUncertaintyMs: NonNegative,
  safeRecoveryWaitMs: Positive,
  maximumUnattendedRenewalMs: NonNegative,
  everySinkImmediatelyFenceable: Schema.Boolean,
})

export const FleetSeatStatusSchema = Schema.Literals([
  "active",
  "adjudicated",
  "birth",
  "conflicted",
  "draining",
  "expired",
  "handoff_committed",
  "handoff_prepared",
  "parked",
  "recovered",
  "recovery_pending",
])

export const FleetSeatHandoffSchema = Schema.Struct({
  handoffId: CanonicalId,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  nextEpoch: SeatEpochSchema,
  requiredFactFrontier: FleetFactFrontierSchema,
  requiredBlobFrontierDigest: Sha256,
  proposalFact: FleetFactRefSchema,
  expiresAt: SpaceTimestampSchema,
  readinessDigest: Schema.NullOr(Sha256),
  commitFact: Schema.NullOr(FleetFactRefSchema),
})

export const FleetSeatRecoverySchema = Schema.Struct({
  recoveryId: CanonicalId,
  previousRecoveryGeneration: RecoveryGenerationSchema,
  nextRecoveryGeneration: RecoveryGenerationSchema,
  targetComputer: ComputerIdentityRefSchema,
  safeAfter: SpaceTimestampSchema,
  authorityDecisionDigest: Sha256,
  recoveryFact: Schema.NullOr(FleetFactRefSchema),
  ambiguityWindow: Schema.Boolean,
})

export const FleetSeatConflictSchema = Schema.Struct({
  conflictId: CanonicalId,
  leftFact: FleetFactRefSchema,
  rightFact: FleetFactRefSchema,
  externalEffectUncertain: Schema.Boolean,
  recordedAt: SpaceTimestampSchema,
})

export const FleetSeatEnvelopeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_SEAT_ENVELOPE_SCHEMA_VERSION),
  seatId: CanonicalId,
  object: FleetSeatedObjectRefSchema,
  holderComputer: ComputerIdentityRefSchema,
  recoveryGeneration: RecoveryGenerationSchema,
  epoch: SeatEpochSchema,
  leaseId: CanonicalId,
  leaseNotAfter: SpaceTimestampSchema,
  maxRenewableUntil: SpaceTimestampSchema,
  leasePolicy: FleetSeatLeasePolicySchema,
  recoveryAuthority: FleetSeatRecoveryAuthoritySchema,
  recoveryRevision: Positive,
  predecessorFact: FleetFactRefSchema,
  lawFrontier: FleetFactFrontierSchema,
  entitlementFrontier: FleetFactFrontierSchema,
  controlFrontierDigest: Sha256,
  status: FleetSeatStatusSchema,
  parkedFor: Schema.NullOr(ComputerIdentityRefSchema),
  handoff: Schema.NullOr(FleetSeatHandoffSchema),
  recovery: Schema.NullOr(FleetSeatRecoverySchema),
  conflicts: Schema.Array(FleetSeatConflictSchema),
  lastTransitionId: CanonicalId,
  updatedAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((seat) => {
    if (seat.maxRenewableUntil < seat.leaseNotAfter) {
      return "A seat lease cannot outlive its maximum renewable horizon."
    }
    const handoffState =
      seat.status === "handoff_prepared" || seat.status === "handoff_committed"
    if (handoffState !== (seat.handoff !== null)) {
      return "Only handoff states carry a handoff record, and every handoff state requires one."
    }
    if ((seat.status === "parked") !== (seat.parkedFor !== null)) {
      return "Only a parked seat names the computer it is parked for, and every parked seat names one."
    }
    const recoveryState =
      seat.status === "recovery_pending" || seat.status === "recovered"
    if (recoveryState !== (seat.recovery !== null)) {
      return "Only recovery states carry a recovery record, and every recovery state requires one."
    }
    const conflictState =
      seat.status === "conflicted" || seat.status === "adjudicated"
    if (conflictState !== seat.conflicts.length > 0) {
      return "Conflict and adjudication states require conflict evidence; other states forbid it."
    }
    if (
      seat.handoff !== null &&
      seat.handoff.sourceComputer.computerId ===
        seat.handoff.targetComputer.computerId
    ) {
      return "A handoff must bind distinct source and target computers."
    }
    if (
      seat.status === "handoff_prepared" &&
      seat.handoff !== null &&
      (seat.handoff.sourceComputer.computerId !==
        seat.holderComputer.computerId ||
        seat.handoff.nextEpoch !== seat.epoch + 1 ||
        seat.handoff.commitFact !== null)
    ) {
      return "A prepared handoff keeps the source seat authoritative and binds the exact next epoch."
    }
    if (
      seat.status === "handoff_committed" &&
      seat.handoff !== null &&
      (seat.handoff.targetComputer.computerId !==
        seat.holderComputer.computerId ||
        seat.handoff.nextEpoch !== seat.epoch ||
        seat.handoff.readinessDigest === null ||
        seat.handoff.commitFact === null)
    ) {
      return "A committed handoff closes the source epoch and makes only the ready target authoritative."
    }
    return undefined
  }),
)
export type FleetSeatEnvelope = Schema.Schema.Type<
  typeof FleetSeatEnvelopeSchema
>

export const FleetSeatLateDecisionDispositionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_SEAT_LATE_DECISION_SCHEMA_VERSION),
  decisionFact: FleetFactRefSchema,
  disposition: Schema.Literals([
    "domain_conflict",
    "external_effect_uncertain",
    "retained_for_adjudication",
    "stale_seat_decision_rejected",
  ]),
  currentRecoveryGeneration: RecoveryGenerationSchema,
  currentEpoch: SeatEpochSchema,
  externalEffectDigest: Schema.NullOr(Sha256),
  recordedAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((result) =>
    (result.disposition === "external_effect_uncertain") !==
    (result.externalEffectDigest !== null)
      ? "Only an externally uncertain late decision carries an external-effect digest."
      : undefined,
  ),
)
