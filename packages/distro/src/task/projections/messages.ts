import type { TaskLandingNote, TaskRecord } from "@outer/gate/contracts/task"
import type { SpaceMessageProjection } from "@outer/gate/contracts/space-messages"

export type AccountEditNotAskedFact = Omit<
  Extract<TaskLandingNote, { readonly kind: "account_edit_not_asked" }>,
  "kind" | "recordedAt"
>

export function accountEditNotAskedText(fact: AccountEditNotAskedFact) {
  if (fact.restTaken === true)
    return `Part of this Task's edit to its person's account file ${fact.path} was not taken: ${fact.reason}`
  return fact.stray === true
    ? `This Task put ${fact.path} beside its copy of its person's account files. ${fact.reason}`
    : `This Task's edit to its person's account file ${fact.path} could not be asked of them, so it changed nothing: ${fact.reason}`
}

export function landedOnText(
  note: Pick<
    Extract<TaskLandingNote, { readonly kind: "landed_on" }>,
    "folderId" | "line"
  >,
) {
  return `This Task's changes to Folder ${note.folderId} landed on ${note.line}.`
}

export function landingNotesOf(
  task: Pick<TaskRecord, "settlement" | "currentRevision" | "landing">,
): ReadonlyArray<TaskLandingNote> {
  return (
    task.settlement?.landing ??
    task.landing ??
    task.currentRevision?.settlement.landing ??
    []
  )
}

export function mergeClashedText(paths: ReadonlyArray<string>) {
  return `Its changes to ${paths.join(", ")} did not merge: they clashed with newer changes in the folder, so the folder holds those newer changes there, not its own. Its changes stay with it, unmerged.`
}

export function mergeSetAsideText(
  note: Pick<
    Extract<TaskLandingNote, { readonly kind: "merge_set_aside" }>,
    "folderId" | "versionId" | "computer" | "paths"
  >,
) {
  return `This Task's merged changes to ${note.paths.join(", ")} were taken back out of Folder ${note.folderId}: while your computers could not reach each other, ${note.computer} took the folder over and changed the same files. They are kept as its version ${note.versionId}.`
}

function landingCitation(
  task: Pick<TaskRecord, "taskId" | "settlement" | "currentRevision">,
) {
  const entryRef =
    task.settlement?.entryRef ?? task.currentRevision?.settlement.entryRef
  return entryRef === undefined
    ? `task:${task.taskId}:landing`
    : `journal:${entryRef}`
}

export function projectLandingMessages(input: {
  readonly task: Pick<
    TaskRecord,
    "taskId" | "settlement" | "currentRevision" | "landing"
  >
}): ReadonlyArray<SpaceMessageProjection> {
  const evidenceId = landingCitation(input.task)
  return landingNotesOf(input.task).flatMap((note) =>
    note.kind === "account_edit_not_asked"
      ? [
          {
            messageId: `${input.task.taskId}:account-edit-not-asked:${note.path}`,
            body: accountEditNotAskedText(note),
            tone: "error" as const,
            taskId: input.task.taskId,
            evidenceId,
            recordedAt: note.recordedAt,
          },
        ]
      : [],
  )
}
