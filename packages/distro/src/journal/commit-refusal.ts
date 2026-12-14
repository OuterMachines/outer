import type { GatewayUnknownValue } from "@outer/gate"
import { Predicate } from "effect"
import { JournalCommitError } from "#outer/journal/journal-service"
import { TaskHolderError } from "#outer/lead/task-holders"

const JOURNAL_CAUSE_DEPTH = 8

const someCause = (
  failure: GatewayUnknownValue,
  matches: (cause: GatewayUnknownValue) => boolean,
) => {
  let current = failure
  for (let depth = 0; depth < JOURNAL_CAUSE_DEPTH; depth++) {
    if (matches(current)) return true
    if (!Predicate.hasProperty(current, "cause")) return false
    current = current.cause
  }
  return false
}

export function journalSeatRefusedIn(failure: GatewayUnknownValue) {
  return someCause(
    failure,
    (cause) =>
      cause instanceof JournalCommitError && cause.code === "seat_not_held",
  )
}

export function journalHeldElsewhereIn(failure: GatewayUnknownValue) {
  return someCause(
    failure,
    (cause) =>
      cause instanceof TaskHolderError && cause.code === "held_elsewhere",
  )
}

export function journalClaimUnreachedIn(failure: GatewayUnknownValue) {
  return someCause(
    failure,
    (cause) =>
      cause instanceof TaskHolderError &&
      cause.code === "unavailable" &&
      cause.unreached === true,
  )
}
