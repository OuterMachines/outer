import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_SPACE_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Cause, Effect, PubSub, Stream } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { JournalReader } from "#outer/journal/read"
import { createRuntimeEvent } from "#outer/runtime/events"
import { publishToSpaceReaders } from "#outer/spaces/space-reader-events"

const arrivedIdentityHubs = new WeakMap<object, PubSub.PubSub<string>>()

function openArrivedSpaceIdentityChanges(
  database: SqliteGatewayDatabaseService,
) {
  return Effect.gen(function* () {
    const held = arrivedIdentityHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<string>()
    const raced = arrivedIdentityHubs.get(database.db)
    if (raced !== undefined) return raced
    arrivedIdentityHubs.set(database.db, hub)
    return hub
  })
}

export const announceArrivedSpaceIdentityChanged = (input: {
  readonly spaceId: string
  readonly database: SqliteGatewayDatabaseService
}) =>
  afterSqliteTransactionCommit(
    openArrivedSpaceIdentityChanges(input.database).pipe(
      Effect.flatMap((hub) => PubSub.publish(hub, input.spaceId)),
      Effect.asVoid,
    ),
    input.database,
    JSON.stringify(["arrived-space-identity-changed", input.spaceId]),
  )

export const startArrivedSpaceIdentityAnnouncements = Effect.gen(function* () {
  const bus = yield* GatewayEventBus
  const reader = yield* JournalReader
  const arrived = yield* openArrivedSpaceIdentityChanges(
    yield* SqliteGatewayDatabase,
  )
  const renamed = new Set<string>()
  yield* Stream.fromPubSub(arrived).pipe(
    Stream.tap((spaceId) => Effect.sync(() => renamed.add(spaceId))),
    Stream.debounce("200 millis"),
    Stream.runForEach(() =>
      Effect.suspend(() => {
        const spaceIds = [...renamed]
        renamed.clear()
        return Effect.forEach(
          spaceIds,
          (spaceId) =>
            publishToSpaceReaders({
              reader,
              bus,
              space: { spaceId },
              event: ({ personId }) =>
                createRuntimeEvent({
                  personId,
                  type: RUNTIME_EVENT_SPACE_CHANGED,
                  source: "space-identity",
                  spaceId,
                  properties: { spaceId },
                }),
            }).pipe(
              Effect.andThen(
                publishToSpaceReaders({
                  reader,
                  bus,
                  space: { spaceId },
                  event: ({ personId }) =>
                    createRuntimeEvent({
                      personId,
                      type: "runtime.configuration.updated",
                      source: "space-identity",
                      spaceId,
                      properties: {
                        areas: ["spaces"],
                        scope: "user",
                        reason: `space:${spaceId}:identity`,
                      },
                    }),
                }),
              ),
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning(
                      "A Space's new name or look from another computer was not announced; the app shows it on its next read.",
                      { spaceId, cause },
                    ),
              ),
            ),
          { discard: true },
        )
      }),
    ),
    Effect.forkScoped,
  )
})
