import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, PubSub, Stream } from "effect"
import { publishComputerPlaces } from "#outer/execution-host/computer-places"
import { publishComputerVmPlaces } from "#outer/execution-host/computer-vm-places"
import {
  announceOfferedPlacesChanged,
  announceSpacePlacesChanged,
  openAnotherComputersPlacesChanges,
  openArrivedSpacePlacesChanges,
} from "#outer/execution-host/offered-places-announcement"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { openOwnPlaceChanges } from "#outer/execution-host/space-own-places"
import { LeadConnections } from "#outer/lead/lead-connections"

export const startOfferedPlacesAnnouncements = Effect.gen(function* () {
  const registry = yield* PlaceRegistry
  yield* registry.offersChanged.pipe(
    Stream.debounce("500 millis"),
    Stream.runForEach(() =>
      publishComputerPlaces.pipe(
        Effect.andThen(publishComputerVmPlaces),
        Effect.catch((error) =>
          Effect.logWarning(
            "This computer's places could not be stated on its person's stream yet; the next reconcile states them.",
            { error },
          ),
        ),
        Effect.andThen(announceOfferedPlacesChanged),
      ),
    ),
    Effect.forkScoped,
  )
  const database = yield* SqliteGatewayDatabase
  const anotherComputers = yield* openAnotherComputersPlacesChanges(database)
  const availability = yield* Effect.serviceOption(ComputerAvailability)
  if (Option.isSome(availability))
    yield* availability.value.reachShown.pipe(
      Stream.runForEach((computerId) =>
        PubSub.publish(anotherComputers, computerId),
      ),
      Effect.forkScoped,
    )
  const connections = yield* Effect.serviceOption(LeadConnections)
  if (Option.isSome(connections))
    yield* PubSub.take(yield* connections.value.standings).pipe(
      Effect.flatMap((change) =>
        PubSub.publish(anotherComputers, change.lead ?? "lead"),
      ),
      Effect.forever,
      Effect.forkScoped,
    )
  const arrived = new Set<string>()
  yield* Stream.fromPubSub(anotherComputers).pipe(
    Stream.tap((computerId) => Effect.sync(() => arrived.add(computerId))),
    Stream.debounce("500 millis"),
    Stream.runForEach(() =>
      Effect.gen(function* () {
        const computerIds = [...arrived]
        arrived.clear()
        yield* announceOfferedPlacesChanged
        yield* Effect.logInfo(
          "The app was told that other computers' places changed.",
          { computerIds },
        )
      }),
    ),
    Effect.forkScoped,
  )
  const ownPlaces = yield* openOwnPlaceChanges(database)
  const arrivedPlaces = yield* openArrivedSpacePlacesChanges(database)
  const attachedIn = new Set<string>()
  yield* Stream.fromPubSub(ownPlaces).pipe(
    Stream.merge(Stream.fromPubSub(arrivedPlaces)),
    Stream.tap((spaceId) => Effect.sync(() => attachedIn.add(spaceId))),
    Stream.debounce("200 millis"),
    Stream.runForEach(() =>
      Effect.suspend(() => {
        const spaceIds = [...attachedIn]
        attachedIn.clear()
        return Effect.forEach(spaceIds, announceSpacePlacesChanged, {
          discard: true,
        })
      }),
    ),
    Effect.forkScoped,
  )
})
