import { Context, Effect } from "effect"
import * as SecureRandom from "effect/crypto/SecureRandom"
import * as PlatformError from "effect/PlatformError"

export type DigestAlgorithm = "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512"

export interface Crypto {
  readonly randomBytes: (
    size: number,
  ) => Effect.Effect<Uint8Array, PlatformError.PlatformError>
  readonly digest: (
    algorithm: DigestAlgorithm,
    data: Uint8Array,
  ) => Effect.Effect<Uint8Array, PlatformError.PlatformError>
  readonly randomInt: Effect.Effect<number>
  readonly randomIntBetween: (
    min: number,
    max: number,
    options?: { readonly halfOpen?: boolean | undefined },
  ) => Effect.Effect<number>
  readonly randomUUIDv4: Effect.Effect<string, PlatformError.PlatformError>
  readonly randomUUIDv7: Effect.Effect<string, PlatformError.PlatformError>
}

export const Crypto = Context.Service<Crypto>("@outer/utils/Crypto")

export const make = (source: {
  readonly randomBytes: (size: number) => Uint8Array
  readonly digest: (
    algorithm: DigestAlgorithm,
    data: Uint8Array,
  ) => Effect.Effect<Uint8Array, PlatformError.PlatformError>
}): Crypto => {
  const random = SecureRandom.make(source.randomBytes)
  return Crypto.of({
    randomBytes: (size) =>
      Number.isSafeInteger(size) && size >= 0
        ? random.randomBytes(size)
        : Effect.fail(
            PlatformError.badArgument({
              module: "Crypto",
              method: "randomBytes",
              description: "size must be a non-negative safe integer",
            }),
          ),
    digest: source.digest,
    randomInt: random.intBetween(
      Number.MIN_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
    ),
    randomIntBetween: random.intBetween,
    randomUUIDv4: random.uuidV4(),
    randomUUIDv7: random.uuidV7(),
  })
}
