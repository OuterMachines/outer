import type { TaskPlacePin } from "@outer/gate/contracts/place"
import type { TaskAttemptRef, TaskRecord } from "@outer/gate/contracts/task"

export function isCommandChildOf(
  task: Pick<TaskRecord, "executor" | "place">,
  parentTaskId: string,
) {
  return (
    task.executor?.kind === "program" &&
    task.executor.language === "shell" &&
    task.place?.parentWorkspace === parentTaskId
  )
}

export function workingCopyPlace(input: {
  readonly placeId: string
  readonly attempt: Pick<TaskAttemptRef, "placeHost" | "place"> | undefined
  readonly pin: TaskPlacePin | undefined
  readonly here: string
}) {
  return {
    placeId: input.placeId,
    computerId:
      input.attempt?.placeHost?.computerId ??
      input.attempt?.place?.host?.computerId ??
      input.pin?.list?.find((entry) => entry.placeId === input.placeId)?.host
        ?.computerId ??
      input.here,
  }
}
