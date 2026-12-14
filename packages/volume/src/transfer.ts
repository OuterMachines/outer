import { Effect } from "effect"
import { wireByteCount } from "#volume/bytes"
import {
  type ChunkStore,
  type StoredFile,
  type VerifiedPiece,
} from "#volume/chunks"
import { invalid, mismatch } from "#volume/error"
import { chunkCount, type Manifest } from "#volume/manifest"

export function transferChunks<E, R>(
  target: ChunkStore,
  entry: StoredFile,
  manifest: Manifest,
  input: {
    readonly start?: number
    readonly limit?: number
    readonly scan?: number
    readonly concurrency?: number
    readonly checkCapacity?: (bytes: number) => Effect.Effect<void, E, R>
    readonly verify: Effect.Effect<void, E, R>
    readonly fetch: (index: number) => Effect.Effect<VerifiedPiece, E, R>
  },
) {
  return Effect.gen(function* () {
    const count = chunkCount(manifest)
    const {
      start = 0,
      limit = Number.MAX_SAFE_INTEGER,
      scan = Number.MAX_SAFE_INTEGER,
      concurrency = 1,
    } = input
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(scan) ||
      !Number.isSafeInteger(limit) ||
      !Number.isSafeInteger(concurrency) ||
      concurrency < 1 ||
      concurrency > 4 ||
      start < 0 ||
      start > count ||
      limit < 1 ||
      scan < 1
    )
      return yield* Effect.fail(invalid())
    yield* input.verify
    let index = start,
      requested = 0,
      bytes = 0n
    const end = start + Math.min(count - start, scan)
    while (index < end && requested < limit) {
      const pending: number[] = []
      const window = Math.min(concurrency, limit - requested)
      while (index < end && pending.length < window) {
        const ready = yield* target.verifiedSpan(entry, manifest, index)
        if (ready) {
          index += Math.min(ready, end - index)
          continue
        }
        if (!(yield* target.available(entry, manifest, index)))
          pending.push(index)
        index++
      }
      if (!pending.length) break

      const pieces = yield* Effect.forEach(
        pending,
        (i) =>
          Effect.gen(function* () {
            yield* input.verify
            const piece = yield* input.fetch(i)
            return { index: i, data: piece.data, proof: piece.proof }
          }),
        { concurrency },
      )
      for (const piece of pieces) {
        const { data, proof } = piece
        yield* input.verify
        if (input.checkCapacity) yield* input.checkCapacity(data.byteLength)
        yield* target.put(entry, manifest, piece.index, data, proof)
        if (!(yield* target.available(entry, manifest, piece.index)))
          return yield* Effect.fail(mismatch())
        bytes += BigInt(data.length)
        requested++
      }
    }
    yield* input.verify
    return {
      nextIndex: index,
      complete: index === count,
      requested,
      bytes: wireByteCount(bytes),
    }
  })
}
