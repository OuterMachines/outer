import { Effect, FileSystem, Path } from "effect"

export const DIRECTORY_MODE = "040000"
const LINK_MODE = "120000"
const EXECUTABLE_MODE = "100755"
export const FILE_MODE = "100644"

export type OnDisk = {
  readonly mode: string
  readonly bytes: Uint8Array
}

export const readOnDisk = (root: string, relative: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const at = path.join(root, relative)
    const linkTarget = yield* fileSystem
      .readLink(at)
      .pipe(Effect.orElseSucceed(() => null))
    if (linkTarget !== null)
      return {
        mode: LINK_MODE,
        bytes: new TextEncoder().encode(linkTarget),
      } satisfies OnDisk
    const info = yield* fileSystem
      .stat(at)
      .pipe(Effect.orElseSucceed(() => null))
    if (info === null || info.type !== "File") return null
    const bytes = yield* fileSystem.readFile(at).pipe(Effect.orDie)
    return {
      mode: (info.mode & 0o111) !== 0 ? EXECUTABLE_MODE : FILE_MODE,
      bytes,
    } satisfies OnDisk
  })

const kindAt = (at: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const link = yield* fileSystem
      .readLink(at)
      .pipe(Effect.orElseSucceed(() => null))
    if (link !== null) return "link" as const
    const info = yield* fileSystem
      .stat(at)
      .pipe(Effect.orElseSucceed(() => null))
    if (info === null) return "nothing" as const
    return info.type === "Directory" ? ("folder" as const) : ("file" as const)
  })

export const inTheWay = (
  root: string,
  relative: string,
  options: { readonly folderAllowed: boolean } = { folderAllowed: false },
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const parts = relative.split("/")
    for (let depth = 1; depth < parts.length; depth += 1) {
      const above = parts.slice(0, depth).join("/")
      const kind = yield* kindAt(path.join(root, above))
      if (kind === "nothing") return null
      if (kind === "link")
        return `${above} is a link there, and holo writes nothing through a link`
      if (kind === "file") return `${above} is a file there, not a folder`
    }
    return !options.folderAllowed &&
      (yield* kindAt(path.join(root, relative))) === "folder"
      ? `${relative} is a folder there`
      : null
  })

export const writeOnDisk = (
  root: string,
  relative: string,
  state: OnDisk | null,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const at = path.join(root, relative)
    const blocked = yield* inTheWay(root, relative, {
      folderAllowed: state === null,
    })
    if (blocked !== null)
      yield* Effect.die(
        new Error(`holo did not write ${relative} in ${root}: ${blocked}.`),
      )
    yield* fileSystem
      .remove(at, { force: true, recursive: state === null })
      .pipe(Effect.ignore)
    if (state === null) {
      let folder = path.dirname(at)
      while (folder.startsWith(`${root}/`)) {
        const entries = yield* fileSystem
          .readDirectory(folder)
          .pipe(Effect.orElseSucceed(() => ["."]))
        if (entries.length > 0) break
        yield* fileSystem.remove(folder).pipe(Effect.ignore)
        folder = path.dirname(folder)
      }
      return
    }
    yield* fileSystem
      .makeDirectory(path.dirname(at), { recursive: true })
      .pipe(Effect.orDie)
    if (state.mode === LINK_MODE) {
      yield* fileSystem
        .symlink(new TextDecoder().decode(state.bytes), at)
        .pipe(Effect.orDie)
      return
    }
    yield* fileSystem.writeFile(at, state.bytes).pipe(Effect.orDie)
    yield* fileSystem
      .chmod(at, state.mode === EXECUTABLE_MODE ? 0o755 : 0o644)
      .pipe(Effect.orDie)
  })

const sameBytes = (left: Uint8Array | null, right: Uint8Array | null) => {
  if (left === null || right === null) return left === right
  if (left.length !== right.length) return false
  for (let at = 0; at < left.length; at += 1)
    if (left[at] !== right[at]) return false
  return true
}

export const sameDisk = (left: OnDisk | null, right: OnDisk | null) =>
  left === null || right === null
    ? left === right
    : left.mode === right.mode && sameBytes(left.bytes, right.bytes)
