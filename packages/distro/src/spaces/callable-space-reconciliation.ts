import { SpaceCallableReconciliationResultSchema } from "@outer/gate/contracts/callable-admission"
import { Effect, Schema } from "effect"

export function reconcileIndependentSpaceCallableGenerations<E, R>(input: {
  readonly spaceSlugs: ReadonlyArray<string>
  readonly reconcile: (spaceSlug: string) => Effect.Effect<
    {
      readonly status: "admitted" | "inactive"
      readonly admissionRevision: string | null
    },
    E,
    R
  >
}) {
  return Effect.gen(function* () {
    const outcomes = yield* Effect.forEach(input.spaceSlugs, (spaceSlug) =>
      input.reconcile(spaceSlug).pipe(
        Effect.match({
          onSuccess: (outcome) => ({ ...outcome, spaceSlug, failure: null }),
          onFailure: (failure) => ({
            spaceSlug,
            status: "pending" as const,
            admissionRevision: null,
            failure: {
              code: "reconciliation_failed" as const,
              message: Schema.is(Schema.instanceOf(Error))(failure)
                ? failure.message
                : String(failure),
            },
          }),
        }),
      ),
    )
    const pending = outcomes.filter(
      (outcome) => outcome.status === "pending",
    ).length
    return yield* Schema.decodeUnknownEffect(
      SpaceCallableReconciliationResultSchema,
    )({
      status:
        pending === 0
          ? "complete"
          : pending === outcomes.length
            ? "pending"
            : "partial",
      outcomes,
    })
  })
}
