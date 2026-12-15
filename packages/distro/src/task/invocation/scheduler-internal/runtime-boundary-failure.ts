import type { SettlementDiagnostic } from "@outer/gate/contracts/task"
import {
  classifySchedulerFailure,
  type SettlementFailureClass,
} from "@outer/settlement"
import {
  failedToStart,
  START_FAILED,
  startFailureSummary,
} from "#outer/execution-host/place-start"
import { RUNNER_START_DEADLINE } from "#outer/place/resumed-turn"
import {
  credentialBrieflyUnreadable,
  credentialCause,
  MODEL_CREDENTIAL_UNREADABLE,
  SIGN_IN_UNREADABLE,
} from "#outer/model-egress/credential-unreadable"
import {
  BUDGET_USED_UP,
  budgetRefusalOfError,
} from "#outer/model-egress/budget-refusal"
import { missedRunnerStartDeadline } from "#outer/task/invocation/runtime/place-runner-service"
import { runnerErrorFromUnknown } from "#outer/task/invocation/harness-sessions"
import { settlementDiagnostic } from "#outer/task/invocation/scheduler-internal/settlement-diagnostic"

export const INFRASTRUCTURE_FAILED = classifySchedulerFailure({
  kind: "infrastructure_failure",
})

type RuntimeBoundaryFailure = {
  readonly summary: string
  readonly failureClass: SettlementFailureClass
  readonly diagnostic: SettlementDiagnostic | undefined
}

export function runtimeBoundaryFailure(input: {
  readonly failure: unknown
  readonly summary: (message: string) => string
}): RuntimeBoundaryFailure {
  if (failedToStart(input.failure)) {
    const summary = startFailureSummary(input.failure)
    return {
      summary,
      failureClass: START_FAILED,
      diagnostic: settlementDiagnostic("runtime_start_failed", summary),
    }
  }
  const error = runnerErrorFromUnknown(input.failure)
  const summary = input.summary(error.message)
  const refused = budgetRefusalOfError(error)
  if (refused !== undefined)
    return {
      summary: refused.message,
      failureClass: BUDGET_USED_UP,
      diagnostic: settlementDiagnostic("runtime_failed", summary),
    }
  const unreadable = credentialBrieflyUnreadable(error)
  return {
    summary,
    failureClass: unreadable ? SIGN_IN_UNREADABLE : INFRASTRUCTURE_FAILED,
    diagnostic: missedRunnerStartDeadline(error)
      ? settlementDiagnostic(RUNNER_START_DEADLINE, summary)
      : unreadable
        ? settlementDiagnostic(
            MODEL_CREDENTIAL_UNREADABLE,
            credentialCause(error),
          )
        : undefined,
  }
}
