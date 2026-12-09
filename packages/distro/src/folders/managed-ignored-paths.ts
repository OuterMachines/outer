import { Effect, FileSystem, Option, Path, PlatformError } from "effect"
import { layer as platformLayer } from "#outer/crypto/platform/bun-services"
import {
  IGNORE_FILE,
  type IgnoreScope,
  ignoreScope,
} from "@outer/gate/contracts/ignore-scope"

const IGNORED_WALK_CONCURRENCY = 16

function ignoredBy(
  rulesIn: (directory: string) => Effect.Effect<Option.Option<string>>,
) {
  const scopes = new Map<string, IgnoreScope>()
  const parentOf = (relative: string) =>
    relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : ""
  const scopeOf = (directory: string): Effect.Effect<IgnoreScope> =>
    Effect.gen(function* () {
      const known = scopes.get(directory)
      if (known !== undefined) return known
      const parent =
        directory === "" ? ignoreScope() : yield* scopeOf(parentOf(directory))
      const rules = yield* rulesIn(directory)
      const scope = Option.isSome(rules)
        ? parent.including(directory, rules.value)
        : parent
      scopes.set(directory, scope)
      return scope
    })
  const here = (relative: string, directory: boolean) =>
    scopeOf(parentOf(relative)).pipe(
      Effect.map((scope) => scope.ignores(relative, directory)),
    )
  return (relative: string, directory: boolean): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const parts = relative.split("/")
      for (let depth = 1; depth < parts.length; depth++)
        if (yield* here(parts.slice(0, depth).join("/"), true)) return true
      return yield* here(relative, directory)
    })
}

export function ignoredBelow(root: string) {
  return ignoredBy((directory) =>
    FileSystem.FileSystem.use((fileSystem) =>
      fileSystem.readFileString(
        `${root}/${directory === "" ? "" : `${directory}/`}${IGNORE_FILE}`,
      ),
    ).pipe(Effect.option, Effect.provide(platformLayer)),
  )
}

export function ignoredInEntries<E>(input: {
  readonly entries: ReadonlyArray<{
    readonly path: string
    readonly kind: string
    readonly contentDigest?: string
    readonly byteLength?: number
  }>
  readonly read: (file: {
    readonly contentDigest: string
    readonly byteLength: number
  }) => Effect.Effect<Uint8Array, E>
}) {
  const files = new Map<
    string,
    { readonly contentDigest: string; readonly byteLength: number }
  >()
  for (const entry of input.entries)
    if (
      entry.kind === "file" &&
      entry.contentDigest !== undefined &&
      entry.byteLength !== undefined &&
      (entry.path === IGNORE_FILE || entry.path.endsWith(`/${IGNORE_FILE}`))
    )
      files.set(entry.path, {
        contentDigest: entry.contentDigest,
        byteLength: entry.byteLength,
      })
  const decoder = new TextDecoder()
  return ignoredBy((directory) => {
    const file = files.get(
      directory === "" ? IGNORE_FILE : `${directory}/${IGNORE_FILE}`,
    )
    return file === undefined
      ? Effect.succeed(Option.none<string>())
      : input.read(file).pipe(
          Effect.map((bytes) => decoder.decode(bytes)),
          Effect.option,
        )
  })
}

const OUTER_FOLDER = ".outer"

export function ignoredPathsUnder(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const walk = (
      directory: string,
      prefix: string,
      inherited: IgnoreScope,
    ): Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError> =>
      Effect.gen(function* () {
        const names = yield* fileSystem.readDirectory(directory)
        const rules = names.includes(IGNORE_FILE)
          ? yield* fileSystem
              .readFileString(path.join(directory, IGNORE_FILE))
              .pipe(Effect.option)
          : Option.none<string>()
        const scope = Option.isSome(rules)
          ? inherited.including(prefix, rules.value)
          : inherited
        const below = yield* Effect.forEach(
          names.filter((name) => prefix !== "" || name !== OUTER_FOLDER),
          (name) =>
            Effect.gen(function* () {
              const relative = prefix === "" ? name : `${prefix}/${name}`
              const absolute = path.join(directory, name)
              const link = yield* fileSystem
                .readLink(absolute)
                .pipe(Effect.option)
              const isDirectory =
                Option.isNone(link) &&
                (yield* fileSystem.stat(absolute)).type === "Directory"
              if (scope.ignores(relative, isDirectory)) return [relative]
              return isDirectory ? yield* walk(absolute, relative, scope) : []
            }),
          { concurrency: IGNORED_WALK_CONCURRENCY },
        )
        return below.flat()
      })
    return yield* walk(root, "", ignoreScope())
  })
}

type IgnoredTreeEntry =
  | {
      readonly kind: "file"
      readonly name: string
      readonly blobAddress: string
      readonly byteLength: number
    }
  | { readonly kind: "directory"; readonly name: string; readonly tree: string }
  | { readonly kind: "symlink"; readonly name: string }

export function ignoredPathsInTree<EntriesError, TextError>(input: {
  readonly root: string
  readonly entries: (
    tree: string,
  ) => Effect.Effect<ReadonlyArray<IgnoredTreeEntry>, EntriesError>
  readonly text: (file: {
    readonly blobAddress: string
    readonly byteLength: number
  }) => Effect.Effect<string, TextError>
}) {
  return Effect.gen(function* () {
    const ignored: Array<string> = []
    const pending: Array<{
      readonly tree: string
      readonly prefix: string
      readonly scope: IgnoreScope
    }> = [{ tree: input.root, prefix: "", scope: ignoreScope() }]
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const entries = yield* input.entries(next.tree)
      const rulesFile = entries.find((entry) => entry.name === IGNORE_FILE)
      if (rulesFile?.kind === "symlink") return Option.none<Array<string>>()
      const scope =
        rulesFile?.kind === "file"
          ? next.scope.including(next.prefix, yield* input.text(rulesFile))
          : next.scope
      for (const entry of entries) {
        if (next.prefix === "" && entry.name === OUTER_FOLDER) continue
        const relative =
          next.prefix === "" ? entry.name : `${next.prefix}/${entry.name}`
        if (scope.ignores(relative, entry.kind === "directory"))
          ignored.push(relative)
        else if (entry.kind === "directory")
          pending.push({ tree: entry.tree, prefix: relative, scope })
      }
    }
    return Option.some(ignored)
  })
}
