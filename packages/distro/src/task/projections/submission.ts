import { FORWARDED_TURN_SOURCE } from "#outer/conversation/turn-text"
import type { TaskView } from "@outer/gate/contracts/task"

export function initialTaskTurn(task: TaskView) {
  const ref = task.turnRefs[0]
  const first =
    ref?.kind === "task_turn"
      ? task.content.turns.find(
          (turn) => turn.taskId === ref.taskId && turn.turnId === ref.turnId,
        )
      : undefined
  return first?.origin.source === FORWARDED_TURN_SOURCE ? undefined : first
}
