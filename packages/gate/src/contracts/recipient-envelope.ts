import { Schema } from "effect"

export const RECIPIENT_SEAL_SUITE = "X25519-MLKEM768-HKDF-SHA256-AES-256-GCM.v1"
export const RECIPIENT_PUBLIC_KEY_BYTES = 1_216
export const RECIPIENT_ENCAPSULATION_BYTES = 1_120

const exactly = (bytes: number) =>
  Schema.String.check(
    Schema.isPattern(
      new RegExp(`^[A-Za-z0-9_-]{${Math.ceil((bytes * 4) / 3)}}$`, "u"),
    ),
  )

export const RecipientPublicKeySchema = exactly(
  RECIPIENT_PUBLIC_KEY_BYTES,
).annotate({
  description:
    "A computer's recipient key for X25519-MLKEM768-HKDF-SHA256-AES-256-GCM.v1: its ML-KEM-768 encapsulation key (1,184 bytes) followed by its X25519 public key (32 bytes), base64url without padding. A secret sealed to it stays sealed unless both are broken.",
})

export const RecipientKeyFingerprintSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

export const RecipientEnvelopeParametersSchema = Schema.Struct({
  destinationKeyFingerprint: RecipientKeyFingerprintSchema,
  encapsulationBase64Url: exactly(RECIPIENT_ENCAPSULATION_BYTES),
  saltBase64Url: exactly(32),
  ivBase64Url: exactly(12),
}).annotate({
  description:
    "How one envelope was sealed: the SHA-256 of the recipient key it is sealed to, the ML-KEM-768 ciphertext (1,088 bytes) followed by a fresh X25519 public key (32 bytes), and the HKDF salt and AES-256-GCM nonce. The key is HKDF-SHA256 over X-Wing's combination of the two shared secrets.",
})
export type RecipientEnvelopeParameters = Schema.Schema.Type<
  typeof RecipientEnvelopeParametersSchema
>

export const RecipientEnvelopeCiphertextSchema = Schema.Struct({
  ciphertextBase64Url: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9_-]+$/u),
    Schema.isMaxLength(32_768),
  ),
  authTagBase64Url: exactly(16),
})
export type RecipientEnvelopeCiphertext = Schema.Schema.Type<
  typeof RecipientEnvelopeCiphertextSchema
>
