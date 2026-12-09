import { createHash } from "node:crypto"
import { Data, Effect, FileSystem, Option, Path } from "effect"

export class PlaceError extends Data.TaggedError("PlaceError")<{
  readonly message: string
}> {}

export type Places = {
  readonly root: string
  readonly database: string
  readonly objects: string
  readonly custody: string
  readonly checkouts: string
  readonly bases: string
  readonly prewarm: string
  readonly runs: string
  readonly scratch: string
  readonly socket: string
  readonly lock: string
  readonly log: string
  readonly adapters: string
}

const ownUid = () =>
  typeof process.getuid === "function" ? process.getuid() : 0

const home = () => process.env.HOME ?? "/"

export const realBelow = (folder: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fileSystem = yield* FileSystem.FileSystem
    const missing: Array<string> = []
    let at = path.resolve(folder)
    while (true) {
      const real = yield* fileSystem
        .realPath(at)
        .pipe(Effect.orElseSucceed(() => null))
      if (real !== null) return path.join(real, ...missing.toReversed())
      const parent = path.dirname(at)
      if (parent === at) return path.resolve(folder)
      missing.push(path.basename(at))
      at = parent
    }
  })

const givenRoot = Effect.gen(function* () {
  const path = yield* Path.Path
  const given = process.env.HOLO_HOME
  if (given !== undefined && given !== "") return path.resolve(given)
  if (process.platform === "darwin")
    return path.join(home(), "Library", "Application Support", "holo")
  const data = process.env.XDG_DATA_HOME
  return data !== undefined && data !== ""
    ? path.join(data, "holo")
    : path.join(home(), ".local", "share", "holo")
})

export const stateRoot = givenRoot.pipe(Effect.flatMap(realBelow))

const runtimeFolder = Effect.gen(function* () {
  const path = yield* Path.Path
  const fileSystem = yield* FileSystem.FileSystem
  if (process.platform === "darwin") {
    const temporary = process.env.TMPDIR
    if (temporary !== undefined && temporary !== "")
      return path.resolve(temporary)
  }
  const runtime = process.env.XDG_RUNTIME_DIR
  if (runtime !== undefined && runtime !== "" && process.platform !== "darwin")
    return path.resolve(runtime)
  const folder = `/tmp/holo-${String(ownUid())}`
  yield* fileSystem
    .makeDirectory(folder, { mode: 0o700, recursive: true })
    .pipe(Effect.ignore)
  const info = yield* fileSystem
    .stat(folder)
    .pipe(
      Effect.mapError(
        () => new PlaceError({ message: `${folder} could not be read.` }),
      ),
    )
  if (
    Option.getOrElse(info.uid, () => -1) !== ownUid() ||
    (info.mode & 0o077) !== 0
  )
    return yield* Effect.fail(
      new PlaceError({
        message: `${folder} belongs to someone else or others can open it, so holo will not put its socket there.`,
      }),
    )
  return folder
})

export const placesOf = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const tag = createHash("sha256").update(root).digest("hex").slice(0, 12)
    const given = process.env.HOLO_SOCKET
    const socket =
      given !== undefined && given !== ""
        ? given
        : path.join(yield* runtimeFolder, `holo-${tag}.sock`)
    return {
      root,
      database: path.join(root, "holo.sqlite"),
      objects: path.join(root, "objects"),
      custody: path.join(root, "custody"),
      checkouts: path.join(root, "checkouts"),
      bases: path.join(root, "bases"),
      prewarm: path.join(root, "prewarm"),
      runs: path.join(root, "runs"),
      scratch: path.join(root, "scratch"),
      socket,
      lock: path.join(root, "serve.lock"),
      log: path.join(root, "serve.log"),
      adapters: path.join(root, "adapters.json"),
    } satisfies Places
  })

export const preparedPlaces = (places: Places) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    for (const folder of [
      places.root,
      places.objects,
      places.custody,
      places.checkouts,
      places.bases,
      places.prewarm,
      places.runs,
      places.scratch,
    ])
      yield* fileSystem.makeDirectory(folder, { recursive: true, mode: 0o700 })
    yield* fileSystem.chmod(places.root, 0o700)
    return places
  })
