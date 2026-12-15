import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import {
  SpaceFolderIdSchema,
  SpaceFolderSpaceIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import type { SealedEditCopy, TaskView } from "@outer/gate/contracts/task"
import { Clock, Duration, Effect, Option, Schema } from "effect"
import { diskIsFull } from "#outer/database/disk-full"
import {
  type EditCopy,
  liveUsesOf,
  retireCopies,
} from "#outer/folders/copy-on-edit/copies"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { FolderMerge } from "#outer/folders/folder-merge"
import {
  type FolderMergeOutcome,
  FolderMergeRefused,
  type FolderMergeResolution,
} from "#outer/folders/folder-merge-types"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  type SealedTaskCopy,
  SpaceFolderRuntimeService,
} from "#outer/folders/service"
import { arrivalsUnmerged } from "#outer/folders/branches/unmerged"
import { dropArrivalsOfFolder } from "#outer/folders/branches/arrivals"
import { dropLandingsOfFolder } from "#outer/folders/branches/landings"
import {
  COPY_EDIT_LOCK_WITHIN,
  processCopyOnEditLocks,
} from "#outer/folders/copy-on-edit/first-edit"
import type {
  DroppedBranch,
  MergedFolder,
  RestoredFolder,
  RestoreTarget,
  TaskMergeRequest,
  TaskMergeResult,
  UnmergedChanges,
} from "#outer/folders/task-merge-types"
import { waitsToLand } from "#outer/folders/task-merge-types"
import {
  dropWaitingMerge,
  keepLineMerge,
  keepWaitingMerge,
  lineMergesOf,
  type WaitingMerge,
  waitingMergesOf,
} from "#outer/folders/waiting-merges"
import { touchesGuardedPath } from "#outer/spaces/space-rules-change-ask"
import { inLeftOut } from "#outer/folders/copy-on-edit/place-holds"
import { branchVersionName } from "#outer/folders/branch-versions"
import { makeTaskBranchVersions } from "#outer/folders/task-branch-versions"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"

const MOVED_TRIES = 3
const MOVED_RETRY = Duration.millis(150)
const DROP_BRANCH_SUMMARY_WITHIN = Duration.seconds(20)

const decodeFolderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)
const decodeVersionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)

const WAITS_FOR_APPROVAL = "a change in it waits for your person's approval"

function leavesOf(paths: ReadonlyArray<string>) {
  const above = new Set(
    paths.flatMap((path) =>
      path
        .split("/")
        .slice(0, -1)
        .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
    ),
  )
  return paths.filter((path) => !above.has(path))
}

function refusedWith(message: string) {
  return (cause: unknown) =>
    cause instanceof FolderMergeRefused
      ? cause
      : new FolderMergeRefused({
          code: "failed",
          message:
            cause instanceof Error && cause.message !== ""
              ? cause.message
              : message,
          cause,
        })
}

function sealedEditCopyOf(
  copy: SealedTaskCopy,
  sealedVersionId: string,
): SealedEditCopy {
  return {
    copyId: copy.copyId,
    folderId: copy.folderId,
    computerId: copy.computerId,
    baseVersionId: copy.baseVersionId,
    sealedVersionId,
  }
}

type ReadyToLand = {
  readonly sealed: SealedTaskCopy
  readonly copy: SealedEditCopy
  readonly waiting: WaitingMerge | undefined
  readonly named: ReadonlyArray<string> | undefined
}

export const makeTaskMerges = (asking: {
  readonly askRules: (
    taskId: string,
    sealed: ReadonlyArray<SealedTaskCopy>,
  ) => Effect.Effect<
    boolean,
    { readonly message: string; readonly refused?: boolean }
  >
}) =>
  Effect.gen(function* () {
    const merges = yield* FolderMerge
    const runtime = yield* SpaceFolderRuntimeService
    const folders = yield* SpaceFolderRepository
    const queries = yield* TaskQueryService
    const commands = yield* TaskCommandService
    const local = yield* LocalComputerIdentity
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const versions = yield* makeTaskBranchVersions
    const now = Clock.currentTimeMillis.pipe(
      Effect.map((millis) => new Date(millis).toISOString()),
    )
    const stored = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
      effect.pipe(Effect.provideService(SqliteGatewayDatabase, database))

    const taskOf = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.mapError(refusedWith("The Task is unreadable.")),
        Effect.flatMap((found) =>
          Option.isNone(found)
            ? Effect.fail(
                new FolderMergeRefused({
                  code: "not_waiting",
                  message: `Task ${taskId} was not found.`,
                }),
              )
            : Effect.succeed(found.value),
        ),
      )

    const ownerOf = (taskId: string) =>
      queries.getTaskOwnerBinding(taskId).pipe(
        Effect.mapError(refusedWith("The Task's owner could not be read.")),
        Effect.flatMap((binding) =>
          binding === null
            ? Effect.fail(
                new FolderMergeRefused({
                  code: "not_authorized",
                  message:
                    "The Task's root Task has no owner, so nothing merges for it.",
                }),
              )
            : Effect.succeed(binding.ownerPrincipal),
        ),
      )

    const copiesHere = (taskId: string) =>
      Effect.gen(function* () {
        const here = (yield* local.current()).computerId
        const live = (yield* stored(liveUsesOf(taskId))).filter(
          (copy) => copy.computerId === here,
        )
        const copies = live.filter((copy) => copy.scope === "task")
        return [
          ...copies,
          ...(yield* runtime.heldFiles(taskId)).flatMap((branch) =>
            branch.computerId !== here ||
            branch.paths.length === 0 ||
            copies.some((copy) => copy.folderId === branch.folderId)
              ? []
              : live.filter((use) => use.copyId === branch.copyId),
          ),
        ]
      }).pipe(Effect.mapError(refusedWith("The Task's copies are unreadable.")))

    const sealCopy = (
      task: TaskView,
      copies: ReadonlyArray<EditCopy>,
      copy: EditCopy,
      mergeFollows: boolean,
    ) =>
      Effect.gen(function* () {
        const [sealed] = yield* runtime.sealTaskCopies(
          yield* ownerOf(task.taskId),
          {
            taskId: task.taskId,
            title: redactCredentialTextForModel(
              task.title ?? `Sealed for ${task.taskId}`,
            ),
            which: "all",
            withheld: copies.flatMap((other) =>
              other.copyId === copy.copyId ? [] : [other.copyId],
            ),
            folderIds: [copy.folderId],
            mergeFollows,
          },
        )
        return sealed ?? null
      }).pipe(
        Effect.mapError(
          refusedWith("The Task's copy could not be read as it is now."),
        ),
      )

    const waitingOf = (taskId: string) =>
      stored(waitingMergesOf(taskId)).pipe(
        Effect.mapError(
          refusedWith("The Task's waiting merges are unreadable."),
        ),
      )

    const spaceFolderIdOf = (task: TaskView) =>
      folders
        .spaceFolder(
          Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
            task.identity.spaceId,
          ),
        )
        .pipe(
          Effect.map((folder) => folder?.folderId ?? null),
          Effect.orElseSucceed(() => null),
        )

    const changedBetween = (folderId: string, before: string, after: string) =>
      before === after
        ? Effect.succeed(new Set<string>())
        : runtime
            .versionChangedPaths(
              decodeFolderId(folderId),
              decodeVersionId(before),
              decodeVersionId(after),
            )
            .pipe(
              Effect.map(
                Option.match({
                  onNone: () => null,
                  onSome: (paths) => new Set(paths),
                }),
              ),
            )

    const heldAt = (copy: EditCopy, versionId: string, sealed: string) =>
      Effect.gen(function* () {
        const carried = yield* runtime.copyChangedPaths({ copy, versionId })
        const since = yield* changedBetween(copy.folderId, versionId, sealed)
        return Option.isNone(carried) || since === null
          ? []
          : carried.value.filter((path) => !since.has(path))
      })

    const unmergedIn = (input: {
      readonly copy: EditCopy
      readonly sealedVersionId: string
      readonly waiting: WaitingMerge | undefined
      readonly guarded: boolean
    }) =>
      Effect.gen(function* () {
        const { copy, sealedVersionId } = input
        const changed = yield* runtime.copyChangedPaths({
          copy,
          versionId: sealedVersionId,
        })
        if (Option.isNone(changed)) return null
        const own = input.guarded
          ? changed.value.filter((path) => !touchesGuardedPath(path))
          : changed.value
        if (own.length === 0) return []
        const folderId = decodeFolderId(copy.folderId)
        const head = yield* folders.head(
          yield* folders.ownerForFolder(folderId),
          folderId,
        )
        const apart =
          head.ref.versionId === copy.base.version.versionId
            ? null
            : yield* changedBetween(
                copy.folderId,
                head.ref.versionId,
                sealedVersionId,
              )
        const kept = new Set<string>()
        for (const landed of [
          ...(yield* stored(lineMergesOf(copy.copyId))).map(
            (line) => line.versionId,
          ),
          ...(input.waiting?.copy.copyId === copy.copyId
            ? [input.waiting.copy.sealedVersionId]
            : []),
        ])
          if (landed !== null)
            for (const path of yield* heldAt(copy, landed, sealedVersionId))
              kept.add(path)
        return leavesOf(
          own.filter(
            (path) => (apart === null || apart.has(path)) && !kept.has(path),
          ),
        )
      })

    const unmerged = (input: {
      readonly taskId: string
      readonly sealed?: ReadonlyArray<SealedEditCopy> | undefined
    }): Effect.Effect<UnmergedChanges, FolderMergeRefused> =>
      Effect.gen(function* () {
        const copies = yield* copiesHere(input.taskId)
        const waiting = yield* waitingOf(input.taskId)
        const found: Array<UnmergedChanges["folders"][number]> = []
        if (copies.length > 0) {
          const task = yield* taskOf(input.taskId)
          const spaceFolderId = yield* spaceFolderIdOf(task)
          for (const copy of copies) {
            const given = input.sealed?.find(
              (sealed) => sealed.copyId === copy.copyId,
            )
            const sealedVersionId =
              input.sealed === undefined
                ? ((yield* sealCopy(task, copies, copy, false))
                    ?.sealedVersionId ?? null)
                : (given?.sealedVersionId ?? null)
            if (sealedVersionId === null) continue
            const paths = yield* unmergedIn({
              copy,
              sealedVersionId,
              waiting: waiting.find((held) => held.folderId === copy.folderId),
              guarded: copy.folderId === spaceFolderId,
            })
            if (paths === null || paths.length > 0)
              found.push({ folderId: copy.folderId, paths: paths ?? [] })
          }
        }
        for (const arrived of yield* arrivalsUnmerged({
          runtime,
          taskId: input.taskId,
        })) {
          const at = found.findIndex(
            (folder) => folder.folderId === arrived.folderId,
          )
          const earlier = at === -1 ? [] : (found[at]?.paths ?? [])
          const paths = [...new Set([...earlier, ...arrived.paths])].toSorted()
          if (at === -1) found.push({ folderId: arrived.folderId, paths })
          else found[at] = { folderId: arrived.folderId, paths }
        }
        return {
          folders: found,
          waiting: waiting.map((held) => ({
            folderId: held.folderId,
            reason: held.reason,
          })),
        }
      }).pipe(
        Effect.mapError(
          refusedWith("The Task's unmerged changes could not be read."),
        ),
        Effect.withSpan("task_merges.unmerged"),
      )

    const landOne = (input: {
      readonly taskId: string
      readonly copy: SealedEditCopy
      readonly options: GatewayJsonObject | undefined
      readonly resolutions: ReadonlyArray<FolderMergeResolution> | undefined
      readonly preview: boolean
      readonly diffs: boolean
    }) => {
      const tried = (
        tries: number,
      ): Effect.Effect<FolderMergeOutcome, FolderMergeRefused> =>
        merges
          .merge({
            taskId: input.taskId,
            copies: [input.copy],
            options: input.options,
            resolutions: input.resolutions,
            preview: input.preview,
            diffs: input.diffs,
          })
          .pipe(
            Effect.catchIf(
              (cause) =>
                cause.code === "busy" &&
                cause.moved === true &&
                tries < MOVED_TRIES,
              () =>
                Effect.sleep(MOVED_RETRY).pipe(
                  Effect.andThen(tried(tries + 1)),
                ),
            ),
          )
      return tried(1)
    }

    const folderOutcome = (
      folderId: string,
      outcome: FolderMergeOutcome,
      named: ReadonlyArray<string> | undefined,
    ): MergedFolder => {
      if (outcome.outcome === "conflict") {
        const [conflict] = outcome.conflicts
        return {
          outcome: "conflict",
          folderId,
          folderVersion: conflict?.folderVersion ?? {
            versionId: "",
            ordinal: 0,
          },
          paths: outcome.conflicts.flatMap((clash) => clash.paths),
        }
      }
      if (outcome.outcome === "clean")
        return {
          outcome: "clean",
          folderId,
          changes: outcome.changes,
        }
      if (outcome.refused.length > 0)
        return {
          outcome: "refused",
          folderId,
          code: "not_authorized",
          message: "this Task is no longer allowed to change that Folder here.",
        }
      return {
        outcome: "merged",
        folderId,
        version: outcome.versions[0],
        onto: outcome.onto[0],
        arrived: outcome.arrived ?? [],
        told: outcome.told ?? [],
        paths: named,
        folderWait: outcome.folderWait,
      }
    }

    const landed = (input: {
      readonly taskId: string
      readonly copy: SealedEditCopy
      readonly outcome: FolderMergeOutcome
    }) =>
      input.outcome.outcome !== "merged"
        ? Effect.void
        : Effect.gen(function* () {
            yield* versions.recordChanged({
              taskId: input.taskId,
              kind: "merge",
              attemptId: null,
              sealed: [input.copy],
            })
            if (
              input.outcome.outcome !== "merged" ||
              input.outcome.onto.length === 0
            )
              return
            yield* stored(
              keepLineMerge({
                taskId: input.taskId,
                folderId: input.copy.folderId,
                copyId: input.copy.copyId,
                versionId: String(input.copy.sealedVersionId),
                at: yield* now,
              }),
            )
          }).pipe(
            Effect.mapError(
              refusedWith("That the changes are on the branch was not kept."),
            ),
          )

    const landWaiting = (waiting: WaitingMerge) =>
      Effect.gen(function* () {
        if (
          waiting.approval &&
          (yield* asking
            .askRules(waiting.taskId, [{ ...waiting.copy, changeSet: null }])
            .pipe(Effect.orElseSucceed(() => false)))
        )
          return yield* new FolderMergeRefused({
            code: "unpinned",
            message: WAITS_FOR_APPROVAL,
            approval: true,
          })
        const outcome = yield* landOne({
          taskId: waiting.taskId,
          copy: waiting.copy,
          options: waiting.options ?? undefined,
          resolutions: undefined,
          preview: false,
          diffs: false,
        })
        yield* landed({ taskId: waiting.taskId, copy: waiting.copy, outcome })
        return folderOutcome(waiting.folderId, outcome, undefined)
      })

    const noteClashes = (
      taskId: string,
      results: ReadonlyArray<MergedFolder>,
    ) => {
      const paths = results.flatMap((result) =>
        result.outcome === "conflict" ? result.paths : [],
      )
      return commands
        .setMergeNote({
          taskId,
          note: paths.length === 0 ? null : { kind: "merge_clashed", paths },
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("A Task's merge was not noted on it.", {
              taskId,
              message: cause.message,
            }),
          ),
        )
    }

    const nothingChanged = (
      folderId: string,
      paths: ReadonlyArray<string>,
      doing: "merge" | "restore",
    ) =>
      new FolderMergeRefused({
        code: "not_waiting",
        message: `unchanged: ${paths
          .map((path) => (path === "" ? "the whole Folder" : path))
          .join(
            ", ",
          )} has no change to ${doing}, so nothing was ${doing === "merge" ? "merged" : "restored"}.`,
        named: { folderId, paths },
      })

    const withoutCopy = (
      named: TaskMergeRequest["named"],
      copies: ReadonlyArray<EditCopy>,
    ) =>
      named?.find(
        (entry) => !copies.some((copy) => copy.folderId === entry.folderId),
      )

    const sealedToLand = (input: {
      readonly request: TaskMergeRequest
      readonly task: TaskView
      readonly copies: ReadonlyArray<EditCopy>
      readonly copy: EditCopy
      readonly waiting: WaitingMerge | undefined
    }) =>
      Effect.gen(function* () {
        const { copies, copy, request, task, waiting } = input
        const paths = request.named?.find(
          (entry) => entry.folderId === copy.folderId,
        )?.paths
        const whole = paths === undefined || paths.includes("")
        const sealed = yield* sealCopy(
          task,
          copies,
          copy,
          request.preview !== true && whole,
        )
        if (sealed === null || sealed.sealedVersionId === null)
          return paths === undefined
            ? null
            : yield* nothingChanged(copy.folderId, paths, "merge")
        if (whole)
          return {
            sealed,
            copy: sealedEditCopyOf(sealed, sealed.sealedVersionId),
            waiting,
            named: undefined,
          } satisfies ReadyToLand
        if (copy.scope === "held") {
          const held = yield* runtime.commitHeldPaths({
            taskId: task.taskId,
            folderId: decodeFolderId(copy.folderId),
            title: redactCredentialTextForModel(
              task.title ?? `Sealed for ${task.taskId}`,
            ),
            names: paths,
          })
          if (held.outcome === "unchanged")
            return yield* nothingChanged(copy.folderId, held.paths, "merge")
          const version = held.committed.sealedVersionId
          return version === null
            ? null
            : ({
                sealed: held.committed,
                copy: sealedEditCopyOf(held.committed, version),
                waiting,
                named: held.paths,
              } satisfies ReadyToLand)
        }
        const pinned =
          waiting?.copy.copyId === copy.copyId
            ? waiting.copy.sealedVersionId
            : null
        const committed = yield* runtime.commitNamedFiles({
          taskId: task.taskId,
          title: redactCredentialTextForModel(
            task.title ?? `Sealed for ${task.taskId}`,
          ),
          copyId: copy.copyId,
          folderId: copy.folderId,
          sealedVersionId: sealed.sealedVersionId,
          paths,
          over:
            pinned === null
              ? null
              : (yield* folders.getVersion(
                  yield* folders.ownerForFolder(decodeFolderId(copy.folderId)),
                  decodeVersionId(pinned),
                )).ref,
        })
        if (committed.outcome === "unchanged")
          return yield* nothingChanged(copy.folderId, committed.paths, "merge")
        if (committed.outcome === "own_commits")
          return yield* new FolderMergeRefused({
            code: "unsupported",
            message:
              "own_commits: your working copy has commits of your own, which merge as they are, so some of its files cannot be merged by name. Merge without paths, or undo the commits with your own git or jj (the files stay) and name the files again.",
          })
        const version = committed.committed.sealedVersionId
        return version === null
          ? null
          : ({
              sealed: committed.committed,
              copy: sealedEditCopyOf(committed.committed, version),
              waiting,
              named: committed.paths,
            } satisfies ReadyToLand)
      })

    const optionsTakenBy = (
      ready: ReadonlyArray<ReadyToLand>,
      options: GatewayJsonObject | undefined,
    ) =>
      Effect.gen(function* () {
        const without = new Set<string>()
        if (options === undefined) return without
        const sentences = new Set<string>()
        for (const { copy } of ready) {
          const taken = yield* runtime.mergeOptionsTaken({
            folderId: copy.folderId,
            options,
          })
          if (taken.takes) continue
          without.add(copy.folderId)
          sentences.add(taken.message)
        }
        if (ready.length > 0 && without.size === ready.length)
          return yield* new FolderMergeRefused({
            code: "unsupported",
            message: `options: no Folder you changed takes these options, so nothing was merged. ${[...sentences].join(" ")}`,
          })
        return without
      })

    const rulesOf = (taskId: string, sealed: SealedTaskCopy) =>
      asking.askRules(taskId, [sealed]).pipe(
        Effect.map((waits) => ({ waits, refused: null })),
        Effect.catch((cause) =>
          Effect.succeed({
            waits: false,
            refused:
              cause.refused === true
                ? `its change to this Space's rules was refused, so it was not applied and nobody was asked: ${cause.message} Correct it or put the rules back as they were, then merge again.`
                : cause.message,
          }),
        ),
      )

    const landReady = (input: {
      readonly request: TaskMergeRequest
      readonly ready: ReadyToLand
      readonly options: GatewayJsonObject | undefined
    }) =>
      Effect.gen(function* () {
        const { options, ready, request } = input
        const { copy, named, waiting } = ready
        const waits = (reason: string, approval: boolean) =>
          Effect.gen(function* () {
            yield* stored(
              keepWaitingMerge({
                mergeId: yield* crypto.randomUUIDv4,
                taskId: request.taskId,
                attemptId: request.attemptId,
                copy,
                options,
                approval,
                reason,
                at: yield* now,
              }),
            )
            return {
              outcome: "waits",
              folderId: copy.folderId,
              reason,
              approval,
              replaces: waiting !== undefined,
              paths: named,
            } satisfies MergedFolder
          }).pipe(
            Effect.mapError(
              refusedWith("The merge that has to wait was not recorded."),
            ),
          )
        const refusedHere = (
          code: FolderMergeRefused["code"],
          message: string,
        ): MergedFolder => ({
          outcome: "refused",
          folderId: copy.folderId,
          code,
          message,
        })
        if (request.preview !== true) {
          const rules = yield* rulesOf(request.taskId, ready.sealed)
          if (rules.refused !== null)
            return refusedHere("failed", rules.refused)
          if (rules.waits) return yield* waits(WAITS_FOR_APPROVAL, true)
        }
        const tried = yield* landOne({
          taskId: request.taskId,
          copy,
          options,
          resolutions: request.resolutions,
          preview: request.preview === true,
          diffs: request.diffs === true,
        }).pipe(Effect.result)
        if (tried._tag === "Failure") {
          if (diskIsFull(tried.failure)) return yield* tried.failure
          return request.preview !== true &&
            request.waits !== false &&
            request.resolutions === undefined &&
            waitsToLand(tried.failure)
            ? yield* waits(tried.failure.message, false)
            : refusedHere(tried.failure.code, tried.failure.message)
        }
        yield* landed({
          taskId: request.taskId,
          copy,
          outcome: tried.success,
        })
        if (waiting !== undefined && request.preview !== true)
          yield* stored(dropWaitingMerge(waiting)).pipe(
            Effect.mapError(
              refusedWith("The merge that waited was not taken."),
            ),
          )
        return folderOutcome(copy.folderId, tried.success, named)
      })

    const mergeNow = (
      request: TaskMergeRequest,
    ): Effect.Effect<TaskMergeResult, FolderMergeRefused> =>
      Effect.gen(function* () {
        const task = yield* taskOf(request.taskId)
        const copies = yield* copiesHere(request.taskId)
        const waiting = yield* waitingOf(request.taskId)
        const without = withoutCopy(request.named, copies)
        if (without !== undefined)
          return yield* nothingChanged(without.folderId, without.paths, "merge")
        const results: Array<MergedFolder> = []
        const ready: Array<ReadyToLand> = []
        for (const copy of copies) {
          if (
            request.folderIds !== undefined &&
            !request.folderIds.includes(copy.folderId)
          )
            continue
          if (
            request.named !== undefined &&
            !request.named.some((entry) => entry.folderId === copy.folderId)
          )
            continue
          const sealed = yield* sealedToLand({
            request,
            task,
            copies,
            copy,
            waiting: waiting.find((held) => held.folderId === copy.folderId),
          }).pipe(
            Effect.mapError(
              refusedWith("The Task's copy could not be read as it is now."),
            ),
            Effect.result,
          )
          if (sealed._tag === "Success") {
            if (sealed.success !== null) ready.push(sealed.success)
            continue
          }
          if (request.named !== undefined) return yield* sealed.failure
          results.push({
            outcome: "refused",
            folderId: copy.folderId,
            code: sealed.failure.code,
            message: sealed.failure.message,
          })
        }
        const options =
          request.options === undefined ||
          Object.keys(request.options).length === 0
            ? undefined
            : request.options
        const withoutOptions = yield* optionsTakenBy(ready, options)
        for (const each of ready) {
          const landedWithout = withoutOptions.has(each.copy.folderId)
          const result = yield* landReady({
            request,
            ready: each,
            options: landedWithout ? undefined : options,
          })
          results.push(
            landedWithout && result.outcome === "merged"
              ? { ...result, withoutOptions: true }
              : result,
          )
        }
        if (
          request.preview !== true &&
          results.some(
            (result) =>
              result.outcome === "merged" || result.outcome === "conflict",
          )
        )
          yield* noteClashes(request.taskId, results)
        return { folders: results, copies: copies.length }
      }).pipe(
        Effect.mapError(refusedWith("The merge failed.")),
        Effect.withSpan("task_merges.merge_now"),
      )

    const restoreCopyOnly = (input: {
      readonly task: TaskView
      readonly copy: EditCopy
      readonly paths: "all" | ReadonlyArray<string>
      readonly heldPaths: ReadonlyArray<string>
      readonly to: RestoreTarget
    }) =>
      Effect.gen(function* () {
        const heldNamed = (name: string) =>
          input.heldPaths.some(
            (path) => path === name || path.startsWith(`${name}/`),
          )
        let names = input.paths
        for (;;) {
          if (names !== "all" && names.length === 0)
            return { outcome: "restored" as const, paths: [] }
          const answer = yield* runtime.restoreCopyChanges({
            taskId: input.task.taskId,
            title: redactCredentialTextForModel(
              input.task.title ?? `Sealed for ${input.task.taskId}`,
            ),
            copyId: input.copy.copyId,
            folderId: input.copy.folderId,
            paths: names,
            to: input.to,
          })
          if (answer.outcome !== "unchanged" || names === "all") return answer
          const stillUnchanged = answer.paths.filter((path) => !heldNamed(path))
          if (stillUnchanged.length > 0)
            return { outcome: "unchanged" as const, paths: stillUnchanged }
          names = names.filter((name) => !answer.paths.includes(name))
        }
      })

    const notRestoredByName = (
      folderId: string,
      answer:
        | {
            readonly outcome: "unchanged"
            readonly paths: ReadonlyArray<string>
          }
        | { readonly outcome: "own_commits" }
        | { readonly outcome: "clash"; readonly paths: ReadonlyArray<string> },
      to: RestoreTarget,
    ) =>
      answer.outcome === "unchanged"
        ? nothingChanged(folderId, answer.paths, "restore")
        : answer.outcome === "own_commits"
          ? new FolderMergeRefused({
              code: "unsupported",
              message:
                "own_commits: your working copy has commits of your own, so some of its files cannot be restored by name. Restore the whole Folder, by its name, to take the commits back too, or put the files back with your own git or jj.",
            })
          : new FolderMergeRefused({
              code: "failed",
              message: `clash: your change at ${to.kind === "version" ? branchVersionName(to.number) : "the base"} to ${answer.paths.join(", ")} cannot be laid on the Folder as it is now, which changed the same lines; nothing more was restored. Restore the whole Folder to it, or read the file with origin true and write it again.`,
              named: { folderId, paths: answer.paths },
            })

    const versionRows = (input: {
      readonly taskId: string
      readonly number: number
      readonly folderIds: ReadonlyArray<string> | undefined
    }) =>
      Effect.gen(function* () {
        const found = yield* versions.numbered(input)
        const name = branchVersionName(input.number)
        if (found.length === 0)
          return yield* new FolderMergeRefused({
            code: "not_waiting",
            message: `no_version: you have no ${name} of ${input.folderIds === undefined ? "any Folder" : "that Folder"}; tools.files.task action versions lists your versions.`,
          })
        const missing = (input.folderIds ?? []).filter(
          (folderId) => !found.some((row) => row.folderId === folderId),
        )
        if (missing.length > 0)
          return yield* new FolderMergeRefused({
            code: "not_waiting",
            message: `no_version: ${name} holds no version of that Folder; tools.files.task action versions lists your versions.`,
            named: { folderId: missing[0] ?? "", paths: [""] },
          })
        return found
      })

    const restoreToVersion = (input: {
      readonly task: TaskView
      readonly copies: ReadonlyArray<EditCopy>
      readonly folderId: string
      readonly names: "all" | ReadonlyArray<string>
      readonly version: {
        readonly versionId: string
        readonly baseVersionId: string
      }
      readonly to: RestoreTarget
    }) =>
      Effect.gen(function* () {
        const copy = input.copies.find(
          (each) => each.folderId === input.folderId && each.scope === "task",
        )
        const leftOut = copy?.base.leftOut ?? []
        const names = input.names
        const toHeld =
          names === "all"
            ? "all"
            : copy === undefined
              ? names
              : names.filter((name) => inLeftOut(leftOut, name))
        const toCopy =
          names === "all"
            ? "all"
            : names.filter((name) => !inLeftOut(leftOut, name))
        const paths: Array<string> = []
        if (copy !== undefined && (toCopy === "all" || toCopy.length > 0)) {
          const answer = yield* runtime.restoreCopyToVersion({
            taskId: input.task.taskId,
            title: redactCredentialTextForModel(
              input.task.title ?? `Restored for ${input.task.taskId}`,
            ),
            copyId: copy.copyId,
            folderId: input.folderId,
            versionId: input.version.versionId,
            baseVersionId: input.version.baseVersionId,
            paths: toCopy,
          })
          if (answer.outcome !== "restored")
            return yield* notRestoredByName(input.folderId, answer, input.to)
          paths.push(...answer.paths)
        }
        if (toHeld === "all" || toHeld.length > 0) {
          const answer = yield* runtime.restoreHeldToVersion({
            taskId: input.task.taskId,
            folderId: decodeFolderId(input.folderId),
            versionId: input.version.versionId,
            baseVersionId: input.version.baseVersionId,
            names: toHeld,
            within: (path) => copy === undefined || inLeftOut(leftOut, path),
          })
          if (answer.outcome !== "restored")
            return yield* notRestoredByName(input.folderId, answer, input.to)
          paths.push(...answer.paths)
        }
        return [...new Set(paths)].toSorted()
      })

    const restoreToBase = (input: {
      readonly task: TaskView
      readonly copy: EditCopy
      readonly whole: boolean
      readonly paths: ReadonlyArray<string> | undefined
      readonly to: RestoreTarget
    }) =>
      Effect.gen(function* () {
        const { copy, task, whole, paths } = input
        const held = yield* runtime.restoreHeld({
          taskId: task.taskId,
          folderId: copy.folderId,
          names: whole || paths === undefined ? "all" : paths,
        })
        const answer =
          copy.scope === "held"
            ? held.unchanged.length > 0
              ? { outcome: "unchanged" as const, paths: held.unchanged }
              : { outcome: "restored" as const, paths: [] }
            : yield* restoreCopyOnly({
                task,
                copy,
                paths: whole || paths === undefined ? "all" : paths,
                heldPaths: held.paths,
                to: input.to,
              })
        if (answer.outcome !== "restored")
          return yield* notRestoredByName(copy.folderId, answer, input.to)
        return [...new Set([...held.paths, ...answer.paths])].toSorted()
      })

    const restore = (input: {
      readonly taskId: string
      readonly named: TaskMergeRequest["named"]
      readonly to: RestoreTarget
    }): Effect.Effect<ReadonlyArray<RestoredFolder>, FolderMergeRefused> =>
      Effect.gen(function* () {
        const task = yield* taskOf(input.taskId)
        const copies = yield* copiesHere(input.taskId)
        const waiting = yield* waitingOf(input.taskId)
        const to = input.to
        const rows =
          to.kind === "version"
            ? yield* versionRows({
                taskId: input.taskId,
                number: to.number,
                folderIds: input.named?.map((entry) => entry.folderId),
              })
            : []
        if (to.kind === "base") {
          const without = withoutCopy(input.named, copies)
          if (without !== undefined)
            return yield* nothingChanged(
              without.folderId,
              without.paths,
              "restore",
            )
        }
        const folderIds =
          to.kind === "version"
            ? rows.map((row) => row.folderId)
            : copies
                .map((copy) => copy.folderId)
                .filter(
                  (folderId) =>
                    input.named === undefined ||
                    input.named.some((entry) => entry.folderId === folderId),
                )
        const saved = yield* versions
          .save({
            task,
            folderIds,
            note: null,
            attemptId: null,
            kind: "before_restore",
          })
          .pipe(
            Effect.catch((error) =>
              to.kind === "base" &&
              /working copy is stale/iu.test(error.message)
                ? Effect.succeed(null)
                : Effect.fail(error),
            ),
          )
        const restored: Array<RestoredFolder> = []
        for (const folderId of folderIds) {
          const paths = input.named?.find(
            (entry) => entry.folderId === folderId,
          )?.paths
          const whole = paths === undefined || paths.includes("")
          const copy = copies.find((each) => each.folderId === folderId)
          const row = rows.find((each) => each.folderId === folderId)
          const back =
            to.kind === "version" && row !== undefined
              ? yield* restoreToVersion({
                  task,
                  copies,
                  folderId,
                  names: whole ? "all" : paths,
                  version: row,
                  to,
                })
              : copy === undefined
                ? []
                : yield* restoreToBase({ task, copy, whole, paths, to })
          if (whole)
            for (const held of waiting)
              if (held.folderId === folderId)
                yield* stored(dropWaitingMerge(held)).pipe(
                  Effect.mapError(
                    refusedWith("The merge that waited was not called off."),
                  ),
                )
          restored.push({ folderId, paths: back, saved: saved?.name ?? null })
        }
        yield* noteClashes(input.taskId, [])
        return restored
      }).pipe(
        Effect.mapError(
          refusedWith("The Task's changes could not be restored."),
        ),
        Effect.withSpan("task_merges.restore"),
      )

    const dropBranch = (input: {
      readonly taskId: string
      readonly folderIds: ReadonlyArray<string> | undefined
      readonly summarize?: boolean | undefined
    }): Effect.Effect<ReadonlyArray<DroppedBranch>, FolderMergeRefused> =>
      Effect.gen(function* () {
        const task = yield* taskOf(input.taskId)
        const here = (yield* local.current()).computerId
        const localCopies = stored(liveUsesOf(input.taskId)).pipe(
          Effect.map((uses) =>
            uses.filter(
              (use) =>
                use.computerId === here &&
                (use.scope === "task" || use.scope === "held"),
            ),
          ),
        )
        const uses = yield* localCopies
        const held = new Set(uses.map((use) => use.folderId))
        const folderIds = [...new Set(input.folderIds ?? held)]
        const without = folderIds.find((folderId) => !held.has(folderId))
        if (without !== undefined)
          return yield* new FolderMergeRefused({
            code: "not_waiting",
            message: "no_branch: you have no branch of that Folder to drop.",
            named: { folderId: without, paths: [""] },
          })
        const waiting = yield* waitingOf(input.taskId)
        const dropped: Array<DroppedBranch> = []
        const summarize = input.summarize !== false
        for (const folderId of folderIds) {
          const changed: ReadonlyArray<string> = !summarize
            ? []
            : yield* Effect.gen(function* () {
                const sealed = yield* runtime
                  .versionOfBranch({
                    taskId: input.taskId,
                    folderId: decodeFolderId(folderId),
                    title: redactCredentialTextForModel(
                      task.title ?? `Dropped for ${input.taskId}`,
                    ),
                  })
                  .pipe(Effect.orElseSucceed(() => null))
                return sealed === null || sealed.sealedVersionId === null
                  ? []
                  : yield* changedBetween(
                      folderId,
                      sealed.baseVersionId,
                      sealed.sealedVersionId,
                    ).pipe(
                      Effect.map((paths) => [...(paths ?? [])].toSorted()),
                      Effect.orElseSucceed((): ReadonlyArray<string> => []),
                    )
              }).pipe(
                Effect.timeoutOption(DROP_BRANCH_SUMMARY_WITHIN),
                Effect.flatMap(
                  Option.match({
                    onNone: () =>
                      Effect.logWarning(
                        "Summarizing a Task's branch before dropping it took too long, so the branch is dropped without listing its changed paths.",
                        {
                          taskId: input.taskId,
                          folderId,
                          waitedMs: Duration.toMillis(
                            DROP_BRANCH_SUMMARY_WITHIN,
                          ),
                        },
                      ).pipe(Effect.as<ReadonlyArray<string>>([])),
                    onSome: Effect.succeed,
                  }),
                ),
              )
          const retired = yield* processCopyOnEditLocks.oneAtATimeWithin(
            [input.taskId, folderId].join("\u0000"),
            COPY_EDIT_LOCK_WITHIN,
            Effect.gen(function* () {
              const copyIds = uses
                .filter((use) => use.folderId === folderId)
                .map((use) => use.copyId)
              const active = (yield* localCopies).filter(
                (use) => use.folderId === folderId,
              )
              if (
                active.length !== copyIds.length ||
                active.some((use) => !copyIds.includes(use.copyId))
              )
                return yield* new FolderMergeRefused({
                  code: "busy",
                  message:
                    "This Folder's branch changed while waiting to drop it. Check the branch before trying again.",
                  named: { folderId, paths: [""] },
                })
              const at = yield* now
              yield* stored(
                retireCopies({
                  where: { kind: "copies", copyIds },
                  at,
                }),
              )
              for (const each of waiting)
                if (each.folderId === folderId)
                  yield* stored(dropWaitingMerge(each))
              yield* stored(dropArrivalsOfFolder(input.taskId, folderId))
              yield* stored(dropLandingsOfFolder(input.taskId, folderId))
              const released = yield* versions.released({
                taskId: input.taskId,
                folderIds: [folderId],
              })
              dropped.push({
                folderId,
                paths: leavesOf(changed),
                versions: released
                  .map((row) => row.number)
                  .toSorted((left, right) => right - left)
                  .map(branchVersionName),
              })
              return yield* Effect.void
            }),
          )
          if (Option.isNone(retired)) {
            yield* Effect.logWarning(
              "Dropping a Task's branch waited too long for another change to that copy to finish.",
              {
                taskId: input.taskId,
                folderId,
                waitedMs: Duration.toMillis(COPY_EDIT_LOCK_WITHIN),
              },
            )
            return yield* new FolderMergeRefused({
              code: "busy",
              message:
                "Another change to this Task's copy is still running, so its branch could not be dropped right now. Try again in a moment.",
              named: { folderId, paths: [""] },
            })
          }
        }
        yield* runtime.sweepRetiredCopies
        return dropped
      }).pipe(
        Effect.mapError(refusedWith("Your branch could not be dropped.")),
        Effect.withSpan("task_merges.drop_branch"),
      )

    return {
      mergeNow,
      restore,
      dropBranch,
      unmerged,
      landWaiting,
      versions,
    }
  })
