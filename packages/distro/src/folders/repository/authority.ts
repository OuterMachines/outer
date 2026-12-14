import { personRef } from "@outer/gate/contracts/context-identity"
import {
  ForwardedFolderMerge,
  JobFolderDecision,
} from "#outer/folders/folder-merge-authority"
import { NativeManagedFileTreeKindMetadata } from "#outer/folders/kind-registry"
import { sqliteTaskTenancyOwnerAtomicParticipantFactory } from "#outer/roots/tenancy-owner-repository"
import {
  SPACE_REGISTRATION_SCHEMA_VERSION,
  type FolderSpaceRegistration,
} from "@outer/gate/contracts/space"
import { TASK_TENANCY_OWNER_SCHEMA_VERSION } from "@outer/gate/contracts/task-tenancy-owner"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import {
  type FolderSpaceRegistrationInput,
  FolderSettlementReceiptDetailsSchema,
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderId,
  type TaskFolderBinding,
} from "@outer/gate/contracts/space-folders"
import { and, asc, desc, eq, inArray } from "drizzle-orm"
import { Effect, Exit, Option, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  outerSpaceCurrentRegistrations,
  outerSpaceRegistrationRevisions,
} from "#outer/database/space-schema"
import {
  outerFolderCustodies,
  outerFolderProviderPreparations,
  outerSpaceFolderCredentialBindings,
  outerSpaceFolderHeads,
  outerSpaceFolderReceipts,
  outerSpaceFolderRestrictions,
  outerSpaceFolders,
  outerSpaceFolderVersions,
  outerTaskFolderBindings,
} from "#outer/database/space-folder-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  SpaceRepositoryError,
  registrationFromRow,
} from "#outer/spaces/space-repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  decodeFolderSpaceRegistration,
  decodeFolderId,
  type FolderBindingReads,
  FolderBindingReadsRef,
  readOnceInFolderBinding,
  failure,
  parseReceipt,
  parseVersionRef,
  parseVersion,
  parseBinding,
} from "#outer/folders/repository/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import {
  keptRegistrations,
  keptTaskBindings,
  keptVersionRow,
} from "#outer/folders/repository/kept-reads"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import type { RepositoryVersionsScope } from "#outer/folders/repository/versions"
import * as Crypto from "@outer/utils/crypto"

export function makeRepositoryAuthority(scope: RepositoryVersionsScope) {
  const {
    database,
    spaceRepository,
    digestCrypto,
    readyCustody,
    hydrateFolder,
    folderWithBindings,
    hydrateVersion,
    recordReceipt,
    getTaskRecord,
    receipt,
    assertSpaceAuthority,
    requireFolderRow,
    assertLegacyAttachment,
    destinationHandles,
    folderPolicy,
    attachedAccess,
    attachedFolders,
    detachedFromOwnSpace,
    assertNotRestricted,
  } = scope
  const db = database.db

  const assertTaskRegistrationsUsable: SpaceFolderRepositoryApi["assertTaskRegistrationsUsable"] =
    (taskId) =>
      db
        .select()
        .from(outerTaskFolderBindings)
        .where(
          and(
            eq(outerTaskFolderBindings.taskId, taskId),
            inArray(outerTaskFolderBindings.status, ["active", "released"]),
          ),
        )
        .all()
        .pipe(
          Effect.flatMap((rows) =>
            Effect.forEach(
              rows,
              (row) => assertBindingRegistrationUsable(parseBinding(row)),
              { concurrency: 8, discard: true },
            ),
          ),
          Effect.mapError((cause) =>
            cause instanceof SpaceFolderError
              ? cause
              : failure(
                  "provider_unavailable",
                  "Task Folder space authorization could not be revalidated.",
                  { cause },
                ),
          ),
        )

  type FolderFingerprintInput = Parameters<typeof canonicalJson>[0]

  const digest = (value: FolderFingerprintInput) =>
    sha256Hex([canonicalJson(value)]).pipe(
      Effect.map((hash) => `sha256:${hash}` as const),
      Effect.provideService(Crypto.Crypto, digestCrypto),
    )

  const mapSpaceFailure = (cause: unknown, message: string) =>
    cause instanceof SpaceFolderError
      ? cause
      : failure(
          cause instanceof SpaceRepositoryError && cause.code === "not_found"
            ? "folder_missing"
            : "folder_authorization_denied",
          message,
          { cause },
        )

  const currentFolderRegistration = (registrationId: string) =>
    readOnceInFolderBinding(
      (reads) => reads.registrations,
      registrationId,
      keptRegistrations(database).read(
        registrationId,
        "",
        spaceRepository.loadCurrentRegistration(registrationId).pipe(
          Effect.filterOrFail(
            (registration): registration is FolderSpaceRegistration =>
              registration.source.family === "folder",
            () =>
              failure(
                "folder_authorization_denied",
                "Space registration family substitution was refused.",
              ),
          ),
          Effect.mapError((cause) =>
            mapSpaceFailure(
              cause,
              "Folder space registration could not be resolved.",
            ),
          ),
        ),
      ),
    )

  const assertCurrentRegistrationUsable = (input: {
    readonly registration: FolderSpaceRegistration
    readonly destinationSpaceId: string
    readonly expectedRevision?: number
    readonly folderId?: string
    readonly at?: string
  }) =>
    Effect.gen(function* () {
      const current = yield* currentFolderRegistration(
        input.registration.registrationId,
      )
      const at = input.at ?? new Date().toISOString()
      if (
        current.destination.spaceId !== input.destinationSpaceId ||
        current.revision !==
          (input.expectedRevision ?? input.registration.revision) ||
        current.revision !== input.registration.revision ||
        current.source.fingerprint !== input.registration.source.fingerprint ||
        (input.folderId !== undefined &&
          current.source.folderId !== input.folderId) ||
        current.status !== "active" ||
        (current.source.expiresAt !== null && current.source.expiresAt <= at)
      ) {
        return yield* Effect.fail(
          failure(
            current.status === "revoked"
              ? "folder_revoked"
              : "binding_generation_stale",
            "Folder space registration is missing, stale, expired, revoked, or substituted.",
            { folderId: decodeFolderId(current.source.folderId) },
          ),
        )
      }
      const row = yield* requireFolderRow(
        decodeFolderId(current.source.folderId),
      )
      yield* assertLegacyAttachment(current.destination.spaceId, row)
      return { current, row }
    })

  const assertBindingRegistrationUsable = (binding: TaskFolderBinding) =>
    assertCurrentRegistrationUsable({
      registration: binding.registration,
      destinationSpaceId: binding.registration.destination.spaceId,
      expectedRevision: binding.registration.revision,
      folderId: binding.folderId,
    })

  const taskPerson = (taskId: string) =>
    cachedTaskRow(database, taskId).pipe(
      Effect.orDie,
      Effect.map((held) => held?.row),
      Effect.flatMap((row) =>
        row === undefined
          ? Effect.fail(
              failure(
                "binding_missing",
                "The Task the Folder is bound to does not exist.",
              ),
            )
          : Effect.succeed(personRef(row.personId)),
      ),
    )

  const loadRegisteredSourceAuthority = (
    person: OwnerPrincipalRef,
    registration: FolderSpaceRegistration,
    bindingId?: TaskFolderBinding["bindingId"],
  ) =>
    Effect.gen(function* () {
      const { current, row } = yield* assertCurrentRegistrationUsable({
        registration,
        destinationSpaceId: registration.destination.spaceId,
        expectedRevision: registration.revision,
        folderId: registration.source.folderId,
      })
      const folder = yield* hydrateFolder(row)
      const descriptorFingerprint = yield* digest({
        descriptorSchemaVersion: folder.descriptorSchemaVersion,
        descriptor: folder.descriptor,
      })
      if (
        folder.status !== "active" ||
        String(folder.spaceId) !== String(registration.source.sourceSpaceId) ||
        folder.folderId !== registration.source.folderId ||
        folder.family !== registration.source.folderFamily ||
        folder.generation !== registration.source.folderGeneration ||
        folder.kindId !== registration.source.kindId ||
        folder.descriptorSchemaVersion !==
          registration.source.descriptorSchemaVersion ||
        descriptorFingerprint !== registration.source.descriptorFingerprint ||
        folder.providerProtocolVersion !==
          registration.source.providerProtocolVersion ||
        folder.providerArtifactFingerprint !==
          registration.source.providerArtifactFingerprint ||
        folder.providerRefFormatVersion !==
          registration.source.providerRefFormatVersion
      ) {
        return yield* Effect.fail(
          failure(
            "binding_generation_stale",
            "The registered Folder source, provider, descriptor, or generation changed after admission.",
            { folderId: folder.folderId, bindingId },
          ),
        )
      }
      yield* assertNotRestricted(person, folder.folderId)
      const custody = yield* readyCustody(folder)
      if (
        custody === null ||
        custody.custodyId !== registration.source.custodyId ||
        custody.kindId !== folder.kindId ||
        custody.providerId !== registration.source.providerId
      ) {
        return yield* Effect.fail(
          failure(
            "provider_unavailable",
            "The registered Folder custody identity is no longer ready.",
            { folderId: folder.folderId, bindingId },
          ),
        )
      }
      const versionRow = yield* readOnceInFolderBinding(
        (reads) => reads.versionRows,
        registration.source.folderVersionId!,
        keptVersionRow(database).read(
          registration.source.folderVersionId!,
          "",
          db
            .select()
            .from(outerSpaceFolderVersions)
            .where(
              eq(
                outerSpaceFolderVersions.versionId,
                registration.source.folderVersionId!,
              ),
            )
            .get()
            .pipe(Effect.map((row) => row ?? null)),
        ),
      )
      if (!versionRow || versionRow.folderId !== folder.folderId) {
        return yield* Effect.fail(
          failure(
            "folder_missing",
            "The registered exact Folder version is no longer available.",
            { folderId: folder.folderId, bindingId },
          ),
        )
      }
      const registeredVersion = yield* hydrateVersion(versionRow)
      if (
        registeredVersion.ref.folderGeneration !==
          registration.source.folderGeneration ||
        registeredVersion.ref.kindId !== registration.source.kindId ||
        registeredVersion.ref.descriptorSchemaVersion !==
          registration.source.descriptorSchemaVersion ||
        registeredVersion.ref.providerProtocolVersion !==
          registration.source.providerProtocolVersion ||
        registeredVersion.ref.providerArtifactFingerprint !==
          registration.source.providerArtifactFingerprint ||
        registeredVersion.ref.providerRefFormatVersion !==
          registration.source.providerRefFormatVersion ||
        registeredVersion.ref.providerRefDigest !==
          registration.source.providerRefDigest ||
        registeredVersion.ref.providerAttestation.digest !==
          registration.source.providerAttestationDigest
      ) {
        return yield* Effect.fail(
          failure(
            "binding_generation_stale",
            "The registered exact Folder version facts no longer match their immutable source stamp.",
            { folderId: folder.folderId, bindingId },
          ),
        )
      }
      return { registration: current, folder, registeredVersion }
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "provider_unavailable",
              "Registered Folder authority could not be reconstructed.",
              {
                folderId: decodeFolderId(registration.source.folderId),
                bindingId,
                cause,
              },
            ),
      ),
    )

  const loadRegisteredAuthority = (
    person: OwnerPrincipalRef,
    binding: TaskFolderBinding,
  ) =>
    loadRegisteredSourceAuthority(
      person,
      binding.registration,
      binding.bindingId,
    ).pipe(
      Effect.map(({ registration, folder, registeredVersion }) => ({
        binding,
        registration,
        folder,
        registeredVersion,
      })),
    )

  const taskBindingForFolder = (
    taskId: string,
    folderId: SpaceFolderId,
    statuses: ReadonlyArray<"active" | "released"> = ["active"],
  ) =>
    keptTaskBindings(database)
      .read(
        `${taskId} ${folderId} ${statuses.join(",")}`,
        "",
        db
          .select()
          .from(outerTaskFolderBindings)
          .where(
            and(
              eq(outerTaskFolderBindings.taskId, taskId),
              eq(outerTaskFolderBindings.folderId, folderId),
              inArray(outerTaskFolderBindings.status, statuses),
            ),
          )
          .limit(2)
          .all(),
      )
      .pipe(
        Effect.flatMap((rows) =>
          rows.length === 1
            ? Effect.succeed(parseBinding(rows[0]!))
            : Effect.fail(
                failure(
                  "binding_missing",
                  rows.length === 0
                    ? "The Task has no active binding for this Folder."
                    : "The Task has ambiguous active bindings for this Folder.",
                  { folderId },
                ),
              ),
        ),
      )

  const readProvisionBindings: SpaceFolderRepositoryApi["readProvisionBindings"] =
    (_actor, input) =>
      Effect.gen(function* () {
        if (
          new Set(input.bindings.map(({ bindingId }) => bindingId)).size !==
          input.bindings.length
        ) {
          return yield* Effect.fail(
            failure(
              "binding_generation_stale",
              "Folder provision read contains duplicate Task bindings.",
            ),
          )
        }
        const person = yield* taskPerson(input.taskId)
        return yield* Effect.forEach(
          input.bindings,
          (binding) =>
            Effect.gen(function* () {
              if (
                binding.taskRef.taskId !== input.taskId ||
                binding.status !== "active"
              ) {
                return yield* Effect.fail(
                  failure(
                    "binding_generation_stale",
                    "Folder provision read requires one exact active binding for its Task.",
                    { folderId: binding.folderId },
                  ),
                )
              }
              const persisted = yield* taskBindingForFolder(
                input.taskId,
                binding.folderId,
              )
              if (canonicalJson(persisted) !== canonicalJson(binding)) {
                return yield* Effect.fail(
                  failure(
                    "binding_generation_stale",
                    "Folder provision read binding drifted from its immutable Attempt snapshot.",
                    {
                      folderId: binding.folderId,
                      bindingId: binding.bindingId,
                    },
                  ),
                )
              }
              return yield* loadRegisteredAuthority(person, persisted)
            }),
          { concurrency: 8 },
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "provider_unavailable",
                "Folder provision bindings could not be read from their owning authority.",
                { cause },
              ),
        ),
      )

  const taskBoundAuthority = (
    taskId: string,
    folderId: SpaceFolderId,
    statuses?: ReadonlyArray<"active" | "released">,
  ) =>
    Effect.all([
      taskBindingForFolder(taskId, folderId, statuses),
      taskPerson(taskId),
    ]).pipe(
      Effect.flatMap(([binding, person]) =>
        loadRegisteredAuthority(person, binding),
      ),
    )

  const getTaskBoundFolder: SpaceFolderRepositoryApi["getTaskBoundFolder"] = (
    _actor,
    taskId,
    folderId,
  ) =>
    taskBoundAuthority(taskId, folderId).pipe(
      Effect.map(({ folder }) => folder),
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "provider_unavailable",
              "Task-bound Folder authority could not be reconstructed.",
              { folderId, cause },
            ),
      ),
    )

  const forwardedFolder = (taskId: string, folderId: SpaceFolderId) =>
    Effect.gen(function* () {
      const decision = yield* Effect.serviceOption(JobFolderDecision)
      if (Option.isSome(decision)) {
        const authority = decision.value
        if (authority.taskId !== taskId || authority.folderId !== folderId)
          return yield* Effect.fail(
            failure(
              "folder_authorization_denied",
              "This job names another Task or Folder.",
              { folderId },
            ),
          )
        const folder = yield* scope.requireAuthorizedFolder(
          authority.actor,
          folderId,
        )
        yield* assertNotRestricted(authority.actor, folderId)
        return Option.some(yield* hydrateFolder(folder))
      }
      const forwarded = yield* Effect.serviceOption(ForwardedFolderMerge)
      if (
        Option.isNone(forwarded) ||
        forwarded.value.taskId !== taskId ||
        !forwarded.value.folderIds.includes(folderId)
      )
        return Option.none<SpaceFolder>()
      return Option.some(
        yield* hydrateFolder(yield* requireFolderRow(folderId)),
      )
    })

  const getTaskRegisteredFolder: SpaceFolderRepositoryApi["getTaskRegisteredFolder"] =
    (_actor, taskId, folderId) =>
      forwardedFolder(taskId, folderId).pipe(
        Effect.flatMap(
          Option.match({
            onSome: Effect.succeed,
            onNone: () =>
              taskBoundAuthority(taskId, folderId, ["active", "released"]).pipe(
                Effect.map(({ folder }) => folder),
              ),
          }),
        ),
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "provider_unavailable",
                "Registered Task Folder history could not be reconstructed.",
                { folderId, cause },
              ),
        ),
      )

  const requireRegisteredTaskOwner = (
    actor: OwnerPrincipalRef,
    taskId: string,
  ) =>
    getTaskRecord(taskId).pipe(
      Effect.flatMap((task) =>
        assertRootOwner(
          actor,
          task.rootRef.taskId,
          "Registered Folder reads and settlement require the exact Task's root Task owner.",
        ),
      ),
    )

  const getTaskRegisteredVersion: SpaceFolderRepositoryApi["getTaskRegisteredVersion"] =
    (actor, taskId, versionId) =>
      Effect.gen(function* () {
        yield* requireRegisteredTaskOwner(actor, taskId)
        const row = yield* keptVersionRow(database)
          .read(
            versionId,
            "",
            db
              .select()
              .from(outerSpaceFolderVersions)
              .where(eq(outerSpaceFolderVersions.versionId, versionId))
              .get()
              .pipe(Effect.map((found) => found ?? null)),
          )
          .pipe(Effect.orDie)
        if (!row)
          return yield* Effect.fail(
            failure(
              "folder_missing",
              "The registered Task version is unavailable.",
            ),
          )
        yield* getTaskRegisteredFolder(
          actor,
          taskId,
          decodeFolderId(row.folderId),
        )
        return yield* hydrateVersion(row)
      })

  const requireSettlementFolder = (
    actor: OwnerPrincipalRef,
    taskId: string,
    folderId: SpaceFolderId,
    landing = false,
  ) =>
    Effect.gen(function* () {
      yield* requireRegisteredTaskOwner(actor, taskId)
      const decision = yield* Effect.serviceOption(JobFolderDecision)
      if (Option.isSome(decision) && decision.value.phase !== "merge")
        return yield* Effect.fail(
          failure(
            "folder_authorization_denied",
            "Staging a job does not authorize a merge.",
            { folderId },
          ),
        )
      const forwarded = yield* forwardedFolder(taskId, folderId)
      if (Option.isSome(forwarded)) return forwarded.value
      const { binding, folder } = yield* taskBoundAuthority(taskId, folderId, [
        "active",
        "released",
      ])
      if (binding.kind !== "workspace" || binding.access !== "read_write")
        return yield* Effect.fail(
          failure(
            "folder_authorization_denied",
            "Settlement requires its Task's registered writable Folder binding.",
            { folderId },
          ),
        )
      if (landing) yield* attachedAccess(binding.registration)
      return folder
    })

  const getTaskBoundVersion: SpaceFolderRepositoryApi["getTaskBoundVersion"] = (
    _actor,
    taskId,
    folderId,
    versionId,
  ) =>
    Effect.gen(function* () {
      const { binding, registration } = yield* taskBoundAuthority(
        taskId,
        folderId,
      )
      const row = yield* db
        .select()
        .from(outerSpaceFolderVersions)
        .where(
          and(
            eq(outerSpaceFolderVersions.versionId, versionId),
            eq(outerSpaceFolderVersions.folderId, folderId),
          ),
        )
        .get()
      if (!row) {
        return yield* Effect.fail(
          failure(
            "folder_missing",
            "The Task-bound Folder version is unavailable.",
            { folderId, bindingId: binding.bindingId },
          ),
        )
      }
      const version = yield* hydrateVersion(row)
      if (
        versionId === binding.baseVersionRef.versionId &&
        registration.source.folderVersionId === versionId &&
        (registration.source.providerRefDigest !==
          version.ref.providerRefDigest ||
          registration.source.providerAttestationDigest !==
            version.ref.providerAttestation.digest)
      ) {
        return yield* Effect.fail(
          failure(
            "binding_generation_stale",
            "The Task binding base no longer matches its registered exact source version.",
            { folderId, bindingId: binding.bindingId },
          ),
        )
      }
      return version
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "provider_unavailable",
              "Task-bound Folder version authority could not be reconstructed.",
              { folderId, cause },
            ),
      ),
    )

  const assertRootOwner = (
    actor: OwnerPrincipalRef,
    rootId: string,
    message: string,
  ) =>
    sqliteTaskTenancyOwnerAtomicParticipantFactory
      .forTransaction(database)
      .assertOwner({
        schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
        rootRef: { kind: "task", taskId: rootId },
        ownerPrincipal: actor,
      })
      .pipe(
        Effect.mapError((cause) =>
          failure("root_scope_refused", message, { cause }),
        ),
      )

  const versionsWithRelated = (
    rows: ReadonlyArray<typeof outerSpaceFolderVersions.$inferSelect>,
    reads: FolderBindingReads,
  ) =>
    Effect.gen(function* () {
      const unhydrated = rows.filter(
        (row) => !reads.versions.has(row.versionId),
      )
      const relatedIds = [
        ...new Set(
          unhydrated.flatMap((row) =>
            [row.parentVersionId, row.restoredFromVersionId].filter(
              (value): value is string => value !== null,
            ),
          ),
        ),
      ]
      const related =
        relatedIds.length === 0
          ? []
          : yield* db
              .select()
              .from(outerSpaceFolderVersions)
              .where(inArray(outerSpaceFolderVersions.versionId, relatedIds))
              .all()
              .pipe(Effect.orDie)
      for (const row of unhydrated) {
        const parsed = Option.liftThrowable(parseVersion)(
          row,
          related.find(
            (candidate) => candidate.versionId === row.parentVersionId,
          ),
          related.find(
            (candidate) => candidate.versionId === row.restoredFromVersionId,
          ),
        )
        if (Option.isSome(parsed))
          reads.versions.set(row.versionId, parsed.value)
      }
    })

  const readAuthoritiesAhead = (input: {
    readonly folderIds: ReadonlyArray<string>
    readonly registrationIds: ReadonlyArray<string>
    readonly destinationSpaceId: string | null
  }) =>
    Effect.gen(function* () {
      const memo = yield* FolderBindingReadsRef
      if (Option.isNone(memo)) return
      const reads = memo.value
      const unread = <A>(held: Map<string, A>, ids: Iterable<string>) =>
        [...new Set(ids)].filter((id) => !held.has(id))
      const destinationSpaceId = input.destinationSpaceId
      const registeredHere =
        destinationSpaceId === null
          ? []
          : yield* db
              .select({
                registrationId: outerSpaceCurrentRegistrations.registrationId,
                folderId: outerSpaceRegistrationRevisions.folderId,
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
                  eq(
                    outerSpaceCurrentRegistrations.destinationSpaceId,
                    destinationSpaceId,
                  ),
                  eq(outerSpaceRegistrationRevisions.family, "folder"),
                  eq(outerSpaceRegistrationRevisions.status, "active"),
                ),
              )
              .all()
              .pipe(Effect.orDie)
      if (destinationSpaceId !== null)
        for (const folderId of new Set(input.folderIds)) {
          const key = canonicalJson([destinationSpaceId, folderId])
          if (!reads.registeredAt.has(key))
            reads.registeredAt.set(
              key,
              registeredHere
                .filter((row) => row.folderId === folderId)
                .slice(0, 2)
                .map((row) => row.registrationId),
            )
        }
      const registrationIds = unread(reads.registrations, [
        ...input.registrationIds,
        ...registeredHere.map((row) => row.registrationId),
      ])
      const registrationRows =
        registrationIds.length === 0
          ? []
          : yield* db
              .select({ revision: outerSpaceRegistrationRevisions })
              .from(outerSpaceCurrentRegistrations)
              .innerJoin(
                outerSpaceRegistrationRevisions,
                eq(
                  outerSpaceCurrentRegistrations.registrationRevisionId,
                  outerSpaceRegistrationRevisions.registrationRevisionId,
                ),
              )
              .where(
                inArray(
                  outerSpaceCurrentRegistrations.registrationId,
                  registrationIds,
                ),
              )
              .all()
              .pipe(Effect.orDie)
      for (const row of registrationRows) {
        const registration = Option.liftThrowable(registrationFromRow)(
          row.revision,
        )
        if (
          Option.isSome(registration) &&
          registration.value.source.family === "folder"
        )
          reads.registrations.set(
            registration.value.registrationId,
            registration.value,
          )
      }
      const registered = [...reads.registrations.values()]
      const folderIds = [
        ...new Set([
          ...input.folderIds,
          ...registered
            .filter((registration) =>
              registrationIds.includes(registration.registrationId),
            )
            .map((registration) => registration.source.folderId),
        ]),
      ]
      const unreadRows = unread(reads.rows, folderIds)
      if (unreadRows.length > 0)
        for (const row of yield* db
          .select()
          .from(outerSpaceFolders)
          .where(inArray(outerSpaceFolders.folderId, unreadRows))
          .all()
          .pipe(Effect.orDie))
          reads.rows.set(row.folderId, row)
      const rows = folderIds.flatMap((folderId) => {
        const row = reads.rows.get(folderId)
        return row === undefined ? [] : [row]
      })
      const ownerSpaces = unread(
        reads.owners,
        rows.map((row) => row.spaceId),
      )
      if (ownerSpaces.length > 0)
        for (const owner of yield* db
          .select({
            spaceId: outerUserSpaces.id,
            kind: outerUserSpaces.ownerPrincipalKind,
            id: outerUserSpaces.ownerPrincipalId,
          })
          .from(outerUserSpaces)
          .where(inArray(outerUserSpaces.id, ownerSpaces))
          .all()
          .pipe(Effect.orDie)) {
          const principal = Schema.decodeUnknownOption(OwnerPrincipalRefSchema)(
            owner.kind === "collective"
              ? { kind: "collective", collectiveContextId: owner.id }
              : { kind: "context_identity", contextIdentityId: owner.id },
          )
          if (Option.isSome(principal))
            reads.owners.set(owner.spaceId, principal.value)
        }
      const unhydrated = rows.filter((row) => !reads.folders.has(row.folderId))
      if (unhydrated.length > 0) {
        const bindings = yield* db
          .select()
          .from(outerSpaceFolderCredentialBindings)
          .where(
            and(
              inArray(
                outerSpaceFolderCredentialBindings.folderId,
                unhydrated.map((row) => row.folderId),
              ),
              eq(outerSpaceFolderCredentialBindings.status, "active"),
            ),
          )
          .all()
          .pipe(Effect.orDie)
        for (const row of unhydrated) {
          const hydrated = yield* Effect.exit(
            folderWithBindings(
              row,
              bindings.filter((binding) => binding.folderId === row.folderId),
            ),
          )
          if (Exit.isSuccess(hydrated))
            reads.folders.set(row.folderId, hydrated.value)
        }
      }
      const unrestricted = unread(reads.restrictions, folderIds)
      if (unrestricted.length > 0) {
        const restrictions = yield* db
          .select({
            folderId: outerSpaceFolderRestrictions.folderId,
            spaceId: outerSpaceFolderRestrictions.spaceId,
            subjectKind: outerSpaceFolderRestrictions.subjectKind,
            subjectKey: outerSpaceFolderRestrictions.subjectKey,
          })
          .from(outerSpaceFolderRestrictions)
          .where(
            and(
              inArray(outerSpaceFolderRestrictions.folderId, unrestricted),
              eq(outerSpaceFolderRestrictions.status, "active"),
            ),
          )
          .all()
          .pipe(Effect.orDie)
        for (const folderId of unrestricted)
          reads.restrictions.set(
            folderId,
            restrictions
              .filter((restriction) => restriction.folderId === folderId)
              .map(({ folderId: _folderId, ...restriction }) => restriction),
          )
      }
      const custodied = unread(
        reads.custodies,
        rows
          .filter(
            (row) => row.kindId !== NativeManagedFileTreeKindMetadata.kindId,
          )
          .map((row) => row.folderId),
      )
      if (custodied.length > 0) {
        const custodies = yield* db
          .select({
            folderId: outerFolderCustodies.folderId,
            custodyId: outerFolderCustodies.custodyId,
            kindId: outerFolderCustodies.kindId,
            providerId: outerFolderCustodies.providerId,
          })
          .from(outerFolderCustodies)
          .where(
            and(
              inArray(outerFolderCustodies.folderId, custodied),
              eq(outerFolderCustodies.status, "ready"),
            ),
          )
          .all()
          .pipe(Effect.orDie)
        for (const folderId of custodied) {
          const ready = custodies.filter(
            (custody) => custody.folderId === folderId,
          )
          if (ready.length <= 1) {
            const custody = ready[0]
            reads.custodies.set(
              folderId,
              custody === undefined
                ? null
                : {
                    custodyId: custody.custodyId,
                    kindId: custody.kindId,
                    providerId: custody.providerId,
                  },
            )
          }
        }
      }
      const registeredVersionIds = unread(
        reads.versionRows,
        registered.flatMap((registration) =>
          folderIds.includes(registration.source.folderId) &&
          registration.source.folderVersionId !== null
            ? [registration.source.folderVersionId]
            : [],
        ),
      )
      const registeredVersions =
        registeredVersionIds.length === 0
          ? []
          : yield* db
              .select()
              .from(outerSpaceFolderVersions)
              .where(
                inArray(
                  outerSpaceFolderVersions.versionId,
                  registeredVersionIds,
                ),
              )
              .all()
              .pipe(Effect.orDie)
      for (const versionId of registeredVersionIds)
        reads.versionRows.set(
          versionId,
          registeredVersions.find((row) => row.versionId === versionId) ?? null,
        )
      const headless = unread(reads.heads, folderIds)
      const heads =
        headless.length === 0
          ? []
          : yield* db
              .select({
                folderId: outerSpaceFolderHeads.folderId,
                version: outerSpaceFolderVersions,
              })
              .from(outerSpaceFolderHeads)
              .innerJoin(
                outerSpaceFolderVersions,
                eq(
                  outerSpaceFolderVersions.versionId,
                  outerSpaceFolderHeads.versionId,
                ),
              )
              .where(inArray(outerSpaceFolderHeads.folderId, headless))
              .all()
              .pipe(Effect.orDie)
      yield* versionsWithRelated(
        [...registeredVersions, ...heads.map((head) => head.version)],
        reads,
      )
      for (const head of heads) {
        const version = reads.versions.get(head.version.versionId)
        if (
          version !== undefined &&
          heads.filter((other) => other.folderId === head.folderId).length === 1
        )
          reads.heads.set(head.folderId, version)
      }
    })

  const registrationForMention = (input: {
    readonly destinationSpaceId: string
    readonly mentionHandle: string
  }) =>
    Effect.gen(function* () {
      const policy = yield* folderPolicy(input.destinationSpaceId)
      const handles = policy.aliases.size
        ? yield* destinationHandles(input.destinationSpaceId, policy)
        : null
      const original = handles
        ? Array.from(handles.names.values()).find(
            ({ local }) => local === input.mentionHandle,
          )?.original
        : input.mentionHandle
      if (!original)
        return yield* Effect.fail(
          failure(
            "folder_missing",
            "This Folder name is unavailable in the Space.",
          ),
        )
      return yield* db
        .select({
          registrationId: outerSpaceRegistrationRevisions.registrationId,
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
            eq(
              outerSpaceRegistrationRevisions.destinationSpaceId,
              input.destinationSpaceId,
            ),
            eq(outerSpaceRegistrationRevisions.family, "folder"),
            eq(outerSpaceRegistrationRevisions.folderMentionHandle, original),
            eq(outerSpaceRegistrationRevisions.status, "active"),
          ),
        )
        .orderBy(desc(outerSpaceRegistrationRevisions.revision))
        .limit(2)
        .all()
        .pipe(
          Effect.flatMap((rows) =>
            rows.length === 1
              ? currentFolderRegistration(rows[0]!.registrationId).pipe(
                  Effect.tap((registration) =>
                    attachedAccess(registration).pipe(
                      Effect.mapError(() =>
                        failure(
                          "folder_missing",
                          `Folder mention @${input.mentionHandle} is no longer attached to this Space.`,
                        ),
                      ),
                    ),
                  ),
                )
              : Effect.fail(
                  failure(
                    rows.length === 0
                      ? "folder_missing"
                      : "folder_authorization_denied",
                    rows.length === 0
                      ? `Folder mention @${input.mentionHandle} has no active destination registration.`
                      : `Folder mention @${input.mentionHandle} resolves to ambiguous destination registrations.`,
                  ),
                ),
          ),
        )
    })

  const resolveSpaceRegistration: SpaceFolderRepositoryApi["resolveSpaceRegistration"] =
    (actor, input) =>
      Effect.gen(function* () {
        yield* assertSpaceAuthority(actor, input.destinationSpaceId)
        const rows = yield* readOnceInFolderBinding(
          (reads) => reads.registeredAt,
          canonicalJson([input.destinationSpaceId, input.folderId]),
          db
            .select({
              registrationId: outerSpaceCurrentRegistrations.registrationId,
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
                eq(
                  outerSpaceCurrentRegistrations.destinationSpaceId,
                  input.destinationSpaceId,
                ),
                eq(outerSpaceRegistrationRevisions.family, "folder"),
                eq(outerSpaceRegistrationRevisions.folderId, input.folderId),
                eq(outerSpaceRegistrationRevisions.status, "active"),
              ),
            )
            .limit(2)
            .all()
            .pipe(
              Effect.map((found) => found.map((row) => row.registrationId)),
            ),
        )
        if (rows.length !== 1) {
          return yield* Effect.fail(
            failure(
              rows.length === 0
                ? "folder_missing"
                : "folder_authorization_denied",
              rows.length === 0
                ? "The root Task home has no active registration for the selected Folder."
                : "The root Task home has ambiguous active registrations for the selected Folder.",
              { folderId: input.folderId },
            ),
          )
        }
        const registration = yield* currentFolderRegistration(rows[0]!)
        yield* attachedAccess(registration).pipe(
          Effect.mapError(() =>
            failure(
              "folder_missing",
              "The selected Folder is no longer attached to the root Task home.",
              { folderId: input.folderId },
            ),
          ),
        )
        return registration
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : failure(
                "provider_unavailable",
                "Destination Folder registration lookup failed.",
                { folderId: input.folderId, cause },
              ),
        ),
      )

  const registerSpace = (
    actor: OwnerPrincipalRef,
    input: FolderSpaceRegistrationInput,
  ) =>
    Effect.gen(function* () {
      yield* assertSpaceAuthority(actor, input.destinationSpaceId)
      const row = yield* requireFolderRow(input.folderId)
      if (row.status !== "active") {
        return yield* Effect.fail(
          failure("folder_revoked", "A revoked Folder cannot be registered.", {
            folderId: input.folderId,
          }),
        )
      }
      const existingDestinationRegistrations = yield* db
        .select({
          registrationId: outerSpaceCurrentRegistrations.registrationId,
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
            eq(
              outerSpaceCurrentRegistrations.destinationSpaceId,
              input.destinationSpaceId,
            ),
            eq(outerSpaceRegistrationRevisions.family, "folder"),
            eq(outerSpaceRegistrationRevisions.folderId, input.folderId),
            eq(outerSpaceRegistrationRevisions.status, "active"),
          ),
        )
        .limit(2)
        .all()
      if (
        existingDestinationRegistrations.some(
          ({ registrationId }) => registrationId !== input.registrationId,
        )
      ) {
        return yield* Effect.fail(
          failure(
            "folder_authorization_denied",
            "The destination Space already has a different active registration for this Folder.",
            { folderId: input.folderId },
          ),
        )
      }
      const folder = yield* hydrateFolder(row)
      const version =
        folder.family === "materializable_file_tree"
          ? yield* db
              .select({ version: outerSpaceFolderVersions })
              .from(outerSpaceFolderHeads)
              .innerJoin(
                outerSpaceFolderVersions,
                eq(
                  outerSpaceFolderHeads.versionId,
                  outerSpaceFolderVersions.versionId,
                ),
              )
              .where(eq(outerSpaceFolderHeads.folderId, folder.folderId))
              .get()
              .pipe(Effect.map((entry) => entry?.version))
          : null
      if (folder.family === "materializable_file_tree" && !version) {
        return yield* Effect.fail(
          failure(
            "folder_generation_stale",
            "Folder registration requires an available current head.",
            { folderId: folder.folderId },
          ),
        )
      }
      const custody =
        folder.family === "materializable_file_tree"
          ? yield* readyCustody(folder)
          : null
      if (folder.family === "materializable_file_tree" && !custody) {
        return yield* Effect.fail(
          failure(
            "provider_unavailable",
            "Folder custody is not ready for space registration.",
            { folderId: folder.folderId },
          ),
        )
      }
      const preparedProviderId = yield* db
        .select({ providerId: outerFolderProviderPreparations.providerId })
        .from(outerFolderProviderPreparations)
        .where(
          and(
            eq(outerFolderProviderPreparations.folderId, folder.folderId),
            eq(outerFolderProviderPreparations.operation, "registration"),
            inArray(outerFolderProviderPreparations.status, [
              "finalized",
              "completed",
            ]),
          ),
        )
        .orderBy(desc(outerFolderProviderPreparations.updatedAt))
        .get()
      const providerId = custody?.providerId ?? preparedProviderId?.providerId
      if (!providerId) {
        return yield* Effect.fail(
          failure(
            "provider_unavailable",
            "Folder provider identity is unavailable for space registration.",
            { folderId: folder.folderId },
          ),
        )
      }
      const versionRef = version ? parseVersionRef(version) : null
      const descriptorFingerprint = yield* digest({
        descriptorSchemaVersion: folder.descriptorSchemaVersion,
        descriptor: folder.descriptor,
      })
      const approvalReceiptId = `folder-space-approval:${input.registrationId}:1`
      const now = new Date().toISOString()
      const sourceWithoutFingerprint = {
        family: "folder" as const,
        folderFamily: folder.family,
        mentionHandle: input.mentionHandle,
        sourceSpaceId: folder.spaceId,
        folderId: folder.folderId,
        folderGeneration: folder.generation,
        kindId: folder.kindId,
        descriptorSchemaVersion: folder.descriptorSchemaVersion,
        descriptorFingerprint,
        folderVersionId: versionRef?.versionId ?? null,
        custodyId: custody?.custodyId ?? null,
        providerId,
        providerProtocolVersion: folder.providerProtocolVersion,
        providerArtifactFingerprint: folder.providerArtifactFingerprint,
        providerRefFormatVersion: folder.providerRefFormatVersion,
        providerRefDigest: versionRef?.providerRefDigest ?? null,
        providerAttestationDigest:
          versionRef?.providerAttestation.digest ?? null,
        versionPolicy: "head_at_registration" as const,
        grantReceiptId: `folder-space-grant:${input.registrationId}:1`,
        approvalReceiptId,
        expiresAt: null,
        revocationReceiptId: null,
      }
      const registration = decodeFolderSpaceRegistration({
        schemaVersion: SPACE_REGISTRATION_SCHEMA_VERSION,
        registrationId: input.registrationId,
        destination: { spaceId: input.destinationSpaceId },
        custody: { spaceId: folder.spaceId },
        revision: 1,
        visibility: "space",
        status: "active",
        createdAt: now,
        updatedAt: now,
        revokedAt: null,
        source: {
          ...sourceWithoutFingerprint,
          fingerprint: yield* digest(sourceWithoutFingerprint),
        },
      })
      yield* spaceRepository
        .appendRegistration(registration, 0)
        .pipe(
          Effect.mapError((cause) =>
            mapSpaceFailure(cause, "Folder space registration was refused."),
          ),
        )
      const reads = yield* FolderBindingReadsRef
      if (Option.isSome(reads)) {
        reads.value.folderHandles.delete(input.destinationSpaceId)
        reads.value.registeredAt.delete(
          canonicalJson([input.destinationSpaceId, folder.folderId]),
        )
        reads.value.registrations.delete(registration.registrationId)
      }
      yield* recordReceipt(
        receipt({
          receiptId: registration.source.grantReceiptId,
          spaceId: folder.spaceId,
          subject: { kind: "folder", folderId: folder.folderId },
          action: "folder_space_granted",
          actor,
          folder,
          details: {
            registrationId: registration.registrationId,
            registrationRevision: registration.revision,
            destinationSpaceId: registration.destination.spaceId,
            sourceStamp: registration.source,
          },
          occurredAt: now,
        }),
      )
      yield* recordReceipt(
        receipt({
          receiptId: registration.source.approvalReceiptId,
          spaceId: input.destinationSpaceId,
          subject: { kind: "space", spaceId: input.destinationSpaceId },
          action: "folder_space_registered",
          actor,
          folder: null,
          details: {
            registrationId: registration.registrationId,
            registrationRevision: registration.revision,
            sourceSpaceId: registration.source.sourceSpaceId,
            sourceStampFingerprint: registration.source.fingerprint,
          },
          occurredAt: now,
        }),
      )
      return registration
    }).pipe(
      (effect) => withSqliteTransaction(effect, database),
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : failure(
              "provider_unavailable",
              "Folder space registration failed before provider dispatch.",
              { folderId: input.folderId, cause },
            ),
      ),
    )

  const list: SpaceFolderRepositoryApi["list"] = (actor, input) =>
    Effect.gen(function* () {
      yield* assertSpaceAuthority(actor, input.spaceId)
      const rows = yield* db
        .select()
        .from(outerSpaceFolders)
        .where(
          input.includeRevoked
            ? eq(outerSpaceFolders.spaceId, input.spaceId)
            : and(
                eq(outerSpaceFolders.spaceId, input.spaceId),
                eq(outerSpaceFolders.status, "active"),
              ),
        )
        .orderBy(asc(outerSpaceFolders.mentionHandle))
        .all()
        .pipe(
          Effect.mapError((cause) =>
            failure("provider_unavailable", "Folder listing failed.", {
              cause,
            }),
          ),
        )
      const pending = yield* db
        .select({ folderId: outerFolderProviderPreparations.folderId })
        .from(outerFolderProviderPreparations)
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
        .pipe(
          Effect.mapError((cause) =>
            failure(
              "provider_unavailable",
              "Registration state listing failed.",
              {
                cause,
              },
            ),
          ),
        )
      const pendingIds = new Set(pending.map(({ folderId }) => folderId))
      const detached = yield* detachedFromOwnSpace(input.spaceId, rows)
      return yield* Effect.forEach(
        rows.filter(
          ({ folderId }) =>
            !pendingIds.has(folderId) && !detached.has(folderId),
        ),
        hydrateFolder,
        { concurrency: 8 },
      )
    })

  const activeByHandle: SpaceFolderRepositoryApi["activeByHandle"] = (
    actor,
    input,
  ) =>
    Effect.gen(function* () {
      yield* assertSpaceAuthority(actor, input.spaceId)
      const unreadable = (cause: unknown) =>
        failure("provider_unavailable", "Folder lookup failed.", { cause })
      const row = yield* db
        .select()
        .from(outerSpaceFolders)
        .where(
          and(
            eq(outerSpaceFolders.spaceId, input.spaceId),
            eq(outerSpaceFolders.mentionHandle, input.mentionHandle),
            eq(outerSpaceFolders.status, "active"),
          ),
        )
        .get()
        .pipe(Effect.mapError(unreadable))
      if (row === undefined) return null
      const pending = yield* db
        .select({ folderId: outerFolderProviderPreparations.folderId })
        .from(outerFolderProviderPreparations)
        .where(
          and(
            eq(outerFolderProviderPreparations.folderId, row.folderId),
            eq(outerFolderProviderPreparations.operation, "registration"),
            inArray(outerFolderProviderPreparations.status, [
              "finalizing",
              "recovery_required",
            ]),
          ),
        )
        .get()
        .pipe(Effect.mapError(unreadable))
      return pending === undefined ? yield* hydrateFolder(row) : null
    })

  const listAttached: SpaceFolderRepositoryApi["listAttached"] = (
    actor,
    spaceId,
  ) =>
    assertSpaceAuthority(actor, spaceId).pipe(
      Effect.andThen(attachedFolders(spaceId)),
      Effect.map((attached) => attached.map(({ folder }) => folder)),
    )

  const listReceipts: SpaceFolderRepositoryApi["listReceipts"] = (
    actor,
    input,
  ) =>
    Effect.gen(function* () {
      yield* assertSpaceAuthority(actor, input.spaceId)
      const rows = yield* db
        .select()
        .from(outerSpaceFolderReceipts)
        .where(
          and(
            eq(outerSpaceFolderReceipts.spaceId, input.spaceId),
            input.taskRef === undefined
              ? undefined
              : eq(outerSpaceFolderReceipts.taskId, input.taskRef.taskId),
          ),
        )
        .orderBy(
          asc(outerSpaceFolderReceipts.occurredAt),
          asc(outerSpaceFolderReceipts.receiptId),
        )
        .all()
        .pipe(
          Effect.mapError((cause) =>
            failure("provider_unavailable", "Folder receipt query failed.", {
              cause,
            }),
          ),
        )
      const receipts = rows.map(parseReceipt)
      if (input.folderId === undefined) return receipts
      return receipts.filter((receipt) => {
        if (receipt.folderId === input.folderId) return true
        if (!Schema.is(FolderSettlementReceiptDetailsSchema)(receipt.details)) {
          return false
        }
        return receipt.details.items.some(
          (item) => item.folderId === input.folderId,
        )
      })
    })
  return {
    ...scope,
    assertTaskRegistrationsUsable,
    digest,
    mapSpaceFailure,
    currentFolderRegistration,
    assertCurrentRegistrationUsable,
    taskPerson,
    loadRegisteredSourceAuthority,
    loadRegisteredAuthority,
    taskBindingForFolder,
    readProvisionBindings,
    taskBoundAuthority,
    getTaskBoundFolder,
    forwardedFolder,
    getTaskRegisteredFolder,
    requireRegisteredTaskOwner,
    getTaskRegisteredVersion,
    requireSettlementFolder,
    getTaskBoundVersion,
    assertRootOwner,
    versionsWithRelated,
    readAuthoritiesAhead,
    registrationForMention,
    resolveSpaceRegistration,
    registerSpace,
    list,
    activeByHandle,
    listAttached,
    listReceipts,
  }
}

export type RepositoryAuthorityScope = ReturnType<
  typeof makeRepositoryAuthority
>
