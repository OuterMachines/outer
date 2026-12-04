import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import { placeTaskCopyFile } from "@outer/services/sandbox/task-copy-entry"
import { Effect, FileSystem, Option } from "effect"
import { TASK_TEMPORARY } from "#outer/folders/copy-on-edit/task-folder"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { writeRunnerFile } from "#outer/task/invocation/runtime/place-runner-service"
import { TaskQueryService } from "#outer/task/queries/service"

type TaskFolderPath =
  | { readonly kind: "own" | "temporary"; readonly path: string }
  | {
      readonly kind: "folder"
      readonly folderName: string
      readonly relative: string
    }

export function taskFolderPathOf(
  text: string,
  folderNames: ReadonlyArray<string>,
): TaskFolderPath | undefined {
  const parts: Array<string> = []
  for (const part of text.split("/")) {
    if (part === "" || part === ".") continue
    if (part !== "..") parts.push(part)
    else if (parts.pop() === undefined) return undefined
  }
  const [first, ...rest] = parts
  const path = parts.join("/")
  if (
    path === MESSAGE_FILES_DIRECTORY ||
    path.startsWith(`${MESSAGE_FILES_DIRECTORY}/`)
  )
    return { kind: "own", path }
  if (first === TASK_TEMPORARY && rest.length > 0)
    return { kind: "temporary", path }
  return first !== undefined && folderNames.includes(first)
    ? { kind: "folder", folderName: first, relative: rest.join("/") }
    : undefined
}

type NamedBindings = {
  readonly primaryFolderId: string | null
  readonly bindings: ReadonlyArray<{
    readonly kind: string
    readonly status: string
    readonly folderId: string
    readonly folderName?: string
  }>
}

export function taskFolderNamesOf(folderBindings: NamedBindings) {
  return folderNamesOf(folderBindings, ["active"])
}

export function heldFolderNamesOf(folderBindings: NamedBindings) {
  return folderNamesOf(folderBindings, ["active", "released"])
}

function folderNamesOf(
  folderBindings: NamedBindings,
  statuses: ReadonlyArray<string>,
) {
  return folderBindings.bindings
    .flatMap((binding) =>
      binding.kind === "workspace" &&
      statuses.includes(binding.status) &&
      binding.folderName !== undefined
        ? [{ folderId: binding.folderId, folderName: binding.folderName }]
        : [],
    )
    .toSorted(
      (left, right) =>
        Number(right.folderId === folderBindings.primaryFolderId) -
        Number(left.folderId === folderBindings.primaryFolderId),
    )
    .map((binding) => ({
      folderId: binding.folderId,
      folderName: binding.folderName,
      primary: binding.folderId === folderBindings.primaryFolderId,
    }))
}

export function folderResolutionsOf<
  Resolution extends { readonly path: string },
>(
  resolve: ReadonlyArray<Resolution>,
  folderNames: ReadonlyArray<string>,
): string | ReadonlyArray<Resolution> {
  const resolutions: Array<Resolution> = []
  for (const resolution of resolve) {
    const at = taskFolderPathOf(resolution.path, folderNames)
    if (at?.kind !== "folder" || at.relative === "")
      return notInTaskFolder(resolution.path, folderNames)
    resolutions.push({ ...resolution, path: at.relative })
  }
  return resolutions
}

export function notInTaskFolder(
  text: string,
  folderNames: ReadonlyArray<string>,
) {
  return `${text} is not a path in your Task folder; a path there starts with ${[...folderNames.map((name) => `${name}/`), `${TASK_TEMPORARY}/`].join(", ")} or ${MESSAGE_FILES_DIRECTORY}/.`
}

export function placeInTaskFolder(input: {
  readonly taskId: string
  readonly attemptId: string | undefined
  readonly path: string
  readonly bytes: Uint8Array
}) {
  return Effect.gen(function* () {
    const task = yield* (yield* TaskQueryService).getTask(input.taskId)
    const holder = Option.match(task, {
      onNone: () => input.taskId,
      onSome: (found) => found.place?.parentWorkspace ?? input.taskId,
    })
    const folderPath = yield* (yield* SpaceFolderRuntimeService).taskFolder(
      holder,
    )
    if (
      yield* (yield* FileSystem.FileSystem)
        .exists(folderPath.folder)
        .pipe(Effect.orElseSucceed(() => false))
    ) {
      yield* placeTaskCopyFile({
        root: input.path.startsWith(`${MESSAGE_FILES_DIRECTORY}/`)
          ? folderPath.ownFilesRoot
          : folderPath.folder,
        relative: input.path,
        bytes: input.bytes,
      })
      return true
    }
    if (input.attemptId === undefined) return false
    yield* writeRunnerFile({
      attemptId: input.attemptId,
      path: input.path,
      bytes: input.bytes,
    })
    return true
  })
}
