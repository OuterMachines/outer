import { Context, Data, Effect } from "effect"
import type { DeclarationRefusal } from "#outer/spaces/space-declarations"

export class SpaceConvergeError extends Data.TaggedError("SpaceConvergeError")<{
  readonly spaceId: string
  readonly message: string
  readonly cause?: unknown
}> {}

export type SpaceConvergeOutcome = {
  readonly created: ReadonlyArray<string>
  readonly kept: ReadonlyArray<string>
  readonly ended: ReadonlyArray<string>
  readonly refusals: ReadonlyArray<DeclarationRefusal>
}

export const nothingConverged: SpaceConvergeOutcome = {
  created: [],
  kept: [],
  ended: [],
  refusals: [],
}

export type SpaceConvergeApi = {
  readonly converge: (
    spaceId: string,
  ) => Effect.Effect<SpaceConvergeOutcome, SpaceConvergeError>
  readonly convergeHeld: (
    only?: ReadonlySet<string>,
  ) => Effect.Effect<number, SpaceConvergeError>
  readonly convergeInBackground: (spaceId: string) => Effect.Effect<void>
}

export class SpaceConverge extends Context.Service<
  SpaceConverge,
  SpaceConvergeApi
>()("@outer/distro/SpaceConverge") {}
