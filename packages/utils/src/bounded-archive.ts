import { Cause, Data, Effect, Exit, Fiber, Ref, type Scope } from "effect"

export type BoundedArchiveFile = {
  readonly path: string
  readonly bytes: Uint8Array
  readonly executable: boolean
}

export class BoundedArchiveError extends Data.TaggedError(
  "BoundedArchiveError",
)<{
  readonly code: "invalid_archive" | "integrity_failed" | "unsupported_archive"
  readonly message: string
  readonly cause?: unknown
}> {}

function archiveError(
  code: BoundedArchiveError["code"],
  message: string,
  cause?: unknown,
) {
  return new BoundedArchiveError({ code, message, cause })
}

function checkedPath(
  value: string,
): Effect.Effect<string, BoundedArchiveError> {
  const normalized = value.replace(/\\/gu, "/")
  if (
    normalized !== value ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//u.test(normalized) ||
    normalized.includes("\0") ||
    normalized
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  ) {
    return Effect.fail(
      archiveError(
        "invalid_archive",
        `Archive path ${JSON.stringify(value)} escapes or is not canonical.`,
      ),
    )
  }
  return Effect.succeed(normalized)
}

function registerArchivePath(
  seen: Map<string, boolean>,
  seenCaseFolded: Map<string, string>,
  value: string,
  directory = false,
) {
  return checkedPath(value).pipe(
    Effect.flatMap((path) => {
      const parts = path.split("/")
      const prefixes = parts.map((_, index) =>
        parts.slice(0, index + 1).join("/"),
      )
      const collision = prefixes.some((prefix, index) => {
        const previous = seenCaseFolded.get(prefix.toLocaleLowerCase("en-US"))
        return (
          (previous !== undefined && previous !== prefix) ||
          (index < prefixes.length - 1 && seen.get(prefix) === false)
        )
      })
      if (
        seen.has(path) ||
        collision ||
        (!directory && seenCaseFolded.has(path.toLocaleLowerCase("en-US")))
      ) {
        return Effect.fail(
          archiveError(
            "invalid_archive",
            `Archive repeats, case-collides, or conflicts with an ancestor at ${JSON.stringify(path)}.`,
          ),
        )
      }
      seen.set(path, directory)
      for (const prefix of prefixes)
        seenCaseFolded.set(prefix.toLocaleLowerCase("en-US"), prefix)
      return Effect.succeed(path)
    }),
  )
}

function decodeUtf8(
  bytes: Uint8Array,
  label: string,
): Effect.Effect<string, BoundedArchiveError> {
  return Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    catch: (cause) =>
      archiveError(
        "invalid_archive",
        `${label} is not canonical UTF-8.`,
        cause,
      ),
  })
}

function readTarOctal(bytes: Uint8Array, offset: number, length: number) {
  const source = new TextDecoder()
    .decode(bytes.subarray(offset, offset + length))
    .replace(/\0.*$/u, "")
    .trim()
  if (!/^[0-7]*$/u.test(source)) return null
  return source === "" ? 0 : Number.parseInt(source, 8)
}

function stripArchiveRoot(path: string, root: string | null) {
  const prefix = `${root}/`
  return root !== null && path.startsWith(prefix)
    ? path.slice(prefix.length)
    : path
}

function extractTar(
  bytes: Uint8Array,
  input: {
    readonly stripRoot: string | null
    readonly maximumFiles: number
    readonly include: ReadonlySet<string> | null
  },
) {
  return Effect.gen(function* () {
    if (bytes.byteLength % 512 !== 0) {
      return yield* Effect.fail(
        archiveError(
          "invalid_archive",
          "Tar archive ends with an incomplete record.",
        ),
      )
    }
    const files: BoundedArchiveFile[] = []
    const seen = new Map<string, boolean>()
    const seenCaseFolded = new Map<string, string>()
    let rootDirectorySeen = false
    let offset = 0
    while (offset + 512 <= bytes.byteLength) {
      const header = bytes.subarray(offset, offset + 512)
      if (header.every((byte) => byte === 0)) {
        if (
          offset + 1_024 > bytes.byteLength ||
          !bytes.subarray(offset).every((byte) => byte === 0)
        ) {
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Tar end records are incomplete or contain a nonzero tail.",
            ),
          )
        }
        return files
      }
      const name = yield* decodeUtf8(header.subarray(0, 100), "Tar path")
      const prefix = yield* decodeUtf8(
        header.subarray(345, 500),
        "Tar path prefix",
      )
      const trimmedName = name.replace(/\0.*$/u, "")
      const trimmedPrefix = prefix.replace(/\0.*$/u, "")
      const rawPath = trimmedPrefix
        ? `${trimmedPrefix}/${trimmedName}`
        : trimmedName
      const size = readTarOctal(header, 124, 12)
      const mode = readTarOctal(header, 100, 8)
      const storedChecksum = readTarOctal(header, 148, 8)
      if (size === null || mode === null || storedChecksum === null) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Tar header contains invalid octal fields.",
          ),
        )
      }
      if ((mode & 0o7000) !== 0) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Tar entry has forbidden privileged mode bits.",
          ),
        )
      }
      let checksum = 0
      for (let index = 0; index < header.byteLength; index += 1) {
        checksum += index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0)
      }
      if (checksum !== storedChecksum) {
        return yield* Effect.fail(
          archiveError("integrity_failed", "Tar header checksum is invalid."),
        )
      }
      const type = String.fromCharCode(header[156] ?? 0)
      const contentsStart = offset + 512
      const contentsEnd = contentsStart + size
      const paddedEnd = contentsStart + Math.ceil(size / 512) * 512
      if (paddedEnd > bytes.byteLength) {
        return yield* Effect.fail(
          archiveError("invalid_archive", "Tar entry exceeds archive bounds."),
        )
      }
      if (!bytes.subarray(contentsEnd, paddedEnd).every((byte) => byte === 0)) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Tar entry contains nonzero payload padding.",
          ),
        )
      }
      const rootedPath = rawPath.startsWith("./") ? rawPath.slice(2) : rawPath
      if (type === "0" || type === "\0") {
        const candidatePath = stripArchiveRoot(rootedPath, input.stripRoot)
        const path = yield* registerArchivePath(
          seen,
          seenCaseFolded,
          candidatePath,
        )
        if (input.include !== null && !input.include.has(path)) {
          offset = paddedEnd
          continue
        }
        if (files.length >= input.maximumFiles) {
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Archive exceeds its bounded file count.",
            ),
          )
        }
        files.push({
          path,
          bytes: bytes.slice(contentsStart, contentsEnd),
          executable: (mode & 0o111) !== 0,
        })
      } else if (type === "5") {
        if (size !== 0) {
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Tar directory contains forbidden payload bytes.",
            ),
          )
        }
        if (rawPath === "." || rawPath === "./") {
          if (rootDirectorySeen) {
            return yield* Effect.fail(
              archiveError(
                "invalid_archive",
                "Tar archive repeats its root directory.",
              ),
            )
          }
          rootDirectorySeen = true
          offset = paddedEnd
          continue
        }
        const directory = rootedPath.replace(/\/$/u, "")
        if (!(input.stripRoot !== null && directory === input.stripRoot)) {
          yield* registerArchivePath(
            seen,
            seenCaseFolded,
            stripArchiveRoot(directory, input.stripRoot),
            true,
          )
        }
      } else {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            `Tar entry ${JSON.stringify(rawPath)} has forbidden type ${JSON.stringify(type)}.`,
          ),
        )
      }
      offset = paddedEnd
    }
    return yield* Effect.fail(
      archiveError(
        "invalid_archive",
        "Tar archive is missing its complete end records.",
      ),
    )
  })
}

const ARCHIVE_CHUNK_BYTES = 1024 * 1024
const ZIP_END_SEARCH_BYTES = 65_557

export type BoundedArchiveReadAt<E, R> = (
  offset: number,
  length: number,
) => Effect.Effect<Uint8Array, E, R>

type ZipMember = {
  readonly path: string
  readonly compression: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly dataStart: number
  readonly executable: boolean
}

function inMemoryReadAt(bytes: Uint8Array): BoundedArchiveReadAt<never, never> {
  return (offset, length) =>
    Effect.succeed(bytes.subarray(offset, offset + length))
}

function rangeChunks<E, R>(
  readAt: BoundedArchiveReadAt<E, R>,
  start: number,
  length: number,
): ByteSource<E, R> {
  let offset = 0
  return Effect.suspend(() => {
    if (offset >= length) return Effect.succeed(null)
    const size = Math.min(ARCHIVE_CHUNK_BYTES, length - offset)
    const at = start + offset
    offset += size
    return readAt(at, size)
  })
}

function findZipEnd(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let offset = bytes.byteLength - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) return offset
  }
  return null
}

const ZIP_CENTRAL_DIRECTORY_MAXIMUM_BYTES = 16 * 1024 * 1024

function readExactAt<E, R>(
  readAt: BoundedArchiveReadAt<E, R>,
  offset: number,
  length: number,
  label: string,
) {
  return readAt(offset, length).pipe(
    Effect.flatMap((chunk) =>
      chunk.byteLength === length
        ? Effect.succeed(chunk)
        : Effect.fail(
            archiveError(
              "invalid_archive",
              `${label} is truncated (${chunk.byteLength} of ${length} bytes).`,
            ),
          ),
    ),
  )
}

function zipMembers<E, R>(input: {
  readonly byteLength: number
  readonly readAt: BoundedArchiveReadAt<E, R>
  readonly maximumFiles: number
  readonly maximumExpandedBytes: number
  readonly include: ReadonlySet<string> | null
}) {
  return Effect.gen(function* () {
    const tailLength = Math.min(input.byteLength, ZIP_END_SEARCH_BYTES)
    const tailStart = input.byteLength - tailLength
    const tail = yield* readExactAt(
      input.readAt,
      tailStart,
      tailLength,
      "Zip end record",
    )
    const tailEnd = findZipEnd(tail)
    if (tailEnd === null) {
      return yield* Effect.fail(
        archiveError("invalid_archive", "Zip end record is missing."),
      )
    }
    const endOffset = tailStart + tailEnd
    const end = new DataView(
      tail.buffer,
      tail.byteOffset + tailEnd,
      tail.byteLength - tailEnd,
    )
    if (end.getUint16(4, true) !== 0 || end.getUint16(6, true) !== 0) {
      return yield* Effect.fail(
        archiveError(
          "unsupported_archive",
          "Multi-disk zip archives are forbidden.",
        ),
      )
    }
    const entries = end.getUint16(10, true)
    const centralSize = end.getUint32(12, true)
    const centralStart = end.getUint32(16, true)
    const maxCentralBytes = Math.min(
      ZIP_CENTRAL_DIRECTORY_MAXIMUM_BYTES,
      Math.max(input.maximumExpandedBytes, 65_536),
    )
    if (
      centralSize > maxCentralBytes ||
      centralStart + centralSize !== endOffset ||
      end.getUint16(8, true) !== entries ||
      endOffset + 22 + end.getUint16(20, true) !== input.byteLength
    ) {
      return yield* Effect.fail(
        archiveError(
          "invalid_archive",
          "Zip central directory exceeds configured bounds.",
        ),
      )
    }
    const central = yield* readExactAt(
      input.readAt,
      centralStart,
      centralSize,
      "Zip central directory",
    )
    const view = new DataView(
      central.buffer,
      central.byteOffset,
      central.byteLength,
    )
    const members: ZipMember[] = []
    let expandedBytes = 0
    let centralOffset = 0
    const seen = new Map<string, boolean>()
    const seenCaseFolded = new Map<string, string>()
    for (let index = 0; index < entries; index += 1) {
      if (
        centralOffset + 46 > centralSize ||
        view.getUint32(centralOffset, true) !== 0x02014b50
      ) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Zip central directory is malformed.",
          ),
        )
      }
      const flags = view.getUint16(centralOffset + 8, true)
      const compression = view.getUint16(centralOffset + 10, true)
      const compressedSize = view.getUint32(centralOffset + 20, true)
      const uncompressedSize = view.getUint32(centralOffset + 24, true)
      const nameLength = view.getUint16(centralOffset + 28, true)
      const extraLength = view.getUint16(centralOffset + 30, true)
      const commentLength = view.getUint16(centralOffset + 32, true)
      const externalAttributes = view.getUint32(centralOffset + 38, true)
      const localOffset = view.getUint32(centralOffset + 42, true)
      const nameStart = centralOffset + 46
      const nameEnd = nameStart + nameLength
      const nextCentral = nameEnd + extraLength + commentLength
      if (nextCentral > centralSize || (flags & 0x1) !== 0) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Encrypted or truncated zip entries are forbidden.",
          ),
        )
      }
      const rawName = yield* decodeUtf8(
        central.subarray(nameStart, nameEnd),
        "Zip entry path",
      )
      const unixMode = externalAttributes >>> 16
      const fileType = unixMode & 0o170000
      const isDirectory = rawName.endsWith("/") || fileType === 0o040000
      if (
        (unixMode & 0o7000) !== 0 ||
        (fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000)
      ) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            `Zip entry ${JSON.stringify(rawName)} is not a regular file.`,
          ),
        )
      }
      if (localOffset + 30 > centralStart) {
        return yield* Effect.fail(
          archiveError("invalid_archive", "Zip local header is malformed."),
        )
      }
      const header = yield* readExactAt(
        input.readAt,
        localOffset,
        30,
        "Zip local header",
      )
      const local = new DataView(
        header.buffer,
        header.byteOffset,
        header.byteLength,
      )
      if (local.getUint32(0, true) !== 0x04034b50) {
        return yield* Effect.fail(
          archiveError("invalid_archive", "Zip local header is malformed."),
        )
      }
      const localNameLength = local.getUint16(26, true)
      const localExtraLength = local.getUint16(28, true)
      const dataStart = localOffset + 30 + localNameLength + localExtraLength
      if (dataStart + compressedSize > centralStart) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Zip entry exceeds its local archive bounds.",
          ),
        )
      }
      const localName = yield* decodeUtf8(
        yield* readExactAt(
          input.readAt,
          localOffset + 30,
          localNameLength,
          "Zip local entry path",
        ),
        "Zip local entry path",
      )
      const localCompressedSize = local.getUint32(18, true)
      const localUncompressedSize = local.getUint32(22, true)
      const dataDescriptor = (flags & 0x8) !== 0
      if (
        localName !== rawName ||
        local.getUint16(6, true) !== flags ||
        local.getUint16(8, true) !== compression ||
        (localCompressedSize !== compressedSize &&
          !(dataDescriptor && localCompressedSize === 0)) ||
        (localUncompressedSize !== uncompressedSize &&
          !(dataDescriptor && localUncompressedSize === 0))
      ) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Zip local header disagrees with its central directory.",
          ),
        )
      }
      if (isDirectory) {
        if (compressedSize !== 0 || uncompressedSize !== 0) {
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Zip directory contains forbidden payload bytes.",
            ),
          )
        }
        yield* registerArchivePath(
          seen,
          seenCaseFolded,
          rawName.replace(/\/$/u, ""),
          true,
        )
      } else if (
        input.include !== null &&
        !input.include.has(
          yield* registerArchivePath(seen, seenCaseFolded, rawName),
        )
      ) {
        centralOffset = nextCentral
        continue
      } else {
        if (members.length >= input.maximumFiles) {
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Archive exceeds its bounded file count.",
            ),
          )
        }
        if (uncompressedSize > input.maximumExpandedBytes - expandedBytes) {
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Zip archive exceeds its expansion bound.",
            ),
          )
        }
        const path =
          input.include === null
            ? yield* registerArchivePath(seen, seenCaseFolded, rawName)
            : yield* checkedPath(rawName)
        if (compression === 0 && compressedSize !== uncompressedSize) {
          return yield* Effect.fail(
            archiveError(
              "integrity_failed",
              `Zip entry ${JSON.stringify(path)} has a mismatched stored size.`,
            ),
          )
        }
        expandedBytes += uncompressedSize
        members.push({
          path,
          compression,
          compressedSize,
          uncompressedSize,
          dataStart,
          executable: (unixMode & 0o111) !== 0,
        })
      }
      centralOffset = nextCentral
    }
    if (centralOffset !== centralSize) {
      return yield* Effect.fail(
        archiveError(
          "invalid_archive",
          "Zip central directory entry count is incomplete.",
        ),
      )
    }
    return members
  })
}

function inflateZipMember<E, R, E2, R2>(
  readAt: BoundedArchiveReadAt<E, R>,
  member: ZipMember,
  write: (bytes: Uint8Array) => Effect.Effect<void, E2, R2>,
): Effect.Effect<void, E | E2 | BoundedArchiveError, R | R2> {
  return Effect.scoped(
    Effect.gen(function* () {
      const undecodable = (cause: unknown) =>
        archiveError(
          "unsupported_archive",
          `Zip entry ${JSON.stringify(member.path)} could not be decoded.`,
          cause,
        )
      const stored = rangeChunks(
        readAt,
        member.dataStart,
        member.compressedSize,
      )
      const read: ByteSource<E | BoundedArchiveError, R> =
        member.compression === 0
          ? stored
          : member.compression === 8
            ? yield* decompressedByteSource("deflate-raw", stored, undecodable)
            : yield* Effect.fail(
                undecodable(
                  new Error(
                    `Unsupported compression method ${member.compression}.`,
                  ),
                ),
              )
      let produced = 0
      for (;;) {
        const chunk = yield* read
        if (chunk === null) break
        produced += chunk.byteLength
        if (produced > member.uncompressedSize)
          return yield* Effect.fail(
            undecodable(
              new RangeError(
                `Output exceeds the declared ${member.uncompressedSize} bytes.`,
              ),
            ),
          )
        yield* write(chunk)
      }
      if (produced !== member.uncompressedSize) {
        return yield* Effect.fail(
          archiveError(
            "integrity_failed",
            `Zip entry ${JSON.stringify(member.path)} has a mismatched expanded size.`,
          ),
        )
      }
      return yield* Effect.void
    }),
  )
}

function extractZip(
  bytes: Uint8Array,
  maximumFiles: number,
  maximumExpandedBytes: number,
  include: ReadonlySet<string> | null,
) {
  return Effect.gen(function* () {
    const readAt = inMemoryReadAt(bytes)
    const members = yield* zipMembers({
      byteLength: bytes.byteLength,
      readAt,
      maximumFiles,
      maximumExpandedBytes,
      include,
    })
    const result: BoundedArchiveFile[] = []
    for (const member of members) {
      const contents = new Uint8Array(member.uncompressedSize)
      let filled = 0
      yield* inflateZipMember(readAt, member, (chunk) =>
        Effect.sync(() => {
          contents.set(chunk, filled)
          filled += chunk.byteLength
        }),
      )
      result.push({
        path: member.path,
        bytes: contents,
        executable: member.executable,
      })
    }
    return result
  })
}

function gunzipBounded(bytes: Uint8Array, maximumExpandedBytes: number) {
  return Effect.scoped(
    Effect.gen(function* () {
      const outOfBounds = (cause?: unknown) =>
        archiveError(
          "invalid_archive",
          "Gzip runtime-pack source could not be decoded within bounds.",
          cause,
        )
      const read = yield* decompressedByteSource(
        "gzip",
        rangeChunks(inMemoryReadAt(bytes), 0, bytes.byteLength),
        outOfBounds,
      )
      const chunks: Uint8Array[] = []
      let total = 0
      for (;;) {
        const chunk = yield* read
        if (chunk === null) break
        total += chunk.byteLength
        if (total > maximumExpandedBytes)
          return yield* Effect.fail(outOfBounds())
        chunks.push(chunk)
      }
      const plain = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        plain.set(chunk, offset)
        offset += chunk.byteLength
      }
      return plain
    }),
  )
}

export function extractBoundedZipMembers<E, R>(input: {
  readonly byteLength: number
  readonly readAt: BoundedArchiveReadAt<E, R>
  readonly include: ReadonlySet<string>
  readonly maximumExpandedBytes: number
  readonly maximumStoredBytes: number
  readonly sink: BoundedArchiveMemberSink<E, R>
}): Effect.Effect<
  ReadonlyArray<BoundedArchiveMember>,
  E | BoundedArchiveError,
  R
> {
  return Effect.gen(function* () {
    const members = yield* zipMembers({
      byteLength: input.byteLength,
      readAt: input.readAt,
      maximumFiles: input.include.size,
      maximumExpandedBytes: input.maximumExpandedBytes,
      include: input.include,
    })
    const extracted: BoundedArchiveMember[] = []
    const seen = new Set<string>()
    let storedBytes = 0
    for (const member of members) {
      if (member.uncompressedSize > input.maximumStoredBytes - storedBytes)
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Runtime-pack archive members exceed their storage bound.",
          ),
        )
      storedBytes += member.uncompressedSize
      seen.add(member.path)
      yield* Effect.scoped(
        Effect.gen(function* () {
          const writer = yield* input.sink.open({
            archivePath: member.path,
            bytes: member.uncompressedSize,
          })
          yield* inflateZipMember(input.readAt, member, writer.write)
          yield* writer.close
        }),
      )
      extracted.push({
        archivePath: member.path,
        bytes: member.uncompressedSize,
      })
    }
    const missing = [...input.include].filter((path) => !seen.has(path))
    if (missing.length > 0)
      return yield* Effect.fail(
        archiveError(
          "integrity_failed",
          `Archive is missing declared member ${JSON.stringify(missing.sort()[0])}.`,
        ),
      )
    return extracted
  })
}

export function decodeBoundedArchive(input: {
  readonly bytes: Uint8Array
  readonly mediaType:
    | "application/gzip"
    | "application/x-tar"
    | "application/zip"
  readonly stripRoot: string | null
  readonly maximumExpandedBytes: number
  readonly maximumFiles: number
  readonly include?: ReadonlySet<string>
}) {
  const include = input.include ?? null
  if (input.mediaType === "application/zip") {
    return extractZip(
      input.bytes,
      input.maximumFiles,
      input.maximumExpandedBytes,
      include,
    )
  }
  const tarBytes: Effect.Effect<Uint8Array, BoundedArchiveError> =
    input.mediaType === "application/gzip"
      ? gunzipBounded(input.bytes, input.maximumExpandedBytes)
      : Effect.succeed(new Uint8Array(input.bytes))
  return tarBytes.pipe(
    Effect.flatMap((bytes) => {
      if (bytes.byteLength > input.maximumExpandedBytes) {
        return Effect.fail(
          archiveError(
            "invalid_archive",
            "Runtime-pack archive exceeds its expansion bound.",
          ),
        )
      }
      return extractTar(bytes, {
        stripRoot: input.stripRoot,
        maximumFiles: input.maximumFiles,
        include,
      })
    }),
  )
}

export type BoundedArchiveMember = {
  readonly archivePath: string
  readonly bytes: number
}

export type BoundedArchiveMemberWriter<E, R> = {
  readonly write: (bytes: Uint8Array) => Effect.Effect<void, E, R>
  readonly close: Effect.Effect<void, E, R>
}

export type BoundedArchiveMemberSink<E, R> = {
  readonly open: (
    member: BoundedArchiveMember,
  ) => Effect.Effect<BoundedArchiveMemberWriter<E, R>, E, R | Scope.Scope>
}

type ByteSource<E, R> = Effect.Effect<Uint8Array | null, E, R>

const TAR_BLOCK_BYTES = 512
const TAR_METADATA_MAXIMUM_BYTES = 64 * 1024

function decompressedByteSource<E, R>(
  format: "gzip" | "deflate-raw",
  read: ByteSource<E, R>,
  undecodable: (cause: unknown) => BoundedArchiveError,
): Effect.Effect<
  ByteSource<E | BoundedArchiveError, never>,
  never,
  R | Scope.Scope
> {
  return Effect.gen(function* () {
    const decompression = new DecompressionStream(format)
    const writer = decompression.writable.getWriter()
    const reader = decompression.readable.getReader()
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        reader.cancel().catch(() => undefined)
        writer.abort().catch(() => undefined)
      }),
    )
    const pump = yield* Effect.forkScoped(
      Effect.gen(function* () {
        for (;;) {
          const chunk = yield* read
          if (chunk === null) {
            yield* Effect.promise(() => writer.close().catch(() => undefined))
            return
          }
          yield* Effect.promise(() =>
            writer.write(chunk.slice()).catch(() => undefined),
          )
        }
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? Effect.sync(() => {
                writer.abort().catch(() => undefined)
              })
            : Effect.void,
        ),
      ),
    )
    return Effect.tryPromise({
      try: () => reader.read(),
      catch: (cause) => cause,
    }).pipe(
      Effect.matchEffect({
        onSuccess: (result) =>
          Effect.succeed(result.done ? null : result.value),
        onFailure: (cause) =>
          Fiber.interrupt(pump).pipe(
            Effect.andThen(Fiber.await(pump)),
            Effect.flatMap(
              (exit): Effect.Effect<never, E | BoundedArchiveError> =>
                Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                  ? Effect.failCause(exit.cause)
                  : Effect.fail(undecodable(cause)),
            ),
          ),
      }),
    )
  })
}

export function gunzipByteSource<E, R>(read: ByteSource<E, R>) {
  return decompressedByteSource("gzip", read, (cause) =>
    archiveError("invalid_archive", "The gzip stream is not valid.", cause),
  )
}

function tarByteReader<E, R>(
  read: ByteSource<E, R>,
  maximumExpandedBytes: number,
) {
  return Effect.gen(function* () {
    const pending = yield* Ref.make<{
      readonly buffer: Uint8Array
      readonly ended: boolean
      readonly expandedBytes: number
    }>({ buffer: new Uint8Array(0), ended: false, expandedBytes: 0 })
    const fill: Effect.Effect<boolean, E | BoundedArchiveError, R> = Effect.gen(
      function* () {
        const state = yield* Ref.get(pending)
        if (state.ended) return false
        const chunk = yield* read
        if (chunk === null) {
          yield* Ref.set(pending, { ...state, ended: true })
          return false
        }
        const expandedBytes = state.expandedBytes + chunk.byteLength
        if (expandedBytes > maximumExpandedBytes)
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Runtime-pack archive exceeds its expansion bound.",
            ),
          )
        const buffer = new Uint8Array(
          state.buffer.byteLength + chunk.byteLength,
        )
        buffer.set(state.buffer, 0)
        buffer.set(chunk, state.buffer.byteLength)
        yield* Ref.set(pending, { buffer, ended: false, expandedBytes })
        return true
      },
    )
    const take = (count: number) =>
      Effect.gen(function* () {
        for (;;) {
          const state = yield* Ref.get(pending)
          if (state.buffer.byteLength >= count) {
            yield* Ref.set(pending, {
              ...state,
              buffer: state.buffer.subarray(count),
            })
            return state.buffer.subarray(0, count)
          }
          if (!(yield* fill)) return null
        }
      })
    const stream = <E2, R2>(
      count: number,
      onChunk: (bytes: Uint8Array) => Effect.Effect<void, E2, R2>,
    ) =>
      Effect.gen(function* () {
        let remaining = count
        while (remaining > 0) {
          const state = yield* Ref.get(pending)
          if (state.buffer.byteLength === 0) {
            if (!(yield* fill))
              return yield* Effect.fail(
                archiveError(
                  "invalid_archive",
                  "Tar entry exceeds archive bounds.",
                ),
              )
            continue
          }
          const length = Math.min(remaining, state.buffer.byteLength)
          yield* Ref.set(pending, {
            ...state,
            buffer: state.buffer.subarray(length),
          })
          yield* onChunk(state.buffer.subarray(0, length))
          remaining -= length
        }
        return yield* Effect.void
      })
    const drainZeros = Effect.gen(function* () {
      for (;;) {
        const state = yield* Ref.get(pending)
        if (!state.buffer.every((byte) => byte === 0))
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Tar end records are incomplete or contain a nonzero tail.",
            ),
          )
        yield* Ref.set(pending, { ...state, buffer: new Uint8Array(0) })
        if (!(yield* fill)) return yield* Effect.void
      }
    })
    return { take, stream, drainZeros }
  })
}

function tarText(bytes: Uint8Array, label: string) {
  return decodeUtf8(bytes, label).pipe(
    Effect.map((value) => value.replace(/\0.*$/su, "")),
  )
}

function paxRecords(bytes: Uint8Array) {
  return Effect.gen(function* () {
    let offset = 0
    let path: string | null = null
    let size: number | null = null
    while (offset < bytes.byteLength) {
      const space = bytes.indexOf(0x20, offset)
      if (space <= offset) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Tar extended header record is malformed.",
          ),
        )
      }
      const lengthText = yield* decodeUtf8(
        bytes.subarray(offset, space),
        "Tar extended header length",
      )
      if (!/^(?:0|[1-9]\d*)$/u.test(lengthText)) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Tar extended header record is malformed.",
          ),
        )
      }
      const length = Number(lengthText)
      if (
        !Number.isSafeInteger(length) ||
        length <= space - offset + 1 ||
        offset + length > bytes.byteLength ||
        bytes[offset + length - 1] !== 0x0a
      ) {
        return yield* Effect.fail(
          archiveError(
            "invalid_archive",
            "Tar extended header record is malformed.",
          ),
        )
      }
      const record = yield* decodeUtf8(
        bytes.subarray(space + 1, offset + length - 1),
        "Tar extended header record",
      )
      const separator = record.indexOf("=")
      const key = separator > 0 ? record.slice(0, separator) : null
      const value = record.slice(separator + 1)
      if (key === "path") path = value
      if (key === "size") {
        if (
          !/^(0|[1-9]\d*)$/u.test(value) ||
          !Number.isSafeInteger(Number(value))
        ) {
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Tar extended header size is malformed.",
            ),
          )
        }
        size = Number(value)
      }
      offset += length
    }
    return { path, size }
  })
}

export function extractBoundedTarMembers<E, R>(input: {
  readonly read: Effect.Effect<Uint8Array | null, E, R>
  readonly compression: "gzip" | "none"
  readonly include: ReadonlySet<string>
  readonly maximumExpandedBytes: number
  readonly maximumStoredBytes: number
  readonly sink: BoundedArchiveMemberSink<E, R>
}): Effect.Effect<
  ReadonlyArray<BoundedArchiveMember>,
  E | BoundedArchiveError,
  R
> {
  return Effect.scoped(
    Effect.gen(function* () {
      const plain: ByteSource<E | BoundedArchiveError, R> =
        input.compression === "gzip"
          ? yield* decompressedByteSource("gzip", input.read, (cause) =>
              archiveError(
                "invalid_archive",
                "Gzip archive stream could not be decoded.",
                cause,
              ),
            )
          : input.read
      const reader = yield* tarByteReader(plain, input.maximumExpandedBytes)
      const extracted: BoundedArchiveMember[] = []
      const seen = new Set<string>()
      let storedBytes = 0
      let overridePath: string | null = null
      let overrideSize: number | null = null
      for (;;) {
        const header = yield* reader.take(TAR_BLOCK_BYTES)
        if (header === null)
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Tar archive is missing its complete end records.",
            ),
          )
        if (header.every((byte) => byte === 0)) {
          const second = yield* reader.take(TAR_BLOCK_BYTES)
          if (second === null || !second.every((byte) => byte === 0))
            return yield* Effect.fail(
              archiveError(
                "invalid_archive",
                "Tar end records are incomplete or contain a nonzero tail.",
              ),
            )
          yield* reader.drainZeros
          break
        }
        const type = String.fromCharCode(header[156] ?? 0)
        const isMetadataHeader =
          type === "x" || type === "L" || type === "g" || type === "K"
        const pendingSize: number | null = isMetadataHeader
          ? null
          : overrideSize
        if (!isMetadataHeader) overrideSize = null
        const size: number | null = pendingSize ?? readTarOctal(header, 124, 12)
        const mode = readTarOctal(header, 100, 8)
        const storedChecksum = readTarOctal(header, 148, 8)
        if (size === null || mode === null || storedChecksum === null)
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              "Tar header contains invalid octal fields.",
            ),
          )
        let checksum = 0
        for (let index = 0; index < header.byteLength; index += 1)
          checksum += index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0)
        if (checksum !== storedChecksum)
          return yield* Effect.fail(
            archiveError("integrity_failed", "Tar header checksum is invalid."),
          )
        const padding = Math.ceil(size / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES
        const skipPadding = reader.stream(padding - size, (bytes) =>
          bytes.every((byte) => byte === 0)
            ? Effect.void
            : Effect.fail(
                archiveError(
                  "invalid_archive",
                  "Tar entry contains nonzero payload padding.",
                ),
              ),
        )
        const readMetadata = Effect.gen(function* () {
          if (size > TAR_METADATA_MAXIMUM_BYTES)
            return yield* Effect.fail(
              archiveError(
                "invalid_archive",
                "Tar metadata entry exceeds its bound.",
              ),
            )
          const bytes = yield* reader.take(size)
          if (bytes === null)
            return yield* Effect.fail(
              archiveError(
                "invalid_archive",
                "Tar entry exceeds archive bounds.",
              ),
            )
          const copy = bytes.slice()
          yield* skipPadding
          return copy
        })
        if (type === "x") {
          const metadata: Uint8Array = yield* readMetadata
          const records: {
            readonly path: string | null
            readonly size: number | null
          } = yield* paxRecords(metadata)
          overridePath = records.path ?? overridePath
          overrideSize = records.size ?? overrideSize
          continue
        }
        if (type === "L") {
          overridePath = yield* tarText(yield* readMetadata, "Tar long path")
          continue
        }
        if (type === "g" || type === "K") {
          yield* readMetadata
          continue
        }
        const name = yield* tarText(header.subarray(0, 100), "Tar path")
        const prefix = yield* tarText(
          header.subarray(345, 500),
          "Tar path prefix",
        )
        const rawPath = overridePath ?? (prefix ? `${prefix}/${name}` : name)
        overridePath = null
        const rootedPath = (
          rawPath.startsWith("./") ? rawPath.slice(2) : rawPath
        ).replace(/\/$/u, "")
        if (rootedPath === "" || rootedPath === ".") {
          if (type !== "5" || size !== 0)
            return yield* Effect.fail(
              archiveError(
                "invalid_archive",
                "Tar archive root entry is not an empty directory.",
              ),
            )
          continue
        }
        const path = yield* checkedPath(rootedPath)
        const included = input.include.has(path)
        if (type === "0" || type === "\0") {
          if (!included) {
            yield* reader.stream(padding, () => Effect.void)
            continue
          }
          if ((mode & 0o7000) !== 0)
            return yield* Effect.fail(
              archiveError(
                "invalid_archive",
                "Tar entry has forbidden privileged mode bits.",
              ),
            )
          if (seen.has(path))
            return yield* Effect.fail(
              archiveError(
                "invalid_archive",
                `Archive repeats declared member ${JSON.stringify(path)}.`,
              ),
            )
          if (size > input.maximumStoredBytes - storedBytes)
            return yield* Effect.fail(
              archiveError(
                "invalid_archive",
                "Runtime-pack archive members exceed their storage bound.",
              ),
            )
          seen.add(path)
          storedBytes += size
          yield* Effect.scoped(
            Effect.gen(function* () {
              const writer = yield* input.sink.open({
                archivePath: path,
                bytes: size,
              })
              yield* reader.stream(size, writer.write)
              yield* writer.close
            }),
          )
          yield* skipPadding
          extracted.push({ archivePath: path, bytes: size })
          continue
        }
        if (included)
          return yield* Effect.fail(
            archiveError(
              "invalid_archive",
              `Declared archive member ${JSON.stringify(path)} is not a regular file.`,
            ),
          )
        if (!["1", "2", "3", "4", "5", "6"].includes(type))
          return yield* Effect.fail(
            archiveError(
              "unsupported_archive",
              `Tar entry ${JSON.stringify(path)} has forbidden type ${JSON.stringify(type)}.`,
            ),
          )
        yield* reader.stream(padding, () => Effect.void)
      }
      const missing = [...input.include].filter((path) => !seen.has(path))
      if (missing.length > 0)
        return yield* Effect.fail(
          archiveError(
            "integrity_failed",
            `Archive is missing declared member ${JSON.stringify(missing.sort()[0])}.`,
          ),
        )
      return extracted
    }),
  )
}
