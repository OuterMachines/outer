import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { Schema } from "effect"
import {
  FleetFactEnvelopeSchema,
  FleetFactFrontierSchema,
  FleetFactRecordFamilySchema,
  FleetFactRetentionPolicyRefSchema,
  FleetOwnerRefSchema,
} from "@outer/gate/contracts/fleet-fact"
import { FleetCertifiedComputerAuthorIdentitySchema } from "@outer/gate/contracts/fleet-roster"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { SpaceRefSchema } from "@outer/gate/contracts/space-refs"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"

export const FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION =
  "fleet-frontier-content-observation.v1"
export const FLEET_FRONTIER_CONTENT_REQUEST_SCHEMA_VERSION =
  "fleet-frontier-content-request.v1" as const
export const FLEET_FRONTIER_CONTENT_RECEIPT_SCHEMA_VERSION =
  "fleet-frontier-content-receipt.v1" as const
export const FLEET_FRONTIER_CONTENT_MAX_ENTRIES = 128
export const FLEET_FRONTIER_CONTENT_MAX_WINDOW_MILLIS = 60_000
const IdentifierSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
)
const PositiveSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const uniqueOrdered = (values: ReadonlyArray<string>) =>
  values.every((value, index) => index === 0 || values[index - 1]! < value)

export const FleetFrontierContentFamilySchema = Schema.Struct({
  recordFamily: FleetFactRecordFamilySchema,
  recordSchemaVersion: IdentifierSchema,
  ruleId: IdentifierSchema,
})
export const FleetFrontierContentRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FRONTIER_CONTENT_REQUEST_SCHEMA_VERSION),
  requestId: IdentifierSchema,
  pairId: IdentifierSchema,
  owner: FleetOwnerRefSchema,
  space: SpaceRefSchema,
  requester: ComputerIdentityRefSchema,
  acknowledgingComputer: ComputerIdentityRefSchema,
  frontierId: GatewayContentAddressSchema,
  expectedPolicyRevision: PositiveSchema,
  expectedPolicyDigest: GatewayContentAddressSchema,
  families: Schema.Array(FleetFrontierContentFamilySchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(64),
  ),
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((request) => {
    const families = request.families.map(
      (family) => `${family.recordFamily}:${family.recordSchemaVersion}`,
    )
    const duration =
      Date.parse(request.expiresAt) - Date.parse(request.issuedAt)
    return uniqueOrdered(families) &&
      duration > 0 &&
      duration <= FLEET_FRONTIER_CONTENT_MAX_WINDOW_MILLIS
      ? undefined
      : "A content observation requires unique ordered family selections and a bounded positive request interval."
  }),
)
export type FleetFrontierContentRequest = Schema.Schema.Type<
  typeof FleetFrontierContentRequestSchema
>

export const FleetFrontierContentCopyEvidenceSchema = Schema.Struct({
  durableAuthorityRef: IdentifierSchema,
  kind: Schema.Literal("local_blob"),
  evidenceRef: IdentifierSchema,
  evidenceDigest: GatewayContentAddressSchema,
})
export const FleetFrontierContentEntrySchema = Schema.Struct({
  factId: GatewayContentAddressSchema,
  recordFamily: FleetFactRecordFamilySchema,
  recordSchemaVersion: IdentifierSchema,
  contentDigest: GatewayContentAddressSchema,
  contentBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  retention: FleetFactRetentionPolicyRefSchema,
  copies: Schema.Array(FleetFrontierContentCopyEvidenceSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(129),
  ),
}).check(
  Schema.makeFilter((entry) =>
    uniqueOrdered(entry.copies.map((copy) => copy.durableAuthorityRef)) &&
    entry.copies.length >= entry.retention.requiredDurableCopies
      ? undefined
      : "Every content entry requires exact bytes and its full count of distinct ordered durable authorities.",
  ),
)
export type FleetFrontierContentEntry = Schema.Schema.Type<
  typeof FleetFrontierContentEntrySchema
>

export const FleetFrontierContentObservationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION),
  operationId: GatewayContentAddressSchema,
  requestDigest: GatewayContentAddressSchema,
  request: FleetFrontierContentRequestSchema,
  observationBasisDigest: GatewayContentAddressSchema,
  authorFrontierId: GatewayContentAddressSchema,
  admissionBaseFrontierId: GatewayContentAddressSchema,
  authorLawFrontierDigest: GatewayContentAddressSchema,
  requiredContentDigest: GatewayContentAddressSchema,
  acknowledgedFrontier: FleetFactFrontierSchema,
  policyDigest: GatewayContentAddressSchema,
  policyRevision: PositiveSchema,
  metadataRuleId: IdentifierSchema,
  entitlementFrontierDigest: GatewayContentAddressSchema,
  retentionDigest: GatewayContentAddressSchema,
  requiredContent: Schema.Array(FleetFrontierContentEntrySchema).check(
    Schema.isMaxLength(FLEET_FRONTIER_CONTENT_MAX_ENTRIES),
  ),
  factComplete: Schema.Literal(true),
  contentComplete: Schema.Literal(true),
  achievedDurableCopies: PositiveSchema,
  observedAt: SpaceTimestampSchema,
  observationValidUntil: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((observation) => {
    const minimum =
      observation.requiredContent.length === 0
        ? 1
        : Math.min(
            ...observation.requiredContent.map((entry) => entry.copies.length),
          )
    return observation.acknowledgedFrontier.frontierId ===
      observation.request.frontierId &&
      observation.acknowledgedFrontier.scope.kind === "space" &&
      observation.acknowledgedFrontier.scope.space.spaceId ===
        observation.request.space.spaceId &&
      observation.acknowledgedFrontier.gaps.length === 0 &&
      observation.policyDigest === observation.request.expectedPolicyDigest &&
      observation.policyRevision ===
        observation.request.expectedPolicyRevision &&
      observation.entitlementFrontierDigest ===
        observation.acknowledgedFrontier.entitlementFrontierDigest &&
      uniqueOrdered(observation.requiredContent.map((entry) => entry.factId)) &&
      observation.achievedDurableCopies === minimum &&
      observation.observedAt >= observation.request.issuedAt &&
      observation.observationValidUntil > observation.observedAt &&
      observation.observationValidUntil <= observation.request.expiresAt
      ? undefined
      : "A complete observation must bind the exact requested frontier, policy, required-content set, copy minimum and validity interval."
  }),
)
export type FleetFrontierContentObservation = Schema.Schema.Type<
  typeof FleetFrontierContentObservationSchema
>

export const FleetFrontierContentReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FRONTIER_CONTENT_RECEIPT_SCHEMA_VERSION),
  disposition: Schema.Literals(["recorded", "replayed"]),
  currentCopyCredit: Schema.Literal(false),
  fact: FleetFactEnvelopeSchema,
  frontier: FleetFactFrontierSchema,
  certifiedAuthor: FleetCertifiedComputerAuthorIdentitySchema,
}).check(
  Schema.makeFilter((receipt) =>
    receipt.fact.payload.recordFamily === "retention" &&
    receipt.fact.payload.recordSchemaVersion ===
      FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION &&
    receipt.fact.payload.payload.kind === "inline" &&
    receipt.fact.payload.author.computer.computerId ===
      receipt.certifiedAuthor.author.computer.computerId &&
    receipt.frontier.streams.some(
      (stream) => stream.contiguousFact?.factId === receipt.fact.factId,
    )
      ? undefined
      : "A receipt requires its signed observation fact and exact resulting admitted stream head.",
  ),
)
export type FleetFrontierContentReceipt = Schema.Schema.Type<
  typeof FleetFrontierContentReceiptSchema
>
