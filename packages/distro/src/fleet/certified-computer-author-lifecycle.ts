import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  validateFleetFactEnvelope,
  FLEET_FACT_FRONTIER_SCHEMA_VERSION,
  FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
  FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
  type FleetOwnerRef,
  fleetOwnerRefId,
  fleetOwnerFactScope,
  fleetFactScopeOwner,
} from "@outer/gate/contracts/fleet-fact"
import { CollectiveContextRefSchema } from "@outer/gate/contracts/collective-context"
import {
  COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION,
  fleetOwnerIdentityId,
  fleetOwnerMemberView,
  type FleetCollectiveAuthorityIdentity,
} from "@outer/gate/contracts/fleet-owner-public-authority"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-roster"
import {
  ContextPublicKeySchema,
  computerCertifyingKey,
  contextMemberPublicKey,
  currentComputerMember,
  type ContextIdentity,
  type ContextPublicKey,
} from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type CertificateHistoryLedger,
  certificateHistoryLedger,
} from "#outer/fleet/certificate-history-memo"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  FleetFactEnvelopeSchema,
  FleetFactFrontierSchema,
  FLEET_FACT_REGISTRY_VERSION,
  FleetEd25519Verifier,
  canonicalFleetFactFrontierIdentityBytes,
  canonicalFleetFactPayloadBytes,
  verifyFleetFactEnvelopeIntegrity,
  decodeFleetFactFrontier,
  fleetFactSignatureBytes,
  fleetFactSignatureBytesOf,
  type FleetFactAuthorPolicyRef,
  type FleetFactEntitlementRef,
  type FleetFactFrontier,
  type FleetFactPayload,
  type FleetFactRetentionPolicyRef,
} from "@outer/gate/contracts/fleet-fact"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import {
  FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
  FleetCertifiedComputerAuthorIdentitySchema,
  decodeFleetCertifiedComputerAuthorIdentity,
  decodeFleetCertifiedComputerAuthorTransition,
  fleetCertifiedComputerAuthorCertificateDigest,
  fleetCertifiedComputerAuthorCertificateSigningBytes,
  fleetCertifiedComputerAuthorSigningKeyFingerprint,
  fleetCertifiedComputerAuthorTransitionDigest,
  fleetCertifiedComputerAuthorTransitionSigningBytes,
  verifyFleetCertifiedComputerAuthorCertificate,
  verifyFleetCertifiedComputerAuthorTransition,
  type FleetCertifiedComputerAuthorCertificateDeclaration,
  type FleetCertifiedComputerAuthorIdentity,
  type FleetCertifiedComputerAuthorTransition,
  type FleetCertifiedComputerAuthorTransitionDeclaration,
} from "@outer/gate/contracts/fleet-roster"
import {
  RuntimeSecretStoreService,
  decodeSecretStoreRef,
  type RuntimeSecretStoreServiceApi,
  type SecretStoreRef,
} from "@outer/services/secret-store"
import {
  Context as EffectContext,
  Data,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect"
import {
  FleetFactRepository,
  type FleetAdmittedLawFrontierProjection,
  type FleetFactProjectionInput,
  type FleetFactRepositoryApi,
} from "#outer/fleet/fact-repository"
import {
  FleetRosterCrypto,
  type FleetRosterCryptoRuntime,
} from "#outer/fleet/roster-crypto"
import {
  FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
  decodeFleetComputerAuthorLawBinding,
  fleetTransitionReplacesPrior,
  type FleetComputerAuthorLawBinding,
} from "#outer/fleet/fact-admission-registry"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { ComputerKeyService } from "#outer/computers/computer-key"

const FLEET_COMPUTER_AUTHOR_ENROLLMENT_SCHEMA_VERSION =
  "fleet-computer-author-enrollment.v1" as const
const FLEET_COMPUTER_AUTHOR_PRIVATE_KEY_SCHEMA_VERSION =
  "fleet-computer-author-private-key.v1" as const

export type FleetAuthorityIdentity =
  | ContextIdentity
  | FleetCollectiveAuthorityIdentity

export function fleetAuthorityAnchor(identity: FleetAuthorityIdentity) {
  return {
    id: fleetOwnerIdentityId(identity),
    from: identity.createdAt,
  }
}
const FLEET_COLLECTIVE_COMPUTER_AUTHOR_ENROLLMENT_SCHEMA_VERSION =
  "fleet-collective-computer-author-enrollment.v1" as const
const FLEET_COLLECTIVE_COMPUTER_AUTHOR_PRIVATE_KEY_SCHEMA_VERSION =
  "fleet-collective-computer-author-private-key.v1" as const

const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const ComputerRefSchema = Schema.Struct({ computerId: Schema.String })
const ContextComputerAuthorEnrollmentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_COMPUTER_AUTHOR_ENROLLMENT_SCHEMA_VERSION,
  ),
  context: Schema.Struct({
    kind: Schema.Literal("context_identity"),
    contextIdentityId: Schema.String,
  }),
  computer: ComputerRefSchema,
  generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})
const CollectiveComputerAuthorEnrollmentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_COLLECTIVE_COMPUTER_AUTHOR_ENROLLMENT_SCHEMA_VERSION,
  ),
  context: CollectiveContextRefSchema,
  computer: ComputerRefSchema,
  generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})
const EnrollmentSchema = Schema.Union([
  ContextComputerAuthorEnrollmentSchema,
  CollectiveComputerAuthorEnrollmentSchema,
])

const PrivateKeyWireSchema = Schema.Struct({
  schemaVersion: Schema.Literals([
    FLEET_COMPUTER_AUTHOR_PRIVATE_KEY_SCHEMA_VERSION,
    FLEET_COLLECTIVE_COMPUTER_AUTHOR_PRIVATE_KEY_SCHEMA_VERSION,
  ]),
  enrollment: EnrollmentSchema,
  enrollmentDigest: Sha256Schema,
  context: Schema.Union([
    ContextComputerAuthorEnrollmentSchema.fields.context,
    CollectiveContextRefSchema,
  ]),
  computer: ComputerRefSchema,
  generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  prior: Schema.NullOr(FleetCertifiedComputerAuthorIdentitySchema),
  certificate: FleetCertifiedComputerAuthorIdentitySchema,
  certificateRef: Schema.String,
  certificateDigest: Sha256Schema,
  signingKeyId: Schema.String,
  signingKeyFingerprint: Sha256Schema,
  publicKeyMultibase: Schema.String,
  privateKeyPkcs8Base64Url: Schema.String,
  state: Schema.Literals(["staged", "admitted"]),
  enrollmentAdmission: Schema.optional(
    Schema.Struct({
      frontier: FleetFactFrontierSchema,
      identityEnvelope: FleetFactEnvelopeSchema,
      certifyingKey: ContextPublicKeySchema,
      admittedAt: Schema.String,
    }),
  ),
  admission: Schema.optional(
    Schema.Struct({
      frontier: FleetFactFrontierSchema,
      transitionEnvelope: FleetFactEnvelopeSchema,
      identityEnvelope: FleetFactEnvelopeSchema,
      certifyingKey: ContextPublicKeySchema,
      admittedAt: Schema.String,
    }),
  ),
}).check(
  Schema.makeFilter((wire) =>
    wire.context.kind === "context_identity"
      ? wire.schemaVersion ===
          FLEET_COMPUTER_AUTHOR_PRIVATE_KEY_SCHEMA_VERSION &&
        wire.enrollment.schemaVersion ===
          FLEET_COMPUTER_AUTHOR_ENROLLMENT_SCHEMA_VERSION
        ? undefined
        : "Context custody requires the original exact formats."
      : wire.schemaVersion ===
            FLEET_COLLECTIVE_COMPUTER_AUTHOR_PRIVATE_KEY_SCHEMA_VERSION &&
          wire.enrollment.schemaVersion ===
            FLEET_COLLECTIVE_COMPUTER_AUTHOR_ENROLLMENT_SCHEMA_VERSION
        ? undefined
        : "Collective custody requires its explicit owner format.",
  ),
)

type PrivateKeyWire = Schema.Schema.Type<typeof PrivateKeyWireSchema>

export type CertifiedComputerAuthorFactAuthority = {
  readonly authorPolicy: FleetFactAuthorPolicyRef
  readonly entitlement: FleetFactEntitlementRef
  readonly retention: FleetFactRetentionPolicyRef
  readonly entitlementFrontierDigest: FleetFactFrontier["entitlementFrontierDigest"]
}

type LifecycleBase = {
  readonly identity: FleetAuthorityIdentity
  readonly computer: ComputerIdentityRef
  readonly lawFrontierDigest: FleetFactFrontier["lawFrontierDigest"]
  readonly authority: CertifiedComputerAuthorFactAuthority
  readonly admittedAt: string
}

export type CertifiedComputerAuthorEnrollmentInput = LifecycleBase & {
  readonly generation: 1
  readonly issuedAt: string
  readonly expiresAt: string
}

export type CertifiedComputerAuthorRotationInput = LifecycleBase & {
  readonly prior: FleetCertifiedComputerAuthorIdentity
  readonly effectiveAt: string
  readonly expiresAt: string
}

export type CertifiedComputerAuthorRevocationInput = LifecycleBase & {
  readonly prior: FleetCertifiedComputerAuthorIdentity
  readonly effectiveAt: string
}

export type CertifiedComputerAuthorLawAdoptionInput = LifecycleBase & {
  readonly sourceLawFrontierDigest: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly signatureDomain: string
}

export type ResolvedCertifiedComputerAuthor = {
  readonly authority: FleetAdmittedLawFrontierProjection
  readonly identity: FleetCertifiedComputerAuthorIdentity
  readonly publicKey: CryptoKey
}

export type ResolvedLocalComputerAuthor = ResolvedCertifiedComputerAuthor & {
  readonly signatureDomain: string
  readonly signFleetFactPayload: (
    payload: FleetFactPayload,
  ) => Effect.Effect<string, CertifiedComputerAuthorLifecycleError>
  readonly signCanonicalFleetFactPayload: (
    canonicalPayload: string,
  ) => Effect.Effect<string, CertifiedComputerAuthorLifecycleError>
  readonly signPayloadSha256: (
    payloadSha256: `sha256:${string}`,
  ) => Effect.Effect<string, CertifiedComputerAuthorLifecycleError>
}

export type CertifiedComputerAuthorLifecycleApi = {
  readonly adoptLocalAuthor: (
    input: CertifiedComputerAuthorLawAdoptionInput,
  ) => Effect.Effect<
    ResolvedLocalComputerAuthor,
    CertifiedComputerAuthorLifecycleError
  >
  readonly enroll: (
    input: CertifiedComputerAuthorEnrollmentInput,
  ) => Effect.Effect<
    FleetCertifiedComputerAuthorIdentity,
    CertifiedComputerAuthorLifecycleError
  >
  readonly rotate: (
    input: CertifiedComputerAuthorRotationInput,
  ) => Effect.Effect<
    FleetCertifiedComputerAuthorIdentity,
    CertifiedComputerAuthorLifecycleError
  >
  readonly recover: (
    input: CertifiedComputerAuthorRotationInput,
  ) => Effect.Effect<
    FleetCertifiedComputerAuthorIdentity,
    CertifiedComputerAuthorLifecycleError
  >
  readonly revoke: (
    input: CertifiedComputerAuthorRevocationInput,
  ) => Effect.Effect<void, CertifiedComputerAuthorLifecycleError>
  readonly resolveCertifiedAuthor: (input: {
    readonly computer: ComputerIdentityRef
    readonly lawFrontierDigest: FleetFactFrontier["lawFrontierDigest"]
    readonly issuedAt: string
    readonly expiresAt: string
  }) => Effect.Effect<
    ResolvedCertifiedComputerAuthor,
    CertifiedComputerAuthorLifecycleError
  >
  readonly resolveLocalAuthor: (input: {
    readonly computer: ComputerIdentityRef
    readonly lawFrontierDigest: FleetFactFrontier["lawFrontierDigest"]
    readonly signatureDomain: string
    readonly issuedAt: string
    readonly expiresAt: string
  }) => Effect.Effect<
    ResolvedLocalComputerAuthor,
    CertifiedComputerAuthorLifecycleError
  >
  readonly certifies: (
    identity: FleetAuthorityIdentity,
  ) => Effect.Effect<boolean, CertifiedComputerAuthorLifecycleError>
  readonly certifyingKey: (input: {
    readonly identity: FleetAuthorityIdentity
    readonly computer: ComputerIdentityRef
  }) => Effect.Effect<ContextPublicKey, CertifiedComputerAuthorLifecycleError>
  readonly ensureLocalAuthor?: (
    input: CertifiedComputerAuthorEnrollmentInput & {
      readonly signatureDomain: string
      readonly enrollmentExpiresAt?: string
    },
  ) => Effect.Effect<
    ResolvedLocalComputerAuthor,
    CertifiedComputerAuthorLifecycleError
  >
}

export class CertifiedComputerAuthorLifecycle extends EffectContext.Service<
  CertifiedComputerAuthorLifecycle,
  CertifiedComputerAuthorLifecycleApi
>()("@outer/distro/CertifiedComputerAuthorLifecycle") {}

export class CertifiedComputerAuthorLifecycleError extends Data.TaggedError(
  "CertifiedComputerAuthorLifecycleError",
)<{
  readonly code:
    | "authority_refused"
    | "certificate_pending"
    | "custody_conflict"
    | "custody_missing"
    | "fact_admission_refused"
    | "projection_refused"
    | "signing_refused"
  readonly message: string
  readonly cause?: unknown
}> {}

function lifecycleError(
  code: CertifiedComputerAuthorLifecycleError["code"],
  message: string,
  cause?: unknown,
) {
  return new CertifiedComputerAuthorLifecycleError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function translateLifecycleProviderFailure(cause: unknown) {
  return cause instanceof CertifiedComputerAuthorLifecycleError
    ? cause
    : lifecycleError(
        "signing_refused",
        "The fleet cryptographic provider refused the computer-author operation.",
        cause,
      )
}

function contextRef(identity: FleetAuthorityIdentity): FleetOwnerRef {
  return identity.schemaVersion === COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION
    ? { kind: "collective", collectiveContextId: identity.collectiveContextId }
    : {
        kind: "context_identity",
        contextIdentityId: identity.contextIdentityId,
      }
}

function sha(value: GatewayUnknownValue) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      crypto.sha256(new TextEncoder().encode(canonicalJson(value))),
    ),
  )
}

function fleetComputerAuthorEnrollment(input: {
  readonly context: FleetOwnerRef
  readonly computer: ComputerIdentityRef
  readonly generation: number
}) {
  return input.context.kind === "context_identity"
    ? ({
        schemaVersion: FLEET_COMPUTER_AUTHOR_ENROLLMENT_SCHEMA_VERSION,
        context: input.context,
        computer: input.computer,
        generation: input.generation,
      } as const)
    : ({
        schemaVersion:
          FLEET_COLLECTIVE_COMPUTER_AUTHOR_ENROLLMENT_SCHEMA_VERSION,
        context: input.context,
        computer: input.computer,
        generation: input.generation,
      } as const)
}

function fleetComputerAuthorEnrollmentDigest(input: {
  readonly context: FleetOwnerRef
  readonly computer: ComputerIdentityRef
  readonly generation: number
}) {
  return sha(fleetComputerAuthorEnrollment(input))
}

function fleetComputerAuthorSecretRef(input: {
  readonly context: FleetOwnerRef
  readonly computer: ComputerIdentityRef
  readonly generation: number
}) {
  return fleetComputerAuthorEnrollmentDigest(input).pipe(
    Effect.map((digest) =>
      decodeSecretStoreRef(`fleet-computer-author/${digest}`),
    ),
  )
}

export function fleetComputerAuthorIdentityStreamId(
  computer: ComputerIdentityRef,
  lawFrontierDigest: string,
) {
  return `fleet.trust.${computer.computerId}.${lawFrontierDigest}.computer-author.identity`
}

function transitionStreamId(
  computer: ComputerIdentityRef,
  lawFrontierDigest: string,
) {
  return `fleet.trust.${computer.computerId}.${lawFrontierDigest}.computer-author.transition`
}

function requireAuthority(input: LifecycleBase) {
  if (
    input.authority.authorPolicy.lawFrontierDigest !==
      input.lawFrontierDigest ||
    input.authority.entitlement.lawFrontierDigest !== input.lawFrontierDigest
  ) {
    return Effect.fail(
      lifecycleError(
        "authority_refused",
        "Computer-author fact authority must carry the exact requested law frontier.",
      ),
    )
  }
  return Effect.void
}

function samePrior(
  expected: CertifiedComputerAuthorRotationInput["prior"],
  actual: FleetCertifiedComputerAuthorIdentity,
) {
  return canonicalJson(expected) === canonicalJson(actual)
}

function decodeStoredWire(value: string) {
  return Schema.decodeUnknownEffect(
    Schema.fromJsonString(PrivateKeyWireSchema),
  )(value, { onExcessProperty: "error" }).pipe(
    Effect.mapError(() =>
      lifecycleError(
        "custody_conflict",
        "The deterministic computer-author secret has an invalid wire shape.",
        { code: "private_key_wire_decode_failed" },
      ),
    ),
  )
}

function assertWireIdentity(
  wire: PrivateKeyWire,
  input: {
    readonly context: FleetOwnerRef
    readonly computer: ComputerIdentityRef
    readonly generation: number
  },
) {
  return Effect.gen(function* () {
    const enrollment = fleetComputerAuthorEnrollment(input)
    const digest = yield* fleetComputerAuthorEnrollmentDigest(input)
    if (
      canonicalJson(wire.enrollment) !== canonicalJson(enrollment) ||
      wire.enrollmentDigest !== digest ||
      canonicalJson(wire.context) !== canonicalJson(input.context) ||
      canonicalJson(wire.computer) !== canonicalJson(input.computer) ||
      wire.generation !== input.generation ||
      wire.certificate.generation !== input.generation ||
      wire.certificate.author.computer.computerId !==
        input.computer.computerId ||
      wire.certificateRef !== wire.certificate.author.certificateRef ||
      wire.certificateDigest !== wire.certificate.author.certificateDigest ||
      wire.signingKeyId !== wire.certificate.signingKey.keyId ||
      wire.signingKeyFingerprint !== wire.certificate.signingKeyFingerprint ||
      wire.publicKeyMultibase !== wire.certificate.signingKey.publicKeyMultibase
    ) {
      return yield* Effect.fail(
        lifecycleError(
          "custody_conflict",
          "The deterministic computer-author secret diverges from its exact enrollment.",
        ),
      )
    }
    return undefined
  })
}

type CertifierSigner = (input: {
  readonly identity: FleetAuthorityIdentity
  readonly at: string
  readonly bytes: Uint8Array
}) => Effect.Effect<
  {
    readonly keyId: string
    readonly signatureMultibase: string
  },
  GatewayUnknownValue
>

function makeCertifierSigner(
  computerKey: ComputerKeyService["Service"],
  crypto: FleetRosterCryptoRuntime,
): CertifierSigner {
  return ({ bytes }) =>
    Effect.gen(function* () {
      const current = yield* computerKey.current()
      const pair = yield* computerKey.signingKeyPair()
      return {
        keyId: current.computerKey.keyId,
        signatureMultibase: yield* crypto.signEd25519({
          payload: bytes,
          privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
        }),
      }
    })
}

function makeCertificate(input: {
  readonly identity: FleetAuthorityIdentity
  readonly computer: ComputerIdentityRef
  readonly generation: number
  readonly issuedAt: string
  readonly expiresAt: string
  readonly publicKeyMultibase: string
  readonly certifyingKey: ContextPublicKey
  readonly signer: CertifierSigner
}) {
  return Effect.gen(function* () {
    const enrollmentDigest = yield* fleetComputerAuthorEnrollmentDigest({
      context: contextRef(input.identity),
      computer: input.computer,
      generation: input.generation,
    })
    const signingKeyFingerprint =
      yield* fleetCertifiedComputerAuthorSigningKeyFingerprint(
        input.publicKeyMultibase,
      )
    const declaration = {
      schemaVersion: FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
      author: {
        owner: contextRef(input.identity),
        principalId: `fleet-computer-author:${input.computer.computerId}`,
        computer: input.computer,
        certificateRef: `fleet-computer-author:${enrollmentDigest.slice(7)}`,
      },
      signingKey: {
        keyId: `fleet-computer-author-key:${enrollmentDigest.slice(7)}`,
        algorithm: "Ed25519",
        publicKeyMultibase: input.publicKeyMultibase,
        epoch: input.generation,
        validFrom: input.issuedAt,
        validUntil: input.expiresAt,
        status: "active",
      },
      signingKeyFingerprint,
      generation: input.generation,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
      revocationRevision: 0,
      revokedAt: null,
      certifyingKeyId: input.certifyingKey.keyId,
    } as const satisfies FleetCertifiedComputerAuthorCertificateDeclaration
    const certificateDigest =
      yield* fleetCertifiedComputerAuthorCertificateDigest(declaration)
    const signature = yield* input.signer({
      identity: input.identity,
      at: input.issuedAt,
      bytes: fleetCertifiedComputerAuthorCertificateSigningBytes(declaration),
    })
    return yield* decodeFleetCertifiedComputerAuthorIdentity({
      ...declaration,
      author: { ...declaration.author, certificateDigest },
      certifierSignature: {
        algorithm: "Ed25519",
        keyId: signature.keyId,
        signedPayloadSha256: certificateDigest,
        signatureMultibase: signature.signatureMultibase,
      },
    })
  })
}

function makeTransition(input: {
  readonly identity: FleetAuthorityIdentity
  readonly computer: ComputerIdentityRef
  readonly prior: FleetCertifiedComputerAuthorIdentity
  readonly next: FleetCertifiedComputerAuthorIdentity | null
  readonly kind: "rotate" | "supersede" | "revoke"
  readonly effectiveAt: string
  readonly lawFrontierDigest: string
  readonly certifyingKey: ContextPublicKey
  readonly signer: CertifierSigner
}) {
  return Effect.gen(function* () {
    const declaration = {
      ...(input.identity.schemaVersion ===
      COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION
        ? {
            schemaVersion:
              FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
            owner: {
              kind: "collective" as const,
              collectiveContextId: input.identity.collectiveContextId,
            },
          }
        : {
            schemaVersion:
              FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
            context: {
              kind: "context_identity" as const,
              contextIdentityId: input.identity.contextIdentityId,
            },
          }),
      computer: input.computer,
      prior: input.prior,
      next: input.next,
      kind: input.kind,
      effectiveAt: input.effectiveAt,
      lawFrontierDigest: input.lawFrontierDigest,
      certifyingKeyId: input.certifyingKey.keyId,
    } as const satisfies FleetCertifiedComputerAuthorTransitionDeclaration
    const transitionDigest =
      yield* fleetCertifiedComputerAuthorTransitionDigest(declaration)
    const signature = yield* input.signer({
      identity: input.identity,
      at: input.effectiveAt,
      bytes: fleetCertifiedComputerAuthorTransitionSigningBytes(declaration),
    })
    return yield* decodeFleetCertifiedComputerAuthorTransition({
      ...declaration,
      transitionDigest,
      certifierSignature: {
        algorithm: "Ed25519",
        keyId: signature.keyId,
        signedPayloadSha256: transitionDigest,
        signatureMultibase: signature.signatureMultibase,
      },
    })
  })
}

type EnvelopeRecord =
  | {
      readonly record: FleetComputerAuthorLawBinding
      readonly recordKind: "binding"
    }
  | {
      readonly record: FleetCertifiedComputerAuthorIdentity
      readonly recordKind: "identity"
    }
  | {
      readonly record: FleetCertifiedComputerAuthorTransition
      readonly recordKind: "transition"
    }

function makeEnvelope(
  input: EnvelopeRecord & {
    readonly context: FleetOwnerRef
    readonly computer: ComputerIdentityRef
    readonly authority: CertifiedComputerAuthorFactAuthority
    readonly lawFrontierDigest: string
    readonly admittedAt: string
    readonly effectiveAt: string
    readonly streamId: string
    readonly sequence: number
    readonly previousFactId: string | null
    readonly causalParentFactIds: ReadonlyArray<string>
    readonly signer: PrivateKeyWire
  },
) {
  return Effect.gen(function* () {
    const crypto = yield* FleetRosterCrypto
    const recordBytes = new TextEncoder().encode(canonicalJson(input.record))
    const recordDigest = yield* crypto.sha256(recordBytes)
    const factRef = (factId: string) => ({ factId, payloadDigest: factId })
    const payload = {
      schemaVersion: FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
      registryVersion: FLEET_FACT_REGISTRY_VERSION,
      scope: fleetOwnerFactScope(input.context),
      recordFamily: "fleet_trust" as const,
      recordSchemaVersion:
        input.recordKind === "identity"
          ? FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION
          : input.recordKind === "binding"
            ? FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION
            : input.record.schemaVersion,
      recordRef:
        input.recordKind === "identity"
          ? input.record.author.certificateRef
          : input.recordKind === "binding"
            ? input.record.identity.author.certificateRef
            : input.record.transitionDigest,
      payload: {
        kind: "inline" as const,
        value: input.record,
        canonicalBytes: recordBytes.byteLength,
        contentDigest: recordDigest,
      },
      author: input.signer.certificate.author,
      authorPolicy: input.authority.authorPolicy,
      entitlement: input.authority.entitlement,
      assurance: {
        kind: "domain_verified" as const,
        basisRef:
          input.recordKind === "identity"
            ? "basis:root-certificate"
            : input.recordKind === "binding"
              ? "basis:computer-law-binding"
              : "basis:root-transition",
        basisDigest:
          input.recordKind === "identity"
            ? input.signer.certificateDigest
            : input.recordKind === "binding"
              ? recordDigest
              : input.record.transitionDigest,
        verifierComputer: input.computer,
        observedAt: input.admittedAt,
      },
      retention: input.authority.retention,
      causalParents: [...input.causalParentFactIds].sort().map(factRef),
      stream: {
        streamId: input.streamId,
        sequence: input.sequence,
        previousFact:
          input.previousFactId === null ? null : factRef(input.previousFactId),
      },
      observedAt: input.admittedAt,
      effectiveAt: input.effectiveAt,
      authoredAt: input.effectiveAt,
    }
    const payloadBytes = yield* canonicalFleetFactPayloadBytes(payload)
    const payloadDigest = yield* crypto.sha256(payloadBytes)
    const signatureBytes = yield* fleetFactSignatureBytes(payload)
    const signatureMultibase = yield* crypto.signEd25519({
      payload: signatureBytes,
      privateKeyPkcs8Base64Url: input.signer.privateKeyPkcs8Base64Url,
    })
    return yield* validateFleetFactEnvelope({
      schemaVersion: FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
      factId: payloadDigest,
      payload,
      payloadDigest,
      signature: {
        algorithm: "Ed25519",
        keyId: input.signer.signingKeyId,
        signedPayloadSha256: payloadDigest,
        signatureMultibase,
      },
    })
  })
}

function makeFrontier(input: {
  readonly previous: FleetFactFrontier | null
  readonly context: FleetOwnerRef
  readonly computer: ComputerIdentityRef
  readonly lawFrontierDigest: string
  readonly entitlementFrontierDigest: string
  readonly admittedAt: string
  readonly heads: ReadonlyArray<{
    readonly streamId: string
    readonly sequence: number
    readonly factId: string
  }>
}) {
  return Effect.gen(function* () {
    const crypto = yield* FleetRosterCrypto
    const streams = new Map(
      (input.previous?.streams ?? []).map((stream) => [
        stream.streamId,
        stream,
      ]),
    )
    for (const head of input.heads) {
      streams.set(head.streamId, {
        streamId: head.streamId,
        contiguousSequence: head.sequence,
        contiguousFact: { factId: head.factId, payloadDigest: head.factId },
      })
    }
    const orderedStreams = [...streams.values()].sort((left, right) =>
      left.streamId.localeCompare(right.streamId),
    )
    const admittedSetDigest = yield* crypto.sha256(
      new TextEncoder().encode(
        canonicalJson(
          orderedStreams.map(({ streamId, contiguousFact }) => ({
            streamId,
            factId: contiguousFact?.factId ?? null,
          })),
        ),
      ),
    )
    const frontierWithoutIdentity = {
      schemaVersion: FLEET_FACT_FRONTIER_SCHEMA_VERSION,
      frontierId: `sha256:${"0".repeat(64)}`,
      scope: fleetOwnerFactScope(input.context),
      sourceComputer: input.computer,
      streams: orderedStreams,
      gaps: [],
      admittedSetDigest,
      lawFrontierDigest: input.lawFrontierDigest,
      entitlementFrontierDigest: input.entitlementFrontierDigest,
      observedAt: input.admittedAt,
    }
    const decodedFrontier = yield* decodeFleetFactFrontier(
      frontierWithoutIdentity,
    )
    const frontierId = yield* crypto.sha256(
      yield* canonicalFleetFactFrontierIdentityBytes(decodedFrontier),
    )
    return yield* decodeFleetFactFrontier({
      ...frontierWithoutIdentity,
      frontierId,
    })
  })
}

function streamHead(frontier: FleetFactFrontier, streamId: string) {
  return frontier.streams.find((stream) => stream.streamId === streamId) ?? null
}

const VERIFIED_CERTIFICATES_KEPT = 64

function makeCertifiedComputerAuthorLifecycle(input: {
  readonly repository: FleetFactRepositoryApi
  readonly secretStore: RuntimeSecretStoreServiceApi
  readonly crypto: FleetRosterCryptoRuntime
  readonly signer: CertifierSigner
  readonly certifies: (
    identity: FleetAuthorityIdentity,
  ) => Effect.Effect<boolean, GatewayUnknownValue>
  readonly foundedHere: (
    identity: FleetAuthorityIdentity,
  ) => Effect.Effect<boolean, GatewayUnknownValue>
  readonly certifyingKey: (input: {
    readonly identity: FleetAuthorityIdentity
    readonly computer: ComputerIdentityRef
    readonly keyId?: string
  }) => Effect.Effect<ContextPublicKey | null, GatewayUnknownValue>
  readonly certifyingKeys: (
    identity: FleetAuthorityIdentity,
  ) => Effect.Effect<ReadonlyArray<ContextPublicKey>, GatewayUnknownValue>
  readonly certificateHistory: CertificateHistoryLedger
}): CertifiedComputerAuthorLifecycleApi {
  const certifiedHistory = input.certificateHistory.validations<string, true>()
  const certifyingKeys = (identity: FleetAuthorityIdentity) =>
    input
      .certifyingKeys(identity)
      .pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "projection_refused",
            "The owner's certifying keys could not be read.",
            cause,
          ),
        ),
      )
  const certifies = (identity: FleetAuthorityIdentity) =>
    input
      .certifies(identity)
      .pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "custody_missing",
            "Whether this computer certifies its own author for the owner could not be read.",
            cause,
          ),
        ),
      )
  const enrollsInPlace = (identity: FleetAuthorityIdentity) =>
    Effect.gen(function* () {
      if (Option.isNone(yield* SqliteTransactionContext)) return true
      return yield* input.foundedHere(identity)
    }).pipe(
      Effect.mapError((cause) =>
        lifecycleError(
          "custody_missing",
          "Whether this computer made the owner's first member could not be read.",
          cause,
        ),
      ),
    )
  const certifyingKey = (
    identity: FleetAuthorityIdentity,
    computer: ComputerIdentityRef,
    keyId?: string,
  ) =>
    input
      .certifyingKey({
        identity,
        computer,
        ...(keyId === undefined ? {} : { keyId }),
      })
      .pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "projection_refused",
            "The key that certifies this computer's author could not be read.",
            cause,
          ),
        ),
        Effect.flatMap((key) =>
          key === null
            ? Effect.fail(
                lifecycleError(
                  "authority_refused",
                  "This computer is not one of the owner's members, so nothing certifies its author.",
                ),
              )
            : Effect.succeed(key),
        ),
      )
  const locks = makeKeyedPermits()
  const withVerifier = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provideService(FleetEd25519Verifier, input.crypto))
  const withRosterCrypto = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provideService(FleetRosterCrypto, input.crypto))
  const withEnrollmentLock = <A, E>(
    ref: SecretStoreRef,
    effect: Effect.Effect<A, E>,
  ) => locks.withPermit(ref, effect)

  const stage = (
    request: {
      readonly identity: FleetAuthorityIdentity
      readonly computer: ComputerIdentityRef
      readonly generation: number
      readonly issuedAt: string
      readonly expiresAt: string
      readonly prior: FleetCertifiedComputerAuthorIdentity | null
    },
    lockHeld = false,
  ) =>
    Effect.gen(function* () {
      const context = contextRef(request.identity)
      const ref = yield* withVerifier(
        fleetComputerAuthorSecretRef({
          context,
          computer: request.computer,
          generation: request.generation,
        }),
      )
      const staged = Effect.gen(function* () {
        const stored = yield* input.secretStore
          .get({ ref })
          .pipe(
            Effect.mapError((cause) =>
              lifecycleError(
                "custody_missing",
                "The deterministic computer-author secret could not be read.",
                cause,
              ),
            ),
          )
        const key = yield* certifyingKey(request.identity, request.computer)
        if (stored) {
          const wire = yield* decodeStoredWire(stored.value)
          yield* withVerifier(
            assertWireIdentity(wire, {
              context,
              computer: request.computer,
              generation: request.generation,
            }),
          )
          const exactInterval =
            wire.certificate.issuedAt === request.issuedAt &&
            wire.certificate.expiresAt === request.expiresAt
          const admittedIntervalCoversRequest =
            wire.state === "admitted" &&
            Date.parse(wire.certificate.issuedAt) <=
              Date.parse(request.issuedAt) &&
            Date.parse(wire.certificate.expiresAt) >=
              Date.parse(request.expiresAt)
          if (
            (!exactInterval && !admittedIntervalCoversRequest) ||
            canonicalJson(wire.prior) !== canonicalJson(request.prior)
          ) {
            return yield* Effect.fail(
              lifecycleError(
                "custody_conflict",
                "The existing computer-author enrollment carries a different validity interval.",
              ),
            )
          }
          return { ref, wire }
        }
        const pair = yield* input.crypto
          .generateEd25519KeyPair()
          .pipe(
            Effect.mapError((cause) =>
              lifecycleError(
                "signing_refused",
                "The computer-author signing key pair could not be generated.",
                cause,
              ),
            ),
          )
        const certificate = yield* withVerifier(
          makeCertificate({
            ...request,
            publicKeyMultibase: pair.publicKeyMultibase,
            certifyingKey: key,
            signer: input.signer,
          }),
        ).pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "signing_refused",
              "This computer's own key refused computer-author certification.",
              cause,
            ),
          ),
        )
        const enrollment = fleetComputerAuthorEnrollment({
          context,
          computer: request.computer,
          generation: request.generation,
        })
        const wire: PrivateKeyWire = {
          schemaVersion:
            context.kind === "context_identity"
              ? FLEET_COMPUTER_AUTHOR_PRIVATE_KEY_SCHEMA_VERSION
              : FLEET_COLLECTIVE_COMPUTER_AUTHOR_PRIVATE_KEY_SCHEMA_VERSION,
          enrollment,
          enrollmentDigest: yield* withVerifier(
            fleetComputerAuthorEnrollmentDigest(enrollment),
          ),
          context,
          computer: request.computer,
          generation: request.generation,
          prior: request.prior,
          certificate,
          certificateRef: certificate.author.certificateRef,
          certificateDigest: certificate.author.certificateDigest,
          signingKeyId: certificate.signingKey.keyId,
          signingKeyFingerprint: certificate.signingKeyFingerprint,
          publicKeyMultibase: pair.publicKeyMultibase,
          privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
          state: "staged",
        }
        yield* input.secretStore
          .set({ ref, value: canonicalJson(wire) })
          .pipe(
            Effect.mapError((cause) =>
              lifecycleError(
                "custody_conflict",
                "The staged computer-author secret could not be persisted.",
                cause,
              ),
            ),
          )
        return { ref, wire }
      })
      return yield* lockHeld ? staged : withEnrollmentLock(ref, staged)
    })

  const markAdmitted = (ref: SecretStoreRef, wire: PrivateKeyWire) =>
    Effect.gen(function* () {
      if (wire.state === "admitted") return
      yield* input.secretStore
        .set({ ref, value: canonicalJson({ ...wire, state: "admitted" }) })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "custody_conflict",
              "The admitted computer-author secret state could not be finalized.",
              cause,
            ),
          ),
        )
    })

  const admit = (admission: Parameters<FleetFactRepositoryApi["admit"]>[0]) =>
    input.repository
      .admit(admission)
      .pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "fact_admission_refused",
            "The canonical fleet fact repository refused computer-author admission.",
            cause,
          ),
        ),
      )

  const enrollUnderLock: CertifiedComputerAuthorLifecycleApi["enroll"] = (
    request,
  ) =>
    Effect.gen(function* () {
      yield* requireAuthority(request)
      const key = yield* certifyingKey(request.identity, request.computer)
      const current = yield* input.repository
        .resolveCurrentCertifiedComputerAuthor({
          context: contextRef(request.identity),
          computer: request.computer,
        })
        .pipe(
          Effect.catch((cause) =>
            cause.code === "projection_missing" &&
            cause.message.startsWith("No globally admitted")
              ? Effect.succeed(null)
              : Effect.fail(
                  lifecycleError(
                    "projection_refused",
                    "Existing Context-wide author history cannot be replaced by enrollment.",
                    cause,
                  ),
                ),
          ),
        )
      if (current !== null && current.identity.generation > 1)
        return yield* Effect.fail(
          lifecycleError(
            "custody_conflict",
            "Generation-one enrollment cannot replace the existing global certified author history; the current author requires a law binding.",
          ),
        )
      const staged = yield* stage({ ...request, prior: null }, true)
      const identity = staged.wire.certificate
      const envelope = yield* withRosterCrypto(
        makeEnvelope({
          record: identity,
          recordKind: "identity",
          context: contextRef(request.identity),
          computer: request.computer,
          authority: request.authority,
          lawFrontierDigest: request.lawFrontierDigest,
          admittedAt: request.admittedAt,
          effectiveAt: request.issuedAt,
          streamId: fleetComputerAuthorIdentityStreamId(
            request.computer,
            request.lawFrontierDigest,
          ),
          sequence: 1,
          previousFactId: null,
          causalParentFactIds: [],
          signer: staged.wire,
        }),
      ).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "signing_refused",
            "The certified author could not sign its enrollment fact.",
            cause,
          ),
        ),
      )
      const frontier = yield* withRosterCrypto(
        makeFrontier({
          previous: null,
          context: contextRef(request.identity),
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
          entitlementFrontierDigest:
            request.authority.entitlementFrontierDigest,
          admittedAt: request.admittedAt,
          heads: [
            {
              streamId: fleetComputerAuthorIdentityStreamId(
                request.computer,
                request.lawFrontierDigest,
              ),
              sequence: 1,
              factId: envelope.factId,
            },
          ],
        }),
      ).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "projection_refused",
            "The enrollment frontier could not be constructed.",
            cause,
          ),
        ),
      )
      const journaled: PrivateKeyWire = {
        ...staged.wire,
        enrollmentAdmission: {
          frontier,
          identityEnvelope: envelope,
          certifyingKey: key,
          admittedAt: request.admittedAt,
        },
      }
      yield* input.secretStore
        .set({ ref: staged.ref, value: canonicalJson(journaled) })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "custody_conflict",
              "The real signed enrollment could not be journaled before repository mutation.",
              cause,
            ),
          ),
        )
      yield* admit({
        envelope,
        frontier,
        expectedContext: contextRef(request.identity),
        expectedComputer: request.computer,
        certifyingKey: key,
        admittedAt: request.admittedAt,
      })
      yield* markAdmitted(staged.ref, journaled)
      return identity
    }).pipe(Effect.mapError(translateLifecycleProviderFailure))

  const enroll: CertifiedComputerAuthorLifecycleApi["enroll"] = (request) =>
    Effect.gen(function* () {
      const ref = yield* withVerifier(
        fleetComputerAuthorSecretRef({
          context: contextRef(request.identity),
          computer: request.computer,
          generation: request.generation,
        }),
      )
      return yield* withEnrollmentLock(ref, enrollUnderLock(request))
    }).pipe(Effect.mapError(translateLifecycleProviderFailure))

  const replaceAuthor = (
    request: CertifiedComputerAuthorRotationInput,
    kind: "rotate" | "supersede",
  ): Effect.Effect<
    FleetCertifiedComputerAuthorIdentity,
    CertifiedComputerAuthorLifecycleError
  > =>
    Effect.gen(function* () {
      yield* requireAuthority(request)
      const context = contextRef(request.identity)
      const key = yield* certifyingKey(request.identity, request.computer)
      if (
        kind === "supersede" &&
        ((request.effectiveAt < request.prior.expiresAt &&
          request.prior.certifyingKeyId === key.keyId) ||
          request.admittedAt < request.effectiveAt)
      ) {
        return yield* Effect.fail(
          lifecycleError(
            "authority_refused",
            "Recovering an author requires an expired prior generation or one certified by another key, and a present-time next certificate.",
          ),
        )
      }
      const nextRef = yield* withVerifier(
        fleetComputerAuthorSecretRef({
          context,
          computer: request.computer,
          generation: request.prior.generation + 1,
        }),
      )
      const existingNext = yield* input.secretStore
        .get({ ref: nextRef })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "custody_missing",
              "The deterministic next computer-author secret could not be read.",
              cause,
            ),
          ),
        )
      const prior = yield* input.repository
        .resolveCertifiedComputerAuthor({
          context,
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
        })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "projection_refused",
              "The exact prior computer-author projection is unavailable.",
              cause,
            ),
          ),
        )
      const current = yield* input.repository
        .resolveCurrentCertifiedComputerAuthor({
          context,
          computer: request.computer,
        })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "projection_refused",
              "The Context-wide current author history cannot be resolved for replacement.",
              cause,
            ),
          ),
        )
      if (
        current.identity.generation > request.prior.generation &&
        !samePrior(current.identity, prior)
      ) {
        if (
          kind === "supersede" &&
          request.effectiveAt >= current.identity.expiresAt
        ) {
          const source = yield* input.repository
            .resolveAdmittedLawFrontier({
              computer: request.computer,
              lawFrontierDigest: current.lawFrontierDigest,
            })
            .pipe(
              Effect.mapError((cause) =>
                lifecycleError(
                  "projection_refused",
                  "The actual expired global successor source authority is unavailable.",
                  cause,
                ),
              ),
            )
          yield* replaceAuthor(
            {
              ...request,
              prior: current.identity,
              lawFrontierDigest: current.lawFrontierDigest,
              authority: {
                authorPolicy: source.authorPolicy,
                entitlement: source.entitlement,
                retention: source.retention,
                entitlementFrontierDigest: source.entitlementFrontierDigest,
              },
            },
            "supersede",
          )
        }
        return (yield* adoptLocalAuthor({
          ...request,
          sourceLawFrontierDigest: request.lawFrontierDigest,
          issuedAt: request.effectiveAt,
          signatureDomain: "outer.fleet.computer-author-lifecycle.v1",
        })).identity
      }
      if (existingNext) {
        const resumed = yield* decodeStoredWire(existingNext.value)
        yield* withVerifier(
          assertWireIdentity(resumed, {
            context,
            computer: request.computer,
            generation: request.prior.generation + 1,
          }),
        )
        if (
          resumed.admission !== undefined &&
          samePrior(request.prior, prior)
        ) {
          const journal = resumed.admission
          const savedIdentity = journal.identityEnvelope.payload.payload
          const savedTransition =
            yield* decodeFleetCertifiedComputerAuthorTransition(
              journal.transitionEnvelope.payload.payload.kind === "inline"
                ? journal.transitionEnvelope.payload.payload.value
                : null,
            ).pipe(
              Effect.mapError((cause) =>
                lifecycleError(
                  "custody_conflict",
                  "The custody admission journal contains an invalid author transition.",
                  cause,
                ),
              ),
            )
          if (
            journal.frontier.lawFrontierDigest !== request.lawFrontierDigest ||
            journal.admittedAt > request.admittedAt ||
            canonicalJson(journal.certifyingKey) !== canonicalJson(key) ||
            savedIdentity.kind !== "inline" ||
            canonicalJson(savedIdentity.value) !==
              canonicalJson(resumed.certificate) ||
            !samePrior(savedTransition.prior, request.prior) ||
            savedTransition.next === null ||
            !samePrior(savedTransition.next, resumed.certificate)
          )
            return yield* Effect.fail(
              lifecycleError(
                "custody_conflict",
                "The signed custody journal is foreign to the exact prior, next certificate, law, certifying key, or admission time.",
              ),
            )
          const admissionBase = {
            frontier: journal.frontier,
            expectedContext: context,
            expectedComputer: request.computer,
            certifyingKey: key,
            admittedAt: journal.admittedAt,
          }
          yield* input.repository
            .admitBatch([
              { ...admissionBase, envelope: journal.transitionEnvelope },
              { ...admissionBase, envelope: journal.identityEnvelope },
            ])
            .pipe(
              Effect.mapError((cause) =>
                lifecycleError(
                  "fact_admission_refused",
                  "The repository refused exact replay of the real signed custody admission journal.",
                  cause,
                ),
              ),
            )
          yield* markAdmitted(nextRef, resumed)
          if (
            request.effectiveAt >= resumed.certificate.issuedAt &&
            request.expiresAt <= resumed.certificate.expiresAt &&
            request.admittedAt < resumed.certificate.expiresAt
          )
            return resumed.certificate
          if (
            request.effectiveAt >= resumed.certificate.expiresAt &&
            kind !== "supersede"
          )
            return yield* Effect.fail(
              lifecycleError(
                "authority_refused",
                "An expired resumed certificate requires an explicit author recovery.",
              ),
            )
          return yield* replaceAuthor(
            { ...request, prior: resumed.certificate },
            request.effectiveAt >= resumed.certificate.expiresAt
              ? "supersede"
              : "rotate",
          )
        }
        if (
          canonicalJson(resumed.prior) !== canonicalJson(request.prior) ||
          resumed.certificate.issuedAt !== request.effectiveAt ||
          resumed.certificate.expiresAt !== request.expiresAt
        ) {
          return yield* Effect.fail(
            lifecycleError(
              "custody_conflict",
              "The staged next computer-author secret names a different prior identity.",
            ),
          )
        }
        if (samePrior(resumed.certificate, prior)) {
          yield* markAdmitted(nextRef, resumed)
          return resumed.certificate
        }
      }
      if (!samePrior(request.prior, prior)) {
        return yield* Effect.fail(
          lifecycleError(
            "projection_refused",
            "Rotation does not name the exact active computer-author generation.",
          ),
        )
      }
      const priorFrontier = yield* input.repository
        .resolveAdmittedLawFrontier({
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
        })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "projection_refused",
              "The exact prior law frontier is unavailable.",
              cause,
            ),
          ),
        )
      if (fleetOwnerRefId(priorFrontier.context) !== fleetOwnerRefId(context)) {
        return yield* Effect.fail(
          lifecycleError(
            "projection_refused",
            "The selected law frontier belongs to a different Context.",
          ),
        )
      }
      const priorWire =
        kind === "rotate"
          ? yield* readExactAdmittedWire({
              context,
              computer: request.computer,
              identity: prior,
            })
          : null
      const staged = yield* stage({
        identity: request.identity,
        computer: request.computer,
        generation: prior.generation + 1,
        issuedAt: request.effectiveAt,
        expiresAt: request.expiresAt,
        prior,
      })
      const transition = yield* withVerifier(
        makeTransition({
          identity: request.identity,
          computer: request.computer,
          prior,
          next: staged.wire.certificate,
          kind,
          effectiveAt: request.effectiveAt,
          lawFrontierDigest: request.lawFrontierDigest,
          certifyingKey: key,
          signer: input.signer,
        }),
      ).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "signing_refused",
            "This computer's own key refused computer-author rotation.",
            cause,
          ),
        ),
      )
      const priorIdentityHead = streamHead(
        priorFrontier.frontier,
        fleetComputerAuthorIdentityStreamId(
          request.computer,
          request.lawFrontierDigest,
        ),
      )
      const priorTransitionHead = streamHead(
        priorFrontier.frontier,
        transitionStreamId(request.computer, request.lawFrontierDigest),
      )
      if (!priorIdentityHead?.contiguousFact) {
        return yield* Effect.fail(
          lifecycleError(
            "projection_refused",
            "The prior frontier omits the exact computer-author identity stream.",
          ),
        )
      }
      const transitionEnvelope = yield* withRosterCrypto(
        makeEnvelope({
          record: transition,
          recordKind: "transition",
          context,
          computer: request.computer,
          authority: request.authority,
          lawFrontierDigest: request.lawFrontierDigest,
          admittedAt: request.admittedAt,
          effectiveAt: request.effectiveAt,
          streamId: transitionStreamId(
            request.computer,
            request.lawFrontierDigest,
          ),
          sequence: (priorTransitionHead?.contiguousSequence ?? 0) + 1,
          previousFactId: priorTransitionHead?.contiguousFact?.factId ?? null,
          causalParentFactIds: [priorIdentityHead.contiguousFact.factId],
          signer: priorWire?.wire ?? staged.wire,
        }),
      ).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "signing_refused",
            "The prior certified author could not sign the rotation fact.",
            cause,
          ),
        ),
      )
      const identityEnvelope = yield* withRosterCrypto(
        makeEnvelope({
          record: staged.wire.certificate,
          recordKind: "identity",
          context,
          computer: request.computer,
          authority: request.authority,
          lawFrontierDigest: request.lawFrontierDigest,
          admittedAt: request.admittedAt,
          effectiveAt: request.effectiveAt,
          streamId: fleetComputerAuthorIdentityStreamId(
            request.computer,
            request.lawFrontierDigest,
          ),
          sequence: priorIdentityHead.contiguousSequence + 1,
          previousFactId: priorIdentityHead.contiguousFact.factId,
          causalParentFactIds: [transitionEnvelope.factId],
          signer: staged.wire,
        }),
      ).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "signing_refused",
            "The next certified author could not sign its identity fact.",
            cause,
          ),
        ),
      )
      const frontier = yield* withRosterCrypto(
        makeFrontier({
          previous: priorFrontier.frontier,
          context,
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
          entitlementFrontierDigest:
            request.authority.entitlementFrontierDigest,
          admittedAt: request.admittedAt,
          heads: [
            {
              streamId: transitionStreamId(
                request.computer,
                request.lawFrontierDigest,
              ),
              sequence: (priorTransitionHead?.contiguousSequence ?? 0) + 1,
              factId: transitionEnvelope.factId,
            },
            {
              streamId: fleetComputerAuthorIdentityStreamId(
                request.computer,
                request.lawFrontierDigest,
              ),
              sequence: priorIdentityHead.contiguousSequence + 1,
              factId: identityEnvelope.factId,
            },
          ],
        }),
      ).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "projection_refused",
            "The rotation frontier could not be constructed.",
            cause,
          ),
        ),
      )
      const admissionWire: PrivateKeyWire = {
        ...staged.wire,
        admission: {
          frontier,
          transitionEnvelope,
          identityEnvelope,
          certifyingKey: key,
          admittedAt: request.admittedAt,
        },
      }
      yield* input.secretStore
        .set({ ref: staged.ref, value: canonicalJson(admissionWire) })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "custody_conflict",
              "The real signed author admission pair could not be durably journaled before repository mutation.",
              cause,
            ),
          ),
        )
      const admissionBase = {
        frontier,
        expectedContext: context,
        expectedComputer: request.computer,
        certifyingKey: key,
        admittedAt: request.admittedAt,
      }
      yield* input.repository
        .admitBatch([
          { ...admissionBase, envelope: transitionEnvelope },
          { ...admissionBase, envelope: identityEnvelope },
        ])
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "fact_admission_refused",
              "The canonical fleet fact repository refused the atomic computer-author transition and identity.",
              cause,
            ),
          ),
        )
      yield* markAdmitted(staged.ref, admissionWire)
      return staged.wire.certificate
    }).pipe(Effect.mapError(translateLifecycleProviderFailure))

  const rotate: CertifiedComputerAuthorLifecycleApi["rotate"] = (request) =>
    replaceAuthor(request, "rotate")

  const recover: CertifiedComputerAuthorLifecycleApi["recover"] = (request) =>
    replaceAuthor(request, "supersede")

  const revoke: CertifiedComputerAuthorLifecycleApi["revoke"] = (request) =>
    Effect.gen(function* () {
      yield* requireAuthority(request)
      const context = contextRef(request.identity)
      const key = yield* certifyingKey(request.identity, request.computer)
      const prior = yield* input.repository
        .resolveCertifiedComputerAuthor({
          context,
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
        })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "projection_refused",
              "The exact prior computer-author projection is unavailable.",
              cause,
            ),
          ),
        )
      if (!samePrior(request.prior, prior)) {
        return yield* Effect.fail(
          lifecycleError(
            "projection_refused",
            "Revocation does not name the exact active computer-author generation.",
          ),
        )
      }
      const priorFrontier = yield* input.repository
        .resolveAdmittedLawFrontier({
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
        })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "projection_refused",
              "The exact prior law frontier is unavailable.",
              cause,
            ),
          ),
        )
      const priorWire = yield* readExactAdmittedWire({
        context,
        computer: request.computer,
        identity: prior,
      })
      const priorIdentityHead = streamHead(
        priorFrontier.frontier,
        fleetComputerAuthorIdentityStreamId(
          request.computer,
          request.lawFrontierDigest,
        ),
      )
      const priorTransitionHead = streamHead(
        priorFrontier.frontier,
        transitionStreamId(request.computer, request.lawFrontierDigest),
      )
      if (!priorIdentityHead?.contiguousFact) {
        return yield* Effect.fail(
          lifecycleError(
            "projection_refused",
            "The prior frontier omits the exact computer-author identity stream.",
          ),
        )
      }
      const transition = yield* withVerifier(
        makeTransition({
          identity: request.identity,
          computer: request.computer,
          prior,
          next: null,
          kind: "revoke",
          effectiveAt: request.effectiveAt,
          lawFrontierDigest: request.lawFrontierDigest,
          certifyingKey: key,
          signer: input.signer,
        }),
      ).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "signing_refused",
            "This computer's own key refused computer-author revocation.",
            cause,
          ),
        ),
      )
      const envelope = yield* withRosterCrypto(
        makeEnvelope({
          record: transition,
          recordKind: "transition",
          context,
          computer: request.computer,
          authority: request.authority,
          lawFrontierDigest: request.lawFrontierDigest,
          admittedAt: request.admittedAt,
          effectiveAt: request.effectiveAt,
          streamId: transitionStreamId(
            request.computer,
            request.lawFrontierDigest,
          ),
          sequence: (priorTransitionHead?.contiguousSequence ?? 0) + 1,
          previousFactId: priorTransitionHead?.contiguousFact?.factId ?? null,
          causalParentFactIds: [priorIdentityHead.contiguousFact.factId],
          signer: priorWire.wire,
        }),
      ).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "signing_refused",
            "The certified author could not sign the revocation fact.",
            cause,
          ),
        ),
      )
      const frontier = yield* withRosterCrypto(
        makeFrontier({
          previous: priorFrontier.frontier,
          context,
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
          entitlementFrontierDigest:
            request.authority.entitlementFrontierDigest,
          admittedAt: request.admittedAt,
          heads: [
            {
              streamId: transitionStreamId(
                request.computer,
                request.lawFrontierDigest,
              ),
              sequence: (priorTransitionHead?.contiguousSequence ?? 0) + 1,
              factId: envelope.factId,
            },
          ],
        }),
      ).pipe(
        Effect.mapError((cause) =>
          lifecycleError(
            "projection_refused",
            "The revocation frontier could not be constructed.",
            cause,
          ),
        ),
      )
      yield* admit({
        envelope,
        frontier,
        expectedContext: context,
        expectedComputer: request.computer,
        certifyingKey: key,
        admittedAt: request.admittedAt,
      })
      return undefined
    }).pipe(Effect.mapError(translateLifecycleProviderFailure))

  const admittedWires = new Map<
    SecretStoreRef,
    Effect.Success<ReturnType<typeof decodeStoredWire>>
  >()

  function readExactAdmittedWire(request: {
    readonly context: FleetOwnerRef
    readonly computer: ComputerIdentityRef
    readonly identity: FleetCertifiedComputerAuthorIdentity
  }) {
    return Effect.gen(function* () {
      const enrollment = {
        context: request.identity.author.owner,
        computer: request.identity.author.computer,
        generation: request.identity.generation,
      }
      if (
        canonicalJson(request.context) !== canonicalJson(enrollment.context) ||
        request.computer.computerId !== enrollment.computer.computerId
      )
        return yield* Effect.fail(
          lifecycleError(
            "custody_conflict",
            "Private author custody requires the exact certified owner and computer identity.",
          ),
        )
      const ref = yield* withVerifier(fleetComputerAuthorSecretRef(enrollment))
      const wire =
        admittedWires.get(ref) ?? (yield* readStoredWire(ref, enrollment))
      if (
        wire.state !== "admitted" ||
        canonicalJson(wire.certificate) !== canonicalJson(request.identity)
      ) {
        return yield* Effect.fail(
          lifecycleError(
            "custody_conflict",
            "The exact computer-author projection and admitted custody differ.",
          ),
        )
      }
      admittedWires.set(ref, wire)
      return { ref, wire }
    })
  }

  function readStoredWire(
    ref: SecretStoreRef,
    enrollment: Parameters<typeof fleetComputerAuthorSecretRef>[0],
  ) {
    return Effect.gen(function* () {
      const stored = yield* input.secretStore
        .get({ ref })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "custody_missing",
              "The exact computer-author secret could not be read.",
              cause,
            ),
          ),
        )
      if (!stored) {
        return yield* Effect.fail(
          lifecycleError(
            "custody_missing",
            "The exact admitted computer-author secret is absent.",
          ),
        )
      }
      const wire = yield* decodeStoredWire(stored.value)
      yield* withVerifier(assertWireIdentity(wire, enrollment))
      return wire
    })
  }

  const resolveCertifiedAuthor: CertifiedComputerAuthorLifecycleApi["resolveCertifiedAuthor"] =
    (request) =>
      Effect.gen(function* () {
        const issuedAt = Date.parse(request.issuedAt)
        const expiresAt = Date.parse(request.expiresAt)
        if (
          !Number.isFinite(issuedAt) ||
          !Number.isFinite(expiresAt) ||
          expiresAt <= issuedAt
        ) {
          return yield* Effect.fail(
            lifecycleError(
              "projection_refused",
              "Certified author resolution requires one valid interval.",
            ),
          )
        }
        const authority = yield* input.repository
          .resolveAdmittedLawFrontier({
            computer: request.computer,
            lawFrontierDigest: request.lawFrontierDigest,
          })
          .pipe(
            Effect.mapError((cause) =>
              lifecycleError(
                "projection_refused",
                "No exact admitted law-frontier authority is available.",
                cause,
              ),
            ),
          )
        const identity = yield* input.repository
          .resolveCertifiedComputerAuthor({
            context: authority.context,
            computer: request.computer,
            lawFrontierDigest: request.lawFrontierDigest,
          })
          .pipe(
            Effect.mapError((cause) =>
              lifecycleError(
                "projection_refused",
                "No exact admitted certified computer-author projection is available.",
                cause,
              ),
            ),
          )
        if (
          canonicalJson(identity.author.owner) !==
            canonicalJson(authority.context) ||
          identity.author.computer.computerId !== request.computer.computerId ||
          request.issuedAt < identity.issuedAt ||
          request.expiresAt > identity.expiresAt
        ) {
          return yield* Effect.fail(
            lifecycleError(
              "projection_refused",
              "The certified computer author does not match the exact Context, computer, frontier, and interval.",
            ),
          )
        }
        const publicKey = yield* input.crypto
          .importEd25519PublicKey(identity.signingKey.publicKeyMultibase)
          .pipe(
            Effect.mapError((cause) =>
              lifecycleError(
                "projection_refused",
                "The certified computer-author public verification key is invalid.",
                cause,
              ),
            ),
          )
        return { authority, identity, publicKey }
      })

  const resolveLocalAuthor: CertifiedComputerAuthorLifecycleApi["resolveLocalAuthor"] =
    (request) =>
      Effect.gen(function* () {
        if (request.signatureDomain.trim().length === 0) {
          return yield* Effect.fail(
            lifecycleError(
              "signing_refused",
              "Local author resolution requires one explicit signature domain.",
            ),
          )
        }
        const resolved = yield* resolveCertifiedAuthor(request)
        const { wire } = yield* readExactAdmittedWire({
          context: resolved.authority.context,
          computer: request.computer,
          identity: resolved.identity,
        })
        return localAuthorOf(resolved, wire, request.signatureDomain)
      }).pipe(Effect.mapError(translateLifecycleProviderFailure))

  const localAuthorOf = (
    resolved: Effect.Success<ReturnType<typeof resolveCertifiedAuthor>>,
    wire: Effect.Success<ReturnType<typeof readExactAdmittedWire>>["wire"],
    signatureDomain: string,
  ): ResolvedLocalComputerAuthor => {
    const signedBytes = (payloadBytes: Uint8Array) =>
      input.crypto.signEd25519({
        payload: payloadBytes,
        privateKeyPkcs8Base64Url: wire.privateKeyPkcs8Base64Url,
      })
    const refused = (cause: unknown) =>
      lifecycleError(
        "signing_refused",
        "The resolved local computer author refused the fleet fact payload.",
        cause,
      )
    return {
      ...resolved,
      signatureDomain,
      signFleetFactPayload: (payload: FleetFactPayload) =>
        fleetFactSignatureBytes(payload).pipe(
          Effect.flatMap(signedBytes),
          Effect.mapError(refused),
        ),
      signCanonicalFleetFactPayload: (canonicalPayload: string) =>
        signedBytes(fleetFactSignatureBytesOf(canonicalPayload)).pipe(
          Effect.mapError(refused),
        ),
      signPayloadSha256: (payloadSha256: `sha256:${string}`) =>
        /^sha256:[a-f0-9]{64}$/u.test(payloadSha256)
          ? input.crypto
              .signEd25519({
                payload: new TextEncoder().encode(payloadSha256),
                privateKeyPkcs8Base64Url: wire.privateKeyPkcs8Base64Url,
              })
              .pipe(
                Effect.mapError((cause) =>
                  lifecycleError(
                    "signing_refused",
                    "The resolved local computer author refused the payload digest.",
                    cause,
                  ),
                ),
              )
          : Effect.fail(
              lifecycleError(
                "signing_refused",
                "The resolved local computer author received an invalid payload digest.",
              ),
            ),
    }
  }

  const verifiedCertificates = new Map<string, true>()
  const certificateVerified = (
    identity: FleetCertifiedComputerAuthorIdentity,
    certifyingKey: ContextPublicKey,
  ) =>
    Effect.suspend(() => {
      const key = canonicalJson([identity, certifyingKey])
      if (verifiedCertificates.has(key)) return Effect.succeed(true)
      return withVerifier(
        verifyFleetCertifiedComputerAuthorCertificate({
          identity,
          certifyingKey,
        }),
      ).pipe(
        Effect.tap((verified) =>
          Effect.sync(() => {
            if (!verified) return
            if (verifiedCertificates.size >= VERIFIED_CERTIFICATES_KEPT)
              verifiedCertificates.clear()
            verifiedCertificates.set(key, true)
          }),
        ),
      )
    })

  const verifyCertificationFact = ({
    fact,
    context,
    keys,
  }: {
    readonly fact: FleetFactProjectionInput
    readonly context: FleetOwnerRef
    readonly keys: ReadonlyMap<string, ContextPublicKey>
  }) =>
    Effect.gen(function* () {
      const certifiedBy = (
        certificate: FleetCertifiedComputerAuthorIdentity,
      ) => {
        const key = keys.get(certificate.certifyingKeyId)
        return key === undefined
          ? Effect.succeed(false)
          : withVerifier(
              verifyFleetCertifiedComputerAuthorCertificate({
                identity: certificate,
                certifyingKey: key,
              }),
            )
      }
      const payload = fact.envelope.payload
      let certificate: FleetCertifiedComputerAuthorIdentity
      const value =
        payload.payload.kind === "inline" ? payload.payload.value : null
      if (
        payload.recordSchemaVersion ===
        FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION
      )
        certificate = yield* withVerifier(
          decodeFleetCertifiedComputerAuthorIdentity(value),
        )
      else if (
        payload.recordSchemaVersion ===
          FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION ||
        payload.recordSchemaVersion ===
          FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION
      ) {
        const transition = yield* withVerifier(
          decodeFleetCertifiedComputerAuthorTransition(value),
        )
        const transitionKey = keys.get(transition.certifyingKeyId)
        if (
          transitionKey === undefined ||
          !(yield* withVerifier(
            verifyFleetCertifiedComputerAuthorTransition({
              transition,
              expectedContext: context,
              certifyingKey: transitionKey,
            }),
          )) ||
          !(yield* certifiedBy(transition.prior)) ||
          (transition.next !== null && !(yield* certifiedBy(transition.next)))
        )
          return yield* Effect.fail(
            lifecycleError(
              "projection_refused",
              "The actual certification history carries an invalid author transition.",
            ),
          )
        certificate =
          fleetTransitionReplacesPrior(transition) && transition.next !== null
            ? transition.next
            : transition.prior
      } else if (
        payload.recordSchemaVersion ===
        FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION
      ) {
        const binding = yield* decodeFleetComputerAuthorLawBinding(value)
        if (
          binding.certifyingKeyId !== binding.identity.certifyingKeyId ||
          canonicalJson(binding.identity.author) !==
            canonicalJson(payload.author)
        )
          return yield* Effect.fail(
            lifecycleError(
              "projection_refused",
              "The actual certification history carries a law binding not made by its own certified computer under the key that certified it.",
            ),
          )
        certificate = binding.identity
      } else return true as const
      if (
        canonicalJson(certificate.author.owner) !== canonicalJson(context) ||
        !(yield* certifiedBy(certificate)) ||
        (yield* withVerifier(
          verifyFleetFactEnvelopeIntegrity({
            envelope: fact.envelope,
            signingKey: {
              keyId: certificate.signingKey.keyId,
              publicKeyMultibase: certificate.signingKey.publicKeyMultibase,
            },
          }),
        )).status !== "valid"
      )
        return yield* Effect.fail(
          lifecycleError(
            "projection_refused",
            "The actual certification history fails its certifying key's and its author's signature verification.",
          ),
        )
      return true as const
    })

  const recertifyUnderCurrentKey = (
    request: LifecycleBase,
    current: {
      readonly identity: FleetCertifiedComputerAuthorIdentity
      readonly lawFrontierDigest: string
    },
  ) =>
    Effect.gen(function* () {
      const source = yield* input.repository
        .resolveAdmittedLawFrontier({
          computer: request.computer,
          lawFrontierDigest: current.lawFrontierDigest,
        })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "projection_refused",
              "The law of the author certified by another key is unavailable.",
              cause,
            ),
          ),
        )
      const lifetime =
        Date.parse(current.identity.expiresAt) -
        Date.parse(current.identity.issuedAt)
      const key = yield* certifyingKey(request.identity, request.computer)
      return yield* replaceAuthor(
        {
          identity: request.identity,
          computer: request.computer,
          lawFrontierDigest: current.lawFrontierDigest,
          authority: {
            authorPolicy: source.authorPolicy,
            entitlement: source.entitlement,
            retention: source.retention,
            entitlementFrontierDigest: source.entitlementFrontierDigest,
          },
          admittedAt: request.admittedAt,
          prior: current.identity,
          effectiveAt: request.admittedAt,
          expiresAt: new Date(
            Math.min(
              Date.parse(request.admittedAt) + lifetime,
              ...(key.validUntil === null ? [] : [Date.parse(key.validUntil)]),
            ),
          ).toISOString(),
        },
        "supersede",
      )
    })

  const adoptLocalAuthor: CertifiedComputerAuthorLifecycleApi["adoptLocalAuthor"] =
    (request) => adoptCertifiedAuthor(request, true)

  const adoptCertifiedAuthor = (
    request: CertifiedComputerAuthorLawAdoptionInput,
    recertify: boolean,
  ): Effect.Effect<
    ResolvedLocalComputerAuthor,
    CertifiedComputerAuthorLifecycleError
  > =>
    Effect.gen(function* () {
      yield* requireAuthority(request)
      if (request.signatureDomain.trim().length === 0)
        return yield* Effect.fail(
          lifecycleError(
            "signing_refused",
            "Author law adoption requires an explicit signature domain.",
          ),
        )
      const context = contextRef(request.identity)
      const repositoryFailure = (cause: unknown) =>
        lifecycleError(
          "projection_refused",
          "The exact admitted author law history is unavailable or divergent.",
          cause,
        )
      const certified = yield* input.repository
        .resolveCurrentCertifiedComputerAuthor({
          context,
          computer: request.computer,
        })
        .pipe(Effect.mapError(repositoryFailure))
      const ownKey = (yield* certifies(request.identity))
        ? yield* certifyingKey(request.identity, request.computer)
        : null
      if (
        recertify &&
        ownKey !== null &&
        certified.identity.certifyingKeyId !== ownKey.keyId
      ) {
        yield* recertifyUnderCurrentKey(request, certified)
        return yield* adoptCertifiedAuthor(request, false)
      }
      const requestedSource = yield* input.repository
        .resolveCertifiedComputerAuthor({
          context,
          computer: request.computer,
          lawFrontierDigest: request.sourceLawFrontierDigest,
        })
        .pipe(Effect.mapError(repositoryFailure))
      const current = yield* input.repository
        .resolveCurrentCertifiedComputerAuthor({
          context,
          computer: request.computer,
        })
        .pipe(Effect.mapError(repositoryFailure))
      if (
        requestedSource.generation > current.identity.generation ||
        Date.parse(request.issuedAt) < Date.parse(current.identity.issuedAt) ||
        Date.parse(request.expiresAt) >
          Date.parse(current.identity.expiresAt) ||
        !Number.isFinite(Date.parse(request.issuedAt)) ||
        !Number.isFinite(Date.parse(request.expiresAt)) ||
        Date.parse(request.expiresAt) <= Date.parse(request.issuedAt)
      )
        return yield* Effect.fail(
          lifecycleError(
            "projection_refused",
            "The globally current certified author does not cover the requested law-binding interval.",
          ),
        )
      const existing = yield* input.repository
        .resolveCertifiedComputerAuthor({
          context,
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
        })
        .pipe(
          Effect.catch((cause) =>
            cause.code === "projection_missing"
              ? Effect.succeed(null)
              : Effect.fail(repositoryFailure(cause)),
          ),
        )
      const trusted = yield* certifyingKey(
        request.identity,
        request.computer,
        current.identity.certifyingKeyId,
      )
      const at = Date.parse(request.admittedAt)
      if (
        !Number.isFinite(at) ||
        at < Date.parse(current.identity.issuedAt) ||
        at >= Date.parse(current.identity.expiresAt) ||
        trusted.status !== "active" ||
        at < Date.parse(trusted.validFrom) ||
        (trusted.validUntil !== null && at >= Date.parse(trusted.validUntil)) ||
        !(yield* certificateVerified(current.identity, trusted))
      )
        return yield* Effect.fail(
          lifecycleError(
            "authority_refused",
            "Law adoption requires the current valid certificate and the active key that certified it.",
          ),
        )
      const history = yield* input.repository
        .resolveFrontier({ frontierId: current.frontierId })
        .pipe(Effect.mapError(repositoryFailure))
      const source = {
        context: fleetFactScopeOwner(history.frontier.scope),
        frontier: history.frontier,
      }
      const sourceHead = streamHead(
        source.frontier,
        fleetComputerAuthorIdentityStreamId(
          request.computer,
          current.lawFrontierDigest,
        ),
      )
      if (
        source.context === null ||
        fleetOwnerRefId(source.context) !== fleetOwnerRefId(context) ||
        !sourceHead?.contiguousFact
      )
        return yield* Effect.fail(
          lifecycleError(
            "projection_refused",
            "The current source frontier omits the exact certified author identity head.",
          ),
        )
      const known = yield* certifyingKeys(request.identity)
      const keys = new Map(known.map((key) => [key.keyId, key] as const))
      const keysDigest = canonicalJson(known)
      yield* Effect.forEach(
        history.facts.filter(
          ({ envelope }) =>
            envelope.payload.recordFamily === "fleet_trust" &&
            envelope.payload.author.computer.computerId ===
              request.computer.computerId,
        ),
        (fact) =>
          certifiedHistory.remember(
            fleetOwnerRefId(context),
            fact.factId,
            [
              fact.envelope.payloadDigest,
              fact.envelope.signature.keyId,
              fact.envelope.signature.signatureMultibase,
              keysDigest,
              request.computer.computerId,
            ],
            verifyCertificationFact({ fact, context, keys }),
          ),
        { discard: true },
      )
      if (existing !== null && samePrior(existing, current.identity)) {
        const resolved = yield* resolveLocalAuthor(request)
        const exactAuthority = {
          authorPolicy: resolved.authority.authorPolicy,
          entitlement: resolved.authority.entitlement,
          retention: resolved.authority.retention,
          entitlementFrontierDigest:
            resolved.authority.entitlementFrontierDigest,
        }
        if (canonicalJson(exactAuthority) !== canonicalJson(request.authority))
          return yield* Effect.fail(
            lifecycleError(
              "authority_refused",
              "The target law binding authority differs from its exact admitted tuple.",
            ),
          )
        return resolved
      }
      const stored = yield* readExactAdmittedWire({
        context,
        computer: request.computer,
        identity: current.identity,
      })
      const nextRef = yield* withVerifier(
        fleetComputerAuthorSecretRef({
          context,
          computer: request.computer,
          generation: current.identity.generation + 1,
        }),
      )
      const pending = yield* input.secretStore
        .get({ ref: nextRef })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "custody_missing",
              "Current computer-author successor custody could not be checked.",
              cause,
            ),
          ),
        )
      if (pending !== null)
        return yield* Effect.fail(
          lifecycleError(
            "custody_conflict",
            "A successor enrollment must finish admission before binding the current computer author to another law.",
          ),
        )
      const previous =
        existing === null
          ? null
          : yield* input.repository
              .resolveAdmittedLawFrontier({
                computer: request.computer,
                lawFrontierDigest: request.lawFrontierDigest,
              })
              .pipe(Effect.mapError(repositoryFailure))
      const priorHead =
        previous === null
          ? null
          : streamHead(
              previous.frontier,
              fleetComputerAuthorIdentityStreamId(
                request.computer,
                request.lawFrontierDigest,
              ),
            )
      const binding: FleetComputerAuthorLawBinding = {
        schemaVersion: FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
        identity: current.identity,
        sourceLawFrontierDigest: current.lawFrontierDigest,
        sourceFrontierId: source.frontier.frontierId,
        sourceIdentityFactId: sourceHead.contiguousFact.factId,
        lawFrontierDigest: request.lawFrontierDigest,
        boundAt: request.admittedAt,
        certifyingKeyId: trusted.keyId,
      }
      const streamId = fleetComputerAuthorIdentityStreamId(
        request.computer,
        request.lawFrontierDigest,
      )
      const sequence = (priorHead?.contiguousSequence ?? 0) + 1
      const envelope = yield* withRosterCrypto(
        makeEnvelope({
          record: binding,
          recordKind: "binding",
          context,
          computer: request.computer,
          authority: request.authority,
          lawFrontierDigest: request.lawFrontierDigest,
          admittedAt: request.admittedAt,
          effectiveAt: request.admittedAt,
          streamId,
          sequence,
          previousFactId: priorHead?.contiguousFact?.factId ?? null,
          causalParentFactIds: source.frontier.streams.flatMap((stream) =>
            stream.contiguousFact === null
              ? []
              : [stream.contiguousFact.factId],
          ),
          signer: stored.wire,
        }),
      )
      const frontier = yield* withRosterCrypto(
        makeFrontier({
          previous: previous?.frontier ?? null,
          context,
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
          entitlementFrontierDigest:
            request.authority.entitlementFrontierDigest,
          admittedAt: request.admittedAt,
          heads: [{ streamId, sequence, factId: envelope.factId }],
        }),
      )
      yield* input.repository
        .admitLocal({
          envelope,
          frontier,
          expectedContext: context,
          expectedComputer: request.computer,
          certifyingKey: trusted,
          certifiedAuthor: current.identity,
          admittedAt: request.admittedAt,
        })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "fact_admission_refused",
              "The canonical fleet fact repository refused this computer's law binding.",
              cause,
            ),
          ),
        )
      if (sequence !== 1) return yield* resolveLocalAuthor(request)
      const publicKey = yield* input.crypto
        .importEd25519PublicKey(current.identity.signingKey.publicKeyMultibase)
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "projection_refused",
              "The certified computer-author public verification key is invalid.",
              cause,
            ),
          ),
        )
      return localAuthorOf(
        {
          authority: {
            context,
            frontier,
            lawFrontierDigest: request.lawFrontierDigest,
            ...request.authority,
          },
          identity: current.identity,
          publicKey,
        },
        stored.wire,
        request.signatureDomain,
      )
    }).pipe(Effect.mapError(translateLifecycleProviderFailure))

  const resumeEnrollment = (request: CertifiedComputerAuthorEnrollmentInput) =>
    Effect.gen(function* () {
      yield* requireAuthority(request)
      const context = contextRef(request.identity)
      const key = yield* certifyingKey(request.identity, request.computer)
      const ref = yield* withVerifier(
        fleetComputerAuthorSecretRef({
          context,
          computer: request.computer,
          generation: 1,
        }),
      )
      const stored = yield* input.secretStore
        .get({ ref })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "custody_missing",
              "Enrollment custody could not be read for recovery.",
              cause,
            ),
          ),
        )
      if (!stored) return null
      const wire = yield* decodeStoredWire(stored.value)
      yield* withVerifier(
        assertWireIdentity(wire, {
          context,
          computer: request.computer,
          generation: 1,
        }),
      )
      const journal = wire.enrollmentAdmission
      if (!journal) return null
      const savedIdentity = journal.identityEnvelope.payload.payload
      if (
        wire.prior !== null ||
        savedIdentity.kind !== "inline" ||
        canonicalJson(savedIdentity.value) !==
          canonicalJson(wire.certificate) ||
        canonicalJson(journal.certifyingKey) !== canonicalJson(key) ||
        journal.admittedAt > request.admittedAt
      )
        return yield* Effect.fail(
          lifecycleError(
            "custody_conflict",
            "The saved enrollment is foreign to the actual certifying key, certificate, or admission time.",
          ),
        )
      yield* admit({
        envelope: journal.identityEnvelope,
        frontier: journal.frontier,
        expectedContext: context,
        expectedComputer: request.computer,
        certifyingKey: key,
        admittedAt: journal.admittedAt,
      })
      yield* markAdmitted(ref, wire)
      return journal.frontier.lawFrontierDigest
    }).pipe(Effect.mapError(translateLifecycleProviderFailure))

  const ensureLocalAuthor: CertifiedComputerAuthorLifecycleApi["ensureLocalAuthor"] =
    (request) => {
      const resolve = () =>
        resolveLocalAuthor({
          computer: request.computer,
          lawFrontierDigest: request.lawFrontierDigest,
          signatureDomain: request.signatureDomain,
          issuedAt: request.issuedAt,
          expiresAt: request.expiresAt,
        })
      return resolve().pipe(
        Effect.catch((cause) =>
          cause.code === "projection_refused"
            ? input.repository
                .resolveCurrentCertifiedComputerAuthor({
                  context: contextRef(request.identity),
                  computer: request.computer,
                })
                .pipe(
                  Effect.matchEffect({
                    onFailure: (error) =>
                      error.code === "projection_missing" &&
                      error.message.startsWith("No globally admitted")
                        ? Effect.gen(function* () {
                            const resumed = yield* resumeEnrollment(request)
                            if (resumed === request.lawFrontierDigest)
                              return yield* resolve()
                            if (resumed !== null)
                              return yield* adoptLocalAuthor({
                                ...request,
                                sourceLawFrontierDigest: resumed,
                              })
                            if (!(yield* certifies(request.identity)))
                              return yield* Effect.fail(
                                lifecycleError(
                                  "certificate_pending",
                                  "This computer's author is not certified yet: this computer is not yet one of the owner's members, so it cannot certify its own author.",
                                ),
                              )
                            if (!(yield* enrollsInPlace(request.identity)))
                              return yield* Effect.fail(
                                lifecycleError(
                                  "certificate_pending",
                                  "This computer's author is not certified yet: it certifies its own author on its next convergence with the person's other computers.",
                                ),
                              )
                            yield* enroll({
                              ...request,
                              expiresAt:
                                request.enrollmentExpiresAt ??
                                request.expiresAt,
                            })
                            return yield* resolve()
                          })
                        : Effect.fail(
                            lifecycleError(
                              "projection_refused",
                              "Current computer-author history cannot be safely enrolled or adopted.",
                              error,
                            ),
                          ),
                    onSuccess: (current) =>
                      adoptLocalAuthor({
                        ...request,
                        sourceLawFrontierDigest: current.lawFrontierDigest,
                      }),
                  }),
                )
            : Effect.fail(cause),
        ),
      )
    }

  return CertifiedComputerAuthorLifecycle.of({
    enroll,
    adoptLocalAuthor,
    rotate,
    recover,
    revoke,
    resolveCertifiedAuthor,
    resolveLocalAuthor,
    certifies,
    certifyingKey: ({ identity, computer }) =>
      certifyingKey(identity, computer),
    ensureLocalAuthor,
  })
}

export const certifiedComputerAuthorLifecycleLayer = Layer.effect(
  CertifiedComputerAuthorLifecycle,
  Effect.gen(function* () {
    const repository = yield* FleetFactRepository
    const secretStore = yield* RuntimeSecretStoreService
    const computerKey = yield* ComputerKeyService
    const crypto = yield* FleetRosterCrypto
    const database = yield* SqliteGatewayDatabase
    const certificateHistory = yield* Effect.acquireRelease(
      Effect.sync(() => certificateHistoryLedger(database)),
      (ledger) => ledger.release,
    )
    const members = (identity: FleetAuthorityIdentity) =>
      fleetOwnerMemberView(identity).pipe(
        Effect.provideService(FleetEd25519Verifier, crypto),
      )
    const ownStanding = (identity: FleetAuthorityIdentity) =>
      Effect.gen(function* () {
        const self = yield* computerKey.current()
        const standing = currentComputerMember(
          yield* members(identity),
          self.computer.computerId,
        )
        return standing?.key.keyId === self.computerKey.keyId
          ? standing
          : undefined
      })
    return makeCertifiedComputerAuthorLifecycle({
      repository,
      secretStore,
      crypto,
      certificateHistory,
      certifies: (identity) =>
        ownStanding(identity).pipe(
          Effect.map((standing) => standing !== undefined),
        ),
      foundedHere: (identity) =>
        ownStanding(identity).pipe(
          Effect.map(
            (standing) =>
              identity.schemaVersion ===
                COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION ||
              (standing !== undefined &&
                standing.vouchedBy === standing.key.keyId),
          ),
        ),
      certifyingKey: ({ identity, computer, keyId }) =>
        members(identity).pipe(
          Effect.map((view) => {
            if (keyId !== undefined)
              return (
                computerCertifyingKey(view, {
                  keyId,
                  computerId: computer.computerId,
                }) ?? null
              )
            const standing = currentComputerMember(view, computer.computerId)
            return standing === undefined
              ? null
              : contextMemberPublicKey(standing)
          }),
        ),
      certifyingKeys: (identity) =>
        members(identity).pipe(
          Effect.map((view) =>
            view.standings.flatMap((standing) =>
              standing.member.kind === "computer"
                ? [contextMemberPublicKey(standing)]
                : [],
            ),
          ),
        ),
      signer: makeCertifierSigner(computerKey, crypto),
    })
  }),
)
