import {
  FOLDER_FETCH_GRANT_SCHEMA_VERSION,
  folderRegistrationReviewRef,
  FolderSettlementChangeSetSchema,
  type SpaceFolderId,
  type SpaceFolderVersionId,
} from "@outer/gate/contracts/space-folders"
import { and, asc, eq } from "drizzle-orm"
import { Effect, Schema } from "effect"
import {
  outerFolderCommitOperationItems,
  outerFolderFetchGrants,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import {
  decodeStoredJson,
  decodeFolderFetchGrant,
  decodeFolderId,
  failure,
} from "#outer/folders/repository/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { RepositoryAuthorityScope } from "#outer/folders/repository/authority"

export function makeRepositoryContent(scope: RepositoryAuthorityScope) {
  const { database, requireAuthorizedFolder, getTaskBoundVersion } = scope
  const db = database.db

  const putFetchGrant: SpaceFolderRepositoryApi["putFetchGrant"] = (
    grant,
    tokenDigest,
  ) =>
    db
      .insert(outerFolderFetchGrants)
      .values({
        grantId: grant.grantId,
        tokenDigest,
        folderId: grant.folderId,
        folderGeneration: grant.folderGeneration,
        folderVersionId: grant.folderVersionId,
        spaceId: grant.spaceId,
        principalJson: JSON.stringify(grant.principal),
        computerId: grant.computer.computerId,
        taskId: grant.taskRef?.taskId ?? null,
        bindingId: grant.bindingId,
        allowedRefsJson: JSON.stringify(grant.allowedRefs),
        allowedOperationsJson: JSON.stringify(grant.allowedOperations),
        status: "active",
        issuedAt: grant.issuedAt,
        expiresAt: grant.expiresAt,
        revokedAt: grant.revokedAt,
      })
      .pipe(
        Effect.mapError((cause: unknown) =>
          failure(
            "custody_fetch_unauthorized",
            "The short-lived Folder fetch grant could not be persisted.",
            { folderId: grant.folderId, cause },
          ),
        ),
        Effect.as(grant),
      )

  const resolveFetchGrant: SpaceFolderRepositoryApi["resolveFetchGrant"] = (
    tokenDigest,
  ) =>
    Effect.gen(function* () {
      const row = yield* db
        .select()
        .from(outerFolderFetchGrants)
        .where(eq(outerFolderFetchGrants.tokenDigest, tokenDigest))
        .limit(1)
        .get()
        .pipe(Effect.orDie)
      if (!row || row.status !== "active") {
        return yield* Effect.fail(
          failure(
            "custody_fetch_unauthorized",
            "The Folder fetch grant is missing or revoked.",
          ),
        )
      }
      if (Date.parse(row.expiresAt) <= Date.now()) {
        yield* db
          .update(outerFolderFetchGrants)
          .set({ status: "expired" })
          .where(eq(outerFolderFetchGrants.grantId, row.grantId))
          .pipe(Effect.orDie)
        return yield* Effect.fail(
          failure(
            "custody_fetch_unauthorized",
            "The Folder fetch grant has expired.",
            { folderId: decodeFolderId(row.folderId) },
          ),
        )
      }
      return decodeFolderFetchGrant({
        schemaVersion: FOLDER_FETCH_GRANT_SCHEMA_VERSION,
        grantId: row.grantId,
        folderId: row.folderId,
        folderGeneration: row.folderGeneration,
        folderVersionId: row.folderVersionId,
        spaceId: row.spaceId,
        principal: decodeStoredJson(row.principalJson),
        computer: { computerId: row.computerId },
        taskRef:
          row.taskId === null ? null : { kind: "task", taskId: row.taskId },
        bindingId: row.bindingId,
        allowedRefs: decodeStoredJson(row.allowedRefsJson),
        allowedOperations: decodeStoredJson(row.allowedOperationsJson),
        issuedAt: row.issuedAt,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt,
      })
    })

  const listAvailableReviewRefs: SpaceFolderRepositoryApi["listAvailableReviewRefs"] =
    (actor, folderId) =>
      Effect.gen(function* () {
        yield* requireAuthorizedFolder(actor, folderId)
        const rows = yield* db
          .select({
            finalReviewRef: outerFolderCommitOperationItems.finalReviewRef,
          })
          .from(outerFolderCommitOperationItems)
          .where(
            and(
              eq(outerFolderCommitOperationItems.folderId, folderId),
              eq(outerFolderCommitOperationItems.status, "finalized"),
            ),
          )
          .orderBy(asc(outerFolderCommitOperationItems.createdAt))
          .all()
          .pipe(Effect.orDie)
        return [
          ...new Set(
            rows.flatMap(({ finalReviewRef }) =>
              finalReviewRef === null ? [] : [finalReviewRef],
            ),
          ),
        ]
      })

  const getReviewRefForVersion: SpaceFolderRepositoryApi["getReviewRefForVersion"] =
    (actor, folderId, versionId) =>
      requireAuthorizedFolder(actor, folderId).pipe(
        Effect.andThen(reviewRefForVersion(folderId, versionId)),
      )

  const reviewRefForVersion = (
    folderId: SpaceFolderId,
    versionId: SpaceFolderVersionId,
  ) =>
    Effect.gen(function* () {
      const row = yield* db
        .select({
          finalReviewRef: outerFolderCommitOperationItems.finalReviewRef,
        })
        .from(outerFolderCommitOperationItems)
        .where(
          and(
            eq(outerFolderCommitOperationItems.folderId, folderId),
            eq(outerFolderCommitOperationItems.preparedVersionId, versionId),
            eq(outerFolderCommitOperationItems.status, "finalized"),
          ),
        )
        .limit(1)
        .get()
      if (row?.finalReviewRef !== undefined) return row.finalReviewRef
      const version = yield* db
        .select({
          ordinal: outerSpaceFolderVersions.ordinal,
          producerTaskId: outerSpaceFolderVersions.producerTaskId,
        })
        .from(outerSpaceFolderVersions)
        .where(
          and(
            eq(outerSpaceFolderVersions.folderId, folderId),
            eq(outerSpaceFolderVersions.versionId, versionId),
          ),
        )
        .get()
      return version !== undefined &&
        (version.ordinal === 0 || version.producerTaskId === null)
        ? folderRegistrationReviewRef(folderId, versionId)
        : null
    }).pipe(
      Effect.mapError((cause) =>
        failure(
          "provider_unavailable",
          "Folder review reference lookup failed.",
          { folderId, cause },
        ),
      ),
    )

  const getTaskBoundReviewRefForVersion: SpaceFolderRepositoryApi["getTaskBoundReviewRefForVersion"] =
    (actor, taskId, folderId, versionId) =>
      getTaskBoundVersion(actor, taskId, folderId, versionId).pipe(
        Effect.flatMap(() => reviewRefForVersion(folderId, versionId)),
      )

  const assertDiffArtifactLinked: SpaceFolderRepositoryApi["assertDiffArtifactLinked"] =
    (actor, folderId, artifactId) =>
      Effect.gen(function* () {
        yield* requireAuthorizedFolder(actor, folderId)
        const rows = yield* db
          .select({
            changeSetJson: outerFolderCommitOperationItems.changeSetJson,
          })
          .from(outerFolderCommitOperationItems)
          .where(
            and(
              eq(outerFolderCommitOperationItems.folderId, folderId),
              eq(outerFolderCommitOperationItems.status, "finalized"),
            ),
          )
          .all()
          .pipe(Effect.orDie)
        const linked = rows.some(({ changeSetJson }) => {
          try {
            const changeSet = Schema.decodeUnknownSync(
              FolderSettlementChangeSetSchema,
            )(JSON.parse(changeSetJson))
            return (
              changeSet.fullDiffArtifactId === artifactId ||
              changeSet.pathListArtifactIds?.includes(artifactId) === true ||
              [
                ...changeSet.textDiffs,
                ...(changeSet.history?.earlierOnlyTextDiffs ?? []),
              ].some((textDiff) => textDiff.fullDiffArtifactId === artifactId)
            )
          } catch {
            return false
          }
        })
        if (!linked) {
          return yield* Effect.fail(
            failure(
              "folder_missing",
              "The requested diff artifact is not linked to an available Folder settlement.",
              { folderId },
            ),
          )
        }
        return undefined
      })
  return {
    ...scope,
    putFetchGrant,
    resolveFetchGrant,
    listAvailableReviewRefs,
    getReviewRefForVersion,
    reviewRefForVersion,
    getTaskBoundReviewRefForVersion,
    assertDiffArtifactLinked,
  }
}

export type RepositoryContentScope = ReturnType<typeof makeRepositoryContent>
