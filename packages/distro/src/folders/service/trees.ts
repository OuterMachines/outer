import { manifestAddressOf } from "#outer/folders/space-folder-files"
import {
  INSTANCE_TASK_FOLDERS,
  TASK_ACCOUNT_VIEW_RECORD,
  TASK_PRIVATE_FOLDERS,
  taskPrivateStoresRoot,
  type TaskFolderLink,
} from "#outer/folders/copy-on-edit/task-folder"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  type SpaceFolder,
  SpaceFolderError,
  SpaceFolderIdSchema,
  SpaceFolderSpaceIdSchema,
  type SpaceFolderVersion,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { Cause, Deferred, Effect, Option, Ref, Schema } from "effect"
import {
  arrivalWaitLeft,
  beyondArrivalDeadline,
} from "#outer/folders/folder-arrival-deadline"
import { FileSystem } from "effect/FileSystem"
import {
  isStagingFolderName,
  moveIntoPlace,
} from "#outer/folders/staging-folders"
import {
  newTreePlace,
  placedTree,
  publishTree,
  TREES_FOLDER,
} from "#outer/folders/version-tree-collection"
import { Path } from "effect/Path"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  currentTreeRoot,
  currentTreesRoot,
  removeSealedTree,
  sealTree as sealedTree,
} from "#outer/folders/current-tree-files"
import {
  CURRENT_TREE_ORDINAL_WIDTH,
  runtimeError,
  mapRuntimeFailure,
  providerContext,
  mountGrant,
} from "#outer/folders/service/shared"
import type {
  SpaceFolderTree,
  SpaceFolderRuntimeServiceApi,
} from "#outer/folders/service"
import type { FolderRuntimeRecoveryScope } from "#outer/folders/service/recovery"

const FOLDER_READ_WAIT = "5 seconds"

export function makeFolderRuntimeTrees(scope: FolderRuntimeRecoveryScope) {
  return Effect.gen(function* () {
    const {
      input,
      digestCrypto,
      repository,
      fileSystem,
      path,
      background,
      stagingFolder,
      localComputer,
      folderMergePlumbing,
      completeTrees,
      ensureManifestContent,
      decodeNativeRef,
      callProvider,
      custodyPath,
      holdNativeViews,
      workspaceRootForComputer,
      taskFolders,
      taskAccountBasePath,
      versionCustody,
    } = scope

    const currentTreeGates = makeKeyedPermits()

    const currentTreeEntry = (version: SpaceFolderVersion) =>
      `${String(version.ref.ordinal).padStart(CURRENT_TREE_ORDINAL_WIDTH, "0")}-${encodeURIComponent(version.ref.versionId)}`

    const sealTree = (root: string) =>
      sealedTree(root).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
      )

    const removeTree = (root: string) =>
      removeSealedTree(root).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
      )

    const spaceFolderOfTask = (taskId: string) =>
      Effect.gen(function* () {
        const task = yield* repository.getTaskRecord(taskId)
        return yield* repository.spaceFolder(
          Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
            task.identity.spaceId,
          ),
        )
      })

    const accountViews = path.join(input.root, "account-views")
    const accountViewsBeingShown = new Set<string>()

    const withFiles = <A, E>(
      effect: Effect.Effect<A, E, FileSystem | Path>,
    ): Effect.Effect<A, E> =>
      effect.pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
      )

    const accountViewRecord = (taskId: string) =>
      taskFolders
        .privateFolderOf(taskId)
        .pipe(
          Effect.map((privateFolder) =>
            path.join(privateFolder, TASK_ACCOUNT_VIEW_RECORD),
          ),
        )

    const refreshAccountView = (
      taskId: string,
      folderId: SpaceFolder["folderId"],
    ) =>
      Effect.gen(function* () {
        const record = yield* accountViewRecord(taskId)
        const plumbing = yield* Ref.get(folderMergePlumbing)
        const held = yield* plumbing.accountRevision({ taskId, folderId })
        if (held === null) {
          yield* fileSystem.remove(record, { force: true })
          return null
        }
        const personViews = path.join(
          accountViews,
          encodeURIComponent(held.personId),
        )
        const view = path.join(personViews, held.revision)
        const made = !(yield* fileSystem.exists(view))
        const tree = made
          ? yield* withFiles(newTreePlace(personViews, digestCrypto))
          : null
        if (tree !== null) accountViewsBeingShown.add(tree)
        return yield* Effect.gen(function* () {
          if (tree !== null) {
            yield* plumbing.accountCopy({
              taskId,
              folderId,
              copy: null,
              base: tree,
            })
            if (!(yield* fileSystem.exists(tree))) {
              yield* fileSystem.remove(record, { force: true })
              return null
            }
            yield* sealTree(tree)
            if (!(yield* withFiles(publishTree(tree, view))))
              yield* removeTree(tree)
          }
          const shown = yield* withFiles(placedTree(view))
          const current = yield* fileSystem
            .readFileString(record)
            .pipe(Effect.orElseSucceed(() => null))
          if (current !== shown) {
            yield* fileSystem.makeDirectory(path.dirname(record), {
              recursive: true,
            })
            const written = `${record}.${yield* digestCrypto.randomUUIDv4}.writing`
            yield* fileSystem.writeFileString(written, shown)
            yield* fileSystem.rename(written, record)
          }
          if (made) yield* removeUnshownAccountViews(shown)
          return shown
        }).pipe(
          Effect.onError(() =>
            tree === null
              ? Effect.void
              : fileSystem.exists(view).pipe(
                  Effect.flatMap((published) =>
                    published ? Effect.void : removeTree(tree),
                  ),
                  Effect.ignore,
                ),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (tree !== null) accountViewsBeingShown.delete(tree)
            }),
          ),
        )
      })

    const taskFolderEntries = (root: string) =>
      Effect.gen(function* () {
        const entries = yield* fileSystem.readDirectory(root)
        const instances = path.join(root, INSTANCE_TASK_FOLDERS)
        const nested = entries.includes(INSTANCE_TASK_FOLDERS)
          ? yield* Effect.forEach(
              yield* fileSystem.readDirectory(instances),
              (instance) =>
                fileSystem
                  .readDirectory(path.join(instances, instance))
                  .pipe(
                    Effect.map((folderPaths) =>
                      folderPaths.map((folderPath) =>
                        [INSTANCE_TASK_FOLDERS, instance, folderPath].join("/"),
                      ),
                    ),
                  ),
            )
          : []
        return [
          ...entries.filter(
            (entry) =>
              entry !== INSTANCE_TASK_FOLDERS && !isStagingFolderName(entry),
          ),
          ...nested.flat(),
        ]
      })

    const removeUnshownAccountViews = (kept: string) =>
      Effect.gen(function* () {
        const shown = new Set([kept])
        const isShown = (place: string) =>
          shown.has(place) || accountViewsBeingShown.has(place)
        const root = path.join(
          taskPrivateStoresRoot(
            path,
            workspaceRootForComputer(localComputer.computerId),
          ),
          TASK_PRIVATE_FOLDERS,
        )
        for (const entry of yield* taskFolderEntries(root).pipe(
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        ))
          yield* fileSystem
            .readFileString(path.join(root, entry, TASK_ACCOUNT_VIEW_RECORD))
            .pipe(
              Effect.map((target) => shown.add(target)),
              Effect.ignore,
            )
        for (const person of yield* fileSystem.readDirectory(accountViews)) {
          const personViews = path.join(accountViews, person)
          const shownTrees = new Set<string>()
          for (const entry of yield* fileSystem.readDirectory(personViews)) {
            if (entry === TREES_FOLDER || entry.endsWith(".partial")) continue
            const held = path.join(personViews, entry)
            const place = yield* withFiles(placedTree(held))
            if (isShown(held) || isShown(place)) {
              shownTrees.add(place)
              continue
            }
            if (place !== held) yield* fileSystem.remove(held)
            yield* removeTree(place)
          }
          const trees = path.join(personViews, TREES_FOLDER)
          for (const entry of yield* fileSystem
            .readDirectory(trees)
            .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
            const tree = path.join(trees, entry)
            if (!shownTrees.has(tree) && !isShown(tree)) yield* removeTree(tree)
          }
        }
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "Account views no Task shows could not be removed; the next new view removes them.",
            { cause },
          ),
        ),
      )

    const showAccountFiles = (
      taskId: string,
      links: ReadonlyArray<TaskFolderLink>,
    ) =>
      Effect.gen(function* () {
        const folderPath = yield* spaceFolderOfTask(taskId)
        const shown = links.find(
          (link) => link.folderId === folderPath?.folderId,
        )
        if (shown === undefined || shown.editCopy !== null) return links
        const view = yield* refreshAccountView(taskId, shown.folderId)
        if (view === null || !(yield* fileSystem.exists(view))) return links
        return links.map((link) =>
          link === shown ? { ...link, accountFiles: view } : link,
        )
      }).pipe(
        Effect.mapError((cause) =>
          runtimeError(
            "provider_unavailable",
            "The person's account files could not be shown to the Task.",
            undefined,
            cause,
          ),
        ),
      )

    const taskAccountFiles: SpaceFolderRuntimeServiceApi["taskAccountFiles"] = (
      taskId,
    ) =>
      Effect.gen(function* () {
        const folderPath = yield* spaceFolderOfTask(taskId)
        if (folderPath === null) return null
        const copy = yield* taskFolders.taskCopyPath({
          taskId,
          folderId: folderPath.folderId,
        })
        if (copy !== null) return { copyOf: folderPath.folderId }
        const view = yield* refreshAccountView(taskId, folderPath.folderId)
        return view === null ? null : { view }
      }).pipe(
        Effect.mapError((cause) =>
          runtimeError(
            "provider_unavailable",
            "The person's account files could not be shown to the Task.",
            undefined,
            cause,
          ),
        ),
      )

    const copyAccountFilesInto = (input: {
      readonly taskId: string
      readonly folderId: string
      readonly copy: string
    }) =>
      Effect.gen(function* () {
        const base = yield* taskAccountBasePath(input)
        yield* removeTree(base)
        yield* (yield* Ref.get(folderMergePlumbing)).accountCopy({
          taskId: input.taskId,
          folderId: Schema.decodeUnknownSync(SpaceFolderIdSchema)(
            input.folderId,
          ),
          copy: input.copy,
          base,
        })
      }).pipe(
        Effect.mapError((cause) =>
          runtimeError(
            "provider_unavailable",
            "The person's account files could not be copied into the Task's edit copy.",
            undefined,
            cause,
          ),
        ),
      )

    const refreshedFromPrevious = (input: {
      readonly folder: SpaceFolder
      readonly version: SpaceFolderVersion
      readonly previous: {
        readonly tree: string
        readonly version: SpaceFolderVersion
      } | null
      readonly staging: string
    }) =>
      Effect.gen(function* () {
        if (input.previous === null) return false
        yield* fileSystem.makeDirectory(input.staging, { recursive: true })
        const refreshed = yield* callProvider({
          kindId: input.folder.kindId,
          spaceId: input.folder.spaceId,
          operation: "refreshBase",
          payload: {
            context: providerContext(input.folder),
            fromVersionId: input.previous.version.ref.versionId,
            fromProviderRef: input.previous.version.ref.providerRef,
            toVersionId: input.version.ref.versionId,
            toProviderRef: input.version.ref.providerRef,
            custody: mountGrant(custodyPath(input.folder), "read_only"),
            source: mountGrant(input.previous.tree, "read_only"),
            target: mountGrant(input.staging, "read_write"),
            sealed: true,
          },
        })
        return refreshed.populated
      }).pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "A Folder's read-only copy could not be updated from its previous copy; it is written whole.",
            { folderId: input.folder.folderId, cause },
          ).pipe(Effect.as(false)),
        ),
      )

    const sealedViewInPlace = (input: {
      readonly folder: SpaceFolder
      readonly version: SpaceFolderVersion
      readonly target: string
    }) =>
      Effect.gen(function* () {
        const view = yield* callProvider({
          kindId: input.folder.kindId,
          spaceId: input.folder.spaceId,
          operation: "readView",
          payload: {
            context: providerContext(input.folder),
            custody: mountGrant(custodyPath(input.folder), "read_write"),
            version: input.version.ref,
          },
        })
        const directory = path.dirname(input.target)
        yield* fileSystem.makeDirectory(directory, { recursive: true })
        const link = path.join(
          directory,
          `link-${yield* digestCrypto.randomUUIDv4}`,
        )
        yield* fileSystem.symlink(path.relative(directory, view.path), link)
        yield* fileSystem
          .rename(link, input.target)
          .pipe(
            Effect.onError(() =>
              fileSystem.remove(link, { force: true }).pipe(Effect.ignore),
            ),
          )
      })

    const currentTreeViews = Effect.gen(function* () {
      const root = currentTreesRoot(path, input.root)
      const views: Array<string> = []
      for (const folder of yield* fileSystem
        .readDirectory(root)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
        const folderRoot = path.join(root, folder)
        for (const entry of yield* fileSystem
          .readDirectory(folderRoot)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
          const linked = yield* fileSystem
            .readLink(path.join(folderRoot, entry))
            .pipe(Effect.option)
          if (Option.isSome(linked) && linked.value.includes(path.sep))
            views.push(path.resolve(folderRoot, linked.value))
        }
      }
      return views
    }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    yield* holdNativeViews(currentTreeViews)

    const populateVersion = (input: {
      readonly folder: SpaceFolder
      readonly version: SpaceFolderVersion
      readonly previous: {
        readonly tree: string
        readonly version: SpaceFolderVersion
      } | null
      readonly target: string
    }) =>
      Effect.gen(function* () {
        if (Option.isSome(decodeNativeRef(input.version.ref.providerRef)))
          return yield* sealedViewInPlace(input).pipe(
            Effect.withSpan("folder_current_tree.view"),
          )
        const staging = path.join(
          stagingFolder,
          yield* digestCrypto.randomUUIDv4,
        )
        const removeStaging = removeTree(staging).pipe(Effect.ignore)
        if (
          !(yield* refreshedFromPrevious({ ...input, staging }).pipe(
            Effect.withSpan("folder_current_tree.refresh"),
          ))
        ) {
          yield* removeStaging
          yield* fileSystem.makeDirectory(staging, { recursive: true })
          yield* callProvider({
            kindId: input.folder.kindId,
            spaceId: input.folder.spaceId,
            operation: "populateBase",
            payload: {
              context: providerContext(input.folder),
              versionId: input.version.ref.versionId,
              providerRef: input.version.ref.providerRef,
              custody: mountGrant(custodyPath(input.folder), "read_only"),
              target: mountGrant(staging, "read_write"),
            },
          }).pipe(
            Effect.filterOrFail(
              (result) => result.populated,
              () =>
                runtimeError(
                  "provider_unavailable",
                  "Folder provider did not populate the tree.",
                  input.folder.folderId,
                ),
            ),
            Effect.andThen(sealTree(staging)),
            Effect.onError(() => removeStaging),
          )
        }
        return yield* fileSystem
          .makeDirectory(path.dirname(input.target), { recursive: true })
          .pipe(
            Effect.andThen(
              moveIntoPlace(staging, input.target).pipe(
                Effect.provideService(FileSystem, fileSystem),
              ),
            ),
            Effect.onError(() => removeStaging),
          )
      })

    const currentTreeLeases = new Map<string, Map<string, number>>()

    const replacedCurrentTrees = new Map<string, string>()

    const leasesOf = (folderId: string) => {
      const existing = currentTreeLeases.get(folderId)
      if (existing) return existing
      const created = new Map<string, number>()
      currentTreeLeases.set(folderId, created)
      return created
    }

    const collectRetiredVersions = (input: {
      readonly folderId: string
      readonly folderRoot: string
    }) =>
      Effect.gen(function* () {
        const linked = yield* fileSystem
          .readLink(path.join(input.folderRoot, "current"))
          .pipe(Effect.catch(() => Effect.succeed(null)))
        const replaced = replacedCurrentTrees.get(input.folderId)
        const retained = new Set([
          "current",
          ...(linked === null ? [] : [linked]),
          ...(replaced === undefined ? [] : [replaced]),
          ...leasesOf(input.folderId).keys(),
        ])
        const entries = yield* fileSystem.readDirectory(input.folderRoot)
        yield* Effect.forEach(
          entries.filter((entry) => !retained.has(entry)),
          (entry) =>
            removeTree(path.join(input.folderRoot, entry)).pipe(Effect.ignore),
          { discard: true },
        )
      }).pipe(Effect.ignore)

    const currentCopyOf = (
      actor: OwnerPrincipalRef,
      folderRoot: string,
      linked: string | null,
    ) =>
      Effect.gen(function* () {
        const versionId = linked?.slice(CURRENT_TREE_ORDINAL_WIDTH + 1)
        if (versionId === undefined) return null
        const tree = path.join(folderRoot, linked ?? "")
        if (!(yield* fileSystem.exists(tree))) return null
        return {
          tree,
          version: yield* repository.getVersion(
            actor,
            Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
              decodeURIComponent(versionId),
            ),
          ),
        }
      }).pipe(Effect.orElseSucceed(() => null))

    const leaseCurrentTree = (
      actor: OwnerPrincipalRef,
      folderId: SpaceFolder["folderId"],
    ) =>
      Effect.gen(function* () {
        const folder = yield* repository.get(actor, folderId)
        const version = yield* repository.head(actor, folderId)
        const leased = yield* Effect.gen(function* () {
          const folderRoot = currentTreeRoot(path, input.root, folder.folderId)
          const hostPath = path.join(folderRoot, "current")
          const versionEntry = currentTreeEntry(version)
          const versionPath = path.join(folderRoot, versionEntry)
          const leases = leasesOf(folderId)
          const lease = (entry: string) => {
            leases.set(entry, (leases.get(entry) ?? 0) + 1)
            return {
              root: hostPath,
              tree: path.join(folderRoot, entry),
              entry,
            }
          }
          const linked = yield* fileSystem
            .readLink(hostPath)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (
            linked === versionEntry &&
            (yield* fileSystem.exists(versionPath))
          )
            return Option.some(lease(versionEntry))
          if (
            linked !== null &&
            linked.slice(0, 16) > versionEntry.slice(0, 16) &&
            (yield* repository.head(actor, folderId)).ref.versionId !==
              version.ref.versionId
          )
            return Option.none()
          if (!(yield* fileSystem.exists(versionPath))) {
            yield* populateVersion({
              folder,
              version,
              previous: yield* currentCopyOf(actor, folderRoot, linked),
              target: versionPath,
            })
          }
          const link = path.join(
            folderRoot,
            `link-${yield* digestCrypto.randomUUIDv4}`,
          )
          yield* fileSystem.symlink(versionEntry, link)
          yield* fileSystem
            .rename(link, hostPath)
            .pipe(
              Effect.onError(() =>
                fileSystem.remove(link, { force: true }).pipe(Effect.ignore),
              ),
            )
          if (linked === null) replacedCurrentTrees.delete(folderId)
          else replacedCurrentTrees.set(folderId, linked)
          const leased = lease(versionEntry)
          yield* collectRetiredVersions({ folderId, folderRoot })
          return Option.some(leased)
        }).pipe((held) => currentTreeGates.withPermit(folderId, held))
        if (Option.isSome(leased)) return leased.value
        return yield* Effect.fail(
          runtimeError(
            "folder_head_conflict",
            "The Folder's head moved while its current tree was read.",
            folderId,
          ),
        )
      }).pipe(
        Effect.retry({
          while: (cause) =>
            cause instanceof SpaceFolderError &&
            cause.code === "folder_head_conflict",
          times: 8,
        }),
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.mapError((cause) =>
          mapRuntimeFailure(
            cause,
            "The Folder's current tree could not be read.",
            folderId,
          ),
        ),
      )

    const releaseCurrentTree = (
      folderId: SpaceFolder["folderId"],
      leased: { readonly tree: string; readonly entry: string },
    ) =>
      Effect.gen(function* () {
        const leases = leasesOf(folderId)
        const remaining = (leases.get(leased.entry) ?? 1) - 1
        if (remaining > 0) {
          leases.set(leased.entry, remaining)
          return
        }
        leases.delete(leased.entry)
        yield* collectRetiredVersions({
          folderId,
          folderRoot: path.dirname(leased.tree),
        })
      }).pipe(
        (held) => currentTreeGates.withPermit(folderId, held),
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
      )

    const currentTree = (
      actor: OwnerPrincipalRef,
      folderId: SpaceFolder["folderId"],
    ) =>
      Effect.acquireRelease(leaseCurrentTree(actor, folderId), (leased) =>
        releaseCurrentTree(folderId, leased),
      ).pipe(Effect.map(({ root, tree }): SpaceFolderTree => ({ root, tree })))

    const folderVersionTree: SpaceFolderRuntimeServiceApi["folderVersionTree"] =
      (actor, request) =>
        Effect.acquireRelease(
          Effect.gen(function* () {
            const folder = yield* request.taskId === undefined
              ? repository.get(actor, request.folderId)
              : repository.getTaskBoundFolder(
                  actor,
                  request.taskId,
                  request.folderId,
                )
            const version = yield* request.taskId === undefined
              ? repository.getVersion(actor, request.versionId)
              : repository.getTaskBoundVersion(
                  actor,
                  request.taskId,
                  request.folderId,
                  request.versionId,
                )
            if (
              folder.family !== "materializable_file_tree" ||
              version.ref.folderId !== folder.folderId
            )
              return yield* Effect.fail(
                runtimeError(
                  "manifest_invalid",
                  "The requested version must belong to this file-tree Folder.",
                  folder.folderId,
                ),
              )
            const native = decodeNativeRef(version.ref.providerRef)
            if (Option.isSome(native))
              yield* ensureManifestContent({
                spaceId: folder.spaceId,
                folderId: folder.folderId,
                manifestAddress: native.value.manifestAddress,
                preferPairId: null,
              })
            else
              yield* versionCustody.ensureVersionCustody({
                folderId: folder.folderId,
                versionId: version.ref.versionId,
                spaceId: folder.spaceId,
                preferPairId: null,
              })
            return yield* Effect.gen(function* () {
              const folderRoot = currentTreeRoot(
                path,
                input.root,
                folder.folderId,
              )
              const entry = currentTreeEntry(version)
              const tree = path.join(folderRoot, entry)
              if (!(yield* fileSystem.exists(tree))) {
                yield* populateVersion({
                  folder,
                  version,
                  previous: null,
                  target: tree,
                }).pipe(
                  Effect.onError(() => removeTree(tree).pipe(Effect.ignore)),
                )
              }
              const leases = leasesOf(folder.folderId)
              leases.set(entry, (leases.get(entry) ?? 0) + 1)
              return { entry, tree }
            }).pipe((held) =>
              currentTreeGates.withPermit(folder.folderId, held),
            )
          }).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
            Effect.mapError((cause) =>
              mapRuntimeFailure(
                cause,
                "The Folder version's tree could not be read.",
                request.folderId,
              ),
            ),
          ),
          (leased) => releaseCurrentTree(request.folderId, leased),
        ).pipe(Effect.map((leased) => leased.tree))

    const spaceFolderOf = (spaceId: string) =>
      Effect.gen(function* () {
        const folderPath = yield* repository.spaceFolder(
          Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(spaceId),
        )
        if (folderPath === null)
          return yield* Effect.fail(
            runtimeError("folder_missing", `Space ${spaceId} has no folder.`),
          )
        return folderPath
      })

    const currentSpaceFolderTree: SpaceFolderRuntimeServiceApi["currentSpaceFolderTree"] =
      (actor, spaceId) =>
        spaceFolderOf(spaceId).pipe(
          Effect.flatMap((folderPath) =>
            currentTree(actor, folderPath.folderId),
          ),
        )

    const currentTreesCatchingUp = new Set<string>()
    const currentTreesArriving = new Map<
      string,
      Deferred.Deferred<string, Effect.Error<ReturnType<typeof currentTree>>>
    >()
    const arrivingTree = (
      actor: OwnerPrincipalRef,
      folderId: SpaceFolder["folderId"],
    ) =>
      Effect.suspend(() => {
        const arriving = currentTreesArriving.get(folderId)
        if (arriving !== undefined) return Effect.succeed(arriving)
        const built = Deferred.makeUnsafe<
          string,
          Effect.Error<ReturnType<typeof currentTree>>
        >()
        currentTreesArriving.set(folderId, built)
        return Effect.scoped(currentTree(actor, folderId)).pipe(
          Effect.map((tree) => tree.root),
          Effect.onExit((exit) => Deferred.done(built, exit)),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A Space folder's current tree could not be built; its next read tries again",
                  { folderId, cause: Cause.pretty(cause) },
                ),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (currentTreesArriving.get(folderId) === built)
                currentTreesArriving.delete(folderId)
            }),
          ),
          Effect.forkIn(background),
          beyondArrivalDeadline,
          Effect.as(built),
        )
      })

    const spaceFolderRoot: SpaceFolderRuntimeServiceApi["spaceFolderRoot"] = (
      actor,
      spaceId,
    ) =>
      Effect.gen(function* () {
        const { folderId } = yield* spaceFolderOf(spaceId)
        const root = path.join(
          currentTreeRoot(path, input.root, folderId),
          "current",
        )
        if (
          Option.isNone(yield* fileSystem.readLink(root).pipe(Effect.option))
        ) {
          const left = yield* arrivalWaitLeft
          const built = yield* Deferred.await(
            yield* arrivingTree(actor, folderId),
          ).pipe(
            Effect.timeoutOption(
              Option.isSome(left) ? left.value : FOLDER_READ_WAIT,
            ),
          )
          if (Option.isSome(built)) return built.value
          return yield* Effect.fail(
            runtimeError(
              "folder_missing",
              `Space ${spaceId}'s folder is still arriving at this computer, so its files are not shown yet.`,
            ),
          )
        }
        const head = yield* repository.head(actor, folderId)
        const manifest = manifestAddressOf(head)
        if (
          !currentTreesCatchingUp.has(folderId) &&
          (Option.isNone(manifest) || completeTrees.has(manifest.value))
        ) {
          currentTreesCatchingUp.add(folderId)
          yield* Effect.scoped(currentTree(actor, folderId)).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A Space folder's current tree did not catch up with its head; its next read does",
                    { folderId, cause: Cause.pretty(cause) },
                  ),
            ),
            Effect.ensuring(
              Effect.sync(() => currentTreesCatchingUp.delete(folderId)),
            ),
            Effect.forkIn(background),
            beyondArrivalDeadline,
          )
        }
        return root
      })
    return {
      ...scope,
      currentTreeGates,
      currentTreeEntry,
      sealTree,
      removeTree,
      spaceFolderOfTask,
      accountViews,
      refreshAccountView,
      taskFolderEntries,
      removeUnshownAccountViews,
      showAccountFiles,
      taskAccountFiles,
      copyAccountFilesInto,
      refreshedFromPrevious,
      populateVersion,
      currentTreeLeases,
      replacedCurrentTrees,
      leasesOf,
      collectRetiredVersions,
      currentCopyOf,
      leaseCurrentTree,
      releaseCurrentTree,
      currentTree,
      folderVersionTree,
      spaceFolderOf,
      currentSpaceFolderTree,
      currentTreesCatchingUp,
      spaceFolderRoot,
    }
  })
}

export type FolderRuntimeTreesScope = Effect.Success<
  ReturnType<typeof makeFolderRuntimeTrees>
>
