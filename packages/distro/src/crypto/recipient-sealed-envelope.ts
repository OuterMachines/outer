import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto"
import { Effect, Schema } from "effect"

const Base64Url = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/u))
const RecipientEnvelopeParametersSchema = Schema.Struct({
  destinationKeyFingerprint: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  ephemeralPublicKeySpkiBase64Url: Base64Url,
  saltBase64Url: Base64Url,
  ivBase64Url: Base64Url,
})
const RecipientEnvelopeCiphertextSchema = Schema.Struct({
  ciphertextBase64Url: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9_-]*$/u),
  ),
  authTagBase64Url: Base64Url,
})
type RecipientEnvelopeParameters = Schema.Schema.Type<
  typeof RecipientEnvelopeParametersSchema
>
type RecipientEnvelopeCiphertext = Schema.Schema.Type<
  typeof RecipientEnvelopeCiphertextSchema
>

export class RecipientEnvelopeError extends Schema.TaggedError<RecipientEnvelopeError>()(
  "RecipientEnvelopeError",
  { message: Schema.String },
) {}

const refused = () =>
  new RecipientEnvelopeError({
    message:
      "The recipient envelope failed its key, encoding or authentication boundary.",
  })

export function recipientKeyFingerprint(key: KeyObject) {
  return Effect.try({
    try: () => {
      const publicKey = key.type === "private" ? createPublicKey(key) : key
      if (
        publicKey.type !== "public" ||
        publicKey.asymmetricKeyType !== "x25519"
      )
        throw refused()
      return `sha256:${createHash("sha256")
        .update(publicKey.export({ format: "der", type: "spki" }))
        .digest("hex")}`
    },
    catch: refused,
  })
}

function decodeBytes(value: string, length?: number) {
  const bytes = Buffer.from(value, "base64url")
  if (
    bytes.toString("base64url") !== value ||
    (length !== undefined && bytes.byteLength !== length)
  )
    throw refused()
  return bytes
}

export function recipientPublicKeyFromSpki(publicKeySpkiBase64Url: string) {
  return Effect.try({
    try: () => {
      const publicKey = createPublicKey({
        key: decodeBytes(publicKeySpkiBase64Url),
        format: "der",
        type: "spki",
      })
      if (
        publicKey.type !== "public" ||
        publicKey.asymmetricKeyType !== "x25519"
      )
        throw refused()
      return publicKey
    },
    catch: refused,
  })
}

export function sealRecipientEnvelope(input: {
  readonly destinationPublicKey: KeyObject
  readonly plaintext: Uint8Array
  readonly keyDerivationInfo: Uint8Array
  readonly authenticatedData: (
    parameters: RecipientEnvelopeParameters,
  ) => Uint8Array
}) {
  return Effect.gen(function* () {
    const destinationKeyFingerprint = yield* recipientKeyFingerprint(
      input.destinationPublicKey,
    )
    return yield* Effect.try({
      try: () => {
        if (input.destinationPublicKey.type !== "public") throw refused()
        const ephemeral = generateKeyPairSync("x25519")
        const salt = randomBytes(32)
        const iv = randomBytes(12)
        const parameters = {
          destinationKeyFingerprint,
          ephemeralPublicKeySpkiBase64Url: ephemeral.publicKey
            .export({ format: "der", type: "spki" })
            .toString("base64url"),
          saltBase64Url: salt.toString("base64url"),
          ivBase64Url: iv.toString("base64url"),
        }
        const sharedSecret = diffieHellman({
          privateKey: ephemeral.privateKey,
          publicKey: input.destinationPublicKey,
        })
        try {
          const key = Buffer.from(
            hkdfSync("sha256", sharedSecret, salt, input.keyDerivationInfo, 32),
          )
          try {
            const cipher = createCipheriv("aes-256-gcm", key, iv)
            cipher.setAAD(input.authenticatedData(parameters))
            const ciphertext = Buffer.concat([
              cipher.update(input.plaintext),
              cipher.final(),
            ])
            return {
              parameters,
              ciphertext: {
                ciphertextBase64Url: ciphertext.toString("base64url"),
                authTagBase64Url: cipher.getAuthTag().toString("base64url"),
              },
            }
          } finally {
            key.fill(0)
          }
        } finally {
          sharedSecret.fill(0)
        }
      },
      catch: refused,
    })
  })
}

export function openRecipientEnvelope(input: {
  readonly destinationPrivateKey: KeyObject
  readonly parameters: RecipientEnvelopeParameters
  readonly ciphertext: RecipientEnvelopeCiphertext
  readonly keyDerivationInfo: Uint8Array
  readonly authenticatedData: Uint8Array
}) {
  return Effect.gen(function* () {
    const parameters = yield* Schema.decodeUnknownEffect(
      RecipientEnvelopeParametersSchema,
    )(input.parameters)
    const ciphertext = yield* Schema.decodeUnknownEffect(
      RecipientEnvelopeCiphertextSchema,
    )(input.ciphertext)
    const fingerprint = yield* recipientKeyFingerprint(
      input.destinationPrivateKey,
    )
    return yield* Effect.try({
      try: () => {
        if (
          input.destinationPrivateKey.type !== "private" ||
          fingerprint !== parameters.destinationKeyFingerprint
        )
          throw refused()
        const ephemeralBytes = decodeBytes(
          parameters.ephemeralPublicKeySpkiBase64Url,
        )
        const ephemeralPublicKey = createPublicKey({
          key: ephemeralBytes,
          format: "der",
          type: "spki",
        })
        if (
          ephemeralPublicKey.asymmetricKeyType !== "x25519" ||
          !ephemeralPublicKey
            .export({ format: "der", type: "spki" })
            .equals(ephemeralBytes)
        )
          throw refused()
        const salt = decodeBytes(parameters.saltBase64Url, 32)
        const iv = decodeBytes(parameters.ivBase64Url, 12)
        const tag = decodeBytes(ciphertext.authTagBase64Url, 16)
        const ciphertextBytes = decodeBytes(ciphertext.ciphertextBase64Url)
        const sharedSecret = diffieHellman({
          privateKey: input.destinationPrivateKey,
          publicKey: ephemeralPublicKey,
        })
        try {
          const key = Buffer.from(
            hkdfSync("sha256", sharedSecret, salt, input.keyDerivationInfo, 32),
          )
          try {
            const decipher = createDecipheriv("aes-256-gcm", key, iv)
            decipher.setAAD(input.authenticatedData)
            decipher.setAuthTag(tag)
            return Uint8Array.from(
              Buffer.concat([
                decipher.update(ciphertextBytes),
                decipher.final(),
              ]),
            )
          } finally {
            key.fill(0)
          }
        } finally {
          sharedSecret.fill(0)
        }
      },
      catch: refused,
    })
  }).pipe(Effect.mapError(refused))
}
