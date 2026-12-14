import { lstat } from "node:fs/promises"
import { Effect } from "effect"
import { digest, mismatch, storageError, type VolumeError } from "#volume/error"
import { type makeFiles } from "#volume/files"
import {
  CHUNK_BYTES,
  chunkLength,
  chunkCount,
  proofFor,
  type Manifest,
  type ProofStore,
} from "#volume/manifest"

type Files = Effect.Success<ReturnType<typeof makeFiles>>
export const legacyPieces = 2048
export const group = 128
export function blockAt(files: Files, folder: string, index: number) {
  if (index < legacyPieces)
    return {
      file: files.path.join(folder, String(index)),
      position: 0n,
      limit: CHUNK_BYTES,
    }
  const segment = Math.floor(index / group)
  return {
    file: files.path.join(
      folder,
      "blocks",
      String(Math.floor(segment / 1024)),
      String(segment),
    ),
    position: BigInt(index % group) * BigInt(CHUNK_BYTES),
    limit: CHUNK_BYTES * group,
  }
}
const reusable = <A>(operation: Effect.Effect<A, VolumeError>) =>
  operation.pipe(
    Effect.catch((error) =>
      error.code === "missing" || error.code === "mismatch"
        ? Effect.succeed(false as const)
        : Effect.fail(error),
    ),
  )

export function segmentChecks(
  files: Files,
  proofs: (folder: string) => ProofStore,
) {
  const signature = (folder: string, m: Manifest, first: number, end: number) =>
    Effect.gen(function* () {
      if (!m.tree || first % group !== 0 || end <= first)
        return yield* Effect.fail(mismatch())
      const separate = first < legacyPieces
      const stamps = yield* Effect.forEach(
        Array.from({ length: separate ? end - first : 1 }, (_, i) => first + i),
        (index) =>
          Effect.gen(function* () {
            const { file } = blockAt(files, folder, index)
            yield* files.safe(file)
            const info = yield* Effect.tryPromise({
              try: () => lstat(file, { bigint: true }),
              catch: storageError,
            })
            const expected = separate
              ? chunkLength(m, index)
              : (end - first - 1) * CHUNK_BYTES + chunkLength(m, end - 1)
            if (
              !info.isFile() ||
              info.size !== BigInt(expected) ||
              info.nlink !== 1n
            )
              return yield* Effect.fail(mismatch())
            return [
              info.dev,
              info.ino,
              info.size,
              info.mtimeNs,
              info.ctimeNs,
            ].join(":")
          }),
        { concurrency: 4 },
      )
      return digest(JSON.stringify([m.tree.root, m.bytes, first, stamps]))
    })
  const validate = (
    folder: string,
    m: Manifest,
    first: number,
    record: boolean,
  ) =>
    reusable(
      Effect.gen(function* () {
        if (!m.tree || first % group !== 0) return false
        const limit = Math.min(first + group, chunkCount(m))
        const path = files.path.join(
          folder,
          "verified",
          String(Math.floor(first / group)),
        )
        const expected = record ? undefined : yield* files.text(path, 80)
        const stamp = yield* signature(folder, m, first, limit)
        if (!record && stamp !== expected) return false
        const store = proofs(folder)
        for (let offset = first; offset < limit; ) {
          const proof = yield* proofFor(store, m, offset)
          const leaf = proof?.at(-1)
          if (!leaf || !leaf.length || offset + leaf.length > limit)
            return yield* Effect.fail(mismatch())
          if (record) {
            const at = offset
            yield* Effect.forEach(
              leaf,
              (hash, i) =>
                Effect.gen(function* () {
                  const index = at + i
                  const { file, position, limit } = blockAt(
                    files,
                    folder,
                    index,
                  )
                  const bytes = yield* files.read(
                    file,
                    limit,
                    position,
                    chunkLength(m, index),
                  )
                  if (digest(bytes) !== hash)
                    return yield* Effect.fail(mismatch())
                  return yield* Effect.void
                }),
              { concurrency: 4, discard: true },
            )
          }
          offset += leaf.length
        }
        if (record) {
          if ((yield* signature(folder, m, first, limit)) !== stamp)
            return false
          yield* files.write(path, stamp)
        }
        return true
      }),
    )
  return {
    ready: (folder: string, m: Manifest, first: number) =>
      validate(folder, m, first, false),
    record: (folder: string, m: Manifest, first: number) =>
      validate(folder, m, first, true),
  }
}
