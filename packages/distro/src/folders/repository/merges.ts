import {
  FolderMergeAuthority,
  JobFolderDecision,
} from "#outer/folders/folder-merge-authority"
import { Journal } from "#outer/journal/journal"
import {
  folderHeadAdvancedKind,
  folderVersionBundledKind,
  recordTaskLineageVersion,
} from "#outer/folders/folder-stream"
import {
  decodeFolderCommitOperation,
  decodeFolderCommitOperationItem,
  decodeFolderSettlementReceiptDetails,
  decodeSpaceFolderReceipt,
  FOLDER_SETTLEMENT_RECEIPT_SCHEMA_VERSION,
  SpaceFolderError,
  type SpaceFolderId,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray, ne } from "drizzle-orm"
import { Effect, Option } from "effect"
import {
  outerFolderCommitOperationItems,
  outerFolderCommitOperations,
  outerSpaceFolderHeads,
  outerSpaceFolderVersions,
  outerRootFolderHeads,
} from "#outer/database/space-folder-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  decodeStoredJson,
  decodeFolderSettlementChangeSet,
  decodeFolderId,
  failure,
  folderBundleIdempotencyKey,
  parseVersionRef,
  versionRecord,
  parseCommitOperation,
} from "#outer/folders/repository/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { RepositoryFoldersScope } from "#outer/folders/repository/folders"
import * as Crypto from "@outer/utils/crypto"

export function makeRepositoryMerges(scope: RepositoryFoldersScope) {
  const {
    database,
    digestCrypto,
    journal,
    recordFolderHead,
    folderStreamFailure,
    spaceOwner,
    hydrateVersion,
    recordReceipts,
    recordReceipt,
    requireFolderRow,
    requireSettlementFolder,
    assertRootOwner,
    loadTaskHeadRow,
  } = scope
  const db = database.db

  const recordSealedVersion: SpaceFolderRepositoryApi["recordSealedVersion"] = (
    actor,
    input,
  ) =>
    Effect.gen(function* () {
      const taskRow = yield* db
        .select({ rootId: taskRows.rootId, personId: taskRows.personId })
        .from(taskRows)
        .where(eq(taskRows.taskId, input.taskId))
        .limit(1)
        .get()
        .pipe(Effect.orDie)
      if (taskRow === undefined)
        return yield* Effect.fail(
          failure(
            "folder_missing",
            `Task ${input.taskId} is missing, so its sealed version has no lineage.`,
            { folderId: input.version.ref.folderId },
          ),
        )
      yield* assertRootOwner(
        actor,
        taskRow.rootId,
        "A sealed version is recorded only for the exact Task's root Task owner.",
      )
      const folder = yield* requireFolderRow(input.version.ref.folderId)
      const decision = yield* Effect.serviceOption(JobFolderDecision)
      if (Option.isSome(decision)) {
        if (
          decision.value.phase !== "stage" ||
          decision.value.folderId !== input.version.ref.folderId ||
          decision.value.taskId !== input.taskId
        )
          return yield* Effect.fail(
            failure(
              "folder_authorization_denied",
              "The job's file is outside this Task's authorized change.",
            ),
          )
        yield* decision.value.verify
      }
      const seal = recordTaskLineageVersion({
        database,
        owner: yield* spaceOwner(folder.spaceId),
        spaceId: folder.spaceId,
        author: { kind: "runtime", personId: taskRow.personId },
        rootId: taskRow.rootId,
        version: versionRecord(input.version),
        idempotencyKey: `folder-version:sealed:${input.copyId}:${input.version.ref.versionId}`,
        precondition: Effect.void,
      }).pipe(
        Effect.provideService(Journal, journal),
        Effect.provideService(Crypto.Crypto, digestCrypto),
        Effect.mapError(folderStreamFailure),
      )
      if (Option.isSome(decision)) {
        yield* withSqliteTransaction(
          seal.pipe(Effect.andThen(decision.value.record(input.version))),
          database,
        )
        return yield* Effect.void
      }
      yield* seal
      return yield* Effect.void
    })

  const commitPreparedSettlement: SpaceFolderRepositoryApi["commitPreparedSettlement"] =
    (actor, settlement, leadBundles) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const existingRow = yield* db
            .select()
            .from(outerFolderCommitOperations)
            .where(
              and(
                eq(
                  outerFolderCommitOperations.taskId,
                  settlement.operation.taskRef.taskId,
                ),
                eq(
                  outerFolderCommitOperations.idempotencyKey,
                  settlement.operation.idempotencyKey,
                ),
              ),
            )
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          if (
            existingRow &&
            new Set([
              "cas_committed",
              "finalizing",
              "cleanup_pending",
              "completed",
            ]).has(existingRow.status)
          ) {
            return parseCommitOperation(existingRow)
          }
          if (
            settlement.operation.expectedHeads.length !==
            settlement.operation.preparedVersions.length
          ) {
            return yield* Effect.fail(
              failure(
                "settlement_commit_failed",
                "Prepared settlement must contain one expected head per version.",
              ),
            )
          }
          const canonical = settlement.operation.headScope.scope === "canonical"
          if (canonical) {
            const authority = yield* Effect.serviceOption(FolderMergeAuthority)
            if (
              Option.isNone(authority) ||
              authority.value.operationId !== settlement.operation.operationId
            ) {
              return yield* Effect.fail(
                failure(
                  "folder_authorization_denied",
                  "Canonical settlement requires the folder merge's exact transaction authority.",
                ),
              )
            }
            yield* authority.value.verify
          }
          const settlingTaskRow = yield* db
            .select({ rootId: taskRows.rootId, personId: taskRows.personId })
            .from(taskRows)
            .where(eq(taskRows.taskId, settlement.operation.taskRef.taskId))
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          const settlingRootId =
            settlement.operation.headScope.scope === "root"
              ? settlement.operation.headScope.rootRef.taskId
              : settlingTaskRow?.rootId
          if (!settlingTaskRow || settlingTaskRow.rootId !== settlingRootId) {
            return yield* Effect.fail(
              failure(
                "folder_authorization_denied",
                "Settlement head scope must belong to its Task.",
              ),
            )
          }
          const author = {
            kind: "runtime" as const,
            personId: settlingTaskRow.personId,
          }
          yield* assertRootOwner(
            actor,
            settlingRootId,
            "Registered Folder reads and settlement require the exact Task's root Task owner.",
          )
          const expectedByFolder = new Map(
            settlement.operation.expectedHeads.map((head) => [
              head.folderId,
              head,
            ]),
          )
          const now = new Date().toISOString()
          const participants: Array<{
            readonly folderId: SpaceFolderId
            readonly expectedVersionId: string
            readonly headRow: {
              readonly versionId: string
              readonly headRevision: number
              readonly folderGeneration: number
            }
          }> = []
          for (const version of settlement.operation.preparedVersions) {
            const folder = yield* requireSettlementFolder(
              actor,
              settlement.operation.taskRef.taskId,
              version.ref.folderId,
              canonical,
            )
            const expected = expectedByFolder.get(version.ref.folderId)
            if (
              !expected ||
              version.parentVersionRef?.versionId !== expected.versionId ||
              version.ref.folderGeneration !== folder.generation
            ) {
              return yield* Effect.fail(
                failure(
                  "folder_head_conflict",
                  "Prepared settlement does not descend from its declared root Task head.",
                  { folderId: version.ref.folderId },
                ),
              )
            }
            const canonicalRow = canonical
              ? yield* db
                  .select()
                  .from(outerSpaceFolderHeads)
                  .where(
                    eq(outerSpaceFolderHeads.folderId, version.ref.folderId),
                  )
                  .get()
                  .pipe(Effect.orDie)
              : undefined
            const headRow = canonical
              ? canonicalRow && {
                  versionId: canonicalRow.versionId,
                  folderGeneration: canonicalRow.generation,
                  headRevision: 0,
                }
              : yield* loadTaskHeadRow(settlingRootId, version.ref.folderId)
            if (!headRow || headRow.folderGeneration !== folder.generation) {
              return yield* Effect.fail(
                failure(
                  "folder_head_conflict",
                  "The settling root Task holds no current head for this Folder.",
                  { folderId: version.ref.folderId },
                ),
              )
            }
            participants.push({
              folderId: version.ref.folderId,
              expectedVersionId: expected.versionId,
              headRow,
            })
          }
          const conflicted = participants.some(
            ({ headRow, expectedVersionId }) =>
              headRow.versionId !== expectedVersionId,
          )
          if (canonical && conflicted) {
            return yield* Effect.fail(
              failure(
                "folder_head_conflict",
                "The canonical heads moved before the merge; prepare and check the candidate again.",
              ),
            )
          }

          for (const version of settlement.operation.preparedVersions) {
            const recorded = yield* db
              .select({ versionId: outerSpaceFolderVersions.versionId })
              .from(outerSpaceFolderVersions)
              .where(
                eq(outerSpaceFolderVersions.versionId, version.ref.versionId),
              )
              .get()
              .pipe(Effect.orDie)
            if (recorded)
              return yield* Effect.fail(
                failure(
                  "settlement_commit_failed",
                  "The prepared version identity is already recorded.",
                  { folderId: version.ref.folderId },
                ),
              )
            const folder = yield* requireFolderRow(version.ref.folderId)
            const owner = yield* spaceOwner(folder.spaceId)
            const participant = participants.find(
              (candidate) => candidate.folderId === version.ref.folderId,
            )!
            if (!canonical) {
              yield* recordTaskLineageVersion({
                database,
                owner,
                spaceId: folder.spaceId,
                author,
                rootId: settlingRootId,
                version: versionRecord(version),
                idempotencyKey: `folder-version:${settlement.operation.operationId}:${version.ref.folderId}`,
                precondition: Effect.void,
              }).pipe(
                Effect.provideService(Journal, journal),
                Effect.provideService(Crypto.Crypto, digestCrypto),
                Effect.mapError(folderStreamFailure),
              )
              if (conflicted) continue
              yield* db
                .update(outerRootFolderHeads)
                .set({
                  versionId: version.ref.versionId,
                  headRevision: participant.headRow.headRevision + 1,
                  folderGeneration: version.ref.folderGeneration,
                  originJson: JSON.stringify({
                    kind: "task_settlement",
                    operationId: settlement.operation.operationId,
                    taskRef: settlement.operation.taskRef,
                  }),
                  updatedAt: now,
                })
                .where(
                  and(
                    eq(outerRootFolderHeads.rootId, settlingRootId),
                    eq(outerRootFolderHeads.folderId, version.ref.folderId),
                    eq(
                      outerRootFolderHeads.versionId,
                      participant.expectedVersionId,
                    ),
                    eq(
                      outerRootFolderHeads.headRevision,
                      participant.headRow.headRevision,
                    ),
                  ),
                )
                .pipe(Effect.orDie)
              const advanced = yield* loadTaskHeadRow(
                settlingRootId,
                version.ref.folderId,
              )
              if (advanced?.versionId !== version.ref.versionId) {
                return yield* Effect.fail(
                  failure(
                    "settlement_commit_failed",
                    "The root Task head could not be advanced atomically.",
                    { folderId: version.ref.folderId },
                  ),
                )
              }
              continue
            }
            const leadBundle = leadBundles?.get(version.ref.versionId)
            yield* recordFolderHead({
              head: {
                folderId: version.ref.folderId,
                spaceId: folder.spaceId,
                ownerPrincipal: owner,
              },
              kind: folderHeadAdvancedKind,
              author,
              idempotencyKey: `folder-head:${settlement.operation.operationId}:${version.ref.folderId}`,
              input: {
                operationId: settlement.operation.operationId,
                versionId: version.ref.versionId,
                expectedVersionId: participant.expectedVersionId,
              },
              ...(leadBundle === undefined
                ? {}
                : { extraContent: [leadBundle.address] }),
              decide: Effect.gen(function* () {
                const head = yield* db
                  .select({
                    versionId: outerSpaceFolderHeads.versionId,
                    rules: outerSpaceFolderVersions.rulesDigest,
                  })
                  .from(outerSpaceFolderHeads)
                  .innerJoin(
                    outerSpaceFolderVersions,
                    eq(
                      outerSpaceFolderVersions.versionId,
                      outerSpaceFolderHeads.versionId,
                    ),
                  )
                  .where(
                    eq(outerSpaceFolderHeads.folderId, version.ref.folderId),
                  )
                  .get()
                  .pipe(Effect.orDie)
                if (head?.versionId !== participant.expectedVersionId)
                  return yield* Effect.fail(
                    failure(
                      "folder_head_conflict",
                      "The canonical head moved before this merge held its seat; reprepare against the new head.",
                      { folderId: version.ref.folderId },
                    ),
                  )
                return {
                  value: yield* folderHeadAdvancedKind.encode({
                    version: {
                      ...versionRecord(version),
                      parentVersionId: participant.expectedVersionId,
                    },
                    expectedVersionId: participant.expectedVersionId,
                    settlement: {
                      operationId: settlement.operation.operationId,
                      taskId: settlement.operation.taskRef.taskId,
                    },
                    rules: head.rules,
                  }),
                }
              }),
            }).pipe(Effect.mapError(folderStreamFailure))
            if (leadBundle !== undefined) {
              yield* scope
                .recordFolderStream({
                  folder: {
                    folderId: version.ref.folderId,
                    spaceId: folder.spaceId,
                    ownerPrincipal: owner,
                  },
                  kind: folderVersionBundledKind,
                  author,
                  idempotencyKey: folderBundleIdempotencyKey(
                    version.ref.folderId,
                    version.ref.versionId,
                  ),
                  input: {
                    folderId: version.ref.folderId,
                    versionId: version.ref.versionId,
                  },
                  decide: Effect.gen(function* () {
                    return {
                      value: yield* folderVersionBundledKind.encode({
                        versionId: version.ref.versionId,
                        leadBundle,
                      }),
                    }
                  }),
                })
                .pipe(Effect.mapError(folderStreamFailure))
            }
          }
          const taskId = settlement.operation.taskRef.taskId
          const completed = decodeFolderCommitOperation({
            ...settlement.operation,
            status: "cas_committed",
            headOutcome: conflicted ? "conflicted" : "advanced",
            updatedAt: now,
          })
          yield* db
            .insert(outerFolderCommitOperations)
            .values({
              createdAt: completed.createdAt,
              idempotencyKey: completed.idempotencyKey,
              operationId: completed.operationId,
              operationJson: JSON.stringify(completed),
              status: completed.status,
              updatedAt: completed.updatedAt,
              taskId,
            })
            .onConflictDoUpdate({
              target: [
                outerFolderCommitOperations.taskId,
                outerFolderCommitOperations.idempotencyKey,
              ],
              set: {
                operationJson: JSON.stringify(completed),
                status: completed.status,
                updatedAt: completed.updatedAt,
              },
            })
            .pipe(Effect.orDie)
          for (const item of settlement.items) {
            yield* db
              .insert(outerFolderCommitOperationItems)
              .values({
                itemId: item.itemId,
                operationId: item.operationId,
                folderId: item.folderId,
                kindId: item.kindId,
                expectedHeadVersionId: item.expectedHead.versionId,
                preparedVersionId: item.preparedVersion.ref.versionId,
                preparationId: item.preparationId,
                status: "cas_committed",
                changeSetJson: JSON.stringify(item.changeSet),
                settlementReceiptJson: JSON.stringify(item.settlementReceipt),
                finalReviewRef: null,
                createdAt: item.createdAt,
                updatedAt: now,
              })
              .onConflictDoNothing()
              .pipe(Effect.orDie)
          }
          if (canonical) {
            const authority = yield* Effect.serviceOption(FolderMergeAuthority)
            if (Option.isSome(authority)) yield* authority.value.inCommit
            const decision = yield* Effect.serviceOption(JobFolderDecision)
            if (Option.isSome(decision)) {
              const job = decision.value
              const [version] = settlement.operation.preparedVersions
              if (
                job.phase !== "merge" ||
                job.taskId !== settlement.operation.taskRef.taskId ||
                !version ||
                settlement.operation.preparedVersions.length !== 1 ||
                version.ref.folderId !== job.folderId
              )
                return yield* Effect.fail(
                  failure(
                    "folder_authorization_denied",
                    "The job authorizes one approved Folder change.",
                  ),
                )
              yield* job.record(version)
            }
          }
          return completed
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "settlement_commit_failed",
                "Atomic folder settlement failed.",
                { cause },
              ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
      )

  const recordDecidedSettlement: SpaceFolderRepositoryApi["recordDecidedSettlement"] =
    (settlement) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const operation = settlement.operation
          yield* db
            .insert(outerFolderCommitOperations)
            .values({
              createdAt: operation.createdAt,
              idempotencyKey: operation.idempotencyKey,
              operationId: operation.operationId,
              operationJson: JSON.stringify(operation),
              status: operation.status,
              updatedAt: operation.updatedAt,
              taskId: operation.taskRef.taskId,
            })
            .onConflictDoNothing()
          for (const item of settlement.items)
            yield* db
              .insert(outerFolderCommitOperationItems)
              .values({
                itemId: item.itemId,
                operationId: item.operationId,
                folderId: item.folderId,
                kindId: item.kindId,
                expectedHeadVersionId: item.expectedHead.versionId,
                preparedVersionId: item.preparedVersion.ref.versionId,
                preparationId: item.preparationId,
                status: item.status,
                changeSetJson: JSON.stringify(item.changeSet),
                settlementReceiptJson: JSON.stringify(item.settlementReceipt),
                finalReviewRef: item.finalReviewRef,
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
              })
              .onConflictDoNothing()
          yield* recordReceipts([
            ...new Map(
              settlement.items.map((item) => [
                item.settlementReceipt.receiptId,
                item.settlementReceipt,
              ]),
            ).values(),
          ])
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          failure(
            "settlement_commit_failed",
            "A merge another computer decided could not be recorded here.",
            { cause },
          ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
      )

  const stagePreparedSettlementItem: SpaceFolderRepositoryApi["stagePreparedSettlementItem"] =
    (actor, item) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const operationRow = yield* db
            .select()
            .from(outerFolderCommitOperations)
            .where(
              eq(outerFolderCommitOperations.operationId, item.operationId),
            )
            .get()
            .pipe(Effect.orDie)
          if (!operationRow || operationRow.status !== "preparing") {
            return yield* Effect.fail(
              failure(
                "settlement_commit_failed",
                "Provider preparation has no active durable settlement owner.",
                { folderId: item.folderId },
              ),
            )
          }
          const folder = yield* requireSettlementFolder(
            actor,
            operationRow.taskId,
            item.folderId,
          )
          const taskRow = yield* db
            .select({ rootId: taskRows.rootId })
            .from(taskRows)
            .where(eq(taskRows.taskId, operationRow.taskId))
            .get()
            .pipe(Effect.orDie)
          const canonical =
            parseCommitOperation(operationRow).headScope.scope === "canonical"
          const canonicalHead = canonical
            ? yield* db
                .select({ versionId: outerSpaceFolderHeads.versionId })
                .from(outerSpaceFolderHeads)
                .where(eq(outerSpaceFolderHeads.folderId, item.folderId))
                .get()
                .pipe(Effect.orDie)
            : undefined
          if (
            canonical &&
            canonicalHead?.versionId !== item.expectedHead.versionId
          )
            return yield* Effect.fail(
              failure(
                "folder_head_conflict",
                "The folder's head moved after this merge read it; prepare it again.",
                { folderId: item.folderId },
              ),
            )
          const sourceValid = canonical && item.workspaceId === null
          if (
            !taskRow ||
            !sourceValid ||
            item.preparedVersion.parentVersionRef?.versionId !==
              item.expectedHead.versionId ||
            folder.generation !== item.preparedVersion.ref.folderGeneration
          ) {
            return yield* Effect.fail(
              failure(
                "settlement_commit_failed",
                "Preparation does not match its Task's exact Folder inputs.",
                { folderId: item.folderId },
              ),
            )
          }
          const existingItem = yield* db
            .select()
            .from(outerFolderCommitOperationItems)
            .where(
              and(
                eq(
                  outerFolderCommitOperationItems.operationId,
                  item.operationId,
                ),
                eq(outerFolderCommitOperationItems.folderId, item.folderId),
              ),
            )
            .get()
            .pipe(Effect.orDie)
          if (existingItem) {
            const existing = yield* getSettlementByIdempotency(
              parseCommitOperation(operationRow).taskRef.taskId,
              parseCommitOperation(operationRow).idempotencyKey,
            )
            const hydrated = existing?.items.find(
              (candidate) => candidate.folderId === item.folderId,
            )
            if (
              !hydrated ||
              JSON.stringify(hydrated) !== JSON.stringify(item)
            ) {
              return yield* Effect.fail(
                failure(
                  "settlement_commit_failed",
                  "The settlement item identity is already bound to different bytes.",
                  { folderId: item.folderId },
                ),
              )
            }
            return hydrated
          }
          yield* db.insert(outerFolderCommitOperationItems).values({
            itemId: item.itemId,
            operationId: item.operationId,
            folderId: item.folderId,
            kindId: item.kindId,
            expectedHeadVersionId: item.expectedHead.versionId,
            preparedVersionId: item.preparedVersion.ref.versionId,
            preparationId: item.preparationId,
            status: "prepared",
            changeSetJson: JSON.stringify(item.changeSet),
            settlementReceiptJson: JSON.stringify(item.settlementReceipt),
            finalReviewRef: null,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
          })
          const current = parseCommitOperation(operationRow)
          const expectedHeads = [
            ...current.expectedHeads,
            item.expectedHead,
          ].sort((left, right) => left.folderId.localeCompare(right.folderId))
          const preparedVersions = [
            ...current.preparedVersions,
            item.preparedVersion,
          ].sort((left, right) =>
            left.ref.folderId.localeCompare(right.ref.folderId),
          )
          const updated = decodeFolderCommitOperation({
            ...current,
            expectedHeads,
            preparedVersions,
            updatedAt: item.updatedAt,
          })
          yield* db
            .update(outerFolderCommitOperations)
            .set({
              operationJson: JSON.stringify(updated),
              updatedAt: updated.updatedAt,
            })
            .where(
              eq(outerFolderCommitOperations.operationId, item.operationId),
            )
          return item
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "settlement_commit_failed",
                "Provider preparation could not be durably staged.",
                { folderId: item.folderId, cause },
              ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
      )

  const failPreparedSettlement: SpaceFolderRepositoryApi["failPreparedSettlement"] =
    (operationId) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const now = new Date().toISOString()
          const row = yield* db
            .select()
            .from(outerFolderCommitOperations)
            .where(eq(outerFolderCommitOperations.operationId, operationId))
            .get()
            .pipe(Effect.orDie)
          if (!row) return yield* Effect.void
          if (!["preparing", "prepared", "conflicted"].includes(row.status))
            return yield* Effect.fail(
              failure(
                "folder_authorization_denied",
                "A committed Folder operation cannot be discarded.",
              ),
            )
          const operation = decodeFolderCommitOperation({
            ...parseCommitOperation(row),
            status: "conflicted",
            updatedAt: now,
          })
          yield* Effect.all(
            [
              db
                .update(outerFolderCommitOperations)
                .set({
                  status: "conflicted",
                  operationJson: JSON.stringify(operation),
                  updatedAt: now,
                })
                .where(
                  eq(outerFolderCommitOperations.operationId, operationId),
                ),
              db
                .update(outerFolderCommitOperationItems)
                .set({ status: "failed", updatedAt: now })
                .where(
                  eq(outerFolderCommitOperationItems.operationId, operationId),
                ),
            ],
            { discard: true },
          ).pipe(Effect.orDie)
          return yield* Effect.void
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          failure(
            "settlement_commit_failed",
            "Conflicted provider preparation could not be retired.",
            { cause },
          ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
      )

  const markSettlementItemsFinalizing: SpaceFolderRepositoryApi["markSettlementItemsFinalizing"] =
    (operationId) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerFolderCommitOperations)
            .where(eq(outerFolderCommitOperations.operationId, operationId))
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          if (!row) {
            return yield* Effect.fail(
              failure(
                "settlement_commit_failed",
                "Folder commit operation does not exist.",
              ),
            )
          }
          const existing = parseCommitOperation(row)
          if (
            existing.status === "cleanup_pending" ||
            existing.status === "completed"
          ) {
            return yield* Effect.fail(
              failure(
                "settlement_commit_failed",
                "Folder commit operation has already finalized.",
              ),
            )
          }
          const now = new Date().toISOString()
          const operation = decodeFolderCommitOperation({
            ...existing,
            status: "finalizing",
            updatedAt: now,
          })
          yield* Effect.all(
            [
              db
                .update(outerFolderCommitOperations)
                .set({
                  status: operation.status,
                  operationJson: JSON.stringify(operation),
                  updatedAt: now,
                })
                .where(
                  eq(outerFolderCommitOperations.operationId, operationId),
                ),
              db
                .update(outerFolderCommitOperationItems)
                .set({ status: "finalizing", updatedAt: now })
                .where(
                  and(
                    eq(
                      outerFolderCommitOperationItems.operationId,
                      operationId,
                    ),
                    ne(outerFolderCommitOperationItems.status, "finalized"),
                  ),
                ),
            ],
            { discard: true },
          ).pipe(Effect.orDie)
          return undefined
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "settlement_commit_failed",
                "Folder settlement could not enter finalization.",
                { cause },
              ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
      )

  const finalizePreparedSettlement: SpaceFolderRepositoryApi["finalizePreparedSettlement"] =
    (settlement) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const now = new Date().toISOString()
          for (const item of settlement.items) {
            if (item.status !== "finalized") {
              return yield* Effect.fail(
                failure(
                  "provider_finalization_required",
                  "Every Folder provider must finalize before settled versions become available.",
                  { folderId: item.folderId },
                ),
              )
            }
            const changeSet = decodeFolderSettlementChangeSet({
              ...item.changeSet,
              reviewRef: item.finalReviewRef,
            })
            yield* db
              .update(outerFolderCommitOperationItems)
              .set({
                status: "finalized",
                finalReviewRef: item.finalReviewRef,
                changeSetJson: JSON.stringify(changeSet),
                updatedAt: now,
              })
              .where(eq(outerFolderCommitOperationItems.itemId, item.itemId))
              .pipe(Effect.orDie)
          }

          if (settlement.operation.headOutcome === "pending") {
            return yield* Effect.fail(
              failure(
                "settlement_commit_failed",
                "Folder settlement cannot finalize before its head compare-and-swap.",
              ),
            )
          }
          if (settlement.items.length > 0) {
            const firstItem = settlement.items[0]!
            const details = decodeFolderSettlementReceiptDetails({
              schemaVersion: FOLDER_SETTLEMENT_RECEIPT_SCHEMA_VERSION,
              operationId: settlement.operation.operationId,
              taskRef: settlement.operation.taskRef,
              idempotencyKey: settlement.operation.idempotencyKey,
              headScope: settlement.operation.headScope,
              headOutcome: settlement.operation.headOutcome,
              verificationState: "passed",
              items: settlement.items.map((item) => ({
                folderId: item.folderId,
                workspaceId: item.workspaceId,
                expectedHead: item.expectedHead,
                outputVersionRef: item.preparedVersion.ref,
                preparationId: item.preparationId,
                finalReviewRef: item.finalReviewRef,
                changeSummary: {
                  fileChangeCount: item.changeSet.changes.length,
                  textDiffCount: item.changeSet.textDiffs.length,
                  truncated: item.changeSet.truncated,
                  fullDiffArtifactId: item.changeSet.fullDiffArtifactId,
                },
                verification: {
                  state: "passed",
                  providerAttestation:
                    item.preparedVersion.ref.providerAttestation,
                  providerEvidence: item.changeSet.providerEvidence,
                },
              })),
            })
            const settlementReceipt = decodeSpaceFolderReceipt({
              ...firstItem.settlementReceipt,
              folderId: null,
              credentialBinding: null,
              details,
            })
            yield* recordReceipt(settlementReceipt)
            yield* db
              .update(outerFolderCommitOperationItems)
              .set({
                settlementReceiptJson: JSON.stringify(settlementReceipt),
                updatedAt: now,
              })
              .where(
                eq(
                  outerFolderCommitOperationItems.operationId,
                  settlement.operation.operationId,
                ),
              )
              .pipe(Effect.orDie)
          }

          const completed = decodeFolderCommitOperation({
            ...settlement.operation,
            status: "cleanup_pending",
            updatedAt: now,
          })
          yield* db
            .update(outerFolderCommitOperations)
            .set({
              status: completed.status,
              operationJson: JSON.stringify(completed),
              updatedAt: now,
            })
            .where(
              eq(
                outerFolderCommitOperations.operationId,
                completed.operationId,
              ),
            )
            .pipe(Effect.orDie)
          return completed
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "provider_finalization_required",
                "Canonical Folder settlement finalization failed.",
                { cause },
              ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
      )

  const preparedItemVersion = (
    operation: ReturnType<typeof parseCommitOperation>,
    item: typeof outerFolderCommitOperationItems.$inferSelect,
    recorded: typeof outerSpaceFolderVersions.$inferSelect | undefined,
  ) =>
    recorded === undefined
      ? Effect.succeed(
          operation.preparedVersions.find(
            (version) => version.ref.versionId === item.preparedVersionId,
          ) ?? null,
        )
      : hydrateVersion(recorded)

  const listRecoverableSettlements: SpaceFolderRepositoryApi["listRecoverableSettlements"] =
    () =>
      Effect.gen(function* () {
        const operationRows = yield* db
          .select()
          .from(outerFolderCommitOperations)
          .where(
            inArray(outerFolderCommitOperations.status, [
              "cas_committed",
              "finalizing",
              "recovery_required",
              "cleanup_pending",
            ]),
          )
          .orderBy(asc(outerFolderCommitOperations.createdAt))
          .all()
          .pipe(Effect.orDie)
        return yield* Effect.forEach(operationRows, (operationRow) =>
          Effect.gen(function* () {
            const itemRows = yield* db
              .select()
              .from(outerFolderCommitOperationItems)
              .where(
                eq(
                  outerFolderCommitOperationItems.operationId,
                  operationRow.operationId,
                ),
              )
              .orderBy(asc(outerFolderCommitOperationItems.folderId))
              .all()
              .pipe(Effect.orDie)
            const items = yield* Effect.forEach(itemRows, (itemRow) =>
              Effect.gen(function* () {
                const versionRows = yield* db
                  .select()
                  .from(outerSpaceFolderVersions)
                  .where(
                    inArray(outerSpaceFolderVersions.versionId, [
                      itemRow.expectedHeadVersionId,
                      itemRow.preparedVersionId,
                    ]),
                  )
                  .all()
                  .pipe(Effect.orDie)
                const expectedRow = versionRows.find(
                  (row) => row.versionId === itemRow.expectedHeadVersionId,
                )
                const preparedRow = versionRows.find(
                  (row) => row.versionId === itemRow.preparedVersionId,
                )
                const preparedVersion = yield* preparedItemVersion(
                  parseCommitOperation(operationRow),
                  itemRow,
                  preparedRow,
                )
                if (!expectedRow || !preparedVersion) {
                  return yield* Effect.fail(
                    failure(
                      "recovery_required",
                      "A durable settlement item references a missing version.",
                      { folderId: decodeFolderId(itemRow.folderId) },
                    ),
                  )
                }
                return decodeFolderCommitOperationItem({
                  itemId: itemRow.itemId,
                  operationId: itemRow.operationId,
                  folderId: itemRow.folderId,
                  kindId: itemRow.kindId,
                  expectedHead: parseVersionRef(expectedRow),
                  preparedVersion,
                  workspaceId: null,
                  preparationId: itemRow.preparationId,
                  status: itemRow.status,
                  changeSet: decodeFolderSettlementChangeSet(
                    decodeStoredJson(itemRow.changeSetJson),
                  ),
                  settlementReceipt: decodeSpaceFolderReceipt(
                    decodeStoredJson(itemRow.settlementReceiptJson),
                  ),
                  finalReviewRef: itemRow.finalReviewRef,
                  createdAt: itemRow.createdAt,
                  updatedAt: itemRow.updatedAt,
                })
              }),
            )
            return {
              operation: parseCommitOperation(operationRow),
              items,
            }
          }),
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "recovery_required",
                "Recoverable Folder settlements could not be listed.",
                { cause },
              ),
        ),
      )

  const getSettlementByIdempotency: SpaceFolderRepositoryApi["getSettlementByIdempotency"] =
    (taskId, idempotencyKey) =>
      Effect.gen(function* () {
        const operationRow = yield* db
          .select()
          .from(outerFolderCommitOperations)
          .where(
            and(
              eq(outerFolderCommitOperations.taskId, taskId),
              eq(outerFolderCommitOperations.idempotencyKey, idempotencyKey),
            ),
          )
          .get()
          .pipe(Effect.orDie)
        if (!operationRow) return null
        const itemRows = yield* db
          .select()
          .from(outerFolderCommitOperationItems)
          .where(
            eq(
              outerFolderCommitOperationItems.operationId,
              operationRow.operationId,
            ),
          )
          .orderBy(asc(outerFolderCommitOperationItems.folderId))
          .all()
          .pipe(Effect.orDie)
        const items = yield* Effect.forEach(itemRows, (itemRow) =>
          Effect.gen(function* () {
            const versionRows = yield* db
              .select()
              .from(outerSpaceFolderVersions)
              .where(
                inArray(outerSpaceFolderVersions.versionId, [
                  itemRow.expectedHeadVersionId,
                  itemRow.preparedVersionId,
                ]),
              )
              .all()
              .pipe(Effect.orDie)
            const expectedRow = versionRows.find(
              (row) => row.versionId === itemRow.expectedHeadVersionId,
            )
            const preparedRow = versionRows.find(
              (row) => row.versionId === itemRow.preparedVersionId,
            )
            const preparedVersion = yield* preparedItemVersion(
              parseCommitOperation(operationRow),
              itemRow,
              preparedRow,
            )
            if (!expectedRow || !preparedVersion) {
              return yield* Effect.fail(
                failure(
                  "recovery_required",
                  "A durable settlement item references a missing version.",
                  { folderId: decodeFolderId(itemRow.folderId) },
                ),
              )
            }
            return decodeFolderCommitOperationItem({
              itemId: itemRow.itemId,
              operationId: itemRow.operationId,
              folderId: itemRow.folderId,
              kindId: itemRow.kindId,
              expectedHead: parseVersionRef(expectedRow),
              preparedVersion,
              workspaceId: null,
              preparationId: itemRow.preparationId,
              status: itemRow.status,
              changeSet: decodeFolderSettlementChangeSet(
                decodeStoredJson(itemRow.changeSetJson),
              ),
              settlementReceipt: decodeSpaceFolderReceipt(
                decodeStoredJson(itemRow.settlementReceiptJson),
              ),
              finalReviewRef: itemRow.finalReviewRef,
              createdAt: itemRow.createdAt,
              updatedAt: itemRow.updatedAt,
            })
          }),
        )
        return { operation: parseCommitOperation(operationRow), items }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "recovery_required",
                "Folder settlement replay state could not be loaded.",
                { cause },
              ),
        ),
      )

  const putCommitOperation: SpaceFolderRepositoryApi["putCommitOperation"] = (
    operation,
  ) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const existing = yield* db
          .select()
          .from(outerFolderCommitOperations)
          .where(
            and(
              eq(outerFolderCommitOperations.taskId, operation.taskRef.taskId),
              eq(
                outerFolderCommitOperations.idempotencyKey,
                operation.idempotencyKey,
              ),
            ),
          )
          .get()
          .pipe(Effect.orDie)
        if (existing && existing.operationId !== operation.operationId) {
          return parseCommitOperation(existing)
        }
        if (existing) {
          yield* db
            .update(outerFolderCommitOperations)
            .set({
              operationJson: JSON.stringify(operation),
              status: operation.status,
              updatedAt: operation.updatedAt,
            })
            .where(
              eq(
                outerFolderCommitOperations.operationId,
                operation.operationId,
              ),
            )
          return operation
        }
        yield* db.insert(outerFolderCommitOperations).values({
          createdAt: operation.createdAt,
          idempotencyKey: operation.idempotencyKey,
          operationId: operation.operationId,
          operationJson: JSON.stringify(operation),
          status: operation.status,
          updatedAt: operation.updatedAt,
          taskId: operation.taskRef.taskId,
        })
        return operation
      }),
      database,
    ).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "settlement_commit_failed",
              "Folder commit operation persistence failed.",
              { cause },
            ),
      ),
      Effect.provideService(SqliteGatewayDatabase, database),
    )
  return {
    ...scope,
    recordSealedVersion,
    commitPreparedSettlement,
    recordDecidedSettlement,
    stagePreparedSettlementItem,
    failPreparedSettlement,
    markSettlementItemsFinalizing,
    finalizePreparedSettlement,
    preparedItemVersion,
    listRecoverableSettlements,
    getSettlementByIdempotency,
    putCommitOperation,
  }
}
