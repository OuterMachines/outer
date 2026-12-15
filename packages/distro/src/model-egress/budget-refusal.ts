import type {
  RunnerError,
  RunnerHostRpcStreamEvent,
} from "@outer/invocation-runtime-protocol"
import type { AttemptResourceGrant } from "@outer/gate/contracts/invocation-resource-grant"
import type { TaskBudgetMeter } from "@outer/gate/contracts/task-execution"
import { classifySchedulerFailure } from "@outer/settlement"
import { Predicate, Schema } from "effect"
import {
  type TaskBudgetFigure,
  taskBudgetPausedSummary,
} from "#outer/task/resources/task-budgets"

type RefusalCause =
  | { readonly kind: "task_tree" }
  | {
      readonly kind: "attempt_ceiling"
      readonly meter: TaskBudgetMeter
      readonly ceiling: "modelTokens" | "modelTurns"
    }
  | { readonly kind: "deadline" }
  | { readonly kind: "provider_attempts" }
  | { readonly kind: "spending_limit" }

const MODEL_BUDGET_REFUSALS = {
  model_egress_tree_budget_exhausted: { kind: "task_tree" },
  model_egress_token_budget_exhausted: {
    kind: "attempt_ceiling",
    meter: "tokens",
    ceiling: "modelTokens",
  },
  model_egress_turn_budget_exhausted: {
    kind: "attempt_ceiling",
    meter: "turns",
    ceiling: "modelTurns",
  },
  model_egress_deadline_exceeded: { kind: "deadline" },
  model_egress_attempt_budget_exhausted: { kind: "provider_attempts" },
  model_egress_spending_budget_exhausted: { kind: "spending_limit" },
} as const satisfies Record<string, RefusalCause>

export type ModelBudgetRefusalCode = keyof typeof MODEL_BUDGET_REFUSALS

export type ModelBudgetRefusal = {
  readonly code: ModelBudgetRefusalCode
  readonly cause: RefusalCause
  readonly message: string
}

export const BUDGET_USED_UP = classifySchedulerFailure({
  kind: "budget_exhaustion",
})

const isRefusalCode = (code: unknown): code is ModelBudgetRefusalCode =>
  Predicate.isString(code) && Object.hasOwn(MODEL_BUDGET_REFUSALS, code)

const refusal = (input: {
  readonly code: unknown
  readonly message: string
  readonly retryable: boolean | undefined
}): ModelBudgetRefusal | undefined =>
  input.retryable !== true && isRefusalCode(input.code)
    ? {
        code: input.code,
        cause: MODEL_BUDGET_REFUSALS[input.code],
        message: input.message,
      }
    : undefined

export function budgetRefusalOfError(
  error: RunnerError,
): ModelBudgetRefusal | undefined {
  return refusal({
    code: error.details?.transportCode,
    message: error.message,
    retryable: error.retryable,
  })
}

const FailedModelStreamSchema = Schema.Struct({
  type: Schema.Literal("failed"),
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
    retryable: Schema.Boolean,
  }),
})

const isFailedModelStream = Schema.is(FailedModelStreamSchema)

export function budgetRefusalOfStream(
  event: RunnerHostRpcStreamEvent["event"],
): ModelBudgetRefusal | undefined {
  return isFailedModelStream(event) ? refusal(event.error) : undefined
}

export function budgetRefusalOfDiagnostics(
  diagnostics: ReadonlyArray<{
    readonly code: string
    readonly summary: string
  }>,
): ModelBudgetRefusal | undefined {
  for (const diagnostic of diagnostics) {
    const found = refusal({
      code: diagnostic.code,
      message: diagnostic.summary,
      retryable: false,
    })
    if (found !== undefined) return found
  }
  return undefined
}

const bindingFigure = (
  figures: ReadonlyArray<TaskBudgetFigure>,
  meter: TaskBudgetMeter,
) =>
  figures
    .filter((figure) => figure.meter === meter)
    .reduce<TaskBudgetFigure | undefined>(
      (least, figure) =>
        least === undefined || figure.left < least.left ? figure : least,
      undefined,
    )

export function taskLimitStopSummary(input: {
  readonly refusal: ModelBudgetRefusal | undefined
  readonly ranPastDeadline: boolean
  readonly grantFigures: ReadonlyArray<TaskBudgetFigure>
  readonly grant: Pick<
    AttemptResourceGrant,
    "ceilings" | "deadlineFromTaskTimeLimit"
  >
}): string | undefined {
  const cause = input.refusal?.cause
  if (input.refusal !== undefined && cause?.kind === "task_tree")
    return input.refusal.message
  if (cause?.kind === "attempt_ceiling") {
    const binding = bindingFigure(input.grantFigures, cause.meter)
    const ceiling = input.grant.ceilings[cause.ceiling]
    return binding !== undefined &&
      ceiling !== undefined &&
      ceiling >= binding.left
      ? taskBudgetPausedSummary(binding)
      : undefined
  }
  if (
    cause?.kind !== "deadline" &&
    !(cause === undefined && input.ranPastDeadline)
  )
    return undefined
  if (input.grant.deadlineFromTaskTimeLimit !== true) return undefined
  const binding = bindingFigure(input.grantFigures, "time")
  return binding === undefined ? undefined : taskBudgetPausedSummary(binding)
}
