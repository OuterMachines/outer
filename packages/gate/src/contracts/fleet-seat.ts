import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import {
  type FleetFactEnvelope,
  type FleetOwnerRef,
  fleetOwnerRefId,
} from "@outer/gate/contracts/fleet-fact"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  RecoveryGenerationSchema,
  SeatEpochSchema,
} from "@outer/fencing/contracts"
import {
  FleetFactFrontierSchema,
  FleetFactRefSchema,
  FleetFactRecordIdSchema,
  FleetFactScopeSchema,
  fleetFactScopesEqual,
} from "@outer/gate/contracts/fleet-fact"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import {
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import {
  FLEET_AUTHORITY_CLOCK_SKEW_MS,
  ContextPublicKeySchema,
  type ContextMemberView,
  type ContextPublicKey,
} from "@outer/gate/contracts/context-identity"
import type { FleetCertifiedComputerAuthorIdentity } from "@outer/gate/contracts/fleet-roster"
import {
  leaseFenceDifference,
  leaseHeldAt,
  leaseTakeoverAt,
  type Lease,
  type LeaseTiming,
} from "@outer/fencing/lease"
import { Result, Schema } from "effect"

export const FLEET_SEAT_ENVELOPE_SCHEMA_VERSION =
  "fleet-seat-envelope.v1" as const
export const FLEET_SEAT_TRANSITION_SCHEMA_VERSION =
  "fleet-seat-transition.v1" as const
export const FLEET_SEAT_LATE_DECISION_SCHEMA_VERSION =
  "fleet-seat-late-decision.v1" as const
export const FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION =
  "fleet-seat-checkpoint.v1" as const
export const FLEET_SEAT_CHECKPOINT_INTERVAL = 64
export const FLEET_SEAT_CHECKPOINT_RETIRED_MAX = 4096

const CanonicalId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._:-][a-z0-9]+)*$/u),
  Schema.isMaxLength(256),
)
const Sha256 = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))
const Positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const NonNegative = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const FleetSeatFamilySchema = Schema.Literals(["folder", "task"])
export type FleetSeatFamily = Schema.Schema.Type<typeof FleetSeatFamilySchema>

export const FleetSeatedObjectRefSchema = Schema.Struct({
  family: FleetSeatFamilySchema,
  objectId: FleetFactRecordIdSchema,
  scope: FleetFactScopeSchema,
})
export type FleetSeatedObjectRef = Schema.Schema.Type<
  typeof FleetSeatedObjectRefSchema
>

export const FleetSeatRecoveryAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("context_owner"),
  owner: OwnerPrincipalRefSchema,
})
export type FleetSeatRecoveryAuthority = Schema.Schema.Type<
  typeof FleetSeatRecoveryAuthoritySchema
>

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
export type FleetSeatLeasePolicy = Schema.Schema.Type<
  typeof FleetSeatLeasePolicySchema
>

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
export type FleetSeatStatus = Schema.Schema.Type<typeof FleetSeatStatusSchema>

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
export type FleetSeatHandoff = Schema.Schema.Type<typeof FleetSeatHandoffSchema>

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
export type FleetSeatRecovery = Schema.Schema.Type<
  typeof FleetSeatRecoverySchema
>

export const FleetSeatConflictSchema = Schema.Struct({
  conflictId: CanonicalId,
  leftFact: FleetFactRefSchema,
  rightFact: FleetFactRefSchema,
  externalEffectUncertain: Schema.Boolean,
  recordedAt: SpaceTimestampSchema,
})
export type FleetSeatConflict = Schema.Schema.Type<
  typeof FleetSeatConflictSchema
>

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

const TransitionCommon = {
  schemaVersion: Schema.Literal(FLEET_SEAT_TRANSITION_SCHEMA_VERSION),
  transitionId: CanonicalId,
  object: FleetSeatedObjectRefSchema,
  expectedRecoveryGeneration: RecoveryGenerationSchema,
  expectedEpoch: SeatEpochSchema,
  occurredAt: SpaceTimestampSchema,
}

export const FleetSeatRemovedComputerSchema = Schema.Struct({
  computer: ComputerIdentityRefSchema,
})
export type FleetSeatRemovedComputer = Schema.Schema.Type<
  typeof FleetSeatRemovedComputerSchema
>

export function fleetSeatComputerRemoved(
  members: ContextMemberView,
  computerId: string,
  at: string,
): boolean {
  const standings = members.standings.filter(
    (standing) =>
      standing.member.kind === "computer" &&
      standing.member.computerId === computerId,
  )
  return (
    standings.some(
      (standing) => standing.until !== null && standing.until <= at,
    ) &&
    !standings.some(
      (standing) =>
        standing.since <= at &&
        (standing.until === null || at < standing.until),
    )
  )
}

const RecoveryTransitionCommon = {
  authority: FleetSeatRecoveryAuthoritySchema,
  expectedRecoveryRevision: Positive,
  expectedSeatTransitionId: CanonicalId,
  lawFrontierDigest: Sha256,
  entitlementFrontierDigest: Sha256,
  controlFrontierDigest: Sha256,
}

export const FleetSeatTransitionSchema = Schema.Union([
  Schema.Struct({ ...TransitionCommon, kind: Schema.Literal("activate") }),
  Schema.Struct({ ...TransitionCommon, kind: Schema.Literal("begin_drain") }),
  Schema.Struct({
    ...TransitionCommon,
    kind: Schema.Literal("park"),
    parkingId: CanonicalId,
    successor: ComputerIdentityRefSchema,
    requestedSeatFact: FleetFactRefSchema,
    expectedSeatTransitionId: CanonicalId,
    nextEpoch: SeatEpochSchema,
    requiredFactFrontier: FleetFactFrontierSchema,
  }),
  Schema.Struct({
    ...TransitionCommon,
    kind: Schema.Literal("renew"),
    nextLeaseId: CanonicalId,
    nextLeaseNotAfter: SpaceTimestampSchema,
  }),
  Schema.Struct({
    ...TransitionCommon,
    kind: Schema.Literal("resume"),
    expectedSeatTransitionId: CanonicalId,
    nextLeaseId: CanonicalId,
    nextLeaseNotAfter: SpaceTimestampSchema,
  }),
  Schema.Struct({
    ...TransitionCommon,
    kind: Schema.Literal("prepare_handoff"),
    handoffId: CanonicalId,
    targetComputer: ComputerIdentityRefSchema,
    nextEpoch: SeatEpochSchema,
    requiredFactFrontier: FleetFactFrontierSchema,
    requiredBlobFrontierDigest: Sha256,
    proposalFact: FleetFactRefSchema,
    expiresAt: SpaceTimestampSchema,
  }),
  Schema.Struct({
    ...TransitionCommon,
    kind: Schema.Literal("record_handoff_readiness"),
    handoffId: CanonicalId,
    targetComputer: ComputerIdentityRefSchema,
    readinessDigest: Sha256,
  }),
  Schema.Struct({
    ...TransitionCommon,
    kind: Schema.Literal("commit_handoff"),
    handoffId: CanonicalId,
    commitFact: FleetFactRefSchema,
    targetLeaseId: CanonicalId,
    targetLeaseNotAfter: SpaceTimestampSchema,
    targetMaxRenewableUntil: SpaceTimestampSchema,
  }),
  Schema.Struct({ ...TransitionCommon, kind: Schema.Literal("expire") }),
  Schema.Struct({
    ...TransitionCommon,
    ...RecoveryTransitionCommon,
    kind: Schema.Literal("begin_recovery"),
    recoveryId: CanonicalId,
    targetComputer: ComputerIdentityRefSchema,
    nextRecoveryGeneration: RecoveryGenerationSchema,
    safeAfter: SpaceTimestampSchema,
    authorityDecisionDigest: Sha256,
    authority: FleetSeatRecoveryAuthoritySchema,
    forcedBeforeFenceHorizon: Schema.Boolean,
    successorRemoved: Schema.optionalKey(FleetSeatRemovedComputerSchema),
    holderRemoved: Schema.optionalKey(FleetSeatRemovedComputerSchema),
  }),
  Schema.Struct({
    ...TransitionCommon,
    ...RecoveryTransitionCommon,
    kind: Schema.Literal("commit_recovery"),
    nextRecoveryRevision: Positive,
    recoveryId: CanonicalId,
    recoveryFact: FleetFactRefSchema,
    targetLeaseId: CanonicalId,
    targetLeaseNotAfter: SpaceTimestampSchema,
    targetMaxRenewableUntil: SpaceTimestampSchema,
  }),
  Schema.Struct({
    ...TransitionCommon,
    kind: Schema.Literal("record_conflict"),
    conflict: FleetSeatConflictSchema,
  }),
  Schema.Struct({
    ...TransitionCommon,
    ...RecoveryTransitionCommon,
    kind: Schema.Literal("roll_over"),
    nextRecoveryRevision: Positive,
    targetLeaseId: CanonicalId,
    targetLeaseNotAfter: SpaceTimestampSchema,
    targetMaxRenewableUntil: SpaceTimestampSchema,
  }),
  Schema.Struct({
    ...TransitionCommon,
    ...RecoveryTransitionCommon,
    kind: Schema.Literal("adjudicate"),
    nextRecoveryRevision: Positive,
    authority: FleetSeatRecoveryAuthoritySchema,
    nextRecoveryGeneration: RecoveryGenerationSchema,
    targetComputer: ComputerIdentityRefSchema,
    adjudicationFact: FleetFactRefSchema,
    targetLeaseId: CanonicalId,
    targetLeaseNotAfter: SpaceTimestampSchema,
    targetMaxRenewableUntil: SpaceTimestampSchema,
  }),
])
export type FleetSeatTransition = Schema.Schema.Type<
  typeof FleetSeatTransitionSchema
>

export const FleetSeatCheckpointFenceSchema = Schema.Struct({
  recoveryGeneration: RecoveryGenerationSchema,
  epoch: SeatEpochSchema,
  cites: Schema.Array(Sha256).check(
    Schema.isMaxLength(FLEET_SEAT_CHECKPOINT_RETIRED_MAX),
  ),
})
export type FleetSeatCheckpointFence = Schema.Schema.Type<
  typeof FleetSeatCheckpointFenceSchema
>

export const FleetSeatCheckpointSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION),
  checkpointId: CanonicalId,
  object: FleetSeatedObjectRefSchema,
  sequence: Positive,
  previousCheckpoint: Schema.NullOr(FleetFactRefSchema),
  birth: FleetFactRefSchema,
  through: FleetFactRefSchema,
  seat: FleetSeatEnvelopeSchema,
  fence: Schema.NullOr(FleetSeatCheckpointFenceSchema),
  retired: Schema.Array(Sha256).check(
    Schema.isMaxLength(FLEET_SEAT_CHECKPOINT_RETIRED_MAX),
  ),
  issuedAt: SpaceTimestampSchema,
})
export type FleetSeatCheckpoint = Schema.Schema.Type<
  typeof FleetSeatCheckpointSchema
>

export type FleetSeatRecoveryTransition = Extract<
  FleetSeatTransition,
  {
    readonly kind:
      | "adjudicate"
      | "begin_recovery"
      | "commit_recovery"
      | "roll_over"
  }
>

export function fleetSeatActedOnBy(seat: FleetSeatEnvelope) {
  return seat.status === "parked" && seat.parkedFor !== null
    ? seat.parkedFor.computerId
    : seat.holderComputer.computerId
}

export function isFleetSeatRecoveryTransition(
  transition: FleetSeatTransition,
): transition is FleetSeatRecoveryTransition {
  return (
    transition.kind === "begin_recovery" ||
    transition.kind === "commit_recovery" ||
    transition.kind === "adjudicate" ||
    transition.kind === "roll_over"
  )
}

export const FleetSeatTransitionRefusalCodeSchema = Schema.Literals([
  "authority_mismatch",
  "recovery_revision_mismatch",
  "clock_invalid",
  "conflict_requires_adjudication",
  "handoff_expired",
  "handoff_mismatch",
  "lease_expired",
  "lease_horizon_exceeded",
  "object_mismatch",
  "presence_is_not_recovery",
  "readiness_missing",
  "recovery_generation_mismatch",
  "recovery_not_safe",
  "seat_not_active",
  "stale_epoch",
  "transition_not_allowed",
])
export type FleetSeatTransitionRefusalCode = Schema.Schema.Type<
  typeof FleetSeatTransitionRefusalCodeSchema
>

export type FleetSeatTransitionResult =
  | { readonly status: "applied"; readonly seat: FleetSeatEnvelope }
  | {
      readonly status: "refused"
      readonly code: FleetSeatTransitionRefusalCode
      readonly seat: FleetSeatEnvelope
    }

function sameObject(
  left: FleetSeatedObjectRef,
  right: FleetSeatedObjectRef,
): boolean {
  return sharedCanonicalJson(left) === sharedCanonicalJson(right)
}

function sameAuthority(
  left: FleetSeatRecoveryAuthority,
  right: FleetSeatRecoveryAuthority,
): boolean {
  return sharedCanonicalJson(left) === sharedCanonicalJson(right)
}

function recoveryAuthorityApplies(
  seat: FleetSeatEnvelope,
  transition: FleetSeatRecoveryTransition,
): boolean {
  return sameAuthority(seat.recoveryAuthority, transition.authority)
}

function refuse(
  seat: FleetSeatEnvelope,
  code: FleetSeatTransitionRefusalCode,
): FleetSeatTransitionResult {
  return { status: "refused", code, seat }
}

function decodeApplied(value: GatewayUnknownValue): FleetSeatTransitionResult {
  return {
    status: "applied",
    seat: Schema.decodeUnknownSync(FleetSeatEnvelopeSchema)(value),
  }
}

function baseUpdate(seat: FleetSeatEnvelope, transition: FleetSeatTransition) {
  return {
    ...seat,
    lastTransitionId: transition.transitionId,
    updatedAt: transition.occurredAt,
  }
}

export function fleetSeatLease(seat: FleetSeatEnvelope): Lease {
  return {
    holder: seat.holderComputer.computerId,
    fence: { generation: seat.recoveryGeneration, epoch: seat.epoch },
    expiresAt: seat.leaseNotAfter,
  }
}

export function fleetSeatLeaseTiming(
  policy: FleetSeatLeasePolicy,
  renewWithinMs: number,
): LeaseTiming {
  return {
    termMs: policy.maximumLeaseMs,
    renewWithinMs,
    clockAllowanceMs: policy.clockUncertaintyMs,
  }
}

export function fleetSeatTakeoverAt(seat: FleetSeatEnvelope): string {
  return new Date(
    leaseTakeoverAt(fleetSeatLease(seat), {
      clockAllowanceMs: seat.leasePolicy.clockUncertaintyMs,
    }),
  ).toISOString()
}

const FORK_UNSETTLED_BY_RECOVERY: ReadonlyArray<FleetSeatTransition["kind"]> = [
  "commit_recovery",
  "adjudicate",
  "record_conflict",
]

type FleetSeatForkCandidate = {
  readonly fact: { readonly factId: string }
  readonly transition: FleetSeatTransition
}

export type FleetSeatForkContext = {
  readonly seen: (factId: string) => number
  readonly pairingOrder: ReadonlyArray<string>
  readonly parksAfter: (factId: string) => ReadonlyArray<FleetSeatTransition>
}

const UNINFORMED_FORK: FleetSeatForkContext = {
  seen: () => 0,
  pairingOrder: [],
  parksAfter: () => [],
}

function handsOverToAnother(
  seat: FleetSeatEnvelope,
  candidate: FleetSeatForkCandidate,
  context: FleetSeatForkContext,
) {
  if (candidate.transition.kind !== "begin_drain") return false
  const drained = applyFleetSeatTransition(seat, candidate.transition)
  if (drained.status !== "applied") return false
  return context
    .parksAfter(candidate.fact.factId)
    .some(
      (park) =>
        park.kind === "park" &&
        park.successor.computerId !== seat.holderComputer.computerId &&
        applyFleetSeatTransition(drained.seat, park).status === "applied",
    )
}

function claimingComputer(transition: FleetSeatTransition) {
  return transition.kind === "begin_recovery"
    ? transition.targetComputer.computerId
    : ""
}

function pairingRank(pairingOrder: ReadonlyArray<string>, computerId: string) {
  const rank = pairingOrder.indexOf(computerId)
  return rank === -1 ? pairingOrder.length : rank
}

function firstOfConcurrentClaims<C extends FleetSeatForkCandidate>(
  seat: FleetSeatEnvelope,
  claims: ReadonlyArray<C>,
  context: FleetSeatForkContext,
): C | undefined {
  const seen = new Map(
    claims.map((claim) => [claim.fact.factId, context.seen(claim.fact.factId)]),
  )
  const most = Math.max(...seen.values())
  const informed = claims.filter(
    (claim) => seen.get(claim.fact.factId) === most,
  )
  const earliest = Math.min(
    ...informed.map((claim) => Date.parse(claim.transition.occurredAt)),
  )
  const pairedEarlier = (left: C, right: C) => {
    const byPairing =
      pairingRank(context.pairingOrder, claimingComputer(left.transition)) -
      pairingRank(context.pairingOrder, claimingComputer(right.transition))
    return byPairing === 0
      ? left.fact.factId < right.fact.factId
      : byPairing < 0
  }
  return informed
    .filter(
      (claim) =>
        Date.parse(claim.transition.occurredAt) <=
        earliest + seat.leasePolicy.clockUncertaintyMs,
    )
    .reduce<C | undefined>(
      (best, claim) =>
        best === undefined || pairedEarlier(claim, best) ? claim : best,
      undefined,
    )
}

export function fleetSeatForkWinner<C extends FleetSeatForkCandidate>(
  seat: FleetSeatEnvelope,
  candidates: ReadonlyArray<C>,
  context: FleetSeatForkContext = UNINFORMED_FORK,
): C | undefined {
  if (
    candidates.some((candidate) =>
      FORK_UNSETTLED_BY_RECOVERY.includes(candidate.transition.kind),
    )
  )
    return undefined
  const planned = candidates
    .filter((candidate) => handsOverToAnother(seat, candidate, context))
    .reduce<C | undefined>(
      (first, candidate) =>
        first === undefined || candidate.fact.factId < first.fact.factId
          ? candidate
          : first,
      undefined,
    )
  if (planned !== undefined) return planned
  const recoveries = candidates.filter(
    (candidate) => candidate.transition.kind === "begin_recovery",
  )
  const valid = recoveries.filter(
    (candidate) =>
      applyFleetSeatTransition(seat, candidate.transition).status === "applied",
  )
  if (recoveries.length === 1) return valid[0]
  return valid.length === 0
    ? undefined
    : firstOfConcurrentClaims(seat, valid, context)
}

type FleetSeatWalkTransition = {
  readonly fact: FleetFactEnvelope
  readonly transition: FleetSeatTransition
}

export type FleetSeatWalkCheckpoint = {
  readonly fact: FleetFactEnvelope
  readonly checkpoint: FleetSeatCheckpoint
}

export type FleetSeatWalkStart = {
  readonly factId: string
  readonly seat: FleetSeatEnvelope
}

export type FleetSeatWalk = {
  readonly superseded: ReadonlySet<string>
  readonly applied: ReadonlySet<string>
  readonly present: ReadonlySet<string>
  readonly waiting: ReadonlyArray<FleetSeatWalkTransition>
  readonly current: string
  readonly seat: FleetSeatEnvelope
  readonly parents: ReadonlyMap<string, ReadonlyArray<string>>
  readonly pairingOrder: ReadonlyArray<string>
  readonly start: FleetSeatWalkStart
  readonly checkpoints: ReadonlyArray<FleetSeatWalkCheckpoint>
  readonly checkpoint: FleetSeatWalkCheckpoint | null
  readonly sinceCheckpoint: number
}

function seatTransitionsOf(objectFacts: ReadonlyArray<FleetFactEnvelope>) {
  return objectFacts.flatMap((fact) => {
    const payload = fact.payload.payload
    const transition =
      fact.payload.recordSchemaVersion ===
        FLEET_SEAT_TRANSITION_SCHEMA_VERSION && payload.kind === "inline"
        ? Schema.decodeUnknownOption(FleetSeatTransitionSchema)(payload.value)
        : undefined
    return transition === undefined || transition._tag === "None"
      ? []
      : [{ fact, transition: transition.value }]
  })
}

export function fleetSeatCheckpointOf(
  fact: FleetFactEnvelope,
): FleetSeatCheckpoint | undefined {
  const payload = fact.payload.payload
  if (
    fact.payload.recordSchemaVersion !== FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION ||
    payload.kind !== "inline"
  )
    return undefined
  const decoded = Schema.decodeUnknownOption(FleetSeatCheckpointSchema)(
    payload.value,
  )
  if (decoded._tag === "None") return undefined
  const checkpoint = decoded.value
  const author = fact.payload.author
  return author.computer.computerId ===
    checkpoint.seat.holderComputer.computerId &&
    ownerPrincipalRefsEqual(
      author.owner,
      checkpoint.seat.recoveryAuthority.owner,
    ) &&
    fact.payload.recordRef === checkpoint.object.objectId &&
    sameObject(checkpoint.object, checkpoint.seat.object)
    ? checkpoint
    : undefined
}

export function fleetSeatCheckpointsOf(
  objectFacts: ReadonlyArray<FleetFactEnvelope>,
): ReadonlyArray<FleetSeatWalkCheckpoint> {
  return objectFacts.flatMap((fact) => {
    const checkpoint = fleetSeatCheckpointOf(fact)
    return checkpoint === undefined ? [] : [{ fact, checkpoint }]
  })
}

export function fleetSeatNewestCheckpoint(
  checkpoints: ReadonlyArray<FleetSeatWalkCheckpoint>,
): FleetSeatWalkCheckpoint | undefined {
  return checkpoints.reduce<FleetSeatWalkCheckpoint | undefined>(
    (newest, candidate) =>
      newest === undefined ||
      candidate.checkpoint.sequence > newest.checkpoint.sequence ||
      (candidate.checkpoint.sequence === newest.checkpoint.sequence &&
        candidate.fact.factId < newest.fact.factId)
        ? candidate
        : newest,
    undefined,
  )
}

export function fleetSeatCheckpointStart(
  objectFacts: ReadonlyArray<FleetFactEnvelope>,
): FleetSeatWalkCheckpoint | undefined {
  const checkpoints = fleetSeatCheckpointsOf(objectFacts)
  const newest = fleetSeatNewestCheckpoint(checkpoints)
  const previous = newest?.checkpoint.previousCheckpoint ?? null
  if (newest === undefined || previous === null) return undefined
  return (
    checkpoints.find(({ fact }) => fact.factId === previous.factId) ?? newest
  )
}

export function fleetSeatChainFrom(
  objectFacts: ReadonlyArray<FleetFactEnvelope>,
  birthId: string,
): {
  readonly start: FleetSeatWalkCheckpoint
  readonly built: ReadonlySet<string>
} | null {
  const start = fleetSeatCheckpointStart(objectFacts)
  if (start === undefined || start.checkpoint.birth.factId !== birthId)
    return null
  return {
    start,
    built: fleetSeatBuiltOn(objectFacts, new Set([start.fact.factId])),
  }
}

function seatWalkNeeds(fact: FleetFactEnvelope) {
  return new Set([
    ...fact.payload.causalParents.map(({ factId }) => factId),
    ...(fact.payload.stream.previousFact === null
      ? []
      : [fact.payload.stream.previousFact.factId]),
  ])
}

function seenBefore(parents: ReadonlyMap<string, ReadonlyArray<string>>) {
  return (factId: string) => {
    const visited = new Set<string>()
    const pending = [...(parents.get(factId) ?? [])]
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (visited.has(next) || !parents.has(next)) continue
      visited.add(next)
      pending.push(...(parents.get(next) ?? []))
    }
    return visited.size
  }
}

function seatWalkParents(objectFacts: ReadonlyArray<FleetFactEnvelope>) {
  return objectFacts.map(
    (fact) => [fact.factId, [...seatWalkNeeds(fact)]] as const,
  )
}

function walkSeatTransitions(input: {
  readonly superseded: Set<string>
  readonly applied: Set<string>
  readonly present: ReadonlySet<string>
  readonly transitions: ReadonlyArray<FleetSeatWalkTransition>
  readonly checkpoints: ReadonlyArray<FleetSeatWalkCheckpoint>
  readonly current: string
  readonly seat: FleetSeatEnvelope
  readonly parents: ReadonlyMap<string, ReadonlyArray<string>>
  readonly pairingOrder: ReadonlyArray<string>
  readonly start: FleetSeatWalkStart
  readonly checkpoint: FleetSeatWalkCheckpoint | null
  readonly sinceCheckpoint: number
}): FleetSeatWalk {
  const { superseded, applied, present, transitions, parents, pairingOrder } =
    input
  const fork: FleetSeatForkContext = {
    seen: seenBefore(parents),
    pairingOrder,
    parksAfter: (factId) =>
      transitions.flatMap(({ fact, transition }) =>
        transition.kind === "park" && seatWalkNeeds(fact).has(factId)
          ? [transition]
          : [],
      ),
  }
  const buildsOnlyOnSuperseded = (fact: FleetFactEnvelope) => {
    const held = [...seatWalkNeeds(fact)].filter((factId) =>
      present.has(factId),
    )
    return held.length > 0 && held.every((factId) => superseded.has(factId))
  }
  const supersede = (factId: string) => {
    superseded.add(factId)
    for (const { fact } of transitions)
      if (
        !superseded.has(fact.factId) &&
        ((fact.payload.stream.previousFact?.factId === factId &&
          fact.payload.causalParents.some(
            (parent) => parent.factId === factId,
          )) ||
          (!applied.has(fact.factId) &&
            seatWalkNeeds(fact).has(factId) &&
            buildsOnlyOnSuperseded(fact)))
      )
        supersede(fact.factId)
  }
  let seat = input.seat
  let current = input.current
  let checkpoint = input.checkpoint
  let sinceCheckpoint = input.sinceCheckpoint
  const walked = (): FleetSeatWalk => ({
    superseded,
    applied,
    present,
    waiting: transitions.filter(
      ({ fact }) => !applied.has(fact.factId) && !superseded.has(fact.factId),
    ),
    current,
    seat,
    parents,
    pairingOrder,
    start: input.start,
    checkpoints: input.checkpoints.filter(
      ({ fact }) => !applied.has(fact.factId) && !superseded.has(fact.factId),
    ),
    checkpoint,
    sinceCheckpoint,
  })
  for (const { fact } of transitions)
    if (superseded.has(fact.payload.stream.previousFact?.factId ?? ""))
      supersede(fact.payload.stream.previousFact?.factId ?? "")
  for (const { fact } of transitions)
    if (
      !superseded.has(fact.factId) &&
      !applied.has(fact.factId) &&
      buildsOnlyOnSuperseded(fact)
    )
      supersede(fact.factId)
  const ready = (fact: FleetFactEnvelope) => {
    const required = seatWalkNeeds(fact)
    return (
      !applied.has(fact.factId) &&
      !superseded.has(fact.factId) &&
      required.has(current) &&
      [...required].every(
        (factId) =>
          !present.has(factId) || applied.has(factId) || superseded.has(factId),
      )
    )
  }
  for (;;) {
    const candidates = transitions.filter(({ fact }) => ready(fact))
    const sealing = input.checkpoints.filter(
      (candidate) =>
        ready(candidate.fact) &&
        candidate.checkpoint.through.factId === current &&
        canonicalJson(candidate.checkpoint.seat) === canonicalJson(seat),
    )
    const seal = sealing.reduce<FleetSeatWalkCheckpoint | undefined>(
      (first, candidate) =>
        first === undefined || candidate.fact.factId < first.fact.factId
          ? candidate
          : first,
      undefined,
    )
    if (candidates.length > 0)
      for (const candidate of sealing) superseded.add(candidate.fact.factId)
    else if (seal !== undefined) {
      for (const candidate of sealing)
        if (candidate !== seal) superseded.add(candidate.fact.factId)
      applied.add(seal.fact.factId)
      current = seal.fact.factId
      checkpoint = seal
      sinceCheckpoint = 0
      continue
    }
    const next =
      candidates.length === 1
        ? candidates[0]
        : fleetSeatForkWinner(seat, candidates, fork)
    if (next === undefined) return walked()
    for (const candidate of candidates)
      if (candidate !== next) supersede(candidate.fact.factId)
    const result = applyFleetSeatTransition(seat, next.transition)
    if (result.status === "refused") return walked()
    seat = result.seat
    applied.add(next.fact.factId)
    current = next.fact.factId
    sinceCheckpoint += 1
  }
}

export function fleetSeatBirths(objectFacts: ReadonlyArray<FleetFactEnvelope>) {
  return objectFacts.filter(
    (fact) =>
      fact.payload.recordSchemaVersion === FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  )
}

export function fleetSeatBuiltOn(
  objectFacts: ReadonlyArray<FleetFactEnvelope>,
  from: ReadonlySet<string>,
): ReadonlySet<string> {
  const built = new Set(from)
  for (let grew = true; grew; ) {
    grew = false
    for (const fact of objectFacts)
      if (
        !built.has(fact.factId) &&
        [...seatWalkNeeds(fact)].some((factId) => built.has(factId))
      ) {
        built.add(fact.factId)
        grew = true
      }
  }
  return built
}

export function fleetSeatWalk(
  objectFacts: ReadonlyArray<FleetFactEnvelope>,
  pairingOrder: ReadonlyArray<string> = [],
  standingBirth?: string,
): FleetSeatWalk | null {
  const allBirths = fleetSeatBirths(objectFacts)
  const setAside =
    standingBirth === undefined ||
    allBirths.length < 2 ||
    !allBirths.some((fact) => fact.factId === standingBirth)
      ? new Set<string>()
      : fleetSeatBuiltOn(
          objectFacts,
          new Set(
            allBirths.flatMap((fact) =>
              fact.factId === standingBirth ? [] : [fact.factId],
            ),
          ),
        )
  const births = allBirths.filter((fact) => !setAside.has(fact.factId))
  const birth = births[0]
  const born =
    births.length === 1 && birth?.payload.payload.kind === "inline"
      ? Schema.decodeUnknownOption(FleetSeatEnvelopeSchema)(
          birth.payload.payload.value,
        )
      : undefined
  if (birth === undefined || born === undefined || born._tag === "None")
    return null
  const kept = objectFacts.filter((fact) => !setAside.has(fact.factId))
  const chain = fleetSeatChainFrom(kept, birth.factId)
  const scoped =
    chain === null ? kept : kept.filter((fact) => chain.built.has(fact.factId))
  const start =
    chain === null
      ? { factId: birth.factId, seat: born.value }
      : { factId: chain.start.fact.factId, seat: chain.start.checkpoint.seat }
  const rest = scoped.filter((fact) => fact.factId !== start.factId)
  return walkSeatTransitions({
    superseded: new Set(setAside),
    applied: new Set([start.factId]),
    present: new Set(
      (chain === null ? objectFacts : scoped).map((fact) => fact.factId),
    ),
    transitions: seatTransitionsOf(rest),
    checkpoints: fleetSeatCheckpointsOf(rest),
    current: start.factId,
    seat: start.seat,
    parents: new Map(seatWalkParents(chain === null ? objectFacts : scoped)),
    pairingOrder,
    start,
    checkpoint: chain?.start ?? null,
    sinceCheckpoint: 0,
  })
}

export type FleetSeatCheckpointPlan = Pick<
  FleetSeatCheckpoint,
  "object" | "sequence" | "previousCheckpoint" | "birth" | "seat" | "fence"
> & { readonly through: string }

function factRefOf(factId: string) {
  return { factId, payloadDigest: factId }
}

export function fleetSeatCheckpointDue(
  walk: FleetSeatWalk,
  objectFacts: ReadonlyArray<FleetFactEnvelope>,
): FleetSeatCheckpointPlan | undefined {
  if (
    walk.waiting.length > 0 ||
    walk.checkpoints.length > 0 ||
    walk.sinceCheckpoint < FLEET_SEAT_CHECKPOINT_INTERVAL ||
    walk.seat.status !== "active"
  )
    return undefined
  const byId = new Map(objectFacts.map((fact) => [fact.factId, fact]))
  const head = byId.get(walk.current)
  const [settled] = head === undefined ? [] : seatTransitionsOf([head])
  if (
    settled === undefined ||
    (settled.transition.kind !== "activate" &&
      settled.transition.kind !== "renew")
  )
    return undefined
  let fence: FleetSeatCheckpointFence | null = null
  for (const factId of walk.applied) {
    const fact = byId.get(factId)
    if (fact === undefined) continue
    const checkpoint = fleetSeatCheckpointOf(fact)
    if (checkpoint !== undefined) {
      fence = checkpoint.fence
      continue
    }
    const [walked] = seatTransitionsOf([fact])
    if (walked?.transition.kind === "park")
      fence = {
        recoveryGeneration: walked.transition.expectedRecoveryGeneration,
        epoch: walked.transition.expectedEpoch,
        cites: fact.payload.causalParents.map((parent) => parent.factId),
      }
  }
  return {
    object: walk.seat.object,
    sequence: (walk.checkpoint?.checkpoint.sequence ?? 0) + 1,
    previousCheckpoint:
      walk.checkpoint === null ? null : factRefOf(walk.checkpoint.fact.factId),
    birth:
      walk.checkpoint === null
        ? factRefOf(walk.start.factId)
        : walk.checkpoint.checkpoint.birth,
    seat: walk.seat,
    fence,
    through: walk.current,
  }
}

export type FleetSeatTenure = {
  readonly holder: string
  readonly from: string
}

export function fleetSeatTenures(
  objectFacts: ReadonlyArray<FleetFactEnvelope>,
  pairingOrder: ReadonlyArray<string> = [],
): ReadonlyArray<FleetSeatTenure> {
  const walk = fleetSeatWalk(objectFacts, pairingOrder)
  if (walk === null) return []
  const [, ...applied] = [...walk.applied]
  const transitions = new Map(
    seatTransitionsOf(objectFacts).map(
      ({ fact, transition }) => [fact.factId, transition] as const,
    ),
  )
  let seat = walk.start.seat
  const tenures: Array<FleetSeatTenure> = [
    { holder: seat.holderComputer.computerId, from: seat.updatedAt },
  ]
  for (const factId of applied) {
    const transition = transitions.get(factId)
    if (transition === undefined) continue
    const result = applyFleetSeatTransition(seat, transition)
    if (result.status !== "applied") break
    if (
      result.seat.holderComputer.computerId !== seat.holderComputer.computerId
    )
      tenures.push({
        holder: result.seat.holderComputer.computerId,
        from: transition.occurredAt,
      })
    seat = result.seat
  }
  return tenures
}

export function fleetSeatStandingBirth(input: {
  readonly births: ReadonlyArray<{
    readonly factId: string
    readonly holder: string
    readonly authoredAt: string
  }>
  readonly rootTenures: ReadonlyArray<FleetSeatTenure>
}): string | undefined {
  const ranked = input.births.map((birth) => {
    const at = Date.parse(birth.authoredAt) + FLEET_AUTHORITY_CLOCK_SKEW_MS
    return {
      factId: birth.factId,
      tenure: input.rootTenures.reduce(
        (latest, tenure, index) =>
          tenure.holder === birth.holder && Date.parse(tenure.from) <= at
            ? index
            : latest,
        -1,
      ),
    }
  })
  const latest = Math.max(-1, ...ranked.map(({ tenure }) => tenure))
  const standing = ranked.filter(({ tenure }) => tenure === latest)
  return latest < 0 || standing.length !== 1 ? undefined : standing[0]?.factId
}

export function extendFleetSeatWalk(
  walk: FleetSeatWalk,
  added: ReadonlyArray<FleetFactEnvelope>,
): FleetSeatWalk | null {
  if (
    added.some(
      (fact) =>
        fact.payload.recordSchemaVersion !==
          FLEET_SEAT_TRANSITION_SCHEMA_VERSION || walk.present.has(fact.factId),
    )
  )
    return null
  const transitions = seatTransitionsOf(added)
  if (transitions.length !== added.length) return null
  for (const { fact } of transitions) {
    const needs = seatWalkNeeds(fact)
    if (
      [...needs].some((factId) => walk.superseded.has(factId)) ||
      (!needs.has(walk.current) &&
        [...needs].some((factId) => walk.applied.has(factId))) ||
      (walk.checkpoint !== null &&
        ![...needs].some((factId) => walk.present.has(factId)))
    )
      return null
  }
  return walkSeatTransitions({
    superseded: new Set(walk.superseded),
    applied: new Set(walk.applied),
    present: new Set([...walk.present, ...added.map((fact) => fact.factId)]),
    transitions: [...walk.waiting, ...transitions],
    checkpoints: walk.checkpoints,
    current: walk.current,
    seat: walk.seat,
    parents: new Map([...walk.parents, ...seatWalkParents(added)]),
    pairingOrder: walk.pairingOrder,
    start: walk.start,
    checkpoint: walk.checkpoint,
    sinceCheckpoint: walk.sinceCheckpoint,
  })
}

export type FleetSeatLostClaim = {
  readonly winner: FleetFactEnvelope
  readonly loser: FleetFactEnvelope
  readonly heads: ReadonlyArray<FleetFactEnvelope>
}

export function fleetSeatLostClaims(
  objectFacts: ReadonlyArray<FleetFactEnvelope>,
  pairingOrder: ReadonlyArray<string> = [],
  standingBirth?: string,
): ReadonlyArray<FleetSeatLostClaim> {
  const walk = fleetSeatWalk(objectFacts, pairingOrder, standingBirth)
  if (walk === null) return []
  const chain = [...walk.applied]
  const position = new Map(chain.map((factId, index) => [factId, index]))
  const byId = new Map(objectFacts.map((fact) => [fact.factId, fact]))
  const lost = seatTransitionsOf(objectFacts).filter(({ fact }) =>
    walk.superseded.has(fact.factId),
  )
  const claims = (root: FleetSeatWalkTransition) =>
    root.transition.kind === "begin_recovery" ||
    (root.transition.kind === "expire" &&
      lost.some(
        ({ transition }) =>
          transition.kind === "begin_recovery" &&
          transition.expectedSeatTransitionId === root.transition.transitionId,
      ))
  const found = lost
    .filter(
      (root) =>
        [...seatWalkNeeds(root.fact)].every(
          (factId) => !walk.superseded.has(factId),
        ) && claims(root),
    )
    .flatMap((root) => {
      const forkAt = Math.max(
        -1,
        ...[...seatWalkNeeds(root.fact)].map(
          (factId) => position.get(factId) ?? -1,
        ),
      )
      const winner = byId.get(chain[forkAt + 1] ?? "")
      if (forkAt < 0 || winner === undefined) return []
      const branch = new Set([root.fact.factId])
      for (let grew = true; grew; ) {
        grew = false
        for (const { fact } of lost)
          if (
            !branch.has(fact.factId) &&
            [...seatWalkNeeds(fact)].some((factId) => branch.has(factId))
          ) {
            branch.add(fact.factId)
            grew = true
          }
      }
      const heads = lost
        .filter(
          ({ fact }) =>
            branch.has(fact.factId) &&
            !lost.some(
              (other) =>
                branch.has(other.fact.factId) &&
                seatWalkNeeds(other.fact).has(fact.factId),
            ),
        )
        .map(({ fact }) => fact)
      return [{ winner, loser: root.fact, heads, root }]
    })
  const recorded = new Set(
    seatTransitionsOf(objectFacts).flatMap(({ transition }) =>
      transition.kind === "record_conflict"
        ? [transition.conflict.rightFact.factId]
        : [],
    ),
  )
  return found
    .filter(
      (claim) =>
        !recorded.has(claim.loser.factId) &&
        found.some(
          (other) =>
            other.winner.factId === claim.winner.factId &&
            other.root.transition.kind === "begin_recovery",
        ),
    )
    .map(({ winner, loser, heads }) => ({ winner, loser, heads }))
}

export function fleetSeatSupersededFacts(
  objectFacts: ReadonlyArray<FleetFactEnvelope>,
  pairingOrder: ReadonlyArray<string> = [],
  standingBirth?: string,
): ReadonlySet<string> {
  return (
    fleetSeatWalk(objectFacts, pairingOrder, standingBirth)?.superseded ??
    new Set<string>()
  )
}

export function applyFleetSeatTransition(
  seat: FleetSeatEnvelope,
  transition: FleetSeatTransition,
): FleetSeatTransitionResult {
  if (!sameObject(seat.object, transition.object)) {
    return refuse(seat, "object_mismatch")
  }
  const fence = leaseFenceDifference(
    {
      generation: transition.expectedRecoveryGeneration,
      epoch: transition.expectedEpoch,
    },
    fleetSeatLease(seat).fence,
  )
  if (fence === "generation")
    return refuse(seat, "recovery_generation_mismatch")
  if (fence === "epoch") return refuse(seat, "stale_epoch")

  if (isFleetSeatRecoveryTransition(transition)) {
    if (
      !recoveryAuthorityApplies(seat, transition) ||
      transition.expectedSeatTransitionId !== seat.lastTransitionId ||
      transition.lawFrontierDigest !== seat.lawFrontier.lawFrontierDigest ||
      transition.entitlementFrontierDigest !==
        seat.entitlementFrontier.entitlementFrontierDigest ||
      transition.controlFrontierDigest !== seat.controlFrontierDigest
    )
      return refuse(seat, "authority_mismatch")
    if (transition.expectedRecoveryRevision !== seat.recoveryRevision) {
      return refuse(seat, "recovery_revision_mismatch")
    }
    if (transition.kind !== "begin_recovery") {
      const expectedNextRevision =
        seat.recoveryRevision +
        (transition.targetMaxRenewableUntil > seat.maxRenewableUntil ? 1 : 0)
      if (transition.nextRecoveryRevision !== expectedNextRevision) {
        return refuse(seat, "recovery_revision_mismatch")
      }
      if (
        Date.parse(transition.targetLeaseNotAfter) -
          Date.parse(transition.occurredAt) >
        seat.leasePolicy.maximumLeaseMs
      ) {
        return refuse(seat, "lease_horizon_exceeded")
      }
    }
  }

  switch (transition.kind) {
    case "activate":
      if (
        !["birth", "handoff_committed", "recovered", "adjudicated"].includes(
          seat.status,
        )
      ) {
        return refuse(seat, "transition_not_allowed")
      }
      if (!leaseHeldAt(fleetSeatLease(seat), transition.occurredAt)) {
        return refuse(seat, "lease_expired")
      }
      return decodeApplied({
        ...baseUpdate(seat, transition),
        status: "active",
        handoff: null,
        recovery: null,
        conflicts: [],
      })
    case "begin_drain":
      return seat.status === "active"
        ? decodeApplied({ ...baseUpdate(seat, transition), status: "draining" })
        : refuse(seat, "seat_not_active")
    case "park":
      if (
        seat.status !== "draining" ||
        transition.expectedSeatTransitionId !== seat.lastTransitionId ||
        transition.nextEpoch !== seat.epoch + 1 ||
        transition.requiredFactFrontier.gaps.length !== 0 ||
        transition.requiredFactFrontier.lawFrontierDigest !==
          seat.lawFrontier.lawFrontierDigest ||
        !fleetFactScopesEqual(
          transition.requiredFactFrontier.scope,
          seat.object.scope,
        )
      )
        return refuse(seat, "transition_not_allowed")
      return decodeApplied({
        ...baseUpdate(seat, transition),
        status: "parked",
        parkedFor: transition.successor,
        epoch: transition.nextEpoch,
      })
    case "resume":
      if (
        seat.status !== "active" ||
        transition.expectedSeatTransitionId !== seat.lastTransitionId
      )
        return refuse(seat, "transition_not_allowed")
      if (
        leaseHeldAt(fleetSeatLease(seat), transition.occurredAt) ||
        transition.occurredAt >= seat.maxRenewableUntil ||
        transition.nextLeaseNotAfter <= transition.occurredAt
      )
        return refuse(seat, "clock_invalid")
      if (
        transition.nextLeaseNotAfter > seat.maxRenewableUntil ||
        Date.parse(transition.nextLeaseNotAfter) -
          Date.parse(transition.occurredAt) >
          seat.leasePolicy.maximumLeaseMs
      )
        return refuse(seat, "lease_horizon_exceeded")
      return decodeApplied({
        ...baseUpdate(seat, transition),
        status: "active",
        leaseId: transition.nextLeaseId,
        leaseNotAfter: transition.nextLeaseNotAfter,
      })
    case "renew":
      if (seat.status !== "active") return refuse(seat, "seat_not_active")
      if (!leaseHeldAt(fleetSeatLease(seat), transition.occurredAt))
        return refuse(seat, "lease_expired")
      if (
        transition.nextLeaseNotAfter > seat.maxRenewableUntil ||
        Date.parse(transition.nextLeaseNotAfter) -
          Date.parse(transition.occurredAt) >
          seat.leasePolicy.maximumLeaseMs
      ) {
        return refuse(seat, "lease_horizon_exceeded")
      }
      return decodeApplied({
        ...baseUpdate(seat, transition),
        leaseId: transition.nextLeaseId,
        leaseNotAfter: transition.nextLeaseNotAfter,
      })
    case "prepare_handoff":
      if (seat.status !== "draining")
        return refuse(seat, "transition_not_allowed")
      if (
        transition.targetComputer.computerId ===
          seat.holderComputer.computerId ||
        transition.nextEpoch !== seat.epoch + 1 ||
        transition.expiresAt <= transition.occurredAt
      ) {
        return refuse(seat, "handoff_mismatch")
      }
      return decodeApplied({
        ...baseUpdate(seat, transition),
        status: "handoff_prepared",
        handoff: {
          handoffId: transition.handoffId,
          sourceComputer: seat.holderComputer,
          targetComputer: transition.targetComputer,
          nextEpoch: transition.nextEpoch,
          requiredFactFrontier: transition.requiredFactFrontier,
          requiredBlobFrontierDigest: transition.requiredBlobFrontierDigest,
          proposalFact: transition.proposalFact,
          expiresAt: transition.expiresAt,
          readinessDigest: null,
          commitFact: null,
        },
      })
    case "record_handoff_readiness": {
      const handoff = seat.handoff
      if (
        seat.status !== "handoff_prepared" ||
        handoff === null ||
        handoff.handoffId !== transition.handoffId ||
        handoff.targetComputer.computerId !==
          transition.targetComputer.computerId
      ) {
        return refuse(seat, "handoff_mismatch")
      }
      if (transition.occurredAt > handoff.expiresAt)
        return refuse(seat, "handoff_expired")
      return decodeApplied({
        ...baseUpdate(seat, transition),
        handoff: { ...handoff, readinessDigest: transition.readinessDigest },
      })
    }
    case "commit_handoff": {
      const handoff = seat.handoff
      if (
        seat.status !== "handoff_prepared" ||
        handoff === null ||
        handoff.handoffId !== transition.handoffId
      ) {
        return refuse(seat, "handoff_mismatch")
      }
      if (handoff.readinessDigest === null)
        return refuse(seat, "readiness_missing")
      if (transition.occurredAt > handoff.expiresAt)
        return refuse(seat, "handoff_expired")
      if (
        transition.targetMaxRenewableUntil > seat.maxRenewableUntil ||
        Date.parse(transition.targetLeaseNotAfter) -
          Date.parse(transition.occurredAt) >
          seat.leasePolicy.maximumLeaseMs
      )
        return refuse(seat, "lease_horizon_exceeded")
      if (
        transition.targetLeaseNotAfter <= transition.occurredAt ||
        transition.targetMaxRenewableUntil < transition.targetLeaseNotAfter
      ) {
        return refuse(seat, "clock_invalid")
      }
      return decodeApplied({
        ...baseUpdate(seat, transition),
        status: "handoff_committed",
        holderComputer: handoff.targetComputer,
        epoch: handoff.nextEpoch,
        leaseId: transition.targetLeaseId,
        leaseNotAfter: transition.targetLeaseNotAfter,
        maxRenewableUntil: transition.targetMaxRenewableUntil,
        handoff: { ...handoff, commitFact: transition.commitFact },
      })
    }
    case "expire":
      if (seat.status !== "active" && seat.status !== "draining") {
        return refuse(seat, "transition_not_allowed")
      }
      return !leaseHeldAt(fleetSeatLease(seat), transition.occurredAt)
        ? decodeApplied({ ...baseUpdate(seat, transition), status: "expired" })
        : refuse(seat, "clock_invalid")
    case "begin_recovery":
      if (
        seat.status !== "expired" &&
        seat.status !== "active" &&
        seat.status !== "parked"
      )
        return refuse(seat, "presence_is_not_recovery")
      const safeRecoveryMs =
        Date.parse(seat.maxRenewableUntil) +
        seat.leasePolicy.clockUncertaintyMs +
        seat.leasePolicy.safeRecoveryWaitMs
      const safeRecoveryAt = new Date(safeRecoveryMs).toISOString()
      const beforeSafeHorizon = transition.occurredAt < safeRecoveryAt
      const removedHolder = transition.holderRemoved?.computer.computerId
      if (
        removedHolder !== undefined &&
        (seat.status !== "active" ||
          seat.holderComputer.computerId !== removedHolder ||
          transition.targetComputer.computerId === removedHolder ||
          transition.successorRemoved !== undefined)
      )
        return refuse(seat, "recovery_not_safe")
      const removedSuccessor = transition.successorRemoved?.computer.computerId
      if (
        removedSuccessor !== undefined &&
        (seat.status !== "parked" ||
          seat.parkedFor?.computerId !== removedSuccessor ||
          transition.targetComputer.computerId === removedSuccessor)
      )
        return refuse(seat, "recovery_not_safe")
      const takenBeforeHorizon =
        seat.status === "parked" ||
        seat.leasePolicy.everySinkImmediatelyFenceable ||
        seat.status === "active"
      if (
        transition.nextRecoveryGeneration !== seat.recoveryGeneration + 1 ||
        transition.safeAfter !== safeRecoveryAt ||
        transition.forcedBeforeFenceHorizon !== beforeSafeHorizon ||
        (beforeSafeHorizon && !takenBeforeHorizon)
      ) {
        return refuse(seat, "recovery_not_safe")
      }
      return decodeApplied({
        ...baseUpdate(seat, transition),
        status: "recovery_pending",
        parkedFor: null,
        recoveryAuthority: transition.authority,
        recoveryRevision:
          seat.recoveryRevision +
          (sameAuthority(seat.recoveryAuthority, transition.authority) ? 0 : 1),
        recovery: {
          recoveryId: transition.recoveryId,
          previousRecoveryGeneration: seat.recoveryGeneration,
          nextRecoveryGeneration: transition.nextRecoveryGeneration,
          targetComputer: transition.targetComputer,
          safeAfter: transition.safeAfter,
          authorityDecisionDigest: transition.authorityDecisionDigest,
          recoveryFact: null,
          ambiguityWindow: transition.forcedBeforeFenceHorizon,
        },
      })
    case "commit_recovery": {
      const recovery = seat.recovery
      if (
        seat.status !== "recovery_pending" ||
        recovery === null ||
        recovery.recoveryId !== transition.recoveryId
      ) {
        return refuse(seat, "transition_not_allowed")
      }
      if (
        transition.targetLeaseNotAfter <= transition.occurredAt ||
        transition.targetMaxRenewableUntil < transition.targetLeaseNotAfter
      ) {
        return refuse(seat, "clock_invalid")
      }
      return decodeApplied({
        ...baseUpdate(seat, transition),
        status: "recovered",
        recoveryRevision: transition.nextRecoveryRevision,
        holderComputer: recovery.targetComputer,
        recoveryGeneration: recovery.nextRecoveryGeneration,
        epoch: 1,
        leaseId: transition.targetLeaseId,
        leaseNotAfter: transition.targetLeaseNotAfter,
        maxRenewableUntil: transition.targetMaxRenewableUntil,
        recovery: { ...recovery, recoveryFact: transition.recoveryFact },
      })
    }
    case "roll_over":
      if (seat.status !== "active") return refuse(seat, "seat_not_active")
      if (
        !leaseHeldAt(fleetSeatLease(seat), transition.occurredAt) ||
        transition.occurredAt >= seat.maxRenewableUntil
      )
        return refuse(seat, "lease_expired")
      if (
        transition.targetMaxRenewableUntil <= seat.maxRenewableUntil ||
        transition.targetLeaseNotAfter <= transition.occurredAt ||
        transition.targetMaxRenewableUntil < transition.targetLeaseNotAfter
      )
        return refuse(seat, "clock_invalid")
      return decodeApplied({
        ...baseUpdate(seat, transition),
        recoveryRevision: transition.nextRecoveryRevision,
        leaseId: transition.targetLeaseId,
        leaseNotAfter: transition.targetLeaseNotAfter,
        maxRenewableUntil: transition.targetMaxRenewableUntil,
      })
    case "record_conflict":
      return decodeApplied({
        ...baseUpdate(seat, transition),
        status: "conflicted",
        parkedFor: null,
        handoff: null,
        recovery: null,
        conflicts: [...seat.conflicts, transition.conflict],
      })
    case "adjudicate":
      if (seat.status !== "conflicted") {
        return refuse(seat, "conflict_requires_adjudication")
      }
      if (!sameAuthority(seat.recoveryAuthority, transition.authority)) {
        return refuse(seat, "authority_mismatch")
      }
      if (transition.nextRecoveryGeneration <= seat.recoveryGeneration) {
        return refuse(seat, "recovery_generation_mismatch")
      }
      if (
        transition.targetLeaseNotAfter <= transition.occurredAt ||
        transition.targetMaxRenewableUntil < transition.targetLeaseNotAfter
      ) {
        return refuse(seat, "clock_invalid")
      }
      return decodeApplied({
        ...baseUpdate(seat, transition),
        status: "adjudicated",
        recoveryRevision: transition.nextRecoveryRevision,
        holderComputer: transition.targetComputer,
        recoveryGeneration: transition.nextRecoveryGeneration,
        epoch: 1,
        leaseId: transition.targetLeaseId,
        leaseNotAfter: transition.targetLeaseNotAfter,
        maxRenewableUntil: transition.targetMaxRenewableUntil,
      })
    default:
      return transition
  }
}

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

export const SEAT_HAND_OVER_PEER_PATH =
  "/gateway/v1/computers/seats-handed-over"
export const SEAT_HAND_OVER_SCHEMA_VERSION = "seat-hand-over.v1" as const
export const SEAT_HAND_OVER_MAX_SEATS = 512

const HandedSeatSchema = Schema.Struct({
  family: FleetSeatFamilySchema,
  spaceId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  objectId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
})

export const SeatHandOverPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SEAT_HAND_OVER_SCHEMA_VERSION),
  staying: Schema.optional(Schema.Literal(true)),
  seats: Schema.Array(
    Schema.Struct({
      ...HandedSeatSchema.fields,
      park: Schema.Struct({
        streamId: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
        sequence: Positive,
      }),
      stopped: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(512)),
      ),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(SEAT_HAND_OVER_MAX_SEATS)),
}).annotate({
  description:
    "A computer that is about to sleep, quit or update, or that stays up but is no longer first in these Tasks' order (staying), has parked these seats for the computer it asks, and asks it to take them now. Each names the park on the asking computer's own seat stream, so the asked computer pulls it from there before it takes the seat; it takes only a seat parked for itself.",
})
export type SeatHandOverPeerRequest = Schema.Schema.Type<
  typeof SeatHandOverPeerRequestSchema
>

export const SeatHandOverPeerReplySchema = Schema.Struct({
  taken: Schema.Array(HandedSeatSchema).check(
    Schema.isMaxLength(SEAT_HAND_OVER_MAX_SEATS),
  ),
  left: Schema.Array(
    Schema.Struct({
      ...HandedSeatSchema.fields,
      reason: Schema.String.check(Schema.isMaxLength(2048)),
      leaving: Schema.optional(Schema.Literal(true)),
    }),
  ).check(Schema.isMaxLength(SEAT_HAND_OVER_MAX_SEATS)),
}).annotate({
  description:
    "Which handed seats the asked computer now holds, and why it left the others to their lease; leaving marks a seat it left because it is handing its own seats over before it goes away.",
})
export type SeatHandOverPeerReply = Schema.Schema.Type<
  typeof SeatHandOverPeerReplySchema
>

export const decodeFleetSeatEnvelope = decodeUnknownSyncWithVersionGuard({
  schema: FleetSeatEnvelopeSchema,
  schemaName: "FleetSeatEnvelope",
  supportedVersion: FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
})
export const decodeFleetSeatTransition = decodeUnknownSyncWithVersionGuard({
  schema: FleetSeatTransitionSchema,
  schemaName: "FleetSeatTransition",
  supportedVersion: FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
})

export const decodeFleetSeatCheckpoint = decodeUnknownSyncWithVersionGuard({
  schema: FleetSeatCheckpointSchema,
  schemaName: "FleetSeatCheckpoint",
  supportedVersion: FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
})

export const encodeFleetSeatEnvelope = Schema.encodeSync(
  FleetSeatEnvelopeSchema,
)
export const encodeFleetSeatTransition = Schema.encodeSync(
  FleetSeatTransitionSchema,
)

const canonicalJson = sharedCanonicalJson

export function canonicalFleetSeatEnvelopeBytes(
  seat: FleetSeatEnvelope,
): Uint8Array {
  return new TextEncoder().encode(canonicalJson(encodeFleetSeatEnvelope(seat)))
}

export function verifyFleetSeatRecoveryTransition(input: {
  readonly transition: FleetSeatTransition
  readonly author: FleetCertifiedComputerAuthorIdentity
  readonly expectedContext: FleetOwnerRef
  readonly certifyingKey: ContextPublicKey
}): boolean {
  const decoded = Schema.decodeUnknownResult(FleetSeatTransitionSchema)(
    input.transition,
    { onExcessProperty: "error" },
  )
  const keyResult = Schema.decodeUnknownResult(ContextPublicKeySchema)(
    input.certifyingKey,
    { onExcessProperty: "error" },
  )
  if (Result.isFailure(decoded) || Result.isFailure(keyResult)) return false
  const transition = decoded.success
  if (!isFleetSeatRecoveryTransition(transition)) return false
  const authority = transition.authority
  const certifyingKey = keyResult.success
  const author = input.author
  return !(
    authority.owner.kind !== input.expectedContext.kind ||
    fleetOwnerRefId(authority.owner) !==
      fleetOwnerRefId(input.expectedContext) ||
    fleetOwnerRefId(author.author.owner) !==
      fleetOwnerRefId(input.expectedContext) ||
    author.certifyingKeyId !== certifyingKey.keyId ||
    author.revokedAt !== null ||
    author.signingKey.status !== "active" ||
    transition.occurredAt < author.issuedAt ||
    transition.occurredAt >= author.expiresAt ||
    transition.occurredAt < certifyingKey.validFrom ||
    (certifyingKey.validUntil !== null &&
      transition.occurredAt >= certifyingKey.validUntil)
  )
}
