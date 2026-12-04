import { Effect, Option } from "effect"
import { ExecutionCoreTasks } from "#outer/execution-core/ports"

export function resumedWhereLapsed(taskId: string) {
  return Effect.gen(function* () {
    const tasks = yield* Effect.serviceOption(ExecutionCoreTasks)
    if (Option.isNone(tasks) || !(yield* tasks.value.seatLapsedHere(taskId)))
      return false
    yield* Effect.logInfo(
      "This computer holds the Task's seat but its lease ran out, so it holds the seat again before going on.",
      { code: "seat_resumed_on_demand", taskId },
    )
    return yield* tasks.value.resumeSeat(taskId)
  })
}

export function seatUsed(taskId: string) {
  return Effect.serviceOption(ExecutionCoreTasks).pipe(
    Effect.flatMap((tasks) =>
      Option.isNone(tasks) ? Effect.void : tasks.value.seatUsed(taskId),
    ),
  )
}
