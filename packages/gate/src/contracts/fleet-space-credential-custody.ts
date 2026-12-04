import { Schema } from "effect"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { FleetOwnerRefSchema } from "@outer/gate/contracts/fleet-fact"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"

export const FLEET_CREDENTIAL_RECIPIENT_VERSION =
  "fleet-space-credential-recipient.v1"
const Digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))
const Generation = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const Base64 = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/u))
const Lifetime = {
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}
const lifetime = (value: {
  readonly issuedAt: string
  readonly expiresAt: string
}) =>
  value.expiresAt > value.issuedAt
    ? undefined
    : "Custody requires a bounded positive lifetime."

export const FleetCredentialRecipientSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_CREDENTIAL_RECIPIENT_VERSION),
  owner: FleetOwnerRefSchema,
  computer: ComputerIdentityRefSchema,
  generation: Generation,
  previousFactId: Schema.NullOr(Digest),
  status: Schema.Literals(["active", "revoked"]),
  fingerprint: Digest,
  publicKeySpkiBase64Url: Base64.check(Schema.isMaxLength(128)),
  certificateFrontierId: Digest,
  certificateFingerprint: Digest,
  certificateGeneration: Generation,
  ...Lifetime,
}).check(
  Schema.makeFilter(lifetime),
  Schema.makeFilter((value) =>
    (value.generation === 1) === (value.previousFactId === null)
      ? undefined
      : "Recipient generations require their exact predecessor.",
  ),
)
export type FleetCredentialRecipient = Schema.Schema.Type<
  typeof FleetCredentialRecipientSchema
>

export const FleetCredentialRecipientRefSchema = Schema.Struct({
  computer: ComputerIdentityRefSchema,
  keyFactId: Digest,
  keyFingerprint: Digest,
  keyGeneration: Generation,
  certificateFrontierId: Digest,
  certificateFingerprint: Digest,
  certificateGeneration: Generation,
})
export type FleetCredentialRecipientRef = Schema.Schema.Type<
  typeof FleetCredentialRecipientRefSchema
>

export const PERSON_ACCOUNT_GRANT_VERSION = "fleet-person-account-grant.v1"
export const PERSON_ACCOUNT_ENVELOPE_VERSION =
  "fleet-person-account-envelope.v1"
export const PERSON_ACCOUNT_RECEIPT_VERSION = "fleet-person-account-receipt.v1"
export const PERSON_ACCOUNT_SEAL_DOMAIN = "outer.fleet-person-account-seal.v1"
export const PERSON_ACCOUNT_RECORD_VERSIONS: ReadonlyArray<string> = [
  PERSON_ACCOUNT_GRANT_VERSION,
  PERSON_ACCOUNT_ENVELOPE_VERSION,
  PERSON_ACCOUNT_RECEIPT_VERSION,
]
const AccountReference = Schema.NonEmptyString.check(Schema.isMaxLength(256))
const AccountVersion = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const PersonAccountIdentity = {
  owner: ContextIdentityRefSchema,
  accountId: AccountReference,
  accountVersion: AccountVersion,
  revocationGeneration: Generation,
}

export const FleetPersonAccountGrantSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PERSON_ACCOUNT_GRANT_VERSION),
  ...PersonAccountIdentity,
  previousFactId: Schema.NullOr(Digest),
  status: Schema.Literals(["active", "revoked"]),
  issuer: ComputerIdentityRefSchema,
  issuerCertificateFingerprint: Digest,
  recipients: Schema.Array(FleetCredentialRecipientRefSchema).check(
    Schema.isMaxLength(32),
    Schema.makeFilter((values) =>
      values.every(
        (value, index) =>
          index === 0 ||
          values[index - 1]!.computer.computerId < value.computer.computerId,
      )
        ? undefined
        : "Recipients must be exact, unique and ordered.",
    ),
  ),
  ...Lifetime,
})
  .annotate({
    description:
      "One generation of a person's plugin account, naming the person's computers it is sealed to. A revoked generation removes the account everywhere and is sealed to no one.",
  })
  .check(
    Schema.makeFilter(lifetime),
    Schema.makeFilter((value) =>
      (value.revocationGeneration === 1) === (value.previousFactId === null)
        ? undefined
        : "Account generations require their exact predecessor.",
    ),
    Schema.makeFilter((value) =>
      (value.status === "revoked") === (value.recipients.length === 0)
        ? undefined
        : "An active generation is sealed to the person's computers and a revoked one to none.",
    ),
  )
export type FleetPersonAccountGrant = Schema.Schema.Type<
  typeof FleetPersonAccountGrantSchema
>

export const FleetPersonAccountEnvelopeHeaderSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PERSON_ACCOUNT_ENVELOPE_VERSION),
  ...PersonAccountIdentity,
  grantFactId: Digest,
  recipient: FleetCredentialRecipientRefSchema,
  issuer: ComputerIdentityRefSchema,
  suite: Schema.Literal("X25519-HKDF-SHA256-AES-256-GCM.v1"),
  ...Lifetime,
}).check(Schema.makeFilter(lifetime))
export const FleetPersonAccountEnvelopeSchema = Schema.Struct({
  header: FleetPersonAccountEnvelopeHeaderSchema,
  parameters: Schema.Struct({
    destinationKeyFingerprint: Digest,
    ephemeralPublicKeySpkiBase64Url: Base64.check(Schema.isMaxLength(128)),
    saltBase64Url: Base64.check(Schema.isMaxLength(64)),
    ivBase64Url: Base64.check(Schema.isMaxLength(32)),
  }),
  ciphertext: Schema.Struct({
    ciphertextBase64Url: Base64.check(Schema.isMaxLength(32768)),
    authTagBase64Url: Base64.check(Schema.isMaxLength(32)),
  }),
})
  .annotate({
    description:
      "One generation of a person's plugin account sealed to one of the person's computers' recipient keys; only that computer opens it.",
  })
  .check(
    Schema.makeFilter((value) =>
      value.parameters.destinationKeyFingerprint ===
      value.header.recipient.keyFingerprint
        ? undefined
        : "The envelope requires the authenticated recipient encryption key.",
    ),
  )
export type FleetPersonAccountEnvelope = Schema.Schema.Type<
  typeof FleetPersonAccountEnvelopeSchema
>

export const FleetPersonAccountReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PERSON_ACCOUNT_RECEIPT_VERSION),
  ...PersonAccountIdentity,
  grantFactId: Digest,
  issuer: ComputerIdentityRefSchema,
  installedEnvelopeFactId: Schema.NullOr(Digest),
  ...Lifetime,
})
  .annotate({
    description:
      "A computer of the person took one generation of a plugin account: it installed the envelope it names, or holds the account itself, or set the generation aside for a smaller twin.",
  })
  .check(Schema.makeFilter(lifetime))
export type FleetPersonAccountReceipt = Schema.Schema.Type<
  typeof FleetPersonAccountReceiptSchema
>

export const FleetPersonAccountRecordSchema = Schema.Union([
  FleetPersonAccountGrantSchema,
  FleetPersonAccountEnvelopeSchema,
  FleetPersonAccountReceiptSchema,
])
export type FleetPersonAccountRecord = Schema.Schema.Type<
  typeof FleetPersonAccountRecordSchema
>
