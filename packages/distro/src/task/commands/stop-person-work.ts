import { Clock, Effect, Stream } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { readTaskPlace } from "#outer/roots/root-space"
import { openMemberAccessChanges } from "#outer/spaces/space-member-access"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { TaskQueryService } from "#outer/task/queries/service"

export const stopWorkOfPerson = (personId: string, spaceId?: string) =>
  Effect.gen(function* () {
    const scheduler = yield* AttemptSchedulerService
    const requestedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const running = yield* (yield* TaskQueryService).listRunningTaskIdsOfPerson(
      personId,
    )
    const inSpace =
      spaceId === undefined
        ? running
        : yield* Effect.filter(running, (taskId) =>
            readTaskPlace(taskId).pipe(
              Effect.map((place) => place?.spaceId === spaceId),
              Effect.orElseSucceed(() => false),
            ),
          )
    yield* Effect.forEach(
      inSpace,
      (taskId) =>
        scheduler
          .interruptTask({
            taskId,
            reason: "An admin revoked this person's access.",
            commandKey: `access-revoked:${requestedAt}:${taskId}`,
            requestedAt,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                `Task ${taskId} kept running after its person's access was revoked.`,
                cause,
              ),
            ),
          ),
      { concurrency: 4, discard: true },
    )
  })

export const startMemberAccessStops = Effect.gen(function* () {
  const hub = yield* openMemberAccessChanges(yield* SqliteGatewayDatabase)
  yield* Stream.fromPubSub(hub).pipe(
    Stream.filter((change) => change.paused),
    Stream.runForEach((change) =>
      stopWorkOfPerson(change.memberId, change.spaceId).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A revoked member's Tasks here could not all be stopped.",
            cause,
          ),
        ),
      ),
    ),
    Effect.forkScoped,
  )
})
