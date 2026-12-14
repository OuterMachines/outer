import { Effect, FileSystem, Path, Schema, Stream } from "effect"
import { byteCount, type ByteCount } from "#volume/bytes"
import {
  invalid,
  isDigest,
  mismatch,
  missing,
  quota,
  storageError,
  type VolumeError,
} from "#volume/error"
import { blockAt, group, legacyPieces, segmentChecks } from "#volume/segments"
import { copyJournal } from "#volume/replication"
import { makeFiles, pageStore } from "#volume/files"
import {
  CHUNK_BYTES,
  ManifestSchema,
  chunkCount,
  chunkLength,
  decodeManifest,
  manifestDigest,
  manifestText,
  makeManifestBuilder,
  proofFor,
  saveProof,
  verifyPiece,
  type Manifest,
  type Proof,
} from "#volume/manifest"

export type StoredFile = {
  readonly commitId: string
  readonly bytes: ByteCount
  readonly manifestDigest: string
}
export type VerifiedPiece = {
  readonly data: Uint8Array
  readonly proof?: Proof
}
export type ChunkProgress = {
  readonly missing: readonly number[]
  readonly nextIndex?: number
}
const metadata = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ManifestSchema),
  { onExcessProperty: "error" },
)

const match = (entry: StoredFile, m: Manifest) =>
  entry.bytes === m.bytes && entry.manifestDigest === manifestDigest(m)

export function verifyManifest(entry: StoredFile, value: Manifest) {
  return Effect.gen(function* () {
    const manifest = yield* decodeManifest(value)
    if (!match(entry, manifest)) return yield* Effect.fail(mismatch())
    return manifest
  })
}

export const openChunkStore = (root: string) =>
  Effect.gen(function* () {
    const files = yield* makeFiles(root)
    const { fs, path, home } = files
    const directory = (e: StoredFile) =>
      isDigest(e.commitId) && isDigest(e.manifestDigest)
        ? Effect.succeed(
            path.join(
              home,
              e.commitId.slice(7) + "-" + e.manifestDigest.slice(7),
            ),
          )
        : Effect.fail(invalid())
    const proofs = (folder: string) =>
      pageStore(files, path.join(folder, "proofs"), 5120)
    const segments = segmentChecks(files, proofs)
    const writeBlock = (
      folder: string,
      index: number,
      data: Uint8Array,
      durable: boolean,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { file, position } = blockAt(files, folder, index)
          if (index < legacyPieces) {
            yield* files.write(file, data)
            return
          }
          const parent = path.dirname(file)
          yield* files.ensure(parent)
          const create = fs.open(file, {
            flag: "wx+",
            noFollow: true,
            mode: 0o600,
          })
          const update = fs.open(file, { flag: "r+", noFollow: true })
          const fresh = !(yield* fs.exists(file))
          const handle = yield* fresh
            ? create.pipe(
                Effect.catch((error) =>
                  error.reason._tag === "AlreadyExists"
                    ? update
                    : Effect.fail(error),
                ),
              )
            : update
          yield* handle.seek(position, "start")
          yield* handle.writeAll(data)
          if (durable) yield* handle.sync
          if (fresh) yield* files.syncDirectory(parent)
        }),
      ).pipe(Effect.mapError(storageError))
    const manifest = (entry: StoredFile) =>
      Effect.gen(function* () {
        const folder = yield* directory(entry)
        const text = yield* files.text(
          path.join(folder, "manifest"),
          CHUNK_BYTES,
        )
        const m = yield* metadata(text).pipe(Effect.mapError(() => mismatch()))
        if (!match(entry, m)) return yield* Effect.fail(mismatch())
        return m
      })
    const putManifest = (entry: StoredFile, m: Manifest) =>
      Effect.gen(function* () {
        const folder = yield* directory(entry)
        const decoded = yield* verifyManifest(entry, m)
        yield* files.write(path.join(folder, "manifest"), manifestText(decoded))
        return yield* Effect.void
      })
    const verified = (
      entry: StoredFile,
      m: Manifest,
      index: number,
    ): Effect.Effect<VerifiedPiece, VolumeError> =>
      Effect.gen(function* () {
        const size = chunkLength(m, index)
        if (!size || !match(entry, m)) return yield* Effect.fail(invalid())
        const folder = yield* directory(entry)
        const { file, position, limit } = blockAt(files, folder, index)
        const data = yield* files.read(
          file,
          index < legacyPieces ? size : limit,
          position,
          size,
        )
        const proof = yield* proofFor(proofs(folder), m, index)
        yield* verifyPiece(m, index, data, proof)
        return proof ? { data, proof } : { data }
      })
    const piece = (entry: StoredFile, m: Manifest, index: number) =>
      verified(entry, m, index).pipe(Effect.map((value) => value.data))
    const put = (
      entry: StoredFile,
      m: Manifest,
      index: number,
      data: Uint8Array,
      proof?: Proof,
    ) =>
      Effect.gen(function* () {
        if (!match(entry, m)) return yield* Effect.fail(mismatch())
        const folder = yield* directory(entry)
        if (data.byteLength > CHUNK_BYTES) return yield* Effect.fail(invalid())
        const owned = Uint8Array.from(data)
        const hash = yield* verifyPiece(m, index, owned, proof)
        if (proof) yield* saveProof(proofs(folder), proof)
        yield* writeBlock(folder, index, owned, true)
        if (
          m.tree &&
          ((index + 1) % group === 0 || index + 1 === chunkCount(m))
        )
          yield* segments.record(folder, m, index - (index % group))
        return hash
      })
    const available = (entry: StoredFile, m: Manifest, index: number) =>
      verified(entry, m, index).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          error.code === "missing" || error.code === "mismatch"
            ? Effect.succeed(false)
            : Effect.fail(error),
        ),
      )
    const verifiedSpan = (entry: StoredFile, m: Manifest, start: number) =>
      Effect.gen(function* () {
        if (!m.tree || start % group || !match(entry, m)) return 0
        const end = Math.min(start + group, chunkCount(m))
        if (start >= end || start < 0 || !Number.isSafeInteger(start)) return 0
        return (yield* segments.ready(yield* directory(entry), m, start))
          ? end - start
          : 0
      })
    const progress = (
      entry: StoredFile,
      m: Manifest,
      start = 0,
    ): Effect.Effect<ChunkProgress, VolumeError> =>
      Effect.gen(function* () {
        const count = chunkCount(m)
        if (
          !Number.isSafeInteger(start) ||
          start < 0 ||
          start > count ||
          !match(entry, m)
        )
          return yield* Effect.fail(invalid())
        const end = Math.min(start + legacyPieces, count)
        const missing: number[] = []
        for (let i = start; i < end; i++) {
          const ready = yield* verifiedSpan(entry, m, i)
          if (ready) i += ready - 1
          else if (!(yield* available(entry, m, i))) missing.push(i)
        }
        return end < count ? { missing, nextIndex: end } : { missing }
      })
    const check = (
      entry: StoredFile,
      m: Manifest,
      mode: "complete" | "batch" = "complete",
    ): Effect.Effect<ChunkProgress, VolumeError> =>
      Effect.gen(function* () {
        if (!m.tree) return yield* progress(entry, m)
        if (!match(entry, m)) return yield* Effect.fail(mismatch())
        const folder = yield* directory(entry)
        let verified = 0
        for (let start = 0; start < chunkCount(m); start += group) {
          if (yield* segments.ready(folder, m, start)) continue
          if (mode === "batch" && verified >= 4)
            return { missing: [], nextIndex: start }
          if (!(yield* segments.record(folder, m, start))) {
            const page = yield* progress(entry, m, start)
            if (page.missing.length) return page
            return yield* Effect.fail(mismatch())
          }
          verified++
        }
        return { missing: [] }
      })
    const confirm = (entry: StoredFile) =>
      Effect.gen(function* () {
        const progress = yield* check(entry, yield* manifest(entry))
        if (progress.missing.length || progress.nextIndex !== undefined)
          return yield* Effect.fail(missing())
        return yield* Effect.void
      })
    const discard = (entry: StoredFile) =>
      Effect.gen(function* () {
        const folder = yield* directory(entry)
        if (!(yield* fs.exists(folder))) return yield* Effect.void
        yield* files.safe(folder)
        yield* fs.remove(folder, { recursive: true, force: true })
        yield* files.syncDirectory(home)
        return yield* Effect.void
      }).pipe(Effect.mapError(storageError))
    const capture = <E, R>(
      commitId: string,
      chunks: Stream.Stream<Uint8Array, E, R>,
      maxBytes?: ByteCount,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          if (!isDigest(commitId)) return yield* Effect.fail(invalid())
          const temp = yield* fs
            .makeTempDirectoryScoped({ directory: home })
            .pipe(Effect.mapError(storageError))
          const builder = makeManifestBuilder(proofs(temp))
          const buffer = new Uint8Array(CHUNK_BYTES)
          const limit = maxBytes === undefined ? undefined : byteCount(maxBytes)
          let fill = 0,
            count = 0,
            total = 0n
          const flush = (final: boolean) =>
            Effect.gen(function* () {
              const data = buffer.subarray(0, fill)
              yield* builder.append(data)
              yield* writeBlock(
                temp,
                count,
                data,
                final || (count + 1) % group === 0,
              )
              count++
              fill = 0
            })
          yield* Stream.runForEach(chunks, (bytes) =>
            Effect.gen(function* () {
              total += BigInt(bytes.length)
              if (limit !== undefined && total > limit)
                return yield* Effect.fail(quota())
              let at = 0
              while (at < bytes.length) {
                if (fill === CHUNK_BYTES) yield* flush(false)
                const take = Math.min(CHUNK_BYTES - fill, bytes.length - at)
                buffer.set(bytes.subarray(at, at + take), fill)
                fill += take
                at += take
              }
              return yield* Effect.void
            }),
          )
          if (fill) yield* flush(true)
          const m = yield* builder.finish()
          const entry = {
            commitId,
            manifestDigest: manifestDigest(m),
            bytes: m.bytes,
          }
          const target = yield* directory(entry)
          yield* files.write(path.join(temp, "manifest"), manifestText(m))
          yield* files.syncDirectory(temp)
          const published = yield* Effect.result(fs.rename(temp, target))
          if (published._tag === "Failure") {
            const existing = yield* Effect.result(manifest(entry))
            if (existing._tag === "Failure")
              return yield* Effect.fail(storageError(published.failure))
            if ((yield* check(entry, m)).missing.length)
              return yield* Effect.fail(mismatch())
          }
          yield* files.syncDirectory(home)
          return entry
        }),
      )
    const stream = (
      entry: StoredFile,
      range?: { readonly offset: ByteCount; readonly length: ByteCount },
    ) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const m = yield* manifest(entry)
          const start = range ? byteCount(range.offset) : 0n
          const end = range
            ? start + byteCount(range.length)
            : byteCount(entry.bytes)
          if (end > byteCount(entry.bytes)) return yield* Effect.fail(invalid())
          const first = Number(start / BigInt(CHUNK_BYTES))
          const last = Number(
            (end + BigInt(CHUNK_BYTES) - 1n) / BigInt(CHUNK_BYTES),
          )
          if (start === end) return Stream.empty
          return Stream.range(first, last - 1, 1).pipe(
            Stream.mapEffect((index) =>
              Effect.gen(function* () {
                const data = yield* piece(entry, m, index)
                const at = BigInt(index) * BigInt(CHUNK_BYTES)
                const lower = start > at ? Number(start - at) : 0
                const upper =
                  end < at + BigInt(data.length)
                    ? Number(end - at)
                    : data.length
                if (lower >= upper) return yield* Effect.fail(missing())
                return data.subarray(lower, upper)
              }),
            ),
          )
        }),
      )
    return {
      ...copyJournal(files),
      manifest,
      putManifest,
      verified,
      piece,
      put,
      available,
      verifiedSpan,
      progress,
      check,
      confirm,
      discard,
      capture,
      stream,
    }
  })
export type ChunkStore = Effect.Success<ReturnType<typeof openChunkStore>>
export type ChunkStoreContext = FileSystem.FileSystem | Path.Path
