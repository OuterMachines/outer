import {
  type ExecutionWorkspaceLease,
  ExecutionWorkspaceLeaseSchema,
} from "@outer/gate/contracts/execution-host"
import {
  type WorkspaceIsolationOwner,
  WorkspaceIsolationOwnerSchema,
  TaskPlaceBindingSchema,
} from "@outer/gate/contracts/place"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  FOLDER_LOGICAL_MATERIALIZATION_PAGE_ENTRIES,
  folderTreeSymbolicLinkRefusal,
  folderTreeSymbolicLinkRefusalMessage,
  type FolderLogicalMaterialization,
  FolderLogicalMaterializationSchema,
  type FolderLogicalMaterializationSet,
  FolderLogicalMaterializationSetSchema,
  FolderWorkspaceIdSchema,
  FOLDER_LOGICAL_MATERIALIZATION_SCHEMA_VERSION,
} from "@outer/gate/contracts/space-folders"
import {
  type ReceivedRunnerEnvelope,
  type RunnerEnvelope,
  type RunnerError,
  type RunnerSessionInput,
  RunnerSessionInputSchema,
} from "@outer/invocation-runtime-protocol"
import { canonicalJsonBytes } from "@outer/utils/canonical-json"
import { Effect, Context as EffectContext, Option, Schema } from "effect"
import type { Stats } from "node:fs"
import { lstat, readdir, readlink } from "node:fs/promises"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import { requireVolumeSpace } from "#services/object-store/volume"
import type { FolderContentStore } from "#services/folder-content/index"
import type { SandboxSpaceTarget } from "#services/sandbox/protocol"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))

export const WorkspaceHostBindingSchema = Schema.Struct({
  cwd: Schema.NullOr(NonEmptyString),
  allowedReadPaths: Schema.Array(NonEmptyString),
  allowedWritePaths: Schema.Array(NonEmptyString),
  allowedExecutablePaths: Schema.optional(Schema.Array(NonEmptyString)),
  mounts: Schema.Array(
    Schema.Struct({
      hostPath: NonEmptyString,
      targetPath: NonEmptyString,
      access: Schema.Literals(["read_only", "read_write"]),
    }),
  ),
  environment: Schema.Record(Schema.String, Schema.String),
})
export type WorkspaceHostBinding = Schema.Schema.Type<
  typeof WorkspaceHostBindingSchema
>

export const WorkspaceProviderReleaseReasonSchema = Schema.Struct({
  code: Schema.NonEmptyString,
  message: Schema.optional(Schema.String),
})
export type WorkspaceProviderReleaseReason = Schema.Schema.Type<
  typeof WorkspaceProviderReleaseReasonSchema
>

export type RunnerChannel = {
  readonly resumed?: true
  readonly placeQuietForMs?: Effect.Effect<number> | undefined
  readonly send: (envelope: RunnerEnvelope) => Effect.Effect<void, RunnerError>
  readonly receive: Effect.Effect<ReceivedRunnerEnvelope, RunnerError>
  readonly close: (
    reason: WorkspaceProviderReleaseReason,
  ) => Effect.Effect<void>
}

export const WorkspaceProviderSpaceTargetSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  personId: Schema.NonEmptyString,
  slug: Schema.NonEmptyString,
  displayName: Schema.String,
  createdAt: Schema.String,
})
export type WorkspaceProviderSpaceTarget = Schema.Schema.Type<
  typeof WorkspaceProviderSpaceTargetSchema
> &
  SandboxSpaceTarget

export const WorkspaceProviderPrepareInputSchema = Schema.Struct({
  init: RunnerSessionInputSchema,
  space: WorkspaceProviderSpaceTargetSchema,
  ownerPrincipal: OwnerPrincipalRefSchema,
  taskPlaceBinding: TaskPlaceBindingSchema,
  metadata: Schema.optional(UnknownRecord),
  workspaceMaterialization: Schema.optional(Schema.Literals(["host", "place"])),
}).check(
  Schema.makeFilter((input) =>
    input.taskPlaceBinding.taskId === input.init.attempt.taskId
      ? undefined
      : "Workspace preparation requires the exact admitted Task place binding.",
  ),
)
export type WorkspaceProviderPrepareInput = Schema.Schema.Type<
  typeof WorkspaceProviderPrepareInputSchema
>

export const WorkspaceLogicalFolderStateSchema = Schema.Struct({
  workspaceId: FolderWorkspaceIdSchema,
  materializations: FolderLogicalMaterializationSetSchema,
})
export type WorkspaceLogicalFolderState = Schema.Schema.Type<
  typeof WorkspaceLogicalFolderStateSchema
>

export const PreparedWorkspaceRunSchema = Schema.Struct({
  init: RunnerSessionInputSchema,
  lease: ExecutionWorkspaceLeaseSchema,
  workspaceIsolationOwner: WorkspaceIsolationOwnerSchema,
  hostBinding: WorkspaceHostBindingSchema,
  providerState: Schema.optional(Schema.Unknown),
  placeWorkspaceInputs: Schema.optional(
    Schema.Array(FolderLogicalMaterializationSetSchema).check(
      Schema.isMaxLength(256),
    ),
  ),
  logicalWorkspaceInputs: Schema.optional(
    Schema.Array(WorkspaceLogicalFolderStateSchema).check(
      Schema.isMaxLength(256),
    ),
  ),
})
export type PreparedWorkspaceRun = Schema.Schema.Type<
  typeof PreparedWorkspaceRunSchema
>

export type WorkspaceProviderServiceApi = {
  readonly prepare: (
    input: WorkspaceProviderPrepareInput,
  ) => Effect.Effect<PreparedWorkspaceRun, Error>
  readonly release: (input: {
    readonly prepared: PreparedWorkspaceRun
    readonly reason: WorkspaceProviderReleaseReason
  }) => Effect.Effect<void>
}

export class WorkspaceProviderService extends EffectContext.Service<
  WorkspaceProviderService,
  WorkspaceProviderServiceApi
>()("@outer/WorkspaceProviderService") {}

export function preparedWorkspaceRun(input: {
  readonly init: RunnerSessionInput
  readonly lease: ExecutionWorkspaceLease
  readonly workspaceIsolationOwner: WorkspaceIsolationOwner
  readonly hostBinding: WorkspaceHostBinding
  readonly providerState?: unknown
  readonly logicalWorkspaceInputs?: ReadonlyArray<WorkspaceLogicalFolderState>
  readonly placeWorkspaceInputs?: ReadonlyArray<FolderLogicalMaterializationSet>
}): PreparedWorkspaceRun {
  const prepared = {
    init: input.init,
    lease: input.lease,
    workspaceIsolationOwner: input.workspaceIsolationOwner,
    hostBinding: input.hostBinding,
  }
  if (input.placeWorkspaceInputs !== undefined)
    Object.assign(prepared, {
      placeWorkspaceInputs: input.placeWorkspaceInputs,
    })
  if (input.logicalWorkspaceInputs !== undefined) {
    Object.assign(prepared, {
      logicalWorkspaceInputs: input.logicalWorkspaceInputs,
    })
  }
  if (input.providerState !== undefined) {
    Object.assign(prepared, { providerState: input.providerState })
  }
  return Schema.decodeUnknownSync(PreparedWorkspaceRunSchema, {
    onExcessProperty: "error",
  })(prepared)
}

export type FolderLogicalContentExporter = Pick<
  FolderContentStore,
  "exportFile"
>
export type FolderLogicalContentImporter = Pick<
  FolderContentStore,
  "importFile"
>

export type RememberedFile = {
  readonly stamp: string
  readonly cloned: string | undefined
  readonly contentDigest: string
  readonly byteLength: number
}

export type RememberedFiles = {
  readonly files: Map<string, RememberedFile>
  readonly stored: FolderContentStore["has"]
}

const UNSETTLED_MILLIS = 2000
const TREE_WALK_CONCURRENCY = 16

function fileStamp(info: Stats) {
  return {
    stamp: `${info.size}:${info.mtimeMs}:${info.ino}:${info.ctimeMs}`,
    cloned: clonedStamp({
      size: info.size,
      mtime: info.mtimeMs,
      birth: info.birthtimeMs,
    }),
    mtime: info.mtimeMs,
    ctime: info.ctimeMs,
  }
}

export type FolderDirectoryEntryStat = {
  readonly name: string
  readonly kind: "file" | "directory" | "symlink" | "other"
  readonly mode: number
  readonly size: number
  readonly ctime: number
  readonly target: string | undefined
  readonly stamp: ReturnType<typeof fileStamp>
}

export function readDirectoryStats(directory: string) {
  return Effect.tryPromise({
    try: async () => {
      const names = await readdir(directory)
      return Promise.all(
        names.map(async (name): Promise<FolderDirectoryEntryStat> => {
          const absolute = `${directory}/${name}`
          const info = await lstat(absolute)
          const kind = info.isSymbolicLink()
            ? "symlink"
            : info.isDirectory()
              ? "directory"
              : info.isFile()
                ? "file"
                : "other"
          return {
            name,
            kind,
            mode: info.mode & 0o777,
            size: info.size,
            ctime: info.ctimeMs,
            target: kind === "symlink" ? await readlink(absolute) : undefined,
            stamp: fileStamp(info),
          }
        }),
      )
    },
    catch: (cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
  })
}

export function rememberedFileStamp(absolute: string) {
  return Effect.tryPromise({
    try: () => lstat(absolute),
    catch: (cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
  }).pipe(Effect.map(fileStamp))
}

export function clonedStamp(info: {
  readonly size: number | bigint
  readonly mtime: number
  readonly birth: number
}) {
  return `${info.size}:${Math.trunc(info.mtime)}:${Math.trunc(info.birth)}`
}

function logicalMaterializationTreeFingerprint(
  entries: FolderLogicalMaterialization["entries"],
) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      canonicalJsonBytes(
        entries.map((entry) =>
          entry.kind === "directory"
            ? { kind: entry.kind, path: entry.path, mode: entry.mode }
            : entry.kind === "symlink"
              ? { kind: entry.kind, path: entry.path, target: entry.target }
              : {
                  kind: entry.kind,
                  path: entry.path,
                  mode: entry.mode,
                  contentDigest: entry.contentDigest,
                  byteLength: entry.byteLength,
                },
        ),
      ),
    )
    return `sha256:${Hex.encode(digest)}`
  })
}

export function validateFolderLogicalMaterializationSet(input: unknown) {
  return Effect.gen(function* () {
    const materializations = yield* Schema.decodeUnknownEffect(
      FolderLogicalMaterializationSetSchema,
      { onExcessProperty: "error" },
    )(input).pipe(Effect.mapError((cause) => new Error(String(cause))))
    for (const materialization of materializations) {
      if (
        materialization.entries.some((entry) =>
          entry.path
            .split("/")
            .some(
              (segment) =>
                segment.length === 0 || segment === "." || segment === "..",
            ),
        )
      )
        return yield* Effect.fail(
          new Error("Logical Folder input contains an unsafe path."),
        )
      if (
        (yield* logicalMaterializationTreeFingerprint(
          materialization.entries,
        )) !== materialization.treeFingerprint
      )
        return yield* Effect.fail(
          new Error(
            "Logical Folder input failed its immutable tree fingerprint.",
          ),
        )
    }
    return materializations
  })
}

export type FolderTreeEntry =
  | {
      readonly kind: "directory"
      readonly path: string
      readonly mode: number
    }
  | {
      readonly kind: "file"
      readonly path: string
      readonly mode: number
      readonly contentDigest: string
      readonly byteLength: number
    }
  | {
      readonly kind: "symlink"
      readonly path: string
      readonly target: string
    }

export function foldedFolderPath(entryPath: string) {
  return entryPath.normalize("NFC").toLowerCase()
}

export function foldingFolderPaths(
  paths: Iterable<string>,
  isNew: (entryPath: string) => boolean,
) {
  const byFold = new Map<string, Array<string>>()
  for (const entryPath of paths) {
    const folded = foldedFolderPath(entryPath)
    byFold.set(folded, [...(byFold.get(folded) ?? []), entryPath])
  }
  return [...byFold.values()]
    .filter((group) => group.length > 1 && group.some(isNew))
    .flat()
    .sort()
}

export function folderTreeFoldingMessage(paths: ReadonlyArray<string>) {
  return `${paths.slice(0, -1).join(", ")} and ${paths.at(-1)} differ only by case or Unicode normalization, which a disk such as a Mac's keeps as one file; rename one of them.`
}

const STAGING_FILE_NAME = /^\.outer-staging-[0-9a-f]{32}$/u
const STAGING_LEFT_FOR = 3_600_000

export function stagingFileName() {
  return `.outer-staging-${crypto.randomUUID().replaceAll("-", "")}`
}

export function isStagingFileName(name: string) {
  return STAGING_FILE_NAME.test(name)
}

export function writeFolderTreeEntries(input: {
  readonly root: string
  readonly entries: ReadonlyArray<FolderTreeEntry>
  readonly content: FolderLogicalContentExporter
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = path.resolve(input.root)
    const refusal = folderTreeSymbolicLinkRefusal(input.entries)
    if (refusal !== undefined)
      return yield* Effect.fail(
        new FolderTreeSymbolicLinkEscapeError({
          path: refusal.path,
          message: folderTreeSymbolicLinkRefusalMessage(refusal),
        }),
      )
    yield* requireVolumeSpace({
      path: root,
      bytes: input.entries.reduce(
        (total, entry) =>
          total + (entry.kind === "file" ? entry.byteLength : 0),
        0,
      ),
      purpose: "Materializing a Folder file tree",
    })
    yield* fileSystem.makeDirectory(root, { recursive: true })
    const directories = new Set([root])
    const escaped = (entryPath: string) =>
      new FolderTreeSymbolicLinkEscapeError({
        path: entryPath,
        message: `Folder tree entry ${entryPath} would be written through a symbolic link on disk.`,
      })
    const requireDirectory = (
      directory: string,
      entryPath: string,
    ): Effect.Effect<
      void,
      FolderTreeSymbolicLinkEscapeError | PlatformError | Error
    > =>
      Effect.gen(function* () {
        if (directories.has(directory)) return yield* Effect.void
        if (path.dirname(directory) === directory)
          return yield* Effect.fail(escaped(entryPath))
        yield* requireDirectory(path.dirname(directory), entryPath)
        if (
          Option.isSome(
            yield* fileSystem.readLink(directory).pipe(Effect.option),
          )
        )
          return yield* Effect.fail(escaped(entryPath))
        const existing = yield* fileSystem.stat(directory).pipe(Effect.option)
        if (Option.isNone(existing)) yield* fileSystem.makeDirectory(directory)
        else if (existing.value.type !== "Directory")
          return yield* Effect.fail(
            new Error(
              `Folder tree entry ${entryPath} needs ${directory} to be a directory.`,
            ),
          )
        directories.add(directory)
        return yield* Effect.void
      })
    const written = new Map<string, string>()
    for (const entry of input.entries) {
      const target = path.join(root, ...entry.path.split("/"))
      const relative = path.relative(root, target)
      if (relative.startsWith("..") || path.isAbsolute(relative))
        return yield* Effect.fail(
          new Error(`Folder tree path ${entry.path} escaped its root.`),
        )
      yield* requireDirectory(path.dirname(target), entry.path)
      const folded = foldedFolderPath(entry.path)
      const earlier = written.get(folded)
      if (
        earlier !== undefined &&
        earlier !== entry.path &&
        (yield* fileSystem.exists(target))
      )
        return yield* Effect.fail(
          new Error(folderTreeFoldingMessage([earlier, entry.path])),
        )
      written.set(folded, entry.path)
      if (entry.kind === "directory") {
        if (
          Option.isSome(yield* fileSystem.readLink(target).pipe(Effect.option))
        )
          yield* fileSystem.remove(target, { force: true })
        yield* requireDirectory(target, entry.path)
        continue
      }
      if (entry.kind === "symlink") {
        yield* fileSystem.remove(target, { recursive: true, force: true })
        yield* fileSystem.symlink(entry.target, target)
        continue
      }
      const staged = path.join(path.dirname(target), stagingFileName())
      yield* Effect.gen(function* () {
        yield* input.content.exportFile({
          contentDigest: entry.contentDigest,
          byteLength: entry.byteLength,
          targetPath: staged,
        })
        yield* fileSystem.chmod(staged, entry.mode)
        const now = new Date()
        yield* fileSystem.utimes(staged, now, now)
        const linked = yield* fileSystem.readLink(target).pipe(Effect.option)
        const there = yield* fileSystem.stat(target).pipe(Effect.option)
        if (
          Option.isSome(linked) ||
          (Option.isSome(there) && there.value.type === "Directory")
        )
          yield* fileSystem.remove(target, { recursive: true, force: true })
        yield* fileSystem.rename(staged, target)
      }).pipe(
        Effect.tapError(() =>
          fileSystem.remove(staged, { force: true }).pipe(Effect.ignore),
        ),
      )
    }
    for (const entry of input.entries
      .filter((candidate) => candidate.kind === "directory")
      .sort((left, right) => right.path.length - left.path.length)) {
      yield* fileSystem.chmod(
        path.join(root, ...entry.path.split("/")),
        entry.mode,
      )
    }
    return yield* Effect.void
  })
}

function ownerWritableDirectories(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const pending = (yield* fileSystem.exists(root)) ? [root] : []
    while (pending.length > 0) {
      const target = pending.pop()
      if (target === undefined) break
      if (Option.isSome(yield* fileSystem.readLink(target).pipe(Effect.option)))
        continue
      const info = yield* fileSystem
        .stat(target)
        .pipe(
          Effect.catchReason("PlatformError", "NotFound", () =>
            Effect.succeed(null),
          ),
        )
      if (info === null || info.type !== "Directory") continue
      yield* fileSystem.chmod(target, (info.mode & 0o777) | 0o700)
      for (const name of yield* fileSystem.readDirectory(target))
        pending.push(path.join(target, name))
    }
  })
}

export function removeWrittenFolderTree(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    yield* fileSystem
      .remove(root, { recursive: true, force: true })
      .pipe(
        Effect.catch(() =>
          ownerWritableDirectories(root).pipe(
            Effect.andThen(
              fileSystem.remove(root, { recursive: true, force: true }),
            ),
          ),
        ),
      )
  })
}

export function materializeFolderLogicalWorkspaceSet(input: {
  readonly root: string
  readonly materializations: FolderLogicalMaterializationSet
  readonly content: FolderLogicalContentExporter
}) {
  return Effect.gen(function* () {
    const materializations = yield* validateFolderLogicalMaterializationSet(
      input.materializations,
    )
    yield* removeWrittenFolderTree(input.root)
    yield* writeFolderTreeEntries({
      root: input.root,
      entries: materializations.flatMap(
        (materialization) => materialization.entries,
      ),
      content: input.content,
    })
  })
}

export function folderLogicalWorkspaceFromEntries(input: {
  readonly logicalTarget: string
  readonly entries: FolderLogicalMaterialization["entries"]
}) {
  return Effect.gen(function* () {
    const entries = [...input.entries].sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    )
    const pages: FolderLogicalMaterialization[] = []
    for (
      let offset = 0;
      offset < Math.max(entries.length, 1);
      offset += FOLDER_LOGICAL_MATERIALIZATION_PAGE_ENTRIES
    ) {
      const pageEntries = entries.slice(
        offset,
        offset + FOLDER_LOGICAL_MATERIALIZATION_PAGE_ENTRIES,
      )
      pages.push(
        Schema.decodeUnknownSync(FolderLogicalMaterializationSchema, {
          onExcessProperty: "error",
        })({
          schemaVersion: FOLDER_LOGICAL_MATERIALIZATION_SCHEMA_VERSION,
          logicalTarget: input.logicalTarget,
          entries: pageEntries,
          totalBytes: pageEntries.reduce(
            (total, entry) =>
              total + (entry.kind === "file" ? entry.byteLength : 0),
            0,
          ),
          treeFingerprint:
            yield* logicalMaterializationTreeFingerprint(pageEntries),
        }),
      )
    }
    return yield* validateFolderLogicalMaterializationSet(pages)
  })
}

export function captureFolderTreeEntries(input: {
  readonly root: string
  readonly content: FolderLogicalContentImporter
  readonly writableModes?: boolean
  readonly excludedRoots?: ReadonlyArray<string>
  readonly remembered?: RememberedFiles | undefined
  readonly ignored?: (
    relative: string,
    directory: boolean,
  ) => Effect.Effect<boolean>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const settledBefore = Date.now() - UNSETTLED_MILLIS
    const entries: FolderTreeEntry[] = []
    const files: Array<{
      readonly absolute: string
      readonly relative: string
      readonly mode: number
      readonly stamp: ReturnType<typeof fileStamp>
    }> = []
    const walk = (
      directory: string,
      prefix: string,
    ): Effect.Effect<void, Error, FileSystem | Path> =>
      Effect.gen(function* () {
        const names = yield* fileSystem.readDirectory(directory)
        yield* Effect.forEach(
          names,
          (name) =>
            Effect.gen(function* () {
              const absolute = path.join(directory, name)
              if (
                input.excludedRoots?.some(
                  (excluded) =>
                    absolute === excluded ||
                    absolute.startsWith(`${excluded}${path.sep}`),
                )
              )
                return yield* Effect.void
              const relative = prefix === "" ? name : `${prefix}/${name}`
              const info = yield* Effect.tryPromise(() => lstat(absolute))
              if (isStagingFileName(name) && !info.isDirectory()) {
                if (Date.now() - info.mtimeMs > STAGING_LEFT_FOR)
                  yield* fileSystem
                    .remove(absolute, { force: true })
                    .pipe(Effect.ignore)
                return yield* Effect.void
              }
              if (
                input.ignored !== undefined &&
                (yield* input.ignored(relative, info.isDirectory()))
              )
                return yield* Effect.void
              if (info.isSymbolicLink()) {
                entries.push({
                  kind: "symlink",
                  path: relative,
                  target: yield* fileSystem.readLink(absolute),
                })
                return yield* Effect.void
              }
              const mode =
                (info.mode & 0o777) | (input.writableModes ? 0o200 : 0)
              if (info.isDirectory()) {
                entries.push({ kind: "directory", path: relative, mode })
                yield* walk(absolute, relative)
                return yield* Effect.void
              }
              if (!info.isFile())
                return yield* Effect.fail(
                  new Error(
                    `Folder tree capture refuses special entry ${relative}.`,
                  ),
                )
              files.push({ absolute, relative, mode, stamp: fileStamp(info) })
              return yield* Effect.void
            }),
          { concurrency: TREE_WALK_CONCURRENCY, discard: true },
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof Error ? cause : new Error(String(cause)),
        ),
      )
    yield* walk(input.root, "").pipe(
      Effect.withSpan("folder_tree.capture.walk"),
    )
    yield* Effect.forEach(
      files,
      (file) =>
        Effect.gen(function* () {
          const remembered = input.remembered
          const known = remembered?.files.get(file.relative)
          const stored =
            remembered !== undefined &&
            known !== undefined &&
            known.stamp === file.stamp.stamp &&
            (yield* remembered.stored(known.contentDigest))
              ? known
              : yield* input.content.importFile(file.absolute)
          if (
            file.stamp.mtime < settledBefore &&
            file.stamp.ctime < settledBefore
          )
            remembered?.files.set(file.relative, {
              stamp: file.stamp.stamp,
              cloned: file.stamp.cloned,
              contentDigest: stored.contentDigest,
              byteLength: stored.byteLength,
            })
          entries.push({
            kind: "file",
            path: file.relative,
            mode: file.mode,
            contentDigest: stored.contentDigest,
            byteLength: stored.byteLength,
          })
        }),
      { concurrency: 8, discard: true },
    ).pipe(Effect.withSpan("folder_tree.capture.files"))
    entries.sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    )
    const refusal = folderTreeSymbolicLinkRefusal(entries)
    if (refusal !== undefined)
      return yield* Effect.fail(
        new FolderTreeSymbolicLinkEscapeError({
          path: refusal.path,
          message: `Folder tree capture refuses it. ${folderTreeSymbolicLinkRefusalMessage(refusal)}`,
        }),
      )
    return entries
  })
}

export class FolderTreeSymbolicLinkEscapeError extends Schema.TaggedError<FolderTreeSymbolicLinkEscapeError>()(
  "FolderTreeSymbolicLinkEscapeError",
  { path: Schema.String, message: Schema.String },
) {}

export const FOLDER_SYMBOLIC_LINK_WITNESS_MODE = 0o120777

export function folderTreeWitnessEntry(input: {
  readonly logicalPath: string
  readonly entry: FolderTreeEntry
}) {
  return Effect.gen(function* () {
    const entry = input.entry
    if (entry.kind === "directory")
      return {
        logicalPath: input.logicalPath,
        kind: entry.kind,
        mode: entry.mode,
        byteLength: 0,
        contentDigest: null,
      }
    if (entry.kind === "file")
      return {
        logicalPath: input.logicalPath,
        kind: entry.kind,
        mode: entry.mode,
        byteLength: entry.byteLength,
        contentDigest: entry.contentDigest,
      }
    const crypto = yield* Crypto.Crypto
    const target = new TextEncoder().encode(entry.target)
    return {
      logicalPath: input.logicalPath,
      kind: entry.kind,
      mode: FOLDER_SYMBOLIC_LINK_WITNESS_MODE,
      byteLength: target.byteLength,
      contentDigest: `sha256:${Hex.encode(yield* crypto.digest("SHA-256", target))}`,
    }
  })
}
