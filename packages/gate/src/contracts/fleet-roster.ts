import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { CollectiveContextRefSchema } from "@outer/gate/contracts/collective-context"
import {
  FleetOwnerRefSchema,
  type FleetOwnerRef,
  fleetOwnerRefId,
} from "@outer/gate/contracts/fleet-fact"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  type ContextPublicKey,
  ContextIdentityRefSchema,
  ContextIdentitySchema,
  ContextPublicKeySchema,
  contextMemberAt,
} from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import { GatewayRegistryDetachedSignatureSchema } from "@outer/gate/contracts/gateway-identity-registry"
import {
  FleetEd25519Verifier,
  type FleetEd25519VerifierRuntime,
  FleetFactFrontierSchema,
  FleetFullComputerFactAuthorSchema,
} from "@outer/gate/contracts/fleet-fact"
import {
  ComputerCapabilitySchema,
  ComputerIdentityRefSchema,
  ComputerPlatformSchema,
} from "@outer/gate/contracts/computer-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import {
  OuterSchemaVersionError,
  decodeUnknownEffectWithVersionGuard,
} from "@outer/gate/contracts/schema-version"
import { TargetShareSpaceRefSchema } from "@outer/gate/contracts/target-share"
import { Effect, Result, Schema } from "effect"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"

export const FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION =
  "fleet-collective-computer-author-transition.v1" as const

export const FLEET_COMPUTER_DESCRIPTOR_SCHEMA_VERSION =
  "fleet-computer-descriptor.v2" as const
export const FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION =
  "fleet-certified-computer-author-identity.v1" as const
export const FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION =
  "fleet-certified-computer-author-transition.v1" as const
export const FLEET_ROSTER_PAYLOAD_SCHEMA_VERSION = "fleet-roster.v2" as const
export const SIGNED_FLEET_ROSTER_SCHEMA_VERSION =
  "signed-fleet-roster.v2" as const
export const FLEET_ROSTER_ACCEPTANCE_STATE_SCHEMA_VERSION =
  "fleet-roster-acceptance-state.v2" as const
export const FLEET_ROSTER_VERIFICATION_RESULT_SCHEMA_VERSION =
  "fleet-roster-verification-result.v2" as const

export const FLEET_ROSTER_MAXIMUM_COMPUTERS = 64
export const FLEET_ROSTER_MAXIMUM_SPACES = 256
export const FLEET_ROSTER_MAXIMUM_REVOCATIONS = 1_024
export const FLEET_ROSTER_MAXIMUM_LIFETIME_MS = 15 * 60 * 1_000
export const FLEET_ROSTER_REFRESH_LEAD_MS = 5 * 60 * 1_000
export const FLEET_ROSTER_CLOCK_SKEW_MS = 30_000
export const FLEET_REVOCATION_STATE_MAXIMUM_AGE_MS = 10 * 60 * 1_000

export function fleetRevocationStateIsFresh(input: {
  readonly issuedAt: string
  readonly now: string
}) {
  const issuedAt = Date.parse(input.issuedAt)
  const now = Date.parse(input.now)
  return (
    issuedAt <= now + FLEET_ROSTER_CLOCK_SKEW_MS &&
    now <=
      issuedAt +
        FLEET_REVOCATION_STATE_MAXIMUM_AGE_MS +
        FLEET_ROSTER_CLOCK_SKEW_MS
  )
}
export const FLEET_ROSTER_SIGNATURE_DOMAIN =
  "outer.fleet-roster.signature.v2" as const
export const FLEET_CERTIFIED_COMPUTER_AUTHOR_CERTIFICATE_SIGNATURE_DOMAIN =
  "outer.fleet-certified-computer-author-certificate.signature.v1" as const
export const FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SIGNATURE_DOMAIN =
  "outer.fleet-certified-computer-author-transition.signature.v1" as const

const FleetNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
const FleetDisplayNameSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(120),
)
const FleetPositiveIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
)
const FleetNonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const FleetSha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

export const FleetCertifiedComputerAuthorIdentitySchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  ),
  author: FleetFullComputerFactAuthorSchema,
  signingKey: ContextPublicKeySchema,
  signingKeyFingerprint: FleetSha256Schema,
  generation: FleetPositiveIntegerSchema,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
  revocationRevision: FleetNonNegativeIntegerSchema,
  revokedAt: Schema.NullOr(SpaceTimestampSchema),
  certifyingKeyId: FleetNonEmptyStringSchema,
  certifierSignature: GatewayRegistryDetachedSignatureSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .check(
    Schema.makeFilter((identity) => {
      if (identity.expiresAt <= identity.issuedAt) {
        return "A certified computer-author identity must expire after issuance."
      }
      if (
        identity.signingKey.epoch !== identity.generation ||
        identity.signingKey.validFrom !== identity.issuedAt ||
        identity.signingKey.validUntil !== identity.expiresAt
      ) {
        return "A certified computer-author identity must bind the exact key generation and validity interval."
      }
      if (
        (identity.signingKey.status === "active") !==
        (identity.revokedAt === null)
      ) {
        return "Only an active certified computer-author identity may omit its revocation timestamp."
      }
      return identity.certifierSignature.keyId !== identity.certifyingKeyId ||
        identity.certifierSignature.signedPayloadSha256 !==
          identity.author.certificateDigest
        ? "A certified computer-author identity must bind its certifier's signature to the exact certificate digest."
        : undefined
    }),
  )
export type FleetCertifiedComputerAuthorIdentity = Schema.Schema.Type<
  typeof FleetCertifiedComputerAuthorIdentitySchema
>
export type FleetCertifiedComputerAuthorCertificateDeclaration = Omit<
  FleetCertifiedComputerAuthorIdentity,
  "author" | "certifierSignature"
> & {
  readonly author: Omit<
    FleetCertifiedComputerAuthorIdentity["author"],
    "certificateDigest"
  >
}

const FleetContextComputerAuthorTransitionFields = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
  ),
  context: ContextIdentityRefSchema,
  computer: ComputerIdentityRefSchema,
  prior: FleetCertifiedComputerAuthorIdentitySchema,
  next: Schema.NullOr(FleetCertifiedComputerAuthorIdentitySchema),
  kind: Schema.Literals(["rotate", "supersede", "revoke"]),
  effectiveAt: SpaceTimestampSchema,
  lawFrontierDigest: FleetSha256Schema,
  certifyingKeyId: FleetNonEmptyStringSchema,
  transitionDigest: FleetSha256Schema,
  certifierSignature: GatewayRegistryDetachedSignatureSchema,
})
const {
  schemaVersion: _contextTransitionVersion,
  context: _contextTransitionOwner,
  ...FleetComputerAuthorTransitionFields
} = FleetContextComputerAuthorTransitionFields.fields
const FleetCollectiveComputerAuthorTransitionFields = Schema.Struct({
  ...FleetComputerAuthorTransitionFields,
  schemaVersion: Schema.Literal(
    FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
  ),
  owner: CollectiveContextRefSchema,
})
export const FleetCertifiedComputerAuthorTransitionSchema = Schema.Union([
  FleetContextComputerAuthorTransitionFields,
  FleetCollectiveComputerAuthorTransitionFields,
])
  .annotate(SIGNED_CONTRACT_BODY)
  .check(
    Schema.makeFilter((transition) => {
      const prior = transition.prior
      const next = transition.next
      if (
        prior.author.computer.computerId !== transition.computer.computerId ||
        (next !== null &&
          next.author.computer.computerId !== transition.computer.computerId)
      ) {
        return "A certified computer-author transition must bind one exact computer."
      }
      if (
        transition.certifyingKeyId === prior.signingKey.keyId ||
        (next !== null && transition.certifyingKeyId === next.signingKey.keyId)
      ) {
        return "A computer-author key cannot authorize its own transition."
      }
      if (
        transition.certifierSignature.keyId !== transition.certifyingKeyId ||
        transition.certifierSignature.signedPayloadSha256 !==
          transition.transitionDigest
      ) {
        return "A certified computer-author transition must bind its certifier's exact signature and digest."
      }
      if (
        transition.effectiveAt < prior.issuedAt ||
        (transition.kind !== "supersede" &&
          transition.effectiveAt > prior.expiresAt)
      ) {
        return "A certified computer-author transition must take effect at or after prior issuance; rotation and revocation require the prior certificate interval."
      }
      if (transition.kind === "revoke") {
        return next === null
          ? undefined
          : "A certified computer-author revocation cannot name a next certificate."
      }
      if (next === null) {
        return "A certified computer-author rotation or supersession requires a next certificate."
      }
      if (
        next.generation !== prior.generation + 1 ||
        next.signingKey.epoch !== next.generation
      ) {
        return "A certified computer-author transition must advance exactly one generation."
      }
      if (
        canonicalJson(next.author.owner) !==
          canonicalJson(prior.author.owner) ||
        next.author.principalId !== prior.author.principalId
      ) {
        return "A certified computer-author transition cannot substitute its owner or principal."
      }
      const recertifiedByAnotherKey =
        transition.kind === "supersede" &&
        next.certifyingKeyId !== prior.certifyingKeyId
      if (
        next.author.certificateRef === prior.author.certificateRef ||
        next.author.certificateDigest === prior.author.certificateDigest ||
        next.signingKey.keyId === prior.signingKey.keyId ||
        (!recertifiedByAnotherKey &&
          (next.signingKey.publicKeyMultibase ===
            prior.signingKey.publicKeyMultibase ||
            next.signingKeyFingerprint === prior.signingKeyFingerprint))
      ) {
        return "A certified computer-author transition requires one distinct next certificate and key."
      }
      return next.issuedAt === transition.effectiveAt
        ? undefined
        : "A certified computer-author transition must issue its next certificate at the effective time."
    }),
  )
export type FleetCertifiedComputerAuthorTransition = Schema.Schema.Type<
  typeof FleetCertifiedComputerAuthorTransitionSchema
>
type TransitionDeclaration<A> = A extends unknown
  ? Omit<A, "certifierSignature" | "transitionDigest">
  : never
export type FleetCertifiedComputerAuthorTransitionDeclaration =
  TransitionDeclaration<FleetCertifiedComputerAuthorTransition>
export function fleetCertifiedComputerAuthorTransitionOwner(
  transition:
    | FleetCertifiedComputerAuthorTransition
    | FleetCertifiedComputerAuthorTransitionDeclaration,
): FleetOwnerRef {
  return "owner" in transition ? transition.owner : transition.context
}

export const FleetRevocationSubjectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("computer"),
    computerId: FleetNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    spaceId: FleetNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("device"),
    appId: FleetNonEmptyStringSchema,
    deviceId: FleetNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("grant"),
    grantId: FleetNonEmptyStringSchema,
  }),
])
export type FleetRevocationSubject = Schema.Schema.Type<
  typeof FleetRevocationSubjectSchema
>

export function fleetRevocationSubjectKey(
  subject: FleetRevocationSubject,
): string {
  switch (subject.kind) {
    case "computer":
      return `computer:${subject.computerId}`
    case "space":
      return `space:${subject.spaceId}`
    case "device":
      return `device:${subject.appId}:${subject.deviceId}`
    case "grant":
      return `grant:${subject.grantId}`
  }
  return subject
}

export const FleetRevocationRecordSchema = Schema.Struct({
  subject: FleetRevocationSubjectSchema,
  revision: FleetPositiveIntegerSchema,
  sourceGeneration: FleetNonNegativeIntegerSchema,
  revokedAt: SpaceTimestampSchema,
})
export type FleetRevocationRecord = Schema.Schema.Type<
  typeof FleetRevocationRecordSchema
>

export function findFleetAuthorityRevocation(input: {
  readonly records: ReadonlyArray<FleetRevocationRecord>
  readonly computerId: string
  readonly targetSpaceId: string | null
  readonly appId: string
  readonly deviceId: string
  readonly grantId: string
  readonly grantGeneration: number
}): FleetRevocationRecord | null {
  return (
    input.records.find(({ subject, sourceGeneration }) => {
      switch (subject.kind) {
        case "computer":
          return subject.computerId === input.computerId
        case "space":
          return (
            input.targetSpaceId !== null &&
            subject.spaceId === input.targetSpaceId
          )
        case "device":
          return (
            subject.appId === input.appId &&
            subject.deviceId === input.deviceId &&
            sourceGeneration >= input.grantGeneration
          )
        case "grant":
          return (
            subject.grantId === input.grantId &&
            sourceGeneration >= input.grantGeneration
          )
      }
      return false
    }) ?? null
  )
}

function orderedUniqueStrings(values: ReadonlyArray<string>) {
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

const FleetRevocationsSchema = Schema.Array(FleetRevocationRecordSchema).check(
  Schema.isMaxLength(FLEET_ROSTER_MAXIMUM_REVOCATIONS),
  Schema.makeFilter((records) => {
    const keys = records.map(({ subject }) =>
      fleetRevocationSubjectKey(subject),
    )
    return new Set(keys).size === keys.length && orderedUniqueStrings(keys)
      ? undefined
      : "Fleet revocations must be unique and in canonical subject order."
  }),
)

const FleetSpacesSchema = Schema.Array(TargetShareSpaceRefSchema).check(
  Schema.isMaxLength(FLEET_ROSTER_MAXIMUM_SPACES),
  Schema.makeFilter((spaces) => {
    const ids = spaces.map(({ spaceId }) => spaceId)
    return new Set(ids).size === ids.length && orderedUniqueStrings(ids)
      ? undefined
      : "Fleet Spaces must be unique and in canonical Space-id order."
  }),
)

function isLocalDevelopmentHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, "")
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local")
  ) {
    return true
  }
  const octets = host.split(".").map(Number)
  if (
    octets.length === 4 &&
    octets.every(
      (octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255,
    )
  ) {
    return (
      octets[0] === 10 ||
      (octets[0] === 172 &&
        octets[1] !== undefined &&
        octets[1] >= 16 &&
        octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168) ||
      (octets[0] === 169 && octets[1] === 254)
    )
  }
  if (host.includes(":") && /^[0-9a-f:]+$/u.test(host)) {
    const first = Number.parseInt(host.split(":")[0] ?? "", 16)
    return (
      !Number.isNaN(first) &&
      ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80)
    )
  }
  return false
}

function normalizedOriginIssue(input: {
  readonly origin: string
  readonly security: "https" | "local_development_http"
}): string | undefined {
  try {
    const url = new URL(input.origin)
    if (
      url.username !== "" ||
      url.password !== "" ||
      url.search !== "" ||
      url.hash !== "" ||
      (url.pathname !== "" && url.pathname !== "/") ||
      url.origin !== input.origin
    ) {
      return "Fleet computer origins must already be normalized origins without identity, path, query, or fragment state."
    }
    if (input.security === "https") {
      return url.protocol === "https:"
        ? undefined
        : "Production fleet computer origins require HTTPS."
    }
    return url.protocol === "http:" && isLocalDevelopmentHostname(url.hostname)
      ? undefined
      : "Cleartext fleet origins are restricted to the explicit local-development exception."
  } catch {
    return "Fleet computer origin is not a valid URL."
  }
}

export const FleetComputerOriginSchema = Schema.Struct({
  security: Schema.Literals(["https", "local_development_http"]),
  origin: FleetNonEmptyStringSchema,
}).check(Schema.makeFilter(normalizedOriginIssue))
export type FleetComputerOrigin = Schema.Schema.Type<
  typeof FleetComputerOriginSchema
>

const CanonicalComputerCapabilitiesSchema = Schema.Array(
  ComputerCapabilitySchema,
).check(
  Schema.makeFilter((capabilities) => {
    if (new Set(capabilities).size !== capabilities.length) {
      return "Fleet computer capabilities must be unique."
    }
    return orderedUniqueStrings(capabilities)
      ? undefined
      : "Fleet computer capabilities must use canonical lexical order."
  }),
)

export const FleetComputerDescriptorSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_COMPUTER_DESCRIPTOR_SCHEMA_VERSION),
  computer: ComputerIdentityRefSchema,
  displayName: FleetDisplayNameSchema,
  platform: ComputerPlatformSchema,
  capabilities: CanonicalComputerCapabilitiesSchema,
  gatewayOrigin: FleetComputerOriginSchema,
  pointerGeneration: FleetPositiveIntegerSchema,
  locationGeneration: FleetPositiveIntegerSchema,
  membershipFactId: FleetSha256Schema,
  membershipFactDigest: FleetSha256Schema,
  factAuthorEligible: Schema.Boolean,
}).check(
  Schema.makeFilter((descriptor) =>
    descriptor.capabilities.includes("gateway")
      ? undefined
      : "Every fleet roster member must retain the existing gateway capability.",
  ),
)
export type FleetComputerDescriptor = Schema.Schema.Type<
  typeof FleetComputerDescriptorSchema
>

const FleetRosterComputersSchema = Schema.Array(
  FleetComputerDescriptorSchema,
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(FLEET_ROSTER_MAXIMUM_COMPUTERS),
  Schema.makeFilter((computers) => {
    const computerIds = computers.map(({ computer }) => computer.computerId)
    const origins = computers.map(({ gatewayOrigin }) => gatewayOrigin.origin)
    if (new Set(computerIds).size !== computers.length) {
      return "A fleet roster may name each computer only once."
    }
    if (new Set(origins).size !== computers.length) {
      return "A fleet roster may name each canonical origin only once."
    }
    return orderedUniqueStrings(computerIds)
      ? undefined
      : "Fleet roster computers must use canonical computer-id order."
  }),
)

export const FleetRosterPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_ROSTER_PAYLOAD_SCHEMA_VERSION),
  context: ContextIdentitySchema,
  revision: FleetPositiveIntegerSchema,
  revocationRevision: FleetNonNegativeIntegerSchema,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
  computers: FleetRosterComputersSchema,
  spaces: FleetSpacesSchema,
  revocations: FleetRevocationsSchema,
  membershipFrontier: FleetFactFrontierSchema,
}).check(
  Schema.makeFilter((payload) => {
    const contextIdentityId = payload.context.contextIdentityId
    if (payload.expiresAt <= payload.issuedAt) {
      return "Fleet roster expiry must follow issuance."
    }
    if (
      Date.parse(payload.expiresAt) - Date.parse(payload.issuedAt) >
      FLEET_ROSTER_MAXIMUM_LIFETIME_MS
    ) {
      return "Fleet roster lifetime exceeds the fixed fifteen-minute bound."
    }
    if (payload.revocationRevision > payload.revision) {
      return "Fleet roster revocation revision cannot exceed its roster revision."
    }
    if (
      payload.revocations.some(
        (record) => record.revision > payload.revocationRevision,
      )
    ) {
      return "Fleet revocation records cannot exceed the signed revocation revision."
    }
    if (
      payload.membershipFrontier.scope.kind !== "context" ||
      payload.membershipFrontier.scope.context.contextIdentityId !==
        contextIdentityId
    ) {
      return "Fleet roster membership frontier must name the exact roster Context."
    }
    if (
      !payload.computers.some(
        ({ computer }) =>
          computer.computerId ===
          payload.membershipFrontier.sourceComputer.computerId,
      )
    ) {
      return "Fleet roster membership frontier source must be an exact roster member."
    }
    if (
      !payload.computers.some(({ factAuthorEligible }) => factAuthorEligible)
    ) {
      return "Fleet roster must retain at least one eligible Context fact author."
    }
    return undefined
  }),
)
export type FleetRosterPayload = Schema.Schema.Type<
  typeof FleetRosterPayloadSchema
>

export const SignedFleetRosterSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SIGNED_FLEET_ROSTER_SCHEMA_VERSION),
  payload: FleetRosterPayloadSchema,
  payloadDigest: FleetSha256Schema,
  signature: GatewayRegistryDetachedSignatureSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .check(
    Schema.makeFilter((roster) =>
      roster.signature.signedPayloadSha256 === roster.payloadDigest
        ? undefined
        : "Fleet roster signature digest must equal the exact payload digest.",
    ),
  )
export type SignedFleetRoster = Schema.Schema.Type<
  typeof SignedFleetRosterSchema
>

export const FleetRosterAcceptanceStateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_ROSTER_ACCEPTANCE_STATE_SCHEMA_VERSION),
  context: ContextIdentityRefSchema,
  rosterRevision: FleetPositiveIntegerSchema,
  payloadDigest: FleetSha256Schema,
  revocationRevision: FleetNonNegativeIntegerSchema,
  revocationDigest: FleetSha256Schema,
  membershipFrontierId: FleetSha256Schema,
  membershipAdmittedSetDigest: FleetSha256Schema,
})
export type FleetRosterAcceptanceState = Schema.Schema.Type<
  typeof FleetRosterAcceptanceStateSchema
>

export const FleetRosterVerificationErrorCodeSchema = Schema.Literals([
  "schema_invalid",
  "schema_version_unsupported",
  "wrong_context",
  "members_invalid",
  "signer_mismatch",
  "digest_mismatch",
  "signature_invalid",
  "not_yet_valid",
  "expired",
  "revision_downgrade",
  "revision_conflict",
  "revocation_revision_downgrade",
  "revocation_state_conflict",
])
export type FleetRosterVerificationErrorCode = Schema.Schema.Type<
  typeof FleetRosterVerificationErrorCodeSchema
>

export const FleetRosterVerificationErrorSchema = Schema.Struct({
  code: FleetRosterVerificationErrorCodeSchema,
  retryable: Schema.Boolean,
  expectedContext: ContextIdentityRefSchema,
  observedContext: Schema.optional(ContextIdentityRefSchema),
  acceptedRevision: Schema.optional(FleetPositiveIntegerSchema),
  observedRevision: Schema.optional(FleetPositiveIntegerSchema),
})
export type FleetRosterVerificationError = Schema.Schema.Type<
  typeof FleetRosterVerificationErrorSchema
>

export const FleetRosterVerificationResultSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(
      FLEET_ROSTER_VERIFICATION_RESULT_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("accepted_newer"),
    roster: SignedFleetRosterSchema,
    nextState: FleetRosterAcceptanceStateSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(
      FLEET_ROSTER_VERIFICATION_RESULT_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("idempotent"),
    roster: SignedFleetRosterSchema,
    nextState: FleetRosterAcceptanceStateSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(
      FLEET_ROSTER_VERIFICATION_RESULT_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("refused"),
    error: FleetRosterVerificationErrorSchema,
  }),
])
export type FleetRosterVerificationResult = Schema.Schema.Type<
  typeof FleetRosterVerificationResultSchema
>

export type FleetRosterCryptoRuntime = FleetEd25519VerifierRuntime

const canonicalJson = sharedCanonicalJson

function canonicalBytes(value: GatewayUnknownValue): Uint8Array {
  return new TextEncoder().encode(canonicalJson(value))
}

export function fleetCertifiedComputerAuthorCertificateDocument(
  declaration: FleetCertifiedComputerAuthorCertificateDeclaration,
) {
  return {
    domain: FLEET_CERTIFIED_COMPUTER_AUTHOR_CERTIFICATE_SIGNATURE_DOMAIN,
    identity: declaration,
  } as const
}

export function fleetCertifiedComputerAuthorCertificateSigningBytes(
  declaration: FleetCertifiedComputerAuthorCertificateDeclaration,
): Uint8Array {
  return canonicalBytes(
    fleetCertifiedComputerAuthorCertificateDocument(declaration),
  )
}

export function fleetCertifiedComputerAuthorSigningKeyFingerprint(
  publicKeyMultibase: string,
) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      crypto.sha256(new TextEncoder().encode(publicKeyMultibase)),
    ),
  )
}

export function fleetCertifiedComputerAuthorCertificateDigest(
  declaration: FleetCertifiedComputerAuthorCertificateDeclaration,
) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      crypto.sha256(
        fleetCertifiedComputerAuthorCertificateSigningBytes(declaration),
      ),
    ),
  )
}

function certifiedComputerAuthorCertificateDeclaration(
  identity: FleetCertifiedComputerAuthorIdentity,
): FleetCertifiedComputerAuthorCertificateDeclaration {
  const {
    certifierSignature: _certifierSignature,
    author,
    ...declaration
  } = identity
  const { certificateDigest: _certificateDigest, ...declaredAuthor } = author
  return {
    ...declaration,
    author: declaredAuthor,
  }
}

export function verifyFleetCertifiedComputerAuthorCertificate(input: {
  readonly identity: GatewayUnknownValue
  readonly certifyingKey: ContextPublicKey
}) {
  return Effect.gen(function* () {
    const decodedIdentity = yield* decodeFleetCertifiedComputerAuthorIdentity(
      input.identity,
    ).pipe(Effect.result)
    const decodedKey = yield* Schema.decodeUnknownEffect(
      ContextPublicKeySchema,
    )(input.certifyingKey, { onExcessProperty: "error" }).pipe(Effect.result)
    if (Result.isFailure(decodedIdentity) || Result.isFailure(decodedKey))
      return false
    const identity = decodedIdentity.success
    const certifyingKey = decodedKey.success
    const { certifierSignature } = identity
    if (
      identity.certifyingKeyId !== certifyingKey.keyId ||
      certifierSignature.keyId !== certifyingKey.keyId
    ) {
      return false
    }

    const declaration = certifiedComputerAuthorCertificateDeclaration(identity)
    const signingBytes =
      fleetCertifiedComputerAuthorCertificateSigningBytes(declaration)
    const certificateDigest =
      yield* fleetCertifiedComputerAuthorCertificateDigest(declaration)
    const signingKeyFingerprint =
      yield* fleetCertifiedComputerAuthorSigningKeyFingerprint(
        identity.signingKey.publicKeyMultibase,
      )
    const crypto = yield* FleetEd25519Verifier
    const signatureVerified = yield* crypto.verifyEd25519({
      payload: signingBytes,
      publicKeyMultibase: certifyingKey.publicKeyMultibase,
      signature: certifierSignature.signatureMultibase,
    })
    return (
      identity.signingKeyFingerprint === signingKeyFingerprint &&
      certificateDigest === identity.author.certificateDigest &&
      certificateDigest === certifierSignature.signedPayloadSha256 &&
      signatureVerified
    )
  })
}

export function fleetCertifiedComputerAuthorTransitionDocument(
  declaration: FleetCertifiedComputerAuthorTransitionDeclaration,
) {
  return {
    domain:
      declaration.schemaVersion ===
      FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION
        ? "outer.fleet-collective-computer-author-transition.signature.v1"
        : FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SIGNATURE_DOMAIN,
    transition: declaration,
  } as const
}

export function fleetCertifiedComputerAuthorTransitionSigningBytes(
  declaration: FleetCertifiedComputerAuthorTransitionDeclaration,
): Uint8Array {
  return canonicalBytes(
    fleetCertifiedComputerAuthorTransitionDocument(declaration),
  )
}

export function fleetCertifiedComputerAuthorTransitionDigest(
  declaration: FleetCertifiedComputerAuthorTransitionDeclaration,
) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      crypto.sha256(
        fleetCertifiedComputerAuthorTransitionSigningBytes(declaration),
      ),
    ),
  )
}

function certifiedComputerAuthorTransitionDeclaration(
  transition: FleetCertifiedComputerAuthorTransition,
): FleetCertifiedComputerAuthorTransitionDeclaration {
  const {
    certifierSignature: _certifierSignature,
    transitionDigest: _transitionDigest,
    ...declaration
  } = transition
  return declaration
}

export function verifyFleetCertifiedComputerAuthorTransition(input: {
  readonly transition: GatewayUnknownValue
  readonly expectedContext: FleetOwnerRef
  readonly certifyingKey: ContextPublicKey
}) {
  return Effect.gen(function* () {
    const decodedTransition =
      yield* decodeFleetCertifiedComputerAuthorTransition(
        input.transition,
      ).pipe(Effect.result)
    const decodedContext = yield* Schema.decodeUnknownEffect(
      FleetOwnerRefSchema,
    )(input.expectedContext, { onExcessProperty: "error" }).pipe(Effect.result)
    const decodedKey = yield* Schema.decodeUnknownEffect(
      ContextPublicKeySchema,
    )(input.certifyingKey, { onExcessProperty: "error" }).pipe(Effect.result)
    if (
      Result.isFailure(decodedTransition) ||
      Result.isFailure(decodedContext) ||
      Result.isFailure(decodedKey)
    ) {
      return false
    }
    const transition = decodedTransition.success
    const expectedContext = decodedContext.success
    const certifyingKey = decodedKey.success
    const { certifierSignature } = transition
    const computerSigningKeys = [
      transition.prior.signingKey,
      ...(transition.next === null ? [] : [transition.next.signingKey]),
    ]
    if (
      fleetOwnerRefId(
        fleetCertifiedComputerAuthorTransitionOwner(transition),
      ) !== fleetOwnerRefId(expectedContext) ||
      transition.certifyingKeyId !== certifyingKey.keyId ||
      certifierSignature.keyId !== certifyingKey.keyId ||
      computerSigningKeys.some(
        (key) =>
          key.keyId === certifyingKey.keyId ||
          key.publicKeyMultibase === certifyingKey.publicKeyMultibase,
      )
    ) {
      return false
    }

    const declaration = certifiedComputerAuthorTransitionDeclaration(transition)
    const transitionDigest =
      yield* fleetCertifiedComputerAuthorTransitionDigest(declaration)
    const crypto = yield* FleetEd25519Verifier
    const signatureVerified = yield* crypto.verifyEd25519({
      payload: fleetCertifiedComputerAuthorTransitionSigningBytes(declaration),
      publicKeyMultibase: certifyingKey.publicKeyMultibase,
      signature: certifierSignature.signatureMultibase,
    })
    return (
      transitionDigest === transition.transitionDigest &&
      transitionDigest === certifierSignature.signedPayloadSha256 &&
      signatureVerified
    )
  })
}

export function fleetRosterSigningDocument(payload: FleetRosterPayload) {
  return {
    domain: FLEET_ROSTER_SIGNATURE_DOMAIN,
    payload,
  } as const
}

export function fleetRosterSigningBytes(
  payload: FleetRosterPayload,
): Uint8Array {
  return canonicalBytes(fleetRosterSigningDocument(payload))
}

export function fleetRosterPayloadDigest(payload: FleetRosterPayload) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) => crypto.sha256(fleetRosterSigningBytes(payload))),
  )
}

export function fleetRosterRevocationDigest(
  revocations: ReadonlyArray<FleetRevocationRecord>,
) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) => crypto.sha256(canonicalBytes(revocations))),
  )
}

function refused(input: {
  readonly code: FleetRosterVerificationErrorCode
  readonly expectedContext: Schema.Schema.Type<typeof ContextIdentityRefSchema>
  readonly observedContext?: Schema.Schema.Type<typeof ContextIdentityRefSchema>
  readonly currentState?: FleetRosterAcceptanceState | null
  readonly observedRevision?: number
  readonly retryable?: boolean
}) {
  const baseError = {
    code: input.code,
    retryable: input.retryable ?? false,
    expectedContext: input.expectedContext,
  }
  const contextError =
    input.observedContext === undefined
      ? baseError
      : { ...baseError, observedContext: input.observedContext }
  const acceptedError =
    input.currentState === undefined || input.currentState === null
      ? contextError
      : {
          ...contextError,
          acceptedRevision: input.currentState.rosterRevision,
        }
  const error =
    input.observedRevision === undefined
      ? acceptedError
      : { ...acceptedError, observedRevision: input.observedRevision }
  return Effect.succeed({
    schemaVersion: FLEET_ROSTER_VERIFICATION_RESULT_SCHEMA_VERSION,
    kind: "refused",
    error: error satisfies FleetRosterVerificationError,
  } satisfies FleetRosterVerificationResult)
}

export function verifySignedFleetRoster(input: {
  readonly roster: GatewayUnknownValue
  readonly expectedContext: Schema.Schema.Type<typeof ContextIdentityRefSchema>
  readonly currentState?: FleetRosterAcceptanceState | null
  readonly now: string
}) {
  return Effect.gen(function* () {
    const decodedRoster = yield* decodeSignedFleetRoster(input.roster).pipe(
      Effect.result,
    )
    if (Result.isFailure(decodedRoster)) {
      return yield* refused({
        code:
          decodedRoster.failure instanceof OuterSchemaVersionError
            ? "schema_version_unsupported"
            : "schema_invalid",
        expectedContext: input.expectedContext,
      })
    }
    const roster = decodedRoster.success
    const observedContext = {
      kind: "context_identity" as const,
      contextIdentityId: roster.payload.context.contextIdentityId,
    }
    const common = {
      expectedContext: input.expectedContext,
      observedContext,
      currentState: input.currentState,
      observedRevision: roster.payload.revision,
    }
    if (
      observedContext.contextIdentityId !==
      input.expectedContext.contextIdentityId
    ) {
      return yield* refused({ code: "wrong_context", ...common })
    }
    const members = yield* contextMemberView(roster.payload.context).pipe(
      Effect.option,
    )
    if (members._tag === "None") {
      return yield* refused({ code: "members_invalid", ...common })
    }
    const expectedDigest = yield* fleetRosterPayloadDigest(roster.payload)
    if (
      roster.payloadDigest !== expectedDigest ||
      roster.signature.signedPayloadSha256 !== expectedDigest
    ) {
      return yield* refused({ code: "digest_mismatch", ...common })
    }
    const signer = contextMemberAt(
      members.value,
      roster.signature.keyId,
      roster.payload.issuedAt,
    )
    if (
      signer === undefined ||
      signer.member.kind !== "computer" ||
      !roster.payload.computers.some(
        ({ computer }) =>
          signer.member.kind === "computer" &&
          computer.computerId === signer.member.computerId,
      )
    ) {
      return yield* refused({ code: "signer_mismatch", ...common })
    }
    const crypto = yield* FleetEd25519Verifier
    if (
      !(yield* crypto.verifyEd25519({
        payload: fleetRosterSigningBytes(roster.payload),
        publicKeyMultibase: signer.key.publicKeyMultibase,
        signature: roster.signature.signatureMultibase,
      }))
    ) {
      return yield* refused({ code: "signature_invalid", ...common })
    }
    const nowMs = Date.parse(input.now)
    const issuedAtMs = Date.parse(roster.payload.issuedAt)
    const expiresAtMs = Date.parse(roster.payload.expiresAt)
    if (
      !Number.isFinite(nowMs) ||
      !Number.isFinite(issuedAtMs) ||
      !Number.isFinite(expiresAtMs)
    ) {
      return yield* refused({ code: "schema_invalid", ...common })
    }
    if (issuedAtMs > nowMs + FLEET_ROSTER_CLOCK_SKEW_MS) {
      return yield* refused({
        code: "not_yet_valid",
        retryable: true,
        ...common,
      })
    }
    if (expiresAtMs <= nowMs - FLEET_ROSTER_CLOCK_SKEW_MS) {
      return yield* refused({ code: "expired", retryable: true, ...common })
    }
    const current = input.currentState ?? null
    const revocationDigest = yield* fleetRosterRevocationDigest(
      roster.payload.revocations,
    )
    const sameRevisionLater =
      current !== null &&
      roster.payload.revision === current.rosterRevision &&
      roster.payloadDigest > current.payloadDigest
    if (current !== null) {
      if (
        current.context.contextIdentityId !== observedContext.contextIdentityId
      ) {
        return yield* refused({ code: "wrong_context", ...common })
      }
      if (roster.payload.revision < current.rosterRevision) {
        return yield* refused({ code: "revision_downgrade", ...common })
      }
      if (
        roster.payload.revision === current.rosterRevision &&
        roster.payloadDigest !== current.payloadDigest &&
        !sameRevisionLater
      ) {
        return yield* refused({ code: "revision_conflict", ...common })
      }
      if (roster.payload.revocationRevision < current.revocationRevision) {
        return yield* refused({
          code: "revocation_revision_downgrade",
          ...common,
        })
      }
      if (
        roster.payload.revocationRevision === current.revocationRevision &&
        revocationDigest !== current.revocationDigest &&
        !sameRevisionLater
      ) {
        return yield* refused({
          code: "revocation_state_conflict",
          ...common,
        })
      }
    }
    const nextState: FleetRosterAcceptanceState = {
      schemaVersion: FLEET_ROSTER_ACCEPTANCE_STATE_SCHEMA_VERSION,
      context: observedContext,
      rosterRevision: roster.payload.revision,
      payloadDigest: roster.payloadDigest,
      revocationRevision: roster.payload.revocationRevision,
      revocationDigest,
      membershipFrontierId: roster.payload.membershipFrontier.frontierId,
      membershipAdmittedSetDigest:
        roster.payload.membershipFrontier.admittedSetDigest,
    }
    return {
      schemaVersion: FLEET_ROSTER_VERIFICATION_RESULT_SCHEMA_VERSION,
      kind:
        current !== null &&
        roster.payload.revision === current.rosterRevision &&
        !sameRevisionLater
          ? "idempotent"
          : "accepted_newer",
      roster,
      nextState,
    } satisfies FleetRosterVerificationResult
  })
}

export const decodeFleetComputerDescriptor =
  decodeUnknownEffectWithVersionGuard({
    schema: FleetComputerDescriptorSchema,
    schemaName: "FleetComputerDescriptor",
    supportedVersion: FLEET_COMPUTER_DESCRIPTOR_SCHEMA_VERSION,
  })
export const decodeFleetCertifiedComputerAuthorIdentity =
  decodeUnknownEffectWithVersionGuard({
    schema: FleetCertifiedComputerAuthorIdentitySchema,
    schemaName: "FleetCertifiedComputerAuthorIdentity",
    supportedVersion: FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  })
const decodeContextComputerAuthorTransition =
  decodeUnknownEffectWithVersionGuard({
    schema: FleetCertifiedComputerAuthorTransitionSchema,
    schemaName: "FleetCertifiedComputerAuthorTransition",
    supportedVersion: FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
  })
export const decodeFleetCertifiedComputerAuthorTransition = (
  value: GatewayUnknownValue,
) =>
  typeof value === "object" &&
  value !== null &&
  "schemaVersion" in value &&
  value.schemaVersion ===
    FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION
    ? Schema.decodeUnknownEffect(FleetCertifiedComputerAuthorTransitionSchema)(
        value,
        { onExcessProperty: "error" },
      )
    : decodeContextComputerAuthorTransition(value)

export const decodeFleetRosterPayload = decodeUnknownEffectWithVersionGuard({
  schema: FleetRosterPayloadSchema,
  schemaName: "FleetRosterPayload",
  supportedVersion: FLEET_ROSTER_PAYLOAD_SCHEMA_VERSION,
})
export const decodeSignedFleetRoster = decodeUnknownEffectWithVersionGuard({
  schema: SignedFleetRosterSchema,
  schemaName: "SignedFleetRoster",
  supportedVersion: SIGNED_FLEET_ROSTER_SCHEMA_VERSION,
})
export const decodeFleetRosterAcceptanceState =
  decodeUnknownEffectWithVersionGuard({
    schema: FleetRosterAcceptanceStateSchema,
    schemaName: "FleetRosterAcceptanceState",
    supportedVersion: FLEET_ROSTER_ACCEPTANCE_STATE_SCHEMA_VERSION,
  })
export const decodeFleetRosterVerificationResult =
  decodeUnknownEffectWithVersionGuard({
    schema: FleetRosterVerificationResultSchema,
    schemaName: "FleetRosterVerificationResult",
    supportedVersion: FLEET_ROSTER_VERIFICATION_RESULT_SCHEMA_VERSION,
  })

export const encodeFleetComputerDescriptor = Schema.encodeEffect(
  FleetComputerDescriptorSchema,
)
export const encodeFleetCertifiedComputerAuthorIdentity = Schema.encodeEffect(
  FleetCertifiedComputerAuthorIdentitySchema,
)
export const encodeFleetCertifiedComputerAuthorTransition = Schema.encodeEffect(
  FleetCertifiedComputerAuthorTransitionSchema,
)
export const encodeFleetRosterPayload = Schema.encodeEffect(
  FleetRosterPayloadSchema,
)
export const encodeSignedFleetRoster = Schema.encodeEffect(
  SignedFleetRosterSchema,
)
export const encodeFleetRosterAcceptanceState = Schema.encodeEffect(
  FleetRosterAcceptanceStateSchema,
)
export const encodeFleetRosterVerificationResult = Schema.encodeEffect(
  FleetRosterVerificationResultSchema,
)
