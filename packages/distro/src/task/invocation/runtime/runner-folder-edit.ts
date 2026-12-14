import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Option, type Types } from "effect"
import { latestTaskPlaceBinding } from "#outer/place/repository"
import {
  CopyOnEdit,
  CopyOnEditLocks,
  type FirstEditAnswer,
  makeCopyOnEdit,
  processCopyOnEditLocks,
  FolderEditCopies,
  CheckoutRefused,
  FolderEditCopyFailed,
} from "#outer/folders/copy-on-edit/first-edit"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import type { CheckoutFolders } from "#outer/folders/copy-on-edit/place-holds"
import { startSaid } from "#outer/folders/branches/start"
import {
  type CheckoutStart,
  checkoutStarts,
} from "#outer/task/invocation/runtime/checkout-start"
import { TaskQueryService } from "#outer/task/queries/service"
import type {
  TaskCopyFetchSource,
  TaskCopyPullLine,
  TaskCopyPullResolution,
} from "#outer/folders/service/pulls"
import type {
  TaskCheckedOut,
  TaskFolderPulled,
} from "#outer/task/composition/task-files"
import type { TaskFolderFetched } from "#outer/task/composition/task-files-fetch"
import * as Crypto from "@outer/utils/crypto"

export function holderOf(tasks: TaskQueryService["Service"], taskId: string) {
  return tasks.getTask(taskId).pipe(
    Effect.map((task) =>
      Option.isSome(task)
        ? {
            taskId: task.value.place?.parentWorkspace ?? taskId,
            readOnly: task.value.place?.readOnly === true,
          }
        : { taskId, readOnly: false },
    ),
  )
}

export function copyOnEditFor(input: {
  readonly holderTaskId: string
  readonly ownerPrincipal: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const tasks = yield* TaskQueryService
    const crypto = yield* Crypto.Crypto
    const announced = (folderId: string) => (answer: FirstEditAnswer) =>
      answer.made
        ? runtime.editCopyMade({ taskId: input.holderTaskId, folderId })
        : Effect.void
    const holderFolder = yield* runtime.taskFolder(input.holderTaskId)
    const copyOnEdit = yield* makeCopyOnEdit.pipe(
      Effect.provideService(
        FolderEditCopies,
        FolderEditCopies.of({
          computerId: holderFolder.computerId,
          taskFolder: holderFolder.folder,
          holder: (taskId) =>
            holderOf(tasks, taskId).pipe(
              Effect.mapError(
                (cause) =>
                  new FolderEditCopyFailed({
                    message: `Task ${taskId} could not be read to find the Task that holds its folder.`,
                    cause,
                  }),
              ),
              Effect.filterOrFail(
                (holder) => !holder.readOnly,
                () =>
                  new FolderEditCopyFailed({
                    message: `Task ${taskId} runs read-only, so it edits nothing.`,
                  }),
              ),
              Effect.map((holder) => ({ taskId: holder.taskId })),
              Effect.filterOrFail(
                (holder) => holder.taskId === input.holderTaskId,
                (holder) =>
                  new FolderEditCopyFailed({
                    message: `Task ${taskId}'s folder is held by Task ${holder.taskId}, not by Task ${input.holderTaskId}, so it edits nothing here.`,
                  }),
              ),
            ),
          make: (request) =>
            runtime.taskEditCopy(input.ownerPrincipal, request).pipe(
              Effect.mapError(
                (cause) =>
                  new FolderEditCopyFailed({
                    message: cause.message,
                    cause,
                  }),
              ),
            ),
          heldStart: (request) =>
            runtime.heldCheckoutStart(request).pipe(
              Effect.mapError(
                (cause) =>
                  new FolderEditCopyFailed({
                    message: cause.message,
                    cause,
                  }),
              ),
            ),
          heldPlan: (request) =>
            runtime.heldCheckoutPlan(request).pipe(
              Effect.mapError((cause) =>
                cause._tag === "HeldClashesWithCheckout"
                  ? new CheckoutRefused({
                      folderId: request.folderId,
                      folders: [...cause.paths],
                      message: `${cause.paths.join(", ")} ${cause.paths.length === 1 ? "was" : "were"} changed in the Space's folder since you read ${cause.paths.length === 1 ? "it" : "them"}, where you changed ${cause.paths.length === 1 ? "it" : "them"} without a checkout, so nothing was checked out: read ${cause.paths.length === 1 ? "it" : "each"} with tools.files.task read and origin true, write ${cause.paths.length === 1 ? "it" : "each"} again and check out again.`,
                    })
                  : new FolderEditCopyFailed({
                      message: cause.message,
                      cause,
                    }),
              ),
            ),
          heldAside: runtime.taskHeldAside,
          widen: (request) =>
            runtime.widenTaskCopy(request).pipe(
              Effect.mapError(
                (cause) =>
                  new FolderEditCopyFailed({
                    message: cause.message,
                    cause,
                  }),
              ),
            ),
        }),
      ),
      Effect.provideService(CopyOnEditLocks, processCopyOnEditLocks),
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
    )
    return CopyOnEdit.of({
      firstEdit: (request) =>
        copyOnEdit
          .firstEdit(request)
          .pipe(Effect.tap(announced(request.folderId))),
      copyFor: (request) =>
        copyOnEdit
          .copyFor(request)
          .pipe(Effect.tap(announced(request.folderId))),
    })
  })
}

function holderCopyAsked(input: {
  readonly taskId: string
  readonly folderId: string
}) {
  return Effect.gen(function* () {
    const holder = yield* holderOf(yield* TaskQueryService, input.taskId)
    if (holder.readOnly) return Option.none()
    const holderTaskId = holder.taskId
    const owner = yield* (yield* TaskQueryService).getTaskOwnerBinding(
      holderTaskId,
    )
    const place = yield* latestTaskPlaceBinding(holderTaskId)
    const binding = Option.flatMap(
      yield* (yield* TaskQueryService).getTask(holderTaskId),
      (holder) =>
        Option.fromNullishOr(
          holder.folderBindings.bindings.find(
            (candidate) =>
              candidate.kind === "workspace" &&
              candidate.folderId === input.folderId,
          ),
        ),
    )
    if (
      owner === null ||
      Option.isNone(place) ||
      Option.isNone(binding) ||
      binding.value.kind !== "workspace"
    )
      return Option.none()
    const folderPath = yield* (yield* SpaceFolderRuntimeService).taskFolder(
      holderTaskId,
    )
    return Option.some({
      holderTaskId,
      access: binding.value.access,
      copyOnEdit: yield* copyOnEditFor({
        holderTaskId,
        ownerPrincipal: owner.ownerPrincipal,
      }),
      target: folderPath.link(binding.value.folderName),
      place: place.value,
    })
  })
}

export function taskHolderCopy(input: {
  readonly taskId: string
  readonly folderId: string
  readonly leftOut?: ReadonlyArray<string> | undefined
  readonly agree?: boolean
}) {
  return Effect.gen(function* () {
    const asked = yield* holderCopyAsked(input)
    if (Option.isNone(asked) || asked.value.access !== "read_write")
      return Option.none<{
        readonly holderTaskId: string
        readonly editCopy: string
      }>()
    return yield* asked.value.copyOnEdit
      .copyFor({
        taskId: input.taskId,
        folderId: input.folderId,
        target: asked.value.target,
        place: asked.value.place,
        leftOut: input.leftOut,
        ...(input.agree === true ? { agree: true } : {}),
      })
      .pipe(
        Effect.map((answer) =>
          Option.some({
            holderTaskId: asked.value.holderTaskId,
            editCopy: answer.editCopy,
          }),
        ),
      )
  })
}

export function taskCheckout(input: {
  readonly attemptId: string
  readonly taskId: string
  readonly folders: CheckoutFolders
  readonly start?: CheckoutStart | undefined
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const holder = yield* holderOf(queries, input.taskId)
    if (holder.readOnly)
      return yield* Effect.fail(
        new Error(
          `Task ${input.taskId} runs read-only, so it checks out nothing.`,
        ),
      )
    const holderTaskId = holder.taskId
    const owner = yield* queries.getTaskOwnerBinding(holderTaskId)
    const place = yield* latestTaskPlaceBinding(holderTaskId)
    const task = yield* queries.getTask(holderTaskId)
    if (owner === null || Option.isNone(place) || Option.isNone(task))
      return yield* Effect.fail(
        new Error(
          `Task ${holderTaskId} has no place of its own yet, so its files cannot be checked out.`,
        ),
      )
    const bound = task.value.folderBindings.bindings.flatMap((binding) => {
      const holds = input.folders.get(binding.folderId)
      return binding.kind === "workspace" &&
        binding.status === "active" &&
        holds !== undefined
        ? [{ binding, holds }]
        : []
    })
    const runtime = yield* SpaceFolderRuntimeService
    const starts = yield* checkoutStarts({
      holderTaskId,
      folders: bound.flatMap(({ binding }) =>
        binding.access === "read_write" ? [binding] : [],
      ),
      named: false,
      start: input.start,
    })
    if (!bound.some(({ binding }) => binding.access === "read_write"))
      yield* runtime.placeTaskOwnFiles({ taskId: input.taskId, holderTaskId })
    if (bound.length === 0) return []
    const folderPath = yield* runtime.taskFolder(holderTaskId)
    const copyOnEdit = yield* copyOnEditFor({
      holderTaskId,
      ownerPrincipal: owner.ownerPrincipal,
    })
    const primaryFolderId = task.value.folderBindings.primaryFolderId
    return yield* Effect.forEach(bound, ({ binding, holds }) =>
      Effect.gen(function* () {
        const target = folderPath.link(binding.folderName)
        const primary = binding.folderId === primaryFolderId
        if (binding.access === "read_only") {
          const made = yield* runtime.taskReadOnlyCheckout(
            owner.ownerPrincipal,
            {
              taskId: holderTaskId,
              folderId: binding.folderId,
              target,
              leftOut: holds,
            },
          )
          const checked: TaskCheckedOut = {
            holderTaskId,
            folderId: binding.folderId,
            folderName: binding.folderName,
            primary,
            readOnly: true,
            link: made.path,
            made: true,
            leftOut: made.leftOut,
            keptWhole:
              made.leftOut.length === 0 && (yield* holds(null)).length > 0,
            broughtIn: [],
            leftBehind: null,
          }
          return checked
        }
        const answer = yield* copyOnEdit.firstEdit({
          attemptId: input.attemptId,
          folderId: binding.folderId,
          target,
          place: place.value,
          leftOut: holds,
          start: starts.get(binding.folderId),
        })
        const start = starts.get(binding.folderId)
        const checked: Types.Mutable<TaskCheckedOut> = {
          holderTaskId,
          folderId: binding.folderId,
          folderName: binding.folderName,
          primary,
          readOnly: false,
          link: answer.path,
          made: answer.made,
          leftOut: answer.leftOut,
          keptWhole:
            answer.made &&
            answer.leftOut.length === 0 &&
            (yield* holds(null)).length > 0,
          broughtIn: answer.broughtIn,
          leftBehind: answer.leftBehind,
        }
        if (start !== undefined)
          checked.startedFrom = startSaid(start.startedFrom)
        if (answer.prewarmed !== undefined) checked.prewarmed = answer.prewarmed
        return checked
      }),
    )
  })
}

function boundName(
  bindings: ReadonlyArray<{
    readonly kind: string
    readonly folderId?: string
    readonly folderName?: string
  }>,
  folderId: string,
  otherwise: string,
) {
  return (
    bindings.find(
      (binding) =>
        binding.kind === "workspace" && binding.folderId === folderId,
    )?.folderName ?? otherwise
  )
}

export function taskFetch(input: {
  readonly taskId: string
  readonly source: TaskCopyFetchSource
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const holder = yield* holderOf(queries, input.taskId)
    const holderTaskId = holder.taskId
    const none: ReadonlyArray<TaskFolderFetched> = []
    if (holder.readOnly) return { holderTaskId, folders: none }
    const task = yield* queries.getTask(holderTaskId)
    const bindings = Option.isSome(task)
      ? task.value.folderBindings.bindings
      : []
    const fetched = yield* (yield* SpaceFolderRuntimeService).fetchIntoTaskCopy(
      { taskId: holderTaskId, source: input.source },
    )
    return {
      holderTaskId,
      folders: fetched.map(
        (folder): TaskFolderFetched => ({
          ...folder,
          folderName: boundName(bindings, folder.folderId, folder.folder),
        }),
      ),
    }
  })
}

export function taskPull(input: {
  readonly taskId: string
  readonly folderIds?: ReadonlyArray<string> | undefined
  readonly resolutions: ReadonlyArray<TaskCopyPullResolution>
  readonly line?: TaskCopyPullLine | undefined
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const holder = yield* holderOf(queries, input.taskId)
    const holderTaskId = holder.taskId
    const none: ReadonlyArray<TaskFolderPulled> = []
    if (holder.readOnly) return { holderTaskId, folders: none }
    const task = yield* queries.getTask(holderTaskId)
    const bindings = Option.isSome(task)
      ? task.value.folderBindings
      : { primaryFolderId: null, bindings: [] }
    const runtime = yield* SpaceFolderRuntimeService
    const pulled = yield* runtime.pullTaskCopy({
      taskId: holderTaskId,
      folderIds: input.folderIds,
      resolutions: input.resolutions,
      line: input.line,
      heads:
        input.line === undefined
          ? yield* runtime.branchPullHeads(holderTaskId, input.folderIds)
          : undefined,
    })
    const folderPaths = pulled.map(
      (folderPath): TaskFolderPulled => ({
        ...folderPath,
        folderName:
          bindings.bindings.flatMap((binding) =>
            binding.kind === "workspace" &&
            binding.folderId === folderPath.folderId
              ? [binding.folderName]
              : [],
          )[0] ?? folderPath.folder,
        primary: bindings.primaryFolderId === folderPath.folderId,
      }),
    )
    return { holderTaskId, folders: folderPaths }
  })
}
