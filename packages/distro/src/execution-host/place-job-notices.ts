import { Cause, Clock, Context, Effect } from "effect"
import { PLACE_JOB_SOURCE } from "@outer/gate/contracts/task"
import type {
  AttemptSchedulerAdmissionRequirements,
  AttemptSchedulerServiceApi,
} from "#outer/task/invocation/scheduler-contracts"

export type PlaceJobNotices = (job: {
  readonly taskId: string
  readonly key: string
  readonly text: string
}) => Effect.Effect<void>

export function placeJobNotices(
  scheduler: AttemptSchedulerServiceApi,
  admission: Context.Context<AttemptSchedulerAdmissionRequirements>,
): PlaceJobNotices {
  return (job) =>
    Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      yield* scheduler.accept({
        actorTaskId: job.taskId,
        taskId: job.taskId,
        guidance: job.text,
        origin: { kind: "system", source: PLACE_JOB_SOURCE, occurredAt: at },
        commandKey: `${PLACE_JOB_SOURCE}:${job.key}`,
        requestedAt: at,
        whenBusy: "steer",
      })
    }).pipe(
      Effect.provide(admission),
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning(
              "A background command in another place finished, and its Task could not be told.",
              { taskId: job.taskId, cause: Cause.pretty(cause) },
            ),
      ),
    )
}
