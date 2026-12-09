import { Context, Data, type Effect, type Queue } from "effect"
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

export type DeclaredRootEndForHolder = {
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
  readonly rulesVersionId: string
  readonly rulesRevision: number
}

export const nothingConverged: SpaceConvergeOutcome = {
  created: [],
  kept: [],
  ended: [],
  refusals: [],
}

type SpaceConvergeApi = {
  readonly converge: (
    spaceId: string,
  ) => Effect.Effect<SpaceConvergeOutcome, SpaceConvergeError>
  readonly convergeHeld: (
    only?: ReadonlySet<string>,
  ) => Effect.Effect<number, SpaceConvergeError>
  readonly convergeInBackground: (spaceId: string) => Effect.Effect<void>
  readonly endsForHolders: Queue.Dequeue<DeclaredRootEndForHolder>
}

export class SpaceConverge extends Context.Service<
  SpaceConverge,
  SpaceConvergeApi
>()("@outer/distro/SpaceConverge") {}
