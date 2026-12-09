import { addressedSource } from "#outer/task/core/addressed-command-kinds"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  type TaskSourceEventResult,
  TaskSourceEventCommandSchema,
  TaskSourceEventResultSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import { Clock, Effect, Option, Schema } from "effect"
import {
  type JournalCommandReceiveInput,
  JournalCommandRelayError,
} from "#outer/fleet/journal-command-relay"
import { asCommandPayload } from "#outer/fleet/computer-command-contract"
import { sourceEventDelivery } from "#outer/spaces/services/trigger-sources"
import {
  SOURCE_EVENT_WINDOW_MS,
  sourceEventCommandId,
} from "#outer/task/triggers/source-event-forward"
import {
  channelMessageHanded,
  fireHeldSourceEvent,
} from "#outer/task/triggers/task-triggers"
import { taskSeatRoute } from "#outer/journal/person-command"

const decodeCommand = Schema.decodeUnknownEffect(TaskSourceEventCommandSchema, {
  onExcessProperty: "error",
})

function encodeResult(result: TaskSourceEventResult) {
  return asCommandPayload(TaskSourceEventResultSchema, result).pipe(
    Effect.map((encoded) => ({ result: encoded })),
  )
}

export function receiveSourceEvent(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* decodeCommand(input.command.payload)
    if (
      !addressedSource(input) ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.taskId ||
      input.target.subject !== payload.taskId ||
      input.target.spaceId !== payload.spaceId ||
      payload.commandId !==
        (yield* sourceEventCommandId({
          taskId: payload.taskId,
          trigger: payload.trigger,
          event: payload.event,
        }))
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The channel message changed its signed source entry or the Task it names.",
      })
    if (!ownerPrincipalRefsEqual(payload.person, input.sourceOwner))
      return yield* encodeResult({
        kind: "refused",
        message:
          "The channel message names a person other than the one whose computer signed it.",
      })
    if (payload.event.kind !== "source")
      return yield* encodeResult({
        kind: "refused",
        message: "Only a channel message is handed to a Task this way.",
      })
    const event = payload.event
    const expired =
      Date.parse(input.sourceEntry.authoredAt) <
      (yield* Clock.currentTimeMillis) - SOURCE_EVENT_WINDOW_MS
    const delivery =
      event.delivery ?? (yield* sourceEventDelivery(event.bundle, event.event))
    if (expired && delivery === undefined)
      return yield* new JournalCommandRelayError({
        message:
          "This computer is waiting for the channel source's delivery policy.",
      })
    if (expired && delivery === "day") {
      yield* Effect.logWarning(
        "A channel message waited a day for the computer holding its Task and is no longer handed to it.",
        {
          code: "source_event_withdrawn",
          taskId: payload.taskId,
          commandId: payload.commandId,
          askedAt: input.sourceEntry.authoredAt,
        },
      )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The channel message waited a day for the computer holding its Task.",
      })
    }
    const fired = yield* fireHeldSourceEvent({
      personId: payload.person.contextIdentityId,
      taskId: payload.taskId,
      trigger: payload.trigger,
      event,
      untilAccepted: delivery === "until_accepted",
    })
    if (fired === "elsewhere") {
      const route = yield* taskSeatRoute({
        taskId: payload.taskId,
        spaceId: payload.spaceId,
      }).pipe(Effect.option)
      return yield* new JournalCommandRelayError({
        message:
          "This computer no longer holds the Task the channel message is for; it goes to the computer that does.",
        waiting: "task_moved",
        ...(Option.isSome(route) && route.value.kind === "remote"
          ? { holderComputerId: route.value.computer.computerId }
          : {}),
      })
    }
    if (fired === "waiting")
      return yield* new JournalCommandRelayError({
        message: "The channel message is waiting for its Task to accept it.",
      })
    if (fired === "not_theirs")
      return yield* encodeResult({
        kind: "refused",
        message: "The Task the channel message names is not the sender's.",
      })
    yield* channelMessageHanded({
      taskId: payload.taskId,
      event: payload.event,
      from: input.sourceComputer.computerId,
    })
    return yield* encodeResult({ kind: "accepted" })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message:
              "This computer could not hand the channel message to its Task yet.",
            cause,
          }),
    ),
  )
}
