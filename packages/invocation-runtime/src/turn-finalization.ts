import { ProcessorAttemptOutputSchema } from "@outer/services/processor"
import { Effect, Schema } from "effect"
import type { ProcessorRunResult } from "@outer/processor"
import type { SandboxRunOutput } from "./types/index.js"

export const ACTIVE_TURN_ABORTED_ERROR =
  "Run aborted because the turn was interrupted."

export function executorTurnOutput(input: {
  readonly result: ProcessorRunResult
  readonly processorSessionId: string
  readonly metadata: NonNullable<SandboxRunOutput["metadata"]>
}): Promise<SandboxRunOutput> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const processorResult = yield* Schema.decodeUnknownEffect(
        ProcessorAttemptOutputSchema,
        { onExcessProperty: "error" },
      )(input.result)
      const shared = {
        processorResult,
        newProcessorSessionId: input.processorSessionId,
      }
      switch (input.result.settlement.terminalOutcome) {
        case "canceled":
          return {
            ...shared,
            status: "error" as const,
            result: null,
            error: ACTIVE_TURN_ABORTED_ERROR,
            metadata: {
              ...input.metadata,
              cancellationReason: input.result.summary,
            },
          }
        case "failed":
          return {
            ...shared,
            status: "error" as const,
            result: null,
            error: input.result.summary,
            metadata: input.metadata,
          }
        default:
          return {
            ...shared,
            status: "success" as const,
            result: input.result.body ?? (input.result.summary || null),
            metadata: input.metadata,
          }
      }
    }),
  )
}
