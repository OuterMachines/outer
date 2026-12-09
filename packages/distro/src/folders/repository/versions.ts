import { and, eq, inArray } from "drizzle-orm"
import { Effect, Option } from "effect"
import {
  outerFolderCommitOperationItems,
  outerSpaceFolderHeads,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { untilHeadFinalized } from "#outer/folders/folder-head-changes"
import { decodeFolderId, failure } from "#outer/folders/repository/shared"
import {
  keptFinalizing,
  keptHeadRows,
  keptVersionRow,
} from "#outer/folders/repository/kept-reads"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { RepositoryAccessScope } from "#outer/folders/repository/access"

export function makeRepositoryVersions(scope: RepositoryAccessScope) {
  const { database, hydrateVersion, requireAuthorizedFolder } = scope
  const db = database.db

  const pendingFinalization = (versionId: string) =>
    keptFinalizing(database)
      .read(
        versionId,
        "",
        db
          .select({
            operationId: outerFolderCommitOperationItems.operationId,
          })
          .from(outerFolderCommitOperationItems)
          .where(
            and(
              eq(outerFolderCommitOperationItems.preparedVersionId, versionId),
              inArray(outerFolderCommitOperationItems.status, [
                "cas_committed",
                "finalizing",
              ]),
            ),
          )
          .limit(1)
          .get()
          .pipe(Effect.map((row) => row !== undefined)),
      )
      .pipe(Effect.orDie)

  const requireFinalizedVersion = (
    version: { readonly versionId: string; readonly folderId: string },
    message: string,
  ) =>
    Effect.gen(function* () {
      if (!(yield* pendingFinalization(version.versionId)))
        return yield* Effect.void
      const finalized =
        Option.isNone(yield* SqliteTransactionContext) &&
        (yield* untilHeadFinalized(database, version.versionId)) &&
        !(yield* pendingFinalization(version.versionId))
      if (finalized) return yield* Effect.void
      return yield* Effect.fail(
        failure("folder_settlement_finalizing", message, {
          folderId: decodeFolderId(version.folderId),
        }),
      )
    })

  const getVersion: SpaceFolderRepositoryApi["getVersion"] = (
    actor,
    versionId,
  ) =>
    Effect.gen(function* () {
      const row = yield* keptVersionRow(database)
        .read(
          versionId,
          "",
          db
            .select()
            .from(outerSpaceFolderVersions)
            .where(eq(outerSpaceFolderVersions.versionId, versionId))
            .limit(1)
            .get()
            .pipe(Effect.map((found) => found ?? null)),
        )
        .pipe(Effect.orDie)
      if (!row) {
        return yield* Effect.fail(
          failure("folder_missing", "The folder version does not exist."),
        )
      }
      yield* requireAuthorizedFolder(actor, decodeFolderId(row.folderId), {
        allowRevoked: true,
        members: true,
      })
      yield* requireFinalizedVersion(
        row,
        "The Folder version is not available until provider finalization completes.",
      )
      return yield* hydrateVersion(row)
    })

  const headVersionRow = (folderId: string) =>
    keptHeadRows(database)
      .read(
        folderId,
        "",
        db
          .select({ version: outerSpaceFolderVersions })
          .from(outerSpaceFolderHeads)
          .innerJoin(
            outerSpaceFolderVersions,
            eq(
              outerSpaceFolderVersions.versionId,
              outerSpaceFolderHeads.versionId,
            ),
          )
          .where(eq(outerSpaceFolderHeads.folderId, folderId))
          .limit(1)
          .get()
          .pipe(Effect.map((found) => found?.version ?? null)),
      )
      .pipe(Effect.orDie)

  const head: SpaceFolderRepositoryApi["head"] = (actor, folderId) =>
    Effect.gen(function* () {
      yield* requireAuthorizedFolder(actor, folderId, { members: true })
      const version = yield* headVersionRow(folderId)
      if (!version) {
        return yield* Effect.fail(
          failure(
            "provider_unavailable",
            "The folder has no materializable baseline version.",
            { folderId },
          ),
        )
      }
      yield* requireFinalizedVersion(
        version,
        "The Folder head is waiting for provider finalization.",
      )
      return yield* hydrateVersion(version)
    })
  return { ...scope, requireFinalizedVersion, headVersionRow, getVersion, head }
}

export type RepositoryVersionsScope = ReturnType<typeof makeRepositoryVersions>
