import {
  FleetEd25519Verifier,
  FleetEd25519VerifierError,
  type FleetEd25519VerifierRuntime,
} from "@outer/gate/contracts/fleet-fact"
import {
  createPrivateKey,
  createPublicKey,
  sign as signBytes,
  verify as verifyBytes,
} from "node:crypto"
import { Context, Data, Effect, Layer, Result } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Hex from "effect/encoding/Hex"

export class FleetRosterCryptoError extends Data.TaggedError(
  "FleetRosterCryptoError",
)<{
  readonly operation:
    | "derive_secret"
    | "export_private_key"
    | "export_public_key"
    | "generate_key_pair"
    | "import_public_key"
    | "import_private_key"
    | "sign"
  readonly cause: unknown
}> {}

export type FleetRosterCryptoRuntime = FleetEd25519VerifierRuntime & {
  readonly generateEd25519KeyPair: () => Effect.Effect<
    {
      readonly privateKeyPkcs8Base64Url: string
      readonly publicKey: CryptoKey
      readonly publicKeyMultibase: string
    },
    FleetRosterCryptoError
  >
  readonly deriveEd25519KeyPair: (seed: Uint8Array) => Effect.Effect<
    {
      readonly privateKeyPkcs8Base64Url: string
      readonly publicKeyMultibase: string
    },
    FleetRosterCryptoError
  >
  readonly importEd25519PublicKey: (
    publicKeyMultibase: string,
  ) => Effect.Effect<CryptoKey, FleetRosterCryptoError>
  readonly signEd25519: (input: {
    readonly payload: Uint8Array
    readonly privateKeyPkcs8Base64Url: string
  }) => Effect.Effect<string, FleetRosterCryptoError>
  readonly generateX25519KeyPair: () => Effect.Effect<
    {
      readonly privateKeyPkcs8Base64Url: string
      readonly publicKeySpkiBase64Url: string
    },
    FleetRosterCryptoError
  >
  readonly deriveX25519Secret: (input: {
    readonly privateKeyPkcs8Base64Url: string
    readonly publicKeySpkiBase64Url: string
    readonly salt: Uint8Array
    readonly info: Uint8Array
  }) => Effect.Effect<Uint8Array, FleetRosterCryptoError>
}

export class FleetRosterCrypto extends Context.Service<
  FleetRosterCrypto,
  FleetRosterCryptoRuntime
>()("@outer/distro/FleetRosterCrypto") {}

function decodeMultibaseBase64Url(value: string, prefix: string) {
  return value.startsWith(prefix)
    ? Result.getOrUndefined(Base64Url.decode(value.slice(prefix.length)))
    : undefined
}

const ED25519_PKCS8_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04,
  0x22, 0x04, 0x20,
])
const ED25519_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
])

function prefixed(prefix: Uint8Array, bytes: Uint8Array) {
  const joined = new Uint8Array(prefix.length + bytes.length)
  joined.set(prefix)
  joined.set(bytes, prefix.length)
  return joined
}

function cryptoBytes(bytes: Uint8Array) {
  return Uint8Array.from(bytes)
}

function operationError(
  operation: FleetEd25519VerifierError["operation"],
  cause: unknown,
) {
  return new FleetEd25519VerifierError({ operation, cause })
}

function ed25519Key<K extends { readonly asymmetricKeyType?: string }>(key: K) {
  if (key.asymmetricKeyType !== "ed25519")
    throw new Error(`The key is ${key.asymmetricKeyType}, not Ed25519.`)
  return key
}

function verifyEd25519Signature(input: {
  readonly payload: Uint8Array
  readonly publicKeyMultibase: string
  readonly signature: string
}) {
  const publicKeyBytes = decodeMultibaseBase64Url(input.publicKeyMultibase, "u")
  const signatureBytes = input.signature.startsWith("u")
    ? decodeMultibaseBase64Url(input.signature, "u")
    : decodeMultibaseBase64Url(input.signature, "ed25519:")
  if (publicKeyBytes === undefined || signatureBytes === undefined) {
    return Effect.succeed(false)
  }
  return Effect.try({
    try: () =>
      ed25519Key(
        createPublicKey({
          key: Buffer.from(publicKeyBytes),
          format: "der",
          type: "spki",
        }),
      ),
    catch: (cause) => operationError("import_public_key", cause),
  }).pipe(
    Effect.flatMap((publicKey) =>
      Effect.try({
        try: () => verifyBytes(null, input.payload, publicKey, signatureBytes),
        catch: (cause) => operationError("verify_signature", cause),
      }),
    ),
  )
}

function fleetEd25519VerifierLayer() {
  return Layer.effect(
    FleetEd25519Verifier,
    Effect.map(Crypto.Crypto, (crypto) =>
      FleetEd25519Verifier.of({
        sha256: (bytes) =>
          crypto.digest("SHA-256", bytes).pipe(
            Effect.map(
              (digest): `sha256:${string}` => `sha256:${Hex.encode(digest)}`,
            ),
            Effect.mapError((cause) => operationError("sha256", cause)),
          ),
        verifyEd25519: verifyEd25519Signature,
      }),
    ),
  )
}

function fleetRosterCryptoLayer(subtleCrypto: SubtleCrypto) {
  return Layer.effect(
    FleetRosterCrypto,
    Effect.gen(function* () {
      const crypto = yield* Crypto.Crypto
      const verifier = FleetEd25519Verifier.of({
        sha256: (bytes) =>
          crypto.digest("SHA-256", bytes).pipe(
            Effect.map(
              (digest): `sha256:${string}` => `sha256:${Hex.encode(digest)}`,
            ),
            Effect.mapError((cause) => operationError("sha256", cause)),
          ),
        verifyEd25519: verifyEd25519Signature,
      })
      return FleetRosterCrypto.of({
        ...verifier,
        generateEd25519KeyPair: () =>
          Effect.tryPromise({
            try: async () => {
              const pair = await subtleCrypto.generateKey(
                { name: "Ed25519" },
                true,
                ["sign", "verify"],
              )
              if (!("privateKey" in pair)) {
                return Promise.reject(
                  new FleetRosterCryptoError({
                    operation: "generate_key_pair",
                    cause: pair,
                  }),
                )
              }
              const publicKeyBytes = await subtleCrypto.exportKey(
                "spki",
                pair.publicKey,
              )
              const privateKeyBytes = await subtleCrypto.exportKey(
                "pkcs8",
                pair.privateKey,
              )
              return {
                privateKeyPkcs8Base64Url: Base64Url.encode(
                  new Uint8Array(privateKeyBytes),
                ),
                publicKey: pair.publicKey,
                publicKeyMultibase: `u${Base64Url.encode(
                  new Uint8Array(publicKeyBytes),
                )}`,
              }
            },
            catch: (cause) =>
              new FleetRosterCryptoError({
                operation: "generate_key_pair",
                cause,
              }),
          }),
        deriveEd25519KeyPair: (seed) =>
          Effect.gen(function* () {
            if (seed.length !== 32)
              return yield* Effect.fail(
                new FleetRosterCryptoError({
                  operation: "generate_key_pair",
                  cause: "An Ed25519 seed is exactly 32 bytes.",
                }),
              )
            const pkcs8 = prefixed(ED25519_PKCS8_PREFIX, seed)
            const jwk = yield* Effect.tryPromise({
              try: async () =>
                subtleCrypto.exportKey(
                  "jwk",
                  await subtleCrypto.importKey(
                    "pkcs8",
                    cryptoBytes(pkcs8),
                    { name: "Ed25519" },
                    true,
                    ["sign"],
                  ),
                ),
              catch: (cause) =>
                new FleetRosterCryptoError({
                  operation: "export_public_key",
                  cause,
                }),
            })
            const publicKey =
              jwk.x === undefined
                ? undefined
                : Result.getOrUndefined(Base64Url.decode(jwk.x))
            if (publicKey === undefined || publicKey.length !== 32)
              return yield* Effect.fail(
                new FleetRosterCryptoError({
                  operation: "export_public_key",
                  cause: "The derived Ed25519 key has no public half.",
                }),
              )
            return {
              privateKeyPkcs8Base64Url: Base64Url.encode(pkcs8),
              publicKeyMultibase: `u${Base64Url.encode(
                prefixed(ED25519_SPKI_PREFIX, publicKey),
              )}`,
            }
          }),
        importEd25519PublicKey: (publicKeyMultibase) => {
          const bytes = decodeMultibaseBase64Url(publicKeyMultibase, "u")
          if (bytes === undefined) {
            return Effect.fail(
              new FleetRosterCryptoError({
                operation: "import_public_key",
                cause: publicKeyMultibase,
              }),
            )
          }
          return Effect.tryPromise({
            try: () =>
              subtleCrypto.importKey(
                "spki",
                cryptoBytes(bytes),
                { name: "Ed25519" },
                false,
                ["verify"],
              ),
            catch: (cause) =>
              new FleetRosterCryptoError({
                operation: "import_public_key",
                cause,
              }),
          })
        },
        signEd25519: ({ payload, privateKeyPkcs8Base64Url }) =>
          Effect.gen(function* () {
            const privateKeyBytes = yield* Effect.fromResult(
              Base64Url.decode(privateKeyPkcs8Base64Url),
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new FleetRosterCryptoError({
                    operation: "import_private_key",
                    cause,
                  }),
              ),
            )
            const privateKey = yield* Effect.try({
              try: () =>
                ed25519Key(
                  createPrivateKey({
                    key: Buffer.from(privateKeyBytes),
                    format: "der",
                    type: "pkcs8",
                  }),
                ),
              catch: (cause) =>
                new FleetRosterCryptoError({
                  operation: "import_private_key",
                  cause,
                }),
            })
            const signature = yield* Effect.try({
              try: () => signBytes(null, payload, privateKey),
              catch: (cause) =>
                new FleetRosterCryptoError({ operation: "sign", cause }),
            })
            return `u${Base64Url.encode(new Uint8Array(signature))}`
          }),
        generateX25519KeyPair: () =>
          Effect.tryPromise({
            try: async () => {
              const pair = await subtleCrypto.generateKey(
                { name: "X25519" },
                true,
                ["deriveBits"],
              )
              if (!("privateKey" in pair))
                return Promise.reject(
                  new FleetRosterCryptoError({
                    operation: "generate_key_pair",
                    cause: pair,
                  }),
                )
              return {
                privateKeyPkcs8Base64Url: Base64Url.encode(
                  new Uint8Array(
                    await subtleCrypto.exportKey("pkcs8", pair.privateKey),
                  ),
                ),
                publicKeySpkiBase64Url: Base64Url.encode(
                  new Uint8Array(
                    await subtleCrypto.exportKey("spki", pair.publicKey),
                  ),
                ),
              }
            },
            catch: (cause) =>
              new FleetRosterCryptoError({
                operation: "generate_key_pair",
                cause,
              }),
          }),
        deriveX25519Secret: (input) =>
          Effect.gen(function* () {
            const decode = (value: string) =>
              Effect.fromResult(Base64Url.decode(value)).pipe(
                Effect.mapError(
                  (cause) =>
                    new FleetRosterCryptoError({
                      operation: "derive_secret",
                      cause,
                    }),
                ),
              )
            const privateKeyBytes = yield* decode(
              input.privateKeyPkcs8Base64Url,
            )
            const publicKeyBytes = yield* decode(input.publicKeySpkiBase64Url)
            return yield* Effect.tryPromise({
              try: async () => {
                const privateKey = await subtleCrypto.importKey(
                  "pkcs8",
                  cryptoBytes(privateKeyBytes),
                  { name: "X25519" },
                  false,
                  ["deriveBits"],
                )
                const publicKey = await subtleCrypto.importKey(
                  "spki",
                  cryptoBytes(publicKeyBytes),
                  { name: "X25519" },
                  false,
                  [],
                )
                const shared = await subtleCrypto.deriveBits(
                  { name: "X25519", public: publicKey },
                  privateKey,
                  256,
                )
                const material = await subtleCrypto.importKey(
                  "raw",
                  shared,
                  "HKDF",
                  false,
                  ["deriveBits"],
                )
                return new Uint8Array(
                  await subtleCrypto.deriveBits(
                    {
                      name: "HKDF",
                      hash: "SHA-256",
                      salt: cryptoBytes(input.salt),
                      info: cryptoBytes(input.info),
                    },
                    material,
                    256,
                  ),
                )
              },
              catch: (cause) =>
                new FleetRosterCryptoError({
                  operation: "derive_secret",
                  cause,
                }),
            })
          }),
      })
    }),
  )
}

export function fleetCryptoLayers(subtleCrypto: SubtleCrypto) {
  return Layer.merge(
    fleetEd25519VerifierLayer(),
    fleetRosterCryptoLayer(subtleCrypto),
  )
}
