import { open, type FileHandle } from "node:fs/promises"
import { Effect } from "effect"

const BLOCK_BYTES = 64 * 1024
const zeroBlock = new Uint8Array(BLOCK_BYTES)

function isAllZero(block: Uint8Array) {
  return Buffer.compare(block, zeroBlock.subarray(0, block.byteLength)) === 0
}

function writeAt(handle: FileHandle, block: Uint8Array, position: number) {
  return Effect.gen(function* () {
    let written = 0
    while (written < block.byteLength) {
      const { bytesWritten } = yield* Effect.tryPromise(() =>
        handle.write(
          block,
          written,
          block.byteLength - written,
          position + written,
        ),
      )
      if (bytesWritten === 0)
        return yield* Effect.fail(new Error("A write wrote no bytes."))
      written += bytesWritten
    }
    return yield* Effect.void
  })
}

export function openSparseFile(path: string, mode: number) {
  return Effect.acquireRelease(
    Effect.tryPromise(() => open(path, "wx", mode)),
    (handle) =>
      Effect.promise(() => handle.close()).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("A sparse file's handle did not close.", { cause }),
        ),
      ),
  ).pipe(
    Effect.map((handle) => {
      let length = 0
      return {
        write: (bytes: Uint8Array) =>
          Effect.gen(function* () {
            for (let at = 0; at < bytes.byteLength; at += BLOCK_BYTES) {
              const block = bytes.subarray(at, at + BLOCK_BYTES)
              if (!isAllZero(block)) yield* writeAt(handle, block, length + at)
            }
            length += bytes.byteLength
          }),
        finish: Effect.tryPromise(async () => {
          await handle.truncate(length)
          await handle.sync()
        }),
      }
    }),
  )
}
