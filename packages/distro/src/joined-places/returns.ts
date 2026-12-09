import { TaskPlaces } from "#outer/execution-host/task-places"
import { JoinedPlaces } from "#outer/joined-places/service"
import { Effect, Stream, SubscriptionRef } from "effect"

export const startJoinedPlaceReturns = Effect.gen(function* () {
  const joined = yield* JoinedPlaces
  const places = yield* TaskPlaces
  const present = new Set((yield* SubscriptionRef.get(joined.running)).keys())
  yield* SubscriptionRef.changes(joined.running).pipe(
    Stream.runForEach((running) =>
      Effect.gen(function* () {
        for (const place of running.values())
          if (!present.has(place.instanceId))
            yield* places.placeCameBack(place.placeId)
        present.clear()
        for (const instanceId of running.keys()) present.add(instanceId)
      }),
    ),
    Effect.forkScoped,
  )
})
