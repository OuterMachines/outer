import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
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
  const boundFiles: SpaceFolderRepositoryApi["boundFiles"] = (
    actor,
    folderId,
    authorize,
  ) =>
    Effect.gen(function* () {
      const resource = yield* authorize()
      const hidden: SpaceResourceFailure = {
        _tag: "SpaceResourceFailure",
        code: "not_found",
        next: "stop",
        message: "The Folder or file is unavailable.",
      }
      if (actor.kind !== "context_identity" || resource.id !== folderId)
        return yield* Effect.fail(hidden)
      const row = yield* scope
        .requireFolderRow(folderId)
        .pipe(Effect.mapError(() => hidden))
      const owner = yield* scope
        .ownerForFolder(folderId)
        .pipe(Effect.mapError(() => hidden))
      if (
        !ownerPrincipalRefsEqual(resource.owner, owner) ||
        row.role !== null ||
        row.kindId !== resource.providerId
      )
        return yield* Effect.fail(hidden)
      yield* scope
        .assertNotRestricted(actor, folderId)
        .pipe(Effect.mapError(() => hidden))
      yield* scope
        .requireActiveFolder(folderId, row)
        .pipe(Effect.mapError(() => hidden))
      const version = yield* headVersionRow(folderId)
      if (!version || version.folderId !== folderId)
        return yield* Effect.fail(hidden)
      const unavailable: SpaceResourceFailure = {
        _tag: "SpaceResourceFailure",
        code: "unavailable",
        next: "wait",
        message: "The committed Folder is unavailable.",
      }
      yield* requireFinalizedVersion(version, unavailable.message).pipe(
        Effect.mapError(() => unavailable),
      )
      const current = yield* hydrateVersion(version).pipe(
        Effect.mapError(() => unavailable),
      )
      const grant = yield* authorize()
      if (
        !ownerPrincipalRefsEqual(owner, grant.owner) ||
        grant.id !== folderId ||
        grant.providerId !== row.kindId
      )
        return yield* Effect.fail(hidden)
      return {
        resource,
        folder: {
          displayName: row.displayName,
          generation: row.generation,
          kindId: current.ref.kindId,
        },
        head: current,
      }
    })
  return {
    ...scope,
    requireFinalizedVersion,
    headVersionRow,
    getVersion,
    head,
    boundFiles,
  }
}

export type RepositoryVersionsScope = ReturnType<typeof makeRepositoryVersions>
