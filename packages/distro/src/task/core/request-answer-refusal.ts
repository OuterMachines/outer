import { Option, Predicate } from "effect"
import { InteractionAddressingRefusal } from "#outer/runtime/person-space-standing"
import { RequestAnswerRefused } from "#outer/task/core/request-answer"

type AnswerRefusal = {
  readonly code: "not_addressed" | "answer_refused"
  readonly message: string
}

export function refusalOf(cause: unknown): Option.Option<AnswerRefusal> {
  const visited = new Set<unknown>()
  let current = cause
  while (!visited.has(current)) {
    visited.add(current)
    if (current instanceof InteractionAddressingRefusal)
      return Option.some({
        code: "not_addressed" as const,
        message: current.message,
      })
    if (current instanceof RequestAnswerRefused)
      return Option.some({
        code: "answer_refused" as const,
        message: current.message,
      })
    if (!Predicate.hasProperty(current, "cause")) break
    current = current.cause
  }
  return Option.none()
}
