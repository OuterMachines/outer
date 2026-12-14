import { commitFolderTreeEntries } from "#outer/folders/space-folder-files"
import {
  FOLDER_SETTLEMENT_MAX_CHANGED_PATHS,
  FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES,
} from "@outer/services/folder-kind"
import {
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderId,
  SpaceFolderIdSchema,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import { Cause, Duration, Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  captureManagedFileTree,
  MANAGED_FILE_TREE_OBJECT_NAMESPACE,
  materializeManagedFileTree,
} from "#outer/folders/managed-file-tree"
import {
  runtimeError,
  mapRuntimeFailure,
  providerContext,
  mountGrant,
} from "#outer/folders/service/shared"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import type { FolderRuntimeMergesScope } from "#outer/folders/service/merges"
import * as Crypto from "@outer/utils/crypto"

const CHANGED_PATHS_FALLBACK_WITHIN = Duration.seconds(20)

export function makeFolderRuntimeVersions(scope: FolderRuntimeMergesScope) {
  const {
    input,
    digestCrypto,
    repository,
    fileSystem,
    path,
    background,
    trees,
    contentGate,
    ensureManifestContent,
    decodeNativeRef,
    callProvider,
    custodyPath,
    versionHereBy,
    taskFolders,
    versionCustody,
    showAccountFiles,
  } = scope
  const taskFolderLinks: SpaceFolderRuntimeServiceApi["taskFolderLinks"] = (
    actor,
    input,
  ) =>
    taskFolders.ensureLinks(actor, input).pipe(
      Effect.withSpan("task_folder.links"),
      Effect.flatMap((links) =>
        showAccountFiles(input.taskId, links).pipe(
          Effect.withSpan("task_folder.account_view"),
        ),
      ),
      Effect.mapError((cause) =>
        mapRuntimeFailure(
          cause,
          "The Task's folder could not show its Folders.",
        ),
      ),
    )

  const contentByteLength: SpaceFolderRuntimeServiceApi["contentByteLength"] = (
    contentDigest,
  ) =>
    input.objects
      .stat({
        namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
        contentAddress: contentDigest,
      })
      .pipe(
        Effect.map((stat) => stat?.bytes ?? null),
        Effect.mapError((cause) =>
          runtimeError(
            "provider_unavailable",
            "Folder content could not be inspected.",
            undefined,
            cause,
          ),
        ),
      )

  const bringVersionHere: SpaceFolderRuntimeServiceApi["bringVersionHere"] = (
    request,
  ) =>
    versionHereBy(
      { ...request, preferPairId: null },
      versionCustody.bringVersionCustody,
    ).pipe(
      Effect.andThen(
        Schema.decodeUnknownEffect(SpaceFolderIdSchema)(request.folderId),
      ),
      Effect.flatMap((folderId) =>
        taskFolders.readViewAhead({
          folderId,
          versionId: request.versionId,
        }),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logInfo(
              "A Folder version that arrived on this computer's head was not copied here, or its read view not built, yet; the next round or read does it.",
              { folderId: request.folderId, cause: Cause.pretty(cause) },
            ),
      ),
      Effect.forkIn(background),
      Effect.asVoid,
    )

  const manifestFiles: SpaceFolderRuntimeServiceApi["manifestFiles"] = (
    _folderId,
    manifestAddress,
  ) =>
    Effect.gen(function* () {
      const held = yield* trees.objectsOf(manifestAddress)
      const treeObjects = yield* Effect.forEach(
        held.trees,
        (address) =>
          input.objects
            .stat({
              namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
              contentAddress: address,
            })
            .pipe(
              Effect.mapError((cause) =>
                runtimeError(
                  "provider_unavailable",
                  "A managed tree object could not be inspected.",
                  undefined,
                  cause,
                ),
              ),
              Effect.flatMap((stat) =>
                stat === undefined
                  ? Effect.fail(
                      runtimeError(
                        "provider_unavailable",
                        `Managed tree ${address} is not held here.`,
                      ),
                    )
                  : Effect.succeed({
                      contentDigest: address,
                      byteLength: stat.bytes,
                    }),
              ),
            ),
        { concurrency: 16 },
      )
      return [
        ...treeObjects,
        ...[...held.files].map(([contentDigest, byteLength]) => ({
          contentDigest,
          byteLength,
        })),
      ]
    })

  const commitFolderTree: SpaceFolderRuntimeServiceApi["commitFolderTree"] = (
    request,
  ) =>
    captureManagedFileTree({
      content: input.content,
      root: request.root,
      folderId: request.folder.folderId,
    }).pipe(
      Effect.provideService(FileSystem, fileSystem),
      Effect.provideService(Path, path),
      Effect.flatMap((captured) =>
        commitFolderTreeEntries({
          objects: input.objects,
          repository,
          folder: request.folder,
          head: request.head,
          entries: captured,
          operationId: request.operationId,
          author: request.author,
          at: request.at,
        }),
      ),
      Effect.provideService(Crypto.Crypto, digestCrypto),
      contentGate.writing,
    )

  const materializeVersion: SpaceFolderRuntimeServiceApi["materializeVersion"] =
    (request) =>
      Effect.gen(function* () {
        const ref = decodeNativeRef(request.version.ref.providerRef)
        if (Option.isNone(ref))
          return yield* Effect.fail(
            runtimeError(
              "manifest_invalid",
              "Only a managed file tree version can be copied out.",
              request.version.ref.folderId,
            ),
          )
        yield* ensureManifestContent({
          spaceId: request.spaceId,
          folderId: request.version.ref.folderId,
          manifestAddress: ref.value.manifestAddress,
          preferPairId: null,
        })
        yield* materializeManagedFileTree({
          content: input.content,
          folderId: request.version.ref.folderId,
          entries: yield* trees.flatten(ref.value.manifestAddress),
          targetRoot: request.target,
        }).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
        )
        return yield* Effect.void
      })

  const changedPathsUnread = (folderId: SpaceFolderId) => (cause: unknown) =>
    cause instanceof SpaceFolderError
      ? cause
      : runtimeError(
          "provider_unavailable",
          "The paths changed between the two versions could not be read.",
          folderId,
          cause,
        )

  const changeSetPaths = (between: {
    readonly folder: SpaceFolder
    readonly before: SpaceFolderVersionRef
    readonly after: SpaceFolderVersionRef
  }) =>
    callProvider({
      kindId: between.folder.kindId,
      spaceId: between.folder.spaceId,
      operation: "readChangeSet",
      payload: {
        context: providerContext(between.folder),
        custody: mountGrant(custodyPath(between.folder), "read_write"),
        before: between.before,
        after: between.after,
        maxPaths: FOLDER_SETTLEMENT_MAX_CHANGED_PATHS,
        maxBytes: FOLDER_SETTLEMENT_MAX_SUMMARY_BYTES,
        history: false,
      },
    }).pipe(
      Effect.map((read) => {
        const paths = read.changeSet.changes.map((change) => change.path)
        return paths.length < FOLDER_SETTLEMENT_MAX_CHANGED_PATHS
          ? Option.some<ReadonlyArray<string>>(paths)
          : Option.none<ReadonlyArray<string>>()
      }),
    )

  const versionChangedPaths: SpaceFolderRuntimeServiceApi["versionChangedPaths"] =
    (folderId, beforeVersionId, afterVersionId) =>
      Effect.gen(function* () {
        const owner = yield* repository.ownerForFolder(folderId)
        const folder = yield* repository.get(owner, folderId)
        const before = yield* repository.getVersion(owner, beforeVersionId)
        const after = yield* repository.getVersion(owner, afterVersionId)
        return yield* callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "listChangedPaths",
          payload: {
            context: providerContext(folder),
            custody: mountGrant(custodyPath(folder), "read_write"),
            before: before.ref,
            after: after.ref,
          },
        }).pipe(
          Effect.flatMap((listed) =>
            listed.outcome === "listed"
              ? Effect.succeed(Option.some(listed.paths))
              : Effect.logInfo(
                  "The paths changed between two versions of a Folder are not listed, so what needs them compares the two versions' files.",
                  { folderId, message: listed.message },
                ).pipe(Effect.as(Option.none<ReadonlyArray<string>>())),
          ),
          Effect.catch(() =>
            changeSetPaths({
              folder,
              before: before.ref,
              after: after.ref,
            }).pipe(
              Effect.timeoutOption(CHANGED_PATHS_FALLBACK_WITHIN),
              Effect.flatMap(
                Option.match({
                  onNone: () =>
                    Effect.logWarning(
                      "Reading the fallback change set to list changed paths between two Folder versions took too long.",
                      {
                        folderId,
                        beforeVersionId,
                        afterVersionId,
                        waitedMs: Duration.toMillis(
                          CHANGED_PATHS_FALLBACK_WITHIN,
                        ),
                      },
                    ).pipe(Effect.as(Option.none<ReadonlyArray<string>>())),
                  onSome: Effect.succeed,
                }),
              ),
            ),
          ),
          Effect.mapError(changedPathsUnread(folderId)),
          Effect.withSpan("folder_change.read_changed_paths"),
        )
      })

  return {
    ...scope,
    contentByteLength,
    bringVersionHere,
    manifestFiles,
    commitFolderTree,
    materializeVersion,
    versionChangedPaths,
    taskFolderLinks,
  }
}

export type FolderRuntimeVersionsScope = ReturnType<
  typeof makeFolderRuntimeVersions
>
