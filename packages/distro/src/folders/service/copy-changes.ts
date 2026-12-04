import {
  SpaceFolderError,
  type SpaceFolder,
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  CheckFolderMergeOptionsResponseSchema,
  LayOutFolderCopyChangesResponseSchema,
  ListFolderChangedPathsResponseSchema,
  ResetFolderEditCopyResponseSchema,
} from "@outer/services/folder-kind"
import {
  removeTaskCopyEntry,
  writeTaskCopyFile,
  writeTaskCopyLink,
} from "@outer/services/sandbox/task-copy-entry"
import { Effect, Option, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import {
  type EditCopy,
  liveCopiesOf,
  recordPulled,
} from "#outer/folders/copy-on-edit/copies"
import { processCopyOnEditLocks } from "#outer/folders/copy-on-edit/first-edit"
import { removeFolderIfEmpty } from "#outer/folders/empty-folder"
import {
  mapRuntimeFailure,
  mountGrant,
  providerContext,
  providerLacksOperation,
  runtimeError,
} from "#outer/folders/service/shared"
import type { FolderRuntimeVersionsScope } from "#outer/folders/service/versions"
import type { RestoreTarget } from "#outer/folders/task-merge-types"
import { inLeftOut } from "#outer/folders/copy-on-edit/place-holds"
import {
  changeOntoBase,
  makeEntryReader,
  type SeenEntry,
} from "#outer/folders/service/version-apply"
import { stagingFolderOf } from "#outer/folders/staging-folders"

export type NamedCopyPaths = "all" | ReadonlyArray<string>

type CopyChanges = {
  readonly copy: EditCopy
  readonly folder: SpaceFolder
  readonly sealedVersionId: string
  readonly ownCommits: boolean
  readonly paths: ReadonlyArray<string>
  readonly before: string
  readonly after: string
}

function pathsNamed(changed: ReadonlyArray<string>, named: NamedCopyPaths) {
  if (named === "all") return { selected: changed, unchanged: [] }
  const under = (path: string, name: string) =>
    name === "" || path === name || path.startsWith(`${name}/`)
  return {
    selected: changed.filter((path) => named.some((name) => under(path, name))),
    unchanged: named.filter(
      (name) => !changed.some((path) => under(path, name)),
    ),
  }
}

export function makeFolderRuntimeCopyChanges(
  scope: FolderRuntimeVersionsScope,
) {
  const {
    repository,
    fileSystem,
    path,
    database,
    localComputer,
    callProvider,
    custodyPath,
    sealOnDiskCopy,
    commitTaskFiles,
    versionChangedPaths,
    workspaceRootForComputer,
    digestCrypto,
    folderVersionTree,
  } = scope

  const entryAt = makeEntryReader(fileSystem, path)

  const taskCopiesHere = (taskId: string) =>
    liveCopiesOf(taskId).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.mapError((cause) =>
        runtimeError(
          "folder_missing",
          "The Task's copies could not be read.",
          undefined,
          cause,
        ),
      ),
      Effect.map((copies) =>
        copies.filter(
          (copy) =>
            copy.scope === "task" &&
            copy.computerId === localComputer.computerId,
        ),
      ),
    )

  const folderOf = (folderId: string) =>
    Effect.gen(function* () {
      const id = Schema.decodeUnknownSync(SpaceFolderIdSchema)(folderId)
      return yield* repository.get(yield* repository.ownerForFolder(id), id)
    })

  const copyChangedPaths = (input: {
    readonly copy: Pick<EditCopy, "folderId" | "base">
    readonly versionId: string
  }) =>
    Effect.gen(function* () {
      const folder = yield* folderOf(input.copy.folderId)
      const after = yield* repository.getVersion(
        yield* repository.ownerForFolder(folder.folderId),
        Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(input.versionId),
      )
      const listed = yield* callProvider({
        kindId: folder.kindId,
        spaceId: folder.spaceId,
        operation: "listChangedPaths",
        payload: {
          context: providerContext(folder),
          custody: mountGrant(custodyPath(folder), "read_write"),
          before: input.copy.base.version,
          beforeBaseVersion: input.copy.base.provider,
          after: after.ref,
        },
      }).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(ListFolderChangedPathsResponseSchema),
        ),
        Effect.map((answer) =>
          answer.outcome === "listed"
            ? Option.some(answer.paths)
            : Option.none<ReadonlyArray<string>>(),
        ),
        Effect.catch(() =>
          versionChangedPaths(
            folder.folderId,
            input.copy.base.version.versionId,
            after.ref.versionId,
          ),
        ),
      )
      return listed
    }).pipe(
      Effect.mapError((cause) =>
        mapRuntimeFailure(
          cause,
          "What the Task's copy changed could not be listed.",
        ),
      ),
      Effect.withSpan("copy_on_edit.changed_paths"),
    )

  const mergeOptionsTaken = (input: {
    readonly folderId: string
    readonly options: GatewayJsonObject
  }) =>
    Effect.gen(function* () {
      const folder = yield* folderOf(input.folderId)
      return yield* callProvider({
        kindId: folder.kindId,
        spaceId: folder.spaceId,
        operation: "checkMergeOptions",
        payload: { context: providerContext(folder), options: input.options },
      }).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(CheckFolderMergeOptionsResponseSchema),
        ),
        Effect.catch((cause) =>
          Effect.logInfo(
            "Whether a Folder's kind takes a merge's options is not known until it merges.",
            { folderId: input.folderId, message: cause.message },
          ).pipe(Effect.as({ takes: true, message: "" })),
        ),
      )
    }).pipe(
      Effect.mapError((cause) =>
        mapRuntimeFailure(
          cause,
          "Which options the Folder's merge takes could not be read.",
        ),
      ),
    )

  const leavesOf = (
    root: string,
    relative: string,
  ): Effect.Effect<ReadonlyArray<string>, PlatformError> =>
    Effect.gen(function* () {
      const at = path.join(root, relative)
      if (Option.isSome(yield* fileSystem.readLink(at).pipe(Effect.option)))
        return [relative]
      const info = yield* fileSystem.stat(at).pipe(Effect.option)
      if (Option.isNone(info)) return []
      if (info.value.type !== "Directory") return [relative]
      const names = yield* fileSystem.readDirectory(at)
      return (yield* Effect.forEach(
        names,
        (name) =>
          leavesOf(root, relative === "" ? name : `${relative}/${name}`),
        { concurrency: 8 },
      )).flat()
    })

  const lacking = (
    folder: SpaceFolder,
    operation: "layOutCopyChanges" | "resetEditCopy",
    doing: string,
  ) =>
    Effect.mapError((cause: { readonly message: string }) =>
      cause instanceof Error && providerLacksOperation(cause, operation)
        ? runtimeError(
            "kind_unavailable",
            `The plugin that keeps ${folder.displayName} cannot ${doing}. Update the plugin.`,
            folder.folderId,
            cause,
          )
        : mapRuntimeFailure(
            cause,
            "What the Task's copy changed could not be read.",
            folder.folderId,
          ),
    )

  const laidOut = <A, E, R>(
    input: {
      readonly copy: EditCopy
      readonly sealedVersionId: string
    },
    use: (changes: CopyChanges) => Effect.Effect<A, E, R>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { copy } = input
        const folder = yield* folderOf(copy.folderId)
        const version = yield* repository.getVersion(
          yield* repository.ownerForFolder(folder.folderId),
          Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
            input.sealedVersionId,
          ),
        )
        const held = yield* Effect.acquireRelease(
          Effect.gen(function* () {
            const at = path.join(
              stagingFolderOf(
                path,
                workspaceRootForComputer(localComputer.computerId),
              ),
              yield* digestCrypto.randomUUIDv4,
            )
            for (const side of ["before", "after"])
              yield* fileSystem.makeDirectory(path.join(at, side), {
                recursive: true,
              })
            return at
          }),
          (at) =>
            fileSystem
              .remove(at, { recursive: true, force: true })
              .pipe(Effect.ignore),
        )
        const before = path.join(held, "before")
        const after = path.join(held, "after")
        const answer = yield* callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "layOutCopyChanges",
          payload: {
            context: providerContext(folder),
            custody: mountGrant(custodyPath(folder), "read_write"),
            copy: mountGrant(copy.path, "read_write"),
            base: copy.base.version,
            baseVersion: copy.base.provider,
            version: version.ref,
            before: mountGrant(before, "read_write"),
            after: mountGrant(after, "read_write"),
          },
        }).pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(LayOutFolderCopyChangesResponseSchema),
          ),
          lacking(
            folder,
            "layOutCopyChanges",
            "merge or restore some of a Task's files",
          ),
        )
        if (answer.outcome === "unsupported")
          return yield* runtimeError(
            "provider_unavailable",
            answer.message,
            folder.folderId,
          )
        const paths = [
          ...new Set([
            ...(yield* leavesOf(before, "")),
            ...(yield* leavesOf(after, "")),
          ]),
        ].toSorted()
        return yield* use({
          copy,
          folder,
          sealedVersionId: input.sealedVersionId,
          ownCommits: answer.ownCommits,
          paths,
          before,
          after,
        })
      }),
    )

  const sealedNow = (taskId: string, title: string, copy: EditCopy) =>
    repository
      .ownerForFolder(
        Schema.decodeUnknownSync(SpaceFolderIdSchema)(copy.folderId),
      )
      .pipe(
        Effect.flatMap((actor) => sealOnDiskCopy(actor, taskId, title, copy)),
      )

  const oneAtATime = <A, E>(
    taskId: string,
    copyId: string,
    folderId: string,
    use: (copy: EditCopy) => Effect.Effect<A, E>,
  ) =>
    processCopyOnEditLocks.oneAtATime(
      [taskId, folderId].join("\u0000"),
      Effect.gen(function* () {
        const copy = (yield* taskCopiesHere(taskId)).find(
          (held) => held.copyId === copyId,
        )
        if (copy === undefined)
          return yield* new SpaceFolderError({
            code: "workspace_generation_stale",
            message: `The Task's copy of ${folderId} was removed while this waited for it, so nothing was done with it.`,
          })
        return yield* use(copy)
      }),
    )

  const commitNamedFiles = (input: {
    readonly taskId: string
    readonly title: string
    readonly copyId: string
    readonly folderId: string
    readonly sealedVersionId: string
    readonly paths: ReadonlyArray<string>
    readonly over: SpaceFolderVersionRef | null
  }) =>
    oneAtATime(input.taskId, input.copyId, input.folderId, (copy) =>
      laidOut({ copy, sealedVersionId: input.sealedVersionId }, (changes) =>
        Effect.gen(function* () {
          const { selected, unchanged } = pathsNamed(changes.paths, input.paths)
          if (unchanged.length > 0)
            return { outcome: "unchanged" as const, paths: unchanged }
          if (changes.ownCommits) return { outcome: "own_commits" as const }
          const held = new Set(yield* leavesOf(changes.after, ""))
          const written = yield* Effect.forEach(
            selected.filter((relative) => held.has(relative)),
            (relative) =>
              fileSystem.stat(path.join(changes.after, relative)).pipe(
                Effect.map((info) => ({
                  path: relative,
                  executable: (info.mode & 0o111) !== 0,
                })),
                Effect.orElseSucceed(() => ({
                  path: relative,
                  executable: false,
                })),
              ),
            { concurrency: 8 },
          )
          const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
            copy.folderId,
          )
          const committed = yield* commitTaskFiles(
            yield* repository.ownerForFolder(folderId),
            {
              taskId: input.taskId,
              copyId: copy.copyId,
              title: input.title,
              base: input.over ?? copy.base.version,
              parent: copy.base.version,
              parentProvider: copy.base.provider,
              files: changes.after,
              written,
              removed: selected.filter((relative) => !held.has(relative)),
            },
          )
          return { outcome: "committed" as const, committed, paths: selected }
        }),
      ),
    ).pipe(
      Effect.mapError((cause) =>
        mapRuntimeFailure(cause, "The named files could not be committed."),
      ),
      Effect.withSpan("copy_on_edit.commit_named"),
    )

  const putBack = (changes: CopyChanges, paths: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const root = changes.copy.path
      const was = new Set(yield* leavesOf(changes.before, ""))
      for (const relative of paths) {
        if (was.has(relative)) continue
        yield* removeTaskCopyEntry({ root, relative })
        let folderPath = path.dirname(relative)
        while (
          folderPath !== "." &&
          (yield* removeFolderIfEmpty(path.join(root, folderPath)).pipe(
            Effect.orElseSucceed(() => false),
          ))
        )
          folderPath = path.dirname(folderPath)
      }
      for (const relative of paths) {
        if (!was.has(relative)) continue
        const at = path.join(changes.before, relative)
        const link = yield* fileSystem.readLink(at).pipe(Effect.option)
        if (Option.isSome(link)) {
          yield* writeTaskCopyLink({ root, relative, target: link.value })
          continue
        }
        const info = yield* fileSystem.stat(at)
        yield* writeTaskCopyFile({
          root,
          relative,
          content: yield* fileSystem.readFile(at),
          mode: (info.mode & 0o111) === 0 ? 0o644 : 0o755,
        })
      }
    })

  const restoreCopyChanges = (input: {
    readonly taskId: string
    readonly title: string
    readonly copyId: string
    readonly folderId: string
    readonly paths: NamedCopyPaths
    readonly to: RestoreTarget
  }) =>
    oneAtATime(input.taskId, input.copyId, input.folderId, (copy) =>
      Effect.gen(function* () {
        const changed = sealedNow(input.taskId, input.title, copy).pipe(
          Effect.map((sealed) => sealed.sealedVersionId),
        )
        const restoring = (sealedVersionId: string | null) =>
          sealedVersionId === null
            ? Effect.succeed({ outcome: "restored" as const, paths: [] })
            : laidOut({ copy, sealedVersionId }, (changes) =>
                Effect.gen(function* () {
                  const { selected, unchanged } = pathsNamed(
                    changes.paths,
                    input.paths,
                  )
                  if (unchanged.length > 0)
                    return { outcome: "unchanged" as const, paths: unchanged }
                  if (input.paths !== "all" && changes.ownCommits)
                    return { outcome: "own_commits" as const }
                  yield* putBack(changes, selected)
                  return { outcome: "restored" as const, paths: selected }
                }),
              )
        if (input.paths !== "all") {
          const sealedVersionId = yield* changed
          if (sealedVersionId === null)
            return { outcome: "unchanged" as const, paths: input.paths }
          const restored = yield* restoring(sealedVersionId)
          if (restored.outcome === "restored")
            yield* recordPulled({ copyId: copy.copyId, base: null }).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
            )
          return restored
        }
        const held = yield* changed.pipe(
          Effect.flatMap((sealedVersionId) =>
            sealedVersionId === null
              ? Effect.succeed([])
              : copyChangedPaths({ copy, versionId: sealedVersionId }).pipe(
                  Effect.map(Option.getOrElse((): ReadonlyArray<string> => [])),
                ),
          ),
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        )
        const folder = yield* folderOf(copy.folderId)
        const reset = callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "resetEditCopy",
          payload: {
            context: providerContext(folder),
            custody: mountGrant(custodyPath(folder), "read_write"),
            copy: mountGrant(copy.path, "read_write"),
            base: copy.base.version,
            baseVersion: copy.base.provider,
            ...(copy.base.leftOut === undefined
              ? {}
              : { leftOutOfCheckout: copy.base.leftOut }),
          },
        }).pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(ResetFolderEditCopyResponseSchema),
          ),
          lacking(
            folder,
            "resetEditCopy",
            "restore a Task's changes to the base",
          ),
        )
        yield* reset
        const restored = yield* restoring(yield* changed)
        yield* reset
        yield* recordPulled({ copyId: copy.copyId, base: null }).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
        )
        return {
          outcome: "restored" as const,
          paths: [
            ...new Set([
              ...held,
              ...(restored.outcome === "restored" ? restored.paths : []),
            ]),
          ].toSorted(),
        }
      }),
    ).pipe(
      Effect.mapError((cause) =>
        mapRuntimeFailure(cause, "The Task's changes could not be restored."),
      ),
      Effect.withSpan("copy_on_edit.restore"),
    )

  const putEntry = (root: string, relative: string, entry: SeenEntry) =>
    Effect.gen(function* () {
      if (entry.kind === "file") {
        yield* writeTaskCopyFile({
          root,
          relative,
          content: entry.bytes,
          mode: entry.executable ? 0o755 : 0o644,
        })
        return
      }
      if (entry.kind === "symlink") {
        yield* writeTaskCopyLink({ root, relative, target: entry.target })
        return
      }
      if (entry.kind === "directory") return
      yield* removeTaskCopyEntry({ root, relative })
      let folderPath = path.dirname(relative)
      while (
        folderPath !== "." &&
        (yield* removeFolderIfEmpty(path.join(root, folderPath)).pipe(
          Effect.orElseSucceed(() => false),
        ))
      )
        folderPath = path.dirname(folderPath)
    })

  const restoreCopyToVersion = (input: {
    readonly taskId: string
    readonly title: string
    readonly copyId: string
    readonly folderId: string
    readonly versionId: string
    readonly baseVersionId: string
    readonly paths: NamedCopyPaths
  }) =>
    oneAtATime(input.taskId, input.copyId, input.folderId, (copy) =>
      Effect.scoped(
        Effect.gen(function* () {
          const folder = yield* folderOf(copy.folderId)
          const actor = yield* repository.ownerForFolder(folder.folderId)
          const decodeVersion = Schema.decodeUnknownSync(
            SpaceFolderVersionIdSchema,
          )
          const leftOut = copy.base.leftOut ?? []
          const named = input.paths
          const within = (relative: string) =>
            !inLeftOut(leftOut, relative) &&
            (named === "all" ||
              named.some(
                (name) =>
                  name === "" ||
                  relative === name ||
                  relative.startsWith(`${name}/`),
              ))
          const treeOf = (versionId: string) =>
            folderVersionTree(actor, {
              folderId: folder.folderId,
              versionId: decodeVersion(versionId),
            }).pipe(Effect.flatMap(fileSystem.realPath))
          const listed = (before: string, after: string) =>
            before === after
              ? Effect.succeed<ReadonlyArray<string>>([])
              : versionChangedPaths(
                  folder.folderId,
                  decodeVersion(before),
                  decodeVersion(after),
                ).pipe(
                  Effect.flatMap(
                    Option.match({
                      onNone: () =>
                        Effect.fail(
                          runtimeError(
                            "provider_unavailable",
                            "What changed between two versions of the Folder could not be listed, so nothing was restored.",
                            folder.folderId,
                          ),
                        ),
                      onSome: Effect.succeed,
                    }),
                  ),
                )
          const sealedVersionId = (yield* sealedNow(
            input.taskId,
            input.title,
            copy,
          )).sealedVersionId
          const current =
            sealedVersionId === null
              ? []
              : Option.getOrElse(
                  yield* copyChangedPaths({ copy, versionId: sealedVersionId }),
                  (): ReadonlyArray<string> => [],
                )
          const made = new Set(
            yield* listed(input.baseVersionId, input.versionId),
          )
          const copyBase = copy.base.version.versionId
          if (named !== "all" && sealedVersionId !== null) {
            const own = yield* laidOut({ copy, sealedVersionId }, (changes) =>
              Effect.succeed(changes.ownCommits),
            )
            if (own) return { outcome: "own_commits" as const }
          }
          const touched = [
            ...new Set([
              ...current,
              ...made,
              ...(named === "all"
                ? yield* listed(copyBase, input.baseVersionId)
                : []),
            ]),
          ]
            .filter(within)
            .toSorted()
          const unchanged =
            named === "all"
              ? []
              : named.filter(
                  (name) =>
                    !touched.some(
                      (relative) =>
                        name === "" ||
                        relative === name ||
                        relative.startsWith(`${name}/`),
                    ),
                )
          if (unchanged.length > 0)
            return { outcome: "unchanged" as const, paths: unchanged }
          const version = yield* treeOf(input.versionId)
          const madeOn = yield* treeOf(input.baseVersionId)
          const now = named === "all" ? madeOn : yield* treeOf(copyBase)
          const putting: Array<{
            readonly path: string
            readonly entry: SeenEntry
          }> = []
          const clashes: Array<string> = []
          for (const relative of touched) {
            const there = yield* entryAt(now, relative)
            if (!made.has(relative)) {
              putting.push({ path: relative, entry: there })
              continue
            }
            const kept = yield* entryAt(version, relative)
            if (named === "all") {
              putting.push({ path: relative, entry: kept })
              continue
            }
            const applied = changeOntoBase({
              path: relative,
              madeOn: yield* entryAt(madeOn, relative),
              made: kept,
              now: there,
            })
            if (applied.kind === "clash") clashes.push(relative)
            else
              putting.push({
                path: relative,
                entry: applied.kind === "same" ? kept : applied.entry,
              })
          }
          if (clashes.length > 0)
            return { outcome: "clash" as const, paths: clashes }
          if (named === "all") {
            const base = (yield* repository.getVersion(
              actor,
              decodeVersion(input.baseVersionId),
            )).ref
            yield* recordPulled({
              copyId: copy.copyId,
              base: {
                version: base,
                provider: base.providerRef,
                ...(leftOut.length === 0 ? {} : { leftOut }),
              },
            }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
            yield* callProvider({
              kindId: folder.kindId,
              spaceId: folder.spaceId,
              operation: "resetEditCopy",
              payload: {
                context: providerContext(folder),
                custody: mountGrant(custodyPath(folder), "read_write"),
                copy: mountGrant(copy.path, "read_write"),
                base,
                baseVersion: base.providerRef,
                ...(leftOut.length === 0 ? {} : { leftOutOfCheckout: leftOut }),
              },
            }).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(ResetFolderEditCopyResponseSchema),
              ),
              lacking(folder, "resetEditCopy", "restore a Task's changes"),
            )
          }
          for (const { path: relative, entry } of putting)
            yield* putEntry(copy.path, relative, entry)
          yield* recordPulled({ copyId: copy.copyId, base: null }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
          )
          return { outcome: "restored" as const, paths: touched }
        }),
      ),
    ).pipe(
      Effect.mapError((cause) =>
        mapRuntimeFailure(
          cause,
          "The Task's copy could not be restored to that version.",
        ),
      ),
      Effect.withSpan("copy_on_edit.restore_version"),
    )

  return {
    ...scope,
    taskCopiesHere,
    copyChangedPaths,
    mergeOptionsTaken,
    commitNamedFiles,
    restoreCopyChanges,
    restoreCopyToVersion,
  }
}
