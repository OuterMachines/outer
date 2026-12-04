import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, getColumns, isNull, type SQL } from "drizzle-orm"
import { Effect, Option } from "effect"
import type { AttemptRow, GrantRow } from "#outer/execution-core/ports"
import { grantFromRow, storeFailure } from "#outer/execution-core/rows"
import {
  executionAttempts,
  executionGrants,
} from "#outer/execution-core/schema"
import { outerPlaceProcesses } from "#outer/database/joined-place-schema"

export type LiveAttempt = {
  readonly attempt: AttemptRow
  readonly grant: GrantRow
}

function liveAttemptWhere(condition: SQL | undefined) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({
        attempt: getColumns(executionAttempts),
        grant: getColumns(executionGrants),
      })
      .from(executionAttempts)
      .innerJoin(
        executionGrants,
        eq(executionGrants.grantId, executionAttempts.grantId),
      )
      .where(and(condition, isNull(executionAttempts.outcome)))
      .get()
      .pipe(Effect.mapError(storeFailure("The live Attempt read failed.")))
    if (row === undefined) return Option.none<LiveAttempt>()
    const live: LiveAttempt = {
      attempt: row.attempt,
      grant: yield* grantFromRow(row.grant),
    }
    return Option.some(live)
  })
}

export function liveAttemptOf(input: {
  readonly attemptId: string
  readonly grantId: string
}) {
  return liveAttemptWhere(
    and(
      eq(executionAttempts.attemptId, input.attemptId),
      eq(executionAttempts.grantId, input.grantId),
    ),
  )
}

function liveAttemptOfTask(taskId: string) {
  return liveAttemptWhere(eq(executionAttempts.taskId, taskId))
}

export function apiAttemptOfTask(taskId: string) {
  return Effect.gen(function* () {
    const live = yield* liveAttemptOfTask(taskId)
    if (Option.isSome(live)) return live
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({
        attempt: getColumns(executionAttempts),
        grant: getColumns(executionGrants),
      })
      .from(outerPlaceProcesses)
      .innerJoin(
        executionAttempts,
        eq(executionAttempts.attemptId, outerPlaceProcesses.attemptId),
      )
      .innerJoin(
        executionGrants,
        eq(executionGrants.grantId, executionAttempts.grantId),
      )
      .where(
        and(
          eq(outerPlaceProcesses.taskId, taskId),
          eq(outerPlaceProcesses.role, "command"),
          eq(outerPlaceProcesses.state, "running"),
          eq(executionAttempts.taskId, taskId),
        ),
      )
      .orderBy(desc(executionAttempts.startedAt))
      .get()
      .pipe(Effect.mapError(storeFailure("The kept Attempt read failed.")))
    if (row === undefined) return Option.none<LiveAttempt>()
    const kept: LiveAttempt = {
      attempt: row.attempt,
      grant: yield* grantFromRow(row.grant),
    }
    return Option.some(kept)
  })
}

export function taskKeepsCommands(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ processRef: outerPlaceProcesses.processRef })
      .from(outerPlaceProcesses)
      .where(
        and(
          eq(outerPlaceProcesses.taskId, taskId),
          eq(outerPlaceProcesses.role, "command"),
          eq(outerPlaceProcesses.state, "running"),
        ),
      )
      .get()
      .pipe(Effect.mapError(storeFailure("The kept command read failed.")))
    return row !== undefined
  })
}
