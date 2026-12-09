import { platform } from "node:os"
import type { ManagedFileTreeEntry } from "@outer/gate/contracts/space-folders"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import { spawnBunProcess } from "@outer/process-environment/native"
import { endProcessGroup } from "@outer/process-environment/process-group"
import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"

export function spaceFoldersRoot(path: Path, databasePath: string) {
  return path.join(path.dirname(databasePath), "space-folders")
}

export function currentTreesRoot(path: Path, foldersRoot: string) {
  return path.join(foldersRoot, "current-trees")
}

export function currentTreeRoot(
  path: Path,
  foldersRoot: string,
  folderId: string,
) {
  return path.join(
    currentTreesRoot(path, foldersRoot),
    encodeURIComponent(folderId),
  )
}

const TREE_MODE_CONCURRENCY = 16

const isSymbolicLink = (target: string) =>
  FileSystem.use((fileSystem) =>
    fileSystem.readLink(target).pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    ),
  )

export function removeSealedTree(root: string) {
  return FileSystem.use((fileSystem) =>
    fileSystem.remove(root, { recursive: true, force: true }),
  ).pipe(Effect.catch(() => unsealAndRemoveTree(root)))
}

const REMOVAL_AT_FULL_PRIORITY_SECONDS = "2"
const REMOVAL_KEPT_AT_ITS_PRIORITY = "0"
const REMOVAL_ENDED_WITHIN = "2 seconds"
const REMOVAL_ENDS_WITH_ITS_GATEWAY =
  'exec 3<&0; after=$1; shift; "$@" 3<&- </dev/null & job=$!; { read -r _ <&3; kill -KILL 0; } & if [ "$after" != 0 ]; then { sleep "$after"; /usr/sbin/taskpolicy -b -p "$job"; } 3<&- </dev/null & fi; wait "$job"; kill -KILL 0'

const removalEnvironment = makeRuntimeExecutableEnvironmentProjection({
  projectionClass: "confinement_provider_host",
  launchDeclaration: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
})

const spawnedRemoval = (demoteAfter: string, cmd: ReadonlyArray<string>) =>
  removalEnvironment.pipe(
    Effect.flatMap((env) =>
      Effect.try(() =>
        spawnBunProcess({
          cmd: [
            "/bin/sh",
            "-c",
            REMOVAL_ENDS_WITH_ITS_GATEWAY,
            "removal",
            demoteAfter,
            ...cmd,
          ],
          env,
          stdin: "pipe",
          stdout: "ignore",
          stderr: "ignore",
          detached: true,
        }),
      ),
    ),
  )

function endRemoval(child: Bun.Subprocess<"pipe", "ignore", "ignore">) {
  return child.exitCode !== null || child.signalCode !== null
    ? Effect.void
    : endProcessGroup(child.pid).pipe(
        Effect.andThen(
          Effect.promise(() => child.exited).pipe(
            Effect.timeoutOption(REMOVAL_ENDED_WITHIN),
          ),
        ),
        Effect.asVoid,
      )
}

function removedInItsGroup(demoteAfter: string, cmd: ReadonlyArray<string>) {
  return Effect.acquireUseRelease(
    spawnedRemoval(demoteAfter, cmd),
    (child) => Effect.promise(() => child.exited),
    endRemoval,
  ).pipe(Effect.ignore)
}

function removedByChild(root: string) {
  return removedInItsGroup(REMOVAL_AT_FULL_PRIORITY_SECONDS, [
    "/bin/rm",
    "-rf",
    "--",
    root,
  ])
}

function unsealedByChild(root: string) {
  return removedInItsGroup(REMOVAL_AT_FULL_PRIORITY_SECONDS, [
    "/usr/bin/find",
    root,
    "-type",
    "d",
    "!",
    "-perm",
    "-200",
    "-exec",
    "/bin/chmod",
    "u+w",
    "{}",
    "+",
  ])
}

function removedByChildren(root: string) {
  return removedByChild(root).pipe(
    Effect.andThen(
      FileSystem.use((fileSystem) => fileSystem.exists(root)).pipe(
        Effect.orElseSucceed(() => true),
      ),
    ),
    Effect.flatMap((left) =>
      left
        ? unsealedByChild(root).pipe(Effect.andThen(removedByChild(root)))
        : Effect.void,
    ),
  )
}

function removedAtLowPriority(root: string) {
  return removedInItsGroup(REMOVAL_KEPT_AT_ITS_PRIORITY, [
    "/usr/sbin/taskpolicy",
    "-b",
    "/bin/sh",
    "-c",
    'find "$1" -type d -exec chmod u+w {} + && rm -rf -- "$1"',
    "removal",
    root,
  ])
}

export function removeSealedTreeAtLowPriority(root: string) {
  return (
    platform() === "darwin" ? removedAtLowPriority(root) : Effect.void
  ).pipe(Effect.andThen(removeSealedTree(root)))
}

export function removeTreeOutOfTheWay(root: string) {
  return (platform() === "darwin" ? removedByChildren(root) : Effect.void).pipe(
    Effect.andThen(removeSealedTree(root)),
  )
}

function unsealAndRemoveTree(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const entries = (yield* fileSystem.exists(root)) ? [root] : []
    while (entries.length > 0) {
      const target = entries.pop()
      if (target === undefined) break
      if (yield* isSymbolicLink(target)) continue
      const info = yield* fileSystem
        .stat(target)
        .pipe(
          Effect.catchReason("PlatformError", "NotFound", () =>
            Effect.succeed(null),
          ),
        )
      if (info === null || info.type !== "Directory") continue
      yield* fileSystem.chmod(target, 0o755)
      for (const entry of yield* fileSystem.readDirectory(target))
        entries.push(path.join(target, entry))
    }
    yield* fileSystem.remove(root, { recursive: true, force: true })
  })
}

function changeTreeModes(
  root: string,
  mode: (info: { readonly type: string; readonly mode: number }) => number,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const visit = (
      entry: string,
    ): Effect.Effect<void, PlatformError, FileSystem> =>
      Effect.gen(function* () {
        if (yield* isSymbolicLink(entry)) return
        const info = yield* fileSystem.stat(entry)
        yield* fileSystem.chmod(entry, mode(info))
        if (info.type !== "Directory") return
        yield* Effect.forEach(
          yield* fileSystem.readDirectory(entry),
          (name) => visit(path.join(entry, name)),
          { concurrency: TREE_MODE_CONCURRENCY, discard: true },
        )
      })
    yield* visit(root)
  })
}

export function sealTree(root: string) {
  return changeTreeModes(root, (info) =>
    info.type === "Directory" ? 0o555 : info.mode & 0o555,
  )
}

export function unsealTree(root: string) {
  return changeTreeModes(root, (info) =>
    info.type === "Directory"
      ? (info.mode & 0o777) | 0o700
      : (info.mode & 0o777) | 0o200,
  )
}

const SEALED_DIRECTORY_UNSEALED_MODE = 0o755
const UNSEAL_CONCURRENCY = 64

function leftOutBy(leaveOut: ReadonlyArray<string>) {
  const left = new Set(leaveOut)
  return (entryPath: string) => {
    if (left.size === 0) return false
    let end = entryPath.indexOf("/")
    while (end !== -1) {
      if (left.has(entryPath.slice(0, end))) return true
      end = entryPath.indexOf("/", end + 1)
    }
    return left.has(entryPath)
  }
}

export function unsealSealedCopy(input: {
  readonly root: string
  readonly entries: ReadonlyArray<ManagedFileTreeEntry>
  readonly leaveOut: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const leftOut = leftOutBy(input.leaveOut)
    const modes: Array<readonly [string, number]> = [
      [input.root, SEALED_DIRECTORY_UNSEALED_MODE],
    ]
    for (const entry of input.entries) {
      if (entry.kind === "symlink" || leftOut(entry.path)) continue
      modes.push([
        path.join(input.root, ...entry.path.split("/")),
        entry.kind === "directory"
          ? SEALED_DIRECTORY_UNSEALED_MODE
          : (entry.mode & 0o555) | 0o200,
      ])
    }
    yield* Effect.forEach(
      modes,
      ([target, mode]) => fileSystem.chmod(target, mode),
      { concurrency: UNSEAL_CONCURRENCY, discard: true },
    )
  }).pipe(Effect.catch(() => unsealTree(input.root)))
}
