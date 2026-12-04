import type { FleetFactEnvelope } from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, PubSub } from "effect"
import type { FleetPeerSyncSpaceResult } from "#outer/fleet/peer-sync-lifecycle"

type FleetFeedRound = {
  readonly startedAt: number
  readonly results: ReadonlyArray<FleetPeerSyncSpaceResult>
  readonly ownerAdmitted: ReadonlyArray<FleetFactEnvelope>
  readonly returned: boolean
}

const hubs = new WeakMap<object, PubSub.PubSub<FleetFeedRound>>()

export const feedRoundsOf = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const held = hubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<FleetFeedRound>()
    const raced = hubs.get(database.db)
    if (raced !== undefined) return raced
    hubs.set(database.db, hub)
    return hub
  })

export const feedRoundEnded = (
  database: SqliteGatewayDatabaseService,
  round: FleetFeedRound,
) =>
  round.results.length === 0 &&
  round.ownerAdmitted.length === 0 &&
  !round.returned
    ? Effect.void
    : feedRoundsOf(database).pipe(
        Effect.flatMap((hub) => PubSub.publish(hub, round)),
        Effect.asVoid,
      )
