import type { ConversationItem } from "#outer/conversation/conversation-reader"
import type { Attempt } from "@outer/gate/contracts/invocation"

type RecordedModelCallItem = Extract<
  ConversationItem,
  { readonly kind: "model_call" }
>

function isModelCallOf(attemptId: string) {
  return (item: ConversationItem): item is RecordedModelCallItem =>
    item.kind === "model_call" && item.value.attemptId === attemptId
}

export type ContinuedAttempt = Pick<Attempt, "attemptId" | "continuity">

function recoveredFrom(attempt: ContinuedAttempt): string | undefined {
  return attempt.continuity?.kind === "infrastructure_recovery"
    ? attempt.continuity.priorAttemptRef.attemptId
    : undefined
}

export function continuedAttemptOf(input: {
  readonly attempt: ContinuedAttempt
  readonly attempts: ReadonlyArray<ContinuedAttempt>
  readonly items: ReadonlyArray<ConversationItem>
  readonly visited?: ReadonlySet<string>
}): string | undefined {
  const visited = input.visited ?? new Set<string>()
  if (visited.has(input.attempt.attemptId)) return undefined
  if (input.items.some(isModelCallOf(input.attempt.attemptId)))
    return input.attempt.attemptId
  const prior = recoveredFrom(input.attempt)
  if (prior === undefined) return undefined
  return continuedAttemptOf({
    attempt: input.attempts.find((attempt) => attempt.attemptId === prior) ?? {
      attemptId: prior,
    },
    attempts: input.attempts,
    items: input.items,
    visited: new Set([...visited, input.attempt.attemptId]),
  })
}
