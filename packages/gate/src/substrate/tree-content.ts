import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { Effect, Option, Predicate, Schema } from "effect"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const NonNegativeInt = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const Sha256Address = Schema.Trim.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)

const ENCRYPTED_SECRET_STORE_RELATIVE_PREFIX =
  "data/secret-store/encrypted-file/"
const ENCRYPTED_SECRET_STORE_FILE_MODE = 0o600

export const SubstrateExportFileEntry = Schema.Struct({
  path: NonEmptyString,
  contentAddress: Sha256Address,
  bytes: NonNegativeInt,
  mode: Schema.optional(NonNegativeInt),
})
export type SubstrateExportFileEntry = Schema.Schema.Type<
  typeof SubstrateExportFileEntry
>

export const SubstrateExportSkippedEntry = Schema.Struct({
  path: NonEmptyString,
  type: NonEmptyString,
})
export type SubstrateExportSkippedEntry = Schema.Schema.Type<
  typeof SubstrateExportSkippedEntry
>

const LinkTarget = Schema.String.check(Schema.isMinLength(1))

export const SubstrateExportLinkEntry = Schema.Struct({
  path: NonEmptyString,
  target: LinkTarget,
  within: Schema.optional(NonEmptyString),
})
export type SubstrateExportLinkEntry = Schema.Schema.Type<
  typeof SubstrateExportLinkEntry
>

export const SubstrateTreeContentManifest = Schema.Struct({
  directories: Schema.Array(NonEmptyString),
  files: Schema.Array(SubstrateExportFileEntry),
  skipped: Schema.Array(SubstrateExportSkippedEntry),
  links: Schema.optional(Schema.Array(SubstrateExportLinkEntry)),
})
export type SubstrateTreeContentManifest = Schema.Schema.Type<
  typeof SubstrateTreeContentManifest
>

export const SubstrateTreeCopyError = Schema.Struct({
  code: NonEmptyString,
  message: Schema.String,
  details: Schema.optional(UnknownRecord),
})
export type SubstrateTreeCopyError = Schema.Schema.Type<
  typeof SubstrateTreeCopyError
>

const decodeTreeCopyError = Schema.decodeUnknownSync(SubstrateTreeCopyError)

function treeCopyError(
  code: string,
  message: string,
  details?: GatewayRecord,
): SubstrateTreeCopyError {
  return decodeTreeCopyError({
    code,
    message,
    ...(details ? { details } : {}),
  })
}

function mapTreeCopyError(message: string) {
  return (error: GatewayUnknownValue): SubstrateTreeCopyError =>
    treeCopyError("substrate_tree_copy_io_failed", message, {
      error: String(error),
    })
}

function arrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : Uint8Array.from(bytes)
}

function sha256Address(bytes: Uint8Array): Effect.Effect<string> {
  return Effect.promise(async () => {
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      arrayBufferBytes(bytes),
    )
    return `sha256:${Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("")}`
  })
}

function posixMode(info: {
  readonly mode?: GatewayUnknownValue
}): number | undefined {
  return Predicate.isNumber(info.mode) ? info.mode & 0o777 : undefined
}

function copiedFileMode(input: {
  readonly relativePath: string
  readonly mode: number | undefined
}): number | undefined {
  return input.relativePath.startsWith(ENCRYPTED_SECRET_STORE_RELATIVE_PREFIX)
    ? ENCRYPTED_SECRET_STORE_FILE_MODE
    : input.mode
}

function toSlashPath(path: EffectPath, relativePath: string): string {
  return path.sep === "/"
    ? relativePath
    : relativePath.split(path.sep).join("/")
}

function fromSlashPath(path: EffectPath, slashPath: string): string {
  return path.sep === "/" ? slashPath : slashPath.split("/").join(path.sep)
}

function prefixSlashPath(
  relativeRoot: string | undefined,
  slashPath: string,
): string {
  if (!relativeRoot) return slashPath
  return slashPath ? `${relativeRoot}/${slashPath}` : relativeRoot
}

interface SubstrateTreeWalk {
  readonly directories: string[]
  readonly files: string[]
  readonly skipped: { readonly path: string; readonly type: string }[]
  readonly links: { readonly path: string; readonly target: string }[]
}

function walkTree(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly root: string
  readonly excludeRootEntries?: ReadonlySet<string>
  readonly excludeRoots?: ReadonlySet<string>
}): Effect.Effect<SubstrateTreeWalk, SubstrateTreeCopyError> {
  const { fileSystem, path, root } = input
  const walk: SubstrateTreeWalk = {
    directories: [],
    files: [],
    skipped: [],
    links: [],
  }
  const visit = (
    current: string,
  ): Effect.Effect<void, SubstrateTreeCopyError> =>
    Effect.gen(function* () {
      const entries = yield* fileSystem
        .readDirectory(current)
        .pipe(Effect.mapError(mapTreeCopyError("Unable to list a directory.")))
      for (const entry of [...entries].sort((left, right) =>
        left.localeCompare(right),
      )) {
        if (current === root && input.excludeRootEntries?.has(entry)) {
          continue
        }
        const entryPath = path.join(current, entry)
        if (input.excludeRoots?.has(path.resolve(entryPath))) {
          continue
        }
        const relativePath = toSlashPath(path, path.relative(root, entryPath))
        const linked = yield* fileSystem.readLink(entryPath).pipe(Effect.option)
        if (Option.isSome(linked) && linked.value.length > 0) {
          walk.links.push({ path: relativePath, target: linked.value })
          continue
        }
        const info = yield* fileSystem
          .stat(entryPath)
          .pipe(
            Effect.mapError(mapTreeCopyError("Unable to inspect an entry.")),
          )
        if (info.type === "Directory") {
          walk.directories.push(relativePath)
          yield* visit(entryPath)
        } else if (info.type === "File") {
          walk.files.push(relativePath)
        } else {
          walk.skipped.push({ path: relativePath, type: info.type })
        }
      }
    })
  return visit(root).pipe(Effect.map(() => walk))
}

function copyFile(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly relativePath: string
  readonly sourcePath: string
  readonly targetPath: string
}): Effect.Effect<
  {
    readonly contentAddress: string
    readonly bytes: number
    readonly mode?: number
  },
  SubstrateTreeCopyError
> {
  return Effect.gen(function* () {
    const { fileSystem, path } = input
    const sourceInfo = yield* fileSystem
      .stat(input.sourcePath)
      .pipe(Effect.mapError(mapTreeCopyError("Unable to inspect a file.")))
    const sourceMode = posixMode(sourceInfo)
    const bytes = yield* fileSystem
      .readFile(input.sourcePath)
      .pipe(Effect.mapError(mapTreeCopyError("Unable to read a file.")))
    const contentAddress = yield* sha256Address(bytes)
    yield* fileSystem
      .makeDirectory(path.dirname(input.targetPath), { recursive: true })
      .pipe(Effect.mapError(mapTreeCopyError("Unable to create a directory.")))
    const targetMode = copiedFileMode({
      relativePath: input.relativePath,
      mode: sourceMode,
    })
    yield* (
      targetMode === undefined
        ? fileSystem.writeFile(input.targetPath, bytes)
        : fileSystem.writeFile(input.targetPath, bytes, { mode: targetMode })
    ).pipe(Effect.mapError(mapTreeCopyError("Unable to write a file.")))
    if (targetMode !== undefined) {
      yield* fileSystem
        .chmod(input.targetPath, targetMode)
        .pipe(
          Effect.mapError(
            mapTreeCopyError("Unable to set a file's permissions."),
          ),
        )
    }
    return {
      contentAddress,
      bytes: bytes.byteLength,
      ...(sourceMode !== undefined ? { mode: sourceMode } : {}),
    }
  })
}

export interface CopySubstrateTreeContentOptions {
  readonly sourceRoot: string
  readonly targetRoot: string
  readonly relativeRoot?: string
  readonly includeRelativeRootDirectory?: boolean
  readonly excludeRootEntries?: ReadonlySet<string>
  readonly excludeSourceRoots?: ReadonlyArray<string>
  readonly shouldCopyFile?: (relativePath: string) => boolean
  readonly skipMissingSourceRoot?: boolean
  readonly linkWithin?: (absoluteTarget: string) => string | undefined
}

function makeDirectories(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly targetRoot: string
  readonly directories: ReadonlyArray<string>
}) {
  return Effect.forEach(
    input.directories,
    (directory) =>
      input.fileSystem
        .makeDirectory(
          input.path.join(
            input.targetRoot,
            fromSlashPath(input.path, directory),
          ),
          { recursive: true },
        )
        .pipe(
          Effect.mapError(mapTreeCopyError("Unable to create a directory.")),
        ),
    { discard: true },
  )
}

export function copySubstrateTreeContent(
  options: CopySubstrateTreeContentOptions,
): Effect.Effect<
  SubstrateTreeContentManifest,
  SubstrateTreeCopyError,
  EffectFileSystem | EffectPath
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const sourceRoot = path.resolve(options.sourceRoot)
    const targetRoot = path.resolve(options.targetRoot)
    const relativeRoot = options.relativeRoot
      ? toSlashPath(path, options.relativeRoot)
      : undefined
    const rootDirectory =
      options.includeRelativeRootDirectory && relativeRoot ? [relativeRoot] : []

    const sourceExists = yield* fileSystem
      .exists(sourceRoot)
      .pipe(
        Effect.mapError(mapTreeCopyError("Unable to inspect a content root.")),
      )
    if (!sourceExists) {
      if (options.skipMissingSourceRoot) {
        yield* makeDirectories({
          fileSystem,
          path,
          targetRoot,
          directories: rootDirectory,
        })
        return {
          directories: rootDirectory,
          files: [],
          skipped: [],
          links: [],
        }
      }
      return yield* Effect.fail(
        treeCopyError(
          "substrate_tree_copy_content_missing",
          "A content root does not exist.",
          { sourceRoot },
        ),
      )
    }

    yield* fileSystem
      .makeDirectory(targetRoot, { recursive: true })
      .pipe(
        Effect.mapError(
          mapTreeCopyError("Unable to create the target content root."),
        ),
      )
    const walk = yield* walkTree({
      fileSystem,
      path,
      root: sourceRoot,
      excludeRootEntries: options.excludeRootEntries,
      excludeRoots: new Set(
        (options.excludeSourceRoots ?? []).map((root) => path.resolve(root)),
      ),
    })
    const directories = [
      ...rootDirectory,
      ...walk.directories.map((directory) =>
        prefixSlashPath(relativeRoot, directory),
      ),
    ]
    yield* makeDirectories({ fileSystem, path, targetRoot, directories })

    const files: SubstrateExportFileEntry[] = []
    for (const file of walk.files) {
      const manifestPath = prefixSlashPath(relativeRoot, file)
      if (options.shouldCopyFile && !options.shouldCopyFile(manifestPath)) {
        continue
      }
      const copied = yield* copyFile({
        fileSystem,
        path,
        relativePath: manifestPath,
        sourcePath: path.join(sourceRoot, fromSlashPath(path, file)),
        targetPath: path.join(targetRoot, fromSlashPath(path, manifestPath)),
      })
      files.push({ path: manifestPath, ...copied })
    }

    const links: SubstrateExportLinkEntry[] = []
    const skipped = walk.skipped.map((entry) => ({
      ...entry,
      path: prefixSlashPath(relativeRoot, entry.path),
    }))
    for (const entry of walk.links) {
      const manifestPath = prefixSlashPath(relativeRoot, entry.path)
      const within = options.linkWithin?.(
        path.resolve(
          path.dirname(path.join(sourceRoot, fromSlashPath(path, entry.path))),
          entry.target,
        ),
      )
      if (within === undefined)
        skipped.push({ path: manifestPath, type: "SymbolicLink" })
      else links.push({ path: manifestPath, target: entry.target, within })
    }
    return { directories, files, skipped, links }
  })
}
