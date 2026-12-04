import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { SignedFleetAppGrantSchema } from "./fleet-authority.js"
import { SignedFleetRosterSchema } from "./fleet-roster.js"
import { ComputerIdentityRefSchema } from "./computer-identity.js"
import { SpaceTimestampSchema } from "./folder-space.js"
import { decodeUnknownSyncWithVersionGuard } from "./schema-version.js"
import { Schema } from "effect"

export const FLEET_PAIRING_TRUST_PRESENTATION_SCHEMA_VERSION =
  "fleet-pairing-trust-presentation.v1" as const
export const FLEET_PAIRING_DELIVERY_SCHEMA_VERSION =
  "fleet-pairing-delivery.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2_048),
)
const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
export const FleetPairingIdSchema = NonEmptyStringSchema
export const FleetPairingDeliveryIdSchema = NonEmptyStringSchema

export const FleetPairingTrustPresentationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_PAIRING_TRUST_PRESENTATION_SCHEMA_VERSION,
  ),
  context: ContextIdentityRefSchema,
  contextDisplayName: NonEmptyStringSchema,
  issuerComputer: ComputerIdentityRefSchema,
  issuerSigningKeyId: NonEmptyStringSchema,
  issuerComputerDisplayName: NonEmptyStringSchema,
  rosterRevision: PositiveIntegerSchema,
  rosterDigest: Sha256Schema,
  fingerprint: Sha256Schema,
})
export type FleetPairingTrustPresentation = Schema.Schema.Type<
  typeof FleetPairingTrustPresentationSchema
>

export const FleetPairingDeliverySchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_PAIRING_DELIVERY_SCHEMA_VERSION),
  deliveryId: FleetPairingDeliveryIdSchema,
  pairingId: FleetPairingIdSchema,
  localComputerToken: NonEmptyStringSchema,
  trust: FleetPairingTrustPresentationSchema,
  grant: SignedFleetAppGrantSchema,
  roster: SignedFleetRosterSchema,
  deliveryDigest: Sha256Schema,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((delivery) => {
    const grant = delivery.grant.payload
    const roster = delivery.roster.payload
    if (delivery.expiresAt <= delivery.issuedAt) {
      return "A fleet pairing delivery must expire after issuance."
    }
    if (delivery.expiresAt > grant.expiresAt) {
      return "A fleet pairing delivery cannot outlive its signed grant."
    }
    if (
      grant.context.contextIdentityId !==
        delivery.trust.context.contextIdentityId ||
      roster.context.contextIdentityId !==
        delivery.trust.context.contextIdentityId
    ) {
      return "A fleet pairing delivery must bind one exact Context."
    }
    if (
      delivery.roster.payloadDigest !== delivery.trust.rosterDigest ||
      roster.revision !== delivery.trust.rosterRevision ||
      grant.issuerSigningKeyId !== delivery.trust.issuerSigningKeyId ||
      !roster.context.members.some(
        (record) =>
          record.kind === "voucher" &&
          record.member.kind === "computer" &&
          record.member.computerId ===
            delivery.trust.issuerComputer.computerId &&
          record.key.keyId === delivery.trust.issuerSigningKeyId,
      )
    ) {
      return "A fleet pairing delivery trust presentation must match its signed roster."
    }
    const issuer = roster.computers.find(
      ({ computer }) =>
        computer.computerId === delivery.trust.issuerComputer.computerId,
    )
    if (!issuer) {
      return "The fleet pairing issuer must be a signed roster member."
    }
    return issuer.displayName === delivery.trust.issuerComputerDisplayName
      ? undefined
      : "The fleet pairing issuer display name must match the signed roster."
  }),
)
export type FleetPairingDelivery = Schema.Schema.Type<
  typeof FleetPairingDeliverySchema
>

export const decodeFleetPairingTrustPresentation =
  decodeUnknownSyncWithVersionGuard({
    schema: FleetPairingTrustPresentationSchema,
    schemaName: "FleetPairingTrustPresentation",
    supportedVersion: FLEET_PAIRING_TRUST_PRESENTATION_SCHEMA_VERSION,
  })
export const decodeFleetPairingDelivery = decodeUnknownSyncWithVersionGuard({
  schema: FleetPairingDeliverySchema,
  schemaName: "FleetPairingDelivery",
  supportedVersion: FLEET_PAIRING_DELIVERY_SCHEMA_VERSION,
})

export const encodeFleetPairingTrustPresentation = Schema.encodeSync(
  FleetPairingTrustPresentationSchema,
)
export const encodeFleetPairingDelivery = Schema.encodeSync(
  FleetPairingDeliverySchema,
)
