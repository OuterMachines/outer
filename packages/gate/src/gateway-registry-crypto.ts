import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type { GatewayRegistryCryptographicVerifier } from "@outer/gate/contracts/gateway-identity-registry"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import {
  FleetEd25519Verifier,
  FleetEd25519VerifierError,
  type FleetEd25519VerifierRuntime,
} from "@outer/gate/contracts/fleet-fact"
import { softwareEd25519Verify, webDigest } from "@outer/utils/web-crypto"
import { Data, Effect } from "effect"

const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
])
const utf8Encoder = new TextEncoder()

export class GatewayRegistryCryptoOperationError extends Data.TaggedError(
  "GatewayRegistryCryptoOperationError",
)<{
  readonly operation: "sha256" | "import_spki" | "verify_signature"
  readonly cause: GatewayUnknownValue
}> {}

function bytesToLowerHex(bytes: Uint8Array<ArrayBuffer>): string {
  let encoded = ""
  for (const byte of bytes) encoded += byte.toString(16).padStart(2, "0")
  return encoded
}

function encodeBase64Url(bytes: Uint8Array<ArrayBuffer>): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "")
}

function decodeCanonicalUBase64Url(
  value: string,
): Uint8Array<ArrayBuffer> | undefined {
  try {
    if (!/^u[A-Za-z0-9_-]+$/u.test(value)) return undefined
    const encoded = value.slice(1)
    if (encoded.length % 4 === 1) return undefined
    const standard = encoded.replaceAll("-", "+").replaceAll("_", "/")
    const padded = standard.padEnd(
      standard.length + ((4 - (standard.length % 4)) % 4),
      "=",
    )
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return encodeBase64Url(bytes) === encoded ? bytes : undefined
  } catch {
    return undefined
  }
}

function isEd25519Spki(bytes: Uint8Array<ArrayBuffer>) {
  return (
    bytes.length === ED25519_SPKI_PREFIX.length + 32 &&
    ED25519_SPKI_PREFIX.every((byte, index) => bytes[index] === byte)
  )
}

function sha256(bytes: Uint8Array<ArrayBuffer>) {
  return Effect.tryPromise({
    try: () => webDigest(globalThis.crypto, "SHA-256", bytes),
    catch: (cause) =>
      new GatewayRegistryCryptoOperationError({
        operation: "sha256",
        cause,
      }),
  })
}

const availableSubtleCrypto = (): SubtleCrypto | undefined =>
  globalThis.crypto.subtle

export function webCryptoPayloadSha256(
  bytes: Uint8Array,
): Effect.Effect<`sha256:${string}`, GatewayRegistryCryptoOperationError> {
  return sha256(Uint8Array.from(bytes)).pipe(
    Effect.map((digest) => `sha256:${bytesToLowerHex(digest)}` as const),
  )
}

type Ed25519VerificationBytes = {
  readonly publicKeyBytes: Uint8Array<ArrayBuffer>
  readonly signatureBytes: Uint8Array<ArrayBuffer>
  readonly payloadBytes: Uint8Array<ArrayBuffer>
}

export const webCryptoFleetEd25519Verifier: FleetEd25519VerifierRuntime = {
  sha256: (bytes) =>
    webCryptoPayloadSha256(bytes).pipe(
      Effect.mapError(
        (cause) =>
          new FleetEd25519VerifierError({ operation: "sha256", cause }),
      ),
    ),
  verifyEd25519: ({ publicKeyMultibase, signature, payload }) => {
    const publicKeyBytes = decodeCanonicalUBase64Url(publicKeyMultibase)
    const signatureBytes = decodeCanonicalUBase64Url(
      signature.startsWith("ed25519:") ? `u${signature.slice(8)}` : signature,
    )
    if (
      !publicKeyBytes ||
      !isEd25519Spki(publicKeyBytes) ||
      signatureBytes?.length !== 64
    )
      return Effect.succeed(false)
    return gatewayRegistryCryptographicVerifier
      .verifyBytes({
        publicKeyBytes,
        signatureBytes,
        payloadBytes: Uint8Array.from(payload),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new FleetEd25519VerifierError({
              operation:
                cause.operation === "import_spki"
                  ? "import_public_key"
                  : "verify_signature",
              cause,
            }),
        ),
      )
  },
}

export const gatewayRegistryCryptographicVerifier: GatewayRegistryCryptographicVerifier & {
  readonly verifyBytes: (
    input: Ed25519VerificationBytes,
  ) => Effect.Effect<boolean, GatewayRegistryCryptoOperationError>
} = {
  memberView: (identity) =>
    contextMemberView(identity).pipe(
      Effect.provideService(
        FleetEd25519Verifier,
        webCryptoFleetEd25519Verifier,
      ),
    ),
  verifyBytes: (input) =>
    Effect.gen(function* () {
      if (
        !isEd25519Spki(input.publicKeyBytes) ||
        input.signatureBytes.length !== 64
      )
        return false
      const subtle = availableSubtleCrypto()
      if (subtle === undefined)
        return yield* Effect.try({
          try: () =>
            softwareEd25519Verify({
              publicKey: input.publicKeyBytes.subarray(
                ED25519_SPKI_PREFIX.length,
              ),
              signature: input.signatureBytes,
              payload: input.payloadBytes,
            }),
          catch: (cause) =>
            new GatewayRegistryCryptoOperationError({
              operation: "verify_signature",
              cause,
            }),
        })
      const importedKey = yield* Effect.tryPromise({
        try: () =>
          subtle.importKey(
            "spki",
            input.publicKeyBytes,
            { name: "Ed25519" },
            false,
            ["verify"],
          ),
        catch: (cause) =>
          new GatewayRegistryCryptoOperationError({
            operation: "import_spki",
            cause,
          }),
      })
      return yield* Effect.tryPromise({
        try: () =>
          subtle.verify(
            { name: "Ed25519" },
            importedKey,
            input.signatureBytes,
            input.payloadBytes,
          ),
        catch: (cause) =>
          new GatewayRegistryCryptoOperationError({
            operation: "verify_signature",
            cause,
          }),
      })
    }),
  verifySignature: ({ publicKey, payload, signature }) =>
    Effect.gen(function* () {
      if (
        publicKey.algorithm !== "Ed25519" ||
        signature.algorithm !== "Ed25519" ||
        signature.keyId !== publicKey.keyId
      ) {
        return false
      }

      const publicKeyBytes = decodeCanonicalUBase64Url(
        publicKey.publicKeyMultibase,
      )
      const signatureBytes = decodeCanonicalUBase64Url(
        signature.signatureMultibase,
      )
      if (
        publicKeyBytes === undefined ||
        !isEd25519Spki(publicKeyBytes) ||
        signatureBytes?.length !== 64
      ) {
        return false
      }

      const payloadBytes = utf8Encoder.encode(payload)
      const payloadDigest = yield* sha256(payloadBytes)
      if (
        signature.signedPayloadSha256 !==
        `sha256:${bytesToLowerHex(payloadDigest)}`
      ) {
        return false
      }

      return yield* gatewayRegistryCryptographicVerifier.verifyBytes({
        publicKeyBytes,
        signatureBytes,
        payloadBytes,
      })
    }),
}
