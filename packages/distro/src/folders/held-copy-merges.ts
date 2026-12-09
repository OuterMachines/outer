import type {
  CopyMergeCommand,
  CopyMergeResult,
} from "@outer/gate/contracts/journal-command-kinds"
import { Effect, Option } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type { CopyMergeDecide } from "#outer/folders/copy-merge-relay"
import { FolderMergeRefused } from "#outer/folders/folder-merge-types"
import {
  heldFolderNamesOf,
  taskFolderPathOf,
} from "#outer/task/composition/task-folder-file"
import type { TaskMerges } from "#outer/folders/service"
import type {
  MergedFolder,
  NamedFolderPaths,
  TaskMergeResult,
} from "#outer/folders/task-merge-types"
import { TaskQueryService } from "#outer/task/queries/service"

function refusedResult(
  code: Extract<CopyMergeResult, { readonly kind: "refused" }>["code"],
  message: string,
) {
  return { kind: "refused", code, message } satisfies CopyMergeResult
}

function outcomesOf<O extends MergedFolder["outcome"]>(
  merged: TaskMergeResult,
  outcome: O,
) {
  return merged.folders.filter(
    (folder): folder is Extract<MergedFolder, { readonly outcome: O }> =>
      folder.outcome === outcome,
  )
}

function mergedResult(merged: TaskMergeResult): CopyMergeResult {
  const landed = outcomesOf(merged, "merged")
  if (landed.length > 0)
    return {
      kind: "merged",
      versions: landed.flatMap(({ version }) =>
        version === undefined
          ? []
          : [
              {
                folderId: version.folderId,
                versionId: version.versionId,
                ordinal: version.ordinal,
              },
            ],
      ),
      onto: landed.flatMap(({ onto }) => (onto === undefined ? [] : [onto])),
      folderWait:
        landed.find(({ folderWait }) => folderWait !== null)?.folderWait ??
        null,
      settlement: null,
    }
  const clashing = outcomesOf(merged, "conflict")
  if (clashing.length > 0)
    return {
      kind: "conflict",
      conflicts: clashing.map(({ folderId, folderVersion, paths }) => ({
        folderId,
        folderVersion,
        paths,
      })),
    }
  const clean = outcomesOf(merged, "clean")
  if (clean.length > 0)
    return {
      kind: "clean",
      changes: clean.flatMap(({ changes }) => changes),
    }
  const [refused] = outcomesOf(merged, "refused")
  return refused === undefined
    ? refusedResult(
        "not_waiting",
        "The Task has no changes in its copy on this computer.",
      )
    : refusedResult(
        refused.code === "elsewhere" ? "failed" : refused.code,
        refused.message,
      )
}

export const makeHeldCopyDecider = (merges: TaskMerges) =>
  Effect.gen(function* () {
    const local = yield* LocalComputerIdentity
    const queries = yield* TaskQueryService
    const namedIn = (
      command: CopyMergeCommand,
      folders: ReturnType<typeof heldFolderNamesOf>,
    ) =>
      Effect.gen(function* () {
        const paths = command.paths
        if (paths === null || paths.includes("all")) return undefined
        const named = new Map<string, Array<string>>()
        for (const text of paths) {
          const at = taskFolderPathOf(
            text,
            folders.map((folder) => folder.folderName),
          )
          const folder =
            at?.kind === "folder"
              ? folders.find((held) => held.folderName === at.folderName)
              : undefined
          if (at?.kind !== "folder" || folder === undefined)
            return yield* new FolderMergeRefused({
              code: "not_waiting",
              message: `${text} is not in the Task's Folders on this computer.`,
            })
          named.set(folder.folderId, [
            ...(named.get(folder.folderId) ?? []),
            at.relative,
          ])
        }
        return [...named].map(
          ([folderId, held]): NamedFolderPaths => ({ folderId, paths: held }),
        )
      })
    const decide: CopyMergeDecide = ({ command }) =>
      Effect.gen(function* () {
        const here = (yield* local.current()).computerId
        if (command.holder.computerId !== here)
          return refusedResult(
            "not_authorized",
            `The merge was meant for computer ${command.holder.computerId}, not this one.`,
          )
        const task = yield* queries.getTaskForOwner({
          taskId: command.taskId,
          ownerPrincipal: command.owner,
        })
        if (
          Option.isNone(task) ||
          task.value.identity.spaceId !== command.spaceId
        )
          return refusedResult(
            "not_authorized",
            "The requested Task does not belong to this Space.",
          )
        const named = yield* namedIn(
          command,
          heldFolderNamesOf(task.value.folderBindings),
        )
        if (command.action === "drop") {
          const dropped = yield* merges.restore({
            taskId: command.taskId,
            named,
            to: { kind: "base" },
          })
          return dropped.every((folder) => folder.paths.length === 0)
            ? refusedResult(
                "not_waiting",
                "The Task has no changes in its copy on this computer.",
              )
            : ({ kind: "dropped", changes: dropped } satisfies CopyMergeResult)
        }
        return mergedResult(
          yield* merges.mergeNow({
            taskId: command.taskId,
            attemptId: command.requestedBy.attemptId,
            named,
            waits: false,
            preview: command.preview,
            options: command.options ?? undefined,
            resolutions: command.resolutions ?? undefined,
          }),
        )
      }).pipe(
        Effect.withSpan("folder_merge.decide_held_copy"),
        Effect.catch((cause) =>
          Effect.succeed(
            refusedResult(
              cause instanceof FolderMergeRefused && cause.code !== "elsewhere"
                ? cause.code
                : "failed",
              cause instanceof FolderMergeRefused
                ? cause.message
                : "The copy on this computer could not be merged.",
            ),
          ),
        ),
      )
    return decide
  })
