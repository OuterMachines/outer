import type { JournalContentObject } from "@outer/gate/contracts/journal"
import {
  FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
  FleetComputerAuthorLawBindingSchema,
  decodeFleetComputerAuthorLawBinding,
  type FleetComputerAuthorLawBinding,
} from "@outer/gate/contracts/fleet-computer-author-law-binding"

const UNKNOWN_FAMILIES_TOLD = new Set<string>()
const UNKNOWN_FAMILIES_TOLD_MOST = 256
export {
  FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
  decodeFleetComputerAuthorLawBinding,
  type FleetComputerAuthorLawBinding,
} from "@outer/gate/contracts/fleet-computer-author-law-binding"
import {
  type FleetOwnerRef,
  fleetOwnerRefId,
  fleetOwnerFactScope,
} from "@outer/gate/contracts/fleet-fact"
import {
  fleetCertifiedComputerAuthorTransitionOwner,
  FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-roster"
import {
  type ContextMemberView,
  type ContextPublicKey,
  FLEET_AUTHORITY_CLOCK_SKEW_MS,
} from "@outer/gate/contracts/context-identity"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  type FleetFactEnvelope,
  type FleetFactFrontier,
  type FleetFactRecordFamily,
  type FleetFactScope,
  FleetEd25519Verifier,
  canonicalFleetFactFrontierIdentityBytes,
  canonicalFleetFactPayloadJson,
  decodeFleetFactEnvelope,
  decodeFleetFactFrontier,
  verifyCanonicalFleetFactEnvelopeIntegrity,
} from "@outer/gate/contracts/fleet-fact"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import {
  FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
  FleetCertifiedComputerAuthorIdentitySchema,
  FleetCertifiedComputerAuthorTransitionSchema,
  type FleetCertifiedComputerAuthorIdentity,
  type FleetCertifiedComputerAuthorTransition,
  decodeFleetCertifiedComputerAuthorIdentity,
  decodeFleetCertifiedComputerAuthorTransition,
  fleetCertifiedComputerAuthorSigningKeyFingerprint,
  verifyFleetCertifiedComputerAuthorCertificate,
  verifyFleetCertifiedComputerAuthorTransition,
} from "@outer/gate/contracts/fleet-roster"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import type { ValidatedFleetEquivocation } from "#outer/fleet/fact-equivocation-evidence"

export type FleetQuarantinedObjectProjection = {
  readonly scope: FleetFactScope
  readonly recordFamily: FleetFactRecordFamily
  readonly recordRef: string
  readonly objectFacts: ReadonlyArray<FleetFactEnvelope>
  readonly evidence: ReadonlyArray<ValidatedFleetEquivocation>
}

type FleetFactAdmissionRegistryErrorCode =
  | "certificate_revoked"
  | "domain_refused"
  | "identity_divergence"
  | "invalid_encoding"
  | "signature_invalid"
  | "stale_or_foreign_frontier"
  | "unsupported_family_version"
  | "verification_unavailable"
  | "wrong_context"
  | "wrong_computer"
  | "wrong_certifier"

export class FleetFactAdmissionRegistryError extends Data.TaggedError(
  "FleetFactAdmissionRegistryError",
)<{
  readonly code: FleetFactAdmissionRegistryErrorCode
  readonly message: string
  readonly cause?: unknown
}> {}

export type FleetCitedFactRow = {
  readonly factId: string
  readonly envelopeJson: string
  readonly recordFamily: string
  readonly recordSchemaVersion: string
}

export type FleetCitedFacts = ReadonlyMap<string, FleetCitedFactRow | null>

export type FleetFactInterpretation = (input: {
  readonly envelope: FleetFactEnvelope
  readonly frontier: FleetFactFrontier
  readonly context: FleetOwnerRef
  readonly admittedAt: string
  readonly database: SqliteGatewayDatabaseService
  readonly localComputerId: string | null
  readonly cited: FleetCitedFacts | undefined
  readonly journalValue: JournalContentObject | undefined
}) => Effect.Effect<void, FleetFactAdmissionRegistryError>

export type CertifiedComputerAuthorAdmission = {
  readonly journalValue?: JournalContentObject
  readonly recordKind: "identity" | "transition" | "opaque"
  readonly envelope: FleetFactEnvelope
  readonly frontier: FleetFactFrontier
  readonly identity: FleetCertifiedComputerAuthorIdentity
  readonly transition: FleetCertifiedComputerAuthorTransition | null
  readonly context: FleetOwnerRef
  readonly computer: ComputerIdentityRef
  readonly lawFrontierDigest: string
  readonly admittedAt: string
  readonly interpret: FleetFactInterpretation | null
}

export type FleetFactHeldFamily = {
  readonly recordFamily: FleetFactRecordFamily
  readonly validate?: FleetFactFamilyContribution["validate"]
  readonly hold: FleetFactInterpretation
}

export type FleetFactFamilyContribution = {
  readonly recordFamily: FleetFactRecordFamily
  readonly recordSchemaVersion: string
  readonly payloadSchema: Schema.Top
  readonly interpret?: FleetFactInterpretation
  readonly validateQuarantineCoverage?: (
    input: FleetQuarantinedObjectProjection,
  ) => Effect.Effect<
    void,
    FleetFactAdmissionRegistryError,
    FleetEd25519Verifier
  >
  readonly validate: (input: {
    readonly journalValue?: JournalContentObject
    readonly envelope: FleetFactEnvelope
    readonly frontier: FleetFactFrontier
    readonly certifyingKey: ContextPublicKey
    readonly certifiedAuthor: FleetCertifiedComputerAuthorIdentity
    readonly expectedContext: FleetOwnerRef
    readonly admittedAt: string
    readonly ownerMembers: FleetFactOwnerMembers
  }) => Effect.Effect<
    void,
    FleetFactAdmissionRegistryError,
    FleetEd25519Verifier
  >
}

export type FleetFactOwnerMembers = Effect.Effect<ContextMemberView | undefined>

const noOwnerMembers: FleetFactOwnerMembers = Effect.succeed(undefined)

export const certifiedTrustRecordPayloads: ReadonlyArray<{
  readonly recordSchemaVersion: string
  readonly payloadSchema: Schema.Top
}> = [
  {
    recordSchemaVersion:
      FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
    payloadSchema: FleetCertifiedComputerAuthorIdentitySchema,
  },
  {
    recordSchemaVersion:
      FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
    payloadSchema: FleetCertifiedComputerAuthorTransitionSchema,
  },
  {
    recordSchemaVersion:
      FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
    payloadSchema: FleetCertifiedComputerAuthorTransitionSchema,
  },
  {
    recordSchemaVersion: FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
    payloadSchema: FleetComputerAuthorLawBindingSchema,
  },
]

const certifiedTrustRecordVersions: ReadonlySet<string> = new Set(
  certifiedTrustRecordPayloads.map((record) => record.recordSchemaVersion),
)

export function fleetTransitionReplacesPrior(
  transition: FleetCertifiedComputerAuthorTransition,
) {
  return (
    transition.kind === "supersede" &&
    transition.next !== null &&
    (transition.effectiveAt >= transition.prior.expiresAt ||
      transition.prior.certifyingKeyId !== transition.certifyingKeyId)
  )
}

export function isCertifiedTrustRecord(payload: {
  readonly recordFamily: string
  readonly recordSchemaVersion: string
}) {
  return (
    payload.recordFamily === "fleet_trust" &&
    certifiedTrustRecordVersions.has(payload.recordSchemaVersion)
  )
}

export type FleetFactAdmissionRequest = {
  readonly journalValue?: JournalContentObject
  readonly envelope: unknown
  readonly frontier: unknown
  readonly expectedContext: FleetOwnerRef
  readonly expectedComputer: ComputerIdentityRef
  readonly expectedScope?: FleetFactScope
  readonly certifyingKey: ContextPublicKey
  readonly certifiedAuthor?: FleetCertifiedComputerAuthorIdentity
  readonly certifiedAuthorRetiredAt: string | null
  readonly admittedAt: string
  readonly ownerMembers?: FleetFactOwnerMembers
}

export type FleetFactLocalAdmissionRequest = {
  readonly envelope: FleetFactEnvelope
  readonly frontier: FleetFactFrontier
  readonly expectedContext: FleetOwnerRef
  readonly expectedComputer: ComputerIdentityRef
  readonly expectedScope?: FleetFactScope
  readonly certifyingKey: ContextPublicKey
  readonly certifiedAuthor: FleetCertifiedComputerAuthorIdentity
  readonly certifiedAuthorRetiredAt: string | null
  readonly admittedAt: string
  readonly ownerMembers?: FleetFactOwnerMembers
}

export type FleetFactAdmissionRegistryApi = {
  readonly validateQuarantineCoverage: (
    input: FleetQuarantinedObjectProjection,
  ) => Effect.Effect<
    void,
    FleetFactAdmissionRegistryError,
    FleetEd25519Verifier
  >
  readonly supportsFamily: (input: {
    readonly recordFamily: FleetFactRecordFamily
    readonly recordSchemaVersion: string
  }) => Effect.Effect<boolean, FleetFactAdmissionRegistryError>
  readonly admit: (
    input: FleetFactAdmissionRequest,
  ) => Effect.Effect<
    CertifiedComputerAuthorAdmission,
    FleetFactAdmissionRegistryError,
    FleetEd25519Verifier
  >
  readonly admitLocal: (
    input: FleetFactLocalAdmissionRequest,
  ) => Effect.Effect<
    CertifiedComputerAuthorAdmission,
    FleetFactAdmissionRegistryError,
    FleetEd25519Verifier
  >
}

export class FleetFactAdmissionRegistry extends EffectContext.Service<
  FleetFactAdmissionRegistry,
  FleetFactAdmissionRegistryApi
>()("@outer/distro/FleetFactAdmissionRegistry") {}

function failure(
  code: FleetFactAdmissionRegistryErrorCode,
  message: string,
  cause?: unknown,
) {
  return new FleetFactAdmissionRegistryError({ code, message, cause })
}

function decodeInput<A, E>(
  name: string,
  decode: (value: GatewayUnknownValue) => Effect.Effect<A, E>,
  value: GatewayUnknownValue,
): Effect.Effect<A, FleetFactAdmissionRegistryError> {
  return decode(value).pipe(
    Effect.mapError((cause) =>
      failure(
        "invalid_encoding",
        `${name} is not an exact current contract.`,
        cause,
      ),
    ),
  )
}

function contextMatches(context: FleetOwnerRef, expected: FleetOwnerRef) {
  return fleetOwnerRefId(context) === fleetOwnerRefId(expected)
}

function scopeMatches(left: FleetFactScope, right: FleetFactScope) {
  return canonicalJson(left) === canonicalJson(right)
}

function validAt(key: ContextPublicKey, at: number) {
  const from = Date.parse(key.validFrom)
  const until = key.validUntil === null ? null : Date.parse(key.validUntil)
  return (
    key.status !== "compromised" &&
    Number.isFinite(from) &&
    at + FLEET_AUTHORITY_CLOCK_SKEW_MS >= from &&
    (until === null || (Number.isFinite(until) && at < until))
  )
}

function translateVerifierFailure<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.mapError((cause) =>
      failure(
        "verification_unavailable",
        "The fleet cryptographic verification provider is unavailable.",
        cause,
      ),
    ),
  )
}

function translateEncodingFailure<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.mapError((cause) =>
      failure(
        "invalid_encoding",
        "The canonical fleet fact value could not be encoded.",
        cause,
      ),
    ),
  )
}

const verifiedCertificates = new WeakMap<
  FleetCertifiedComputerAuthorIdentity,
  Set<string>
>()

function certificateVerified(
  identity: FleetCertifiedComputerAuthorIdentity,
  certifyingKey: ContextPublicKey,
) {
  const key = canonicalJson(certifyingKey)
  if (verifiedCertificates.get(identity)?.has(key) === true)
    return Effect.succeed(true)
  return verifyFleetCertifiedComputerAuthorCertificate({
    identity,
    certifyingKey,
  }).pipe(
    Effect.tap((verified) =>
      Effect.sync(() => {
        if (!verified) return
        const keys = verifiedCertificates.get(identity) ?? new Set<string>()
        keys.add(key)
        verifiedCertificates.set(identity, keys)
      }),
    ),
  )
}

function makeFleetFactAdmissionRegistry(
  contributions: ReadonlyArray<FleetFactFamilyContribution> = [],
  heldFamilies: ReadonlyArray<FleetFactHeldFamily> = [],
): FleetFactAdmissionRegistryApi {
  const heldByFamily = new Map(
    heldFamilies.map((held) => [held.recordFamily, held] as const),
  )
  const contributionByKey = new Map(
    contributions.map(
      (contribution) =>
        [
          `${contribution.recordFamily}:${contribution.recordSchemaVersion}`,
          contribution,
        ] as const,
    ),
  )
  const hasContributionCollision =
    contributionByKey.size !== contributions.length
  const admit: FleetFactAdmissionRegistryApi["admit"] = (request) =>
    Effect.gen(function* () {
      if (hasContributionCollision) {
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "Fleet fact family contributions must be unique by family and schema version.",
          ),
        )
      }
      const crypto = yield* FleetEd25519Verifier
      const envelope = yield* decodeInput(
        "Fleet fact envelope",
        decodeFleetFactEnvelope,
        request.envelope,
      )
      const frontier = yield* decodeInput(
        "Fleet fact frontier",
        decodeFleetFactFrontier,
        request.frontier,
      )
      const isCertifiedIdentity =
        envelope.payload.recordFamily === "fleet_trust" &&
        envelope.payload.recordSchemaVersion ===
          FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION
      const isCertifiedTransition =
        envelope.payload.recordFamily === "fleet_trust" &&
        (envelope.payload.recordSchemaVersion ===
          FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION ||
          envelope.payload.recordSchemaVersion ===
            FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION)
      const isCertifiedBinding =
        envelope.payload.recordFamily === "fleet_trust" &&
        envelope.payload.recordSchemaVersion ===
          FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION
      const isCertifiedRecord = isCertifiedTrustRecord(envelope.payload)
      const binding = isCertifiedBinding
        ? yield* decodeFleetComputerAuthorLawBinding(
            envelope.payload.payload.kind === "inline"
              ? envelope.payload.payload.value
              : null,
            { onExcessProperty: "error" },
          ).pipe(
            Effect.mapError((cause) =>
              failure(
                "invalid_encoding",
                "The computer-author law binding is not an exact current contract.",
                cause,
              ),
            ),
          )
        : null
      const contribution = contributionByKey.get(
        `${envelope.payload.recordFamily}:${envelope.payload.recordSchemaVersion}`,
      )
      const held =
        !isCertifiedRecord && contribution === undefined
          ? heldByFamily.get(envelope.payload.recordFamily)
          : undefined
      if (
        (!isCertifiedRecord && contribution === undefined && !held) ||
        (isCertifiedRecord && envelope.payload.payload.kind !== "inline")
      ) {
        return yield* Effect.fail(
          failure(
            "unsupported_family_version",
            "The fleet fact family and schema version have no exact admission contribution.",
          ),
        )
      }
      const transition = isCertifiedTransition
        ? yield* decodeFleetCertifiedComputerAuthorTransition(
            envelope.payload.payload.kind === "inline"
              ? envelope.payload.payload.value
              : null,
          ).pipe(
            Effect.mapError((cause) =>
              failure(
                "invalid_encoding",
                "Certified computer-author transition is not an exact current contract.",
                cause,
              ),
            ),
          )
        : null
      const identity =
        (transition !== null && fleetTransitionReplacesPrior(transition)
          ? transition.next
          : transition?.prior) ??
        (isCertifiedIdentity
          ? yield* decodeFleetCertifiedComputerAuthorIdentity(
              envelope.payload.payload.kind === "inline"
                ? envelope.payload.payload.value
                : null,
            ).pipe(
              Effect.mapError((cause) =>
                failure(
                  "invalid_encoding",
                  "Certified computer-author identity is not an exact current contract.",
                  cause,
                ),
              ),
            )
          : (binding?.identity ?? request.certifiedAuthor))
      if (identity === undefined) {
        return yield* Effect.fail(
          failure(
            "certificate_revoked",
            "A generic fleet fact requires the exact certified computer author used to verify its signature.",
          ),
        )
      }
      const expectedScope =
        request.expectedScope ?? fleetOwnerFactScope(request.expectedContext)
      if (
        !scopeMatches(envelope.payload.scope, expectedScope) ||
        !scopeMatches(frontier.scope, expectedScope) ||
        (transition !== null &&
          !contextMatches(
            fleetCertifiedComputerAuthorTransitionOwner(transition),
            request.expectedContext,
          ))
      ) {
        return yield* Effect.fail(
          failure(
            "wrong_context",
            "The fact, frontier, and requested Context must be identical.",
          ),
        )
      }
      if (
        canonicalJson(identity.author.owner) !==
          canonicalJson(request.expectedContext) ||
        identity.author.computer.computerId !==
          request.expectedComputer.computerId ||
        (transition !== null &&
          transition.computer.computerId !==
            request.expectedComputer.computerId) ||
        envelope.payload.author.computer.computerId !==
          request.expectedComputer.computerId
      ) {
        return yield* Effect.fail(
          failure(
            "wrong_computer",
            "The fact author, certified identity, and requested computer must be identical.",
          ),
        )
      }
      const lawFrontierDigest = frontier.lawFrontierDigest
      const frontierIdentity = yield* translateVerifierFailure(
        crypto.sha256(
          yield* translateEncodingFailure(
            canonicalFleetFactFrontierIdentityBytes(frontier),
          ),
        ),
      )
      const exactFrontierMember = frontier.streams.some(
        (stream) =>
          stream.streamId === envelope.payload.stream.streamId &&
          stream.contiguousSequence >= envelope.payload.stream.sequence &&
          stream.contiguousFact?.factId === envelope.factId &&
          stream.contiguousFact.payloadDigest === envelope.payloadDigest,
      )
      if (
        frontier.frontierId !== frontierIdentity ||
        (isCertifiedRecord && frontier.gaps.length > 0) ||
        envelope.payload.authorPolicy.lawFrontierDigest !== lawFrontierDigest ||
        envelope.payload.entitlement.lawFrontierDigest !== lawFrontierDigest ||
        (transition !== null &&
          transition.lawFrontierDigest !== lawFrontierDigest) ||
        !exactFrontierMember
      ) {
        return yield* Effect.fail(
          failure(
            "stale_or_foreign_frontier",
            "The certified author fact is not an exact gap-free member of the declared law frontier.",
          ),
        )
      }
      if (
        canonicalJson(envelope.payload.author) !==
          canonicalJson(identity.author) ||
        (isCertifiedRecord &&
          envelope.payload.recordRef !==
            (transition?.transitionDigest ?? identity.author.certificateRef)) ||
        envelope.signature.keyId !== identity.signingKey.keyId
      ) {
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "The fact envelope does not carry the exact certified author identity.",
          ),
        )
      }
      const identityBytes = isCertifiedRecord
        ? new TextEncoder().encode(
            canonicalJson(binding ?? transition ?? identity),
          )
        : null
      const canonicalPayloadJson = yield* translateEncodingFailure(
        canonicalFleetFactPayloadJson(envelope.payload),
      )
      const payloadBytes = new TextEncoder().encode(canonicalPayloadJson)
      const identityDigest =
        identityBytes === null
          ? null
          : yield* translateVerifierFailure(crypto.sha256(identityBytes))
      const payloadDigest = yield* translateVerifierFailure(
        crypto.sha256(payloadBytes),
      )
      const signingKeyFingerprint = yield* translateVerifierFailure(
        fleetCertifiedComputerAuthorSigningKeyFingerprint(
          identity.signingKey.publicKeyMultibase,
        ),
      )
      if (
        (identityBytes !== null &&
          (envelope.payload.payload.kind !== "inline" ||
            envelope.payload.payload.canonicalBytes !==
              identityBytes.byteLength ||
            envelope.payload.payload.contentDigest !== identityDigest)) ||
        envelope.payloadDigest !== payloadDigest ||
        identity.signingKeyFingerprint !== signingKeyFingerprint
      ) {
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "The certified author or fact content address differs from its canonical bytes.",
          ),
        )
      }
      const priorKey =
        transition === null ||
        transition.prior.certifyingKeyId === request.certifyingKey.keyId
          ? request.certifyingKey
          : undefined
      const at = Date.parse(request.admittedAt)
      if (
        !Number.isFinite(at) ||
        identity.revokedAt !== null ||
        identity.signingKey.status !== "active" ||
        at < Date.parse(identity.issuedAt) ||
        at >= Date.parse(identity.expiresAt)
      ) {
        return yield* Effect.fail(
          failure(
            "certificate_revoked",
            "The certified computer-author identity is revoked, expired, or not yet valid.",
          ),
        )
      }
      if (
        !isCertifiedRecord &&
        request.certifiedAuthorRetiredAt !== null &&
        at >= Date.parse(request.certifiedAuthorRetiredAt)
      ) {
        return yield* Effect.fail(
          failure(
            "certificate_revoked",
            "The fact names an author certificate that its fleet_trust history had already retired when the fact took its stream position.",
          ),
        )
      }
      if (
        identity.certifyingKeyId !== request.certifyingKey.keyId ||
        !validAt(request.certifyingKey, at)
      ) {
        return yield* Effect.fail(
          failure(
            "wrong_certifier",
            "The certified computer-author identity is not bound to a key that was certifying its owner's authors at that time.",
          ),
        )
      }
      const integrity = yield* translateVerifierFailure(
        verifyCanonicalFleetFactEnvelopeIntegrity({
          canonicalPayloadJson,
          canonicalPayload: payloadBytes,
          payloadDigest,
          envelope,
          signingKey: {
            keyId: identity.signingKey.keyId,
            publicKeyMultibase: identity.signingKey.publicKeyMultibase,
          },
        }),
      )
      const certifierVerified = yield* translateVerifierFailure(
        certificateVerified(identity, request.certifyingKey),
      )
      const priorVerified =
        transition === null ||
        (priorKey !== undefined &&
          (yield* translateVerifierFailure(
            verifyFleetCertifiedComputerAuthorCertificate({
              identity: transition.prior,
              certifyingKey: priorKey,
            }),
          )))
      const nextVerified =
        transition?.next === undefined || transition.next === null
          ? true
          : yield* translateVerifierFailure(
              verifyFleetCertifiedComputerAuthorCertificate({
                identity: transition.next,
                certifyingKey: request.certifyingKey,
              }),
            )
      const transitionVerified =
        transition === null ||
        (yield* translateVerifierFailure(
          verifyFleetCertifiedComputerAuthorTransition({
            transition,
            expectedContext: request.expectedContext,
            certifyingKey: request.certifyingKey,
          }),
        ))
      const bindingVerified =
        binding === null ||
        (binding.lawFrontierDigest === lawFrontierDigest &&
          binding.sourceLawFrontierDigest !== lawFrontierDigest &&
          binding.boundAt === envelope.payload.authoredAt &&
          Number.isFinite(Date.parse(binding.boundAt)) &&
          Date.parse(binding.boundAt) >= Date.parse(identity.issuedAt) &&
          Date.parse(binding.boundAt) < Date.parse(identity.expiresAt) &&
          Date.parse(binding.boundAt) <= at &&
          binding.certifyingKeyId === request.certifyingKey.keyId &&
          binding.certifyingKeyId === binding.identity.certifyingKeyId &&
          envelope.payload.causalParents.some(
            ({ factId }) => factId === binding.sourceIdentityFactId,
          ))
      if (integrity.status !== "valid")
        return yield* Effect.fail(
          failure(
            "signature_invalid",
            `Fact integrity failed (${integrity.code}): ${integrity.detail}`,
          ),
        )
      if (!certifierVerified)
        return yield* Effect.fail(
          failure(
            "signature_invalid",
            "The current certified computer author does not verify under its certifying key.",
          ),
        )
      if (
        !bindingVerified ||
        !priorVerified ||
        !nextVerified ||
        !transitionVerified
      ) {
        return yield* Effect.fail(
          failure(
            "signature_invalid",
            "The fact or author certificate signature is invalid.",
          ),
        )
      }
      const validate = contribution?.validate ?? held?.validate
      if (validate !== undefined) {
        yield* validate({
          journalValue: request.journalValue,
          envelope,
          frontier,
          certifyingKey: request.certifyingKey,
          certifiedAuthor: identity,
          expectedContext: request.expectedContext,
          admittedAt: request.admittedAt,
          ownerMembers: request.ownerMembers ?? noOwnerMembers,
        })
      }
      return {
        ...(request.journalValue === undefined
          ? {}
          : { journalValue: request.journalValue }),
        recordKind: isCertifiedRecord
          ? transition === null
            ? "identity"
            : "transition"
          : "opaque",
        envelope,
        frontier,
        identity: transition?.prior ?? identity,
        transition,
        context: request.expectedContext,
        computer: request.expectedComputer,
        lawFrontierDigest,
        admittedAt: request.admittedAt,
        interpret: contribution?.interpret ?? held?.hold ?? null,
      }
    })
  const admitLocal: FleetFactAdmissionRegistryApi["admitLocal"] = (request) =>
    Effect.gen(function* () {
      if (hasContributionCollision)
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "Fleet fact family contributions must be unique by family and schema version.",
          ),
        )
      const { envelope, frontier } = request
      const isCertifiedBinding =
        envelope.payload.recordFamily === "fleet_trust" &&
        envelope.payload.recordSchemaVersion ===
          FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION
      if (isCertifiedTrustRecord(envelope.payload) && !isCertifiedBinding)
        return yield* Effect.fail(
          failure(
            "unsupported_family_version",
            "A certified author identity or transition is admitted with every check a fact from another computer takes.",
          ),
        )
      const binding = isCertifiedBinding
        ? yield* decodeFleetComputerAuthorLawBinding(
            envelope.payload.payload.kind === "inline"
              ? envelope.payload.payload.value
              : null,
            { onExcessProperty: "error" },
          ).pipe(
            Effect.mapError((cause) =>
              failure(
                "invalid_encoding",
                "The computer-author law binding is not an exact current contract.",
                cause,
              ),
            ),
          )
        : null
      const contribution = contributionByKey.get(
        `${envelope.payload.recordFamily}:${envelope.payload.recordSchemaVersion}`,
      )
      const held =
        binding === null && contribution === undefined
          ? heldByFamily.get(envelope.payload.recordFamily)
          : undefined
      if (binding === null && contribution === undefined && !held) {
        const unknown = `${envelope.payload.recordFamily}:${envelope.payload.recordSchemaVersion}`
        if (
          !UNKNOWN_FAMILIES_TOLD.has(unknown) &&
          UNKNOWN_FAMILIES_TOLD.size < UNKNOWN_FAMILIES_TOLD_MOST
        ) {
          UNKNOWN_FAMILIES_TOLD.add(unknown)
          yield* Effect.logWarning(
            "A fleet fact of a family or version this Outer does not know arrived, so it and every later fact of its stream wait until this computer runs an Outer that knows it; other streams go on.",
            { family: unknown, streamId: envelope.payload.stream.streamId },
          )
        }
        return yield* Effect.fail(
          failure(
            "unsupported_family_version",
            "The fleet fact family and schema version have no exact admission contribution.",
          ),
        )
      }
      const identity = request.certifiedAuthor
      if (
        binding !== null &&
        canonicalJson(binding.identity) !== canonicalJson(identity)
      )
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "A law binding this computer makes binds the exact certificate that signs it.",
          ),
        )
      const expectedScope =
        request.expectedScope ?? fleetOwnerFactScope(request.expectedContext)
      if (
        !scopeMatches(envelope.payload.scope, expectedScope) ||
        !scopeMatches(frontier.scope, expectedScope)
      )
        return yield* Effect.fail(
          failure(
            "wrong_context",
            "The fact, frontier, and requested Context must be identical.",
          ),
        )
      if (
        canonicalJson(identity.author.owner) !==
          canonicalJson(request.expectedContext) ||
        identity.author.computer.computerId !==
          request.expectedComputer.computerId ||
        envelope.payload.author.computer.computerId !==
          request.expectedComputer.computerId
      )
        return yield* Effect.fail(
          failure(
            "wrong_computer",
            "The fact author, certified identity, and requested computer must be identical.",
          ),
        )
      const lawFrontierDigest = frontier.lawFrontierDigest
      if (
        (binding !== null && frontier.gaps.length > 0) ||
        envelope.payload.authorPolicy.lawFrontierDigest !== lawFrontierDigest ||
        envelope.payload.entitlement.lawFrontierDigest !== lawFrontierDigest ||
        !frontier.streams.some(
          (stream) =>
            stream.streamId === envelope.payload.stream.streamId &&
            stream.contiguousSequence >= envelope.payload.stream.sequence &&
            stream.contiguousFact?.factId === envelope.factId &&
            stream.contiguousFact.payloadDigest === envelope.payloadDigest,
        )
      )
        return yield* Effect.fail(
          failure(
            "stale_or_foreign_frontier",
            "The fact is not an exact member of the law frontier it declares.",
          ),
        )
      if (
        canonicalJson(envelope.payload.author) !==
          canonicalJson(identity.author) ||
        (binding !== null &&
          envelope.payload.recordRef !== identity.author.certificateRef) ||
        envelope.signature.keyId !== identity.signingKey.keyId
      )
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "The fact envelope does not carry the exact certified author identity.",
          ),
        )
      const at = Date.parse(request.admittedAt)
      if (
        !Number.isFinite(at) ||
        identity.revokedAt !== null ||
        identity.signingKey.status !== "active" ||
        at < Date.parse(identity.issuedAt) ||
        at >= Date.parse(identity.expiresAt) ||
        (request.certifiedAuthorRetiredAt !== null &&
          at >= Date.parse(request.certifiedAuthorRetiredAt))
      )
        return yield* Effect.fail(
          failure(
            "certificate_revoked",
            "This computer's own author certificate is revoked, expired, retired, or not yet valid.",
          ),
        )
      if (
        identity.certifyingKeyId !== request.certifyingKey.keyId ||
        !validAt(request.certifyingKey, at)
      )
        return yield* Effect.fail(
          failure(
            "wrong_certifier",
            "This computer's own author certificate is not bound to a key that certifies its owner's authors now.",
          ),
        )
      if (
        binding !== null &&
        (binding.lawFrontierDigest !== lawFrontierDigest ||
          binding.sourceLawFrontierDigest === lawFrontierDigest ||
          binding.boundAt !== envelope.payload.authoredAt ||
          !Number.isFinite(Date.parse(binding.boundAt)) ||
          Date.parse(binding.boundAt) < Date.parse(identity.issuedAt) ||
          Date.parse(binding.boundAt) >= Date.parse(identity.expiresAt) ||
          Date.parse(binding.boundAt) > at ||
          binding.certifyingKeyId !== request.certifyingKey.keyId ||
          !envelope.payload.causalParents.some(
            ({ factId }) => factId === binding.sourceIdentityFactId,
          ))
      )
        return yield* Effect.fail(
          failure(
            "signature_invalid",
            "The law binding does not bind this computer's current certificate under the key that certified it.",
          ),
        )
      const validate = contribution?.validate ?? held?.validate
      if (validate !== undefined)
        yield* validate({
          envelope,
          frontier,
          certifyingKey: request.certifyingKey,
          certifiedAuthor: identity,
          expectedContext: request.expectedContext,
          admittedAt: request.admittedAt,
          ownerMembers: request.ownerMembers ?? noOwnerMembers,
        })
      return {
        recordKind: binding === null ? "opaque" : "identity",
        envelope,
        frontier,
        identity,
        transition: null,
        context: request.expectedContext,
        computer: request.expectedComputer,
        lawFrontierDigest,
        admittedAt: request.admittedAt,
        interpret: contribution?.interpret ?? held?.hold ?? null,
      } satisfies CertifiedComputerAuthorAdmission
    })
  const supportsFamily: FleetFactAdmissionRegistryApi["supportsFamily"] = (
    input,
  ) =>
    Effect.suspend(() => {
      if (hasContributionCollision)
        return Effect.fail(
          failure(
            "identity_divergence",
            "Fleet fact family contributions must be unique by family and schema version.",
          ),
        )
      return Effect.succeed(
        (input.recordFamily === "fleet_trust" &&
          (input.recordSchemaVersion ===
            FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION ||
            input.recordSchemaVersion ===
              FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION ||
            input.recordSchemaVersion ===
              FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION ||
            input.recordSchemaVersion ===
              FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION)) ||
          contributionByKey.has(
            `${input.recordFamily}:${input.recordSchemaVersion}`,
          ),
      )
    })
  const validateQuarantineCoverage: FleetFactAdmissionRegistryApi["validateQuarantineCoverage"] =
    (input) =>
      Effect.gen(function* () {
        const owners = contributions.filter(
          (contribution) =>
            contribution.recordFamily === input.recordFamily &&
            contribution.validateQuarantineCoverage !== undefined,
        )
        const owner = owners.length === 1 ? owners[0] : undefined
        if (hasContributionCollision || !owner?.validateQuarantineCoverage)
          return yield* Effect.fail(
            failure(
              "identity_divergence",
              "The exact object family has no unambiguous authority for resolving retained equivocation.",
            ),
          )
        yield* owner.validateQuarantineCoverage(input)
        return yield* Effect.void
      })
  return FleetFactAdmissionRegistry.of({
    admit,
    admitLocal,
    supportsFamily,
    validateQuarantineCoverage,
  })
}

export function fleetFactAdmissionRegistryLayer(
  contributions: ReadonlyArray<FleetFactFamilyContribution> = [],
  heldFamilies: ReadonlyArray<FleetFactHeldFamily> = [],
) {
  return Layer.succeed(
    FleetFactAdmissionRegistry,
    makeFleetFactAdmissionRegistry(contributions, heldFamilies),
  )
}
