import type { RequestAnswerCommand } from "@outer/gate/contracts/journal-command-kinds"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"

export function requestAnswerCommandId(input: {
  readonly requestTaskId: string
  readonly answerer: RequestAnswerCommand["answerer"]
  readonly response: RequestAnswerCommand["response"]
}) {
  return durableIdentityDigest("outer.request-answer-command.v1", [
    canonicalJson({
      requestTaskId: input.requestTaskId,
      answerer: input.answerer,
      response: input.response,
    }),
  ]).pipe(Effect.map((digest) => `request-answer:sha256:${digest}`))
}

const CARRIED_SUFFIX = ":carried"

export function carriedRequestAnswerCommandId(commandId: string) {
  return `${commandId}${CARRIED_SUFFIX}`
}

export function requestAnswerCommandIdOf(commandId: string) {
  return commandId.endsWith(CARRIED_SUFFIX)
    ? commandId.slice(0, -CARRIED_SUFFIX.length)
    : commandId
}
