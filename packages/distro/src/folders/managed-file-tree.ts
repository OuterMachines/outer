import {
  folderTreeSymbolicLinkRefusal,
  type ManagedFileTreeEntry,
  type ManagedFileTreePath,
  ManagedFileTreePathSchema,
  type FolderFileChange,
  type FolderTextDiff,
  SpaceFolderArtifactIdSchema,
  SpaceFolderError,
  type SpaceFolderId,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import {
  type ObjectStoreError,
  type ObjectStoreServiceApi,
  VolumeSpaceError,
} from "@outer/services/object-store"
import {
  FolderContentError,
  type FolderContentStore,
} from "@outer/services/folder-content"
import { settlementSummaryBudget } from "@outer/services/folder-kind"
import {
  captureFolderTreeEntries,
  foldedFolderPath,
  type RememberedFiles,
  folderTreeFoldingMessage,
  readDirectoryStats,
  type FolderDirectoryEntryStat,
  FolderTreeSymbolicLinkEscapeError,
  type FolderTreeEntry,
  writeFolderTreeEntries,
} from "@outer/services/sandbox"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import {
  MANAGED_FILE_TREE_OBJECT_NAMESPACE,
  type ManagedTreeChange,
  managedTrees,
} from "#outer/folders/managed-tree-objects"
import { Effect, Schema, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export { MANAGED_FILE_TREE_OBJECT_NAMESPACE }
export const MANAGED_FILE_TREE_DIFF_OBJECT_NAMESPACE = "space_folder_diffs"
const MANAGED_FILE_TREE_TEXT_DIFF_MAX_BYTES = 512 * 1024
const MANAGED_FILE_TREE_TEXT_DIFF_MAX_LINES = 4_000
const MANAGED_FILE_TREE_DIFF_READ_BYTES = 1024 * 1024
const LIVE_DIFF_WALKED_ENTRIES = 50_000
const COPIED_AT_CLOCK_MARGIN_MS = 50

const decodeSpaceFolderArtifactId = Schema.decodeUnknownSync(
  SpaceFolderArtifactIdSchema,
)

function managedError(
  code:
    | "manifest_invalid"
    | "managed_path_missing"
    | "storage_insufficient"
    | "provider_unavailable",
  message: string,
  folderId: SpaceFolderId,
  cause?: unknown,
) {
  return new SpaceFolderError({
    code,
    message,
    folderId,
    ...(cause === undefined ? {} : { cause }),
  })
}

function canonicalRelativePath(path: string) {
  return Schema.decodeUnknownSync(ManagedFileTreePathSchema)(
    path.replaceAll("\\", "/"),
  )
}

function compareManagedEntryPaths(
  left: { readonly path: string },
  right: { readonly path: string },
) {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0
}

function entryByPath(entries: ReadonlyArray<ManagedFileTreeEntry>) {
  return new Map(entries.map((entry) => [entry.path, entry]))
}

function fileEntry(
  entry: ManagedFileTreeEntry | undefined,
): Extract<ManagedFileTreeEntry, { readonly kind: "file" }> | undefined {
  return entry?.kind === "file" ? entry : undefined
}

function textFromBytes(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

function contentAddress(bytes: Uint8Array, folderId: SpaceFolderId) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest("SHA-256", Uint8Array.from(bytes))
    return `sha256:${Hex.encode(digest)}`
  }).pipe(
    Effect.mapError((cause) =>
      managedError(
        "provider_unavailable",
        "Managed Folder content hashing failed.",
        folderId,
        cause,
      ),
    ),
  )
}

function boundedUnifiedDiff(input: {
  readonly path: ManagedFileTreePath
  readonly before: string
  readonly after: string
}): FolderTextDiff {
  const beforeLines = input.before.split("\n")
  const afterLines = input.after.split("\n")
  const lines = [
    `--- a/${input.path}`,
    `+++ b/${input.path}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
    ...beforeLines.map((line) => `-${line}`),
    ...afterLines.map((line) => `+${line}`),
  ]
  return {
    path: input.path,
    disposition: "rendered",
    beforeText: input.before,
    afterText: input.after,
    unifiedDiff: lines.join("\n"),
    fullDiffArtifactId: null,
  }
}

export function readExactManagedFileTreeTextFile(input: {
  readonly objects: ObjectStoreServiceApi
  readonly folderId: SpaceFolderId
  readonly versionRef: SpaceFolderVersionRef
  readonly manifestAddress: string
  readonly relativePath: ManagedFileTreePath
}) {
  return Effect.gen(function* () {
    if (
      input.versionRef.folderId !== input.folderId ||
      input.versionRef.providerRefDigest !== input.manifestAddress
    ) {
      return yield* Effect.fail(
        managedError(
          "manifest_invalid",
          "Exact managed-tree text reads require the admitted Folder version and provider digest.",
          input.folderId,
        ),
      )
    }
    const entry = yield* managedTrees(input.objects).lookup(
      input.manifestAddress,
      input.relativePath,
    )
    if (!entry) {
      return yield* Effect.fail(
        managedError(
          "managed_path_missing",
          `Managed-tree path ${input.relativePath} is absent from the exact admitted version.`,
          input.folderId,
        ),
      )
    }
    if (entry.kind !== "file") {
      return yield* Effect.fail(
        managedError(
          "manifest_invalid",
          `Managed-tree text path ${input.relativePath} is not one exact file.`,
          input.folderId,
        ),
      )
    }
    const bytes = yield* input.objects
      .getBytes({
        namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
        contentAddress: entry.blobAddress,
      })
      .pipe(
        Effect.mapError((cause) =>
          managedError(
            "provider_unavailable",
            `Managed-tree blob ${entry.blobAddress} is unavailable.`,
            input.folderId,
            cause,
          ),
        ),
      )
    if (bytes.byteLength !== entry.byteLength) {
      return yield* Effect.fail(
        managedError(
          "manifest_invalid",
          `Managed-tree blob ${entry.blobAddress} has the wrong byte length.`,
          input.folderId,
        ),
      )
    }
    const content = textFromBytes(bytes)
    if (content === null) {
      return yield* Effect.fail(
        managedError(
          "manifest_invalid",
          `Managed-tree text path ${input.relativePath} is not canonical UTF-8 text.`,
          input.folderId,
        ),
      )
    }
    return {
      relativePath: input.relativePath,
      content,
      contentDigest: entry.blobAddress,
      contentByteLength: entry.byteLength,
      encoding: "utf-8" as const,
    }
  })
}

export function managedTreeEntriesEqual(
  left: ManagedFileTreeEntry | undefined,
  right: ManagedFileTreeEntry | undefined,
) {
  if (left === undefined || right === undefined) return left === right
  if (left.kind === "directory")
    return right.kind === "directory" && left.mode === right.mode
  if (left.kind === "symlink")
    return right.kind === "symlink" && left.target === right.target
  return (
    right.kind === "file" &&
    left.mode === right.mode &&
    left.blobAddress === right.blobAddress &&
    left.byteLength === right.byteLength
  )
}

function managedTreeEntryFromFolderTreeEntry(
  entry: FolderTreeEntry,
): ManagedFileTreeEntry {
  const path = canonicalRelativePath(entry.path)
  return entry.kind === "file"
    ? {
        kind: "file",
        path,
        blobAddress: entry.contentDigest,
        byteLength: entry.byteLength,
        mode: entry.mode,
      }
    : entry.kind === "directory"
      ? { kind: "directory", path, mode: entry.mode }
      : { kind: "symlink", path, target: entry.target }
}

function folderTreeEntryFromManagedTreeEntry(
  entry: ManagedFileTreeEntry,
): FolderTreeEntry {
  return entry.kind === "file"
    ? {
        kind: "file",
        path: entry.path,
        mode: entry.mode,
        contentDigest: entry.blobAddress,
        byteLength: entry.byteLength,
      }
    : entry
}

function captureFailure(folderId: SpaceFolderId) {
  return (
    cause:
      | Error
      | PlatformError
      | FolderContentError
      | FolderTreeSymbolicLinkEscapeError,
  ) =>
    cause instanceof FolderTreeSymbolicLinkEscapeError
      ? managedError("manifest_invalid", cause.message, folderId, cause)
      : cause instanceof FolderContentError
        ? managedError(
            cause.code === "storage_insufficient"
              ? "storage_insufficient"
              : "provider_unavailable",
            cause.message,
            folderId,
            cause,
          )
        : managedError(
            "provider_unavailable",
            `Managed tree capture failed: ${cause.message}`,
            folderId,
            cause,
          )
}

export function captureManagedFileTree(input: {
  readonly root: string
  readonly folderId: SpaceFolderId
  readonly content: FolderContentStore
  readonly remembered?: RememberedFiles
}) {
  return captureFolderTreeEntries({
    root: input.root,
    content: input.content,
    remembered: input.remembered,
  }).pipe(
    Effect.mapError(captureFailure(input.folderId)),
    Effect.flatMap((captured) =>
      Effect.try({
        try: () => captured.map(managedTreeEntryFromFolderTreeEntry),
        catch: (cause) =>
          managedError(
            "manifest_invalid",
            "Managed tree capture produced a non-canonical path.",
            input.folderId,
            cause,
          ),
      }),
    ),
  )
}

export function materializeManagedFileTree(input: {
  readonly content: FolderContentStore
  readonly folderId: SpaceFolderId
  readonly entries: ReadonlyArray<ManagedFileTreeEntry>
  readonly targetRoot: string
}) {
  return writeFolderTreeEntries({
    root: input.targetRoot,
    entries: input.entries.map(folderTreeEntryFromManagedTreeEntry),
    content: input.content,
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof FolderContentError
        ? managedError(
            cause.code === "storage_insufficient"
              ? "storage_insufficient"
              : cause.code === "content_missing"
                ? "manifest_invalid"
                : "provider_unavailable",
            cause.message,
            input.folderId,
            cause,
          )
        : cause instanceof VolumeSpaceError
          ? managedError(
              cause.code === "storage_insufficient"
                ? "storage_insufficient"
                : "provider_unavailable",
              cause.message,
              input.folderId,
              cause,
            )
          : managedError(
              "provider_unavailable",
              `Managed tree materialization failed: ${cause.message}`,
              input.folderId,
              cause,
            ),
    ),
  )
}

const TREE_CHANGE_CONCURRENCY = 16

export function applyManagedFileTreeChanges(input: {
  readonly content: FolderContentStore
  readonly folderId: SpaceFolderId
  readonly root: string
  readonly changes: ReadonlyArray<ManagedTreeChange>
  readonly sealed: boolean
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const before = new Map(
      input.changes.flatMap((change) =>
        change.before === undefined
          ? []
          : [[change.path, change.before] as const],
      ),
    )
    const after = new Map(
      input.changes.flatMap((change) =>
        change.after === undefined
          ? []
          : [[change.path, change.after] as const],
      ),
    )
    const changed = input.changes.map((change) => change.path)
    const depth = (entryPath: string) => entryPath.split("/").length
    const opened = new Set<string>()
    const open = (directory: string) =>
      input.sealed && !opened.has(directory)
        ? fileSystem
            .chmod(directory, 0o755)
            .pipe(Effect.tap(() => Effect.sync(() => opened.add(directory))))
        : Effect.void
    const absoluteOf = (entryPath: string) =>
      path.join(input.root, ...entryPath.split("/"))
    const byDepth = <P extends string>(paths: ReadonlyArray<P>) => {
      const levels = new Map<number, Array<P>>()
      for (const entryPath of paths) {
        const level = levels.get(depth(entryPath)) ?? []
        level.push(entryPath)
        levels.set(depth(entryPath), level)
      }
      return [...levels].sort(([left], [right]) => left - right)
    }
    const removals = byDepth(
      changed.filter((entryPath) => {
        const previous = before.get(entryPath)
        const next = after.get(entryPath)
        return (
          previous !== undefined &&
          (next === undefined ||
            (previous.kind === "directory") !== (next.kind === "directory"))
        )
      }),
    ).reverse()
    for (const [, level] of removals)
      yield* Effect.forEach(
        level,
        (entryPath) =>
          Effect.gen(function* () {
            const absolute = absoluteOf(entryPath)
            yield* open(path.dirname(absolute))
            opened.delete(absolute)
            yield* removeSealedTree(absolute)
          }),
        { concurrency: TREE_CHANGE_CONCURRENCY, discard: true },
      )
    const writes = byDepth(
      changed.filter((entryPath) => after.get(entryPath) !== undefined),
    )
    const madeHere = new Set<string>()
    const foldedOnDisk = new Map<string, Set<string>>()
    const listParents = (level: ReadonlyArray<string>) =>
      Effect.forEach(
        new Set(
          level.flatMap((entryPath) => {
            const directory = path.dirname(absoluteOf(entryPath))
            return before.get(entryPath) !== undefined ||
              madeHere.has(directory) ||
              foldedOnDisk.has(directory)
              ? []
              : [directory]
          }),
        ),
        (directory) =>
          fileSystem.readDirectory(directory).pipe(
            Effect.map((names) => {
              foldedOnDisk.set(directory, new Set(names.map(foldedFolderPath)))
            }),
          ),
        { concurrency: TREE_CHANGE_CONCURRENCY, discard: true },
      )
    const nothingThere = (absolute: string) => {
      const directory = path.dirname(absolute)
      return (
        madeHere.has(directory) ||
        foldedOnDisk
          .get(directory)
          ?.has(foldedFolderPath(path.basename(absolute))) === false
      )
    }
    const refuseFolding = (entryPath: string, absolute: string) =>
      Effect.gen(function* () {
        if (before.get(entryPath) !== undefined || nothingThere(absolute))
          return yield* Effect.void
        const name = path.basename(absolute)
        const kept = (yield* fileSystem.readDirectory(
          path.dirname(absolute),
        )).find(
          (candidate) =>
            candidate !== name &&
            foldedFolderPath(candidate) === foldedFolderPath(name),
        )
        if (kept === undefined && !(yield* fileSystem.exists(absolute)))
          return yield* Effect.void
        return yield* managedError(
          "manifest_invalid",
          folderTreeFoldingMessage([
            kept === undefined
              ? entryPath
              : [...entryPath.split("/").slice(0, -1), kept].join("/"),
            entryPath,
          ]),
          input.folderId,
        )
      })
    for (const [, level] of writes) {
      const folds = new Map<string, string>()
      for (const entryPath of level) {
        const folded = foldedFolderPath(entryPath)
        const previous = folds.get(folded)
        if (previous !== undefined) {
          return yield* managedError(
            "manifest_invalid",
            folderTreeFoldingMessage([previous, entryPath]),
            input.folderId,
          )
        }
        folds.set(folded, entryPath)
      }
      yield* listParents(level)
      yield* Effect.forEach(
        level,
        (entryPath) =>
          Effect.gen(function* () {
            const entry = after.get(entryPath)!
            const absolute = absoluteOf(entryPath)
            yield* open(path.dirname(absolute))
            yield* refuseFolding(entryPath, absolute)
            const recordCreated = () => {
              foldedOnDisk
                .get(path.dirname(absolute))
                ?.add(foldedFolderPath(path.basename(absolute)))
            }
            if (entry.kind === "directory") {
              if (before.get(entryPath)?.kind === "directory") return
              yield* fileSystem.makeDirectory(absolute)
              madeHere.add(absolute)
              recordCreated()
              if (input.sealed) opened.add(absolute)
              return
            }
            if (before.get(entryPath) !== undefined)
              yield* fileSystem.remove(absolute, { force: true })
            if (entry.kind === "symlink") {
              yield* fileSystem.symlink(entry.target, absolute)
              recordCreated()
              return
            }
            yield* input.content.exportFile({
              contentDigest: entry.blobAddress,
              byteLength: entry.byteLength,
              targetPath: absolute,
            })
            recordCreated()
            yield* fileSystem.chmod(
              absolute,
              input.sealed ? entry.mode & 0o555 : (entry.mode & 0o555) | 0o200,
            )
          }),
        {
          concurrency: TREE_CHANGE_CONCURRENCY,
          discard: true,
        },
      )
    }
    yield* Effect.forEach(
      opened,
      (directory) => fileSystem.chmod(directory, 0o555),
      { concurrency: TREE_CHANGE_CONCURRENCY, discard: true },
    )
    return yield* Effect.void
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SpaceFolderError
        ? cause
        : managedError(
            "provider_unavailable",
            `Managed tree changes could not be applied: ${cause.message}`,
            input.folderId,
            cause,
          ),
    ),
  )
}

export function managedTreeFileChanges(
  changes: ReadonlyArray<ManagedTreeChange>,
): ReadonlyArray<FolderFileChange> {
  return changes.map((change) => ({
    path: change.path,
    status:
      change.before === undefined
        ? "added"
        : change.after === undefined
          ? "deleted"
          : "modified",
    previousByteLength: fileEntry(change.before)?.byteLength ?? null,
    nextByteLength: fileEntry(change.after)?.byteLength ?? null,
  }))
}

function compareManagedEntries(input: {
  readonly before: ReadonlyArray<ManagedFileTreeEntry>
  readonly after: ReadonlyArray<ManagedFileTreeEntry>
}): ReadonlyArray<FolderFileChange> {
  const before = entryByPath(input.before)
  const after = entryByPath(input.after)
  return managedTreeFileChanges(
    [...new Set([...before.keys(), ...after.keys()])]
      .sort()
      .flatMap((path) =>
        managedTreeEntriesEqual(before.get(path), after.get(path))
          ? []
          : [{ path, before: before.get(path), after: after.get(path) }],
      ),
  )
}

/**
 * Reads a workspace for provisional telemetry without admitting bytes into the
 * object store. This deliberately has no persistence capability: live frames
 * are observations and can never become evidence by accident.
 */
export function observeManagedFileTreeDiff(input: {
  readonly objects: ObjectStoreServiceApi
  readonly root: string
  readonly folderId: SpaceFolderId
  readonly base: ReadonlyArray<ManagedFileTreeEntry>
  readonly maxPaths: number
  readonly maxBytes: number
  readonly excludedMountRoots?: ReadonlyArray<string>
  readonly copiedAt?: number
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const baseByPath = entryByPath(input.base)
    const entries: ManagedFileTreeEntry[] = []
    const currentBytes = new Map<string, Uint8Array>()
    const unread = new Set<string>()
    const listed = new Set<string>()
    let inspectedBytes = 0
    let walked = 0
    let truncated = false
    const failed = (message: string) => (cause: unknown) =>
      managedError("provider_unavailable", message, input.folderId, cause)
    const excluded = (absolute: string) =>
      input.excludedMountRoots?.some((excludedRoot) => {
        const normalized = path.normalize(excludedRoot)
        return (
          absolute === normalized ||
          absolute.startsWith(`${normalized}${path.sep}`)
        )
      }) === true
    const readWithin = (absolute: string, relative: string, budget: number) =>
      fileSystem.stream(absolute, { bytesToRead: budget + 1 }).pipe(
        Stream.runCollect,
        Effect.map((chunks) => {
          const read = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
          if (read > budget) return undefined
          const bytes = new Uint8Array(read)
          let at = 0
          for (const chunk of chunks) {
            bytes.set(chunk, at)
            at += chunk.byteLength
          }
          return bytes
        }),
        Effect.mapError(
          failed(`Managed-tree live file ${relative} could not be read.`),
        ),
      )
    const observeFile = (
      stat: FolderDirectoryEntryStat,
      absolute: string,
      relative: ManagedFileTreePath,
    ) =>
      Effect.gen(function* () {
        const was = fileEntry(baseByPath.get(relative))
        if (
          input.copiedAt !== undefined &&
          was !== undefined &&
          stat.ctime < input.copiedAt - COPIED_AT_CLOCK_MARGIN_MS &&
          was.byteLength === stat.size
        ) {
          entries.push({ ...was, mode: stat.mode })
          return
        }
        const bytes =
          inspectedBytes + stat.size > input.maxBytes
            ? undefined
            : yield* readWithin(
                absolute,
                relative,
                input.maxBytes - inspectedBytes,
              )
        if (bytes === undefined) {
          truncated = true
          unread.add(relative)
          entries.push({
            kind: "file",
            path: relative,
            blobAddress: `unread:${relative}`,
            byteLength: stat.size,
            mode: stat.mode,
          })
          return
        }
        inspectedBytes += bytes.byteLength
        currentBytes.set(relative, bytes)
        entries.push({
          kind: "file",
          path: relative,
          blobAddress: yield* contentAddress(bytes, input.folderId),
          byteLength: bytes.byteLength,
          mode: stat.mode,
        })
      })

    const walk = (
      directory: string,
      prefix: string,
    ): Effect.Effect<void, SpaceFolderError, Crypto.Crypto> =>
      Effect.gen(function* () {
        if (walked >= LIVE_DIFF_WALKED_ENTRIES) {
          truncated = true
          return
        }
        const stats = yield* readDirectoryStats(directory).pipe(
          Effect.mapError(
            failed(
              "Managed-tree live observation could not enumerate the workspace.",
            ),
          ),
        )
        listed.add(prefix)
        walked += stats.length
        for (const stat of stats.toSorted((left, right) =>
          compareManagedEntryPaths({ path: left.name }, { path: right.name }),
        )) {
          const absolute = path.join(directory, stat.name)
          if (excluded(absolute)) continue
          const relative = canonicalRelativePath(
            path.relative(input.root, absolute),
          )
          if (stat.kind === "symlink") {
            entries.push({
              kind: "symlink",
              path: relative,
              target: stat.target ?? "",
            })
            continue
          }
          if (stat.kind === "directory") {
            entries.push({ kind: "directory", path: relative, mode: stat.mode })
            yield* walk(absolute, relative)
            continue
          }
          if (stat.kind === "file") yield* observeFile(stat, absolute, relative)
        }
      })

    yield* walk(input.root, "")
    entries.sort(compareManagedEntryPaths)
    const seenBase = input.base.filter((entry) => {
      const slash = entry.path.lastIndexOf("/")
      return listed.has(slash < 0 ? "" : entry.path.slice(0, slash))
    })
    const unresolvedLinks = new Set<string>()
    for (
      let refusal = folderTreeSymbolicLinkRefusal(entries);
      refusal !== undefined;
      refusal = folderTreeSymbolicLinkRefusal(
        entries.filter((entry) => !unresolvedLinks.has(entry.path)),
      )
    )
      unresolvedLinks.add(refusal.path)
    const resolvedEntries = entries.filter(
      (entry) => !unresolvedLinks.has(entry.path),
    )
    const baseEntries = baseByPath
    const listedChanges = [
      ...compareManagedEntries({
        before: seenBase,
        after: resolvedEntries,
      }).filter((change) => !unresolvedLinks.has(change.path)),
      ...[...unresolvedLinks].map(
        (path): FolderFileChange => ({
          path,
          status: baseEntries.has(path) ? "modified" : "added",
          previousByteLength:
            fileEntry(baseEntries.get(path))?.byteLength ?? null,
          nextByteLength: null,
        }),
      ),
    ].sort(compareManagedEntryPaths)
    if (listedChanges.length > input.maxPaths) truncated = true
    const changes = listedChanges.slice(0, input.maxPaths)
    const textDiffs = yield* Effect.forEach(
      changes,
      (change): Effect.Effect<FolderTextDiff> =>
        Effect.gen(function* () {
          const managedPath = canonicalRelativePath(change.path)
          const before = fileEntry(baseEntries.get(change.path))
          const afterBytes = currentBytes.get(change.path) ?? new Uint8Array()
          if (
            unread.has(change.path) ||
            (before?.byteLength ?? 0) + afterBytes.byteLength >
              MANAGED_FILE_TREE_TEXT_DIFF_MAX_BYTES
          )
            return {
              path: change.path,
              disposition: "oversized",
              beforeText: null,
              afterText: null,
              unifiedDiff: null,
              fullDiffArtifactId: null,
            }
          const beforeBytes = before
            ? yield* input.objects
                .getBytes({
                  namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
                  contentAddress: before.blobAddress,
                })
                .pipe(Effect.orElseSucceed(() => new Uint8Array()))
            : new Uint8Array()
          const beforeText = textFromBytes(beforeBytes)
          const afterText = textFromBytes(afterBytes)
          if (beforeText === null || afterText === null) {
            return {
              path: change.path,
              disposition: "binary",
              beforeText: null,
              afterText: null,
              unifiedDiff: null,
              fullDiffArtifactId: null,
            }
          }
          if (
            beforeText.split("\n").length + afterText.split("\n").length >
            MANAGED_FILE_TREE_TEXT_DIFF_MAX_LINES
          ) {
            return {
              path: change.path,
              disposition: "oversized",
              beforeText,
              afterText,
              unifiedDiff: null,
              fullDiffArtifactId: null,
            }
          }
          return boundedUnifiedDiff({
            path: managedPath,
            before: beforeText,
            after: afterText,
          })
        }),
      { concurrency: 4 },
    )
    return {
      changes,
      textDiffs,
      truncated,
      fullDiffArtifactId: null,
    } as const
  })
}

const NEWLINE = 0x0a
const UTF8_BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf] as const

type ManagedFileEntry = Extract<ManagedFileTreeEntry, { readonly kind: "file" }>

function fileChunks(input: {
  readonly objects: ObjectStoreServiceApi
  readonly entry: ManagedFileEntry
  readonly onChunk: (
    chunk: Uint8Array,
    offset: number,
  ) => Effect.Effect<boolean, ObjectStoreError>
}) {
  return Effect.gen(function* () {
    let offset = 0
    while (offset < input.entry.byteLength) {
      const chunk = yield* input.objects.readRange({
        namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
        contentAddress: input.entry.blobAddress,
        offset,
        maxBytes: MANAGED_FILE_TREE_DIFF_READ_BYTES,
      })
      if (chunk.byteLength === 0) return false
      if (!(yield* input.onChunk(chunk, offset))) return false
      offset += chunk.byteLength
    }
    return true
  })
}

function textLineCount(input: {
  readonly objects: ObjectStoreServiceApi
  readonly entry: ManagedFileEntry
}) {
  return Effect.gen(function* () {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    const decodes = (chunk?: Uint8Array) =>
      Effect.try({
        try: () =>
          chunk === undefined
            ? decoder.decode()
            : decoder.decode(chunk, { stream: true }),
        catch: () => null,
      }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
    let newlines = 0
    const countNewlines = (chunk: Uint8Array) => {
      for (
        let at = chunk.indexOf(NEWLINE);
        at !== -1;
        at = chunk.indexOf(NEWLINE, at + 1)
      )
        newlines += 1
    }
    const text = yield* fileChunks({
      objects: input.objects,
      entry: input.entry,
      onChunk: (chunk) =>
        chunk.includes(0)
          ? Effect.succeed(false)
          : decodes(chunk).pipe(
              Effect.tap((decoded) =>
                decoded ? Effect.sync(() => countNewlines(chunk)) : Effect.void,
              ),
            ),
    })
    return text && (yield* decodes()) ? newlines + 1 : null
  })
}

function withoutByteOrderMark(chunk: Uint8Array, offset: number) {
  return offset === 0 &&
    UTF8_BYTE_ORDER_MARK.every((byte, index) => chunk[index] === byte)
    ? chunk.subarray(UTF8_BYTE_ORDER_MARK.length)
    : chunk
}

function prefixedLines(chunk: Uint8Array, prefix: number) {
  const lines = new Uint8Array(chunk.byteLength * 2)
  let prefixes = 0
  for (let index = 0; index < chunk.byteLength; index += 1) {
    const byte = chunk[index] ?? 0
    lines[index + prefixes] = byte
    if (byte === NEWLINE) {
      prefixes += 1
      lines[index + prefixes] = prefix
    }
  }
  return lines.subarray(0, chunk.byteLength + prefixes)
}

function streamedFullDiffArtifact(input: {
  readonly objects: ObjectStoreServiceApi
  readonly path: ManagedFileTreePath
  readonly before: ManagedFileEntry | undefined
  readonly after: ManagedFileEntry | undefined
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const encoder = new TextEncoder()
      const sides = [
        { entry: input.before, prefix: "-" },
        { entry: input.after, prefix: "+" },
      ] as const
      const counts: number[] = []
      for (const side of sides) {
        const lines =
          side.entry === undefined
            ? 1
            : yield* textLineCount({
                objects: input.objects,
                entry: side.entry,
              })
        if (lines === null) return null
        counts.push(lines)
      }
      const writer = yield* input.objects.openWriter({
        namespace: MANAGED_FILE_TREE_DIFF_OBJECT_NAMESPACE,
        mediaType: "text/x-diff",
      })
      yield* writer.append(
        encoder.encode(
          `--- a/${input.path}\n+++ b/${input.path}\n@@ -1,${counts[0]} +1,${counts[1]} @@`,
        ),
      )
      for (const side of sides) {
        yield* writer.append(encoder.encode(`\n${side.prefix}`))
        if (side.entry === undefined) continue
        const prefix = side.prefix.charCodeAt(0)
        const written = yield* fileChunks({
          objects: input.objects,
          entry: side.entry,
          onChunk: (chunk, offset) =>
            writer
              .append(
                prefixedLines(withoutByteOrderMark(chunk, offset), prefix),
              )
              .pipe(Effect.as(true)),
        })
        if (!written) return null
      }
      return yield* writer.commit
    }),
  )
}

const TEXT_DIFF_CONCURRENCY = 8

export function renderManagedFileTreeTextDiffs(input: {
  readonly objects: ObjectStoreServiceApi
  readonly changes: ReadonlyArray<ManagedTreeChange>
  readonly maxBytes: number
}) {
  const budget = settlementSummaryBudget({
    changes: managedTreeFileChanges(input.changes),
    maxBytes: input.maxBytes,
  })
  const bytesOf = (
    entry: Extract<ManagedFileTreeEntry, { readonly kind: "file" }> | undefined,
  ) =>
    entry === undefined
      ? Effect.succeed(new Uint8Array())
      : input.objects.getBytes({
          namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
          contentAddress: entry.blobAddress,
        })
  return Effect.gen(function* () {
    const read = yield* Effect.forEach(
      input.changes,
      (change) =>
        Effect.gen(function* () {
          const before = fileEntry(change.before)
          const after = fileEntry(change.after)
          const pair: "oversized" | readonly [Uint8Array, Uint8Array] | null =
            (before?.byteLength ?? 0) + (after?.byteLength ?? 0) >
            MANAGED_FILE_TREE_TEXT_DIFF_MAX_BYTES
              ? "oversized"
              : yield* Effect.all([bytesOf(before), bytesOf(after)]).pipe(
                  Effect.orElseSucceed(() => null),
                )
          return { change, before, after, pair }
        }),
      { concurrency: TEXT_DIFF_CONCURRENCY },
    )
    const decided = read.map(({ change, before, after, pair }) => {
      const managedPath = canonicalRelativePath(change.path)
      const failed: FolderTextDiff = {
        path: change.path,
        disposition: "failed",
        beforeText: null,
        afterText: null,
        unifiedDiff: null,
        fullDiffArtifactId: null,
      }
      if (pair === "oversized")
        return {
          managedPath,
          before,
          after,
          failed,
          diff: undefined,
          whole: undefined,
        }
      if (pair === null)
        return {
          managedPath,
          before,
          after,
          failed,
          diff: failed,
          whole: undefined,
        }
      const beforeText = textFromBytes(pair[0])
      const afterText = textFromBytes(pair[1])
      if (beforeText === null || afterText === null)
        return {
          managedPath,
          before,
          after,
          failed,
          diff: { ...failed, disposition: "binary" } satisfies FolderTextDiff,
          whole: undefined,
        }
      const rendered = boundedUnifiedDiff({
        path: managedPath,
        before: beforeText,
        after: afterText,
      })
      return beforeText.split("\n").length + afterText.split("\n").length >
        MANAGED_FILE_TREE_TEXT_DIFF_MAX_LINES || !budget.admits(rendered)
        ? {
            managedPath,
            before,
            after,
            failed,
            diff: undefined,
            whole: rendered.unifiedDiff ?? undefined,
          }
        : {
            managedPath,
            before,
            after,
            failed,
            diff: rendered,
            whole: undefined,
          }
    })
    return yield* Effect.forEach(
      decided,
      ({ managedPath, before, after, failed, diff, whole }) =>
        diff !== undefined
          ? Effect.succeed(diff)
          : (whole !== undefined
              ? input.objects.put({
                  namespace: MANAGED_FILE_TREE_DIFF_OBJECT_NAMESPACE,
                  content: whole,
                  mediaType: "text/x-diff",
                })
              : streamedFullDiffArtifact({
                  objects: input.objects,
                  path: managedPath,
                  before,
                  after,
                }).pipe(
                  Effect.withSpan("managed.text_diff.full_artifact", {
                    attributes: {
                      bytes:
                        (before?.byteLength ?? 0) + (after?.byteLength ?? 0),
                    },
                  }),
                )
            ).pipe(
              Effect.option,
              Effect.map(
                (artifact): FolderTextDiff =>
                  artifact._tag === "None"
                    ? failed
                    : artifact.value === null
                      ? { ...failed, disposition: "binary" }
                      : {
                          ...failed,
                          disposition: "oversized",
                          fullDiffArtifactId: decodeSpaceFolderArtifactId(
                            artifact.value.contentAddress,
                          ),
                        },
              ),
            ),
      { concurrency: TEXT_DIFF_CONCURRENCY },
    )
  })
}
