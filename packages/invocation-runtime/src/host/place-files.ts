import { fchmodSync } from "node:fs"
import type {
  PlaceAnswer,
  PlaceOperation,
} from "@outer/invocation-runtime-protocol/place"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import { PLACE_INSIDE_NAMES_FUNCTION } from "@outer/invocation-runtime-protocol/workspace-file"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { PlatformError } from "effect/PlatformError"
import { Data, Effect, FileSystem, Option, Path, Result, Stream } from "effect"
import * as Base64 from "effect/encoding/Base64"
import * as BunServices from "@outer/utils/bun-services"

type PlaceFileKind = "file" | "directory" | "symlink" | "other"

type RealRoots = ReadonlyArray<string> | undefined

type PlaceFileResult =
  | { readonly answer: PlaceAnswer }
  | {
      readonly error: string
      readonly refused?: true
      readonly hardLinked?: true
    }

class PlaceFileOutsideRealRoots extends Data.TaggedError(
  "PlaceFileOutsideRealRoots",
)<{ readonly located: string }> {}

class PlaceFileHardLinked extends Data.TaggedError("PlaceFileHardLinked")<{
  readonly located: string
}> {}

const PLACE_OUTSIDE_EXIT = 86

const PINNED_KEPT =
  'outer_kept() { outer_x=$1; shift; for outer_r in "$@"; do case "$outer_x" in "$outer_r"|"${outer_r%/}"/*) return 0 ;; esac; done; return 1; }'

const PINNED_REFUSED = `{ printf "%s" "$outer_h" >&2; exit ${String(PLACE_OUTSIDE_EXIT)}; }`

const PINNED_LIST = [
  PINNED_KEPT,
  'cd -P -- "$1" 2>/dev/null || exit 1',
  "outer_h=$(pwd -P); shift",
  `outer_kept "$outer_h" "$@" || ${PINNED_REFUSED}`,
  'for f in * .[!.]* ..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; if [ -L "$f" ]; then t=symlink; elif [ -d "$f" ]; then t=directory; elif [ -f "$f" ]; then t=file; else t=other; fi; printf "%s\\t%s\\0" "$t" "$f"; done',
].join("\n")

const PINNED_REMOVE = [
  PINNED_KEPT,
  'outer_b=$(basename -- "$1"); outer_all=$2',
  'cd -P -- "$(dirname -- "$1")" 2>/dev/null || exit 0',
  'outer_h="$(pwd -P)"; outer_h="${outer_h%/}/$outer_b"; shift 2',
  `outer_kept "$outer_h" "$@" || ${PINNED_REFUSED}`,
  'if [ "$outer_all" = all ]; then rm -rf -- "./$outer_b"; else rm -f -- "./$outer_b"; fi',
].join("\n")

const PINNED_MKDIR = [
  PINNED_KEPT,
  'outer_d=$1; outer_rest=""; shift',
  'while [ ! -e "$outer_d" ] && [ ! -L "$outer_d" ]; do outer_rest="$(basename -- "$outer_d")${outer_rest:+/$outer_rest}"; outer_d=$(dirname -- "$outer_d"); done',
  'cd -P -- "$outer_d" 2>/dev/null || exit 1',
  "outer_h=$(pwd -P)",
  `outer_kept "$outer_h" "$@" || ${PINNED_REFUSED}`,
  "set -f; IFS=/",
  "for outer_c in $outer_rest; do",
  `mkdir -- "./$outer_c" 2>/dev/null; cd -P -- "./$outer_c" 2>/dev/null || exit 1; outer_h=$(pwd -P); outer_kept "$outer_h" "$@" || ${PINNED_REFUSED}`,
  "done",
].join("\n")

const pinnedText = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(
    Stream.decodeText,
    Stream.runFold(
      () => "",
      (text, chunk) => `${text}${chunk}`,
    ),
  )

const pinned = (script: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const environmentProjection =
      yield* makeRuntimeExecutableEnvironmentProjection({
        projectionClass: "sidecar",
      })
    const handle = yield* spawnProjectedCommand(
      makeProjectedCommand("/bin/sh", ["-c", script, "outer-place", ...args], {
        environmentProjection,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      }),
    )
    return yield* Effect.all(
      {
        exitCode: handle.exitCode,
        stdout: pinnedText(handle.stdout),
        stderr: pinnedText(handle.stderr),
      },
      { concurrency: "unbounded" },
    )
  }).pipe(
    Effect.scoped,
    Effect.provide(BunServices.layer),
    Effect.mapError((cause) => new Error(reasonOf(cause))),
    Effect.flatMap((ran) =>
      Number(ran.exitCode) === PLACE_OUTSIDE_EXIT
        ? Effect.fail(
            new PlaceFileOutsideRealRoots({ located: ran.stderr.trim() }),
          )
        : Number(ran.exitCode) === 0
          ? Effect.succeed(ran.stdout)
          : Effect.fail(
              new Error(
                ran.stderr.trim().length > 0
                  ? ran.stderr.trim()
                  : `the place's shell ended with exit ${String(ran.exitCode)}`,
              ),
            ),
    ),
  )

const pinnedKind = (type: string): PlaceFileKind =>
  type === "file" || type === "directory" || type === "symlink" ? type : "other"

const systemReason = (cause: unknown) =>
  cause instanceof PlatformError && cause.cause instanceof Error
    ? cause.cause.message
    : undefined

const reasonOf = (cause: unknown) =>
  (
    systemReason(cause) ??
    (cause instanceof Error ? cause.message : String(cause))
  ).trim() || "the file could not be used"

const insideRealRoot = (located: string, root: string) =>
  located === root || located.startsWith(root.endsWith("/") ? root : `${root}/`)

const keptIn = (located: string, roots: ReadonlyArray<string>) =>
  roots.some((root) => insideRealRoot(located, root))
    ? Effect.succeed(located)
    : Effect.fail(new PlaceFileOutsideRealRoots({ located }))

const descriptorPath = (opened: FileSystem.File) =>
  "fd" in opened && typeof opened.fd === "number"
    ? Effect.succeed(
        `${process.platform === "linux" ? "/proc/self/fd" : "/dev/fd"}/${String(opened.fd)}`,
      )
    : Effect.fail(
        new Error(
          "this runner cannot tell where a file it opened is, so it did not use it",
        ),
      )

const openedLocation = (opened: FileSystem.File) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    return yield* fileSystem.realPath(yield* descriptorPath(opened))
  })

const keptOpen = (opened: FileSystem.File, roots: RealRoots) =>
  roots === undefined
    ? Effect.void
    : openedLocation(opened).pipe(
        Effect.flatMap((located) => keptIn(located, roots)),
        Effect.asVoid,
      )

const outerRoots = (roots: ReadonlyArray<string>) =>
  roots.filter(
    (root, index) =>
      !roots.some(
        (other, at) =>
          at !== index &&
          insideRealRoot(root, other) &&
          (root !== other || at < index),
      ),
  )

const PINNED_NAMES = [
  PLACE_INSIDE_NAMES_FUNCTION,
  'outer_inside_names "$@"',
].join("\n")

const namesIn = (info: FileSystem.File.Info, roots: ReadonlyArray<string>) =>
  Option.isNone(info.ino)
    ? Effect.succeed(0)
    : pinned(PINNED_NAMES, [
        String(info.ino.value),
        String(info.dev),
        ...outerRoots(roots),
      ]).pipe(
        Effect.map((counted) => {
          const names = Number.parseInt(counted.trim(), 10)
          return Number.isNaN(names) ? 0 : names
        }),
      )

const keptSingleNamed = (
  opened: FileSystem.File,
  located: string,
  roots: RealRoots,
) =>
  Effect.gen(function* () {
    if (roots === undefined) return
    const info = yield* opened.stat
    const links = Option.getOrElse(info.nlink, () => 1)
    if (info.type !== "File" || links <= 1) return
    const names = yield* namesIn(info, roots)
    const after = Option.getOrElse((yield* opened.stat).nlink, () => 1)
    if (names < links || after !== links)
      yield* new PlaceFileHardLinked({ located })
  })

const kindOfInfo = (info: FileSystem.File.Info) => {
  const kind: PlaceFileKind =
    info.type === "Directory"
      ? "directory"
      : info.type === "File"
        ? "file"
        : "other"
  return { kind, size: kind === "file" ? Number(info.size) : 0 }
}

const kindOf = (path: string, roots?: RealRoots) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const linked = yield* fileSystem.readLink(path).pipe(Effect.option)
    if (Option.isSome(linked)) return { kind: "symlink" as const, size: 0 }
    const info = yield* fileSystem.stat(path).pipe(Effect.option)
    if (Option.isNone(info)) return undefined
    if (
      roots === undefined ||
      (info.value.type !== "File" && info.value.type !== "Directory")
    )
      return kindOfInfo(info.value)
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const opened = yield* fileSystem.open(path, { flag: "r" })
        yield* keptOpen(opened, roots)
        return kindOfInfo(yield* opened.stat)
      }),
    )
  })

const readRange = (
  path: string,
  offset: number,
  length: number | undefined,
  roots: RealRoots,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const named = yield* fileSystem.stat(path)
      if (named.type !== "File")
        return yield* Effect.fail(new Error(`${path} is not a file`))
      const opened = yield* fileSystem.open(path, { flag: "r" })
      yield* keptOpen(opened, roots)
      yield* keptSingleNamed(opened, path, roots)
      const info = yield* opened.stat
      if (info.type !== "File")
        return yield* Effect.fail(new Error(`${path} is not a file`))
      const size = Number(info.size)
      const wanted = Math.max(
        0,
        Math.min(size - offset, length ?? Number.MAX_SAFE_INTEGER),
      )
      if (wanted === 0) return { content: new Uint8Array(0), size }
      yield* opened.seek(BigInt(offset), "start")
      const read = yield* opened.readAlloc(wanted)
      return {
        content: Option.getOrElse(read, () => new Uint8Array(0)),
        size,
      }
    }),
  )

const listed = (path: string, roots: RealRoots) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const paths = yield* Path.Path
      const entriesOf = (folder: string) =>
        Effect.gen(function* () {
          const names = yield* fileSystem.readDirectory(folder)
          const entries = yield* Effect.forEach(names, (name) =>
            kindOf(paths.join(folder, name)).pipe(
              Effect.map((found) =>
                found === undefined ? [] : [{ name, type: found.kind }],
              ),
            ),
          )
          return entries.flat()
        })
      if (roots === undefined) return yield* entriesOf(path)
      const opened = yield* fileSystem.open(path, { flag: "r" })
      const located = yield* openedLocation(opened).pipe(
        Effect.flatMap((real) => keptIn(real, roots)),
      )
      if (process.platform === "linux")
        return yield* entriesOf(yield* descriptorPath(opened))
      const listing = yield* pinned(PINNED_LIST, [located, ...roots])
      return listing
        .split("\u0000")
        .filter((line) => line.includes("\t"))
        .map((line) => {
          const tab = line.indexOf("\t")
          return {
            name: line.slice(tab + 1),
            type: pinnedKind(line.slice(0, tab)),
          }
        })
    }),
  )

const writtenIn = (
  path: string,
  content: Uint8Array,
  roots: RealRoots,
  mode?: number,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      if (roots === undefined) {
        yield* fileSystem.writeFile(path, content)
        if (mode !== undefined) yield* fileSystem.chmod(path, mode)
        return path
      }
      const made = yield* fileSystem.open(path, { flag: "wx+" }).pipe(
        Effect.map((opened) => ({ opened, created: true })),
        Effect.catchIf(
          (cause) => cause.reason._tag === "AlreadyExists",
          () =>
            fileSystem
              .open(path, { flag: "r+" })
              .pipe(Effect.map((opened) => ({ opened, created: false }))),
        ),
      )
      const located = yield* openedLocation(made.opened)
      if (!roots.some((root) => insideRealRoot(located, root))) {
        if (made.created) yield* fileSystem.remove(located).pipe(Effect.ignore)
        return yield* new PlaceFileOutsideRealRoots({ located })
      }
      if (!made.created) yield* keptSingleNamed(made.opened, located, roots)
      yield* made.opened.truncate(0)
      yield* made.opened.writeAll(content)
      if (mode !== undefined) {
        if ("fd" in made.opened && typeof made.opened.fd === "number") {
          const fd = made.opened.fd
          yield* Effect.try(() => fchmodSync(fd, mode))
        } else {
          return yield* Effect.fail(
            new Error(
              "this runner cannot change permissions on an opened file without its descriptor",
            ),
          )
        }
      }
      return located
    }),
  )

const madeFolder = (folder: string, roots: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const opened = yield* fileSystem
        .open(folder, { flag: "r" })
        .pipe(Effect.option)
      const info = Option.isNone(opened)
        ? Option.none<FileSystem.File.Info>()
        : yield* opened.value.stat.pipe(Effect.option)
      yield* Option.isSome(opened) &&
      Option.isSome(info) &&
      info.value.type === "Directory"
        ? keptOpen(opened.value, roots)
        : pinned(PINNED_MKDIR, [folder, ...roots])
    }),
  )

const realPathOf = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    return yield* fileSystem
      .realPath(path)
      .pipe(
        Effect.catch(() =>
          fileSystem
            .realPath(paths.dirname(path))
            .pipe(
              Effect.map((parent) => paths.join(parent, paths.basename(path))),
            ),
        ),
      )
  })

const nearestRealPath = (
  path: string,
): Effect.Effect<string, PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const parent = paths.dirname(path)
    return yield* fileSystem
      .realPath(path)
      .pipe(
        Effect.catch((cause) =>
          parent === path
            ? Effect.fail(cause)
            : nearestRealPath(parent).pipe(
                Effect.map((real) => paths.join(real, paths.basename(path))),
              ),
        ),
      )
  })

const keptInRealRoots = (operation: PlaceOperation) =>
  Effect.gen(function* () {
    const unchecked = { operation, roots: undefined }
    if (!("path" in operation)) return unchecked
    const given = "realRoots" in operation ? operation.realRoots : undefined
    if (given === undefined || given.length === 0) return unchecked
    const fileSystem = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const located =
      operation.kind === "file.stat" || operation.kind === "file.remove"
        ? paths.join(
            yield* nearestRealPath(paths.dirname(operation.path)),
            paths.basename(operation.path),
          )
        : yield* nearestRealPath(operation.path)
    const resolved = yield* Effect.forEach(given, (root) =>
      fileSystem.realPath(root).pipe(Effect.option),
    )
    const roots = resolved.flatMap((root) =>
      Option.isSome(root) ? [root.value] : [],
    )
    yield* keptIn(located, roots)
    return { operation: { ...operation, path: located }, roots }
  })

const answerOf = (
  operation: PlaceOperation,
  roots: RealRoots,
): Effect.Effect<
  PlaceAnswer | undefined,
  PlatformError | Error | PlaceFileOutsideRealRoots | PlaceFileHardLinked,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    switch (operation.kind) {
      case "file.read": {
        const read = yield* readRange(
          operation.path,
          operation.offset ?? 0,
          operation.length,
          roots,
        )
        return {
          kind: "file.read",
          content: Base64.encode(read.content),
          size: read.size,
        }
      }
      case "file.stat": {
        const found = yield* kindOf(operation.path, roots)
        return found === undefined
          ? { kind: "file.stat", exists: false, type: null, size: null }
          : {
              kind: "file.stat",
              exists: true,
              type: found.kind,
              size: found.size,
            }
      }
      case "file.realpath": {
        const real = yield* realPathOf(operation.path)
        if (roots !== undefined) yield* keptIn(real, roots)
        return { kind: "file.realpath", path: real }
      }
      case "file.mkdir":
        if (roots === undefined)
          yield* fileSystem.makeDirectory(operation.path, { recursive: true })
        else yield* madeFolder(operation.path, roots)
        return { kind: "file.mkdir" }
      case "file.list":
        return {
          kind: "file.list",
          entries: yield* listed(operation.path, roots),
        }
      case "file.write": {
        if (operation.offset !== undefined) return undefined
        const bytes = Base64.decode(operation.content)
        if (Result.isFailure(bytes))
          return yield* Effect.fail(
            new Error("The file's content is not base64."),
          )
        if (roots === undefined)
          yield* fileSystem.makeDirectory(paths.dirname(operation.path), {
            recursive: true,
          })
        else yield* madeFolder(paths.dirname(operation.path), roots)
        yield* writtenIn(operation.path, bytes.success, roots, operation.mode)
        return { kind: "file.write" }
      }
      case "file.remove":
        if (roots === undefined)
          yield* fileSystem.remove(operation.path, {
            recursive: operation.recursive === true,
            force: true,
          })
        else
          yield* pinned(PINNED_REMOVE, [
            operation.path,
            operation.recursive === true ? "all" : "one",
            ...roots,
          ])
        return { kind: "file.remove" }
      default:
        return undefined
    }
  })

export function answerPlaceFile(
  operation: PlaceOperation,
): Promise<PlaceFileResult> {
  return Effect.runPromise(
    keptInRealRoots(operation).pipe(
      Effect.flatMap((kept) => answerOf(kept.operation, kept.roots)),
      Effect.map(
        (answer): PlaceFileResult =>
          answer === undefined
            ? {
                error: `This runner does not answer ${operation.kind} itself.`,
              }
            : { answer },
      ),
      Effect.catchTag("PlaceFileOutsideRealRoots", (outside) =>
        Effect.succeed<PlaceFileResult>({
          error: outside.located,
          refused: true,
        }),
      ),
      Effect.catchTag("PlaceFileHardLinked", (linked) =>
        Effect.succeed<PlaceFileResult>({
          error: linked.located,
          refused: true,
          hardLinked: true,
        }),
      ),
      Effect.catch((cause) =>
        Effect.succeed<PlaceFileResult>({ error: reasonOf(cause) }),
      ),
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
    ),
  )
}
