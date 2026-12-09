import type { ConsumedInput } from "#outer/execution-core/ports"
import type { AdmittedAttemptProviderResult } from "@outer/invocation-kernel/scheduler/ports/admission"
import { failedTransiently } from "@outer/processor/executor"
import { failureAllowsDirectRetry } from "@outer/settlement"

export const PROVIDER_CONTINUES_AFTER_MS: ReadonlyArray<number> = [
  60_000, 180_000,
]

export const PROVIDER_CONTINUATIONS_KEPT_MS = 30 * 60 * 1_000

export const PROVIDER_TRANSIENT_CONTINUES = "provider_transient_continues"

export type ProviderContinuation = {
  readonly continued: number
  readonly at: number
  readonly waitMs: number
  readonly pending: boolean
  readonly delivered: ReadonlyArray<ConsumedInput>
}

export function harnessGaveUpTransiently(
  result: Pick<AdmittedAttemptProviderResult, "failureClass" | "metadata">,
) {
  return (
    failureAllowsDirectRetry(result.failureClass) &&
    failedTransiently(result.metadata)
  )
}

export function providerContinuationTurn(waitMs: number) {
  return [
    `The model provider failed this run's last turn with a temporary error after its own retries, so Outer waited ${Math.round(waitMs / 1000)} seconds, and this run now continues where it left off.`,
    "Nothing was run again: every tool call so far and its result stand as recorded. Carry on from where you stopped.",
  ].join("\n")
}

export function providerContinuationReason(input: {
  readonly continued: number
  readonly waitMs: number
}) {
  return `The model provider failed this run's turn with a temporary error after the harness's own retries, so a new Attempt continues it in the same harness session in ${Math.round(input.waitMs / 1000)} s (continuation ${input.continued} of ${PROVIDER_CONTINUES_AFTER_MS.length}), without sending its turn again.`
}
