import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import {
  outerPendingPlaceClosures as closures,
  outerTaskContinuity,
} from "#outer/database/joined-place-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import type { PlacesPeerLink } from "#outer/execution-host/places-peer-link"
import { recordTaskContinuity } from "#outer/execution-host/task-continuity"

type Closure = typeof closures.$inferInsert
const forTask = (row: Closure) =>
  and(eq(closures.taskId, row.taskId), eq(closures.ownerId, row.ownerId))
const same = (row: Closure) =>
  and(
    forTask(row),
    eq(closures.computerId, row.computerId),
    eq(closures.placeId, row.placeId),
  )

export function placeClosures(
  database: SqliteGatewayDatabaseService,
  link: PlacesPeerLink["Service"],
) {
  const pending = (row: Closure, spaceId: string) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        yield* database.db
          .insert(closures)
          .values(row)
          .onConflictDoNothing()
          .run()
        yield* recordTaskContinuity(
          database,
          { ownerId: row.ownerId, spaceId, taskId: row.taskId },
          { cancellationPending: true },
        )
      }),
      database,
    )
  const deliver = (row: Closure) =>
    Effect.gen(function* () {
      const reply = yield* link.send({
        personId: row.ownerId,
        computer: row.computerId,
        computerId: row.computerId,
        taskId: row.taskId,
        placeId: row.placeId,
        action: { kind: "close", settled: true, terminal: true },
      })
      if (reply.kind !== "closed") return
      yield* withSqliteTransaction(
        Effect.gen(function* () {
          yield* database.db.delete(closures).where(same(row)).run()
          const another = yield* database.db
            .select({ task: closures.taskId })
            .from(closures)
            .where(forTask(row))
            .limit(1)
            .get()
          if (!another)
            yield* database.db
              .update(outerTaskContinuity)
              .set({ cancellationPending: false })
              .where(
                and(
                  eq(outerTaskContinuity.ownerId, row.ownerId),
                  eq(outerTaskContinuity.taskId, row.taskId),
                ),
              )
              .run()
        }),
        database,
      )
    }).pipe(Effect.timeoutOption(10000), Effect.ignore)
  const defer = (row: Closure, spaceId: string) =>
    pending(row, spaceId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
  const retry = Effect.gen(function* () {
    const owed = yield* database.db
      .select()
      .from(closures)
      .all()
      .pipe(Effect.option)
    if (Option.isSome(owed))
      yield* Effect.forEach(owed.value, deliver, {
        concurrency: 4,
        discard: true,
      })
  })
  return { defer, deliver, retry }
}
