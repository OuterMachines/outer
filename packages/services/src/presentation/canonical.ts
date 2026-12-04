import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import type { PlatformError } from "effect/PlatformError"
import { Effect, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const textEncoder = new TextEncoder()

export const PresentationCanonicalValueSchema = Schema.Unknown
export type PresentationCanonicalValue = Schema.Schema.Type<
  typeof PresentationCanonicalValueSchema
>

export const canonicalPresentationJson = sharedCanonicalJson

export function presentationContentAddress(
  value: PresentationCanonicalValue,
): Effect.Effect<`sha256:${string}`, PlatformError, Crypto.Crypto> {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      textEncoder.encode(canonicalPresentationJson(value)),
    )
    return `sha256:${Hex.encode(digest)}` as const
  })
}
