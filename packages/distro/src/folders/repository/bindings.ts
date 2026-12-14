import { personRef } from "@outer/gate/contracts/context-identity"
import { liveCopiesOf } from "#outer/folders/copy-on-edit/copies"
import { freeTaskFolderName } from "#outer/folders/copy-on-edit/task-folder"
import { resolveTaskSpaceAccess } from "#outer/spaces/task-space-access"
import { sqliteTaskTenancyOwnerAtomicParticipantFactory } from "#outer/roots/tenancy-owner-repository"
import { executionReceiptSatisfies } from "@outer/gate/contracts/execution-host"
import type { FolderSpaceRegistration } from "@outer/gate/contracts/space"
import { TASK_TENANCY_OWNER_SCHEMA_VERSION } from "@outer/gate/contracts/task-tenancy-owner"
import {
  decodeTaskFolderBinding,
  SpaceFolderError,
  type SpaceFolderId,
  SpaceFolderSpaceIdSchema,
  TASK_FOLDER_BINDING_SCHEMA_VERSION,
  type TaskFolderBinding,
  type TaskFolderBindingSet,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, ne } from "drizzle-orm"
import { Clock, Effect, Schema } from "effect"
import { leaseHeldAt, takenLease } from "@outer/fencing/lease"
import {
  outerFolderWriterLeases,
  outerSpaceFolders,
  outerRootFolderHeads,
  outerRootFolderScopeRevisions,
  outerTaskFolderBindings,
  outerTaskFolderExecutionContexts,
} from "#outer/database/space-folder-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import { keptWriterLeases } from "#outer/folders/repository/kept-reads"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { rootRowWhere } from "#outer/roots/root-space"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { bindingsLeaving } from "#outer/folders/folder-stream"
import {
  decodeTaskFolderBindingSet,
  decodeFolderId,
  failure,
  parseScopeRevision,
  parseBinding,
  parseTaskExecutionContext,
  parseTask,
} from "#outer/folders/repository/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { RepositoryRegistrationsScope } from "#outer/folders/repository/registrations"

const FOLDER_WRITER_LEASE = { termMs: 24 * 60 * 60 * 1_000 }

function writerLease(taskId: string, now: string) {
  const lease = takenLease({
    current: null,
    holder: taskId,
    at: Date.parse(now),
    timing: FOLDER_WRITER_LEASE,
    advance: "generation",
  })
  return { expiresAt: lease.expiresAt, generation: lease.fence.generation }
}

export function makeRepositoryBindings(scope: RepositoryRegistrationsScope) {
  const {
    database,
    spaceRepository,
    parseRoot,
    recordReceipts,
    receipt,
    rebindTaskFolders,
    attachedAccess,
    destinationHandles,
    folderPolicy,
    currentFolderRegistration,
    assertCurrentRegistrationUsable,
    taskPerson,
    loadRegisteredSourceAuthority,
    loadRegisteredAuthority,
    registrationForMention,
    loadTaskHeadRow,
    requireAvailableTaskHead,
    availableCanonicalHead,
  } = scope
  const db = database.db

  const exclusionsForRegistrations = (
    revision: ReturnType<typeof parseScopeRevision>,
    registrations: ReadonlyArray<FolderSpaceRegistration>,
  ) => {
    const scope = revision.scope
    if (scope.kind === "space_wide") return Effect.succeed([])
    const outside = registrations
      .map((registration) => decodeFolderId(registration.source.folderId))
      .filter((folderId) => !scope.folderIds.includes(folderId))
    return spaceFolderIds(outside).pipe(
      Effect.map((folderPaths) =>
        outside.filter((folderId) => !folderPaths.has(folderId)).sort(),
      ),
    )
  }

  const spaceFolderIds = (folderIds: ReadonlyArray<string>) =>
    folderIds.length === 0
      ? Effect.succeed(new Set<string>())
      : db
          .select({ folderId: outerSpaceFolders.folderId })
          .from(outerSpaceFolders)
          .where(
            and(
              inArray(outerSpaceFolders.folderId, [...folderIds]),
              inArray(outerSpaceFolders.role, ["space_folder", "owner_folder"]),
            ),
          )
          .all()
          .pipe(
            Effect.map((rows) => new Set(rows.map((row) => row.folderId))),
            Effect.mapError((cause) =>
              failure(
                "provider_unavailable",
                "Space folder roles could not be read.",
                { cause },
              ),
            ),
          )

  const bindTask: SpaceFolderRepositoryApi["bindTask"] = (actor, input) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const registrations = yield* Effect.forEach(
          input.selections,
          (selection) =>
            currentFolderRegistration(selection.registrationId).pipe(
              Effect.filterOrFail(
                (registration) =>
                  registration.revision === selection.registrationRevision,
                () =>
                  failure(
                    "binding_generation_stale",
                    "Folder binding selected a stale registration revision.",
                  ),
              ),
            ),
          { concurrency: 8 },
        )
        const registrationById = new Map(
          registrations.map((registration) => [
            registration.registrationId,
            registration,
          ]),
        )
        const requestedFolderIds = registrations.map((registration) =>
          decodeFolderId(registration.source.folderId),
        )
        const firstFolderId = requestedFolderIds[0]
        const [rootRow, taskRow, revisionRow, latestExecutionRow] =
          yield* Effect.all([
            db
              .select()
              .from(taskRows)
              .where(rootRowWhere(input.rootRef.taskId))
              .limit(1)
              .get(),
            db
              .select()
              .from(taskRows)
              .where(eq(taskRows.taskId, input.taskRef.taskId))
              .limit(1)
              .get(),
            db
              .select()
              .from(outerRootFolderScopeRevisions)
              .where(
                eq(
                  outerRootFolderScopeRevisions.revisionId,
                  input.rootScopeRevisionId,
                ),
              )
              .limit(1)
              .get(),
            db
              .select()
              .from(outerTaskFolderExecutionContexts)
              .where(
                eq(
                  outerTaskFolderExecutionContexts.taskId,
                  input.taskRef.taskId,
                ),
              )
              .orderBy(desc(outerTaskFolderExecutionContexts.recordedAt))
              .limit(1)
              .get(),
          ]).pipe(
            Effect.mapError((cause) =>
              failure(
                "provider_unavailable",
                "Task folder-binding lookup failed.",
                { folderId: firstFolderId, cause },
              ),
            ),
          )
        if (!rootRow || !taskRow || !revisionRow) {
          return yield* Effect.fail(
            failure(
              "binding_missing",
              "Task binding requires an existing root Task, Task, and scope revision.",
              { folderId: firstFolderId },
            ),
          )
        }
        const taskTree = yield* parseRoot(rootRow)
        const task = yield* parseTask(database, taskRow)
        yield* sqliteTaskTenancyOwnerAtomicParticipantFactory
          .forTransaction(database)
          .assertOwner({
            schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
            rootRef: { kind: "task", taskId: taskTree.rootId },
            ownerPrincipal: actor,
          })
          .pipe(
            Effect.mapError((cause) =>
              failure(
                "root_scope_refused",
                "Folder binding requires the stable root Task owner.",
                { cause },
              ),
            ),
          )
        const rootSpace = yield* resolveTaskSpaceAccess({
          rootId: taskTree.rootId,
          principal: actor,
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.provideService(SpaceRepository, spaceRepository),
          Effect.mapError((cause) =>
            failure(
              "cross_space_folder",
              "Folder binding requires current membership in the Task's exact space.",
              { cause },
            ),
          ),
        )
        const mismatchedRegistration = registrations.find(
          (registration) =>
            registration.destination.spaceId !== rootSpace.spaceId ||
            registration.source.sourceSpaceId !== registration.custody.spaceId,
        )
        if (!rootSpace || mismatchedRegistration) {
          return yield* Effect.fail(
            failure(
              "cross_space_folder",
              "A Task may bind only exact Folder registrations admitted in its root Task's Space.",
              {
                folderId: mismatchedRegistration
                  ? decodeFolderId(mismatchedRegistration.source.folderId)
                  : firstFolderId,
              },
            ),
          )
        }
        yield* Effect.forEach(
          registrations,
          (registration) =>
            assertCurrentRegistrationUsable({
              registration,
              destinationSpaceId: rootSpace.spaceId,
            }).pipe(Effect.andThen(attachedAccess(registration))),
          { concurrency: 8, discard: true },
        )
        if (
          taskRow.rootId !== rootRow.rootId ||
          input.taskRef.taskId !== taskRow.taskId ||
          input.rootRef.taskId !== rootRow.rootId
        ) {
          return yield* Effect.fail(
            failure(
              "root_scope_refused",
              "Task and root Task identity do not form one owned graph.",
              { folderId: firstFolderId },
            ),
          )
        }
        const currentBindings = decodeTaskFolderBindingSet(task.folderBindings)
        const revision = parseScopeRevision(revisionRow)
        if (
          taskTree.currentFolderScopeRevisionId !== input.rootScopeRevisionId ||
          revision.rootRef.taskId !== taskTree.rootId
        ) {
          return yield* Effect.fail(
            failure(
              "root_scope_revision_stale",
              "Task binding used a stale root Task folder-scope revision.",
              { folderId: firstFolderId },
            ),
          )
        }
        const outsideScope = yield* exclusionsForRegistrations(
          revision,
          registrations,
        )
        if (outsideScope.length > 0) {
          return yield* Effect.fail(
            failure(
              "root_scope_expansion_required",
              "The requested Folder is outside the root Task's Folder scope; name it in a turn to ask whoever administers the Space to widen the scope.",
              {
                folderId: outsideScope[0],
                requestedFolderIds: [
                  outsideScope[0]!,
                  ...outsideScope.slice(1),
                ],
              },
            ),
          )
        }
        const person = personRef(task.identity.personId)
        const registeredAuthorities = yield* Effect.forEach(
          registrations,
          (registration) => loadRegisteredSourceAuthority(person, registration),
          { concurrency: 8 },
        )
        const folders = registeredAuthorities.map(({ folder }) => folder)
        const existingRows = yield* db
          .select()
          .from(outerTaskFolderBindings)
          .where(
            and(
              eq(outerTaskFolderBindings.taskId, task.taskId),
              inArray(outerTaskFolderBindings.folderId, requestedFolderIds),
            ),
          )
          .all()
          .pipe(Effect.orDie)
        const foldedFolderIds = new Set<string>(
          currentBindings.bindings.map((binding) => binding.folderId),
        )
        const setAsideRows = existingRows.filter(
          (row) =>
            row.status !== "released" && !foldedFolderIds.has(row.folderId),
        )
        const setAsideAt = new Date(
          yield* Clock.currentTimeMillis,
        ).toISOString()
        for (const row of setAsideRows) {
          yield* db
            .update(outerTaskFolderBindings)
            .set({ status: "released", releasedAt: setAsideAt })
            .where(eq(outerTaskFolderBindings.bindingId, row.bindingId))
            .pipe(Effect.orDie)
          yield* db
            .update(outerFolderWriterLeases)
            .set({ status: "released", releasedAt: setAsideAt })
            .where(
              and(
                eq(outerFolderWriterLeases.taskId, task.taskId),
                eq(outerFolderWriterLeases.folderId, row.folderId),
                eq(outerFolderWriterLeases.status, "active"),
              ),
            )
            .pipe(Effect.orDie)
        }
        const keptRows = existingRows.map((row) =>
          setAsideRows.includes(row)
            ? { ...row, status: "released", releasedAt: setAsideAt }
            : row,
        )
        const existingByFolderId = new Map(
          keptRows
            .filter((row) => row.status !== "released")
            .map((row) => {
              const binding = parseBinding(row)
              return [binding.folderId, binding] as const
            }),
        )
        const releasedByFolderId = new Map(
          keptRows
            .filter((row) => row.status === "released")
            .map((row) => {
              const binding = parseBinding(row)
              return [binding.folderId, binding] as const
            }),
        )
        for (const existing of existingByFolderId.values()) {
          const selectedRegistration = registrations.find(
            (registration) =>
              registration.source.folderId === existing.folderId,
          )
          if (
            existing.rootScopeRevisionId !== input.rootScopeRevisionId ||
            existing.status !== "active" ||
            selectedRegistration === undefined ||
            existing.registration.registrationId !==
              selectedRegistration.registrationId ||
            existing.registration.revision !== selectedRegistration.revision ||
            existing.registration.source.fingerprint !==
              selectedRegistration.source.fingerprint
          ) {
            return yield* Effect.fail(
              failure(
                "binding_generation_stale",
                "An existing Task binding does not match the current request.",
                {
                  folderId: existing.folderId,
                  bindingId: existing.bindingId,
                },
              ),
            )
          }
        }
        const pending = input.selections.filter(
          (selection) =>
            !existingByFolderId.has(
              decodeFolderId(
                registrationById.get(selection.registrationId)!.source.folderId,
              ),
            ),
        )
        const phase =
          currentBindings.bindings.length === 0 &&
          latestExecutionRow === undefined
            ? ("admission" as const)
            : ("append" as const)
        const executionContext = latestExecutionRow
          ? parseTaskExecutionContext(latestExecutionRow)
          : null
        const bindingPhase = (folderId: SpaceFolderId) =>
          releasedByFolderId.get(folderId)?.phase ?? phase
        for (const selection of pending) {
          const registration = registrationById.get(selection.registrationId)!
          const folder = folders.find(
            (candidate) => candidate.folderId === registration.source.folderId,
          )!
          if (
            bindingPhase(folder.folderId) === "append" &&
            folder.boundaryRequirement !== null &&
            (executionContext === null ||
              !executionReceiptSatisfies({
                receipt: executionContext.physicalReceipt,
                requirement: folder.boundaryRequirement,
              }))
          ) {
            return yield* Effect.fail(
              failure(
                "requires_new_task",
                "This Folder requires stronger confinement than the Task's frozen execution cell; bind it at admission of a subsequent Task.",
                { folderId: folder.folderId },
              ),
            )
          }
        }
        const now = new Date().toISOString()
        const liveCopies =
          pending.length === 0
            ? []
            : yield* liveCopiesOf(input.taskRef.taskId).pipe(
                Effect.provideService(SqliteGatewayDatabase, database),
                Effect.mapError((cause) =>
                  failure(
                    "provider_unavailable",
                    "The Task's edit copy waiting to merge could not be read.",
                    { cause },
                  ),
                ),
              )
        const folderNames = new Set(
          currentBindings.bindings.flatMap((binding) =>
            binding.kind === "workspace" ? [binding.folderName] : [],
          ),
        )
        const policy =
          pending.length && folders.some((f) => f.role === null)
            ? yield* folderPolicy(rootSpace.spaceId)
            : null
        const handles = policy?.aliases.size
          ? yield* destinationHandles(rootSpace.spaceId, policy)
          : null
        for (const alias of policy?.aliases ?? []) folderNames.add(alias)
        const newBindings = yield* Effect.forEach(pending, (selection) => {
          const registration = registrationById.get(selection.registrationId)!
          const folder = folders.find(
            (candidate) => candidate.folderId === registration.source.folderId,
          )!
          const bindingId =
            releasedByFolderId.get(folder.folderId)?.bindingId ??
            `task_folder_binding:${crypto.randomUUID()}`
          const version = registeredAuthorities.find(
            (authority) =>
              authority.registration.registrationId ===
              registration.registrationId,
          )!.registeredVersion
          if (version === null) {
            return Effect.fail(
              failure(
                "folder_missing",
                "A workspace registration requires an exact available Folder version.",
                { folderId: folder.folderId },
              ),
            )
          }
          const released = releasedByFolderId.get(folder.folderId)
          const folderName =
            released?.kind === "workspace" &&
            !policy?.aliases.has(released.folderName)
              ? released.folderName
              : freeTaskFolderName(
                  handles?.names.get(folder.folderId)?.local ??
                    registration.source.mentionHandle,
                  folderNames,
                )
          folderNames.add(folderName)
          return Effect.gen(function* () {
            const waiting =
              liveCopies.find(
                (copy) =>
                  copy.folderId === folder.folderId && copy.attemptId === null,
              ) ?? null
            const baseVersionRef =
              waiting !== null && waiting.sealedVersionId !== null
                ? waiting.base.version
                : (yield* availableCanonicalHead(folder.folderId)).ref
            return decodeTaskFolderBinding({
              schemaVersion: TASK_FOLDER_BINDING_SCHEMA_VERSION,
              bindingId,
              taskRef: input.taskRef,
              folderId: folder.folderId,
              registration,
              rootScopeRevisionId: input.rootScopeRevisionId,
              initiator: input.initiator,
              phase: bindingPhase(folder.folderId),
              status: "active",
              grantReceiptId: `receipt:${crypto.randomUUID()}`,
              createdAt: now,
              kind: "workspace",
              access: selection.requestedAccess ?? "read_write",
              baseVersionRef,
              folderName,
            })
          })
        })
        const serialWriters = newBindings.filter(
          (binding) =>
            binding.kind === "workspace" &&
            binding.access === "read_write" &&
            folders.find(
              (candidate) => candidate.folderId === binding.folderId,
            )!.writerPolicy === "serial",
        )
        const activeWriters =
          serialWriters.length === 0
            ? []
            : yield* db
                .select({
                  id: outerFolderWriterLeases.leaseId,
                  folderId: outerFolderWriterLeases.folderId,
                  expiresAt: outerFolderWriterLeases.expiresAt,
                })
                .from(outerFolderWriterLeases)
                .where(
                  and(
                    inArray(
                      outerFolderWriterLeases.folderId,
                      serialWriters.map((binding) => binding.folderId),
                    ),
                    eq(outerFolderWriterLeases.taskId, task.taskId),
                    eq(outerFolderWriterLeases.status, "active"),
                    eq(outerFolderWriterLeases.access, "read_write"),
                  ),
                )
                .all()
                .pipe(Effect.orDie)
        for (const binding of serialWriters) {
          const activeWriter = activeWriters.find(
            (writer) => writer.folderId === binding.folderId,
          )
          if (activeWriter && leaseHeldAt(activeWriter, now)) {
            return yield* Effect.fail(
              failure(
                "folder_writer_unavailable",
                "A Task admits only one active writer binding for a managed Folder.",
                { folderId: binding.folderId },
              ),
            )
          }
          if (activeWriter) {
            yield* db
              .update(outerFolderWriterLeases)
              .set({ status: "released", releasedAt: now })
              .where(eq(outerFolderWriterLeases.leaseId, activeWriter.id))
              .pipe(Effect.orDie)
          }
        }
        const reactivatedFolderIds = new Set(
          newBindings
            .filter((binding) => releasedByFolderId.has(binding.folderId))
            .map((binding) => binding.folderId),
        )
        const prospectiveBindings = [
          ...currentBindings.bindings.filter(
            (binding) => !reactivatedFolderIds.has(binding.folderId),
          ),
          ...newBindings,
        ]
        const workspaceBindings = prospectiveBindings.filter(
          (binding) =>
            binding.kind === "workspace" && binding.status === "active",
        )
        let primaryFolderId = currentBindings.primaryFolderId
        const existingPrimaryRegistration =
          input.primaryRegistrationId === null
            ? undefined
            : currentBindings.bindings.find(
                (binding) =>
                  binding.status === "active" &&
                  binding.registration.registrationId ===
                    input.primaryRegistrationId,
              )
        const requestedPrimaryFolderId =
          input.primaryRegistrationId === null
            ? null
            : registrationById.get(input.primaryRegistrationId)?.source
                  .folderId !== undefined
              ? decodeFolderId(
                  registrationById.get(input.primaryRegistrationId)!.source
                    .folderId,
                )
              : (existingPrimaryRegistration?.folderId ?? null)
        if (
          input.primaryRegistrationId !== null &&
          requestedPrimaryFolderId === null
        ) {
          return yield* Effect.fail(
            failure(
              "ambiguous_primary_folder",
              "The requested primary registration is neither selected nor already active on this Task.",
            ),
          )
        }
        if (primaryFolderId !== null) {
          if (
            requestedPrimaryFolderId !== null &&
            requestedPrimaryFolderId !== primaryFolderId
          ) {
            return yield* Effect.fail(
              failure(
                "primary_folder_fixed",
                "A Task's primary Folder is fixed for its lifetime.",
                { folderId: requestedPrimaryFolderId },
              ),
            )
          }
        } else if (workspaceBindings.length === 1) {
          const onlyFolderId = workspaceBindings[0]!.folderId
          if (
            requestedPrimaryFolderId !== null &&
            requestedPrimaryFolderId !== onlyFolderId
          ) {
            return yield* Effect.fail(
              failure(
                "ambiguous_primary_folder",
                "The requested primary must identify the only active workspace Folder.",
                { folderId: requestedPrimaryFolderId },
              ),
            )
          }
          primaryFolderId = onlyFolderId
        } else if (workspaceBindings.length > 1) {
          if (requestedPrimaryFolderId === null) {
            return yield* Effect.fail(
              failure(
                "ambiguous_primary_folder",
                "Multiple workspace Folders require an explicit primary Folder.",
              ),
            )
          }
          if (
            !workspaceBindings.some(
              (binding) => binding.folderId === requestedPrimaryFolderId,
            )
          ) {
            return yield* Effect.fail(
              failure(
                "ambiguous_primary_folder",
                "The requested primary must identify an active workspace Folder.",
                { folderId: requestedPrimaryFolderId },
              ),
            )
          }
          primaryFolderId = requestedPrimaryFolderId
        } else if (requestedPrimaryFolderId !== null) {
          return yield* Effect.fail(
            failure(
              "ambiguous_primary_folder",
              "The requested primary must identify an active workspace Folder.",
              { folderId: requestedPrimaryFolderId },
            ),
          )
        }
        if (newBindings.length === 0) return currentBindings
        const bindingRowOf = (binding: TaskFolderBinding) => ({
          access: binding.kind === "workspace" ? binding.access : null,
          baseVersionId:
            binding.kind === "workspace"
              ? binding.baseVersionRef.versionId
              : null,
          bindingId: binding.bindingId,
          bindingJson: JSON.stringify(binding),
          createdAt: binding.createdAt,
          grantReceiptId: binding.grantReceiptId,
          kind: binding.kind,
          releasedAt: null,
          folderGeneration: null,
          folderId: binding.folderId,
          registrationId: binding.registration.registrationId,
          registrationRevision: binding.registration.revision,
          registrationDestinationSpaceId:
            binding.registration.destination.spaceId,
          registrationSourceSpaceId: binding.registration.source.sourceSpaceId,
          registrationFingerprint: binding.registration.source.fingerprint,
          status: binding.status,
          rootId: taskTree.rootId,
          rootScopeRevisionId: binding.rootScopeRevisionId,
          taskId: task.taskId,
        })
        for (const binding of newBindings.filter((candidate) =>
          reactivatedFolderIds.has(candidate.folderId),
        ))
          yield* db
            .update(outerTaskFolderBindings)
            .set(bindingRowOf(binding))
            .where(
              and(
                eq(outerTaskFolderBindings.bindingId, binding.bindingId),
                eq(outerTaskFolderBindings.status, "released"),
              ),
            )
            .pipe(
              Effect.mapError((cause) =>
                failure("binding_missing", "Task folder binding failed.", {
                  folderId: binding.folderId,
                  bindingId: binding.bindingId,
                  cause,
                }),
              ),
            )
        const insertedBindings = newBindings.filter(
          (candidate) => !reactivatedFolderIds.has(candidate.folderId),
        )
        if (insertedBindings.length > 0)
          yield* db
            .insert(outerTaskFolderBindings)
            .values(insertedBindings.map(bindingRowOf))
            .pipe(
              Effect.mapError((cause) =>
                failure("binding_missing", "Task folder binding failed.", {
                  cause,
                }),
              ),
            )
        const writableBindings = newBindings.flatMap((binding) =>
          binding.kind === "workspace" && binding.access === "read_write"
            ? [binding]
            : [],
        )
        const seededHeads =
          writableBindings.length === 0
            ? []
            : yield* db
                .select()
                .from(outerRootFolderHeads)
                .where(
                  and(
                    eq(outerRootFolderHeads.rootId, taskTree.rootId),
                    inArray(
                      outerRootFolderHeads.folderId,
                      writableBindings.map((binding) => binding.folderId),
                    ),
                  ),
                )
                .all()
                .pipe(Effect.orDie)
        const unseeded: Array<(typeof writableBindings)[number]> = []
        for (const binding of writableBindings) {
          const seeded = seededHeads.find(
            (head) => head.folderId === binding.folderId,
          )
          if (seeded === undefined) {
            unseeded.push(binding)
            continue
          }
          if (seeded.versionId === binding.baseVersionRef.versionId) continue
          const otherWriter = yield* db
            .select({ bindingId: outerTaskFolderBindings.bindingId })
            .from(outerTaskFolderBindings)
            .where(
              and(
                eq(outerTaskFolderBindings.rootId, taskTree.rootId),
                eq(outerTaskFolderBindings.folderId, binding.folderId),
                eq(outerTaskFolderBindings.status, "active"),
                eq(outerTaskFolderBindings.access, "read_write"),
                ne(outerTaskFolderBindings.bindingId, binding.bindingId),
              ),
            )
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          if (otherWriter) continue
          const previous = yield* requireAvailableTaskHead(seeded)
          yield* db
            .update(outerRootFolderHeads)
            .set({
              versionId: binding.baseVersionRef.versionId,
              headRevision: seeded.headRevision + 1,
              originJson: JSON.stringify({
                kind: "refreshed_to_canonical",
                previousVersionRef: previous.versionRef,
              }),
              updatedAt: now,
            })
            .where(
              and(
                eq(outerRootFolderHeads.rootId, taskTree.rootId),
                eq(outerRootFolderHeads.folderId, binding.folderId),
                eq(outerRootFolderHeads.headRevision, seeded.headRevision),
              ),
            )
            .pipe(Effect.orDie)
        }
        if (unseeded.length > 0)
          yield* db
            .insert(outerRootFolderHeads)
            .values(
              unseeded.map((binding) => ({
                rootId: taskTree.rootId,
                folderId: binding.folderId,
                versionId: binding.baseVersionRef.versionId,
                headRevision: 1,
                folderGeneration: folders.find(
                  (candidate) => candidate.folderId === binding.folderId,
                )!.generation,
                seededFromVersionId: binding.baseVersionRef.versionId,
                originJson: JSON.stringify({
                  kind: "seeded_from_registration",
                  registrationId: binding.registration.registrationId,
                  registrationRevision: binding.registration.revision,
                }),
                createdAt: now,
                updatedAt: now,
              })),
            )
            .pipe(
              Effect.mapError((cause) =>
                failure(
                  "binding_missing",
                  "root Task Folder head seeding failed.",
                  { cause },
                ),
              ),
            )
        if (serialWriters.length > 0)
          yield* db
            .insert(outerFolderWriterLeases)
            .values(
              serialWriters.map((binding) => ({
                access: "read_write" as const,
                acquiredAt: now,
                ...writerLease(task.taskId, now),
                heartbeatAt: now,
                leaseId: `folder_writer_lease:${crypto.randomUUID()}`,
                releasedAt: null,
                folderId: binding.folderId,
                status: "active" as const,
                taskId: task.taskId,
              })),
            )
            .pipe(
              Effect.mapError((cause) =>
                failure(
                  "folder_writer_unavailable",
                  "Managed-tree writer lease acquisition failed.",
                  { cause },
                ),
              ),
            )
        const nextBindings: TaskFolderBindingSet = {
          revision: currentBindings.revision + 1,
          bindings: prospectiveBindings,
          primaryFolderId,
        }
        const stored = yield* rebindTaskFolders(task, nextBindings, now)
        yield* recordReceipts(
          newBindings.flatMap((binding) => {
            const folder = folders.find(
              (candidate) => candidate.folderId === binding.folderId,
            )!
            const foreignCustody =
              String(binding.registration.destination.spaceId) !==
              String(folder.spaceId)
            const bound = receipt({
              receiptId: binding.grantReceiptId,
              spaceId: Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
                binding.registration.destination.spaceId,
              ),
              subject: { kind: "task", taskRef: binding.taskRef },
              action: "task_folder_bound",
              actor,
              folder: foreignCustody ? null : folder,
              taskRef: binding.taskRef,
              details: {
                bindingId: binding.bindingId,
                bindingKind: binding.kind,
                folderId: binding.folderId,
                registration: binding.registration,
                initiator: binding.initiator,
                phase: binding.phase,
                rootScopeRevisionId: binding.rootScopeRevisionId,
                primaryFolderId,
                access: binding.access,
                baseVersionRef: binding.baseVersionRef,
              },
              occurredAt: now,
            })
            if (!foreignCustody || reactivatedFolderIds.has(binding.folderId))
              return [bound]
            return [
              bound,
              receipt({
                receiptId: `receipt:folder-space-access:${binding.bindingId}`,
                spaceId: folder.spaceId,
                subject: {
                  kind: "folder",
                  folderId: folder.folderId,
                },
                action: "folder_space_accessed",
                actor,
                folder,
                taskRef: binding.taskRef,
                details: {
                  bindingId: binding.bindingId,
                  destinationSpaceId: binding.registration.destination.spaceId,
                  registrationId: binding.registration.registrationId,
                  registrationRevision: binding.registration.revision,
                  sourceStampFingerprint:
                    binding.registration.source.fingerprint,
                  visibility: binding.registration.visibility,
                },
                occurredAt: now,
              }),
            ]
          }),
        )
        return stored
      }),
      database,
    ).pipe(Effect.provideService(SqliteGatewayDatabase, database))

  const getBinding: SpaceFolderRepositoryApi["getBinding"] = (
    taskId,
    bindingId,
  ) =>
    db
      .select()
      .from(outerTaskFolderBindings)
      .where(
        and(
          eq(outerTaskFolderBindings.taskId, taskId),
          eq(outerTaskFolderBindings.bindingId, bindingId),
        ),
      )
      .limit(1)
      .get()
      .pipe(
        Effect.orDie,
        Effect.flatMap((row) =>
          row
            ? Effect.gen(function* () {
                const binding = parseBinding(row)
                yield* loadRegisteredAuthority(
                  yield* taskPerson(taskId),
                  binding,
                )
                return binding
              })
            : Effect.fail(
                failure(
                  "binding_missing",
                  "The Task folder binding is absent.",
                  { bindingId },
                ),
              ),
        ),
      )

  const proposeTaskBindings: SpaceFolderRepositoryApi["proposeTaskBindings"] = (
    actor,
    input,
  ) =>
    Effect.gen(function* () {
      const rootRow = yield* db
        .select()
        .from(taskRows)
        .where(rootRowWhere(input.rootRef.taskId))
        .limit(1)
        .get()
        .pipe(Effect.orDie)
      if (!rootRow) {
        return yield* Effect.fail(
          failure(
            "root_scope_refused",
            "A worker Folder proposal requires an existing root Task.",
          ),
        )
      }
      const taskRow = yield* db
        .select()
        .from(taskRows)
        .where(eq(taskRows.taskId, input.taskRef.taskId))
        .get()
      if (!taskRow || taskRow.rootId !== rootRow.rootId) {
        return yield* Effect.fail(
          failure(
            "root_scope_refused",
            "A Folder proposal requires Task belonging to the selected root Task.",
          ),
        )
      }
      const rootSpace = yield* resolveTaskSpaceAccess({
        rootId: rootRow.rootId,
        principal: actor,
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(SpaceRepository, spaceRepository),
      )
      const selections = yield* Effect.forEach(input.selections, (selection) =>
        registrationForMention({
          destinationSpaceId: rootSpace.spaceId,
          mentionHandle: selection.mentionHandle,
        }).pipe(
          Effect.map((registration) => ({
            registrationId: registration.registrationId,
            registrationRevision: registration.revision,
            requestedAccess: selection.requestedAccess,
          })),
        ),
      )
      const primaryRegistrationId =
        input.primaryMentionHandle === null
          ? null
          : (yield* registrationForMention({
              destinationSpaceId: rootSpace.spaceId,
              mentionHandle: input.primaryMentionHandle,
            })).registrationId
      return yield* bindTask(actor, {
        taskRef: input.taskRef,
        rootRef: input.rootRef,
        rootScopeRevisionId: input.rootScopeRevisionId,
        selections,
        primaryRegistrationId,
        initiator: input.initiator,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      })
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "provider_unavailable",
              "Folder binding proposal could not resolve destination registrations.",
              { cause },
            ),
      ),
    )

  const holdsWriterLease = (taskId: string) =>
    keptWriterLeases(database)
      .read(
        taskId,
        "",
        db
          .select({ folderId: outerFolderWriterLeases.folderId })
          .from(outerFolderWriterLeases)
          .where(
            and(
              eq(outerFolderWriterLeases.taskId, taskId),
              eq(outerFolderWriterLeases.status, "active"),
            ),
          )
          .limit(1)
          .get()
          .pipe(Effect.map((row) => row !== undefined)),
      )
      .pipe(Effect.orDie)

  const releaseSettledFolders: SpaceFolderRepositoryApi["releaseSettledFolders"] =
    (taskId) =>
      Effect.gen(function* () {
        const held = yield* cachedTaskRow(database, taskId).pipe(Effect.orDie)
        const standing =
          held !== undefined &&
          (yield* parseTask(database, held.row)).standing === true
        if (standing && !(yield* holdsWriterLease(taskId))) return
        yield* withSqliteTransaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            yield* db
              .update(outerFolderWriterLeases)
              .set({ releasedAt: now, status: "released" })
              .where(
                and(
                  eq(outerFolderWriterLeases.taskId, taskId),
                  eq(outerFolderWriterLeases.status, "active"),
                ),
              )
              .pipe(Effect.orDie)
            yield* releasedBindings(taskId, now, true)
          }),
          database,
        )
      }).pipe(
        Effect.mapError((cause) =>
          failure(
            "recovery_required",
            "Finalized Folder settlement staging could not be released.",
            { cause },
          ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
      )

  const releasedBindingRows = (taskId: string, now: string) =>
    db
      .update(outerTaskFolderBindings)
      .set({ releasedAt: now, status: "released" })
      .where(
        and(
          eq(outerTaskFolderBindings.taskId, taskId),
          eq(outerTaskFolderBindings.status, "active"),
        ),
      )
      .pipe(Effect.orDie)

  const releaseTaskBindingRows: SpaceFolderRepositoryApi["releaseTaskBindingRows"] =
    (taskId) =>
      releasedBindingRows(taskId, new Date().toISOString()).pipe(Effect.asVoid)

  const releasedBindings = (
    taskId: string,
    now: string,
    keepsStanding: boolean,
  ) =>
    Effect.gen(function* () {
      const held = yield* cachedTaskRow(database, taskId).pipe(Effect.orDie)
      const task =
        held === undefined ? undefined : yield* parseTask(database, held.row)
      if (keepsStanding && task?.standing === true) return
      yield* db
        .update(outerFolderWriterLeases)
        .set({ releasedAt: now, status: "released" })
        .where(
          and(
            eq(outerFolderWriterLeases.taskId, taskId),
            eq(outerFolderWriterLeases.status, "active"),
          ),
        )
        .pipe(Effect.orDie)
      yield* releasedBindingRows(taskId, now)
      if (
        task === undefined ||
        !task.folderBindings.bindings.some(
          (binding) => binding.status === "active",
        )
      )
        return
      yield* rebindTaskFolders(
        task,
        bindingsLeaving(task.folderBindings, () => true, "released"),
        now,
      )
    })

  const releaseTaskFolderBindings: SpaceFolderRepositoryApi["releaseTaskFolderBindings"] =
    (taskId, folderIds) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          if (folderIds.length === 0) return
          const now = new Date().toISOString()
          yield* db
            .update(outerFolderWriterLeases)
            .set({ releasedAt: now, status: "released" })
            .where(
              and(
                eq(outerFolderWriterLeases.taskId, taskId),
                eq(outerFolderWriterLeases.status, "active"),
                inArray(outerFolderWriterLeases.folderId, [...folderIds]),
              ),
            )
            .pipe(Effect.orDie)
          yield* db
            .update(outerTaskFolderBindings)
            .set({ releasedAt: now, status: "released" })
            .where(
              and(
                eq(outerTaskFolderBindings.taskId, taskId),
                eq(outerTaskFolderBindings.status, "active"),
                inArray(outerTaskFolderBindings.folderId, [...folderIds]),
              ),
            )
            .pipe(Effect.orDie)
          const taskRow = yield* db
            .select()
            .from(taskRows)
            .where(eq(taskRows.taskId, taskId))
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          if (taskRow === undefined) return
          const task = yield* parseTask(database, taskRow)
          const leaving = (binding: {
            readonly status: string
            readonly folderId: string
          }) =>
            binding.status === "active" && folderIds.includes(binding.folderId)
          if (!task.folderBindings.bindings.some(leaving)) return
          yield* rebindTaskFolders(
            task,
            bindingsLeaving(task.folderBindings, leaving, "released"),
            now,
          )
        }),
        database,
      ).pipe(
        Effect.mapError((cause) =>
          failure(
            "recovery_required",
            "The Task's unusable Folder bindings could not be released.",
            { cause },
          ),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
      )

  const releaseTaskBindings: SpaceFolderRepositoryApi["releaseTaskBindings"] = (
    taskId,
  ) =>
    withSqliteTransaction(
      releasedBindings(taskId, new Date().toISOString(), false),
      database,
    ).pipe(
      Effect.mapError((cause) =>
        failure(
          "recovery_required",
          "The closed Task's Folder bindings could not be released.",
          { cause },
        ),
      ),
      Effect.provideService(SqliteGatewayDatabase, database),
    )

  const workspaceBindingOf = (task: StoredTask, folderId: string) =>
    task.folderBindings.bindings.find(
      (
        candidate,
      ): candidate is Extract<
        TaskFolderBinding,
        { readonly kind: "workspace" }
      > =>
        candidate.kind === "workspace" &&
        candidate.status === "active" &&
        candidate.folderId === folderId,
    )

  const unmovedBinding = (taskId: string, folderId: SpaceFolderId) =>
    Effect.gen(function* () {
      const held = yield* cachedTaskRow(database, taskId)
      if (held === undefined) return null
      const binding = workspaceBindingOf(
        yield* parseTask(database, held.row),
        folderId,
      )
      if (binding === undefined) return null
      const head = yield* availableCanonicalHead(folderId)
      return head.ref.versionId === binding.baseVersionRef.versionId
        ? binding
        : null
    }).pipe(Effect.orElseSucceed(() => null))

  const rebaseTaskBinding: SpaceFolderRepositoryApi["rebaseTaskBinding"] = (
    taskId,
    folderId,
  ) =>
    Effect.flatMap(unmovedBinding(taskId, folderId), (unmoved) =>
      unmoved !== null
        ? Effect.succeed(unmoved)
        : rebaseTaskBindingNow(taskId, folderId),
    )

  const rebaseTaskBindingNow = (taskId: string, folderId: SpaceFolderId) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const now = new Date().toISOString()
        const held = yield* cachedTaskRow(database, taskId).pipe(Effect.orDie)
        if (held === undefined)
          return yield* Effect.fail(
            failure("binding_missing", `Task ${taskId} is missing.`, {
              folderId,
            }),
          )
        const task = yield* parseTask(database, held.row)
        const binding = task.folderBindings.bindings.find(
          (
            candidate,
          ): candidate is Extract<
            TaskFolderBinding,
            { readonly kind: "workspace" }
          > =>
            candidate.kind === "workspace" &&
            candidate.status === "active" &&
            candidate.folderId === folderId,
        )
        if (binding === undefined)
          return yield* Effect.fail(
            failure(
              "binding_missing",
              `Task ${taskId} holds no active binding of Folder ${folderId}.`,
              { folderId },
            ),
          )
        const head = yield* availableCanonicalHead(folderId)
        if (head.ref.versionId === binding.baseVersionRef.versionId)
          return binding
        const rebased = decodeTaskFolderBinding({
          ...binding,
          baseVersionRef: head.ref,
        })
        const row = yield* db
          .update(outerTaskFolderBindings)
          .set({
            bindingJson: JSON.stringify(rebased),
            baseVersionId: head.ref.versionId,
          })
          .where(
            and(
              eq(outerTaskFolderBindings.bindingId, binding.bindingId),
              eq(outerTaskFolderBindings.status, "active"),
            ),
          )
          .returning({ rootId: outerTaskFolderBindings.rootId })
          .get()
          .pipe(Effect.orDie)
        yield* rebindTaskFolders(
          task,
          {
            ...task.folderBindings,
            bindings: task.folderBindings.bindings.map((candidate) =>
              candidate.bindingId === binding.bindingId ? rebased : candidate,
            ),
          },
          now,
        )
        if (row === undefined || binding.access !== "read_write") return rebased
        const seeded = yield* loadTaskHeadRow(row.rootId, folderId)
        if (seeded === undefined || seeded.versionId === head.ref.versionId)
          return rebased
        const otherWriter = yield* db
          .select({ bindingId: outerTaskFolderBindings.bindingId })
          .from(outerTaskFolderBindings)
          .where(
            and(
              eq(outerTaskFolderBindings.rootId, row.rootId),
              eq(outerTaskFolderBindings.folderId, folderId),
              eq(outerTaskFolderBindings.status, "active"),
              eq(outerTaskFolderBindings.access, "read_write"),
              ne(outerTaskFolderBindings.bindingId, binding.bindingId),
            ),
          )
          .limit(1)
          .get()
          .pipe(Effect.orDie)
        if (otherWriter !== undefined) return rebased
        const previous = yield* requireAvailableTaskHead(seeded)
        yield* db
          .update(outerRootFolderHeads)
          .set({
            versionId: head.ref.versionId,
            headRevision: seeded.headRevision + 1,
            originJson: JSON.stringify({
              kind: "refreshed_to_canonical",
              previousVersionRef: previous.versionRef,
            }),
            updatedAt: now,
          })
          .where(
            and(
              eq(outerRootFolderHeads.rootId, row.rootId),
              eq(outerRootFolderHeads.folderId, folderId),
              eq(outerRootFolderHeads.headRevision, seeded.headRevision),
            ),
          )
          .pipe(Effect.orDie)
        return rebased
      }),
      database,
    ).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "provider_unavailable",
              "The Task's binding could not move to the Folder's current version.",
              { folderId, cause },
            ),
      ),
      Effect.provideService(SqliteGatewayDatabase, database),
    )
  return {
    ...scope,
    exclusionsForRegistrations,
    spaceFolderIds,
    bindTask,
    getBinding,
    proposeTaskBindings,
    releaseSettledFolders,
    releasedBindingRows,
    releaseTaskBindingRows,
    releasedBindings,
    releaseTaskFolderBindings,
    releaseTaskBindings,
    rebaseTaskBinding,
  }
}

export type RepositoryBindingsScope = ReturnType<typeof makeRepositoryBindings>
