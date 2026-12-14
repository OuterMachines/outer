import {
  MERGE_FAILED_SOURCE,
  type TaskTurn,
  type TaskView,
  UNMERGED_SOURCE,
} from "@outer/gate/contracts/task"
import type { UnmergedChanges } from "#outer/folders/task-merge-types"

const UNMERGED_TELLINGS = 3
const PATHS_NAMED = 20

type Origin = Pick<TaskTurn, "origin">

function fromSystem(turn: Origin, source: string) {
  return turn.origin.kind === "system" && turn.origin.source === source
}

export function mayTellOfUnmerged(content: {
  readonly turns: ReadonlyArray<Origin>
}) {
  const last = content.turns.findLastIndex(
    (turn) =>
      !fromSystem(turn, UNMERGED_SOURCE) &&
      !fromSystem(turn, MERGE_FAILED_SOURCE),
  )
  return (
    content.turns
      .slice(last + 1)
      .filter((turn) => fromSystem(turn, UNMERGED_SOURCE)).length <
    UNMERGED_TELLINGS
  )
}

export function addsToReport(turns: ReadonlyArray<Origin>) {
  return (
    turns.length > 0 &&
    turns.every(
      (turn) =>
        fromSystem(turn, UNMERGED_SOURCE) ||
        fromSystem(turn, MERGE_FAILED_SOURCE),
    )
  )
}

export function namedPaths(paths: ReadonlyArray<string>) {
  return paths.length <= PATHS_NAMED
    ? paths.join(", ")
    : `${paths.slice(0, PATHS_NAMED).join(", ")} and ${paths.length - PATHS_NAMED} more`
}

export function folderNameIn(
  task: Pick<TaskView, "folderBindings">,
  folderId: string,
) {
  return (
    task.folderBindings.bindings.find(
      (binding) => binding.folderId === folderId,
    )?.folderName ?? "a Folder"
  )
}

export function unmergedText(
  task: Pick<TaskView, "folderBindings">,
  unmerged: UnmergedChanges,
) {
  return unmerged.folders
    .map(
      ({ folderId, paths }) =>
        `${folderNameIn(task, folderId)}: ${paths.length === 0 ? "many files" : namedPaths(paths)}`,
    )
    .join("; ")
}

const HANDLE_THEM =
  'Merge them with tools.files.task merge, or throw them away with tools.files.task restore and to "base".'

export function unmergedTurnText(unmerged: string) {
  return `You did not settle: you have changes that are not merged: ${unmerged}. ${HANDLE_THEM} You settle once nothing is left.`
}

export function personSettlesTurnText(unmerged: string) {
  return `Your person settled this Task, which waits on changes that are not merged: ${unmerged}. ${HANDLE_THEM} The Task settles at the end of this turn once nothing is left, so do no other work.`
}

export function unmergedKeptText(unmerged: string) {
  return `It is done and does not settle, because it has changes it neither merged nor threw away: ${unmerged}.`
}

export function placesAwayText(
  away: ReadonlyArray<string>,
  whose: "your" | "its",
) {
  return away.length === 0
    ? ""
    : `${namedPaths(away)} could not be reached, so what ${away.length === 1 ? "it" : "they"} may still hold of ${whose} files since the last finished command there is thrown away when ${whose === "your" ? "you settle" : "it settles"}.`
}

export function unmergedDroppedText(unmerged: string) {
  return `Its changes that were not merged were thrown away, back to the base: ${unmerged}.`
}

export function waitingMergeFailedText(folder: string, reason: string) {
  return `The merge into ${folder} you called earlier, which had to wait, did not land: ${reason} Your changes are still in your copy, unmerged: merge them again, after tools.files.task pull and settling the clashing files where they clash, or throw them away with tools.files.task restore and to "base". What you say now is added to your report.`
}

export function mergeClashReason(paths: ReadonlyArray<string>) {
  return `it clashes with newer changes in the Folder at ${namedPaths(paths)}.`
}

export function addedToReport(report: string | undefined, added: string) {
  return report === undefined || report.trim() === ""
    ? added
    : `${report}\n\n${added}`
}
