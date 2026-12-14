import { leadDigest } from "@outer/gate/contracts/lead"
import { Effect, FileSystem, Option, Path } from "effect"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import { jobFailure } from "#outer/execution-host/declared-job-store"

const privateDirectory = (info: FileSystem.File.Info) =>
  info.type === "Directory" &&
  (info.mode & 0o077) === 0 &&
  Option.getOrUndefined(info.uid) === process.getuid?.()

const staging = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { root } = yield* resolveOuterRuntimeRoots
  const parent = path.join(yield* fs.realPath(root), "declared-job-work")
  const check = Effect.gen(function* () {
    const info = yield* fs.lstat(parent)
    if (!privateDirectory(info) || (yield* fs.realPath(parent)) !== parent)
      yield* Effect.fail(
        jobFailure(
          "unavailable",
          "This worker has no private staging directory.",
        ),
      )
  })
  return { fs, path, parent, check }
})

const warn = () =>
  Effect.logWarning("A worker could not remove a private job directory.")

export function jobDirectory(reservationId: string) {
  return Effect.gen(function* () {
    const { fs, path, parent, check } = yield* staging
    yield* fs.makeDirectory(parent, { recursive: true, mode: 0o700 })
    yield* check
    const directory = path.join(parent, leadDigest(reservationId).slice(7))
    yield* Effect.acquireRelease(
      fs.makeDirectory(directory, { mode: 0o700 }),
      () =>
        fs
          .remove(directory, { recursive: true, force: true })
          .pipe(Effect.catch(warn)),
    )
    return directory
  })
}

export function retireInterruptedJobDirectory(reservationId: string) {
  return Effect.gen(function* () {
    const { fs, path, parent, check } = yield* staging
    if (!(yield* fs.exists(parent))) return
    yield* check
    const directory = path.join(parent, leadDigest(reservationId).slice(7))
    if (!(yield* fs.exists(directory))) return
    if (!privateDirectory(yield* fs.lstat(directory))) return
    if ((yield* fs.realPath(directory)) !== directory) return
    yield* fs.remove(directory, { recursive: true })
  }).pipe(Effect.catch(warn))
}
