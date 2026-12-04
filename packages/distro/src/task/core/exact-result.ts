import type { AttemptProviderResult } from "@outer/invocation-kernel/scheduler/ports/admission"
import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import { Effect, Result, Schema } from "effect"
import { Journal, JournalCommitError } from "#outer/journal/journal-service"

function refusedResult(
  result: AttemptProviderResult,
  refusal: JournalCommitError,
): AttemptProviderResult {
  const message = `${refusal.code}: ${refusal.message}`
  return {
    summary: message,
    evidenceRefs: result.evidenceRefs,
    metrics: result.metrics,
    executorClass: result.executorClass,
    metadata: { refusal: { code: refusal.code, message: refusal.message } },
    lifecycle: "terminal",
    terminalOutcome: "failed",
    failureClass: "gate_failed",
    continuation: null,
  }
}

export function withExactResult(result: AttemptProviderResult) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    const kept = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(FleetFactJsonValueSchema),
    )(JSON.stringify(result)).pipe(
      Effect.flatMap(journal.content),
      Effect.result,
    )
    return Result.isFailure(kept) &&
      kept.failure instanceof JournalCommitError &&
      kept.failure.code === "secret_detected"
      ? refusedResult(result, kept.failure)
      : result
  })
}
