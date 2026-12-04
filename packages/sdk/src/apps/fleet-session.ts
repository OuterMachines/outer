import {
  FLEET_DEVICE_REQUEST_PROOF_PAYLOAD_SCHEMA_VERSION,
  SIGNED_FLEET_DEVICE_REQUEST_PROOF_SCHEMA_VERSION,
  FleetDeviceRequestProofPayloadSchema,
  fleetDeviceRequestProofSigningBytes,
} from "@outer/gate/contracts/fleet-authority"
import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import {
  FLEET_SESSION_EXCHANGE_OPERATION,
  FLEET_SESSION_EXCHANGE_PATH,
  FleetDeviceSessionExchangeBodySchema,
  FleetDeviceSessionExchangeRequestSchema,
  fleetDeviceSessionExchangeBodyBytes,
  type FleetSessionExchangeResponse,
  type FleetSessionExchangeRequest,
  FLEET_SESSION_EXCHANGE_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-session-exchange"
import type { SignedManagedWorkloadCredential } from "@outer/gate/contracts/fleet-authority"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import { Effect, Ref, Schema, Semaphore } from "effect"

export * from "@outer/gate/contracts/fleet-session-exchange"

function payloadSha256(bytes: Uint8Array) {
  return Effect.try(() => `sha256:${bytesToHex(sha256(bytes))}` as const)
}

export function buildFleetDeviceSessionExchange<E, R>(input: {
  readonly body: Schema.Schema.Type<typeof FleetDeviceSessionExchangeBodySchema>
  readonly entryComputer: ComputerIdentityRef
  readonly proofId: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly signProofBytes: (bytes: Uint8Array) => Effect.Effect<string, E, R>
}) {
  return Effect.gen(function* () {
    const body = yield* Schema.decodeUnknownEffect(
      FleetDeviceSessionExchangeBodySchema,
    )(input.body)
    const grant = body.grant.payload
    const bodyDigest = yield* payloadSha256(
      fleetDeviceSessionExchangeBodyBytes(body),
    )
    const payload = yield* Schema.decodeUnknownEffect(
      FleetDeviceRequestProofPayloadSchema,
    )({
      schemaVersion: FLEET_DEVICE_REQUEST_PROOF_PAYLOAD_SCHEMA_VERSION,
      proofId: input.proofId,
      context: grant.context,
      grantId: grant.grantId,
      grantGeneration: grant.grantGeneration,
      deviceId: grant.devicePublicKey.deviceId,
      deviceKeyId: grant.devicePublicKey.keyId,
      method: "POST",
      operation: FLEET_SESSION_EXCHANGE_OPERATION,
      path: FLEET_SESSION_EXCHANGE_PATH,
      bodyDigest,
      ingressId: null,
      idempotencyKey: null,
      requiredScope: body.requiredScope,
      targetSpace: body.targetSpace,
      entryComputer: input.entryComputer,
      nonce: input.nonce,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
    })
    const proofBytes = fleetDeviceRequestProofSigningBytes(payload)
    const payloadDigest = yield* payloadSha256(proofBytes)
    return yield* Schema.decodeUnknownEffect(
      FleetDeviceSessionExchangeRequestSchema,
    )({
      ...body,
      proof: {
        schemaVersion: SIGNED_FLEET_DEVICE_REQUEST_PROOF_SCHEMA_VERSION,
        payload,
        payloadDigest,
        signature: {
          algorithm: "Ed25519",
          keyId: grant.devicePublicKey.keyId,
          signedPayloadSha256: payloadDigest,
          signatureMultibase: yield* input.signProofBytes(proofBytes),
        },
      },
    })
  })
}

export function makeManagedAppSessionExchange(input: {
  readonly exchange: (
    request: FleetSessionExchangeRequest,
  ) => Effect.Effect<FleetSessionExchangeResponse, Error>
}) {
  return Effect.gen(function* () {
    const cached = yield* Ref.make<{
      readonly credentialDigest: string
      readonly response: FleetSessionExchangeResponse
    } | null>(null)
    const fence = yield* Semaphore.make(1)
    const exchange = (
      credential: SignedManagedWorkloadCredential,
      transportClass: "http" | "socket",
      scope?: "runtime.lease",
    ) =>
      Effect.gen(function* () {
        const requiredScope = scope ?? credential.payload.scopes[0]
        if (
          !requiredScope ||
          !credential.payload.scopes.includes(requiredScope)
        )
          return yield* Effect.fail(
            new Error("Managed workload credential has no approved app scope"),
          )
        const response = yield* input.exchange({
          schemaVersion: FLEET_SESSION_EXCHANGE_SCHEMA_VERSION,
          principalKind: "managed_workload",
          credential,
          transportClass,
          requiredScope,
          targetSpace: null,
        })
        const session = response.signedSession.payload
        if (
          session.principalKind !== "managed_workload" ||
          session.credentialPayloadDigest !== credential.payloadDigest ||
          session.issuerComputer.computerId !==
            credential.payload.issuerComputer.computerId ||
          session.transportClass !== transportClass
        )
          return yield* Effect.fail(
            new Error(
              "Managed workload exchange substituted its credential or transport authority",
            ),
          )
        return response
      })
    return {
      http: (credential: SignedManagedWorkloadCredential) =>
        Effect.gen(function* () {
          const current = yield* Ref.get(cached)
          if (
            current?.credentialDigest === credential.payloadDigest &&
            Date.parse(current.response.signedSession.payload.expiresAt) >
              Date.now() + 30_000
          )
            return current.response
          const response = yield* exchange(credential, "http")
          yield* Ref.set(cached, {
            credentialDigest: credential.payloadDigest,
            response,
          })
          return response
        }).pipe(Semaphore.withPermit(fence)),
      socket: (credential: SignedManagedWorkloadCredential) =>
        exchange(credential, "socket"),
      runtime: (credential: SignedManagedWorkloadCredential) =>
        exchange(credential, "socket", "runtime.lease"),
      clear: Ref.set(cached, null),
    }
  })
}
