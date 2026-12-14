import { taskReceivesChannel } from "@outer/gate/contracts/channel-receiver"
import { taskAlwaysOn } from "@outer/gate/contracts/space-places"
import type { TaskView } from "@outer/gate/contracts/task"
import type { TaskTrigger } from "@outer/gate/contracts/task-trigger"
import { Effect, Predicate } from "effect"
import { taskHasJobs } from "#outer/execution-host/declared-job-store"
import { SPACE_STARTED_SOURCE } from "#outer/ingress/host-sources"
import { stoppedForAway } from "#outer/task/core/away-stop"
import { latestOwnAttempt } from "#outer/task/core/progress"
import {
  recordedTriggerEvents,
  taskHasLiveAttempt,
} from "#outer/task/triggers/task-triggers"

function taskHasWork(
  task: Pick<
    TaskView,
    | "attempts"
    | "settlement"
    | "triggers"
    | "metadata"
    | "external"
    | "status"
    | "waitingOn"
    | "waitingReasons"
    | "blockedReason"
    | "turnRefs"
    | "declaration"
  >,
  fired: ReadonlySet<string> = new Set(),
) {
  if (taskHasLiveAttempt(task)) return true
  if (task.settlement?.lifecycle === "terminal") return false
  const latest = latestOwnAttempt(task)
  if (latest !== undefined && stoppedForAway(latest)) return true
  return (
    admittedWithSomethingToRun(task) ||
    (task.triggers ?? []).some(triggerCanStillFire(task, fired)) ||
    taskReceivesChannel(task) !== undefined ||
    taskAlwaysOn(task)
  )
}

const admittedWithSomethingToRun = (
  task: Pick<
    TaskView,
    | "attempts"
    | "external"
    | "status"
    | "waitingOn"
    | "waitingReasons"
    | "blockedReason"
    | "turnRefs"
    | "declaration"
  >,
) =>
  task.attempts.length === 0 &&
  (task.declaration?.withoutGoal !== true || task.turnRefs.length > 0) &&
  task.external === undefined &&
  task.status !== "up_to_date" &&
  task.status !== "stopped" &&
  task.waitingOn.length === 0 &&
  (task.waitingReasons?.length ?? 0) === 0 &&
  task.blockedReason === undefined

const firstStartOnly = (source: TaskTrigger["source"]) => {
  if (
    source.kind !== "source" ||
    source.bundle !== SPACE_STARTED_SOURCE.bundle ||
    source.event !== SPACE_STARTED_SOURCE.event
  )
    return false
  const first = source.prefilter?.first
  return (
    first !== undefined &&
    (Predicate.isString(first) ? [first] : first).every(
      (value) => value === "true",
    )
  )
}

const tookATurn = (task: Pick<TaskView, "attempts">) =>
  task.attempts.some((attempt) => attempt.status !== "failed")

const triggerCanStillFire =
  (task: Pick<TaskView, "attempts">, fired: ReadonlySet<string>) =>
  (trigger: TaskTrigger) =>
    trigger.source.kind === "schedule"
      ? trigger.nextAt !== null
      : !(
          firstStartOnly(trigger.source) &&
          (fired.has(trigger.key) || tookATurn(task))
        )

export const taskHasWorkNow = (task: TaskView) =>
  Effect.gen(function* () {
    if (task.attempts.length > 0 && (yield* taskHasJobs(task.taskId)))
      return true
    return yield* taskHasTurnWork(task)
  })

export const taskHasTurnWork = (task: TaskView) =>
  Effect.gen(function* () {
    if (
      !taskHasWork(task) ||
      !(task.triggers ?? []).some((trigger) => firstStartOnly(trigger.source))
    )
      return taskHasWork(task)
    const events = yield* recordedTriggerEvents(task).pipe(
      Effect.orElseSucceed(() => []),
    )
    return taskHasWork(
      task,
      new Set(
        events.flatMap((event) =>
          event.value.outcome === "fired" ? [event.value.trigger] : [],
        ),
      ),
    )
  })
