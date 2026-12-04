import { FleetSpaceCredentialPolicySchema } from "@outer/gate/contracts/fleet-replication-law"
import { Schema } from "effect"
import { FleetOwnerRefSchema } from "@outer/gate/contracts/fleet-fact"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { FleetCredentialRecipientRefSchema } from "@outer/gate/contracts/fleet-space-credential-custody"
import { PasswordCustodySubjectSchema } from "@outer/gate/contracts/passwords"
import { SecretNameSchema } from "@outer/gate/contracts/account-settings"

export const FLEET_SPACE_CREDENTIAL_ATTEMPT_SCHEMA_VERSION =
  "fleet-space-credential-attempt.v1" as const

export const SPACE_CREDENTIAL_GRANT_VERSION = "fleet-space-credential-grant.v2"
export const SPACE_CREDENTIAL_ENVELOPE_VERSION =
  "fleet-space-credential-envelope.v2"
export const SPACE_CREDENTIAL_RECEIPT_VERSION =
  "fleet-space-credential-receipt.v1"
export const SPACE_CREDENTIAL_SEAL_DOMAIN =
  "outer.fleet-space-credential-seal.v2"
const Reference = Schema.NonEmptyString.check(Schema.isMaxLength(256))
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
    : "Credential authority requires a bounded positive lifetime."
const ordered = <A>(entries: ReadonlyArray<A>, key: (entry: A) => string) =>
  entries.every(
    (entry, index) => index === 0 || key(entries[index - 1]!) < key(entry),
  )

export const FleetSpaceProviderCredentialSubjectSchema = Schema.Struct({
  providerId: Reference,
  kind: Schema.Literals(["api_key", "oauth"]),
  repositories: Schema.Array(Reference).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
    Schema.makeFilter((values) =>
      ordered(values, (value) => value)
        ? undefined
        : "Repository identities must be exact, unique and ordered.",
    ),
  ),
  audiences: Schema.Array(Reference).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
    Schema.makeFilter((values) =>
      ordered(values, (value) => value)
        ? undefined
        : "Audiences must be exact, unique and ordered.",
    ),
  ),
})
export const FleetSpaceSecretSubjectSchema = Schema.Struct({
  kind: Schema.Literal("secret"),
  name: SecretNameSchema,
}).annotate({
  description:
    "A secret a settings file names, such as an MCP server's token or a plugin's bot token, held in the Space's custody under its name.",
})
export const FleetSpaceCredentialSubjectSchema = Schema.Union([
  FleetSpaceProviderCredentialSubjectSchema,
  PasswordCustodySubjectSchema,
  FleetSpaceSecretSubjectSchema,
])
const Identity = {
  owner: FleetOwnerRefSchema,
  spaceId: Reference,
  credentialId: Reference,
  credentialVersion: Generation,
  revocationGeneration: Generation,
}
export const FleetSpaceCredentialRefSchema = Schema.Struct({
  kind: Schema.Literal("space_credential_ref"),
  ...Identity,
  grantFactId: Digest,
})
export type FleetSpaceCredentialRef = Schema.Schema.Type<
  typeof FleetSpaceCredentialRefSchema
>
export const FleetSpaceCredentialGrantV2Schema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_CREDENTIAL_GRANT_VERSION),
  ...Identity,
  previousFactId: Schema.NullOr(Digest),
  status: Schema.Literals(["active", "revoked"]),
  subject: FleetSpaceCredentialSubjectSchema,
  policyRevision: Generation,
  policyDigest: Digest,
  lawFrontierDigest: Digest,
  issuer: ComputerIdentityRefSchema,
  issuerCertificateFrontierId: Digest,
  issuerCertificateFingerprint: Digest,
  recipients: Schema.Array(FleetCredentialRecipientRefSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
    Schema.makeFilter((values) =>
      ordered(values, (value) => value.computer.computerId)
        ? undefined
        : "Recipients must be exact, unique and ordered.",
    ),
  ),
  durability: FleetSpaceCredentialPolicySchema,
  providerRevocation: Schema.Literals([
    "not_requested",
    "requested",
    "observed",
  ]),
  ...Lifetime,
}).check(
  Schema.makeFilter(lifetime),
  Schema.makeFilter((value) =>
    (value.revocationGeneration === 1) === (value.previousFactId === null)
      ? undefined
      : "Credential generation requires its exact predecessor.",
  ),
  Schema.makeFilter((value) =>
    value.recipients.some(
      (recipient) =>
        recipient.computer.computerId ===
        value.durability.hostedAnchor.computerId,
    )
      ? undefined
      : "The enrolled hosted anchor requires its own envelope.",
  ),
)
export type FleetSpaceCredentialGrantV2 = Schema.Schema.Type<
  typeof FleetSpaceCredentialGrantV2Schema
>

export const FleetSpaceCredentialEnvelopeV2HeaderSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_CREDENTIAL_ENVELOPE_VERSION),
  ...Identity,
  grantFactId: Digest,
  recipient: FleetCredentialRecipientRefSchema,
  issuer: ComputerIdentityRefSchema,
  suite: Schema.Literal("X25519-HKDF-SHA256-AES-256-GCM.v1"),
  ...Lifetime,
}).check(Schema.makeFilter(lifetime))
export const FleetSpaceCredentialEnvelopeV2Schema = Schema.Struct({
  header: FleetSpaceCredentialEnvelopeV2HeaderSchema,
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
}).check(
  Schema.makeFilter((value) =>
    value.parameters.destinationKeyFingerprint ===
    value.header.recipient.keyFingerprint
      ? undefined
      : "The envelope requires the authenticated recipient encryption key.",
  ),
)
export type FleetSpaceCredentialEnvelopeV2 = Schema.Schema.Type<
  typeof FleetSpaceCredentialEnvelopeV2Schema
>

export const FleetSpaceCredentialReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_CREDENTIAL_RECEIPT_VERSION),
  ...Identity,
  grantFactId: Digest,
  issuer: ComputerIdentityRefSchema,
  envelopeFactIds: Schema.Array(Digest).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
    Schema.makeFilter((values) =>
      ordered(values, (value) => value)
        ? undefined
        : "A custody receipt names exact ordered retained envelopes.",
    ),
  ),
  installedEnvelopeFactId: Schema.NullOr(Digest),
  ...Lifetime,
}).check(
  Schema.makeFilter(lifetime),
  Schema.makeFilter((value) =>
    value.installedEnvelopeFactId === null ||
    value.envelopeFactIds.includes(value.installedEnvelopeFactId)
      ? undefined
      : "Installation requires retained ciphertext.",
  ),
)
export type FleetSpaceCredentialReceipt = Schema.Schema.Type<
  typeof FleetSpaceCredentialReceiptSchema
>
export const FleetSpaceCredentialRecordSchema = Schema.Union([
  FleetSpaceCredentialGrantV2Schema,
  FleetSpaceCredentialEnvelopeV2Schema,
  FleetSpaceCredentialReceiptSchema,
])
export const FleetSpaceCredentialAttemptBindingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_SPACE_CREDENTIAL_ATTEMPT_SCHEMA_VERSION),
  ...Identity,
  grantFactId: Digest,
  taskId: Reference,
  attemptId: Reference,
  egressAttemptId: Reference,
  cellId: Reference,
  repository: Reference,
  audience: Reference,
  ...Lifetime,
}).check(Schema.makeFilter(lifetime))
export type FleetSpaceCredentialAttemptBinding = Schema.Schema.Type<
  typeof FleetSpaceCredentialAttemptBindingSchema
>
