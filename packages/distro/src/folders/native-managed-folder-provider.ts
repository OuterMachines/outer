import {
  isProtectedSpaceFolderPath,
  protectedSpaceFolderSpelling,
  SPACE_INSTRUCTIONS_PATH,
  SPACE_PLUGIN_FILES_DIRECTORY,
  SPACE_RULES_DIRECTORY,
  SPACE_RULES_PATH,
  spaceFolderNamesFoldOn,
} from "@outer/gate/contracts/space-rules"
import {
  bringIntoCopy,
  CopyTreeRefused,
  removeFromCopy,
} from "@outer/services/folder-kind/copy-tree"
import { platform } from "node:os"
import {
  GatewayJsonValueSchema,
  type GatewayJsonObject,
  type GatewayJsonValue,
} from "@outer/gate/contracts/common"
import {} from "@outer/gate/contracts/folder-kind-provider"
import {
  type FolderLogicalMaterializationEntry,
  MANAGED_FILE_TREE_SCHEMA_VERSION,
  type ManagedFileTreeEntry,
  ManagedFileTreeFolderDescriptorSchema,
  folderTreeSymbolicLinkRefusal,
  folderTreeSymbolicLinkRefusalMessage,
  FolderLiveDiffChangeSetSchema,
  SpaceFolderArtifactIdSchema,
  SpaceFolderError,
  type SpaceFolderId,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import type { ObjectStoreServiceApi } from "@outer/services/object-store"
import {
  CaptureFolderRequestSchema,
  CaptureFolderResponseSchema,
  CommitFolderFilesRequestSchema,
  FOLDER_SETTLEMENT_MAX_CHANGED_PATHS,
  InspectFolderRequestSchema,
  InspectFolderResponseSchema,
  MakeFolderEditCopyRequestSchema,
  MakeFolderEditCopyResponseSchema,
  PublishFolderRequestSchema,
  PublishFolderResponseSchema,
  CheckFolderMergeOptionsRequestSchema,
  CheckFolderMergeOptionsResponseSchema,
  LayOutFolderCopyChangesRequestSchema,
  LayOutFolderCopyChangesResponseSchema,
  MergeFolderOntoRequestSchema,
  MergeFolderOntoResponseSchema,
  ComputeFolderLiveDiffRequestSchema,
  ComputeFolderLiveDiffResponseSchema,
  FinalizeFolderRegistrationRequestSchema,
  FinalizeFolderRegistrationResponseSchema,
  FinalizeFolderSettlementRequestSchema,
  FinalizeFolderSettlementResponseSchema,
  PopulateFolderBaseRequestSchema,
  PopulateFolderBaseResponseSchema,
  PrepareFolderRegistrationRequestSchema,
  PrepareFolderRegistrationResponseSchema,
  PrepareFolderIntegrationRequestSchema,
  PrepareFolderIntegrationResponseSchema,
  ReadFolderViewRequestSchema,
  ReadFolderViewResponseSchema,
  RecoverFolderSettlementRequestSchema,
  RefreshFolderBaseRequestSchema,
  ReleaseFolderEditCopyRequestSchema,
  WidenFolderEditCopyRequestSchema,
  WidenFolderEditCopyResponseSchema,
  ReleaseFolderEditCopyResponseSchema,
  DeleteFolderLineResponseSchema,
  ReadFolderLineVersionResponseSchema,
  RebaseFolderEditCopyRequestSchema,
  ResumeFolderEditCopyRequestSchema,
  ResumeFolderEditCopyResponseSchema,
  RebaseFolderEditCopyResponseSchema,
  ListFolderChangedPathsRequestSchema,
  ListFolderChangedPathsResponseSchema,
  PullFolderLineChangesRequestSchema,
  PullFolderLineChangesResponseSchema,
  FetchIntoFolderEditCopyResponseSchema,
  ReleaseFolderProviderStagingRequestSchema,
  ReleaseFolderProviderStagingResponseSchema,
  ResetFolderEditCopyRequestSchema,
  ResetFolderEditCopyResponseSchema,
  SealFolderEditCopyRequestSchema,
  SealFolderEditCopyResponseSchema,
} from "@outer/services/folder-kind"
import type { FolderContentStore } from "@outer/services/folder-content"
import { checkedCommitFiles } from "@outer/services/folder-kind/commit-files"
import {
  LINE_MERGE_BYTES_MAX,
  mergeLines,
} from "@outermachines/holo/line-merge"
import {
  mergeRowBytes,
  ROW_MERGE_BYTES_MAX,
} from "@outermachines/holo/row-merge"
import {
  rememberedFileStamp,
  type RememberedFile,
  type RememberedFiles,
  folderTreeFoldingMessage,
} from "@outer/services/sandbox"
import { StreamingHash } from "@outer/services/streaming-hash"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
  type Scope,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  ignoredPathsInTree,
  ignoredPathsUnder,
} from "#outer/folders/managed-ignored-paths"
import { markWarmed, warmTree } from "#outer/folders/copy-on-edit/warm-copy"
import { applyPlaceCopyChanges } from "#outer/folders/copy-on-edit/place-copies"
import type { PlatformError } from "effect/PlatformError"
import {
  removeSealedTree,
  sealTree,
  unsealSealedCopy,
  unsealTree,
} from "#outer/folders/current-tree-files"
import {
  cloneCheckedWorkspaceDirectory,
  cloneWorkspaceDirectory,
} from "#outer/folders/substrate/clone-primitive"
import {
  cloneTree,
  publishingAndKeepingTurn,
  volumeCanClone,
} from "@outer/services/clone-tree"
import type { FolderKindProviderCall } from "#outer/folders/kind-registry"
import {
  holdsVersionControl,
  isOwnerFolderMergeStaging,
  mergeOwnerFolderEntries,
  publishManagedTreeIntoFolder,
  removeOwnerFolderMergeStaging,
} from "#outer/folders/owner-folder-tree"
import {
  flatEntry,
  type ManagedTreeChange,
  managedTrees,
} from "#outer/folders/managed-tree-objects"
import { sealManagedTree } from "#outer/folders/managed-tree-seal"
import {
  collectVersionTrees,
  makeVersionTreeKeeping,
  newTreePlace,
  placedTree,
  type ProviderActivity,
  publishTree,
  readingTree,
  readTree,
  removedWithinShutdown,
  TREES_FOLDER,
  type TreesInUse,
  type VersionTreeKeeping,
  type ViewReleases,
  wroteTree,
} from "#outer/folders/version-tree-collection"
import {
  captureManagedFileTree,
  managedTreeEntriesEqual,
  managedTreeFileChanges,
  MANAGED_FILE_TREE_DIFF_OBJECT_NAMESPACE,
  applyManagedFileTreeChanges,
  materializeManagedFileTree,
  observeManagedFileTreeDiff,
  renderManagedFileTreeTextDiffs,
} from "#outer/folders/managed-file-tree"
import * as Crypto from "@outer/utils/crypto"

export const NativeManagedProviderRefSchema = Schema.Struct({
  kind: Schema.Literal("managed_file_tree_manifest"),
  manifestAddress: Schema.NonEmptyString,
})

const EDIT_SOURCE_APPLIED_CHANGES = 2000
const EDIT_SOURCES = "edit-sources"
const COPY_SPARES = 2
const COPY_APPLIED_CHANGES = 512
const SPARE_COPY_FROM_ENTRIES = 4000
const SPARE_COPY_QUIET_MILLIS = 3000
const TREES_ON_DISK_COMPARED = 3
const TREE_ON_DISK_NAME = /^sha256%3A[a-f0-9]{64}$/u
const RENDERED_CHANGE_SETS_KEPT = 32
const RECORD_SETTLED_MILLIS = 2000
const COMMITTED_FILES_AT_ONCE = 8
const RESUMED_COPY_SETTLES = Duration.millis(20)

const MANAGED_FOLDER_STARTS_AT_NO_LINE =
  "A folder Outer manages has no branches or bookmarks; a Task there shares another Task's branch with taskId."

const MANAGED_MERGE_TAKES_NO_OPTIONS =
  "A managed folder's merge takes only a message, which it does not keep; branch and rebased apply to Git and Jujutsu folders."

const MANAGED_MESSAGE_NOT_KEPT =
  "The message was not used: a folder Outer manages keeps versions of its files, not commits with messages."

function managedMergeTakes(options: GatewayJsonObject | undefined) {
  return Object.keys(options ?? {}).every((key) => key === "message")
}

const MANAGED_FOLDER_HAS_NO_LINES =
  "A managed folder has no branches or bookmarks to pull from; pull without options to take what the Space's folder changed."

const PROTECTED_ROOTS = [
  SPACE_RULES_PATH,
  SPACE_INSTRUCTIONS_PATH,
  SPACE_RULES_DIRECTORY,
  SPACE_PLUGIN_FILES_DIRECTORY,
]

const SPACE_FOLDER_NAMES_FOLD = spaceFolderNamesFoldOn(platform())

export function isProtectedHere(path: string) {
  if (!SPACE_FOLDER_NAMES_FOLD) return isProtectedSpaceFolderPath(path)
  const spelled = protectedSpaceFolderSpelling(path)
  return (
    isProtectedSpaceFolderPath(spelled) ||
    (spelled !== path && PROTECTED_ROOTS.some((root) => root === `${spelled}/`))
  )
}

export function holdsProtectedPaths(directory: string) {
  const spelled = SPACE_FOLDER_NAMES_FOLD
    ? protectedSpaceFolderSpelling(directory)
    : directory
  return (
    spelled === "" ||
    PROTECTED_ROOTS.some(
      (root) => root.startsWith(`${spelled}/`) || spelled.startsWith(root),
    )
  )
}

function providerError(message: string, cause?: unknown) {
  return new SpaceFolderError({
    code: "provider_unavailable",
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function decodePayload<S extends Schema.Top>(schema: S, payload: unknown) {
  return Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(
    payload,
  ).pipe(
    Effect.mapError((cause) =>
      providerError("Native Folder provider payload is invalid.", cause),
    ),
  )
}

function decodeRef(value: unknown) {
  return Schema.decodeUnknownEffect(NativeManagedProviderRefSchema, {
    onExcessProperty: "error",
  })(value).pipe(
    Effect.mapError((cause) =>
      providerError("Native Folder provider reference is invalid.", cause),
    ),
  )
}

function rootOf(version: { readonly providerRef: unknown }) {
  return decodeRef(version.providerRef).pipe(
    Effect.map((ref) => ref.manifestAddress),
  )
}

function attestation(input: {
  readonly digest: string
  readonly details?: Record<string, GatewayJsonValue>
}) {
  return {
    complete: true,
    conflictFree: true,
    writableContentAccountedFor: true,
    providerRefFormatVersion: MANAGED_FILE_TREE_SCHEMA_VERSION,
    digest: input.digest,
    details: input.details ?? {},
  } as const
}

function treeVersion(root: string, details?: Record<string, GatewayJsonValue>) {
  return {
    providerRef: { kind: "managed_file_tree_manifest", manifestAddress: root },
    providerRefDigest: root,
    attestation: attestation({
      digest: root,
      ...(details === undefined ? {} : { details }),
    }),
  } as const
}

function refuseEscapingLinks(entries: ReadonlyArray<ManagedFileTreeEntry>) {
  const refusal = folderTreeSymbolicLinkRefusal(entries)
  return refusal === undefined
    ? Effect.void
    : Effect.fail(
        new SpaceFolderError({
          code: "manifest_invalid",
          message: folderTreeSymbolicLinkRefusalMessage(refusal),
        }),
      )
}

type StoredFile = {
  readonly blobAddress: string
  readonly byteLength: number
}

function contentOf(file: StoredFile): StoredFile {
  return { blobAddress: file.blobAddress, byteLength: file.byteLength }
}

export function combineManagedFiles(content: FolderContentStore) {
  const blobBytes = (entry: {
    readonly blobAddress: string
    readonly byteLength: number
  }) =>
    content.readChunk({
      contentDigest: entry.blobAddress,
      offset: 0,
      maxBytes: Math.max(1, entry.byteLength),
    })
  const combine = (sides: {
    readonly path: string
    readonly original: StoredFile | undefined
    readonly proposal: StoredFile
    readonly canonical: StoredFile
  }) =>
    Effect.gen(function* () {
      const { canonical, original, path, proposal } = sides
      if (
        canonical.blobAddress === proposal.blobAddress ||
        canonical.blobAddress === original?.blobAddress
      )
        return contentOf(proposal)
      if (proposal.blobAddress === original?.blobAddress)
        return contentOf(canonical)
      const largest = Math.max(
        original?.byteLength ?? 0,
        proposal.byteLength,
        canonical.byteLength,
      )
      if (largest > Math.max(ROW_MERGE_BYTES_MAX, LINE_MERGE_BYTES_MAX))
        return undefined
      const base = original === undefined ? null : yield* blobBytes(original)
      const ours = yield* blobBytes(proposal)
      const theirs = yield* blobBytes(canonical)
      const rows = mergeRowBytes({ path, base, ours, theirs })
      if (rows.kind === "clash") return undefined
      const merged =
        rows.kind === "merged" ? rows : mergeLines({ base, ours, theirs })
      if (merged.kind !== "merged" || merged.bytes === null) return undefined
      const { byteLength, contentDigest } = yield* content.importBytes(
        merged.bytes,
      )
      return { blobAddress: contentDigest, byteLength }
    }).pipe(Effect.orElseSucceed(() => undefined))
  return combine
}

function makeNativeManagedFolderProvider(input: {
  readonly background: Scope.Scope
  readonly digestCrypto: Crypto.Crypto
  readonly streamingHash: StreamingHash["Service"]
  readonly objects: ObjectStoreServiceApi
  readonly content: FolderContentStore
  readonly stagingFolder: string
}) {
  const trees = managedTrees(input.objects)
  const rememberedFolders = new Map<string, Map<string, RememberedFile>>()
  const rememberedFolder = (folderPath: string): RememberedFiles => {
    const files = rememberedFolders.get(folderPath) ?? new Map()
    rememberedFolders.set(folderPath, files)
    return { files, stored: input.content.has }
  }
  const checkedFolders = new Map<string, string>()
  const lastOnDisk = new Map<string, string>()
  const building = new Map<
    string,
    Deferred.Deferred<string, SpaceFolderError>
  >()
  const spares = new Map<string, SpareCopy>()
  const copySpares = new Map<string, Array<CopySpare>>()
  const fillingCopySpares = new Set<string>()
  const activity: ProviderActivity = { running: 0, lastEnded: 0 }
  const keeping = makeVersionTreeKeeping()
  const renderedChangeSets = new Map<
    string,
    Effect.Success<ReturnType<typeof renderChangeSet>>
  >()
  const changeSetOf = (
    span: { readonly from: string; readonly to: string },
    changes: ReadonlyArray<ManagedTreeChange>,
    request: { readonly maxPaths: number; readonly maxBytes: number },
  ) =>
    Effect.gen(function* () {
      const key = `${span.from}\u0000${span.to}\u0000${request.maxPaths}\u0000${request.maxBytes}`
      const known = renderedChangeSets.get(key)
      if (known !== undefined) return known
      const rendered = yield* renderChangeSet(changes, request)
      renderedChangeSets.set(key, rendered)
      for (const [oldest] of renderedChangeSets) {
        if (renderedChangeSets.size <= RENDERED_CHANGE_SETS_KEPT) break
        renderedChangeSets.delete(oldest)
      }
      return rendered
    })
  const renderChangeSet = (
    changes: ReadonlyArray<ManagedTreeChange>,
    request: { readonly maxPaths: number; readonly maxBytes: number },
  ) =>
    Effect.gen(function* () {
      const listed = managedTreeFileChanges(changes)
      const bounded = changes.slice(0, request.maxPaths)
      const truncated = changes.length > bounded.length
      return {
        changes: listed.slice(0, request.maxPaths),
        textDiffs: yield* renderManagedFileTreeTextDiffs({
          objects: input.objects,
          changes: bounded,
          maxBytes: request.maxBytes,
        }),
        truncated,
        fullDiffArtifactId: truncated
          ? Schema.decodeUnknownSync(SpaceFolderArtifactIdSchema)(
              (yield* input.objects.put({
                namespace: MANAGED_FILE_TREE_DIFF_OBJECT_NAMESPACE,
                content: `${JSON.stringify(listed, null, 2)}\n`,
                mediaType:
                  "application/vnd.outer.folder-change-list+json; charset=utf-8",
              })).contentAddress,
            )
          : null,
      }
    })
  const linksChecked = (
    root: string,
    changes: ReadonlyArray<ManagedTreeChange>,
  ) => treeLinksChecked(trees, root, changes)
  const unsealedCopy = (
    staging: string,
    root: string,
    leaveOut: ReadonlyArray<string>,
  ) =>
    trees.flatten(root).pipe(
      Effect.option,
      Effect.flatMap(
        Option.match({
          onNone: () => unsealTree(staging),
          onSome: (entries) =>
            unsealSealedCopy({ root: staging, entries, leaveOut }),
        }),
      ),
    )
  const editSourceOnDisk = (request: {
    readonly custody: { readonly mountPath: string }
    readonly version: SpaceFolderVersionRef
  }) =>
    Path.use((path) =>
      versionTreeOnDisk({
        trees,
        content: input.content,
        digestCrypto: input.digestCrypto,
        background: input.background,
        lastOnDisk,
        building,
        spares,
        activity,
        keeping,
        stagingFolder: input.stagingFolder,
        directory: path.join(request.custody.mountPath, EDIT_SOURCES),
        version: request.version,
        sealed: false,
        applies: (changed) => changed <= EDIT_SOURCE_APPLIED_CHANGES,
        afterBuilt: () =>
          fillCopySpares(path.join(request.custody.mountPath, EDIT_SOURCES)),
        whole: (staging, root) =>
          Effect.gen(function* () {
            yield* cloneCheckedWorkspaceDirectory({
              sourcePath: yield* versionOnDisk(request),
              targetPath: staging,
              stagingFolder: input.stagingFolder,
              staged: true,
              folderEntries: trees.folderEntries(root),
            })
            yield* unsealedCopy(staging, root, []).pipe(
              Effect.withSpan("managed.edit_copy.unseal"),
            )
          }),
      }),
    )
  const fillCopySpares = (directory: string) =>
    Effect.suspend(() => {
      if (fillingCopySpares.has(directory)) return Effect.void
      fillingCopySpares.add(directory)
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem
        const path = yield* Path
        const pool = copySpares.get(directory) ?? []
        copySpares.set(directory, pool)
        while (true) {
          yield* untilQuiet(activity, () => true)
          const newest = lastOnDisk.get(directory)
          if (newest === undefined) return
          for (const spare of pool.slice()) {
            const changes = yield* trees
              .diff(spare.from, newest)
              .pipe(Effect.option)
            const at = pool.indexOf(spare)
            if (
              at < 0 ||
              (Option.isSome(changes) &&
                changes.value.length <= COPY_APPLIED_CHANGES)
            )
              continue
            pool.splice(at, 1)
            yield* Deferred.await(spare.made).pipe(
              Effect.andThen(removeSealedTree(spare.path)),
              Effect.ignore,
              Effect.forkIn(input.background),
            )
          }
          const entries = trees
            .folderEntries(newest)
            .find((folderPath) => folderPath.path === "")?.entries
          if (
            entries === undefined ||
            entries < SPARE_COPY_FROM_ENTRIES ||
            pool.length >= COPY_SPARES
          )
            return
          const tree = path.join(directory, encodeURIComponent(newest))
          const source = yield* keeping.permits.withPermit(
            directory,
            Effect.gen(function* () {
              if (!(yield* fileSystem.exists(tree))) return undefined
              const placed = yield* placedTree(tree)
              readingTree(keeping, tree)
              return placed
            }),
          )
          if (source === undefined) return
          const spare: CopySpare = {
            from: newest,
            path: path.join(
              input.stagingFolder,
              yield* input.digestCrypto.randomUUIDv4,
            ),
            made: Deferred.makeUnsafe<boolean>(),
          }
          pool.push(spare)
          const made = yield* cloneCheckedWorkspaceDirectory({
            sourcePath: source,
            targetPath: spare.path,
            stagingFolder: input.stagingFolder,
            staged: true,
            folderEntries: trees.folderEntries(newest),
          }).pipe(
            Effect.as(true),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : removeSealedTree(spare.path).pipe(
                    Effect.ignore,
                    Effect.as(false),
                  ),
            ),
            Effect.ensuring(Effect.sync(() => readTree(keeping, tree))),
            Effect.onInterrupt(() =>
              Deferred.succeed(spare.made, false).pipe(
                Effect.andThen(removedWithinShutdown([spare.path])),
              ),
            ),
            Effect.withSpan("managed.edit_copy.spare"),
          )
          if (made)
            yield* warmTree(spare.path).pipe(
              Effect.withSpan("managed.edit_copy.spare_warm"),
            )
          yield* Deferred.succeed(spare.made, made)
          if (!made) {
            const at = pool.indexOf(spare)
            if (at >= 0) pool.splice(at, 1)
            return
          }
        }
      }).pipe(
        Effect.ensuring(Effect.sync(() => fillingCopySpares.delete(directory))),
        Effect.catch((cause) =>
          Effect.logWarning(
            "Spare copies of a folder could not be made; a Task's first edit clones its own.",
            { directory, cause },
          ),
        ),
        Effect.forkIn(input.background),
        Effect.asVoid,
      )
    })
  const takeCopySpare = (directory: string, root: string) =>
    Effect.gen(function* () {
      const pool = copySpares.get(directory) ?? []
      for (const spare of pool.slice()) {
        const changes = yield* trees.diff(spare.from, root).pipe(Effect.option)
        if (
          Option.isNone(changes) ||
          changes.value.length > COPY_APPLIED_CHANGES
        )
          continue
        const at = pool.indexOf(spare)
        if (at < 0) continue
        pool.splice(at, 1)
        if (yield* Deferred.await(spare.made))
          return { path: spare.path, changes: changes.value }
      }
      return undefined
    })
  const copyFromWritableTree = (request: {
    readonly custody: { readonly mountPath: string }
    readonly version: SpaceFolderVersionRef
    readonly staging: string
    readonly target: string
    readonly checkoutLeftOut: ReadonlyArray<string>
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const directory = path.join(request.custody.mountPath, EDIT_SOURCES)
      const root = yield* rootOf(request.version)
      const ignored = yield* ignoredPathsOfVersion(request.version).pipe(
        Effect.orElseSucceed(() => Option.none<ReadonlyArray<string>>()),
      )
      if (Option.isNone(ignored)) return false
      const leaveOut = [...ignored.value, ...request.checkoutLeftOut]
      const leftOut = (relative: string) =>
        leaveOut.some(
          (held) => relative === held || relative.startsWith(`${held}/`),
        )
      const broughtToBase = (changes: ReadonlyArray<ManagedTreeChange>) =>
        Effect.gen(function* () {
          yield* linksChecked(root, changes)
          yield* applyManagedFileTreeChanges({
            content: input.content,
            folderId: request.version.folderId,
            root: request.target,
            changes: changes.filter((change) => !leftOut(change.path)),
            sealed: false,
          })
        }).pipe(Effect.withSpan("managed.edit_copy.changes"))
      const taken = yield* takeCopySpare(directory, root)
      if (taken !== undefined) {
        yield* Effect.forEach(
          leaveOut,
          (held) =>
            Effect.gen(function* () {
              const parts = held.split("/")
              for (let depth = 1; depth <= parts.length; depth++) {
                const at = path.join(taken.path, ...parts.slice(0, depth))
                const link = yield* fileSystem.readLink(at).pipe(Effect.option)
                if (Option.isSome(link)) {
                  if (depth === parts.length) yield* fileSystem.remove(at)
                  return
                }
                if (!(yield* fileSystem.exists(at))) return
              }
              yield* removeSealedTree(path.join(taken.path, ...parts))
            }),
          { discard: true },
        )
        const moved = yield* publishingAndKeepingTurn(
          fileSystem,
          request.target,
          fileSystem.rename(taken.path, request.target),
        ).pipe(
          Effect.as(true),
          Effect.catch(() =>
            removeSealedTree(taken.path).pipe(Effect.ignore, Effect.as(false)),
          ),
          Effect.withSpan("managed.edit_copy.take_spare"),
        )
        if (moved) {
          yield* broughtToBase(taken.changes)
          yield* markWarmed(request.target)
          return true
        }
      }
      const newest = lastOnDisk.get(directory)
      if (newest === undefined) return false
      const tree = path.join(directory, encodeURIComponent(newest))
      const changes = yield* trees.diff(newest, root).pipe(Effect.option)
      if (Option.isNone(changes) || changes.value.length > COPY_APPLIED_CHANGES)
        return false
      const sourcePath = yield* keeping.permits.withPermit(
        directory,
        Effect.gen(function* () {
          if (!(yield* fileSystem.exists(tree))) return undefined
          const placed = yield* placedTree(tree)
          readingTree(keeping, tree)
          return placed
        }),
      )
      if (sourcePath === undefined) return false
      yield* cloneCheckedWorkspaceDirectory({
        sourcePath,
        targetPath: request.target,
        stagingFolder: path.dirname(request.staging),
        staged: true,
        leaveOut,
        folderEntries: trees.folderEntries(newest),
      }).pipe(
        Effect.ensuring(Effect.sync(() => readTree(keeping, tree))),
        Effect.withSpan("managed.edit_copy.from_edit_source"),
      )
      yield* broughtToBase(changes.value)
      return true
    }).pipe(
      Effect.catch(() =>
        removeSealedTree(request.target).pipe(Effect.ignore, Effect.as(false)),
      ),
    )
  const editSourceLaidOut = (request: {
    readonly custody: { readonly mountPath: string }
    readonly version: SpaceFolderVersionRef
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const directory = path.join(request.custody.mountPath, EDIT_SOURCES)
      const target = path.join(
        directory,
        encodeURIComponent(yield* rootOf(request.version)),
      )
      if (building.has(target) || (yield* fileSystem.exists(target)))
        return true
      const spare = spares.get(directory)
      return (
        spare === undefined ||
        spare.from !== lastOnDisk.get(directory) ||
        spare.cloning
      )
    })
  const ignoredPathsOfVersion = (version: VersionOnDiskRef) =>
    rootOf(version).pipe(
      Effect.flatMap((root) =>
        ignoredPathsInTree({
          root,
          entries: (tree) =>
            trees.read(tree).pipe(Effect.map((read) => read.entries)),
          text: (file) =>
            file.byteLength === 0
              ? Effect.succeed("")
              : input.content
                  .readChunk({
                    contentDigest: file.blobAddress,
                    offset: 0,
                    maxBytes: file.byteLength,
                  })
                  .pipe(Effect.map((bytes) => new TextDecoder().decode(bytes))),
        }),
      ),
    )
  const versionOnDisk = (request: {
    readonly custody: { readonly mountPath: string }
    readonly version: VersionOnDiskRef
    readonly folder?: { readonly mountPath: string }
  }) =>
    request.folder !== undefined
      ? Effect.succeed(request.folder.mountPath)
      : sealedManagedVersion({
          trees,
          content: input.content,
          digestCrypto: input.digestCrypto,
          background: input.background,
          lastOnDisk,
          building,
          spares,
          activity,
          keeping,
          stagingFolder: input.stagingFolder,
          custody: request.custody.mountPath,
          version: request.version,
        })
  const folderState = (
    folderPath: string,
    relative: string,
    remembered: RememberedFiles,
  ) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const segments = relative.split("/")
      let current = folderPath
      for (const segment of segments.slice(0, -1)) {
        current = path.join(current, segment)
        if (
          Option.isSome(yield* fileSystem.readLink(current).pipe(Effect.option))
        )
          return undefined
      }
      const absolute = path.join(folderPath, ...segments)
      const link = yield* fileSystem.readLink(absolute).pipe(Effect.option)
      if (link._tag === "Some")
        return {
          kind: "symlink",
          path: relative,
          target: link.value,
        } satisfies ManagedFileTreeEntry
      const info = yield* fileSystem.stat(absolute).pipe(Effect.option)
      if (info._tag === "None") return undefined
      const mode = info.value.mode & 0o777
      if (info.value.type === "Directory")
        return {
          kind: "directory",
          path: relative,
          mode,
        } satisfies ManagedFileTreeEntry
      if (info.value.type !== "File") return undefined
      const known = remembered.files.get(relative)
      const stamp = yield* rememberedFileStamp(absolute)
      const stored =
        known !== undefined &&
        known.stamp === stamp.stamp &&
        (yield* remembered.stored(known.contentDigest))
          ? known
          : yield* input.content.importFile(absolute)
      return {
        kind: "file",
        path: relative,
        blobAddress: stored.contentDigest,
        byteLength: stored.byteLength,
        mode,
      } satisfies ManagedFileTreeEntry
    })
  const combineFiles = combineManagedFiles(input.content)
  const committedFiles = (
    base: string,
    request: Schema.Schema.Type<typeof CommitFolderFilesRequestSchema>,
  ) =>
    Effect.gen(function* () {
      const refused = (cause: { readonly message: string }) =>
        new SpaceFolderError({
          code: "provider_settlement_conflict",
          message: cause.message,
          folderId: request.context.folderId,
          cause,
        })
      const files = yield* checkedCommitFiles({
        changes: request.changes.mountPath,
        written: request.written,
        removed: request.removed,
        versionControl: "at_the_root",
      }).pipe(Effect.mapError(refused))
      const gone = new Set(files.removed)
      const replaced = new Set<string>()
      for (const { path, writing } of [
        ...files.written.map((file) => ({ path: file.path, writing: true })),
        ...files.removed.map((path) => ({ path, writing: false })),
      ]) {
        const segments = path.split("/")
        for (let depth = 1; depth < segments.length; depth += 1) {
          const above = segments.slice(0, depth).join("/")
          if (gone.has(above)) break
          const held = yield* trees.lookup(base, above)
          if (held?.kind === "symlink")
            return yield* refused({
              message: `${above} is a symbolic link in this Folder, so nothing is committed below it.`,
            })
          if (held?.kind === "file" && writing) replaced.add(above)
        }
      }
      const path = yield* Path
      const written = yield* Effect.forEach(
        files.written,
        (file) =>
          Effect.gen(function* () {
            const stored = yield* input.content
              .importFile(
                path.join(request.changes.mountPath, ...file.path.split("/")),
              )
              .pipe(
                Effect.mapError((cause) =>
                  providerError(`${file.path} could not be recorded.`, cause),
                ),
              )
            const held = yield* trees.lookup(base, file.path)
            return {
              path: file.path,
              entry: {
                kind: "file",
                path: file.path,
                blobAddress: stored.contentDigest,
                byteLength: stored.byteLength,
                mode:
                  held?.kind === "file" &&
                  ((held.mode & 0o100) !== 0) === file.executable
                    ? held.mode
                    : file.executable
                      ? 0o755
                      : 0o644,
              } satisfies ManagedFileTreeEntry,
            }
          }),
        { concurrency: COMMITTED_FILES_AT_ONCE },
      )
      const root = yield* trees.edit(base, [
        ...[...gone, ...replaced].map((path) => ({ path, entry: undefined })),
        ...written,
      ])
      const folding = yield* trees.foldingPaths(
        root,
        yield* trees.diff(base, root),
      )
      return folding.length > 0
        ? yield* refused({ message: folderTreeFoldingMessage(folding) })
        : root
    })
  const makeEditCopy = (
    given: Schema.Schema.Type<typeof MakeFolderEditCopyRequestSchema>,
  ) =>
    Effect.gen(function* () {
      const { folder: ownerFolder, ...asked } = given
      const request =
        ownerFolder === undefined || asked.startsAtVersion === true
          ? asked
          : { ...asked, folder: ownerFolder }
      const path = yield* Path
      const staging = request.staging.mountPath
      const target = request.target.mountPath
      for (const leftover of [staging, target])
        yield* removeSealedTree(leftover)
      const folderPath =
        "folder" in request ? request.folder.mountPath : undefined
      const made = Schema.decodeUnknownSync(MakeFolderEditCopyResponseSchema)({
        path: target,
        baseVersion: {
          kind: "managed_folder_version",
          versionId: request.version.versionId,
        },
        ...((request.leftOutOfCheckout ?? []).length === 0
          ? {}
          : { leftOutOfCheckout: request.leftOutOfCheckout }),
      })
      const clones =
        folderPath === undefined &&
        (yield* volumeCanClone(request.custody.mountPath))
      const spares = path.join(request.custody.mountPath, EDIT_SOURCES)
      if (
        clones &&
        (yield* copyFromWritableTree({
          custody: request.custody,
          version: request.version,
          staging,
          target,
          checkoutLeftOut: request.leftOutOfCheckout ?? [],
        }))
      ) {
        yield* fillCopySpares(spares)
        return made
      }
      const fromView =
        folderPath === undefined &&
        (!clones || !(yield* editSourceLaidOut(request)))
      const source =
        folderPath !== undefined
          ? folderPath
          : fromView
            ? yield* versionOnDisk(request).pipe(
                Effect.withSpan("managed.edit_copy.version_on_disk"),
              )
            : yield* editSourceOnDisk(request).pipe(
                Effect.withSpan("managed.edit_copy.version_on_disk"),
              )
      const leaveOut = yield* (
        folderPath === undefined
          ? ignoredPathsOfVersion(request.version).pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () => ignoredPathsUnder(source),
                  onSome: Effect.succeed,
                }),
              ),
            )
          : ignoredPathsUnder(source)
      ).pipe(
        Effect.mapError(
          (cause) =>
            new SpaceFolderError({
              code: "provider_unavailable",
              message: `The ignore rules of ${source} could not be read.`,
              cause,
            }),
        ),
        Effect.withSpan("managed.edit_copy.ignored_paths"),
      )
      const leftOutAndIgnored = [
        ...leaveOut,
        ...(request.leftOutOfCheckout ?? []),
      ]
      const folderEntries = yield* rootOf(request.version).pipe(
        Effect.map(trees.folderEntries),
        Effect.orElseSucceed(() => []),
      )
      const clone = {
        sourcePath: source,
        targetPath: target,
        stagingFolder: path.dirname(staging),
        staged: true,
        leaveOut: leftOutAndIgnored,
        folderEntries,
      }
      yield* Effect.gen(function* () {
        yield* folderPath === undefined ||
        checkedFolders.get(folderPath) === request.version.versionId
          ? cloneCheckedWorkspaceDirectory(clone)
          : cloneWorkspaceDirectory(clone)
        if (fromView)
          yield* unsealedCopy(
            target,
            yield* rootOf(request.version),
            leftOutAndIgnored,
          ).pipe(Effect.withSpan("managed.edit_copy.unseal"))
      }).pipe(
        Effect.onError(() => removeSealedTree(target).pipe(Effect.ignore)),
      )
      if (clones) yield* fillCopySpares(spares)
      return made
    })
  const resumeEditCopy = (
    request: Schema.Schema.Type<typeof ResumeFolderEditCopyRequestSchema>,
  ) =>
    Effect.gen(function* () {
      const leftOut = request.leftOutOfCheckout ?? []
      const made = yield* makeEditCopy({
        context: request.context,
        custody: request.custody,
        version: request.base,
        staging: request.staging,
        target: request.target,
        ...(leftOut.length === 0 ? {} : { leftOutOfCheckout: leftOut }),
      })
      const copiedAt = yield* Clock.currentTimeMillis
      yield* Effect.sleep(RESUMED_COPY_SETTLES)
      const baseRoot = yield* rootOf(request.base)
      const sealedRoot = yield* rootOf(request.sealed)
      const changes = (yield* trees.diff(baseRoot, sealedRoot)).filter(
        (change) =>
          !leftOut.some(
            (folderPath) =>
              change.path === folderPath ||
              change.path.startsWith(`${folderPath}/`),
          ),
      )
      yield* linksChecked(sealedRoot, changes)
      yield* applyPlaceCopyChanges({
        root: made.path,
        changes: {
          removed: changes.flatMap((change) =>
            change.before !== undefined &&
            change.before.kind !== change.after?.kind
              ? [change.path]
              : [],
          ),
          changed: changes.flatMap(
            ({ after }): Array<FolderLogicalMaterializationEntry> => {
              if (after === undefined) return []
              if (after.kind !== "file") return [after]
              const { blobAddress, ...file } = after
              return [{ ...file, contentDigest: blobAddress }]
            },
          ),
        },
        content: input.content,
      }).pipe(Effect.withSpan("managed.resume_edit_copy.lay"))
      return { ...made, copiedAt: new Date(copiedAt).toISOString() }
    })
  const handle = (call: FolderKindProviderCall) =>
    Effect.gen(function* () {
      switch (call.operation) {
        case "readView": {
          const request = yield* decodePayload(
            ReadFolderViewRequestSchema,
            call.payload,
          )
          return Schema.decodeUnknownSync(ReadFolderViewResponseSchema)({
            path: yield* versionOnDisk(request),
            sharedWritePaths: [],
          })
        }
        case "editCopy":
          return yield* makeEditCopy(
            yield* decodePayload(MakeFolderEditCopyRequestSchema, call.payload),
          )
        case "resumeEditCopy":
          return Schema.decodeUnknownSync(ResumeFolderEditCopyResponseSchema)({
            outcome: "made",
            ...(yield* resumeEditCopy(
              yield* decodePayload(
                ResumeFolderEditCopyRequestSchema,
                call.payload,
              ),
            )),
          })
        case "widenEditCopy": {
          const request = yield* decodePayload(
            WidenFolderEditCopyRequestSchema,
            call.payload,
          )
          const fileSystem = yield* FileSystem
          const path = yield* Path
          const view = yield* versionOnDisk({
            custody: request.custody,
            version: request.version,
          })
          const heldAside = request.heldAside?.mountPath
          if (heldAside === undefined)
            return yield* new SpaceFolderError({
              code: "confinement_conflict",
              message:
                "No folder to hold folders aside in was granted, so nothing was brought into the Task's copy.",
            })
          yield* Effect.forEach(
            request.folders,
            (folderPath) =>
              Effect.gen(function* () {
                const source = path.join(view, ...folderPath.split("/"))
                const refusedHere = (cause: CopyTreeRefused) =>
                  new SpaceFolderError({
                    code: "confinement_conflict",
                    message: cause.message,
                  })
                if (!(yield* fileSystem.exists(source))) {
                  yield* removeFromCopy({
                    heldAside,
                    copyRoot: request.copy.mountPath,
                    taskFolder: request.taskFolder,
                    copyId: request.copyId,
                    folder: folderPath,
                  }).pipe(
                    Effect.mapError((cause) =>
                      cause instanceof CopyTreeRefused
                        ? refusedHere(cause)
                        : cause,
                    ),
                  )
                  return
                }
                yield* bringIntoCopy({
                  heldAside,
                  copyRoot: request.copy.mountPath,
                  taskFolder: request.taskFolder,
                  copyId: request.copyId,
                  folder: folderPath,
                  fill: (staged) =>
                    cloneTree(source, staged).pipe(
                      Effect.andThen(unsealTree(staged)),
                      Effect.mapError(
                        (cause) =>
                          new SpaceFolderError({
                            code: "provider_unavailable",
                            message: `${folderPath} could not be brought into the Task's copy.`,
                            cause,
                          }),
                      ),
                    ),
                }).pipe(
                  Effect.mapError((cause) =>
                    cause instanceof CopyTreeRefused
                      ? refusedHere(cause)
                      : cause,
                  ),
                )
              }),
            { discard: true },
          ).pipe(Effect.withSpan("managed.widen_edit_copy"))
          return Schema.decodeUnknownSync(WidenFolderEditCopyResponseSchema)({
            widened: true,
          })
        }
        case "releaseEditCopy": {
          yield* decodePayload(ReleaseFolderEditCopyRequestSchema, call.payload)
          return Schema.decodeUnknownSync(ReleaseFolderEditCopyResponseSchema)({
            released: true,
          })
        }
        case "readLineVersion":
          return Schema.decodeUnknownSync(ReadFolderLineVersionResponseSchema)({
            outcome: "unsupported",
            message: MANAGED_FOLDER_STARTS_AT_NO_LINE,
          })
        case "deleteLine":
          return Schema.decodeUnknownSync(DeleteFolderLineResponseSchema)({
            outcome: "unsupported",
            message: MANAGED_FOLDER_STARTS_AT_NO_LINE,
          })
        case "rebaseEditCopy": {
          const request = yield* decodePayload(
            RebaseFolderEditCopyRequestSchema,
            call.payload,
          )
          return Schema.decodeUnknownSync(RebaseFolderEditCopyResponseSchema)({
            outcome: "rebased",
            baseVersion: {
              kind: "managed_folder_version",
              versionId: request.version.versionId,
            },
          })
        }
        case "listChangedPaths": {
          const request = yield* decodePayload(
            ListFolderChangedPathsRequestSchema,
            call.payload,
          )
          const changed = yield* trees.diff(
            yield* rootOf(request.before),
            yield* rootOf(request.after),
          )
          return Schema.decodeUnknownSync(ListFolderChangedPathsResponseSchema)(
            {
              outcome: "listed",
              paths: changed.map((change) => change.path),
            },
          )
        }
        case "fetchIntoCopy":
          return Schema.decodeUnknownSync(
            FetchIntoFolderEditCopyResponseSchema,
          )({
            outcome: "unsupported",
            message: MANAGED_FOLDER_HAS_NO_LINES,
          })
        case "pullLineChanges": {
          yield* decodePayload(PullFolderLineChangesRequestSchema, call.payload)
          return Schema.decodeUnknownSync(PullFolderLineChangesResponseSchema)({
            outcome: "unsupported",
            message: MANAGED_FOLDER_HAS_NO_LINES,
          })
        }
        case "prepareIntegration": {
          const request = yield* decodePayload(
            PrepareFolderIntegrationRequestSchema,
            call.payload,
          )
          if (!managedMergeTakes(request.options))
            return Schema.decodeUnknownSync(
              PrepareFolderIntegrationResponseSchema,
            )({
              outcome: "unsupported",
              message: MANAGED_MERGE_TAKES_NO_OPTIONS,
            })
          const [original, proposal, canonical] = yield* Effect.all([
            rootOf(request.original),
            rootOf(request.proposal),
            rootOf(request.canonical),
          ])
          const merged = yield* trees
            .merge({
              original: original,
              proposal: proposal,
              canonical: canonical,
              isProtected: isProtectedHere,
              guarded: holdsProtectedPaths,
              resolutions: new Map(
                (request.resolutions ?? []).map((resolution) => [
                  resolution.path,
                  resolution.take,
                ]),
              ),
              combine: combineFiles,
            })
            .pipe(Effect.withSpan("managed.integration.merge"))
          if (merged.conflicts.length > 0) {
            return Schema.decodeUnknownSync(
              PrepareFolderIntegrationResponseSchema,
            )({
              outcome: "content_conflict",
              paths: merged.conflicts.slice(0, request.maxPaths),
              message:
                "Managed-tree entries changed incompatibly; resolve the retained original, proposal, and canonical versions.",
            })
          }
          const changes = yield* trees.diff(canonical, merged.root)
          const folding = yield* trees.foldingPaths(merged.root, changes)
          if (folding.length > 0)
            return yield* new SpaceFolderError({
              code: "manifest_invalid",
              message: folderTreeFoldingMessage(folding),
            })
          yield* linksChecked(merged.root, changes)
          return Schema.decodeUnknownSync(
            PrepareFolderIntegrationResponseSchema,
          )({
            outcome: "prepared",
            preparationId: `native-integration:${request.operationId}:${request.context.folderId}`,
            version: treeVersion(
              merged.root,
              request.options?.["message"] === undefined
                ? undefined
                : { note: MANAGED_MESSAGE_NOT_KEPT },
            ),
            changeSet: yield* changeSetOf(
              { from: canonical, to: merged.root },
              changes,
              request,
            ),
            proposedReviewRef: null,
          })
        }
        case "prepareRegistration": {
          const request = yield* decodePayload(
            PrepareFolderRegistrationRequestSchema,
            call.payload,
          )
          const descriptor = yield* decodePayload(
            ManagedFileTreeFolderDescriptorSchema,
            request.context.descriptor,
          )
          const initialState = descriptor.initialState ?? { kind: "empty" }
          if (initialState.kind === "imported" && !request.folder) {
            return yield* Effect.fail(
              providerError(
                "An imported managed folder registers only with the files it was sent.",
              ),
            )
          }
          if (initialState.kind === "owner_folder" && !request.folder) {
            return yield* Effect.fail(
              providerError(
                "An owner's folder registers only with the folder on this computer.",
              ),
            )
          }
          if (initialState.kind === "owner_folder" && request.folder)
            yield* removeOwnerFolderMergeStaging(request.folder.mountPath)
          const root =
            initialState.kind === "owner_folder" && request.folder
              ? yield* trees.fromEntries(
                  yield* captureManagedFileTree({
                    content: input.content,
                    root: request.folder.mountPath,
                    folderId: request.context.folderId,
                    remembered: rememberedFolder(request.folder.mountPath),
                  }),
                )
              : initialState.kind === "imported" && request.folder
                ? yield* trees.fromEntries(
                    yield* captureManagedFileTree({
                      content: input.content,
                      root: request.folder.mountPath,
                      folderId: request.context.folderId,
                    }),
                  )
                : yield* trees.empty
          return Schema.decodeUnknownSync(
            PrepareFolderRegistrationResponseSchema,
          )({
            preparationId: `native-registration:${request.context.folderId}:${request.versionId}`,
            baseline: treeVersion(root),
          })
        }
        case "finalizeRegistration": {
          yield* decodePayload(
            FinalizeFolderRegistrationRequestSchema,
            call.payload,
          )
          return Schema.decodeUnknownSync(
            FinalizeFolderRegistrationResponseSchema,
          )({ finalized: true })
        }
        case "populateBase": {
          const request = yield* decodePayload(
            PopulateFolderBaseRequestSchema,
            call.payload,
          )
          const root = (yield* decodeRef(request.providerRef)).manifestAddress
          yield* materializeManagedFileTree({
            content: input.content,
            folderId: request.context.folderId,
            entries: yield* trees.flatten(root),
            targetRoot: request.target.mountPath,
          })
          return Schema.decodeUnknownSync(PopulateFolderBaseResponseSchema)({
            populated: true,
            contentFingerprint: root,
          })
        }
        case "refreshBase": {
          const request = yield* decodePayload(
            RefreshFolderBaseRequestSchema,
            call.payload,
          )
          const root = (yield* decodeRef(request.toProviderRef)).manifestAddress
          const from = (yield* decodeRef(request.fromProviderRef))
            .manifestAddress
          const changes = yield* trees.diff(from, root)
          yield* linksChecked(root, changes)
          if (request.sealed) {
            const view = yield* versionOnDisk({
              custody: request.custody,
              version: {
                folderId: request.context.folderId,
                versionId: request.toVersionId,
                providerRef: request.toProviderRef,
              },
            })
            yield* (yield* FileSystem).remove(request.target.mountPath, {
              recursive: true,
              force: true,
            })
            yield* cloneCheckedWorkspaceDirectory({
              sourcePath: view,
              targetPath: request.target.mountPath,
              stagingFolder: (yield* Path).dirname(request.target.mountPath),
              folderEntries: trees.folderEntries(root),
            })
            return Schema.decodeUnknownSync(PopulateFolderBaseResponseSchema)({
              populated: true,
              contentFingerprint: root,
            })
          }
          yield* applyManagedFileTreeChanges({
            content: input.content,
            folderId: request.context.folderId,
            root: request.target.mountPath,
            changes,
            sealed: request.sealed,
          })
          return Schema.decodeUnknownSync(PopulateFolderBaseResponseSchema)({
            populated: true,
            contentFingerprint: root,
          })
        }
        case "seal": {
          const request = yield* decodePayload(
            SealFolderEditCopyRequestSchema,
            call.payload,
          )
          const base = yield* rootOf(request.base)
          const folderPath = request.folder?.mountPath
          const root = yield* sealManagedTree({
            trees,
            content: input.content,
            folderId: request.context.folderId,
            root: request.copy.mountPath,
            base,
            copiedAt: Date.parse(request.copiedAt),
            source:
              folderPath === undefined
                ? { kind: "version" }
                : {
                    kind: "folder",
                    known: (relative) =>
                      rememberedFolders.get(folderPath)?.get(relative),
                  },
            leaveOut: request.leaveOut,
            leftOutOfCheckout: request.leftOutOfCheckout ?? [],
          })
          const changes = yield* trees
            .diff(base, root)
            .pipe(Effect.withSpan("managed.seal.diff"))
          yield* linksChecked(root, changes)
          const folded = yield* trees.foldingPaths(root, changes)
          if (folded.length > 0)
            return yield* Effect.fail(
              new SpaceFolderError({
                code: "manifest_invalid",
                message: folderTreeFoldingMessage(folded),
                folderId: request.context.folderId,
              }),
            )
          return Schema.decodeUnknownSync(SealFolderEditCopyResponseSchema)({
            changed: changes.length > 0,
            version: treeVersion(root),
            changeSet: yield* changeSetOf(
              { from: base, to: root },
              changes,
              request,
            ).pipe(
              Effect.withSpan("managed.seal.change_set", {
                attributes: { changes: changes.length },
              }),
            ),
          })
        }
        case "commitFiles": {
          const request = yield* decodePayload(
            CommitFolderFilesRequestSchema,
            call.payload,
          )
          const parent = yield* rootOf(request.parent)
          const root = yield* committedFiles(
            yield* rootOf(request.base),
            request,
          )
          const changes = yield* trees.diff(parent, root)
          return Schema.decodeUnknownSync(SealFolderEditCopyResponseSchema)({
            changed: changes.length > 0,
            version: treeVersion(root),
            changeSet: yield* changeSetOf(
              { from: parent, to: root },
              changes,
              request,
            ),
          })
        }
        case "finalizeSettlement": {
          yield* decodePayload(
            FinalizeFolderSettlementRequestSchema,
            call.payload,
          )
          return Schema.decodeUnknownSync(
            FinalizeFolderSettlementResponseSchema,
          )({ finalized: true, reviewRef: null })
        }
        case "recoverSettlement": {
          yield* decodePayload(
            RecoverFolderSettlementRequestSchema,
            call.payload,
          )
          return Schema.decodeUnknownSync(
            FinalizeFolderSettlementResponseSchema,
          )({ finalized: true, reviewRef: null })
        }
        case "computeLiveDiff": {
          const request = yield* decodePayload(
            ComputeFolderLiveDiffRequestSchema,
            call.payload,
          )
          const changeSet = yield* observeManagedFileTreeDiff({
            objects: input.objects,
            root: request.settlementInput.workspace.mountPath,
            folderId: request.context.folderId,
            base: yield* trees.flatten(
              (yield* decodeRef(request.baseProviderRef)).manifestAddress,
            ),
            maxPaths: request.maxPaths,
            maxBytes: request.maxBytes,
            ...(request.copiedAt === undefined
              ? {}
              : { copiedAt: Date.parse(request.copiedAt) }),
          })
          return Schema.decodeUnknownSync(ComputeFolderLiveDiffResponseSchema)({
            changeSet: Schema.decodeUnknownSync(FolderLiveDiffChangeSetSchema)(
              changeSet,
            ),
          })
        }

        case "releaseStaging": {
          yield* decodePayload(
            ReleaseFolderProviderStagingRequestSchema,
            call.payload,
          )
          return Schema.decodeUnknownSync(
            ReleaseFolderProviderStagingResponseSchema,
          )({ released: true })
        }
        case "inspectFolder": {
          const request = yield* decodePayload(
            InspectFolderRequestSchema,
            call.payload,
          )
          return Schema.decodeUnknownSync(InspectFolderResponseSchema)({
            descriptor: (yield* holdsVersionControl(request.folder.mountPath))
              ? null
              : { initialState: { kind: "owner_folder" } },
          })
        }
        case "captureFolder": {
          const request = yield* decodePayload(
            CaptureFolderRequestSchema,
            call.payload,
          )
          const folderPath = request.folder.mountPath
          checkedFolders.delete(folderPath)
          if (yield* holdsVersionControl(folderPath))
            return yield* Effect.fail(
              providerError(
                "The owner's folder now holds a version-control repository, so it is no longer recorded file by file; register the Space's folder again.",
              ),
            )
          const head = yield* rootOf(request.baseVersionRef)
          const synced = yield* rootOf(request.folderVersionRef)
          const captured =
            request.paths === undefined
              ? yield* wholeFolderCapture({
                  folderId: request.context.folderId,
                  folder: folderPath,
                  head,
                  synced,
                })
              : yield* pathsCapture({
                  folder: folderPath,
                  head,
                  synced,
                  paths: request.paths,
                })
          if (request.paths === undefined)
            checkedFolders.set(
              folderPath,
              captured.root === head
                ? request.baseVersionRef.versionId
                : request.nextVersionId,
            )
          if (captured.root === head)
            return Schema.decodeUnknownSync(CaptureFolderResponseSchema)({
              outcome: "unchanged",
            })
          return Schema.decodeUnknownSync(CaptureFolderResponseSchema)({
            outcome: "captured",
            version: treeVersion(captured.root),
            keptFromFolder: captured.keptFromFolder.slice(
              0,
              FOLDER_SETTLEMENT_MAX_CHANGED_PATHS,
            ),
          })
        }
        case "publishFolder": {
          const request = yield* decodePayload(
            PublishFolderRequestSchema,
            call.payload,
          )
          const [base, target] = yield* Effect.all([
            rootOf(request.base),
            rootOf(request.target),
          ])
          return Schema.decodeUnknownSync(PublishFolderResponseSchema)(
            yield* publishManagedTreeIntoFolder({
              folderId: request.context.folderId,
              folder: request.folder.mountPath,
              changes: yield* trees.diff(base, target),
              content: input.content,
              remembered: rememberedFolder(request.folder.mountPath),
            }),
          )
        }
        case "readFolderEdits":
          return { paths: [] }
        case "checkMergeOptions": {
          const request = yield* decodePayload(
            CheckFolderMergeOptionsRequestSchema,
            call.payload,
          )
          return Schema.decodeUnknownSync(
            CheckFolderMergeOptionsResponseSchema,
          )({
            takes: managedMergeTakes(request.options),
            message: MANAGED_MERGE_TAKES_NO_OPTIONS,
          })
        }
        case "layOutCopyChanges": {
          const request = yield* decodePayload(
            LayOutFolderCopyChangesRequestSchema,
            call.payload,
          )
          const changes = yield* trees.diff(
            yield* rootOf(request.base),
            yield* rootOf(request.version),
          )
          const laidOut = (
            entries: ReadonlyArray<ManagedTreeChange["before"]>,
            targetRoot: string,
          ) =>
            materializeManagedFileTree({
              content: input.content,
              folderId: request.context.folderId,
              entries: entries.flatMap((entry) =>
                entry === undefined ? [] : [entry],
              ),
              targetRoot,
            })
          yield* laidOut(
            changes.map((change) => change.before),
            request.before.mountPath,
          )
          yield* laidOut(
            changes.map((change) => change.after),
            request.after.mountPath,
          )
          return Schema.decodeUnknownSync(
            LayOutFolderCopyChangesResponseSchema,
          )({ outcome: "laid_out", ownCommits: false })
        }
        case "resetEditCopy": {
          yield* decodePayload(ResetFolderEditCopyRequestSchema, call.payload)
          return Schema.decodeUnknownSync(ResetFolderEditCopyResponseSchema)({
            reset: true,
          })
        }
        case "mergeOnto": {
          const request = yield* decodePayload(
            MergeFolderOntoRequestSchema,
            call.payload,
          )
          return Schema.decodeUnknownSync(MergeFolderOntoResponseSchema)(
            managedMergeTakes(request.options)
              ? { outcome: "not_onto" }
              : {
                  outcome: "unsupported",
                  message: MANAGED_MERGE_TAKES_NO_OPTIONS,
                },
          )
        }
        default:
          return yield* Effect.fail(
            providerError(
              `Native managed Folder provider does not support ${call.operation}.`,
            ),
          )
      }
    }).pipe(
      Effect.provideService(Crypto.Crypto, input.digestCrypto),
      Effect.provideService(StreamingHash, input.streamingHash),
      Effect.flatMap(Schema.decodeUnknownEffect(GatewayJsonValueSchema)),
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : providerError("Native Folder provider failed.", cause),
      ),
    )
  return {
    call: (call: FolderKindProviderCall) =>
      Effect.suspend(() => {
        activity.running += 1
        return handle(call).pipe(
          Effect.ensuring(
            Clock.currentTimeMillis.pipe(
              Effect.map((now) => {
                activity.running -= 1
                activity.lastEnded = now
              }),
            ),
          ),
        )
      }),
    holdViews: (holder: TreesInUse, releases?: ViewReleases) =>
      Effect.sync(() => {
        keeping.holders.push(holder)
        if (releases !== undefined) keeping.releases.push(releases)
      }),
  }

  function wholeFolderCapture(request: {
    readonly folderId: SpaceFolderId
    readonly folder: string
    readonly head: string
    readonly synced: string
  }) {
    return request.synced === request.head
      ? recordedFolder(request)
      : mergedFolderCapture(request)
  }

  function recordedFolder(request: {
    readonly folderId: SpaceFolderId
    readonly folder: string
    readonly head: string
  }) {
    return Effect.gen(function* () {
      const root = yield* sealManagedTree({
        trees,
        content: input.content,
        folderId: request.folderId,
        root: request.folder,
        base: request.head,
        copiedAt: 0,
        source: {
          kind: "record",
          remembered: rememberedFolder(request.folder),
          settledBefore: Date.now() - RECORD_SETTLED_MILLIS,
        },
        leaveOut: [],
      })
      yield* linksChecked(root, yield* trees.diff(request.head, root))
      return { root, keptFromFolder: [] }
    }).pipe(Effect.withSpan("managed.capture_folder.record"))
  }

  function mergedFolderCapture(request: {
    readonly folderId: SpaceFolderId
    readonly folder: string
    readonly head: string
    readonly synced: string
  }) {
    return Effect.gen(function* () {
      const headEntries = yield* trees
        .flatten(request.head)
        .pipe(Effect.withSpan("managed.capture_folder.head"))
      const headFiles = new Set(
        headEntries.flatMap((entry) =>
          entry.kind === "file" ? [entry.blobAddress] : [],
        ),
      )
      const recorded = yield* captureManagedFileTree({
        content: input.content,
        root: request.folder,
        folderId: request.folderId,
        remembered: {
          files: rememberedFolder(request.folder).files,
          stored: (contentDigest) =>
            headFiles.has(contentDigest)
              ? Effect.succeed(true)
              : input.content.has(contentDigest),
        },
      })
      const staged = recorded.filter(
        (entry) =>
          entry.kind !== "directory" && isOwnerFolderMergeStaging(entry.path),
      )
      const fileSystem = yield* FileSystem
      const path = yield* Path
      yield* Effect.forEach(
        staged,
        (entry) =>
          fileSystem.remove(path.join(request.folder, entry.path), {
            force: true,
          }),
        { discard: true },
      )
      const left = new Set(staged)
      const captured = recorded.filter((entry) => !left.has(entry))
      const merged = mergeOwnerFolderEntries({
        synced: yield* trees.flatten(request.synced),
        folder: captured,
        head: headEntries,
      })
      const unchanged =
        merged.entries.length === headEntries.length &&
        merged.entries.every((entry, index) =>
          managedTreeEntriesEqual(entry, headEntries[index]),
        )
      return {
        root: unchanged
          ? request.head
          : yield* trees.fromEntries(merged.entries),
        keptFromFolder: merged.keptFromFolder,
      }
    })
  }

  function pathsCapture(request: {
    readonly folder: string
    readonly head: string
    readonly synced: string
    readonly paths: ReadonlyArray<string>
  }) {
    return Effect.gen(function* () {
      const remembered = rememberedFolder(request.folder)
      const edits: Array<{
        readonly path: string
        readonly entry: ManagedFileTreeEntry | undefined
      }> = []
      const keptFromFolder: Array<string> = []
      yield* Effect.forEach(
        request.paths,
        (relative) =>
          Effect.gen(function* () {
            const [was, merged, owners] = yield* Effect.all([
              trees.lookup(request.synced, relative),
              trees.lookup(request.head, relative),
              folderState(request.folder, relative, remembered),
            ])
            const wasEntry =
              was === undefined ? undefined : flatEntry(relative, was)
            if (managedTreeEntriesEqual(wasEntry, owners)) return
            const mergedEntry =
              merged === undefined ? undefined : flatEntry(relative, merged)
            if (managedTreeEntriesEqual(owners, mergedEntry)) return
            if (!managedTreeEntriesEqual(wasEntry, mergedEntry))
              keptFromFolder.push(relative)
            edits.push({ path: relative, entry: owners })
          }),
        { concurrency: 16, discard: true },
      )
      const root = yield* trees.edit(request.head, edits)
      yield* linksChecked(
        root,
        edits.map((edit) => ({
          path: edit.path,
          before: undefined,
          after: edit.entry,
        })),
      )
      return { root, keptFromFolder: keptFromFolder.sort() }
    }).pipe(Effect.withSpan("managed.capture_folder.paths"))
  }
}

function treeLinksChecked(
  trees: ReturnType<typeof managedTrees>,
  root: string,
  changes: ReadonlyArray<ManagedTreeChange>,
) {
  return changes.some(
    (change) =>
      change.before?.kind === "symlink" || change.after?.kind === "symlink",
  )
    ? trees.flatten(root).pipe(Effect.flatMap(refuseEscapingLinks))
    : Effect.void
}

type VersionOnDiskRef = {
  readonly folderId: SpaceFolderVersionRef["folderId"]
  readonly versionId: string
  readonly providerRef: unknown
}

type SpareCopy = {
  readonly from: string
  readonly path: string
  readonly ready: Deferred.Deferred<boolean>
  cloning: boolean
}

type CopySpare = {
  readonly from: string
  readonly path: string
  readonly made: Deferred.Deferred<boolean>
}

type VersionTreeInput = {
  readonly trees: ReturnType<typeof managedTrees>
  readonly content: FolderContentStore
  readonly digestCrypto: Crypto.Crypto
  readonly background: Scope.Scope
  readonly lastOnDisk: Map<string, string>
  readonly building: Map<string, Deferred.Deferred<string, SpaceFolderError>>
  readonly spares: Map<string, SpareCopy>
  readonly activity: ProviderActivity
  readonly keeping: VersionTreeKeeping
  readonly stagingFolder: string
  readonly directory: string
  readonly version: VersionOnDiskRef
  readonly sealed: boolean
  readonly applies: (changed: number) => boolean
  readonly afterBuilt?: () => Effect.Effect<void, never, FileSystem | Path>
  readonly whole: (
    staging: string,
    root: string,
  ) => Effect.Effect<void, SpaceFolderError | PlatformError, FileSystem | Path>
}

function versionTreeOnDisk(input: VersionTreeInput) {
  return Effect.gen(function* () {
    const path = yield* Path
    const root = (yield* decodeRef(input.version.providerRef)).manifestAddress
    const target = path.join(input.directory, encodeURIComponent(root))
    const underway = input.building.get(target)
    if (underway !== undefined) {
      const shared = yield* Effect.exit(Deferred.await(underway))
      if (Exit.isSuccess(shared)) return shared.value
      if (!Cause.hasInterrupts(shared.cause))
        return yield* Effect.failCause(shared.cause)
    }
    const built = Deferred.makeUnsafe<string, SpaceFolderError>()
    input.building.set(target, built)
    return yield* builtVersionTree(input).pipe(
      Effect.onExit((exit) =>
        Effect.suspend(() => {
          if (input.building.get(target) === built)
            input.building.delete(target)
          return Deferred.done(built, exit)
        }),
      ),
    )
  })
}

function builtVersionTree(input: VersionTreeInput) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = (yield* decodeRef(input.version.providerRef)).manifestAddress
    const treeOf = (address: string) =>
      path.join(input.directory, encodeURIComponent(address))
    const target = treeOf(root)
    const inDirectory = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      input.keeping.permits.withPermit(input.directory, effect)
    const served = Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        input.keeping.served.set(target, now)
        input.lastOnDisk.set(input.directory, root)
      }),
    )
    if (
      yield* inDirectory(
        fileSystem
          .exists(target)
          .pipe(Effect.tap((present) => (present ? served : Effect.void))),
      )
    ) {
      yield* collectOldTrees(input)
      return yield* placedTree(target)
    }
    const built = {
      path: yield* newTreePlace(input.directory, input.digestCrypto),
    }
    input.keeping.unpublished.add(built.path)
    const previous = yield* inDirectory(
      Effect.gen(function* () {
        const remembered = input.lastOnDisk.get(input.directory)
        const found =
          remembered !== undefined &&
          (yield* fileSystem.exists(treeOf(remembered)))
            ? remembered
            : yield* nearestTreeOnDisk(input, root)
        if (found === undefined) return undefined
        readingTree(input.keeping, treeOf(found))
        return found
      }),
    )
    yield* Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const changes =
          previous === undefined ? [] : yield* input.trees.diff(previous, root)
        if (previous !== undefined && input.applies(changes.length)) {
          yield* treeLinksChecked(input.trees, root, changes)
          const spare = yield* spareCopyOf(input, previous)
          if (spare === null)
            yield* cloneCheckedWorkspaceDirectory({
              sourcePath: yield* placedTree(treeOf(previous)),
              targetPath: built.path,
              stagingFolder: input.stagingFolder,
              staged: true,
              folderEntries: input.trees.folderEntries(previous),
              readOnlyLinks: input.sealed,
            })
          else {
            input.keeping.unpublished.delete(built.path)
            built.path = spare
          }
          yield* applyManagedFileTreeChanges({
            content: input.content,
            folderId: input.version.folderId,
            root: built.path,
            changes,
            sealed: input.sealed,
          }).pipe(Effect.withSpan("managed.version_on_disk.changes"))
        } else yield* input.whole(built.path, root)
      }).pipe(
        Effect.onError(() => removeSealedTree(built.path).pipe(Effect.ignore)),
        Effect.ensuring(
          Effect.sync(() => {
            if (previous !== undefined)
              readTree(input.keeping, treeOf(previous))
          }),
        ),
      )
      const published = yield* inDirectory(
        publishTree(built.path, target).pipe(Effect.tap(served)),
      )
      if (!published) yield* removeSealedTree(built.path)
      else yield* wroteTree(input.keeping, input.directory, input.background)
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => input.keeping.unpublished.delete(built.path)),
      ),
    )
    yield* input.afterBuilt === undefined
      ? keepSpareCopy(input, root, target)
      : input.afterBuilt()
    yield* collectOldTrees(input)
    return yield* placedTree(target)
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SpaceFolderError
        ? cause
        : providerError(
            `Version ${input.version.versionId} of this folder could not be put on this computer.`,
            cause,
          ),
    ),
  )
}

function collectOldTrees(input: VersionTreeInput) {
  return Path.use((path) =>
    collectVersionTrees({
      background: input.background,
      keeping: input.keeping,
      activity: input.activity,
      digestCrypto: input.digestCrypto,
      stagingFolder: input.stagingFolder,
      directory: input.directory,
      kept: () => {
        const kept = new Set<string>(input.building.keys())
        const treeOf = (address: string) =>
          path.join(input.directory, encodeURIComponent(address))
        const newest = input.lastOnDisk.get(input.directory)
        if (newest !== undefined) kept.add(treeOf(newest))
        const spare = input.spares.get(input.directory)
        if (spare !== undefined) kept.add(treeOf(spare.from))
        return kept
      },
    }),
  )
}

function nearestTreeOnDisk(input: VersionTreeInput, root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const names = yield* fileSystem
      .readDirectory(input.directory)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const placed: Array<{ readonly address: string; readonly at: number }> = []
    for (const name of names) {
      if (!TREE_ON_DISK_NAME.test(name)) continue
      const address = decodeURIComponent(name)
      if (address === root) continue
      const info = yield* fileSystem
        .stat(path.join(input.directory, name))
        .pipe(Effect.option)
      if (Option.isNone(info) || info.value.type !== "Directory") continue
      const at = Math.max(
        ...[info.value.mtime, info.value.birthtime].map((time) =>
          Option.match(time, {
            onNone: () => 0,
            onSome: (date) => date.getTime(),
          }),
        ),
      )
      placed.push({ address, at })
    }
    let nearest:
      | { readonly address: string; readonly changes: number }
      | undefined
    for (const candidate of placed
      .toSorted((left, right) => right.at - left.at)
      .slice(0, TREES_ON_DISK_COMPARED)) {
      const changes = yield* input.trees
        .diff(candidate.address, root)
        .pipe(Effect.option)
      if (
        Option.isSome(changes) &&
        (nearest === undefined || changes.value.length < nearest.changes)
      )
        nearest = { address: candidate.address, changes: changes.value.length }
    }
    return nearest?.address
  })
}

function spareCopyOf(input: VersionTreeInput, previous: string) {
  return Effect.gen(function* () {
    const spare = input.spares.get(input.directory)
    if (spare === undefined || spare.from !== previous) return null
    input.spares.delete(input.directory)
    if (spare.cloning && (yield* Deferred.await(spare.ready))) return spare.path
    input.keeping.unpublished.delete(spare.path)
    return null
  })
}

function keepSpareCopy(input: VersionTreeInput, root: string, target: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    const entries = input.trees
      .folderEntries(root)
      .find((folderPath) => folderPath.path === "")?.entries
    const replaced = input.spares.get(input.directory)
    if (replaced?.from === root) return
    if (replaced !== undefined) {
      input.spares.delete(input.directory)
      yield* Deferred.await(replaced.ready).pipe(
        Effect.andThen(removeSealedTree(replaced.path)),
        Effect.ignore,
        Effect.ensuring(
          Effect.sync(() => input.keeping.unpublished.delete(replaced.path)),
        ),
        Effect.onInterrupt(() => removedWithinShutdown([replaced.path])),
        Effect.forkIn(input.background),
      )
    }
    if (entries === undefined || entries < SPARE_COPY_FROM_ENTRIES) return
    const spare: SpareCopy = {
      from: root,
      path: path.join(
        input.directory,
        TREES_FOLDER,
        yield* input.digestCrypto.randomUUIDv4,
      ),
      ready: Deferred.makeUnsafe<boolean>(),
      cloning: false,
    }
    yield* (yield* FileSystem).makeDirectory(path.dirname(spare.path), {
      recursive: true,
    })
    input.spares.set(input.directory, spare)
    input.keeping.unpublished.add(spare.path)
    yield* untilQuiet(
      input.activity,
      () => input.spares.get(input.directory) === spare,
    ).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          const sourcePath = yield* input.keeping.permits.withPermit(
            input.directory,
            Effect.gen(function* () {
              if (input.spares.get(input.directory) !== spare) return undefined
              if (!(yield* fileSystem.exists(target))) return undefined
              const placed = yield* placedTree(target)
              readingTree(input.keeping, target)
              return placed
            }),
          )
          if (sourcePath === undefined) return false
          spare.cloning = true
          return yield* cloneCheckedWorkspaceDirectory({
            sourcePath,
            targetPath: spare.path,
            stagingFolder: input.stagingFolder,
            staged: true,
            folderEntries: input.trees.folderEntries(root),
            readOnlyLinks: input.sealed,
          }).pipe(
            Effect.as(true),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : removeSealedTree(spare.path).pipe(
                    Effect.ignore,
                    Effect.as(false),
                  ),
            ),
            Effect.ensuring(Effect.sync(() => readTree(input.keeping, target))),
            Effect.withSpan("managed.version_on_disk.spare"),
          )
        }),
      ),
      Effect.flatMap((made) => Deferred.succeed(spare.ready, made)),
      Effect.onInterrupt(() =>
        removeSealedTree(spare.path).pipe(
          Effect.ignore,
          Effect.andThen(Deferred.succeed(spare.ready, false)),
        ),
      ),
      Effect.forkIn(input.background),
    )
  })
}

function untilQuiet(activity: ProviderActivity, wanted: () => boolean) {
  return Effect.gen(function* () {
    while (wanted()) {
      const since = (yield* Clock.currentTimeMillis) - activity.lastEnded
      if (activity.running === 0 && since >= SPARE_COPY_QUIET_MILLIS) return
      yield* Effect.sleep(
        Duration.millis(Math.max(SPARE_COPY_QUIET_MILLIS - since, 250)),
      )
    }
  })
}

function sealedManagedVersion(input: {
  readonly trees: ReturnType<typeof managedTrees>
  readonly content: FolderContentStore
  readonly digestCrypto: Crypto.Crypto
  readonly background: Scope.Scope
  readonly lastOnDisk: Map<string, string>
  readonly building: Map<string, Deferred.Deferred<string, SpaceFolderError>>
  readonly spares: Map<string, SpareCopy>
  readonly activity: ProviderActivity
  readonly keeping: VersionTreeKeeping
  readonly stagingFolder: string
  readonly custody: string
  readonly version: VersionOnDiskRef
}) {
  return Path.use((path) =>
    versionTreeOnDisk({
      ...input,
      directory: path.join(input.custody, "versions"),
      sealed: true,
      applies: () => true,
      whole: (staging, root) =>
        Effect.gen(function* () {
          yield* (yield* FileSystem).makeDirectory(staging, {
            recursive: true,
          })
          yield* materializeManagedFileTree({
            content: input.content,
            folderId: input.version.folderId,
            entries: yield* input.trees.flatten(root),
            targetRoot: staging,
          }).pipe(Effect.withSpan("managed.version_on_disk.materialize"))
          yield* sealTree(staging).pipe(
            Effect.withSpan("managed.version_on_disk.seal"),
          )
        }),
    }),
  )
}

export class NativeManagedFolderProvider extends Context.Service<
  NativeManagedFolderProvider,
  {
    readonly call: ReturnType<typeof makeNativeManagedFolderProvider>["call"]
    readonly holdViews: ReturnType<
      typeof makeNativeManagedFolderProvider
    >["holdViews"]
  }
>()("@outer/distro/NativeManagedFolderProvider") {}

export const nativeManagedFolderProviderLayer = (input: {
  readonly background: Scope.Scope
  readonly objects: ObjectStoreServiceApi
  readonly content: FolderContentStore
  readonly stagingFolder: string
}) =>
  Layer.effect(
    NativeManagedFolderProvider,
    Effect.gen(function* () {
      const digestCrypto = yield* Crypto.Crypto
      const streamingHash = yield* StreamingHash
      return NativeManagedFolderProvider.of(
        makeNativeManagedFolderProvider({
          background: input.background,
          objects: input.objects,
          content: input.content,
          stagingFolder: input.stagingFolder,
          digestCrypto,
          streamingHash,
        }),
      )
    }),
  )
