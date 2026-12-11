import {
  type ManagedFileTree,
  type ManagedFileTreeNodeEntry,
  SpaceFolderError,
  type SpaceFolderId,
} from "@outer/gate/contracts/space-folders"
import type { FolderContentStore } from "@outer/services/folder-content"
import {
  readDirectoryStats,
  type RememberedFile,
  type RememberedFiles,
  type FolderDirectoryEntryStat,
} from "@outer/services/sandbox"
import { Context, Effect } from "effect"
import * as Semaphore from "effect/Semaphore"
import { FileSystem } from "effect/FileSystem"
import type { Path } from "effect/Path"
import {
  IGNORE_FILE,
  type IgnoreScope,
  ignoreScope,
} from "@outer/gate/contracts/ignore-scope"
import {
  comparePaths,
  type ManagedTrees,
  sameNodeEntry,
} from "#outer/folders/managed-tree-objects"
import { isOwnerFolderMergeStaging } from "#outer/folders/owner-folder-tree"

const SEAL_DIRECTORY_CONCURRENCY = 16
const directoryReads = Semaphore.makeUnsafe(32)
export const SealPace = Context.Reference<Semaphore.Semaphore | null>(
  "@outer/distro/SealPace",
  { defaultValue: () => null },
)

type SealSource =
  | { readonly kind: "version" }
  | {
      readonly kind: "folder"
      readonly known: (relative: string) => RememberedFile | undefined
    }
  | {
      readonly kind: "record"
      readonly remembered: RememberedFiles
      readonly settledBefore: number
    }

const recordsEverything: IgnoreScope = {
  ignores: () => false,
  including: () => recordsEverything,
}

function sealError(folderId: SpaceFolderId, message: string, cause?: unknown) {
  return new SpaceFolderError({
    code: "provider_unavailable",
    message,
    folderId,
    ...(cause === undefined ? {} : { cause }),
  })
}

function child(prefix: string, name: string) {
  return prefix === "" ? name : `${prefix}/${name}`
}

export function sealManagedTree(input: {
  readonly trees: ManagedTrees
  readonly content: FolderContentStore
  readonly folderId: SpaceFolderId
  readonly root: string
  readonly base: string
  readonly copiedAt: number
  readonly source: SealSource
  readonly leaveOut: ReadonlyArray<string>
  readonly leftOutOfCheckout?: ReadonlyArray<string>
}) {
  const { trees } = input
  const leftOut = (relative: string) =>
    input.leaveOut.some(
      (held) => relative === held || relative.startsWith(`${held}/`),
    )
  const without = input.leftOutOfCheckout ?? []
  const notCheckedOut = (relative: string) =>
    without.some(
      (folderPath) =>
        relative === folderPath || relative.startsWith(`${folderPath}/`),
    )
  const aboveNotCheckedOut = (relative: string) =>
    without.some((folderPath) => folderPath.startsWith(`${relative}/`))
  const failed = (message: string) => (cause: unknown) =>
    cause instanceof SpaceFolderError
      ? cause
      : sealError(input.folderId, message, cause)

  const ignoredOnly = (
    address: string,
    prefix: string,
    scope: IgnoreScope,
  ): Effect.Effect<string | undefined, SpaceFolderError> =>
    Effect.gen(function* () {
      const kept: Array<ManagedFileTreeNodeEntry> = []
      for (const entry of (yield* trees.read(address)).entries) {
        const relative = child(prefix, entry.name)
        if (
          notCheckedOut(relative) ||
          scope.ignores(relative, entry.kind === "directory")
        ) {
          kept.push(entry)
          continue
        }
        if (entry.kind !== "directory") continue
        const below = yield* ignoredOnly(entry.tree, relative, scope)
        if (below !== undefined) kept.push({ ...entry, tree: below })
      }
      return kept.length === 0 ? undefined : yield* trees.write(kept)
    })

  const untouchedEntry = (
    stat: FolderDirectoryEntryStat,
    relative: string,
    was: ManagedFileTreeNodeEntry | undefined,
  ): ManagedFileTreeNodeEntry | undefined => {
    if (input.source.kind === "record") {
      const known = input.source.remembered.files.get(relative)
      return known !== undefined &&
        known.stamp === stat.stamp.stamp &&
        was?.kind === "file" &&
        was.blobAddress === known.contentDigest
        ? { ...was, mode: stat.mode }
        : undefined
    }
    const CLOCK_GRANULARITY_MS = 50
    if (stat.ctime >= input.copiedAt - CLOCK_GRANULARITY_MS) return undefined
    if (input.source.kind === "version")
      return was?.kind === "file" && was.byteLength === stat.size
        ? { ...was, mode: stat.mode }
        : undefined
    const known = input.source.known(relative)
    return known !== undefined &&
      known.cloned === stat.stamp.cloned &&
      was?.kind === "file" &&
      was.blobAddress === known.contentDigest
      ? { ...was, mode: stat.mode }
      : undefined
  }

  const fileEntry = (
    stat: FolderDirectoryEntryStat,
    absolute: string,
    relative: string,
  ) =>
    Effect.gen(function* () {
      const source = input.source
      if (source.kind === "record") {
        const known = source.remembered.files.get(relative)
        const stored =
          known !== undefined &&
          known.stamp === stat.stamp.stamp &&
          (yield* source.remembered.stored(known.contentDigest))
            ? known
            : yield* input.content.importFile(absolute)
        if (
          stat.stamp.mtime < source.settledBefore &&
          stat.stamp.ctime < source.settledBefore
        )
          source.remembered.files.set(relative, {
            stamp: stat.stamp.stamp,
            cloned: stat.stamp.cloned,
            contentDigest: stored.contentDigest,
            byteLength: stored.byteLength,
          })
        return {
          kind: "file",
          name: stat.name,
          blobAddress: stored.contentDigest,
          byteLength: stored.byteLength,
          mode: stat.mode,
        } satisfies ManagedFileTreeNodeEntry
      }
      const known =
        stat.ctime < input.copiedAt - 50 && source.kind === "folder"
          ? source.known(relative)
          : undefined
      const stored =
        known !== undefined &&
        known.cloned === stat.stamp.cloned &&
        (yield* input.content.has(known.contentDigest))
          ? known
          : yield* input.content.importFile(absolute)
      return {
        kind: "file",
        name: stat.name,
        blobAddress: stored.contentDigest,
        byteLength: stored.byteLength,
        mode: stat.mode,
      } satisfies ManagedFileTreeNodeEntry
    })

  const sealDirectory = (
    absolute: string,
    prefix: string,
    base: ManagedFileTree | undefined,
    baseAddress: string | undefined,
    inherited: IgnoreScope,
  ): Effect.Effect<string, SpaceFolderError, FileSystem | Path> =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const listed = yield* directoryReads
        .withPermits(1)(readDirectoryStats(absolute))
        .pipe(
          Effect.mapError(
            failed(`The folder's ${prefix || "root"} could not be read.`),
          ),
        )
      const staged =
        input.source.kind === "record"
          ? listed.filter(
              (stat) =>
                stat.kind !== "directory" &&
                isOwnerFolderMergeStaging(stat.name),
            )
          : []
      yield* Effect.forEach(
        staged,
        (stat) =>
          fileSystem
            .remove(`${absolute}/${stat.name}`, { force: true })
            .pipe(
              Effect.mapError(
                failed(
                  `The merge's staging file ${stat.name} could not be removed.`,
                ),
              ),
            ),
        { discard: true },
      )
      const stats = listed.filter(
        (stat) =>
          !staged.includes(stat) &&
          !(stat.kind !== "directory" && isOwnerFolderMergeStaging(stat.name)),
      )
      const MAX_IGNORE_FILE_BYTES = 1024 * 1024
      const ignoreStat =
        input.source.kind !== "record"
          ? stats.find(
              (stat) => stat.name === IGNORE_FILE && stat.kind === "file",
            )
          : undefined
      if (ignoreStat !== undefined && ignoreStat.size > MAX_IGNORE_FILE_BYTES) {
        return yield* sealError(
          input.folderId,
          `The ignore rules file at ${child(prefix, IGNORE_FILE)} is too large (${ignoreStat.size} bytes; limit is ${MAX_IGNORE_FILE_BYTES} bytes).`,
        )
      }
      const scope =
        ignoreStat !== undefined
          ? inherited.including(
              prefix,
              yield* fileSystem
                .readFileString(`${absolute}/${IGNORE_FILE}`)
                .pipe(
                  Effect.mapError(
                    failed(
                      `The ignore rules of ${prefix || "the root"} could not be read.`,
                    ),
                  ),
                ),
            )
          : inherited
      const baseByName = new Map(
        (base?.entries ?? []).map((entry) => [entry.name, entry] as const),
      )
      const kept = stats.filter((stat) => {
        const relative = child(prefix, stat.name)
        return (
          !leftOut(relative) &&
          !notCheckedOut(relative) &&
          !scope.ignores(relative, stat.kind === "directory")
        )
      })
      for (const stat of kept) {
        const relative = child(prefix, stat.name)
        if (stat.kind !== "directory" && aboveNotCheckedOut(relative))
          return yield* sealError(
            input.folderId,
            `${relative} is a ${stat.kind === "symlink" ? "link" : "file"} in the Task's copy, but ${without.filter((folderPath) => folderPath.startsWith(`${relative}/`)).join(", ")} inside it ${without.filter((folderPath) => folderPath.startsWith(`${relative}/`)).length === 1 ? "was" : "were"} left out of its checkout, so the copy is not sealed; make ${relative} a folder again.`,
          )
      }
      const keptNames = new Set(kept.map((stat) => stat.name))
      const chosen: Array<ManagedFileTreeNodeEntry> = []
      for (const entry of base?.entries ?? []) {
        if (keptNames.has(entry.name)) continue
        const relative = child(prefix, entry.name)
        if (
          notCheckedOut(relative) ||
          scope.ignores(relative, entry.kind === "directory")
        ) {
          chosen.push(entry)
          continue
        }
        if (entry.kind !== "directory") continue
        if (
          stats.some(
            (stat) => stat.name === entry.name && stat.kind !== "directory",
          )
        ) {
          if (aboveNotCheckedOut(relative))
            return yield* sealError(
              input.folderId,
              `${relative} is no longer a folder in the Task's copy, but ${without.filter((folderPath) => folderPath.startsWith(`${relative}/`)).join(", ")} inside it ${without.filter((folderPath) => folderPath.startsWith(`${relative}/`)).length === 1 ? "was" : "were"} left out of its checkout, so the copy is not sealed; make ${relative} a folder again.`,
            )
          continue
        }
        const below = yield* ignoredOnly(entry.tree, relative, scope)
        if (below !== undefined) chosen.push({ ...entry, tree: below })
      }
      const pending: Array<FolderDirectoryEntryStat> = []
      for (const stat of kept) {
        const was = baseByName.get(stat.name)
        if (stat.kind === "symlink") {
          chosen.push({
            kind: "symlink",
            name: stat.name,
            target: stat.target ?? "",
          })
          continue
        }
        const reused =
          stat.kind === "file"
            ? untouchedEntry(stat, child(prefix, stat.name), was)
            : undefined
        if (reused === undefined) pending.push(stat)
        else {
          counts.reused += 1
          chosen.push(reused)
        }
      }
      const sealed = yield* Effect.forEach(
        pending,
        (
          stat,
        ): Effect.Effect<
          ManagedFileTreeNodeEntry,
          SpaceFolderError,
          FileSystem | Path
        > =>
          Effect.gen(function* () {
            const relative = child(prefix, stat.name)
            const entryPath = `${absolute}/${stat.name}`
            const was = baseByName.get(stat.name)
            if (stat.kind === "directory") {
              const below =
                was?.kind === "directory"
                  ? yield* trees.read(was.tree)
                  : undefined
              return {
                kind: "directory",
                name: stat.name,
                mode: stat.mode,
                tree: yield* sealDirectory(
                  entryPath,
                  relative,
                  below,
                  was?.kind === "directory" ? was.tree : undefined,
                  scope,
                ),
              } satisfies ManagedFileTreeNodeEntry
            }
            if (stat.kind !== "file")
              return yield* sealError(
                input.folderId,
                `Folder tree capture refuses special entry ${relative}.`,
              )
            counts.read += 1
            const reading = fileEntry(stat, entryPath, relative)
            const pace = yield* SealPace
            return yield* (
              pace === null ? reading : pace.withPermits(1)(reading)
            ).pipe(
              Effect.mapError(failed(`${relative} could not be recorded.`)),
            )
          }),
        { concurrency: SEAL_DIRECTORY_CONCURRENCY },
      )
      chosen.push(...sealed)
      chosen.sort((left, right) => comparePaths(left.name, right.name))
      if (
        base !== undefined &&
        baseAddress !== undefined &&
        base.entries.length === chosen.length &&
        base.entries.every((entry, index) =>
          sameNodeEntry(entry, chosen[index]),
        )
      )
        return baseAddress
      counts.written += 1
      return yield* trees.write(chosen)
    })

  const counts = { reused: 0, read: 0, written: 0 }
  return Effect.gen(function* () {
    const root = yield* sealDirectory(
      input.root,
      "",
      yield* trees.read(input.base),
      input.base,
      input.source.kind === "record" ? recordsEverything : ignoreScope(),
    )
    yield* Effect.annotateCurrentSpan({
      reusedFiles: counts.reused,
      readFiles: counts.read,
      writtenDirectories: counts.written,
    })
    return root
  }).pipe(Effect.withSpan("managed.seal.walk"))
}
