import { isLinuxTargetExecutable } from "@outer/services/runtime-executable/runtime-target"
import { Effect, FileSystem } from "effect"
import { StreamingHash } from "@outer/services/streaming-hash"
import * as Hex from "effect/encoding/Hex"

const readPrefix = (file: FileSystem.File, length: number) =>
  Effect.gen(function* () {
    yield* file.seek(BigInt(0), "start")
    const bytes = new Uint8Array(length)
    let offset = 0
    while (offset < length) {
      const count = yield* file.read(bytes.subarray(offset))
      if (count === 0) break
      offset += count
    }
    return bytes.subarray(0, offset)
  })

const readMuslPrefix = (file: FileSystem.File, byteCount: number) =>
  Effect.gen(function* () {
    const header = yield* readPrefix(file, 64)
    if (header.byteLength < 64) return header
    const view = new DataView(header.buffer, header.byteOffset, 64)
    const offset = view.getBigUint64(32, true)
    const size = view.getUint16(54, true)
    const count = view.getUint16(56, true)
    const end = offset + BigInt(size * count)
    if (size < 56 || end > BigInt(byteCount)) return header
    const table = yield* readPrefix(file, Math.max(64, Number(end)))
    if (table.byteLength < Number(end)) return table
    const entries = new DataView(
      table.buffer,
      table.byteOffset,
      table.byteLength,
    )
    for (let index = 0; index < count; index += 1) {
      const entry = Number(offset) + index * size
      if (entries.getUint32(entry, true) !== 3) continue
      const start = entries.getBigUint64(entry + 8, true)
      const length = entries.getBigUint64(entry + 32, true)
      if (start + length > BigInt(byteCount) || length > 128n || length < 1n)
        return table
      return yield* readPrefix(
        file,
        Math.max(table.byteLength, Number(start + length)),
      )
    }
    return table
  })

export const verifyRuntimeTargetExecutableBytes = (input: {
  readonly executablePath: string
  readonly byteCount: number
  readonly sha256: string
  readonly linuxTarget: {
    readonly architecture: "arm64" | "x64"
    readonly compatibilityTier: string
  } | null
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* fs.open(input.executablePath, { flag: "r" })
      const info = yield* file.stat
      if (info.type !== "File" || Number(info.size) !== input.byteCount)
        return yield* Effect.fail(
          new Error("The runtime target executable byte count changed."),
        )
      if (
        input.linuxTarget !== null &&
        !isLinuxTargetExecutable({
          bytes: yield* readMuslPrefix(file, input.byteCount),
          architecture: input.linuxTarget.architecture,
          compatibilityTier: input.linuxTarget.compatibilityTier,
        })
      )
        return yield* Effect.fail(
          new Error(
            input.linuxTarget.compatibilityTier === "musl"
              ? "The runtime target executable has no matching Linux musl loader binding."
              : "The runtime target executable has no matching Linux glibc loader binding.",
          ),
        )
      yield* file.seek(BigInt(0), "start")
      const hashing = yield* StreamingHash
      const hash = yield* hashing.makeSha256
      const buffer = new Uint8Array(1024 * 1024)
      let byteCount = 0
      for (;;) {
        const count = yield* file.read(buffer)
        if (count === 0) break
        byteCount += count
        if (byteCount > input.byteCount)
          return yield* Effect.fail(
            new Error("The runtime target executable byte count changed."),
          )
        yield* hash.update(buffer.subarray(0, count))
      }
      if (
        byteCount !== input.byteCount ||
        `sha256:${Hex.encode(yield* hash.finalize)}` !== input.sha256
      )
        return yield* Effect.fail(
          new Error(
            "The runtime target executable does not match its released bytes.",
          ),
        )
      return yield* Effect.void
    }),
  )
