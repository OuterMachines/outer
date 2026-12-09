import {
  SQLITE_ANY_TABLE,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Clock, Duration, Effect, Queue, Scope } from "effect"

type TableWrites = {
  readonly wait: (millis: number) => Effect.Effect<void>
}

export const NO_DUE_TIME = Number.POSITIVE_INFINITY

export function watchTableWrites(
  database: SqliteGatewayDatabaseService,
  tables: ReadonlyArray<string> | "any",
): Effect.Effect<TableWrites, never, Scope.Scope> {
  return Effect.gen(function* () {
    const signal = yield* Queue.sliding<void>(1)
    const watched = tables === "any" ? null : new Set(tables)
    const stop = database.onCommittedWrites((written) => {
      if (
        watched === null ||
        written.has(SQLITE_ANY_TABLE) ||
        [...written].some((table) => watched.has(table))
      )
        Queue.offerUnsafe(signal, undefined)
    })
    yield* Effect.addFinalizer(() => Effect.sync(stop))
    return {
      wait: (millis) =>
        Number.isFinite(millis)
          ? Effect.raceFirst(
              Queue.take(signal),
              Effect.sleep(Duration.millis(Math.max(0, millis))),
            ).pipe(Effect.asVoid)
          : Queue.take(signal),
    }
  })
}

export function roundsOnTableWrites<E, R>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly tables: ReadonlyArray<string> | "any"
  readonly arrivalTables?: ReadonlyArray<string>
  readonly round: Effect.Effect<number, E, R>
  readonly spacingMillis: number
  readonly idleMillis?: number
  readonly wake?: Effect.Effect<void>
  readonly arrivals?: {
    readonly signal: Effect.Effect<Effect.Effect<void>, never, Scope.Scope>
    readonly spacingMillis: number
  }
}): Effect.Effect<never, E, R> {
  return Effect.scoped(
    Effect.gen(function* () {
      const writes = yield* watchTableWrites(input.database, input.tables)
      const arrivals =
        input.arrivalTables === undefined
          ? writes
          : yield* watchTableWrites(input.database, input.arrivalTables)
      const arrived =
        input.arrivals === undefined ? undefined : yield* input.arrivals.signal
      return yield* Effect.gen(function* () {
        const dueAt = yield* input.round
        yield* arrived === undefined || input.arrivals === undefined
          ? Effect.sleep(Duration.millis(input.spacingMillis))
          : Effect.sleep(
              Duration.millis(
                Math.min(input.arrivals.spacingMillis, input.spacingMillis),
              ),
            ).pipe(
              Effect.andThen(
                Effect.raceFirst(
                  Effect.sleep(
                    Duration.millis(
                      Math.max(
                        0,
                        input.spacingMillis - input.arrivals.spacingMillis,
                      ),
                    ),
                  ),
                  arrived,
                ),
              ),
            )
        const now = yield* Clock.currentTimeMillis
        const wait = Math.min(
          input.idleMillis ?? NO_DUE_TIME,
          Math.max(0, dueAt - now),
        )
        const written =
          dueAt === NO_DUE_TIME ? arrivals.wait(wait) : writes.wait(wait)
        yield* input.wake === undefined
          ? written
          : Effect.raceFirst(written, input.wake)
      }).pipe(Effect.forever)
    }),
  )
}
