import type { TaskAttemptRef } from "@outer/gate/contracts/task"

export function programResultText(input: {
  readonly taskId: string
  readonly attempt: TaskAttemptRef | undefined
}) {
  const attempt = input.attempt
  if (
    attempt === undefined ||
    attempt.executor.kind !== "program" ||
    attempt.execution.parentAttemptRef?.taskRef.taskId === input.taskId
  )
    return undefined
  return (
    attempt.settlement?.programBody ??
    attempt.settlement?.terminalOutcome?.summary
  )
}
