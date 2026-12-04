import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import type { SealedEditCopy } from "@outer/gate/contracts/task"
import { eq } from "drizzle-orm"
import { Effect, PubSub } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { storeFailure } from "#outer/execution-core/rows"
import {
  taskLineMerges,
  taskWaitingMerges,
} from "#outer/folders/task-merge-schema"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"

export type WaitingMerge = typeof taskWaitingMerges.$inferSelect

const keptWaitingMerges = tableReadFamily<ReadonlyArray<WaitingMerge>>(256)

export function waitingMergesOf(taskId?: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* keptWaitingMerges(database).read(
      taskId ?? "",
      "",
      database.db
        .select()
        .from(taskWaitingMerges)
        .where(
          taskId === undefined
            ? undefined
            : eq(taskWaitingMerges.taskId, taskId),
        )
        .all()
        .pipe(
          Effect.mapError(
            storeFailure("The merges that wait to land are unreadable."),
          ),
        ),
    )
  })
}

export function mergingTaskIds(taskIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const asked = new Set(taskIds)
    return new Set(
      asked.size === 0
        ? []
        : (yield* waitingMergesOf()).flatMap((row) =>
            asked.has(row.taskId) ? [row.taskId] : [],
          ),
    )
  })
}

export function keepWaitingMerge(input: {
  readonly mergeId: string
  readonly taskId: string
  readonly attemptId: string | null
  readonly copy: SealedEditCopy
  readonly options: GatewayJsonObject | undefined
  readonly approval: boolean
  readonly reason: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const kept = {
      mergeId: input.mergeId,
      attemptId: input.attemptId,
      copy: input.copy,
      options: input.options ?? null,
      approval: input.approval,
      reason: input.reason,
      requestedAt: input.at,
      toldAt: null,
    }
    yield* database.db
      .insert(taskWaitingMerges)
      .values({
        ...kept,
        taskId: input.taskId,
        folderId: input.copy.folderId,
      })
      .onConflictDoUpdate({
        target: [taskWaitingMerges.taskId, taskWaitingMerges.folderId],
        set: kept,
      })
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The merge that waits to land was not recorded."),
        ),
      )
    yield* announceTaskCommit(database, input.taskId)
  })
}

export function noteWaitingMerge(input: {
  readonly mergeId: string
  readonly reason: string
  readonly approval: boolean
  readonly toldAt?: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(taskWaitingMerges)
      .set({
        reason: input.reason,
        approval: input.approval,
        ...(input.toldAt === undefined ? {} : { toldAt: input.toldAt }),
      })
      .where(eq(taskWaitingMerges.mergeId, input.mergeId))
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("Why a merge waits to land was not recorded."),
        ),
      )
  })
}

const settledMergeHubs = new WeakMap<object, PubSub.PubSub<string>>()

export function openSettledMergeHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = settledMergeHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<string>()
    const raced = settledMergeHubs.get(database.db)
    if (raced !== undefined) return raced
    settledMergeHubs.set(database.db, hub)
    return hub
  })
}

function announceSettledMerge(
  database: SqliteGatewayDatabaseService,
  subject: string,
) {
  const hub = settledMergeHubs.get(database.db)
  return hub === undefined
    ? Effect.void
    : afterSqliteTransactionCommit(
        PubSub.publish(hub, subject).pipe(Effect.asVoid),
        database,
        `merge-settled:${subject}`,
      )
}

export function dropWaitingMerge(input: {
  readonly mergeId: string
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const dropped = yield* database.db
      .delete(taskWaitingMerges)
      .where(eq(taskWaitingMerges.mergeId, input.mergeId))
      .returning({ mergeId: taskWaitingMerges.mergeId })
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("The merge that waited to land was not taken."),
        ),
      )
    if (dropped.length === 0) return false
    yield* announceSettledMerge(database, input.taskId)
    yield* announceTaskCommit(database, input.taskId)
    return true
  })
}

export function dropTaskMerges(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(taskWaitingMerges)
      .where(eq(taskWaitingMerges.taskId, taskId))
      .run()
    yield* database.db
      .delete(taskLineMerges)
      .where(eq(taskLineMerges.taskId, taskId))
      .run()
    yield* announceSettledMerge(database, taskId)
  }).pipe(
    Effect.mapError(
      storeFailure("The Task's waiting merges were not dropped."),
    ),
  )
}

export function keepLineMerge(input: {
  readonly taskId: string
  readonly folderId: string
  readonly copyId: string
  readonly versionId: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .insert(taskLineMerges)
      .values({
        taskId: input.taskId,
        folderId: input.folderId,
        copyId: input.copyId,
        versionId: input.versionId,
        mergedAt: input.at,
      })
      .onConflictDoNothing()
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("What a merge put on a branch was not recorded."),
        ),
      )
  })
}

export function lineMergesOf(copyId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select({ versionId: taskLineMerges.versionId })
      .from(taskLineMerges)
      .where(eq(taskLineMerges.copyId, copyId))
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("What the Task put on branches is unreadable."),
        ),
      )
  })
}
