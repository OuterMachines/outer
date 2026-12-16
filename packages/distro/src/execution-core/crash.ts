import { Effect, Option } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { crashHeld } from "#outer/execution-core/crash-hold"
import {
  ExecutionCoreTasks,
  type AttemptRow,
} from "#outer/execution-core/ports"
import { commitReleasing } from "#outer/execution-core/release"
import {
  clearInstanceAttempt,
  consumedTurn,
  endAttempt,
  lastAttemptsOf,
  storeFailure,
} from "#outer/execution-core/rows"
import { startsAgainCommandKey } from "#outer/task/core/starts-again"

type Woken = "woke" | "held" | "unwoken" | "none"

export const crashCommandKey = (
  attemptId: string,
  next?: { readonly startsAgain: true },
) =>
  next?.startsAgain === true
    ? startsAgainCommandKey(attemptId)
    : `crash:${attemptId}`

export function crashedTwiceInARow(taskId: string) {
  return Effect.gen(function* () {
    return yield* crashHeld(yield* SqliteGatewayDatabase, taskId).pipe(
      Effect.mapError(
        storeFailure("Whether the Task crashed twice in a row is unreadable."),
      ),
    )
  })
}

export function crashedBefore(attempt: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const [latest, previous] = yield* lastAttemptsOf(attempt.taskId, 2)
    if (
      latest?.attemptId !== attempt.attemptId ||
      previous?.outcome !== "crashed"
    )
      return null
    return (yield* consumedTurn(attempt.attemptId)) ? null : previous
  })
}

export function crashed(
  attempt: AttemptRow,
  reason: string,
  next?: { readonly startsAgain: true },
) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    const done = yield* commitReleasing({
      taskIds: [attempt.taskId],
      sources: (ended: boolean) =>
        ended && next === undefined ? [attempt.taskId] : [],
      body: (at) =>
        Effect.gen(function* () {
          const ended = yield* endAttempt({
            attemptId: attempt.attemptId,
            outcome: "crashed",
            at,
            resultRef: null,
          })
          if (Option.isNone(ended)) return false
          yield* clearInstanceAttempt(attempt.attemptId, at)
          yield* tasks.ended({
            taskId: attempt.taskId,
            attempt: ended.value,
            outcome: "crashed",
            reason,
            by: {
              taskId: attempt.taskId,
              key: crashCommandKey(attempt.attemptId, next),
            },
            at,
            ...next,
          })
          return true
        }),
    })
    return done.value
  })
}

function wake(taskId: string, told: string | undefined) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    if (yield* tasks.crashLeftToParent(taskId)) return "woke" as const
    if (yield* crashedTwiceInARow(taskId)) {
      yield* tasks.startHeldByCrash(taskId)
      return "held" as const
    }
    yield* tasks.restart(taskId, told)
    return "woke" as const
  })
}

export function crashAndWake(
  attempt: AttemptRow,
  reason: string,
  told?: string,
) {
  return crashed(attempt, reason).pipe(
    Effect.flatMap((ended) =>
      ended
        ? wake(
            attempt.taskId,
            told ??
              `This Task's last Attempt ended crashed on this computer: ${reason}`,
          ).pipe(
            Effect.catchTag("ExecutionCoreTaskError", (cause) =>
              Effect.logError(
                "A crashed Attempt's Task could not be woken; its parent or its next message decides what happens to it.",
                {
                  code: "crash_wake_failed",
                  taskId: attempt.taskId,
                  attemptId: attempt.attemptId,
                  cause,
                },
              ).pipe(Effect.as<Woken>("unwoken")),
            ),
          )
        : Effect.succeed<Woken>("none"),
    ),
  )
}
