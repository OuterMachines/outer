import { Schema } from "effect"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "./common.js"

export const SPACE_REGISTRATION_SCHEMA_VERSION =
  "space-registration.v1" as const

export const SpaceRevisionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
)
export const SpaceLawRevisionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
export const SpaceTimestampSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "Expected a canonical UTC ISO instant."
  }),
)

export const SpaceIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceId"),
)
export type SpaceId = Schema.Schema.Type<typeof SpaceIdSchema>

export const SpaceRefSchema = Schema.Struct({
  spaceId: SpaceIdSchema,
}).annotate({ identifier: "SpaceRef" })
export type SpaceRef = Schema.Schema.Type<typeof SpaceRefSchema>

export const SpaceRegistrationIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceRegistrationId"),
)
export const SpaceRegistrationStatusSchema = Schema.Literals([
  "active",
  "revoked",
])
export const SpaceEvidenceVisibilitySchema = Schema.Literals([
  "private",
  "task",
  "space",
  "shared",
  "administrator",
])

export const SpaceRegistrationEnvelope = {
  schemaVersion: Schema.Literal(SPACE_REGISTRATION_SCHEMA_VERSION),
  registrationId: SpaceRegistrationIdSchema,
  destination: SpaceRefSchema,
  custody: SpaceRefSchema,
  revision: SpaceRevisionSchema,
  visibility: SpaceEvidenceVisibilitySchema,
  status: SpaceRegistrationStatusSchema,
  createdAt: SpaceTimestampSchema,
  updatedAt: SpaceTimestampSchema,
  revokedAt: Schema.NullOr(SpaceTimestampSchema),
} as const

export const FolderRegistrationSourceStampSchema = Schema.Struct({
  family: Schema.Literal("folder"),
  folderFamily: Schema.Literal("materializable_file_tree"),
  mentionHandle: GatewayNonEmptyStringSchema,
  sourceSpaceId: SpaceIdSchema,
  folderId: GatewayNonEmptyStringSchema,
  folderGeneration: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  kindId: GatewayNonEmptyStringSchema,
  descriptorSchemaVersion: GatewayNonEmptyStringSchema,
  descriptorFingerprint: GatewayContentAddressSchema,
  folderVersionId: Schema.NullOr(GatewayNonEmptyStringSchema),
  custodyId: Schema.NullOr(GatewayNonEmptyStringSchema),
  providerId: GatewayNonEmptyStringSchema,
  providerProtocolVersion: GatewayNonEmptyStringSchema,
  providerArtifactFingerprint: GatewayContentAddressSchema,
  providerRefFormatVersion: GatewayNonEmptyStringSchema,
  providerRefDigest: Schema.NullOr(GatewayContentAddressSchema),
  providerAttestationDigest: Schema.NullOr(GatewayContentAddressSchema),
  versionPolicy: Schema.Literals(["exact_version", "head_at_registration"]),
  grantReceiptId: GatewayNonEmptyStringSchema,
  approvalReceiptId: GatewayNonEmptyStringSchema,
  expiresAt: Schema.NullOr(SpaceTimestampSchema),
  revocationReceiptId: Schema.NullOr(GatewayNonEmptyStringSchema),
  fingerprint: GatewayContentAddressSchema,
}).check(
  Schema.makeFilter((source) =>
    source.folderVersionId !== null &&
    source.custodyId !== null &&
    source.providerRefDigest !== null &&
    source.providerAttestationDigest !== null
      ? undefined
      : "Folder source stamps require exact version, custody, provider reference, and attestation digests.",
  ),
)

function registrationLifecycleIssue(registration: {
  readonly updatedAt: string
  readonly createdAt: string
  readonly status: "active" | "revoked"
  readonly revokedAt: string | null
}) {
  if (registration.updatedAt < registration.createdAt) {
    return "Space registration update cannot precede creation."
  }
  if (
    (registration.status === "revoked") !==
    (registration.revokedAt !== null)
  ) {
    return "Revoked space registration requires exactly one revocation instant."
  }
  return registration.revokedAt !== null &&
    registration.revokedAt < registration.createdAt
    ? "Space registration revocation cannot precede creation."
    : undefined
}

export const FolderSpaceRegistrationSchema = Schema.Struct({
  ...SpaceRegistrationEnvelope,
  source: FolderRegistrationSourceStampSchema,
}).check(
  Schema.makeFilter((registration) => {
    const lifecycleIssue = registrationLifecycleIssue(registration)
    if (lifecycleIssue !== undefined) return lifecycleIssue
    if (registration.source.sourceSpaceId !== registration.custody.spaceId) {
      return "Folder registration source and custody space must agree."
    }
    if (
      registration.source.expiresAt !== null &&
      registration.source.expiresAt <= registration.createdAt
    ) {
      return "Folder registration expiry must follow creation."
    }
    return (registration.status === "revoked") !==
      (registration.source.revocationReceiptId !== null)
      ? "Folder registration revocation requires exactly one revocation receipt."
      : undefined
  }),
)
export type FolderSpaceRegistration = Schema.Schema.Type<
  typeof FolderSpaceRegistrationSchema
>
