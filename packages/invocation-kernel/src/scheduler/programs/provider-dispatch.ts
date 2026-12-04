import { AdmittedAttemptProviderResultSchema } from "@outer/invocation-kernel/scheduler/ports/admission"
import { Effect, Schema } from "effect"

export function makeAttemptProviderResultAdmission<Failure>(
  fail: (cause: unknown) => Failure,
) {
  return (value: unknown) =>
    Schema.decodeUnknownEffect(AdmittedAttemptProviderResultSchema)(value).pipe(
      Effect.mapError(fail),
    )
}
