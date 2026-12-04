import { Effect, Schedule } from "effect"
import type { ToolProgramLifecycleRepositoryApi } from "#outer/task/invocation/tool-program-lifecycle-repository"

export function reconcileToolProgramsAfterRunnerExit(input: {
  readonly repository: ToolProgramLifecycleRepositoryApi
  readonly ownerAddress: string
  readonly nowMs: number
}) {
  const observedAt = new Date(input.nowMs).toISOString()
  return input.repository
    .reconcileLost({
      ownerAddress: input.ownerAddress,
      liveLeaseIds: [],
      now: observedAt,
      retentionExpiresAt: new Date(
        input.nowMs + 24 * 60 * 60_000,
      ).toISOString(),
    })
    .pipe(
      Effect.retry(
        Schedule.exponential("10 millis").pipe(Schedule.upTo({ times: 2 })),
      ),
    )
}
