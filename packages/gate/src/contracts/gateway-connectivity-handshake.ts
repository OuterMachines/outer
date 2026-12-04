import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  type ContextIdentity,
  ContextIdentityRefSchema,
  ContextIdentitySchema,
  contextMemberAt,
  contextMemberPublicKey,
} from "@outer/gate/contracts/context-identity"
import {
  type GatewayRegistryCryptographicVerifier,
  GatewayRegistryDetachedSignatureSchema,
} from "@outer/gate/contracts/gateway-identity-registry"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import { Data, Effect, Schema } from "effect"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"

export const GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION =
  "gateway-connectivity-handshake.v1" as const

const NonEmptyString = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
const GatewayConnectivityHandshakeChallengeIdSchema = NonEmptyString

export const GatewayConnectivityHandshakeChallengeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION),
  challengeId: GatewayConnectivityHandshakeChallengeIdSchema,
  nonce: NonEmptyString,
  gatewayContext: ContextIdentityRefSchema,
  minimumLocationGeneration: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
  ),
  requestedAt: NonEmptyString,
  expiresAt: NonEmptyString,
})
export type GatewayConnectivityHandshakeChallenge = Schema.Codec.Encoded<
  typeof GatewayConnectivityHandshakeChallengeSchema
>

export const GatewayConnectivityHandshakeProofSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION),
  challenge: GatewayConnectivityHandshakeChallengeSchema,
  gatewayIdentity: ContextIdentitySchema,
  authoritativeLocationGeneration: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
  ),
  signedAt: NonEmptyString,
})
export type GatewayConnectivityHandshakeProof = Schema.Codec.Encoded<
  typeof GatewayConnectivityHandshakeProofSchema
>

export const GatewayConnectivityHandshakeAttestationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION),
  proof: GatewayConnectivityHandshakeProofSchema,
  signature: GatewayRegistryDetachedSignatureSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type GatewayConnectivityHandshakeAttestation = Schema.Codec.Encoded<
  typeof GatewayConnectivityHandshakeAttestationSchema
>

export class GatewayConnectivityHandshakeError extends Data.TaggedError(
  "GatewayConnectivityHandshakeError",
)<{
  readonly code:
    | "handshake_invalid"
    | "handshake_expired"
    | "handshake_identity_mismatch"
    | "handshake_generation_stale"
    | "handshake_signature_invalid"
  readonly message: string
  readonly cause?: GatewayUnknownValue
}> {}

function canonicalValue(value: GatewayUnknownValue): GatewayUnknownValue {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalValue(nested)]),
  )
}

export function gatewayConnectivityHandshakeSigningPayload(
  proof: GatewayConnectivityHandshakeProof,
) {
  return JSON.stringify(canonicalValue(proof))
}

export const decodeGatewayConnectivityHandshakeChallenge =
  decodeUnknownSyncWithVersionGuard({
    schema: GatewayConnectivityHandshakeChallengeSchema,
    schemaName: "GatewayConnectivityHandshakeChallenge",
    supportedVersion: GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
  })

export const decodeGatewayConnectivityHandshakeAttestation =
  decodeUnknownSyncWithVersionGuard({
    schema: GatewayConnectivityHandshakeAttestationSchema,
    schemaName: "GatewayConnectivityHandshakeAttestation",
    supportedVersion: GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
  })

function fail(
  code: ConstructorParameters<
    typeof GatewayConnectivityHandshakeError
  >[0]["code"],
  message: string,
  cause?: GatewayUnknownValue,
) {
  return Effect.fail(
    new GatewayConnectivityHandshakeError({ code, message, cause }),
  )
}

const HANDSHAKE_CLOCK_SKEW_MS = 5_000

export function verifyGatewayConnectivityHandshake(input: {
  readonly attestation: GatewayUnknownValue
  readonly challenge: GatewayConnectivityHandshakeChallenge
  readonly now: string
  readonly verifier: GatewayRegistryCryptographicVerifier
}): Effect.Effect<ContextIdentity, GatewayConnectivityHandshakeError> {
  return Effect.gen(function* () {
    const attestation = yield* Effect.try({
      try: () =>
        decodeGatewayConnectivityHandshakeAttestation(input.attestation),
      catch: (cause) =>
        new GatewayConnectivityHandshakeError({
          code: "handshake_invalid",
          message: "Gateway handshake response failed strict decoding.",
          cause,
        }),
    })
    const { proof, signature } = attestation
    if (
      JSON.stringify(canonicalValue(proof.challenge)) !==
      JSON.stringify(canonicalValue(input.challenge))
    ) {
      return yield* fail(
        "handshake_invalid",
        "Gateway handshake response does not bind the exact challenge.",
      )
    }
    const now = Date.parse(input.now)
    const requestedAt = Date.parse(proof.challenge.requestedAt)
    const expiresAt = Date.parse(proof.challenge.expiresAt)
    const signedAt = Date.parse(proof.signedAt)
    if (
      !Number.isFinite(now) ||
      !Number.isFinite(requestedAt) ||
      !Number.isFinite(expiresAt) ||
      !Number.isFinite(signedAt) ||
      requestedAt - HANDSHAKE_CLOCK_SKEW_MS > signedAt ||
      signedAt - HANDSHAKE_CLOCK_SKEW_MS > now ||
      expiresAt <= now
    ) {
      return yield* fail(
        "handshake_expired",
        "Gateway handshake challenge or proof is stale.",
      )
    }
    if (
      proof.gatewayIdentity.contextIdentityId !==
      input.challenge.gatewayContext.contextIdentityId
    ) {
      return yield* fail(
        "handshake_identity_mismatch",
        "Gateway handshake proved another stable context identity.",
      )
    }
    const view = yield* input.verifier.memberView(proof.gatewayIdentity).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayConnectivityHandshakeError({
            code: "handshake_identity_mismatch",
            message:
              "Gateway handshake identity's members do not begin with the computer whose key names it.",
            cause,
          }),
      ),
    )
    if (
      proof.authoritativeLocationGeneration <
      input.challenge.minimumLocationGeneration
    ) {
      return yield* fail(
        "handshake_generation_stale",
        "Gateway handshake proved a stale location generation.",
      )
    }
    const signer = contextMemberAt(view, signature.keyId, proof.signedAt)
    if (signer === undefined || signer.member.kind !== "computer") {
      return yield* fail(
        "handshake_signature_invalid",
        "Gateway handshake is signed by a key that is not one of the person's computers.",
      )
    }
    const verified = yield* input.verifier
      .verifySignature({
        purpose: "context_claim",
        publicKey: contextMemberPublicKey(signer),
        payload: gatewayConnectivityHandshakeSigningPayload(proof),
        signature,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new GatewayConnectivityHandshakeError({
              code: "handshake_signature_invalid",
              message: "Gateway handshake signature verification failed.",
              cause,
            }),
        ),
      )
    if (!verified) {
      return yield* fail(
        "handshake_signature_invalid",
        "Gateway handshake signature is forged or mismatched.",
      )
    }
    return proof.gatewayIdentity
  })
}
