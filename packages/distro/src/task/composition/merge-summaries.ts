import type {
  MergedFolder,
  RestoredFolder,
} from "#outer/folders/task-merge-types"
import {
  arrivedSentence,
  boundedNote,
  ontoSentence,
} from "#outer/folders/folder-merge-types"
import { namedPaths } from "#outer/task/core/merge-turns"

type Named = (folderId: string) => string

function pathIn(folder: string, path: string) {
  return path === "" ? folder : `${folder}/${path}`
}

export function pathsIn(folder: string, paths: ReadonlyArray<string>) {
  return namedPaths(paths.map((path) => pathIn(folder, path)))
}

function mergedLine(
  result: Extract<MergedFolder, { readonly outcome: "merged" }>,
  folder: string,
  whose: string,
) {
  const what =
    result.paths === undefined
      ? `${whose} changes`
      : pathsIn(folder, result.paths)
  const whoseSaid = `${whose.charAt(0).toUpperCase()}${whose.slice(1)}`
  if (result.arrived.length > 0)
    return [
      ...result.arrived.map((arrived) => arrivedSentence(whoseSaid, arrived)),
      ...result.told,
    ].join(" ")
  if (result.onto?.whereStarted === true)
    return [ontoSentence(whoseSaid, result.onto), ...result.told].join(" ")
  if (result.onto !== undefined)
    return [
      `Put ${what} in ${folder} onto ${result.onto.onto} as ${result.onto.revision}; the Folder's own line is unchanged.${result.onto.said === undefined ? "" : ` ${result.onto.said}`}`,
      ...result.told,
    ].join(" ")
  const revision = result.version?.revision
  return [
    `Merged ${what} into ${folder}${revision === undefined ? "" : ` as ${revision}`}.`,
    result.version?.line === undefined
      ? ""
      : `They landed on ${result.version.line}.`,
    result.version?.published ?? "",
    result.version?.note === undefined
      ? ""
      : `The folder's provider noted: "${boundedNote(result.version.note)}"`,
    result.folderWait === null ? "" : result.folderWait,
    result.withoutOptions === true
      ? `${folder} takes no such options, so it merged without them.`
      : "",
    result.paths === undefined
      ? ""
      : "The rest of your changes there is still in your copy.",
    ...result.told,
  ]
    .filter((part) => part !== "")
    .join(" ")
}

export function mergedFolderLine(input: {
  readonly result: MergedFolder
  readonly named: Named
  readonly own: boolean
  readonly whose: string
}) {
  const { result } = input
  const folder = input.named(result.folderId)
  switch (result.outcome) {
    case "merged":
      return mergedLine(result, folder, input.whose)
    case "waits":
      return `${folder}: the merge waits and lands by itself once it can, exactly as ${input.own ? "your" : "its"} files were at this call: ${result.reason}${/[.!?]$/u.test(result.reason) ? "" : "."}${result.replaces ? " It takes the place of the merge that was already waiting there." : ""}`
    case "conflict":
      return `${folder} did not merge: the changes clash with newer changes in the folder at ${namedPaths(result.paths)} (now the Folder's version ${result.folderVersion.ordinal}).${
        input.own
          ? " Your copy is as you left it: run task_files pull to bring the Folder's newer changes into it, settle the clashing files there with pull's resolve or by editing them, then merge again. For files you changed without a checkout, read them with origin true and write them again."
          : " Merge again with resolve, or ask it to pull and settle the clash with update_task message and rebase true."
      }`
    case "clean":
      return `${folder}: merges cleanly.`
    case "refused":
      return `${folder} did not merge: ${result.message}`
  }
  return result satisfies never
}

export function restoredLine(
  restored: RestoredFolder,
  named: Named,
  to: string | null,
) {
  const folder = named(restored.folderId)
  return restored.paths.length === 0
    ? `${folder}: held no changes.`
    : `${folder}: took back ${pathsIn(folder, restored.paths)} to ${to === null ? "the base" : `${to} of your branch`}.`
}
