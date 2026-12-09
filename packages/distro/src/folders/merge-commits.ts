import type { FolderCommitsMade } from "@outer/gate/contracts/folder-commits"
import type { TaskView } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import {
  commitsMade,
  commitsOfSealed,
  commitsReadLater,
} from "#outer/commits/commits-made"
import {
  FolderCommits,
  noCommitterSentences,
} from "#outer/commits/folder-commits"
import { FolderMergeRefused } from "#outer/folders/folder-merge-types"
import type { WaitingChange } from "#outer/folders/waiting-changes"

export type CommittedChange = WaitingChange & {
  readonly commits?: FolderCommitsMade
}

type CommittingTask = Pick<TaskView, "spaceRef" | "identity" | "folderBindings">

const folderNameIn = (task: CommittingTask, folderId: string) =>
  task.folderBindings.bindings.find((binding) => binding.folderId === folderId)
    ?.folderName

function noCommitterRefusal(
  missing: ReadonlyArray<{
    readonly folderName: string
    readonly because: string
  }>,
) {
  return new FolderMergeRefused({
    code: "failed",
    message: `${noCommitterSentences(missing).join(" ")} Nothing was merged; merge again after that.`,
  })
}

function commitsInTaskFolder(task: CommittingTask, folderId: string) {
  return Effect.gen(function* () {
    const folderName = folderNameIn(task, folderId)
    return yield* (yield* FolderCommits).forFolder({
      spaceId: task.spaceRef.spaceId,
      personId: task.identity.personId,
      folderId,
      ...(folderName === undefined ? {} : { named: folderName }),
    })
  })
}

export function committedChanges(
  task: CommittingTask,
  changes: ReadonlyArray<WaitingChange>,
  preview: boolean,
) {
  return Effect.gen(function* () {
    const read = yield* Effect.forEach(
      changes,
      (change) =>
        Effect.gen(function* () {
          const sealed = commitsOfSealed(change.version)
          if (sealed !== undefined)
            return { change, commits: sealed, because: null }
          const asked = yield* commitsInTaskFolder(
            task,
            change.version.ref.folderId,
          )
          return {
            change,
            commits: commitsMade(asked),
            because: asked.missingBecause,
          }
        }),
      { concurrency: "unbounded" },
    )
    const missing = read.flatMap(({ change, because }) =>
      because === null
        ? []
        : [
            {
              folderName:
                folderNameIn(task, change.version.ref.folderId) ??
                change.version.ref.folderId,
              because,
            },
          ],
    )
    if (
      missing.length > 0 &&
      !preview &&
      missing.every(({ because }) => commitsReadLater(because))
    )
      return yield* new FolderMergeRefused({
        code: "busy",
        message: `${noCommitterSentences(missing).join(" ")} The merge waits until it can be read.`,
      })
    if (missing.length > 0 && !preview)
      return yield* noCommitterRefusal(missing)
    return read.map(
      ({ change, commits }): CommittedChange =>
        commits === undefined ? change : { ...change, commits },
    )
  })
}

export function requireCommitsSaid(input: {
  readonly folderId: string
  readonly folderName: string
  readonly personId: string
  readonly computer: string
}) {
  return Effect.gen(function* () {
    const settings = yield* (yield* FolderCommits)
      .settingsHere(input.folderId, input.personId)
      .pipe(
        Effect.mapError(
          (cause) =>
            new FolderMergeRefused({
              code: "busy",
              message: `Whether changes to ${input.folderName} land as commits could not be read: ${cause.message}`,
              cause,
            }),
        ),
      )
    if (Option.isSome(settings) && settings.value !== null)
      yield* new FolderMergeRefused({
        code: "unsupported",
        message: `The Outer on ${input.computer}, where this Task runs, is too old to say whose commits its changes to ${input.folderName} are, so nothing was merged. Update Outer there, then merge again.`,
      })
  })
}
