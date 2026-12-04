import { Effect } from "effect"
import {
  TaskSeatRecoveryAuthorityError,
  verifyTaskSeatRecoveryAuthority,
} from "#outer/fleet/task-seat-recovery-authority"

export const verifyFrontierContentPolicy = (
  input: Parameters<typeof verifyTaskSeatRecoveryAuthority>[0],
) =>
  verifyTaskSeatRecoveryAuthority(input).pipe(
    Effect.filterOrFail(
      (decision) => ["active", "parked"].includes(decision.seat.status),
      () =>
        new TaskSeatRecoveryAuthorityError({
          message:
            "Content observation requires an active or parked Space folder rules seat.",
        }),
    ),
  )
