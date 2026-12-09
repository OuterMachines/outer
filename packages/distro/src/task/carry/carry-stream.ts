import { createHash } from "node:crypto"
import { TASK_CARRY_PIECE_BYTES } from "@outer/gate/contracts/task-carry"
import { Effect, FileSystem, Option } from "effect"

type FolderSwap = {
  readonly from: string
  readonly to: string
}

const swapperOf = (swap: FolderSwap) => {
  const needle = Buffer.from(swap.from)
  const replacement = Buffer.from(swap.to)
  let pending = Buffer.alloc(0)
  return {
    push: (chunk: Uint8Array) => {
      const buffer = Buffer.concat([pending, chunk])
      const out: Array<Buffer> = []
      let at = 0
      for (
        let found = buffer.indexOf(needle, at);
        found !== -1;
        found = buffer.indexOf(needle, at)
      ) {
        out.push(buffer.subarray(at, found), replacement)
        at = found + needle.byteLength
      }
      const keep = Math.max(at, buffer.byteLength - (needle.byteLength - 1))
      out.push(buffer.subarray(at, keep))
      pending = Buffer.from(buffer.subarray(keep))
      return Buffer.concat(out)
    },
    end: () => pending,
  }
}

export const digestOfPieces = (
  pieces: ReadonlyArray<{ readonly digest: string }>,
) => {
  const hash = createHash("sha256")
  for (const piece of pieces) hash.update(piece.digest)
  return hash.digest("hex")
}

export const streamPieces = <E, R>(input: {
  readonly file: string
  readonly swap: Option.Option<FolderSwap>
  readonly onPiece: (
    piece: Uint8Array,
    index: number,
  ) => Effect.Effect<void, E, R>
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const opened = yield* fileSystem.open(input.file)
      const swapper = Option.map(input.swap, swapperOf)
      let parts: Array<Uint8Array> = []
      let held = 0
      let size = 0
      let index = 0
      const emit = (piece: Uint8Array) =>
        Effect.gen(function* () {
          size += piece.byteLength
          yield* input.onPiece(piece, index)
          index += 1
        })
      const take = (bytes: Uint8Array) =>
        Effect.gen(function* () {
          if (bytes.byteLength === 0) return
          if (held === 0 && bytes.byteLength === TASK_CARRY_PIECE_BYTES) {
            yield* emit(bytes)
            return
          }
          parts.push(bytes)
          held += bytes.byteLength
          if (held < TASK_CARRY_PIECE_BYTES) return
          let joined = Buffer.concat(parts)
          while (joined.byteLength >= TASK_CARRY_PIECE_BYTES) {
            yield* emit(joined.subarray(0, TASK_CARRY_PIECE_BYTES))
            joined = joined.subarray(TASK_CARRY_PIECE_BYTES)
          }
          parts = joined.byteLength === 0 ? [] : [joined]
          held = joined.byteLength
        })
      for (;;) {
        const read = yield* opened.readAlloc(TASK_CARRY_PIECE_BYTES)
        if (Option.isNone(read)) break
        yield* take(
          Option.isSome(swapper) ? swapper.value.push(read.value) : read.value,
        )
      }
      if (Option.isSome(swapper)) yield* take(swapper.value.end())
      if (held > 0) yield* emit(Buffer.concat(parts))
      return { size, pieces: index }
    }),
  )

export const piecesOfBytes = (bytes: Uint8Array) => {
  const pieces: Array<Uint8Array> = []
  for (
    let offset = 0;
    offset < bytes.byteLength;
    offset += TASK_CARRY_PIECE_BYTES
  )
    pieces.push(bytes.subarray(offset, offset + TASK_CARRY_PIECE_BYTES))
  return pieces
}

export const pieceRanges = (size: number) => {
  const ranges: Array<{ readonly offset: number; readonly length: number }> = []
  for (let offset = 0; offset < size; offset += TASK_CARRY_PIECE_BYTES)
    ranges.push({
      offset,
      length: Math.min(TASK_CARRY_PIECE_BYTES, size - offset),
    })
  return ranges
}

export const digestOfFile = (file: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const opened = yield* fileSystem.open(file)
      const hash = createHash("sha256")
      let size = 0
      for (;;) {
        const read = yield* opened.readAlloc(TASK_CARRY_PIECE_BYTES)
        if (Option.isNone(read)) break
        size += read.value.byteLength
        hash.update(read.value)
      }
      return { size, digest: hash.digest("hex") }
    }),
  )

export const readRange = (file: string, offset: number, length: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const opened = yield* fileSystem.open(file)
      yield* opened.seek(BigInt(offset), "start")
      const parts: Array<Uint8Array> = []
      let held = 0
      while (held < length) {
        const read = yield* opened.readAlloc(length - held)
        if (Option.isNone(read)) break
        parts.push(read.value)
        held += read.value.byteLength
      }
      return new Uint8Array(Buffer.concat(parts))
    }),
  )
