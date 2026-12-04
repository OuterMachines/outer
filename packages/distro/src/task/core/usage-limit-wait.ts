import type {
  Attempt,
  ProcessorAttemptOutput,
} from "@outer/gate/contracts/invocation"
import {
  type TaskTriggerInput,
  USAGE_LIMIT_WAIT_ENDED_OPENING,
} from "@outer/gate/contracts/task-trigger"
import type { ModelEgressSettlement } from "@outer/services/model"
import { Effect, Option } from "effect"
import {
  USAGE_LIMIT_TRIGGER,
  waitingOnTriggers,
} from "#outer/task/triggers/task-wait"

export function usageLimitResetsAfter(input: {
  readonly settlement: ProcessorAttemptOutput["settlement"]
  readonly egress: Option.Option<ModelEgressSettlement>
  readonly now: string
}): string | undefined {
  if (
    input.settlement.lifecycle !== "terminal" ||
    input.settlement.terminalOutcome !== "failed" ||
    Option.isNone(input.egress)
  )
    return undefined
  const resets = input.egress.value.calls.flatMap((call) =>
    call.usageLimitResetsAt === undefined ? [] : [call.usageLimitResetsAt],
  )
  const latest = resets
    .toSorted((left, right) => Date.parse(left) - Date.parse(right))
    .at(-1)
  if (latest === undefined) return undefined
  const stillLimited = Date.parse(latest) > Date.parse(input.now)
  if (stillLimited) return latest
  return input.egress.value.calls.at(-1)?.usageLimitResetsAt === undefined
    ? undefined
    : input.now
}

export function usageLimitWaitSummary(resetsAt: string) {
  return `The plan's usage limit was reached; this Task waits until it resets at ${resetsAt} and then continues from where it saved its place.`
}

function usageLimitTrigger(resetsAt: string): TaskTriggerInput {
  return {
    key: USAGE_LIMIT_TRIGGER,
    source: {
      kind: "schedule",
      schedule: { kind: "once", at: resetsAt },
      timezone: "UTC",
    },
    instructions: `The plan's usage limit reset at ${resetsAt}. Carry on from where you saved your place.`,
  }
}

export function waitForUsageLimitReset<E>(input: {
  readonly attempt: Pick<Attempt, "taskId">
  readonly resetsAt: string
  readonly addTrigger: (trigger: TaskTriggerInput) => Effect.Effect<void, E>
}) {
  return input
    .addTrigger(usageLimitTrigger(input.resetsAt))
    .pipe(Effect.as(waitingOnTriggers(input.attempt.taskId)))
}

export function usageLimitWaitEndedSummary(resetsAt: string) {
  return `${USAGE_LIMIT_WAIT_ENDED_OPENING} ${resetsAt}; the next Attempt carried on from where it saved its place.`
}
