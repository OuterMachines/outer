import { Effect, Predicate } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Hex from "effect/encoding/Hex"

const textEncoder = new TextEncoder()

function digest(input: string | Uint8Array) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    return yield* crypto.digest(
      "SHA-256",
      Predicate.isString(input) ? textEncoder.encode(input) : input,
    )
  })
}

export function sha256Hex(input: string | Uint8Array) {
  return digest(input).pipe(Effect.map(Hex.encode))
}

export function sha256Base64Url(input: string | Uint8Array) {
  return digest(input).pipe(Effect.map(Base64Url.encode))
}
