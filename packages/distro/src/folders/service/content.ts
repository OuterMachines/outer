import {
  beyondArrivalDeadline,
  FOLDER_STILL_ARRIVING_HERE,
  withinArrivalDeadline,
} from "#outer/folders/folder-arrival-deadline"
import { manifestAddressOf } from "#outer/folders/space-folder-files"
import { foldedFolderPath } from "@outer/services/sandbox"
import { makeOptionWords } from "#outer/folders/service/option-words"
import {
  makeContentCollection,
  makeContentGate,
  makeHeldContent,
} from "#outer/folders/content-collection"
import {
  type FolderLiveDiffChangeSet,
  type FolderSettlementChangeSet,
  type SpaceFolder,
  SpaceFolderArtifactIdSchema,
  SpaceFolderError,
  SpaceFolderIdSchema,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import type { FolderSettlementChangeSet as ProviderFolderSettlementChangeSet } from "@outer/services/folder-kind"
import type { ProtocolBoundaryValue } from "@outer/services/protocol"
import type {
  FolderKindOperationName,
  FolderKindOperationResponse,
  FolderKindProviderCall,
} from "#outer/folders/kind-registry"
import { decodeFolderKindResponse } from "#outer/folders/providers/builtin"
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Option,
  Predicate,
  PubSub,
  Schema,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { MANAGED_FILE_TREE_OBJECT_NAMESPACE } from "#outer/folders/managed-file-tree"
import { managedTrees } from "#outer/folders/managed-tree-objects"
import { NativeManagedProviderRefSchema } from "#outer/folders/native-managed-folder-provider"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  SqliteTransactionContext,
  withoutSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  WHOLE_STORE_LISTING_FROM,
  AUDITED_MANIFESTS_KEPT,
  CONTENT_WRITING_OPERATIONS,
  runtimeError,
} from "#outer/folders/service/shared"
import type { FolderRuntimeContextScope } from "#outer/folders/service/context"
import type { FolderTreeEdit } from "#outer/folders/folder-content-sources"
import type { FolderContentError } from "@outer/services/folder-content"

type PersistedChangeSet = {
  -readonly [Key in keyof Omit<
    FolderSettlementChangeSet,
    | "folderId"
    | "previousVersionRef"
    | "nextVersionRef"
    | "reviewRef"
    | "providerEvidence"
  >]: FolderSettlementChangeSet[Key]
}

const HELD_VERSIONS_FILE = "held-versions.json"
const HELD_CHECKS_AT_ONCE = 32

const HeldVersionsSchema = Schema.fromJsonString(
  Schema.Struct({
    held: Schema.Record(Schema.String, Schema.String),
    audited: Schema.Record(
      Schema.String,
      Schema.Struct({
        manifestAddress: Schema.String,
        bytes: Schema.Number.check(
          Schema.isInt(),
          Schema.isGreaterThanOrEqualTo(0),
        ),
      }),
    ),
  }),
)

export function makeFolderRuntimeContent(scope: FolderRuntimeContextScope) {
  return Effect.gen(function* () {
    const {
      input,
      repository,
      database,
      registry,
      fileSystem,
      path,
      background,
      nativeManagedProvider,
      contentSources,
      inSpacePlugins,
      contentFailure,
    } = scope

    const trees = managedTrees(input.objects)

    const completeTrees = new Set<string>()

    const custodyArrivals = yield* PubSub.unbounded<void>()

    const vouchedManifests = new Map<string, string>()

    const auditedManifests = new Map<string, number>()

    const auditedByFolder = new Map<string, string>()

    const copiedOnto = new Map<string, string>()

    let unfinishedRemovals = 0

    const heldVersionsPath = path.join(input.root, HELD_VERSIONS_FILE)
    const keptAcrossRestart = yield* fileSystem
      .readFileString(heldVersionsPath)
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(HeldVersionsSchema)),
        Effect.option,
      )
    yield* fileSystem
      .remove(heldVersionsPath, { force: true })
      .pipe(Effect.ignore)
    const stillStored = (manifestAddress: string) =>
      input.content.has(manifestAddress).pipe(Effect.orElseSucceed(() => false))
    if (Option.isSome(keptAcrossRestart)) {
      for (const [folderId, manifestAddress] of Object.entries(
        keptAcrossRestart.value.held,
      ))
        if (yield* stillStored(manifestAddress))
          vouchedManifests.set(folderId, manifestAddress)
      for (const [folderId, audited] of Object.entries(
        keptAcrossRestart.value.audited,
      ))
        if (yield* stillStored(audited.manifestAddress)) {
          auditedManifests.set(audited.manifestAddress, audited.bytes)
          auditedByFolder.set(folderId, audited.manifestAddress)
        }
    }
    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => {
        if (unfinishedRemovals > 0) return Effect.void
        const audited = Object.fromEntries(
          [...auditedByFolder].flatMap(([folderId, manifestAddress]) => {
            const bytes = auditedManifests.get(manifestAddress)
            return bytes === undefined
              ? []
              : [[folderId, { manifestAddress, bytes }] as const]
          }),
        )
        if (vouchedManifests.size === 0 && Object.keys(audited).length === 0)
          return Effect.void
        const staged = `${heldVersionsPath}.partial`
        return fileSystem
          .writeFileString(
            staged,
            JSON.stringify({
              held: Object.fromEntries(vouchedManifests),
              audited,
            }),
          )
          .pipe(
            Effect.andThen(fileSystem.rename(staged, heldVersionsPath)),
            Effect.ignore,
          )
      }),
    )

    const copyingManifests = new Map<
      string,
      {
        readonly spaceId: string
        readonly copying: Deferred.Deferred<void, SpaceFolderError>
      }
    >()

    const contentArriving = (spaceId: string) =>
      Effect.forEach(
        [...copyingManifests.values()].filter(
          (arriving) => arriving.spaceId === spaceId,
        ),
        (arriving) => Deferred.await(arriving.copying).pipe(Effect.ignore),
        { discard: true },
      )

    const contentGate = makeContentGate()
    const heldContent = makeHeldContent()

    const treesHere = new Set<string>()
    const reclaimedListeners = new Set<() => void>()
    const onReclaimed = (listener: () => void) => {
      reclaimedListeners.add(listener)
    }

    const contentCollection = makeContentCollection({
      objects: input.objects,
      trees,
      database,
      gate: contentGate,
      held: heldContent,
      background,
      removing: (removal) =>
        Effect.suspend(() => {
          unfinishedRemovals += 1
          return removal.pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => {
                if (Exit.isSuccess(exit)) unfinishedRemovals -= 1
              }),
            ),
          )
        }),
      reclaimed: (reachable) =>
        Effect.sync(() => {
          for (const address of completeTrees)
            if (!reachable.has(address)) completeTrees.delete(address)
          for (const address of treesHere)
            if (!reachable.has(address)) treesHere.delete(address)
          for (const [folderId, manifestAddress] of vouchedManifests)
            if (!reachable.has(manifestAddress))
              vouchedManifests.delete(folderId)
          for (const manifestAddress of auditedManifests.keys())
            if (!reachable.has(manifestAddress))
              auditedManifests.delete(manifestAddress)
          for (const [folderId, manifestAddress] of auditedByFolder)
            if (!reachable.has(manifestAddress))
              auditedByFolder.delete(folderId)
          for (const listener of reclaimedListeners) listener()
        }),
    })

    const folderCopies = makeKeyedPermits()

    const absentHere = (digests: ReadonlyArray<string>) =>
      digests.length < WHOLE_STORE_LISTING_FROM
        ? Effect.filter(
            digests,
            (digest) =>
              input.content.has(digest).pipe(
                Effect.map((held) => !held),
                Effect.mapError(contentFailure),
              ),
            { concurrency: HELD_CHECKS_AT_ONCE },
          )
        : input.objects
            .list({ namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE })
            .pipe(
              Effect.map((stored) => {
                const present = new Set<string>(stored)
                return digests.filter((digest) => !present.has(digest))
              }),
              Effect.mapError((cause) =>
                runtimeError(
                  "provider_unavailable",
                  "Folder content could not be listed.",
                  undefined,
                  cause,
                ),
              ),
            )

    const rebuildTree = (edit: FolderTreeEdit) =>
      trees.rebuilt(edit.baseDigest, edit.edits).pipe(
        Effect.map((address) => address === edit.contentDigest),
        Effect.orElseSucceed(() => false),
      )

    const copyManifestContent = (
      request: {
        readonly spaceId: string
        readonly folderId: SpaceFolder["folderId"]
        readonly manifestAddress: string
        readonly preferPairId: string | null
      },
      neededElsewhere?: SpaceFolderError,
    ) =>
      Effect.gen(function* () {
        if (
          Option.isNone(contentSources) ||
          completeTrees.has(request.manifestAddress)
        )
          return yield* Effect.void
        const open =
          neededElsewhere === undefined
            ? yield* Effect.cached(
                contentSources.value.open({
                  ...request,
                  into: { ...input.content, rebuildTree },
                }),
              )
            : Effect.fail(neededElsewhere)
        const arrivedSince = (
          heldManifest: string,
          delivered: ReadonlySet<string>,
        ) =>
          Effect.gen(function* () {
            const arrived = yield* trees
              .difference(heldManifest, request.manifestAddress)
              .pipe(Effect.option)
            if (
              Option.isNone(arrived) ||
              (yield* absentHere(
                [...arrived.value.trees, ...arrived.value.files].filter(
                  (digest) => !delivered.has(digest),
                ),
              )).length > 0
            )
              return false
            for (const address of arrived.value.trees)
              completeTrees.add(address)
            vouchedManifests.set(request.folderId, request.manifestAddress)
            copiedOnto.set(request.manifestAddress, heldManifest)
            for (const oldest of copiedOnto.keys()) {
              if (copiedOnto.size <= AUDITED_MANIFESTS_KEPT) break
              copiedOnto.delete(oldest)
            }
            yield* PubSub.publish(custodyArrivals, undefined)
            return true
          })
        const heldManifest = vouchedManifests.get(request.folderId)
        if (heldManifest !== undefined) {
          if (yield* arrivedSince(heldManifest, new Set()))
            return yield* Effect.void
          const delivered = yield* open.pipe(
            Effect.flatMap((session) => session.difference(heldManifest)),
          )
          if (
            Option.isSome(delivered) &&
            (yield* arrivedSince(heldManifest, delivered.value))
          )
            return yield* Effect.void
        }
        const fetch = (
          objects: ReadonlyArray<{
            readonly contentDigest: string
            readonly byteLength: number | null
          }>,
        ) =>
          objects.length === 0
            ? Effect.void
            : open.pipe(Effect.flatMap((session) => session.fetch(objects)))
        const missing = (
          objects: ReadonlyArray<{
            readonly contentDigest: string
            readonly byteLength: number | null
          }>,
        ) =>
          absentHere(objects.map((object) => object.contentDigest)).pipe(
            Effect.map((absent) => {
              const wanted = new Set(absent)
              return objects.filter((object) =>
                wanted.has(object.contentDigest),
              )
            }),
          )
        const reached: Array<string> = []
        let level = [request.manifestAddress]
        while (level.length > 0) {
          yield* fetch(
            yield* missing(
              level.map((address) => ({
                contentDigest: address,
                byteLength: null,
              })),
            ),
          )
          const read = yield* Effect.forEach(level, trees.read)
          const files = new Map<string, number>()
          for (const tree of read)
            for (const entry of tree.entries)
              if (entry.kind === "file")
                files.set(entry.blobAddress, entry.byteLength)
          yield* fetch(
            yield* missing(
              [...files].map(([contentDigest, byteLength]) => ({
                contentDigest,
                byteLength,
              })),
            ),
          )
          reached.push(...level)
          level = [
            ...new Set(
              read.flatMap((tree) =>
                tree.entries.flatMap((entry) =>
                  entry.kind === "directory" && !completeTrees.has(entry.tree)
                    ? [entry.tree]
                    : [],
                ),
              ),
            ),
          ]
        }
        for (const address of reached) completeTrees.add(address)
        vouchedManifests.set(request.folderId, request.manifestAddress)
        return yield* PubSub.publish(custodyArrivals, undefined).pipe(
          Effect.asVoid,
        )
      })

    const manifestBytesHere = (manifestAddress: string, folderId?: string) =>
      Effect.gen(function* () {
        const known = auditedManifests.get(manifestAddress)
        if (known !== undefined) return known
        const listed = yield* input.content.has(manifestAddress).pipe(
          Effect.mapError(contentFailure),
          Effect.flatMap((held) =>
            held
              ? trees.objectsOf(manifestAddress).pipe(Effect.option)
              : Effect.succeed(Option.none()),
          ),
        )
        const auditedBefore =
          folderId === undefined ? undefined : auditedByFolder.get(folderId)
        const since =
          auditedBefore !== undefined && auditedManifests.has(auditedBefore)
            ? auditedBefore
            : undefined
        const proven =
          since !== undefined && copiedOnto.get(manifestAddress) === since
        copiedOnto.delete(manifestAddress)
        const arrived =
          since !== undefined && !proven
            ? yield* trees
                .difference(since, manifestAddress)
                .pipe(Effect.option)
            : Option.none()
        const digests = Option.isNone(listed)
          ? null
          : proven
            ? []
            : Option.isSome(arrived)
              ? [...arrived.value.trees, ...arrived.value.files]
              : [...listed.value.trees, ...listed.value.files.keys()]
        const held =
          digests !== null && (yield* absentHere(digests)).length === 0
        if (!held || Option.isNone(listed)) {
          completeTrees.clear()
          treesHere.clear()
          vouchedManifests.clear()
          auditedByFolder.clear()
          return null
        }
        const bytes = [...listed.value.files.values()].reduce(
          (total, byteLength) => total + byteLength,
          0,
        )
        auditedManifests.set(manifestAddress, bytes)
        if (folderId !== undefined)
          auditedByFolder.set(folderId, manifestAddress)
        for (const oldest of auditedManifests.keys()) {
          if (auditedManifests.size <= AUDITED_MANIFESTS_KEPT) break
          auditedManifests.delete(oldest)
        }
        return bytes
      })

    const manifestHeldHere = (manifestAddress: string, folderId: string) =>
      Effect.gen(function* () {
        if (
          completeTrees.has(manifestAddress) ||
          auditedManifests.has(manifestAddress)
        )
          return true
        if (
          copyingManifests.has(manifestAddress) ||
          !(yield* input.content
            .has(manifestAddress)
            .pipe(Effect.mapError(contentFailure)))
        )
          return false
        return (yield* manifestBytesHere(manifestAddress, folderId)) !== null
      })

    const ensureManifestContent = (request: {
      readonly spaceId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly manifestAddress: string
      readonly preferPairId: string | null
    }): Effect.Effect<void, SpaceFolderError> =>
      Effect.gen(function* () {
        if (
          Option.isNone(contentSources) ||
          completeTrees.has(request.manifestAddress)
        )
          return yield* Effect.void
        if (Option.isSome(yield* SqliteTransactionContext))
          return yield* ensureManifestContentWithinTransaction(request)
        const stillArriving = () =>
          runtimeError(
            "provider_unavailable",
            FOLDER_STILL_ARRIVING_HERE,
            request.folderId,
          )
        const known = copyingManifests.get(request.manifestAddress)
        if (known !== undefined)
          return yield* withinArrivalDeadline(
            Deferred.await(known.copying),
            stillArriving,
          )
        const copying = yield* Deferred.make<void, SpaceFolderError>()
        copyingManifests.set(request.manifestAddress, {
          spaceId: request.spaceId,
          copying,
        })
        yield* folderCopies
          .withPermit(
            request.folderId,
            contentGate.writing(copyManifestContent(request)),
          )
          .pipe(
            Effect.tap(() =>
              manifestBytesHere(request.manifestAddress, request.folderId).pipe(
                Effect.flatMap((bytes) =>
                  bytes === null ? ensureManifestContent(request) : Effect.void,
                ),
                Effect.ignore,
                Effect.forkIn(background),
              ),
            ),
            Effect.exit,
            Effect.tap((outcome) =>
              Effect.sync(() =>
                copyingManifests.delete(request.manifestAddress),
              ).pipe(Effect.andThen(Deferred.done(copying, outcome))),
            ),
            Effect.forkIn(background),
            beyondArrivalDeadline,
            Effect.updateContext((context: Context.Context<never>) =>
              withoutSqliteTransaction(context, database),
            ),
          )
        return yield* withinArrivalDeadline(
          Deferred.await(copying),
          stillArriving,
        )
      })

    const ensureManifestContentWithinTransaction = (request: {
      readonly spaceId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly manifestAddress: string
      readonly preferPairId: string | null
    }): Effect.Effect<void, SpaceFolderError> =>
      Effect.gen(function* () {
        const copiedLater = runtimeError(
          "provider_unavailable",
          "This version's content is not all on this computer yet, and an open transaction never waits for it while it holds the database: the copy goes on outside the transaction, and the work can be tried again once it ends.",
          request.folderId,
        )
        const here = copyingManifests.has(request.manifestAddress)
          ? Option.none<void>()
          : yield* contentGate
              .writingIfAvailable(copyManifestContent(request, copiedLater))
              .pipe(
                Effect.catchIf(
                  (cause) => cause === copiedLater,
                  () => Effect.succeedNone,
                ),
              )
        if (Option.isSome(here)) return yield* Effect.void
        yield* ensureManifestContent(request).pipe(
          Effect.ignore,
          Effect.forkIn(background),
          beyondArrivalDeadline,
          Effect.updateContext((context: Context.Context<never>) =>
            withoutSqliteTransaction(context, database),
          ),
        )
        return yield* Effect.fail(copiedLater)
      })

    const ensureSpaceFolderContent = (version: SpaceFolderVersion) =>
      Effect.gen(function* () {
        const address = manifestAddressOf(version)
        if (Option.isNone(address) || completeTrees.has(address.value)) return
        const seat = yield* repository.folderHead(version.ref.folderId)
        yield* ensureManifestContent({
          spaceId: seat.spaceId,
          folderId: version.ref.folderId,
          manifestAddress: address.value,
          preferPairId: null,
        })
      })

    type ManifestRequest = {
      readonly spaceId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly manifestAddress: string
      readonly preferPairId: string | null
    }

    const asFolderError = (cause: SpaceFolderError | FolderContentError) =>
      cause instanceof SpaceFolderError ? cause : contentFailure(cause)

    const bringObjects = (
      request: ManifestRequest,
      objects: ReadonlyArray<{
        readonly contentDigest: string
        readonly byteLength: number | null
      }>,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(contentSources) || objects.length === 0) return
        const absent = new Set(
          yield* absentHere(objects.map((object) => object.contentDigest)),
        )
        const wanted = objects.filter((object) =>
          absent.has(object.contentDigest),
        )
        if (wanted.length === 0) return
        const session = yield* contentSources.value.open({
          ...request,
          into: { ...input.content, rebuildTree },
        })
        yield* contentGate.writing(session.fetch(wanted))
        yield* PubSub.publish(custodyArrivals, undefined)
      })

    const bringSubtree = (request: ManifestRequest, top: string) =>
      Effect.gen(function* () {
        const seen = new Set<string>()
        let level = [top]
        while (level.length > 0) {
          yield* bringObjects(
            request,
            level.map((address) => ({
              contentDigest: address,
              byteLength: null,
            })),
          )
          const read = yield* Effect.forEach(level, trees.read)
          for (const address of level) seen.add(address)
          yield* bringObjects(
            request,
            read.flatMap((tree) =>
              tree.entries.flatMap((entry) =>
                entry.kind === "file"
                  ? [
                      {
                        contentDigest: entry.blobAddress,
                        byteLength: entry.byteLength,
                      },
                    ]
                  : [],
              ),
            ),
          )
          level = [
            ...new Set(
              read.flatMap((tree) =>
                tree.entries.flatMap((entry) =>
                  entry.kind === "directory" &&
                  !seen.has(entry.tree) &&
                  !completeTrees.has(entry.tree)
                    ? [entry.tree]
                    : [],
                ),
              ),
            ),
          ]
        }
      })

    const ensureManifestTrees = (
      request: ManifestRequest,
    ): Effect.Effect<void, SpaceFolderError> =>
      Effect.gen(function* () {
        if (
          Option.isNone(contentSources) ||
          completeTrees.has(request.manifestAddress) ||
          treesHere.has(request.manifestAddress)
        )
          return
        if (Option.isSome(yield* SqliteTransactionContext)) {
          yield* ensureManifestContent(request)
          return
        }
        const seen = new Set<string>()
        let level = [request.manifestAddress]
        while (level.length > 0) {
          yield* bringObjects(
            request,
            level.map((address) => ({
              contentDigest: address,
              byteLength: null,
            })),
          )
          const read = yield* Effect.forEach(level, trees.read)
          for (const address of level) seen.add(address)
          level = [
            ...new Set(
              read.flatMap((tree) =>
                tree.entries.flatMap((entry) =>
                  entry.kind === "directory" &&
                  !seen.has(entry.tree) &&
                  !completeTrees.has(entry.tree) &&
                  !treesHere.has(entry.tree)
                    ? [entry.tree]
                    : [],
                ),
              ),
            ),
          ]
        }
        treesHere.add(request.manifestAddress)
        for (const oldest of treesHere) {
          if (treesHere.size <= AUDITED_MANIFESTS_KEPT) break
          treesHere.delete(oldest)
        }
      }).pipe(Effect.mapError(asFolderError))

    const ensureManifestPaths = (
      request: ManifestRequest & { readonly paths: ReadonlyArray<string> },
    ): Effect.Effect<void, SpaceFolderError> =>
      Effect.gen(function* () {
        if (
          Option.isNone(contentSources) ||
          completeTrees.has(request.manifestAddress)
        )
          return
        if (Option.isSome(yield* SqliteTransactionContext)) {
          yield* ensureManifestContent(request)
          return
        }
        for (const wanted of request.paths) {
          const segments = wanted.split("/").filter((part) => part.length > 0)
          let tree = request.manifestAddress
          let reached = true
          for (const name of segments) {
            yield* bringObjects(request, [
              { contentDigest: tree, byteLength: null },
            ])
            const entry = (yield* trees.read(tree)).entries.find(
              (candidate) => candidate.name === name,
            )
            if (entry === undefined || entry.kind === "file") {
              if (entry?.kind === "file")
                yield* bringObjects(request, [
                  {
                    contentDigest: entry.blobAddress,
                    byteLength: entry.byteLength,
                  },
                ])
              reached = false
              break
            }
            if (entry.kind !== "directory") {
              reached = false
              break
            }
            tree = entry.tree
          }
          if (reached) yield* bringSubtree(request, tree)
        }
      }).pipe(Effect.mapError(asFolderError))

    const versionRequest = (version: SpaceFolderVersion) =>
      Effect.gen(function* () {
        const address = manifestAddressOf(version)
        if (Option.isNone(address)) return Option.none<ManifestRequest>()
        const seat = yield* repository.folderHead(version.ref.folderId)
        return Option.some<ManifestRequest>({
          spaceId: seat.spaceId,
          folderId: version.ref.folderId,
          manifestAddress: address.value,
          preferPairId: null,
        })
      })

    const committedDirectory = (version: SpaceFolderVersion, prefix: string) =>
      Effect.gen(function* () {
        const request = yield* versionRequest(version)
        if (Option.isNone(request)) return undefined
        const directory = (address: string) =>
          bringObjects(request.value, [
            { contentDigest: address, byteLength: null },
          ]).pipe(Effect.andThen(trees.read(address)))
        let tree = yield* directory(request.value.manifestAddress)
        if (prefix !== "") {
          for (const name of prefix.split("/")) {
            const folded = foldedFolderPath(name)
            const matches = tree.entries.filter(
              (entry) => foldedFolderPath(entry.name) === folded,
            )
            const child = matches[0]
            if (
              matches.length !== 1 ||
              child?.kind !== "directory" ||
              child.name !== name
            )
              return undefined
            tree = yield* directory(child.tree)
          }
        }
        return tree.entries
      }).pipe(Effect.mapError(asFolderError))

    const ensureVersionTrees = (version: SpaceFolderVersion) =>
      versionRequest(version).pipe(
        Effect.flatMap((request) =>
          Option.isNone(request)
            ? Effect.void
            : ensureManifestTrees(request.value),
        ),
      )

    const ensureVersionPaths = (
      version: SpaceFolderVersion,
      paths: ReadonlyArray<string>,
    ) =>
      versionRequest(version).pipe(
        Effect.flatMap((request) =>
          Option.isNone(request)
            ? Effect.void
            : ensureManifestPaths({ ...request.value, paths }),
        ),
      )

    const ensureVersionBlob = (
      version: SpaceFolderVersion,
      digest: string,
      byteLength: number | null = null,
    ) =>
      versionRequest(version).pipe(
        Effect.flatMap((request) =>
          Option.isNone(request) ||
          completeTrees.has(request.value.manifestAddress)
            ? Effect.void
            : bringObjects(request.value, [
                { contentDigest: digest, byteLength },
              ]).pipe(Effect.mapError(asFolderError)),
        ),
      )

    const decodeNativeRef = Schema.decodeUnknownOption(
      NativeManagedProviderRefSchema,
    )

    const decodeBuiltVersion = Schema.decodeUnknownOption(
      Schema.Struct({
        version: Schema.Struct({ providerRef: NativeManagedProviderRefSchema }),
      }),
    )

    const nativeManifestAddresses = (
      value: ProtocolBoundaryValue,
    ): ReadonlyArray<string> =>
      Predicate.isObject(value)
        ? [
            ...Option.toArray(decodeNativeRef(value)).map(
              (ref) => ref.manifestAddress,
            ),
            ...Object.values(value).flatMap(nativeManifestAddresses),
          ]
        : []

    const decodeProviderContext = Schema.decodeUnknownOption(
      Schema.Struct({
        context: Schema.Struct({ folderId: SpaceFolderIdSchema }),
      }),
    )

    const providerFolderId = (payload: ProtocolBoundaryValue) =>
      Option.getOrNull(decodeProviderContext(payload))?.context.folderId ?? null

    const ensureProviderContent = <Op extends FolderKindOperationName>(
      providerCall: FolderKindProviderCall<Op>,
    ) =>
      Effect.gen(function* () {
        const folderId = providerFolderId(providerCall.payload)
        if (folderId === null) return
        for (const manifestAddress of new Set(
          nativeManifestAddresses(providerCall.payload),
        ))
          yield* ensureManifestContent({
            spaceId: providerCall.spaceId,
            folderId,
            manifestAddress,
            preferPairId: null,
          })
      })

    const inProviderWords = makeOptionWords({ checkOptions: registry.call })

    const callProviderUngated = <Op extends FolderKindOperationName>(
      providerCall: FolderKindProviderCall<Op>,
    ): Effect.Effect<FolderKindOperationResponse<Op>, SpaceFolderError> =>
      registry.resolve(providerCall.kindId).pipe(
        Effect.flatMap((entry) =>
          entry.source.kind !== "native"
            ? inProviderWords(
                providerCall,
                `${providerCall.kindId}\0${entry.metadata.providerArtifactFingerprint}`,
              ).pipe(
                Effect.flatMap((rewritten) => registry.call(rewritten)),
                Effect.withSpan(`folder_provider.${providerCall.operation}`),
              )
            : ensureProviderContent(providerCall).pipe(
                Effect.withSpan("folder_provider.content"),
                Effect.andThen(
                  nativeManagedProvider(providerCall).pipe(
                    Effect.withSpan(
                      `folder_provider.${providerCall.operation}`,
                    ),
                    Effect.tap((response) =>
                      Effect.sync(() => {
                        const built = decodeBuiltVersion(response)
                        if (Option.isNone(built)) return
                        const { manifestAddress } =
                          built.value.version.providerRef
                        completeTrees.add(manifestAddress)
                        const folderId = providerFolderId(providerCall.payload)
                        if (folderId !== null)
                          vouchedManifests.set(folderId, manifestAddress)
                      }),
                    ),
                    Effect.flatMap((raw) =>
                      decodeFolderKindResponse(
                        providerCall.operation,
                        raw,
                      ).pipe(
                        Effect.mapError((cause) =>
                          runtimeError(
                            "provider_unavailable",
                            `Native Folder provider ${providerCall.operation} response failed validation.`,
                            providerFolderId(providerCall.payload) ?? undefined,
                            cause,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                Effect.provideService(FileSystem, fileSystem),
                Effect.provideService(Path, path),
              ),
        ),
        inSpacePlugins(providerCall.spaceId),
      )

    const callProvider = <Op extends FolderKindOperationName>(
      providerCall: FolderKindProviderCall<Op>,
    ): Effect.Effect<FolderKindOperationResponse<Op>, SpaceFolderError> =>
      CONTENT_WRITING_OPERATIONS.has(providerCall.operation)
        ? contentGate.writing(callProviderUngated(providerCall))
        : callProviderUngated(providerCall)

    const stripProviderDiffContent = (
      changeSet: ProviderFolderSettlementChangeSet,
    ): FolderLiveDiffChangeSet => {
      const { fullDiffContent: _fullDiffContent, ...summary } = changeSet
      return {
        ...summary,
        textDiffs: changeSet.textDiffs.map((textDiff) => {
          const { fullDiffContent: _content, ...publicDiff } = textDiff
          return textDiff.disposition === "oversized"
            ? {
                ...publicDiff,
                beforeText: null,
                afterText: null,
                unifiedDiff: null,
              }
            : publicDiff
        }),
      }
    }

    const persistProviderDiffArtifacts = (
      changeSet: ProviderFolderSettlementChangeSet,
      folderId: SpaceFolder["folderId"],
      custody?: string,
    ) =>
      Effect.gen(function* () {
        const persistedTextDiff = (
          textDiff: ProviderFolderSettlementChangeSet["textDiffs"][number],
        ) =>
          Effect.gen(function* () {
            const artifactId =
              textDiff.fullDiffArtifactId ??
              (textDiff.fullDiffContent
                ? Schema.decodeUnknownSync(SpaceFolderArtifactIdSchema)(
                    (yield* input.objects.put({
                      namespace: "space_folder_diffs",
                      content: textDiff.fullDiffContent,
                      mediaType: "text/x-diff; charset=utf-8",
                    })).contentAddress,
                  )
                : null)
            if (textDiff.disposition === "oversized" && artifactId === null) {
              return yield* Effect.fail(
                runtimeError(
                  "provider_unavailable",
                  `Folder provider omitted the full diff artifact for oversized path ${textDiff.path}.`,
                  folderId,
                ),
              )
            }
            const { fullDiffContent: _content, ...publicDiff } = textDiff
            return textDiff.disposition === "oversized"
              ? {
                  ...publicDiff,
                  beforeText: null,
                  afterText: null,
                  unifiedDiff: null,
                  fullDiffArtifactId: artifactId,
                }
              : { ...publicDiff, fullDiffArtifactId: artifactId }
          })
        const textDiffs = yield* Effect.forEach(
          changeSet.textDiffs,
          persistedTextDiff,
          { concurrency: 4 },
        )
        const history =
          changeSet.history === undefined
            ? undefined
            : {
                ...changeSet.history,
                earlierOnlyTextDiffs: yield* Effect.forEach(
                  changeSet.history.earlierOnlyTextDiffs,
                  persistedTextDiff,
                  { concurrency: 4 },
                ),
              }
        const fullDiffArtifactId =
          changeSet.fullDiffArtifactId ??
          (changeSet.fullDiffContent
            ? Schema.decodeUnknownSync(SpaceFolderArtifactIdSchema)(
                (yield* input.objects.put({
                  namespace: "space_folder_diffs",
                  content: changeSet.fullDiffContent,
                  mediaType: "text/x-diff; charset=utf-8",
                })).contentAddress,
              )
            : null)
        const pathListArtifactIds =
          changeSet.pathListFiles === undefined || custody === undefined
            ? undefined
            : yield* Effect.forEach(changeSet.pathListFiles, (file) =>
                fileSystem.readFileString(path.join(custody, file)).pipe(
                  Effect.flatMap((content) =>
                    input.objects.put({
                      namespace: "space_folder_diffs",
                      content,
                      mediaType: "application/json",
                    }),
                  ),
                  Effect.map((stored) =>
                    Schema.decodeUnknownSync(SpaceFolderArtifactIdSchema)(
                      stored.contentAddress,
                    ),
                  ),
                ),
              ).pipe(Effect.orElseSucceed(() => undefined))
        const persisted: PersistedChangeSet = {
          changes: changeSet.changes,
          textDiffs,
          truncated: changeSet.truncated,
          fullDiffArtifactId,
        }
        if (history !== undefined) persisted.history = history
        if (changeSet.pathCount !== undefined)
          persisted.pathCount = changeSet.pathCount
        if (pathListArtifactIds !== undefined)
          persisted.pathListArtifactIds = pathListArtifactIds
        return persisted
      })
    return {
      ...scope,
      trees,
      completeTrees,
      custodyArrivals,
      vouchedManifests,
      auditedManifests,
      copyingManifests,
      contentArriving,
      contentGate,
      heldContent,
      contentCollection,
      onReclaimed,
      folderCopies,
      copyManifestContent,
      manifestBytesHere,
      manifestHeldHere,
      ensureManifestContent,
      ensureSpaceFolderContent,
      ensureManifestPaths,
      committedDirectory,
      ensureVersionTrees,
      ensureVersionPaths,
      ensureVersionBlob,
      decodeNativeRef,
      decodeBuiltVersion,
      nativeManifestAddresses,
      decodeProviderContext,
      providerFolderId,
      ensureProviderContent,
      callProviderUngated,
      callProvider,
      stripProviderDiffContent,
      persistProviderDiffArtifacts,
    }
  })
}

export type FolderRuntimeContentScope = Effect.Success<
  ReturnType<typeof makeFolderRuntimeContent>
>
