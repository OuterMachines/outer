import type { ProcessorAttemptOutput } from "@outer/gate/contracts/invocation"
import type { TaskRecord } from "@outer/gate/contracts/task"
import {
  type TaskTrigger,
  USAGE_LIMIT_TRIGGER_KEY,
} from "@outer/gate/contracts/task-trigger"
import { Effect, Option } from "effect"
import type { TaskQueryApi } from "#outer/task/queries/service"

const TASK_WAIT_CORRELATION_PREFIX = "triggers:"
export const USAGE_LIMIT_TRIGGER = USAGE_LIMIT_TRIGGER_KEY

export function taskHoldsWait(
  task: Pick<TaskRecord, "standing" | "triggers" | "settlement">,
) {
  return (
    task.standing !== true &&
    (task.triggers?.length ?? 0) > 0 &&
    task.settlement?.lifecycle !== "terminal"
  )
}

export function waitsOnTriggers(
  settlement: Pick<ProcessorAttemptOutput["settlement"], "continuation">,
) {
  return (
    settlement.continuation?.kind === "await_event" &&
    settlement.continuation.correlationRef.startsWith(
      TASK_WAIT_CORRELATION_PREFIX,
    )
  )
}

export function waitingOnTriggers(
  taskId: string,
): ProcessorAttemptOutput["settlement"] {
  return {
    lifecycle: "waiting",
    terminalOutcome: null,
    continuation: {
      kind: "await_event",
      correlationRef: `${TASK_WAIT_CORRELATION_PREFIX}${taskId}`,
    },
  }
}

export function closesOnFire(
  task: Pick<TaskRecord, "standing">,
  trigger: Pick<TaskTrigger, "key">,
) {
  return task.standing !== true || trigger.key === USAGE_LIMIT_TRIGGER
}

export function triggersAfterFire(
  task: Pick<TaskRecord, "standing">,
  trigger: Pick<TaskTrigger, "key">,
) {
  return (triggers: ReadonlyArray<TaskTrigger>) =>
    trigger.key === USAGE_LIMIT_TRIGGER || task.standing === true
      ? triggers.filter((candidate) => candidate.key !== trigger.key)
      : []
}

export function waitReasonsOf(
  task: Pick<TaskRecord, "standing" | "triggers" | "settlement">,
) {
  if (!taskHoldsWait(task)) return []
  return (task.triggers ?? []).map((trigger) =>
    trigger.expiresAt === undefined
      ? `Waits for ${trigger.label}.`
      : `Waits for ${trigger.label}, until ${trigger.expiresAt}.`,
  )
}

export function holdSettlementOnOpenWait<E, R>(input: {
  readonly taskId: string
  readonly settlement: ProcessorAttemptOutput["settlement"]
  readonly settlesAtTurnEnd: Effect.Effect<boolean, E, R>
  readonly queries: Pick<TaskQueryApi, "getTaskRecord">
}) {
  return Effect.gen(function* () {
    if (
      input.settlement.lifecycle !== "terminal" ||
      input.settlement.terminalOutcome !== "succeeded"
    )
      return input.settlement
    const task = yield* input.queries.getTaskRecord(input.taskId)
    if (Option.isNone(task) || !taskHoldsWait(task.value))
      return input.settlement
    return (yield* input.settlesAtTurnEnd)
      ? input.settlement
      : waitingOnTriggers(input.taskId)
  })
}
