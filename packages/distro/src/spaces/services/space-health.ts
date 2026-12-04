import { buildProjectionData } from "#outer/spaces/services/space-projection-data"
import type { SpaceOperationContext } from "@outer/gate"
import { Effect } from "effect"

import { spaceHealthForProjectionData } from "#outer/spaces/services/space-projection/health"

export function spaceHealth(context: SpaceOperationContext) {
  return Effect.gen(function* () {
    return yield* spaceHealthForProjectionData(
      yield* buildProjectionData(context),
    )
  })
}
