import type { TaskRecord } from "@outer/gate/contracts/task"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Schema } from "effect"

export const reviewerApproval = { optionId: "approve" } as const

const ReviewerRefusalSchema = Schema.Struct({
  optionId: Schema.Literals(["deny", "reject"]),
  message: Schema.NonEmptyString,
})

export function reviewerRefusal(message: string) {
  return { optionId: "deny" as const, message }
}

export function reviewerAnswerBound(input: {
  readonly task: Pick<TaskRecord, "attempts">
  readonly attemptId: string
  readonly outcome: string
  readonly response: unknown
}) {
  const finished = input.task.attempts.find(
    (attempt) => attempt.attemptId === input.attemptId,
  )?.settlement?.terminalOutcome
  if (
    input.outcome !== "answered" ||
    finished === undefined ||
    finished === null
  )
    return false
  return canonicalJson(input.response ?? null) ===
    canonicalJson(reviewerApproval)
    ? finished.kind === "succeeded"
    : Schema.is(ReviewerRefusalSchema)(input.response)
}
