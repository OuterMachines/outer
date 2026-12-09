import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_SPACE_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Effect, Option, PubSub } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { JournalReader } from "#outer/journal/read"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { createRuntimeEvent } from "#outer/runtime/events"
import { publishToSpaceReaders } from "#outer/spaces/space-reader-events"

const announceToSpaces = (source: string, spaceIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const bus = yield* Effect.serviceOption(GatewayEventBus)
    const reader = yield* Effect.serviceOption(JournalReader)
    if (Option.isNone(bus) || Option.isNone(reader)) {
      yield* Effect.logWarning(
        "A change to places was not announced: this runtime has no event bus or Journal reader here, so the app shows it on its next read.",
        { source, spaces: spaceIds.length },
      )
      return
    }
    yield* Effect.forEach(
      spaceIds,
      (spaceId) =>
        publishToSpaceReaders({
          reader: reader.value,
          bus: bus.value,
          space: { spaceId },
          event: ({ personId, spaceId }) =>
            createRuntimeEvent({
              personId,
              type: RUNTIME_EVENT_SPACE_CHANGED,
              source,
              spaceId,
              properties: { spaceId, places: true },
            }),
        }),
      { discard: true },
    )
  })

export const announceOfferedPlacesChanged = Effect.gen(function* () {
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  if (Option.isNone(database)) return
  const spaces = yield* database.value.db
    .select({ spaceId: outerUserSpaces.id })
    .from(outerUserSpaces)
    .all()
  yield* announceToSpaces(
    "offered-places",
    spaces.map((space) => space.spaceId),
  )
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning(
      "A change to the places this computer offers was not announced; a Space shows it on its next read.",
      cause,
    ),
  ),
)

function databaseHub(
  hubs: WeakMap<object, PubSub.PubSub<string>>,
  database: SqliteGatewayDatabaseService,
) {
  return Effect.gen(function* () {
    const held = hubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<string>()
    const raced = hubs.get(database.db)
    if (raced !== undefined) return raced
    hubs.set(database.db, hub)
    return hub
  })
}

const anotherComputersPlacesHubs = new WeakMap<object, PubSub.PubSub<string>>()

export function openAnotherComputersPlacesChanges(
  database: SqliteGatewayDatabaseService,
) {
  return databaseHub(anotherComputersPlacesHubs, database)
}

const arrivedSpacePlacesHubs = new WeakMap<object, PubSub.PubSub<string>>()

export function openArrivedSpacePlacesChanges(
  database: SqliteGatewayDatabaseService,
) {
  return databaseHub(arrivedSpacePlacesHubs, database)
}

export const announceArrivedSpacePlacesChanged = (input: {
  readonly spaceId: string
  readonly database: SqliteGatewayDatabaseService
}) =>
  afterSqliteTransactionCommit(
    openArrivedSpacePlacesChanges(input.database).pipe(
      Effect.flatMap((hub) => PubSub.publish(hub, input.spaceId)),
      Effect.asVoid,
    ),
    input.database,
    JSON.stringify(["arrived-space-places-changed", input.spaceId]),
  )

export const announceAnotherComputersPlacesChanged = (input: {
  readonly computerId: string
  readonly database: SqliteGatewayDatabaseService
}) =>
  Effect.gen(function* () {
    const here = yield* Effect.serviceOption(LocalComputerIdentity)
    const ownComputer =
      Option.isSome(here) &&
      (yield* here.value.current().pipe(Effect.option)).pipe(
        Option.exists((computer) => computer.computerId === input.computerId),
      )
    if (ownComputer) return
    yield* afterSqliteTransactionCommit(
      openAnotherComputersPlacesChanges(input.database).pipe(
        Effect.flatMap((hub) => PubSub.publish(hub, input.computerId)),
        Effect.andThen(
          Effect.logInfo(
            "Another computer's places arrived here; the app is told next.",
            { computerId: input.computerId },
          ),
        ),
        Effect.asVoid,
      ),
      input.database,
      JSON.stringify(["another-computers-places-changed", input.computerId]),
    )
  })

export const announceSpacePlacesChanged = (spaceId: string) =>
  announceToSpaces("space-places", [spaceId]).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "A change to a Space's places was not announced; the Space shows it on its next read.",
        cause,
      ),
    ),
  )
