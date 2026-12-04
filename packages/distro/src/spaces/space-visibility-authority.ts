import type { EvidenceVisibility } from "@outer/gate/contracts/evidence"
import {
  SPACE_MAX_VISIBILITY_INPUTS,
  SpaceVisibilityIntersectionSchema,
  spaceVisibilityIntersection,
} from "@outer/gate/contracts/space"
import { Data, Effect, type Schema } from "effect"

type SpaceVisibility = EvidenceVisibility

type SpaceVisibilityIntersection = Schema.Schema.Type<
  typeof SpaceVisibilityIntersectionSchema
>

type SpaceVisibilityContributionSource =
  | "root"
  | "law_ceiling"
  | "registration"
  | "family_restriction"
  | "grant"
  | "source_custody"
  | "evidence_policy"
  | "release_decision"

type SpaceVisibilityContribution = {
  readonly source: SpaceVisibilityContributionSource
  readonly visibility: SpaceVisibility
  readonly ref?: string
}

export class SpaceVisibilityError extends Data.TaggedError(
  "SpaceVisibilityError",
)<{
  readonly code:
    | "visibility_exceeded"
    | "contribution_bound_exceeded"
    | "contribution_required"
  readonly message: string
}> {}

const visibilityRank = {
  private: 0,
  task: 1,
  space: 2,
  shared: 3,
  administrator: 4,
} as const satisfies Record<SpaceVisibility, number>

export function deriveSpaceVisibility(
  contributions: ReadonlyArray<SpaceVisibilityContribution>,
): Effect.Effect<SpaceVisibilityIntersection, SpaceVisibilityError> {
  const [first, ...rest] = contributions
  if (first === undefined) {
    return Effect.fail(
      new SpaceVisibilityError({
        code: "contribution_required",
        message:
          "Derived space visibility requires at least one bounding contribution.",
      }),
    )
  }
  if (contributions.length > SPACE_MAX_VISIBILITY_INPUTS) {
    return Effect.fail(
      new SpaceVisibilityError({
        code: "contribution_bound_exceeded",
        message: `Derived space visibility admits at most ${SPACE_MAX_VISIBILITY_INPUTS} contributions; found ${contributions.length}.`,
      }),
    )
  }
  const inputs: readonly [SpaceVisibility, ...SpaceVisibility[]] = [
    first.visibility,
    ...rest.map((entry) => entry.visibility),
  ]
  return Effect.succeed({
    inputs,
    result: spaceVisibilityIntersection(inputs),
  })
}

export function fenceSpaceVisibility(input: {
  readonly intersection: SpaceVisibilityIntersection
  readonly requested: SpaceVisibility
}): Effect.Effect<SpaceVisibility, SpaceVisibilityError> {
  return visibilityRank[input.requested] >
    visibilityRank[input.intersection.result]
    ? Effect.fail(
        new SpaceVisibilityError({
          code: "visibility_exceeded",
          message: `Requested ${input.requested} exposure exceeds the derived ${input.intersection.result} space visibility.`,
        }),
      )
    : Effect.succeed(input.requested)
}
