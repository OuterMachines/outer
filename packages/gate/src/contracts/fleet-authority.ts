import { AttemptApiGrantSchema } from "@outer/gate/contracts/attempt-api-grant"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { AppScopeSchema } from "./app-scope.js"
import {
  type ContextPublicKey,
  ContextIdentityRefSchema,
  FLEET_AUTHORITY_CLOCK_SKEW_MS,
} from "@outer/gate/contracts/context-identity"
import { GatewayRegistryDetachedSignatureSchema } from "@outer/gate/contracts/gateway-identity-registry"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { FleetCertifiedComputerAuthorIdentitySchema } from "@outer/gate/contracts/fleet-roster"
import {
  FleetEd25519Verifier,
  type FleetEd25519VerifierRuntime,
} from "@outer/gate/contracts/fleet-fact"
import {
  OuterSchemaVersionError,
  decodeUnknownEffectWithVersionGuard,
  decodeUnknownSyncWithVersionGuard,
} from "@outer/gate/contracts/schema-version"
import { TargetShareSpaceRefSchema } from "@outer/gate/contracts/target-share"
import { Effect, Result, Schema } from "effect"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"

export const FLEET_DEVICE_PUBLIC_KEY_SCHEMA_VERSION =
  "fleet-device-grant.v2" as const
export const FLEET_APP_GRANT_PAYLOAD_SCHEMA_VERSION =
  "fleet-device-grant.v2" as const
export const SIGNED_FLEET_APP_GRANT_SCHEMA_VERSION =
  "fleet-device-grant.v2" as const
export const FLEET_DEVICE_REQUEST_PROOF_PAYLOAD_SCHEMA_VERSION =
  "fleet-request-proof.v2" as const
export const SIGNED_FLEET_DEVICE_REQUEST_PROOF_SCHEMA_VERSION =
  "fleet-request-proof.v2" as const
export const MANAGED_WORKLOAD_CREDENTIAL_PAYLOAD_SCHEMA_VERSION =
  "gateway-managed-workload.v3" as const
export const SIGNED_MANAGED_WORKLOAD_CREDENTIAL_SCHEMA_VERSION =
  "gateway-managed-workload.v3" as const
export const FLEET_COMPUTER_LOCAL_SESSION_PAYLOAD_SCHEMA_VERSION =
  "fleet-device-session.v3" as const
export const SIGNED_FLEET_COMPUTER_LOCAL_SESSION_SCHEMA_VERSION =
  "fleet-device-session.v3" as const
export const MANAGED_WORKLOAD_SESSION_PAYLOAD_SCHEMA_VERSION =
  "gateway-managed-session.v3" as const
export const SIGNED_MANAGED_WORKLOAD_SESSION_SCHEMA_VERSION =
  "gateway-managed-session.v3" as const
export const FLEET_DEVICE_AUTHORIZATION_RESULT_SCHEMA_VERSION =
  "fleet-request-proof.v2" as const
export const MANAGED_WORKLOAD_AUTHORIZATION_RESULT_SCHEMA_VERSION =
  "gateway-managed-workload.v2" as const

export const FLEET_APP_GRANT_SIGNATURE_DOMAIN =
  "outer.fleet-device-grant.signature.v2" as const
export const FLEET_DEVICE_REQUEST_PROOF_SIGNATURE_DOMAIN =
  "outer.fleet-request-proof.signature.v2" as const
export const MANAGED_WORKLOAD_CREDENTIAL_SIGNATURE_DOMAIN =
  "outer.gateway-managed-workload.signature.v3" as const
export const FLEET_COMPUTER_LOCAL_SESSION_SIGNATURE_DOMAIN =
  "outer.fleet-device-session.signature.v3" as const
export const MANAGED_WORKLOAD_SESSION_SIGNATURE_DOMAIN =
  "outer.gateway-managed-session.signature.v3" as const

export const FLEET_APP_GRANT_MAXIMUM_LIFETIME_MS = 30 * 24 * 60 * 60 * 1_000
export const FLEET_APP_GRANT_REFRESH_LEAD_MS = 7 * 24 * 60 * 60 * 1_000
export const FLEET_DEVICE_REQUEST_PROOF_MAXIMUM_LIFETIME_MS = 120_000
export const FLEET_DEVICE_REQUEST_PROOF_MAXIMUM_AGE_MS = 120_000
export const FLEET_DEVICE_REQUEST_PROOF_FUTURE_SKEW_MS = 120_000
export const FLEET_DEVICE_PROOF_NONCE_REPLAY_RETENTION_MS = 10 * 60 * 1_000
export const FLEET_DEVICE_PROOF_MAXIMUM_REMEMBERED_NONCES = 65_536
export const MANAGED_WORKLOAD_CREDENTIAL_MAXIMUM_LIFETIME_MS =
  24 * 60 * 60 * 1_000
export const MANAGED_WORKLOAD_CREDENTIAL_ROTATION_LEAD_MS = 12 * 60 * 60 * 1_000
export const FLEET_COMPUTER_LOCAL_SESSION_MAXIMUM_LIFETIME_MS = 15 * 60 * 1_000
export const MANAGED_WORKLOAD_SESSION_MAXIMUM_LIFETIME_MS = 15 * 60 * 1_000

const NonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const Ed25519PublicKeySchema = Schema.String.check(
  Schema.isPattern(/^u[A-Za-z0-9_-]{16,512}$/u),
)
const HttpMethodSchema = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Z0-9-]{0,31}$/u),
)
const CanonicalOperationSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-zA-Z0-9]*(?:[._:-][a-zA-Z0-9]+)*$/u),
  Schema.isMaxLength(160),
)
const CanonicalAbsolutePathSchema = Schema.String.check(
  Schema.isPattern(/^\/(?:[^\0?#]*)$/u),
  Schema.isMaxLength(2_048),
)

export const FleetCertifiedAuthorFenceSchema = Schema.Struct({
  lawFrontierDigest: Sha256Schema,
  certifiedAuthor: FleetCertifiedComputerAuthorIdentitySchema,
})
export type FleetCertifiedAuthorFence = Schema.Schema.Type<
  typeof FleetCertifiedAuthorFenceSchema
>

function certifiedAuthorFenceIssue(input: {
  readonly fence: FleetCertifiedAuthorFence
  readonly issuerComputerId: string
  readonly issuerComputerKeyId: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly contextIdentityId?: string
}): string | undefined {
  const identity = input.fence.certifiedAuthor
  if (
    identity.author.computer.computerId !== input.issuerComputerId ||
    identity.signingKey.keyId !== input.issuerComputerKeyId ||
    identity.issuedAt > input.issuedAt ||
    identity.expiresAt < input.expiresAt ||
    identity.revokedAt !== null ||
    identity.signingKey.status !== "active"
  ) {
    return "Fleet authority must bind one active certified computer author for the exact issuer and interval."
  }
  if (
    identity.author.owner.kind !== "context_identity" ||
    (input.contextIdentityId !== undefined &&
      identity.author.owner.contextIdentityId !== input.contextIdentityId)
  ) {
    return "Fleet authority must bind its certified computer author to the exact admitted Context."
  }
  return undefined
}

function orderedUnique(values: ReadonlyArray<string>): boolean {
  for (let index = 1; index < values.length; index += 1) {
    const previous = values[index - 1]
    const current = values[index]
    if (
      previous === undefined ||
      current === undefined ||
      previous >= current
    ) {
      return false
    }
  }
  return true
}

const CanonicalAppScopesSchema = Schema.Array(AppScopeSchema).check(
  Schema.isMinLength(1),
  Schema.makeFilter((scopes) =>
    orderedUnique(scopes)
      ? undefined
      : "Fleet authority scopes must be unique and lexically ordered.",
  ),
)

const CanonicalApprovedSpacesSchema = Schema.Array(
  TargetShareSpaceRefSchema,
).check(
  Schema.makeFilter((spaces) => {
    const ids = spaces.map(({ spaceId }) => spaceId)
    return orderedUnique(ids)
      ? undefined
      : "Fleet authority Space refs must be unique and lexically ordered."
  }),
)

const EverySpaceSchema = Schema.optionalKey(Schema.Literal(true)).annotate({
  description:
    "Reaches every Space of the person, including Spaces made after the grant. Its approvedSpaces is then empty.",
})

export function fleetReachesSpace(
  reach: {
    readonly everySpace?: true
    readonly approvedSpaces: ReadonlyArray<
      Schema.Schema.Type<typeof TargetShareSpaceRefSchema>
    >
  },
  target: Schema.Schema.Type<typeof TargetShareSpaceRefSchema> | null,
): boolean {
  return (
    reach.everySpace === true || includesSpace(reach.approvedSpaces, target)
  )
}

const DevicePrivateKeyLocationSchema = Schema.Struct({
  kind: Schema.Literal("device_private_key"),
  storage: Schema.Literal("platform_credential_store"),
  portability: Schema.Literal("proof_only"),
  exportability: Schema.Literal("non_exportable"),
})
const FleetAppGrantLocationSchema = Schema.Struct({
  kind: Schema.Literal("fleet_app_grant"),
  storage: Schema.Literal("device_public_certificate_store"),
  portability: Schema.Literal("fleet_certificate"),
})
const ComputerTransportCredentialLocationSchema = Schema.Struct({
  kind: Schema.Literal("computer_transport_credential"),
  storage: Schema.Literal("computer_pair_secret_store"),
  portability: Schema.Literal("paired_computer_transport_only"),
  localComputer: ComputerIdentityRefSchema,
  peerComputer: ComputerIdentityRefSchema,
}).check(
  Schema.makeFilter((location) =>
    location.localComputer.computerId === location.peerComputer.computerId
      ? "A computer transport credential must bind two distinct computers."
      : undefined,
  ),
)
const ComputerLocalSessionLocationSchema = Schema.Struct({
  kind: Schema.Literal("computer_local_session"),
  storage: Schema.Literal("issuer_computer_memory"),
  portability: Schema.Literal("issuer_computer_only"),
  issuerComputer: ComputerIdentityRefSchema,
})
const ManagedWorkloadCredentialLocationSchema = Schema.Struct({
  kind: Schema.Literal("managed_workload_credential"),
  storage: Schema.Literal("issuer_computer_secret_store"),
  portability: Schema.Literal("issuer_computer_only"),
  issuerComputer: ComputerIdentityRefSchema,
})

export const FleetCredentialLocationSchema = Schema.Union([
  DevicePrivateKeyLocationSchema,
  FleetAppGrantLocationSchema,
  ComputerTransportCredentialLocationSchema,
  ComputerLocalSessionLocationSchema,
  ManagedWorkloadCredentialLocationSchema,
])
export type FleetCredentialLocation = Schema.Schema.Type<
  typeof FleetCredentialLocationSchema
>

export const FleetDevicePublicKeySchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_DEVICE_PUBLIC_KEY_SCHEMA_VERSION),
  deviceId: NonEmptyStringSchema,
  keyId: NonEmptyStringSchema,
  algorithm: Schema.Literal("Ed25519"),
  publicKeyMultibase: Ed25519PublicKeySchema,
  generation: PositiveIntegerSchema,
  privateKeyLocation: DevicePrivateKeyLocationSchema,
  createdAt: SpaceTimestampSchema,
})
export type FleetDevicePublicKey = Schema.Schema.Type<
  typeof FleetDevicePublicKeySchema
>

export function fleetDevicePublicKeysEqual(
  left: FleetDevicePublicKey,
  right: FleetDevicePublicKey,
): boolean {
  return (
    left.schemaVersion === right.schemaVersion &&
    left.deviceId === right.deviceId &&
    left.keyId === right.keyId &&
    left.algorithm === right.algorithm &&
    left.publicKeyMultibase === right.publicKeyMultibase &&
    left.generation === right.generation &&
    left.privateKeyLocation.kind === right.privateKeyLocation.kind &&
    left.privateKeyLocation.storage === right.privateKeyLocation.storage &&
    left.privateKeyLocation.portability ===
      right.privateKeyLocation.portability &&
    left.privateKeyLocation.exportability ===
      right.privateKeyLocation.exportability &&
    left.createdAt === right.createdAt
  )
}

function validityIssue(input: {
  readonly issuedAt: string
  readonly expiresAt: string
  readonly maximumLifetimeMs: number
  readonly label: string
}): string | undefined {
  const issuedAt = Date.parse(input.issuedAt)
  const expiresAt = Date.parse(input.expiresAt)
  if (expiresAt <= issuedAt) return `${input.label} must expire after issuance.`
  return expiresAt - issuedAt > input.maximumLifetimeMs
    ? `${input.label} exceeds its fixed maximum lifetime.`
    : undefined
}

export const FleetAppGrantPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_APP_GRANT_PAYLOAD_SCHEMA_VERSION),
  grantId: NonEmptyStringSchema,
  context: ContextIdentityRefSchema,
  appId: NonEmptyStringSchema,
  appConnectionId: NonEmptyStringSchema,
  devicePublicKey: FleetDevicePublicKeySchema,
  scopes: CanonicalAppScopesSchema,
  approvedSpaces: CanonicalApprovedSpacesSchema,
  everySpace: EverySpaceSchema,
  grantGeneration: PositiveIntegerSchema,
  revocationRevision: NonNegativeIntegerSchema,
  issuerSigningKeyId: NonEmptyStringSchema,
  credentialLocation: FleetAppGrantLocationSchema,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((grant) =>
    validityIssue({
      issuedAt: grant.issuedAt,
      expiresAt: grant.expiresAt,
      maximumLifetimeMs: FLEET_APP_GRANT_MAXIMUM_LIFETIME_MS,
      label: "A fleet app grant",
    }),
  ),
)
export type FleetAppGrantPayload = Schema.Schema.Type<
  typeof FleetAppGrantPayloadSchema
>

export const SignedFleetAppGrantSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SIGNED_FLEET_APP_GRANT_SCHEMA_VERSION),
  payload: FleetAppGrantPayloadSchema,
  payloadDigest: Sha256Schema,
  signature: GatewayRegistryDetachedSignatureSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .check(
    Schema.makeFilter((grant) =>
      grant.signature.signedPayloadSha256 === grant.payloadDigest
        ? undefined
        : "Fleet app grant signature digest must equal its payload digest.",
    ),
  )
export type SignedFleetAppGrant = Schema.Schema.Type<
  typeof SignedFleetAppGrantSchema
>

export const FleetDeviceRequestProofPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_DEVICE_REQUEST_PROOF_PAYLOAD_SCHEMA_VERSION,
  ),
  proofId: NonEmptyStringSchema,
  context: ContextIdentityRefSchema,
  grantId: NonEmptyStringSchema,
  grantGeneration: PositiveIntegerSchema,
  deviceId: NonEmptyStringSchema,
  deviceKeyId: NonEmptyStringSchema,
  method: HttpMethodSchema,
  operation: CanonicalOperationSchema,
  path: CanonicalAbsolutePathSchema,
  bodyDigest: Sha256Schema,
  ingressId: Schema.NullOr(NonEmptyStringSchema),
  idempotencyKey: Schema.NullOr(NonEmptyStringSchema),
  requiredScope: AppScopeSchema,
  targetSpace: Schema.NullOr(TargetShareSpaceRefSchema),
  entryComputer: ComputerIdentityRefSchema,
  nonce: NonEmptyStringSchema,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((proof) => {
    const issue = validityIssue({
      issuedAt: proof.issuedAt,
      expiresAt: proof.expiresAt,
      maximumLifetimeMs: FLEET_DEVICE_REQUEST_PROOF_MAXIMUM_LIFETIME_MS,
      label: "A fleet device request proof",
    })
    if (issue !== undefined) return issue
    return proof.ingressId !== null && proof.idempotencyKey === null
      ? "An ingress-bound device proof must also bind its idempotency identity."
      : undefined
  }),
)
export type FleetDeviceRequestProofPayload = Schema.Schema.Type<
  typeof FleetDeviceRequestProofPayloadSchema
>

export const SignedFleetDeviceRequestProofSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    SIGNED_FLEET_DEVICE_REQUEST_PROOF_SCHEMA_VERSION,
  ),
  payload: FleetDeviceRequestProofPayloadSchema,
  payloadDigest: Sha256Schema,
  signature: GatewayRegistryDetachedSignatureSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .check(
    Schema.makeFilter((proof) =>
      proof.signature.signedPayloadSha256 === proof.payloadDigest
        ? undefined
        : "Fleet device proof signature digest must equal its payload digest.",
    ),
  )
export type SignedFleetDeviceRequestProof = Schema.Schema.Type<
  typeof SignedFleetDeviceRequestProofSchema
>

export const ManagedWorkloadCredentialPayloadSchema = Schema.Struct({
  apiGrant: Schema.optional(AttemptApiGrantSchema),
  schemaVersion: Schema.Literal(
    MANAGED_WORKLOAD_CREDENTIAL_PAYLOAD_SCHEMA_VERSION,
  ),
  credentialId: NonEmptyStringSchema,
  issuerComputer: ComputerIdentityRefSchema,
  issuerComputerKeyId: NonEmptyStringSchema,
  certifiedAuthorFence: FleetCertifiedAuthorFenceSchema,
  appId: NonEmptyStringSchema,
  appConnectionId: NonEmptyStringSchema,
  connectionGeneration: PositiveIntegerSchema,
  runtimeInstanceId: NonEmptyStringSchema,
  runtimeGeneration: PositiveIntegerSchema,
  scopes: CanonicalAppScopesSchema,
  approvedSpaces: CanonicalApprovedSpacesSchema,
  credentialGeneration: PositiveIntegerSchema,
  rotationGeneration: PositiveIntegerSchema,
  revocationRevision: NonNegativeIntegerSchema,
  credentialLocation: ManagedWorkloadCredentialLocationSchema,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((credential) => {
    const grant = credential.apiGrant
    if (
      grant &&
      (credential.appId !== "gateway-attempt-api" ||
        credential.appConnectionId !== `attempt-api:${grant.attemptId}` ||
        credential.issuerComputer.computerId !==
          grant.audience.computer.computerId ||
        credential.runtimeInstanceId !== grant.place.placeId ||
        credential.runtimeGeneration !== grant.place.generation ||
        credential.connectionGeneration !== grant.place.generation ||
        credential.issuedAt < grant.issuedAt ||
        credential.expiresAt > grant.expiresAt ||
        credential.scopes.length !== 1 ||
        credential.scopes[0] !== "task.observe" ||
        credential.approvedSpaces.length !== 1 ||
        credential.approvedSpaces[0]?.spaceId !== grant.spaceId)
    )
      return "Managed Attempt credentials must preserve their exact committed API grant."
    if (
      credential.credentialLocation.issuerComputer.computerId !==
      credential.issuerComputer.computerId
    ) {
      return "A managed-workload credential must remain at its exact issuer computer."
    }
    const fenceIssue = certifiedAuthorFenceIssue({
      fence: credential.certifiedAuthorFence,
      issuerComputerId: credential.issuerComputer.computerId,
      issuerComputerKeyId: credential.issuerComputerKeyId,
      issuedAt: credential.issuedAt,
      expiresAt: credential.expiresAt,
    })
    if (fenceIssue) return fenceIssue
    return validityIssue({
      issuedAt: credential.issuedAt,
      expiresAt: credential.expiresAt,
      maximumLifetimeMs: MANAGED_WORKLOAD_CREDENTIAL_MAXIMUM_LIFETIME_MS,
      label: "A managed-workload credential",
    })
  }),
)
export type ManagedWorkloadCredentialPayload = Schema.Schema.Type<
  typeof ManagedWorkloadCredentialPayloadSchema
>

export const SignedManagedWorkloadCredentialSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    SIGNED_MANAGED_WORKLOAD_CREDENTIAL_SCHEMA_VERSION,
  ),
  payload: ManagedWorkloadCredentialPayloadSchema,
  payloadDigest: Sha256Schema,
  signature: GatewayRegistryDetachedSignatureSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .check(
    Schema.makeFilter((credential) =>
      credential.signature.signedPayloadSha256 === credential.payloadDigest
        ? undefined
        : "Managed-workload signature digest must equal its payload digest.",
    ),
  )
export type SignedManagedWorkloadCredential = Schema.Schema.Type<
  typeof SignedManagedWorkloadCredentialSchema
>

const SessionCommonFields = {
  issuerComputer: ComputerIdentityRefSchema,
  issuerComputerKeyId: NonEmptyStringSchema,
  certifiedAuthorFence: FleetCertifiedAuthorFenceSchema,
  transportClass: Schema.Literals(["http", "socket"]),
  sessionId: NonEmptyStringSchema,
  tokenDigest: Sha256Schema,
  scopes: CanonicalAppScopesSchema,
  approvedSpaces: CanonicalApprovedSpacesSchema,
  everySpace: EverySpaceSchema,
  sessionGeneration: PositiveIntegerSchema,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}

export const FleetComputerLocalSessionPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_COMPUTER_LOCAL_SESSION_PAYLOAD_SCHEMA_VERSION,
  ),
  principalKind: Schema.Literal("fleet_device"),
  ...SessionCommonFields,
  context: ContextIdentityRefSchema,
  appId: NonEmptyStringSchema,
  appConnectionId: NonEmptyStringSchema,
  grantId: NonEmptyStringSchema,
  grantGeneration: PositiveIntegerSchema,
  deviceId: NonEmptyStringSchema,
  deviceKeyId: NonEmptyStringSchema,
  grantPayloadDigest: Sha256Schema,
  admissionRevocationRevision: NonNegativeIntegerSchema,
  grant: SignedFleetAppGrantSchema,
  credentialLocation: ComputerLocalSessionLocationSchema,
}).check(
  Schema.makeFilter((session) => {
    if (
      session.credentialLocation.issuerComputer.computerId !==
      session.issuerComputer.computerId
    ) {
      return "A fleet device session must remain at its exact issuer computer."
    }
    const fenceIssue = certifiedAuthorFenceIssue({
      fence: session.certifiedAuthorFence,
      issuerComputerId: session.issuerComputer.computerId,
      issuerComputerKeyId: session.issuerComputerKeyId,
      issuedAt: session.issuedAt,
      expiresAt: session.expiresAt,
      contextIdentityId: session.context.contextIdentityId,
    })
    if (fenceIssue) return fenceIssue
    const grant = session.grant
    if (
      session.context.contextIdentityId !==
        grant.payload.context.contextIdentityId ||
      session.appId !== grant.payload.appId ||
      session.appConnectionId !== grant.payload.appConnectionId ||
      session.grantId !== grant.payload.grantId ||
      session.grantGeneration !== grant.payload.grantGeneration ||
      session.deviceId !== grant.payload.devicePublicKey.deviceId ||
      session.deviceKeyId !== grant.payload.devicePublicKey.keyId ||
      session.grantPayloadDigest !== grant.payloadDigest ||
      session.admissionRevocationRevision < grant.payload.revocationRevision ||
      session.scopes.some((scope) => !grant.payload.scopes.includes(scope)) ||
      (session.everySpace === true && grant.payload.everySpace !== true) ||
      (grant.payload.everySpace !== true &&
        session.approvedSpaces.some(
          ({ spaceId }) =>
            !grant.payload.approvedSpaces.some(
              (approved) => approved.spaceId === spaceId,
            ),
        )) ||
      session.expiresAt > grant.payload.expiresAt
    ) {
      return "A fleet device session must be an exact narrowing of its signed grant."
    }
    return validityIssue({
      issuedAt: session.issuedAt,
      expiresAt: session.expiresAt,
      maximumLifetimeMs: FLEET_COMPUTER_LOCAL_SESSION_MAXIMUM_LIFETIME_MS,
      label: "A fleet computer-local session",
    })
  }),
)
export type FleetComputerLocalSessionPayload = Schema.Schema.Type<
  typeof FleetComputerLocalSessionPayloadSchema
>

export const SignedFleetComputerLocalSessionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    SIGNED_FLEET_COMPUTER_LOCAL_SESSION_SCHEMA_VERSION,
  ),
  payload: FleetComputerLocalSessionPayloadSchema,
  payloadDigest: Sha256Schema,
  signature: GatewayRegistryDetachedSignatureSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .check(
    Schema.makeFilter((session) =>
      session.signature.signedPayloadSha256 === session.payloadDigest
        ? undefined
        : "Fleet computer-local session signature digest must equal its payload digest.",
    ),
  )
export type SignedFleetComputerLocalSession = Schema.Schema.Type<
  typeof SignedFleetComputerLocalSessionSchema
>

export const ManagedWorkloadSessionPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    MANAGED_WORKLOAD_SESSION_PAYLOAD_SCHEMA_VERSION,
  ),
  principalKind: Schema.Literal("managed_workload"),
  ...SessionCommonFields,
  appId: NonEmptyStringSchema,
  appConnectionId: NonEmptyStringSchema,
  connectionGeneration: PositiveIntegerSchema,
  runtimeInstanceId: NonEmptyStringSchema,
  runtimeGeneration: PositiveIntegerSchema,
  credentialId: NonEmptyStringSchema,
  credentialGeneration: PositiveIntegerSchema,
  credentialPayloadDigest: Sha256Schema,
  sourceRotationGeneration: PositiveIntegerSchema,
  admissionRevocationRevision: NonNegativeIntegerSchema,
  credential: SignedManagedWorkloadCredentialSchema,
  credentialLocation: ComputerLocalSessionLocationSchema,
}).check(
  Schema.makeFilter((session) => {
    if (
      session.credentialLocation.issuerComputer.computerId !==
      session.issuerComputer.computerId
    ) {
      return "A managed-workload session must remain at its exact issuer computer."
    }
    const fenceIssue = certifiedAuthorFenceIssue({
      fence: session.certifiedAuthorFence,
      issuerComputerId: session.issuerComputer.computerId,
      issuerComputerKeyId: session.issuerComputerKeyId,
      issuedAt: session.issuedAt,
      expiresAt: session.expiresAt,
    })
    if (fenceIssue) return fenceIssue
    const credential = session.credential
    if (
      session.issuerComputer.computerId !==
        credential.payload.issuerComputer.computerId ||
      session.appId !== credential.payload.appId ||
      session.appConnectionId !== credential.payload.appConnectionId ||
      session.connectionGeneration !==
        credential.payload.connectionGeneration ||
      session.runtimeInstanceId !== credential.payload.runtimeInstanceId ||
      session.runtimeGeneration !== credential.payload.runtimeGeneration ||
      session.credentialId !== credential.payload.credentialId ||
      session.credentialGeneration !==
        credential.payload.credentialGeneration ||
      session.credentialPayloadDigest !== credential.payloadDigest ||
      canonicalJson(session.certifiedAuthorFence) !==
        canonicalJson(credential.payload.certifiedAuthorFence) ||
      session.sourceRotationGeneration !==
        credential.payload.rotationGeneration ||
      session.admissionRevocationRevision <
        credential.payload.revocationRevision ||
      session.scopes.some(
        (scope) => !credential.payload.scopes.includes(scope),
      ) ||
      session.approvedSpaces.some(
        ({ spaceId }) =>
          !credential.payload.approvedSpaces.some(
            (approved) => approved.spaceId === spaceId,
          ),
      ) ||
      session.expiresAt > credential.payload.expiresAt
    ) {
      return "A managed-workload session must be an exact narrowing of its signed credential."
    }
    return validityIssue({
      issuedAt: session.issuedAt,
      expiresAt: session.expiresAt,
      maximumLifetimeMs: MANAGED_WORKLOAD_SESSION_MAXIMUM_LIFETIME_MS,
      label: "A managed-workload session",
    })
  }),
)
export type ManagedWorkloadSessionPayload = Schema.Schema.Type<
  typeof ManagedWorkloadSessionPayloadSchema
>

export const SignedManagedWorkloadSessionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SIGNED_MANAGED_WORKLOAD_SESSION_SCHEMA_VERSION),
  payload: ManagedWorkloadSessionPayloadSchema,
  payloadDigest: Sha256Schema,
  signature: GatewayRegistryDetachedSignatureSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .check(
    Schema.makeFilter((session) =>
      session.signature.signedPayloadSha256 === session.payloadDigest
        ? undefined
        : "Managed-workload session signature digest must equal its payload digest.",
    ),
  )
export type SignedManagedWorkloadSession = Schema.Schema.Type<
  typeof SignedManagedWorkloadSessionSchema
>

export type FleetAuthorityCryptoRuntime = FleetEd25519VerifierRuntime

const canonicalJson = sharedCanonicalJson

function signingBytes(
  domain: string,
  payload: GatewayUnknownValue,
): Uint8Array {
  return new TextEncoder().encode(canonicalJson({ domain, payload }))
}

export function fleetAppGrantSigningBytes(
  payload: FleetAppGrantPayload,
): Uint8Array {
  return signingBytes(FLEET_APP_GRANT_SIGNATURE_DOMAIN, payload)
}

export function fleetDeviceRequestProofSigningBytes(
  payload: FleetDeviceRequestProofPayload,
): Uint8Array {
  return signingBytes(FLEET_DEVICE_REQUEST_PROOF_SIGNATURE_DOMAIN, payload)
}

export function managedWorkloadCredentialSigningBytes(
  payload: ManagedWorkloadCredentialPayload,
): Uint8Array {
  return signingBytes(MANAGED_WORKLOAD_CREDENTIAL_SIGNATURE_DOMAIN, payload)
}

export function fleetComputerLocalSessionSigningBytes(
  payload: FleetComputerLocalSessionPayload,
): Uint8Array {
  return signingBytes(FLEET_COMPUTER_LOCAL_SESSION_SIGNATURE_DOMAIN, payload)
}

export function managedWorkloadSessionSigningBytes(
  payload: ManagedWorkloadSessionPayload,
): Uint8Array {
  return signingBytes(MANAGED_WORKLOAD_SESSION_SIGNATURE_DOMAIN, payload)
}

export function fleetAuthorityPayloadDigest(signingBytes: Uint8Array) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) => crypto.sha256(signingBytes)),
  )
}

export const FleetAuthorityVerificationErrorCodeSchema = Schema.Literals([
  "schema_invalid",
  "schema_version_unsupported",
  "wrong_context",
  "wrong_computer",
  "wrong_method",
  "wrong_operation",
  "wrong_path",
  "body_digest_mismatch",
  "ingress_identity_mismatch",
  "idempotency_identity_mismatch",
  "grant_mismatch",
  "grant_generation_downgrade",
  "device_key_mismatch",
  "signer_mismatch",
  "digest_mismatch",
  "signature_invalid",
  "not_yet_valid",
  "expired",
  "revoked",
  "replayed",
  "scope_denied",
  "space_denied",
  "app_mismatch",
  "connection_generation_mismatch",
  "runtime_generation_mismatch",
  "credential_generation_downgrade",
  "rotation_generation_downgrade",
  "session_unavailable",
  "transport_denied",
  "concurrent_replacement",
  "runtime_unavailable",
  "revocation_state_stale",
])
export type FleetAuthorityVerificationErrorCode = Schema.Schema.Type<
  typeof FleetAuthorityVerificationErrorCodeSchema
>

const FleetAuthorityVerificationErrorSchema = Schema.Struct({
  code: FleetAuthorityVerificationErrorCodeSchema,
  retryable: Schema.Boolean,
})

export const FleetDeviceAuthorizedPrincipalSchema = Schema.Struct({
  kind: Schema.Literal("fleet_device"),
  context: ContextIdentityRefSchema,
  appId: NonEmptyStringSchema,
  appConnectionId: NonEmptyStringSchema,
  grantId: NonEmptyStringSchema,
  grantGeneration: PositiveIntegerSchema,
  deviceId: NonEmptyStringSchema,
  deviceKeyId: NonEmptyStringSchema,
  entryComputer: ComputerIdentityRefSchema,
  scopes: CanonicalAppScopesSchema,
  approvedSpaces: CanonicalApprovedSpacesSchema,
  everySpace: EverySpaceSchema,
})
export type FleetDeviceAuthorizedPrincipal = Schema.Schema.Type<
  typeof FleetDeviceAuthorizedPrincipalSchema
>

export const FleetDeviceAuthorizationResultSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(
      FLEET_DEVICE_AUTHORIZATION_RESULT_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("authorized"),
    principal: FleetDeviceAuthorizedPrincipalSchema,
    grant: SignedFleetAppGrantSchema,
    proof: SignedFleetDeviceRequestProofSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(
      FLEET_DEVICE_AUTHORIZATION_RESULT_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("refused"),
    error: FleetAuthorityVerificationErrorSchema,
  }),
])
export type FleetDeviceAuthorizationResult = Schema.Schema.Type<
  typeof FleetDeviceAuthorizationResultSchema
>

export const ManagedWorkloadAuthorizedPrincipalSchema = Schema.Struct({
  kind: Schema.Literal("managed_workload"),
  issuerComputer: ComputerIdentityRefSchema,
  appId: NonEmptyStringSchema,
  appConnectionId: NonEmptyStringSchema,
  connectionGeneration: PositiveIntegerSchema,
  runtimeInstanceId: NonEmptyStringSchema,
  runtimeGeneration: PositiveIntegerSchema,
  credentialId: NonEmptyStringSchema,
  credentialGeneration: PositiveIntegerSchema,
  scopes: CanonicalAppScopesSchema,
  approvedSpaces: CanonicalApprovedSpacesSchema,
})
export type ManagedWorkloadAuthorizedPrincipal = Schema.Schema.Type<
  typeof ManagedWorkloadAuthorizedPrincipalSchema
>

export const ManagedWorkloadAuthorizationResultSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(
      MANAGED_WORKLOAD_AUTHORIZATION_RESULT_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("authorized"),
    principal: ManagedWorkloadAuthorizedPrincipalSchema,
    credential: SignedManagedWorkloadCredentialSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(
      MANAGED_WORKLOAD_AUTHORIZATION_RESULT_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("refused"),
    error: FleetAuthorityVerificationErrorSchema,
  }),
])
export type ManagedWorkloadAuthorizationResult = Schema.Schema.Type<
  typeof ManagedWorkloadAuthorizationResultSchema
>

function timeStatus(input: {
  readonly issuedAt: string
  readonly expiresAt: string
  readonly now: string
}): "invalid" | "not_yet_valid" | "expired" | "valid" {
  const issuedAt = Date.parse(input.issuedAt)
  const expiresAt = Date.parse(input.expiresAt)
  const now = Date.parse(input.now)
  if (![issuedAt, expiresAt, now].every(Number.isFinite)) return "invalid"
  if (issuedAt > now + FLEET_AUTHORITY_CLOCK_SKEW_MS) return "not_yet_valid"
  if (expiresAt <= now - FLEET_AUTHORITY_CLOCK_SKEW_MS) return "expired"
  return "valid"
}

function fleetDeviceProofTimeStatus(input: {
  readonly issuedAt: string
  readonly expiresAt: string
  readonly now: string
}): "invalid" | "not_yet_valid" | "expired" | "valid" {
  const issuedAt = Date.parse(input.issuedAt)
  const expiresAt = Date.parse(input.expiresAt)
  const now = Date.parse(input.now)
  if (![issuedAt, expiresAt, now].every(Number.isFinite)) return "invalid"
  if (issuedAt > now + FLEET_DEVICE_REQUEST_PROOF_FUTURE_SKEW_MS) {
    return "not_yet_valid"
  }
  if (
    now - issuedAt > FLEET_DEVICE_REQUEST_PROOF_MAXIMUM_AGE_MS ||
    expiresAt <= now
  ) {
    return "expired"
  }
  return "valid"
}

function includesSpace(
  spaces: ReadonlyArray<Schema.Schema.Type<typeof TargetShareSpaceRefSchema>>,
  target: Schema.Schema.Type<typeof TargetShareSpaceRefSchema> | null,
): boolean {
  return (
    target === null || spaces.some(({ spaceId }) => spaceId === target.spaceId)
  )
}

function deviceRefusal(
  code: FleetAuthorityVerificationErrorCode,
  retryable = false,
): FleetDeviceAuthorizationResult {
  return {
    schemaVersion: FLEET_DEVICE_AUTHORIZATION_RESULT_SCHEMA_VERSION,
    kind: "refused",
    error: { code, retryable },
  }
}

function decodeFailureCode(
  cause: GatewayUnknownValue,
): FleetAuthorityVerificationErrorCode {
  return cause instanceof OuterSchemaVersionError &&
    cause.reason !== "missing_schema_version"
    ? "schema_version_unsupported"
    : "schema_invalid"
}

export function verifyFleetDeviceRequest(input: {
  readonly grant: GatewayUnknownValue
  readonly proof: GatewayUnknownValue
  readonly trustedGrantSigningKey: ContextPublicKey
  readonly expectedContext: Schema.Schema.Type<typeof ContextIdentityRefSchema>
  readonly expectedEntryComputer: Schema.Schema.Type<
    typeof ComputerIdentityRefSchema
  >
  readonly expectedMethod: string
  readonly expectedOperation: string
  readonly expectedPath: string
  readonly expectedBodyDigest: string
  readonly expectedIngressId: string | null
  readonly expectedIdempotencyKey: string | null
  readonly requiredScope: Schema.Schema.Type<typeof AppScopeSchema>
  readonly targetSpace: Schema.Schema.Type<
    typeof TargetShareSpaceRefSchema
  > | null
  readonly minimumGrantGeneration: number
  readonly minimumGrantRevocationRevision: number
  readonly nonceAlreadyUsed: boolean
  readonly now: string
}) {
  return Effect.gen(function* () {
    const crypto = yield* FleetEd25519Verifier
    const decodedGrant = yield* decodeSignedFleetAppGrant(input.grant).pipe(
      Effect.result,
    )
    if (Result.isFailure(decodedGrant)) {
      return deviceRefusal(decodeFailureCode(decodedGrant.failure))
    }
    const decodedProof = yield* decodeSignedFleetDeviceRequestProof(
      input.proof,
    ).pipe(Effect.result)
    if (Result.isFailure(decodedProof)) {
      return deviceRefusal(decodeFailureCode(decodedProof.failure))
    }
    const grant = decodedGrant.success
    const proof = decodedProof.success
    const grantPayload = grant.payload
    const proofPayload = proof.payload
    if (
      grantPayload.context.contextIdentityId !==
        input.expectedContext.contextIdentityId ||
      proofPayload.context.contextIdentityId !==
        input.expectedContext.contextIdentityId
    ) {
      return deviceRefusal("wrong_context")
    }
    const grantBytes = fleetAppGrantSigningBytes(grantPayload)
    const expectedGrantDigest = yield* crypto.sha256(grantBytes)
    if (
      grant.payloadDigest !== expectedGrantDigest ||
      grant.signature.signedPayloadSha256 !== expectedGrantDigest
    ) {
      return deviceRefusal("digest_mismatch")
    }
    if (
      grantPayload.issuerSigningKeyId !== input.trustedGrantSigningKey.keyId ||
      grant.signature.keyId !== input.trustedGrantSigningKey.keyId
    ) {
      return deviceRefusal("signer_mismatch")
    }
    if (
      !(yield* crypto.verifyEd25519({
        payload: grantBytes,
        publicKeyMultibase: input.trustedGrantSigningKey.publicKeyMultibase,
        signature: grant.signature.signatureMultibase,
      }))
    ) {
      return deviceRefusal("signature_invalid")
    }
    const grantTime = timeStatus({
      issuedAt: grantPayload.issuedAt,
      expiresAt: grantPayload.expiresAt,
      now: input.now,
    })
    if (grantTime === "invalid") return deviceRefusal("schema_invalid")
    if (grantTime === "not_yet_valid") {
      return deviceRefusal("not_yet_valid", true)
    }
    if (grantTime === "expired") return deviceRefusal("expired", true)
    if (
      grantPayload.revocationRevision < input.minimumGrantRevocationRevision
    ) {
      return deviceRefusal("revoked")
    }
    if (grantPayload.grantGeneration < input.minimumGrantGeneration) {
      return deviceRefusal("grant_generation_downgrade")
    }
    if (
      proofPayload.grantId !== grantPayload.grantId ||
      proofPayload.grantGeneration !== grantPayload.grantGeneration ||
      proofPayload.issuedAt < grantPayload.issuedAt ||
      proofPayload.expiresAt > grantPayload.expiresAt
    ) {
      return deviceRefusal("grant_mismatch")
    }
    if (
      proofPayload.deviceId !== grantPayload.devicePublicKey.deviceId ||
      proofPayload.deviceKeyId !== grantPayload.devicePublicKey.keyId ||
      proof.signature.keyId !== grantPayload.devicePublicKey.keyId
    ) {
      return deviceRefusal("device_key_mismatch")
    }
    if (
      proofPayload.entryComputer.computerId !==
      input.expectedEntryComputer.computerId
    ) {
      return deviceRefusal("wrong_computer")
    }
    if (proofPayload.method !== input.expectedMethod) {
      return deviceRefusal("wrong_method")
    }
    if (proofPayload.operation !== input.expectedOperation) {
      return deviceRefusal("wrong_operation")
    }
    if (proofPayload.path !== input.expectedPath)
      return deviceRefusal("wrong_path")
    if (proofPayload.bodyDigest !== input.expectedBodyDigest) {
      return deviceRefusal("body_digest_mismatch")
    }
    if (proofPayload.ingressId !== input.expectedIngressId) {
      return deviceRefusal("ingress_identity_mismatch")
    }
    if (proofPayload.idempotencyKey !== input.expectedIdempotencyKey) {
      return deviceRefusal("idempotency_identity_mismatch")
    }
    if (
      proofPayload.requiredScope !== input.requiredScope ||
      !grantPayload.scopes.includes(input.requiredScope)
    ) {
      return deviceRefusal("scope_denied")
    }
    if (
      (proofPayload.targetSpace?.spaceId ?? null) !==
        (input.targetSpace?.spaceId ?? null) ||
      !fleetReachesSpace(grantPayload, input.targetSpace)
    ) {
      return deviceRefusal("space_denied")
    }
    const proofBytes = fleetDeviceRequestProofSigningBytes(proofPayload)
    const expectedProofDigest = yield* crypto.sha256(proofBytes)
    if (
      proof.payloadDigest !== expectedProofDigest ||
      proof.signature.signedPayloadSha256 !== expectedProofDigest
    ) {
      return deviceRefusal("digest_mismatch")
    }
    if (
      !(yield* crypto.verifyEd25519({
        payload: proofBytes,
        publicKeyMultibase: grantPayload.devicePublicKey.publicKeyMultibase,
        signature: proof.signature.signatureMultibase,
      }))
    ) {
      return deviceRefusal("signature_invalid")
    }
    const proofTime = fleetDeviceProofTimeStatus({
      issuedAt: proofPayload.issuedAt,
      expiresAt: proofPayload.expiresAt,
      now: input.now,
    })
    if (proofTime === "invalid") return deviceRefusal("schema_invalid")
    if (proofTime === "not_yet_valid") {
      return deviceRefusal("not_yet_valid", true)
    }
    if (proofTime === "expired") return deviceRefusal("expired", true)
    if (input.nonceAlreadyUsed) return deviceRefusal("replayed")
    return {
      schemaVersion: FLEET_DEVICE_AUTHORIZATION_RESULT_SCHEMA_VERSION,
      kind: "authorized",
      principal: {
        kind: "fleet_device",
        context: grantPayload.context,
        appId: grantPayload.appId,
        appConnectionId: grantPayload.appConnectionId,
        grantId: grantPayload.grantId,
        grantGeneration: grantPayload.grantGeneration,
        deviceId: grantPayload.devicePublicKey.deviceId,
        deviceKeyId: grantPayload.devicePublicKey.keyId,
        entryComputer: proofPayload.entryComputer,
        scopes: grantPayload.scopes,
        approvedSpaces: grantPayload.approvedSpaces,
        ...(grantPayload.everySpace === true ? { everySpace: true } : {}),
      },
      grant,
      proof,
    } satisfies FleetDeviceAuthorizationResult
  })
}

function managedRefusal(
  code: FleetAuthorityVerificationErrorCode,
  retryable = false,
): ManagedWorkloadAuthorizationResult {
  return {
    schemaVersion: MANAGED_WORKLOAD_AUTHORIZATION_RESULT_SCHEMA_VERSION,
    kind: "refused",
    error: { code, retryable },
  }
}

export function verifyManagedWorkloadCredential(input: {
  readonly credential: GatewayUnknownValue
  readonly trustedIssuerComputerKey: {
    readonly keyId: string
    readonly publicKeyMultibase: string
  }
  readonly expectedIssuerComputer: Schema.Schema.Type<
    typeof ComputerIdentityRefSchema
  >
  readonly expectedAppId: string
  readonly expectedAppConnectionId: string
  readonly expectedConnectionGeneration: number
  readonly expectedRuntimeInstanceId: string
  readonly expectedRuntimeGeneration: number
  readonly requiredScope: Schema.Schema.Type<typeof AppScopeSchema>
  readonly targetSpace: Schema.Schema.Type<
    typeof TargetShareSpaceRefSchema
  > | null
  readonly minimumCredentialGeneration: number
  readonly minimumRotationGeneration: number
  readonly minimumRevocationRevision: number
  readonly now: string
}) {
  return Effect.gen(function* () {
    const crypto = yield* FleetEd25519Verifier
    const decodedCredential = yield* decodeSignedManagedWorkloadCredential(
      input.credential,
    ).pipe(Effect.result)
    if (Result.isFailure(decodedCredential)) {
      return managedRefusal(decodeFailureCode(decodedCredential.failure))
    }
    const credential = decodedCredential.success
    const payload = credential.payload
    if (
      payload.issuerComputer.computerId !==
      input.expectedIssuerComputer.computerId
    ) {
      return managedRefusal("wrong_computer")
    }
    if (
      payload.issuerComputerKeyId !== input.trustedIssuerComputerKey.keyId ||
      credential.signature.keyId !== input.trustedIssuerComputerKey.keyId
    ) {
      return managedRefusal("signer_mismatch")
    }
    if (
      payload.appId !== input.expectedAppId ||
      payload.appConnectionId !== input.expectedAppConnectionId
    ) {
      return managedRefusal("app_mismatch")
    }
    if (payload.connectionGeneration !== input.expectedConnectionGeneration) {
      return managedRefusal("connection_generation_mismatch")
    }
    if (
      payload.runtimeInstanceId !== input.expectedRuntimeInstanceId ||
      payload.runtimeGeneration !== input.expectedRuntimeGeneration
    ) {
      return managedRefusal("runtime_generation_mismatch")
    }
    if (!payload.scopes.includes(input.requiredScope)) {
      return managedRefusal("scope_denied")
    }
    if (!includesSpace(payload.approvedSpaces, input.targetSpace)) {
      return managedRefusal("space_denied")
    }
    if (payload.revocationRevision < input.minimumRevocationRevision) {
      return managedRefusal("revoked")
    }
    if (payload.credentialGeneration < input.minimumCredentialGeneration) {
      return managedRefusal("credential_generation_downgrade")
    }
    if (payload.rotationGeneration < input.minimumRotationGeneration) {
      return managedRefusal("rotation_generation_downgrade")
    }
    const bytes = managedWorkloadCredentialSigningBytes(payload)
    const expectedDigest = yield* crypto.sha256(bytes)
    if (
      credential.payloadDigest !== expectedDigest ||
      credential.signature.signedPayloadSha256 !== expectedDigest
    ) {
      return managedRefusal("digest_mismatch")
    }
    if (
      !(yield* crypto.verifyEd25519({
        payload: new TextEncoder().encode(expectedDigest),
        publicKeyMultibase: input.trustedIssuerComputerKey.publicKeyMultibase,
        signature: credential.signature.signatureMultibase,
      }))
    ) {
      return managedRefusal("signature_invalid")
    }
    const status = timeStatus({
      issuedAt: payload.issuedAt,
      expiresAt: payload.expiresAt,
      now: input.now,
    })
    if (status === "invalid") return managedRefusal("schema_invalid")
    if (status === "not_yet_valid") return managedRefusal("not_yet_valid", true)
    if (status === "expired") return managedRefusal("expired", true)
    return {
      schemaVersion: MANAGED_WORKLOAD_AUTHORIZATION_RESULT_SCHEMA_VERSION,
      kind: "authorized",
      principal: {
        kind: "managed_workload",
        issuerComputer: payload.issuerComputer,
        appId: payload.appId,
        appConnectionId: payload.appConnectionId,
        connectionGeneration: payload.connectionGeneration,
        runtimeInstanceId: payload.runtimeInstanceId,
        runtimeGeneration: payload.runtimeGeneration,
        credentialId: payload.credentialId,
        credentialGeneration: payload.credentialGeneration,
        scopes: payload.scopes,
        approvedSpaces: payload.approvedSpaces,
      },
      credential,
    } satisfies ManagedWorkloadAuthorizationResult
  })
}

export const decodeFleetDevicePublicKey = decodeUnknownEffectWithVersionGuard({
  schema: FleetDevicePublicKeySchema,
  schemaName: "FleetDevicePublicKey",
  supportedVersion: FLEET_DEVICE_PUBLIC_KEY_SCHEMA_VERSION,
})
export const decodeFleetAppGrantPayload = decodeUnknownEffectWithVersionGuard({
  schema: FleetAppGrantPayloadSchema,
  schemaName: "FleetAppGrantPayload",
  supportedVersion: FLEET_APP_GRANT_PAYLOAD_SCHEMA_VERSION,
})
export const decodeSignedFleetAppGrant = decodeUnknownEffectWithVersionGuard({
  schema: SignedFleetAppGrantSchema,
  schemaName: "SignedFleetAppGrant",
  supportedVersion: SIGNED_FLEET_APP_GRANT_SCHEMA_VERSION,
})
export const decodeFleetDeviceRequestProofPayload =
  decodeUnknownEffectWithVersionGuard({
    schema: FleetDeviceRequestProofPayloadSchema,
    schemaName: "FleetDeviceRequestProofPayload",
    supportedVersion: FLEET_DEVICE_REQUEST_PROOF_PAYLOAD_SCHEMA_VERSION,
  })
export const decodeSignedFleetDeviceRequestProof =
  decodeUnknownEffectWithVersionGuard({
    schema: SignedFleetDeviceRequestProofSchema,
    schemaName: "SignedFleetDeviceRequestProof",
    supportedVersion: SIGNED_FLEET_DEVICE_REQUEST_PROOF_SCHEMA_VERSION,
  })
export const decodeManagedWorkloadCredentialPayload =
  decodeUnknownEffectWithVersionGuard({
    schema: ManagedWorkloadCredentialPayloadSchema,
    schemaName: "ManagedWorkloadCredentialPayload",
    supportedVersion: MANAGED_WORKLOAD_CREDENTIAL_PAYLOAD_SCHEMA_VERSION,
  })
export const decodeSignedManagedWorkloadCredential =
  decodeUnknownEffectWithVersionGuard({
    schema: SignedManagedWorkloadCredentialSchema,
    schemaName: "SignedManagedWorkloadCredential",
    supportedVersion: SIGNED_MANAGED_WORKLOAD_CREDENTIAL_SCHEMA_VERSION,
  })
export const decodeFleetComputerLocalSessionPayload =
  decodeUnknownSyncWithVersionGuard({
    schema: FleetComputerLocalSessionPayloadSchema,
    schemaName: "FleetComputerLocalSessionPayload",
    supportedVersion: FLEET_COMPUTER_LOCAL_SESSION_PAYLOAD_SCHEMA_VERSION,
  })
export const decodeSignedFleetComputerLocalSession =
  decodeUnknownSyncWithVersionGuard({
    schema: SignedFleetComputerLocalSessionSchema,
    schemaName: "SignedFleetComputerLocalSession",
    supportedVersion: SIGNED_FLEET_COMPUTER_LOCAL_SESSION_SCHEMA_VERSION,
  })
export const decodeManagedWorkloadSessionPayload =
  decodeUnknownSyncWithVersionGuard({
    schema: ManagedWorkloadSessionPayloadSchema,
    schemaName: "ManagedWorkloadSessionPayload",
    supportedVersion: MANAGED_WORKLOAD_SESSION_PAYLOAD_SCHEMA_VERSION,
  })
export const decodeSignedManagedWorkloadSession =
  decodeUnknownSyncWithVersionGuard({
    schema: SignedManagedWorkloadSessionSchema,
    schemaName: "SignedManagedWorkloadSession",
    supportedVersion: SIGNED_MANAGED_WORKLOAD_SESSION_SCHEMA_VERSION,
  })

export const encodeFleetDevicePublicKey = Schema.encodeEffect(
  FleetDevicePublicKeySchema,
)
export const encodeFleetAppGrantPayload = Schema.encodeEffect(
  FleetAppGrantPayloadSchema,
)
export const encodeSignedFleetAppGrant = Schema.encodeEffect(
  SignedFleetAppGrantSchema,
)
export const encodeFleetDeviceRequestProofPayload = Schema.encodeEffect(
  FleetDeviceRequestProofPayloadSchema,
)
export const encodeSignedFleetDeviceRequestProof = Schema.encodeEffect(
  SignedFleetDeviceRequestProofSchema,
)
export const encodeManagedWorkloadCredentialPayload = Schema.encodeEffect(
  ManagedWorkloadCredentialPayloadSchema,
)
export const encodeSignedManagedWorkloadCredential = Schema.encodeEffect(
  SignedManagedWorkloadCredentialSchema,
)
export const encodeFleetComputerLocalSessionPayload = Schema.encodeEffect(
  FleetComputerLocalSessionPayloadSchema,
)
export const encodeSignedFleetComputerLocalSession = Schema.encodeEffect(
  SignedFleetComputerLocalSessionSchema,
)
export const encodeManagedWorkloadSessionPayload = Schema.encodeEffect(
  ManagedWorkloadSessionPayloadSchema,
)
export const encodeSignedManagedWorkloadSession = Schema.encodeEffect(
  SignedManagedWorkloadSessionSchema,
)
