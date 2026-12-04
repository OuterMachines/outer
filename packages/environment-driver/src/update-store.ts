import { Effect, FileSystem, Path } from "effect"
import { driverError } from "#environment-driver/contracts"

const STORE_FILES = ["", "-wal", "-shm"]
const SET_ASIDE_FILES = [".before-update", ".before-update.copying"]

const storeCopyFolder = (path: Path.Path, store: string) =>
  path.join(path.dirname(store), "update", "store")

const copiedName = (path: Path.Path, store: string, suffix: string) =>
  `${path.basename(store)}${suffix}`

export const copyStoreBeforeUpdate = (store: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const copy = storeCopyFolder(path, store)
    const partial = `${copy}.partial`
    yield* fs.remove(copy, { recursive: true, force: true })
    yield* fs.remove(partial, { recursive: true, force: true })
    yield* fs.makeDirectory(partial, { recursive: true })
    const copied: Array<string> = []
    for (const suffix of STORE_FILES) {
      if (!(yield* fs.exists(`${store}${suffix}`))) continue
      yield* fs.copyFile(
        `${store}${suffix}`,
        path.join(partial, copiedName(path, store, suffix)),
      )
      copied.push(copiedName(path, store, suffix))
    }
    yield* fs.rename(partial, copy)
    return copied
  }).pipe(
    Effect.mapError(() =>
      driverError(
        "operation_failed",
        "The Gateway's store could not be copied aside before its update.",
      ),
    ),
  )

export const putStoreBackAfterUpdate = (store: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const copy = storeCopyFolder(path, store)
    for (const suffix of [...STORE_FILES, ...SET_ASIDE_FILES])
      yield* fs.remove(`${store}${suffix}`, { force: true })
    const restored: Array<string> = []
    for (const suffix of STORE_FILES) {
      const saved = path.join(copy, copiedName(path, store, suffix))
      if (!(yield* fs.exists(saved))) continue
      yield* fs.copyFile(saved, `${store}${suffix}`)
      restored.push(copiedName(path, store, suffix))
    }
    yield* fs.remove(copy, { recursive: true, force: true })
    return restored
  }).pipe(
    Effect.mapError(() =>
      driverError(
        "operation_failed",
        "The store copied before the Gateway's update could not be put back.",
      ),
    ),
  )

export const dropStoreCopyAfterUpdate = (store: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.remove(storeCopyFolder(path, store), {
      recursive: true,
      force: true,
    })
  }).pipe(
    Effect.mapError(() =>
      driverError(
        "operation_failed",
        "The store copied before the Gateway's update could not be removed.",
      ),
    ),
  )

export const removeStore = (store: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const removed: Array<string> = []
    for (const suffix of [...STORE_FILES, ...SET_ASIDE_FILES]) {
      if (!(yield* fs.exists(`${store}${suffix}`))) continue
      yield* fs.remove(`${store}${suffix}`, { force: true })
      removed.push(copiedName(path, store, suffix))
    }
    return removed
  }).pipe(
    Effect.mapError(() =>
      driverError(
        "operation_failed",
        "The stopped Gateway's store could not be removed.",
      ),
    ),
  )
