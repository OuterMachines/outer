import { PEER_PROTOCOL_VERSION } from "@outer/gate/contracts/computer-pairing"
import { decodePeerMessage } from "@outer/gate/contracts/peer-wire"
import {
  decodeManagedFileTree,
  MANAGED_FILE_TREE_SCHEMA_VERSION,
  type ManagedFileTree,
  type ManagedFileTreeEntry,
  type ManagedFileTreeNodeEntry,
  type ManagedTreeEdits,
  SpaceFolderError,
} from "@outer/gate/contracts/space-folders"
import {
  ENTRIES_IN_ONE_CLONE,
  type FolderEntryCount,
} from "@outer/services/clone-tree"
import type { ObjectStoreServiceApi } from "@outer/services/object-store"
import { FOLDER_CONTENT_NAMESPACE } from "@outer/services/folder-content"
import { foldingFolderPaths } from "@outer/services/sandbox"
import { Effect } from "effect"

type ManagedTreeFileEntry = Extract<
  ManagedFileTreeNodeEntry,
  { readonly kind: "file" }
>
export const MANAGED_FILE_TREE_OBJECT_NAMESPACE = FOLDER_CONTENT_NAMESPACE
const MANAGED_FILE_TREE_MEDIA_TYPE =
  "application/vnd.outer.managed-file-tree+json"
const CACHED_TREE_ENTRIES = 2_000_000
const COUNTED_TREES = 400_000
const NEW_DIRECTORY_MODE = 0o755

export type ManagedTreeChange = {
  readonly path: string
  readonly before: ManagedFileTreeEntry | undefined
  readonly after: ManagedFileTreeEntry | undefined
}

type ManagedTreeEdit = {
  readonly path: string
  readonly entry: ManagedFileTreeEntry | ManagedFileTreeNodeEntry | undefined
}

type ManagedTreeMerge = {
  readonly root: string
  readonly conflicts: ReadonlyArray<string>
}

type TreeCache = {
  readonly trees: Map<string, ManagedFileTree>
  readonly counted: Map<string, number>
  size: number
}

const caches = new WeakMap<ObjectStoreServiceApi, TreeCache>()

function treeError(message: string, cause?: unknown) {
  return new SpaceFolderError({
    code: "provider_unavailable",
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export function comparePaths(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}

function child(prefix: string, name: string) {
  return prefix === "" ? name : `${prefix}/${name}`
}

function parentPath(path: string) {
  const slash = path.lastIndexOf("/")
  return slash === -1 ? "" : path.slice(0, slash)
}

export function flatEntry(
  path: string,
  entry: ManagedFileTreeNodeEntry,
): ManagedFileTreeEntry {
  return entry.kind === "file"
    ? {
        kind: "file",
        path,
        blobAddress: entry.blobAddress,
        byteLength: entry.byteLength,
        mode: entry.mode,
      }
    : entry.kind === "directory"
      ? { kind: "directory", path, mode: entry.mode }
      : { kind: "symlink", path, target: entry.target }
}

export function sameNodeEntry(
  left: ManagedFileTreeNodeEntry | undefined,
  right: ManagedFileTreeNodeEntry | undefined,
) {
  if (left === undefined || right === undefined) return left === right
  if (left.name !== right.name) return false
  if (left.kind === "directory")
    return (
      right.kind === "directory" &&
      left.mode === right.mode &&
      left.tree === right.tree
    )
  if (left.kind === "symlink")
    return right.kind === "symlink" && left.target === right.target
  return (
    right.kind === "file" &&
    left.mode === right.mode &&
    left.blobAddress === right.blobAddress &&
    left.byteLength === right.byteLength
  )
}

function sameFlatEntry(
  left: ManagedFileTreeNodeEntry | undefined,
  right: ManagedFileTreeNodeEntry | undefined,
) {
  if (left?.kind === "directory" && right?.kind === "directory")
    return left.mode === right.mode
  return sameNodeEntry(left, right)
}

function absentOrDirectory(entry: ManagedFileTreeNodeEntry | undefined) {
  return entry === undefined || entry.kind === "directory"
}

function mergedMode(
  was: { readonly mode: number } | undefined,
  task: { readonly mode: number },
  folder: { readonly mode: number },
) {
  if (was === undefined || task.mode === was.mode) return folder.mode
  return folder.mode === was.mode || folder.mode === task.mode
    ? task.mode
    : undefined
}

function entriesByName(tree: ManagedFileTree) {
  return new Map(tree.entries.map((entry) => [entry.name, entry] as const))
}

export function managedTrees(objects: ObjectStoreServiceApi) {
  const cache = caches.get(objects) ?? {
    trees: new Map(),
    counted: new Map(),
    size: 0,
  }
  caches.set(objects, cache)
  const remember = (address: string, tree: ManagedFileTree) => {
    if (cache.trees.has(address)) return
    cache.trees.set(address, tree)
    cache.size += tree.entries.length + 1
    for (const [oldest, dropped] of cache.trees) {
      if (cache.size <= CACHED_TREE_ENTRIES) break
      cache.trees.delete(oldest)
      cache.size -= dropped.entries.length + 1
    }
  }

  const read = (
    address: string,
  ): Effect.Effect<ManagedFileTree, SpaceFolderError> => {
    const cached = cache.trees.get(address)
    if (cached !== undefined) return Effect.succeed(cached)
    return objects
      .get({
        namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
        contentAddress: address,
      })
      .pipe(
        Effect.mapError((cause) =>
          treeError(`Managed tree ${address} is unavailable.`, cause),
        ),
        Effect.flatMap((content) =>
          Effect.try({
            try: () => decodeManagedFileTree(JSON.parse(content)),
            catch: (cause) =>
              new SpaceFolderError({
                code: "manifest_invalid",
                message: `Managed tree ${address} failed its schema.`,
                cause,
              }),
          }),
        ),
        Effect.tap((tree) => Effect.sync(() => remember(address, tree))),
      )
  }

  const write = (entries: ReadonlyArray<ManagedFileTreeNodeEntry>) =>
    Effect.gen(function* () {
      const tree = yield* Effect.try({
        try: () =>
          decodeManagedFileTree({
            schemaVersion: MANAGED_FILE_TREE_SCHEMA_VERSION,
            entries: [...entries].sort((left, right) =>
              comparePaths(left.name, right.name),
            ),
          }),
        catch: (cause) =>
          new SpaceFolderError({
            code: "manifest_invalid",
            message: "A managed tree could not be stated.",
            cause,
          }),
      })
      const stored = yield* objects
        .put({
          namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
          content: JSON.stringify(tree),
          mediaType: MANAGED_FILE_TREE_MEDIA_TYPE,
        })
        .pipe(
          Effect.mapError((cause) =>
            treeError("A managed tree could not be stored.", cause),
          ),
        )
      remember(stored.contentAddress, tree)
      return stored.contentAddress
    })

  let emptyAddress: string | undefined
  const empty = Effect.suspend(() =>
    emptyAddress === undefined
      ? write([]).pipe(
          Effect.tap((address) =>
            Effect.sync(() => {
              emptyAddress = address
            }),
          ),
        )
      : Effect.succeed(emptyAddress),
  )

  const flatten = (root: string) =>
    Effect.gen(function* () {
      const entries: Array<ManagedFileTreeEntry> = []
      const visit = (
        address: string,
        prefix: string,
      ): Effect.Effect<void, SpaceFolderError> =>
        Effect.gen(function* () {
          for (const entry of (yield* read(address)).entries) {
            const path = child(prefix, entry.name)
            entries.push(flatEntry(path, entry))
            if (entry.kind === "directory") yield* visit(entry.tree, path)
          }
        })
      yield* visit(root, "")
      return entries.sort((left, right) => comparePaths(left.path, right.path))
    })

  const fromEntries = (flat: ReadonlyArray<ManagedFileTreeEntry>) =>
    Effect.gen(function* () {
      const modes = new Map<string, number>()
      for (const entry of flat)
        if (entry.kind === "directory") modes.set(entry.path, entry.mode)
      const directories = new Map<string, Map<string, ManagedFileTreeEntry>>([
        ["", new Map()],
      ])
      const directoryOf = (path: string): Map<string, ManagedFileTreeEntry> => {
        const known = directories.get(path)
        if (known !== undefined) return known
        const created = new Map<string, ManagedFileTreeEntry>()
        directories.set(path, created)
        directoryOf(parentPath(path)).set(path, {
          kind: "directory",
          path,
          mode: modes.get(path) ?? NEW_DIRECTORY_MODE,
        })
        return created
      }
      for (const entry of flat)
        if (entry.kind === "directory") directoryOf(entry.path)
        else directoryOf(parentPath(entry.path)).set(entry.path, entry)
      const build = (path: string): Effect.Effect<string, SpaceFolderError> =>
        Effect.gen(function* () {
          const nodes: Array<ManagedFileTreeNodeEntry> = []
          for (const entry of directories.get(path)?.values() ?? []) {
            const name = entry.path.slice(entry.path.lastIndexOf("/") + 1)
            nodes.push(
              entry.kind === "directory"
                ? {
                    kind: "directory",
                    name,
                    mode: entry.mode,
                    tree: yield* build(entry.path),
                  }
                : entry.kind === "file"
                  ? {
                      kind: "file",
                      name,
                      blobAddress: entry.blobAddress,
                      byteLength: entry.byteLength,
                      mode: entry.mode,
                    }
                  : { kind: "symlink", name, target: entry.target },
            )
          }
          return yield* write(nodes)
        })
      return yield* build("")
    })

  const expand = (
    address: string,
    prefix: string,
    side: "before" | "after",
    into: Array<ManagedTreeChange>,
  ): Effect.Effect<void, SpaceFolderError> =>
    Effect.gen(function* () {
      for (const entry of (yield* read(address)).entries) {
        const path = child(prefix, entry.name)
        const flat = flatEntry(path, entry)
        into.push(
          side === "before"
            ? { path, before: flat, after: undefined }
            : { path, before: undefined, after: flat },
        )
        if (entry.kind === "directory")
          yield* expand(entry.tree, path, side, into)
      }
    })

  const diffInto = (
    before: string,
    after: string,
    prefix: string,
    into: Array<ManagedTreeChange>,
  ): Effect.Effect<void, SpaceFolderError> =>
    Effect.gen(function* () {
      if (before === after) return
      const [left, right] = yield* Effect.all([read(before), read(after)])
      const leftByName = entriesByName(left)
      const rightByName = entriesByName(right)
      const names = [
        ...new Set([...leftByName.keys(), ...rightByName.keys()]),
      ].sort(comparePaths)
      for (const name of names) {
        const was = leftByName.get(name)
        const now = rightByName.get(name)
        if (sameNodeEntry(was, now)) continue
        const path = child(prefix, name)
        if (!sameFlatEntry(was, now))
          into.push({
            path,
            before: was === undefined ? undefined : flatEntry(path, was),
            after: now === undefined ? undefined : flatEntry(path, now),
          })
        if (was?.kind === "directory" && now?.kind === "directory")
          yield* diffInto(was.tree, now.tree, path, into)
        else {
          if (was?.kind === "directory")
            yield* expand(was.tree, path, "before", into)
          if (now?.kind === "directory")
            yield* expand(now.tree, path, "after", into)
        }
      }
    })

  const diff = (before: string, after: string) =>
    Effect.gen(function* () {
      const changes: Array<ManagedTreeChange> = []
      yield* diffInto(before, after, "", changes)
      return changes.sort((left, right) => comparePaths(left.path, right.path))
    })

  const lookup = (root: string, path: string) =>
    Effect.gen(function* () {
      let address = root
      const segments = path.split("/")
      for (const [index, name] of segments.entries()) {
        const found = (yield* read(address)).entries.find(
          (entry) => entry.name === name,
        )
        if (found === undefined) return undefined
        if (index === segments.length - 1) return found
        if (found.kind !== "directory") return undefined
        address = found.tree
      }
      return undefined
    })

  const nodeEntryOf = (
    name: string,
    entry: ManagedFileTreeEntry | ManagedFileTreeNodeEntry,
    current: ManagedFileTreeNodeEntry | undefined,
  ) =>
    Effect.gen(function* () {
      if (entry.kind === "file")
        return {
          kind: "file",
          name,
          blobAddress: entry.blobAddress,
          byteLength: entry.byteLength,
          mode: entry.mode,
        } satisfies ManagedFileTreeNodeEntry
      if (entry.kind === "symlink")
        return {
          kind: "symlink",
          name,
          target: entry.target,
        } satisfies ManagedFileTreeNodeEntry
      return {
        kind: "directory",
        name,
        mode: entry.mode,
        tree:
          "tree" in entry
            ? entry.tree
            : current?.kind === "directory"
              ? current.tree
              : yield* empty,
      } satisfies ManagedFileTreeNodeEntry
    })

  const editAt = (
    address: string,
    edits: ReadonlyArray<{
      readonly segments: ReadonlyArray<string>
      readonly entry:
        | ManagedFileTreeEntry
        | ManagedFileTreeNodeEntry
        | undefined
    }>,
  ): Effect.Effect<string, SpaceFolderError> =>
    Effect.gen(function* () {
      const tree = yield* read(address)
      const byName = entriesByName(tree)
      const grouped = new Map<string, Array<(typeof edits)[number]>>()
      for (const edit of edits) {
        const name = edit.segments[0]!
        const group = grouped.get(name) ?? []
        group.push(edit)
        grouped.set(name, group)
      }
      let changed = false
      for (const [name, group] of grouped) {
        let current = byName.get(name)
        const direct = group.filter((edit) => edit.segments.length === 1).at(-1)
        if (direct !== undefined)
          current =
            direct.entry === undefined
              ? undefined
              : yield* nodeEntryOf(name, direct.entry, current)
        const nested = group
          .filter((edit) => edit.segments.length > 1)
          .map((edit) => ({ ...edit, segments: edit.segments.slice(1) }))
        if (nested.length > 0) {
          if (
            current === undefined &&
            nested.every((edit) => edit.entry === undefined)
          )
            continue
          if (current !== undefined && current.kind !== "directory") {
            if (nested.every((edit) => edit.entry === undefined)) continue
            return yield* new SpaceFolderError({
              code: "manifest_invalid",
              message: `Managed tree path ${name} is not a directory.`,
            })
          }
          const holder: ManagedFileTreeNodeEntry = current ?? {
            kind: "directory",
            name,
            mode: NEW_DIRECTORY_MODE,
            tree: yield* empty,
          }
          if (holder.kind === "directory")
            current = { ...holder, tree: yield* editAt(holder.tree, nested) }
        }
        if (sameNodeEntry(byName.get(name), current)) continue
        changed = true
        if (current === undefined) byName.delete(name)
        else byName.set(name, current)
      }
      return changed ? yield* write([...byName.values()]) : address
    })

  const edit = (root: string, edits: ReadonlyArray<ManagedTreeEdit>) =>
    edits.length === 0
      ? Effect.succeed(root)
      : editAt(
          root,
          edits.map((change) => ({
            segments: change.path.split("/"),
            entry: change.entry,
          })),
        )

  const merge = (input: {
    readonly original: string
    readonly proposal: string
    readonly canonical: string
    readonly isProtected: (path: string) => boolean
    readonly guarded: (directory: string) => boolean
    readonly resolutions: ReadonlyMap<string, "proposal" | "canonical">
    readonly combine?: (input: {
      readonly path: string
      readonly original: ManagedTreeFileEntry | undefined
      readonly proposal: ManagedTreeFileEntry
      readonly canonical: ManagedTreeFileEntry
    }) => Effect.Effect<
      { readonly blobAddress: string; readonly byteLength: number } | undefined,
      SpaceFolderError
    >
  }) =>
    Effect.gen(function* () {
      const conflicts: Array<string> = []
      const mergeAt = (
        original: string,
        proposal: string,
        canonical: string,
        prefix: string,
      ): Effect.Effect<string, SpaceFolderError> =>
        Effect.gen(function* () {
          if (proposal === original) return canonical
          if (proposal === canonical) return proposal
          if (canonical === original && !input.guarded(prefix)) return proposal
          const [a, b, c] = yield* Effect.all([
            read(original),
            read(proposal),
            read(canonical),
          ])
          const byA = entriesByName(a)
          const byB = entriesByName(b)
          const byC = entriesByName(c)
          const names = [
            ...new Set([...byA.keys(), ...byB.keys(), ...byC.keys()]),
          ].sort(comparePaths)
          const chosen: Array<ManagedFileTreeNodeEntry> = []
          for (const name of names) {
            const path = child(prefix, name)
            const was = byA.get(name)
            const task = byB.get(name)
            const folderPath = byC.get(name)
            if (input.isProtected(path)) {
              if (folderPath !== undefined) chosen.push(folderPath)
              continue
            }
            if (
              task?.kind === "directory" &&
              folderPath?.kind === "directory" &&
              (was === undefined || was.kind === "directory")
            ) {
              const mode = mergedMode(was, task, folderPath)
              if (mode === undefined) conflicts.push(path)
              chosen.push({
                kind: "directory",
                name,
                mode: mode ?? folderPath.mode,
                tree: yield* mergeAt(
                  was?.kind === "directory" ? was.tree : yield* empty,
                  task.tree,
                  folderPath.tree,
                  path,
                ),
              })
              continue
            }
            if (input.guarded(path)) {
              if (
                !absentOrDirectory(was) ||
                !absentOrDirectory(task) ||
                !absentOrDirectory(folderPath)
              ) {
                if (folderPath !== undefined) chosen.push(folderPath)
                continue
              }
              const none = yield* empty
              const tree = yield* mergeAt(
                was?.kind === "directory" ? was.tree : none,
                task?.kind === "directory" ? task.tree : none,
                folderPath?.kind === "directory" ? folderPath.tree : none,
                path,
              )
              const mode =
                folderPath?.kind === "directory"
                  ? folderPath.mode
                  : task?.kind === "directory"
                    ? task.mode
                    : undefined
              if (mode !== undefined && tree !== none)
                chosen.push({ kind: "directory", name, mode, tree })
              continue
            }
            const same = sameNodeEntry
            const clash =
              !same(was, task) &&
              !same(was, folderPath) &&
              !same(task, folderPath)
            const resolution = clash ? input.resolutions.get(path) : undefined
            const selected =
              resolution === "proposal"
                ? task
                : resolution === "canonical"
                  ? folderPath
                  : same(was, task)
                    ? folderPath
                    : same(was, folderPath) || same(task, folderPath)
                      ? task
                      : undefined
            if (
              clash &&
              resolution === undefined &&
              input.combine !== undefined &&
              task?.kind === "file" &&
              folderPath?.kind === "file" &&
              (was === undefined || was.kind === "file")
            ) {
              const mode = mergedMode(was, task, folderPath)
              const combined =
                mode === undefined
                  ? undefined
                  : yield* input.combine({
                      path,
                      original: was,
                      proposal: task,
                      canonical: folderPath,
                    })
              if (mode !== undefined && combined !== undefined) {
                chosen.push({ ...task, ...combined, mode })
                continue
              }
            }
            if (clash && resolution === undefined) conflicts.push(path)
            if (selected !== undefined) chosen.push(selected)
          }
          return yield* write(chosen)
        })
      const root = yield* mergeAt(
        input.original,
        input.proposal,
        input.canonical,
        "",
      )
      return {
        root,
        conflicts: conflicts.sort(comparePaths),
      } satisfies ManagedTreeMerge
    })

  const foldingPaths = (
    root: string,
    changes: ReadonlyArray<ManagedTreeChange>,
  ) =>
    Effect.gen(function* () {
      const added = new Map<string, Set<string>>()
      for (const change of changes) {
        if (change.before !== undefined || change.after === undefined) continue
        const parent = parentPath(change.path)
        const names = added.get(parent) ?? new Set<string>()
        names.add(change.path.slice(parent === "" ? 0 : parent.length + 1))
        added.set(parent, names)
      }
      const paths = new Set<string>()
      for (const [parent, names] of added) {
        const holder = parent === "" ? undefined : yield* lookup(root, parent)
        if (parent !== "" && holder?.kind !== "directory") continue
        for (const name of foldingFolderPaths(
          (yield* read(
            holder?.kind === "directory" ? holder.tree : root,
          )).entries.map((entry) => entry.name),
          (name) => names.has(name),
        ))
          paths.add(child(parent, name))
      }
      return [...paths].sort(comparePaths)
    })

  const objectsOf = (root: string) =>
    Effect.gen(function* () {
      const trees = new Set<string>()
      const files = new Map<string, number>()
      const visit = (address: string): Effect.Effect<void, SpaceFolderError> =>
        Effect.gen(function* () {
          for (const entry of (yield* read(address)).entries) {
            if (entry.kind === "file")
              files.set(entry.blobAddress, entry.byteLength)
            if (entry.kind !== "directory" || trees.has(entry.tree)) continue
            trees.add(entry.tree)
            yield* visit(entry.tree)
          }
        })
      yield* visit(root)
      return { trees: [...trees], files }
    })

  const difference = (held: string, version: string) =>
    Effect.gen(function* () {
      const trees = new Set<string>()
      const files = new Set<string>()
      const bases = new Map<string, string>()
      const visit = (
        before: string | null,
        after: string,
      ): Effect.Effect<void, SpaceFolderError> =>
        Effect.gen(function* () {
          if (before === after || trees.has(after)) return
          trees.add(after)
          if (before !== null) bases.set(after, before)
          const was =
            before === null
              ? new Map<string, ManagedFileTreeNodeEntry>()
              : entriesByName(yield* read(before))
          for (const entry of (yield* read(after)).entries) {
            const earlier = was.get(entry.name)
            if (entry.kind === "file") {
              if (
                earlier?.kind !== "file" ||
                earlier.blobAddress !== entry.blobAddress
              )
                files.add(entry.blobAddress)
            }
            if (entry.kind === "directory")
              yield* visit(
                earlier?.kind === "directory" ? earlier.tree : null,
                entry.tree,
              )
          }
        })
      yield* visit(held, version)
      return { trees: [...trees], files: [...files], bases }
    })

  const editsBetween = (base: string, after: string) =>
    Effect.gen(function* () {
      const was = entriesByName(yield* read(base))
      const edits: Array<ManagedTreeEdits[number]> = []
      for (const entry of (yield* read(after)).entries) {
        if (!sameNodeEntry(was.get(entry.name), entry))
          edits.push({ name: entry.name, entry })
        was.delete(entry.name)
      }
      for (const name of was.keys()) edits.push({ name, entry: null })
      return new TextEncoder().encode(JSON.stringify(edits))
    })

  const rebuilt = (base: string, encoded: Uint8Array) =>
    Effect.gen(function* () {
      const edits = yield* Effect.try({
        try: () => JSON.parse(new TextDecoder().decode(encoded)),
        catch: (cause) =>
          new SpaceFolderError({
            code: "manifest_invalid",
            message: "A tree's changes from a paired computer are not JSON.",
            cause,
          }),
      }).pipe(
        Effect.flatMap((edits) =>
          decodePeerMessage("fact-sync.stream.tree-edits")(
            edits,
            PEER_PROTOCOL_VERSION,
          ),
        ),
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : new SpaceFolderError({
                code: "manifest_invalid",
                message:
                  "A tree's changes from a paired computer failed their schema.",
                cause,
              }),
        ),
      )
      const entries = entriesByName(yield* read(base))
      for (const edit of edits)
        if (edit.entry === null) entries.delete(edit.name)
        else entries.set(edit.name, edit.entry)
      return yield* write([...entries.values()])
    })

  const entriesBelow = (address: string): number | undefined => {
    const known = cache.counted.get(address)
    if (known !== undefined) return known
    const tree = cache.trees.get(address)
    if (tree === undefined) return undefined
    let count = tree.entries.length
    for (const entry of tree.entries) {
      if (entry.kind !== "directory") continue
      const below = entriesBelow(entry.tree)
      if (below === undefined) return undefined
      count += below
    }
    if (cache.counted.size >= COUNTED_TREES) cache.counted.clear()
    cache.counted.set(address, count)
    return count
  }

  const folderEntries = (root: string) => {
    const counts: Array<FolderEntryCount> = []
    const visit = (address: string, prefix: string) => {
      const entries = entriesBelow(address)
      if (entries !== undefined) counts.push({ path: prefix, entries })
      if (entries !== undefined && entries <= ENTRIES_IN_ONE_CLONE) return
      for (const entry of cache.trees.get(address)?.entries ?? [])
        if (entry.kind === "directory")
          visit(entry.tree, child(prefix, entry.name))
    }
    visit(root, "")
    return counts
  }

  return {
    difference,
    editsBetween,
    rebuilt,
    read,
    write,
    empty,
    flatten,
    fromEntries,
    diff,
    lookup,
    edit,
    merge,
    foldingPaths,
    objectsOf,
    folderEntries,
  }
}

export type ManagedTrees = ReturnType<typeof managedTrees>
