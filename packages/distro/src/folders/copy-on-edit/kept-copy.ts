import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import { Effect, FileSystem, Option, Path } from "effect"
import type { PlatformError } from "effect/PlatformError"
import type { KindChangedPath } from "#outer/fleet/carry-left-behind"

const REPOSITORY_FOLDERS: ReadonlySet<string> = new Set([".git", ".jj"])

type Seen =
  | { readonly kind: "absent" }
  | { readonly kind: "directory" }
  | { readonly kind: "symlink"; readonly target: string }
  | {
      readonly kind: "file"
      readonly at: string
      readonly size: number
      readonly executable: boolean
    }

const ABSENT: Seen = { kind: "absent" }

const seenAt = (root: string, relative: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const at = path.join(root, relative)
    const link = yield* fileSystem.readLink(at).pipe(Effect.option)
    if (Option.isSome(link))
      return { kind: "symlink", target: link.value } satisfies Seen
    const info = yield* fileSystem.stat(at).pipe(Effect.option)
    if (Option.isNone(info)) return ABSENT
    if (info.value.type === "Directory")
      return { kind: "directory" } satisfies Seen
    if (info.value.type !== "File") return ABSENT
    return {
      kind: "file",
      at,
      size: Number(info.value.size),
      executable: (info.value.mode & 0o111) !== 0,
    } satisfies Seen
  })

const sameBytes = (left: string, right: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const [mine, theirs] = yield* Effect.all([
      fileSystem.readFile(left),
      fileSystem.readFile(right),
    ])
    return mine.every((byte, index) => byte === theirs[index])
  })

const sameSeen = (left: Seen, right: Seen) =>
  Effect.gen(function* () {
    if (left.kind === "file" && right.kind === "file")
      return (
        left.executable === right.executable &&
        left.size === right.size &&
        (yield* sameBytes(left.at, right.at))
      )
    if (left.kind === "symlink" && right.kind === "symlink")
      return left.target === right.target
    return left.kind === right.kind
  })

const inside = (folder: string, name: string) =>
  folder === "" ? name : `${folder}/${name}`

const namesIn = (root: string, relative: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return (yield* fileSystem.readDirectory(path.join(root, relative))).filter(
      (name) =>
        !(relative === "" && REPOSITORY_FOLDERS.has(name)) &&
        inside(relative, name) !== ACCOUNT_COPY_DIRECTORY,
    )
  })

type Walk<A> = Effect.Effect<
  ReadonlyArray<A>,
  PlatformError,
  FileSystem.FileSystem | Path.Path
>

const leavesBelow = (root: string, relative: string): Walk<string> =>
  Effect.gen(function* () {
    const seen = yield* seenAt(root, relative)
    if (seen.kind === "absent") return []
    if (seen.kind !== "directory") return [relative]
    const below = yield* Effect.forEach(
      yield* namesIn(root, relative),
      (name) => leavesBelow(root, inside(relative, name)),
      { concurrency: 8 },
    )
    return below.flat()
  })

export const changedBetweenTrees = (
  before: string,
  after: string,
  relative = "",
): Walk<string> =>
  Effect.gen(function* () {
    const [was, now] = yield* Effect.all([
      seenAt(before, relative),
      seenAt(after, relative),
    ])
    if (was.kind !== "directory" || now.kind !== "directory")
      return (yield* sameSeen(was, now))
        ? []
        : [
            ...new Set([
              ...(yield* leavesBelow(before, relative)),
              ...(yield* leavesBelow(after, relative)),
            ]),
          ]
    const names = new Set([
      ...(yield* namesIn(before, relative)),
      ...(yield* namesIn(after, relative)),
    ])
    const below = yield* Effect.forEach(
      names,
      (name) => changedBetweenTrees(before, after, inside(relative, name)),
      { concurrency: 8 },
    )
    return below.flat()
  })

const outsideTree = (
  root: string,
  tree: string,
  relative: string,
): Walk<string> =>
  Effect.gen(function* () {
    const [held, kept] = yield* Effect.all([
      seenAt(root, relative),
      seenAt(tree, relative),
    ])
    if (held.kind === "absent") return []
    if (held.kind !== "directory" || kept.kind !== "directory")
      return kept.kind === "absent" ? [relative] : []
    const below = yield* Effect.forEach(
      yield* namesIn(root, relative),
      (name) => outsideTree(root, tree, inside(relative, name)),
      { concurrency: 8 },
    )
    return below.flat()
  })

const underAny = (folders: ReadonlyArray<string>, path: string) =>
  folders.some((folder) => path === folder || path.startsWith(`${folder}/`))

export function layKeptCopy(input: {
  readonly kept: string
  readonly keptTree: string
  readonly copy: string
  readonly origin: string
  readonly changedHere: ReadonlyArray<string>
  readonly leftOut: ReadonlyArray<string>
  readonly fromBase: ReadonlyArray<string>
  readonly hereLabel: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bring = (from: string, to: string) =>
      Effect.gen(function* () {
        const target = path.join(input.copy, to)
        yield* fileSystem.makeDirectory(path.dirname(target), {
          recursive: true,
        })
        yield* fileSystem.remove(target, { recursive: true, force: true })
        yield* fileSystem.rename(path.join(input.kept, from), target)
      })
    const blockedBy = (relative: string) =>
      Effect.gen(function* () {
        const parts = relative.split("/")
        for (let depth = 1; depth < parts.length; depth += 1) {
          const folder = parts.slice(0, depth).join("/")
          const seen = yield* seenAt(input.copy, folder)
          if (seen.kind === "absent") return null
          if (seen.kind !== "directory") return folder
        }
        return null
      })
    for (const relative of yield* outsideTree(input.kept, input.keptTree, ""))
      if (
        !underAny(input.leftOut, relative) &&
        (underAny(input.fromBase, relative) ||
          (yield* seenAt(input.copy, relative)).kind === "absent") &&
        (yield* blockedBy(relative)) === null
      )
        yield* bring(relative, relative)
    const besideRoots = new Map<string, string>()
    const besideRootOf = (root: string) =>
      Effect.gen(function* () {
        const known = besideRoots.get(root)
        if (known !== undefined) return known
        let candidate = `${root}.kept-${input.hereLabel}`
        for (
          let count = 2;
          (yield* seenAt(input.copy, candidate)).kind !== "absent";
          count += 1
        )
          candidate = `${root}.kept-${input.hereLabel}-${count}`
        besideRoots.set(root, candidate)
        return candidate
      })
    const taken: Array<string> = []
    const sideBySide: Array<string> = []
    const kindChanged: Array<KindChangedPath> = []
    for (const relative of input.changedHere.toSorted()) {
      if (underAny(input.leftOut, relative)) continue
      const [ours, theirs, origin] = yield* Effect.all([
        seenAt(input.kept, relative),
        seenAt(input.copy, relative),
        seenAt(input.origin, relative),
      ])
      if (yield* sameSeen(ours, theirs)) continue
      const blocked = yield* blockedBy(relative)
      const clash =
        blocked ??
        (theirs.kind === "directory" && ours.kind !== "directory"
          ? relative
          : null)
      if (clash !== null) {
        if (ours.kind === "absent") continue
        const known = besideRoots.has(clash)
        const root = yield* besideRootOf(clash)
        yield* bring(relative, `${root}${relative.slice(clash.length)}`)
        if (!known) kindChanged.push({ path: clash, beside: root })
        continue
      }
      if (yield* sameSeen(theirs, origin)) {
        if (ours.kind === "absent")
          yield* fileSystem.remove(path.join(input.copy, relative), {
            recursive: true,
            force: true,
          })
        else if (ours.kind !== "directory") yield* bring(relative, relative)
        taken.push(relative)
        continue
      }
      if (ours.kind === "absent" || ours.kind === "directory") continue
      const beside = yield* besideRootOf(relative)
      yield* bring(relative, beside)
      sideBySide.push(beside)
    }
    return { taken, sideBySide, kindChanged }
  })
}
