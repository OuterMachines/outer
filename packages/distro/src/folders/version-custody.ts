import type { ObjectStoreError } from "@outer/services/object-store"
import {
  type FolderLeadBundleRef,
  SpaceFolderError,
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
  type SpaceFolder,
  type SpaceFolderVersion,
  type SpaceFolderVersionId,
} from "@outer/gate/contracts/space-folders"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { planNextLeadBundle } from "#outer/folders/lead-vcs-bundles"
import type {
  FolderContentRef,
  FolderContentStore,
} from "@outer/services/folder-content"
import { FOLDER_VERSION_BUNDLE_FILE } from "@outer/services/folder-kind"
import { Deferred, Effect, Option, Schema, type Scope, Semaphore } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { FolderKindRegistryApi } from "#outer/folders/kind-registry"
import type { FolderProviderContext } from "#outer/folders/service/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { isSealedVersion } from "#outer/folders/task-version-changes"
import type { FolderContentSources } from "#outer/folders/folder-content-sources"

const PREPARED_BUNDLE_FOLDERS = 64

export type FolderVersionCustodyRequest = {
  readonly folderId: string
  readonly versionId: string
}

function custodyError(message: string, folderId?: string, cause?: unknown) {
  const error = { code: "provider_unavailable" as const, message, cause }
  return folderId === undefined
    ? new SpaceFolderError(error)
    : new SpaceFolderError({
        ...error,
        folderId: Schema.decodeUnknownSync(SpaceFolderIdSchema)(folderId),
      })
}

export function makeVersionCustody(deps: {
  readonly repository: SpaceFolderRepositoryApi
  readonly resolveKind: (
    folder: SpaceFolder,
  ) => ReturnType<FolderKindRegistryApi["resolve"]>
  readonly callProvider: FolderKindRegistryApi["call"]
  readonly custodyPath: (folder: SpaceFolder) => string
  readonly custodyId: (folder: SpaceFolder) => string
  readonly mountGrant: (
    path: string,
    access: "read_only" | "read_write",
  ) => {
    readonly grantId: string
    readonly mountPath: string
    readonly access: "read_only" | "read_write"
  }
  readonly providerContext: (folder: SpaceFolder) => FolderProviderContext
  readonly database?: SqliteGatewayDatabaseService
  readonly leadContent?: FolderContentStore
  readonly bundles: FolderContentStore
  readonly collectBundles: (
    live: ReadonlyArray<string>,
  ) => Effect.Effect<void, ObjectStoreError>
  readonly sources: FolderContentSources["Service"] | null
  readonly background: Scope.Scope
  readonly arrived: (
    request: FolderVersionCustodyRequest,
  ) => Effect.Effect<void>
  readonly fileSystem: FileSystem
  readonly path: Path
}) {
  const { repository } = deps
  const resolve = (request: FolderVersionCustodyRequest) =>
    Effect.gen(function* () {
      const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
        request.folderId,
      )
      const versionId = yield* Schema.decodeUnknownEffect(
        SpaceFolderVersionIdSchema,
      )(request.versionId)
      const actor = yield* repository.ownerForFolder(folderId)
      const folder = yield* repository.get(actor, folderId)
      const version = yield* repository.getVersion(actor, versionId)
      if (
        folder.status !== "active" ||
        version.ref.folderId !== folder.folderId
      )
        return yield* Effect.fail(
          custodyError(
            "Only a version of an active Folder is carried between computers.",
            folder.folderId,
          ),
        )
      return { actor, folder, version }
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : custodyError(
              "The Folder version named for custody is not exact.",
              request.folderId,
              cause,
            ),
      ),
    )
  const scratch = Effect.acquireRelease(
    deps.fileSystem
      .makeTempDirectory({ prefix: "outer-folder-bundle-" })
      .pipe(
        Effect.mapError((cause) =>
          custodyError(
            "A directory for the version bundle could not be made.",
            undefined,
            cause,
          ),
        ),
      ),
    (directory) =>
      deps.fileSystem
        .remove(directory, { recursive: true, force: true })
        .pipe(Effect.ignore),
  )
  const importCall = (
    folder: SpaceFolder,
    version: Effect.Success<ReturnType<typeof resolve>>["version"],
    bundle: string | null,
  ) =>
    deps
      .callProvider({
        kindId: folder.kindId,
        spaceId: folder.spaceId,
        operation: "importVersion",
        payload: {
          context: deps.providerContext(folder),
          custody: deps.mountGrant(deps.custodyPath(folder), "read_write"),
          version: version.ref,
          bundle: bundle === null ? null : deps.mountGrant(bundle, "read_only"),
        },
      })
      .pipe(
        Effect.map((response) => response.outcome),
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : custodyError(
                "The Folder provider did not answer for its custody.",
                folder.folderId,
                cause,
              ),
        ),
      )

  const adopt = (folder: SpaceFolder) =>
    deps.resolveKind(folder).pipe(
      Effect.flatMap((entry) =>
        repository.adoptReplicaCustody({
          custodyId: deps.custodyId(folder),
          folder,
          providerId: entry.metadata.providerId,
          custodyRoot: deps.custodyPath(folder),
        }),
      ),
    )

  const bundleLock = Semaphore.makeUnsafe(1)
  const prepared = new Map<
    string,
    {
      readonly versionId: string
      readonly byHeld: Map<string, FolderContentRef>
    }
  >()
  const importing = new Map<string, number>()
  const collectBundles = bundleLock.withPermits(1)(
    Effect.suspend(() =>
      deps.collectBundles([
        ...new Set([
          ...[...prepared.values()].flatMap((entry) =>
            [...entry.byHeld.values()].map((bundle) => bundle.contentDigest),
          ),
          ...importing.keys(),
        ]),
      ]),
    ).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "Superseded Folder version bundles could not be collected; the next bundle collects them.",
          cause,
        ),
      ),
    ),
  )
  const preparedKey = (request: FolderVersionCustodyRequest) =>
    isSealedVersion(request.versionId) ? request.versionId : request.folderId
  const preparedFor = (request: FolderVersionCustodyRequest) => {
    const entry = prepared.get(preparedKey(request))
    return entry?.versionId === request.versionId ? entry : undefined
  }
  const servedVersionId = (request: FolderVersionCustodyRequest) =>
    Effect.gen(function* () {
      const newest = prepared.get(preparedKey(request))?.versionId
      if (newest === undefined || newest === request.versionId)
        return request.versionId
      const actor = yield* repository.ownerForFolder(
        yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
          request.folderId,
        ),
      )
      let cursor = (yield* repository.getVersion(
        actor,
        yield* Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(newest),
      )).parentVersionRef
      while (cursor !== null) {
        if (cursor.versionId === request.versionId) return newest
        cursor = (yield* repository.getVersion(actor, cursor.versionId))
          .parentVersionRef
      }
      return request.versionId
    }).pipe(
      Effect.mapError((cause) =>
        custodyError(
          "The prepared versions of the Folder could not be read.",
          request.folderId,
          cause,
        ),
      ),
    )
  const preparedBundles = (request: FolderVersionCustodyRequest) =>
    servedVersionId(request).pipe(
      Effect.map((versionId) => [
        ...(preparedFor({ ...request, versionId })?.byHeld.values() ?? []),
      ]),
    )
  const keepPrepared = (
    request: FolderVersionCustodyRequest & {
      readonly heldVersionId: string | null
    },
    bundlePath: string,
  ) =>
    bundleLock.withPermits(1)(
      Effect.gen(function* () {
        const bundle = yield* deps.bundles.importFile(bundlePath)
        const current = preparedFor(request)
        const superseded =
          current === undefined && prepared.has(preparedKey(request))
        const entry = current ?? {
          versionId: request.versionId,
          byHeld: new Map<string, FolderContentRef>(),
        }
        entry.byHeld.set(request.heldVersionId ?? "", bundle)
        prepared.delete(preparedKey(request))
        prepared.set(preparedKey(request), entry)
        let evicted = false
        while (prepared.size > PREPARED_BUNDLE_FOLDERS) {
          const oldest = prepared.keys().next().value
          if (oldest === undefined) break
          prepared.delete(oldest)
          evicted = true
        }
        return { bundle, collect: superseded || evicted }
      }),
    )
  const holdImport = (contentDigest: string) =>
    bundleLock.withPermits(1)(
      Effect.sync(() => {
        importing.set(contentDigest, (importing.get(contentDigest) ?? 0) + 1)
      }),
    )
  const releaseImports = (digests: ReadonlyArray<string>) =>
    Effect.sync(() => {
      for (const contentDigest of digests) {
        const count = (importing.get(contentDigest) ?? 0) - 1
        if (count > 0) importing.set(contentDigest, count)
        else importing.delete(contentDigest)
      }
    }).pipe(Effect.andThen(collectBundles))

  const held = new Set<string>()
  const heldKey = (request: FolderVersionCustodyRequest) =>
    `${request.folderId}\u0000${request.versionId}`
  const holdHere = (request: FolderVersionCustodyRequest) =>
    Effect.suspend(() => {
      if (held.has(heldKey(request))) return Effect.void
      held.add(heldKey(request))
      return deps.arrived(request)
    })

  const versionCustody = (request: FolderVersionCustodyRequest) =>
    Effect.gen(function* () {
      if (held.has(heldKey(request))) return "held" as const
      const { folder, version } = yield* resolve(request)
      const outcome = yield* importCall(folder, version, null)
      if (outcome === "held") {
        yield* adopt(folder)
        yield* holdHere(request)
      }
      return outcome
    })

  const exportVersionBundle = (
    requested: FolderVersionCustodyRequest & {
      readonly heldVersionId: string | null
    },
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const request = {
          ...requested,
          versionId: yield* servedVersionId(requested),
        }
        const { actor, folder, version } = yield* resolve(request)
        const reusable = preparedFor(request)?.byHeld.get(
          request.heldVersionId ?? "",
        )
        if (
          reusable !== undefined &&
          (yield* deps.bundles
            .has(reusable.contentDigest)
            .pipe(Effect.orElseSucceed(() => false)))
        )
          return reusable
        const held =
          request.heldVersionId === null
            ? null
            : yield* repository.getVersion(
                actor,
                yield* Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(
                  request.heldVersionId,
                ).pipe(
                  Effect.mapError((cause) =>
                    custodyError(
                      "The held version is not an exact version id.",
                      folder.folderId,
                      cause,
                    ),
                  ),
                ),
              )
        if (held !== null && held.ref.folderId !== folder.folderId)
          return yield* Effect.fail(
            custodyError(
              "The held version belongs to another Folder.",
              folder.folderId,
            ),
          )
        const output = yield* scratch
        yield* deps
          .callProvider({
            kindId: folder.kindId,
            spaceId: folder.spaceId,
            operation: "exportVersion",
            payload: {
              context: deps.providerContext(folder),
              custody: deps.mountGrant(deps.custodyPath(folder), "read_only"),
              version: version.ref,
              held: held?.ref ?? null,
              output: deps.mountGrant(output, "read_write"),
            },
          })
          .pipe(
            Effect.mapError((cause) =>
              cause instanceof SpaceFolderError
                ? cause
                : custodyError(
                    "The Folder provider could not bundle the version.",
                    folder.folderId,
                    cause,
                  ),
            ),
          )
        const kept = yield* keepPrepared(
          request,
          deps.path.join(output, FOLDER_VERSION_BUNDLE_FILE),
        ).pipe(
          Effect.mapError((cause) =>
            custodyError(
              "The version bundle could not be stored.",
              folder.folderId,
              cause,
            ),
          ),
        )
        if (kept.collect) yield* collectBundles
        return kept.bundle
      }),
    )

  const importVersionBundle = (
    request: FolderVersionCustodyRequest & {
      readonly contentDigest: string
      readonly byteLength: number
    },
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { folder, version } = yield* resolve(request)
        const bundle = yield* scratch
        yield* deps.bundles
          .exportFile({
            contentDigest: request.contentDigest,
            byteLength: request.byteLength,
            targetPath: deps.path.join(bundle, FOLDER_VERSION_BUNDLE_FILE),
          })
          .pipe(
            Effect.mapError((cause) =>
              custodyError(
                "The version bundle is not held on this computer.",
                folder.folderId,
                cause,
              ),
            ),
          )
        const outcome = yield* importCall(folder, version, bundle)
        if (outcome !== "held")
          return yield* Effect.fail(
            custodyError(
              "The version bundle did not give this computer the version.",
              folder.folderId,
            ),
          )
        yield* adopt(folder)
        yield* holdHere(request)
        return yield* Effect.void
      }),
    )

  const exportLeadBundle = (input: {
    readonly folder: SpaceFolder
    readonly version: SpaceFolderVersion
    readonly parentVersionId: SpaceFolderVersionId | null
    readonly forceSnapshot?: boolean
  }): Effect.Effect<FolderLeadBundleRef, SpaceFolderError> =>
    Effect.scoped(
      Effect.gen(function* () {
        if (deps.leadContent === undefined)
          return yield* Effect.fail(
            custodyError(
              "Lead content store is unavailable for VCS bundle export.",
              input.folder.folderId,
            ),
          )
        const plan =
          input.forceSnapshot === true || deps.database === undefined
            ? ({
                kind: "snapshot",
                baseVersionId: null,
                snapshotVersionId: null,
                chainDepth: 0,
              } as const)
            : yield* planNextLeadBundle(deps.database, {
                folderId: input.folder.folderId,
                parentVersionId: input.parentVersionId,
              })
        const held =
          plan.kind === "delta"
            ? yield* repository.ownerForFolder(input.folder.folderId).pipe(
                Effect.flatMap((actor) =>
                  repository.getVersion(actor, plan.baseVersionId),
                ),
                Effect.option,
              )
            : Option.none<SpaceFolderVersion>()
        const effectivePlan =
          plan.kind === "delta" && Option.isSome(held)
            ? plan
            : ({
                kind: "snapshot",
                baseVersionId: null,
                snapshotVersionId: null,
                chainDepth: 0,
              } as const)
        const output = yield* scratch
        yield* deps
          .callProvider({
            kindId: input.folder.kindId,
            spaceId: input.folder.spaceId,
            operation: "exportVersion",
            payload: {
              context: deps.providerContext(input.folder),
              custody: deps.mountGrant(
                deps.custodyPath(input.folder),
                "read_only",
              ),
              version: input.version.ref,
              held:
                effectivePlan.kind === "delta" && Option.isSome(held)
                  ? held.value.ref
                  : null,
              output: deps.mountGrant(output, "read_write"),
            },
          })
          .pipe(
            Effect.mapError((cause) =>
              cause instanceof SpaceFolderError
                ? cause
                : custodyError(
                    "The Folder provider could not bundle the version for the Lead.",
                    input.folder.folderId,
                    cause,
                  ),
            ),
          )
        const imported = yield* deps.leadContent
          .importFile(deps.path.join(output, FOLDER_VERSION_BUNDLE_FILE))
          .pipe(
            Effect.mapError((cause) =>
              custodyError(
                "The Lead version bundle could not be stored.",
                input.folder.folderId,
                cause,
              ),
            ),
          )
        return {
          address: imported.contentDigest,
          byteLength: imported.byteLength,
          kind: effectivePlan.kind,
          baseVersionId:
            effectivePlan.kind === "delta" ? effectivePlan.baseVersionId : null,
          snapshotVersionId:
            effectivePlan.kind === "delta"
              ? effectivePlan.snapshotVersionId
              : input.version.ref.versionId,
          chainDepth: effectivePlan.chainDepth,
        } satisfies FolderLeadBundleRef
      }),
    )

  const copying = new Map<string, Deferred.Deferred<void, SpaceFolderError>>()
  const folderCopies = makeKeyedPermits()
  const custodyOf = (
    request: FolderVersionCustodyRequest & {
      readonly spaceId: string
      readonly preferPairId: string | null
    },
    madeElsewhere: boolean,
  ) =>
    Effect.gen(function* () {
      if (held.has(heldKey(request))) return yield* Effect.void
      const done = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const known = copying.get(heldKey(request))
          if (known !== undefined) return known
          const created = yield* Deferred.make<void, SpaceFolderError>()
          copying.set(heldKey(request), created)
          yield* folderCopies
            .withPermit(
              request.folderId,
              copyVersionHere(request, madeElsewhere),
            )
            .pipe(
              Effect.exit,
              Effect.tap((outcome) =>
                Effect.sync(() => copying.delete(heldKey(request))).pipe(
                  Effect.andThen(Deferred.done(created, outcome)),
                ),
              ),
              Effect.forkIn(deps.background),
            )
          return created
        }),
      )
      return yield* Deferred.await(done)
    })
  const copyVersionHere = (
    request: FolderVersionCustodyRequest & {
      readonly spaceId: string
      readonly preferPairId: string | null
    },
    madeElsewhere: boolean,
  ) =>
    Effect.gen(function* () {
      if (!madeElsewhere && (yield* versionCustody(request)) === "held")
        return yield* Effect.void
      const { actor, version } = yield* resolve(request)
      let cursor = madeElsewhere ? version.parentVersionRef : null
      let heldVersionId: string | null = null
      while (cursor !== null && heldVersionId === null) {
        if (
          held.has(
            heldKey({
              folderId: request.folderId,
              versionId: cursor.versionId,
            }),
          )
        )
          heldVersionId = cursor.versionId
        else
          cursor = (yield* repository.getVersion(actor, cursor.versionId))
            .parentVersionRef
      }
      if (
        madeElsewhere &&
        heldVersionId === null &&
        (yield* versionCustody(request)) === "held"
      )
        return yield* Effect.void
      cursor = heldVersionId === null ? version.parentVersionRef : null
      while (cursor !== null) {
        if (
          (yield* versionCustody({
            folderId: request.folderId,
            versionId: cursor.versionId,
          })) === "held"
        ) {
          heldVersionId = cursor.versionId
          break
        }
        cursor = (yield* repository.getVersion(actor, cursor.versionId))
          .parentVersionRef
      }
      if (deps.sources === null)
        return yield* Effect.fail(
          custodyError(
            "No paired computer can bring this Folder version here.",
            request.folderId,
          ),
        )
      const sources = deps.sources
      const holds: Array<string> = []
      const hold = (contentDigest: string) =>
        holdImport(contentDigest).pipe(
          Effect.tap(() => Effect.sync(() => holds.push(contentDigest))),
        )
      yield* Effect.gen(function* () {
        if (sources.bundleChain !== undefined) {
          const leadStore = deps.leadContent ?? deps.bundles
          const chain = yield* sources
            .bundleChain({
              spaceId: request.spaceId,
              folderId: request.folderId,
              versionId: request.versionId,
              heldVersionId,
              preferPairId: request.preferPairId,
              into: {
                has: (contentDigest) =>
                  hold(contentDigest).pipe(
                    Effect.andThen(leadStore.has(contentDigest)),
                    Effect.flatMap((inLead) =>
                      inLead
                        ? Effect.succeed(true)
                        : deps.bundles.has(contentDigest),
                    ),
                  ),
                receive: (expected) => leadStore.receive(expected),
                receiveWhole: (objects) => leadStore.receiveWhole(objects),
              },
            })
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isSome(chain)) {
            for (const step of chain.value) {
              const { folder: stepFolder, version: stepVersion } =
                yield* resolve({
                  folderId: request.folderId,
                  versionId: step.versionId,
                })
              yield* Effect.scoped(
                Effect.gen(function* () {
                  const bundleDir = yield* scratch
                  const inLead = yield* leadStore
                    .has(step.contentDigest)
                    .pipe(Effect.orElseSucceed(() => false))
                  const sourceStore = inLead ? leadStore : deps.bundles
                  yield* sourceStore
                    .exportFile({
                      contentDigest: step.contentDigest,
                      byteLength: step.byteLength,
                      targetPath: deps.path.join(
                        bundleDir,
                        FOLDER_VERSION_BUNDLE_FILE,
                      ),
                    })
                    .pipe(
                      Effect.mapError((cause) =>
                        custodyError(
                          "A Lead version bundle could not be exported from store.",
                          stepFolder.folderId,
                          cause,
                        ),
                      ),
                    )
                  const outcome = yield* importCall(
                    stepFolder,
                    stepVersion,
                    bundleDir,
                  )
                  if (outcome !== "held")
                    return yield* Effect.fail(
                      custodyError(
                        "A Lead version bundle did not give this computer its version.",
                        stepFolder.folderId,
                      ),
                    )
                  return undefined
                }),
              )
              yield* adopt(stepFolder)
              yield* holdHere({
                folderId: request.folderId,
                versionId: step.versionId,
              })
            }
            if ((yield* versionCustody(request)) === "held") return
          }
        }
        const bundle = yield* sources.bundle({
          spaceId: request.spaceId,
          folderId: request.folderId,
          versionId: request.versionId,
          heldVersionId,
          preferPairId: request.preferPairId,
          into: {
            has: (contentDigest) =>
              hold(contentDigest).pipe(
                Effect.andThen(deps.bundles.has(contentDigest)),
              ),
            receive: (expected) =>
              hold(expected.contentDigest).pipe(
                Effect.andThen(deps.bundles.receive(expected)),
              ),
            receiveWhole: (objects) =>
              Effect.forEach(objects, (object) => hold(object.contentDigest), {
                discard: true,
              }).pipe(Effect.andThen(deps.bundles.receiveWhole(objects))),
          },
        })
        yield* importVersionBundle({ ...request, ...bundle })
      }).pipe(Effect.ensuring(Effect.suspend(() => releaseImports(holds))))
      return yield* Effect.void
    })

  const holdsVersion = (request: FolderVersionCustodyRequest) =>
    Effect.sync(() => held.has(heldKey(request)))

  const versionHeldHere = (request: FolderVersionCustodyRequest) =>
    versionCustody(request).pipe(Effect.map((outcome) => outcome === "held"))

  return {
    exportVersionBundle,
    exportLeadBundle,
    ensureVersionCustody: (
      request: FolderVersionCustodyRequest & {
        readonly spaceId: string
        readonly preferPairId: string | null
      },
    ) => custodyOf(request, false),
    bringVersionCustody: (
      request: FolderVersionCustodyRequest & {
        readonly spaceId: string
        readonly preferPairId: string | null
      },
    ) => custodyOf(request, true),
    holdsVersion,
    versionHeldHere,
    preparedBundles,
  }
}
