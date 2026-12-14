import { personRef } from "@outer/gate/contracts/context-identity"
import { folderUses } from "#outer/folders/copy-on-edit/schema"
import { Journal } from "#outer/journal/journal"
import {
  folderAttachmentSetKind,
  folderAuthoritySetKind,
  folderRegisteredKind,
  folderRestrictionSetKind,
  folderRevokedKind,
  folderVersionBundledKind,
  folderStreamAuthor,
  setFolderHandle,
} from "#outer/folders/folder-stream"
import { SpaceRegistrationIdSchema } from "@outer/gate/contracts/folder-space"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  decodeSpaceFolder,
  decodeSpaceFolderRestriction,
  SPACE_FOLDER_SCHEMA_VERSION,
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderId,
  type SpaceFolderMentionRenameInput,
  SpaceFolderReceiptIdSchema,
  type SpaceFolderRevocationInput,
  type SpaceFolderSpaceId,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import { Clock, Duration, Effect, Option, Schema } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  outerFolderCustodies,
  outerFolderProviderPreparations,
  outerSpaceFolderCredentialBindings,
  outerSpaceFolderRestrictions,
  outerSpaceFolders,
  outerSpaceFolderVersions,
  outerTaskFolderBindings,
} from "#outer/database/space-folder-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  decodeStoredJson,
  decodeFolderSpaceId,
  decodeMentionLookupResult,
  ownerId,
  failure,
  folderBundleIdempotencyKey,
  isSpaceFolderError,
  subjectKey,
  restrictionNames,
  FolderCustodyRecordSchema,
  FolderProviderPreparationPayloadSchema,
} from "#outer/folders/repository/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { RepositoryHeadsScope } from "#outer/folders/repository/heads"
import * as Crypto from "@outer/utils/crypto"

const CUSTODY_READY_WAIT = Duration.seconds(40)
const CUSTODY_RECHECK_MS = 2_000

export function makeRepositoryRegistrations(scope: RepositoryHeadsScope) {
  const {
    database,
    digestCrypto,
    journal,
    recordFolderStream,
    recordFolderHead,
    folderStreamFailure,
    assertHandleFree,
    spaceOwner,
    hydrateFolder,
    hydrateVersion,
    recordReceipt,
    receipt,
    assertSpaceAuthority,
    assertLegacyAttachment,
    requireFolderRow,
    requireAuthorizedFolder,
    ownFolder,
    folderSharingOf,
    sharingView,
    refuseSpaceFolder,
    commitSharingEntry,
    refuseInactive,
    freeMentionHandle,
    resolveSpaceRegistration,
    registerSpace,
  } = scope
  const db = database.db
  const custodyWaiters = new Map<string, Set<() => void>>()

  const custodyBecameReady = (folderId: string) =>
    Effect.sync(() => {
      const waiters = custodyWaiters.get(folderId)
      custodyWaiters.delete(folderId)
      for (const wake of waiters ?? []) wake()
    })

  const nextCustodyChange = (folderId: string) =>
    Effect.callback<void>((resume) => {
      const wake = () => resume(Effect.void)
      const waiters = custodyWaiters.get(folderId) ?? new Set<() => void>()
      waiters.add(wake)
      custodyWaiters.set(folderId, waiters)
      return Effect.sync(() => {
        waiters.delete(wake)
        if (waiters.size === 0 && custodyWaiters.get(folderId) === waiters)
          custodyWaiters.delete(folderId)
      })
    })

  const custodyPreparing = (folderId: string) =>
    db
      .select({ status: outerFolderCustodies.status })
      .from(outerFolderCustodies)
      .where(eq(outerFolderCustodies.folderId, folderId))
      .all()
      .pipe(
        Effect.map(
          (rows) =>
            rows.length > 0 && rows.every((row) => row.status === "preparing"),
        ),
        Effect.orElseSucceed(() => false),
      )

  const untilCustodyReady = (folder: {
    readonly folderId: SpaceFolderId
    readonly displayName: string
  }) =>
    Effect.gen(function* () {
      const deadline =
        (yield* Clock.currentTimeMillis) + Duration.toMillis(CUSTODY_READY_WAIT)
      while (yield* custodyPreparing(folder.folderId)) {
        const left = deadline - (yield* Clock.currentTimeMillis)
        if (left <= 0)
          return yield* Effect.fail(
            failure(
              "provider_unavailable",
              `${folder.displayName} is still being prepared, so it was not added to the Space yet. It joins its Spaces by itself once it is ready, or add it again in a minute.`,
              { folderId: folder.folderId },
            ),
          )
        yield* Effect.raceFirst(
          nextCustodyChange(folder.folderId),
          Effect.sleep(Duration.millis(Math.min(left, CUSTODY_RECHECK_MS))),
        )
      }
      return yield* Effect.void
    })

  const ensureAttachmentRegistration = (
    actor: OwnerPrincipalRef,
    folder: SpaceFolder,
    destinationSpaceId: SpaceFolderSpaceId,
  ) =>
    resolveSpaceRegistration(actor, {
      destinationSpaceId,
      folderId: folder.folderId,
    }).pipe(
      Effect.catchIf(
        (error) => error.code === "folder_missing",
        () =>
          Effect.gen(function* () {
            return yield* registerSpace(actor, {
              registrationId: Schema.decodeUnknownSync(
                SpaceRegistrationIdSchema,
              )(`folder-attachment:${folder.folderId}:${destinationSpaceId}`),
              destinationSpaceId,
              folderId: folder.folderId,
              mentionHandle: yield* freeMentionHandle(
                destinationSpaceId,
                folder.mentionHandle,
              ),
            })
          }),
      ),
    )

  const attach: SpaceFolderRepositoryApi["attach"] = (actor, input) =>
    Effect.gen(function* () {
      const waited = yield* folderSharingOf(input.folderId)
      yield* assertSpaceAuthority(actor, input.spaceId)
      if (!waited.owns(actor))
        return yield* Effect.fail(
          failure(
            "folder_authorization_denied",
            "Only the Folder's owner and its members attach it, each to their own Spaces.",
            { folderId: input.folderId },
          ),
        )
      yield* refuseInactive(waited)
      yield* untilCustodyReady({
        folderId: input.folderId,
        displayName: waited.row.displayName,
      })
      const current = yield* folderSharingOf(input.folderId)
      yield* refuseInactive(current)
      if (input.spaceId === current.row.spaceId && ownFolder(current.row.role))
        return yield* Effect.fail(
          failure(
            "space_folder_fixed",
            "The Space folder is already its own Space's folder.",
            { folderId: input.folderId },
          ),
        )
      yield* assertSpaceAuthority(actor, input.spaceId)
      if (!current.owns(actor))
        return yield* Effect.fail(
          failure(
            "folder_authorization_denied",
            "Only the Folder's owner and its members attach it, each to their own Spaces.",
            { folderId: input.folderId },
          ),
        )
      yield* assertLegacyAttachment(input.spaceId, current.row)
      const prior = current.state.attachments.get(input.spaceId)
      if (
        prior?.attachedBy === undefined ||
        prior.attachedBy === null ||
        !ownerPrincipalRefsEqual(prior.attachedBy, actor)
      )
        yield* commitSharingEntry({
          actor,
          current,
          kind: folderAttachmentSetKind,
          idempotencyKey: `folder-attachment:${input.folderId}:${input.spaceId}:${prior?.entryId ?? "none"}:attached`,
          value: folderAttachmentSetKind
            .encode({ spaceId: input.spaceId, attachedBy: actor })
            .pipe(
              Effect.mapError((cause) =>
                failure(
                  "descriptor_invalid",
                  "The attachment is not a valid entry.",
                  { folderId: input.folderId, cause },
                ),
              ),
            ),
        })
      yield* ensureAttachmentRegistration(
        actor,
        yield* hydrateFolder(current.row),
        input.spaceId,
      )
      return sharingView(yield* folderSharingOf(input.folderId), actor)
    })

  const detach: SpaceFolderRepositoryApi["detach"] = (actor, input) =>
    Effect.gen(function* () {
      const current = yield* folderSharingOf(input.folderId)
      if (!ownerPrincipalRefsEqual(actor, current.owner))
        yield* assertSpaceAuthority(actor, input.spaceId)
      if (input.spaceId === current.row.spaceId && ownFolder(current.row.role))
        return yield* Effect.fail(
          failure(
            "space_folder_fixed",
            "A Space's own folder cannot be detached from its own Space; it goes only with its Space.",
            { folderId: input.folderId },
          ),
        )
      const prior = current.state.attachments.get(input.spaceId)
      if (
        prior?.attachedBy === null ||
        (prior === undefined && input.spaceId !== current.row.spaceId)
      )
        return sharingView(current, actor)
      yield* commitSharingEntry({
        actor,
        current,
        kind: folderAttachmentSetKind,
        idempotencyKey: `folder-attachment:${input.folderId}:${input.spaceId}:${prior?.entryId ?? "none"}:detached`,
        value: folderAttachmentSetKind
          .encode({ spaceId: input.spaceId, attachedBy: null })
          .pipe(
            Effect.mapError((cause) =>
              failure(
                "descriptor_invalid",
                "The detachment is not a valid entry.",
                { folderId: input.folderId, cause },
              ),
            ),
          ),
      })
      return sharingView(yield* folderSharingOf(input.folderId), actor)
    })

  const commitPreparedRegistration: SpaceFolderRepositoryApi["commitPreparedRegistration"] =
    (actor, input) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const { folder } = input
          yield* assertSpaceAuthority(actor, folder.spaceId)
          if (folder.status !== "active") {
            return yield* Effect.fail(
              failure(
                "provider_finalization_required",
                "Prepared registration must retain the authoritative active-or-revoked lifecycle state.",
                { folderId: folder.folderId },
              ),
            )
          }
          const now = folder.registeredAt
          const baseline =
            input.baselineVersion === null
              ? null
              : {
                  ref: input.baselineVersion.ref,
                  parentVersionId: null,
                  producerTaskId: null,
                  restoredFromVersionId: null,
                  settlementReceiptId:
                    input.baselineVersion.settlementReceiptId,
                  createdAt: input.baselineVersion.createdAt,
                }
          yield* assertHandleFree({
            spaceId: folder.spaceId,
            handle: folder.mentionHandle,
            folderId: folder.folderId,
          })
          const owner = yield* spaceOwner(folder.spaceId)
          yield* recordFolderHead({
            head: {
              folderId: folder.folderId,
              spaceId: folder.spaceId,
              ownerPrincipal: owner,
            },
            kind: folderRegisteredKind,
            author: folderStreamAuthor(folder.registeredBy),
            idempotencyKey: `folder-registration:${folder.folderId}`,
            input: { folderId: folder.folderId },
            ...(input.baselineLeadBundle === undefined
              ? {}
              : { extraContent: [input.baselineLeadBundle.address] }),
            decide: Effect.gen(function* () {
              return {
                value: yield* folderRegisteredKind.encode({
                  ...(input.source === undefined
                    ? {}
                    : { source: input.source }),
                  family: folder.family,
                  kindId: folder.kindId,
                  descriptorSchemaVersion: folder.descriptorSchemaVersion,
                  descriptor: folder.descriptor,
                  providerProtocolVersion: folder.providerProtocolVersion,
                  providerArtifactFingerprint:
                    folder.providerArtifactFingerprint,
                  providerRefFormatVersion: folder.providerRefFormatVersion,
                  writerPolicy: folder.writerPolicy,
                  boundaryRequirement: folder.boundaryRequirement,
                  role: input.role,
                  generation: folder.generation,
                  registeredBy: folder.registeredBy,
                  registrationReceiptId: folder.registrationReceiptId,
                  registeredAt: folder.registeredAt,
                  baseline,
                }),
                content: {
                  displayName: folder.displayName,
                  mentionHandle: folder.mentionHandle,
                },
              }
            }),
          }).pipe(
            Effect.mapError((cause) =>
              failure(
                "provider_unavailable",
                "Folder registration could not be recorded.",
                { folderId: folder.folderId, cause },
              ),
            ),
          )
          if (
            folder.authority !== undefined ||
            (folder.remotes !== undefined && folder.remotes.length > 0)
          ) {
            yield* scope
              .recordFolderStream({
                folder: {
                  folderId: folder.folderId,
                  spaceId: folder.spaceId,
                  ownerPrincipal: owner,
                },
                kind: folderAuthoritySetKind,
                author: folderStreamAuthor(folder.registeredBy),
                idempotencyKey: `folder-registration-authority:${folder.folderId}`,
                input: { folderId: folder.folderId },
                decide: Effect.gen(function* () {
                  return {
                    value: yield* folderAuthoritySetKind.encode({
                      authority: folder.authority ?? { kind: "lead" },
                      ...(folder.remotes === undefined
                        ? {}
                        : { remotes: folder.remotes }),
                    }),
                  }
                }),
              })
              .pipe(
                Effect.mapError((cause) =>
                  failure(
                    "provider_unavailable",
                    "Folder authority metadata could not be recorded.",
                    { folderId: folder.folderId, cause },
                  ),
                ),
              )
          }
          if (
            input.baselineLeadBundle !== undefined &&
            input.baselineVersion !== null
          ) {
            const baselineVersionId = input.baselineVersion.ref.versionId
            const baselineBundle = input.baselineLeadBundle
            yield* scope
              .recordFolderStream({
                folder: {
                  folderId: folder.folderId,
                  spaceId: folder.spaceId,
                  ownerPrincipal: owner,
                },
                kind: folderVersionBundledKind,
                author: folderStreamAuthor(folder.registeredBy),
                idempotencyKey: folderBundleIdempotencyKey(
                  folder.folderId,
                  baselineVersionId,
                ),
                input: {
                  folderId: folder.folderId,
                  versionId: baselineVersionId,
                },
                decide: Effect.gen(function* () {
                  return {
                    value: yield* folderVersionBundledKind.encode({
                      versionId: baselineVersionId,
                      leadBundle: baselineBundle,
                    }),
                  }
                }),
              })
              .pipe(
                Effect.mapError((cause) =>
                  failure(
                    "provider_unavailable",
                    "Folder baseline Lead bundle metadata could not be recorded.",
                    { folderId: folder.folderId, cause },
                  ),
                ),
              )
          }
          if (folder.credentialBinding !== null) {
            yield* db
              .insert(outerSpaceFolderCredentialBindings)
              .values({
                bindingId: folder.credentialBinding.bindingId,
                bindingKind: folder.credentialBinding.kind,
                createdAt: now,
                generation: folder.generation,
                opaqueRefJson: JSON.stringify(folder.credentialBinding),
                folderId: folder.folderId,
                revokedAt: null,
                spaceId: folder.spaceId,
                status: "active",
                updatedAt: now,
              })
              .pipe(
                Effect.mapError((cause) =>
                  failure(
                    "credential_binding_unavailable",
                    "Credential binding registration failed.",
                    { folderId: folder.folderId, cause },
                  ),
                ),
              )
          }
          if (input.custody !== null) {
            yield* db.insert(outerFolderCustodies).values({
              custodyId: input.custody.custodyId,
              folderId: input.custody.folderId,
              kindId: input.custody.kindId,
              providerId: input.custody.providerId,
              custodyRoot: input.custody.custodyRoot,
              status: "preparing",
              createdAt: input.custody.createdAt,
              updatedAt: input.custody.updatedAt,
            })
          }
          yield* db.insert(outerFolderProviderPreparations).values({
            preparationId: input.preparation.preparationId,
            folderId: folder.folderId,
            operationId: null,
            kindId: folder.kindId,
            providerId: input.preparation.providerId,
            operation: "registration",
            status: "finalizing",
            preparationJson: JSON.stringify(input.preparation.payload),
            createdAt: now,
            updatedAt: now,
          })
          yield* recordReceipt(input.receipt)
          return folder
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          isSpaceFolderError(cause)
            ? cause
            : failure(
                "provider_unavailable",
                "Prepared Folder registration could not be committed.",
                { folderId: input.folder.folderId, cause },
              ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
      )

  const finalizePreparedRegistration: SpaceFolderRepositoryApi["finalizePreparedRegistration"] =
    (folderId, preparationId) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const row = yield* requireFolderRow(folderId)
          if (row.status === "revoked") {
            return yield* Effect.fail(
              failure(
                "folder_revoked",
                "The Folder was revoked during registration.",
                {
                  folderId,
                },
              ),
            )
          }
          const now = new Date().toISOString()
          yield* db
            .update(outerFolderCustodies)
            .set({ status: "ready", updatedAt: now })
            .where(eq(outerFolderCustodies.folderId, folderId))
          if (preparationId !== null) {
            yield* db
              .update(outerFolderProviderPreparations)
              .set({ status: "completed", updatedAt: now })
              .where(
                eq(
                  outerFolderProviderPreparations.preparationId,
                  preparationId,
                ),
              )
          }
          return yield* hydrateFolder(row)
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          isSpaceFolderError(cause)
            ? cause
            : failure(
                "provider_finalization_required",
                "Prepared Folder registration could not be finalized.",
                { folderId, cause },
              ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.tap(() => custodyBecameReady(folderId)),
      )

  const listRecoverableRegistrations: SpaceFolderRepositoryApi["listRecoverableRegistrations"] =
    () =>
      Effect.gen(function* () {
        const rows = yield* db
          .select({
            folder: outerSpaceFolders,
            custody: outerFolderCustodies,
            preparation: outerFolderProviderPreparations,
          })
          .from(outerFolderProviderPreparations)
          .innerJoin(
            outerSpaceFolders,
            eq(
              outerSpaceFolders.folderId,
              outerFolderProviderPreparations.folderId,
            ),
          )
          .leftJoin(
            outerFolderCustodies,
            eq(outerFolderCustodies.folderId, outerSpaceFolders.folderId),
          )
          .where(
            and(
              eq(outerFolderProviderPreparations.operation, "registration"),
              inArray(outerFolderProviderPreparations.status, [
                "finalizing",
                "recovery_required",
              ]),
            ),
          )
          .all()
          .pipe(Effect.orDie)
        return yield* Effect.forEach(rows, (entry) =>
          Effect.gen(function* () {
            const baselineRow = yield* db
              .select()
              .from(outerSpaceFolderVersions)
              .where(
                eq(outerSpaceFolderVersions.folderId, entry.folder.folderId),
              )
              .limit(1)
              .get()
              .pipe(Effect.orDie)
            const payload = Schema.decodeUnknownOption(
              FolderProviderPreparationPayloadSchema,
            )(decodeStoredJson(entry.preparation.preparationJson)).pipe(
              Option.getOrElse(() => ({})),
            )
            return {
              folder: yield* hydrateFolder(entry.folder),
              custody: entry.custody
                ? Schema.decodeUnknownSync(FolderCustodyRecordSchema)(
                    entry.custody,
                  )
                : null,
              baselineVersion: baselineRow
                ? yield* hydrateVersion(baselineRow)
                : null,
              preparationId: entry.preparation.preparationId,
              providerId: entry.preparation.providerId,
              payload,
            }
          }),
        )
      })

  const revokeFolder = (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRevocationInput,
    authorizeRole: (row: {
      readonly role: string | null
      readonly folderId: string
    }) => Effect.Effect<void, SpaceFolderError>,
  ) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const row = yield* requireAuthorizedFolder(actor, input.folderId)
        yield* authorizeRole(row)
        const current = yield* hydrateFolder(row)
        if (current.generation !== input.expectedGeneration) {
          return yield* Effect.fail(
            failure(
              "folder_generation_stale",
              "Folder revocation used a stale generation.",
              { folderId: input.folderId },
            ),
          )
        }
        const now = new Date().toISOString()
        const revocationReceiptId = `receipt:${yield* digestCrypto.randomUUIDv4.pipe(Effect.orDie)}`
        const next = decodeSpaceFolder({
          ...current,
          credentialBinding: null,
          status: "revoked",
          generation: current.generation + 1,
          revokedAt: now,
          revocationReceiptId,
        })
        yield* recordFolderStream({
          folder: {
            folderId: current.folderId,
            spaceId: current.spaceId,
            ownerPrincipal: yield* spaceOwner(current.spaceId),
          },
          kind: folderRevokedKind,
          author: folderStreamAuthor(actor),
          idempotencyKey: `folder-revocation:${current.folderId}:${input.expectedGeneration}`,
          input: {
            folderId: current.folderId,
            expectedGeneration: input.expectedGeneration,
          },
          decide: Effect.gen(function* () {
            return {
              value: yield* folderRevokedKind.encode({
                generation: next.generation,
                revocationReceiptId: Schema.decodeUnknownSync(
                  SpaceFolderReceiptIdSchema,
                )(revocationReceiptId),
                revokedAt: now,
              }),
              content: input.reason,
            }
          }),
        }).pipe(Effect.mapError(folderStreamFailure))
        yield* recordReceipt(
          receipt({
            receiptId: revocationReceiptId,
            spaceId: next.spaceId,
            subject: { kind: "folder", folderId: next.folderId },
            action: "folder_revoked",
            actor,
            folder: next,
            details: { reason: input.reason, generation: next.generation },
            occurredAt: now,
          }),
        )
        return next
      }),
      database,
    ).pipe(Effect.provideService(SqliteGatewayDatabase, database))

  const revoke: SpaceFolderRepositoryApi["revoke"] = (actor, input) =>
    revokeFolder(actor, input, (row) => refuseSpaceFolder(row, "revoked"))

  const abandonPreparedRegistration: SpaceFolderRepositoryApi["abandonPreparedRegistration"] =
    (actor, input) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          yield* requireAuthorizedFolder(actor, input.folder.folderId)
          yield* db
            .update(outerFolderProviderPreparations)
            .set({ status: "aborted", updatedAt: new Date().toISOString() })
            .where(
              eq(
                outerFolderProviderPreparations.preparationId,
                input.preparationId,
              ),
            )
            .pipe(
              Effect.mapError((cause) =>
                failure(
                  "provider_unavailable",
                  "The unfinished registration could not be set aside.",
                  { folderId: input.folder.folderId, cause },
                ),
              ),
            )
          yield* revokeFolder(
            actor,
            {
              folderId: input.folder.folderId,
              expectedGeneration: input.folder.generation,
              reason: "Its registration did not finish.",
            },
            () => Effect.void,
          )
        }),
        database,
      ).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.asVoid,
      )

  const retireOwnerFolder: SpaceFolderRepositoryApi["retireOwnerFolder"] = (
    actor,
    input,
  ) =>
    revokeFolder(actor, input, (row) =>
      row.role === "owner_folder"
        ? Effect.void
        : Effect.fail(
            failure(
              "space_folder_fixed",
              "Changing a Space's working directory retires only its owner folder.",
              { folderId: input.folderId },
            ),
          ),
    )

  const renameFolder = (
    actor: OwnerPrincipalRef,
    input: SpaceFolderMentionRenameInput & {
      readonly displayName?: string
      readonly expectedNames?: {
        readonly displayName: string
        readonly mentionHandle: string
      }
    },
  ) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const row = yield* requireAuthorizedFolder(actor, input.folderId)
        const current = yield* hydrateFolder(row)
        const displayName = input.displayName ?? current.displayName
        if (
          current.mentionHandle === input.mentionHandle &&
          current.displayName === displayName
        )
          return current
        if (
          input.expectedNames !== undefined &&
          (current.mentionHandle !== input.expectedNames.mentionHandle ||
            current.displayName !== input.expectedNames.displayName)
        )
          return yield* failure(
            "descriptor_invalid",
            "The Folder was renamed after this edit was read; read folders.json again.",
            { folderId: input.folderId },
          )
        const now = new Date().toISOString()
        const renameId = yield* digestCrypto.randomUUIDv4.pipe(Effect.orDie)
        const next = decodeSpaceFolder({
          ...current,
          displayName,
          mentionHandle: input.mentionHandle,
        })
        yield* setFolderHandle({
          database,
          owner: yield* spaceOwner(current.spaceId),
          spaceId: current.spaceId,
          folderId: current.folderId,
          author: folderStreamAuthor(actor),
          handle: next.mentionHandle,
          displayName: next.displayName,
          idempotencyKey: `folder-rename:${current.folderId}:${renameId}`,
          precondition: assertHandleFree({
            spaceId: current.spaceId,
            handle: next.mentionHandle,
            folderId: current.folderId,
          }),
        }).pipe(
          Effect.provideService(Journal, journal),
          Effect.provideService(Crypto.Crypto, digestCrypto),
          Effect.mapError(folderStreamFailure),
        )
        yield* recordReceipt(
          receipt({
            receiptId: `receipt:${yield* digestCrypto.randomUUIDv4.pipe(Effect.orDie)}`,
            spaceId: next.spaceId,
            subject: { kind: "folder", folderId: next.folderId },
            action: "folder_mention_renamed",
            actor,
            folder: next,
            details: {
              previousDisplayName: current.displayName,
              displayName: next.displayName,
              previousMentionHandle: current.mentionHandle,
              mentionHandle: next.mentionHandle,
            },
            occurredAt: now,
          }),
        )
        return next
      }),
      database,
    ).pipe(Effect.provideService(SqliteGatewayDatabase, database))

  const rename: SpaceFolderRepositoryApi["rename"] = renameFolder

  const renameMention: SpaceFolderRepositoryApi["renameMention"] = renameFolder

  const restrict: SpaceFolderRepositoryApi["restrict"] = (actor, input) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const folderRow = yield* requireAuthorizedFolder(actor, input.folderId)
        yield* refuseSpaceFolder(folderRow, "restricted")
        const key = subjectKey(input.subject)
        const existing = yield* db
          .select({ restrictionId: outerSpaceFolderRestrictions.restrictionId })
          .from(outerSpaceFolderRestrictions)
          .where(
            and(
              eq(outerSpaceFolderRestrictions.folderId, input.folderId),
              eq(outerSpaceFolderRestrictions.subjectKind, input.subject.kind),
              eq(outerSpaceFolderRestrictions.subjectKey, key),
              eq(outerSpaceFolderRestrictions.status, "active"),
            ),
          )
          .get()
          .pipe(Effect.orDie)
        if (existing !== undefined)
          return yield* Effect.fail(
            failure(
              "provider_unavailable",
              "A restriction of this subject is already in effect on the Folder.",
              { folderId: input.folderId },
            ),
          )
        const now = new Date().toISOString()
        const restriction = decodeSpaceFolderRestriction({
          schemaVersion: SPACE_FOLDER_SCHEMA_VERSION,
          restrictionId: `space_folder_restriction:${crypto.randomUUID()}`,
          spaceId: folderRow.spaceId,
          folderId: input.folderId,
          effect: "deny",
          subject: input.subject,
          status: "active",
          receiptId: `receipt:${crypto.randomUUID()}`,
          createdAt: now,
          revokedAt: null,
        })
        const restricted = {
          subjectKind: input.subject.kind,
          subjectKey: key,
        }
        const owner = yield* spaceOwner(folderRow.spaceId)
        const holders = yield* db
          .select({
            taskId: taskRows.taskId,
            personId: taskRows.personId,
          })
          .from(outerTaskFolderBindings)
          .innerJoin(
            taskRows,
            eq(taskRows.taskId, outerTaskFolderBindings.taskId),
          )
          .where(
            and(
              eq(outerTaskFolderBindings.folderId, input.folderId),
              eq(outerTaskFolderBindings.status, "active"),
            ),
          )
          .all()
          .pipe(Effect.orDie)
        const withdrawn = holders.filter((task) =>
          restrictionNames(restricted, personRef(task.personId), owner),
        )
        const discarded = (yield* db
          .select({
            copyId: folderUses.copyId,
            taskId: folderUses.taskId,
            personId: taskRows.personId,
          })
          .from(folderUses)
          .innerJoin(taskRows, eq(taskRows.taskId, folderUses.taskId))
          .where(
            and(
              eq(folderUses.folderId, input.folderId),
              isNull(folderUses.retiredAt),
            ),
          )
          .all()
          .pipe(Effect.orDie)).filter((copy) =>
          restrictionNames(restricted, personRef(copy.personId), owner),
        )
        yield* recordFolderStream({
          folder: {
            folderId: restriction.folderId,
            spaceId: restriction.spaceId,
            ownerPrincipal: owner,
          },
          kind: folderRestrictionSetKind,
          author: folderStreamAuthor(actor),
          idempotencyKey: `folder-restriction:${restriction.restrictionId}:active`,
          input: {
            folderId: restriction.folderId,
            restrictionId: restriction.restrictionId,
            status: "active",
          },
          decide: Effect.gen(function* () {
            return {
              value: yield* folderRestrictionSetKind.encode({ restriction }),
            }
          }),
        }).pipe(Effect.mapError(folderStreamFailure))
        yield* recordReceipt(
          receipt({
            receiptId: restriction.receiptId,
            spaceId: restriction.spaceId,
            subject: {
              kind: "folder",
              folderId: restriction.folderId,
            },
            action: "folder_restricted",
            actor,
            folder: yield* hydrateFolder(folderRow),
            details: { subject: restriction.subject },
            occurredAt: now,
          }),
        )
        return {
          restriction,
          withdrawnFrom: withdrawn.map((task) => task.taskId),
          discardedIn: [...new Set(discarded.map((copy) => copy.taskId))],
        }
      }),
      database,
    ).pipe(Effect.provideService(SqliteGatewayDatabase, database))

  const liftRestriction: SpaceFolderRepositoryApi["liftRestriction"] = (
    actor,
    input,
  ) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const folderRow = yield* requireAuthorizedFolder(actor, input.folderId)
        const active = yield* db
          .select({
            restrictionId: outerSpaceFolderRestrictions.restrictionId,
            restrictionJson: outerSpaceFolderRestrictions.restrictionJson,
          })
          .from(outerSpaceFolderRestrictions)
          .where(
            and(
              eq(outerSpaceFolderRestrictions.folderId, input.folderId),
              eq(outerSpaceFolderRestrictions.subjectKind, input.subject.kind),
              eq(
                outerSpaceFolderRestrictions.subjectKey,
                subjectKey(input.subject),
              ),
              eq(outerSpaceFolderRestrictions.status, "active"),
            ),
          )
          .get()
          .pipe(Effect.orDie)
        if (active === undefined)
          return yield* Effect.fail(
            failure(
              "folder_missing",
              "No restriction of this subject is in effect on the Folder.",
              { folderId: input.folderId },
            ),
          )
        const now = new Date().toISOString()
        const lifted = decodeSpaceFolderRestriction({
          ...decodeSpaceFolderRestriction(
            decodeStoredJson(active.restrictionJson),
          ),
          status: "revoked",
          revokedAt: now,
        })
        const owner = yield* spaceOwner(lifted.spaceId)
        yield* recordFolderStream({
          folder: {
            folderId: lifted.folderId,
            spaceId: lifted.spaceId,
            ownerPrincipal: owner,
          },
          kind: folderRestrictionSetKind,
          author: folderStreamAuthor(actor),
          idempotencyKey: `folder-restriction:${lifted.restrictionId}:revoked`,
          input: {
            folderId: lifted.folderId,
            restrictionId: lifted.restrictionId,
            status: "revoked",
          },
          decide: Effect.gen(function* () {
            return {
              value: yield* folderRestrictionSetKind.encode({
                restriction: lifted,
              }),
            }
          }),
        }).pipe(Effect.mapError(folderStreamFailure))
        yield* recordReceipt(
          receipt({
            receiptId: `receipt:${crypto.randomUUID()}`,
            spaceId: lifted.spaceId,
            subject: { kind: "folder", folderId: lifted.folderId },
            action: "folder_restriction_lifted",
            actor,
            folder: yield* hydrateFolder(folderRow),
            details: {
              restrictionId: lifted.restrictionId,
              subject: lifted.subject,
            },
            occurredAt: now,
          }),
        )
        return lifted
      }),
      database,
    ).pipe(Effect.provideService(SqliteGatewayDatabase, database))

  const lookupMentions: SpaceFolderRepositoryApi["lookupMentions"] = (
    actor,
    input,
  ) =>
    Effect.gen(function* () {
      if (input.handles.length === 0) return { matches: [] }
      const actorSpaces = yield* db
        .select({ id: outerUserSpaces.id })
        .from(outerUserSpaces)
        .where(
          and(
            eq(outerUserSpaces.ownerPrincipalKind, actor.kind),
            eq(outerUserSpaces.ownerPrincipalId, ownerId(actor)),
          ),
        )
        .all()
        .pipe(Effect.orDie)
      const actorSpaceIds = actorSpaces.map((row) =>
        decodeFolderSpaceId(row.id),
      )
      const permittedSpaceIds = input.spaceIds
        ? actorSpaceIds.filter((id) => input.spaceIds?.includes(id))
        : actorSpaceIds
      if (permittedSpaceIds.length === 0) return { matches: [] }
      const rows = yield* db
        .select({
          handle: outerSpaceFolders.mentionHandle,
          family: outerSpaceFolders.family,
          kindId: outerSpaceFolders.kindId,
          folderId: outerSpaceFolders.folderId,
          spaceId: outerSpaceFolders.spaceId,
        })
        .from(outerSpaceFolders)
        .where(
          and(
            eq(outerSpaceFolders.status, "active"),
            inArray(outerSpaceFolders.mentionHandle, [...input.handles]),
            inArray(outerSpaceFolders.spaceId, permittedSpaceIds),
          ),
        )
        .orderBy(
          asc(outerSpaceFolders.mentionHandle),
          asc(outerSpaceFolders.spaceId),
        )
        .all()
        .pipe(Effect.orDie)
      const ambiguous = rows.find((row, index) => {
        const prior = rows[index - 1]
        return (
          prior !== undefined &&
          prior.handle === row.handle &&
          prior.spaceId === row.spaceId
        )
      })
      if (ambiguous !== undefined)
        return yield* Effect.fail(
          failure(
            "descriptor_invalid",
            `Folder mention @${ambiguous.handle} names more than one active Folder in Space ${ambiguous.spaceId}; rename one of them.`,
          ),
        )
      return decodeMentionLookupResult({ matches: rows })
    })
  return {
    ...scope,
    ensureAttachmentRegistration,
    attach,
    detach,
    commitPreparedRegistration,
    finalizePreparedRegistration,
    listRecoverableRegistrations,
    revokeFolder,
    revoke,
    abandonPreparedRegistration,
    retireOwnerFolder,
    renameFolder,
    rename,
    renameMention,
    restrict,
    liftRestriction,
    lookupMentions,
  }
}

export type RepositoryRegistrationsScope = ReturnType<
  typeof makeRepositoryRegistrations
>
