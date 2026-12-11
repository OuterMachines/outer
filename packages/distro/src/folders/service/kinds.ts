import {
  type FolderAuthority,
  type FolderLeadBundleRef,
  decodeSpaceFolder,
  decodeSpaceFolderReceipt,
  decodeSpaceFolderVersion,
  SPACE_FOLDER_RECEIPT_SCHEMA_VERSION,
  SPACE_FOLDER_SCHEMA_VERSION,
  SPACE_FOLDER_VERSION_SCHEMA_VERSION,
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import { FOLDER_VERSION_BUNDLE_FILE } from "@outer/services/folder-kind"
import { Cause, Effect, Option, Schema, type Types } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { FileSystem } from "effect/FileSystem"
import { outerFolderLocalMirrors } from "#outer/database/space-folder-schema"
import { openFetchExchangeSpool } from "#outer/folders/fetch-exchange-spool"
import { announceFolderHead } from "#outer/folders/folder-head-changes"
import { readHostedRemotesFromLocalFolder } from "#outer/folders/lead-vcs-bundles"
import { Path } from "effect/Path"
import * as Semaphore from "effect/Semaphore"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  NativeManagedFileTreeKindMetadata,
  ResolvedSpaceFolderRegistrationInputSchema,
} from "#outer/folders/kind-registry"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  runtimeError,
  mapRuntimeFailure,
  folderVersionId,
  spaceFolderId,
  folderCustodyId,
  folderReceiptId,
  providerContext,
  mountGrant,
  assertProviderAttestation,
} from "#outer/folders/service/shared"
import type { PreparedFolderRegistration } from "#outer/folders/repository"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import type { FolderRuntimeContentScope } from "#outer/folders/service/content"

export function makeFolderRuntimeKinds(scope: FolderRuntimeContentScope) {
  return Effect.gen(function* () {
    const {
      input,
      database,
      repository,
      registry,
      fileSystem,
      path,
      workspaceRoot,
      stagingFolder,
      localComputer,
      remoteRelays,
      inSpacePlugins,
      callProvider,
      contentGate,
    } = scope
    const spawner = yield* Effect.serviceOption(
      ChildProcessSpawner.ChildProcessSpawner,
    )

    const custodyRoot = path.join(input.root, "custody")

    const openFetchExchange = openFetchExchangeSpool(stagingFolder).pipe(
      Effect.provideService(FileSystem, fileSystem),
      Effect.provideService(Path, path),
    )

    yield* fileSystem.makeDirectory(workspaceRoot, { recursive: true })

    yield* fileSystem.makeDirectory(custodyRoot, { recursive: true })

    const custodyPath = (folder: SpaceFolder) =>
      path.join(custodyRoot, encodeURIComponent(folder.folderId))

    const workspaceRootForComputer = (computerId: string) =>
      input.computerRoots?.[computerId]
        ? path.join(input.computerRoots[computerId], "workspaces")
        : workspaceRoot

    const resolveFolderKind = (
      folder: SpaceFolder,
      version: SpaceFolderVersion | null = null,
    ) =>
      registry.resolve(folder.kindId).pipe(
        inSpacePlugins(folder.spaceId),
        Effect.filterOrFail(
          (entry) =>
            entry.metadata.family === folder.family &&
            entry.metadata.readableDescriptorSchemaVersions.includes(
              folder.descriptorSchemaVersion,
            ),
          () =>
            runtimeError(
              "descriptor_invalid",
              `Installed Folder provider cannot read descriptor ${folder.descriptorSchemaVersion}.`,
              folder.folderId,
            ),
        ),
        Effect.filterOrFail(
          (entry) =>
            version === null ||
            entry.metadata.readableProviderRefFormatVersions.includes(
              version.ref.providerRefFormatVersion,
            ),
          () =>
            new SpaceFolderError({
              code: "provider_version_incompatible",
              message:
                "Installed Folder provider cannot read the persisted version-reference format.",
              folderId: folder.folderId,
            }),
        ),
      )

    const listKinds: SpaceFolderRuntimeServiceApi["listKinds"] = () =>
      registry.list().pipe(
        Effect.map((entries) => ({
          kinds: entries.map(({ metadata, availability }) => ({
            metadata,
            availability,
          })),
        })),
      )

    const assertFoldersAvailable: SpaceFolderRuntimeServiceApi["assertFoldersAvailable"] =
      (actor, folderIds) =>
        Effect.forEach(
          [...new Set(folderIds)],
          (folderId) =>
            repository
              .get(actor, folderId)
              .pipe(Effect.flatMap((folder) => resolveFolderKind(folder))),
          { concurrency: "unbounded", discard: true },
        )

    const registrationGate = yield* Semaphore.make(1)

    const folderRegistrationGates = makeKeyedPermits()

    const releaseCustodyOf = (folder: SpaceFolder) =>
      fileSystem
        .remove(custodyPath(folder), { recursive: true, force: true })
        .pipe(Effect.ignore)

    const registrationFailure = <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, SpaceFolderError, R> =>
      effect.pipe(
        Effect.catch((cause) =>
          cause instanceof SpaceFolderError
            ? Effect.fail(cause)
            : Effect.fail(
                runtimeError(
                  "provider_unavailable",
                  "Space Folder registration access machinery failed.",
                  undefined,
                  cause,
                ),
              ),
        ),
      )

    const prepareRegistration: SpaceFolderRuntimeServiceApi["prepareRegistration"] =
      (actor, registration, options) =>
        Effect.acquireUseRelease(
          fileSystem.makeTempDirectory({ prefix: "outer-folder-provider-" }),
          (stagingRoot) =>
            Effect.gen(function* () {
              const validated = yield* registry.validateRegistration(
                actor,
                registration,
              )
              const entry = yield* registry.resolve(registration.kindId)
              if (
                options?.source !== undefined &&
                entry.metadata.ownerFolder === undefined
              )
                return yield* runtimeError(
                  "descriptor_invalid",
                  "This Folder kind cannot synchronize a local folder.",
                )
              const resolved = yield* Schema.decodeUnknownEffect(
                ResolvedSpaceFolderRegistrationInputSchema,
                { onExcessProperty: "error" },
              )({
                ...registration,
                descriptor: validated.normalizedDescriptor,
                providerProtocolVersion: entry.metadata.providerProtocolVersion,
                providerArtifactFingerprint:
                  entry.metadata.providerArtifactFingerprint,
                providerRefFormatVersion: validated.providerRefFormatVersion,
                writerPolicy: entry.metadata.writerPolicy,
              }).pipe(
                Effect.mapError((cause) =>
                  runtimeError(
                    "descriptor_invalid",
                    "Validated Folder registration could not be normalized.",
                    undefined,
                    cause,
                  ),
                ),
              )
              if (
                options?.source !== undefined &&
                (options.source.computerId !== localComputer.computerId ||
                  !path.isAbsolute(options.source.path))
              )
                return yield* runtimeError(
                  "descriptor_invalid",
                  "A local Folder source requires an absolute path on the named computer. Submit this change on that computer; the path is not resolved elsewhere.",
                )
              const folderPath =
                options?.source === undefined
                  ? options?.folder
                  : yield* fileSystem.realPath(options.source.path)
              const source =
                options?.source === undefined || folderPath === undefined
                  ? undefined
                  : { computerId: options.source.computerId, path: folderPath }
              const requestedAuthority =
                options?.authority ?? registration.authority
              const hasRemoteDescriptor = Option.isSome(
                Schema.decodeUnknownOption(
                  Schema.Struct({ remote: Schema.String }),
                )(resolved.descriptor),
              )
              const effectiveAuthority: FolderAuthority =
                requestedAuthority !== undefined
                  ? requestedAuthority
                  : options?.role === "space_folder"
                    ? { kind: "lead" }
                    : options?.role === "owner_folder"
                      ? {
                          kind: "computer",
                          computerId: localComputer.computerId,
                        }
                      : hasRemoteDescriptor
                        ? { kind: "remote" }
                        : { kind: "lead" }
              const persistedSource =
                effectiveAuthority.kind === "computer" ? source : undefined
              const initialMirrorPath =
                effectiveAuthority.kind === "lead" && source !== undefined
                  ? source.path
                  : undefined
              const detectedRemotes =
                folderPath !== undefined &&
                resolved.kindId !== NativeManagedFileTreeKindMetadata.kindId &&
                Option.isSome(spawner)
                  ? yield* readHostedRemotesFromLocalFolder(folderPath).pipe(
                      Effect.provideService(
                        ChildProcessSpawner.ChildProcessSpawner,
                        spawner.value,
                      ),
                    )
                  : []
              if (options?.folderId !== undefined) {
                const existing = yield* repository
                  .get(actor, options.folderId)
                  .pipe(
                    Effect.map(Option.some),
                    Effect.catchIf(
                      (cause) => cause.code === "folder_missing",
                      () => Effect.succeed(Option.none<SpaceFolder>()),
                    ),
                  )
                if (Option.isSome(existing)) {
                  const held = existing.value
                  if (
                    held.status !== "active" ||
                    held.spaceId !== resolved.spaceId ||
                    held.family !== resolved.family ||
                    held.kindId !== resolved.kindId ||
                    held.descriptorSchemaVersion !==
                      resolved.descriptorSchemaVersion ||
                    canonicalJson(held.descriptor) !==
                      canonicalJson(resolved.descriptor) ||
                    canonicalJson(held.credentialBinding) !==
                      canonicalJson(resolved.credentialBinding) ||
                    canonicalJson(held.boundaryRequirement) !==
                      canonicalJson(resolved.boundaryRequirement)
                  )
                    return yield* runtimeError(
                      "descriptor_invalid",
                      "The Folder identity already belongs to a different registration.",
                      held.folderId,
                    )
                  const heldSource = yield* repository.source(
                    actor,
                    held.folderId,
                  )
                  if (
                    canonicalJson(heldSource ?? null) !==
                    canonicalJson(persistedSource ?? null)
                  )
                    return yield* runtimeError(
                      "descriptor_invalid",
                      "The Folder identity already belongs to another local source.",
                      held.folderId,
                    )
                  const pending =
                    (yield* repository.listRecoverableRegistrations()).find(
                      (entry) => entry.folder.folderId === held.folderId,
                    )
                  if (pending !== undefined) yield* recoverRegistration(pending)
                  return { kind: "held" as const, folder: held }
                }
              }
              const now = new Date().toISOString()
              const folder = decodeSpaceFolder({
                schemaVersion: SPACE_FOLDER_SCHEMA_VERSION,
                ...resolved,
                folderId: options?.folderId ?? spaceFolderId(),
                status: "active",
                generation: 1,
                registeredBy: options?.author ?? actor,
                registeredAt: now,
                registrationReceiptId: folderReceiptId(),
                revokedAt: null,
                revocationReceiptId: null,
                role: options?.role ?? null,
                authority: effectiveAuthority,
                ...(detectedRemotes.length > 0
                  ? { remotes: detectedRemotes }
                  : {}),
              })

              const registrationReceipt = decodeSpaceFolderReceipt({
                schemaVersion: SPACE_FOLDER_RECEIPT_SCHEMA_VERSION,
                receiptId: folder.registrationReceiptId,
                spaceId: folder.spaceId,
                subject: { kind: "folder", folderId: folder.folderId },
                action: "folder_registered",
                disposition: "completed",
                actor: folder.registeredBy,
                folderId: folder.folderId,
                taskRef: null,
                attemptId: null,
                credentialBinding: folder.credentialBinding,
                details: {
                  family: folder.family,
                  kindId: folder.kindId,
                  mentionHandle: folder.mentionHandle,
                  generation: folder.generation,
                },
                occurredAt: now,
              })
              const custody =
                folder.family === "materializable_file_tree" &&
                folder.kindId !== NativeManagedFileTreeKindMetadata.kindId
                  ? {
                      custodyId: folderCustodyId(folder.folderId),
                      folderId: folder.folderId,
                      kindId: folder.kindId,
                      providerId: entry.metadata.providerId,
                      custodyRoot: custodyPath(folder),
                      status: "preparing" as const,
                      createdAt: now,
                      updatedAt: now,
                    }
                  : null
              let preparationId = `connected-registration:${crypto.randomUUID()}`
              let baselineVersion: SpaceFolderVersion | null = null
              let baselineLeadBundle: FolderLeadBundleRef | undefined =
                undefined

              if (folder.family === "materializable_file_tree") {
                yield* fileSystem.makeDirectory(custodyPath(folder), {
                  recursive: true,
                })
                const versionId = folderVersionId()
                const response = yield* Effect.scoped(
                  Effect.gen(function* () {
                    const opened = yield* remoteRelays.open(folder.spaceId)
                    const prepared = {
                      context: providerContext(folder),
                      custody: mountGrant(custodyPath(folder), "read_write"),
                      staging: mountGrant(stagingRoot, "read_write"),
                      credentialBindingRef: folder.credentialBinding,
                      versionId,
                      folderGeneration: folder.generation,
                      settlementReceiptId: folder.registrationReceiptId,
                      occurredAt: now,
                    }
                    const withFolder =
                      folderPath === undefined
                        ? prepared
                        : {
                            ...prepared,
                            folder: mountGrant(folderPath, "read_only"),
                          }
                    const payload =
                      opened.length === 0
                        ? withFolder
                        : {
                            ...withFolder,
                            remoteRelays: opened.map((relay) => ({
                              origin: relay.origin,
                              url: relay.url,
                            })),
                          }
                    return yield* callProvider({
                      kindId: folder.kindId,
                      spaceId: folder.spaceId,
                      operation: "prepareRegistration",
                      payload,
                    })
                  }),
                ).pipe(
                  Effect.tapError(() => releaseCustodyOf(folder)),
                  Effect.mapError((cause) =>
                    mapRuntimeFailure(
                      cause,
                      "Folder provider registration preparation failed.",
                      folder.folderId,
                    ),
                  ),
                )
                yield* assertProviderAttestation({
                  folder,
                  attestation: response.baseline.attestation,
                })
                preparationId = response.preparationId
                if (
                  effectiveAuthority.kind === "lead" &&
                  folder.kindId !== NativeManagedFileTreeKindMetadata.kindId
                ) {
                  const bundleDir = path.join(stagingRoot, "lead-bundle")
                  yield* fileSystem.makeDirectory(bundleDir, {
                    recursive: true,
                  })
                  yield* callProvider({
                    kindId: folder.kindId,
                    spaceId: folder.spaceId,
                    operation: "exportVersion",
                    payload: {
                      context: providerContext(folder),
                      custody: mountGrant(custodyPath(folder), "read_only"),
                      version: {
                        folderId: folder.folderId,
                        versionId,
                        ordinal: 0,
                        folderGeneration: folder.generation,
                        descriptorSchemaVersion: folder.descriptorSchemaVersion,
                        providerProtocolVersion: folder.providerProtocolVersion,
                        providerArtifactFingerprint:
                          folder.providerArtifactFingerprint,
                        providerRefFormatVersion:
                          folder.providerRefFormatVersion,
                        providerRefDigest: response.baseline.providerRefDigest,
                        providerAttestation: response.baseline.attestation,
                        kindId: folder.kindId,
                        providerRef: response.baseline.providerRef,
                      },
                      held: null,
                      output: mountGrant(bundleDir, "read_write"),
                    },
                  }).pipe(
                    Effect.tapError(() => releaseCustodyOf(folder)),
                    Effect.mapError((cause) =>
                      mapRuntimeFailure(
                        cause,
                        "Could not export initial Synced version bundle for the Lead.",
                        folder.folderId,
                      ),
                    ),
                  )
                  const imported = yield* input.content
                    .importFile(
                      path.join(bundleDir, FOLDER_VERSION_BUNDLE_FILE),
                    )
                    .pipe(
                      Effect.tapError(() => releaseCustodyOf(folder)),
                      Effect.mapError((cause) =>
                        mapRuntimeFailure(
                          cause,
                          "Could not store initial Synced version bundle.",
                          folder.folderId,
                        ),
                      ),
                    )
                  baselineLeadBundle = {
                    address: imported.contentDigest,
                    byteLength: imported.byteLength,
                    kind: "snapshot",
                    baseVersionId: null,
                    snapshotVersionId: versionId,
                    chainDepth: 0,
                  }
                }
                baselineVersion = decodeSpaceFolderVersion({
                  schemaVersion: SPACE_FOLDER_VERSION_SCHEMA_VERSION,
                  ref: {
                    folderId: folder.folderId,
                    versionId,
                    ordinal: 0,
                    folderGeneration: folder.generation,
                    descriptorSchemaVersion: folder.descriptorSchemaVersion,
                    providerProtocolVersion: folder.providerProtocolVersion,
                    providerArtifactFingerprint:
                      folder.providerArtifactFingerprint,
                    providerRefFormatVersion: folder.providerRefFormatVersion,
                    providerRefDigest: response.baseline.providerRefDigest,
                    providerAttestation: response.baseline.attestation,
                    kindId: folder.kindId,
                    providerRef: response.baseline.providerRef,
                  },
                  state: "committed_pending_finalize",
                  parentVersionRef: null,
                  producerTaskRef: null,
                  settlementReceiptId: folder.registrationReceiptId,
                  restoredFromVersionRef: null,
                  createdAt: now,
                })
              }

              const registrationPayload: Types.Mutable<PreparedFolderRegistration> =
                {
                  folder,
                  role: options?.role ?? null,
                  custody,
                  baselineVersion,
                  receipt: registrationReceipt,
                  preparation: {
                    preparationId,
                    providerId: entry.metadata.providerId,
                    payload: {
                      versionId: baselineVersion?.ref.versionId ?? null,
                    },
                  },
                }
              if (persistedSource !== undefined)
                registrationPayload.source = persistedSource
              if (baselineLeadBundle !== undefined)
                registrationPayload.baselineLeadBundle = baselineLeadBundle
              return initialMirrorPath === undefined
                ? {
                    kind: "prepared" as const,
                    registration: registrationPayload,
                  }
                : {
                    kind: "prepared" as const,
                    initialMirrorPath,
                    registration: registrationPayload,
                  }
            }).pipe(registrationFailure),
          (stagingRoot) =>
            fileSystem
              .remove(stagingRoot, { recursive: true, force: true })
              .pipe(Effect.ignore),
        ).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.mapError((cause) =>
            mapRuntimeFailure(
              cause,
              "Space Folder registration access machinery failed.",
            ),
          ),
        )

    const commitRegistration: SpaceFolderRuntimeServiceApi["commitRegistration"] =
      (actor, prepared) => {
        if (prepared.kind === "held") return Effect.succeed(prepared.folder)
        const { folder, baselineVersion } = prepared.registration
        const { preparationId } = prepared.registration.preparation
        return Effect.gen(function* () {
          yield* repository
            .commitPreparedRegistration(actor, prepared.registration)
            .pipe(Semaphore.withPermit(registrationGate))
          return yield* Effect.gen(function* () {
            if (
              folder.family === "materializable_file_tree" &&
              baselineVersion !== null
            ) {
              yield* callProvider({
                kindId: folder.kindId,
                spaceId: folder.spaceId,
                operation: "finalizeRegistration",
                payload: {
                  context: providerContext(folder),
                  custody: mountGrant(custodyPath(folder), "read_write"),
                  preparationId,
                  versionId: baselineVersion.ref.versionId,
                },
              }).pipe(
                Effect.filterOrFail(
                  (result) => result.finalized,
                  () =>
                    runtimeError(
                      "provider_finalization_required",
                      "Folder provider did not finalize registration.",
                      folder.folderId,
                    ),
                ),
              )
            }
            const finalized = yield* repository.finalizePreparedRegistration(
              folder.folderId,
              preparationId,
            )
            if (prepared.initialMirrorPath !== undefined) {
              const mirroredAt = new Date().toISOString()
              const decodedInitialRef = Schema.decodeUnknownOption(
                Schema.Struct({
                  folderCommitSha: Schema.optional(Schema.String),
                  commitSha: Schema.optional(Schema.String),
                  commitId: Schema.optional(Schema.String),
                }),
              )(baselineVersion?.ref.providerRef)
              const candidateDigest = Option.isSome(decodedInitialRef)
                ? (decodedInitialRef.value.folderCommitSha ??
                  decodedInitialRef.value.commitSha ??
                  decodedInitialRef.value.commitId ??
                  null)
                : null
              const initialDigest =
                candidateDigest !== null &&
                /^[0-9a-f]{40}$/u.test(candidateDigest)
                  ? candidateDigest
                  : null
              yield* database.db
                .insert(outerFolderLocalMirrors)
                .values({
                  folderId: folder.folderId,
                  localPath: prepared.initialMirrorPath,
                  syncPolicy: "auto",
                  vcsDivergencePolicy: "smart_rebase",
                  lastSyncedVersionId: baselineVersion?.ref.versionId ?? null,
                  lastSyncedTreeDigest: initialDigest,
                  lastSyncedAt: mirroredAt,
                  syncState: "in_sync",
                  stateDetail: null,
                  conflictPathsJson: "[]",
                  sentinelId: null,
                  missingSince: null,
                  createdAt: mirroredAt,
                  updatedAt: mirroredAt,
                })
                .onConflictDoNothing()
                .run()
                .pipe(Effect.ignore)
              yield* announceFolderHead(database, {
                folderId: folder.folderId,
                spaceId: folder.spaceId,
                versionId: baselineVersion?.ref.versionId ?? "",
                parentVersionId: null,
                admittedByComputerId: localComputer.computerId,
              })
            }
            return finalized
          }).pipe(
            Effect.tapError(() =>
              repository
                .abandonPreparedRegistration(actor, {
                  folder,
                  preparationId,
                })
                .pipe(
                  Effect.catchCause((cause) =>
                    Cause.hasInterruptsOnly(cause)
                      ? Effect.interrupt
                      : Effect.logWarning(
                          "A registration that did not finish could not be revoked.",
                          { folderId: folder.folderId, cause },
                        ),
                  ),
                ),
            ),
          )
        }).pipe(
          Effect.tapError(() => releaseCustodyOf(folder)),
          registrationFailure,
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.mapError((cause) =>
            mapRuntimeFailure(
              cause,
              "Space Folder registration access machinery failed.",
            ),
          ),
        )
      }

    const discardRegistration: SpaceFolderRuntimeServiceApi["discardRegistration"] =
      (prepared) =>
        prepared.kind === "held"
          ? Effect.void
          : releaseCustodyOf(prepared.registration.folder)

    const register: SpaceFolderRuntimeServiceApi["register"] = (
      actor,
      registration,
      options,
    ) =>
      prepareRegistration(actor, registration, options).pipe(
        Effect.flatMap((prepared) => commitRegistration(actor, prepared)),
        (registering) =>
          options?.folderId === undefined
            ? registering
            : folderRegistrationGates.withPermit(options.folderId, registering),
        contentGate.writing,
      )

    const inspectFolder: SpaceFolderRuntimeServiceApi["inspectFolder"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const entry = yield* registry.resolve(input.kindId)
        if (entry.metadata.ownerFolder === undefined)
          return yield* runtimeError(
            "descriptor_invalid",
            "This Folder kind cannot synchronize a local folder.",
          )
        if (
          input.source.computerId !== localComputer.computerId ||
          !path.isAbsolute(input.source.path)
        )
          return yield* runtimeError(
            "descriptor_invalid",
            "A local Folder source requires an absolute path on the named computer. Submit this change on that computer; the path is not resolved elsewhere.",
          )
        const folderPath = yield* fileSystem.realPath(input.source.path)
        const inspected = yield* callProvider({
          kindId: input.kindId,
          spaceId: input.spaceId,
          operation: "inspectFolder",
          payload: {
            kindId: input.kindId,
            folder: mountGrant(folderPath, "read_only"),
          },
        })
        if (inspected.descriptor === null)
          return yield* runtimeError(
            "descriptor_invalid",
            `${entry.metadata.displayName} cannot hold this folder; choose the type that matches what the folder holds.`,
          )
        return inspected.descriptor
      }).pipe(
        Effect.mapError((cause) =>
          mapRuntimeFailure(cause, "The folder could not be read."),
        ),
      )

    const recoverRegistration = (pending: {
      readonly folder: SpaceFolder
      readonly baselineVersion: SpaceFolderVersion | null
      readonly preparationId: string
    }) =>
      contentGate.writing(
        Effect.gen(function* () {
          if (
            pending.folder.family === "materializable_file_tree" &&
            pending.baselineVersion !== null
          ) {
            yield* callProvider({
              kindId: pending.folder.kindId,
              spaceId: pending.folder.spaceId,
              operation: "finalizeRegistration",
              payload: {
                context: providerContext(pending.folder),
                custody: mountGrant(custodyPath(pending.folder), "read_write"),
                preparationId: pending.preparationId,
                versionId: pending.baselineVersion.ref.versionId,
              },
            }).pipe(
              Effect.filterOrFail(
                (response) => response.finalized,
                () =>
                  runtimeError(
                    "provider_finalization_required",
                    "Folder registration recovery remains incomplete.",
                    pending.folder.folderId,
                  ),
              ),
            )
          }
          yield* repository.finalizePreparedRegistration(
            pending.folder.folderId,
            pending.preparationId,
          )
        }),
      )
    return {
      ...scope,
      custodyRoot,
      openFetchExchange,
      custodyPath,
      workspaceRootForComputer,
      resolveFolderKind,
      listKinds,
      assertFoldersAvailable,
      registrationGate,
      folderRegistrationGates,
      register,
      prepareRegistration,
      commitRegistration,
      discardRegistration,
      inspectFolder,
      recoverRegistration,
    }
  })
}

export type FolderRuntimeKindsScope = Effect.Success<
  ReturnType<typeof makeFolderRuntimeKinds>
>
