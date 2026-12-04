import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"

const OUTER_RUNTIME_DATA_DIRECTORIES = ["task"] as const

/** Creates current runtime roots independently from database schema history. */
export function initializeOuterRuntimeRoots() {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const roots = outerRuntimeRoots(path)
    for (const relativePath of OUTER_RUNTIME_DATA_DIRECTORIES) {
      yield* fileSystem.makeDirectory(path.join(roots.dataRoot, relativePath), {
        recursive: true,
      })
    }
  })
}
