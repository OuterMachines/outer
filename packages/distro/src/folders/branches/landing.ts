import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import {
  decodeSpaceFolderVersion,
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option, Result, Schema } from "effect"
import { arrivalCopyId } from "#outer/folders/branches/arrivals"
import {
  type BranchLanding,
  LANDED_ON_FOLDER,
  landedOnLine,
  landedOnTask,
  landingsOf,
  recordLanding,
} from "#outer/folders/branches/landings"
import {
  type BranchLine,
  lineOptions,
  lineSaid,
  startOf,
} from "#outer/folders/branches/start"
import {
  TaskBranchRefused,
  type TaskBranchesApi,
} from "#outer/folders/branches/task-branches-api"
import {
  copiesNamed,
  type EditCopy,
  markCopiesMerged,
  recordStartedFrom,
} from "#outer/folders/copy-on-edit/copies"
import {
  type FolderMergeOutcome,
  FolderMergeRefused,
} from "#outer/folders/folder-merge-types"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import type { WaitingChange } from "#outer/folders/waiting-changes"
import {
  KeptMerges,
  type WaitsForOwnerFolder,
} from "#outer/folders/waits-for-owner-folder"

const MERGE_TO_FOLDER = "folder"

type Merged = Extract<FolderMergeOutcome, { readonly outcome: "merged" }>
type Options = GatewayJsonObject | undefined
type Landed = FolderMergeOutcome | WaitsForOwnerFolder | KeptMerges

type LineRoute = {
  readonly change: WaitingChange
  readonly copy: EditCopy
  readonly line: BranchLine
}

type TaskRoute = {
  readonly change: WaitingChange
  readonly copy: EditCopy
}

type RoutedMerge = {
  readonly folder: ReadonlyArray<WaitingChange>
  readonly lines: ReadonlyArray<LineRoute>
  readonly tasks: ReadonlyArray<TaskRoute>
  readonly options: Options
}

const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)
const decodeVersionId = Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)

const unreadable = (message: string) => (cause: unknown) =>
  cause instanceof FolderMergeRefused
    ? cause
    : new FolderMergeRefused({ code: "failed", message, cause })

const branchRefused = (cause: TaskBranchRefused) =>
  new FolderMergeRefused({
    code:
      cause.code === "waits"
        ? "busy"
        : cause.code === "conflict"
          ? "failed"
          : "unsupported",
    message: cause.message,
    cause,
  })

function isMerged(landed: Landed): landed is Merged {
  return "outcome" in landed && landed.outcome === "merged"
}

function namedLine(options: Options): BranchLine | undefined {
  const branch = options?.["branch"]
  const bookmark = options?.["bookmark"]
  if (typeof branch === "string") return { key: "branch", name: branch }
  if (typeof bookmark === "string") return { key: "bookmark", name: bookmark }
  return undefined
}

function withoutTo(options: Options) {
  if (options === undefined) return Effect.succeed({ to: undefined, options })
  const { to, ...rest } = options
  if (to !== undefined && to !== MERGE_TO_FOLDER)
    return Effect.fail(
      new FolderMergeRefused({
        code: "unsupported",
        message: `A merge's to takes "${MERGE_TO_FOLDER}", to merge into the Folder a branch that started from another; name a branch to put the changes on one.`,
      }),
    )
  return Effect.succeed({
    to,
    options: Object.keys(rest).length === 0 ? undefined : rest,
  })
}

export function makeBranchLanding(deps: {
  readonly branches: TaskBranchesApi
  readonly folders: Pick<
    SpaceFolderRepositoryApi,
    "getVersion" | "ownerForFolder" | "get"
  >
  readonly runtime: Pick<
    SpaceFolderRuntimeServiceApi,
    "taskBranches" | "baseCopiesOnMerged" | "versionChangedPaths"
  >
  readonly database: SqliteGatewayDatabase["Service"]
}) {
  const { branches, folders, runtime } = deps
  const stored = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(Effect.provideService(SqliteGatewayDatabase, deps.database))

  const landedFromSameBase = (
    change: WaitingChange,
    landing: BranchLanding | undefined,
  ) =>
    landing === undefined
      ? Effect.succeed(undefined)
      : Effect.gen(function* () {
          const version = yield* folders.getVersion(
            yield* folders.ownerForFolder(change.version.ref.folderId),
            yield* decodeVersionId(landing.versionId),
          )
          return version.parentVersionRef?.versionId ===
            change.version.parentVersionRef?.versionId
            ? { version: version.ref, revision: landing.revision }
            : undefined
        }).pipe(Effect.option, Effect.map(Option.getOrUndefined))

  const arrivalsFirst = (taskId: string, merging: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const waiting = yield* runtime.taskBranches
        .waitingOnBranch(taskId)
        .pipe(
          Effect.mapError(
            unreadable("The work that arrived on the Task's branch is unread."),
          ),
        )
      const unpulled = waiting.filter(
        (entry) =>
          entry.pullFirst &&
          (merging.length === 0 || merging.includes(entry.folderId)),
      )
      if (unpulled.length === 0) return yield* Effect.void
      const tasks = [
        ...new Set(
          unpulled.flatMap((entry) =>
            entry.arrivals.map((arrival) => `Task ${arrival.childTaskId}`),
          ),
        ),
      ]
      return yield* new FolderMergeRefused({
        code: "unsupported",
        message: `${tasks.join(" and ")} merged work into this branch that is not in its working copy yet, so nothing was merged. Pull first with tools.files.task action pull, then merge.`,
      })
    })

  const arrivedChanges = (taskId: string, computerId: string) =>
    Effect.gen(function* () {
      const waiting = yield* runtime.taskBranches.waitingOnBranch(taskId)
      const changes = yield* Effect.forEach(
        waiting.filter((entry) => !entry.pullFirst),
        (entry) =>
          Effect.gen(function* () {
            const last = entry.arrivals.at(-1)
            if (last === undefined) return []
            const folderId = yield* decodeFolderId(entry.folderId)
            const version = yield* folders.getVersion(
              yield* folders.ownerForFolder(folderId),
              yield* decodeVersionId(last.versionId),
            )
            const change: WaitingChange = {
              version: decodeSpaceFolderVersion({
                ...version,
                state: "available",
              }),
              copyId: arrivalCopyId({
                parentTaskId: taskId,
                folderId: entry.folderId,
              }),
              computerId,
            }
            return [change]
          }),
      )
      return changes.flat()
    }).pipe(
      Effect.mapError(
        unreadable("The work that arrived on the Task's branch is unread."),
      ),
    )

  const arrivalsLanded = (taskId: string, change: WaitingChange) =>
    Effect.gen(function* () {
      const folderId = change.version.ref.folderId
      if (change.copyId !== arrivalCopyId({ parentTaskId: taskId, folderId }))
        return
      const waiting = (yield* runtime.taskBranches.waitingOnBranch(
        taskId,
      )).find((entry) => entry.folderId === folderId)
      const arrivals = waiting?.arrivals ?? []
      const last = arrivals.findIndex(
        (arrival) => arrival.versionId === change.version.ref.versionId,
      )
      yield* runtime.taskBranches.takenOffBranch(
        arrivals.slice(0, last + 1).map((arrival) => arrival.arrivalId),
      )
    }).pipe(
      Effect.mapError(
        unreadable("The work that landed is still on the Task's branch."),
      ),
    )

  const route = (input: {
    readonly taskId: string
    readonly merging: ReadonlyArray<WaitingChange>
    readonly options: Options
  }) =>
    Effect.gen(function* () {
      const { options, to } = yield* withoutTo(input.options)
      const copies = yield* stored(
        copiesNamed(input.merging.map((change) => change.copyId)),
      )
      const landings = yield* stored(landingsOf(input.taskId))
      const explicit = namedLine(options)
      const folder: Array<WaitingChange> = []
      const lines: Array<LineRoute> = []
      const tasks: Array<TaskRoute> = []
      for (const change of input.merging) {
        const copy = copies.find((held) => held.copyId === change.copyId)
        const start = copy === undefined ? null : startOf(copy)
        const landed = (line: string) =>
          landings.find(
            (landing) =>
              landing.copyId === change.copyId && landing.line === line,
          )
        const knownOn = (line: BranchLine | undefined) =>
          Effect.gen(function* () {
            if (line === undefined) return change
            const before = yield* landedFromSameBase(
              change,
              landed(landedOnLine(line)),
            )
            if (before === undefined || before.revision === null) return change
            const known: WaitingChange = {
              ...change,
              landedBefore: {
                version: before.version,
                revision: before.revision,
              },
            }
            return known
          })
        const known = yield* knownOn(explicit)
        if (copy === undefined || start === null) {
          folder.push(known)
          continue
        }
        const atStart =
          explicit !== undefined &&
          start.kind === "line" &&
          start.key === explicit.key &&
          start.name === explicit.name
        if (to === MERGE_TO_FOLDER || (explicit !== undefined && !atStart)) {
          const before = yield* landedFromSameBase(
            change,
            landed(LANDED_ON_FOLDER),
          )
          folder.push({
            ...known,
            original: before?.version,
            startedElsewhere: true,
            keepsBase: true,
          })
          continue
        }
        if (start.kind === "line") {
          const line = { key: start.key, name: start.name }
          lines.push({ change: yield* knownOn(line), copy, line })
          continue
        }
        const before = yield* landedFromSameBase(
          change,
          landed(landedOnTask(start.taskId)),
        )
        tasks.push({
          change: { ...change, original: before?.version },
          copy,
        })
      }
      const routed: RoutedMerge = { folder, lines, tasks, options }
      return routed
    }).pipe(
      Effect.mapError(unreadable("Where the Task's copies started is unread.")),
    )

  const landedHere = (input: {
    readonly taskId: string
    readonly change: WaitingChange
    readonly line: string
    readonly revision: string | null
    readonly whereStarted: boolean
  }) =>
    Effect.gen(function* () {
      const { change } = input
      yield* stored(
        recordLanding({
          copyId: change.copyId,
          line: input.line,
          taskId: input.taskId,
          folderId: change.version.ref.folderId,
          versionId: change.version.ref.versionId,
          revision: input.revision,
          whereStarted: input.whereStarted,
          landedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        }),
      )
      if (!input.whereStarted) return
      yield* stored(markCopiesMerged({ copyIds: [change.copyId] }))
      yield* runtime.baseCopiesOnMerged({
        taskId: input.taskId,
        merged: [{ copyId: change.copyId, version: change.version.ref }],
      })
    }).pipe(
      Effect.mapError(unreadable("That the changes landed was not recorded.")),
    )

  const toFolderFromNowOn = (copy: EditCopy) =>
    stored(recordStartedFrom({ copyId: copy.copyId, startedFrom: null })).pipe(
      Effect.mapError(
        unreadable("Where the working copy starts was not recorded."),
      ),
    )

  const empty: Merged = {
    outcome: "merged",
    versions: [],
    refused: [],
    onto: [],
    folderWait: null,
  }

  const joined = (left: Merged, right: Merged): Merged => ({
    outcome: "merged",
    versions: [...left.versions, ...right.versions],
    refused: [...left.refused, ...right.refused],
    onto: [...left.onto, ...right.onto],
    folderWait: left.folderWait ?? right.folderWait,
    arrived: [...(left.arrived ?? []), ...(right.arrived ?? [])],
    told: [...(left.told ?? []), ...(right.told ?? [])],
  })

  const landedSaid = (merged: Merged) =>
    [
      ...merged.onto.map(
        (line) =>
          `The changes in ${line.folder} landed on ${line.onto} as ${line.revision}.`,
      ),
      ...(merged.arrived ?? []).map(
        (arrived) =>
          `The changes in ${arrived.folder} landed on ${arrived.onto}.`,
      ),
    ].join(" ")

  const landStarted = <E, R>(input: {
    readonly taskId: string
    readonly routed: RoutedMerge
    readonly land: (
      changes: ReadonlyArray<WaitingChange>,
      options: Options,
    ) => Effect.Effect<Landed, E, R>
  }) =>
    Effect.gen(function* () {
      const { routed, taskId } = input
      let merged: Merged = empty
      const failing = <A, E2, R2>(effect: Effect.Effect<A, E2, R2>) =>
        effect.pipe(
          Effect.mapError((cause) => {
            const said = landedSaid(merged)
            return said !== "" && cause instanceof FolderMergeRefused
              ? new FolderMergeRefused({
                  code: cause.code,
                  message: `${said} The rest did not merge: ${cause.message}`,
                  cause,
                })
              : cause
          }),
        )
      const folder: Array<WaitingChange> = [...routed.folder]
      const lines: Array<LineRoute> = [...routed.lines]
      for (const { change, copy } of routed.tasks) {
        const landed = yield* failing(
          branches
            .land({
              taskId,
              copy,
              original: change.original ?? change.version.parentVersionRef!,
              proposal: change.version.ref,
            })
            .pipe(Effect.mapError(branchRefused)),
        )
        if (landed.kind === "retargeted") {
          merged = joined(merged, { ...empty, told: landed.told })
          if (landed.start?.kind === "line")
            lines.push({
              change,
              copy: { ...copy, startedFrom: landed.start },
              line: { key: landed.start.key, name: landed.start.name },
            })
          else folder.push({ ...change, startedElsewhere: true })
          continue
        }
        yield* landedHere({
          taskId,
          change,
          line: landedOnTask(landed.taskId),
          revision: null,
          whereStarted: true,
        })
        const owner = yield* folders.ownerForFolder(change.version.ref.folderId)
        const { displayName } = yield* folders.get(
          owner,
          change.version.ref.folderId,
        )
        merged = joined(merged, {
          ...empty,
          arrived: [
            {
              folderId: change.version.ref.folderId,
              versionId: change.version.ref.versionId,
              folder: displayName,
              onto: landed.said,
              changed: landed.changed,
            },
          ],
          told: landed.told,
        })
      }
      for (const { change, copy, line } of lines) {
        const landed = yield* failing(
          input.land(
            [{ ...change, onlyExisting: true, startedElsewhere: true }],
            {
              ...routed.options,
              ...lineOptions(line),
            },
          ),
        )
        if (!isMerged(landed)) return landed
        if (landed.onto.length > 0) {
          yield* landedHere({
            taskId,
            change,
            line: landedOnLine(line),
            revision: landed.onto[0]?.revision ?? null,
            whereStarted: true,
          })
          merged = joined(merged, {
            ...landed,
            onto: landed.onto.map((onto) => ({ ...onto, whereStarted: true })),
          })
          continue
        }
        yield* toFolderFromNowOn(copy)
        merged = joined(merged, {
          ...landed,
          told: [
            `${lineSaid(line).replace(/^t/u, "T")}, which your branch started from, is gone, so the changes merged into the Folder, as your later ones will.`,
          ],
        })
      }
      if (folder.length === 0) return merged
      const landed = yield* failing(input.land(folder, routed.options))
      const explicit = namedLine(routed.options)
      const recordMergedChanges = (
        changes: ReadonlyArray<WaitingChange>,
        outcome: Merged,
      ) =>
        Effect.forEach(
          changes,
          (change) =>
            Effect.gen(function* () {
              yield* arrivalsLanded(taskId, change)
              const onLine = outcome.onto.find(
                (onto) => onto.folderId === change.version.ref.folderId,
              )
              if (onLine !== undefined && explicit !== undefined)
                yield* landedHere({
                  taskId,
                  change,
                  line: landedOnLine(explicit),
                  revision: onLine.revision,
                  whereStarted: false,
                })
              else if (change.keepsBase === true)
                yield* landedHere({
                  taskId,
                  change,
                  line: LANDED_ON_FOLDER,
                  revision: null,
                  whereStarted: false,
                })
            }),
          { discard: true },
        )
      if (landed instanceof KeptMerges) {
        for (const entry of landed.each) {
          if (Result.isSuccess(entry.merged) && isMerged(entry.merged.success))
            yield* recordMergedChanges(entry.changes, entry.merged.success)
        }
        const hadEarlier =
          merged.versions.length > 0 ||
          merged.onto.length > 0 ||
          (merged.told?.length ?? 0) > 0
        return hadEarlier
          ? new KeptMerges({
              each: [
                { changes: [], merged: Result.succeed(merged) },
                ...landed.each,
              ],
            })
          : landed
      }
      if (!isMerged(landed)) return landed
      yield* recordMergedChanges(folder, landed)
      return joined(merged, landed)
    }).pipe(
      Effect.mapError((cause) =>
        unreadable("The changes could not be merged where they started.")(
          cause,
        ),
      ),
      Effect.withSpan("folder_merge.land_started"),
    )

  const previewStarted = <E, R>(input: {
    readonly taskId: string
    readonly routed: RoutedMerge
    readonly land: (
      changes: ReadonlyArray<WaitingChange>,
      options: Options,
    ) => Effect.Effect<Landed, E, R>
  }) =>
    Effect.gen(function* () {
      const folder: Array<WaitingChange> = [...input.routed.folder]
      const clean: Array<{
        readonly folderId: string
        readonly paths: ReadonlyArray<string>
      }> = []
      for (const { change, copy } of [
        ...input.routed.lines,
        ...input.routed.tasks,
      ]) {
        const head = yield* branches
          .headOf(copy)
          .pipe(Effect.mapError(branchRefused))
        if (Option.isNone(head)) {
          folder.push({ ...change, startedElsewhere: true })
          continue
        }
        const folderId = change.version.ref.folderId
        const original = change.version.parentVersionRef!
        const tried = yield* runtime.taskBranches.integratesOnto(
          yield* folders.ownerForFolder(folderId),
          {
            taskId: input.taskId,
            original,
            proposal: change.version.ref,
            onto: head.value.version,
          },
        )
        if (tried.outcome === "unsupported")
          return yield* new FolderMergeRefused({
            code: "unsupported",
            message: tried.message,
          })
        if (tried.outcome === "conflict") {
          const conflict: FolderMergeOutcome = {
            outcome: "conflict",
            conflicts: [
              {
                folderId,
                folderVersion: {
                  versionId: head.value.version.versionId,
                  ordinal: head.value.version.ordinal,
                },
                paths: tried.paths,
              },
            ],
          }
          return conflict
        }
        const changed = yield* runtime.versionChangedPaths(
          folderId,
          original.versionId,
          change.version.ref.versionId,
        )
        clean.push({ folderId, paths: Option.getOrElse(changed, () => []) })
      }
      if (folder.length === 0) {
        const all: FolderMergeOutcome = { outcome: "clean", changes: clean }
        return all
      }
      const rest = yield* input.land(folder, input.routed.options)
      return "outcome" in rest && rest.outcome === "clean"
        ? { ...rest, changes: [...clean, ...rest.changes] }
        : rest
    }).pipe(
      Effect.mapError(unreadable("The merge could not be tried.")),
      Effect.withSpan("folder_merge.preview_started"),
    )

  return {
    arrivalsFirst,
    arrivedChanges,
    route,
    landStarted,
    previewStarted,
  }
}
