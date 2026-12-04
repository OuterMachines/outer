import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, gt, inArray, isNotNull, ne, sql } from "drizzle-orm"
import { Clock, Effect, Ref } from "effect"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { NO_DUE_TIME } from "#outer/database/table-writes"
import {
  COMMAND_OUTBOX_WAITS_UNTIL_MADE_DUE,
  deliveryTargetsInFlight,
  endDeliveriesToFormerHolders,
} from "#outer/journal/command-outbox"

const waitingOnTheirTarget = (at: string) =>
  and(
    isNotNull(outerCommandOutbox.lastError),
    gt(outerCommandOutbox.nextAttemptAt, at),
    ne(outerCommandOutbox.nextAttemptAt, COMMAND_OUTBOX_WAITS_UNTIL_MADE_DUE),
  )

export function commandsWaitingForSeatChanges(
  database: SqliteGatewayDatabaseService,
) {
  return Effect.gen(function* () {
    const seen = yield* Ref.make<number | undefined>(undefined)
    const parked = yield* Ref.make<"unknown" | "none" | "some">("unknown")
    const newestFact = database.db
      .select({ rowid: sql<number | null>`max(rowid)` })
      .from(outerFleetFacts)
      .get()
      .pipe(Effect.map((row) => row?.rowid ?? 0))
    const waitingTargets = Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      return new Set([
        ...(yield* deliveryTargetsInFlight(database)),
        ...(yield* database.db
          .selectDistinct({ target: outerCommandOutbox.target })
          .from(outerCommandOutbox)
          .where(waitingOnTheirTarget(at))
          .all()).map((row) => row.target),
      ])
    })
    const lookAtParked = Effect.gen(function* () {
      if ((yield* Ref.get(parked)) !== "unknown") return
      const waiting = yield* waitingTargets
      yield* Ref.set(parked, waiting.size === 0 ? "none" : "some")
    })
    const onOutboxWrites = Ref.set(parked, "unknown").pipe(
      Effect.andThen(lookAtParked),
      Effect.as(NO_DUE_TIME),
    )
    const onFactWrites = Effect.gen(function* () {
      if ((yield* deliveryTargetsInFlight(database)).size > 0)
        yield* Ref.set(parked, "unknown")
      yield* lookAtParked
      const newest = yield* newestFact
      const from = yield* Ref.getAndSet(seen, newest)
      if ((yield* Ref.get(parked)) === "none") return NO_DUE_TIME
      if (from === undefined || newest <= from) return NO_DUE_TIME
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const waiting = yield* waitingTargets
      if (waiting.size === 0) {
        yield* Ref.set(parked, "none")
        return NO_DUE_TIME
      }
      const changed = yield* database.db
        .selectDistinct({
          taskId: outerFleetFacts.recordRef,
          author: outerFleetFacts.authorComputerId,
        })
        .from(outerFleetFacts)
        .where(
          and(
            sql`rowid > ${from}`,
            sql`rowid <= ${newest}`,
            eq(outerFleetFacts.recordFamily, "seat"),
            inArray(outerFleetFacts.recordRef, [...waiting]),
          ),
        )
        .all()
      if (changed.length === 0) return NO_DUE_TIME
      const seated = new Map<string, Set<string>>()
      for (const row of changed)
        seated.set(
          row.taskId,
          (seated.get(row.taskId) ?? new Set<string>()).add(row.author),
        )
      const taskIds = [...seated.keys()]
      yield* database.db
        .update(outerCommandOutbox)
        .set({ nextAttemptAt: at })
        .where(
          and(
            waitingOnTheirTarget(at),
            inArray(outerCommandOutbox.target, taskIds),
          ),
        )
        .run()
      yield* endDeliveriesToFormerHolders(database, seated)
      yield* Effect.logInfo(
        "The seat records of Tasks whose commands waited on their holder changed; those commands are tried again now.",
        { taskIds },
      )
      return NO_DUE_TIME
    })
    return { onOutboxWrites, onFactWrites }
  })
}
