import type { SettlementFailureClass } from "./schemas.js"

/**
 * The failure shapes an execution machine can observe. Lifted here from
 * `packages/distro/src/task/invocation/scheduler-internal/failure-classification.ts`
 * by the implementation so that renderers, which cannot import Distro, read the same
 * classifier and the same retry policy the scheduler writes with.
 */
export type SchedulerFailureSource =
  | { readonly kind: "authority_denial" }
  | { readonly kind: "budget_exhaustion" }
  | { readonly kind: "provider_failure"; readonly retryable: boolean }
  | { readonly kind: "infrastructure_failure" }
  | { readonly kind: "gate_failure" }
  | { readonly kind: "unsafe" }
  | { readonly kind: "start_failure" }
  | { readonly kind: "program_failure" }

export function classifySchedulerFailure(
  source: SchedulerFailureSource,
): SettlementFailureClass {
  switch (source.kind) {
    case "authority_denial":
      return "authority_denied"
    case "budget_exhaustion":
      return "budget_exhausted"
    case "provider_failure":
      return source.retryable ? "provider_transient" : "provider_permanent"
    case "infrastructure_failure":
      return "infrastructure_failure"
    case "gate_failure":
      return "gate_failed"
    case "unsafe":
      return "unsafe"
    case "start_failure":
      return "start_failed"
    case "program_failure":
      return "program_failed"
  }
  return source satisfies never
}

/**
 * The entire retryable set. A transient provider failure is the only class a
 * direct retry can recover: every other class is a refusal, a permanent fault,
 * or a state that needs a different remedy than running the attempt again.
 *
 * This is the single site of the rule. No caller may compare a failure-class
 * literal itself — the Outer Oxlint plugin fails the lint if one does.
 */
export function failureAllowsDirectRetry(failureClass: string | undefined) {
  return failureClass === "provider_transient"
}
