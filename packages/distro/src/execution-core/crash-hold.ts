import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  and,
  desc,
  eq,
  exists,
  gt,
  lt,
  notExists,
  sql,
  type SQLWrapper,
} from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"
import {
  executionAttempts,
  executionInputs,
} from "#outer/execution-core/schema"

const latest = alias(executionAttempts, "crash_hold_latest")
const later = alias(executionAttempts, "crash_hold_later")
const previous = alias(executionAttempts, "crash_hold_previous")
const taken = alias(executionInputs, "crash_hold_taken")

export function crashedTwiceInARowOf(
  database: SqliteGatewayDatabaseService,
  taskId: SQLWrapper | string,
  attemptId?: string,
) {
  const previousOutcome = database.db
    .select({ outcome: previous.outcome })
    .from(previous)
    .where(
      and(
        eq(previous.taskId, latest.taskId),
        lt(previous.number, latest.number),
      ),
    )
    .orderBy(desc(previous.number))
    .limit(1)
  return exists(
    database.db
      .select({ one: sql`1` })
      .from(latest)
      .where(
        and(
          eq(latest.taskId, taskId),
          eq(latest.outcome, "crashed"),
          attemptId === undefined
            ? notExists(
                database.db
                  .select({ one: sql`1` })
                  .from(later)
                  .where(
                    and(
                      eq(later.taskId, latest.taskId),
                      gt(later.number, latest.number),
                    ),
                  ),
              )
            : eq(latest.attemptId, attemptId),
          sql`(${previousOutcome}) = 'crashed'`,
          notExists(
            database.db
              .select({ one: sql`1` })
              .from(taken)
              .where(
                and(
                  eq(taken.attemptId, latest.attemptId),
                  eq(taken.kind, "turn"),
                ),
              ),
          ),
        ),
      ),
  )
}

export function crashHeld(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  attemptId?: string,
) {
  return database.db
    .select({
      held: sql<number>`${crashedTwiceInARowOf(database, taskId, attemptId)}`,
    })
    .from(executionAttempts)
    .where(eq(executionAttempts.taskId, taskId))
    .limit(1)
    .get()
    .pipe(Effect.map((row) => row?.held === 1))
}
