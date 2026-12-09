import type { TaskAttemptRef } from "@outer/gate/contracts/task"

export const awayStopKey = (attemptId: string) => `away:${attemptId}`

export const awayGivenUpKey = (attemptId: string) =>
  `away-given-up:${attemptId}`

export const awayGivenUp = (
  attempt: Pick<TaskAttemptRef, "attemptId" | "settlement">,
) =>
  attempt.settlement?.pausedBy?.commandKey === awayGivenUpKey(attempt.attemptId)

export const stoppedForAway = (
  attempt: Pick<TaskAttemptRef, "attemptId" | "settlement">,
) => attempt.settlement?.pausedBy?.commandKey === awayStopKey(attempt.attemptId)

export const stoppedAwayOrGivenUp = (
  attempt: Pick<TaskAttemptRef, "attemptId" | "settlement">,
) => stoppedForAway(attempt) || awayGivenUp(attempt)
