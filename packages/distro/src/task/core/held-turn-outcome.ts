import {
  RAISE_BUSY_CATCHER_MS,
  type RaiseRouteOutcome,
} from "@outer/gate/contracts/raise"
import type { TaskView } from "@outer/gate/contracts/task"
import { startsAgain } from "#outer/task/core/starts-again"
import { isActiveAttemptStatus } from "#outer/task/invocation/scheduler-internal/attempt-input"

type HeldTurnOutcome = Exclude<RaiseRouteOutcome, "handled" | "passed_on">

export function heldTurnOutcome(input: {
  readonly holder: TaskView | undefined
  readonly toldAt: number
  readonly now: number
}): HeldTurnOutcome | undefined {
  const { holder } = input
  const late = input.now - input.toldAt >= RAISE_BUSY_CATCHER_MS
  if (holder === undefined || holder.settlement?.lifecycle === "terminal")
    return "silent"
  if (holder.attempts.some((attempt) => isActiveAttemptStatus(attempt.status)))
    return late ? "timed_out" : undefined
  const ended = holder.attempts
    .filter(
      (attempt) =>
        attempt.metrics.time.completedAt !== null &&
        Date.parse(attempt.metrics.time.completedAt) >= input.toldAt,
    )
    .at(-1)
  if (ended === undefined || startsAgain(ended))
    return late ? "timed_out" : undefined
  return ended.condition === "crashed" ||
    ended.settlement?.terminalOutcome?.kind === "failed"
    ? "crashed"
    : "silent"
}

export function heldTurnDueAt(toldAt: number) {
  return toldAt + RAISE_BUSY_CATCHER_MS
}
