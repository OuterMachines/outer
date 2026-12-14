import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, lt, notInArray } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerPlaceExecLaunches,
  outerPlaceInstances,
  outerPlaceRelayLaunches,
  outerPlaceRelays,
} from "#outer/database/joined-place-schema"

type PlaceRelayRecord = typeof outerPlaceRelays.$inferSelect
type PlaceRelayLaunchRecord = typeof outerPlaceRelayLaunches.$inferSelect
type PlaceExecLaunchRecord = typeof outerPlaceExecLaunches.$inferSelect

export const insertPlaceRelay = (
  database: SqliteGatewayDatabaseService,
  record: PlaceRelayRecord,
) =>
  database.db
    .insert(outerPlaceRelays)
    .values(record)
    .onConflictDoNothing()
    .run()

export const placeRelayById = (
  database: SqliteGatewayDatabaseService,
  relayId: string,
) =>
  database.db
    .select()
    .from(outerPlaceRelays)
    .where(eq(outerPlaceRelays.relayId, relayId))
    .get()

export const placeRelaysOf = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  database.db
    .select()
    .from(outerPlaceRelays)
    .where(eq(outerPlaceRelays.instanceId, instanceId))
    .all()

const unusedBefore = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
  before: number,
) =>
  and(
    eq(outerPlaceRelays.instanceId, instanceId),
    lt(outerPlaceRelays.madeAtMillis, before),
    notInArray(
      outerPlaceRelays.relayId,
      database.db
        .select({ relayId: outerPlaceRelayLaunches.relayId })
        .from(outerPlaceRelayLaunches),
    ),
  )

export const unusedPlaceRelays = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
  before: number,
) =>
  database.db
    .select()
    .from(outerPlaceRelays)
    .where(unusedBefore(database, instanceId, before))
    .all()

export const forgetUnusedPlaceRelays = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
  before: number,
  ids: string[],
) =>
  database.db
    .delete(outerPlaceRelays)
    .where(
      and(
        unusedBefore(database, instanceId, before),
        inArray(outerPlaceRelays.relayId, ids),
      ),
    )
    .run()

export const insertPlaceRelayLaunch = (
  database: SqliteGatewayDatabaseService,
  record: PlaceRelayLaunchRecord,
) =>
  database.db
    .insert(outerPlaceRelayLaunches)
    .values(record)
    .onConflictDoNothing()
    .run()

export const forgetPlaceRelayLaunch = (
  database: SqliteGatewayDatabaseService,
  launchId: string,
) =>
  database.db
    .delete(outerPlaceRelayLaunches)
    .where(eq(outerPlaceRelayLaunches.launchId, launchId))
    .run()

export const placeRelayLaunchesOf = (
  database: SqliteGatewayDatabaseService,
  relayId: string,
) =>
  database.db
    .select()
    .from(outerPlaceRelayLaunches)
    .where(eq(outerPlaceRelayLaunches.relayId, relayId))
    .all()

export const forgetPlaceRelaysOf = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  Effect.gen(function* () {
    const relays = database.db
      .select({ relayId: outerPlaceRelays.relayId })
      .from(outerPlaceRelays)
      .where(eq(outerPlaceRelays.instanceId, instanceId))
    yield* database.db
      .delete(outerPlaceRelayLaunches)
      .where(inArray(outerPlaceRelayLaunches.relayId, relays))
      .run()
    yield* database.db
      .delete(outerPlaceRelays)
      .where(eq(outerPlaceRelays.instanceId, instanceId))
      .run()
    yield* database.db
      .delete(outerPlaceExecLaunches)
      .where(eq(outerPlaceExecLaunches.instanceId, instanceId))
      .run()
  })

export const insertPlaceExecLaunch = (
  database: SqliteGatewayDatabaseService,
  record: PlaceExecLaunchRecord,
) =>
  database.db
    .insert(outerPlaceExecLaunches)
    .values(record)
    .onConflictDoUpdate({
      target: outerPlaceExecLaunches.launchId,
      set: { madeAtMillis: record.madeAtMillis },
    })
    .run()

export const forgetPlaceExecLaunch = (
  database: SqliteGatewayDatabaseService,
  launchId: string,
) =>
  database.db
    .delete(outerPlaceExecLaunches)
    .where(eq(outerPlaceExecLaunches.launchId, launchId))
    .run()

export const placeExecLaunchesOf = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  database.db
    .select()
    .from(outerPlaceExecLaunches)
    .where(eq(outerPlaceExecLaunches.instanceId, instanceId))
    .all()

export const forgetOrphanPlaceRelays = (
  database: SqliteGatewayDatabaseService,
) =>
  Effect.gen(function* () {
    yield* database.db
      .delete(outerPlaceRelays)
      .where(
        notInArray(
          outerPlaceRelays.instanceId,
          database.db
            .select({ instanceId: outerPlaceInstances.instanceId })
            .from(outerPlaceInstances),
        ),
      )
      .run()
    yield* database.db
      .delete(outerPlaceExecLaunches)
      .where(
        notInArray(
          outerPlaceExecLaunches.instanceId,
          database.db
            .select({ instanceId: outerPlaceInstances.instanceId })
            .from(outerPlaceInstances),
        ),
      )
      .run()
    yield* database.db
      .delete(outerPlaceRelayLaunches)
      .where(
        notInArray(
          outerPlaceRelayLaunches.relayId,
          database.db
            .select({ relayId: outerPlaceRelays.relayId })
            .from(outerPlaceRelays),
        ),
      )
      .run()
  })
