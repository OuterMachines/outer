import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_SPACE_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { inArray } from "drizzle-orm"
import { Cause, Effect, PubSub, Stream } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { outerSpaceMounts } from "#outer/database/space-mount-schema"
import { createRuntimeEvent } from "#outer/runtime/events"
import { publishToSpaceViewer } from "#outer/spaces/space-reader-events"

type ArrivedTreeChange = {
  readonly viewer: string
  readonly spaceIds: ReadonlyArray<string>
}

const arrivedTreeHubs = new WeakMap<object, PubSub.PubSub<ArrivedTreeChange>>()

function openArrivedSpaceTreeChanges(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const held = arrivedTreeHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<ArrivedTreeChange>()
    const raced = arrivedTreeHubs.get(database.db)
    if (raced !== undefined) return raced
    arrivedTreeHubs.set(database.db, hub)
    return hub
  })
}

export const announceArrivedSpaceTreeChange = (input: {
  readonly viewer: string
  readonly parentMountIds: ReadonlyArray<string | null>
  readonly database: SqliteGatewayDatabaseService
}) =>
  Effect.gen(function* () {
    const present = [
      ...new Set(
        input.parentMountIds.filter(
          (mountId): mountId is string => mountId !== null,
        ),
      ),
    ]
    const parents =
      present.length === 0
        ? []
        : yield* input.database.db
            .select({ spaceId: outerSpaceMounts.spaceId })
            .from(outerSpaceMounts)
            .where(inArray(outerSpaceMounts.mountId, present))
            .all()
    const change: ArrivedTreeChange = {
      viewer: input.viewer,
      spaceIds: [...new Set(parents.map((parent) => parent.spaceId))],
    }
    yield* afterSqliteTransactionCommit(
      openArrivedSpaceTreeChanges(input.database).pipe(
        Effect.flatMap((hub) => PubSub.publish(hub, change)),
        Effect.asVoid,
      ),
      input.database,
      canonicalJson(["arrived-space-tree-changed", change]),
    )
  })

export const startArrivedSpaceTreeAnnouncements = Effect.gen(function* () {
  const bus = yield* GatewayEventBus
  const arrived = yield* openArrivedSpaceTreeChanges(
    yield* SqliteGatewayDatabase,
  )
  const changed = new Map<string, Set<string>>()
  yield* Stream.fromPubSub(arrived).pipe(
    Stream.tap((change) =>
      Effect.sync(() => {
        const spaces = changed.get(change.viewer) ?? new Set<string>()
        for (const spaceId of change.spaceIds) spaces.add(spaceId)
        changed.set(change.viewer, spaces)
      }),
    ),
    Stream.debounce("200 millis"),
    Stream.runForEach(() =>
      Effect.suspend(() => {
        const viewers = [...changed]
        changed.clear()
        return Effect.forEach(
          viewers,
          ([viewer, spaceIds]) =>
            publishToSpaceViewer({
              bus,
              viewerContextIdentityId: viewer,
              spaceIds: [...spaceIds],
              event: ({ personId, spaceId }) =>
                createRuntimeEvent({
                  personId,
                  type: RUNTIME_EVENT_SPACE_CHANGED,
                  source: "space-tree",
                  spaceId,
                  properties: { spaceId },
                }),
            }).pipe(
              Effect.andThen(
                (bus.publishTransient ?? bus.publish)(
                  createRuntimeEvent({
                    personId: viewer,
                    type: "runtime.configuration.updated",
                    source: "space-tree",
                    properties: {
                      areas: ["spaces"],
                      scope: "user",
                      reason: "space-tree:arrived",
                    },
                  }),
                ),
              ),
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning(
                      "A Space tree change from another computer was not announced; the app shows it on its next read.",
                      { viewer, cause },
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
