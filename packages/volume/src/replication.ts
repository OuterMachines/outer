import { Effect, Schema } from "effect"
import { type Entry } from "#volume/catalog"
import { byteCount, wireByteCount, type ByteCount } from "#volume/bytes"
import {
  digest,
  digestSchema,
  invalid,
  mismatch,
  type VolumeError,
  storageError,
} from "#volume/error"

import type { Manifest } from "#volume/manifest"
import type { ChunkStore, VerifiedPiece } from "#volume/chunks"
import { transferChunks } from "#volume/transfer"
import { changeWriter, type Writer } from "#volume/writer"
import type { makeFiles } from "#volume/files"

export type ReplicaCursor = { readonly entry: number; readonly chunk: number }
export function advanceReplica<E, R>(plan: {
  readonly cursor?: ReplicaCursor
  readonly limit: number
  readonly page: (
    start: number,
    limit: number,
  ) => Effect.Effect<{ entries: readonly Entry[]; total: number }, E, R>
  readonly transfer: (
    entry: Entry,
    start: number,
    limit: number,
  ) => Effect.Effect<
    {
      nextIndex: number
      complete: boolean
      requested: number
      bytes: ByteCount
    },
    E,
    R
  >
}) {
  return Effect.gen(function* () {
    const { limit, cursor = { entry: 0, chunk: 0 } } = plan
    if (
      ![limit, cursor.entry, cursor.chunk].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      limit < 1
    )
      return yield* Effect.fail(invalid())
    let offset = cursor.entry,
      chunk = cursor.chunk,
      requested = 0,
      bytes = 0n
    const result = (complete: boolean) => ({
      complete,
      requested,
      bytes: wireByteCount(bytes),
      cursor: { entry: offset, chunk },
    })
    for (;;) {
      const page = yield* plan.page(offset, 32)
      if (offset > page.total || (offset < page.total && !page.entries.length))
        return yield* Effect.fail(mismatch())
      for (const entry of page.entries) {
        if (entry.status === "published") {
          if (requested === limit) return result(false)
          const next = yield* plan.transfer(entry, chunk, limit - requested)
          bytes += byteCount(next.bytes)
          requested += next.requested
          if (!next.complete) {
            chunk = next.nextIndex
            return result(false)
          }
        }
        chunk = 0
        offset++
      }
      if (offset === page.total) return result(true)
    }
  })
}

const cursorSchema = Schema.Struct({
  basis: digestSchema,
  entry: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  chunk: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(cursorSchema), {
  onExcessProperty: "error",
})
export function copyJournal(
  files: Effect.Success<ReturnType<typeof makeFiles>>,
) {
  const path = (id: string) =>
    files.path.join(files.home, "progress", digest(id).slice(7))
  const resume = (id: string, basis: string) =>
    Effect.gen(function* () {
      const record = yield* Effect.result(
        files.text(path(id), 256).pipe(Effect.flatMap(parse)),
      )
      if (record._tag === "Failure" || record.success.basis !== basis)
        return undefined
      return { entry: record.success.entry, chunk: record.success.chunk }
    })
  const remember = (
    id: string,
    basis: string,
    cursor: ReplicaCursor | undefined,
  ) =>
    Effect.gen(function* () {
      if (cursor === undefined) {
        const file = path(id)
        if (yield* files.fs.exists(file)) {
          yield* files.safe(file)
          yield* files.fs.remove(file, { force: true })
        }
      } else yield* files.write(path(id), JSON.stringify({ ...cursor, basis }))
    }).pipe(Effect.mapError(storageError))
  return { resume, remember }
}

type Revisions<E, R> = (
  offset: number,
  limit: number,
) => Effect.Effect<
  { readonly entries: readonly Entry[]; readonly total: number },
  E,
  R
>

export function verifyReplica<E, R>(page: Revisions<E, R>, chunks: ChunkStore) {
  return Effect.gen(function* () {
    let offset = 0
    for (;;) {
      const { entries, total } = yield* page(offset, 32)
      if (offset > total || (offset < total && !entries.length))
        return yield* Effect.fail(mismatch())
      for (const entry of entries)
        if (entry.status === "published") yield* chunks.confirm(entry)
      offset += entries.length
      if (offset >= total) return yield* Effect.void
    }
  })
}

export function receiveReplica<E, R, P, Q, F, T>(
  plan: {
    readonly writer: Writer
    readonly computerId: string
    readonly operationId: string
    readonly version: string
    readonly limit: number
    readonly chunks: ChunkStore
    readonly page: Revisions<E, R>
    readonly verify: Effect.Effect<void, P, Q>
  },
  source: {
    readonly computerId: string
    readonly describe: (entry: Entry) => Effect.Effect<Manifest, F, T>
    readonly fetch: (
      entry: Entry,
      manifest: Manifest,
      index: number,
    ) => Effect.Effect<VerifiedPiece, F, T>
  },
) {
  return Effect.gen(function* () {
    const {
      writer,
      computerId,
      operationId,
      version,
      limit,
      chunks,
      page,
      verify,
    } = plan
    const { move, moves } = yield* changeWriter(
      writer,
      operationId,
      computerId,
      "ready",
    )
    const active = writer.moves.find((item) => item.operationId === operationId)
    if (!active || move.source !== source.computerId)
      return yield* Effect.fail(mismatch())
    yield* verify
    const cursor = yield* chunks.resume(operationId, version)
    const result = yield* advanceReplica<E | P | F | VolumeError, R | Q | T>({
      cursor,
      limit,
      page,
      transfer: (entry, start, remaining) =>
        Effect.gen(function* () {
          const local = yield* Effect.result(chunks.manifest(entry))
          const manifest =
            local._tag === "Success"
              ? local.success
              : yield* source.describe(entry)
          if (local._tag === "Failure") {
            yield* verify
            yield* chunks.putManifest(entry, manifest)
          }
          return yield* transferChunks<P | F, Q | T>(chunks, entry, manifest, {
            start,
            limit: remaining,
            verify,
            fetch: (index) => source.fetch(entry, manifest, index),
          })
        }),
    })
    yield* verify
    yield* chunks.remember(
      operationId,
      version,
      result.complete ? undefined : result.cursor,
    )
    if (result.complete) yield* verifyReplica(page, chunks)
    yield* verify
    const ready = result.complete && active.state !== "ready"
    return {
      progress: result,
      move: ready ? move : active,
      moves: ready ? moves : undefined,
    }
  })
}
