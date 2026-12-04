import { Predicate } from "effect"
import { isSqlError } from "effect/sql/SqlError"
import { LocalComputerIdentityError } from "#outer/computers/local-computer-identity"

export function isStorageFailure(cause: unknown) {
  const seen = new Set<unknown>()
  let current = cause
  while (Predicate.isObject(current) && !seen.has(current)) {
    if (
      isSqlError(current) ||
      current instanceof LocalComputerIdentityError ||
      (Predicate.hasProperty(current, "code") &&
        current.code === "persistence_failure")
    )
      return true
    seen.add(current)
    current = Predicate.hasProperty(current, "cause")
      ? current.cause
      : undefined
  }
  return false
}
