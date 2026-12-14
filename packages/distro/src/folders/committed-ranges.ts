import {
  SpaceFolderError,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
import {
  VOLUME_CHUNK_BYTES,
  type VolumeManifest,
} from "@outer/gate/contracts/volume"
import {
  byteCount,
  makeManifestBuilder,
  proofFor,
  verifyPiece,
  type ProofStore,
  type ByteCount,
  type VolumeError,
} from "@outermachines/volume"
import type { FolderContentStore } from "@outer/services/folder-content"
import {
  nodeStreamingHashLayer,
  StreamingHash,
} from "@outer/services/streaming-hash"
import { Effect } from "effect"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import * as Hex from "effect/encoding/Hex"

export function selectedBytes<R>(
  size: ByteCount,
  range: { readonly offset: ByteCount; readonly length: ByteCount },
  read: (index: number) => Effect.Effect<Uint8Array, SpaceResourceFailure, R>,
) {
  return Effect.gen(function* () {
    const start = byteCount(range.offset)
    const count = byteCount(range.length)
    const end = start + count
    if (end > byteCount(size) || count > 4194304n)
      return yield* Effect.fail<SpaceResourceFailure>({
        _tag: "SpaceResourceFailure",
        code: "invalid_request",
        next: "correct",
        message:
          "Select a verified interval within this file, up to 4 MiB per request.",
      })
    const data = new Uint8Array(Number(count))
    if (!count) return data
    const unit = BigInt(VOLUME_CHUNK_BYTES)
    for (let at = (start / unit) * unit; at < end; at += unit) {
      const i = Number(at / unit)
      if (!Number.isSafeInteger(i))
        return yield* Effect.fail<SpaceResourceFailure>({
          _tag: "SpaceResourceFailure",
          code: "invalid_request",
          next: "correct",
          message: "Select an addressable chunk.",
        })
      const chunk = yield* read(i)
      const lower = start > at ? Number(start - at) : 0
      const upper = end < at + unit ? Number(end - at) : VOLUME_CHUNK_BYTES
      if (upper > chunk.byteLength)
        return yield* Effect.fail<SpaceResourceFailure>({
          _tag: "SpaceResourceFailure",
          code: "identity_mismatch",
          next: "stop",
          message: "The selected chunk is incomplete.",
        })
      data.set(
        chunk.subarray(lower, upper),
        at > start ? Number(at - start) : 0,
      )
    }
    return data
  })
}

export function makeCommittedRanges(
  content: FolderContentStore,
  ensure: (
    version: SpaceFolderVersion,
    digest: string,
    bytes: number,
  ) => Effect.Effect<void, SpaceFolderError>,
  pages: Effect.Effect<ProofStore, VolumeError>,
) {
  const verified = new Map<string, VolumeManifest>()
  const preparing = makeKeyedPermits()
  return (
    version: SpaceFolderVersion,
    contentDigest: string,
    bytes: number,
    index?: number,
  ) =>
    Effect.gen(function* () {
      const invalid = new SpaceFolderError({
        code: "provider_unavailable",
        folderId: version.ref.folderId,
        message:
          "The requested range could not be verified against the committed file.",
      })
      if (
        !Number.isSafeInteger(bytes) ||
        bytes < 0 ||
        (index !== undefined &&
          (!Number.isSafeInteger(index) ||
            index < 0 ||
            index >= Math.ceil(bytes / VOLUME_CHUNK_BYTES)))
      )
        return yield* Effect.fail(invalid)
      const store = yield* pages
      const chunk = (i: number) =>
        Effect.gen(function* () {
          const offset = i * VOLUME_CHUNK_BYTES
          const maxBytes = Math.min(VOLUME_CHUNK_BYTES, bytes - offset)
          const data = yield* content.readChunk({
            contentDigest,
            offset,
            maxBytes,
          })
          if (data.byteLength !== maxBytes) return yield* Effect.fail(invalid)
          return data
        })
      const manifest = yield* preparing.withPermit(
        contentDigest,
        Effect.gen(function* () {
          yield* ensure(version, contentDigest, bytes)
          const known = verified.get(contentDigest)
          if (known) return known
          const hasher = yield* (yield* StreamingHash).makeSha256
          const builder = makeManifestBuilder(store)
          for (let i = 0; i < Math.ceil(bytes / VOLUME_CHUNK_BYTES); i++) {
            const data = yield* chunk(i)
            yield* hasher.update(data)
            yield* builder.append(data)
          }
          if (
            "sha256:" + Hex.encode(yield* hasher.finalize) !== contentDigest ||
            (yield* content.readChunk({
              contentDigest,
              offset: bytes,
              maxBytes: 1,
            })).length
          )
            return yield* Effect.fail(invalid)
          const manifest = yield* builder.finish()
          if (verified.size >= 32) {
            const oldest = verified.keys().next()
            if (!oldest.done) verified.delete(oldest.value)
          }
          verified.set(contentDigest, manifest)
          return manifest
        }),
      )
      if (manifest.bytes !== bytes) return yield* Effect.fail(invalid)
      if (index === undefined) return { manifest }
      const { data, proof } = yield* Effect.gen(function* () {
        const data = yield* chunk(index)
        const proof = yield* proofFor(store, manifest, index)
        yield* verifyPiece(manifest, index, data, proof)
        return { data, proof }
      }).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (verified.get(contentDigest) === manifest)
              verified.delete(contentDigest)
          }),
        ),
      )
      return { index, data, proof }
    }).pipe(
      Effect.scoped,
      Effect.provide(nodeStreamingHashLayer),
      Effect.mapError(
        (cause) =>
          new SpaceFolderError({
            code: "provider_unavailable",
            folderId: version.ref.folderId,
            message: "Committed content is unavailable.",
            cause,
          }),
      ),
    )
}
