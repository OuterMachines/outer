import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import { readPreparedFolderInstructions } from "#outer/folders/instruction-file"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  DEFAULT_RESOURCE_LIVE_DIFF_BUDGET,
  type IssueFolderFetchGrantInput,
  type IssueFolderFetchGrantResult,
  ManagedFileTreePathSchema,
  FOLDER_FETCH_GRANT_SCHEMA_VERSION,
  FOLDER_SETTLED_DIFF_SCHEMA_VERSION,
  type FolderCustodyFetchInput,
  type FolderCustodyFetchSpool,
  FolderDiffArtifactResultSchema,
  FolderFetchGrantSchema,
  FolderSettledDiffFrameSchema,
  type FolderSettlementChangeSet,
  SpaceFolderError,
  SpaceFolderIdSchema,
  type SpaceFolderVersion,
  type TaskFolderBindingId,
} from "@outer/gate/contracts/space-folders"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { TaskRef } from "@outer/gate/contracts/record-refs"
import { ObjectStoreContentAddress } from "@outer/services/object-store"
import {
  ComputeFolderLiveDiffResponseSchema,
  PopulateFolderBaseResponseSchema,
  ServeFolderFetchResponseSchema,
} from "@outer/services/folder-kind"
import { Effect, Option, Schema, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { readExactManagedFileTreeTextFile } from "#outer/folders/managed-file-tree"
import { NativeManagedProviderRefSchema } from "#outer/folders/native-managed-folder-provider"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  folderFetchRefspec,
  runtimeError,
  mapRuntimeFailure,
  folderFetchGrantId,
  sha256Text,
  providerContext,
  mountGrant,
} from "#outer/folders/service/shared"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import type { FolderRuntimeCopiesScope } from "#outer/folders/service/copies"
import * as Crypto from "@outer/utils/crypto"

export function makeFolderRuntimeFetch(scope: FolderRuntimeCopiesScope) {
  return Effect.gen(function* () {
    const {
      input,
      digestCrypto,
      repository,
      fileSystem,
      path,
      localComputer,
      eventBus,
      assertFetchComputerAuthorized,
      callProvider,
      stripProviderDiffContent,
      custodyPath,
      resolveFolderKind,
    } = scope

    const issueFetchGrantForFolder = (
      actor: OwnerPrincipalRef,
      request: IssueFolderFetchGrantInput & {
        readonly folderVersionId?: SpaceFolderVersion["ref"]["versionId"]
        readonly taskRef?: TaskRef
        readonly bindingId?: TaskFolderBindingId
      },
    ): Effect.Effect<IssueFolderFetchGrantResult, SpaceFolderError> =>
      Effect.gen(function* () {
        const debugFetchGrant = (phase: string) => {
          if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
            process.stderr.write(`[folder-fetch-grant] ${phase}\n`)
          }
        }
        if (
          (request.taskRef === undefined) !==
          (request.bindingId === undefined)
        ) {
          return yield* Effect.fail(
            runtimeError(
              "custody_fetch_unauthorized",
              "Invocation fetch requires paired Task and binding authority.",
              request.folderId,
            ),
          )
        }
        if (request.taskRef === undefined) {
          yield* repository.assertFetchAuthorized(actor, request.folderId)
        }
        debugFetchGrant("folder-authorized")
        yield* assertFetchComputerAuthorized(request.computer.computerId)
        debugFetchGrant("computer-authorized")
        const folder =
          request.taskRef === undefined
            ? yield* repository.get(actor, request.folderId)
            : yield* repository.getTaskBoundFolder(
                actor,
                request.taskRef.taskId,
                request.folderId,
              )
        debugFetchGrant("folder-resolved")
        const kind = yield* resolveFolderKind(folder)
        debugFetchGrant("kind-resolved")
        if (!kind.metadata.supportsFetch) {
          return yield* Effect.fail(
            runtimeError(
              "custody_fetch_unauthorized",
              "This Folder kind does not expose read-only custody fetch.",
              folder.folderId,
            ),
          )
        }
        const version =
          request.taskRef === undefined
            ? request.folderVersionId
              ? yield* repository.getVersion(actor, request.folderVersionId)
              : yield* repository.head(actor, folder.folderId)
            : yield* repository.getTaskBoundVersion(
                actor,
                request.taskRef.taskId,
                request.folderId,
                request.folderVersionId!,
              )
        if (
          version.state !== "available" ||
          version.ref.folderId !== folder.folderId ||
          version.ref.folderGeneration !== folder.generation
        ) {
          return yield* Effect.fail(
            runtimeError(
              "custody_fetch_unauthorized",
              "The exact Folder version is unavailable for read-only custody fetch.",
              folder.folderId,
            ),
          )
        }
        debugFetchGrant("version-resolved")
        const exactReviewRef =
          request.taskRef === undefined
            ? yield* repository.getReviewRefForVersion(
                actor,
                folder.folderId,
                version.ref.versionId,
              )
            : yield* repository.getTaskBoundReviewRefForVersion(
                actor,
                request.taskRef.taskId,
                folder.folderId,
                version.ref.versionId,
              )
        debugFetchGrant("review-ref-resolved")
        if (exactReviewRef === null) {
          return yield* Effect.fail(
            runtimeError(
              "custody_fetch_unauthorized",
              "The exact finalized Folder head has no admitted fetch ref.",
              folder.folderId,
            ),
          )
        }
        const issuedAt = new Date().toISOString()
        const expiresAt = new Date(
          Date.parse(issuedAt) + 5 * 60_000,
        ).toISOString()
        const token = `${crypto.randomUUID()}.${crypto.randomUUID()}`
        const grant = yield* Schema.decodeUnknownEffect(FolderFetchGrantSchema)(
          {
            schemaVersion: FOLDER_FETCH_GRANT_SCHEMA_VERSION,
            grantId: folderFetchGrantId(),
            folderId: folder.folderId,
            folderGeneration: folder.generation,
            folderVersionId: version.ref.versionId,
            spaceId: folder.spaceId,
            principal: actor,
            computer: request.computer,
            taskRef: request.taskRef ?? null,
            bindingId: request.bindingId ?? null,
            allowedRefs: [exactReviewRef],
            allowedOperations: ["advertise", "upload_pack"],
            issuedAt,
            expiresAt,
            revokedAt: null,
          },
        ).pipe(
          Effect.mapError((cause) =>
            runtimeError(
              "custody_fetch_unauthorized",
              "The short-lived Folder fetch grant is invalid.",
              folder.folderId,
              cause,
            ),
          ),
        )
        debugFetchGrant("grant-decoded")
        yield* repository.putFetchGrant(grant, yield* sha256Text(token))
        debugFetchGrant("grant-persisted")
        return {
          grant,
          token,
          endpoint: `/gateway/v1/internal/space-folders/fetch/${encodeURIComponent(folder.folderId)}`,
          fetchRefspec: folderFetchRefspec(folder.folderId),
          availableOrdinal: version.ref.ordinal,
        }
      }).pipe(
        Effect.tapError((cause) =>
          Effect.sync(() => {
            if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
              process.stderr.write(
                `[folder-fetch-grant] failure:${cause.message}\n`,
              )
            }
          }),
        ),
      )

    const publishSettlementAvailable = (
      task: TaskRecord,
      items: ReadonlyArray<{
        readonly changeSet: FolderSettlementChangeSet
        readonly settlementReceipt: { readonly receiptId: string }
      }>,
      settledAt: string,
    ) =>
      Option.isSome(eventBus)
        ? Effect.forEach(
            items,
            (item) => {
              const changeSet = item.changeSet
              const frame = Schema.decodeUnknownSync(
                FolderSettledDiffFrameSchema,
              )({
                schemaVersion: FOLDER_SETTLED_DIFF_SCHEMA_VERSION,
                state: "settled",
                taskRef: { kind: "task", taskId: task.taskId },
                folderId: changeSet.folderId,
                settlementReceiptId: item.settlementReceipt.receiptId,
                changeSet,
                settledAt,
              })
              return eventBus.value.publish(
                createRuntimeEvent({
                  eventId: `folder-settled-diff:${task.taskId}:${changeSet.folderId}:${changeSet.nextVersionRef.versionId}`,
                  occurredAt: settledAt,
                  type: "folder.diff.settled",
                  personId: task.identity.personId,
                  source: "outer.folder-settlement-recovery",
                  requestId: `folder-settlement-recovery:${task.taskId}`,
                  spaceId: task.identity.spaceId,
                  properties: { frame },
                }),
              )
            },
            { concurrency: "unbounded", discard: true },
          ).pipe(Effect.ignore)
        : Effect.void

    const recordSettlementRecoveryEvidence = (input: {
      readonly operationId: string
      readonly taskId: string
      readonly reason: string
    }) =>
      Effect.logWarning(
        "Folder settlement committed atomically but still requires provider finalization recovery.",
        input,
      )

    const getDiffArtifact: SpaceFolderRuntimeServiceApi["getDiffArtifact"] = (
      actor,
      request,
    ) =>
      Effect.gen(function* () {
        yield* repository.assertDiffArtifactLinked(
          actor,
          request.folderId,
          request.artifactId,
        )
        const contentAddress = yield* Schema.decodeUnknownEffect(
          ObjectStoreContentAddress,
        )(request.artifactId).pipe(
          Effect.mapError((cause) =>
            runtimeError(
              "folder_missing",
              "The Folder diff artifact address is invalid.",
              request.folderId,
              cause,
            ),
          ),
        )
        const content = yield* input.objects.get({
          namespace: "space_folder_diffs",
          contentAddress,
        })
        return Schema.decodeUnknownSync(FolderDiffArtifactResultSchema)({
          folderId: request.folderId,
          artifactId: request.artifactId,
          content,
          mediaType: "text/x-diff; charset=utf-8",
        })
      }).pipe(
        Effect.mapError((cause) =>
          mapRuntimeFailure(
            cause,
            "Folder diff artifact could not be read.",
            request.folderId,
          ),
        ),
      )

    const landsWithCopy = (changed: string) =>
      changed !== ACCOUNT_COPY_DIRECTORY &&
      !changed.startsWith(`${ACCOUNT_COPY_DIRECTORY}/`)

    const computeCopyLiveDiff: SpaceFolderRuntimeServiceApi["computeCopyLiveDiff"] =
      (actor, copy) =>
        Effect.gen(function* () {
          const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
            copy.folderId,
          )
          const folder = yield* repository.getTaskBoundFolder(
            actor,
            copy.taskId,
            folderId,
          )
          const kind = yield* resolveFolderKind(folder)
          if (!kind.metadata.supportsLiveDiff)
            return yield* Effect.fail(
              runtimeError(
                "live_diff_unavailable",
                `Folder kind ${folder.kindId} does not support live diffs.`,
                folder.folderId,
              ),
            )
          const changeSet = yield* callProvider({
            kindId: folder.kindId,
            spaceId: folder.spaceId,
            operation: "computeLiveDiff",
            payload: {
              context: providerContext(folder),
              workspaceId: copy.copyId,
              custody: mountGrant(custodyPath(folder), "read_write"),
              settlementInput: {
                owner: "folder_owned",
                workspace: mountGrant(copy.path, "read_write"),
              },
              baseVersionId: copy.base.version.versionId,
              baseProviderRef: copy.base.version.providerRef,
              copiedAt: copy.createdAt,
              maxPaths: DEFAULT_RESOURCE_LIVE_DIFF_BUDGET.maxChangedPaths,
              maxBytes: DEFAULT_RESOURCE_LIVE_DIFF_BUDGET.maxSnapshotBytes,
            },
          }).pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(ComputeFolderLiveDiffResponseSchema),
            ),
            Effect.map((response) =>
              stripProviderDiffContent(response.changeSet),
            ),
          )
          return {
            ...changeSet,
            changes: changeSet.changes.filter((change) =>
              landsWithCopy(change.path),
            ),
            textDiffs: changeSet.textDiffs.filter((textDiff) =>
              landsWithCopy(textDiff.path),
            ),
          }
        }).pipe(
          Effect.mapError((cause) =>
            mapRuntimeFailure(
              cause,
              "The edit copy's live diff could not be observed.",
            ),
          ),
        )

    const watchCopyLiveDiff: SpaceFolderRuntimeServiceApi["watchCopyLiveDiff"] =
      (actor, copy) =>
        Stream.concat(
          Stream.fromEffect(computeCopyLiveDiff(actor, copy)),
          fileSystem.watch(copy.path).pipe(
            Stream.debounce(DEFAULT_RESOURCE_LIVE_DIFF_BUDGET.debounceMs),
            Stream.mapEffect(() => computeCopyLiveDiff(actor, copy)),
            Stream.mapError((cause) =>
              mapRuntimeFailure(
                cause,
                "The edit copy's live-diff watcher stopped.",
              ),
            ),
          ),
        )

    const readExactInstructionText: SpaceFolderRuntimeServiceApi["readExactInstructionText"] =
      (actor, request) =>
        Effect.gen(function* () {
          const [persisted] = yield* repository.readProvisionBindings(actor, {
            taskId: request.read.binding.taskRef.taskId,
            bindings: [request.read.binding],
          })
          if (
            !persisted ||
            canonicalJson(persisted) !== canonicalJson(request.read) ||
            persisted.binding.kind !== "workspace" ||
            persisted.folder.status !== "active" ||
            persisted.folder.family !== "materializable_file_tree" ||
            persisted.registeredVersion === null ||
            persisted.registeredVersion.state !== "available" ||
            persisted.registeredVersion.ref.folderId !==
              persisted.binding.folderId ||
            persisted.registration.source.folderVersionId !==
              persisted.registeredVersion.ref.versionId ||
            persisted.registration.source.providerRefDigest !==
              persisted.registeredVersion.ref.providerRefDigest ||
            persisted.registration.source.grantReceiptId !==
              persisted.binding.registration.source.grantReceiptId
          ) {
            return yield* Effect.fail(
              runtimeError(
                "provider_version_incompatible",
                "Primary Folder instruction reads require one exact persisted binding, registration, version, and grant.",
                request.read.binding.folderId,
              ),
            )
          }
          const boundVersion = yield* repository.getVersion(
            actor,
            persisted.binding.baseVersionRef.versionId,
          )
          if (
            boundVersion.state !== "available" ||
            canonicalJson(boundVersion.ref) !==
              canonicalJson(persisted.binding.baseVersionRef) ||
            boundVersion.ref.folderId !==
              persisted.registration.source.folderId ||
            boundVersion.ref.folderGeneration !==
              persisted.registration.source.folderGeneration
          )
            return yield* Effect.fail(
              runtimeError(
                "provider_version_incompatible",
                "Primary Folder instructions require the exact available version in the persisted Task grant.",
                persisted.folder.folderId,
              ),
            )
          yield* resolveFolderKind(persisted.folder, boundVersion)
          const native = Schema.decodeUnknownOption(
            NativeManagedProviderRefSchema,
          )(boundVersion.ref.providerRef, { onExcessProperty: "error" })
          if (Option.isNone(native)) {
            const folder = persisted.folder
            return yield* Effect.acquireUseRelease(
              fileSystem.makeTempDirectory({
                prefix: "outer-folder-instructions-",
              }),
              (root) =>
                Effect.gen(function* () {
                  yield* callProvider({
                    kindId: folder.kindId,
                    spaceId: folder.spaceId,
                    operation: "populateBase",
                    payload: {
                      context: providerContext(folder),
                      versionId: boundVersion.ref.versionId,
                      providerRef: boundVersion.ref.providerRef,
                      custody: mountGrant(custodyPath(folder), "read_only"),
                      target: mountGrant(root, "read_write"),
                    },
                  }).pipe(
                    Effect.flatMap(
                      Schema.decodeUnknownEffect(
                        PopulateFolderBaseResponseSchema,
                      ),
                    ),
                    Effect.filterOrFail(
                      ({ populated }) => populated,
                      () =>
                        runtimeError(
                          "provider_unavailable",
                          "The exact Folder instruction version could not be materialized.",
                          folder.folderId,
                        ),
                    ),
                  )
                  return yield* readPreparedFolderInstructions({
                    root,
                    folderId: folder.folderId,
                  })
                }),
              (root) =>
                fileSystem
                  .remove(root, { recursive: true, force: true })
                  .pipe(Effect.ignore),
            ).pipe(
              Effect.provideService(FileSystem, fileSystem),
              Effect.provideService(Path, path),
              Effect.provideService(Crypto.Crypto, digestCrypto),
              Effect.mapError((cause) =>
                mapRuntimeFailure(
                  cause,
                  "The exact Folder instructions could not be read.",
                ),
              ),
            )
          }
          const providerRef = native.value
          const text = yield* readExactManagedFileTreeTextFile({
            objects: input.objects,
            folderId: persisted.folder.folderId,
            versionRef: boundVersion.ref,
            manifestAddress: providerRef.manifestAddress,
            relativePath: Schema.decodeUnknownSync(ManagedFileTreePathSchema)(
              request.relativePath,
            ),
          })
          return { ...text, relativePath: request.relativePath }
        })

    const issueFetchGrant: SpaceFolderRuntimeServiceApi["issueFetchGrant"] = (
      actor,
      request,
    ) => issueFetchGrantForFolder(actor, request)

    const authorizedFetch = (
      actor: OwnerPrincipalRef,
      request: FolderCustodyFetchInput,
      expectedComputerId?: string,
    ) =>
      Effect.gen(function* () {
        const grant = yield* repository.resolveFetchGrant(
          yield* sha256Text(request.grantToken),
        )
        const folder = yield* Effect.gen(function* () {
          if (grant.folderId !== request.folderId) {
            return yield* Effect.fail(
              runtimeError(
                "custody_fetch_unauthorized",
                "The Folder fetch grant belongs to another Folder.",
                request.folderId,
              ),
            )
          }
          if (!grant.allowedOperations.includes(request.operation)) {
            return yield* Effect.fail(
              runtimeError(
                "custody_fetch_unauthorized",
                "The Folder fetch operation is outside this grant's authority.",
                request.folderId,
              ),
            )
          }
          if (
            expectedComputerId !== undefined &&
            grant.computer.computerId !== expectedComputerId
          ) {
            return yield* Effect.fail(
              runtimeError(
                "custody_fetch_unauthorized",
                "The Folder fetch grant belongs to another execution computer.",
                request.folderId,
              ),
            )
          }
          const samePrincipal =
            grant.principal.kind === actor.kind &&
            (actor.kind === "context_identity"
              ? grant.principal.kind === "context_identity" &&
                grant.principal.contextIdentityId === actor.contextIdentityId
              : grant.principal.kind === "collective" &&
                grant.principal.collectiveContextId ===
                  actor.collectiveContextId)
          if (!samePrincipal) {
            return yield* Effect.fail(
              runtimeError(
                "custody_fetch_unauthorized",
                "The Folder fetch grant belongs to another principal.",
                request.folderId,
              ),
            )
          }
          yield* assertFetchComputerAuthorized(grant.computer.computerId)
          if (grant.taskRef === null) {
            yield* repository.assertFetchAuthorized(actor, request.folderId)
          }
          const folder =
            grant.taskRef === null
              ? yield* repository.get(actor, request.folderId)
              : yield* repository.getTaskBoundFolder(
                  actor,
                  grant.taskRef.taskId,
                  request.folderId,
                )
          const kind = yield* resolveFolderKind(folder)
          const version =
            grant.taskRef === null
              ? yield* repository.getVersion(actor, grant.folderVersionId)
              : yield* repository.getTaskBoundVersion(
                  actor,
                  grant.taskRef.taskId,
                  request.folderId,
                  grant.folderVersionId,
                )
          const currentReviewRef =
            grant.taskRef === null
              ? yield* repository.getReviewRefForVersion(
                  actor,
                  folder.folderId,
                  grant.folderVersionId,
                )
              : yield* repository.getTaskBoundReviewRefForVersion(
                  actor,
                  grant.taskRef.taskId,
                  folder.folderId,
                  grant.folderVersionId,
                )
          if (
            folder.status !== "active" ||
            folder.generation !== grant.folderGeneration ||
            folder.spaceId !== grant.spaceId ||
            version.state !== "available" ||
            version.ref.folderId !== folder.folderId ||
            currentReviewRef === null ||
            grant.allowedRefs.length !== 1 ||
            grant.allowedRefs[0] !== currentReviewRef ||
            !kind.metadata.supportsFetch
          ) {
            return yield* Effect.fail(
              runtimeError(
                "custody_fetch_unauthorized",
                "This active Folder kind does not expose read-only custody fetch.",
                folder.folderId,
              ),
            )
          }
          return folder
        })
        return { grant, folder }
      })

    const authorizeFetchBeforeItsBody = (
      actor: OwnerPrincipalRef,
      request: FolderCustodyFetchInput,
      expectedComputerId?: string,
    ) =>
      authorizedFetch(actor, request, expectedComputerId).pipe(
        Effect.asVoid,
        Effect.mapError((cause) =>
          mapRuntimeFailure(
            cause,
            "Read-only Folder custody fetch was refused.",
            request.folderId,
          ),
        ),
      )

    const serveResolvedFetch = (
      actor: OwnerPrincipalRef,
      request: FolderCustodyFetchInput,
      spool: FolderCustodyFetchSpool,
      expectedComputerId?: string,
    ) =>
      Effect.gen(function* () {
        const { grant, folder } = yield* authorizedFetch(
          actor,
          request,
          expectedComputerId,
        )
        return yield* callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "serveFetch",
          payload: {
            context: providerContext(folder),
            operation: request.operation,
            custody: mountGrant(custodyPath(folder), "read_only"),
            request:
              request.operation === "advertise"
                ? null
                : mountGrant(spool.requestPath, "read_only"),
            response: mountGrant(spool.responsePath, "read_write"),
            allowedReviewRefs: grant.allowedRefs,
          },
        }).pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(ServeFolderFetchResponseSchema),
          ),
        )
      }).pipe(
        Effect.mapError((cause) =>
          mapRuntimeFailure(
            cause,
            "Read-only Folder custody fetch failed.",
            request.folderId,
          ),
        ),
      )

    const authorizeFetch: SpaceFolderRuntimeServiceApi["authorizeFetch"] = (
      actor,
      request,
    ) => authorizeFetchBeforeItsBody(actor, request, localComputer.computerId)

    const authorizeComputerFetch: SpaceFolderRuntimeServiceApi["authorizeComputerFetch"] =
      (computerId, request) =>
        Effect.gen(function* () {
          const grant = yield* repository.resolveFetchGrant(
            yield* sha256Text(request.grantToken),
          )
          return yield* authorizeFetchBeforeItsBody(
            grant.principal,
            request,
            computerId,
          )
        })

    const serveFetch: SpaceFolderRuntimeServiceApi["serveFetch"] = (
      actor,
      request,
      spool,
    ) => serveResolvedFetch(actor, request, spool, localComputer.computerId)

    const serveComputerFetch: SpaceFolderRuntimeServiceApi["serveComputerFetch"] =
      (computerId, request, spool) =>
        Effect.gen(function* () {
          const grant = yield* repository.resolveFetchGrant(
            yield* sha256Text(request.grantToken),
          )
          return yield* serveResolvedFetch(
            grant.principal,
            request,
            spool,
            computerId,
          )
        })

    return {
      ...scope,
      issueFetchGrantForFolder,
      publishSettlementAvailable,
      recordSettlementRecoveryEvidence,
      getDiffArtifact,
      landsWithCopy,
      computeCopyLiveDiff,
      watchCopyLiveDiff,
      readExactInstructionText,
      issueFetchGrant,
      authorizedFetch,
      authorizeFetchBeforeItsBody,
      serveResolvedFetch,
      authorizeFetch,
      authorizeComputerFetch,
      serveFetch,
      serveComputerFetch,
    }
  })
}

export type FolderRuntimeFetchScope = Effect.Success<
  ReturnType<typeof makeFolderRuntimeFetch>
>
