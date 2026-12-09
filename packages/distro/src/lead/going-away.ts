import { Effect, Fiber, Option } from "effect"
import { sayGoing } from "#outer/lead/computer-status-object"
import { LeadConnections } from "#outer/lead/lead-connections"

export const goingAway = (going: "sleep" | "stopping") => sayGoing(going)

const sleepAfterReleases = Effect.gen(function* () {
  const connections = yield* Effect.serviceOption(LeadConnections)
  if (Option.isSome(connections)) yield* connections.value.holdForSleep
})

export const backFromAway = Effect.gen(function* () {
  const connections = yield* Effect.serviceOption(LeadConnections)
  if (Option.isSome(connections)) {
    yield* connections.value.endHold
    yield* connections.value.wake
  }
  yield* sayGoing(undefined)
})

export const whileGoing = <A, E, R>(
  going: "sleep" | undefined,
  releases: Effect.Effect<A, E, R>,
) =>
  going === undefined
    ? releases
    : Effect.gen(function* () {
        const saying = yield* Effect.forkChild(goingAway(going))
        const released = yield* releases
        yield* Fiber.join(saying)
        return released
      }).pipe(Effect.ensuring(sleepAfterReleases))
