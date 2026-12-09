import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Predicate } from "effect"
import { redactBoundaryRecord } from "#outer/redaction/shared"

export const AS_WRITTEN_FIELD = "asWritten"

export function asWritten(
  value: FleetFactJsonValue,
): Effect.Effect<FleetFactJsonValue> {
  if (
    !Predicate.isObject(value) ||
    Array.isArray(value) ||
    !Object.hasOwn(value, AS_WRITTEN_FIELD)
  )
    return Effect.succeed(value)
  const { [AS_WRITTEN_FIELD]: written, ...shown } = value
  if (written === undefined) return Effect.succeed(shown)
  return redactBoundaryRecord({ value: written }).pipe(
    Effect.map((masked) =>
      canonicalJson(masked.value) === canonicalJson(shown) ? written : shown,
    ),
  )
}
