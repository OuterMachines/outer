import { Effect, Schema } from "effect"
import { ByteCountSchema, byteCount, wireByteCount } from "#volume/bytes"
import {
  digest,
  digestSchema,
  invalid,
  mismatch,
  type VolumeError,
} from "#volume/error"

export const CHUNK_BYTES = 262144
const HEADER_CHUNKS = 2048
const FANOUT = 64
const tag = Schema.Struct({
  version: Schema.Literal(1),
  fanout: Schema.Literal(FANOUT),
  root: digestSchema,
})
const blockSchema = Schema.Array(digestSchema).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(FANOUT),
)
export type Proof = readonly (readonly string[])[]
export type Manifest = {
  readonly chunkBytes: typeof CHUNK_BYTES
  readonly bytes: number | string
  readonly chunks: readonly string[]
  readonly tree?: typeof tag.Type
}
export interface ProofStore {
  readonly read: (id: string) => Effect.Effect<string, VolumeError>
  readonly put: (id: string, data: string) => Effect.Effect<void, VolumeError>
}
export function needsManifestTree(bytes: Manifest["bytes"]): boolean {
  return byteCount(bytes) > BigInt(HEADER_CHUNKS) * BigInt(CHUNK_BYTES)
}
export function chunkCount(m: Manifest): number {
  return Number(
    (byteCount(m.bytes) + BigInt(CHUNK_BYTES) - 1n) / BigInt(CHUNK_BYTES),
  )
}
export function chunkLength(m: Manifest, index: number): number {
  if (!Number.isSafeInteger(index) || index < 0 || index >= chunkCount(m))
    return 0
  const rest = byteCount(m.bytes) - BigInt(index) * BigInt(CHUNK_BYTES)
  return rest < BigInt(CHUNK_BYTES) ? Number(rest) : CHUNK_BYTES
}
export const ManifestSchema = Schema.Struct({
  bytes: ByteCountSchema,
  chunkBytes: Schema.Literal(CHUNK_BYTES),
  chunks: Schema.Array(digestSchema).check(Schema.isMaxLength(HEADER_CHUNKS)),
  tree: Schema.optionalKey(tag),
}).check(
  Schema.makeFilter(
    (m) =>
      Number.isSafeInteger(chunkCount(m)) &&
      (m.tree === undefined
        ? chunkCount(m) === m.chunks.length
        : m.chunks.length === 0 && needsManifestTree(m.bytes)),
  ),
)
export const decodeManifest = (value: unknown) =>
  Schema.decodeUnknownEffect(ManifestSchema, { onExcessProperty: "error" })(
    value,
  ).pipe(Effect.mapError(() => invalid("Invalid volume manifest.")))
export const manifestText = (m: Manifest) => {
  const header = { bytes: m.bytes, chunkBytes: m.chunkBytes, chunks: m.chunks }
  return JSON.stringify(
    !m.tree
      ? header
      : {
          ...header,
          tree: {
            fanout: m.tree.fanout,
            root: m.tree.root,
            version: m.tree.version,
          },
        },
  )
}
export const manifestDigest = (m: Manifest) => digest(manifestText(m))
const pageDigest = (block: readonly string[]) => digest(JSON.stringify(block))
const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(blockSchema))

function pathFor(count: number, index: number) {
  const path: { length: number; slot: number }[] = []
  while (count > 1) {
    const slot = index % FANOUT
    path.push({ slot, length: Math.min(FANOUT, count - index + slot) })
    count = Math.ceil(count / FANOUT)
    index = Math.floor(index / FANOUT)
  }
  return path.reverse()
}
export function proofFor(store: ProofStore, m: Manifest, index: number) {
  return Effect.gen(function* () {
    if (!chunkLength(m, index)) return yield* Effect.fail(invalid())
    if (!m.tree) return undefined
    let id = m.tree.root
    const proof: (readonly string[])[] = []
    for (const step of pathFor(chunkCount(m), index)) {
      const page = yield* store.read(id)
      if (page.length > 5120 || digest(page) !== id)
        return yield* Effect.fail(mismatch())
      const block = yield* parse(page).pipe(Effect.mapError(() => mismatch()))
      if (block.length !== step.length || JSON.stringify(block) !== page)
        return yield* Effect.fail(mismatch())
      proof.push(block)
      id = block[step.slot]!
    }
    return proof
  })
}
export function pieceDigest(m: Manifest, index: number, proof?: Proof) {
  return Effect.gen(function* () {
    if (!chunkLength(m, index)) return yield* Effect.fail(invalid())
    if (!m.tree) {
      const expected = m.chunks[index]
      if (expected === undefined || proof !== undefined)
        return yield* Effect.fail(mismatch())
      return expected
    }
    const path = pathFor(chunkCount(m), index)
    if (!proof || path.length !== proof.length)
      return yield* Effect.fail(mismatch())
    let id = m.tree.root
    for (const [level, { slot, length }] of path.entries()) {
      const block = proof[level]!
      if (
        block.length !== length ||
        !Schema.is(blockSchema)(block) ||
        pageDigest(block) !== id
      )
        return yield* Effect.fail(mismatch())
      id = block[slot]!
    }
    return id
  })
}
export function verifyPiece(
  m: Manifest,
  index: number,
  data: Uint8Array,
  proof?: Proof,
) {
  return Effect.gen(function* () {
    const expected = yield* pieceDigest(m, index, proof)
    if (data.byteLength !== chunkLength(m, index) || digest(data) !== expected)
      return yield* Effect.fail(mismatch())
    return expected
  })
}
export function saveProof(store: ProofStore, proof: Proof) {
  return Effect.forEach(
    proof,
    (block) => store.put(pageDigest(block), JSON.stringify(block)),
    { discard: true },
  )
}
export function makeManifestBuilder(store: ProofStore) {
  let count = 0
  let bytes = 0n
  let finished = false
  let short = false
  const chunks: string[] = []
  const pending: string[][] = []
  function push(level: number, id: string): Effect.Effect<void, VolumeError> {
    return Effect.gen(function* () {
      const block = (pending[level] ??= [])
      block.push(id)
      if (block.length !== FANOUT) return
      const page = JSON.stringify(block)
      const parent = digest(page)
      yield* store.put(parent, page)
      pending[level] = []
      yield* push(level + 1, parent)
    })
  }
  const append = (data: Uint8Array) =>
    Effect.gen(function* () {
      if (
        finished ||
        short ||
        data.length < 1 ||
        data.length > CHUNK_BYTES ||
        count >= Number.MAX_SAFE_INTEGER
      )
        return yield* Effect.fail(
          invalid(
            "Append complete chunks in order and only a short final chunk.",
          ),
        )
      const id = digest(data)
      bytes += BigInt(data.length)
      short = data.length < CHUNK_BYTES
      count++
      if (count <= HEADER_CHUNKS) {
        chunks.push(id)
        return yield* Effect.void
      }
      if (count === HEADER_CHUNKS + 1) {
        for (const child of chunks) yield* push(0, child)
        chunks.length = 0
      }
      yield* push(0, id)
      return yield* Effect.void
    }).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          finished = true
        }),
      ),
    )
  const finish = (): Effect.Effect<Manifest, VolumeError> =>
    Effect.gen(function* () {
      if (finished) return yield* Effect.fail(invalid())
      finished = true
      const header = {
        bytes: wireByteCount(bytes),
        chunkBytes: CHUNK_BYTES,
        chunks,
      } as const
      if (count <= HEADER_CHUNKS) return header
      for (let level = 0; level < pending.length; level++) {
        const block = pending[level]!
        if (!block.length) continue
        if (level === pending.length - 1 && block.length === 1) {
          return {
            ...header,
            tree: { version: 1 as const, fanout: FANOUT, root: block[0]! },
          }
        }
        const page = JSON.stringify(block)
        const parent = digest(page)
        yield* store.put(parent, page)
        yield* push(level + 1, parent)
      }
      return yield* Effect.fail(mismatch())
    })
  return { append, finish }
}
