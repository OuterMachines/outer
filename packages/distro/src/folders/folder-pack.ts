import {
  FOLDER_PACK_MAGIC,
  FOLDER_PACK_MAX_MANIFEST_BYTES,
  type FolderPackManifest,
  FolderPackManifestSchema,
} from "@outer/gate/contracts/folder-upload"
import { Data, Effect, FileSystem, Option, Path, Schema } from "effect"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"

const COPY_BYTES = 1024 * 1024
const LENGTH_DIGITS = 20
const FILE_MODE = 0o644
const EXECUTABLE_MODE = 0o755
const DIRECTORY_MODE = 0o755

export class FolderPackRefused extends Data.TaggedError("FolderPackRefused")<{
  readonly message: string
}> {}

const refused = (message: string) => new FolderPackRefused({ message })

export function folderUploadFolder(path: Path.Path, uploadId: string) {
  return path.join(outerRuntimeRoots(path).dataRoot, "folder-uploads", uploadId)
}

const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FolderPackManifestSchema),
)

function readExactly(file: FileSystem.File, length: number) {
  return Effect.gen(function* () {
    const bytes = new Uint8Array(length)
    let filled = 0
    while (filled < length) {
      const read = yield* file.read(bytes.subarray(filled))
      if (read === 0)
        return yield* refused("The upload ended before its folder did.")
      filled += read
    }
    return bytes
  })
}

function readManifest(file: FileSystem.File) {
  return Effect.gen(function* () {
    const decoder = new TextDecoder()
    const magic = decoder.decode(
      yield* readExactly(
        file,
        new TextEncoder().encode(FOLDER_PACK_MAGIC).byteLength,
      ),
    )
    if (magic !== FOLDER_PACK_MAGIC)
      return yield* refused(
        "The upload is not a folder sent from the Outer app.",
      )
    let digits = ""
    for (;;) {
      const [byte] = yield* readExactly(file, 1)
      if (byte === 0x0a) break
      if (
        byte === undefined ||
        byte < 0x30 ||
        byte > 0x39 ||
        digits.length >= LENGTH_DIGITS
      )
        return yield* refused("The upload's list of files is unreadable.")
      digits += String.fromCharCode(byte)
    }
    const manifestBytes = Number(digits)
    if (
      digits === "" ||
      !Number.isSafeInteger(manifestBytes) ||
      manifestBytes > FOLDER_PACK_MAX_MANIFEST_BYTES
    )
      return yield* refused(
        "The upload's list of files is too large or unreadable.",
      )
    const manifest = yield* decodeManifest(
      decoder.decode(yield* readExactly(file, manifestBytes)),
    ).pipe(
      Effect.mapError((cause) =>
        refused(`The upload's list of files was refused: ${cause.message}`),
      ),
    )
    return {
      manifest,
      contentOffset:
        new TextEncoder().encode(FOLDER_PACK_MAGIC).byteLength +
        digits.length +
        1 +
        manifestBytes,
    }
  })
}

function sameIgnoringCase(manifest: FolderPackManifest) {
  const seen = new Map<string, string>()
  for (const entry of manifest.entries) {
    const folded = entry.path.toLocaleLowerCase("en-US")
    const earlier = seen.get(folded)
    if (earlier !== undefined)
      return Option.some([earlier, entry.path] as const)
    seen.set(folded, entry.path)
  }
  return Option.none()
}

export function unpackFolderPack(input: {
  readonly pack: string
  readonly packBytes: number
  readonly target: string
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = yield* fileSystem.open(input.pack, { flag: "r" })
      const { manifest, contentOffset } = yield* readManifest(file)
      const contentBytes = manifest.entries.reduce(
        (total, entry) => total + (entry.kind === "file" ? entry.size : 0),
        0,
      )
      if (contentOffset + contentBytes !== input.packBytes)
        return yield* refused(
          "The upload's files do not add up to what was sent.",
        )
      const clash = sameIgnoringCase(manifest)
      if (Option.isSome(clash))
        return yield* refused(
          `The upload holds ${clash.value[0]} and ${clash.value[1]}, whose names differ only in case.`,
        )
      yield* fileSystem.remove(input.target, { recursive: true, force: true })
      yield* fileSystem.makeDirectory(input.target, {
        recursive: true,
        mode: DIRECTORY_MODE,
      })
      const buffer = new Uint8Array(COPY_BYTES)
      for (const entry of manifest.entries) {
        const destination = path.join(input.target, ...entry.path.split("/"))
        if (entry.kind === "directory") {
          yield* fileSystem.makeDirectory(destination, {
            recursive: true,
            mode: DIRECTORY_MODE,
          })
          continue
        }
        yield* fileSystem.makeDirectory(path.dirname(destination), {
          recursive: true,
          mode: DIRECTORY_MODE,
        })
        const mode = entry.executable ? EXECUTABLE_MODE : FILE_MODE
        yield* Effect.scoped(
          Effect.gen(function* () {
            const written = yield* fileSystem.open(destination, {
              flag: "wx",
              mode,
            })
            let remaining = entry.size
            while (remaining > 0) {
              const piece = buffer.subarray(0, Math.min(COPY_BYTES, remaining))
              const read = yield* file.read(piece)
              if (read === 0)
                return yield* refused("The upload ended before its folder did.")
              yield* written.writeAll(piece.subarray(0, read))
              remaining -= read
            }
            return yield* Effect.void
          }),
        )
        yield* fileSystem.chmod(destination, mode)
      }
      return {
        files: manifest.entries.filter((entry) => entry.kind === "file").length,
        folders: manifest.entries.filter((entry) => entry.kind === "directory")
          .length,
        bytes: contentBytes,
      }
    }),
  ).pipe(
    Effect.catchTag("PlatformError", (cause) =>
      Effect.fail(
        refused(`The upload's files could not be written: ${cause.message}`),
      ),
    ),
  )
}
