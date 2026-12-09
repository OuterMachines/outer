import type { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import { executionCoreFaultAt } from "#outer/execution-core/fault-probe"
import {
  attemptEndedRefusal,
  unknownAttemptRefusal,
  type ExecutionCoreRefusal,
  type ExecutionCoreStoreError,
  type ExecutionCoreTaskError,
  type ExecutorOutcome,
  type Gathered,
  type Settled,
} from "#outer/execution-core/ports"
import { commitReleasing } from "#outer/execution-core/release"
import {
  clearInstanceAttempt,
  endAttempt,
  readAttempt,
} from "#outer/execution-core/rows"

export type SettleInput = {
  readonly taskId: string
  readonly attemptId: string
  readonly outcome: ExecutorOutcome
  readonly resultRef: string | null
  readonly gather: Effect.Effect<Gathered, ExecutionCoreTaskError>
  readonly aggregate: (
    settled: Settled,
  ) => Effect.Effect<
    void,
    ExecutionCoreTaskError | ExecutionCoreRefusal | ExecutionCoreStoreError,
    SqliteGatewayDatabase
  >
}

export function settle(input: SettleInput) {
  return Effect.gen(function* () {
    const subject = { taskId: input.taskId, attemptId: input.attemptId }
    const gathered = yield* input.gather
    yield* executionCoreFaultAt("settle.gathered", subject)
    const done = yield* commitReleasing({
      taskIds: [input.taskId],
      sources: () => [input.taskId],
      body: (at) =>
        Effect.gen(function* () {
          const ended = yield* endAttempt({
            attemptId: input.attemptId,
            taskId: input.taskId,
            outcome: input.outcome,
            at,
            resultRef: input.resultRef,
          })
          if (Option.isNone(ended)) {
            const found = yield* readAttempt(input.attemptId)
            return yield* Effect.fail(
              Option.isNone(found) || found.value.taskId !== input.taskId
                ? unknownAttemptRefusal(input.attemptId)
                : attemptEndedRefusal(found.value),
            )
          }
          yield* clearInstanceAttempt(input.attemptId, at)
          const settled: Settled = { attempt: ended.value, gathered, at }
          yield* input.aggregate(settled)
          return settled
        }),
      committed: () => executionCoreFaultAt("settle.committed", subject),
    })
    return done.value
  })
}
