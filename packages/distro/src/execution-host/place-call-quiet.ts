import { Effect } from "effect"

const callPlaces = new Map<string, Map<symbol, Effect.Effect<number>>>()

export const holdPlaceCallQuiet = (
  taskId: string,
  quietForMs: Effect.Effect<number>,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const key = Symbol(taskId)
      const held =
        callPlaces.get(taskId) ?? new Map<symbol, Effect.Effect<number>>()
      held.set(key, quietForMs)
      callPlaces.set(taskId, held)
      return { key, held }
    }),
    ({ key, held }) =>
      Effect.sync(() => {
        held.delete(key)
        if (held.size === 0 && callPlaces.get(taskId) === held)
          callPlaces.delete(taskId)
      }),
  )

export const quietestCallPlaceMs = (taskId: string) =>
  Effect.gen(function* () {
    let quietest = 0
    for (const quietForMs of callPlaces.get(taskId)?.values() ?? [])
      quietest = Math.max(quietest, yield* quietForMs)
    return quietest
  })
