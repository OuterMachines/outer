import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import { processCopyOnEditLocks } from "#outer/folders/copy-on-edit/first-edit"
import {
  type SpaceFolder,
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { HELD_ASIDE } from "@outer/services/folder-kind/copy-tree"
import {
  heldAsideOfCopy,
  type LeftBehindNews,
} from "#outer/folders/copy-on-edit/held-aside"
import { Cause, Effect, Option, Ref, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { inArray } from "drizzle-orm"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import {
  type EditCopy,
  type EditCopyBase,
  liveCopiesOf,
  recordCopyFetched,
  retireCopies,
} from "#outer/folders/copy-on-edit/copies"
import {
  planPull,
  type PulledPaths,
  type PullPlan,
} from "#outer/folders/copy-on-edit/pull-plan"
import {
  pulledAllOrNothing,
  PullNotApplied,
  pullsFolderOf,
} from "#outer/folders/copy-on-edit/pull-journal"
import { movedCopyBase } from "#outer/folders/service/copy-bases"
import { plainPullReason } from "#outer/folders/service/pull-reason"
import {
  mountGrant,
  providerContext,
  runtimeError,
} from "#outer/folders/service/shared"
import type { FolderRuntimeVersionsScope } from "#outer/folders/service/versions"
import {
  pullArrivals,
  pullHeadOf,
  type TaskPullHeads,
} from "#outer/folders/branches/pulls"
import type { TaskBranchRuntimeApi } from "#outer/folders/branches/runtime"
import { stagingFolderOf } from "#outer/folders/staging-folders"
import * as Crypto from "@outer/utils/crypto"

export type TaskCopyPullResolution = {
  readonly path: string
  readonly take: "task" | "folder"
}

export type TaskCopyPullLine = {
  readonly key: "branch" | "bookmark"
  readonly name: string
}

type FolderPoint = { readonly versionId: string; readonly ordinal: number }

export type TaskCopyFetchedCommit = {
  readonly named: string
  readonly revision: string
}

export type TaskCopyPulled = PulledPaths & {
  readonly folderId: string
  readonly folder: string
  readonly copyRoot: string
  readonly from: FolderPoint
  readonly to: FolderPoint
  readonly current: boolean
  readonly based:
    | "moved"
    | "kept"
    | "clashes"
    | "own_commits"
    | "commits_sit_on_it"
    | "failed"
  readonly keptBecause: string | null
  readonly fetched: TaskCopyFetchedCommit | null
  readonly changedThere: ReadonlyArray<string> | null
  readonly leftBehind: LeftBehindNews | null
  readonly line:
    | (TaskCopyPullLine & { readonly revision: string | null })
    | null
  readonly refused: string | null
  readonly failed: string | null
  readonly source?: string
  readonly arrivedFrom?: ReadonlyArray<string>
}

export type TaskCopyFetchSource =
  | { readonly kind: "folder" }
  | { readonly kind: "line"; readonly line: TaskCopyPullLine }
  | {
      readonly kind: "task"
      readonly taskId: string
      readonly holderTaskId: string
      readonly version?: number | undefined
    }

export type TaskCopyFetched = {
  readonly folderId: string
  readonly folder: string
  readonly from: FolderPoint
  readonly current: boolean
  readonly fetched: TaskCopyFetchedCommit | null
  readonly paths: ReadonlyArray<string> | null
  readonly refused: string | null
  readonly failed: string | null
}

type FetchStart =
  | {
      readonly kind: "version"
      readonly version: SpaceFolderVersionRef
      readonly name: string
      readonly recorded: boolean
    }
  | {
      readonly kind: "line"
      readonly options: Readonly<Record<string, string>>
      readonly folderPath: string
      readonly name: string
    }
  | { readonly kind: "refused"; readonly message: string }

const FOLDER_NAME = "folder"
const TASK_NAME_PREFIX = "task-"

const decodeVersionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)

function leftOutHolds(leftOut: ReadonlyArray<string>, path: string) {
  return leftOut.some(
    (folderPath) => path === folderPath || path.startsWith(`${folderPath}/`),
  )
}

function nameOfLine(line: TaskCopyPullLine) {
  return line.name === FOLDER_NAME ||
    line.name === "base" ||
    line.name.startsWith(`${FOLDER_NAME}/`) ||
    line.name.startsWith("base/") ||
    line.name.startsWith(TASK_NAME_PREFIX)
    ? `${line.key}-${line.name}`
    : line.name
}

function nameOfTask(taskId: string) {
  return `${TASK_NAME_PREFIX}${taskId.split(/[^A-Za-z0-9]+/u).at(-1) ?? taskId}`
}

function pointOf(version: SpaceFolderVersionRef): FolderPoint {
  return { versionId: version.versionId, ordinal: version.ordinal }
}

const NO_PATHS: PulledPaths = {
  taken: [],
  rowsMerged: [],
  linesMerged: [],
  alreadyHeld: [],
  kept: [],
  clashes: [],
  blocked: [],
  unreadable: [],
}

function unsettled(plan: PullPlan) {
  return (
    plan.clashes.length > 0 ||
    plan.blocked.length > 0 ||
    plan.unreadable.length > 0
  )
}

function pathsOf(plan: PullPlan): PulledPaths {
  const { changes: _, ...paths } = plan
  return unsettled(plan)
    ? { ...paths, taken: [], rowsMerged: [], linesMerged: [], alreadyHeld: [] }
    : paths
}

export function makeFolderRuntimePulls(
  scope: FolderRuntimeVersionsScope & {
    readonly taskBranches: TaskBranchRuntimeApi
  },
) {
  const {
    taskBranches,
    folderMergePlumbing,
    repository,
    fileSystem,
    path,
    database,
    localComputer,
    callProvider,
    copyBases,
    custodyPath,
    ownerFolders,
    captureRemoteFolder,
    folderVersionTree,
    versionChangedPaths,
    workspaceRootForComputer,
    digestCrypto,
  } = scope

  const heldAside = path.join(
    workspaceRootForComputer(localComputer.computerId),
    HELD_ASIDE,
  )

  const onDisk = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      FileSystem | Path | Crypto.Crypto | SqliteGatewayDatabase
    >,
  ) =>
    effect.pipe(
      Effect.provideService(FileSystem, fileSystem),
      Effect.provideService(Path, path),
      Effect.provideService(Crypto.Crypto, digestCrypto),
      Effect.provideService(SqliteGatewayDatabase, database),
    )

  const changedPaths = (
    folderId: SpaceFolder["folderId"],
    base: SpaceFolderVersionRef,
    head: SpaceFolderVersionRef,
  ) =>
    versionChangedPaths(folderId, base.versionId, head.versionId).pipe(
      Effect.orElseSucceed(() => Option.none<ReadonlyArray<string>>()),
    )

  const hereCopies = (taskId: string, folderIds?: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const requested = folderIds === undefined ? undefined : new Set(folderIds)
      const copies = (yield* liveCopiesOf(taskId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError((cause) =>
          runtimeError(
            "folder_missing",
            "The Task's copies could not be read.",
            undefined,
            cause,
          ),
        ),
      )).filter(
        (copy) =>
          copy.scope === "task" &&
          copy.computerId === localComputer.computerId &&
          (requested === undefined || requested.has(copy.folderId)),
      )
      if (copies.length === 0) return copies
      const uniqueFolderIds = [...new Set(copies.map((copy) => copy.folderId))]
      const rows = yield* database.db
        .select({
          folderId: outerSpaceFolders.folderId,
          status: outerSpaceFolders.status,
        })
        .from(outerSpaceFolders)
        .where(inArray(outerSpaceFolders.folderId, uniqueFolderIds))
        .all()
        .pipe(
          Effect.mapError((cause) =>
            runtimeError(
              "folder_missing",
              "The Folders of the Task's copies could not be read.",
              undefined,
              cause,
            ),
          ),
        )
      const active = new Set(
        rows
          .filter((row) => row.status === "active")
          .map((row) => row.folderId),
      )
      const retired = copies.filter((copy) => !active.has(copy.folderId))
      if (retired.length > 0) {
        yield* retireCopies({
          where: {
            kind: "copies",
            copyIds: retired.map((copy) => copy.copyId),
          },
          at: new Date().toISOString(),
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.catch((cause) =>
            Effect.logWarning(
              "Live edit copies of revoked Folders could not be retired before reading copies.",
              { taskId, copyIds: retired.map((copy) => copy.copyId), cause },
            ),
          ),
        )
        yield* Effect.logInfo(
          "Retired live edit copies whose Space Folders are no longer active.",
          {
            code: "revoked_folder_copies_retired",
            taskId,
            folderIds: [...new Set(retired.map((copy) => copy.folderId))],
          },
        )
      }
      return copies.filter((copy) => active.has(copy.folderId))
    })

  const opened = (copy: EditCopy) =>
    Effect.gen(function* () {
      const aside = yield* onDisk(heldAsideOfCopy({ heldAside, copy }))
      if (aside.why !== null)
        return yield* new SpaceFolderError({
          code: "confinement_conflict",
          message: `${aside.why}, so nothing was pulled: the pull would read the folders held aside as missing. Outer tries to put them back again at the copy's next checkout or seal.`,
        })
      return aside
    })

  const synced = (folderId: SpaceFolder["folderId"]) =>
    ownerFolders.syncFolderById(folderId).pipe(
      Effect.catch((cause) =>
        Effect.logInfo(
          "The Space's folder on this computer was not read before the pull; the pull takes its last recorded version.",
          { folderId, message: cause.message },
        ),
      ),
      Effect.andThen(captureRemoteFolder(folderId)),
    )

  const fetchedFolder = (input: {
    readonly copy: EditCopy
    readonly folder: SpaceFolder
    readonly version: SpaceFolderVersionRef
  }) =>
    Effect.gen(function* () {
      const answer = yield* copyBases.fetchIntoCopy({
        copy: input.copy,
        folder: input.folder,
        name: FOLDER_NAME,
        source: { version: input.version },
      })
      if (answer.outcome === "unsupported") return null
      yield* onDisk(
        recordCopyFetched({ copy: input.copy, fetched: input.version }),
      )
      return { named: answer.named, revision: answer.revision }
    })

  const fetchedIfItCan = (input: Parameters<typeof fetchedFolder>[0]) =>
    fetchedFolder(input).pipe(
      Effect.catch((cause) =>
        Effect.logInfo(
          "A pull goes on without the Folder's commit under a name in the Task's copy.",
          { copyId: input.copy.copyId, message: cause.message },
        ).pipe(Effect.as(null)),
      ),
    )

  const applied = (input: {
    readonly copy: EditCopy
    readonly plan: PullPlan
    readonly data: ReadonlyArray<string>
    readonly moveBase: Effect.Effect<EditCopyBase | null, Error>
  }) =>
    onDisk(
      pulledAllOrNothing({
        pulls: pullsFolderOf(path, heldAside),
        copy: input.copy,
        changes: input.plan.changes,
        data: input.data,
        moveBase: input.moveBase,
      }),
    )

  const pullLine = (input: {
    readonly copy: EditCopy
    readonly folder: SpaceFolder
    readonly line: TaskCopyPullLine
    readonly resolutions: ReadonlyMap<string, "task" | "folder">
    readonly leftBehind: LeftBehindNews | null
  }) =>
    Effect.gen(function* () {
      const { copy, folder, line } = input
      const base: SpaceFolderVersionRef = copy.base.version
      const answer = (fields: Partial<TaskCopyPulled>): TaskCopyPulled => ({
        ...NO_PATHS,
        folderId: copy.folderId,
        folder: folder.displayName,
        copyRoot: copy.path,
        from: pointOf(base),
        to: pointOf(base),
        current: false,
        based: "kept",
        keptBecause: null,
        fetched: null,
        changedThere: null,
        leftBehind: input.leftBehind,
        line: { ...line, revision: null },
        refused: null,
        failed: null,
        ...fields,
      })
      const folderPath = yield* ownerFolders.folderOnThisComputer(
        folder.folderId,
      )
      if (folderPath === null)
        return answer({
          refused: `The folder of ${folder.displayName} is not on this computer, so nothing can be pulled from its ${line.name} ${line.key} here.`,
        })
      const stagingFolder = stagingFolderOf(
        path,
        workspaceRootForComputer(localComputer.computerId),
      )
      const laidOut = yield* Effect.acquireRelease(
        Effect.gen(function* () {
          const held = path.join(
            stagingFolder,
            yield* digestCrypto.randomUUIDv4,
          )
          yield* fileSystem.makeDirectory(path.join(held, "fork"), {
            recursive: true,
          })
          yield* fileSystem.makeDirectory(path.join(held, "tip"), {
            recursive: true,
          })
          return held
        }),
        (held) =>
          fileSystem
            .remove(held, { recursive: true, force: true })
            .pipe(Effect.ignore),
      )
      const fork = path.join(laidOut, "fork")
      const tip = path.join(laidOut, "tip")
      const response = yield* callProvider({
        kindId: folder.kindId,
        spaceId: folder.spaceId,
        operation: "pullLineChanges",
        payload: {
          context: providerContext(folder),
          custody: mountGrant(custodyPath(folder), "read_write"),
          folder: mountGrant(folderPath, "read_only"),
          copy: mountGrant(copy.path, "read_only"),
          base,
          baseVersion: copy.base.provider,
          options: { [line.key]: line.name },
          fork: mountGrant(fork, "read_write"),
          tip: mountGrant(tip, "read_write"),
        },
      })
      if (response.outcome === "unsupported")
        return answer({ refused: response.message })
      const fetched = yield* copyBases
        .fetchIntoCopy({
          copy,
          folder,
          name: nameOfLine(line),
          source: { options: { [line.key]: line.name }, folderPath },
        })
        .pipe(
          Effect.map((held) =>
            held.outcome === "fetched"
              ? { named: held.named, revision: held.revision }
              : null,
          ),
          Effect.catch((cause) =>
            Effect.logInfo(
              "A pull goes on without the line's commit under a name in the Task's copy.",
              { copyId: copy.copyId, message: cause.message },
            ).pipe(Effect.as(null)),
          ),
        )
      const plan = yield* onDisk(
        planPull({
          copyRoot: copy.path,
          baseTree: yield* fileSystem.realPath(fork),
          headTree: yield* fileSystem.realPath(tip),
          listed: Option.none(),
          leftOut: copy.base.leftOut ?? [],
          resolutions: input.resolutions,
        }),
      )
      const pulled = {
        ...pathsOf(plan),
        fetched,
        line: { ...line, revision: response.revision },
      }
      if (unsettled(plan)) return answer({ ...pulled, based: "clashes" })
      if (plan.changes.length > 0)
        yield* applied({
          copy,
          plan,
          data: [],
          moveBase: Effect.succeed(null),
        })
      return answer({
        ...pulled,
        current: [
          plan.taken,
          plan.rowsMerged,
          plan.linesMerged,
          plan.alreadyHeld,
          plan.kept,
        ].every((paths) => paths.length === 0),
      })
    })

  const pullCopy = (input: {
    readonly copy: EditCopy
    readonly resolutions: ReadonlyMap<string, "task" | "folder">
    readonly line: TaskCopyPullLine | undefined
    readonly heads: TaskPullHeads | undefined
  }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
          input.copy.folderId,
        )
        const aside = yield* opened(input.copy)
        const copy = aside.copy
        const actor = yield* repository.ownerForFolder(folderId)
        const folder: SpaceFolder = yield* repository.get(actor, folderId)
        if (folder.status !== "active") {
          yield* retireCopies({
            where: { kind: "copies", copyIds: [copy.copyId] },
            at: new Date().toISOString(),
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.ignore,
          )
          return null
        }
        if (input.line !== undefined)
          return yield* pullLine({
            copy,
            folder,
            line: input.line,
            resolutions: input.resolutions,
            leftBehind: aside.leftBehind,
          })
        yield* synced(folderId)
        const started = pullHeadOf(input.heads, folderId)
        const asked = started?.kind === "read" ? started : undefined
        const head =
          asked === undefined
            ? (yield* repository.head(actor, folderId)).ref
            : asked.version
        const base: SpaceFolderVersionRef = copy.base.version
        const leftOut = copy.base.leftOut ?? []
        const answer = (
          fields: Partial<TaskCopyPulled> & Pick<TaskCopyPulled, "based">,
        ): TaskCopyPulled => ({
          ...NO_PATHS,
          folderId: copy.folderId,
          folder: folder.displayName,
          copyRoot: copy.path,
          from: pointOf(base),
          to: pointOf(head),
          current: false,
          keptBecause: null,
          fetched: null,
          changedThere: null,
          leftBehind: aside.leftBehind,
          line: null,
          refused: null,
          failed: null,
          ...(asked === undefined ? {} : { source: asked.said }),
          ...fields,
        })
        if (started?.kind === "refused")
          return answer({ based: "kept", refused: started.message })
        const arrivals = yield* pullArrivals({
          copy,
          branches: taskBranches,
          tree: ({ versionId }) =>
            folderVersionTree(actor, {
              folderId,
              versionId: decodeVersionId(versionId),
            }).pipe(Effect.flatMap(fileSystem.realPath)),
          apply: (trees) =>
            Effect.gen(function* () {
              const plan = yield* onDisk(
                planPull({
                  copyRoot: copy.path,
                  ...trees,
                  listed: Option.none(),
                  leftOut,
                  resolutions: input.resolutions,
                }),
              )
              if (!unsettled(plan) && plan.changes.length > 0)
                yield* applied({
                  copy,
                  plan,
                  data: [],
                  moveBase: Effect.succeed(null),
                })
              return plan
            }),
          clashed: unsettled,
        })
        const arrivedFrom = [
          ...new Set(arrivals.taken.map((arrival) => arrival.childTaskId)),
        ]
        const settledArrivals = arrivals.paths.filter(
          (plan) => !unsettled(plan),
        )
        const withArrivals = (
          paths: PulledPaths,
        ): PulledPaths & {
          readonly arrivedFrom?: ReadonlyArray<string>
        } =>
          arrivedFrom.length === 0
            ? paths
            : {
                ...paths,
                arrivedFrom,
                taken: [
                  ...new Set([
                    ...settledArrivals.flatMap((plan) => plan.taken),
                    ...paths.taken,
                  ]),
                ],
                rowsMerged: [
                  ...new Set([
                    ...settledArrivals.flatMap((plan) => plan.rowsMerged),
                    ...paths.rowsMerged,
                  ]),
                ],
                linesMerged: [
                  ...new Set([
                    ...settledArrivals.flatMap((plan) => plan.linesMerged),
                    ...paths.linesMerged,
                  ]),
                ],
              }
        if (arrivals.stopped !== null)
          return answer({
            ...withArrivals(pathsOf(arrivals.stopped)),
            based: "clashes",
            source: "the work that arrived on your branch",
          })
        if (
          head.versionId === base.versionId ||
          (asked !== undefined &&
            head.providerRefDigest === base.providerRefDigest)
        )
          return answer({
            ...withArrivals(NO_PATHS),
            current: arrivedFrom.length === 0,
            based: "kept",
          })
        yield* copyBases.versionHere(folder, head)
        const standing = yield* copyBases.baseStanding({
          copy,
          folder,
          version: head,
        })
        if (standing.outcome === "own_commits") {
          const sitting = yield* copyBases.commitsSittingOn({
            copy,
            folder,
            candidates:
              copy.base.fetched === undefined ? [] : [copy.base.fetched],
          })
          const now = sitting ?? copy
          const fetched = yield* fetchedFolder({
            copy: now,
            folder,
            version: head,
          })
          return answer({
            ...withArrivals(NO_PATHS),
            based: "own_commits",
            keptBecause: standing.message,
            fetched,
            changedThere: Option.getOrNull(
              Option.map(
                yield* changedPaths(folderId, now.base.version, head),
                (paths) =>
                  paths.filter((changed) => !leftOutHolds(leftOut, changed)),
              ),
            ),
          })
        }
        if (standing.outcome === "rebased" && standing.holds === true) {
          yield* copyBases.commitsSittingOn({
            copy,
            folder,
            candidates: [head],
          })
          return answer({
            ...withArrivals(NO_PATHS),
            based: "commits_sit_on_it",
          })
        }
        const fetched = yield* fetchedIfItCan({ copy, folder, version: head })
        const plan = yield* onDisk(
          planPull({
            copyRoot: copy.path,
            baseTree: yield* folderVersionTree(actor, {
              folderId,
              versionId: base.versionId,
            }).pipe(Effect.flatMap(fileSystem.realPath)),
            headTree: yield* folderVersionTree(actor, {
              folderId,
              versionId: head.versionId,
            }).pipe(Effect.flatMap(fileSystem.realPath)),
            listed: yield* changedPaths(folderId, base, head),
            leftOut,
            resolutions: input.resolutions,
          }),
        )
        const paths = withArrivals(pathsOf(plan))
        if (unsettled(plan))
          return answer({ ...paths, fetched, based: "clashes" })
        yield* applied({
          copy,
          plan,
          data: standing.outcome === "rebased" ? (standing.replaces ?? []) : [],
          moveBase:
            standing.outcome === "kept"
              ? Effect.succeed(null)
              : copyBases.moveBase({ copy, folder, version: head }).pipe(
                  Effect.flatMap((moved) =>
                    moved.outcome === "rebased"
                      ? Effect.succeed(
                          movedCopyBase(copy, head, moved.baseVersion),
                        )
                      : Effect.fail(
                          new PullNotApplied({
                            message: `The copy changed while it was pulled: ${moved.message}`,
                          }),
                        ),
                  ),
                ),
        })
        return answer({
          ...paths,
          fetched,
          based: standing.outcome === "kept" ? "kept" : "moved",
          keptBecause: standing.outcome === "kept" ? standing.message : null,
        })
      }),
    ).pipe(Effect.withSpan("copy_on_edit.pull"))

  const underCopyLock = <A, E>(
    copy: EditCopy,
    work: (now: EditCopy) => Effect.Effect<A, E>,
  ) =>
    processCopyOnEditLocks.oneAtATime(
      [copy.taskId, copy.folderId].join("\u0000"),
      Effect.gen(function* () {
        const now = (yield* hereCopies(copy.taskId)).find(
          (held) => held.copyId === copy.copyId,
        )
        if (now === undefined)
          return yield* new SpaceFolderError({
            code: "workspace_generation_stale",
            message: `The Task's copy of ${copy.folderId} was sealed or retired meanwhile, so it was left as it was.`,
          })
        return yield* work(now)
      }),
    )

  const folderNamed = (folderId: string) =>
    Effect.gen(function* () {
      const decoded =
        yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(folderId)
      const actor = yield* repository.ownerForFolder(decoded)
      return (yield* repository.get(actor, decoded)).displayName
    }).pipe(Effect.orElseSucceed(() => folderId))

  const stillUndone = (copyId: string) =>
    fileSystem
      .exists(
        path.join(pullsFolderOf(path, heldAside), encodeURIComponent(copyId)),
      )
      .pipe(Effect.orElseSucceed(() => false))

  const failedCopy = (
    what: "pull" | "fetch",
    copy: EditCopy,
    cause: Cause.Cause<unknown>,
  ) =>
    Effect.gen(function* () {
      const folder = yield* folderNamed(copy.folderId)
      const undone = !(yield* stillUndone(copy.copyId))
      yield* Effect.logWarning(
        what === "pull"
          ? "A pull into a Task's copy failed; the copy is as it was before it."
          : "A fetch into a Task's copy failed; no file of the copy changed.",
        {
          taskId: copy.taskId,
          folderId: copy.folderId,
          folder,
          putBack: undone,
          cause,
        },
      )
      return {
        folder,
        reason: undone
          ? plainPullReason(Cause.squash(cause))
          : `${plainPullReason(Cause.squash(cause))} The copy could not be put back yet; Outer tries again when it is next opened, before anything else.`,
      }
    })

  const pullTaskCopy = (input: {
    readonly taskId: string
    readonly folderIds?: ReadonlyArray<string> | undefined
    readonly resolutions: ReadonlyArray<TaskCopyPullResolution>
    readonly line?: TaskCopyPullLine | undefined
    readonly heads?: TaskPullHeads | undefined
  }) =>
    Effect.gen(function* () {
      const copies = yield* hereCopies(input.taskId, input.folderIds)
      const resolutions = new Map(
        input.resolutions.map((resolution) => [
          resolution.path,
          resolution.take,
        ]),
      )
      const pulled = yield* Effect.forEach(copies, (copy) =>
        underCopyLock(copy, (now) =>
          pullCopy({
            copy: now,
            resolutions,
            line: input.line,
            heads: input.heads,
          }),
        ).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : failedCopy("pull", copy, cause).pipe(
                  Effect.map(
                    ({ folder, reason }): TaskCopyPulled => ({
                      ...NO_PATHS,
                      folderId: copy.folderId,
                      folder,
                      copyRoot: copy.path,
                      from: pointOf(copy.base.version),
                      to: pointOf(copy.base.version),
                      current: false,
                      based: "failed",
                      keptBecause: null,
                      fetched: null,
                      changedThere: null,
                      leftBehind: null,
                      line:
                        input.line === undefined
                          ? null
                          : { ...input.line, revision: null },
                      refused: null,
                      failed: reason,
                    }),
                  ),
                ),
          ),
        ),
      )
      return pulled.filter(
        (folderPath): folderPath is TaskCopyPulled => folderPath !== null,
      )
    })

  const fetchStartOf = (input: {
    readonly copy: EditCopy
    readonly folder: SpaceFolder
    readonly actor: OwnerPrincipalRef
    readonly source: TaskCopyFetchSource
  }) =>
    Effect.gen(function* (): Effect.fn.Return<FetchStart, Error> {
      const { actor, copy, folder, source } = input
      if (source.kind === "folder") {
        yield* synced(folder.folderId)
        return {
          kind: "version",
          version: (yield* repository.head(actor, folder.folderId)).ref,
          name: FOLDER_NAME,
          recorded: true,
        }
      }
      if (source.kind === "line") {
        const folderPath = yield* ownerFolders.folderOnThisComputer(
          folder.folderId,
        )
        return folderPath === null
          ? {
              kind: "refused",
              message: `The folder of ${folder.displayName} is not on this computer, so its ${source.line.name} ${source.line.key} cannot be fetched here.`,
            }
          : {
              kind: "line",
              options: { [source.line.key]: source.line.name },
              folderPath,
              name: nameOfLine(source.line),
            }
      }
      const started = yield* Ref.get(folderMergePlumbing).pipe(
        Effect.flatMap((plumbing) =>
          plumbing.taskBranches.start({
            taskId: copy.taskId,
            folderId: copy.folderId,
            asked: {
              kind: "task",
              taskId: source.taskId,
              ...(source.version === undefined
                ? {}
                : { version: source.version }),
            },
          }),
        ),
        Effect.map((start) =>
          start === null
            ? ({
                kind: "refused",
                message: `Task ${source.taskId}'s branch of ${folder.displayName} holds nothing to bring in.`,
              } satisfies FetchStart)
            : ({
                kind: "version",
                version: start.version,
                name: nameOfTask(source.taskId),
                recorded: false,
              } satisfies FetchStart),
        ),
        Effect.catchTag("TaskBranchRefused", (refusal) =>
          Effect.succeed({
            kind: "refused",
            message: refusal.message,
          } satisfies FetchStart),
        ),
      )
      return started
    })

  const fetchCopy = (copy: EditCopy, source: TaskCopyFetchSource) =>
    Effect.gen(function* () {
      const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
        copy.folderId,
      )
      const actor = yield* repository.ownerForFolder(folderId)
      const folder: SpaceFolder = yield* repository.get(actor, folderId)
      const leftOut = copy.base.leftOut ?? []
      const shown = (paths: ReadonlyArray<string>) =>
        paths.filter((changed) => !leftOutHolds(leftOut, changed))
      const answer = (fields: Partial<TaskCopyFetched>): TaskCopyFetched => ({
        folderId: copy.folderId,
        folder: folder.displayName,
        from: pointOf(copy.base.version),
        current: false,
        fetched: null,
        paths: null,
        refused: null,
        failed: null,
        ...fields,
      })
      const start = yield* fetchStartOf({ copy, folder, actor, source })
      if (start.kind === "refused") return answer({ refused: start.message })
      if (
        start.kind === "version" &&
        start.version.versionId === copy.base.version.versionId
      )
        return answer({ current: true, paths: [] })
      const held = yield* copyBases.fetchIntoCopy({
        copy,
        folder,
        name: start.name,
        source:
          start.kind === "version"
            ? { version: start.version }
            : { options: start.options, folderPath: start.folderPath },
      })
      if (held.outcome === "fetched") {
        if (start.kind === "version" && start.recorded)
          yield* onDisk(recordCopyFetched({ copy, fetched: start.version }))
        return answer({
          fetched: { named: held.named, revision: held.revision },
          paths: shown(held.paths),
        })
      }
      if (start.kind === "line") return answer({ refused: held.message })
      const paths = yield* changedPaths(
        folderId,
        copy.base.version,
        start.version,
      )
      return answer({ paths: Option.getOrNull(Option.map(paths, shown)) })
    }).pipe(Effect.withSpan("copy_on_edit.fetch"))

  const fetchIntoTaskCopy = (input: {
    readonly taskId: string
    readonly source: TaskCopyFetchSource
  }) =>
    Effect.gen(function* () {
      const copies = yield* hereCopies(input.taskId)
      return yield* Effect.forEach(copies, (copy) =>
        underCopyLock(copy, (now) =>
          opened(now).pipe(
            Effect.flatMap((aside) => fetchCopy(aside.copy, input.source)),
          ),
        ).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : failedCopy("fetch", copy, cause).pipe(
                  Effect.map(
                    ({ folder, reason }): TaskCopyFetched => ({
                      folderId: copy.folderId,
                      folder,
                      from: pointOf(copy.base.version),
                      current: false,
                      fetched: null,
                      paths: null,
                      refused: null,
                      failed: reason,
                    }),
                  ),
                ),
          ),
        ),
      )
    })

  const landedWith = (
    folderId: SpaceFolder["folderId"],
    actor: OwnerPrincipalRef,
    version: SpaceFolderVersionRef,
  ) =>
    Effect.gen(function* () {
      const head = (yield* repository.head(actor, folderId)).ref
      if (head.versionId === version.versionId) return version
      const between = yield* changedPaths(folderId, version, head)
      return Option.exists(between, (paths) => paths.length === 0)
        ? head
        : version
    })

  const baseCopyOnMerged = (copy: EditCopy, merged: SpaceFolderVersionRef) =>
    Effect.gen(function* () {
      const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
        copy.folderId,
      )
      const actor = yield* repository.ownerForFolder(folderId)
      const folder: SpaceFolder = yield* repository.get(actor, folderId)
      const landed = yield* landedWith(folderId, actor, merged)
      const first = yield* copyBases.moveBase({ copy, folder, version: landed })
      const onLanded =
        first.outcome === "rebased" || landed.versionId === merged.versionId
      const version = onLanded ? landed : merged
      const rebased = onLanded
        ? first
        : yield* copyBases.moveBase({ copy, folder, version })
      if (rebased.outcome !== "rebased") {
        yield* Effect.logInfo(
          "A merged edit copy keeps its base, so its next merge carries what merged again beside what is new.",
          { copyId: copy.copyId, why: rebased.message },
        )
        return
      }
      yield* copyBases.recordBase(
        copy,
        movedCopyBase(copy, version, rebased.baseVersion),
      )
    })

  const baseCopiesOnMerged = (input: {
    readonly taskId: string
    readonly merged: ReadonlyArray<{
      readonly copyId: string
      readonly version: SpaceFolderVersionRef
    }>
  }) =>
    Effect.forEach(
      input.merged,
      (merged) =>
        Effect.gen(function* () {
          const copy = (yield* hereCopies(input.taskId)).find(
            (held) => held.copyId === merged.copyId,
          )
          if (copy === undefined) return
          yield* processCopyOnEditLocks.oneAtATime(
            [copy.taskId, copy.folderId].join("\u0000"),
            baseCopyOnMerged(copy, merged.version),
          )
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A merged edit copy could not be based on what it merged, so its next merge carries that again beside what is new.",
                  { copyId: merged.copyId, cause },
                ),
          ),
        ),
      { discard: true },
    )

  return { ...scope, pullTaskCopy, fetchIntoTaskCopy, baseCopiesOnMerged }
}
