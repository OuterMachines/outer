import { readSpaceIdentity } from "#outer/spaces/space-identity"
import {
  decodeStoredTaskValueSync,
  taskAttemptsOfHeld,
  type StoredTask,
} from "#outer/task/persistence/task-attempts"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import {
  keptCredentialBindings,
  keptCustodies,
  keptPendingRegistrations,
  keptFolderRecordRows,
  keptVersionRows,
} from "#outer/folders/repository/kept-reads"
import { Journal } from "#outer/journal/journal"
import { NativeManagedFileTreeKindMetadata } from "#outer/folders/kind-registry"
import { FolderHeads } from "#outer/folders/folder-heads"
import {
  commitFolderHead,
  commitFolderStream,
  readFolderSharing,
} from "#outer/folders/folder-stream"
import { standsInSpace } from "#outer/spaces/space-standing"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  decodeSpaceFolderReceipt,
  FolderCredentialBindingRefSchema,
  SPACE_FOLDER_RECEIPT_SCHEMA_VERSION,
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderId,
  type SpaceFolderReceipt,
  type SpaceFolderSharing,
  SpaceFolderSharingSchema,
  type SpaceFolderSpaceId,
} from "@outer/gate/contracts/space-folders"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm"
import { Effect, Schema } from "effect"
import {
  outerFolderCustodies,
  outerFolderProviderPreparations,
  outerSpaceFolderCredentialBindings,
  outerSpaceFolderReceipts,
  outerSpaceFolders,
  outerSpaceFolderVersions,
  outerRootFolderScopeRevisions,
} from "#outer/database/space-folder-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { taskRowsChanged } from "#outer/task/persistence/task-row-generations"
import type { SpaceRepositoryApi } from "#outer/spaces/space-repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  decodeStoredJson,
  decodeFolderId,
  decodeFolderSpaceId,
  ownerId,
  type ReadyCustody,
  readOnceInFolderBinding,
  failure,
  isSpaceFolderError,
  parseFolder,
  parseVersion,
  parseScopeRevision,
  parseTask,
} from "#outer/folders/repository/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import * as Crypto from "@outer/utils/crypto"

export function makeRepositoryRecords(
  database: SqliteGatewayDatabaseService,
  spaceRepository: SpaceRepositoryApi,
  digestCrypto: Crypto.Crypto,
  journal: Journal["Service"],
  heads: FolderHeads["Service"],
) {
  const db = database.db

  const recordFolderStream = <E, R>(
    input: Parameters<typeof commitFolderStream<E, R>>[0],
  ) =>
    commitFolderStream(input).pipe(
      Effect.provideService(Journal, journal),
      Effect.provideService(Crypto.Crypto, digestCrypto),
    )

  const recordFolderHead = <E, R>(
    input: Parameters<typeof commitFolderHead<E, R>>[0],
  ) =>
    commitFolderHead(input).pipe(
      Effect.provideService(Journal, journal),
      Effect.provideService(FolderHeads, heads),
      Effect.provideService(Crypto.Crypto, digestCrypto),
    )

  const leadVcsProviderIdOf = (kindId: string): string | null =>
    kindId === "outer.vcs.git"
      ? "git-folder-kind"
      : kindId === "outer.vcs.jj"
        ? "jujutsu-folder-kind"
        : null

  const readyCustody = (
    folder: Pick<SpaceFolder, "folderId" | "kindId" | "authority">,
  ) =>
    folder.kindId === NativeManagedFileTreeKindMetadata.kindId
      ? Effect.succeed({
          custodyId: `folder_custody:${folder.folderId}`,
          kindId: folder.kindId,
          providerId: NativeManagedFileTreeKindMetadata.providerId,
        })
      : readOnceInFolderBinding(
          (reads) => reads.custodies,
          folder.folderId,
          keptCustodies(database)
            .read(
              folder.folderId,
              "",
              db
                .select({
                  custodyId: outerFolderCustodies.custodyId,
                  kindId: outerFolderCustodies.kindId,
                  providerId: outerFolderCustodies.providerId,
                })
                .from(outerFolderCustodies)
                .where(
                  and(
                    eq(outerFolderCustodies.folderId, folder.folderId),
                    eq(outerFolderCustodies.status, "ready"),
                  ),
                )
                .get()
                .pipe(Effect.map((row): ReadyCustody | null => row ?? null)),
            )
            .pipe(
              Effect.mapError((cause) =>
                failure(
                  "provider_unavailable",
                  "Folder custody is unreadable.",
                  {
                    folderId: folder.folderId,
                    cause,
                  },
                ),
              ),
            ),
        ).pipe(
          Effect.flatMap((row) => {
            if (row !== null) return Effect.succeed(row)
            const providerId =
              folder.authority?.kind === "lead"
                ? leadVcsProviderIdOf(folder.kindId)
                : null
            if (providerId === null) return Effect.succeed(null)
            return db
              .select({ versionId: outerSpaceFolderVersions.versionId })
              .from(outerSpaceFolderVersions)
              .where(
                and(
                  eq(outerSpaceFolderVersions.folderId, folder.folderId),
                  isNotNull(outerSpaceFolderVersions.leadBundleJson),
                ),
              )
              .limit(1)
              .get()
              .pipe(
                Effect.map((bundled): ReadyCustody | null =>
                  bundled === undefined
                    ? null
                    : {
                        custodyId: `folder_custody:${folder.folderId}`,
                        kindId: folder.kindId,
                        providerId,
                      },
                ),
                Effect.mapError((cause) =>
                  failure(
                    "provider_unavailable",
                    "Folder custody is unreadable.",
                    {
                      folderId: folder.folderId,
                      cause,
                    },
                  ),
                ),
              )
          }),
        )

  const folderStreamFailure = (cause: unknown) =>
    isSpaceFolderError(cause)
      ? cause
      : failure(
          "settlement_commit_failed",
          "The Folder head could not be recorded.",
          { cause },
        )

  const assertHandleFree = (input: {
    readonly spaceId: string
    readonly handle: string
    readonly folderId: SpaceFolderId
  }) =>
    db
      .select({ folderId: outerSpaceFolders.folderId })
      .from(outerSpaceFolders)
      .where(
        and(
          eq(outerSpaceFolders.spaceId, input.spaceId),
          eq(outerSpaceFolders.mentionHandle, input.handle),
          eq(outerSpaceFolders.status, "active"),
        ),
      )
      .all()
      .pipe(
        Effect.mapError((cause) =>
          failure("provider_unavailable", "Folder handles are unreadable.", {
            cause,
          }),
        ),
        Effect.flatMap((rows) =>
          rows.some((row) => row.folderId !== input.folderId)
            ? Effect.fail(
                failure(
                  "descriptor_invalid",
                  `The Space already has an active Folder named @${input.handle}.`,
                  { folderId: input.folderId },
                ),
              )
            : Effect.void,
        ),
      )

  const spaceOwner = (spaceId: string) =>
    readOnceInFolderBinding(
      (reads) => reads.owners,
      spaceId,
      readSpaceIdentity(database, spaceId).pipe(
        Effect.map((identity) =>
          identity === undefined
            ? undefined
            : { kind: identity.ownerKind, id: identity.ownerId },
        ),
        Effect.mapError((cause) =>
          failure("provider_unavailable", "The Space owner is unreadable.", {
            cause,
          }),
        ),
        Effect.flatMap((row) =>
          row === undefined
            ? Effect.fail(
                failure(
                  "folder_missing",
                  `Space ${spaceId} is not held on this computer.`,
                ),
              )
            : Effect.succeed(
                Schema.decodeUnknownSync(OwnerPrincipalRefSchema)(
                  row.kind === "collective"
                    ? { kind: "collective", collectiveContextId: row.id }
                    : { kind: "context_identity", contextIdentityId: row.id },
                ),
              ),
        ),
      ),
    )

  const parseRoot = (row: typeof taskRows.$inferSelect) =>
    Effect.gen(function* () {
      const stored = yield* db
        .select()
        .from(outerRootFolderScopeRevisions)
        .where(eq(outerRootFolderScopeRevisions.rootId, row.rootId))
        .orderBy(desc(outerRootFolderScopeRevisions.sequence))
        .limit(1)
        .get()
      if (!stored)
        return yield* Effect.fail(
          failure(
            "root_scope_refused",
            "root Task Folder scope authority is missing.",
          ),
        )
      const scope = parseScopeRevision(stored)
      if (
        scope.rootRef.taskId !== row.rootId ||
        scope.revisionId !== stored.revisionId ||
        scope.sequence !== stored.sequence
      )
        return yield* Effect.fail(
          failure(
            "root_scope_refused",
            "root Task Folder scope authority does not match its durable identity.",
          ),
        )
      return {
        rootId: row.rootId,
        resourceScope: scope.scope,
        currentFolderScopeRevisionId: scope.revisionId,
      }
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "root_scope_refused",
              "root Task Folder scope read failed.",
              {
                cause,
              },
            ),
      ),
    )

  const hydrateFolder = (
    row: typeof outerSpaceFolders.$inferSelect,
  ): Effect.Effect<SpaceFolder, SpaceFolderError> =>
    readOnceInFolderBinding(
      (reads) => reads.folders,
      row.folderId,
      hydrateFolderRow(row),
    )

  const hydrateFolderRow = (
    row: typeof outerSpaceFolders.$inferSelect,
  ): Effect.Effect<SpaceFolder, SpaceFolderError> =>
    keptCredentialBindings(database)
      .read(
        row.folderId,
        "",
        db
          .select()
          .from(outerSpaceFolderCredentialBindings)
          .where(
            and(
              eq(outerSpaceFolderCredentialBindings.folderId, row.folderId),
              eq(outerSpaceFolderCredentialBindings.status, "active"),
            ),
          )
          .limit(2)
          .all(),
      )
      .pipe(
        Effect.mapError((cause) =>
          failure(
            "credential_binding_unavailable",
            "Folder credential binding lookup failed.",
            { folderId: decodeFolderId(row.folderId), cause },
          ),
        ),
        Effect.flatMap((bindings) => folderWithBindings(row, bindings)),
      )

  const folderWithBindings = (
    row: typeof outerSpaceFolders.$inferSelect,
    bindings: ReadonlyArray<
      typeof outerSpaceFolderCredentialBindings.$inferSelect
    >,
  ): Effect.Effect<SpaceFolder, SpaceFolderError> =>
    Effect.gen(function* () {
      const folderId = decodeFolderId(row.folderId)
      if (bindings.length > 1) {
        return yield* Effect.fail(
          failure(
            "credential_binding_unavailable",
            "Folder has more than one active credential binding authority.",
            { folderId },
          ),
        )
      }
      const bindingRow = bindings[0]
      if (!bindingRow) return parseFolder(row, null)
      const binding = yield* Effect.try({
        try: () =>
          Schema.decodeUnknownSync(FolderCredentialBindingRefSchema)(
            decodeStoredJson(bindingRow.opaqueRefJson),
          ),
        catch: (cause) =>
          failure(
            "credential_binding_unavailable",
            "Folder credential binding is malformed.",
            { folderId, cause },
          ),
      })
      if (
        binding.bindingId !== bindingRow.bindingId ||
        binding.kind !== bindingRow.bindingKind ||
        bindingRow.spaceId !== row.spaceId ||
        bindingRow.generation !== row.generation ||
        row.status !== "active"
      ) {
        return yield* Effect.fail(
          failure(
            "credential_binding_unavailable",
            "Folder credential binding lifecycle or generation drifted from its normalized authority.",
            { folderId },
          ),
        )
      }
      return parseFolder(row, binding)
    })

  const hydrateVersion = (row: typeof outerSpaceFolderVersions.$inferSelect) =>
    readOnceInFolderBinding(
      (reads) => reads.versions,
      row.versionId,
      hydrateVersionRow(row),
    )

  const hydrateVersionRow = (
    row: typeof outerSpaceFolderVersions.$inferSelect,
  ) =>
    Effect.gen(function* () {
      const ids = [row.parentVersionId, row.restoredFromVersionId].filter(
        (value): value is string => value !== null,
      )
      const related =
        ids.length === 0
          ? []
          : yield* keptVersionRows(database)
              .read(
                ids.join(" "),
                "",
                db
                  .select()
                  .from(outerSpaceFolderVersions)
                  .where(inArray(outerSpaceFolderVersions.versionId, ids))
                  .all(),
              )
              .pipe(Effect.orDie)
      return parseVersion(
        row,
        related.find(
          (candidate) => candidate.versionId === row.parentVersionId,
        ),
        related.find(
          (candidate) => candidate.versionId === row.restoredFromVersionId,
        ),
      )
    })

  const recordReceipts = (receipts: ReadonlyArray<SpaceFolderReceipt>) =>
    Effect.gen(function* () {
      if (receipts.length === 0) return
      const rows = receipts.map((receipt) => ({
        action: receipt.action,
        disposition: receipt.disposition,
        occurredAt: receipt.occurredAt,
        receiptId: receipt.receiptId,
        receiptJson: JSON.stringify(receipt),
        folderId: receipt.folderId,
        spaceId: receipt.spaceId,
        taskId: receipt.taskRef?.taskId ?? null,
      }))
      yield* db
        .insert(outerSpaceFolderReceipts)
        .values(rows)
        .onConflictDoNothing()
      const persisted = yield* db
        .select({
          receiptId: outerSpaceFolderReceipts.receiptId,
          receiptJson: outerSpaceFolderReceipts.receiptJson,
        })
        .from(outerSpaceFolderReceipts)
        .where(
          inArray(
            outerSpaceFolderReceipts.receiptId,
            rows.map((row) => row.receiptId),
          ),
        )
        .all()
      const differing = rows.find(
        (row) =>
          persisted.find((stored) => stored.receiptId === row.receiptId)
            ?.receiptJson !== row.receiptJson,
      )
      if (differing !== undefined)
        yield* Effect.fail(
          failure(
            "provider_unavailable",
            "Folder receipt identity is already bound to different evidence.",
            differing.folderId === null
              ? undefined
              : { folderId: decodeFolderId(differing.folderId) },
          ),
        )
    }).pipe(
      Effect.mapError((cause) =>
        failure("provider_unavailable", "Folder receipt persistence failed.", {
          ...(receipts[0]?.folderId === null ||
          receipts[0]?.folderId === undefined
            ? {}
            : { folderId: receipts[0].folderId }),
          cause,
        }),
      ),
    )

  const recordReceipt: SpaceFolderRepositoryApi["recordReceipt"] = (receipt) =>
    recordReceipts([receipt]).pipe(Effect.as(receipt))

  const getTaskRecord: SpaceFolderRepositoryApi["getTaskRecord"] = (taskId) =>
    Effect.gen(function* () {
      const held = yield* cachedTaskRow(database, taskId).pipe(Effect.orDie)
      if (held === undefined) {
        return yield* Effect.fail(
          failure("folder_missing", "The Folder Task record does not exist."),
        )
      }
      const task: TaskRecord = {
        ...(yield* parseTask(database, held.row)),
        ...(yield* taskAttemptsOfHeld(database, taskId, held.attempts).pipe(
          Effect.orDie,
        )),
      }
      return task
    })

  const receipt = (input: {
    readonly receiptId: string
    readonly spaceId: SpaceFolderSpaceId
    readonly subject: SpaceFolderReceipt["subject"]
    readonly action: SpaceFolderReceipt["action"]
    readonly actor: OwnerPrincipalRef
    readonly folder?: SpaceFolder | null
    readonly taskRef?: SpaceFolderReceipt["taskRef"]
    readonly attemptId?: string | null
    readonly details?: SpaceFolderReceipt["details"]
    readonly disposition?: SpaceFolderReceipt["disposition"]
    readonly occurredAt?: string
  }) =>
    decodeSpaceFolderReceipt({
      schemaVersion: SPACE_FOLDER_RECEIPT_SCHEMA_VERSION,
      receiptId: input.receiptId,
      spaceId: input.spaceId,
      subject: input.subject,
      action: input.action,
      disposition: input.disposition ?? "completed",
      actor: input.actor,
      folderId: input.folder?.folderId ?? null,
      taskRef: input.taskRef ?? null,
      attemptId: input.attemptId ?? null,
      credentialBinding: input.folder?.credentialBinding ?? null,
      details: input.details ?? {},
      occurredAt: input.occurredAt ?? new Date().toISOString(),
    })

  const assertSpaceAuthority = (
    actor: OwnerPrincipalRef,
    spaceId: SpaceFolderSpaceId,
  ) =>
    readOnceInFolderBinding(
      (reads) => reads.authorities,
      canonicalJson([actor, spaceId]),
      spaceAuthority(actor, spaceId),
    ).pipe(Effect.asVoid)

  const spaceAuthority = (
    actor: OwnerPrincipalRef,
    spaceId: SpaceFolderSpaceId,
  ) =>
    Effect.gen(function* () {
      const identity = yield* readSpaceIdentity(database, spaceId).pipe(
        Effect.mapError((cause) =>
          failure("provider_unavailable", "Space authority lookup failed.", {
            cause,
          }),
        ),
      )
      if (
        identity === undefined ||
        identity.ownerKind !== actor.kind ||
        identity.ownerId !== ownerId(actor)
      ) {
        return yield* Effect.fail(
          failure(
            "cross_space_folder",
            "The acting principal does not own the folder's Space.",
          ),
        )
      }
      return spaceId
    })

  const requireFolderRow = (folderId: SpaceFolderId) =>
    readOnceInFolderBinding(
      (reads) => reads.rows,
      folderId,
      keptFolderRecordRows(database)
        .read(
          folderId,
          "",
          db
            .select()
            .from(outerSpaceFolders)
            .where(eq(outerSpaceFolders.folderId, folderId))
            .limit(1)
            .get()
            .pipe(Effect.map((row) => row ?? null)),
        )
        .pipe(
          Effect.mapError((cause) =>
            failure("provider_unavailable", "Folder lookup failed.", {
              folderId,
              cause,
            }),
          ),
          Effect.flatMap((row) =>
            row
              ? Effect.succeed(row)
              : Effect.fail(
                  failure(
                    "folder_missing",
                    "The Space Folder does not exist.",
                    {
                      folderId,
                    },
                  ),
                ),
          ),
        ),
    )

  const readsAsItsSpace = (
    actor: OwnerPrincipalRef,
    row: { readonly role: string | null; readonly spaceId: string },
  ) =>
    row.role !== "space_folder" || actor.kind !== "context_identity"
      ? Effect.succeed(false)
      : standsInSpace(database, {
          spaceId: row.spaceId,
          contextIdentityId: actor.contextIdentityId,
        }).pipe(
          Effect.mapError((cause) =>
            failure(
              "provider_unavailable",
              "Whether the person stands in the folder's Space could not be read.",
              { cause },
            ),
          ),
        )

  const requireActiveFolder = (
    folderId: SpaceFolderId,
    row: typeof outerSpaceFolders.$inferSelect,
  ) =>
    Effect.gen(function* () {
      if (row.status === "revoked") {
        return yield* Effect.fail(
          failure("folder_revoked", "The Space Folder is revoked.", {
            folderId,
          }),
        )
      }

      const pendingRegistration = yield* keptPendingRegistrations(database)
        .read(
          folderId,
          "",
          db
            .select({
              preparationId: outerFolderProviderPreparations.preparationId,
            })
            .from(outerFolderProviderPreparations)
            .where(
              and(
                eq(outerFolderProviderPreparations.folderId, folderId),
                eq(outerFolderProviderPreparations.operation, "registration"),
                inArray(outerFolderProviderPreparations.status, [
                  "finalizing",
                  "recovery_required",
                ]),
              ),
            )
            .limit(1)
            .get()
            .pipe(Effect.map((row) => row !== undefined)),
        )
        .pipe(Effect.orDie)
      if (pendingRegistration) {
        return yield* Effect.fail(
          failure(
            "folder_settlement_finalizing",
            "The Space Folder is waiting for provider finalization.",
            { folderId },
          ),
        )
      }
      return yield* Effect.void
    })

  const requireAuthorizedFolder = (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
    options: {
      readonly allowRevoked?: boolean
      readonly members?: boolean
    } = {},
  ) =>
    Effect.gen(function* () {
      const row = yield* requireFolderRow(folderId)
      yield* assertSpaceAuthority(actor, decodeFolderSpaceId(row.spaceId)).pipe(
        Effect.catchIf(
          (error) =>
            options.members === true && error.code === "cross_space_folder",
          (error) =>
            folderSharingOf(folderId).pipe(
              Effect.flatMap((sharing) =>
                sharing.owns(actor)
                  ? Effect.void
                  : readsAsItsSpace(actor, row).pipe(
                      Effect.flatMap((reads) =>
                        reads ? Effect.void : Effect.fail(error),
                      ),
                    ),
              ),
            ),
        ),
      )
      if (!options.allowRevoked) yield* requireActiveFolder(folderId, row)
      return row
    })

  const ownFolder = (role: string | null) =>
    role === "space_folder" || role === "owner_folder"

  const folderSharingOf = (folderId: SpaceFolderId) =>
    Effect.gen(function* () {
      const row = yield* requireFolderRow(folderId)
      const owner = yield* spaceOwner(row.spaceId)
      const state = yield* readOnceInFolderBinding(
        (reads) => reads.sharing,
        folderId,
        readFolderSharing({
          database,
          spaceId: row.spaceId,
          folderId,
        }).pipe(
          Effect.mapError((cause) =>
            failure(
              "provider_unavailable",
              "The Folder's attachments are unreadable.",
              { folderId, cause },
            ),
          ),
        ),
      )
      const owns = (principal: OwnerPrincipalRef) =>
        ownerPrincipalRefsEqual(principal, owner)
      const attachedTo = (spaceId: string) => {
        if (spaceId === row.spaceId && ownFolder(row.role)) return true
        const attachedBy = state.attachments.get(spaceId)?.attachedBy ?? null
        return attachedBy !== null && owns(attachedBy)
      }
      return { row, owner, state, owns, attachedTo }
    })

  type FolderSharingOf = Effect.Success<ReturnType<typeof folderSharingOf>>

  const sharingView = (
    sharing: FolderSharingOf,
    viewer: OwnerPrincipalRef,
  ): SpaceFolderSharing => {
    const ownerViews = ownerPrincipalRefsEqual(viewer, sharing.owner)
    return Schema.decodeUnknownSync(SpaceFolderSharingSchema)({
      folderId: sharing.row.folderId,
      spaceId: sharing.row.spaceId,
      owner: sharing.owner,
      attachments: [...sharing.state.attachments].flatMap(
        ([spaceId, attachment]) => {
          const attachedBy = attachment.attachedBy
          return attachedBy === null ||
            !sharing.owns(attachedBy) ||
            (!ownerViews && !ownerPrincipalRefsEqual(attachedBy, viewer))
            ? []
            : [{ spaceId, attachedBy }]
        },
      ),
    })
  }

  const sharing: SpaceFolderRepositoryApi["sharing"] = (actor, folderId) =>
    Effect.gen(function* () {
      const current = yield* folderSharingOf(folderId)
      if (!current.owns(actor))
        return yield* Effect.fail(
          failure(
            "folder_authorization_denied",
            "Only the Folder's owner and its members see who it is shared with.",
            { folderId },
          ),
        )
      return sharingView(current, actor)
    })

  const get: SpaceFolderRepositoryApi["get"] = (actor, folderId) =>
    requireAuthorizedFolder(actor, folderId, {
      allowRevoked: true,
      members: true,
    }).pipe(Effect.flatMap(hydrateFolder))

  const rebindTaskFolders = (
    task: StoredTask,
    folderBindings: TaskRecord["folderBindings"],
    updatedAt: string,
  ) => {
    const rebound = decodeStoredTaskValueSync({
      ...task,
      folderBindings,
      updatedAt,
    })
    return db
      .update(taskRows)
      .set({
        folderBindingsJson: JSON.stringify(rebound.folderBindings),
        updatedAt,
      })
      .where(eq(taskRows.taskId, task.taskId))
      .pipe(
        Effect.orDie,
        Effect.andThen(taskRowsChanged(database, [task.taskId])),
        Effect.as(rebound.folderBindings),
      )
  }
  return {
    database,
    spaceRepository,
    digestCrypto,
    journal,
    heads,
    recordFolderStream,
    recordFolderHead,
    readyCustody,
    folderStreamFailure,
    assertHandleFree,
    spaceOwner,
    parseRoot,
    hydrateFolder,
    hydrateFolderRow,
    folderWithBindings,
    hydrateVersion,
    hydrateVersionRow,
    recordReceipts,
    recordReceipt,
    getTaskRecord,
    receipt,
    assertSpaceAuthority,
    spaceAuthority,
    requireFolderRow,
    requireActiveFolder,
    readsAsItsSpace,
    requireAuthorizedFolder,
    ownFolder,
    folderSharingOf,
    sharingView,
    sharing,
    get,
    rebindTaskFolders,
  }
}

export type RepositoryRecordsScope = ReturnType<typeof makeRepositoryRecords>
