import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  TASK_FOLDER_HEAD_SCHEMA_VERSION,
  SpaceFolderError,
  type SpaceFolderId,
} from "@outer/gate/contracts/space-folders"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerSpaceFolderVersions,
  outerRootFolderHeads,
  outerTaskFolderBindings,
} from "#outer/database/space-folder-schema"
import { withSqliteReadSnapshot } from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  decodeStoredJson,
  decodeFolderId,
  decodeTaskFolderHead,
  decodeFolderSpaceId,
  freshFolderBindingReads,
  FolderBindingReadsRef,
  readOnceInFolderBinding,
  failure,
  parseVersionRef,
  parseBinding,
} from "#outer/folders/repository/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { RepositoryContentScope } from "#outer/folders/repository/content"

export function makeRepositoryHeads(scope: RepositoryContentScope) {
  const {
    database,
    spaceRepository,
    hydrateVersion,
    requireFinalizedVersion,
    taskPerson,
    loadRegisteredSourceAuthority,
    loadRegisteredAuthority,
    getTaskBoundFolder,
    getTaskRegisteredFolder,
    requireRegisteredTaskOwner,
    assertRootOwner,
    readAuthoritiesAhead,
    resolveSpaceRegistration,
    headVersionRow,
  } = scope
  const db = database.db

  const loadTaskHeadRow = (rootId: string, folderId: string) =>
    db
      .select()
      .from(outerRootFolderHeads)
      .where(
        and(
          eq(outerRootFolderHeads.rootId, rootId),
          eq(outerRootFolderHeads.folderId, folderId),
        ),
      )
      .limit(1)
      .get()
      .pipe(Effect.orDie)

  const hydrateTaskHead = (row: typeof outerRootFolderHeads.$inferSelect) =>
    Effect.gen(function* () {
      const versionRows = yield* db
        .select()
        .from(outerSpaceFolderVersions)
        .where(
          inArray(outerSpaceFolderVersions.versionId, [
            row.versionId,
            row.seededFromVersionId,
          ]),
        )
        .all()
        .pipe(Effect.orDie)
      const versionRow = versionRows.find(
        (candidate) => candidate.versionId === row.versionId,
      )
      const seededRow = versionRows.find(
        (candidate) => candidate.versionId === row.seededFromVersionId,
      )
      if (!versionRow || !seededRow) {
        return yield* Effect.fail(
          failure(
            "provider_unavailable",
            "The root Task Folder head references a missing version.",
            { folderId: decodeFolderId(row.folderId) },
          ),
        )
      }
      return {
        head: decodeTaskFolderHead({
          schemaVersion: TASK_FOLDER_HEAD_SCHEMA_VERSION,
          rootRef: { kind: "task", taskId: row.rootId },
          folderId: row.folderId,
          versionRef: parseVersionRef(versionRow),
          headRevision: row.headRevision,
          folderGeneration: row.folderGeneration,
          seededFromVersionRef: parseVersionRef(seededRow),
          origin: decodeStoredJson(row.originJson),
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        }),
      }
    })

  const requireAvailableTaskHead = (
    row: typeof outerRootFolderHeads.$inferSelect,
  ) =>
    hydrateTaskHead(row).pipe(
      Effect.tap(({ head }) =>
        requireFinalizedVersion(
          { versionId: head.versionRef.versionId, folderId: head.folderId },
          "The root Task Folder head is waiting for provider finalization.",
        ),
      ),
      Effect.map(({ head }) => head),
    )

  const requireRootRegisteredFolder = (
    actor: OwnerPrincipalRef,
    rootId: string,
    folderId: SpaceFolderId,
  ) =>
    Effect.gen(function* () {
      yield* assertRootOwner(
        actor,
        rootId,
        "root Task Folder reads require exact root Task authority.",
      )
      const space = yield* spaceRepository
        .loadRootSpace(rootId)
        .pipe(
          Effect.mapError((cause) =>
            failure(
              "root_scope_refused",
              "root Task Folder reads require the root Task's Space.",
              { cause },
            ),
          ),
        )
      const registration = yield* resolveSpaceRegistration(actor, {
        destinationSpaceId: decodeFolderSpaceId(space.spaceId),
        folderId,
      })
      return yield* loadRegisteredSourceAuthority(
        yield* taskPerson(rootId),
        registration,
      )
    })

  const taskHead: SpaceFolderRepositoryApi["taskHead"] = (actor, query) =>
    Effect.gen(function* () {
      yield* assertRootOwner(
        actor,
        query.rootRef.taskId,
        "root Task head reads require exact root Task authority.",
      )
      yield* requireRootRegisteredFolder(
        actor,
        query.rootRef.taskId,
        query.folderId,
      )
      const row = yield* loadTaskHeadRow(query.rootRef.taskId, query.folderId)
      if (!row) {
        return yield* Effect.fail(
          failure(
            "folder_missing",
            "The root Task has no head for this Folder; a writable binding seeds it.",
            { folderId: query.folderId },
          ),
        )
      }
      return yield* requireAvailableTaskHead(row)
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "provider_unavailable",
              "root Task Folder head authority could not be reconstructed.",
              { folderId: query.folderId, cause },
            ),
      ),
    )

  const listTaskHeads: SpaceFolderRepositoryApi["listTaskHeads"] = (
    actor,
    rootRef,
  ) =>
    Effect.gen(function* () {
      yield* assertRootOwner(
        actor,
        rootRef.taskId,
        "root Task head reads require exact root Task authority.",
      )
      const rows = yield* db
        .select()
        .from(outerRootFolderHeads)
        .where(eq(outerRootFolderHeads.rootId, rootRef.taskId))
        .orderBy(asc(outerRootFolderHeads.folderId))
        .all()
        .pipe(Effect.orDie)
      return yield* Effect.forEach(rows, (row) =>
        requireRootRegisteredFolder(
          actor,
          rootRef.taskId,
          decodeFolderId(row.folderId),
        ).pipe(
          Effect.andThen(hydrateTaskHead(row)),
          Effect.map(({ head }) => head),
        ),
      )
    })

  const headTaskBoundTaskFolder: SpaceFolderRepositoryApi["headTaskBoundTaskFolder"] =
    (actor, taskId, folderId) =>
      Effect.gen(function* () {
        yield* getTaskBoundFolder(actor, taskId, folderId)
        const taskRow = yield* db
          .select({ rootId: taskRows.rootId })
          .from(taskRows)
          .where(eq(taskRows.taskId, taskId))
          .limit(1)
          .get()
          .pipe(Effect.orDie)
        if (!taskRow) {
          return yield* Effect.fail(
            failure("binding_missing", "The bound Task no longer exists.", {
              folderId,
            }),
          )
        }
        const row = yield* loadTaskHeadRow(taskRow.rootId, folderId)
        if (!row) {
          return yield* Effect.fail(
            failure(
              "folder_missing",
              "The Task's root Task has no head for this Folder; a writable binding seeds it.",
              { folderId },
            ),
          )
        }
        return yield* requireAvailableTaskHead(row)
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "provider_unavailable",
                "Task-bound root Task head authority could not be reconstructed.",
                { folderId, cause },
              ),
        ),
      )

  const availableCanonicalHead = (folderId: SpaceFolderId) =>
    readOnceInFolderBinding(
      (reads) => reads.heads,
      folderId,
      canonicalHeadOf(folderId),
    )

  const canonicalHeadOf = (folderId: SpaceFolderId) =>
    Effect.gen(function* () {
      const version = yield* headVersionRow(folderId)
      if (!version) {
        return yield* Effect.fail(
          failure(
            "provider_unavailable",
            "The Task-bound Folder has no available head.",
            { folderId },
          ),
        )
      }
      return yield* hydrateVersion(version)
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "provider_unavailable",
              "The registered Folder canonical head could not be read.",
              { folderId, cause },
            ),
      ),
    )

  const headTaskBoundFolders: SpaceFolderRepositoryApi["headTaskBoundFolders"] =
    (_actor, taskId, folderIds) =>
      withSqliteReadSnapshot(
        Effect.gen(function* () {
          const rows =
            folderIds.length === 0
              ? []
              : yield* db
                  .select()
                  .from(outerTaskFolderBindings)
                  .where(
                    and(
                      eq(outerTaskFolderBindings.taskId, taskId),
                      inArray(outerTaskFolderBindings.folderId, [...folderIds]),
                      eq(outerTaskFolderBindings.status, "active"),
                    ),
                  )
                  .all()
                  .pipe(
                    Effect.mapError((cause) =>
                      failure(
                        "provider_unavailable",
                        "Task-bound Folder authority could not be reconstructed.",
                        { cause },
                      ),
                    ),
                  )
          const bindings = yield* Effect.forEach(folderIds, (folderId) => {
            const found = rows.filter((row) => row.folderId === folderId)
            return found.length === 1
              ? Effect.succeed(parseBinding(found[0]!))
              : Effect.fail(
                  failure(
                    "binding_missing",
                    found.length === 0
                      ? "The Task has no active binding for this Folder."
                      : "The Task has ambiguous active bindings for this Folder.",
                    { folderId },
                  ),
                )
          })
          yield* readAuthoritiesAhead({
            folderIds,
            registrationIds: bindings.map(
              (binding) => binding.registration.registrationId,
            ),
            destinationSpaceId: null,
          })
          const person = yield* taskPerson(taskId)
          return yield* Effect.forEach(bindings, (binding) =>
            loadRegisteredAuthority(person, binding).pipe(
              Effect.map(({ folder }) => folder),
              Effect.zip(availableCanonicalHead(binding.folderId)),
              Effect.mapError((cause) =>
                cause instanceof SpaceFolderError
                  ? cause
                  : failure(
                      "provider_unavailable",
                      "Task-bound Folder authority could not be reconstructed.",
                      { folderId: binding.folderId, cause },
                    ),
              ),
            ),
          )
        }).pipe(
          Effect.provideServiceEffect(
            FolderBindingReadsRef,
            Effect.sync(freshFolderBindingReads),
          ),
        ),
        database,
      )

  const headTaskRegisteredFolder: SpaceFolderRepositoryApi["headTaskRegisteredFolder"] =
    (actor, taskId, folderId) =>
      requireRegisteredTaskOwner(actor, taskId).pipe(
        Effect.andThen(getTaskRegisteredFolder(actor, taskId, folderId)),
        Effect.andThen(availableCanonicalHead(folderId)),
      )
  return {
    ...scope,
    loadTaskHeadRow,
    hydrateTaskHead,
    requireAvailableTaskHead,
    requireRootRegisteredFolder,
    taskHead,
    listTaskHeads,
    headTaskBoundTaskFolder,
    availableCanonicalHead,
    canonicalHeadOf,
    headTaskBoundFolders,
    headTaskRegisteredFolder,
  }
}

export type RepositoryHeadsScope = ReturnType<typeof makeRepositoryHeads>
