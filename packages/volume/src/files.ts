import { Effect, FileSystem, Path } from "effect"
import {
  digest,
  invalid,
  isDigest,
  mismatch,
  missing,
  storageError,
  type VolumeError,
} from "#volume/error"
import type { ProofStore } from "#volume/manifest"

const binary = new TextEncoder()
const utf8 = new TextDecoder("utf-8", { fatal: true })

export const makeFiles = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (!root)
      return yield* Effect.fail(
        invalid("A volume storage directory is required."),
      )
    const home = path.resolve(root)
    const beneath = (file: string) =>
      file === home || file.startsWith(home + path.sep)
    const safe = (file: string) =>
      Effect.gen(function* () {
        if (!beneath(file) || path.resolve(file) !== file)
          return yield* Effect.fail(invalid())
        const actual = yield* fs
          .realPath(file)
          .pipe(
            Effect.mapError((error) =>
              error.reason._tag === "NotFound"
                ? missing()
                : storageError(error),
            ),
          )
        if (actual !== file)
          return yield* Effect.fail(
            invalid("A volume store path traverses a symbolic link."),
          )
        return yield* Effect.void
      })
    const syncDirectory = (directory: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          const parent = yield* fs.open(directory, {
            flag: "r",
            noFollow: true,
          })
          yield* parent.sync
        }),
      ).pipe(Effect.mapError(storageError))
    const ensure = (directory: string) =>
      Effect.gen(function* () {
        if (!beneath(directory) || path.resolve(directory) !== directory)
          return yield* Effect.fail(invalid())
        const create: string[] = []
        for (
          let at = directory;
          !(yield* fs.exists(at));
          at = path.dirname(at)
        ) {
          create.push(at)
          if (path.dirname(at) === at) return yield* Effect.fail(invalid())
        }
        if (create.length) {
          const ancestor = path.dirname(create[create.length - 1]!)
          if ((yield* fs.realPath(ancestor)) !== ancestor)
            return yield* Effect.fail(
              invalid("Use the canonical volume directory."),
            )
          yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
          yield* safe(directory)
          for (const at of create) yield* syncDirectory(path.dirname(at))
        } else yield* safe(directory)
        return yield* Effect.void
      }).pipe(Effect.mapError(storageError))
    const read = (
      file: string,
      maxBytes: number,
      position = 0n,
      amount?: number,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* safe(file)
          const handle = yield* fs.open(file, { flag: "r", noFollow: true })
          const info = yield* handle.stat
          if (info.type !== "File" || info.size > BigInt(maxBytes))
            return yield* Effect.fail(mismatch())
          const length = amount ?? Number(info.size)
          if (position + BigInt(length) > info.size)
            return yield* Effect.fail(missing())
          const data = new Uint8Array(length)
          let used = 0
          while (used < length) {
            const n = yield* handle.read(data.subarray(used), {
              position: position + BigInt(used),
            })
            if (!n) return yield* Effect.fail(mismatch())
            used += n
          }
          return data
        }),
      ).pipe(Effect.mapError(storageError))
    const text = (file: string, limit: number) =>
      read(file, limit).pipe(
        Effect.flatMap((bytes) =>
          Effect.try({
            try: () => utf8.decode(bytes),
            catch: () => mismatch(),
          }),
        ),
      )
    const write = (
      file: string,
      body: Uint8Array | string,
      exclusive = false,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const directory = path.dirname(file)
          yield* ensure(directory)
          const tmp = yield* fs.makeTempFileScoped({ directory })
          const handle = yield* fs.open(tmp, {
            flag: "w",
            mode: 0o600,
            noFollow: true,
          })
          yield* handle.writeAll(
            typeof body === "string" ? binary.encode(body) : body,
          )
          yield* handle.sync
          if (exclusive) {
            const linked = yield* fs.link(tmp, file).pipe(
              Effect.as(true),
              Effect.catch((e) =>
                e.reason._tag === "AlreadyExists"
                  ? Effect.succeed(false)
                  : Effect.fail(e),
              ),
            )
            if (!linked) return false
          } else yield* fs.rename(tmp, file)
          yield* syncDirectory(directory)
          return true
        }),
      ).pipe(Effect.mapError(storageError))
    yield* ensure(home)
    return { fs, path, home, safe, syncDirectory, ensure, read, text, write }
  })

type Files = Effect.Success<ReturnType<typeof makeFiles>>

export function pageStore(
  files: Files,
  home: string,
  maxBytes: number,
): ProofStore {
  const key = (id: string) => files.path.join(home, id.slice(7, 9), id.slice(9))
  const read = (id: string) =>
    Effect.gen(function* () {
      if (!isDigest(id)) return yield* Effect.fail(invalid())
      const body = yield* files.text(key(id), maxBytes)
      if (digest(body) !== id) return yield* Effect.fail(mismatch())
      return body
    })
  const put = (id: string, data: string) =>
    Effect.gen(function* () {
      if (
        !isDigest(id) ||
        data.length > maxBytes ||
        binary.encode(data).length > maxBytes ||
        digest(data) !== id
      )
        return yield* Effect.fail(mismatch())
      const existing = yield* Effect.result(read(id))
      if (existing._tag === "Success") return yield* Effect.void
      if (
        existing.failure.code !== "missing" &&
        existing.failure.code !== "mismatch"
      )
        return yield* Effect.fail(existing.failure)
      yield* files.write(key(id), data)
      return yield* Effect.void
    })
  return { read, put }
}

export function makeProofStore(
  root: string,
): Effect.Effect<ProofStore, VolumeError, FileSystem.FileSystem | Path.Path> {
  return makeFiles(root).pipe(
    Effect.map((files) => pageStore(files, files.home, 5120)),
  )
}
