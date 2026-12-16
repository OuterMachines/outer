import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  HANDLE_NOTIFY_SOURCE,
  MERGE_FAILED_SOURCE,
  PLACE_JOB_SOURCE,
  RULES_REFUSED_SOURCE,
  type TaskOrigin,
  type TaskRecord,
  type TaskTurn,
  UNMERGED_SOURCE,
} from "@outer/gate/contracts/task"
import { and, eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { storeFailure } from "#outer/execution-core/rows"
import {
  executionDependencies,
  executionSettleRequests,
  executionTurnEndRequests,
} from "#outer/execution-core/schema"
import { parentTaskIdOf } from "#outer/task/core/task-parent"

type TurnEndRequest = {
  readonly attemptId: string
  readonly taskId: string
  readonly settle: boolean
  readonly reply: string | null
  readonly requestedAt: string
}

export function requestSettleAtTurnEnd(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .insert(executionTurnEndRequests)
      .values({
        attemptId: input.attemptId,
        taskId: input.taskId,
        settle: true,
        requestedAt: input.at,
      })
      .onConflictDoUpdate({
        target: executionTurnEndRequests.attemptId,
        set: { settle: true, requestedAt: input.at },
      })
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The request for the end of the turn was not recorded."),
        ),
      )
  })
}

export function clearTurnEndSettle(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionTurnEndRequests)
      .set({ settle: false })
      .where(
        and(
          eq(executionTurnEndRequests.taskId, taskId),
          eq(executionTurnEndRequests.settle, true),
        ),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The turn-end settle request could not be cleared."),
        ),
      )
  })
}

export function recordTurnEndReply(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly reply: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .insert(executionTurnEndRequests)
      .values({
        attemptId: input.attemptId,
        taskId: input.taskId,
        settle: false,
        reply: input.reply,
        requestedAt: input.at,
      })
      .onConflictDoUpdate({
        target: executionTurnEndRequests.attemptId,
        set: { reply: input.reply },
      })
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The reply that ended the turn was not recorded."),
        ),
      )
  })
}

export function turnEndRequestOf(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(executionTurnEndRequests)
      .where(eq(executionTurnEndRequests.attemptId, attemptId))
      .get()
      .pipe(
        Effect.mapError(
          storeFailure("The request for the end of the turn is unreadable."),
        ),
      )
    return row === undefined ? null : (row satisfies TurnEndRequest)
  })
}

export function dropTurnEndRequests(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(executionTurnEndRequests)
      .where(eq(executionTurnEndRequests.taskId, taskId))
      .run()
      .pipe(
        Effect.mapError(
          storeFailure(
            "The Task's requests for its turns' ends were not dropped.",
          ),
        ),
      )
  })
}

export function requestSettle(input: {
  readonly taskId: string
  readonly reason: string
  readonly endsStanding: boolean
  readonly personId: string | null
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const asked = {
      reason: input.reason,
      endsStanding: input.endsStanding,
      personId: input.personId,
      requestedAt: input.at,
    }
    yield* database.db
      .insert(executionSettleRequests)
      .values({ taskId: input.taskId, ...asked })
      .onConflictDoUpdate({
        target: executionSettleRequests.taskId,
        set: asked,
      })
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The request to settle the Task was not recorded."),
        ),
      )
  })
}

export function settleRequests() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select()
      .from(executionSettleRequests)
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("The requests to settle Tasks are unreadable."),
        ),
      )
  })
}

export function settleRequestOf(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(executionSettleRequests)
      .where(eq(executionSettleRequests.taskId, taskId))
      .get()
      .pipe(
        Effect.mapError(
          storeFailure("The request to settle the Task is unreadable."),
        ),
      )
    return row ?? null
  })
}

export function dropSettleRequest(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(executionSettleRequests)
      .where(eq(executionSettleRequests.taskId, taskId))
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The request to settle the Task was not dropped."),
        ),
      )
  })
}

export function waitsOnItsDecider(
  task: Pick<TaskRecord, "taskId" | "lineage" | "returnTo">,
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const parentTaskId = parentTaskIdOf(task)
    const dependents = yield* database.db
      .select({ dependentTaskId: executionDependencies.dependentTaskId })
      .from(executionDependencies)
      .where(eq(executionDependencies.sourceTaskId, task.taskId))
      .all()
      .pipe(
        Effect.mapError(
          storeFailure(
            "Who decides on the Task's finished turn is unreadable.",
          ),
        ),
      )
    const creatorWaits =
      task.returnTo !== undefined && task.returnTo.taskId !== parentTaskId
    const othersWait =
      creatorWaits ||
      dependents.some((row) => row.dependentTaskId !== parentTaskId)
    return parentTaskId === undefined
      ? !othersWait
      : !othersWait &&
          dependents.some((row) => row.dependentTaskId === parentTaskId)
  })
}

const NON_AUTHORITATIVE_TURN_END_SOURCES = new Set([
  HANDLE_NOTIFY_SOURCE,
  PLACE_JOB_SOURCE,
  RULES_REFUSED_SOURCE,
  UNMERGED_SOURCE,
  MERGE_FAILED_SOURCE,
])

export const TURN_END_SETTLE_CANCELLED_NOTICE =
  'Note: Your earlier request to settle at turn end was cancelled because a new message arrived. When you finish handling it, call update_task with action "settle" again if you want to settle.'

const CancelledSettleMetadataSchema = Schema.Struct({
  steering: Schema.Struct({
    cancelledSettle: Schema.Literal(true),
  }),
})

function isNonAuthoritativeHandleOrigin(
  origin: Pick<TaskOrigin, "kind" | "source"> | undefined,
) {
  return origin?.kind === "system" && origin.source === HANDLE_NOTIFY_SOURCE
}

export function isPreemptingTurnOrigin(
  origin: Pick<TaskOrigin, "kind" | "source"> | undefined,
) {
  return !(
    origin?.kind === "system" &&
    origin.source !== undefined &&
    NON_AUTHORITATIVE_TURN_END_SOURCES.has(origin.source)
  )
}

export function hasCancelledTurnEndSettle(metadata: unknown) {
  return Option.isSome(
    Schema.decodeUnknownOption(CancelledSettleMetadataSchema)(metadata),
  )
}

export function filterAuthoritativeQueuedInputs<
  A extends { readonly kind: string; readonly ref: string },
>(
  queued: ReadonlyArray<A>,
  turns: ReadonlyArray<Pick<TaskTurn, "turnId" | "origin">>,
) {
  const origins = new Map(turns.map((turn) => [turn.turnId, turn.origin]))
  return queued.filter(
    (entry) =>
      entry.kind !== "turn" ||
      !isNonAuthoritativeHandleOrigin(origins.get(entry.ref)),
  )
}
