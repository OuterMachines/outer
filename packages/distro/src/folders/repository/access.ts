import { readCurrentSpaceRules } from "#outer/spaces/space-rules-read"
import {
  availableFolderHandle,
  nativeFolderHandles,
  spaceFolderPolicy,
  type SpaceFolderPolicy,
} from "#outer/spaces/bound-folders"
import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import {
  folderAttachmentSetKind,
  foldersAttachedTo,
  folderStreamAuthor,
  readFolderLocation,
} from "#outer/folders/folder-stream"
import type { FolderSpaceRegistration } from "@outer/gate/contracts/space"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import {
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderId,
  type SpaceFolderSpaceId,
} from "@outer/gate/contracts/space-folders"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  outerSpaceCurrentRegistrations,
  outerSpaceRegistrationRevisions,
} from "#outer/database/space-schema"
import {
  outerSpaceFolderRestrictions,
  outerSpaceFolders,
  outerTaskFolderBindings,
} from "#outer/database/space-folder-schema"
import {
  decodeFolderId,
  FolderBindingReadsRef,
  readOnceInFolderBinding,
  failure,
  parseBinding,
  restrictionNames,
} from "#outer/folders/repository/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import {
  keptFolderOwners,
  keptRestrictions,
} from "#outer/folders/repository/kept-reads"
import type { RepositoryRecordsScope } from "#outer/folders/repository/records"

type FolderSharingOf = Effect.Success<
  ReturnType<RepositoryRecordsScope["folderSharingOf"]>
>

export function makeRepositoryAccess(scope: RepositoryRecordsScope) {
  const {
    database,
    recordFolderStream,
    folderStreamFailure,
    spaceOwner,
    hydrateFolder,
    requireFolderRow,
    requireAuthorizedFolder,
    ownFolder,
    folderSharingOf,
    get,
  } = scope
  const db = database.db

  const activeRestrictions = (folderId: SpaceFolderId) =>
    readOnceInFolderBinding(
      (reads) => reads.restrictions,
      folderId,
      keptRestrictions(database).read(
        folderId,
        "",
        db
          .select({
            spaceId: outerSpaceFolderRestrictions.spaceId,
            subjectKind: outerSpaceFolderRestrictions.subjectKind,
            subjectKey: outerSpaceFolderRestrictions.subjectKey,
          })
          .from(outerSpaceFolderRestrictions)
          .where(
            and(
              eq(outerSpaceFolderRestrictions.folderId, folderId),
              eq(outerSpaceFolderRestrictions.status, "active"),
            ),
          )
          .all(),
      ),
    )

  const ownerForFolder: SpaceFolderRepositoryApi["ownerForFolder"] = (
    folderId,
  ) =>
    keptFolderOwners(database).read(
      folderId,
      "",
      Effect.gen(function* () {
        const row = yield* db
          .select({
            kind: outerUserSpaces.ownerPrincipalKind,
            id: outerUserSpaces.ownerPrincipalId,
          })
          .from(outerSpaceFolders)
          .innerJoin(
            outerUserSpaces,
            eq(outerUserSpaces.id, outerSpaceFolders.spaceId),
          )
          .where(eq(outerSpaceFolders.folderId, folderId))
          .get()
        if (!row) {
          return yield* Effect.fail(
            failure("folder_missing", "Folder owner is unavailable.", {
              folderId,
            }),
          )
        }
        return yield* Schema.decodeUnknownEffect(OwnerPrincipalRefSchema)(
          row.kind === "context_identity"
            ? { kind: row.kind, contextIdentityId: row.id }
            : { kind: row.kind, collectiveContextId: row.id },
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "provider_unavailable",
                "Folder owner authority could not be reconstructed.",
                { folderId, cause },
              ),
        ),
      ),
    )

  const refuseSpaceFolder = (
    row: { readonly role: string | null; readonly folderId: string },
    action: string,
  ) =>
    ownFolder(row.role)
      ? Effect.fail(
          failure(
            "space_folder_fixed",
            `The Space ${row.role === "owner_folder" ? "owner " : ""}folder cannot be ${action}; it goes only with its Space.`,
            { folderId: decodeFolderId(row.folderId) },
          ),
        )
      : Effect.void

  const folderPolicy = (spaceId: string) =>
    readOnceInFolderBinding(
      (reads) => reads.resourceBindings,
      spaceId,
      readCurrentSpaceRules(database, spaceId).pipe(
        Effect.flatMap(({ file }) => spaceFolderPolicy(file, spaceId)),
        Effect.mapError((cause) =>
          failure(
            "provider_unavailable",
            "The Space’s Folder permissions are unavailable.",
            { cause },
          ),
        ),
      ),
    )

  const assertLegacyAttachment = (
    spaceId: string,
    row: typeof outerSpaceFolders.$inferSelect,
  ) =>
    Effect.gen(function* () {
      if (row.spaceId === spaceId && ownFolder(row.role)) return
      if ((yield* folderPolicy(spaceId)).scoped.has(row.folderId))
        yield* Effect.fail(
          failure(
            "folder_authorization_denied",
            "This Folder uses the permissions set in Space settings.",
            { folderId: decodeFolderId(row.folderId) },
          ),
        )
    })

  const attachedAccess = (registration: FolderSpaceRegistration) =>
    Effect.gen(function* () {
      const folderId = decodeFolderId(registration.source.folderId)
      const row = yield* requireFolderRow(folderId)
      yield* assertLegacyAttachment(registration.destination.spaceId, row)
      const attached =
        (ownFolder(row.role) &&
          row.spaceId === registration.destination.spaceId) ||
        (yield* folderSharingOf(folderId)).attachedTo(
          registration.destination.spaceId,
        )
      return attached
        ? undefined
        : yield* Effect.fail(
            failure(
              "folder_authorization_denied",
              `Folder ${folderId} is not attached to Space ${registration.destination.spaceId}, or the person who attached it there no longer has access to it.`,
              { folderId },
            ),
          )
    })

  const landingRefusals: SpaceFolderRepositoryApi["landingRefusals"] = (
    taskId,
    folderIds,
  ) =>
    db
      .select()
      .from(outerTaskFolderBindings)
      .where(
        and(
          eq(outerTaskFolderBindings.taskId, taskId),
          inArray(outerTaskFolderBindings.status, ["active", "released"]),
          eq(outerTaskFolderBindings.access, "read_write"),
          inArray(outerTaskFolderBindings.folderId, [...folderIds]),
        ),
      )
      .all()
      .pipe(
        Effect.mapError((cause) =>
          failure(
            "provider_unavailable",
            "The Task's writable Folder bindings are unreadable.",
            { cause },
          ),
        ),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) =>
            attachedAccess(parseBinding(row).registration).pipe(
              Effect.as([]),
              Effect.catchIf(
                (refusal) => refusal.code === "folder_authorization_denied",
                (refusal) => Effect.succeed([refusal]),
              ),
            ),
          ),
        ),
        Effect.map((refusals) => refusals.flat()),
      )

  const commitSharingEntry = (input: {
    readonly actor: OwnerPrincipalRef
    readonly current: FolderSharingOf
    readonly kind: typeof folderAttachmentSetKind
    readonly idempotencyKey: string
    readonly value: Effect.Effect<FleetFactJsonValue, SpaceFolderError>
  }) =>
    recordFolderStream({
      folder: {
        folderId: input.current.row.folderId,
        spaceId: input.current.row.spaceId,
        ownerPrincipal: input.current.owner,
      },
      kind: input.kind,
      author: folderStreamAuthor(input.actor),
      idempotencyKey: input.idempotencyKey,
      input: { folderId: input.current.row.folderId },
      decide: input.value.pipe(Effect.map((value) => ({ value }))),
    }).pipe(Effect.mapError(folderStreamFailure))

  const refuseInactive = (current: FolderSharingOf) =>
    current.row.status === "active"
      ? Effect.void
      : Effect.fail(
          failure("folder_revoked", "The Folder is revoked.", {
            folderId: decodeFolderId(current.row.folderId),
          }),
        )

  const destinationHandles = (spaceId: string, current?: SpaceFolderPolicy) =>
    readOnceInFolderBinding(
      (reads) => reads.folderHandles,
      spaceId,
      Effect.gen(function* () {
        const policy = current ?? (yield* folderPolicy(spaceId))
        const registered = yield* db
          .select({
            folderId: outerSpaceRegistrationRevisions.folderId,
            handle: outerSpaceRegistrationRevisions.folderMentionHandle,
          })
          .from(outerSpaceCurrentRegistrations)
          .innerJoin(
            outerSpaceRegistrationRevisions,
            eq(
              outerSpaceCurrentRegistrations.registrationRevisionId,
              outerSpaceRegistrationRevisions.registrationRevisionId,
            ),
          )
          .where(
            and(
              eq(outerSpaceCurrentRegistrations.destinationSpaceId, spaceId),
              eq(outerSpaceRegistrationRevisions.family, "folder"),
              eq(outerSpaceRegistrationRevisions.status, "active"),
            ),
          )
          .orderBy(asc(outerSpaceRegistrationRevisions.folderId))
          .all()
          .pipe(
            Effect.mapError((cause) =>
              failure("provider_unavailable", "Folder names are unavailable.", {
                cause,
              }),
            ),
          )
        return nativeFolderHandles(policy, registered)
      }),
    )

  const freeMentionHandle = (destinationSpaceId: string, base: string) =>
    destinationHandles(destinationSpaceId).pipe(
      Effect.map(({ taken }) => availableFolderHandle(base, taken)),
    )

  const attachedFolders = (spaceId: SpaceFolderSpaceId) =>
    attachmentCandidates(spaceId).pipe(
      Effect.flatMap((candidates) => attachedOf(spaceId, candidates)),
    )

  const attachmentCandidates = (spaceId: SpaceFolderSpaceId) =>
    Effect.gen(function* () {
      const rows = yield* db
        .select()
        .from(outerSpaceFolders)
        .where(eq(outerSpaceFolders.status, "active"))
        .all()
        .pipe(
          Effect.mapError((cause) =>
            failure(
              "provider_unavailable",
              "The Folders held on this computer are unreadable.",
              { cause },
            ),
          ),
        )
      const reads = yield* FolderBindingReadsRef
      if (Option.isSome(reads))
        for (const row of rows) reads.value.rows.set(row.folderId, row)
      const attachedByOwnerSpace = new Map<string, ReadonlySet<string>>()
      for (const ownerSpaceId of new Set(rows.map((row) => row.spaceId)))
        attachedByOwnerSpace.set(
          ownerSpaceId,
          yield* foldersAttachedTo({
            database,
            ownerSpaceId,
            spaceId,
          }).pipe(
            Effect.mapError((cause) =>
              failure(
                "provider_unavailable",
                "The Folders' attachments are unreadable.",
                { cause },
              ),
            ),
          ),
        )
      return rows.filter(
        (row) =>
          !(row.spaceId === spaceId && ownFolder(row.role)) &&
          attachedByOwnerSpace.get(row.spaceId)?.has(row.folderId) === true,
      )
    })

  const detachedFromOwnSpace = (
    spaceId: SpaceFolderSpaceId,
    rows: ReadonlyArray<typeof outerSpaceFolders.$inferSelect>,
  ) =>
    Effect.gen(function* () {
      const homeRows = rows.filter(
        (row) => row.spaceId === spaceId && !ownFolder(row.role),
      )
      if (homeRows.length === 0) return new Set<string>()
      const everAttached = yield* foldersAttachedTo({
        database,
        ownerSpaceId: spaceId,
        spaceId,
      }).pipe(
        Effect.mapError((cause) =>
          failure(
            "provider_unavailable",
            "The Folders' attachments are unreadable.",
            { cause },
          ),
        ),
      )
      const detached = new Set<string>()
      for (const row of homeRows) {
        if (!everAttached.has(row.folderId)) continue
        const current = yield* folderSharingOf(decodeFolderId(row.folderId))
        if (current.state.attachments.get(spaceId)?.attachedBy === null)
          detached.add(row.folderId)
      }
      return detached
    })

  const attachedOf = (
    spaceId: SpaceFolderSpaceId,
    candidates: ReadonlyArray<typeof outerSpaceFolders.$inferSelect>,
  ) =>
    Effect.gen(function* () {
      const attached: Array<{ readonly folder: SpaceFolder }> = []
      if (!candidates.length) return attached
      const policy = yield* folderPolicy(spaceId).pipe(Effect.option)
      if (Option.isNone(policy)) return attached
      const handles = yield* destinationHandles(spaceId, policy.value)
      const taken = new Set(handles.taken)
      for (const row of candidates) {
        if (policy.value.scoped.has(row.folderId)) continue
        const current = yield* folderSharingOf(decodeFolderId(row.folderId))
        if (!current.attachedTo(spaceId)) continue
        const folder = yield* hydrateFolder(row)
        const mentionHandle =
          handles.names.get(row.folderId)?.local ??
          availableFolderHandle(row.mentionHandle, taken)
        taken.add(mentionHandle)
        attached.push({ folder: { ...folder, mentionHandle } })
      }
      return attached
    })

  const restrictedFrom = (actor: OwnerPrincipalRef, folderId: SpaceFolderId) =>
    activeRestrictions(folderId).pipe(
      Effect.orDie,
      Effect.flatMap((restrictions) =>
        restrictions[0] === undefined
          ? Effect.succeed(false)
          : spaceOwner(restrictions[0].spaceId).pipe(
              Effect.map((owner) =>
                restrictions.some((restriction) =>
                  restrictionNames(restriction, actor, owner),
                ),
              ),
            ),
      ),
    )

  const assertNotRestricted = (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) =>
    restrictedFrom(actor, folderId).pipe(
      Effect.flatMap((restricted) =>
        restricted
          ? Effect.fail(
              failure(
                "folder_restricted",
                "The acting Space member is explicitly excluded from this Folder.",
                { folderId },
              ),
            )
          : Effect.void,
      ),
    )

  const assertFetchAuthorized: SpaceFolderRepositoryApi["assertFetchAuthorized"] =
    (actor, folderId) =>
      Effect.gen(function* () {
        yield* requireAuthorizedFolder(actor, folderId)
        yield* assertNotRestricted(actor, folderId)
      })

  const accessible: SpaceFolderRepositoryApi["accessible"] = (actor) =>
    Effect.gen(function* () {
      const rows = yield* db
        .select()
        .from(outerSpaceFolders)
        .where(eq(outerSpaceFolders.status, "active"))
        .orderBy(asc(outerSpaceFolders.folderId))
        .all()
        .pipe(
          Effect.mapError((cause) =>
            failure("provider_unavailable", "Folder listing failed.", {
              cause,
            }),
          ),
        )
      const folders: Array<SpaceFolder> = []
      for (const row of rows) {
        if (ownFolder(row.role)) continue
        const sharing = yield* folderSharingOf(decodeFolderId(row.folderId))
        if (sharing.owns(actor)) folders.push(yield* hydrateFolder(row))
      }
      return folders
    })

  const source: SpaceFolderRepositoryApi["source"] = (actor, folderId) =>
    Effect.gen(function* () {
      const folder = yield* get(actor, folderId)
      return yield* readFolderLocation({
        database,
        spaceId: folder.spaceId,
        folderId,
      }).pipe(
        Effect.map((location) => location.source),
        Effect.mapError(folderStreamFailure),
      )
    })
  return {
    ...scope,
    activeRestrictions,
    ownerForFolder,
    refuseSpaceFolder,
    assertLegacyAttachment,
    folderPolicy,
    destinationHandles,
    attachedAccess,
    landingRefusals,
    commitSharingEntry,
    refuseInactive,
    freeMentionHandle,
    attachedFolders,
    attachmentCandidates,
    detachedFromOwnSpace,
    attachedOf,
    restrictedFrom,
    assertNotRestricted,
    assertFetchAuthorized,
    accessible,
    source,
  }
}

export type RepositoryAccessScope = ReturnType<typeof makeRepositoryAccess>
