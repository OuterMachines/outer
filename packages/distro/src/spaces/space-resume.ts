import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, sql } from "drizzle-orm"
import { Cause, Effect, Option } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { wakeWaitingAttempts } from "#outer/execution-host/attempt-wakes"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import { SpaceConverge } from "#outer/spaces/space-converge-service"
import { SPACE_RESUME_COMMAND } from "#outer/spaces/space-mount-stream"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler"

export function deliverSpaceResumes() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const scheduler = yield* AttemptSchedulerService
    const converge = yield* Effect.serviceOption(SpaceConverge)
    return yield* dispatchOutbox({
      kind: SPACE_RESUME_COMMAND,
      deliver: (command) =>
        Effect.gen(function* () {
          const spaceId = command.target
          if (Option.isSome(converge))
            yield* converge.value
              .converge(spaceId)
              .pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning(
                        "A Space mounted again did not converge; its next convergence tries again.",
                        { spaceId, cause: Cause.pretty(cause) },
                      ),
                ),
              )
          const open = yield* database.db
            .select({ taskId: taskRows.taskId })
            .from(taskRows)
            .where(
              and(
                eq(taskRows.spaceId, spaceId),
                sql`${taskRows.settlementJson} IS NULL`,
              ),
            )
            .orderBy(taskRows.taskId)
            .all()
          const step = <A, E, R>(
            taskId: string,
            what: string,
            run: Effect.Effect<A, E, R>,
          ) =>
            run.pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning(
                      `Task ${taskId} did not ${what} when its Space was mounted again: ${Cause.pretty(cause)}`,
                    ),
              ),
            )
          yield* Effect.forEach(
            open,
            ({ taskId }) =>
              step(taskId, "resume", scheduler.release({ taskIds: [taskId] })),
            { discard: true },
          )
          yield* wakeWaitingAttempts(["space"])
        }),
      recordOutcome: () => Effect.void,
    })
  })
}
