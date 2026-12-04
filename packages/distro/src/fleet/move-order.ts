import { taskAlwaysOn } from "@outer/gate/contracts/space-places"
import type { OpenTask } from "#outer/fleet/seat-drain"

export const MOVES_PER_BATCH = 16
export const NEXT_BATCH_AFTER_MILLIS = 250

type MoveCandidate = Pick<OpenTask, "taskId" | "dueAt" | "metadata"> & {
  readonly waitedOn: boolean
}

export const moveRank = (task: MoveCandidate) =>
  task.waitedOn ? 0 : taskAlwaysOn(task) ? 1 : task.dueAt !== null ? 2 : 3
