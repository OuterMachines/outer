import type { TaskAttemptRef } from "@outer/gate/contracts/task"

export const startsAgainCommandKey = (attemptId: string) =>
  `crash:${attemptId}:starts-again`

export function startsAgain(
  attempt:
    | Pick<TaskAttemptRef, "attemptId" | "condition" | "settlement">
    | undefined,
) {
  return (
    attempt?.condition === "crashed" &&
    attempt.settlement?.pausedBy?.commandKey ===
      startsAgainCommandKey(attempt.attemptId)
  )
}
