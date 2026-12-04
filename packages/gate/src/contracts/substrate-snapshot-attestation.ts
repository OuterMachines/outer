import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import {
  FleetFactFrontierSchema,
  FleetOwnerRefSchema,
} from "@outer/gate/contracts/fleet-fact"
import { FleetReplicaBootstrapFactSchema } from "@outer/gate/contracts/fleet-replica-bootstrap"
import { FleetCertifiedComputerAuthorIdentitySchema } from "@outer/gate/contracts/fleet-roster"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { Schema } from "effect"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"

export const SUBSTRATE_SNAPSHOT_ATTESTATION_SCHEMA_VERSION =
  "substrate-snapshot-attestation.v1" as const
export const SUBSTRATE_SNAPSHOT_ATTESTATION_FILENAME =
  "snapshot-attestation.json"
export const SUBSTRATE_SNAPSHOT_ATTESTATION_DOMAIN =
  "outer.substrate-snapshot-attestation.v1"

export const SubstrateSnapshotSchemaIdentitySchema = Schema.Struct({
  schemaId: Schema.NonEmptyString,
  generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  catalogFingerprint: GatewayContentAddressSchema,
})

export const SubstrateSnapshotAttestationSourceSchema = Schema.Struct({
  owner: FleetOwnerRefSchema,
  computer: ComputerIdentityRefSchema,
  lawFrontierDigest: GatewayContentAddressSchema,
})
export type SubstrateSnapshotAttestationSource = Schema.Schema.Type<
  typeof SubstrateSnapshotAttestationSourceSchema
>

export const SubstrateSnapshotAttestationPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SUBSTRATE_SNAPSHOT_ATTESTATION_SCHEMA_VERSION),
  domain: Schema.Literal(SUBSTRATE_SNAPSHOT_ATTESTATION_DOMAIN),
  manifestSha256: GatewayContentAddressSchema,
  currentSchemaIdentity: SubstrateSnapshotSchemaIdentitySchema,
  source: SubstrateSnapshotAttestationSourceSchema,
  sourceAuthorIdentity: FleetCertifiedComputerAuthorIdentitySchema,
  sourceAuthorFrontier: FleetFactFrontierSchema,
  admissionClosure: Schema.Array(FleetReplicaBootstrapFactSchema).check(
    Schema.isMinLength(1),
  ),
  attestedAt: SpaceTimestampSchema,
})
export const SubstrateSnapshotAttestationSchema = Schema.Struct({
  payload: SubstrateSnapshotAttestationPayloadSchema,
  signature: Schema.Struct({
    algorithm: Schema.Literal("Ed25519"),
    keyId: Schema.NonEmptyString,
    signedPayloadSha256: GatewayContentAddressSchema,
    signatureMultibase: Schema.NonEmptyString,
  }),
}).annotate(SIGNED_CONTRACT_BODY)
export type SubstrateSnapshotAttestation = Schema.Schema.Type<
  typeof SubstrateSnapshotAttestationSchema
>
