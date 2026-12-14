import { Effect } from "effect"
import {
  type BranchLine,
  lineSaid,
  sameStart,
  startOf,
  startSaid,
} from "#outer/folders/branches/start"
import type { TaskBranchRefused } from "#outer/folders/branches/task-branches-api"
import { liveCopiesOf } from "#outer/folders/copy-on-edit/copies"
import {
  CheckoutRefused,
  type CopyStart,
} from "#outer/folders/copy-on-edit/first-edit"
import { SpaceFolderRuntimeService } from "#outer/folders/service"

export type CheckoutStart =
  | { readonly kind: "lines"; readonly lines: ReadonlyArray<BranchLine> }
  | {
      readonly kind: "task"
      readonly taskId: string
      readonly version?: number | undefined
    }

type CheckoutStartFolder = {
  readonly folderId: string
  readonly folderName: string
}

function startRefused(message: string) {
  return new CheckoutRefused({ folderId: "", folders: [], message })
}

const NOTHING = "Nothing was checked out."

function startNotFound(cause: { readonly message: string }) {
  return startRefused(
    cause.message.includes(NOTHING)
      ? cause.message
      : `${cause.message} ${NOTHING}`,
  )
}

export function checkoutStarts(input: {
  readonly holderTaskId: string
  readonly folders: ReadonlyArray<CheckoutStartFolder>
  readonly named: boolean
  readonly start: CheckoutStart | undefined
}) {
  return Effect.gen(function* () {
    const starts = new Map<string, CopyStart>()
    const { start } = input
    if (start === undefined) return starts
    const runtime = yield* SpaceFolderRuntimeService
    const held = new Map(
      (yield* liveCopiesOf(input.holderTaskId)).map((copy) => [
        copy.folderId,
        copy,
      ]),
    )
    const refused: Array<string> = []
    const resolve = (
      folder: CheckoutStartFolder,
      asked: Parameters<typeof runtime.startTaskCopyAt>[0]["asked"],
    ) =>
      Effect.gen(function* () {
        const copy = held.get(folder.folderId)
        if (copy !== undefined) {
          const from = startOf(copy)
          const same =
            asked.kind === "line"
              ? sameStart(from, asked)
              : from?.kind === "task" && from.taskId === asked.taskId
          if (from !== null && same)
            return { startedFrom: from, version: copy.base.version }
          return yield* startRefused(
            `${folder.folderName}/ is already checked out from ${from === null ? "the Folder" : startSaid(from)}, and a checkout cannot change where a copy started. Merge its changes, or throw them away with tools.files.task restore and to "base", and settle; a new Task can start elsewhere. ${NOTHING}`,
          )
        }
        return yield* runtime.startTaskCopyAt({
          taskId: input.holderTaskId,
          folderId: folder.folderId,
          asked,
        })
      })
    if (start.kind === "task") {
      for (const folder of input.folders) {
        const found = yield* resolve(folder, start).pipe(
          Effect.mapError(startNotFound),
        )
        if (found !== null) starts.set(folder.folderId, found)
      }
      return starts
    }
    const took = new Set<BranchLine>()
    const plain = new Set<string>()
    for (const folder of input.folders)
      for (const line of start.lines) {
        if (plain.has(folder.folderId)) continue
        const found = yield* resolve(folder, { kind: "line", ...line }).pipe(
          Effect.catchIf(
            (cause): cause is TaskBranchRefused =>
              cause._tag === "TaskBranchRefused" &&
              (cause.code === "missing" || cause.code === "unsupported"),
            (cause) =>
              Effect.sync(() => {
                refused.push(cause.message)
                return undefined
              }),
          ),
          Effect.mapError(startNotFound),
        )
        if (found === undefined) continue
        took.add(line)
        plain.add(folder.folderId)
        if (found !== null) starts.set(folder.folderId, found)
      }
    const untaken = start.lines.filter((line) => !took.has(line))
    const left = input.named
      ? input.folders.filter((folder) => !plain.has(folder.folderId))
      : []
    if (untaken.length > 0 || left.length > 0)
      return yield* startRefused(
        [
          ...new Set(refused),
          left.length > 0
            ? `${left.map((folder) => `${folder.folderName}/`).join(" and ")} cannot start from ${start.lines.map(lineSaid).join(" or ")}; name only the Folders that can.`
            : "",
          NOTHING,
        ]
          .filter((line) => line !== "")
          .join(" "),
      )
    return starts
  })
}
