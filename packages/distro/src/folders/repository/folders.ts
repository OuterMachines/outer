import { sha256Hex } from "#outer/crypto/hash"
import { personRef } from "@outer/gate/contracts/context-identity"
import { Journal } from "#outer/journal/journal"
import {
  folderAuthoritySetKind,
  folderRemotesSetKind,
  folderVersionBundledKind,
  readFolderSyncs,
  recordFolderSync,
  folderHeadAdvancedKind,
  folderStreamAuthor,
  readFolderLocation,
} from "#outer/folders/folder-stream"
import { retractTaskFolderBindings } from "#outer/folders/task-folder-bindings"
import { prewarmFolderIdOfTask } from "#outer/folders/prewarm-tasks"
import {
  type FolderCaptureSource,
  TaskFolderScopeRevisionIdSchema,
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderSpaceId,
  SpaceFolderSpaceIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { outerTaskPlaces } from "#outer/database/execution-host-schema"
import { SpaceRegistrationIdSchema } from "@outer/gate/contracts/folder-space"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
} from "drizzle-orm"
import { Clock, Effect, Schema, type Types } from "effect"
import {
  outerFolderCommitOperations,
  outerFolderCustodies,
  outerSpaceFolderHeads,
  outerSpaceFolders,
  outerSpaceFolderVersions,
  outerRootFolderScopeRevisions,
  outerTaskFolderBindings,
  outerTaskFolderExecutionContexts,
} from "#outer/database/space-folder-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import {
  keptActiveFolders,
  keptFolderRows,
  keptScopeRevisions,
} from "#outer/folders/repository/kept-reads"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  decodeTaskFolderExecutionContext,
  decodeTaskFolderBindingSet,
  decodeFolderId,
  freshFolderBindingReads,
  FolderBindingReadsRef,
  failure,
  folderBundleIdempotencyKey,
  versionRecord,
  parseScopeRevision,
  parseTaskExecutionContext,
} from "#outer/folders/repository/shared"
import type { SpaceFolderRole } from "@outer/gate/contracts/space-folders"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { RepositoryBindingsScope } from "#outer/folders/repository/bindings"
import * as Crypto from "@outer/utils/crypto"

export function makeRepositoryFolders(scope: RepositoryBindingsScope) {
  const {
    database,
    spaceRepository,
    digestCrypto,
    journal,
    recordFolderHead,
    folderStreamFailure,
    spaceOwner,
    parseRoot,
    hydrateFolder,
    hydrateVersion,
    readyCustody,
    getTaskRecord,
    requireFolderRow,
    ownFolder,
    folderSharingOf,
    assertLegacyAttachment,
    attachedFolders,
    attachmentCandidates,
    attachedOf,
    restrictedFrom,
    mapSpaceFailure,
    readAuthoritiesAhead,
    resolveSpaceRegistration,
    registerSpace,
    ensureAttachmentRegistration,
    bindTask,
  } = scope
  const db = database.db

  const recordTaskExecutionContext: SpaceFolderRepositoryApi["recordTaskExecutionContext"] =
    (rawContext) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const context = decodeTaskFolderExecutionContext(rawContext)
          const taskRow = yield* db
            .select({ taskId: taskRows.taskId })
            .from(taskRows)
            .where(eq(taskRows.taskId, context.taskRef.taskId))
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          if (!taskRow) {
            return yield* Effect.fail(
              failure(
                "binding_missing",
                "A Task execution context requires an existing Task.",
              ),
            )
          }
          const existing = yield* db
            .select()
            .from(outerTaskFolderExecutionContexts)
            .where(
              eq(
                outerTaskFolderExecutionContexts.receiptId,
                context.physicalReceipt.receiptId,
              ),
            )
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          if (existing) {
            const decoded = parseTaskExecutionContext(existing)
            return JSON.stringify(decoded) === JSON.stringify(context)
              ? decoded
              : yield* Effect.fail(
                  failure(
                    "binding_generation_stale",
                    "A physical execution receipt cannot be rebound to different Task execution context.",
                  ),
                )
          }
          const previousContexts = yield* db
            .select()
            .from(outerTaskFolderExecutionContexts)
            .where(
              and(
                eq(
                  outerTaskFolderExecutionContexts.taskId,
                  context.taskRef.taskId,
                ),
                eq(
                  outerTaskFolderExecutionContexts.attemptId,
                  context.attemptId,
                ),
              ),
            )
            .all()
            .pipe(Effect.orDie)
          for (const row of previousContexts) {
            const previous = parseTaskExecutionContext(row)
            const movedPlace =
              JSON.stringify(previous.taskPlaceBinding) !==
              JSON.stringify(context.taskPlaceBinding)
            const previousPlace = movedPlace
              ? yield* db
                  .select({ state: outerTaskPlaces.state })
                  .from(outerTaskPlaces)
                  .where(
                    eq(
                      outerTaskPlaces.placeId,
                      previous.taskPlaceBinding.placeId,
                    ),
                  )
                  .get()
                  .pipe(Effect.orDie)
              : undefined
            if (
              previous.attemptId !== context.attemptId ||
              (movedPlace && previousPlace?.state !== "released") ||
              previous.physicalReceipt.launchId ===
                context.physicalReceipt.launchId
            )
              return yield* Effect.fail(
                failure(
                  "binding_generation_stale",
                  "A resumed physical launch must retain its exact Task Invocation place and append distinct execution evidence.",
                ),
              )
          }
          yield* db
            .insert(outerTaskFolderExecutionContexts)
            .values({
              receiptId: context.physicalReceipt.receiptId,
              taskId: context.taskRef.taskId,
              attemptId: context.attemptId,
              contextJson: JSON.stringify(context),
              recordedAt: context.recordedAt,
            })
            .pipe(
              Effect.mapError((cause) =>
                failure(
                  "provider_unavailable",
                  "Task execution confinement evidence could not be persisted.",
                  { cause },
                ),
              ),
            )
          return context
        }),
        database,
      ).pipe(Effect.provideService(SqliteGatewayDatabase, database))

  const folderWithRole = (spaceId: SpaceFolderSpaceId, role: SpaceFolderRole) =>
    keptFolderRows(database)
      .read(
        `${spaceId} ${role}`,
        "",
        db
          .select()
          .from(outerSpaceFolders)
          .where(
            and(
              eq(outerSpaceFolders.spaceId, spaceId),
              eq(outerSpaceFolders.role, role),
              eq(outerSpaceFolders.status, "active"),
            ),
          )
          .get()
          .pipe(Effect.map((row) => row ?? null)),
      )
      .pipe(
        Effect.mapError((cause) =>
          failure(
            "provider_unavailable",
            "The Space folder could not be read.",
            {
              cause,
            },
          ),
        ),
        Effect.flatMap((row) =>
          row ? hydrateFolder(row) : Effect.succeed(null),
        ),
      )

  const spaceFolder: SpaceFolderRepositoryApi["spaceFolder"] = (spaceId) =>
    folderWithRole(spaceId, "space_folder")

  const ownerFolder: SpaceFolderRepositoryApi["ownerFolder"] = (spaceId) =>
    folderWithRole(spaceId, "owner_folder")

  const folderRecords: SpaceFolderRepositoryApi["folderRecords"] = (
    spaceId,
    onlyFolderId,
  ) =>
    Effect.gen(function* () {
      const attached = new Set(
        spaceId === undefined
          ? []
          : (yield* attachedFolders(spaceId)).map(
              (entry) => entry.folder.folderId,
            ),
      )
      const rows = yield* keptActiveFolders(database)
        .read(
          onlyFolderId ?? "",
          "",
          db
            .select()
            .from(outerSpaceFolders)
            .where(
              and(
                eq(outerSpaceFolders.status, "active"),
                onlyFolderId === undefined
                  ? undefined
                  : eq(outerSpaceFolders.folderId, onlyFolderId),
              ),
            )
            .all(),
        )
        .pipe(
          Effect.mapError((cause) =>
            failure(
              "provider_unavailable",
              "The Folders with local folders could not be read.",
              { cause },
            ),
          ),
        )
      const folderPaths: Array<{
        readonly computerId: string
        readonly folder: SpaceFolder
        readonly source?: FolderCaptureSource
      }> = []
      for (const row of rows) {
        if (row.role === "space_folder") continue
        const folderId = decodeFolderId(row.folderId)
        if (
          spaceId !== undefined &&
          row.spaceId !== spaceId &&
          !attached.has(folderId)
        )
          continue
        const { source, computerId, authority } = yield* readFolderLocation({
          database,
          spaceId: row.spaceId,
          folderId,
        }).pipe(Effect.mapError(folderStreamFailure))
        if (authority.kind !== "computer") continue
        if (source === undefined && row.role !== "owner_folder") continue
        folderPaths.push({
          computerId,
          folder: yield* hydrateFolder(row),
          ...(source === undefined ? {} : { source }),
        })
      }
      return folderPaths
    })

  const adoptReplicaCustody: SpaceFolderRepositoryApi["adoptReplicaCustody"] = (
    input,
  ) =>
    Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      yield* db
        .insert(outerFolderCustodies)
        .values({
          custodyId: input.custodyId,
          folderId: input.folder.folderId,
          kindId: input.folder.kindId,
          providerId: input.providerId,
          custodyRoot: input.custodyRoot,
          status: "ready",
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoNothing()
        .run()
    }).pipe(
      Effect.asVoid,
      Effect.mapError((cause) =>
        failure(
          "provider_unavailable",
          "Folder custody rebuilt on this computer could not be recorded.",
          { folderId: input.folder.folderId, cause },
        ),
      ),
    )

  const folderSyncedVersionId: SpaceFolderRepositoryApi["folderSyncedVersionId"] =
    (folderId) =>
      Effect.gen(function* () {
        const row = yield* requireFolderRow(folderId)
        const synced = (yield* readFolderSyncs({
          database,
          spaceId: row.spaceId,
          folderId,
        }).pipe(
          Effect.mapError((cause) =>
            failure(
              "provider_unavailable",
              "The owner's folder history is unreadable.",
              { folderId, cause },
            ),
          ),
        )).findLast((sync) => sync.outcome !== "conflict")
        if (synced !== undefined)
          return Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
            synced.versionId,
          )
        const baseline = yield* db
          .select({ versionId: outerSpaceFolderVersions.versionId })
          .from(outerSpaceFolderVersions)
          .where(
            and(
              eq(outerSpaceFolderVersions.folderId, folderId),
              isNull(outerSpaceFolderVersions.parentVersionId),
            ),
          )
          .get()
          .pipe(Effect.orDie)
        if (baseline === undefined)
          return yield* Effect.fail(
            failure(
              "folder_missing",
              "The owner's folder has no registered version.",
              { folderId },
            ),
          )
        return Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
          baseline.versionId,
        )
      })

  const recordOwnerFolderSync: SpaceFolderRepositoryApi["recordFolderSync"] = (
    actor,
    sync,
  ) =>
    Effect.gen(function* () {
      const row = yield* requireFolderRow(decodeFolderId(sync.folderId))
      const last = (yield* readFolderSyncs({
        database,
        spaceId: row.spaceId,
        folderId: sync.folderId,
      }).pipe(Effect.mapError(folderStreamFailure))).at(-1)
      if (
        last !== undefined &&
        last.outcome === sync.outcome &&
        last.versionId === sync.versionId &&
        canonicalJson(last.paths) === canonicalJson(sync.paths)
      )
        return
      yield* recordFolderSync({
        owner: yield* spaceOwner(row.spaceId),
        spaceId: row.spaceId,
        author: folderStreamAuthor(actor),
        sync,
      }).pipe(
        Effect.provideService(Journal, journal),
        Effect.provideService(Crypto.Crypto, digestCrypto),
        Effect.mapError(folderStreamFailure),
        Effect.asVoid,
      )
    })

  const folderHead: SpaceFolderRepositoryApi["folderHead"] = (folderId) =>
    Effect.gen(function* () {
      const row = yield* requireFolderRow(folderId)
      return {
        folderId,
        spaceId: row.spaceId,
        ownerPrincipal: yield* spaceOwner(row.spaceId),
      }
    })

  const ensureSpaceFolderRegistration: SpaceFolderRepositoryApi["ensureSpaceFolderRegistration"] =
    (actor, folderPath) =>
      resolveSpaceRegistration(actor, {
        destinationSpaceId: folderPath.spaceId,
        folderId: folderPath.folderId,
      }).pipe(
        Effect.catchIf(
          (error) => error.code === "folder_missing",
          () =>
            registerSpace(actor, {
              registrationId: Schema.decodeUnknownSync(
                SpaceRegistrationIdSchema,
              )(`space-folder:${folderPath.folderId}`),
              destinationSpaceId: folderPath.spaceId,
              folderId: folderPath.folderId,
              mentionHandle: folderPath.mentionHandle,
            }),
        ),
      )

  const unusableBoundFolders = (input: {
    readonly person: OwnerPrincipalRef
    readonly spaceId: SpaceFolderSpaceId
    readonly bindings: ReturnType<typeof decodeTaskFolderBindingSet>
    readonly allowedFolderIds?: ReadonlySet<string> | undefined
  }) =>
    Effect.gen(function* () {
      const activeIds = [
        ...new Set(
          input.bindings.bindings
            .filter((binding) => binding.status === "active")
            .map((binding) => binding.folderId),
        ),
      ]
      if (activeIds.length === 0)
        return { revoked: new Set<string>(), released: new Set<string>() }
      const rows = yield* db
        .select({
          folderId: outerSpaceFolders.folderId,
          spaceId: outerSpaceFolders.spaceId,
          role: outerSpaceFolders.role,
          status: outerSpaceFolders.status,
        })
        .from(outerSpaceFolders)
        .where(inArray(outerSpaceFolders.folderId, activeIds))
        .all()
        .pipe(Effect.orDie)
      const byId = new Map(rows.map((row) => [row.folderId, row]))
      const revoked = new Set<string>()
      const released = new Set<string>()
      for (const id of activeIds) {
        const row = byId.get(id)
        if (row === undefined || row.status !== "active") {
          revoked.add(id)
          continue
        }
        const folderId = decodeFolderId(id)
        const isOwn = ownFolder(row.role) && row.spaceId === input.spaceId
        if (!isOwn) {
          if (
            input.allowedFolderIds !== undefined &&
            !input.allowedFolderIds.has(id)
          ) {
            released.add(id)
            continue
          }
          const attached = yield* folderSharingOf(folderId).pipe(
            Effect.flatMap((sharing) =>
              assertLegacyAttachment(input.spaceId, sharing.row).pipe(
                Effect.as(sharing.attachedTo(input.spaceId)),
              ),
            ),
            Effect.orElseSucceed(() => false),
          )
          if (!attached) {
            released.add(id)
            continue
          }
        }
        if (yield* restrictedFrom(input.person, folderId)) released.add(id)
      }
      return { revoked, released }
    })

  const boundWithNothingNew = (taskId: string) =>
    Effect.gen(function* () {
      const task = yield* getTaskRecord(taskId)
      const rootTask =
        task.taskId === task.rootRef.taskId
          ? task
          : yield* getTaskRecord(task.rootRef.taskId)
      const prewarmFolderId = prewarmFolderIdOfTask(rootTask)
      const allowedFolderIds =
        prewarmFolderId === undefined
          ? undefined
          : new Set<string>([prewarmFolderId])
      const space = yield* spaceRepository.loadTaskSpace(task.taskId)
      const spaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
        space.spaceId,
      )
      const folderPath = yield* spaceFolder(spaceId)
      if (folderPath === null) return null
      const bindings = decodeTaskFolderBindingSet(task.folderBindings)
      if (
        !bindings.bindings.some(
          (binding) =>
            binding.folderId === folderPath.folderId &&
            binding.status === "active",
        )
      )
        return null
      const owner = yield* ownerFolder(spaceId)
      if (
        owner !== null &&
        (allowedFolderIds === undefined ||
          allowedFolderIds.has(owner.folderId)) &&
        !bindings.bindings.some(
          (binding) =>
            binding.folderId === owner.folderId && binding.status === "active",
        )
      )
        return null
      const unusable = yield* unusableBoundFolders({
        person: personRef(task.identity.personId),
        spaceId,
        bindings,
        allowedFolderIds,
      })
      if (unusable.revoked.size > 0 || unusable.released.size > 0) return null
      const everBound = new Set<string>(
        bindings.bindings.map((binding) => binding.folderId),
      )
      const candidates = yield* attachmentCandidates(folderPath.spaceId)
      return candidates
        .filter(
          (row) =>
            allowedFolderIds === undefined ||
            allowedFolderIds.has(row.folderId),
        )
        .every((row) => everBound.has(row.folderId))
        ? bindings
        : null
    }).pipe(Effect.orElseSucceed(() => null))

  const bindSpaceFolder: SpaceFolderRepositoryApi["bindSpaceFolder"] = (
    actor,
    taskId,
  ) =>
    boundWithNothingNew(taskId).pipe(
      Effect.flatMap((bound) =>
        bound !== null
          ? Effect.succeed(bound)
          : withSqliteTransaction(
              bindSpaceFolderReadingOnce(actor, taskId).pipe(
                Effect.provideServiceEffect(
                  FolderBindingReadsRef,
                  Effect.sync(freshFolderBindingReads),
                ),
              ),
              database,
            ),
      ),
      Effect.provideService(SqliteGatewayDatabase, database),
    )

  const releasedWithFolder = (taskId: string, heldFolderId: string) =>
    db
      .select({
        folderId: outerTaskFolderBindings.folderId,
        status: outerTaskFolderBindings.status,
        releasedAt: outerTaskFolderBindings.releasedAt,
      })
      .from(outerTaskFolderBindings)
      .where(eq(outerTaskFolderBindings.taskId, taskId))
      .all()
      .pipe(
        Effect.orDie,
        Effect.map((rows) => {
          const released = rows.filter(
            (row) => row.status === "released" && row.releasedAt !== null,
          )
          const turnEnd = released.find(
            (row) => row.folderId === heldFolderId,
          )?.releasedAt
          return new Set<string>(
            released.flatMap((row) =>
              turnEnd !== undefined && row.releasedAt === turnEnd
                ? [row.folderId]
                : [],
            ),
          )
        }),
      )

  const copyOnThisComputer = (folder: SpaceFolder) =>
    folder.family === "materializable_file_tree"
      ? readyCustody(folder).pipe(Effect.map((custody) => custody !== null))
      : Effect.succeed(true)

  const bindSpaceFolderReadingOnce = (
    actor: OwnerPrincipalRef,
    taskId: string,
  ) =>
    Effect.gen(function* () {
      const task = yield* getTaskRecord(taskId)
      const space = yield* spaceRepository
        .loadTaskSpace(task.taskId)
        .pipe(
          Effect.mapError((cause) =>
            mapSpaceFailure(
              cause,
              "The Task's Space could not be resolved for its folder.",
            ),
          ),
        )
      const spaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
        space.spaceId,
      )
      const folderPath = yield* spaceFolder(spaceId)
      if (folderPath === null)
        return yield* Effect.fail(
          failure(
            "folder_missing",
            `Space ${space.spaceId} has no folder, so a Task that takes a workspace cannot be admitted there.`,
          ),
        )
      const rootTask =
        task.taskId === task.rootRef.taskId
          ? task
          : yield* getTaskRecord(task.rootRef.taskId)
      const prewarmFolderId = prewarmFolderIdOfTask(rootTask)
      const prewarmAllowed =
        prewarmFolderId === undefined
          ? undefined
          : new Set<string>([prewarmFolderId])
      let bindings = decodeTaskFolderBindingSet(task.folderBindings)
      const unusable = yield* unusableBoundFolders({
        person: personRef(task.identity.personId),
        spaceId,
        bindings,
        allowedFolderIds: prewarmAllowed,
      })
      if (unusable.revoked.size > 0) {
        const now = new Date().toISOString()
        const revokedList = [...unusable.revoked]
        for (const folderId of revokedList)
          yield* retractTaskFolderBindings(database, {
            folderId,
            taskId: task.taskId,
            status: "revoked",
            includeReleasedRows: true,
            retireEditCopies: true,
            at: now,
          }).pipe(Effect.orDie)
        yield* Effect.logInfo(
          "Dropped active Folder bindings for Folders that were already revoked.",
          {
            code: "revoked_folder_bindings_dropped",
            taskId: task.taskId,
            folderIds: revokedList,
          },
        )
      }
      if (unusable.released.size > 0) {
        const now = new Date().toISOString()
        const releasedList = [...unusable.released]
        for (const folderId of releasedList)
          yield* retractTaskFolderBindings(database, {
            folderId,
            taskId: task.taskId,
            status: "released",
            retireEditCopies: true,
            at: now,
          }).pipe(Effect.orDie)
        yield* Effect.logInfo(
          "Dropped active Folder bindings for Folders that are detached or restricted.",
          {
            code: "unusable_folder_bindings_dropped",
            taskId: task.taskId,
            folderIds: releasedList,
          },
        )
      }
      if (unusable.revoked.size > 0 || unusable.released.size > 0)
        bindings = decodeTaskFolderBindingSet(
          (yield* getTaskRecord(task.taskId)).folderBindings,
        )
      const folderBound = bindings.bindings.some(
        (binding) =>
          binding.folderId === folderPath.folderId &&
          binding.status === "active",
      )
      const everBound = new Set<string>(
        bindings.bindings.map((binding) => binding.folderId),
      )
      const releasedAtTurnEnd = folderBound
        ? new Set<string>()
        : yield* releasedWithFolder(task.taskId, folderPath.folderId)
      const rootHeld = yield* cachedTaskRow(database, task.rootRef.taskId).pipe(
        Effect.orDie,
      )
      const rootRow =
        rootHeld?.row.rootId === task.rootRef.taskId ? rootHeld.row : undefined
      if (!rootRow)
        return yield* Effect.fail(
          failure(
            "binding_missing",
            "The Task's root Task is missing for its folder binding.",
            { folderId: folderPath.folderId },
          ),
        )
      const taskTree = yield* parseRoot(rootRow)
      const scopeRow = yield* keptScopeRevisions(database)
        .read(
          taskTree.currentFolderScopeRevisionId,
          "",
          db
            .select()
            .from(outerRootFolderScopeRevisions)
            .where(
              eq(
                outerRootFolderScopeRevisions.revisionId,
                taskTree.currentFolderScopeRevisionId,
              ),
            )
            .get()
            .pipe(Effect.map((row) => row ?? null)),
        )
        .pipe(Effect.orDie)
      if (!scopeRow)
        return yield* Effect.fail(
          failure(
            "binding_missing",
            "The Task's root Task has no Folder scope for its folder binding.",
            { folderId: folderPath.folderId },
          ),
        )
      const scope = parseScopeRevision(scopeRow).scope
      const effectiveScope =
        prewarmFolderId === undefined
          ? scope
          : ({
              kind: "restricted" as const,
              folderIds: [decodeFolderId(prewarmFolderId)],
            } as const)
      const ownersFolder = yield* ownerFolder(spaceId)
      const candidates = yield* attachmentCandidates(folderPath.spaceId)
      yield* readAuthoritiesAhead({
        folderIds: [
          folderPath.folderId,
          ...(ownersFolder === null ? [] : [ownersFolder.folderId]),
          ...candidates.map((row) => row.folderId),
        ],
        registrationIds: [],
        destinationSpaceId: spaceId,
      })
      const registration = yield* ensureSpaceFolderRegistration(
        actor,
        folderPath,
      )
      const ownerRegistration =
        ownersFolder === null
          ? null
          : yield* ensureSpaceFolderRegistration(actor, ownersFolder)
      const person = personRef(task.identity.personId)
      const attachedNow = yield* Effect.filter(
        (yield* attachedOf(folderPath.spaceId, candidates)).filter(
          ({ folder }) =>
            (!everBound.has(folder.folderId) ||
              releasedAtTurnEnd.has(folder.folderId)) &&
            (effectiveScope.kind === "space_wide" ||
              effectiveScope.folderIds.includes(folder.folderId)),
        ),
        ({ folder }) =>
          Effect.gen(function* () {
            if (yield* restrictedFrom(person, folder.folderId)) return false
            return (
              folder.folderId === task.startFolderId ||
              (yield* copyOnThisComputer(folder))
            )
          }),
      )
      if (folderBound && attachedNow.length === 0) return bindings
      const attached = yield* Effect.forEach(attachedNow, ({ folder }) =>
        ensureAttachmentRegistration(actor, folder, folderPath.spaceId).pipe(
          Effect.map((attachedRegistration) => ({
            registrationId: attachedRegistration.registrationId,
            registrationRevision: attachedRegistration.revision,
            requestedAccess: "read_write" as const,
          })),
        ),
      )
      const primary = bindings.bindings.find(
        (binding) =>
          binding.status === "active" &&
          binding.folderId === bindings.primaryFolderId,
      )
      const startRegistrationId =
        task.startFolderId === undefined
          ? undefined
          : task.startFolderId === folderPath.folderId
            ? registration.registrationId
            : task.startFolderId === ownersFolder?.folderId
              ? ownerRegistration?.registrationId
              : attached[
                  attachedNow.findIndex(
                    ({ folder }) => folder.folderId === task.startFolderId,
                  )
                ]?.registrationId
      if (
        primary === undefined &&
        task.startFolderId !== undefined &&
        startRegistrationId === undefined
      )
        return yield* Effect.fail(
          failure(
            "folder_missing",
            `Task ${task.taskId} starts in Folder ${task.startFolderId}, which is no longer attached to its Space or not one this person may use.`,
            { folderId: decodeFolderId(task.startFolderId) },
          ),
        )
      return yield* bindTask(actor, {
        taskRef: { kind: "task", taskId: task.taskId },
        rootRef: task.rootRef,
        rootScopeRevisionId: Schema.decodeUnknownSync(
          TaskFolderScopeRevisionIdSchema,
        )(taskTree.currentFolderScopeRevisionId),
        selections: [
          {
            registrationId: registration.registrationId,
            registrationRevision: registration.revision,
            requestedAccess: null,
          },
          ...(ownerRegistration === null
            ? []
            : [
                {
                  registrationId: ownerRegistration.registrationId,
                  registrationRevision: ownerRegistration.revision,
                  requestedAccess: null,
                },
              ]),
          ...attached,
        ],
        primaryRegistrationId:
          primary?.registration.registrationId ??
          startRegistrationId ??
          ownerRegistration?.registrationId ??
          registration.registrationId,
        initiator: "worker",
        reason: "Every Task runs in its own copy of its Space folder.",
        idempotencyKey: folderBound
          ? `space-folder-binding:${task.taskId}:${attachedNow
              .map(({ folder }) => folder.folderId)
              .join(",")}`
          : `space-folder-binding:${task.taskId}`,
      })
    })

  const commitSpaceFolderVersion: SpaceFolderRepositoryApi["commitSpaceFolderVersion"] =
    (input) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const owner = yield* spaceOwner(input.folder.spaceId)
          yield* recordFolderHead({
            head: {
              folderId: input.folder.folderId,
              spaceId: input.folder.spaceId,
              ownerPrincipal: owner,
            },
            kind: folderHeadAdvancedKind,
            author: input.author,
            idempotencyKey: `folder-head:${input.operationId}:${input.folder.folderId}`,
            input: {
              operationId: input.operationId,
              versionId: input.version.ref.versionId,
              expectedVersionId: input.expectedVersionId,
            },
            ...(input.leadBundle === undefined
              ? {}
              : { extraContent: [input.leadBundle.address] }),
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
                  eq(outerSpaceFolderHeads.folderId, input.folder.folderId),
                )
                .get()
                .pipe(Effect.orDie)
              if (head?.versionId !== input.expectedVersionId)
                return yield* Effect.fail(
                  failure(
                    "folder_head_conflict",
                    "The Space folder moved before this change held its seat.",
                    { folderId: input.folder.folderId },
                  ),
                )
              const value = yield* folderHeadAdvancedKind.encode({
                version: versionRecord(input.version),
                expectedVersionId: input.expectedVersionId,
                settlement: {
                  operationId: input.operationId,
                  taskId: input.taskId,
                },
                rules: input.rules?.digest ?? null,
              })
              return input.rules === null || input.rules.digest === head.rules
                ? { value }
                : { value, content: input.rules.text }
            }),
          }).pipe(Effect.mapError(folderStreamFailure))
          if (input.leadBundle !== undefined) {
            const leadBundle = input.leadBundle
            yield* scope
              .recordFolderStream({
                folder: {
                  folderId: input.folder.folderId,
                  spaceId: input.folder.spaceId,
                  ownerPrincipal: owner,
                },
                kind: folderVersionBundledKind,
                author: input.author,
                idempotencyKey: folderBundleIdempotencyKey(
                  input.folder.folderId,
                  input.version.ref.versionId,
                ),
                input: {
                  folderId: input.folder.folderId,
                  versionId: input.version.ref.versionId,
                },
                decide: Effect.gen(function* () {
                  return {
                    value: yield* folderVersionBundledKind.encode({
                      versionId: input.version.ref.versionId,
                      leadBundle,
                    }),
                  }
                }),
              })
              .pipe(Effect.mapError(folderStreamFailure))
          }
          const row = yield* db
            .select()
            .from(outerSpaceFolderVersions)
            .where(
              eq(
                outerSpaceFolderVersions.versionId,
                input.version.ref.versionId,
              ),
            )
            .get()
            .pipe(Effect.orDie)
          if (row === undefined)
            return yield* Effect.fail(
              failure(
                "settlement_commit_failed",
                "The committed Space folder version was not recorded.",
                { folderId: input.folder.folderId },
              ),
            )
          return yield* hydrateVersion(row)
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "settlement_commit_failed",
                "The Space folder version could not be committed.",
                { cause },
              ),
        ),
      )

  const taskResults: SpaceFolderRepositoryApi["taskResults"] = (taskId) =>
    db
      .select()
      .from(outerSpaceFolderVersions)
      .where(
        and(
          eq(outerSpaceFolderVersions.producerTaskId, taskId),
          isNotNull(outerSpaceFolderVersions.producerRootId),
        ),
      )
      .orderBy(
        asc(outerSpaceFolderVersions.folderId),
        desc(outerSpaceFolderVersions.ordinal),
      )
      .all()
      .pipe(
        Effect.mapError((cause) =>
          failure(
            "provider_unavailable",
            "The Task's Folder results could not be read.",
            { cause },
          ),
        ),
        Effect.flatMap((rows) =>
          Effect.forEach(
            rows.filter(
              (row, index) => rows[index - 1]?.folderId !== row.folderId,
            ),
            hydrateVersion,
          ),
        ),
      )

  const taskOperationKeys: SpaceFolderRepositoryApi["taskOperationKeys"] = (
    input,
  ) =>
    db
      .select({
        idempotencyKey: outerFolderCommitOperations.idempotencyKey,
        status: outerFolderCommitOperations.status,
        createdAt: outerFolderCommitOperations.createdAt,
      })
      .from(outerFolderCommitOperations)
      .where(
        and(
          eq(outerFolderCommitOperations.taskId, input.taskId),
          like(outerFolderCommitOperations.idempotencyKey, `${input.prefix}%`),
        ),
      )
      .orderBy(
        desc(outerFolderCommitOperations.createdAt),
        desc(outerFolderCommitOperations.operationId),
      )
      .all()
      .pipe(
        Effect.map((rows) =>
          rows.filter((row) => row.idempotencyKey.startsWith(input.prefix)),
        ),
        Effect.mapError((cause) =>
          failure(
            "provider_unavailable",
            "The Task's Folder operations could not be read.",
            { cause },
          ),
        ),
      )
  const setAuthority: SpaceFolderRepositoryApi["setAuthority"] = (
    actor,
    input,
  ) =>
    Effect.gen(function* () {
      const row = yield* requireFolderRow(input.folderId)
      const spaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
        row.spaceId,
      )
      const owner = yield* spaceOwner(spaceId)
      yield* scope.assertSpaceAuthority(actor, spaceId)
      const authorityPayload: Types.Mutable<
        Parameters<typeof folderAuthoritySetKind.encode>[0]
      > = { authority: input.authority }
      if (input.source !== undefined) authorityPayload.source = input.source
      if (input.remotes !== undefined) authorityPayload.remotes = input.remotes
      const value = yield* folderAuthoritySetKind
        .encode(authorityPayload)
        .pipe(
          Effect.mapError((cause) =>
            failure(
              "descriptor_invalid",
              "The Folder authority change is not valid.",
              { folderId: input.folderId, cause },
            ),
          ),
        )
      const digest = yield* sha256Hex([canonicalJson(value)]).pipe(
        Effect.provideService(Crypto.Crypto, digestCrypto),
        Effect.mapError(folderStreamFailure),
      )
      const nonce = yield* digestCrypto.randomUUIDv4.pipe(Effect.orDie)
      const idempotencyKey = `folder-authority:${input.folderId}:${digest}:${nonce}`
      yield* scope
        .recordFolderStream({
          folder: {
            folderId: input.folderId,
            spaceId,
            ownerPrincipal: owner,
          },
          kind: folderAuthoritySetKind,
          author: folderStreamAuthor(actor),
          idempotencyKey,
          input: { folderId: input.folderId, authority: input.authority },
          decide: Effect.succeed({ value }),
        })
        .pipe(Effect.mapError(folderStreamFailure))
      const updated = yield* requireFolderRow(input.folderId)
      return yield* hydrateFolder(updated)
    })

  const setRemotes: SpaceFolderRepositoryApi["setRemotes"] = (actor, input) =>
    Effect.gen(function* () {
      const row = yield* requireFolderRow(input.folderId)
      const spaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
        row.spaceId,
      )
      const owner = yield* spaceOwner(spaceId)
      yield* scope.assertSpaceAuthority(actor, spaceId)
      const value = yield* folderRemotesSetKind
        .encode({ remotes: input.remotes })
        .pipe(
          Effect.mapError((cause) =>
            failure(
              "descriptor_invalid",
              "The Folder remotes update is not valid.",
              { folderId: input.folderId, cause },
            ),
          ),
        )
      const digest = yield* sha256Hex([canonicalJson(value)]).pipe(
        Effect.provideService(Crypto.Crypto, digestCrypto),
        Effect.mapError(folderStreamFailure),
      )
      const nonce = yield* digestCrypto.randomUUIDv4.pipe(Effect.orDie)
      const idempotencyKey = `folder-remotes:${input.folderId}:${digest}:${nonce}`
      yield* scope
        .recordFolderStream({
          folder: {
            folderId: input.folderId,
            spaceId,
            ownerPrincipal: owner,
          },
          kind: folderRemotesSetKind,
          author: folderStreamAuthor(actor),
          idempotencyKey,
          input: { folderId: input.folderId, remotes: input.remotes },
          decide: Effect.succeed({ value }),
        })
        .pipe(Effect.mapError(folderStreamFailure))
      const updated = yield* requireFolderRow(input.folderId)
      return yield* hydrateFolder(updated)
    })

  const recordVersionLeadBundle: SpaceFolderRepositoryApi["recordVersionLeadBundle"] =
    (actor, input) =>
      Effect.gen(function* () {
        const row = yield* requireFolderRow(input.folderId)
        const spaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
          row.spaceId,
        )
        const owner = yield* spaceOwner(spaceId)
        yield* scope.assertSpaceAuthority(actor, spaceId)
        const value = yield* folderVersionBundledKind
          .encode({
            versionId: input.versionId,
            leadBundle: input.leadBundle,
          })
          .pipe(
            Effect.mapError((cause) =>
              failure(
                "descriptor_invalid",
                "The Folder version Lead bundle metadata is not valid.",
                { folderId: input.folderId, cause },
              ),
            ),
          )
        yield* scope
          .recordFolderStream({
            folder: {
              folderId: input.folderId,
              spaceId,
              ownerPrincipal: owner,
            },
            kind: folderVersionBundledKind,
            author: folderStreamAuthor(actor),
            idempotencyKey: folderBundleIdempotencyKey(
              input.folderId,
              input.versionId,
            ),
            input: {
              folderId: input.folderId,
              versionId: input.versionId,
            },
            decide: Effect.succeed({ value }),
          })
          .pipe(Effect.mapError(folderStreamFailure))
      })

  return {
    ...scope,
    recordTaskExecutionContext,
    folderWithRole,
    spaceFolder,
    ownerFolder,
    folderRecords,
    adoptReplicaCustody,
    folderSyncedVersionId,
    recordOwnerFolderSync,
    folderHead,
    ensureSpaceFolderRegistration,
    bindSpaceFolder,
    releasedWithFolder,
    bindSpaceFolderReadingOnce,
    commitSpaceFolderVersion,
    taskResults,
    taskOperationKeys,
    setAuthority,
    setRemotes,
    recordVersionLeadBundle,
  }
}

export type RepositoryFoldersScope = ReturnType<typeof makeRepositoryFolders>
