import { taskReceivesChannel } from "@outer/gate/contracts/channel-receiver"
import { taskAlwaysOn } from "@outer/gate/contracts/space-places"
import type { TaskView } from "@outer/gate/contracts/task"

type TakeOverKind = "stays_up" | "runs_once"

export function takeOverKind(
  task: Pick<TaskView, "settlement" | "triggers" | "metadata">,
): TakeOverKind {
  if (task.settlement?.lifecycle === "terminal") return "runs_once"
  return (task.triggers?.length ?? 0) > 0 ||
    taskReceivesChannel(task) !== undefined ||
    taskAlwaysOn(task)
    ? "stays_up"
    : "runs_once"
}
