import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Cause, Effect, Option, PubSub, Stream } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { PluginRuntimeLifecycleService } from "#outer/runtime/services/plugin-runtime-service"
import { forgetManagedMcpConfigs } from "#outer/spaces/services/managed-mcp-servers"

type MovedSpaceSlug = {
  readonly personId: string
  readonly spaceId: string
  readonly from: string
  readonly to: string
}

const movedSlugHubs = new WeakMap<object, PubSub.PubSub<MovedSpaceSlug>>()

function openMovedSpaceSlugs(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const held = movedSlugHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<MovedSpaceSlug>()
    const raced = movedSlugHubs.get(database.db)
    if (raced !== undefined) return raced
    movedSlugHubs.set(database.db, hub)
    return hub
  })
}

export const announceMovedSpaceSlug = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly move: MovedSpaceSlug
}) =>
  afterSqliteTransactionCommit(
    openMovedSpaceSlugs(input.database).pipe(
      Effect.flatMap((hub) => PubSub.publish(hub, input.move)),
      Effect.asVoid,
    ),
    input.database,
    JSON.stringify(["moved-space-slug", input.move]),
  )

export const startMovedSpaceSlugFollowers = Effect.gen(function* () {
  const moved = yield* openMovedSpaceSlugs(yield* SqliteGatewayDatabase)
  const lifecycle = yield* Effect.serviceOption(PluginRuntimeLifecycleService)
  yield* Stream.fromPubSub(moved).pipe(
    Stream.runForEach((move) =>
      Effect.gen(function* () {
        forgetManagedMcpConfigs()
        if (Option.isNone(lifecycle)) return
        yield* lifecycle.value.restartChangedManagedApps({
          personId: move.personId,
        })
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A plugin app bound to a Space that moved to a new address could not be restarted; it follows on its next start.",
                { spaceId: move.spaceId, cause },
              ),
        ),
      ),
    ),
    Effect.forkScoped,
  )
})
