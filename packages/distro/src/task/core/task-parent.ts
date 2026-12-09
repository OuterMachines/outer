import type { TaskRecord } from "@outer/gate/contracts/task"

export function parentTaskIdOf(task: Pick<TaskRecord, "lineage">) {
  const parent = task.lineage?.find(
    (edge) => edge.relation === "parent",
  )?.taskRef
  return parent?.kind === "task" ? parent.taskId : undefined
}

export function storedParentTaskIdOf(task: Pick<TaskRecord, "lineage">) {
  return parentTaskIdOf(task) ?? null
}
