import type {
  ManagedFileTreeEntry,
  SpaceFolderId,
} from "@outer/gate/contracts/space-folders"
import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import type { FolderContentStore } from "@outer/services/folder-content"
import {
  isStagingFileName,
  rememberedFileStamp,
  stagingFileName,
  type RememberedFiles,
} from "@outer/services/sandbox"
import { FOLDER_SETTLEMENT_MAX_CHANGED_PATHS } from "@outer/services/folder-kind"
import { Effect, Option } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import { removeFolderIfEmpty } from "#outer/folders/empty-folder"
import { managedTreeEntriesEqual } from "#outer/folders/managed-file-tree"
import type { ManagedTreeChange } from "#outer/folders/managed-tree-objects"

type FolderState =
  | { readonly kind: "absent" }
  | {
      readonly kind: "file"
      readonly contentDigest: string
      readonly mode: number
    }
  | { readonly kind: "directory" }
  | { readonly kind: "symlink"; readonly target: string }
  | { readonly kind: "other" }

type OwnerFolderPublication =
  | { readonly outcome: "published" }
  | {
      readonly outcome: "conflict"
      readonly paths: ReadonlyArray<string>
      readonly message: string
    }

function publicationError(
  folderId: SpaceFolderId,
  message: string,
  cause: unknown,
) {
  return new SpaceFolderError({
    code: "provider_unavailable",
    message,
    folderId,
    cause,
  })
}

function matches(
  state: FolderState,
  entry: ManagedFileTreeEntry | undefined,
): boolean {
  if (entry === undefined) return state.kind === "absent"
  if (entry.kind === "directory") return state.kind === "directory"
  if (entry.kind === "symlink")
    return state.kind === "symlink" && state.target === entry.target
  return (
    state.kind === "file" &&
    state.contentDigest === entry.blobAddress &&
    state.mode === entry.mode
  )
}

const depth = (path: string) => path.split("/").length
const PUBLISH_CONCURRENCY = 16

export function mergeOwnerFolderEntries(input: {
  readonly synced: ReadonlyArray<ManagedFileTreeEntry>
  readonly folder: ReadonlyArray<ManagedFileTreeEntry>
  readonly head: ReadonlyArray<ManagedFileTreeEntry>
}) {
  const index = (entries: ReadonlyArray<ManagedFileTreeEntry>) =>
    new Map(entries.map((entry) => [entry.path, entry] as const))
  const synced = index(input.synced)
  const folderPath = index(input.folder)
  const head = index(input.head)
  const same = managedTreeEntriesEqual
  const keptFromFolder = new Set<string>()
  const chosen: Array<ManagedFileTreeEntry> = []
  for (const entryPath of [
    ...new Set([...synced.keys(), ...folderPath.keys(), ...head.keys()]),
  ].sort()) {
    const was = synced.get(entryPath)
    const owners = folderPath.get(entryPath)
    const merged = head.get(entryPath)
    const both = !same(was, owners) && !same(was, merged)
    if (both && !same(owners, merged)) keptFromFolder.add(entryPath)
    const selected = same(was, owners) ? merged : owners
    if (selected !== undefined) chosen.push(selected)
  }
  const directories = new Set<string>()
  const entries: Array<ManagedFileTreeEntry> = []
  for (const entry of chosen) {
    const parent = entry.path.split("/").slice(0, -1).join("/")
    if (parent !== "" && !directories.has(parent)) {
      keptFromFolder.add(entry.path)
      continue
    }
    if (entry.kind === "directory") directories.add(entry.path)
    entries.push(entry)
  }
  return { entries, keptFromFolder: [...keptFromFolder].sort() }
}

export function holdsVersionControl(folderPath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    for (const name of [".git", ".jj"])
      if (yield* fileSystem.exists(path.join(folderPath, name))) return true
    return false
  })
}

const EARLIER_MERGE_STAGING = /^\..+\.outer-merge$/u

export function isOwnerFolderMergeStaging(entryPath: string) {
  return isStagingFileName(entryPath.slice(entryPath.lastIndexOf("/") + 1))
}

export function removeOwnerFolderMergeStaging(folderPath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const walk = (directory: string): Effect.Effect<void, PlatformError> =>
      Effect.gen(function* () {
        for (const name of yield* fileSystem.readDirectory(directory)) {
          const absolute = path.join(directory, name)
          const linked = yield* fileSystem.readLink(absolute).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          )
          if (
            (isStagingFileName(name) || EARLIER_MERGE_STAGING.test(name)) &&
            (linked || (yield* fileSystem.stat(absolute)).type !== "Directory")
          ) {
            yield* fileSystem.remove(absolute, { force: true })
            continue
          }
          if (linked) continue
          if ((yield* fileSystem.stat(absolute)).type === "Directory")
            yield* walk(absolute)
        }
      })
    yield* walk(folderPath)
  })
}

export function publishManagedTreeIntoFolder(input: {
  readonly folderId: SpaceFolderId
  readonly folder: string
  readonly changes: ReadonlyArray<ManagedTreeChange>
  readonly content: FolderContentStore
  readonly remembered: RememberedFiles
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const baseEntries = new Map(
      input.changes.map((change) => [change.path, change.before] as const),
    )
    const targetEntries = new Map(
      input.changes.map((change) => [change.path, change.after] as const),
    )
    const changed = input.changes.map((change) => change.path)
    const folderAt = (absolute: string) =>
      Effect.gen(function* () {
        if (
          Option.isSome(
            yield* fileSystem.readLink(absolute).pipe(Effect.option),
          )
        )
          return false
        const info = yield* fileSystem.stat(absolute).pipe(Effect.option)
        return Option.isSome(info) && info.value.type === "Directory"
      })
    const ensureNoSymlinkAncestors = (entryPath: string) =>
      Effect.gen(function* () {
        const segments = entryPath.split("/").slice(0, -1)
        let current = input.folder
        for (const segment of segments) {
          current = path.join(current, segment)
          const link = yield* fileSystem.readLink(current).pipe(Effect.option)
          if (Option.isSome(link)) {
            yield* Effect.fail(
              publicationError(
                input.folderId,
                `${entryPath} passes through a symbolic link in the folder, so the merge refused to follow it.`,
                undefined,
              ),
            )
          }
        }
      })
    const observe = (entryPath: string) =>
      Effect.gen(function* () {
        yield* ensureNoSymlinkAncestors(entryPath)
        const absolute = path.join(input.folder, entryPath)
        const link = yield* fileSystem.readLink(absolute).pipe(Effect.option)
        if (link._tag === "Some")
          return { kind: "symlink", target: link.value } as const
        const info = yield* fileSystem.stat(absolute).pipe(Effect.option)
        if (info._tag === "None") return { kind: "absent" } as const
        if (info.value.type === "Directory")
          return { kind: "directory" } as const
        if (info.value.type !== "File") return { kind: "other" } as const
        const known = input.remembered.files.get(entryPath)
        const stamp = yield* rememberedFileStamp(absolute)
        const stored =
          known !== undefined &&
          known.stamp === stamp.stamp &&
          (yield* input.remembered.stored(known.contentDigest))
            ? known
            : yield* input.content.importFile(absolute)
        return {
          kind: "file",
          contentDigest: stored.contentDigest,
          mode: info.value.mode & 0o777,
        } as const
      })
    const writeEntry = (entryPath: string, entry: ManagedFileTreeEntry) =>
      Effect.gen(function* () {
        yield* ensureNoSymlinkAncestors(entryPath)
        const absolute = path.join(input.folder, entryPath)
        yield* fileSystem.makeDirectory(path.dirname(absolute), {
          recursive: true,
        })
        if (entry.kind === "directory") {
          if (!(yield* folderAt(absolute)))
            yield* fileSystem.remove(absolute, { force: true })
          yield* fileSystem.makeDirectory(absolute, { recursive: true })
          return
        }
        if (
          (yield* folderAt(absolute)) &&
          !(yield* removeFolderIfEmpty(absolute))
        )
          yield* Effect.fail(
            new Error(
              `${entryPath} is still a folder holding files, so it cannot become a ${entry.kind === "symlink" ? "link" : "file"}.`,
            ),
          )
        const staged = path.join(path.dirname(absolute), stagingFileName())
        yield* fileSystem.remove(staged, { force: true })
        if (entry.kind === "symlink")
          yield* fileSystem.symlink(entry.target, staged)
        else {
          yield* input.content.exportFile({
            contentDigest: entry.blobAddress,
            byteLength: entry.byteLength,
            targetPath: staged,
          })
          yield* fileSystem.chmod(staged, entry.mode)
          const now = new Date()
          yield* fileSystem.utimes(staged, now, now)
        }
        yield* fileSystem.rename(staged, absolute)
        if (entry.kind === "file") {
          const stamp = yield* rememberedFileStamp(absolute)
          input.remembered.files.set(entryPath, {
            stamp: stamp.stamp,
            cloned: stamp.cloned,
            contentDigest: entry.blobAddress,
            byteLength: entry.byteLength,
          })
        }
      })
    const planned: Array<{
      readonly path: string
      readonly entry: ManagedFileTreeEntry | undefined
    }> = []
    const conflicts: Array<string> = []
    const observed = yield* Effect.forEach(
      changed,
      (entryPath) =>
        observe(entryPath).pipe(
          Effect.map((state: FolderState) => ({ entryPath, state })),
        ),
      { concurrency: PUBLISH_CONCURRENCY },
    )
    for (const { entryPath, state } of observed) {
      const wanted = targetEntries.get(entryPath)
      if (matches(state, wanted)) continue
      if (matches(state, baseEntries.get(entryPath)))
        planned.push({ path: entryPath, entry: wanted })
      else conflicts.push(entryPath)
    }
    const plannedRemovals = new Set(
      planned
        .filter((step) => step.entry === undefined)
        .map((step) => step.path),
    )
    const folderPaths = new Set(
      observed
        .filter(({ state }) => state.kind === "directory")
        .map(({ entryPath }) => entryPath),
    )
    for (const step of planned) {
      if (
        step.entry === undefined ||
        step.entry.kind === "directory" ||
        !folderPaths.has(step.path)
      )
        continue
      const inside = yield* fileSystem.readDirectory(
        path.join(input.folder, step.path),
        { recursive: true },
      )
      if (inside.some((name) => !plannedRemovals.has(`${step.path}/${name}`)))
        conflicts.push(step.path)
    }
    if (conflicts.length > 0)
      return {
        outcome: "conflict",
        paths: conflicts.slice(0, FOLDER_SETTLEMENT_MAX_CHANGED_PATHS),
        message: `The folder changed under the merge at ${conflicts.length} path${conflicts.length === 1 ? "" : "s"} the merge also changes; the folder was left as it is.`,
      } satisfies OwnerFolderPublication
    const removals = planned
      .filter((step) => step.entry === undefined)
      .sort((left, right) => depth(right.path) - depth(left.path))
    for (const step of removals) {
      yield* ensureNoSymlinkAncestors(step.path)
      const absolute = path.join(input.folder, step.path)
      if (yield* folderAt(absolute)) yield* removeFolderIfEmpty(absolute)
      else yield* fileSystem.remove(absolute, { force: true })
    }
    for (const step of removals) input.remembered.files.delete(step.path)
    const writes = new Map<number, Array<(typeof planned)[number]>>()
    for (const step of planned)
      if (step.entry !== undefined)
        writes.set(depth(step.path), [
          ...(writes.get(depth(step.path)) ?? []),
          step,
        ])
    for (const [, level] of [...writes].sort(([left], [right]) => left - right))
      yield* Effect.forEach(
        level,
        (step) => writeEntry(step.path, step.entry!),
        { concurrency: PUBLISH_CONCURRENCY, discard: true },
      )
    return { outcome: "published" } satisfies OwnerFolderPublication
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SpaceFolderError
        ? cause
        : publicationError(
            input.folderId,
            "The merge could not be written into the owner's folder.",
            cause,
          ),
    ),
  )
}
