import { createHash, randomUUID } from "node:crypto"
import { Deferred, Effect, FileSystem, Path, Semaphore, Stream } from "effect"

const KEPT_COPY_WINDOWS = 4096

const copying = new Map<string, Deferred.Deferred<string, Error>>()
const copied = new Map<string, string>()
const windows = Semaphore.makeUnsafe(KEPT_COPY_WINDOWS)

export const KEPT_COPY_STAGING_PREFIX = "."

export const keptCopyStagingName = () =>
  `${KEPT_COPY_STAGING_PREFIX}staging-${String(process.pid)}-${randomUUID()}`

export const keptCopyStagingLeftBehind = (name: string) => {
  const made = /^\.staging-(\d+)-/u.exec(name)
  return made !== null && Number(made[1]) !== process.pid
}

const copyOnce = (source: string, root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const real = yield* fs.realPath(source)
    const hash = createHash("sha256")
    yield* fs
      .stream(real)
      .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))))
    const folder = path.join(root, hash.digest("hex"))
    const target = path.join(folder, path.basename(real))
    if (yield* fs.exists(target)) return target
    yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 })
    const staging = path.join(root, keptCopyStagingName())
    yield* fs.makeDirectory(staging, { mode: 0o700 })
    const staged = path.join(staging, path.basename(real))
    yield* Effect.gen(function* () {
      yield* fs.copyFile(real, staged)
      yield* fs.chmod(staged, 0o700)
      yield* fs
        .rename(staging, folder)
        .pipe(
          Effect.catch((cause) =>
            fs
              .exists(target)
              .pipe(
                Effect.flatMap((there) =>
                  there ? Effect.void : Effect.fail(cause),
                ),
              ),
          ),
        )
    }).pipe(
      Effect.ensuring(
        fs
          .remove(staging, { recursive: true, force: true })
          .pipe(Effect.ignore),
      ),
    )
    return target
  }).pipe(Effect.mapError((cause) => new Error(String(cause))))

export const keptCopyOf = (source: string, root: string) =>
  Effect.gen(function* () {
    const key = `${root}\u0000${source}`
    const known = copied.get(key)
    if (known !== undefined) return known
    const running = copying.get(key)
    if (running !== undefined) return yield* Deferred.await(running)
    const made = yield* Deferred.make<string, Error>()
    copying.set(key, made)
    yield* copyOnce(source, root).pipe(
      Effect.tap((target) => Effect.sync(() => copied.set(key, target))),
      Effect.exit,
      Effect.flatMap((exit) => Deferred.done(made, exit)),
      Effect.ensuring(Effect.sync(() => copying.delete(key))),
    )
    return yield* Deferred.await(made)
  })

export const keptCopiesInUse = () => new Set(copied.values())

export const openKeptCopyWindow = Effect.uninterruptibleMask((restore) =>
  restore(windows.take(1)).pipe(
    Effect.map(() => {
      let open = true
      return Effect.suspend(() => {
        if (!open) return Effect.void
        open = false
        return windows.release(1).pipe(Effect.asVoid)
      })
    }),
  ),
)

export const sweepingKeptCopies = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  windows.withPermits(KEPT_COPY_WINDOWS)(effect)
