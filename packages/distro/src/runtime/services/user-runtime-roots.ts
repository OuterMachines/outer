import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { durableRuntimePathSegment } from "#outer/runtime/services/plugin-runtime/runtime-paths"

function runtimeRoot(path: Path) {
  return path.resolve(
    process.env.OUTER_RUNTIME_ROOT?.trim() ||
      (process.env.OUTER_GATEWAY_SQLITE_PATH
        ? `${process.env.OUTER_GATEWAY_SQLITE_PATH}.runtime`
        : path.join(process.cwd(), ".outer")),
  )
}

function runtimeRootSet(path: Path) {
  const root = runtimeRoot(path)
  return {
    dataRoot: path.resolve(
      process.env.OUTER_SHARED_DATA_DIR?.trim() || path.join(root, "data"),
    ),
    storeRoot: path.resolve(
      process.env.OUTER_SHARED_STORE_DIR?.trim() || path.join(root, "store"),
    ),
    workspacesRoot: path.resolve(
      process.env.OUTER_SHARED_WORKSPACES_DIR?.trim() ||
        path.join(root, "workspaces"),
    ),
  }
}

function userRoot(input: {
  readonly path: Path
  readonly root: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const userSegment = yield* durableRuntimePathSegment(input.personId, "user")
    return input.path.resolve(input.root, "users", userSegment)
  })
}

export function cleanupUserRuntimeRoots(personId: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const roots = runtimeRootSet(path)
    const userRoots = [
      yield* userRoot({ path, root: roots.dataRoot, personId }),
      yield* userRoot({ path, root: roots.storeRoot, personId }),
      yield* userRoot({ path, root: roots.workspacesRoot, personId }),
    ]

    yield* Effect.forEach(
      userRoots,
      (root) =>
        Effect.ignore(
          fileSystem.remove(root, { recursive: true, force: true }),
        ),
      { discard: true },
    )
  })
}

export function ensureUserRuntimeRoots(personId: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const roots = runtimeRootSet(path)
    const userRoots = [
      yield* userRoot({ path, root: roots.dataRoot, personId }),
      yield* userRoot({ path, root: roots.storeRoot, personId }),
      yield* userRoot({ path, root: roots.workspacesRoot, personId }),
    ]

    yield* Effect.forEach(
      userRoots,
      (root) =>
        fileSystem.makeDirectory(root, { recursive: true, mode: 0o700 }),
      { discard: true },
    )
  })
}
