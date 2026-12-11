import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { TASK_VERB_COMMAND_SCHEMA_VERSION } from "@outer/gate/contracts/task-commands"
import { Clock, Data, Effect, Option } from "effect"
import { TaskQueryService } from "#outer/task/queries/service"
import { taskSeatRoute } from "#outer/journal/person-command"
import { requestPersonTaskVerb } from "#outer/roots/task-command-relay"
import { TaskCommandService } from "#outer/task/commands/service"
import { visiblePersonTask } from "#outer/task/commands/person-task-verbs"
import { taskHoldsWait } from "#outer/task/triggers/task-wait"

export class PersonEndWaitRefused extends Data.TaggedError(
  "PersonEndWaitRefused",
)<{
  readonly code:
    | "not_found"
    | "no_wait"
    | "trigger_not_found"
    | "seat_not_held"
    | "unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

function personEndedWaitText(label: string) {
  return `The person ended this Task's wait: they stopped it waiting for ${label}, its last trigger, so nothing wakes this Task from a trigger now. Carry on without what it waited for.`
}

export const endTaskWaitAsPerson = (input: {
  readonly person: ContextIdentityRef
  readonly taskId: string
  readonly triggerKey: string
}) =>
  Effect.gen(function* () {
    const visible = yield* visiblePersonTask({
      person: input.person,
      taskId: input.taskId,
    })
    const found =
      visible === undefined
        ? Option.none()
        : yield* (yield* TaskQueryService).getTask(visible.taskId)
    const task = Option.getOrUndefined(found)
    if (task === undefined)
      return yield* new PersonEndWaitRefused({
        code: "not_found",
        message: `Task ${input.taskId} was not found.`,
      })
    if (!taskHoldsWait(task))
      return yield* new PersonEndWaitRefused({
        code: "no_wait",
        message: `Task ${task.taskId} is not waiting on any trigger.`,
      })
    const seat = yield* taskSeatRoute({
      taskId: task.taskId,
      spaceId: task.spaceRef.spaceId,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new PersonEndWaitRefused({
            code: "unavailable",
            message: "The Task's seat could not be read.",
            cause,
          }),
      ),
    )
    if (seat.kind === "remote")
      return yield* new PersonEndWaitRefused({
        code: "seat_not_held",
        message: `Task ${task.taskId} is held by another of your computers; end its wait from that computer.`,
      })
    const removed = (task.triggers ?? []).find(
      (trigger) => trigger.key === input.triggerKey,
    )
    if (removed === undefined)
      return yield* new PersonEndWaitRefused({
        code: "trigger_not_found",
        message: `Task ${task.taskId} does not wait on a trigger named ${input.triggerKey}.`,
      })
    const changed = yield* (yield* TaskCommandService)
      .replaceTriggers({
        taskId: task.taskId,
        change: (triggers) =>
          triggers.filter((trigger) => trigger.key !== removed.key),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PersonEndWaitRefused({
              code: "unavailable",
              message: "The Task's trigger could not be removed.",
              cause,
            }),
        ),
      )
    if ((changed.triggers ?? []).length > 0) {
      const view = yield* (yield* TaskQueryService).getTask(task.taskId)
      return {
        kind: "decided" as const,
        task: Option.getOrElse(view, () => task),
      }
    }
    const commands = yield* TaskCommandService
    const endedAt = yield* Clock.currentTimeMillis
    return yield* requestPersonTaskVerb({
      person: input.person,
      sentBy: "runtime",
      command: {
        schemaVersion: TASK_VERB_COMMAND_SCHEMA_VERSION,
        kind: "task.turn",
        taskId: task.taskId,
        commandId: `end-wait:${task.taskId}:${removed.key}:${endedAt}`,
        text: personEndedWaitText(removed.label),
      },
    }).pipe(
      Effect.onError(() =>
        commands
          .replaceTriggers({
            taskId: task.taskId,
            change: (triggers) =>
              triggers.some((trigger) => trigger.key === removed.key)
                ? triggers
                : [...triggers, removed],
          })
          .pipe(Effect.ignore),
      ),
    )
  })
