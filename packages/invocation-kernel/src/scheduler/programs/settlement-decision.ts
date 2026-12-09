import type {
  AttemptSettlement,
  TaskEvidenceRef,
  TaskAttemptMetrics,
} from "@outer/gate/contracts/task"
import { classifySchedulerFailure } from "@outer/settlement"
import { Effect } from "effect"
import type { AdmittedAttemptProviderResult } from "@outer/invocation-kernel/scheduler/ports/admission"

export function resourceUsageFromMetrics(input: {
  readonly metrics: TaskAttemptMetrics
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
  readonly debitRefs?: ReadonlyArray<string>
}): AttemptSettlement["resourceUsage"] {
  const measurements: Array<{
    readonly resource: string
    readonly unit: string
    readonly consumed: number
    readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
  }> = []
  const add = (resource: string, unit: string, consumed: number) => {
    if (consumed <= 0) return
    measurements.push({
      resource,
      unit,
      consumed,
      evidenceRefs: input.evidenceRefs,
    })
  }
  add("model_turn", "turn", input.metrics.model.turns)
  add(
    "model_provider_attempt",
    "attempt",
    input.metrics.model.providerAttempts ?? 0,
  )
  add("input_token", "token", input.metrics.model.inputTokens)
  add("output_token", "token", input.metrics.model.outputTokens)
  add("tool_call", "call", input.metrics.tools.requested)
  add("wall_clock", "millisecond", input.metrics.time.durationMs ?? 0)
  return {
    measurements,
    debitRefs: [...new Set(input.debitRefs ?? [])],
    evidenceRefs: input.evidenceRefs,
  }
}

function providerResultResourceDebitRefs(
  result: AdmittedAttemptProviderResult,
): ReadonlyArray<string> {
  const value = result.metadata?.modelEgressDebitRefs
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim().length > 0,
      )
    : []
}

export function attemptSettlementForProviderResult(input: {
  readonly result: AdmittedAttemptProviderResult
  readonly sequence: number
  readonly recordedAt: string
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
  readonly metrics: TaskAttemptMetrics
}): AttemptSettlement {
  const executorClass = input.result.executorClass ?? "witnessed"
  const resourceUsage = resourceUsageFromMetrics({
    metrics: input.metrics,
    evidenceRefs: input.evidenceRefs,
    debitRefs: providerResultResourceDebitRefs(input.result),
  })
  const failureClass =
    input.result.failureClass ??
    (input.result.lifecycle === "terminal" &&
    input.result.terminalOutcome === "failed"
      ? classifySchedulerFailure({
          kind: "provider_failure",
          retryable: false,
        })
      : undefined)
  const shared = {
    executorClass,
    resourceUsage,
    evidenceRefs: input.evidenceRefs,
    ...((input.result.diagnostics ?? []).length > 0
      ? { diagnostics: input.result.diagnostics }
      : {}),
    sequence: input.sequence,
    recordedAt: input.recordedAt,
  }
  const extras = Object.assign(
    {},
    failureClass ? { failureClass } : {},
    input.result.lifecycle === "terminal" &&
      input.result.terminalOutcome === "succeeded" &&
      (input.result.values?.length ?? 0) > 0
      ? { values: input.result.values }
      : {},
  )
  if (input.result.lifecycle === "terminal")
    return {
      ...shared,
      ...extras,
      lifecycle: "terminal",
      terminalOutcome: {
        kind: input.result.terminalOutcome,
        summary: input.result.summary,
        recordedAt: input.recordedAt,
        evidenceRefs: input.evidenceRefs,
      },
      continuation: null,
    }
  if (input.result.lifecycle === "waiting")
    return {
      ...shared,
      ...extras,
      lifecycle: "waiting",
      terminalOutcome: null,
      continuation:
        input.result.continuation === null
          ? null
          : {
              ...input.result.continuation,
              reason: input.result.summary,
              requestedAt: input.recordedAt,
              evidenceRefs: input.evidenceRefs,
            },
    }
  return {
    ...shared,
    ...extras,
    lifecycle: "blocked",
    terminalOutcome: null,
    continuation: null,
  }
}

export type AttemptSettlementDecisionProgramApi = {
  readonly resourceUsage: (
    input: Parameters<typeof resourceUsageFromMetrics>[0],
  ) => Effect.Effect<AttemptSettlement["resourceUsage"]>
  readonly settlement: (
    input: Parameters<typeof attemptSettlementForProviderResult>[0],
  ) => Effect.Effect<AttemptSettlement>
}

export function makeAttemptSettlementDecisionProgram(): AttemptSettlementDecisionProgramApi {
  return {
    resourceUsage: (request) =>
      Effect.succeed(resourceUsageFromMetrics(request)),
    settlement: (request) =>
      Effect.succeed(attemptSettlementForProviderResult(request)),
  }
}
