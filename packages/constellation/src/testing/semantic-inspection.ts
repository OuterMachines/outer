import { type Effect } from "effect"

import { type SemanticObservation } from "#contracts/semantic-observation"

export interface SemanticInspection {
  readonly observe: Effect.Effect<SemanticObservation>
}
