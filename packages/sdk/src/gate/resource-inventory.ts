import type { SpaceResourceView } from "@outer/gate/contracts/space-resources"
import { Array, Clock, Data, Effect } from "effect"

class StaleInventory extends Data.TaggedError("StaleInventory")<{
  readonly message: string
}> {}

export function resourceInventory<E>(
  view: () => Effect.Effect<SpaceResourceView, E>,
) {
  let latest = 0
  return () => {
    const generation = ++latest
    return Effect.runPromise(
      Effect.gen(function* () {
        const current = yield* view()
        if (generation !== latest)
          return yield* new StaleInventory({
            message: "Another request refreshed the Folder inventory.",
          })
        const observedAt = new Date(
          yield* Clock.currentTimeMillis,
        ).toISOString()
        const descriptors = current.bindings.map(({ descriptor }) => descriptor)
        return {
          spaceId: current.spaceId,
          revision: current.revision,
          bindings: current.bindings,
          observations: descriptors.map(({ ref, displayName }) => ({
            ref,
            displayName,
            observedAt,
            state: "unknown" as const,
          })),
          unavailable: Array.empty<"folder">(),
          descriptors,
        }
      }),
    )
  }
}
