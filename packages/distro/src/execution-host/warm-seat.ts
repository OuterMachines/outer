import { Effect } from "effect"
import { taskSeatActsHere } from "#outer/journal/person-command"
import { taskHeldElsewhere } from "#outer/task/triggers/task-triggers"

type WarmedTask = {
  readonly taskId: string
  readonly spaceId: string
}

export const nextTurnRunsHere = (task: WarmedTask) =>
  taskSeatActsHere(task).pipe(Effect.orElseSucceed(() => false))

export const seatedElsewhere = (taskId: string) => taskHeldElsewhere(taskId)
