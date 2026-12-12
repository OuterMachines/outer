import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"
import { outerTaskContinuity } from "#outer/database/joined-place-schema"

type Summary = {
  reason?: string
  needsReview?: boolean
  cancellationPending?: boolean
}

type Scope = {
  readonly ownerId: string
  readonly spaceId: string
  readonly taskId: string
}

const forTask = (scope: Scope) =>
  and(
    eq(outerTaskContinuity.ownerId, scope.ownerId),
    eq(outerTaskContinuity.taskId, scope.taskId),
    eq(outerTaskContinuity.spaceId, scope.spaceId),
  )

export const taskContinuitySummary = (
  scope: Scope,
): Effect.Effect<
  {
    readonly reason?: string
    readonly needsReview?: boolean
    readonly cancellationPending?: boolean
  },
  never,
  SqliteGatewayDatabase
> =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({
        reason: outerTaskContinuity.reason,
        needsReview: outerTaskContinuity.needsReview,
        cancellationPending: outerTaskContinuity.cancellationPending,
      })
      .from(outerTaskContinuity)
      .where(forTask(scope))
      .get()
      .pipe(Effect.orElseSucceed(() => undefined))
    const result: Summary = {}
    if (row?.reason) result.reason = row.reason
    if (row?.needsReview) result.needsReview = true
    if (row?.cancellationPending) result.cancellationPending = true
    return result
  })

export const recordTaskContinuity = (
  database: SqliteGatewayDatabaseService,
  scope: Scope,
  change: Partial<
    Pick<
      typeof outerTaskContinuity.$inferInsert,
      | "selectedPlace"
      | "selectedComputer"
      | "localBirth"
      | "reason"
      | "needsReview"
      | "cancellationPending"
    >
  >,
) =>
  database.db
    .insert(outerTaskContinuity)
    .values({
      ...scope,
      needsReview: false,
      cancellationPending: false,
      ...change,
    })
    .onConflictDoUpdate({
      target: [outerTaskContinuity.ownerId, outerTaskContinuity.taskId],
      set: change,
      setWhere: forTask(scope),
    })
    .run()
    .pipe(Effect.asVoid)
