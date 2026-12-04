import type { GatewayUnknownValue } from "@outer/gate"
import { Predicate } from "effect"
import { JournalCommitError } from "#outer/journal/journal-service"

export type JournalCommitRefusal = {
  readonly code: Extract<JournalCommitError["code"], "secret_detected">
  readonly message: string
}

const JOURNAL_CAUSE_DEPTH = 8

export function journalCommitRefusalOf(
  failure: GatewayUnknownValue,
): JournalCommitRefusal | undefined {
  return failure instanceof JournalCommitError &&
    failure.code === "secret_detected"
    ? { code: failure.code, message: failure.message }
    : undefined
}

export function journalCommitRefusalIn(
  failure: GatewayUnknownValue,
): JournalCommitRefusal | undefined {
  let current = failure
  for (let depth = 0; depth < JOURNAL_CAUSE_DEPTH; depth++) {
    const found = journalCommitRefusalOf(current)
    if (found !== undefined) return found
    if (!Predicate.hasProperty(current, "cause")) return undefined
    current = current.cause
  }
  return undefined
}

export function journalSeatRefusedIn(failure: GatewayUnknownValue) {
  let current = failure
  for (let depth = 0; depth < JOURNAL_CAUSE_DEPTH; depth++) {
    if (
      current instanceof JournalCommitError &&
      current.code === "seat_not_held"
    )
      return true
    if (!Predicate.hasProperty(current, "cause")) return false
    current = current.cause
  }
  return false
}
