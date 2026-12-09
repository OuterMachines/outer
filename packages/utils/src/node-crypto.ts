import { createHash, randomBytes } from "node:crypto"
import { Crypto, type DigestAlgorithm, make } from "@outer/utils/crypto"
import { Effect, Layer } from "effect"
import * as PlatformError from "effect/PlatformError"

const hashAlgorithms = {
  "SHA-1": "sha1",
  "SHA-256": "sha256",
  "SHA-384": "sha384",
  "SHA-512": "sha512",
} satisfies Record<DigestAlgorithm, string>

export const nodeCrypto = make({
  randomBytes: (size) => randomBytes(size),
  digest: (algorithm, data) =>
    Effect.try({
      try: () =>
        Uint8Array.from(
          createHash(hashAlgorithms[algorithm]).update(data).digest(),
        ),
      catch: (cause) =>
        PlatformError.systemError({
          module: "Crypto",
          method: "digest",
          _tag: "Unknown",
          description: "Could not compute digest",
          cause,
        }),
    }),
})

export const layer = Layer.succeed(Crypto, nodeCrypto)
