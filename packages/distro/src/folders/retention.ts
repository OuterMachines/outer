import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq, inArray, type SQL, type SQLWrapper } from "drizzle-orm"
import { Effect } from "effect"
import { Path } from "effect/Path"
import {
  currentTreeRoot,
  removeSealedTree,
  spaceFoldersRoot,
} from "#outer/folders/current-tree-files"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import {
  outerFolderCommitOperationItems,
  outerFolderCommitOperations,
  outerFolderCustodies,
  outerFolderFetchGrants,
  outerFolderProviderPreparations,
  outerSpaceFolderHeads,
  outerSpaceFolders,
  outerSpaceFolderVersions,
  outerRootFolderHeads,
} from "#outer/database/space-folder-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { taskBranchVersions } from "#outer/folders/task-version-schema"
import {
  diffArtifactIdsIn,
  FolderContentCollector,
} from "#outer/folders/content-collection"
import * as BunServices from "@outer/utils/bun-services"

function erasedDiffArtifacts(items: SQL) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const found = new Set<string>()
    for (const row of yield* db
      .select({ json: outerFolderCommitOperationItems.changeSetJson })
      .from(outerFolderCommitOperationItems)
      .where(items)
      .all())
      for (const artifactId of diffArtifactIdsIn(row.json))
        found.add(artifactId)
    return [...found]
  })
}

function collectAfterCommit(
  key: string,
  diffArtifactIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const collector = yield* Effect.serviceOption(FolderContentCollector)
    if (collector._tag === "None") return
    yield* afterSqliteTransactionCommit(
      collector.value.afterErasure({ diffArtifactIds }),
      yield* SqliteGatewayDatabase,
      `folder-content-collection:${key}`,
    )
  })
}

export function eraseTaskFolderRecordsForRetention(rootId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    yield* eraseFolderRecordsOfTasks(
      db
        .select({ id: taskRows.taskId })
        .from(taskRows)
        .where(eq(taskRows.rootId, rootId)),
    )
    yield* db
      .delete(outerRootFolderHeads)
      .where(eq(outerRootFolderHeads.rootId, rootId))
      .run()
  })
}

export function eraseFolderRecordsOfTasks(
  tasks: ReadonlyArray<string> | SQLWrapper,
) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const taskIds = Array.isArray(tasks) ? [...tasks] : tasks
    const operations = db
      .select({ id: outerFolderCommitOperations.operationId })
      .from(outerFolderCommitOperations)
      .where(inArray(outerFolderCommitOperations.taskId, taskIds))
    const diffArtifactIds = yield* erasedDiffArtifacts(
      inArray(outerFolderCommitOperationItems.operationId, operations),
    )
    for (const table of [
      outerFolderProviderPreparations,
      outerFolderCommitOperationItems,
    ])
      yield* db
        .delete(table)
        .where(inArray(table.operationId, operations))
        .run()
    yield* db
      .delete(outerFolderCommitOperations)
      .where(inArray(outerFolderCommitOperations.taskId, taskIds))
      .run()
    yield* db
      .delete(outerFolderFetchGrants)
      .where(inArray(outerFolderFetchGrants.taskId, taskIds))
      .run()
    yield* db
      .delete(taskBranchVersions)
      .where(inArray(taskBranchVersions.taskId, taskIds))
      .run()
    if (diffArtifactIds.length > 0)
      yield* collectAfterCommit(`tasks:${diffArtifactIds[0]}`, diffArtifactIds)
  })
}

export function eraseSpaceFolderRecords(spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { db } = database
    const erased = yield* db
      .select({ id: outerSpaceFolders.folderId })
      .from(outerSpaceFolders)
      .where(eq(outerSpaceFolders.spaceId, spaceId))
      .all()
    if (database.path !== ":memory:" && erased.length > 0)
      yield* afterSqliteTransactionCommit(
        Effect.gen(function* () {
          const path = yield* Path
          const foldersRoot = spaceFoldersRoot(path, database.path)
          for (const folder of erased) {
            yield* removeSealedTree(
              currentTreeRoot(path, foldersRoot, folder.id),
            )
            yield* removeSealedTree(
              path.join(foldersRoot, "custody", encodeURIComponent(folder.id)),
            )
          }
        }).pipe(
          Effect.provide(BunServices.layer),
          Effect.catch((cause) =>
            Effect.logWarning(
              "An erased Space's folder trees could not be removed.",
              { spaceId, cause },
            ),
          ),
        ),
        database,
        `space-folder-current-trees:${spaceId}`,
      )
    const folders = db
      .select({ id: outerSpaceFolders.folderId })
      .from(outerSpaceFolders)
      .where(eq(outerSpaceFolders.spaceId, spaceId))
    const diffArtifactIds = yield* erasedDiffArtifacts(
      inArray(outerFolderCommitOperationItems.folderId, folders),
    )
    for (const table of [
      outerFolderProviderPreparations,
      outerFolderCommitOperationItems,
      outerFolderCustodies,
      outerRootFolderHeads,
      outerSpaceFolderHeads,
    ])
      yield* db.delete(table).where(inArray(table.folderId, folders)).run()
    yield* db
      .update(outerSpaceFolderVersions)
      .set({ parentVersionId: null, restoredFromVersionId: null })
      .where(inArray(outerSpaceFolderVersions.folderId, folders))
      .run()
    yield* db
      .delete(outerSpaceFolderVersions)
      .where(inArray(outerSpaceFolderVersions.folderId, folders))
      .run()
    yield* db
      .delete(outerSpaceFolders)
      .where(eq(outerSpaceFolders.spaceId, spaceId))
      .run()
    if (erased.length > 0)
      yield* collectAfterCommit(`space:${spaceId}`, diffArtifactIds)
  })
}
