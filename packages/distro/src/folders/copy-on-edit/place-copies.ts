import {
  type FolderLogicalMaterializationSet,
  folderTreeSymbolicLinkRefusal,
  folderTreeSymbolicLinkRefusalMessage,
} from "@outer/gate/contracts/space-folders"
import type { FolderContentStore } from "@outer/services/folder-content"
import {
  type RememberedFiles,
  writeFolderTreeEntries,
} from "@outer/services/sandbox"
import { Effect, Option, Result } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

const REMEMBERED_FOLDERS = 16

type Entry = FolderLogicalMaterializationSet[number]["entries"][number]

export function placeCopyWorkspaceId(copyId: string) {
  return `folder_workspace:${copyId}`
}

export function placeViewWorkspaceId(input: {
  readonly taskId: string
  readonly folderId: string
  readonly versionId: string
}) {
  return `folder_workspace:view:${encodeURIComponent(input.taskId)}:${encodeURIComponent(input.folderId)}:${encodeURIComponent(input.versionId)}`
}

export function rememberedFolders(stored: FolderContentStore["hold"]) {
  const held = new Map<string, RememberedFiles>()
  return (folderPath: string): RememberedFiles => {
    const known = held.get(folderPath)
    if (known !== undefined) {
      held.delete(folderPath)
      held.set(folderPath, known)
      return known
    }
    const made: RememberedFiles = { files: new Map(), stored }
    held.set(folderPath, made)
    for (const oldest of held.keys()) {
      if (held.size <= REMEMBERED_FOLDERS) break
      held.delete(oldest)
    }
    return made
  }
}

export type PlaceCopyListing = Map<string, Entry>

export type PlaceCopyChanges = {
  readonly removed: ReadonlyArray<string>
  readonly changed: ReadonlyArray<Entry>
}

export type PlaceCopyReturned =
  | { readonly kind: "full"; readonly entries: ReadonlyArray<Entry> }
  | {
      readonly kind: "changes"
      readonly entries: ReadonlyArray<Entry>
      readonly removed: ReadonlyArray<string>
    }

function entriesByPath(entries: ReadonlyArray<Entry>): PlaceCopyListing {
  return new Map(entries.map((entry) => [entry.path, entry] as const))
}

export function placeCopyListing(pages: FolderLogicalMaterializationSet) {
  return entriesByPath(pages.flatMap((page) => page.entries))
}

function sameEntry(given: Entry, returned: Entry) {
  if (given.kind !== returned.kind) return false
  if (given.kind === "directory" && returned.kind === "directory")
    return given.mode === returned.mode
  if (given.kind === "file" && returned.kind === "file")
    return (
      given.contentDigest === returned.contentDigest &&
      given.mode === returned.mode
    )
  return (
    given.kind === "symlink" &&
    returned.kind === "symlink" &&
    given.target === returned.target
  )
}

function longestFirst(paths: Iterable<string>) {
  return [...new Set(paths)].sort((left, right) => right.length - left.length)
}

export function underAny(entryPath: string, folderPaths: ReadonlySet<string>) {
  for (
    let slash = entryPath.lastIndexOf("/");
    slash > 0;
    slash = entryPath.lastIndexOf("/", slash - 1)
  )
    if (folderPaths.has(entryPath.slice(0, slash))) return true
  return false
}

type PlaceCopyPlan = PlaceCopyChanges & {
  readonly settle: () => PlaceCopyListing
  readonly unheld: ReadonlyArray<string>
}

function linkRefusalAfter(
  held: PlaceCopyListing,
  removed: ReadonlyArray<string>,
  arriving: ReadonlyArray<Entry>,
) {
  if (
    !arriving.some((entry) => entry.kind === "symlink") &&
    ![...held.values()].some((entry) => entry.kind === "symlink")
  )
    return undefined
  const next = new Map(held)
  const folderPaths = new Set(
    removed.filter((gone) => held.get(gone)?.kind === "directory"),
  )
  for (const gone of removed) next.delete(gone)
  if (folderPaths.size > 0)
    for (const entryPath of next.keys())
      if (underAny(entryPath, folderPaths)) next.delete(entryPath)
  for (const entry of arriving) next.set(entry.path, entry)
  const refusal = folderTreeSymbolicLinkRefusal([...next.values()])
  return refusal === undefined
    ? undefined
    : `${folderTreeSymbolicLinkRefusalMessage(refusal)} Nothing the place changed was taken back.`
}

export function absentFromListing(
  held: PlaceCopyListing,
  returned: ReadonlyArray<Entry>,
) {
  const listed = new Set(returned.map((entry) => entry.path))
  return [...held.values()].flatMap((entry) =>
    listed.has(entry.path)
      ? []
      : [{ path: entry.path, directory: entry.kind === "directory" }],
  )
}

export function heldAmong(
  held: PlaceCopyListing,
  paths: ReadonlyArray<string>,
) {
  return paths.flatMap((entryPath) => {
    const entry = held.get(entryPath)
    return entry === undefined
      ? []
      : [{ path: entryPath, directory: entry.kind === "directory" }]
  })
}

export function placeCopyChanges(
  held: PlaceCopyListing,
  returned: PlaceCopyReturned,
  ignored: ReadonlySet<string> = new Set(),
): Result.Result<PlaceCopyPlan, string> {
  if (returned.kind === "full") {
    const next = entriesByPath(returned.entries)
    const settled = new Map(next)
    for (const entryPath of ignored) {
      const entry = held.get(entryPath)
      if (entry !== undefined && !settled.has(entryPath))
        settled.set(entryPath, entry)
    }
    const refusal = folderTreeSymbolicLinkRefusal([...settled.values()])
    if (refusal !== undefined)
      return Result.fail(folderTreeSymbolicLinkRefusalMessage(refusal))
    return Result.succeed({
      removed: longestFirst(
        [...held.values()]
          .filter((entry) => {
            const kept = next.get(entry.path)
            if (kept === undefined) return !ignored.has(entry.path)
            return kept.kind !== entry.kind
          })
          .map((entry) => entry.path),
      ),
      changed: [...next.values()].filter((entry) => {
        const before = held.get(entry.path)
        return before === undefined || !sameEntry(before, entry)
      }),
      settle: () => settled,
      unheld: [],
    })
  }
  const arriving = returned.entries
  const named = returned.removed.filter((gone) => !ignored.has(gone))
  const leaving = named.filter((gone) => held.has(gone))
  const unheld = named.filter((gone) => !held.has(gone))
  const replaced = arriving
    .filter((entry) => {
      const before = held.get(entry.path)
      return before !== undefined && before.kind !== entry.kind
    })
    .map((entry) => entry.path)
  const linkRefusal = linkRefusalAfter(
    held,
    [...leaving, ...replaced],
    arriving,
  )
  if (linkRefusal !== undefined) return Result.fail(linkRefusal)
  return Result.succeed({
    unheld,
    removed: longestFirst([...leaving, ...replaced]),
    changed: arriving.filter((entry) => {
      const before = held.get(entry.path)
      return before === undefined || !sameEntry(before, entry)
    }),
    settle: () => {
      const folderPaths = new Set(
        [...leaving, ...replaced].filter(
          (gone) => held.get(gone)?.kind === "directory",
        ),
      )
      for (const gone of leaving) held.delete(gone)
      if (folderPaths.size > 0)
        for (const entryPath of held.keys())
          if (underAny(entryPath, folderPaths)) held.delete(entryPath)
      for (const entry of arriving) held.set(entry.path, entry)
      return held
    },
  })
}

export function applyPlaceCopyChanges(input: {
  readonly root: string
  readonly changes: PlaceCopyChanges
  readonly content: Pick<FolderContentStore, "exportFile">
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const unlinked = new Set<string>()
    for (const removedPath of input.changes.removed) {
      const parts = removedPath.split("/")
      for (let depth = 1; depth < parts.length; depth++) {
        const above = parts.slice(0, depth).join("/")
        if (unlinked.has(above)) continue
        if (
          Option.isSome(
            yield* fileSystem
              .readLink(path.join(input.root, above))
              .pipe(Effect.option),
          )
        )
          return yield* Effect.fail(
            new Error(
              `What the Task's place removed, ${removedPath}, lies beneath a symbolic link in the Task's copy, so nothing was removed.`,
            ),
          )
        unlinked.add(above)
      }
    }
    yield* Effect.forEach(
      input.changes.removed,
      (removedPath) =>
        fileSystem.remove(path.join(input.root, ...removedPath.split("/")), {
          recursive: true,
          force: true,
        }),
      { discard: true },
    )
    return yield* writeFolderTreeEntries({
      root: input.root,
      entries: input.changes.changed,
      content: input.content,
    })
  })
}
