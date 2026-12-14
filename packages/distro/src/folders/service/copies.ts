import {
  underUnlandedDirectory,
  withUnlandedCopyEntries,
  withoutAccountCopyEntries,
} from "#outer/folders/account-copy-materialization"
import { makeCopyBases } from "#outer/folders/service/copy-bases"
import {
  COPY_EDIT_LOCK_WITHIN,
  processCopyOnEditLocks,
} from "#outer/folders/copy-on-edit/first-edit"
import type { PlaceSparePrewarmRead } from "@outer/services/place"
import { canonicalJson } from "@outer/utils/canonical-json"
import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import { stopWarming } from "#outer/folders/copy-on-edit/warm-copy"
import { manifestAddressOf } from "#outer/folders/space-folder-files"
import {
  makeTaskFolders,
  TASK_ACCOUNT_BASE,
  TASK_OUTER,
} from "#outer/folders/copy-on-edit/task-folder"
import { and, eq, isNull } from "drizzle-orm"
import { outerPairedComputers } from "#outer/database/identity-auth-schema"
import {
  type EditCopy,
  liveCopiesOf,
  liveCopy,
} from "#outer/folders/copy-on-edit/copies"
import {
  applyPlaceCopyChanges,
  rememberedFolders,
} from "#outer/folders/copy-on-edit/place-copies"
import { makeOwnerFolders } from "#outer/folders/owner-folder"
import { captureRemoteFolder as captureFolderOnPeer } from "#outer/folders/peer-folder-capture"
import { fileDigestsOf } from "#outer/folders/content-collection"
import { makeVersionCustody } from "#outer/folders/version-custody"
import { JobFolderDecision } from "#outer/folders/folder-merge-authority"
import { SEALED_VERSION_PREFIX } from "#outer/folders/task-version-changes"
import {
  FOLDER_SETTLEMENT_MAX_CHANGED_PATHS,
  FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES,
  type SealFolderEditCopyResponseSchema,
} from "@outer/services/folder-kind"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  decodeSpaceFolderVersion,
  type FolderSettlementChangeSet,
  SPACE_FOLDER_VERSION_SCHEMA_VERSION,
  type SpaceFolder,
  SpaceFolderError,
  SpaceFolderIdSchema,
  type SpaceFolderReceiptId,
  SpaceFolderReceiptIdSchema,
  type SpaceFolderVersion,
  type SpaceFolderVersionId,
  SpaceFolderVersionIdSchema,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  objectStoreFolderContent,
  FOLDER_BUNDLE_NAMESPACE,
} from "@outer/services/folder-content"
import {
  captureFolderTreeEntries,
  folderLogicalWorkspaceFromEntries,
} from "@outer/services/sandbox"
import {
  Cause,
  Duration,
  Effect,
  Fiber,
  Option,
  PubSub,
  Ref,
  Schema,
  Scope,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import {
  checkedCopyRoot,
  HELD_ASIDE,
} from "@outer/services/folder-kind/copy-tree"
import { heldAsideOfCopy } from "#outer/folders/copy-on-edit/held-aside"
import { Path } from "effect/Path"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import { ignoredBelow } from "#outer/folders/managed-ignored-paths"
import { isPrewarmTask } from "#outer/folders/folder-bases"
import {
  type CommitsInFolder,
  commitsMade,
  commitsOrSealedBefore,
  sealedCommits,
} from "#outer/commits/commits-made"
import {
  runtimeError,
  contentFailureCode,
  mapRuntimeFailure,
  folderVersionId,
  folderCustodyId,
  providerContext,
  mountGrant,
  assertProviderAttestation,
  providerLacksOperation,
} from "#outer/folders/service/shared"
import type {
  HeldPathBase,
  SealedTaskCopy,
  SpaceFolderRuntimeServiceApi,
} from "#outer/folders/service"
import type { FolderRuntimeKindsScope } from "#outer/folders/service/kinds"
import * as Crypto from "@outer/utils/crypto"

const PREWARM_CHECKOUTS_KEPT = 16
const HOSTED_CHECKOUTS_KEPT = 16
const PREWARM_STAGING_RESERVE_BYTES = 1_073_741_824
const EDIT_COPY_NOTES_AT_ONCE = 4
const EDIT_COPY_NOTES_WITHIN = "5 seconds"

export function makeFolderRuntimeCopies(scope: FolderRuntimeKindsScope) {
  return Effect.gen(function* () {
    const {
      input,
      digestCrypto,
      repository,
      database,
      registry,
      fileSystem,
      path,
      background,
      stagingFolder,
      localComputer,
      folderMergePlumbing,
      contentSources,
      inSpacePlugins,
      custodyArrivals,
      manifestHeldHere,
      ensureManifestContent,
      callProvider,
      persistProviderDiffArtifacts,
      custodyPath,
      workspaceRootForComputer,
      register,
      contentGate,
      heldContent,
      holdNativeViews,
    } = scope

    const namedVersion = (request: {
      readonly folderId: string
      readonly versionId: string
    }) =>
      Effect.gen(function* () {
        const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
          request.folderId,
        )
        const actor = yield* repository.ownerForFolder(folderId)
        const version = yield* repository.getVersion(
          actor,
          yield* Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(
            request.versionId,
          ),
        )
        return { folderId, manifest: manifestAddressOf(version) }
      })

    const versionHereBy = (
      request: {
        readonly spaceId: string
        readonly folderId: string
        readonly versionId: string
        readonly preferPairId: string | null
      },
      custody: typeof versionCustody.ensureVersionCustody,
    ) =>
      Effect.gen(function* () {
        const { folderId, manifest } = yield* namedVersion(request)
        return yield* Option.isSome(manifest)
          ? ensureManifestContent({
              spaceId: request.spaceId,
              folderId,
              manifestAddress: manifest.value,
              preferPairId: request.preferPairId,
            })
          : custody({ ...request, folderId })
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : runtimeError(
                "provider_unavailable",
                "The Folder version named to bring here is not exact.",
                undefined,
                cause,
              ),
        ),
      )

    const ensureVersionHere = (request: {
      readonly spaceId: string
      readonly folderId: string
      readonly versionId: string
      readonly preferPairId: string | null
    }) => versionHereBy(request, versionCustody.ensureVersionCustody)

    const versionOnThisComputer: SpaceFolderRuntimeServiceApi["versionOnThisComputer"] =
      (request) =>
        Effect.gen(function* () {
          if (yield* versionCustody.holdsVersion(request)) return true
          const { folderId, manifest } = yield* namedVersion(request)
          return Option.isSome(manifest)
            ? yield* manifestHeldHere(manifest.value, folderId)
            : yield* versionCustody.versionHeldHere(request)
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof SpaceFolderError
              ? cause
              : runtimeError(
                  "provider_unavailable",
                  "Whether this computer holds the Folder version could not be read.",
                  undefined,
                  cause,
                ),
          ),
        )

    const inTaskFolder = (taskId: string, ...segments: Array<string>) =>
      taskFolders
        .folderOf(taskId)
        .pipe(Effect.map((folderPath) => path.join(folderPath, ...segments)))

    const inPrivateFolder = (taskId: string, ...segments: Array<string>) =>
      taskFolders
        .privateFolderOf(taskId)
        .pipe(Effect.map((folderPath) => path.join(folderPath, ...segments)))

    const taskAccountBasePath = (input: {
      readonly taskId: string
      readonly folderId: string
    }) =>
      inPrivateFolder(
        input.taskId,
        TASK_ACCOUNT_BASE,
        encodeURIComponent(input.folderId),
      )

    const taskCommits = (asked: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
    }) =>
      Ref.get(folderMergePlumbing).pipe(
        Effect.flatMap((plumbing) => plumbing.taskCommits(asked)),
      )

    const ownerFolders = makeOwnerFolders({
      ownerCommits: (folder) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) => plumbing.ownerCommits(folder)),
        ),
      writingContent: contentGate.writing,
      computerId: localComputer.computerId,
      background,
      repository,
      fileSystem,
      kindsInSpace: (spaceId) => registry.list().pipe(inSpacePlugins(spaceId)),
      database,
      callProvider,
      custodyPath,
      mountGrant,
      providerContext,
      register,
      versionId: folderVersionId,
      pin: (folder) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) => plumbing.ownerFolderPin(folder)),
          Effect.mapError(
            (cause) =>
              new SpaceFolderError({
                code: "provider_unavailable",
                message: `Where the owner's folder takes merges could not be read: ${cause.message}`,
                folderId: folder.folderId,
                cause,
              }),
          ),
        ),
      closePin: (folder, pin) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) => plumbing.closeOwnerFolderPin(pin)),
          Effect.mapError(
            (cause) =>
              new SpaceFolderError({
                code: "provider_unavailable",
                message: `The question where the owner's folder takes merges could not be closed: ${cause.message}`,
                folderId: folder.folderId,
                cause,
              }),
          ),
        ),
      askPin: (input) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) => plumbing.askOwnerFolderPin(input)),
          Effect.mapError(
            (cause) =>
              new SpaceFolderError({
                code: "provider_unavailable",
                message: `The person could not be asked where the owner's folder takes merges: ${cause.message}`,
                folderId: input.folder.folderId,
                cause,
              }),
          ),
        ),
    })

    const pairedHere = database.db
      .select({ pairId: outerPairedComputers.pairId })
      .from(outerPairedComputers)
      .where(
        and(
          eq(outerPairedComputers.status, "active"),
          isNull(outerPairedComputers.revokedAt),
        ),
      )
      .limit(1)
      .all()
      .pipe(
        Effect.map((pairs) => pairs.length > 0),
        Effect.orElseSucceed(() => true),
      )

    const captureRemoteFolder = (folderId: SpaceFolder["folderId"]) =>
      captureFolderOnPeer(
        {
          folders: repository,
          localComputer: scope.localComputerIdentity,
          database,
          pairings: scope.pairings,
          availability: scope.availability,
          computerKey: scope.computerKey,
          folderOnThisComputer: ownerFolders.folderOnThisComputer,
          background,
        },
        folderId,
      )

    const taskFolders = makeTaskFolders({
      workspaceRoot: workspaceRootForComputer,
      computer: localComputer,
      repository,
      database,
      fileSystem,
      path,
      digestCrypto,
      callProvider,
      custodyPath,
      mountGrant,
      providerContext,
      folderOnThisComputer: ownerFolders.folderOnThisComputer,
      captureHeldFolder: (folderId) =>
        ownerFolders.syncFolderById(folderId).pipe(Effect.asVoid),
      captureRemoteFolder,
      taskCommits,
      versionHere: (version) =>
        pairedHere.pipe(
          Effect.flatMap((paired) =>
            paired
              ? ensureVersionHere({ ...version, preferPairId: null })
              : Effect.void,
          ),
        ),
      background,
    })
    yield* holdNativeViews(taskFolders.viewsInUse, taskFolders.viewReleases)

    const SEALED_PATHS_KEPT = 1024

    const sealedPaths = new Map<string, ReadonlyArray<string>>()

    const changeSetBetween = (input: {
      readonly folder: SpaceFolder
      readonly before: SpaceFolderVersionRef
      readonly after: SpaceFolderVersionRef
      readonly copy: string | null
    }) =>
      callProvider({
        kindId: input.folder.kindId,
        spaceId: input.folder.spaceId,
        operation: "readChangeSet",
        payload: {
          context: providerContext(input.folder),
          custody: mountGrant(custodyPath(input.folder), "read_write"),
          ...(input.copy === null
            ? {}
            : { copy: mountGrant(input.copy, "read_only") }),
          before: input.before,
          after: input.after,
          maxPaths: FOLDER_SETTLEMENT_MAX_CHANGED_PATHS,
          maxBytes: FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES,
        },
      }).pipe(
        Effect.flatMap((read) =>
          persistProviderDiffArtifacts(
            read.changeSet,
            input.folder.folderId,
            custodyPath(input.folder),
          ),
        ),
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : runtimeError(
                "provider_unavailable",
                "What changed between the two versions could not be read.",
                input.folder.folderId,
                cause,
              ),
        ),
        Effect.withSpan("folder_merge.read_change_set"),
      )

    const SEAL_COMMIT_DETAILS: ReadonlySet<string> = new Set([
      "commitSha",
      "commitId",
    ])
    const sealedWith = (
      details: SpaceFolderVersionRef["providerAttestation"]["details"],
    ) =>
      canonicalJson(
        Object.fromEntries(
          Object.entries(details).filter(
            ([key]) => !SEAL_COMMIT_DETAILS.has(key),
          ),
        ),
      )

    const sealedSame = (input: {
      readonly actor: OwnerPrincipalRef
      readonly folder: SpaceFolder
      readonly copy: EditCopy
      readonly next: Pick<
        SpaceFolderVersionRef,
        "providerRef" | "providerRefDigest" | "providerAttestation"
      >
    }) =>
      Effect.gen(function* () {
        if (input.copy.sealedVersionId === null) return Option.none()
        const earlier = yield* repository.getVersion(
          input.actor,
          yield* Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(
            input.copy.sealedVersionId,
          ),
        )
        if (
          earlier.parentVersionRef?.versionId !==
          input.copy.base.version.versionId
        )
          return Option.none()
        if (
          sealedWith(earlier.ref.providerAttestation.details) !==
          sealedWith(input.next.providerAttestation.details)
        )
          return Option.none()
        if (earlier.ref.providerRefDigest === input.next.providerRefDigest)
          return Option.some(earlier)
        const differs = yield* callProvider({
          kindId: input.folder.kindId,
          spaceId: input.folder.spaceId,
          operation: "readChangeSet",
          payload: {
            context: providerContext(input.folder),
            custody: mountGrant(custodyPath(input.folder), "read_write"),
            before: earlier.ref,
            after: { ...earlier.ref, ...input.next },
            maxPaths: 1,
            maxBytes: FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES,
            history: false,
          },
        }).pipe(Effect.map((read) => read.changeSet.changes.length > 0))
        return differs ? Option.none() : Option.some(earlier)
      }).pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "Whether a Task's copy changed since it was sealed could not be read, so it is sealed again.",
            { copyId: input.copy.copyId, cause },
          ).pipe(Effect.as(Option.none<SpaceFolderVersion>())),
        ),
      )
    const recordSeal = (input: {
      readonly commits: CommitsInFolder
      readonly actor: OwnerPrincipalRef
      readonly taskId: string
      readonly folder: SpaceFolder
      readonly copyId: string
      readonly copyPath: string | null
      readonly parent: SpaceFolderVersionRef
      readonly versionId: SpaceFolderVersionRef["versionId"]
      readonly settlementReceiptId: SpaceFolderReceiptId
      readonly at: string
      readonly sealed: Schema.Schema.Type<
        typeof SealFolderEditCopyResponseSchema
      >
      readonly leftOut?: ReadonlyArray<string>
      readonly heldBases?: ReadonlyArray<HeldPathBase>
      readonly sameAs?: EditCopy | null
    }) =>
      Effect.gen(function* () {
        const { at, copyPath, folder, sealed, settlementReceiptId, versionId } =
          input
        const { folderId } = folder
        const unchanged: SealedTaskCopy = {
          copyId: input.copyId,
          folderId,
          computerId: localComputer.computerId,
          baseVersionId: input.parent.versionId,
          sealedVersionId: null,
          changeSet: null,
        }
        if (!sealed.changed) return unchanged
        const leftOut = input.leftOut ?? []
        const heldBases = input.heldBases ?? []
        const details = { ...sealed.version.attestation.details }
        if (leftOut.length > 0) details.leftOut = [...leftOut]
        if (heldBases.length > 0)
          details.heldBases = heldBases.map((held) => ({
            path: held.path,
            versionId: held.versionId,
          }))
        const attestation =
          leftOut.length === 0 && heldBases.length === 0
            ? sealed.version.attestation
            : { ...sealed.version.attestation, details }
        if (input.sameAs !== undefined && input.sameAs !== null) {
          const same = yield* sealedSame({
            actor: input.actor,
            folder,
            copy: input.sameAs,
            next: {
              providerRef: sealed.version.providerRef,
              providerRefDigest: sealed.version.providerRefDigest,
              providerAttestation: attestation,
            },
          })
          if (Option.isSome(same)) {
            const kept: SealedTaskCopy = {
              ...unchanged,
              sealedVersionId: same.value.ref.versionId,
            }
            return kept
          }
        }
        yield* assertProviderAttestation({
          folder,
          attestation: sealed.version.attestation,
        })
        const version = decodeSpaceFolderVersion({
          schemaVersion: SPACE_FOLDER_VERSION_SCHEMA_VERSION,
          ref: {
            folderId,
            versionId,
            ordinal: input.parent.ordinal + 1,
            folderGeneration: folder.generation,
            descriptorSchemaVersion: folder.descriptorSchemaVersion,
            providerProtocolVersion: folder.providerProtocolVersion,
            providerArtifactFingerprint: folder.providerArtifactFingerprint,
            providerRefFormatVersion: folder.providerRefFormatVersion,
            providerRefDigest: sealed.version.providerRefDigest,
            providerAttestation: {
              ...attestation,
              details: {
                ...attestation.details,
                ...sealedCommits(input.commits),
              },
            },
            kindId: folder.kindId,
            providerRef: sealed.version.providerRef,
          },
          state: "available",
          parentVersionRef: input.parent,
          producerTaskRef: { kind: "task", taskId: input.taskId },
          settlementReceiptId,
          restoredFromVersionRef: null,
          createdAt: at,
        })
        yield* repository
          .recordSealedVersion(input.actor, {
            taskId: input.taskId,
            copyId: input.copyId,
            version,
          })
          .pipe(Effect.withSpan("copy_on_edit.record_sealed"))
        const changedPaths =
          sealed.changeSet === null
            ? sealed.paths
            : sealed.changeSet.truncated
              ? undefined
              : sealed.changeSet.changes.map((change) => change.path)
        if (changedPaths !== undefined) sealedPaths.set(versionId, changedPaths)
        for (const [oldest] of sealedPaths) {
          if (sealedPaths.size <= SEALED_PATHS_KEPT) break
          sealedPaths.delete(oldest)
        }
        const settled = (
          durable: Omit<
            FolderSettlementChangeSet,
            | "folderId"
            | "previousVersionRef"
            | "nextVersionRef"
            | "reviewRef"
            | "providerEvidence"
          >,
        ): FolderSettlementChangeSet => ({
          folderId,
          previousVersionRef: input.parent,
          nextVersionRef: version.ref,
          ...durable,
          reviewRef: null,
          providerEvidence: { copyId: input.copyId },
        })
        const copyHere =
          copyPath === null
            ? Effect.succeed(null)
            : fileSystem.exists(copyPath).pipe(
                Effect.orElseSucceed(() => false),
                Effect.map((present) => (present ? copyPath : null)),
              )
        const changed: SealedTaskCopy =
          sealed.changeSet === null
            ? {
                ...unchanged,
                sealedVersionId: versionId,
                readChangeSet: copyHere.pipe(
                  Effect.flatMap((copy) =>
                    changeSetBetween({
                      folder,
                      before: input.parent,
                      after: version.ref,
                      copy,
                    }),
                  ),
                  Effect.map(settled),
                ),
              }
            : {
                ...unchanged,
                sealedVersionId: versionId,
                changeSet: settled(
                  yield* persistProviderDiffArtifacts(
                    sealed.changeSet,
                    folderId,
                  ).pipe(Effect.withSpan("copy_on_edit.persist_diffs")),
                ),
              }
        return changed
      })

    const sealIdentity = digestCrypto.randomUUIDv4.pipe(
      Effect.map((identity) => ({
        versionId: Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
          `${SEALED_VERSION_PREFIX}${identity}`,
        ),
        settlementReceiptId: Schema.decodeUnknownSync(
          SpaceFolderReceiptIdSchema,
        )(`receipt:sealed:${identity}`),
        at: new Date().toISOString(),
      })),
    )

    const commitTaskFiles: SpaceFolderRuntimeServiceApi["commitTaskFiles"] = (
      actor,
      request,
    ) =>
      contentGate.writing(
        Effect.gen(function* () {
          const folderId = request.parent.folderId
          const folder = yield* repository.getTaskRegisteredFolder(
            actor,
            request.taskId,
            folderId,
          )
          if (yield* pairedHere)
            yield* Effect.forEach(
              new Set([request.base.versionId, request.parent.versionId]),
              (versionId) =>
                ensureVersionHere({
                  spaceId: folder.spaceId,
                  folderId,
                  versionId,
                  preferPairId: null,
                }),
              { discard: true },
            )
          const {
            at,
            settlementReceiptId,
            versionId: generated,
          } = yield* sealIdentity
          const job = yield* Effect.serviceOption(JobFolderDecision)
          const versionId = Option.isSome(job) ? job.value.versionId : generated
          const commits = commitsOrSealedBefore(
            yield* taskCommits({
              taskId: request.taskId,
              folderId,
            }),
            { ref: request.parent },
          )
          const made = commitsMade(commits)
          const sealed = yield* callProvider({
            kindId: folder.kindId,
            spaceId: folder.spaceId,
            operation: "commitFiles",
            payload: {
              ...(made === undefined
                ? {}
                : { committer: made.committer, author: made.author }),
              context: providerContext(folder),
              custody: mountGrant(custodyPath(folder), "read_write"),
              base: request.base,
              parent: request.parent,
              parentBaseVersion:
                request.parentProvider ?? request.parent.providerRef,
              changes: mountGrant(request.files, "read_only"),
              written: request.written,
              removed: request.removed,
              taskRef: { kind: "task", taskId: request.taskId },
              title: request.title,
              versionId,
              settlementReceiptId,
              maxPaths: FOLDER_SETTLEMENT_MAX_CHANGED_PATHS,
              maxBytes: FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES,
              occurredAt: at,
            },
          }).pipe(
            Effect.mapError((cause) =>
              providerLacksOperation(cause, "commitFiles")
                ? runtimeError(
                    "kind_unavailable",
                    `The plugin that keeps ${folder.displayName} cannot commit files without a checkout. Update the plugin, or check ${folder.displayName} out and change the files there.`,
                    folderId,
                    cause,
                  )
                : mapRuntimeFailure(
                    cause,
                    "The Folder's provider did not commit the files.",
                    folderId,
                  ),
            ),
            Effect.withSpan("copy_on_edit.commit_files", {
              attributes: {
                written: request.written.length,
                removed: request.removed.length,
              },
            }),
          )
          return yield* recordSeal({
            actor,
            commits,
            taskId: request.taskId,
            folder,
            copyId: request.copyId,
            copyPath: null,
            parent: request.parent,
            versionId,
            leftOut: request.leftOut ?? [],
            heldBases: request.heldBases ?? [],
            settlementReceiptId,
            at,
            sealed,
          })
        }).pipe(
          Effect.mapError((cause) =>
            mapRuntimeFailure(
              cause,
              "The Task's files could not be committed.",
            ),
          ),
        ),
      )

    const copyBases = makeCopyBases({
      ...scope,
      taskCommits,
      ensureVersionHere: (request) =>
        ensureVersionHere(request).pipe(Effect.asVoid),
    })

    const sealOnDiskCopy = (
      actor: OwnerPrincipalRef,
      taskId: string,
      title: string,
      given: EditCopy,
      mergeFollows = false,
      unlessSealedSame = false,
    ) =>
      contentGate.writing(
        Effect.gen(function* () {
          const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
            given.folderId,
          )
          const folder = yield* repository.getTaskRegisteredFolder(
            actor,
            taskId,
            folderId,
          )
          const aside = yield* heldAsideOfCopy({
            heldAside: path.join(
              workspaceRootForComputer(localComputer.computerId),
              HELD_ASIDE,
            ),
            copy: given,
          }).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
            Effect.provideService(Crypto.Crypto, digestCrypto),
            Effect.provideService(SqliteGatewayDatabase, database),
          )
          const commitsRead = yield* Effect.forkChild(
            taskCommits({ taskId, folderId }),
          )
          const copyAt = yield* checkedCopyRoot({
            heldAside: path.join(
              workspaceRootForComputer(localComputer.computerId),
              HELD_ASIDE,
            ),
            copyRoot: given.path,
            taskFolder: yield* taskFolders.folderOf(given.taskId),
          }).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
          )
          if (copyAt === null)
            return yield* new SpaceFolderError({
              code: "confinement_conflict",
              message: `The Task's copy is not where Outer made it, at ${given.path}: it or a folder on the way to it was replaced by a symbolic link, so the copy is not sealed. Put the folder back where it was.`,
              folderId,
            })
          if (aside.why !== null)
            return yield* new SpaceFolderError({
              code: "confinement_conflict",
              message: `${aside.why}, so the copy is not sealed: it would read the folders held aside as deleted. Outer tries to put them back again at the copy's next checkout or seal.`,
              folderId,
            })
          const copy = yield* copyBases.copyOnItsCommits(aside.copy, folder)
          const leftOut = copy.base.leftOut ?? []
          const folderPath = yield* ownerFolders.folderOnThisComputer(folderId)
          const { at, settlementReceiptId, versionId } = yield* sealIdentity
          const base = copy.base.version
          const read = yield* Fiber.join(commitsRead)
          const commits =
            read.committer !== null || copy.sealedVersionId === null
              ? read
              : commitsOrSealedBefore(
                  read,
                  yield* Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(
                    copy.sealedVersionId,
                  ).pipe(
                    Effect.flatMap((sealedId) =>
                      repository.getVersion(actor, sealedId),
                    ),
                    Effect.option,
                    Effect.map(Option.getOrUndefined),
                  ),
                )
          const sealing = {
            ...commitsMade(commits),
            context: providerContext(folder),
            custody: mountGrant(custodyPath(folder), "read_write"),
            copy: mountGrant(copy.path, "read_write"),
            copiedAt: copy.createdAt,
            base,
            baseVersion: copy.base.provider,
            taskRef: { kind: "task" as const, taskId },
            title,
            versionId,
            settlementReceiptId,
            leaveOut: [ACCOUNT_COPY_DIRECTORY],
            ...(leftOut.length === 0 ? {} : { leftOutOfCheckout: leftOut }),
            maxPaths: FOLDER_SETTLEMENT_MAX_CHANGED_PATHS,
            maxBytes: FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES,
            occurredAt: at,
          }
          const payload =
            folderPath === null
              ? sealing
              : mergeFollows
                ? {
                    ...sealing,
                    folder: mountGrant(folderPath, "read_write"),
                    mergeFollows,
                  }
                : { ...sealing, folder: mountGrant(folderPath, "read_write") }
          yield* stopWarming(copy.path)
          const sealed = yield* callProvider({
            kindId: folder.kindId,
            spaceId: folder.spaceId,
            operation: "seal",
            payload,
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof SpaceFolderError
                ? cause
                : runtimeError(
                    "provider_unavailable",
                    "The Folder's provider did not seal the Task's edit copy.",
                    folderId,
                    cause,
                  ),
            ),
            Effect.withSpan("copy_on_edit.seal"),
          )
          return yield* recordSeal({
            actor,
            commits,
            taskId,
            folder,
            copyId: copy.copyId,
            copyPath: copy.path,
            parent: base,
            versionId,
            leftOut,
            sameAs: unlessSealedSame ? copy : null,
            settlementReceiptId,
            at,
            sealed,
          })
        }),
      )

    const heldTaskCopies = (input: {
      readonly taskId: string
      readonly which: "all" | "unsealed"
      readonly withheld: ReadonlyArray<string>
      readonly folderIds?: ReadonlyArray<string>
    }) =>
      liveCopiesOf(input.taskId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError((cause) =>
          runtimeError(
            "provider_unavailable",
            "The Task's edit copies could not be read.",
            undefined,
            cause,
          ),
        ),
        Effect.map((held) =>
          held.filter(
            (copy) =>
              copy.scope === "task" &&
              copy.computerId === localComputer.computerId &&
              !input.withheld.includes(copy.copyId) &&
              (input.folderIds?.includes(copy.folderId) ?? true) &&
              (input.which === "all" || copy.sealedAt === null),
          ),
        ),
      )

    const editCopyNotes: SpaceFolderRuntimeServiceApi["editCopyNotes"] = (
      taskId,
    ) =>
      liveCopiesOf(taskId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.flatMap((held) =>
          Effect.forEach(
            held.filter((copy) => copy.computerId === localComputer.computerId),
            (copy) =>
              Effect.gen(function* () {
                const folderId = yield* Schema.decodeUnknownEffect(
                  SpaceFolderIdSchema,
                )(copy.folderId)
                const folder = yield* repository.get(
                  yield* repository.ownerForFolder(folderId),
                  folderId,
                )
                const read = yield* callProvider({
                  kindId: folder.kindId,
                  spaceId: folder.spaceId,
                  operation: "readEditCopyNotes",
                  payload: {
                    context: providerContext(folder),
                    custody: mountGrant(custodyPath(folder), "read_write"),
                    copy: mountGrant(copy.path, "read_write"),
                  },
                })
                return read.notes
              }).pipe(Effect.orElseSucceed(() => [])),
            { concurrency: EDIT_COPY_NOTES_AT_ONCE },
          ),
        ),
        Effect.map((notes) => notes.flat()),
        Effect.timeoutOption(EDIT_COPY_NOTES_WITHIN),
        Effect.map(Option.getOrElse(() => [])),
        Effect.orElseSucceed(() => []),
      )

    const sealTaskCopies: SpaceFolderRuntimeServiceApi["sealTaskCopies"] = (
      actor,
      input,
    ) =>
      heldTaskCopies(input).pipe(
        Effect.flatMap((held) =>
          Effect.forEach(
            held,
            (copy) =>
              processCopyOnEditLocks
                .oneAtATimeWithin(
                  [copy.taskId, copy.folderId].join("\u0000"),
                  COPY_EDIT_LOCK_WITHIN,
                  Effect.gen(function* () {
                    const now = (yield* heldTaskCopies(input)).find(
                      (held) => held.copyId === copy.copyId,
                    )
                    if (now === undefined)
                      return yield* new SpaceFolderError({
                        code: "workspace_generation_stale",
                        message: `The Task's copy of ${copy.folderId} was sealed or retired while this merge waited for it, so it was not sealed again.`,
                      })
                    return yield* sealOnDiskCopy(
                      actor,
                      input.taskId,
                      input.title,
                      now,
                      input.mergeFollows === true,
                    )
                  }),
                )
                .pipe(
                  Effect.flatMap(
                    Option.match({
                      onNone: () =>
                        Effect.logWarning(
                          "Sealing a Task's edit copy waited too long for another change to that copy to finish.",
                          {
                            taskId: copy.taskId,
                            folderId: copy.folderId,
                            copyId: copy.copyId,
                            waitedMs: Duration.toMillis(COPY_EDIT_LOCK_WITHIN),
                          },
                        ).pipe(
                          Effect.andThen(
                            Effect.fail(
                              new SpaceFolderError({
                                code: "folder_writer_unavailable",
                                message: `Another change to this Task's copy of ${copy.folderId} is still running, so it could not be sealed right now. Try again in a moment.`,
                              }),
                            ),
                          ),
                        ),
                      onSome: Effect.succeed,
                    }),
                  ),
                ),
            { concurrency: 1 },
          ),
        ),
        Effect.mapError((cause) =>
          mapRuntimeFailure(
            cause,
            "The Task's edit copies could not be sealed.",
          ),
        ),
      )

    const bundles = yield* objectStoreFolderContent(
      input.objects,
      FOLDER_BUNDLE_NAMESPACE,
    ).pipe(Effect.provide(nodeStreamingHashLayer))

    const versionCustody = makeVersionCustody({
      repository,
      database: scope.database,
      leadContent: input.content,
      resolveKind: (folder) =>
        registry.resolve(folder.kindId).pipe(inSpacePlugins(folder.spaceId)),
      callProvider,
      custodyPath,
      custodyId: (folder) => folderCustodyId(folder.folderId),
      mountGrant,
      providerContext,
      bundles,
      collectBundles: (live) =>
        input.objects
          .collectGarbage({ namespace: FOLDER_BUNDLE_NAMESPACE, live })
          .pipe(Effect.asVoid),
      sources: Option.getOrNull(contentSources),
      background,
      arrived: (request) =>
        PubSub.publish(custodyArrivals, undefined).pipe(
          Effect.andThen(pairedHere),
          Effect.flatMap((paired) =>
            paired
              ? Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
                  request.folderId,
                ).pipe(
                  Effect.flatMap((folderId) =>
                    taskFolders.readViewAhead({
                      folderId,
                      versionId: request.versionId,
                    }),
                  ),
                )
              : Effect.void,
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logInfo(
                  "The read view of a Folder version that arrived on this computer was not built yet; the next read builds it.",
                  { folderId: request.folderId, cause: Cause.pretty(cause) },
                ),
          ),
          Effect.forkIn(background),
          Effect.asVoid,
        ),
      fileSystem,
      path,
    })

    const rememberedFolder = rememberedFolders(input.content.hold)

    const stagedUnlanded = (
      place: (
        staged: string,
      ) => Effect.Effect<void, { readonly message: string }>,
    ) =>
      Effect.gen(function* () {
        const staged = path.join(
          stagingFolder,
          yield* digestCrypto.randomUUIDv4,
        )
        return yield* place(staged).pipe(
          Effect.andThen(fileSystem.exists(staged)),
          Effect.flatMap((present) =>
            present
              ? captureFolderTreeEntries({
                  root: staged,
                  content: input.content,
                  writableModes: true,
                })
              : Effect.succeed([]),
          ),
          Effect.ensuring(removeSealedTree(staged).pipe(Effect.ignore)),
        )
      })

    const copyVersionTree = yield* Ref.make<CopyVersionTree>(() =>
      Effect.succeed(Option.none()),
    )

    const trackedIn = (
      tree: Effect.Effect<Option.Option<string>>,
      relative: string,
    ) =>
      tree.pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(false),
            onSome: (root) => {
              const at = path.join(root, relative)
              return fileSystem.readLink(at).pipe(
                Effect.as(true),
                Effect.catch(() => fileSystem.exists(at)),
                Effect.orElseSucceed(() => false),
              )
            },
          }),
        ),
      )

    const ignoredForPlaceCapture = (
      root: string,
      versionTree: Effect.Effect<Option.Option<string>>,
    ) => {
      const ignored = ignoredBelow(root)
      return (relative: string, directory: boolean) =>
        relative === TASK_OUTER || relative.startsWith(`${TASK_OUTER}/`)
          ? Effect.succeed(false)
          : ignored(relative, directory).pipe(
              Effect.flatMap((skipped) =>
                skipped
                  ? trackedIn(versionTree, relative).pipe(
                      Effect.map((tracked) => !tracked),
                    )
                  : Effect.succeed(false),
              ),
            )
    }

    const copyIntoPlace: SpaceFolderRuntimeServiceApi["copyIntoPlace"] = (
      held,
    ) =>
      Effect.gen(function* () {
        if (held.folder === null)
          return yield* folderLogicalWorkspaceFromEntries({
            logicalTarget: held.logicalTarget,
            entries: [],
          })
        const plumbing = yield* Ref.get(folderMergePlumbing)
        const treeScope = yield* Scope.Scope
        const versionTree = yield* Effect.cached(
          (yield* Ref.get(copyVersionTree))({
            taskId: held.taskId,
            folderId: held.folderId,
          }).pipe(Effect.provideService(Scope.Scope, treeScope)),
        )
        const captured = yield* captureFolderTreeEntries({
          root: held.folder,
          content: input.content,
          writableModes: true,
          remembered: rememberedFolder(held.folder),
          ignored: ignoredForPlaceCapture(held.folder, versionTree),
        }).pipe(Effect.withSpan("copy_on_edit.place.capture"))
        const prewarm = yield* isPrewarmTask(database, held.taskId)
        const accountFiles = prewarm
          ? []
          : held.ownCopy
            ? captured.flatMap((entry) =>
                entry.path.startsWith(`${ACCOUNT_COPY_DIRECTORY}/`)
                  ? [
                      {
                        ...entry,
                        path: entry.path.slice(
                          ACCOUNT_COPY_DIRECTORY.length + 1,
                        ),
                      },
                    ]
                  : [],
              )
            : yield* stagedUnlanded((base) =>
                plumbing.accountCopy({
                  taskId: held.taskId,
                  folderId: held.folderId,
                  copy: null,
                  base,
                }),
              )
        const inputs = yield* withoutAccountCopyEntries(
          yield* folderLogicalWorkspaceFromEntries({
            logicalTarget: held.logicalTarget,
            entries: captured,
          }),
        )
        if (accountFiles.length === 0) return inputs
        return yield* withUnlandedCopyEntries({
          materializations: inputs,
          under: [{ directory: ACCOUNT_COPY_DIRECTORY, entries: accountFiles }],
        })
      }).pipe(
        Effect.scoped,
        Effect.tap((inputs) =>
          heldContent.holdFor(held.taskId, fileDigestsOf(inputs)),
        ),
        contentGate.writing,
        Effect.provideService(Crypto.Crypto, digestCrypto),
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : runtimeError(
                contentFailureCode(cause),
                `The Task's copy could not be copied into its place: ${cause.message}`,
                held.folderId,
                cause,
              ),
        ),
      )

    const taskCopyListing: SpaceFolderRuntimeServiceApi["taskCopyListing"] = (
      asked,
    ) =>
      liveCopy({
        taskId: asked.taskId,
        folderId: asked.folderId,
        attemptId: null,
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError((cause) =>
          runtimeError(
            "provider_unavailable",
            "The Task's copy could not be found to read what changed in it.",
            asked.folderId,
            cause,
          ),
        ),
        Effect.flatMap((copy) =>
          copy === null || copy.computerId !== localComputer.computerId
            ? Effect.succeed(null)
            : copyIntoPlace({
                taskId: asked.taskId,
                folderId: asked.folderId,
                folder: copy.path,
                logicalTarget: asked.logicalTarget,
                ownCopy: true,
              }),
        ),
      )

    const checkoutReads = (setting: {
      readonly holder: (folderId: string) => string
      readonly kept: number
      readonly span: string
    }) => {
      const remembered = new Map<
        string,
        { readonly versionId: string; readonly read: PlaceSparePrewarmRead }
      >()
      const remember = (
        folderId: string,
        versionId: string,
        read: PlaceSparePrewarmRead,
      ) =>
        Effect.gen(function* () {
          remembered.delete(folderId)
          remembered.set(folderId, { versionId, read })
          const outgrown = [...remembered.keys()].slice(
            0,
            Math.max(0, remembered.size - setting.kept),
          )
          for (const oldest of outgrown) {
            remembered.delete(oldest)
            yield* heldContent.releaseFor(setting.holder(oldest))
          }
        })
      const contentsOf: SpaceFolderRuntimeServiceApi["checkoutContents"] = (
        actor,
        folderId,
      ) =>
        Effect.gen(function* () {
          const version = yield* taskFolders.checkoutVersionOf(actor, folderId)
          const known = remembered.get(folderId)
          if (known?.versionId === version.versionId) {
            yield* remember(folderId, version.versionId, known.read)
            yield* Effect.annotateCurrentSpan({ prewarmRemembered: true })
            return known.read
          }
          const read = yield* taskFolders.withCheckoutCopy(
            actor,
            folderId,
            {
              version,
              requiredBytes:
                2 * (known?.read.workingBytes ?? 0) +
                PREWARM_STAGING_RESERVE_BYTES,
            },
            (copy) =>
              Effect.scoped(
                Effect.gen(function* () {
                  const treeScope = yield* Scope.Scope
                  const versionTree = yield* Effect.cached(
                    (yield* Ref.get(copyVersionTree))({
                      folderId,
                      versionId: version.versionId,
                    }).pipe(Effect.provideService(Scope.Scope, treeScope)),
                  )
                  return yield* captureFolderTreeEntries({
                    root: copy,
                    content: input.content,
                    writableModes: true,
                    ignored: ignoredForPlaceCapture(copy, versionTree),
                  })
                }),
              ).pipe(
                Effect.withSpan("copy_on_edit.prewarm.capture"),
                Effect.map((entries) => {
                  const contents = new Map<string, number>()
                  let workingBytes = 0
                  for (const entry of entries)
                    if (
                      entry.kind === "file" &&
                      entry.byteLength > 0 &&
                      !underUnlandedDirectory(entry.path)
                    ) {
                      contents.set(entry.contentDigest, entry.byteLength)
                      workingBytes += entry.byteLength
                    }
                  return {
                    contents: [...contents].map(
                      ([contentDigest, byteLength]) => ({
                        contentDigest,
                        byteLength,
                      }),
                    ),
                    workingBytes,
                  } satisfies PlaceSparePrewarmRead
                }),
                Effect.tap((captured) =>
                  heldContent.releaseFor(setting.holder(folderId)).pipe(
                    Effect.andThen(
                      heldContent.holdFor(
                        setting.holder(folderId),
                        captured.contents.map(
                          (content) => content.contentDigest,
                        ),
                      ),
                    ),
                  ),
                ),
                contentGate.writing,
                Effect.provideService(Crypto.Crypto, digestCrypto),
                Effect.provideService(FileSystem, fileSystem),
                Effect.provideService(Path, path),
                Effect.mapError((cause) =>
                  runtimeError(
                    contentFailureCode(cause),
                    `The Folder's checkout could not be read: ${cause.message}`,
                    folderId,
                    cause,
                  ),
                ),
              ),
          )
          yield* remember(folderId, version.versionId, read)
          return read
        }).pipe(Effect.withSpan(setting.span))
      return contentsOf
    }

    const checkoutContents = checkoutReads({
      holder: (folderId) => `prewarm:${folderId}`,
      kept: PREWARM_CHECKOUTS_KEPT,
      span: "copy_on_edit.prewarm.read",
    })

    const hostedCheckoutContents = checkoutReads({
      holder: (folderId) => `hosted-fill:${folderId}`,
      kept: HOSTED_CHECKOUTS_KEPT,
      span: "copy_on_edit.hosted_fill.read",
    })

    const copyBackFromPlace: SpaceFolderRuntimeServiceApi["copyBackFromPlace"] =
      (returned) =>
        Effect.gen(function* () {
          const copy = yield* liveCopy({
            taskId: returned.taskId,
            folderId: returned.folderId,
            attemptId: null,
          }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
          if (copy === null || copy.computerId !== localComputer.computerId)
            return yield* new SpaceFolderError({
              code: "binding_missing",
              message: `Task ${returned.taskId} holds no copy of Folder ${returned.folderId} on this computer to take back what its place changed.`,
            })
          return yield* applyPlaceCopyChanges({
            root: copy.path,
            changes: returned.changes,
            content: input.content,
          }).pipe(
            Effect.withSpan("copy_on_edit.place.return", {
              attributes: {
                removed: returned.changes.removed.length,
                changed: returned.changes.changed.length,
              },
            }),
          )
        }).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.mapError((cause) =>
            cause instanceof SpaceFolderError
              ? cause
              : runtimeError(
                  contentFailureCode(cause),
                  `What the Task's place changed could not be taken back into its copy: ${cause.message}`,
                  undefined,
                  cause,
                ),
          ),
        )
    return {
      ...scope,
      versionHereBy,
      ensureVersionHere,
      copyBases,
      versionOnThisComputer,
      inTaskFolder,
      taskAccountBasePath,
      ownerFolders,
      captureRemoteFolder,
      pairedHere,
      taskFolders,
      taskCommits,
      SEALED_PATHS_KEPT,
      sealedPaths,
      changeSetBetween,
      sealOnDiskCopy,
      commitTaskFiles,
      heldTaskCopies,
      sealTaskCopies,
      editCopyNotes,
      bundles,
      versionCustody,
      rememberedFolder,
      stagedUnlanded,
      copyIntoPlace,
      copyVersionTree,
      checkoutContents,
      hostedCheckoutContents,
      copyBackFromPlace,
      taskCopyListing,
    }
  })
}

type CopyVersionTree = (copy: {
  readonly taskId?: string | undefined
  readonly folderId: string
  readonly versionId?: SpaceFolderVersionId | undefined
}) => Effect.Effect<Option.Option<string>, never, Scope.Scope>

export type FolderRuntimeCopiesScope = Effect.Success<
  ReturnType<typeof makeFolderRuntimeCopies>
>
