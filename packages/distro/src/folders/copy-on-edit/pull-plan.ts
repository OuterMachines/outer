import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import { mergeLines } from "@outermachines/holo/line-merge"
import { mergeRowBytes } from "@outermachines/holo/row-merge"
import {
  taskCopyContent,
  type TaskCopyContent,
} from "@outer/services/sandbox/task-copy-entry"
import { Effect, FileSystem, Option, Path } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { plainReadReason } from "#outer/folders/service/pull-reason"
import type {
  PullChange,
  PulledContent,
} from "#outer/folders/copy-on-edit/pull-journal"

export type TaskCopyPullSide = "added" | "changed" | "removed"

export type TaskCopyPullClash = {
  readonly path: string
  readonly task: TaskCopyPullSide
  readonly folder: TaskCopyPullSide
  readonly rows?: ReadonlyArray<string>
  readonly inside?: ReadonlyArray<string>
}

export type TaskCopyUnreadable = {
  readonly path: string
  readonly reason: string
}

export type PulledPaths = {
  readonly taken: ReadonlyArray<string>
  readonly rowsMerged: ReadonlyArray<string>
  readonly linesMerged: ReadonlyArray<string>
  readonly alreadyHeld: ReadonlyArray<string>
  readonly kept: ReadonlyArray<string>
  readonly clashes: ReadonlyArray<TaskCopyPullClash>
  readonly blocked: ReadonlyArray<string>
  readonly unreadable: ReadonlyArray<TaskCopyUnreadable>
}

export type PullPlan = PulledPaths & {
  readonly changes: ReadonlyArray<PullChange>
}

type Seen =
  | { readonly kind: "absent" }
  | { readonly kind: "directory" }
  | { readonly kind: "symlink"; readonly target: string }
  | {
      readonly kind: "file"
      readonly bytes: Uint8Array
      readonly executable: boolean
    }

const LEFT_OUT: ReadonlySet<string> = new Set([
  ".git",
  ".jj",
  ACCOUNT_COPY_DIRECTORY,
])

function leftOutHolds(leftOut: ReadonlyArray<string>, path: string) {
  return leftOut.some(
    (folderPath) => path === folderPath || path.startsWith(`${folderPath}/`),
  )
}

function sameBytes(left: Uint8Array, right: Uint8Array) {
  return (
    left.byteLength === right.byteLength && Buffer.compare(left, right) === 0
  )
}

function sameSeen(left: Seen, right: Seen) {
  if (left.kind !== right.kind) return false
  if (left.kind === "file" && right.kind === "file")
    return (
      left.executable === right.executable && sameBytes(left.bytes, right.bytes)
    )
  if (left.kind === "symlink" && right.kind === "symlink")
    return left.target === right.target
  return true
}

function sideOf(base: Seen, now: Seen): TaskCopyPullSide {
  if (base.kind === "absent") return "added"
  if (now.kind === "absent") return "removed"
  return "changed"
}

function inTree(root: string, relative: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const at = path.join(root, relative)
    const link = yield* fileSystem.readLink(at).pipe(Effect.option)
    if (Option.isSome(link))
      return { kind: "symlink", target: link.value } satisfies Seen
    const info = yield* fileSystem.stat(at).pipe(Effect.option)
    if (Option.isNone(info)) return { kind: "absent" } satisfies Seen
    if (info.value.type === "Directory")
      return { kind: "directory" } satisfies Seen
    if (info.value.type !== "File") return { kind: "absent" } satisfies Seen
    return {
      kind: "file",
      bytes: yield* fileSystem.readFile(at),
      executable: (info.value.mode & 0o111) !== 0,
    } satisfies Seen
  })
}

function leavesBelow(
  root: string,
  relative: string,
): Effect.Effect<
  ReadonlyArray<string>,
  PlatformError,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const at = path.join(root, relative)
    const link = yield* fileSystem.readLink(at).pipe(Effect.option)
    if (Option.isSome(link)) return relative === "" ? [] : [relative]
    const info = yield* fileSystem.stat(at).pipe(Effect.option)
    if (Option.isNone(info)) return []
    if (info.value.type !== "Directory")
      return relative === "" ? [] : [relative]
    const names = yield* fileSystem.readDirectory(at)
    const below = yield* Effect.forEach(
      names.filter((name) => relative !== "" || !LEFT_OUT.has(name)),
      (name) =>
        leavesBelow(root, relative === "" ? name : `${relative}/${name}`),
      { concurrency: 8 },
    )
    return below.flat()
  })
}

function ancestorsOf(path: string) {
  const parts = path.split("/").slice(0, -1)
  return parts.map((_, depth) => parts.slice(0, parts.length - depth).join("/"))
}

function mergedText(input: {
  readonly path: string
  readonly base: Uint8Array | null
  readonly ours: Uint8Array
  readonly theirs: Uint8Array
}) {
  const rows = mergeRowBytes(input)
  if (rows.kind === "merged")
    return { kind: "rows" as const, bytes: rows.bytes }
  if (rows.kind === "clash") return { kind: "clash" as const, rows: rows.rows }
  const lines = mergeLines(input)
  return lines.kind === "merged" && lines.bytes !== null
    ? { kind: "lines" as const, bytes: lines.bytes }
    : { kind: "clash" as const }
}

export function planPull(input: {
  readonly copyRoot: string
  readonly baseTree: string
  readonly headTree: string
  readonly listed: Option.Option<ReadonlyArray<string>>
  readonly leftOut: ReadonlyArray<string>
  readonly resolutions: ReadonlyMap<string, "task" | "folder">
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { baseTree, copyRoot, headTree, resolutions } = input
    const candidates = Option.isSome(input.listed)
      ? yield* Effect.forEach(
          input.listed.value,
          (changed) =>
            Effect.all([
              leavesBelow(baseTree, changed),
              leavesBelow(headTree, changed),
            ]).pipe(
              Effect.map(([before, after]) =>
                before.length === 0 && after.length === 0
                  ? [changed]
                  : [...before, ...after],
              ),
            ),
          { concurrency: 8 },
        )
      : [yield* leavesBelow(baseTree, ""), yield* leavesBelow(headTree, "")]
    const paths = [...new Set(candidates.flat())]
      .filter((relative) => !leftOutHolds(input.leftOut, relative))
      .toSorted()
    const taken: Array<string> = []
    const rowsMerged: Array<string> = []
    const linesMerged: Array<string> = []
    const alreadyHeld: Array<string> = []
    const kept: Array<string> = []
    const clashes: Array<TaskCopyPullClash> = []
    const blocked: Array<string> = []
    const unreadable: Array<TaskCopyUnreadable> = []
    const changes: Array<PullChange> = []
    const emptied = new Set<string>()
    const swallowed = new Set<string>()
    const unsettled = new Set<string>()
    const spelled = new Map<string, string>()
    const twins = new Set<string>()
    for (const relative of paths) {
      const folded = relative.toLowerCase()
      if (spelled.has(folded)) twins.add(folded)
      spelled.set(folded, relative)
    }
    const names = new Map<string, ReadonlySet<string>>()
    const namesIn = (folder: string) =>
      Effect.gen(function* () {
        const known = names.get(folder)
        if (known !== undefined) return known
        const read = new Set(
          yield* fileSystem
            .readDirectory(folder)
            .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])),
        )
        names.set(folder, read)
        return read
      })
    const spelledSo = (root: string, relative: string) =>
      Effect.gen(function* () {
        if (!twins.has(relative.toLowerCase())) return true
        let folder = root
        for (const part of relative.split("/")) {
          if (!(yield* namesIn(folder)).has(part)) return false
          folder = path.join(folder, part)
        }
        return true
      })
    const absent = { kind: "absent" } as const
    const treeAt = (root: string, relative: string) =>
      spelledSo(root, relative).pipe(
        Effect.flatMap((so) =>
          so ? inTree(root, relative) : Effect.succeed<Seen>(absent),
        ),
      )
    const copyAt = (relative: string) =>
      spelledSo(copyRoot, relative).pipe(
        Effect.flatMap((so) =>
          so
            ? taskCopyContent({ root: copyRoot, relative })
            : Effect.succeed<TaskCopyContent>(absent),
        ),
      )
    const within = (folders: ReadonlySet<string>, relative: string) =>
      ancestorsOf(relative).some((folder) => folders.has(folder))
    const changed = (
      relative: string,
      was: TaskCopyContent,
      becomes: PulledContent,
      dropEmptied: ReadonlyArray<string> = [],
    ) => changes.push({ path: relative, was, becomes, dropEmptied })
    const dropped = (relative: string) =>
      Effect.gen(function* () {
        const folders: Array<string> = []
        for (const folder of ancestorsOf(relative)) {
          if ((yield* inTree(headTree, folder)).kind === "directory") break
          folders.push(folder)
        }
        return folders
      })
    const unaccounted = (relative: string) =>
      Effect.gen(function* () {
        const below = yield* leavesBelow(copyRoot, relative)
        return yield* Effect.filter(below, (leaf) =>
          Effect.all([
            inTree(baseTree, leaf),
            taskCopyContent({ root: copyRoot, relative: leaf }),
          ]).pipe(
            Effect.map(
              ([before, mine]) =>
                mine.kind === "blocked" || !sameSeen(before, mine),
            ),
          ),
        )
      })
    const one = (relative: string) =>
      Effect.gen(function* () {
        if (within(swallowed, relative)) {
          taken.push(relative)
          return
        }
        if (within(unsettled, relative)) return
        const [before, after] = yield* Effect.all([
          treeAt(baseTree, relative),
          treeAt(headTree, relative),
        ])
        if (sameSeen(before, after)) return
        const resolved = resolutions.get(relative)
        const outside =
          LEFT_OUT.has(relative.split("/")[0] ?? "") ||
          relative
            .split("/")
            .some((part) => part === "" || part === "." || part === "..")
        const looked: TaskCopyContent = outside
          ? { kind: "blocked", at: relative }
          : yield* copyAt(relative)
        const mine: TaskCopyContent =
          looked.kind === "blocked" && emptied.has(looked.at) ? absent : looked
        if (mine.kind === "blocked") {
          if (resolved === "task" || resolutions.get(mine.at) === "task")
            kept.push(relative)
          else blocked.push(relative)
          return
        }
        if (sameSeen(mine, after)) {
          alreadyHeld.push(relative)
          return
        }
        const strangers =
          mine.kind === "directory" && after.kind !== "directory"
            ? yield* unaccounted(relative)
            : []
        const untouched = sameSeen(mine, before) && strangers.length === 0
        if (!untouched && resolved === "task") {
          kept.push(relative)
          unsettled.add(relative)
          return
        }
        if (!untouched && resolved === undefined) {
          const merged =
            mine.kind === "file" &&
            after.kind === "file" &&
            (before.kind === "file" || before.kind === "absent")
              ? mergedText({
                  path: relative,
                  base: before.kind === "file" ? before.bytes : null,
                  ours: mine.bytes,
                  theirs: after.bytes,
                })
              : null
          if (
            mine.kind === "file" &&
            after.kind === "file" &&
            (merged?.kind === "rows" || merged?.kind === "lines")
          ) {
            const executable =
              before.kind === "file" && mine.executable === before.executable
                ? after.executable
                : mine.executable
            if (
              sameBytes(merged.bytes, mine.bytes) &&
              executable === mine.executable
            ) {
              alreadyHeld.push(relative)
              return
            }
            changed(relative, mine, {
              kind: "file",
              content: { bytes: merged.bytes },
              executable,
            })
            if (merged.kind === "rows") rowsMerged.push(relative)
            else linesMerged.push(relative)
            return
          }
          const clash = {
            path: relative,
            task: sideOf(before, mine),
            folder: sideOf(before, after),
          }
          clashes.push(
            strangers.length > 0
              ? { ...clash, inside: strangers }
              : merged?.kind === "clash" && merged.rows !== undefined
                ? { ...clash, rows: merged.rows }
                : clash,
          )
          unsettled.add(relative)
          return
        }
        if (mine.kind === "directory") swallowed.add(relative)
        if (after.kind === "absent" || after.kind === "directory")
          emptied.add(relative)
        changed(
          relative,
          mine,
          after.kind === "file"
            ? {
                kind: "file",
                content: { from: path.join(headTree, relative) },
                executable: after.executable,
              }
            : after,
          after.kind === "absent" ? yield* dropped(relative) : [],
        )
        taken.push(relative)
      })
    for (const relative of paths)
      yield* one(relative).pipe(
        Effect.catchTag("TaskCopyEntryError", (cause) =>
          Effect.sync(() =>
            unreadable.push({
              path: relative,
              reason: plainReadReason(cause),
            }),
          ),
        ),
      )
    return {
      taken: taken.toSorted(),
      rowsMerged,
      linesMerged,
      alreadyHeld,
      kept,
      clashes,
      blocked,
      unreadable,
      changes,
    } satisfies PullPlan
  })
}
