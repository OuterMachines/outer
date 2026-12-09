import { Cause, Deferred, Effect, Option, PubSub } from "effect"
import { ComputerRemovals } from "#outer/computers/computer-pairing-service"
import { removedFromPersonHere } from "#outer/computers/removed-computer-starts"
import { TaskPlaces } from "#outer/execution-host/task-places-service"
import { TaskHolders } from "#outer/lead/task-holders"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { stopRuntimeServicesForUser } from "#outer/runtime/services/user-runtime-workflows"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { OuterUsersRepository } from "#outer/users/repository"

export const startRemovedComputerStops = Effect.gen(function* () {
  const scheduler = yield* AttemptSchedulerService
  const users = yield* OuterUsersRepository
  const removals = yield* Effect.serviceOption(ComputerRemovals)
  const context =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof removedFromPersonHere>>
    >()
  const holders = yield* Effect.serviceOption(TaskHolders)
  const places = yield* Effect.serviceOption(TaskPlaces)
  const runtimeContext =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof stopRuntimeServicesForUser>>
    >()
  const placesClosed = (personId: string) =>
    Effect.gen(function* () {
      if (Option.isNone(holders) || Option.isNone(places)) return 0
      const held = (yield* holders.value.heldClaims).filter(
        ({ owner }) =>
          owner.kind === "context_identity" &&
          owner.contextIdentityId === personId,
      )
      for (const { taskId } of held)
        yield* places.value.closeTaskSessions(
          taskId,
          "this computer was removed from your computers",
        )
      return held.length
    })
  const stop = (personId: string) =>
    Effect.gen(function* () {
      const turnsEnded = yield* scheduler.endWorkRemovedHere(personId)
      const tasksClosed = yield* placesClosed(personId)
      const servicesStopped = yield* stopRuntimeServicesForUser({
        personId,
      }).pipe(
        Effect.provide(runtimeContext),
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "This computer was removed from your computers and could not stop every program and channel it ran for you; it starts no work for you either way.",
            { personId, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(false)),
        ),
      )
      yield* Effect.logWarning(
        "This computer was removed from your computers, so it stopped the work, programs and channels it ran for you, starts none, and follows no lead for you.",
        {
          code: "computer_removed_here",
          personId,
          turnsEnded,
          tasksClosed,
          servicesStopped,
        },
      )
    })
  if (Option.isSome(removals)) {
    const told = yield* PubSub.subscribe(removals.value.removedHere)
    yield* PubSub.take(told).pipe(
      Effect.flatMap((removed) =>
        stop(removed.personId).pipe(
          Effect.ensuring(Deferred.succeed(removed.stopped, undefined)),
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    )
  }
  yield* users.listActivePersons().pipe(
    Effect.flatMap((persons) =>
      Effect.forEach(
        persons,
        (personId) =>
          removedFromPersonHere(personId).pipe(
            Effect.provide(context),
            Effect.flatMap((removed) =>
              !removed
                ? Effect.void
                : Option.isSome(removals)
                  ? removals.value.foundRemovedHere(personId)
                  : stop(personId),
            ),
          ),
        { discard: true },
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "Whether this computer was removed from its persons' computers could not be read at start; it starts no work for a person it was removed from either way.",
        { cause },
      ),
    ),
    afterGatewayStarted,
    Effect.forkScoped,
  )
})
