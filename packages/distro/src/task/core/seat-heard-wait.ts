import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option, PubSub } from "effect"
import { watchTableWrites } from "#outer/database/table-writes"
import { openFleetChanges } from "#outer/fleet/fleet-changes"
import { SeatLiveness } from "#outer/fleet/seat-liveness"
import { openTaskCommitHub } from "#outer/task/persistence/task-commits"

const SEAT_TABLES = ["outer_fleet_facts"]

export const watchSeatHeard = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const writes = yield* watchTableWrites(database, SEAT_TABLES)
    const changes = yield* PubSub.subscribe(yield* openFleetChanges(database))
    const liveness = yield* Effect.serviceOption(SeatLiveness)
    const written = Effect.raceFirst(
      writes.wait(Number.POSITIVE_INFINITY),
      PubSub.take(changes).pipe(
        Effect.andThen(PubSub.remaining(changes)),
        Effect.flatMap((left) => PubSub.takeUpTo(changes, left)),
        Effect.asVoid,
      ),
    )
    const caughtUp = Effect.gen(function* () {
      const heard =
        Option.isNone(liveness) ||
        (yield* liveness.value.renewalsRead.pipe(
          Effect.orElseSucceed(() => true),
        ))
          ? Effect.never
          : liveness.value.untilHeld
      yield* Effect.raceFirst(written, heard)
    })
    return { written, caughtUp }
  })

export const watchTaskCommits = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) =>
  Effect.gen(function* () {
    const commits = yield* PubSub.subscribe(yield* openTaskCommitHub(database))
    return PubSub.take(commits).pipe(
      Effect.repeat({ until: (committed) => committed === taskId }),
      Effect.asVoid,
    )
  })
