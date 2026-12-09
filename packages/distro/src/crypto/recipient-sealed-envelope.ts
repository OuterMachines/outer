import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto"
import {
  RECIPIENT_ENCAPSULATION_BYTES,
  RECIPIENT_PUBLIC_KEY_BYTES,
  RecipientEnvelopeCiphertextSchema,
  RecipientEnvelopeParametersSchema,
  type RecipientEnvelopeCiphertext,
  type RecipientEnvelopeParameters,
} from "@outer/gate/contracts/recipient-envelope"
import { Effect, Schema } from "effect"

const ML_KEM = { name: "ML-KEM-768" } as const
const ML_KEM_PUBLIC_BYTES = 1_184
const ML_KEM_SEED_BYTES = 64
const ML_KEM_CIPHERTEXT_BYTES = 1_088
const X25519_BYTES = 32
const RECIPIENT_PRIVATE_KEY_BYTES = ML_KEM_SEED_BYTES + X25519_BYTES
const COMBINER_LABEL = Uint8Array.from([0x5c, 0x2e, 0x2f, 0x2f, 0x5e, 0x5c])
const X25519_PKCS8_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04,
  0x22, 0x04, 0x20,
])
const X25519_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
])

export class RecipientEnvelopeError extends Schema.TaggedError<RecipientEnvelopeError>()(
  "RecipientEnvelopeError",
  { message: Schema.String },
) {}

const refused = () =>
  new RecipientEnvelopeError({
    message:
      "The recipient envelope failed its key, encoding or authentication boundary.",
  })

type KemUsage = "encapsulateBits" | "decapsulateBits"

declare global {
  interface SubtleCrypto {
    generateKey(
      algorithm: typeof ML_KEM,
      extractable: boolean,
      keyUsages: ReadonlyArray<KemUsage>,
    ): Promise<CryptoKeyPair>
    importKey(
      format: "raw-seed" | "raw-public",
      keyData: Uint8Array<ArrayBuffer>,
      algorithm: typeof ML_KEM,
      extractable: boolean,
      keyUsages: ReadonlyArray<KemUsage>,
    ): Promise<CryptoKey>
    exportKey(
      format: "raw-seed" | "raw-public",
      key: CryptoKey,
    ): Promise<ArrayBuffer>
    getPublicKey(
      key: CryptoKey,
      keyUsages: ReadonlyArray<KemUsage>,
    ): Promise<CryptoKey>
    encapsulateBits(
      algorithm: typeof ML_KEM,
      encapsulationKey: CryptoKey,
    ): Promise<{
      readonly sharedKey: ArrayBuffer
      readonly ciphertext: ArrayBuffer
    }>
    decapsulateBits(
      algorithm: typeof ML_KEM,
      decapsulationKey: CryptoKey,
      ciphertext: Uint8Array<ArrayBuffer>,
    ): Promise<ArrayBuffer>
  }
}

const subtle = globalThis.crypto.subtle

export type RecipientKeyPair = {
  readonly publicKey: string
  readonly privateKey: string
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

function joined(...parts: ReadonlyArray<Uint8Array>) {
  return Uint8Array.from(Buffer.concat(parts))
}

function x25519Public(raw: Uint8Array) {
  const key = createPublicKey({
    key: Buffer.from(joined(X25519_SPKI_PREFIX, raw)),
    format: "der",
    type: "spki",
  })
  if (key.asymmetricKeyType !== "x25519") throw refused()
  return key
}

function x25519Private(raw: Uint8Array) {
  const key = createPrivateKey({
    key: Buffer.from(joined(X25519_PKCS8_PREFIX, raw)),
    format: "der",
    type: "pkcs8",
  })
  if (key.asymmetricKeyType !== "x25519") throw refused()
  return key
}

function x25519Raw(key: KeyObject) {
  const der = key.export({ format: "der", type: "spki" })
  return Uint8Array.from(der.subarray(der.byteLength - X25519_BYTES))
}

function combined(input: {
  readonly kem: Uint8Array
  readonly exchanged: Uint8Array
  readonly ephemeral: Uint8Array
  readonly recipient: Uint8Array
}) {
  return Uint8Array.from(
    createHash("sha3-256")
      .update(input.kem)
      .update(input.exchanged)
      .update(input.ephemeral)
      .update(input.recipient)
      .update(COMBINER_LABEL)
      .digest(),
  )
}

const kemFailure = (cause: unknown) =>
  cause instanceof RecipientEnvelopeError ? cause : refused()

export const generateRecipientKeyPair = Effect.tryPromise({
  try: async (): Promise<RecipientKeyPair> => {
    const kem = await subtle.generateKey(ML_KEM, true, [
      "encapsulateBits",
      "decapsulateBits",
    ])
    const exchange = generateKeyPairSync("x25519")
    const privateDer = exchange.privateKey.export({
      format: "der",
      type: "pkcs8",
    })
    const seed = new Uint8Array(
      await subtle.exportKey("raw-seed", kem.privateKey),
    )
    const scalar = Uint8Array.from(
      privateDer.subarray(privateDer.byteLength - X25519_BYTES),
    )
    const publicKey = joined(
      new Uint8Array(await subtle.exportKey("raw-public", kem.publicKey)),
      x25519Raw(exchange.publicKey),
    )
    const privateKey = joined(seed, scalar)
    try {
      return {
        publicKey: Buffer.from(publicKey).toString("base64url"),
        privateKey: Buffer.from(privateKey).toString("base64url"),
      }
    } finally {
      seed.fill(0)
      scalar.fill(0)
      privateKey.fill(0)
      privateDer.fill(0)
    }
  },
  catch: kemFailure,
})

export function recipientKeyFingerprint(publicKey: string) {
  return Effect.try({
    try: () =>
      `sha256:${createHash("sha256")
        .update(decodeBytes(publicKey, RECIPIENT_PUBLIC_KEY_BYTES))
        .digest("hex")}`,
    catch: kemFailure,
  })
}

function recipientPublicKeyOf(privateKey: string) {
  return Effect.tryPromise({
    try: async () => {
      const bytes = decodeBytes(privateKey, RECIPIENT_PRIVATE_KEY_BYTES)
      try {
        const kem = await subtle.importKey(
          "raw-seed",
          Uint8Array.from(bytes.subarray(0, ML_KEM_SEED_BYTES)),
          ML_KEM,
          true,
          ["decapsulateBits"],
        )
        const kemPublic = await subtle.getPublicKey(kem, ["encapsulateBits"])
        return Buffer.from(
          joined(
            new Uint8Array(await subtle.exportKey("raw-public", kemPublic)),
            x25519Raw(
              createPublicKey(x25519Private(bytes.subarray(ML_KEM_SEED_BYTES))),
            ),
          ),
        ).toString("base64url")
      } finally {
        bytes.fill(0)
      }
    },
    catch: kemFailure,
  })
}

function encapsulateToRecipient(publicKey: string) {
  return Effect.tryPromise({
    try: async () => {
      const bytes = decodeBytes(publicKey, RECIPIENT_PUBLIC_KEY_BYTES)
      const recipientExchange = Uint8Array.from(
        bytes.subarray(ML_KEM_PUBLIC_BYTES),
      )
      const kemKey = await subtle.importKey(
        "raw-public",
        Uint8Array.from(bytes.subarray(0, ML_KEM_PUBLIC_BYTES)),
        ML_KEM,
        false,
        ["encapsulateBits"],
      )
      const encapsulated = await subtle.encapsulateBits(ML_KEM, kemKey)
      const kemSecret = new Uint8Array(encapsulated.sharedKey)
      const ephemeral = generateKeyPairSync("x25519")
      const ephemeralRaw = x25519Raw(ephemeral.publicKey)
      const exchanged = Uint8Array.from(
        diffieHellman({
          privateKey: ephemeral.privateKey,
          publicKey: x25519Public(recipientExchange),
        }),
      )
      try {
        return {
          encapsulation: joined(
            new Uint8Array(encapsulated.ciphertext),
            ephemeralRaw,
          ),
          sharedSecret: combined({
            kem: kemSecret,
            exchanged,
            ephemeral: ephemeralRaw,
            recipient: recipientExchange,
          }),
        }
      } finally {
        kemSecret.fill(0)
        exchanged.fill(0)
      }
    },
    catch: kemFailure,
  })
}

function decapsulateAsRecipient(input: {
  readonly privateKey: string
  readonly encapsulation: Uint8Array
}) {
  return Effect.tryPromise({
    try: async () => {
      if (input.encapsulation.byteLength !== RECIPIENT_ENCAPSULATION_BYTES)
        throw refused()
      const bytes = decodeBytes(input.privateKey, RECIPIENT_PRIVATE_KEY_BYTES)
      try {
        const kemKey = await subtle.importKey(
          "raw-seed",
          Uint8Array.from(bytes.subarray(0, ML_KEM_SEED_BYTES)),
          ML_KEM,
          false,
          ["decapsulateBits"],
        )
        const exchangeKey = x25519Private(bytes.subarray(ML_KEM_SEED_BYTES))
        const ephemeralRaw = Uint8Array.from(
          input.encapsulation.subarray(ML_KEM_CIPHERTEXT_BYTES),
        )
        const kemSecret = new Uint8Array(
          await subtle.decapsulateBits(
            ML_KEM,
            kemKey,
            Uint8Array.from(
              input.encapsulation.subarray(0, ML_KEM_CIPHERTEXT_BYTES),
            ),
          ),
        )
        const exchanged = Uint8Array.from(
          diffieHellman({
            privateKey: exchangeKey,
            publicKey: x25519Public(ephemeralRaw),
          }),
        )
        try {
          return combined({
            kem: kemSecret,
            exchanged,
            ephemeral: ephemeralRaw,
            recipient: x25519Raw(createPublicKey(exchangeKey)),
          })
        } finally {
          kemSecret.fill(0)
          exchanged.fill(0)
        }
      } finally {
        bytes.fill(0)
      }
    },
    catch: kemFailure,
  })
}

function sealedWith(
  secret: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  use: (key: Uint8Array) => Uint8Array,
) {
  const key = Uint8Array.from(
    Buffer.from(hkdfSync("sha256", secret, salt, info, 32)),
  )
  try {
    return use(key)
  } finally {
    key.fill(0)
    secret.fill(0)
  }
}

export function sealForRecipient(input: {
  readonly recipientKey: string
  readonly plaintext: Uint8Array
  readonly keyDerivationInfo: Uint8Array
  readonly authenticatedData: (
    parameters: RecipientEnvelopeParameters,
  ) => Uint8Array
}) {
  return Effect.gen(function* () {
    const destinationKeyFingerprint = yield* recipientKeyFingerprint(
      input.recipientKey,
    )
    const kem = yield* encapsulateToRecipient(input.recipientKey)
    return yield* Effect.try({
      try: () => {
        const salt = randomBytes(32)
        const iv = randomBytes(12)
        const parameters: RecipientEnvelopeParameters = {
          destinationKeyFingerprint,
          encapsulationBase64Url: Buffer.from(kem.encapsulation).toString(
            "base64url",
          ),
          saltBase64Url: salt.toString("base64url"),
          ivBase64Url: iv.toString("base64url"),
        }
        let authTag = new Uint8Array()
        const ciphertext = sealedWith(
          kem.sharedSecret,
          salt,
          input.keyDerivationInfo,
          (key) => {
            const cipher = createCipheriv("aes-256-gcm", key, iv)
            cipher.setAAD(input.authenticatedData(parameters))
            const sealed = Buffer.concat([
              cipher.update(input.plaintext),
              cipher.final(),
            ])
            authTag = Uint8Array.from(cipher.getAuthTag())
            return Uint8Array.from(sealed)
          },
        )
        return {
          parameters,
          ciphertext: {
            ciphertextBase64Url: Buffer.from(ciphertext).toString("base64url"),
            authTagBase64Url: Buffer.from(authTag).toString("base64url"),
          } satisfies RecipientEnvelopeCiphertext,
        }
      },
      catch: kemFailure,
    })
  })
}

export function openForRecipient(input: {
  readonly privateKey: string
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
    const publicKey = yield* recipientPublicKeyOf(input.privateKey)
    if (
      (yield* recipientKeyFingerprint(publicKey)) !==
      parameters.destinationKeyFingerprint
    )
      return yield* refused()
    const encapsulation = yield* Effect.try({
      try: () =>
        decodeBytes(
          parameters.encapsulationBase64Url,
          RECIPIENT_ENCAPSULATION_BYTES,
        ),
      catch: kemFailure,
    })
    const secret = yield* decapsulateAsRecipient({
      privateKey: input.privateKey,
      encapsulation,
    })
    return yield* Effect.try({
      try: () => {
        const salt = decodeBytes(parameters.saltBase64Url, 32)
        const iv = decodeBytes(parameters.ivBase64Url, 12)
        const tag = decodeBytes(ciphertext.authTagBase64Url, 16)
        const sealed = decodeBytes(ciphertext.ciphertextBase64Url)
        return sealedWith(secret, salt, input.keyDerivationInfo, (key) => {
          const decipher = createDecipheriv("aes-256-gcm", key, iv)
          decipher.setAAD(input.authenticatedData)
          decipher.setAuthTag(tag)
          return Uint8Array.from(
            Buffer.concat([decipher.update(sealed), decipher.final()]),
          )
        })
      },
      catch: kemFailure,
    })
  }).pipe(Effect.mapError(refused))
}
