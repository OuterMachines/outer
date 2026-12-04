import { Effect } from "effect"
import { scheduleSemanticInputDigest } from "@outer/invocation-kernel/scheduler/ports/admission"
import { sha256Hex } from "#outer/crypto/hash"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { SchedulerPersistenceError } from "#outer/task/errors"

export { scheduleSemanticInputDigest }

export function idempotentAttemptIdOf(input: {
  readonly taskId: string
  readonly idempotencyKey: string
}) {
  return sha256Hex([
    "invocation-schedule.v1\0",
    canonicalJson([input.taskId, input.idempotencyKey]),
  ]).pipe(
    Effect.mapError(
      (cause) =>
        new SchedulerPersistenceError({
          message: "Invocation idempotency identity hashing failed.",
          module: "task.scheduler",
          cause,
        }),
    ),
    Effect.map((hash) => `invocation:idempotent:${hash}`),
  )
}
