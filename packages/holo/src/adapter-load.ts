import type {
  AdapterFixture,
  AdapterPackage,
  FolderAdapter,
} from "#holo/adapter"
import { gitFixture, jujutsuFixture } from "#holo/adapters/fixtures"
import { gitAdapter } from "#holo/adapters/git"
import { jujutsuAdapter } from "#holo/adapters/jujutsu"
import { Data, Effect, FileSystem, Path, Predicate, Schema } from "effect"

export class AdapterLoadFailed extends Data.TaggedError("AdapterLoadFailed")<{
  readonly message: string
}> {}

const BUILT_IN: ReadonlyMap<string, AdapterPackage> = new Map([
  ["git", { adapter: gitAdapter, fixture: gitFixture }],
  ["jujutsu", { adapter: jujutsuAdapter, fixture: jujutsuFixture }],
])

const operation = <F>() =>
  Schema.declare((input): input is F => Predicate.isFunction(input))

const AdapterPackageSchema = Schema.Struct({
  adapter: Schema.Struct({
    kind: Schema.String,
    title: Schema.String,
    words: Schema.Struct({ message: Schema.String, line: Schema.String }),
    detect: operation<FolderAdapter["detect"]>(),
    attach: operation<FolderAdapter["attach"]>(),
    capture: operation<FolderAdapter["capture"]>(),
    publish: operation<FolderAdapter["publish"]>(),
    advance: operation<FolderAdapter["advance"]>(),
    checkout: operation<FolderAdapter["checkout"]>(),
    release: operation<FolderAdapter["release"]>(),
    seal: operation<FolderAdapter["seal"]>(),
    prepareMerge: operation<FolderAdapter["prepareMerge"]>(),
    materialize: operation<FolderAdapter["materialize"]>(),
    changes: operation<FolderAdapter["changes"]>(),
    widen: Schema.optionalKey(operation<NonNullable<FolderAdapter["widen"]>>()),
    lines: Schema.optionalKey(
      Schema.Struct({
        tip: operation<NonNullable<FolderAdapter["lines"]>["tip"]>(),
      }),
    ),
  }),
  fixture: Schema.Struct({
    create: operation<AdapterFixture["create"]>(),
    commit: operation<AdapterFixture["commit"]>(),
    line: Schema.optionalKey(operation<NonNullable<AdapterFixture["line"]>>()),
  }),
})

const decodePackage = Schema.decodeUnknownEffect(AdapterPackageSchema)

const Conditions = Schema.Record(Schema.String, Schema.String)

const ManifestSchema = Schema.Struct({
  exports: Schema.optionalKey(
    Schema.Union([
      Schema.String,
      Conditions,
      Schema.Record(Schema.String, Schema.Union([Schema.String, Conditions])),
    ]),
  ),
  main: Schema.optionalKey(Schema.String),
})

type Manifest = typeof ManifestSchema.Type

const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(ManifestSchema),
)

type Entry =
  | string
  | Readonly<Record<string, string | Readonly<Record<string, string>>>>

const CONDITIONS = ["bun", "import", "default"]

const chosen = (entry: Entry) => {
  if (Predicate.isString(entry)) return entry
  for (const condition of CONDITIONS) {
    const value = entry[condition]
    if (Predicate.isString(value)) return value
  }
  return null
}

const entryOf = (manifest: Manifest) => {
  const exported = manifest.exports
  if (exported === undefined) return manifest.main ?? "index.js"
  if (Predicate.isString(exported)) return exported
  return chosen(exported["."] ?? exported)
}

const installedPackage = (name: string, cwd: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    let dir = path.resolve(cwd)
    while (true) {
      const folder = path.join(dir, "node_modules", name)
      const text = yield* fileSystem
        .readFileString(path.join(folder, "package.json"))
        .pipe(Effect.orElseSucceed(() => null))
      if (text !== null) {
        const manifest = decodeManifest(text)
        const entry = manifest._tag === "Some" ? entryOf(manifest.value) : null
        return entry === null ? null : path.join(folder, entry)
      }
      const parent = path.dirname(dir)
      if (parent === dir) return null
      dir = parent
    }
  })

export const loadAdapterPackage = (named: string, cwd: string) =>
  Effect.gen(function* () {
    const builtIn = BUILT_IN.get(named)
    if (builtIn !== undefined) return { pack: builtIn, from: null }
    const path = yield* Path.Path
    const specifier =
      named.startsWith(".") || named.startsWith("/")
        ? path.resolve(cwd, named)
        : named
    const resolved = yield* Effect.try({
      try: () => Bun.resolveSync(specifier, cwd),
      catch: () => null,
    }).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap((found) =>
        found !== null || specifier !== named
          ? Effect.succeed(found)
          : installedPackage(named, cwd).pipe(
              Effect.flatMap((local) =>
                local !== null
                  ? Effect.succeed(local)
                  : installedPackage(named, path.dirname(process.execPath)),
              ),
            ),
      ),
    )
    if (resolved === null)
      return yield* new AdapterLoadFailed({
        message: `${named} is not an adapter holo can find from ${cwd} or beside holo itself: name git, jujutsu, an installed package or a module's path.`,
      })
    const pack: AdapterPackage = yield* Effect.tryPromise({
      try: () => import(resolved),
      catch: (cause) =>
        new AdapterLoadFailed({
          message: `${resolved} could not be loaded: ${String(cause)}${String(cause).includes("Cannot find package") ? `\nA compiled holo loads an adapter as one module with its dependencies inside: bun build --target=bun --format=esm <entry> --outfile <file>, then name that file or point the package's exports at it.` : ""}`,
        }),
    }).pipe(
      Effect.flatMap((loaded) =>
        decodePackage(loaded, { errors: "all" }).pipe(
          Effect.mapError(
            (issue) =>
              new AdapterLoadFailed({
                message: `${resolved} is not a holo adapter package (see holo's docs/adapters.md):\n${issue.message}`,
              }),
          ),
        ),
      ),
    )
    return { pack, from: resolved }
  })
