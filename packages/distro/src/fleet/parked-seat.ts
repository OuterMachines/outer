import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option, PubSub } from "effect"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { TaskSeatLifecycle } from "#outer/fleet/task-seat-birth-authority"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { commandsForMovedSeatsTriedAgain } from "#outer/journal/command-outbox"
import { journalSpaceScope } from "#outer/journal/entry"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"

export const taskSeatsArrived = Effect.serviceOption(TaskSeatLifecycle).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.void,
      onSome: (seats) =>
        PubSub.publish(seats.returned, undefined).pipe(Effect.asVoid),
    }),
  ),
  Effect.andThen(Effect.serviceOption(SqliteGatewayDatabase)),
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.void,
      onSome: commandsForMovedSeatsTriedAgain,
    }),
  ),
)

export function takeTaskSeatParkedHere(task: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    const decided = yield* resolveCurrentTaskFleetSeatDecision(
      yield* FleetFactRepository,
      {
        taskId: task.taskId,
        scope: journalSpaceScope(task.spaceId),
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        inspectLifecycle: true,
      },
    ).pipe(Effect.option)
    if (
      Option.isNone(decided) ||
      decided.value.seat.status !== "parked" ||
      decided.value.seat.parkedFor?.computerId !== me
    )
      return false
    yield* (yield* TaskSeatHandoff).take({
      taskId: task.taskId,
      spaceId: task.spaceId,
      ownerPrincipal: yield* (yield* SpaceRepository).loadSpaceOwner(
        task.spaceId,
      ),
    })
    yield* taskSeatsArrived
    return true
  })
}
