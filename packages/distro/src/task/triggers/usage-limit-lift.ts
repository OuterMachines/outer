import { outerResourceDebits } from "#outer/database/resource-debit-schema"
import { outerTaskTriggerSources } from "#outer/database/task-schema"
import type { ModelCallAnswered } from "#outer/model-egress/session"
import { TaskCommandService } from "#outer/task/commands/service"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  fireUsageLimitWaitEarly,
  taskSeatedHere,
} from "#outer/task/triggers/task-triggers"
import { USAGE_LIMIT_TRIGGER } from "#outer/task/triggers/task-wait"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq } from "drizzle-orm"
import { Cause, Clock, Effect, Option, Schema } from "effect"

const decodeCallRoute = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      accessProviderId: Schema.String,
      routeId: Schema.String,
      modelId: Schema.String,
    }),
  ),
)

const lastCallOnAnsweredRoute = (input: {
  readonly taskId: string
  readonly answered: ModelCallAnswered
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const latest = yield* database.db
      .select({ metadataJson: outerResourceDebits.metadataJson })
      .from(outerResourceDebits)
      .where(
        and(
          eq(outerResourceDebits.personId, input.answered.connectionPersonId),
          eq(outerResourceDebits.taskId, input.taskId),
          eq(outerResourceDebits.source, "authorized-model-egress"),
        ),
      )
      .orderBy(desc(outerResourceDebits.occurredAt))
      .limit(1)
      .get()
    if (latest?.metadataJson == null) return false
    return Option.exists(
      decodeCallRoute(latest.metadataJson),
      (route) =>
        route.accessProviderId === input.answered.accessProviderId &&
        route.routeId === input.answered.routeId &&
        route.modelId === input.answered.modelId,
    )
  })

const endOwnUsageLimitWait = (input: {
  readonly taskId: string
  readonly answered: ModelCallAnswered
}) =>
  Effect.gen(function* () {
    const { taskId } = input
    const task = yield* (yield* TaskQueryService).getTask(taskId)
    if (Option.isNone(task)) return
    const latest = latestOwnAttempt(task.value)
    if (
      latest?.attemptId !== input.answered.attemptId ||
      latest?.status !== "running"
    )
      return
    yield* (yield* TaskCommandService).replaceTriggers({
      taskId,
      change: (triggers) =>
        triggers.filter((trigger) => trigger.key !== USAGE_LIMIT_TRIGGER),
    })
    yield* Effect.logInfo(
      "A Task's model call got through while it held the usage-limit wait, so the wait is over.",
      { code: "usage_limit_wait_lifted", taskId },
    )
  })

const endStaleUsageLimitWait = (input: {
  readonly taskId: string
  readonly answered: ModelCallAnswered
}) =>
  Effect.gen(function* () {
    yield* (yield* TaskCommandService).replaceTriggers({
      taskId: input.taskId,
      change: (triggers) =>
        triggers.filter((trigger) => trigger.key !== USAGE_LIMIT_TRIGGER),
    })
    yield* Effect.logInfo(
      "A standing Task that already carried on still held the usage-limit wait, and a model call on the same plan got through, so the wait is removed.",
      {
        code: "usage_limit_wait_lifted_by_route",
        taskId: input.taskId,
        answeredTaskId: input.answered.taskId,
        routeId: input.answered.routeId,
        modelId: input.answered.modelId,
      },
    )
  })

const SETTLED_ATTEMPT_STATUSES = new Set(["completed", "failed", "canceled"])

const liftOnAnsweredRoute = (input: {
  readonly taskId: string
  readonly answered: ModelCallAnswered
}) =>
  Effect.gen(function* () {
    const task = yield* (yield* TaskQueryService).getTask(input.taskId)
    if (Option.isNone(task)) return
    const status = latestOwnAttempt(task.value)?.status
    const carriedOn =
      task.value.standing === true &&
      status !== undefined &&
      SETTLED_ATTEMPT_STATUSES.has(status)
    if (status !== "waiting" && !carriedOn) return
    if (!(yield* lastCallOnAnsweredRoute(input))) return
    yield* carriedOn
      ? endStaleUsageLimitWait(input)
      : wakeWaitOnAnsweredRoute(input)
  })

const wakeWaitOnAnsweredRoute = (input: {
  readonly taskId: string
  readonly answered: ModelCallAnswered
}) =>
  Effect.gen(function* () {
    const fired = yield* fireUsageLimitWaitEarly({
      taskId: input.taskId,
      liftedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    if (fired)
      yield* Effect.logInfo(
        "Another Task's model call on the same plan got through, so this Task's usage-limit wait ends early.",
        {
          code: "usage_limit_wait_lifted_by_route",
          taskId: input.taskId,
          answeredTaskId: input.answered.taskId,
          routeId: input.answered.routeId,
          modelId: input.answered.modelId,
        },
      )
  })

export const liftUsageLimitWaits = (answered: ModelCallAnswered) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const waiting = yield* database.db
      .select({ taskId: outerTaskTriggerSources.taskId })
      .from(outerTaskTriggerSources)
      .where(eq(outerTaskTriggerSources.triggerKey, USAGE_LIMIT_TRIGGER))
      .all()
    yield* Effect.forEach(
      waiting,
      ({ taskId }) =>
        Effect.gen(function* () {
          if (!(yield* taskSeatedHere(taskId))) return
          yield* taskId === answered.taskId
            ? endOwnUsageLimitWait({ taskId, answered })
            : liftOnAnsweredRoute({ taskId, answered })
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  "A Task's usage-limit wait could not be ended after a model call got through.",
                  {
                    code: "usage_limit_wait_not_lifted",
                    taskId,
                    cause: Cause.pretty(cause),
                  },
                ),
          ),
        ),
      { discard: true },
    )
  })
