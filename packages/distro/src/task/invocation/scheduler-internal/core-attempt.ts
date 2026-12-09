import type { AttemptStartInput } from "@outer/gate/contracts/invocation"
import type { AdmittedAttemptProviderResult } from "@outer/invocation-kernel/scheduler/ports/admission"
import { Option, Schema } from "effect"
import type {
  ConsumedInput,
  ExecutorOutcome,
} from "#outer/execution-core/ports"
import { START_FAILED } from "#outer/execution-host/place-start"

const ConsumedTurnSchema = Schema.Struct({ turnId: Schema.String })
const CarriedTurnsSchema = Schema.Struct({
  steering: Schema.Struct({ carried: Schema.Array(Schema.String) }),
})
const ConsumedResultsSchema = Schema.Struct({
  dependencyResults: Schema.Array(Schema.Struct({ releaseRef: Schema.String })),
})
export function consumedInputsOf(
  start: Pick<AttemptStartInput, "input" | "idempotencyKey">,
): ReadonlyArray<ConsumedInput> {
  const turns = new Set<string>()
  const opening = Schema.decodeUnknownOption(ConsumedTurnSchema)(start.input)
  if (Option.isSome(opening)) turns.add(opening.value.turnId)
  const carried = Schema.decodeUnknownOption(CarriedTurnsSchema)(start.input)
  if (Option.isSome(carried))
    for (const turnId of carried.value.steering.carried) turns.add(turnId)
  const results = Schema.decodeUnknownOption(ConsumedResultsSchema)(start.input)
  return [
    ...[...turns].map((ref): ConsumedInput => ({ kind: "turn", ref })),
    ...(Option.isSome(results)
      ? [
          ...new Set(
            results.value.dependencyResults.map((result) => result.releaseRef),
          ),
        ].map((ref): ConsumedInput => ({ kind: "result", ref }))
      : []),
  ]
}

export function executorOutcomeOf(
  result: Pick<
    AdmittedAttemptProviderResult,
    "lifecycle" | "terminalOutcome" | "failureClass"
  >,
): ExecutorOutcome {
  if (result.lifecycle !== "terminal") return "waiting"
  if (result.terminalOutcome === "succeeded") return "succeeded"
  return result.failureClass === START_FAILED ? "could-not-start" : "failed"
}
