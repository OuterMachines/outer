import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_TASK_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Layer, Option, Stream } from "effect"
import { TurnsWaitingForSeat } from "#outer/fleet/held-task-seats"
import { JournalReader } from "#outer/journal/read"
import { createRuntimeEvent } from "#outer/runtime/events"
import { publishToTaskSpaceReaders } from "#outer/spaces/space-reader-events"
import { OuterTaskRepository } from "#outer/task/persistence/repository"

export const taskChangeAnnouncementsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const reader = yield* JournalReader
    const bus = yield* GatewayEventBus
    const tasks = yield* OuterTaskRepository
    const announce = (taskId: string) =>
      publishToTaskSpaceReaders({
        database,
        reader,
        bus,
        taskId,
        event: ({ personId, spaceId }) =>
          createRuntimeEvent({
            personId,
            type: RUNTIME_EVENT_TASK_CHANGED,
            source: "task",
            spaceId,
            properties: { taskId },
          }),
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `Task ${taskId} was committed but its live update was not published.`,
            cause,
          ),
        ),
      )
    const turnsWaitingForSeat = yield* Effect.serviceOption(TurnsWaitingForSeat)
    yield* (
      Option.isSome(turnsWaitingForSeat)
        ? Stream.merge(tasks.committed, turnsWaitingForSeat.value.changed)
        : tasks.committed
    ).pipe(Stream.runForEach(announce), Effect.forkScoped)
  }),
)
