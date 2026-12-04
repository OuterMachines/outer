import { liveAttemptsOf } from "#outer/execution-core/rows"
import { copiesNamed } from "#outer/folders/copy-on-edit/copies"
import {
  decodeFolderCommitOperation,
  decodeFolderCommitOperationItem,
  type FolderSettlementChangeSet,
  type SpaceFolder,
  type SpaceFolderVersion,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { FinalizeFolderSettlementResponseSchema } from "@outer/services/folder-kind"
import { Deferred, Effect, Predicate, Schema } from "effect"
import {
  CHANGES_PENDING,
  runtimeError,
  providerContext,
  mountGrant,
} from "#outer/folders/service/shared"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import type { FolderRuntimeFetchScope } from "#outer/folders/service/fetch"

export function makeFolderRuntimeRecovery(scope: FolderRuntimeFetchScope) {
  return Effect.gen(function* () {
    const {
      repository,
      database,
      fileSystem,
      background,
      localComputer,
      settlementCheckpoint,
      contentCollection,
      callProvider,
      custodyPath,
      recoverRegistration,
      changeSetBetween,
      publishSettlementAvailable,
      recordSettlementRecoveryEvidence,
      contentGate,
    } = scope

    const restoreVersion: SpaceFolderRuntimeServiceApi["restoreVersion"] = (
      _actor,
      input,
    ) =>
      Effect.fail(
        runtimeError(
          "folder_authorization_denied",
          "Canonical restore requires explicit Folder integration readiness with purpose restore, an originating root Task Goal, and exact result Evidence.",
          input.folderId,
        ),
      )

    const localCopyPath = (copyId: string | null) =>
      Effect.gen(function* () {
        if (copyId === null) return null
        const [copy] = yield* copiesNamed([copyId]).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.orElseSucceed(() => []),
        )
        return copy !== undefined &&
          copy.scope !== "held" &&
          copy.computerId === localComputer.computerId &&
          (yield* fileSystem
            .exists(copy.path)
            .pipe(Effect.orElseSucceed(() => false)))
          ? copy.path
          : null
      })

    const withChangesRead = (
      folder: SpaceFolder,
      item: {
        readonly expectedHead: SpaceFolderVersionRef
        readonly preparedVersion: SpaceFolderVersion
        readonly changeSet: FolderSettlementChangeSet
      },
    ) =>
      Effect.gen(function* () {
        if (item.changeSet.providerEvidence[CHANGES_PENDING] !== true)
          return item.changeSet
        const merged = item.changeSet.providerEvidence["merged"]
        const read = yield* changeSetBetween({
          folder,
          before: item.expectedHead,
          after: item.preparedVersion.ref,
          copy: yield* localCopyPath(
            Predicate.isObject(merged) && Predicate.isString(merged["copyId"])
              ? merged["copyId"]
              : null,
          ),
        })
        const { [CHANGES_PENDING]: _read, ...providerEvidence } =
          item.changeSet.providerEvidence
        return {
          ...item.changeSet,
          ...read,
          providerEvidence,
        } satisfies FolderSettlementChangeSet
      })

    const recoverSettlement = (pending: {
      readonly operation: ReturnType<typeof decodeFolderCommitOperation>
      readonly items: ReadonlyArray<
        ReturnType<typeof decodeFolderCommitOperationItem>
      >
    }) =>
      contentGate.writing(
        Effect.gen(function* () {
          yield* repository.markSettlementItemsFinalizing(
            pending.operation.operationId,
          )
          const finalizedItems = yield* Effect.forEach(
            pending.items,
            (item) => {
              if (item.status === "finalized" || item.preparationId === null) {
                return Effect.succeed(
                  decodeFolderCommitOperationItem({
                    ...item,
                    status: "finalized",
                    finalReviewRef:
                      item.finalReviewRef ?? item.changeSet.reviewRef,
                    updatedAt: new Date().toISOString(),
                  }),
                )
              }
              return repository
                .getTaskRegisteredFolder(
                  item.settlementReceipt.actor,
                  pending.operation.taskRef.taskId,
                  item.folderId,
                )
                .pipe(
                  Effect.flatMap((folder) =>
                    settlementCheckpoint({
                      point: "before_provider_finalize",
                      operationId: pending.operation.operationId,
                      taskId: pending.operation.taskRef.taskId,
                      folderId: folder.folderId,
                    }).pipe(
                      Effect.andThen(
                        callProvider(
                          pending.operation.status === "cas_committed"
                            ? {
                                kindId: folder.kindId,
                                spaceId: folder.spaceId,
                                operation: "finalizeSettlement",
                                payload: {
                                  context: providerContext(folder),
                                  operationId: pending.operation.operationId,
                                  taskRef: pending.operation.taskRef,
                                  preparationId: item.preparationId,
                                  versionId: item.preparedVersion.ref.versionId,
                                  providerRef:
                                    item.preparedVersion.ref.providerRef,
                                  reviewRef: item.changeSet.reviewRef,
                                  custody: mountGrant(
                                    custodyPath(folder),
                                    "read_write",
                                  ),
                                },
                              }
                            : {
                                kindId: folder.kindId,
                                spaceId: folder.spaceId,
                                operation: "recoverSettlement",
                                payload: {
                                  context: providerContext(folder),
                                  operationId: pending.operation.operationId,
                                  taskRef: pending.operation.taskRef,
                                  preparationId: item.preparationId,
                                  versionId: item.preparedVersion.ref.versionId,
                                  reviewRef: item.changeSet.reviewRef,
                                  custody: mountGrant(
                                    custodyPath(folder),
                                    "read_write",
                                  ),
                                },
                              },
                        ),
                      ),
                      Effect.flatMap(
                        Schema.decodeUnknownEffect(
                          FinalizeFolderSettlementResponseSchema,
                        ),
                      ),
                      Effect.filterOrFail(
                        (response) =>
                          response.finalized &&
                          response.reviewRef === item.changeSet.reviewRef,
                        () =>
                          runtimeError(
                            "provider_finalization_required",
                            "Folder settlement recovery did not attest the exact prepared review ref.",
                            folder.folderId,
                          ),
                      ),
                      Effect.flatMap((response) =>
                        withChangesRead(folder, item).pipe(
                          Effect.map((changeSet) =>
                            decodeFolderCommitOperationItem({
                              ...item,
                              changeSet,
                              status: "finalized",
                              finalReviewRef: response.reviewRef,
                              updatedAt: new Date().toISOString(),
                            }),
                          ),
                        ),
                      ),
                    ),
                  ),
                )
            },
            { concurrency: 1 },
          )
          const cleanupPending = yield* repository.finalizePreparedSettlement({
            operation: pending.operation,
            items: finalizedItems,
          })
          if (finalizedItems.length > 0) {
            const settledItems = finalizedItems.map((item) => ({
              settlementReceipt: item.settlementReceipt,
              changeSet: {
                ...item.changeSet,
                reviewRef: item.finalReviewRef,
              },
            }))
            const settledAt = new Date().toISOString()
            const task = yield* repository.getTaskRecord(
              pending.operation.taskRef.taskId,
            )
            yield* publishSettlementAvailable(task, settledItems, settledAt)
          }
          const working = yield* liveAttemptsOf([
            cleanupPending.taskRef.taskId,
          ]).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.map((live) => live.length > 0),
          )
          if (!working)
            yield* repository.releaseSettledFolders(
              cleanupPending.taskRef.taskId,
            )
          yield* repository.putCommitOperation(
            decodeFolderCommitOperation({
              ...cleanupPending,
              status: "completed",
              updatedAt: new Date().toISOString(),
            }),
          )
        }).pipe(
          Effect.tapError((cause) =>
            Effect.gen(function* () {
              yield* repository.putCommitOperation(
                decodeFolderCommitOperation({
                  ...pending.operation,
                  status: "recovery_required",
                  updatedAt: new Date().toISOString(),
                }),
              )
              yield* recordSettlementRecoveryEvidence({
                operationId: pending.operation.operationId,
                taskId: pending.operation.taskRef.taskId,
                reason:
                  cause instanceof Error
                    ? cause.message
                    : "Provider finalization recovery failed.",
              })
            }).pipe(Effect.ignore),
          ),
        ),
      )

    const debugStartup = (phase: string) => {
      if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
        process.stderr.write(`[space-folder-runtime-startup] ${phase}\n`)
      }
    }

    debugStartup("registrations:start")

    yield* repository.listRecoverableRegistrations().pipe(
      Effect.flatMap((pending) =>
        Effect.forEach(pending, recoverRegistration, {
          concurrency: 1,
          discard: true,
        }),
      ),
      Effect.ignore,
    )

    debugStartup("registrations:finish")

    debugStartup("settlements:start")

    const settlementsRecovered = yield* Deferred.make<void>()

    yield* repository.listRecoverableSettlements().pipe(
      Effect.flatMap((pending) =>
        Effect.forEach(pending, recoverSettlement, {
          concurrency: 1,
          discard: true,
        }),
      ),
      Effect.ignore,
      Effect.ensuring(Deferred.succeed(settlementsRecovered, undefined)),
      Effect.forkIn(background),
    )

    debugStartup("ready")

    yield* contentCollection.start
    return {
      ...scope,
      restoreVersion,
      localCopyPath,
      withChangesRead,
      recoverSettlement,
      debugStartup,
      settlementsRecovered,
    }
  })
}

export type FolderRuntimeRecoveryScope = Effect.Success<
  ReturnType<typeof makeFolderRuntimeRecovery>
>
