import { GatewayEventBus } from "@outer/gate"
import type { TaskView } from "@outer/gate/contracts/task"
import { taskAlwaysOn } from "@outer/gate/contracts/space-places"
import { Effect } from "effect"
import { OuterUsersRepository } from "#outer/users/repository"
import { TaskQueryService } from "#outer/task/queries/service"
import { isActiveAttemptStatus } from "#outer/task/invocation/scheduler-internal/attempt-input"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  OuterRuntimeRefreshQueueRepository,
  type RuntimeRefreshPlugins,
} from "#outer/runtime/refresh-queue-repository"

const LIVE_TASK_PRE_ATTEMPT_STATUSES: ReadonlySet<string> = new Set([
  "accepted",
  "routing",
  "running",
] as const)

export function taskBlocksUserRuntimeRefresh(
  task: Pick<TaskView, "status" | "attempts">,
) {
  return (
    LIVE_TASK_PRE_ATTEMPT_STATUSES.has(task.status) ||
    task.attempts.some((attempt) => isActiveAttemptStatus(attempt.status))
  )
}

export function hasRuntimeRefreshBlockingTask(personId: string) {
  return Effect.gen(function* () {
    const taskQueries = yield* TaskQueryService
    const task = yield* taskQueries.listTaskUnsettledOrAttempting()
    return task.some(
      (candidate) =>
        candidate.identity.personId === personId &&
        !taskAlwaysOn(candidate) &&
        taskBlocksUserRuntimeRefresh(candidate),
    )
  })
}

export function queueUserRuntimeRefreshIfBlocked(input: {
  readonly personId: string
  readonly reason: string
  readonly plugins?: RuntimeRefreshPlugins
}) {
  return Effect.gen(function* () {
    const runtimeRefreshQueue = yield* OuterRuntimeRefreshQueueRepository
    const users = yield* OuterUsersRepository
    const user = yield* users.loginOfPerson(input.personId)
    if (user?.status !== "active") {
      yield* runtimeRefreshQueue.clearQueuedRuntimeRefreshes(input)
      return false
    }
    if (!(yield* hasRuntimeRefreshBlockingTask(input.personId))) return false
    const queued = yield* runtimeRefreshQueue.enqueueRuntimeRefresh(input)
    const eventBus = yield* GatewayEventBus
    yield* eventBus.publish(
      createRuntimeEvent({
        personId: queued.personId,
        type: "runtime.user_runtime.refresh_queued",
        source: "runtime_refresh_queue",
        properties: queued,
      }),
    )
    return true
  })
}
