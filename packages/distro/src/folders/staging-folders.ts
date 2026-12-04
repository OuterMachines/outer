import { publishingAheadOfClones } from "@outer/services/clone-tree"
import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import * as Crypto from "@outer/utils/crypto"

const STAGING_FOLDER = ".staging"
const SET_ASIDE_FOLDER = ".staging-abandoned"

export function stagingFolderOf(path: Path, root: string) {
  return path.join(root, STAGING_FOLDER)
}

export function setAsideFolderOf(path: Path, root: string) {
  return path.join(root, SET_ASIDE_FOLDER)
}

export function isStagingFolderName(name: string) {
  return name === STAGING_FOLDER || name === SET_ASIDE_FOLDER
}

export function moveIntoPlace(staged: string, target: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const info = yield* fileSystem.stat(staged)
    const mode = (info.mode ?? 0o755) & 0o7777
    const sealed = info.type === "Directory" && (mode & 0o200) === 0
    const moved = publishingAheadOfClones(
      fileSystem,
      target,
      fileSystem.rename(staged, target),
    )
    if (!sealed) {
      yield* moved
      return
    }
    yield* fileSystem.chmod(staged, mode | 0o200)
    yield* moved.pipe(
      Effect.onError(() => fileSystem.chmod(staged, mode).pipe(Effect.ignore)),
    )
    yield* fileSystem.chmod(target, mode)
  })
}

export function setStagingAside(roots: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const crypto = yield* Crypto.Crypto
    const distinct = [...new Set(roots.map((root) => path.resolve(root)))]
    for (const root of distinct) {
      const staging = stagingFolderOf(path, root)
      if (yield* fileSystem.exists(staging)) {
        const setAside = setAsideFolderOf(path, root)
        yield* fileSystem.makeDirectory(setAside, { recursive: true })
        yield* fileSystem.rename(
          staging,
          path.join(setAside, yield* crypto.randomUUIDv4),
        )
      }
      yield* fileSystem.makeDirectory(staging, { recursive: true })
    }
    return distinct.map((root) => setAsideFolderOf(path, root))
  })
}

export function removeSetAsideStaging(folderPaths: ReadonlyArray<string>) {
  return Effect.forEach(
    folderPaths,
    (folderPath) =>
      removeSealedTree(folderPath).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "Half-written files an earlier Gateway left could not be removed; the next start removes them.",
            { folder: folderPath, cause },
          ),
        ),
      ),
    { discard: true },
  ).pipe(afterGatewayStarted)
}
