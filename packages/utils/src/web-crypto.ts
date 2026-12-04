import { ed25519 } from "@noble/curves/ed25519.js"
import { sha1 } from "@noble/hashes/legacy.js"
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js"
import * as Crypto from "@outer/utils/crypto"
import { Effect } from "effect"
import { systemError } from "effect/PlatformError"

type WebCryptoDigestSource = {
  readonly subtle?:
    | {
        readonly digest: (
          algorithm: string,
          bytes: Uint8Array<ArrayBuffer>,
        ) => Promise<ArrayBuffer>
      }
    | undefined
}

type WebCryptoSource = WebCryptoDigestSource & {
  readonly getRandomValues: (
    bytes: Uint8Array<ArrayBuffer>,
  ) => Uint8Array<ArrayBuffer>
}

const softwareDigests = {
  "SHA-1": sha1,
  "SHA-256": sha256,
  "SHA-384": sha384,
  "SHA-512": sha512,
} satisfies Record<Crypto.DigestAlgorithm, (bytes: Uint8Array) => Uint8Array>

export const webDigest = async (
  source: WebCryptoDigestSource,
  algorithm: Crypto.DigestAlgorithm,
  bytes: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> =>
  source.subtle === undefined
    ? Uint8Array.from(softwareDigests[algorithm](bytes))
    : new Uint8Array(
        await source.subtle.digest(algorithm, Uint8Array.from(bytes)),
      )

export const softwareEd25519Verify = (input: {
  readonly publicKey: Uint8Array
  readonly signature: Uint8Array
  readonly payload: Uint8Array
}): boolean =>
  ed25519.verify(input.signature, input.payload, input.publicKey, {
    zip215: false,
  })

export function makeWebCrypto(source: WebCryptoSource): Crypto.Crypto {
  return Crypto.make({
    randomBytes: (size) => {
      const bytes = new Uint8Array(size)
      for (let offset = 0; offset < bytes.byteLength; offset += 65_536) {
        source.getRandomValues(bytes.subarray(offset, offset + 65_536))
      }
      return bytes
    },
    digest: (algorithm, bytes) =>
      Effect.tryPromise({
        try: () => webDigest(source, algorithm, bytes),
        catch: (cause) =>
          systemError({
            module: "Crypto",
            method: "digest",
            _tag: "Unknown",
            description: "Web Crypto digest failed",
            cause,
          }),
      }),
  })
}
