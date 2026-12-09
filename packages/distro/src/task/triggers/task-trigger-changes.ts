import type { TaskTriggerInput } from "@outer/gate/contracts/task-trigger"
import { RuntimeSchedulerProviderService } from "@outer/services/scheduler"
import { Clock, Effect } from "effect"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  scheduleProviderOrUnavailable,
  timedTaskTriggers,
} from "#outer/task/triggers/trigger-admission"

export const addTaskTriggers = (input: {
  readonly taskId: string
  readonly triggers: ReadonlyArray<TaskTriggerInput>
}) =>
  Effect.gen(function* () {
    const admittedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const timed = yield* timedTaskTriggers({
      triggers: input.triggers,
      admittedAt,
    }).pipe(
      Effect.provideService(
        RuntimeSchedulerProviderService,
        yield* scheduleProviderOrUnavailable,
      ),
    )
    const added = new Set(timed.map((trigger) => trigger.key))
    return yield* (yield* TaskCommandService).replaceTriggers({
      taskId: input.taskId,
      change: (triggers) => [
        ...triggers.filter((trigger) => !added.has(trigger.key)),
        ...timed,
      ],
    })
  })
