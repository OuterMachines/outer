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
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { asCommandPayload } from "#outer/fleet/computer-command-contract"
import { JournalCommandConflict } from "#outer/journal/journal-service"
import { addressPersonCommand } from "#outer/task/core/addressed-commands"

export const SOURCE_EVENT_WINDOW_MS = 24 * 60 * 60_000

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
    yield* addressPersonCommand({
      person,
      sentBy: "runtime",
      kind: TASK_SOURCE_EVENT_COMMAND,
      commandId,
      taskId: input.taskId,
      spaceId: input.spaceId,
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
        (cause) => cause.cause instanceof JournalCommandConflict,
        () => Effect.void,
      ),
    )
    yield* Effect.logInfo(
      "A channel message for a Task another computer holds is addressed to that Task, and its holder hands it over.",
      {
        code: "source_event_forwarded",
        taskId: input.taskId,
        commandId,
      },
    )
  })
}
