import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Clock, Effect } from "effect"
import { outerGatewayStarts } from "#outer/database/gateway-start-schema"
import {
  afterGatewayStarted,
  afterPluginsActivated,
} from "#outer/runtime/gateway-started"

export const GATEWAY_PROCESS_STARTED_AT = Math.round(performance.timeOrigin)

const startedAtIso = new Date(GATEWAY_PROCESS_STARTED_AT).toISOString()

const noted = (
  column: "readyAt" | "pluginsActiveAt",
  database: typeof SqliteGatewayDatabase.Service,
) =>
  Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* database.db
      .update(outerGatewayStarts)
      .set({ [column]: at })
      .where(eq(outerGatewayStarts.startedAt, startedAtIso))
      .run()
  })

const unrecorded = (cause: unknown) =>
  Effect.logWarning(
    "This Gateway start could not be added to the store's start history, so the latency report reads its Attempts without it.",
    { cause },
  )

export const recordedGatewayStartsMillis = (
  database: typeof SqliteGatewayDatabase.Service,
) =>
  database.db
    .select({ startedAt: outerGatewayStarts.startedAt })
    .from(outerGatewayStarts)
    .all()
    .pipe(
      Effect.map((rows) =>
        rows
          .map((row) => Date.parse(row.startedAt))
          .filter(Number.isFinite)
          .toSorted((left, right) => left - right),
      ),
      Effect.orElseSucceed((): ReadonlyArray<number> => []),
    )

export const startGatewayStartRecord = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  yield* database.db
    .insert(outerGatewayStarts)
    .values({ startedAt: startedAtIso })
    .onConflictDoNothing()
    .run()
    .pipe(Effect.catch(unrecorded))
  yield* noted("readyAt", database).pipe(
    Effect.catch(unrecorded),
    afterGatewayStarted,
    Effect.forkScoped,
  )
  yield* noted("pluginsActiveAt", database).pipe(
    Effect.catch(unrecorded),
    afterPluginsActivated,
    Effect.forkScoped,
  )
})
