import { readdir } from "node:fs/promises"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { PREWARM_PLUGIN_ID } from "@outer/gate/contracts/space-declaration"
import type { SpaceFolderVersionRef } from "@outer/gate/contracts/space-folders"
import { cloneFilesOnly, volumeSurelyClones } from "@outer/services/clone-tree"
import * as Crypto from "@outer/utils/crypto"
import {
  Cause,
  Clock,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
  type Types,
} from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { readStoredTask } from "#outer/execution-core/task-rows"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  ignoredBelow,
  ignoredPathsUnder,
} from "#outer/folders/managed-ignored-paths"

export const PREWARM_RUN_LIMIT_MS = 90 * 60_000

const FOLDER_BASES_DIRECTORY = "bases"
const HOSTED_BASES_DIRECTORY = "hosted-bases"
const HOSTED_BASE_UNUSED_MS = 30 * 24 * 60 * 60_000
const HOSTED_BASE_USE_NOTED_EVERY_MS = 60 * 60_000

const MANIFEST_FILE = "manifest.json"
const ENTRIES_FILE = "entries.json"
const TREE_DIRECTORY = "tree"
const TAKEN_DIRECTORY = "taken"
const FRESH_NEXT_FILE = "fresh-next"
const TAKEN_SUFFIX = ".json"
const STAGING_SUFFIX = ".staging"
const REPLACED_INFIX = ".replaced-"
const FOLDER_BASES_KEPT = 2
const SYMLINK_WALK_CONCURRENCY = 16
const REPOSITORY_FOLDERS: ReadonlySet<string> = new Set([".git", ".jj"])
const OUTER_FOLDER = ".outer"

const HOST_FOLDER_BASE_CLASS = "host:"
const SHOWN_COMMIT_LENGTH = 12

const VersionCommitHexSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{40,64}$/u),
)
const decodeVersionCommit = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ commitSha: VersionCommitHexSchema }),
    Schema.Struct({ commitId: VersionCommitHexSchema }),
  ]),
)

export function folderVersionShown(
  version: Pick<SpaceFolderVersionRef, "ordinal" | "providerRef">,
) {
  return Option.match(decodeVersionCommit(version.providerRef), {
    onSome: (ref) =>
      `commit ${("commitSha" in ref ? ref.commitSha : ref.commitId).slice(0, SHOWN_COMMIT_LENGTH)}`,
    onNone: () => `version ${version.ordinal}`,
  })
}

export function folderBaseClassOf(place: {
  readonly placeId: string
  readonly computerId: string
  readonly onDisk: boolean
}) {
  return place.onDisk
    ? `${HOST_FOLDER_BASE_CLASS}${place.computerId}`
    : `${place.placeId}@${place.computerId}`
}

export function isHostFolderBaseClass(baseClass: string) {
  return baseClass.startsWith(HOST_FOLDER_BASE_CLASS)
}

export function folderBaseDeclared(input: {
  readonly folderId: string
  readonly baseClass: string
}) {
  return `${input.folderId}\u0000${input.baseClass}`
}

export function isPrewarmTask(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return readStoredTask(database, taskId).pipe(
    Effect.map((task) => task?.declaration?.plugin === PREWARM_PLUGIN_ID),
  )
}

const folderBaseTurns = makeKeyedPermits()

const FolderBaseEntrySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("file"),
    path: Schema.String,
    mode: Schema.Int,
    byteLength: Schema.Int,
    contentDigest: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("directory"),
    path: Schema.String,
    mode: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("symlink"),
    path: Schema.String,
    target: Schema.String,
  }),
])

type FolderBaseEntry = Schema.Schema.Type<typeof FolderBaseEntrySchema>

const FolderBaseEntriesJson = Schema.fromJsonString(
  Schema.Array(FolderBaseEntrySchema),
)

const FolderImageKeptSchema = Schema.Struct({
  imageId: Schema.String,
  allocatedBytes: Schema.Int,
})
export type FolderImageKept = Schema.Schema.Type<typeof FolderImageKeptSchema>

type FolderBaseHolds =
  | { readonly kind: "tree" }
  | {
      readonly kind: "entries"
      readonly entries: ReadonlyArray<FolderBaseEntry>
    }
  | { readonly kind: "image"; readonly image: FolderImageKept }

const FolderBaseManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  folderId: Schema.String,
  baseClass: Schema.String,
  versionId: Schema.String,
  shownAs: Schema.String,
  builtAt: Schema.String,
  taskId: Schema.String,
  attemptId: Schema.String,
  paths: Schema.Array(Schema.String),
  holds: Schema.Literals(["tree", "entries", "image"]),
  image: Schema.optional(FolderImageKeptSchema),
  heldOn: Schema.optional(Schema.String),
})
type FolderBaseManifest = Schema.Schema.Type<typeof FolderBaseManifestSchema>

const FolderBaseManifestJson = Schema.fromJsonString(FolderBaseManifestSchema)

const FolderBaseTakenSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  holderTaskId: Schema.String,
  copyId: Schema.String,
  versionId: Schema.NullOr(Schema.String),
})
export type FolderBaseTaken = Schema.Schema.Type<typeof FolderBaseTakenSchema>

const FolderBaseTakenJson = Schema.fromJsonString(FolderBaseTakenSchema)

type FolderBase = {
  readonly manifest: FolderBaseManifest
  readonly root: string
  readonly tree: string
}

export type FolderBaseApplied = {
  readonly versionId: string
  readonly shownAs: string
  readonly builtAt: string
  readonly paths: ReadonlyArray<string>
}

export type FolderBaseKey = {
  readonly foldersRoot: string
  readonly folderId: string
  readonly baseClass: string
}

export type FolderBaseOutputsKeep = (found: {
  readonly placeId: string
  readonly computerId: string
  readonly entries: ReadonlyArray<FolderBaseEntry>
  readonly linkedIn: (
    paths: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlySet<string>, Error>
}) => Effect.Effect<ReadonlyArray<FolderBaseEntry>, Error>

type FolderBasePlace = {
  readonly placeId: string
  readonly computerId: string
}

export type FolderBaseImageAsk = {
  readonly folderKeyOf: (place: FolderBasePlace) => Effect.Effect<string, Error>
  readonly label: (paths: ReadonlyArray<string>) => string
}

export type FolderBaseImageSaved = FolderImageKept & {
  readonly kind: "image"
  readonly paths: ReadonlyArray<string>
  readonly place: FolderBasePlace
}

export type FolderBaseHostAsk = {
  readonly folderKeyOf: (place: FolderBasePlace) => Effect.Effect<string, Error>
  readonly version: string
  readonly versionsKept: (
    place: FolderBasePlace,
  ) => Effect.Effect<ReadonlyArray<string>, Error>
}

export type FolderBaseHostKept = {
  readonly kind: "hosted"
  readonly computerId: string
}

export type FolderBaseOutputsOf = (input: {
  readonly taskId: string
  readonly folderId: string
  readonly keep: FolderBaseOutputsKeep
  readonly image?: FolderBaseImageAsk | undefined
  readonly host?: FolderBaseHostAsk | undefined
}) => Effect.Effect<boolean | FolderBaseImageSaved | FolderBaseHostKept, Error>

const manifestsRead = new Map<
  string,
  { readonly stamp: string; readonly manifest: FolderBaseManifest }
>()

const readManifest = (at: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const info = yield* fileSystem.stat(at)
    const stamp = [
      Option.getOrElse(info.ino, () => 0),
      Option.match(info.mtime, {
        onNone: () => 0,
        onSome: (date) => date.getTime(),
      }),
      info.size,
    ].join(":")
    const known = manifestsRead.get(at)
    if (known?.stamp === stamp) return known.manifest
    const manifest = yield* fileSystem
      .readFileString(at)
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(FolderBaseManifestJson)))
    manifestsRead.set(at, { stamp, manifest })
    return manifest
  })

function inFolderBaseTurn<A, E, R>(
  key: FolderBaseKey,
  effect: Effect.Effect<A, E, R>,
) {
  return folderBaseTurns.withPermit(
    `${key.foldersRoot}\u0000${folderBaseDeclared(key)}`,
    effect,
  )
}

function folderBasesOf(input: FolderBaseKey) {
  return Path.Path.use((path) =>
    Effect.succeed(
      path.join(
        input.foldersRoot,
        FOLDER_BASES_DIRECTORY,
        encodeURIComponent(input.folderId),
        encodeURIComponent(input.baseClass),
      ),
    ),
  )
}

const insideAny = (folders: ReadonlyArray<string>, relative: string) =>
  folders.some(
    (folder) =>
      relative === folder ||
      relative.startsWith(`${folder}/`) ||
      folder.startsWith(`${relative}/`),
  )

const readyBases = (input: FolderBaseKey) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bases = yield* folderBasesOf(input)
    const names = yield* fileSystem
      .readDirectory(bases)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const found = yield* Effect.forEach(
      names.filter(
        (name) =>
          name !== TAKEN_DIRECTORY &&
          !name.endsWith(STAGING_SUFFIX) &&
          !name.includes(REPLACED_INFIX),
      ),
      (name) =>
        readManifest(path.join(bases, name, MANIFEST_FILE)).pipe(
          Effect.map((manifest) =>
            Option.some({
              manifest,
              root: path.join(bases, name),
              tree: path.join(bases, name, TREE_DIRECTORY),
            }),
          ),
          Effect.orElseSucceed(() => Option.none<FolderBase>()),
        ),
    )
    return found
      .flatMap(Option.toArray)
      .toSorted((left, right) =>
        right.manifest.builtAt.localeCompare(left.manifest.builtAt),
      )
  })

function newestFolderBase(input: FolderBaseKey) {
  return readyBases(input).pipe(
    Effect.map((bases) => Option.fromUndefinedOr(bases[0])),
  )
}

function folderBaseAt(input: FolderBaseKey, versionId: string | null) {
  return readyBases(input).pipe(
    Effect.map((bases) =>
      Option.fromUndefinedOr(
        versionId === null
          ? bases[0]
          : bases.find((base) => base.manifest.versionId === versionId),
      ),
    ),
  )
}

const takenFolder = (key: FolderBaseKey) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return path.join(yield* folderBasesOf(key), TAKEN_DIRECTORY)
  })

export function folderBaseTakers(key: FolderBaseKey) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* takenFolder(key)
    const names = yield* fileSystem
      .readDirectory(folder)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const found = yield* Effect.forEach(
      names.filter((name) => name.endsWith(TAKEN_SUFFIX)),
      (name) =>
        fileSystem
          .readFileString(path.join(folder, name))
          .pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(FolderBaseTakenJson)),
            Effect.option,
          ),
    )
    return found.flatMap(Option.toArray)
  })
}

export function takenFolderBase(key: FolderBaseKey, holderTaskId: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fileSystem
      .readFileString(
        path.join(
          yield* takenFolder(key),
          `${encodeURIComponent(holderTaskId)}${TAKEN_SUFFIX}`,
        ),
      )
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(FolderBaseTakenJson)),
        Effect.option,
      )
  })
}

export function takeFolderBase(
  key: FolderBaseKey,
  taken: Omit<FolderBaseTaken, "schemaVersion">,
) {
  return inFolderBaseTurn(
    key,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const crypto = yield* Crypto.Crypto
      const folder = yield* takenFolder(key)
      yield* fileSystem.makeDirectory(folder, { recursive: true })
      const at = path.join(
        folder,
        `${encodeURIComponent(taken.holderTaskId)}${TAKEN_SUFFIX}`,
      )
      const writing = `${at}.${yield* crypto.randomUUIDv4}${STAGING_SUFFIX}`
      yield* fileSystem.writeFileString(
        writing,
        yield* Schema.encodeEffect(FolderBaseTakenJson)({
          schemaVersion: 1,
          ...taken,
        }),
      )
      yield* fileSystem.rename(writing, at)
    }),
  )
}

export function forgetFolderBaseTaker(
  key: FolderBaseKey,
  holderTaskId: string,
) {
  return inFolderBaseTurn(
    key,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fileSystem.remove(
        path.join(
          yield* takenFolder(key),
          `${encodeURIComponent(holderTaskId)}${TAKEN_SUFFIX}`,
        ),
        { force: true },
      )
    }),
  )
}

const pruneFolderBases = (input: FolderBaseKey) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bases = yield* folderBasesOf(input)
    const taken = new Set(
      (yield* folderBaseTakers(input)).flatMap((taker) =>
        taker.versionId === null ? [] : [taker.versionId],
      ),
    )
    const older = (yield* readyBases(input))
      .slice(FOLDER_BASES_KEPT)
      .filter((base) => !taken.has(base.manifest.versionId))
    const replaced = (yield* fileSystem
      .readDirectory(bases)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).filter(
      (name) => name.includes(REPLACED_INFIX) || name.endsWith(STAGING_SUFFIX),
    )
    yield* Effect.forEach(
      [
        ...older.map((base) => base.root),
        ...replaced.map((name) => path.join(bases, name)),
      ],
      (root) =>
        fileSystem
          .remove(root, { recursive: true, force: true })
          .pipe(
            Effect.andThen(
              Effect.sync(() =>
                manifestsRead.delete(path.join(root, MANIFEST_FILE)),
              ),
            ),
          ),
      { discard: true },
    )
  })

function keepFolderBase<E, R>(input: {
  readonly key: FolderBaseKey
  readonly versionId: string
  readonly shownAs: string
  readonly taskId: string
  readonly attemptId: string
  readonly heldOn?: string | undefined
  readonly replaceOthers?: boolean | undefined
  readonly fill: (staging: { readonly tree: string }) => Effect.Effect<
    Option.Option<{
      readonly paths: ReadonlyArray<string>
      readonly holds: FolderBaseHolds
    }>,
    E,
    R
  >
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const crypto = yield* Crypto.Crypto
    const bases = yield* folderBasesOf(input.key)
    const final = path.join(bases, encodeURIComponent(input.versionId))
    const staging = `${final}.${yield* crypto.randomUUIDv4}${STAGING_SUFFIX}`
    const tree = path.join(staging, TREE_DIRECTORY)
    yield* fileSystem.makeDirectory(tree, { recursive: true })
    const filled = yield* input
      .fill({ tree })
      .pipe(
        Effect.onError(() =>
          fileSystem
            .remove(staging, { recursive: true, force: true })
            .pipe(Effect.ignore),
        ),
      )
    if (Option.isNone(filled)) {
      yield* fileSystem.remove(staging, { recursive: true, force: true })
      return Option.none<FolderBaseManifest>()
    }
    if (filled.value.holds.kind === "entries")
      yield* fileSystem.writeFileString(
        path.join(staging, ENTRIES_FILE),
        yield* Schema.encodeEffect(FolderBaseEntriesJson)(
          filled.value.holds.entries,
        ),
      )
    const manifest: Types.Mutable<FolderBaseManifest> = {
      schemaVersion: 2,
      folderId: input.key.folderId,
      baseClass: input.key.baseClass,
      versionId: input.versionId,
      shownAs: input.shownAs,
      builtAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      taskId: input.taskId,
      attemptId: input.attemptId,
      paths: filled.value.paths,
      holds: filled.value.holds.kind,
    }
    if (filled.value.holds.kind === "image")
      manifest.image = filled.value.holds.image
    if (input.heldOn !== undefined) manifest.heldOn = input.heldOn
    yield* fileSystem.writeFileString(
      path.join(staging, MANIFEST_FILE),
      yield* Schema.encodeEffect(FolderBaseManifestJson)(manifest),
    )
    const replaced = `${final}${REPLACED_INFIX}${yield* crypto.randomUUIDv4}`
    if (yield* fileSystem.exists(final))
      yield* fileSystem.rename(final, replaced)
    yield* fileSystem.rename(staging, final)
    if (input.replaceOthers === true) {
      const keepName = encodeURIComponent(input.versionId)
      const names = yield* fileSystem
        .readDirectory(bases)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      yield* Effect.forEach(
        names.filter((name) => name !== TAKEN_DIRECTORY && name !== keepName),
        (name) => {
          const target = path.join(bases, name)
          manifestsRead.delete(path.join(target, MANIFEST_FILE))
          return fileSystem
            .remove(target, { recursive: true, force: true })
            .pipe(Effect.ignore)
        },
        { discard: true },
      )
    } else {
      yield* pruneFolderBases(input.key)
    }
    return Option.some(manifest)
  }).pipe((kept) => inFolderBaseTurn(input.key, kept))
}

export function folderDiskKey(
  key: Pick<FolderBaseKey, "folderId" | "baseClass">,
) {
  return sha256Hex([key.folderId, "\u0000", key.baseClass])
}

const freshNextAt = (key: FolderBaseKey) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return path.join(yield* folderBasesOf(key), FRESH_NEXT_FILE)
  })

export function markFolderBaseFresh(key: FolderBaseKey) {
  return inFolderBaseTurn(
    key,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const at = yield* freshNextAt(key)
      yield* fileSystem.makeDirectory(path.dirname(at), { recursive: true })
      yield* fileSystem.writeFileString(at, "")
    }),
  )
}

export function folderBaseFresh(key: FolderBaseKey) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    return yield* fileSystem
      .exists(yield* freshNextAt(key))
      .pipe(Effect.orElseSucceed(() => false))
  })
}

export function keepFolderImage(input: {
  readonly key: FolderBaseKey
  readonly versionId: string
  readonly shownAs: string
  readonly taskId: string
  readonly attemptId: string
  readonly paths: ReadonlyArray<string>
  readonly image: FolderImageKept
}) {
  return keepFolderBase({
    key: input.key,
    versionId: input.versionId,
    shownAs: input.shownAs,
    taskId: input.taskId,
    attemptId: input.attemptId,
    replaceOthers: true,
    fill: () =>
      Effect.succeed(
        Option.some({
          paths: input.paths,
          holds: { kind: "image" as const, image: input.image },
        }),
      ),
  })
}

export function removeFolderBase(key: FolderBaseKey, versionId: string) {
  return inFolderBaseTurn(
    key,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const at = path.join(
        yield* folderBasesOf(key),
        encodeURIComponent(versionId),
      )
      yield* fileSystem.remove(at, { recursive: true, force: true })
      manifestsRead.delete(path.join(at, MANIFEST_FILE))
    }),
  )
}

export function removeFolderBases(key: FolderBaseKey) {
  return inFolderBaseTurn(
    key,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const bases = yield* folderBasesOf(key)
      yield* fileSystem.remove(bases, { recursive: true, force: true })
      for (const read of manifestsRead.keys())
        if (read.startsWith(`${bases}/`)) manifestsRead.delete(read)
    }),
  )
}

const leftOutOfBase = (input: {
  readonly relative: string
  readonly leftOut: ReadonlyArray<string>
}) =>
  input.relative
    .split("/")
    .some(
      (segment, depth) =>
        (depth === 0 && REPOSITORY_FOLDERS.has(segment)) ||
        segment === OUTER_FOLDER,
    ) || insideAny(input.leftOut, input.relative)

const isCheckout = (folder: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const repository of REPOSITORY_FOLDERS)
      if (
        yield* fileSystem
          .exists(path.join(folder, repository))
          .pipe(Effect.orElseSucceed(() => false))
      )
        return true
    return false
  })

const insideRoot = (roots: ReadonlyArray<string>, target: string) =>
  roots.find((root) => target === root || target.startsWith(`${root}/`))

const MAX_BASE_SYMLINK_HOPS = 40

const linkChainEscapes = (
  relativePath: string,
  target: string,
  links: ReadonlyMap<string, string>,
): boolean => {
  if (target.startsWith("/")) return true
  const parent = relativePath.includes("/")
    ? relativePath.slice(0, relativePath.lastIndexOf("/"))
    : ""
  const stack = parent === "" ? [] : parent.split("/")
  const queue = target.split(/[\\/]+/u)
  let hops = 0
  while (queue.length > 0) {
    const segment = queue.shift()!
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      if (stack.length === 0) return true
      stack.pop()
      continue
    }
    stack.push(segment)
    const candidate = stack.join("/")
    const chained = links.get(candidate)
    if (chained !== undefined) {
      hops += 1
      if (hops > MAX_BASE_SYMLINK_HOPS || chained.startsWith("/")) return true
      stack.pop()
      queue.unshift(...chained.split(/[\\/]+/u))
    }
  }
  return false
}

const keptLinks = (input: {
  readonly tree: string
  readonly copyRoots: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const [copy] = input.copyRoots
    if (copy === undefined) return
    const links = new Map<string, string>()
    const settle = (relative: string): Effect.Effect<void, Error> =>
      Effect.gen(function* () {
        const at = path.join(input.tree, relative)
        const target = yield* fileSystem.readLink(at)
        const inCopy = path.join(copy, relative)
        if (path.isAbsolute(target)) {
          const root = insideRoot(input.copyRoots, target)
          yield* fileSystem.remove(at)
          if (root !== undefined) {
            const rewritten = path.relative(
              path.dirname(inCopy),
              path.join(copy, path.relative(root, target)),
            )
            yield* fileSystem.symlink(rewritten, at)
            links.set(relative, rewritten)
          }
          return
        }
        if (
          insideRoot([copy], path.resolve(path.dirname(inCopy), target)) ===
          undefined
        ) {
          yield* fileSystem.remove(at)
          return
        }
        links.set(relative, target)
      })
    const walk = (relative: string): Effect.Effect<void, Error> =>
      Effect.gen(function* () {
        const children = yield* Effect.tryPromise(() =>
          readdir(path.join(input.tree, relative), { withFileTypes: true }),
        )
        yield* Effect.forEach(
          children,
          (child) => {
            const inside =
              relative === "" ? child.name : `${relative}/${child.name}`
            if (child.isSymbolicLink()) return settle(inside)
            if (child.isDirectory()) return walk(inside)
            return Effect.void
          },
          { concurrency: SYMLINK_WALK_CONCURRENCY, discard: true },
        )
      })
    yield* walk("")
    const linkEscapesOnDisk = (
      relative: string,
      target: string,
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        if (linkChainEscapes(relative, target, links)) return true
        const parent = relative.includes("/")
          ? relative.slice(0, relative.lastIndexOf("/"))
          : ""
        const stack = parent === "" ? [] : parent.split("/")
        const queue = target.split(/[\\/]+/u)
        let hops = 0
        while (queue.length > 0) {
          const segment = queue.shift()!
          if (segment === "" || segment === ".") continue
          if (segment === "..") {
            if (stack.length === 0) return true
            stack.pop()
            continue
          }
          stack.push(segment)
          const candidate = stack.join("/")
          let chained = links.get(candidate)
          if (chained === undefined) {
            const onCopy = yield* fileSystem
              .readLink(path.join(copy, candidate))
              .pipe(Effect.option)
            if (Option.isSome(onCopy)) chained = onCopy.value
          }
          if (chained !== undefined) {
            hops += 1
            if (hops > MAX_BASE_SYMLINK_HOPS || path.isAbsolute(chained))
              return true
            stack.pop()
            queue.unshift(...chained.split(/[\\/]+/u))
          }
        }
        return false
      })
    yield* Effect.forEach(
      [...links.entries()],
      ([relative, target]) =>
        linkEscapesOnDisk(relative, target).pipe(
          Effect.flatMap((escapes) =>
            escapes
              ? fileSystem
                  .remove(path.join(input.tree, relative), { force: true })
                  .pipe(Effect.ignore)
              : Effect.void,
          ),
        ),
      { concurrency: SYMLINK_WALK_CONCURRENCY, discard: true },
    )
  })

const sameVolume = (left: string, right: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const [one, other] = yield* Effect.all([
      fileSystem.stat(left),
      fileSystem.stat(right),
    ])
    return one.dev === other.dev
  })

export function captureHostFolderBase(input: {
  readonly key: FolderBaseKey
  readonly copy: string
  readonly leftOut: ReadonlyArray<string>
  readonly versionId: string
  readonly shownAs: string
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const ignored = yield* ignoredPathsUnder(input.copy)
    const paths = yield* Effect.filter(
      ignored.filter(
        (relative) => !leftOutOfBase({ relative, leftOut: input.leftOut }),
      ),
      (relative) =>
        isCheckout(path.join(input.copy, relative)).pipe(
          Effect.map((checkout) => !checkout),
        ),
    )
    if (paths.length === 0) return Option.none<FolderBaseManifest>()
    const bases = yield* folderBasesOf(input.key)
    yield* fileSystem.makeDirectory(bases, { recursive: true })
    if (
      !(yield* volumeSurelyClones(bases)) ||
      !(yield* sameVolume(bases, input.copy))
    ) {
      yield* Effect.logInfo(
        "The prewarmed build of a Folder was not kept: the disk that holds it cannot clone files from the Task's copy, and copying it in full costs as much as building it.",
        {
          code: "folder_base_not_cloneable",
          folderId: input.key.folderId,
          baseClass: input.key.baseClass,
        },
      )
      return Option.none<FolderBaseManifest>()
    }
    const copyRoots = [
      ...new Set([input.copy, yield* fileSystem.realPath(input.copy)]),
    ]
    return yield* keepFolderBase({
      key: input.key,
      versionId: input.versionId,
      shownAs: input.shownAs,
      taskId: input.taskId,
      attemptId: input.attemptId,
      fill: ({ tree }) =>
        Effect.gen(function* () {
          yield* Effect.forEach(
            [...new Set(paths.map((relative) => path.dirname(relative)))],
            (folder) =>
              fileSystem.makeDirectory(path.join(tree, folder), {
                recursive: true,
              }),
            { discard: true },
          )
          yield* cloneFilesOnly(
            paths.map((relative) => ({
              from: path.join(input.copy, relative),
              to: path.join(tree, relative),
            })),
          )
          yield* keptLinks({ tree, copyRoots })
          return Option.some({ paths, holds: { kind: "tree" as const } })
        }),
    })
  })
}

const absentAt = (at: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    if (Option.isSome(yield* fileSystem.readLink(at).pipe(Effect.option)))
      return false
    return !(yield* fileSystem.exists(at))
  })

const folderAt = (at: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.stat(at).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    ),
  )

const realDirectoryPathAt = (root: string, relativeParent: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    let current = root
    for (const segment of relativeParent.split("/")) {
      if (segment === "" || segment === ".") continue
      if (segment === "..") return false
      current = path.join(current, segment)
      if (
        Option.isSome(yield* fileSystem.readLink(current).pipe(Effect.option))
      )
        return false
      if (!(yield* folderAt(current))) return false
    }
    return true
  })

export function applyHostFolderBase(input: {
  readonly key: FolderBaseKey
  readonly copy: string
  readonly leftOut: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const base = yield* newestFolderBase(input.key)
    if (Option.isNone(base) || base.value.manifest.holds !== "tree")
      return Option.none<FolderBaseApplied>()
    const tree = base.value.tree
    if (
      !(yield* volumeSurelyClones(base.value.root)) ||
      !(yield* sameVolume(tree, input.copy))
    )
      return Option.none<FolderBaseApplied>()
    const ignored = ignoredBelow(input.copy)
    const paths = yield* Effect.filter(
      base.value.manifest.paths.filter(
        (relative) => !insideAny(input.leftOut, relative),
      ),
      (relative) =>
        Effect.gen(function* () {
          const at = path.join(input.copy, relative)
          const parent = path.dirname(relative)
          const from = path.join(tree, relative)
          const linked = Option.isSome(
            yield* fileSystem.readLink(from).pipe(Effect.option),
          )
          return (
            (yield* absentAt(at)) &&
            (parent === "." ||
              (yield* realDirectoryPathAt(input.copy, parent))) &&
            (yield* ignored(relative, !linked && (yield* folderAt(from))))
          )
        }),
    )
    if (paths.length === 0) return Option.none<FolderBaseApplied>()
    const laid = paths.map((relative) => ({
      from: path.join(tree, relative),
      to: path.join(input.copy, relative),
    }))
    yield* cloneFilesOnly(laid).pipe(
      Effect.onError(() =>
        Effect.forEach(
          laid,
          (entry) =>
            fileSystem.remove(entry.to, { recursive: true, force: true }),
          { discard: true },
        ).pipe(Effect.ignore),
      ),
    )
    return Option.some<FolderBaseApplied>({
      versionId: base.value.manifest.versionId,
      shownAs: base.value.manifest.shownAs,
      builtAt: base.value.manifest.builtAt,
      paths,
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A Task's copy was made without the Folder's prewarmed build, which could not be laid in it; the Task builds what it needs itself.",
            {
              code: "folder_base_not_applied",
              folderId: input.key.folderId,
              baseClass: input.key.baseClass,
              cause: Cause.pretty(cause),
            },
          ).pipe(Effect.as(Option.none<FolderBaseApplied>())),
    ),
  )
}

const within = (folders: ReadonlySet<string>, relative: string) => {
  const parts = relative.split("/")
  for (let depth = 1; depth <= parts.length; depth++)
    if (folders.has(parts.slice(0, depth).join("/"))) return true
  return false
}

const topWithin = (folders: ReadonlySet<string>, relative: string) => {
  const parts = relative.split("/")
  for (let depth = 1; depth <= parts.length; depth++) {
    const prefix = parts.slice(0, depth).join("/")
    if (folders.has(prefix)) return prefix
  }
  return undefined
}

export function execFolderBaseEntries(input: {
  readonly entries: ReadonlyArray<FolderBaseEntry>
  readonly ignored: (
    relative: string,
    directory: boolean,
  ) => Effect.Effect<boolean>
  readonly leftOut: ReadonlyArray<string>
  readonly linkedIn: (
    paths: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlySet<string>, Error>
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const decided = new Map<string, boolean>()
    const ignoredAt = (relative: string, directory: boolean) => {
      const key = `${directory ? "d" : "f"}${relative}`
      const known = decided.get(key)
      return known === undefined
        ? input
            .ignored(relative, directory)
            .pipe(
              Effect.tap((found) => Effect.sync(() => decided.set(key, found))),
            )
        : Effect.succeed(known)
    }
    const topOf = (entry: FolderBaseEntry) =>
      Effect.gen(function* () {
        const parts = entry.path.split("/")
        for (let depth = 1; depth <= parts.length; depth++) {
          const prefix = parts.slice(0, depth).join("/")
          if (
            yield* ignoredAt(
              prefix,
              depth < parts.length || entry.kind === "directory",
            )
          )
            return prefix
        }
        return undefined
      })
    const checkouts = new Set(
      input.entries.flatMap((entry) => {
        const name = path.basename(entry.path)
        const parent = path.dirname(entry.path)
        return REPOSITORY_FOLDERS.has(name) && parent !== "." ? [parent] : []
      }),
    )
    const allLinks = new Map<string, string>()
    for (const entry of input.entries)
      if (entry.kind === "symlink") allLinks.set(entry.path, entry.target)
    const tops = new Set<string>()
    const kept: Array<FolderBaseEntry> = []
    for (const entry of input.entries) {
      if (
        leftOutOfBase({ relative: entry.path, leftOut: input.leftOut }) ||
        within(checkouts, entry.path)
      )
        continue
      if (entry.kind === "symlink") {
        if (path.isAbsolute(entry.target)) continue
        const resolved = path.normalize(
          path.join(path.dirname(entry.path), entry.target),
        )
        if (resolved === ".." || resolved.startsWith("../")) continue
        if (linkChainEscapes(entry.path, entry.target, allLinks)) continue
      }
      const top = yield* topOf(entry)
      if (top === undefined) continue
      tops.add(top)
      kept.push(entry)
    }
    const linked =
      tops.size === 0
        ? new Set<string>()
        : yield* input.linkedIn([...tops].sort())
    const whole = new Set([...tops].filter((top) => !linked.has(top)))
    return {
      paths: [...whole].sort(),
      linked: [...tops].filter((top) => linked.has(top)).sort(),
      entries: kept
        .filter((entry) => within(whole, entry.path))
        .toSorted((left, right) =>
          left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
        ),
    }
  })
}

export function keepExecFolderBase(input: {
  readonly key: FolderBaseKey
  readonly versionId: string
  readonly shownAs: string
  readonly taskId: string
  readonly attemptId: string
  readonly paths: ReadonlyArray<string>
  readonly entries: ReadonlyArray<FolderBaseEntry>
  readonly heldOn?: string | undefined
}) {
  return keepFolderBase({
    key: input.key,
    versionId: input.versionId,
    shownAs: input.shownAs,
    taskId: input.taskId,
    attemptId: input.attemptId,
    heldOn: input.heldOn,
    fill: () =>
      Effect.succeed(
        input.paths.length === 0
          ? Option.none()
          : Option.some({
              paths: input.paths,
              holds: { kind: "entries" as const, entries: input.entries },
            }),
      ),
  })
}

const entriesOf = (base: FolderBase) =>
  Effect.gen(function* () {
    if (base.manifest.holds !== "entries")
      return Option.none<ReadonlyArray<FolderBaseEntry>>()
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fileSystem
      .readFileString(path.join(base.root, ENTRIES_FILE))
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(FolderBaseEntriesJson)),
        Effect.option,
      )
  })

export function folderBasePrepared(
  key: FolderBaseKey,
  versionId: string,
  computerId: string,
) {
  return Effect.gen(function* () {
    const base = yield* newestFolderBase(key)
    if (Option.isNone(base)) return false
    const { manifest, tree } = base.value
    if (
      manifest.folderId !== key.folderId ||
      manifest.baseClass !== key.baseClass ||
      manifest.versionId !== versionId ||
      (manifest.heldOn !== undefined && manifest.heldOn !== computerId)
    )
      return false
    if (manifest.holds === "tree") return yield* folderAt(tree)
    if (manifest.holds === "image") return manifest.image !== undefined
    return Option.isSome(yield* entriesOf(base.value))
  })
}

export function folderBaseDigests(key: FolderBaseKey) {
  return Effect.gen(function* () {
    const digests = new Set<string>()
    for (const base of yield* readyBases(key)) {
      if (base.manifest.heldOn !== undefined) continue
      const entries = yield* entriesOf(base)
      if (Option.isNone(entries)) continue
      for (const entry of entries.value)
        if (entry.kind === "file") digests.add(entry.contentDigest)
    }
    return digests
  })
}

export function folderBaseKeysIn(foldersRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.join(foldersRoot, FOLDER_BASES_DIRECTORY)
    const folders = yield* fileSystem
      .readDirectory(root)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const keys = yield* Effect.forEach(folders, (folder) =>
      fileSystem.readDirectory(path.join(root, folder)).pipe(
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
        Effect.map((classes) =>
          classes.map(
            (baseClass): FolderBaseKey => ({
              foldersRoot,
              folderId: decodeURIComponent(folder),
              baseClass: decodeURIComponent(baseClass),
            }),
          ),
        ),
      ),
    )
    return keys.flat()
  })
}

export function execFolderBaseLayer(input: {
  readonly key: FolderBaseKey
  readonly versionId: string | null
  readonly given: ReadonlyArray<{
    readonly path: string
    readonly kind: FolderBaseEntry["kind"]
  }>
  readonly leftOut: ReadonlyArray<string>
  readonly ignored: (
    relative: string,
    directory: boolean,
  ) => Effect.Effect<boolean>
}) {
  return Effect.gen(function* () {
    const base = yield* folderBaseAt(input.key, input.versionId)
    const entries = Option.isNone(base)
      ? Option.none<ReadonlyArray<FolderBaseEntry>>()
      : yield* entriesOf(base.value)
    if (Option.isNone(base) || Option.isNone(entries))
      return Option.none<{
        readonly entries: ReadonlyArray<FolderBaseEntry>
        readonly applied: FolderBaseApplied
        readonly heldOn?: string
      }>()
    const held = new Set<string>()
    const folders = new Set<string>()
    for (const entry of input.given) {
      held.add(entry.path)
      if (entry.kind === "directory") folders.add(entry.path)
      const parts = entry.path.split("/")
      for (let depth = 1; depth < parts.length; depth++)
        folders.add(parts.slice(0, depth).join("/"))
    }
    const kinds = new Map(
      entries.value.map((entry) => [entry.path, entry.kind] as const),
    )
    const laid = new Set(
      yield* Effect.filter(
        base.value.manifest.paths.filter((top) => {
          const cut = top.lastIndexOf("/")
          const parent = cut === -1 ? null : top.slice(0, cut)
          return (
            !insideAny(input.leftOut, top) &&
            !held.has(top) &&
            !folders.has(top) &&
            (parent === null || folders.has(parent))
          )
        }),
        (top) => input.ignored(top, kinds.get(top) === "directory"),
      ),
    )
    if (laid.size === 0)
      return Option.none<{
        readonly entries: ReadonlyArray<FolderBaseEntry>
        readonly applied: FolderBaseApplied
        readonly heldOn?: string
      }>()
    const heldOn = base.value.manifest.heldOn
    return Option.some({
      entries: entries.value.filter(
        (entry) => topWithin(laid, entry.path) !== undefined,
      ),
      applied: {
        versionId: base.value.manifest.versionId,
        shownAs: base.value.manifest.shownAs,
        builtAt: base.value.manifest.builtAt,
        paths: [...laid].sort(),
      } satisfies FolderBaseApplied,
      ...(heldOn === undefined ? {} : { heldOn }),
    })
  })
}

export function execFolderBaseContents(key: FolderBaseKey) {
  return Effect.gen(function* () {
    const base = yield* newestFolderBase(key)
    const entries =
      Option.isNone(base) || base.value.manifest.heldOn !== undefined
        ? Option.none<ReadonlyArray<FolderBaseEntry>>()
        : yield* entriesOf(base.value)
    if (Option.isNone(base) || Option.isNone(entries))
      return Option.none<{
        readonly versionId: string
        readonly contents: ReadonlyArray<{
          readonly contentDigest: string
          readonly byteLength: number
        }>
        readonly workingBytes: number
      }>()
    const contents = new Map<string, number>()
    let workingBytes = 0
    for (const entry of entries.value)
      if (entry.kind === "file" && entry.byteLength > 0) {
        contents.set(entry.contentDigest, entry.byteLength)
        workingBytes += entry.byteLength
      }
    return Option.some({
      versionId: base.value.manifest.versionId,
      contents: [...contents].map(([contentDigest, byteLength]) => ({
        contentDigest,
        byteLength,
      })),
      workingBytes,
    })
  })
}

const HostedFolderBaseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  folderKey: Schema.String,
  version: Schema.String,
  keptAt: Schema.Int,
  usedAt: Schema.Int,
  digests: Schema.Array(Schema.String),
})
type HostedFolderBase = Schema.Schema.Type<typeof HostedFolderBaseSchema>

const HostedFolderBaseJson = Schema.fromJsonString(HostedFolderBaseSchema)

type HostedFolderBaseHold = (
  folderKey: string,
  digests: ReadonlySet<string>,
) => Effect.Effect<void>

const hostedBasesOf = (foldersRoot: string, folderKey: string) =>
  Path.Path.use((path) =>
    Effect.succeed(
      path.join(
        foldersRoot,
        HOSTED_BASES_DIRECTORY,
        encodeURIComponent(folderKey),
      ),
    ),
  )

function inHostedBaseTurn<A, E, R>(
  foldersRoot: string,
  folderKey: string,
  effect: Effect.Effect<A, E, R>,
) {
  return folderBaseTurns.withPermit(
    `${foldersRoot}\u0000${HOSTED_BASES_DIRECTORY}\u0000${folderKey}`,
    effect,
  )
}

const hostedBaseAt = (
  foldersRoot: string,
  folderKey: string,
  version: string,
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return path.join(
      yield* hostedBasesOf(foldersRoot, folderKey),
      `${yield* sha256Hex([version])}${TAKEN_SUFFIX}`,
    )
  })

const writeHostedBase = (
  foldersRoot: string,
  base: Omit<HostedFolderBase, "schemaVersion">,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const crypto = yield* Crypto.Crypto
    yield* fileSystem.makeDirectory(
      yield* hostedBasesOf(foldersRoot, base.folderKey),
      { recursive: true },
    )
    const at = yield* hostedBaseAt(foldersRoot, base.folderKey, base.version)
    const writing = `${at}.${yield* crypto.randomUUIDv4}${STAGING_SUFFIX}`
    yield* fileSystem.writeFileString(
      writing,
      yield* Schema.encodeEffect(HostedFolderBaseJson)({
        schemaVersion: 1,
        ...base,
      }),
    )
    yield* fileSystem.rename(writing, at)
  })

const hostedBasesIn = (foldersRoot: string, folderKey: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* hostedBasesOf(foldersRoot, folderKey)
    const names = yield* fileSystem
      .readDirectory(folder)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    yield* Effect.forEach(
      names.filter((name) => name.endsWith(STAGING_SUFFIX)),
      (name) => fileSystem.remove(path.join(folder, name), { force: true }),
      { discard: true },
    )
    const found = yield* Effect.forEach(
      names.filter((name) => name.endsWith(TAKEN_SUFFIX)),
      (name) =>
        fileSystem.readFileString(path.join(folder, name)).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(HostedFolderBaseJson)),
          Effect.map((base) =>
            Option.some({ base, at: path.join(folder, name) }),
          ),
          Effect.orElseSucceed(() =>
            Option.none<{
              readonly base: HostedFolderBase
              readonly at: string
            }>(),
          ),
        ),
    )
    return found.flatMap(Option.toArray)
  })

const prunedHostedBases = (
  foldersRoot: string,
  folderKey: string,
  keeps: ReadonlySet<string> | null,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const now = yield* Clock.currentTimeMillis
    const bases = yield* hostedBasesIn(foldersRoot, folderKey)
    const kept = bases.filter(
      (found) =>
        now - found.base.usedAt < HOSTED_BASE_UNUSED_MS &&
        (keeps === null || keeps.has(found.base.version)),
    )
    const keptAt = new Set(kept.map((found) => found.at))
    yield* Effect.forEach(
      bases.filter((found) => !keptAt.has(found.at)),
      (found) => fileSystem.remove(found.at, { force: true }),
      { discard: true },
    )
    if (kept.length === 0)
      yield* fileSystem.remove(yield* hostedBasesOf(foldersRoot, folderKey), {
        recursive: true,
        force: true,
      })
    return new Set(kept.flatMap((found) => found.base.digests))
  })

export function keepHostedFolderBase(input: {
  readonly foldersRoot: string
  readonly folderKey: string
  readonly version: string
  readonly keeps: ReadonlyArray<string>
  readonly digests: ReadonlyArray<string>
  readonly hold: HostedFolderBaseHold
}) {
  return inHostedBaseTurn(
    input.foldersRoot,
    input.folderKey,
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* writeHostedBase(input.foldersRoot, {
        folderKey: input.folderKey,
        version: input.version,
        keptAt: now,
        usedAt: now,
        digests: [...new Set(input.digests)],
      })
      const held = yield* prunedHostedBases(
        input.foldersRoot,
        input.folderKey,
        new Set([...input.keeps, input.version]),
      )
      yield* input.hold(input.folderKey, held)
    }),
  )
}

export function hostedFolderBasesUsed(input: {
  readonly foldersRoot: string
  readonly folderKey: string
  readonly digests: ReadonlySet<string>
}) {
  return inHostedBaseTurn(
    input.foldersRoot,
    input.folderKey,
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const found of yield* hostedBasesIn(
        input.foldersRoot,
        input.folderKey,
      ))
        if (
          now - found.base.usedAt >= HOSTED_BASE_USE_NOTED_EVERY_MS &&
          found.base.digests.some((digest) => input.digests.has(digest))
        )
          yield* writeHostedBase(input.foldersRoot, {
            ...found.base,
            usedAt: now,
          })
    }),
  )
}

function holdHostedFolderBase(input: {
  readonly foldersRoot: string
  readonly folderKey: string
  readonly hold: HostedFolderBaseHold
}) {
  return inHostedBaseTurn(
    input.foldersRoot,
    input.folderKey,
    prunedHostedBases(input.foldersRoot, input.folderKey, null).pipe(
      Effect.flatMap((held) => input.hold(input.folderKey, held)),
    ),
  )
}

export function holdHostedFolderBases(input: {
  readonly foldersRoot: string
  readonly hold: HostedFolderBaseHold
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fileSystem
      .readDirectory(path.join(input.foldersRoot, HOSTED_BASES_DIRECTORY))
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    for (const name of names)
      yield* holdHostedFolderBase({
        foldersRoot: input.foldersRoot,
        folderKey: decodeURIComponent(name),
        hold: input.hold,
      })
  })
}

export function folderBaseVersionsKept(key: FolderBaseKey) {
  return Effect.gen(function* () {
    const newest = (yield* readyBases(key))
      .slice(0, FOLDER_BASES_KEPT - 1)
      .map((base) => base.manifest.versionId)
    const taken = (yield* folderBaseTakers(key)).flatMap((taker) =>
      taker.versionId === null ? [] : [taker.versionId],
    )
    return [...new Set([...newest, ...taken])]
  })
}
