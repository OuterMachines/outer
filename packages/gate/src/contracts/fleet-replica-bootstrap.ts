import { SeatDecisionBindingSchema } from "@outer/fencing/contracts"
import { Effect, Schema } from "effect"
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import {
  FleetOwnerPublicIdentitySchema,
  COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-owner-public-authority"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { SpaceRefSchema } from "@outer/gate/contracts/space-refs"
import { JournalContentObjectSchema } from "@outer/gate/contracts/journal"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { FleetCertifiedComputerAuthorIdentitySchema } from "@outer/gate/contracts/fleet-roster"
import {
  FleetEd25519Verifier,
  FleetFactEnvelopeSchema,
  FleetFactFrontierSchema,
  FleetHeldStreamsSchema,
  FleetOwnerRefSchema,
  FLEET_FACT_SYNC_MAX_BATCH_FACTS,
  canonicalFleetFactJsonBytes,
} from "@outer/gate/contracts/fleet-fact"
import { GatewayRegistryDetachedSignatureSchema } from "@outer/gate/contracts/gateway-identity-registry"
import {
  KEPT_EXACT_CONTRACT_BODY,
  SIGNED_CONTRACT_BODY,
} from "@outer/gate/contracts/contract-rule"
import { SpaceLawRulesSchema } from "@outer/gate/contracts/space-rules"

export const FLEET_REPLICA_BOOTSTRAP_VERSION = "fleet-replica-bootstrap.v1"
export const FLEET_REPLICA_BOOTSTRAP_SIGNATURE_DOMAIN =
  "outer.fleet.replica-bootstrap.v1"
export const FLEET_REPLICA_BOOTSTRAP_MAX_BYTES = 8 * 1024 * 1024
const IdentifierSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
)
export const FleetReplicaTaskAuthorityRequestSchema = Schema.Struct({
  taskId: Schema.Trim.check(Schema.isMinLength(1)),
  lawFrontierDigest: GatewayContentAddressSchema,
  seatDecisionBinding: SeatDecisionBindingSchema,
})
export const FleetReplicaBootstrapRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_REPLICA_BOOTSTRAP_VERSION),
  requestId: IdentifierSchema,
  pairId: IdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  owner: FleetOwnerRefSchema,
  space: SpaceRefSchema,
  ruleId: IdentifierSchema,
  taskAuthority: Schema.optional(FleetReplicaTaskAuthorityRequestSchema),
  held: FleetHeldStreamsSchema,
})
  .annotate(KEPT_EXACT_CONTRACT_BODY)
  .check(
    Schema.makeFilter((request) =>
      request.sourceComputer.computerId === request.targetComputer.computerId
        ? "Replica bootstrap requires distinct joining and issuing computers."
        : undefined,
    ),
  )
export const FleetReplicaBootstrapFactSchema = Schema.Struct({
  envelope: FleetFactEnvelopeSchema,
  frontier: FleetFactFrontierSchema,
  certifiedAuthor: FleetCertifiedComputerAuthorIdentitySchema,
  admittedAt: SpaceTimestampSchema,
}).annotate(KEPT_EXACT_CONTRACT_BODY)
export const FleetReplicaSpaceIdentitySchema = Schema.Struct({
  id: SpaceRefSchema.fields.spaceId,
  slug: IdentifierSchema,
  createdAt: SpaceTimestampSchema,
})
export const FleetReplicaLawBeneathSchema = Schema.Struct({
  lawRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  law: Schema.optional(SpaceLawRulesSchema),
})
export type FleetReplicaLawBeneath = Schema.Schema.Type<
  typeof FleetReplicaLawBeneathSchema
>

export const FleetReplicaBootstrapPayloadSchema = Schema.Struct({
  request: FleetReplicaBootstrapRequestSchema,
  policyRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  identity: FleetOwnerPublicIdentitySchema,
  space: FleetReplicaSpaceIdentitySchema,
  main: Schema.NullOr(FleetReplicaSpaceIdentitySchema),
  lawBeneath: Schema.optional(FleetReplicaLawBeneathSchema),
  issuerAuthor: FleetCertifiedComputerAuthorIdentitySchema,
  issuerAuthorFrontierId: GatewayContentAddressSchema,
  facts: Schema.Array(FleetReplicaBootstrapFactSchema).check(
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
  ),
  content: Schema.Array(JournalContentObjectSchema),
  complete: Schema.Boolean,
  needs: FleetHeldStreamsSchema,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((bundle) => {
    const lifetime = Date.parse(bundle.expiresAt) - Date.parse(bundle.issuedAt)
    if (lifetime <= 0 || lifetime > 30_000)
      return "Bootstrap attestations have an exact thirty-second maximum interval."
    if (
      !ownerPrincipalRefsEqual(
        bundle.identity.schemaVersion ===
          COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION
          ? {
              kind: "collective",
              collectiveContextId: bundle.identity.collectiveContextId,
            }
          : {
              kind: "context_identity",
              contextIdentityId: bundle.identity.contextIdentityId,
            },
        bundle.request.owner,
      ) ||
      bundle.space.id !== bundle.request.space.spaceId ||
      (bundle.main !== null &&
        (bundle.main.id === bundle.space.id ||
          bundle.request.owner.kind !== "context_identity")) ||
      (bundle.lawBeneath !== undefined &&
        (bundle.main !== null ||
          bundle.request.owner.kind !== "context_identity")) ||
      bundle.issuerAuthor.author.computer.computerId !==
        bundle.request.targetComputer.computerId ||
      !ownerPrincipalRefsEqual(
        bundle.issuerAuthor.author.owner,
        bundle.request.owner,
      )
    )
      return "Bootstrap identity, Space and issuer must match the exact request."
    if (
      new Set(bundle.facts.map(({ envelope }) => envelope.factId)).size !==
      bundle.facts.length
    )
      return "Bootstrap fact identities must be unique."
    if (
      !bundle.complete &&
      bundle.facts.length === 0 &&
      bundle.needs.length === 0
    )
      return "A continued bootstrap must carry a page of its closure or name the streams it needs."
    return undefined
  }),
)
export const FleetSignedReplicaBootstrapSchema = Schema.Struct({
  payload: FleetReplicaBootstrapPayloadSchema,
  signature: GatewayRegistryDetachedSignatureSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type FleetReplicaBootstrapRequest = Schema.Schema.Type<
  typeof FleetReplicaBootstrapRequestSchema
>
export type FleetReplicaBootstrapFact = Schema.Schema.Type<
  typeof FleetReplicaBootstrapFactSchema
>
export type FleetReplicaSpaceIdentity = Schema.Schema.Type<
  typeof FleetReplicaSpaceIdentitySchema
>
export type FleetReplicaBootstrapPayload = Schema.Schema.Type<
  typeof FleetReplicaBootstrapPayloadSchema
>
export type FleetSignedReplicaBootstrap = Schema.Schema.Type<
  typeof FleetSignedReplicaBootstrapSchema
>
export const fleetReplicaBootstrapDigest = (
  payload: FleetReplicaBootstrapPayload,
) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      FleetReplicaBootstrapPayloadSchema,
      { onExcessProperty: "error" },
    )(payload)
    const body = yield* canonicalFleetFactJsonBytes(decoded)
    const prefix = new TextEncoder().encode(
      `${FLEET_REPLICA_BOOTSTRAP_SIGNATURE_DOMAIN}\n`,
    )
    const bytes = new Uint8Array(prefix.byteLength + body.byteLength)
    bytes.set(prefix)
    bytes.set(body, prefix.byteLength)
    return yield* (yield* FleetEd25519Verifier).sha256(bytes)
  })
