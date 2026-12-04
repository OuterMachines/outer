import { Effect, Option } from "effect"
import { TaskSeatsOnDemand } from "#outer/fleet/held-task-seats"
import { holdRestingSeatHere } from "#outer/journal/person-command"
import { newTasksThinkHere } from "#outer/task/composition/task-create-on-manager-computer"
import { taskSeatHeardHere } from "#outer/task/triggers/task-triggers"

type WarmedTask = {
  readonly taskId: string
  readonly spaceId: string
}

const holdRestingSeatToWarm = (task: WarmedTask) =>
  Effect.serviceOption(TaskSeatsOnDemand).pipe(
    Effect.flatMap((seats) =>
      Option.isNone(seats)
        ? Effect.void
        : holdRestingSeatHere(task, seats.value.resume).pipe(Effect.asVoid),
    ),
  )

export const nextTurnRunsHere = (task: WarmedTask) =>
  taskSeatHeardHere(task.taskId, null).pipe(
    Effect.flatMap((holder) => {
      switch (holder) {
        case "here":
        case "held_here":
        case "handed_here":
        case "catching_up":
          return Effect.succeed(true)
        case "unresolved":
          return newTasksThinkHere(task.spaceId)
        default:
          return Effect.succeed(false)
      }
    }),
    Effect.orElseSucceed(() => false),
  )

export const seatedElsewhere = (taskId: string) =>
  taskSeatHeardHere(taskId, null).pipe(
    Effect.map((holder) => holder === "elsewhere"),
  )

export const holdSeatToWarmHere = (task: WarmedTask) =>
  holdRestingSeatToWarm(task).pipe(Effect.andThen(nextTurnRunsHere(task)))
