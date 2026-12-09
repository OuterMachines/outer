import { Effect, Predicate } from "effect"
import { FileSystem } from "effect/FileSystem"
import { StreamingHash } from "@outer/services/streaming-hash"

export {
  durableIdentityBase64Url,
  durableIdentityDigest,
  durableIdentityPathSegment,
} from "@outer/invocation-kernel/durable-identity"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const textEncoder = new TextEncoder()

function concatenateBytes(parts: ReadonlyArray<string | Uint8Array>) {
  const encoded = parts.map((part) =>
    Predicate.isString(part) ? textEncoder.encode(part) : part,
  )
  const length = encoded.reduce((total, part) => total + part.byteLength, 0)
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const part of encoded) {
    bytes.set(part, offset)
    offset += part.byteLength
  }
  return bytes
}

function digestHex(bytes: Uint8Array) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest("SHA-256", bytes)
    return Hex.encode(digest)
  })
}

export function sha256Hex(parts: ReadonlyArray<string | Uint8Array>) {
  return digestHex(concatenateBytes(parts))
}

export function sha256HexFile(input: {
  readonly filePath: string
  readonly buffer: Uint8Array
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const streamingHash = yield* StreamingHash
      const hash = yield* streamingHash.makeSha256
      const file = yield* fileSystem.open(input.filePath, { flag: "r" })
      for (;;) {
        const count = yield* file.read(input.buffer)
        if (count === 0) break
        yield* hash.update(input.buffer.subarray(0, count))
      }
      return Hex.encode(yield* hash.finalize)
    }),
  )
}
