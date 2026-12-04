import type {
  TaskEvidenceRef,
  TaskOutput,
  TaskRecord,
} from "@outer/gate/contracts/task"
import {
  taskArtifactEvidenceRef,
  taskArtifactListings,
} from "#outer/task/artifacts/task-artifacts"

type TaskEvidenceRefSource = Pick<
  TaskRecord,
  | "taskId"
  | "initiatingEvidenceRefs"
  | "authority"
  | "attempts"
  | "currentRevision"
  | "settlement"
>

export function ownTaskEvidenceRefs(
  taskId: string,
  refs: ReadonlyArray<TaskEvidenceRef>,
): ReadonlyArray<TaskEvidenceRef> {
  const seen = new Set<string>()
  return refs.filter((ref) => {
    if (ref.taskId !== taskId || seen.has(ref.evidenceId)) return false
    seen.add(ref.evidenceId)
    return true
  })
}

export function taskRecordEvidenceRefs(
  task: TaskEvidenceRefSource,
): ReadonlyArray<TaskEvidenceRef> {
  return ownTaskEvidenceRefs(task.taskId, [
    ...task.initiatingEvidenceRefs,
    ...task.attempts.flatMap((attempt) => [
      ...attempt.evidenceRefs,
      ...(attempt.output?.evidenceRefs ?? []),
      ...(attempt.settlement?.evidenceRefs ?? []),
    ]),
    ...taskArtifactListings(task).map(taskArtifactEvidenceRef),
    ...task.authority.grants.flatMap((grant) =>
      grant.evidenceRef === undefined ? [] : [grant.evidenceRef],
    ),
    ...(task.currentRevision?.settlement.evidenceRefs ?? []),
    ...(task.settlement?.evidenceRefs ?? []),
  ])
}

export function citedResultEvidenceRefs(input: {
  readonly task: Pick<TaskRecord, "currentRevision">
  readonly output: Pick<TaskOutput, "evidenceRefs"> | undefined
}): ReadonlyArray<TaskEvidenceRef> {
  return (
    input.output?.evidenceRefs ??
    input.task.currentRevision?.settlement.evidenceRefs ??
    []
  )
}

export function taskRecordResultEvidenceRefs(
  task: Pick<TaskRecord, "attempts" | "currentOutputId" | "currentRevision">,
): ReadonlyArray<TaskEvidenceRef> {
  const outputId = task.currentRevision?.outputId ?? task.currentOutputId
  return citedResultEvidenceRefs({
    task,
    output: task.attempts.find(
      (attempt) => attempt.output?.outputId === outputId,
    )?.output,
  })
}

export function currentResultEvidenceRefs(input: {
  readonly task: Pick<
    TaskRecord,
    "taskId" | "currentOutputId" | "currentRevision"
  >
  readonly outputs: ReadonlyArray<{
    readonly output: Pick<TaskOutput, "outputId" | "evidenceRefs">
    readonly ref: TaskEvidenceRef
  }>
}): ReadonlyArray<TaskEvidenceRef> {
  const outputId =
    input.task.currentRevision?.outputId ?? input.task.currentOutputId
  const current = input.outputs.find(
    (listed) => listed.output.outputId === outputId,
  )
  return ownTaskEvidenceRefs(input.task.taskId, [
    ...(current === undefined ? [] : [current.ref]),
    ...citedResultEvidenceRefs({ task: input.task, output: current?.output }),
  ])
}
