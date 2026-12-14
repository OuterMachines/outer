import type { TaskOrigin } from "@outer/gate/contracts/task"
import { TASK_GRAPH_CHILD_CREATOR } from "#outer/task/persistence/repository"

export function automaticChild(origin: TaskOrigin | undefined) {
  return (
    origin?.source === TASK_GRAPH_CHILD_CREATOR &&
    origin.metadata?.agentPlacement === "auto"
  )
}
