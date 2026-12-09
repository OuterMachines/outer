import { Effect, Schema } from "effect"
import {
  type SchedulerProviderCandidate,
  SchedulerProviderCandidateSchema,
} from "#services/scheduler/types"

export class RequiredSchedulerProviderError extends Schema.TaggedError<RequiredSchedulerProviderError>()(
  "RequiredSchedulerProviderError",
  {
    code: Schema.Literals([
      "schema_refused",
      "required_provider_missing",
      "required_provider_ambiguous",
    ]),
    message: Schema.String,
  },
) {}

const decodeCandidates = Schema.decodeUnknownSync(
  Schema.Array(SchedulerProviderCandidateSchema).check(
    Schema.isMaxLength(1_000),
    Schema.makeFilter((candidates) =>
      new Set(candidates.map(({ providerRef }) => providerRef)).size ===
      candidates.length
        ? undefined
        : "Scheduler provider refs must be unique.",
    ),
  ),
)
const strictDecodeOptions = { onExcessProperty: "error" as const }

export function requireActiveSchedulerProvider(
  rawCandidates: ReadonlyArray<SchedulerProviderCandidate>,
) {
  return Effect.try({
    try: () => decodeCandidates(rawCandidates, strictDecodeOptions),
    catch: () =>
      new RequiredSchedulerProviderError({
        code: "schema_refused",
        message: "Scheduler provider candidates are invalid.",
      }),
  }).pipe(
    Effect.flatMap((candidates) => {
      const active = candidates.filter(({ active }) => active)
      if (active.length === 0) {
        return Effect.fail(
          new RequiredSchedulerProviderError({
            code: "required_provider_missing",
            message:
              "Boot requires exactly one active outer.scheduler provider.",
          }),
        )
      }
      if (active.length > 1) {
        return Effect.fail(
          new RequiredSchedulerProviderError({
            code: "required_provider_ambiguous",
            message: "Boot refuses multiple active outer.scheduler providers.",
          }),
        )
      }
      return Effect.succeed(active[0])
    }),
  )
}
