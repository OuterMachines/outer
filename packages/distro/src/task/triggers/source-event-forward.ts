import { personRef } from "@outer/gate/contracts/context-identity"
import { TASK_SOURCE_EVENT_COMMAND } from "@outer/gate/contracts/journal-command"
import {
  TASK_SOURCE_EVENT_COMMAND_SCHEMA_VERSION,
  TaskSourceEventCommandSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  type TaskTriggerEvent,
  taskTriggerEventKey,
} from "@outer/gate/contracts/task-trigger"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, lt } from "drizzle-orm"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { asCommandPayload } from "#outer/fleet/computer-command-contract"
import { SeatLiveness } from "#outer/fleet/seat-liveness"
import { CurrentTaskFleetSeatDecisionResolver } from "#outer/fleet/task-seat-authority"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { withdrawOutboxCommand } from "#outer/journal/command-outbox"
import { journalSpaceScope } from "#outer/journal/entry"
import { JournalCommandConflict } from "#outer/journal/journal-service"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  deliverPersonCommands,
  queuePersonCommand,
} from "#outer/journal/person-command"

const SOURCE_EVENT_WINDOW_MS = 24 * 60 * 60_000

export class SourceEventForwardError extends Data.TaggedError(
  "SourceEventForwardError",
)<{
  readonly message: string
}> {}

const decodeCommand = Schema.decodeUnknownEffect(TaskSourceEventCommandSchema, {
  onExcessProperty: "error",
})

export function sourceEventCommandId(input: {
  readonly taskId: string
  readonly trigger: string
  readonly event: TaskTriggerEvent
}) {
  return durableIdentityDigest("outer.task-source-event.v1", [
    canonicalJson({
      taskId: input.taskId,
      trigger: input.trigger,
      event: taskTriggerEventKey(input.event),
    }),
  ]).pipe(
    Effect.map((digest) => `${TASK_SOURCE_EVENT_COMMAND}:sha256:${digest}`),
  )
}

export function forwardSourceEvent(input: {
  readonly personId: string
  readonly spaceId: string
  readonly taskId: string
  readonly trigger: string
  readonly event: Extract<TaskTriggerEvent, { readonly kind: "source" }>
}) {
  return Effect.gen(function* () {
    const commandId = yield* sourceEventCommandId(input)
    const person = personRef(input.personId)
    yield* queuePersonCommand({
      person,
      kind: TASK_SOURCE_EVENT_COMMAND,
      commandId,
      target: input.taskId,
      payload: yield* asCommandPayload(TaskSourceEventCommandSchema, {
        schemaVersion: TASK_SOURCE_EVENT_COMMAND_SCHEMA_VERSION,
        commandId,
        person,
        spaceId: input.spaceId,
        taskId: input.taskId,
        trigger: input.trigger,
        event: input.event,
      }),
    }).pipe(
      Effect.catchIf(
        (cause) => cause instanceof JournalCommandConflict,
        () => Effect.void,
      ),
    )
    yield* Effect.logInfo(
      "A channel message for a Task another computer holds is sent to that computer.",
      { code: "source_event_forwarded", taskId: input.taskId, commandId },
    )
  })
}

const withdrawExpiredSourceEvents = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const cutoff = new Date(
    (yield* Clock.currentTimeMillis) - SOURCE_EVENT_WINDOW_MS,
  ).toISOString()
  const expired = yield* database.db
    .select({ commandId: outerCommandOutbox.commandId })
    .from(outerCommandOutbox)
    .where(
      and(
        eq(outerCommandOutbox.kind, TASK_SOURCE_EVENT_COMMAND),
        lt(outerCommandOutbox.createdAt, cutoff),
      ),
    )
    .all()
  for (const row of expired)
    yield* withdrawOutboxCommand(database, row.commandId)
}).pipe(
  Effect.catch((cause) =>
    Effect.logInfo(
      "Channel messages older than a day could not be withdrawn from the outbox; the next delivery round tries again.",
      { cause },
    ),
  ),
)

function takeOverFromSilentHolder(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const liveness = yield* Effect.serviceOption(SeatLiveness)
    if (Option.isNone(liveness)) return
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    const decision =
      yield* (yield* CurrentTaskFleetSeatDecisionResolver).resolve({
        taskId: input.taskId,
        scope: journalSpaceScope(input.spaceId),
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        inspectLifecycle: true,
      })
    const holder = decision.seat.holderComputer.computerId
    if (holder === here || decision.seat.status !== "active") return
    if ((yield* liveness.value.claim(decision.seat)).kind !== "silent") return
    yield* (yield* TaskSeatHandoff).takeOver({
      taskId: input.taskId,
      spaceId: input.spaceId,
      ownerPrincipal: yield* (yield* SpaceRepository).loadSpaceOwner(
        input.spaceId,
      ),
    })
    yield* Effect.logInfo(
      "A channel message waited for a Task whose computer went silent, so this computer took the Task over to hand it the message.",
      { code: "source_event_took_over", taskId: input.taskId, from: holder },
    )
  }).pipe(
    Effect.catch((cause) =>
      Effect.logInfo(
        "A channel message waits for the computer holding its Task; this computer could not take the Task over.",
        { taskId: input.taskId, cause },
      ),
    ),
  )
}

export function deliverSourceEvents(commandId?: string) {
  return withdrawExpiredSourceEvents.pipe(
    Effect.andThen(
      deliverPersonCommands({
        kind: TASK_SOURCE_EVENT_COMMAND,
        ...(commandId === undefined ? {} : { commandId }),
        address: (command) =>
          decodeCommand(command.payload).pipe(
            Effect.flatMap((payload) =>
              payload.commandId === command.commandId &&
              payload.taskId === command.target
                ? takeOverFromSilentHolder(payload).pipe(
                    Effect.as({
                      person: payload.person,
                      taskId: payload.taskId,
                      spaceId: payload.spaceId,
                    }),
                  )
                : Effect.fail(
                    new SourceEventForwardError({
                      message:
                        "The queued channel message changed the Task it names.",
                    }),
                  ),
            ),
          ),
      }),
    ),
  )
}
