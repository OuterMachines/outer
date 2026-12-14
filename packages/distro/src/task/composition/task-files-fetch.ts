import { Effect } from "effect"
import type {
  TaskCopyFetched,
  TaskCopyFetchSource,
  TaskCopyPullLine,
} from "#outer/folders/service/pulls"
import {
  holderOf,
  refused,
  type TaskFilesReader,
} from "#outer/task/composition/task-files"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import { branchVersionNumber } from "#outer/folders/branch-versions"

export type TaskFolderFetched = TaskCopyFetched & {
  readonly folderName: string
}

export type TaskFilesFetch = (input: {
  readonly taskId: string
  readonly source: TaskCopyFetchSource
}) => Effect.Effect<
  {
    readonly holderTaskId: string
    readonly folders: ReadonlyArray<TaskFolderFetched>
  },
  Error
>

const FETCH_PATHS_NAMED = 50

function changedSaid(paths: ReadonlyArray<string>) {
  if (paths.length === 0) return "no file differs from your working copy's base"
  const named = paths.slice(0, FETCH_PATHS_NAMED).join(", ")
  const more = paths.length - FETCH_PATHS_NAMED
  return `${paths.length} ${paths.length === 1 ? "path" : "paths"} changed since your working copy's base: ${named}${more > 0 ? ` and ${more} more` : ""}`
}

function sourceSaid(source: TaskCopyFetchSource) {
  if (source.kind === "folder") return "The Folder's latest commit"
  if (source.kind === "line")
    return `The ${source.line.name} ${source.line.key}`
  return `Task ${source.taskId}'s branch`
}

function fetchedLine(folder: TaskFolderFetched, source: TaskCopyFetchSource) {
  const shown = `${folder.folderName}/`
  if (folder.failed !== null)
    return `The fetch into your working copy of ${shown} failed: ${folder.failed}`
  if (folder.refused !== null)
    return `Nothing was fetched into your working copy of ${shown}: ${folder.refused}`
  if (folder.current)
    return source.kind === "folder"
      ? `Your working copy of ${shown} is based on the Folder's latest version, so there is nothing to fetch.`
      : `${sourceSaid(source)} of ${shown} is the version your working copy is based on, so there is nothing to fetch.`
  const changed =
    folder.paths === null
      ? "what changed since your working copy's base could not be listed"
      : changedSaid(folder.paths)
  return folder.fetched === null
    ? `${sourceSaid(source)} of ${shown}: ${changed}. This kind of Folder has no commits to bring into your working copy; read its files with tools.files.task action read and ${source.kind === "task" ? "taskId" : "origin true"}.`
    : `${sourceSaid(source)} of ${shown} is in your working copy as ${folder.fetched.named} (${folder.fetched.revision.slice(0, 12)}), and no file of the working copy changed; ${changed}.`
}

type FetchedOutput = Pick<TaskFolderFetched, "current" | "fetched"> & {
  readonly folder: string
  readonly changed: ReadonlyArray<string> | null
  readonly changedCount: number | null
  refused?: string
  failed?: string
}

function fetchedOutput(folder: TaskFolderFetched) {
  const output: FetchedOutput = {
    folder: `${folder.folderName}/`,
    current: folder.current,
    fetched: folder.fetched,
    changed: folder.paths?.slice(0, FETCH_PATHS_NAMED) ?? null,
    changedCount: folder.paths?.length ?? null,
  }
  if (folder.refused !== null) output.refused = folder.refused
  if (folder.failed !== null) output.failed = folder.failed
  return output
}

export function fetchTaskFiles(input: {
  readonly reader: Pick<TaskFilesReader, "target" | "recordRead">
  readonly fetch: TaskFilesFetch
  readonly invocation: TaskPublishedToolInvocationInput
  readonly taskId: string | undefined
  readonly version: string | undefined
  readonly line: TaskCopyPullLine | undefined
}) {
  return Effect.gen(function* () {
    const { invocation, line, reader, taskId } = input
    if (input.version !== undefined && taskId === undefined)
      return yield* refused(
        "tools.files.task action fetch takes version only with taskId, the Task whose version to bring in.",
      )
    const version =
      input.version === undefined
        ? undefined
        : (branchVersionNumber(input.version) ?? undefined)
    if (taskId !== undefined && line !== undefined)
      return yield* refused(
        "tools.files.task action fetch takes another Task's branch with taskId or a named line with options, not both.",
      )
    const other =
      taskId === undefined ? null : yield* reader.target(invocation, taskId)
    if (other !== null && other.taskId === invocation.task.taskId)
      return yield* refused(
        "tools.files.task action fetch with taskId brings another Task's branch; your own is already your working copy.",
      )
    if (other !== null)
      yield* reader.recordRead({
        taskId: invocation.task.taskId,
        spaceId: invocation.task.identity.spaceId,
        fromTaskId: other.taskId,
      })
    const source: TaskCopyFetchSource =
      other !== null
        ? {
            kind: "task",
            taskId: other.taskId,
            holderTaskId: holderOf(other),
            ...(version === undefined ? {} : { version }),
          }
        : line !== undefined
          ? { kind: "line", line }
          : { kind: "folder" }
    const fetched = yield* input.fetch({
      taskId: invocation.task.taskId,
      source,
    })
    const holder = fetched.holderTaskId
    if (fetched.folders.length === 0)
      return {
        summary: `${holder === invocation.task.taskId ? "You have" : `Task ${holder}, whose files you work in, has`} no checkout to fetch into: tools.files.task action read, list and search already show the Space's folder as it is now${source.kind === "task" ? ", and with taskId that Task's files" : ""}.`,
        evidenceRefs: [],
        output: { taskId: holder, folders: [] },
      }
    const lines = fetched.folders.map((folder) => fetchedLine(folder, source))
    if (
      fetched.folders.every(
        (folder) => folder.refused !== null || folder.failed !== null,
      )
    )
      return yield* Effect.fail(new Error(lines.join(" ")))
    return {
      summary: lines.join(" "),
      evidenceRefs: [],
      output: {
        taskId: holder,
        folders: fetched.folders.map(fetchedOutput),
      },
    }
  })
}
